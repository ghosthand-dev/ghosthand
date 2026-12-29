// Cloud iPhones end to end: the real Worker, hub Durable Object, Postgres fleet and MCP OAuth.
// Only the host Mac is scripted: the scripted host of @ghosthand/cloud/testing, an HTTP server
// with a small Settings app on every phone. It also holds the host-side values these tests
// expect, so nothing here spells how a host is spoken to.
// The task test calls the real model (Vercel AI Gateway): run with `sigillo run -- pnpm test`.
import { readFileSync } from 'node:fs'
import type http from 'node:http'
import pg from 'pg'
import { ESCAPING_CATALOG_FILE, UNKNOWN_CATALOG_FILE, fakeHost as scriptedHost, tapByTextLines } from '@ghosthand/cloud/testing'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { mcpAccessToken, startTestRuntime } from '../test-runtime.ts'
import mcpManual from '../../mcp-tools.json'
import { DEFAULT_TEMPLATE } from './core.ts'
import { PROVISIONING_DETAIL } from '../lib/devices-view.ts'

let runtime: Awaited<ReturnType<typeof startTestRuntime>>
let host: Awaited<ReturnType<typeof fakeHost>>
/** API key of a user in CLOUD_ADMINS, for the operator routes. */
let adminKey: string
beforeAll(async () => {
  runtime = await startTestRuntime()
  host = await fakeHost('fake', { slots: 2 })
  // The operator route scripts/cloud-host.ts calls, with an API key of a user in CLOUD_ADMINS.
  const admin = (token?: string) => runtime.worker.fetch('/api/cloud-admin/hosts/fake', {
    method: 'PUT', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' },
    body: JSON.stringify({ address: host.address, status: 'active' }),
  })
  const stranger = await (await runtime.worker.fetch('/__test/session', { method: 'POST' })).json() as { session: { token: string } }
  expect([(await admin()).status, (await admin(stranger.session.token)).status]).toEqual([401, 403])
  await runtime.sql(`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES ('cloud-admin-test', 'Operator', 'operator@example.com', true, now(), now())`)
  const operator = await (await runtime.worker.fetch('/__test/session?userId=cloud-admin-test', { method: 'POST' })).json() as { session: { token: string } }
  const key = await (await runtime.worker.fetch('/api/cli/tokens', {
    method: 'POST', headers: { authorization: `Bearer ${operator.session.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'cloud-host.ts' }),
  })).json() as { token: string }
  adminKey = key.token
  const added = await admin(key.token)
  expect(added.status).toBe(200)
  // The slots are the ones the host reported, never the operator's.
  expect(await added.json()).toMatchObject({ hosts: [{ slug: 'fake', online: true, running: 0, slots: 2 }] })
})
const hosts: { server: http.Server }[] = []
afterAll(async () => {
  for (const h of hosts) h.server.close()
  await runtime?.close()
})

/** The fleet's minute cron (host status, starts, stops, crashes), run now. */
const cron = async () => (await runtime.worker.fetch('/__test/cloud-cron')).json()
/** Adds or changes a host like scripts/cloud-host.ts: the route asks the host for its slots. */
const setHost = async (fake: { name: string; address: string }, status: 'active' | 'draining') => {
  const response = await runtime.worker.fetch(`/api/cloud-admin/hosts/${fake.name}`, {
    method: 'PUT', headers: { authorization: `Bearer ${adminKey}`, 'content-type': 'application/json' }, body: JSON.stringify({ address: fake.address, status }),
  })
  expect(response.status).toBe(200)
}

/** One scripted host Mac, a Settings app on every phone. `slots` is what its status reports and
 *  `down` makes it answer nothing (a test may change both). Starts and stops finish at once;
 *  deleting from `phones` is a host that lost a VM. `lines` records what each phone was sent,
 *  `calls` the start, stop and push calls, `puts` each app file the Worker sent. */
async function fakeHost(name: string, { slots }: { slots: number }) {
  // src/fixtures/task-<screen>.jpg draws each screen of the scripted Settings app.
  const image = (screen: string) => readFileSync(new URL(`../fixtures/task-${screen}.jpg`, import.meta.url)).toString('base64')
  const fake = await scriptedHost({ name, slots, templates: [DEFAULT_TEMPLATE], image })
  hosts.push(fake)
  return fake
}

let renters = 0
/** A user whose personal org rents one cloud iPhone, and an MCP token for it. */
async function renter(name: string) {
  const identity = await (await runtime.worker.fetch('/__test/session', { method: 'POST' })).json() as { user: { id: string }; session: { token: string } }
  const orgId = identity.user.id
  const phoneId = `cph_${String(++renters).padStart(26, '0')}`
  const subscriptionId = `sub_${phoneId}`
  await runtime.sql(`INSERT INTO subscription (subscription_id, org_id, stripe_account_id, stripe_customer_id, price_id, product_id, status, kind, created_at, updated_at)
    VALUES ($1, $2, 'acct_test', 'cus_test', 'price_test', 'prod_test', 'active', 'cloud_phone', now(), now())`, [subscriptionId, orgId])
  await runtime.sql('INSERT INTO cloud_phone (cloud_phone_id, org_id, name, subscription_id, template, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, now(), now())', [phoneId, orgId, name, subscriptionId, DEFAULT_TEMPLATE])
  const token = identity.session.token
  const api = (path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) => runtime.worker.fetch(`/macs/cloud/v1${path}`, {
    ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...init.headers },
  })
  const mcpToken = await mcpAccessToken({ runtime, sessionToken: token })
  let rpcId = 0
  const tool = async (name: string, args: Record<string, unknown>) => {
    const response = await runtime.worker.fetch('/mcp', {
      method: 'POST', headers: { authorization: `Bearer ${mcpToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }),
    })
    const { result } = await response.json() as { result: { content: { type: string; text?: string; mimeType?: string }[]; isError: boolean } }
    return { isError: result.isError, content: result.content.map((c) => (c.type === 'text' ? c.text : `[${c.type} ${c.mimeType}]`)) }
  }
  /** Acquire starts a stopped phone and polls its host until it runs. */
  const acquire = async (body: object) => {
    const response = await api('/leases', { method: 'POST', body: JSON.stringify(body) })
    return { status: response.status, body: await response.json() as Record<string, unknown> }
  }
  return { orgId, phoneId, token, api, tool, acquire }
}

// tsc checks cloud/mcp.ts covers every tool; this checks the hub sends each one there and none crashes.
test('every MCP tool is answered for cloud iPhones, supported or not', async () => {
  const d = await renter('Coverage iPhone')
  const unknown: string[] = []
  for (const { name } of mcpManual.tools) {
    const { content } = await d.tool(name, {})
    if (content.some((text) => text?.includes('unknown tool'))) unknown.push(name)
  }
  expect(unknown).toEqual([])
}, 30_000)

test('a cloud iPhone works like a Mac\'s iPhone through REST and MCP, and org B cannot reach it', async () => {
  const a = await renter('Cloud iPhone 1')
  const caption = 'Cloud caption 🎥'
  const shared = await a.tool('upload', { mac: 'cloud', name: 'caption.txt', data: Buffer.from(caption).toString('base64') })
  expect(shared.isError).toBe(false)
  const page = new URL(shared.content[0]!.split('\n')[0]!).pathname
  expect(await (await runtime.worker.fetch(`${page}/file`)).text()).toBe(caption)
  const posted = await a.api('/uploads?name=caption.txt', { method: 'POST', body: caption })
  expect(posted.status).toBe(201)
  expect(await posted.json()).toMatchObject({ name: 'caption.txt', size: Buffer.byteLength(caption) })
  const macs = await (await runtime.worker.fetch('/macs', { headers: { authorization: `Bearer ${a.token}` } })).json()
  expect(macs).toEqual({ macs: [{ slug: 'cloud', name: 'Cloud', online: true }] })
  const { devices } = await (await a.api('/devices')).json() as { devices: object[] }
  expect(devices).toEqual([{ id: a.phoneId, mac: 'cloud', name: 'Cloud iPhone 1', model: 'iPhone17,3', modelName: 'iPhone 16', iosVersion: '27.0.1', control: 'bluetooth', cloud: { state: 'stopped', subscriptionActive: true, machineOnline: true } }])

  // Streamed like the CLI: its generated client reads any status but 201 as a problem.
  const streamed = await a.api('/leases', { method: 'POST', headers: { accept: 'text/event-stream' }, body: JSON.stringify({ reason: 'cloud test', label: 'ses_a' }) })
  const acquired = { status: streamed.status, body: JSON.parse(/^event: result\ndata: (.*)$/m.exec(await streamed.text())?.[1] ?? 'null') as Record<string, unknown> }
  expect(acquired.status).toBe(201)
  expect({ ...acquired.body, expiresAt: typeof acquired.body.expiresAt }).toEqual({
    id: 'cloud:1', device: a.phoneId, deviceName: 'Cloud iPhone 1', label: 'ses_a', reason: 'cloud test', idleTimeoutSeconds: 600, expiresAt: 'string', notice: expect.stringContaining('This is a cloud iPhone'),
  })
  const lease = acquired.body.id as string
  // Its sound plays nowhere: mute is true already, unmute cannot be.
  expect(await a.tool('mute', { lease })).toMatchInlineSnapshot(`
    {
      "content": [
        "muted: cloud iPhones have no speaker, their sound plays nowhere",
      ],
      "isError": false,
    }
  `)
  expect(await a.tool('unmute', { lease })).toMatchInlineSnapshot(`
    {
      "content": [
        "error unsupported-in-mode: cloud iPhones have no speaker, so their sound cannot be turned on: it plays nowhere",
      ],
      "isError": true,
    }
  `)

  host.lines.length = 0
  const tapped = await (await a.api(`/leases/${lease}/tap?screenshot=jpeg`, { method: 'POST', body: JSON.stringify({ text: 'Settings' }) })).json() as any
  expect({ ...tapped, screenshot: { ...tapped.screenshot, data: tapped.screenshot.data.length > 1000 } }).toMatchInlineSnapshot(`
    {
      "logs": [
        "found "Settings" at 80,110",
      ],
      "message": "tapped 80,110",
      "screenshot": {
        "data": true,
        "format": "jpeg",
        "height": 667,
        "width": 375,
      },
    }
  `)
  // The screen is read first, then the tap is sent with the screen settled on the host in the same call.
  expect(host.lines).toEqual(tapByTextLines({ x: 80, y: 110 }).map((line) => ({
    ...line, lease: Number(lease.split(':')[1]), expires: expect.any(Number),
  })))
  // The same control in native pixels must land at the original point. Reject bad scales before input.
  const nativeText = await (await a.api(`/leases/${lease}/text?scale=1`)).json()
  expect(nativeText).toMatchObject({ width: 1179, height: 2556, lines: expect.arrayContaining([expect.objectContaining({ text: 'Settings', x: 60, y: 300 })]) })
  expect(await a.tool('tap', { lease, x: 240, y: 330, scale: 1 })).toEqual({ content: ['tapped 240,330'], isError: false })
  expect(host.lines.at(-1)).toMatchObject({ params: host.lines[1]!.params })
  // An older host may still return a points-sized frame. Do not mix it with native OCR boxes.
  expect((await a.api(`/leases/${lease}/screenshot?scale=1&screentext=true`)).status).toBe(409)
  const beforeInvalidScale = host.lines.length
  expect((await a.api(`/leases/${lease}/tap?scale=0`, { method: 'POST', body: JSON.stringify({ x: 1, y: 1 }) })).status).toBe(400)
  expect(host.lines).toHaveLength(beforeInvalidScale)
  expect(await (await a.api(`/leases/${lease}/text`)).json()).toMatchInlineSnapshot(`
    {
      "height": 852,
      "lines": [
        {
          "confidence": 0.99,
          "height": 20,
          "text": "Settings",
          "width": 120,
          "x": 20,
          "y": 100,
        },
        {
          "confidence": 0.99,
          "height": 20,
          "text": "General",
          "width": 120,
          "x": 20,
          "y": 144,
        },
        {
          "confidence": 0.99,
          "height": 20,
          "text": "Accessibility",
          "width": 120,
          "x": 20,
          "y": 188,
        },
      ],
      "width": 393,
    }
  `)

  expect(await a.tool('list', {})).toEqual({
    content: [`mac cloud (Cloud):\n${a.phoneId}  Cloud iPhone 1  iPhone 16 (iPhone17,3) iOS 27.0.1  (running)  [leased by "ses_a" for "cloud test": acquired 0s ago, last command screentext 0s ago, ends after 10m0s idle]`],
    isError: false,
  })
  expect(await a.tool('tap', { lease, text: 'General', screenshot: true, screentext: true })).toMatchInlineSnapshot(`
    {
      "content": [
        "found "General" at 80,154",
        "tapped 80,154
    20,100 120x20 General
    20,144 120x20 About
    20,188 120x20 Software Update",
        "[image image/jpeg]",
      ],
      "isError": false,
    }
  `)
  expect(await a.tool('app-list', { lease })).toMatchInlineSnapshot(`
    {
      "content": [
        "com.zhiliaoapp.musically  TikTok 33.8.0",
      ],
      "isError": false,
    }
  `)
  expect(await a.tool('info', { lease })).toEqual({
    content: [`name: Cloud iPhone 1\nudid: ${a.phoneId}\nmodel: iPhone 16 (iPhone17,3)\niOS: 27.0.1 (24A446)`],
    isError: false,
  })
  for (const args of [{ path: '/../report' }, { path: '/.hidden' }, { path: '/a\\b' }, { path: '/a', app: 'example' }, { path: '/a', data: '!!' }]) {
    const result = await a.tool('file-push', { lease, data: 'AA==', ...args })
    expect(result.content[0]).toMatch(/^error invalid-request:/)
  }
  const photo = 'IMG_0001-0123456789abcdef0123456789abcdef.png'
  expect((await a.api(`/leases/${lease}/photos?limit=10001`)).status).toBe(400)
  expect((await a.tool('photo-pull', { lease, last: 0 })).content[0]).toMatch(/^error invalid-request:/)
  expect((await a.tool('file-pull', { lease, path: `/DCIM/../${photo}` })).content[0]).toMatch(/^error invalid-request:/)
  for (const names of [[], [photo, photo], [photo, `/DCIM/${photo}`]]) {
    expect((await a.tool('photo-delete', { lease, names })).content[0]).toMatch(/^error invalid-request:/)
  }
  const nested = await a.api(`/leases/${lease}/files/content?path=%2Fa%2Fb`, { method: 'PUT', body: 'test' })
  expect(nested.status).toBe(400)
  const fileId = crypto.randomUUID()
  const invalidParts: Record<string, string>[] = [
    { 'content-range': 'bytes 0-3/4' },
    { 'x-ghosthand-file-id': fileId },
    { 'x-ghosthand-file-id': fileId, 'content-range': 'bytes 0-7/8' },
    { 'x-ghosthand-file-id': fileId, 'content-range': 'bytes 0-3/2000000001' },
    { 'x-ghosthand-file-id': fileId, 'content-range': 'bytes 1-4/4' },
  ]
  for (const headers of invalidParts) {
    const invalid = await a.api(`/leases/${lease}/files/content?path=/clip.mp4`, { method: 'PUT', headers, body: 'test' })
    expect(invalid.status).toBe(400)
  }
  for (const [tool, path] of [['file-list', '/Documents'], ['file-pull', '/../secret'], ['file-remove', '/'], ['file-remove', '/a/b']] as const) {
    expect((await a.tool(tool, { lease, path })).content[0]).toMatch(/^error invalid-request:/)
  }
  for (const [route, method] of [['files', 'GET'], ['files', 'DELETE'], ['files/content', 'GET']] as const) {
    const response = await a.api(`/leases/${lease}/${route}?app=example&path=/DCIM/a.jpg`, { method })
    expect(response.status).toBe(400)
  }

  // An off screen still shows its last frame on the host, so it gives no screenshot or text
  // until a wake, like a locked USB iPhone.
  expect(await (await a.api(`/leases/${lease}/lock`, { method: 'POST' })).json()).toEqual({ message: 'locked', logs: [] })
  const dark = await a.api(`/leases/${lease}/screenshot`)
  expect([dark.status, ((await dark.json()) as { code: string }).code]).toEqual([409, 'device-locked'])
  // Safe to repeat: a second lock keeps the screen off.
  expect(await (await a.api(`/leases/${lease}/lock`, { method: 'POST' })).json()).toEqual({ message: 'already locked', logs: [] })
  expect(await a.tool('screentext', { lease })).toMatchInlineSnapshot(`
    {
      "content": [
        "error device-locked: the cloud iPhone's screen is off, so it has no screen to show. Wake it first (wake), then read the screen.",
      ],
      "isError": true,
    }
  `)
  expect((await a.api(`/leases/${lease}/wake?screenshot=jpeg`, { method: 'POST' })).status).toBe(200)
  expect((await a.api(`/leases/${lease}/screenshot`)).status).toBe(200)
  // The CLI's `screenshot --screentext` gets JSON, and its generated client requires the size headers there too.
  const withText = await a.api(`/leases/${lease}/screenshot?screentext=true`)
  expect([withText.status, withText.headers.get('content-type'), withText.headers.has('x-image-width'), withText.headers.has('x-image-height')]).toEqual([200, 'application/json', true, true])

  // Org B has its own cloud iPhone, so its calls reach the cloud module: A's lease is unknown there.
  const b = await renter('Cloud iPhone B')
  const leaseRow = () => runtime.sql('SELECT last_used_at, last_command FROM cloud_lease WHERE cloud_lease_id = 1')
  const before = await leaseRow()
  expect((await b.api(`/leases/${lease}/photos`)).status).toBe(403)
  expect((await b.api(`/leases/${lease}/files/content?path=/DCIM/${photo}`)).status).toBe(403)
  expect((await b.tool('photo-delete', { lease, names: [photo] })).content[0]).toMatch(/^error lease-invalid:/)
  expect((await b.api(`/leases/${lease}/recording/stop`, { method: 'POST' })).status).toBe(403)
  expect((await b.tool('record-start', { lease })).content[0]).toContain('lease-invalid')
  expect((await b.api(`/leases/${lease}/files/content?path=/report.pdf`, { method: 'PUT', body: 'test' })).status).toBe(403)
  const stolen = await b.api(`/leases/${lease}/tap`, { method: 'POST', body: JSON.stringify({ x: 10, y: 10 }) })
  expect([stolen.status, (await stolen.json() as { code: string }).code]).toEqual([403, 'lease-invalid'])
  expect(await b.tool('screenshot', { lease })).toMatchInlineSnapshot(`
    {
      "content": [
        "error lease-invalid: lease cloud:1 is unknown, expired or released. Acquire the cloud iPhone again.",
      ],
      "isError": true,
    }
  `)
  expect(await b.tool('release', { lease })).toMatchInlineSnapshot(`
    {
      "content": [
        "lease was already ended (expired, released, or taken with --force)",
      ],
      "isError": false,
    }
  `)
  const takeover = await b.api('/leases', { method: 'POST', body: JSON.stringify({ reason: 'steal', device: a.phoneId }) })
  expect([takeover.status, (await takeover.json() as { code: string }).code]).toEqual([404, 'device-not-found'])
  // B's calls did not even keep A's lease alive.
  expect(await leaseRow()).toEqual(before)

  expect(await a.tool('release', { lease })).toMatchInlineSnapshot(`
    {
      "content": [
        "lease released",
      ],
      "isError": false,
    }
  `)
  expect(await a.tool('tap', { lease, x: 1, y: 1 })).toMatchInlineSnapshot(`
    {
      "content": [
        "error lease-invalid: lease cloud:1 is unknown, expired or released. Acquire the cloud iPhone again.",
      ],
      "isError": true,
    }
  `)
}, 60_000)

test('a phone task drives a cloud iPhone through the hub', async () => {
  if (!process.env.AI_GATEWAY_API_KEY) throw new Error('AI_GATEWAY_API_KEY is missing: run `sigillo run -- pnpm test`')
  const c = await renter('Morse iPhone')
  const { body } = await c.acquire({ reason: 'task test' })
  const response = await c.api(`/leases/${body.id}/task`, {
    method: 'POST', body: JSON.stringify({ prompt: 'Open Settings, then General, then About. Tell me the name of the iPhone.' }),
  })
  const result = await response.json() as { task: string; text: string }
  expect(response.status, JSON.stringify(result)).toBe(200)
  expect(response.headers.get('ghosthand-task')).toBe(result.task)
  expect(host.phones.get(c.phoneId)!.screen).toBe('about')
  expect(result.text).toContain('Morse iPhone')

  // A client that follows the running turn and closes its stream stops it, like the daemon's clients.
  const sse = { accept: 'text/event-stream' }
  const second = await c.api(`/leases/${body.id}/task`, {
    method: 'POST', headers: sse, body: JSON.stringify({ task: result.task, prompt: 'Go back to Settings, then open Wi-Fi.' }),
  })
  const follower = await c.api(`/leases/${body.id}/task`, { method: 'POST', headers: sse, body: JSON.stringify({ task: result.task }) })
  const reader = follower.body!.getReader()
  await reader.read()
  await reader.cancel()
  const chunks = (await second.text()).split('\n').filter((line) => line.startsWith('data: {')).map((line) => JSON.parse(line.slice(6)) as { type: string })
  expect(chunks.at(-1)).toMatchObject({ type: 'abort' })
}, 90_000)

test('a phone stays on its host: an idle phone there stops for it, an offline host or a lost VM is an error', async () => {
  const phoneState = async (phoneId: string) => (await runtime.sql('SELECT state, host_slug, first_run_at IS NOT NULL AS ran FROM cloud_phone WHERE cloud_phone_id = $1', [phoneId]))[0]
  const age = async (phoneId: string) => {
    await runtime.sql(`UPDATE cloud_lease SET ended_at = now() - interval '11 minutes' WHERE cloud_phone_id = $1`, [phoneId])
    await runtime.sql(`UPDATE cloud_phone SET state_changed_at = now() - interval '11 minutes' WHERE cloud_phone_id = $1`, [phoneId])
  }
  const mint = await fakeHost('mint', { slots: 1 })
  // Only mint takes new phones, one at a time.
  await setHost(host, 'draining')
  await setHost(mint, 'active')
  const e = await renter('Pinned iPhone')
  const first = await e.acquire({ reason: 'first run' })
  expect(first.status).toBe(201)
  expect(await phoneState(e.phoneId)).toEqual({ state: 'running', host_slug: 'mint', ran: true })
  expect((await e.api(`/leases/${first.body.id}`, { method: 'DELETE' })).status).toBe(200)

  // F needs mint's only slot after E's grace time: E stops and keeps its state, F is cloned there.
  const f = await renter('Second iPhone')
  await age(e.phoneId)
  const fLease = await f.acquire({ reason: 'needs the slot', waitSeconds: 600 })
  expect(fLease.status).toBe(201)
  expect(mint.calls).toEqual([`start ${e.phoneId} create`, `stop ${e.phoneId} hibernate`, `start ${f.phoneId} create`])
  expect(await phoneState(e.phoneId)).toEqual({ state: 'stopped', host_slug: 'mint', ran: true })

  // A free host appears, but E never moves: it waits for mint, where F is leased.
  const studio = await fakeHost('studio', { slots: 2 })
  await setHost(studio, 'active')
  const waiting = await e.acquire({ reason: 'mint is busy', waitSeconds: 1 })
  expect([waiting.status, waiting.body.code]).toEqual([404, 'no-device'])
  expect(studio.calls).toEqual([])

  // F's lease ends and its grace passes: F stops, E starts again on mint from its own disk.
  expect((await f.api(`/leases/${fLease.body.id}`, { method: 'DELETE' })).status).toBe(200)
  await age(f.phoneId)
  const second = await e.acquire({ reason: 'second run', waitSeconds: 600 })
  expect(second.status).toBe(201)
  expect(mint.calls.slice(3)).toEqual([`stop ${f.phoneId} hibernate`, `start ${e.phoneId}`])
  expect(studio.calls).toEqual([])

  // mint loses F's VM: F is never cloned again, its user hears it is lost.
  mint.phones.delete(f.phoneId)
  await cron()
  const lost = await f.acquire({ reason: 'after the disk died' })
  expect(lost).toMatchInlineSnapshot(`
    {
      "body": {
        "code": "no-device",
        "detail": "the machine of this cloud iPhone no longer has it: its data is lost and cannot be restored. Tell the user to rent a new cloud iPhone on https://ghosthand.dev/dashboard and sign in to its apps again.",
        "status": 404,
        "title": "No iPhone connected",
      },
      "status": 404,
    }
  `)
  expect(mint.calls.slice(5)).toEqual([])
  expect(await phoneState(f.phoneId)).toEqual({ state: 'stopped', host_slug: 'mint', ran: true })

  // mint goes offline: E's user is told its machine is offline, nothing starts elsewhere.
  expect((await e.api(`/leases/${second.body.id}`, { method: 'DELETE' })).status).toBe(200)
  mint.down = true
  await runtime.sql(`UPDATE cloud_host SET last_seen_at = now() - interval '5 minutes' WHERE slug = 'mint'`)
  expect(await e.tool('acquire', { reason: 'mint is down' })).toMatchInlineSnapshot(`
    {
      "content": [
        "error tunnel-offline: the machine that holds this cloud iPhone is offline right now. A cloud iPhone never moves to another machine: tell the user to try again later.",
      ],
      "isError": true,
    }
  `)
  // setup-status says so before the agent acquires.
  const setup = JSON.parse((await e.tool('setup-status', {})).content[0]!) as { macs: { slug: string; name: string; online: boolean }[] }
  expect(setup.macs).toEqual([{ slug: 'cloud', name: 'Cloud', online: false }])
  // The same while a start was in flight when mint went down.
  await runtime.sql(`UPDATE cloud_phone SET state = 'starting' WHERE cloud_phone_id = $1`, [e.phoneId])
  const starting = await e.acquire({ reason: 'mint is still down' })
  expect([starting.status, starting.body.code]).toEqual([503, 'tunnel-offline'])
  expect(studio.calls).toEqual([])
  mint.down = false
  await cron()
  expect(await phoneState(e.phoneId)).toEqual({ state: 'running', host_slug: 'mint', ran: true })

  const third = await e.acquire({ reason: 'mint is back' })
  expect(third.status).toBe(201)
  const lease = third.body.id as string
  expect((await runtime.worker.fetch(`/api/cli/apps/files/${UNKNOWN_CATALOG_FILE}`)).status).toBe(404)
  expect((await runtime.worker.fetch(`/api/cli/apps/files/${ESCAPING_CATALOG_FILE}`)).status).toBe(404)

  // A host failure reaches the tenant without the host's address or the host's own words:
  // the scripted phone refuses a swipe, then its host answers nothing.
  const failure = async () => {
    const response = await e.api(`/leases/${lease}/swipe`, { method: 'POST', body: JSON.stringify({ from: { x: 10, y: 10 }, to: { x: 10, y: 200 } }) })
    const body = await response.json() as { detail: string }
    return `${response.status} ${body.detail}`
  }
  const refused = await failure()
  mint.down = true
  const unanswered = await failure()
  mint.down = false
  expect([refused, unanswered]).toMatchInlineSnapshot(`
    [
      "500 the cloud iPhone refused swipe: no further detail",
      "500 the cloud iPhone did not answer",
    ]
  `)

  // An error thrown in the Worker (here: a template it does not know) reaches a streaming client
  // as a neutral problem, never with its own message.
  await runtime.sql(`UPDATE cloud_phone SET template = 'unknown' WHERE cloud_phone_id = $1`, [e.phoneId])
  const thrown = await e.api(`/leases/${lease}/scroll`, { method: 'POST', headers: { accept: 'text/event-stream' }, body: JSON.stringify({ direction: 'down', ticks: 1 }) })
  expect(await thrown.text()).toMatchInlineSnapshot(`
    "event: error
    data: {"code":"internal-error","title":"Internal error","status":500,"detail":"the cloud iPhone request failed unexpectedly"}

    "
  `)
  await runtime.sql('UPDATE cloud_phone SET template = $2 WHERE cloud_phone_id = $1', [e.phoneId, DEFAULT_TEMPLATE])
}, 120_000)

// Opt in with a non-secret label. Only read test accounts, never a production or preview account.
test.skipIf(!process.env.TEST_MULLVAD_LABEL)('admin inventory reads real provider devices without returning credentials', async () => {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to the database containing the test account.')
  const source = new pg.Client({ connectionString: process.env.DATABASE_URL })
  await source.connect()
  const { rows } = await source.query<{ provider_account_id: string }>(
    `SELECT provider_account_id FROM cloud_proxy_account WHERE environment = 'test' AND provider = 'mullvad' AND label = $1`,
    [process.env.TEST_MULLVAD_LABEL],
  ).finally(() => source.end())
  const number = rows[0]?.provider_account_id
  if (!number) throw new Error('No matching Mullvad account in the test environment.')
  await runtime.sql(`INSERT INTO cloud_proxy_account (id, environment, label, provider_account_id)
    VALUES ('inventory', 'test', 'Live inventory', $1)`, [number])
  try {
    const response = await runtime.worker.fetch('/api/cloud-admin/view', { headers: { authorization: `Bearer ${adminKey}` } })
    const text = await response.text()
    expect(response.status).toBe(200)
    expect(text.includes(number) || text.includes(number.replace(/\s/g, '')) || text.includes('publicKey')).toBe(false)
    const { accounts: [account] } = JSON.parse(text)
    expect(account.usageStatus).toBe('current')
    expect(account.used).toBe(account.devices.length)
    expect(account.limit).toBeGreaterThan(0)
  } finally {
    await runtime.sql(`DELETE FROM cloud_proxy_account WHERE id = 'inventory'`)
  }
})

test('phone exits stay on their host and environment and never fall back on an old host', async () => {
  const { phoneId } = await renter('Exit test')
  const rollback = () => runtime.worker.fetch('/api/cloud-admin/hosts/fake/rollback-exit/us', {
    method: 'POST', headers: { authorization: `Bearer ${adminKey}` },
  })
  const assign = (exitId: string | null) => runtime.worker.fetch(`/api/cloud-admin/phones/${phoneId}/exit`, {
    method: 'PUT', headers: { authorization: `Bearer ${adminKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ exitId }),
  })
  await runtime.sql(`INSERT INTO cloud_proxy_account (id, environment, label, provider_account_id)
    SELECT 'fleet', environment, 'Fleet', 'unused' FROM cloud_host WHERE slug = 'fake'`)
  try {
    await runtime.sql(`INSERT INTO cloud_host (slug, environment, address, slots, created_at)
      SELECT 'other-exit-host', environment, address, slots, now() FROM cloud_host WHERE slug = 'fake'`)
    const declare = ({ id, slug, unit, isDefault = true }: { id: string; slug: string; unit: number; isDefault?: boolean }) => runtime.sql(`INSERT INTO cloud_exit (id, environment, host_slug, account_id, server, unit, is_default)
      SELECT $1, environment, $2, 'fleet', 'us-nyc-wg-001', $3, $4 FROM cloud_host WHERE slug = 'fake'`, [id, slug, String(unit), String(isDefault)])
    await declare({ id: 'us', slug: 'fake', unit: 77 })
    await declare({ id: 'other', slug: 'other-exit-host', unit: 77 })
    await expect(declare({ id: 'duplicate', slug: 'fake', unit: 78 })).rejects.toThrow(/unique/i)
    await expect(runtime.sql(`UPDATE cloud_proxy_account SET environment = 'elsewhere' WHERE id = 'fleet'`)).rejects.toThrow(/foreign key/i)
    expect((await assign('us')).status).toBe(409)
    await runtime.sql(`UPDATE cloud_phone SET host_slug = 'fake' WHERE cloud_phone_id = $1`, [phoneId])
    expect((await assign('other')).status).toBe(409)
    await expect(runtime.sql(`UPDATE cloud_phone SET exit_id = 'other' WHERE cloud_phone_id = $1`, [phoneId])).rejects.toThrow(/foreign key/i)
    expect((await assign('us')).status).toBe(200)
    expect((await rollback()).status).toBe(409)
    await expect(runtime.sql(`DELETE FROM cloud_exit WHERE id = 'us'`)).rejects.toThrow(/foreign key/i)
    expect(await (await assign(null)).json()).toEqual({ phoneId, exitId: null })
    await runtime.sql(`UPDATE cloud_phone SET state = 'starting' WHERE cloud_phone_id = $1`, [phoneId])
    await cron()
    expect(host.phones.has(phoneId)).toBe(false)
    await declare({ id: 'second', slug: 'fake', unit: 78, isDefault: false })
    expect((await rollback()).status).toBe(409)
    await runtime.sql(`DELETE FROM cloud_exit WHERE id = 'second'`)
    host.down = true
    try {
      expect((await rollback()).status).toBe(409)
    } finally {
      host.down = false
    }
    expect((await rollback()).status).toBe(200)
    await cron()
    expect(host.phones.has(phoneId)).toBe(true)
  } finally {
    host.phones.delete(phoneId)
    await runtime.sql('DELETE FROM cloud_phone WHERE cloud_phone_id = $1', [phoneId])
    await runtime.sql(`DELETE FROM cloud_exit WHERE account_id = 'fleet'`)
    await runtime.sql(`DELETE FROM cloud_proxy_account WHERE id = 'fleet'`)
    await runtime.sql(`DELETE FROM cloud_host WHERE slug = 'other-exit-host'`)
  }
}, 60_000)

test('a host runs as many phones as the slots it reports, and the admin view shows it full', async () => {
  const trio = await fakeHost('trio', { slots: 3 })
  await runtime.sql(`UPDATE cloud_host SET status = 'draining'`)
  await setHost(trio, 'active')
  const renters = await Promise.all([1, 2, 3, 4].map((i) => renter(`Slot iPhone ${i}`)))
  const acquired = await Promise.all(renters.slice(0, 3).map((r) => r.acquire({ reason: 'fill trio' })))
  expect(acquired.map((a) => a.status)).toEqual([201, 201, 201])
  const fourth = await renters[3]!.acquire({ reason: 'one too many', waitSeconds: 1 })
  expect([fourth.status, fourth.body.code]).toEqual([404, 'no-device'])
  expect(trio.calls.filter((c) => c.startsWith('start'))).toHaveLength(3)

  const view = async (token?: string) => runtime.worker.fetch('/api/cloud-admin/view', { headers: token ? { authorization: `Bearer ${token}` } : {} })
  expect((await view()).status).toBe(401)
  const full = await (await view(adminKey)).json() as any
  const trioView = full.hosts.find((h: { slug: string }) => h.slug === 'trio')
  expect({
    ok: full.ok, problems: full.problems.map((p: { code: string }) => p.code), full: full.contention.full,
    trio: { slots: trioView.slots, free: trioView.free, placed: trioView.placed.map((p: { name: string; state: string; lease: { reason: string } | null }) => `${p.name} ${p.state} ${p.lease?.reason}`).sort(), ms: typeof trioView.ms },
  }).toMatchInlineSnapshot(`
    {
      "full": [
        "trio",
      ],
      "ok": false,
      "problems": [
        "phone-lost",
        "fleet-full",
      ],
      "trio": {
        "free": 0,
        "ms": "number",
        "placed": [
          "Slot iPhone 1 running fill trio",
          "Slot iPhone 2 running fill trio",
          "Slot iPhone 3 running fill trio",
        ],
        "slots": 3,
      },
    }
  `)

  // The host reports a fourth slot: the cron copies it, and the waiting phone starts.
  trio.slots = 4
  await cron()
  expect((await renters[3]!.acquire({ reason: 'room now' })).status).toBe(201)
}, 60_000)

test('restart keeps the pinned phone and lease; shutdown ends it before another acquire', async () => {
  const a = await renter('Power iPhone')
  host.slots += 1
  await setHost(host, 'draining')
  await runtime.sql(`UPDATE cloud_phone SET host_slug = $1 WHERE cloud_phone_id = $2`, [host.name, a.phoneId])
  const { body } = await a.acquire({ reason: 'restart' })
  const other = await renter('Other iPhone')
  expect((await other.tool('shutdown', { lease: body.id })).isError).toBe(true)
  const power = (action: string) => a.api(`/leases/${body.id}/power`, { method: 'POST', body: JSON.stringify({ action }) })
  expect((await power('invalid')).status).toBe(400)
  expect((await power('restart')).status).toBe(200)
  expect(host.calls.slice(-2)).toEqual([`stop ${a.phoneId}`, `start ${a.phoneId}`])
  expect((await a.api(`/leases/${body.id}/info`)).status).toBe(200)
  const beforeShutdown = host.calls.length
  const next = await a.acquire({ reason: 'power off', force: true })
  expect((await power('shutdown')).status).toBe(403)
  expect((await a.tool('shutdown', { lease: next.body.id })).isError).toBe(false)
  expect((await a.api(`/leases/${next.body.id}/info`)).status).toBe(403)
  const again = await a.acquire({ reason: 'start after shutdown' })
  expect(again.status).toBe(201)
  expect(host.calls.slice(beforeShutdown)).toEqual([`stop ${a.phoneId}`, `start ${a.phoneId}`])
  expect((await a.api(`/leases/${again.body.id}/info`)).status).toBe(200)
}, 60_000)

test('a host update restarts running phones: a leased one keeps its lease and tells its agent to retry', async () => {
  const a = await renter('Update iPhone')
  host.slots += 1
  await setHost(host, 'draining')
  await runtime.sql(`UPDATE cloud_phone SET host_slug = $1 WHERE cloud_phone_id = $2`, [host.name, a.phoneId])
  const { body } = await a.acquire({ reason: 'update' })
  // While it boots, commands say why and keep the lease.
  await runtime.sql(`UPDATE cloud_phone SET state = 'starting' WHERE cloud_phone_id = $1`, [a.phoneId])
  const during = await a.api(`/leases/${body.id}/info`)
  expect([during.status, (await during.json() as { detail: string }).detail]).toEqual([503, expect.stringContaining('restarting')])
  await runtime.sql(`UPDATE cloud_phone SET state = 'running' WHERE cloud_phone_id = $1`, [a.phoneId])

  const before = host.calls.length
  const restart = (token: string) => runtime.worker.fetch(`/api/cloud-admin/hosts/${host.name}/restart`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ phones: [a.phoneId] }),
  })
  expect((await restart(a.token)).status).toBe(403)
  const restarted = await restart(adminKey)
  expect(await restarted.json()).toEqual({ phones: [{ phoneId: a.phoneId, state: 'running' }] })
  expect(host.calls.slice(before)).toEqual([`stop ${a.phoneId}`, `start ${a.phoneId}`])
  expect((await a.api(`/leases/${body.id}/info`)).status).toBe(200)
}, 60_000)

// A malformed path is an invalid request, not a crash (the daemon reads it as an empty lease, 403).
test('a path with malformed percent-encoding is an invalid request', async () => {
  const response = await (await renter('Path iPhone')).api('/leases/%E0/info')
  expect([response.status, (await response.json() as { code: string }).code]).toEqual([400, 'invalid-request'])
})

test('paid orders take a permanent pin in paid order, start without a lease, and are ready once the guest answers', async () => {
  type Renter = Awaited<ReturnType<typeof renter>>
  const queue = await fakeHost('queue', { slots: 2 })
  // Only queue takes new phones.
  await runtime.sql(`UPDATE cloud_host SET status = 'draining'`)
  await setHost(queue, 'active')
  const order = async (name: string, paidMinutesAgo: number) => {
    const r = await renter(name)
    await runtime.sql(`UPDATE cloud_phone SET paid_at = now() - $2::int * interval '1 minute', environment = 'test' WHERE cloud_phone_id = $1`, [r.phoneId, String(paidMinutesAgo)])
    return r
  }
  const row = async (r: Renter) => (await runtime.sql(`SELECT host_slug, state, queued_at, ready_at IS NOT NULL AS ready FROM cloud_phone WHERE cloud_phone_id = $1`, [r.phoneId]))[0] as { host_slug: string | null; state: string; queued_at: Date | null; ready: boolean }
  const leases = async (rs: Renter[]) => Number((await runtime.sql(`SELECT count(*) AS n FROM cloud_lease WHERE cloud_phone_id = ANY($1)`, [rs.map((r) => r.phoneId)]))[0]!.n)
  const cloud = async (r: Renter) => ((await (await r.api('/devices')).json()) as { devices: { cloud: Record<string, unknown> }[] }).devices[0]!.cloud

  // A stopped legacy phone pinned to queue keeps its slot forever: one pin left.
  const pinned = await renter('Stopped pin')
  await runtime.sql(`UPDATE cloud_phone SET host_slug = 'queue', state = 'stopped' WHERE cloud_phone_id = $1`, [pinned.phoneId])
  // Created first, paid last.
  const late = await order('Late order', 1)
  const early = await order('Early order', 2)
  const orders = [late, early]

  // One missed poll is not evidence that we need another Mac.
  queue.down = true
  await cron()
  expect(await row(early)).toMatchObject({ host_slug: null, queued_at: null })
  await runtime.sql(`UPDATE cloud_host SET last_seen_at = now() - interval '5 minutes' WHERE slug = 'queue'`)
  await cron()
  expect((await row(early)).queued_at).toBeNull()
  queue.down = false
  await cron()
  expect(queue.calls).toEqual([`start ${early.phoneId} create`])
  expect(await row(early)).toMatchObject({ host_slug: 'queue', state: 'starting', queued_at: null, ready: false })
  const queued = await row(late)
  expect(queued).toMatchObject({ host_slug: null, state: 'stopped', ready: false })
  expect(queued.queued_at).not.toBeNull()

  // Status through REST and MCP list.
  expect(await cloud(late)).toMatchObject({ provisioning: 'queued', machineOnline: false })
  expect(await cloud(early)).toMatchObject({ provisioning: 'preparing', state: 'starting' })
  const listed = (await late.tool('list', {})).content[0]!
  expect(listed).toContain('Late order')
  expect(listed).toContain(PROVISIONING_DETAIL.queued)

  // Acquire never jumps the queue: both answer at once, with no lease and no new host call.
  const [restRejected, mcpRejected] = await Promise.all([late.acquire({ reason: 'too early', waitSeconds: 600 }), early.tool('acquire', { reason: 'too early' })])
  expect([restRejected.status, restRejected.body.code]).toEqual([404, 'no-device'])
  expect(restRejected.body.detail).toContain('queued')
  expect(mcpRejected.isError).toBe(true)
  expect(mcpRejected.content[0]).toContain('Setup is in progress')
  expect(queue.calls).toHaveLength(1)

  // The next cron sees it running and its guest answering: ready, without any acquire.
  await cron()
  expect(await row(early)).toMatchObject({ state: 'running', ready: true, queued_at: null })
  expect(await cloud(early)).not.toHaveProperty('provisioning')
  // queued_at is set once.
  expect((await row(late)).queued_at).toEqual(queued.queued_at)

  // The host reports a third slot: the waiting order gets it on the next cron, then is ready.
  queue.slots = 3
  await cron()
  await cron()
  expect(await row(late)).toMatchObject({ host_slug: 'queue', state: 'running', ready: true })
  expect(queue.calls).toEqual([`start ${early.phoneId} create`, `start ${late.phoneId} create`])
  expect(await leases(orders)).toBe(0)

  // Canceled while preparing: it stops, keeps its pin, is never restarted nor ready.
  queue.slots = 4
  const canceled = await order('Canceled order', 0)
  await cron()
  expect(await row(canceled)).toMatchObject({ host_slug: 'queue', state: 'starting', ready: false })
  await runtime.sql(`UPDATE subscription SET status = 'canceled' WHERE subscription_id = $1`, [`sub_${canceled.phoneId}`])
  await cron()
  await cron()
  expect(await row(canceled)).toMatchObject({ host_slug: 'queue', state: 'stopped', ready: false })
  expect(queue.calls.slice(2)).toEqual([`start ${canceled.phoneId} create`, `stop ${canceled.phoneId} hibernate`])
  const ended = await canceled.acquire({ reason: 'after cancel' })
  expect([ended.status, ended.body.code]).toEqual([402, 'subscription-required'])
  expect(await leases([...orders, canceled])).toBe(0)

  // A ready order is a normal phone: acquire leases the running VM without a new start.
  const leased = await early.acquire({ reason: 'ready now' })
  expect(leased.status).toBe(201)
  expect(queue.calls).toHaveLength(4)
}, 60_000)

test('draining hosts stay isolated from scheduling while routing pinned phones per host and rejecting foreign environments', async () => {
  const activeHost = await fakeHost('alpha', { slots: 1 })
  const drainingHost = await fakeHost('beta', { slots: 4 })
  await runtime.sql(`UPDATE cloud_host SET status = 'draining'`)
  await setHost(activeHost, 'active')
  await setHost(drainingHost, 'draining')

  // Admin discovery reports both hosts with their own slots and draining isolation.
  const listed = await (await runtime.worker.fetch('/api/cloud-admin/hosts', { headers: { authorization: `Bearer ${adminKey}` } })).json() as { hosts: { slug: string; status: string; slots: number; online: boolean }[] }
  expect(listed.hosts.filter((h) => h.slug === 'alpha' || h.slug === 'beta')).toMatchObject([
    { slug: 'alpha', status: 'active', slots: 1, online: true },
    { slug: 'beta', status: 'draining', slots: 4, online: true },
  ])

  // Active host fills its single slot; a second unplaced phone and a paid order never spill onto the draining host.
  const onAlpha = await renter('Alpha Phone')
  const alphaLease = await onAlpha.acquire({ reason: 'fill alpha' })
  expect(alphaLease.status).toBe(201)
  expect(activeHost.calls).toEqual([`start ${onAlpha.phoneId} create`])

  const spillover = await renter('Spillover Phone')
  const blocked = await spillover.acquire({ reason: 'should not land on draining', waitSeconds: 1 })
  expect([blocked.status, blocked.body.code]).toEqual([404, 'no-device'])
  expect(drainingHost.calls).toEqual([])

  const paidOrder = await renter('Paid Order')
  await runtime.sql(`UPDATE cloud_phone SET paid_at = now(), environment = 'test' WHERE cloud_phone_id = $1`, [paidOrder.phoneId])
  await cron()
  const paidRow = (await runtime.sql(`SELECT host_slug, queued_at FROM cloud_phone WHERE cloud_phone_id = $1`, [paidOrder.phoneId]))[0] as { host_slug: string | null; queued_at: Date | null }
  expect(paidRow.host_slug).toBeNull()
  expect(paidRow.queued_at).not.toBeNull()
  expect(drainingHost.calls).toEqual([])

  // An explicitly pinned phone on the draining host routes exclusively to beta while alpha routes exclusively to alpha.
  const onBeta = await renter('Beta Validation Phone')
  await runtime.sql(`UPDATE cloud_phone SET host_slug = 'beta' WHERE cloud_phone_id = $1`, [onBeta.phoneId])
  const betaLease = await onBeta.acquire({ reason: 'isolated validation on beta' })
  expect(betaLease.status).toBe(201)
  expect(drainingHost.calls).toEqual([`start ${onBeta.phoneId} create`])

  activeHost.lines.length = 0
  drainingHost.lines.length = 0
  expect((await onAlpha.api(`/leases/${alphaLease.body.id}/tap`, { method: 'POST', body: JSON.stringify({ x: 10, y: 20 }) })).status).toBe(200)
  expect((await onBeta.api(`/leases/${betaLease.body.id}/tap`, { method: 'POST', body: JSON.stringify({ x: 30, y: 40 }) })).status).toBe(200)
  expect(activeHost.lines).toHaveLength(1)
  expect(drainingHost.lines).toHaveLength(1)

  // A phone pinned to a host in another environment cannot have its lease used, released, or spun by this environment.
  await runtime.sql(`UPDATE cloud_host SET environment = 'production' WHERE slug = 'beta'`)
  try {
    expect((await onBeta.api(`/leases/${betaLease.body.id}/tap`, { method: 'POST', body: JSON.stringify({ x: 50, y: 60 }) })).status).toBe(403)
    expect(drainingHost.lines).toHaveLength(1)
    const released = await (await onBeta.api(`/leases/${betaLease.body.id}`, { method: 'DELETE' })).json() as { message: string }
    expect(released.message).toContain('already ended')
    const crossEnvAcquire = await onBeta.acquire({ reason: 'other env', waitSeconds: 1 })
    expect([crossEnvAcquire.status, crossEnvAcquire.body.code]).toEqual([503, 'tunnel-offline'])
  } finally {
    await runtime.sql(`UPDATE cloud_host SET environment = 'test' WHERE slug = 'beta'`)
  }
}, 60_000)
