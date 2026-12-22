// POST /api/cli/lease-check against the real Worker and a fresh Postgres: binding, limits
// and the race for the last paid Mac slot. Also the free plan's monthly task prompt limit.
import { afterAll, beforeAll, expect, test } from 'vitest'
import crypto from 'node:crypto'
import { startTestRuntime } from './test-runtime.ts'

let runtime: Awaited<ReturnType<typeof startTestRuntime>>
beforeAll(async () => { runtime = await startTestRuntime() })
afterAll(async () => { await runtime?.close() })

async function newAccount() {
  const response = await runtime.worker.fetch('/__test/session', { method: 'POST' })
  expect(response.status).toBe(200)
  return await response.json() as { user: { id: string }; session: { token: string } }
}

const id = (name: string) => crypto.createHash('sha256').update(`ghosthand-device:${name}`).digest('hex')

async function check(token: string, phone: string, mac: string, kind?: 'usb' | 'virtual') {
  const response = await runtime.worker.fetch('/api/cli/lease-check', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ phone: { id: id(phone), name: phone, kind }, mac: { id: id(mac), name: mac } }),
  })
  expect(response.status, await response.clone().text()).toBe(200)
  const body = await response.json() as { allowed: boolean; plan: string; message: string | null; subscribeUrl: string }
  const link = kind === 'virtual' ? ` -> ${new URL(body.subscribeUrl).pathname}` : ''
  return `${phone} on ${mac}: ${body.plan} ${body.allowed ? 'allowed' : `refused | ${body.message}`}${link}`
}

async function subscribe(orgId: string, paidMacs: number) {
  await runtime.sql(
    `INSERT INTO subscription (subscription_id, org_id, stripe_account_id, stripe_customer_id, price_id, product_id, status, paid_macs, created_at, updated_at)
     VALUES ($1, $2, 'acct_test', 'cus_test', 'price_test', 'prod_test', 'active', ${paidMacs}, now(), now())`,
    [`sub_${crypto.randomUUID()}`, orgId],
  )
}

test('free binds one iPhone; Pro takes any iPhone on its paid Mac', async () => {
  const { user, session } = await newAccount()
  const lines = [
    await check(session.token, 'iPhone A', 'studio'),
    await check(session.token, 'iPhone A', 'laptop'),
    await check(session.token, 'iPhone B', 'studio'),
  ]
  await subscribe(user.id, 1)
  lines.push(
    await check(session.token, 'iPhone B', 'studio'),
    await check(session.token, 'iPhone C', 'studio'),
    await check(session.token, 'iPhone C', 'laptop'),
    await check(session.token, 'iPhone A', 'laptop'),
  )
  expect('\n' + lines.join('\n')).toMatchInlineSnapshot(`
    "
    iPhone A on studio: free allowed
    iPhone A on laptop: free allowed
    iPhone B on studio: free refused | The free plan covers one iPhone: iPhone A. Remove it on the dashboard to switch, or subscribe to Pro ($99/month per Mac) for unlimited iPhones.
    iPhone B on studio: pro allowed
    iPhone C on studio: pro allowed
    iPhone C on laptop: pro refused | laptop is not a paid Mac: the plan pays for 1 Mac (studio). Here only the free iPhone (iPhone A) can be leased. Add a Mac in billing, or remove one on the dashboard.
    iPhone A on laptop: pro allowed"
  `)
})

test('virtual iPhones: the add-on decides per Mac, and gates the template manifest', async () => {
  const { user, session } = await newAccount()
  const templateId = '974090a96840'
  await runtime.env.RELEASES.put(`templates/${templateId}.json`, JSON.stringify({ id: templateId, chunks: [] }))
  const manifest = async (token: string | null, template = templateId) => {
    const response = await runtime.worker.fetch(`/api/cli/virtual-templates/${template}`, { headers: token ? { authorization: `Bearer ${token}` } : {} })
    const text = await response.text()
    return `manifest ${template}: ${response.status} ${text.replace(/https?:\/\/[^/]+/, '<origin>')}`
  }
  const runtimeFile = 'vm-runtime-3.1.1-74-8382b1d1.zip'
  await runtime.env.RELEASES.put(runtimeFile, 'zip bytes')
  const runtimeZip = async (token: string | null, file = runtimeFile, path = '/api/cli/virtual-runtimes/') => {
    const response = await runtime.worker.fetch(`${path}${file}`, { headers: token ? { authorization: `Bearer ${token}` } : {} })
    const text = await response.text()
    const type = response.status === 200 ? ` ${response.headers.get('content-type')} ${response.headers.get('content-length')} bytes:` : ''
    return `runtime ${path}${file}: ${response.status}${type} ${text.replace(/https?:\/\/[^/]+/, '<origin>').slice(0, 80)}`
  }
  const addon = async (status: string, paidMacs = 1) => {
    await runtime.sql(
      `INSERT INTO subscription (subscription_id, org_id, stripe_account_id, stripe_customer_id, price_id, product_id, status, paid_macs, kind, current_period_end, created_at, updated_at)
       VALUES ('sub_addon_' || $1, $1, 'acct_test', 'cus_test', 'price_addon', 'prod_addon', $2, ${paidMacs}, 'virtual_iphone', now() + interval '7 days', now(), now())
       ON CONFLICT (subscription_id) DO UPDATE SET status = excluded.status, paid_macs = excluded.paid_macs`,
      [user.id, status],
    )
  }
  const lines = [
    await manifest(null),
    await check(session.token, 'iPhone A', 'studio'),
    await check(session.token, 'vm-1', 'studio', 'virtual'),
    await manifest(session.token),
    await runtimeZip(null),
    await runtimeZip(session.token),
  ]
  await addon('trialing')
  lines.push(
    await check(session.token, 'vm-1', 'studio', 'virtual'),
    await check(session.token, 'vm-2', 'studio', 'virtual'),
    await check(session.token, 'iPhone B', 'studio'),
    await check(session.token, 'vm-3', 'laptop', 'virtual'),
    await manifest(session.token),
    await manifest(session.token, 'aaaaaaaaaaaa'),
    await manifest(session.token, '..%2Fsecret'),
    await runtimeZip(session.token),
    await runtimeZip(session.token, 'vm-runtime-9.9.9-1-aaaa.zip'),
    await runtimeZip(session.token, 'templates%2F974090a96840.json'),
    await runtimeZip(null, runtimeFile, '/releases/'),
  )
  await addon('canceled')
  lines.push(await check(session.token, 'vm-1', 'studio', 'virtual'), await manifest(session.token), await runtimeZip(session.token))
  await addon('active', 2)
  lines.push(await check(session.token, 'vm-3', 'laptop', 'virtual'), await manifest(session.token))
  lines.push(...(await runtime.sql(`SELECT kind, slot FROM org_device WHERE org_id = $1 ORDER BY kind, slot`, [user.id])).map((row) => `bound ${row.kind}@${row.slot}`))
  expect('\n' + lines.join('\n')).toMatchInlineSnapshot(`
    "
    manifest 974090a96840: 401 {"message":"unauthorized"}
    iPhone A on studio: free allowed
    vm-1 on studio: free refused | Virtual iPhones need the virtual iPhone add-on ($99/month per Mac, a first subscription starts with 7 days free). Subscribe to use them on studio. -> /virtual-iphones/subscribe
    manifest 974090a96840: 402 {"message":"Virtual iPhones need the virtual iPhone add-on ($99/month per Mac, a first subscription starts with 7 days free). Subscribe to use them. <origin>/virtual-iphones/subscribe"}
    runtime /api/cli/virtual-runtimes/vm-runtime-3.1.1-74-8382b1d1.zip: 401 {"message":"unauthorized"}
    runtime /api/cli/virtual-runtimes/vm-runtime-3.1.1-74-8382b1d1.zip: 402 {"message":"Virtual iPhones need the virtual iPhone add-on ($99/month per Mac, a
    vm-1 on studio: free allowed -> /virtual-iphones/subscribe
    vm-2 on studio: free allowed -> /virtual-iphones/subscribe
    iPhone B on studio: free refused | The free plan covers one iPhone: iPhone A. Remove it on the dashboard to switch, or subscribe to Pro ($99/month per Mac) for unlimited iPhones.
    vm-3 on laptop: free refused | laptop is not in the virtual iPhone add-on: it pays for 1 Mac (studio). Add a Mac to the add-on in billing, or remove one on the dashboard. -> /virtual-iphones/subscribe
    manifest 974090a96840: 200 {"id":"974090a96840","chunks":[]}
    manifest aaaaaaaaaaaa: 404 {"message":"no virtual iPhone template aaaaaaaaaaaa"}
    manifest ..%2Fsecret: 400 {"message":"invalid template id"}
    runtime /api/cli/virtual-runtimes/vm-runtime-3.1.1-74-8382b1d1.zip: 200 application/zip 9 bytes: zip bytes
    runtime /api/cli/virtual-runtimes/vm-runtime-9.9.9-1-aaaa.zip: 404 {"message":"no virtual iPhone runtime vm-runtime-9.9.9-1-aaaa.zip"}
    runtime /api/cli/virtual-runtimes/templates%2F974090a96840.json: 400 {"message":"invalid runtime file name"}
    runtime /releases/vm-runtime-3.1.1-74-8382b1d1.zip: 404 Not Found
    vm-1 on studio: free refused | Virtual iPhones need the virtual iPhone add-on, and it is not active on this account (the trial or the subscription ended). Subscribe ($99/month per Mac) to use them on studio. -> /virtual-iphones/subscribe
    manifest 974090a96840: 402 {"message":"Virtual iPhones need the virtual iPhone add-on, and it is not active on this account (the trial or the subscription ended). Subscribe ($99/month per Mac) to use them. <origin>/virtual-iphones/subscribe"}
    runtime /api/cli/virtual-runtimes/vm-runtime-3.1.1-74-8382b1d1.zip: 402 {"message":"Virtual iPhones need the virtual iPhone add-on, and it is not active
    vm-3 on laptop: free allowed -> /virtual-iphones/subscribe
    manifest 974090a96840: 200 {"id":"974090a96840","chunks":[]}
    bound phone@0
    bound virtual_mac@0
    bound virtual_mac@1"
  `)
})

test('free task prompts: the 11th this month gets 402 with the subscribe link, and is not counted', async () => {
  const { user, session } = await newAccount()
  // Last month's prompt does not count; ten this month use up the free ones.
  await runtime.sql(`INSERT INTO task_run (task_run_id, org_id, task_id, created_at) VALUES ($1, $2, 'old', date_trunc('month', now()) - interval '1 day')`, [crypto.randomUUID(), user.id])
  for (let i = 0; i < 10; i++) {
    await runtime.sql(`INSERT INTO task_run (task_run_id, org_id, task_id, created_at) VALUES ($1, $2, 'used', now())`, [crypto.randomUUID(), user.id])
  }
  const response = await runtime.worker.fetch('/api/cli/tasks', {
    method: 'POST',
    headers: { authorization: `Bearer ${session.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'task-over-limit', lease: 'studio:7', messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Open Settings' }] }] }),
  })
  const body = await response.json() as { message: string }
  expect(`${response.status} ${body.message.replace(/reset on [^)]+/, 'reset on <date>').replace(/https?:\/\/[^/]+/, '<origin>')}`).toMatchInlineSnapshot(`"402 The free plan includes 10 phone tasks per month, and this month's are used up (they reset on <date>). Subscribe to Pro ($99/month per Mac) for unlimited tasks: <origin>/subscribe"`)
  expect(await runtime.sql(`SELECT count(*)::int AS n FROM task_run WHERE org_id = $1`, [user.id])).toEqual([{ n: 11 }])
})

test('two Macs racing for the last paid slot: exactly one wins', async () => {
  const { user, session } = await newAccount()
  // The free iPhone is taken first, so the loser has no fallback.
  expect(await check(session.token, 'iPhone A', 'mini')).toContain('allowed')
  await subscribe(user.id, 1)
  const results = await Promise.all([
    check(session.token, 'iPhone B', 'mac-1'),
    check(session.token, 'iPhone C', 'mac-2'),
  ])
  expect(results.filter((r) => r.includes(': pro allowed'))).toHaveLength(1)
  const macs = await runtime.sql(`SELECT slot FROM org_device WHERE org_id = $1 AND kind = 'mac'`, [user.id])
  expect(macs).toEqual([{ slot: 0 }])
})

test('accounts without an invite cannot rent, and USB accounts do not require cloud tables or Stripe', async () => {
  const { user, session } = await newAccount()
  await runtime.sql('ALTER TABLE cloud_phone RENAME TO cloud_phone_unavailable')
  try {
    const headers = { authorization: `Bearer ${session.token}` }
    const checkout = await runtime.worker.fetch('/__test/cloud-checkout', { headers })
    expect(checkout.status, await checkout.clone().text()).toBe(200)
    expect(await checkout.json()).toBeNull()
    expect(await check(session.token, 'USB A', 'studio')).toBe('USB A on studio: free allowed')
    await subscribe(user.id, 1)
    expect(await check(session.token, 'USB B', 'studio')).toBe('USB B on studio: pro allowed')
    const macs = await runtime.worker.fetch('/macs', { headers })
    expect(macs.status, await macs.clone().text()).toBe(200)
    expect(await macs.json()).toEqual({ macs: [] })
  } finally {
    await runtime.sql('ALTER TABLE cloud_phone_unavailable RENAME TO cloud_phone')
  }
  const phoneId = `cph_${crypto.randomUUID()}`
  await runtime.sql('INSERT INTO cloud_phone (cloud_phone_id, org_id, name, template, created_at, updated_at) VALUES ($1, $2, $3, $4, now(), now())', [phoneId, user.id, 'Pending phone', 'test'])
  const other = await newAccount()
  for (const account of [session, other.session]) {
    const checkout = await runtime.worker.fetch(`/__test/cloud-checkout?phone=${phoneId}`, { headers: { authorization: `Bearer ${account.token}` } })
    expect(checkout.status, await checkout.clone().text()).toBe(200)
    expect(await checkout.json()).toBeNull()
  }
  expect(await runtime.sql('SELECT count(*)::int AS n FROM stripe_customer WHERE org_id = $1', [user.id])).toEqual([{ n: 0 }])
  await runtime.sql(`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at) VALUES ('cloud-admin-test', 'Operator', 'operator@example.com', true, now(), now())`)
  const operator = await (await runtime.worker.fetch('/__test/session?userId=cloud-admin-test', { method: 'POST' })).json() as { session: { token: string } }
  for (const [token, open] of [[session.token, false], [operator.session.token, true]] as const) {
    const policy = await runtime.worker.fetch('/__test/cloud-sales?userId=cloud-admin-test', { headers: { authorization: `Bearer ${token}` } })
    expect(await policy.json()).toEqual({ open })
  }
})

test('an invited email can rent cloud iPhones, and only with a verified email', async () => {
  const { user, session } = await newAccount()
  const mayRent = async () => (await (await runtime.worker.fetch('/__test/cloud-sales', { headers: { authorization: `Bearer ${session.token}` } })).json() as { open: boolean }).open
  const access = async (action: 'join' | 'invite' | 'remove', email: string) =>
    (await runtime.worker.fetch(`/__test/cloud-access?do=${action}&email=${encodeURIComponent(email)}`)).json()
  const email = `invited-${crypto.randomUUID()}@example.com`
  // The account keeps the case of its sign-in; the invite is matched without it.
  await runtime.sql('UPDATE "user" SET email = $2, email_verified = true WHERE id = $1', [user.id, email.replace('invited', 'Invited')])

  expect(await access('join', email)).toEqual({ requested: [email], invited: [] })
  expect(await mayRent()).toBe(false)
  expect(await access('invite', email.toUpperCase())).toEqual({ requested: [], invited: [email] })
  expect(await mayRent()).toBe(true)
  await runtime.sql('UPDATE "user" SET email_verified = false WHERE id = $1', [user.id])
  expect(await mayRent()).toBe(false)
  await runtime.sql('UPDATE "user" SET email_verified = true WHERE id = $1', [user.id])
  // A person who asked goes back to waiting; one who did not is forgotten.
  expect(await access('remove', email)).toEqual({ requested: [email], invited: [] })
  expect(await mayRent()).toBe(false)
  await access('invite', 'other@example.com')
  expect(await access('remove', 'other@example.com')).toEqual({ requested: [email], invited: [] })
})
