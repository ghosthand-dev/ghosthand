import crypto from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startTestRuntime } from '../test-runtime.ts'

let runtime: Awaited<ReturnType<typeof startTestRuntime>>
beforeAll(async () => { runtime = await startTestRuntime() })
afterAll(async () => { await runtime?.close() })

test('Store credentials bind a current phone, org and environment; revocation survives bootstrap', async () => {
  const identity = await (await runtime.worker.fetch('/__test/session', { method: 'POST' })).json() as { user: { id: string }; session: { token: string } }
  const orgId = identity.user.id
  const phoneId = 'cph_store_auth_test'
  await runtime.sql("INSERT INTO cloud_host (slug, environment, address, slots, last_seen_at, created_at) VALUES ('store-test', 'test', '127.0.0.1:1', 1, now(), now())")
  await runtime.sql("INSERT INTO subscription (subscription_id, org_id, stripe_account_id, stripe_customer_id, price_id, product_id, status, kind, created_at, updated_at) VALUES ('store-sub', $1, 'test', 'test', 'test', 'test', 'active', 'cloud_phone', now(), now())", [orgId])
  await runtime.sql("INSERT INTO cloud_phone (cloud_phone_id, org_id, name, subscription_id, template, host_slug, state, created_at, updated_at) VALUES ($1, $2, 'Store test', 'store-sub', 'test', 'store-test', 'running', now(), now())", [phoneId, orgId])
  const bootstraps = await Promise.all(Array.from({ length: 4 }, () => runtime.worker.fetch(`/__test/store-bootstrap?phone=${phoneId}&org=${orgId}`)))
  expect(bootstraps.map((response) => response.status)).toEqual([200, 200, 200, 200])
  const rows = await runtime.sql('SELECT phone_credential_id FROM cloud_phone WHERE cloud_phone_id = $1', [phoneId])
  expect(rows).toHaveLength(1)
  const credentialId = String(rows[0]!.phone_credential_id)
  expect(credentialId).toMatch(/^[a-f0-9-]{36}$/)
  const sign = (owner = orgId, id = credentialId) => `ghs_${phoneId}.${crypto.createHmac('sha256', runtime.env.BETTER_AUTH_SECRET).update(JSON.stringify(['ghosthand-cloud-phone', 1, 'test', new URL(runtime.baseUrl).origin, phoneId, owner, id])).digest('hex')}`
  const auth = (token = sign()) => runtime.worker.fetch('/__test/store-authorize', { headers: { authorization: `Bearer ${token}` } })
  expect(await (await auth()).json()).toEqual({ phoneId })
  expect((await auth(sign('another-org'))).status).toBe(401)
  expect((await auth(`${sign().slice(0, -1)}z`)).status).toBe(401)
  expect((await auth(identity.session.token)).status).toBe(401)
  const other = await (await runtime.worker.fetch('/__test/session', { method: 'POST' })).json() as { user: { id: string }; session: { token: string } }
  await runtime.sql("UPDATE cloud_host SET environment = 'production' WHERE slug = 'store-test'")
  expect((await auth()).status).toBe(409)
  await runtime.sql("UPDATE cloud_host SET environment = 'test' WHERE slug = 'store-test'")
  await runtime.sql("UPDATE subscription SET status = 'canceled' WHERE subscription_id = 'store-sub'")
  expect((await auth()).status).toBe(402)
  await runtime.sql("UPDATE subscription SET status = 'active' WHERE subscription_id = 'store-sub'")
  await runtime.sql("UPDATE cloud_phone SET state = 'stopped' WHERE cloud_phone_id = $1", [phoneId])
  expect((await auth()).status).toBe(409)
  await runtime.sql("UPDATE cloud_phone SET state = 'running' WHERE cloud_phone_id = $1", [phoneId])
  const revoke = (token: string) => runtime.worker.fetch(`/api/phone-store/credentials/${phoneId}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } })
  const cookieSignature = crypto.createHmac('sha256', runtime.env.BETTER_AUTH_SECRET).update(identity.session.token).digest('base64')
  const cookie = `better-auth.session_token=${encodeURIComponent(`${identity.session.token}.${cookieSignature}`)}`
  expect((await runtime.worker.fetch(`/api/phone-store/credentials/${phoneId}`, { method: 'DELETE', headers: { cookie, authorization: 'Bearer invalid.signature' } })).status).toBe(401)
  expect((await revoke(sign())).status).toBe(401)
  expect((await revoke(other.session.token)).status).toBe(404)
  expect((await revoke(identity.session.token)).status).toBe(200)
  expect((await auth()).status).toBe(401)
  const bootstrap = await runtime.worker.fetch(`/__test/store-bootstrap?phone=${phoneId}&org=${orgId}`)
  expect(bootstrap.status).toBe(200)
  expect((await auth()).status).toBe(401)
  expect(await runtime.sql('SELECT phone_credential_id FROM cloud_phone WHERE cloud_phone_id = $1', [phoneId])).toEqual([{ phone_credential_id: null }])
  const reissue = await runtime.worker.fetch(`/api/phone-store/credentials/${phoneId}`, { method: 'POST', headers: { authorization: `Bearer ${identity.session.token}` } })
  expect(reissue.status).toBe(200)
  const [replacement] = await runtime.sql('SELECT phone_credential_id FROM cloud_phone WHERE cloud_phone_id = $1', [phoneId])
  expect(replacement!.phone_credential_id).not.toBe(credentialId)
  const replacementToken = sign(orgId, replacement!.phone_credential_id as string)
  expect((await auth()).status).toBe(401)
  expect((await auth(replacementToken)).status).toBe(200)
  await runtime.sql('UPDATE cloud_phone SET org_id = $1 WHERE cloud_phone_id = $2', [orgId, phoneId])
  expect((await auth(replacementToken)).status).toBe(200)
  await Promise.all(Array.from({ length: 4 }, () => runtime.worker.fetch(`/__test/store-bootstrap?phone=${phoneId}&org=${orgId}`)))
  expect(await runtime.sql('SELECT phone_credential_id FROM cloud_phone WHERE cloud_phone_id = $1', [phoneId])).toEqual([replacement])
  await runtime.sql('UPDATE cloud_phone SET org_id = $1 WHERE cloud_phone_id = $2', [other.user.id, phoneId])
  expect((await auth(replacementToken)).status).toBe(401)
  await runtime.sql('UPDATE cloud_phone SET org_id = $1 WHERE cloud_phone_id = $2', [orgId, phoneId])
  expect((await auth(replacementToken)).status).toBe(401)
  expect(await runtime.sql('SELECT * FROM cloud_lease WHERE cloud_phone_id = $1', [phoneId])).toEqual([])
})

test('a virtual iPhone token follows its Mac session and the add-on; Store calls reach the Mac without a lease', async () => {
  const newSession = async (userId?: string) => await (await runtime.worker.fetch(`/__test/session${userId ? `?userId=${userId}` : ''}`, { method: 'POST' })).json() as { user: { id: string }; session: { id: string; token: string } }
  const owner = await newSession()
  const orgId = owner.user.id
  // A signed-in Mac on the tunnel that answers the daemon's Store routes and records them.
  const upstream = await runtime.worker.fetch('/tunnel/upstream', {
    headers: { upgrade: 'websocket', authorization: `Bearer ${owner.session.token}`, 'user-agent': 'ghosthand/test (Studio)' },
  })
  const socket = upstream.webSocket!
  socket.accept()
  const calls: string[] = []
  const accepted = new Promise<void>((resolve) => socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data)) as { type: string; id: string; method: string; path: string }
    if (message.type === 'accepted') resolve()
    if (message.type !== 'request') return
    calls.push(`${message.method} ${message.path}`)
    const apps = message.path === '/v1/phones/vm-1/store/apps'
    const body = apps ? { apps: [{ bundleId: 'com.zhiliaoapp.musically', name: 'TikTok', version: '40.1.0' }] } : { code: 'not-found', detail: 'no such virtual iPhone' }
    socket.send(JSON.stringify({ type: 'response', id: message.id, status: apps ? 200 : 404, headers: { 'content-type': 'application/json' } }))
    socket.send(JSON.stringify({ type: 'chunk', id: message.id, data: Buffer.from(JSON.stringify(body)).toString('base64') }))
    socket.send(JSON.stringify({ type: 'end', id: message.id }))
  }))
  await accepted

  const mac = { id: crypto.createHash('sha256').update('ghosthand-device:studio').digest('hex'), name: 'Studio' }
  const mint = async (sessionToken: string, phone = 'vm-1') => {
    const response = await runtime.worker.fetch(`/api/cli/virtual-phones/${encodeURIComponent(phone)}/store-token`, {
      method: 'POST', headers: { authorization: `Bearer ${sessionToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ mac }),
    })
    const body = await response.json() as { token?: string; apiUrl?: string; message?: string }
    return { status: response.status, ...body }
  }
  const store = async (token: string, path = '/__test/store-authorize') => {
    const response = await runtime.worker.fetch(path, { headers: { authorization: `Bearer ${token}` } })
    return `${response.status} ${await response.text()}`
  }
  const addon = (status: string) => runtime.sql(
    `INSERT INTO subscription (subscription_id, org_id, stripe_account_id, stripe_customer_id, price_id, product_id, status, paid_macs, kind, current_period_end, created_at, updated_at)
     VALUES ('sub_vph_' || $1, $1, 'test', 'test', 'test', 'test', $2, 1, 'virtual_iphone', now() + interval '7 days', now(), now())
     ON CONFLICT (subscription_id) DO UPDATE SET status = excluded.status`,
    [orgId, status],
  )

  const lines = [`no add-on: ${JSON.stringify(await mint(owner.session.token))}`]
  await addon('trialing')
  const minted = await mint(owner.session.token)
  expect(minted.apiUrl).toBe(new URL(runtime.baseUrl).origin)
  const token = minted.token!
  const [claims, signature] = token.slice('ghs_vph_'.length).split('.')
  const otherPhone = Buffer.from(Buffer.from(claims!, 'base64url').toString().replace('"vm-1"', '"vm-2"')).toString('base64url')
  lines.push(
    `authorize: ${await store(token)}`,
    `installed: ${await store(token, '/api/phone-store/installed')}`,
    `claims changed: ${await store(`ghs_vph_${otherPhone}.${signature}`)}`,
    `bad phone id: ${JSON.stringify(await mint(owner.session.token, 'vm 1'))}`,
    `no session: ${JSON.stringify(await mint('not-a-session'))}`,
  )
  // Removed on the dashboard: the free slot is not taken by an old token, only by a new one.
  await runtime.sql("DELETE FROM org_device WHERE org_id = $1 AND kind = 'virtual_mac'", [orgId])
  lines.push(`Mac removed: ${await store(token)}`)
  const reminted = (await mint(owner.session.token)).token!
  lines.push(`after remint: ${await store(reminted)}`, `old token again: ${await store(token)}`)
  await addon('canceled')
  lines.push(`add-on ended: ${await store(token)}`, `mint after end: ${JSON.stringify(await mint(owner.session.token))}`)
  await addon('active')
  // Another session of the same account, never on the tunnel: its Mac is offline.
  const offline = await newSession(orgId)
  const offlineToken = (await mint(offline.session.token)).token!
  lines.push(`Mac offline: ${await store(offlineToken)}`)
  const stranger = await newSession()
  await runtime.sql('UPDATE session SET user_id = $1 WHERE id = $2', [stranger.user.id, offline.session.id])
  lines.push(`session now of another account: ${await store(offlineToken)}`)
  await runtime.sql('DELETE FROM session WHERE id = $1', [owner.session.id])
  lines.push(`Mac signed out: ${await store(token)}`, `calls: ${calls.join(', ')}`)
  socket.close()
  expect('\n' + lines.join('\n').replaceAll(new URL(runtime.baseUrl).origin, '<origin>')).toMatchInlineSnapshot(`
    "
    no add-on: {"status":402,"message":"Virtual iPhones need the virtual iPhone add-on ($99/month per Mac, a first subscription starts with 7 days free). Subscribe to use them on Studio."}
    authorize: 200 {"phoneId":"vm-1"}
    installed: 200 {"apps":[{"bundleId":"com.zhiliaoapp.musically","version":"40.1.0"}]}
    claims changed: 401 {"code":"store-unlinked","detail":"Store access changed. Sign the Mac in to ghosthand again, then acquire this iPhone to reconnect.","message":"Store access changed. Sign the Mac in to ghosthand again, then acquire this iPhone to reconnect."}
    bad phone id: {"status":400,"message":"invalid virtual iPhone id"}
    no session: {"status":401,"message":"unauthorized"}
    Mac removed: 402 {"code":"subscription-required","detail":"Virtual iPhones on this Mac need the virtual iPhone add-on. Manage it on ghosthand.dev/dashboard.","message":"Virtual iPhones on this Mac need the virtual iPhone add-on. Manage it on ghosthand.dev/dashboard."}
    after remint: 200 {"phoneId":"vm-1"}
    old token again: 200 {"phoneId":"vm-1"}
    add-on ended: 402 {"code":"subscription-required","detail":"Virtual iPhones on this Mac need the virtual iPhone add-on. Manage it on ghosthand.dev/dashboard.","message":"Virtual iPhones on this Mac need the virtual iPhone add-on. Manage it on ghosthand.dev/dashboard."}
    mint after end: {"status":402,"message":"Virtual iPhones need the virtual iPhone add-on, and it is not active on this account (the trial or the subscription ended). Subscribe ($99/month per Mac) to use them on Studio."}
    Mac offline: 409 {"code":"phone-offline","detail":"The Mac of this iPhone is not connected to ghosthand.dev. Try again in a minute.","message":"The Mac of this iPhone is not connected to ghosthand.dev. Try again in a minute."}
    session now of another account: 401 {"code":"store-unlinked","detail":"Store access changed. Sign the Mac in to ghosthand again, then acquire this iPhone to reconnect.","message":"Store access changed. Sign the Mac in to ghosthand again, then acquire this iPhone to reconnect."}
    Mac signed out: 401 {"code":"store-unlinked","detail":"Store access changed. Sign the Mac in to ghosthand again, then acquire this iPhone to reconnect.","message":"Store access changed. Sign the Mac in to ghosthand again, then acquire this iPhone to reconnect."}
    calls: GET /v1/phones/vm-1/store/apps"
  `)
})
