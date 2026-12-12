// The npm CLI as it runs on Linux and Windows (GHOSTHAND_REMOTE=1 here) against the real Worker:
// device sign-in approved like the /device page, then a cloud iPhone through /macs/cloud.
// Only the host Mac is scripted (@ghosthand/cloud/testing). Builds npm/dist first (no Swift).
import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fakeHost } from '@ghosthand/cloud/testing'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startTestRuntime } from '../test-runtime.ts'
import { DEFAULT_TEMPLATE } from './core.ts'

const npmDir = fileURLToPath(new URL('../../../npm/', import.meta.url))
const ADMIN_USER = 'cloud-admin-test'
const CLI_TIMEOUT_MS = 30_000
/** Longer than the CLI's start (~50 ms): like a secret provider that answers after the CLI already reads stdin. */
const LATE_STDIN_MS = 300

let runtime: Awaited<ReturnType<typeof startTestRuntime>>
let host: Awaited<ReturnType<typeof fakeHost>>
beforeAll(async () => {
  execFileSync('node', ['scripts/build.ts', '--js'], { cwd: npmDir, stdio: 'ignore' })
  runtime = await startTestRuntime()
  const image = (screen: string) => readFileSync(new URL(`../fixtures/task-${screen}.jpg`, import.meta.url)).toString('base64')
  host = await fakeHost({ name: 'fake', slots: 1, templates: [DEFAULT_TEMPLATE], image })
  await runtime.sql(`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES ($1, 'Operator', 'operator@example.com', true, now(), now())`, [ADMIN_USER])
  const operator = await (await runtime.worker.fetch(`/__test/session?userId=${ADMIN_USER}`, { method: 'POST' })).json() as { session: { token: string } }
  const added = await runtime.worker.fetch('/api/cloud-admin/hosts/fake', {
    method: 'PUT', headers: { authorization: `Bearer ${operator.session.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ address: host.address, status: 'active' }),
  })
  expect(added.status).toBe(200)
}, 60_000)
afterAll(async () => {
  host?.server.close()
  await runtime?.close()
})

type Run = { code: number | null; stdout: string; stderr: string }

/** One CLI run with its own config folder; `onStdout` sees output while it runs. `lateStdin` is piped in after LATE_STDIN_MS. */
function cli({ args, config, onStdout, lateStdin }: { args: string[]; config: string; onStdout?: (text: string) => void; lateStdin?: string }): Promise<Run> {
  const child = spawn('node', [path.join(npmDir, 'dist/bin.js'), ...args], {
    cwd: config,
    // A stuck command fails the test with its output instead of hanging it.
    timeout: CLI_TIMEOUT_MS,
    env: { ...process.env, GHOSTHAND_REMOTE: '1', GHOSTHAND_SERVER: runtime.baseUrl, HOME: config, USERPROFILE: config, GHOSTHAND_TOKEN: '', GHOSTHAND_LEASE: '' },
  })
  const run: Run = { code: null, stdout: '', stderr: '' }
  child.stdout.on('data', (data: Buffer) => {
    run.stdout += data.toString()
    onStdout?.(run.stdout)
  })
  child.stderr.on('data', (data: Buffer) => (run.stderr += data.toString()))
  if (lateStdin !== undefined) {
    const timer = setTimeout(() => child.stdin.end(lateStdin), LATE_STDIN_MS)
    child.on('close', () => clearTimeout(timer))
  }
  return new Promise((resolve) => child.on('close', (code) => resolve({ ...run, code })))
}

const plain = (text: string) => text.replace(/\u001B\[\d+m/g, '').trim()

test('the CLI signs in without the Mac app and drives a cloud iPhone', async () => {
  const identity = await (await runtime.worker.fetch('/__test/session', { method: 'POST' })).json() as { user: { id: string; email: string }; session: { token: string } }
  const orgId = identity.user.id
  const phoneId = 'cph_00000000000000000000000001'
  await runtime.sql(`INSERT INTO subscription (subscription_id, org_id, stripe_account_id, stripe_customer_id, price_id, product_id, status, kind, created_at, updated_at)
    VALUES ('sub_remote', $1, 'acct_test', 'cus_test', 'price_test', 'prod_test', 'active', 'cloud_phone', now(), now())`, [orgId])
  await runtime.sql(`INSERT INTO cloud_phone (cloud_phone_id, org_id, name, subscription_id, template, created_at, updated_at)
    VALUES ($1, $2, 'Remote iPhone', 'sub_remote', $3, now(), now())`, [phoneId, orgId, DEFAULT_TEMPLATE])
  const config = mkdtempSync(path.join(os.tmpdir(), 'ghosthand-remote-'))
  const run = async (...args: string[]) => {
    const r = await cli({ args, config })
    return { code: r.code, stdout: plain(r.stdout), stderr: plain(r.stderr) }
  }

  const signedOut = await run('list')
  expect([signedOut.code, signedOut.stderr]).toEqual([1, expect.stringContaining('signed out of')])

  // Device sign-in: a person opens the printed page signed in (it claims the code), then approves.
  const auth = { authorization: `Bearer ${identity.session.token}`, 'content-type': 'application/json' }
  const approve = async (userCode: string) => {
    const verified = await runtime.worker.fetch(`/api/auth/device?user_code=${userCode}`, { headers: auth })
    const approved = await runtime.worker.fetch('/api/auth/device/approve', { method: 'POST', headers: auth, body: JSON.stringify({ userCode }) })
    return [verified.status, approved.status, await approved.text()]
  }
  let approval: Promise<unknown[]> | undefined
  const login = await cli({
    args: ['account', 'login'], config,
    onStdout: (text) => {
      const code = /shows the code (\S+)\./.exec(text)?.[1]
      if (code && !approval) approval = approve(code)
    },
  })
  expect(await approval).toEqual([200, 200, '{"success":true}'])
  expect([login.code, plain(login.stdout).split('\n').at(-1)]).toEqual([0, `signed in as ${identity.user.email} on ${runtime.baseUrl}`])
  // The token is only readable by the user.
  expect(statSync(path.join(config, '.ghosthand/cli-accounts.json')).mode & 0o777).toBe(0o600)

  const list = await run('list')
  expect(list).toEqual({ code: 0, stderr: '', stdout: `mac cloud:\n  ${phoneId}  Remote iPhone  iPhone 16 (iPhone17,3) iOS 27.0.1  (stopped, starts on acquire)` })

  const acquired = await run('acquire', '--reason', 'remote cli test', '--label', 'ses_remote')
  expect(acquired.code).toBe(0)
  expect(acquired.stdout).toBe('cloud:1')
  expect(acquired.stderr.split('\n')[0]).toBe('[ghosthand] starting Remote iPhone, which can take a minute')
  expect(acquired.stderr).toContain('leased Remote iPhone')

  const tapped = await run('tap', '-l', 'cloud:1', '--text', 'Settings', '--screenshot', 'after.jpg', '--screentext')
  expect(tapped).toMatchInlineSnapshot(`
    {
      "code": 0,
      "stderr": "",
      "stdout": "tapped 80,110
    after.jpg  375x667
    20,100 120x20 Settings
    20,144 120x20 General
    20,188 120x20 Accessibility",
    }
  `)
  expect(statSync(path.join(config, 'after.jpg')).size).toBeGreaterThan(1000)

  expect(await run('screentext', '-l', 'cloud:1')).toMatchInlineSnapshot(`
    {
      "code": 0,
      "stderr": "",
      "stdout": "20,100 120x20 Settings
    20,144 120x20 General
    20,188 120x20 Accessibility",
    }
  `)
  const shot = await run('screenshot', '-l', 'cloud:1', '-o', 'shot.jpg')
  expect(shot).toMatchInlineSnapshot(`
    {
      "code": 0,
      "stderr": "",
      "stdout": "shot.jpg  375x667",
    }
  `)
  expect(await run('key', '-l', 'cloud:1', 'home')).toMatchInlineSnapshot(`
    {
      "code": 0,
      "stderr": "",
      "stdout": "pressed home",
    }
  `)
  // `secret-provider | ghosthand type --stdin`: the text arrives after the CLI started; one final newline is removed.
  const piped = await cli({ args: ['type', '-l', 'cloud:1', '--stdin'], config, lateStdin: 'ciao\n' })
  expect({ code: piped.code, stdout: plain(piped.stdout), stderr: plain(piped.stderr) }).toEqual({ code: 0, stdout: 'typed 4 characters', stderr: '' })
  expect(await run('info', '-l', 'cloud:1')).toMatchInlineSnapshot(`
    {
      "code": 0,
      "stderr": "",
      "stdout": "name: Remote iPhone
    udid: cph_00000000000000000000000001
    model: iPhone 16 (iPhone17,3)
    iOS: 27.0.1 (24A446)",
    }
  `)

  // What cloud iPhones cannot do, and a lease without its Mac: clear errors.
  expect(await run('file', 'pull', '-l', 'cloud:1', '/DCIM')).toMatchInlineSnapshot(`
    {
      "code": 1,
      "stderr": "error: GET /v1/leases/{lease}/files/content is not available for cloud iPhones: cloud iPhones support file push only. Open Files to browse or delete files.",
      "stdout": "",
    }
  `)
  expect(await run('tap', '-l', '1', '10', '10')).toMatchInlineSnapshot(`
    {
      "code": 1,
      "stderr": "error: lease 1 has no Mac: pass it exactly as acquire printed it, e.g. cloud:3 or studio:42",
      "stdout": "",
    }
  `)

  // An upload carries the file's type: a .txt gets the page with its text and a Copy button.
  writeFileSync(path.join(config, 'caption.txt'), 'ciao 👋')
  const nested = await run('file', 'push', '-l', 'cloud:1', 'caption.txt', '/Documents/caption.txt')
  expect([nested.code, nested.stderr]).toEqual([1, expect.stringContaining('single visible filename')])
  const uploaded = await run('upload', 'caption.txt')
  expect([uploaded.code, uploaded.stderr]).toEqual([0, ''])
  const page = await runtime.worker.fetch(new URL(uploaded.stdout.split('\n')[0]!).pathname)
  expect(await page.text()).toContain('ciao 👋')

  expect(await run('release', '-l', 'cloud:1')).toMatchInlineSnapshot(`
    {
      "code": 0,
      "stderr": "",
      "stdout": "lease released",
    }
  `)
  const expired = await run('file', 'push', '-l', 'cloud:1', 'caption.txt', '/caption.txt')
  expect([expired.code, expired.stderr]).toEqual([1, expect.stringContaining('expired or released')])
  expect(await run('account', 'logout')).toEqual({ code: 0, stderr: '', stdout: `signed out of ${runtime.baseUrl}` })
  const after = await run('list')
  expect([after.code, after.stderr]).toEqual([1, expect.stringContaining('signed out of')])
}, 120_000)
