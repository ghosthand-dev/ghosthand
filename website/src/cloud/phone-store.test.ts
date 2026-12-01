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
