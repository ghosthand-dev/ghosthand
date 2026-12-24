import { afterAll, beforeAll, expect, test } from 'vitest'
import { startTestRuntime } from './test-runtime.ts'
import crypto from 'node:crypto'
import dedent from 'string-dedent'
import { z } from 'zod'

const DAY_MS = 86_400_000

let runtime: Awaited<ReturnType<typeof startTestRuntime>>
beforeAll(async () => { runtime = await startTestRuntime() })
afterAll(async () => { await runtime?.close() })

async function session() {
  const response = await runtime.worker.fetch('/__test/session', { method: 'POST' })
  expect(response.status).toBe(200)
  return await response.json() as { user: { id: string }; session: { id: string; token: string } }
}

async function connect(token: string) {
  const response = await runtime.worker.fetch('/tunnel/upstream', {
    headers: { upgrade: 'websocket', authorization: `Bearer ${token}`, 'user-agent': 'ghosthand/test (Studio)' },
  })
  expect(response.status).toBe(101)
  const socket = response.webSocket!
  socket.accept()
  return socket
}

async function oauth({ identity, clientId = crypto.randomUUID() }: { identity: Awaited<ReturnType<typeof session>>; clientId?: string }) {
  const redirectUri = 'http://127.0.0.1:8765/callback'
  await runtime.sql(dedent`
    INSERT INTO oauth_client
      (id, client_id, redirect_uris, grant_types, response_types, token_endpoint_auth_method, skip_consent, scopes)
      VALUES ($1, $2, $3, $4, $5, 'none', true, $6)
      ON CONFLICT DO NOTHING
  `, [clientId, clientId, [redirectUri], ['authorization_code', 'refresh_token'], ['code'], ['openid', 'offline_access']])
  const resource = new URL('/mcp', runtime.baseUrl).href
  // Auth initialization seeds the real resource before the client-resource link.
  await runtime.worker.fetch('/api/auth/get-session')
  await runtime.sql('INSERT INTO oauth_client_resource (id, client_id, resource_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [crypto.randomUUID(), clientId, resource])
  const verifier = crypto.randomBytes(32).toString('base64url')
  const query = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid offline_access',
    resource, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  })
  const authorize = await runtime.worker.fetch(`/api/auth/oauth2/authorize?${query}`, {
    headers: { authorization: `Bearer ${identity.session.token}` }, redirect: 'manual',
  })
  expect(authorize.status, await authorize.clone().text()).toBe(200)
  const { url } = await authorize.json() as { url: string }
  const code = new URL(url).searchParams.get('code')!
  expect(code).toBeTruthy()
  const response = await runtime.worker.fetch('/api/auth/oauth2/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri, client_id: clientId }),
  })
  expect(response.status, await response.clone().text()).toBe(200)
  return { clientId, ...await response.json() as { access_token: string; refresh_token: string } }
}

async function mcp(token: string) {
  return runtime.worker.fetch('/mcp', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  })
}

test('standard sign-out removes the connected Mac, including after hibernation', async () => {
  const identity = await session()
  const socket = await connect(identity.session.token)
  await runtime.worker.evictDurableObject('GHOSTHAND_HUB', { name: identity.user.id, webSockets: 'hibernate' })
  const signedOut = await runtime.worker.fetch('/api/auth/sign-out', {
    method: 'POST', headers: { authorization: `Bearer ${identity.session.token}`, 'content-type': 'application/json' }, body: '{}',
  })
  expect(signedOut.status).toBe(200)
  const hub = runtime.env.GHOSTHAND_HUB.get(runtime.env.GHOSTHAND_HUB.idFromName(identity.user.id))
  expect(await hub.macs()).toEqual([])
  socket.close()
})

test('MCP checks grant revocation, disabled clients and ended sessions against Better Auth', async () => {
  const identity = await session()
  const grant = await oauth({ identity })
  const first = await mcp(grant.access_token)
  expect(first.status).toBe(200)
  // The connector logo in MCP clients, on this site.
  const { result } = await first.json() as { result: { serverInfo: { icons: { src: string }[] } } }
  expect(result.serverInfo.icons[0]!.src).toBe(new URL('/favicon.png', runtime.baseUrl).href)
  await runtime.sql('UPDATE oauth_client SET disabled = true WHERE client_id = $1', [grant.clientId])
  const disabled = await mcp(grant.access_token)
  expect(disabled.status).toBe(401)
  expect(disabled.headers.get('www-authenticate')).toContain('oauth-protected-resource')
  await runtime.sql('UPDATE oauth_client SET disabled = false WHERE client_id = $1', [grant.clientId])
  expect((await mcp(grant.access_token)).status).toBe(200)
  const revoked = await runtime.worker.fetch('/api/auth/oauth2/revoke', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: grant.clientId, token: grant.refresh_token, token_type_hint: 'refresh_token' }),
  })
  expect(revoked.status, await revoked.clone().text()).toBe(200)
  expect((await mcp(grant.access_token)).status).toBe(401)

  const next = await oauth({ identity })
  expect((await mcp(next.access_token)).status).toBe(200)
  const revokeAccess = await runtime.worker.fetch('/api/auth/oauth2/revoke', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: next.clientId, token: next.access_token, token_type_hint: 'access_token' }),
  })
  expect(revokeAccess.status).toBe(200)
  expect((await mcp(next.access_token)).status).toBe(401)

  const final = await oauth({ identity })
  expect((await mcp(final.access_token)).status).toBe(200)
  const otherResponse = await runtime.worker.fetch(`/__test/session?userId=${identity.user.id}`, { method: 'POST' })
  const other = await otherResponse.json() as Awaited<ReturnType<typeof session>>
  const sibling = await oauth({ identity: other, clientId: final.clientId })
  await runtime.worker.fetch('/api/cli/logout', { method: 'POST', headers: { authorization: `Bearer ${identity.session.token}` } })
  expect((await mcp(final.access_token)).status).toBe(401)
  const refreshed = await runtime.worker.fetch('/api/auth/oauth2/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: final.clientId, refresh_token: final.refresh_token }),
  })
  expect(refreshed.status).toBe(400)
  expect(await refreshed.json()).toMatchObject({ error: 'invalid_grant' })
  expect((await mcp(sibling.access_token)).status).toBe(200)
})

test('session deadline alarms survive hibernation and honor renewed sessions', async () => {
  const identity = await session()
  const socket = await connect(identity.session.token)
  const renewedExpiry = Date.now() + DAY_MS
  await runtime.sql('UPDATE session SET expires_at = $1 WHERE id = $2', [new Date(renewedExpiry), identity.session.id])
  await runtime.worker.evictDurableObject('GHOSTHAND_HUB', { name: identity.user.id, webSockets: 'hibernate' })
  const renewed = await runtime.worker.fetch(`/__test/expire?org=${identity.user.id}`)
  expect(await renewed.json()).toMatchObject({ deadline: renewedExpiry, macs: [{ sessionId: identity.session.id, online: true }] })
  await runtime.sql('UPDATE session SET expires_at = $1 WHERE id = $2', [new Date(Date.now() - 1), identity.session.id])
  const expired = await runtime.worker.fetch(`/__test/expire?org=${identity.user.id}`)
  expect(await expired.json()).toEqual({ deadline: null, macs: [] })
  const reconnect = await runtime.worker.fetch('/tunnel/upstream', {
    headers: { upgrade: 'websocket', authorization: `Bearer ${identity.session.token}` },
  })
  expect(reconnect.status).toBe(401)
  socket.close()
})

test('a concurrent connect cannot restore a signed-out session', async () => {
  const identity = await session()
  const [connection, revoked] = await Promise.all([
    runtime.worker.fetch('/tunnel/upstream', { headers: { upgrade: 'websocket', authorization: `Bearer ${identity.session.token}` } }),
    runtime.worker.fetch('/api/auth/sign-out', {
      method: 'POST', headers: { authorization: `Bearer ${identity.session.token}`, 'content-type': 'application/json' }, body: '{}',
    }),
  ])
  expect(revoked.status).toBe(200)
  expect([101, 401]).toContain(connection.status)
  const hub = runtime.env.GHOSTHAND_HUB.get(runtime.env.GHOSTHAND_HUB.idFromName(identity.user.id))
  expect(await hub.macs()).toEqual([])
  if (connection.webSocket) { connection.webSocket.accept(); connection.webSocket.close() }
})

test('cached session data cannot reconnect or call the API after revocation', async () => {
  const identity = await session()
  const current = await runtime.worker.fetch('/api/auth/get-session', { headers: { authorization: `Bearer ${identity.session.token}` } })
  const cookie = current.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ')
  expect(cookie).toContain('session_data=')
  const headers = { cookie, authorization: `Bearer ${identity.session.token}` }
  expect((await runtime.worker.fetch('/macs', { headers })).status).toBe(200)
  const revoked = await runtime.worker.fetch('/api/auth/sign-out', {
    method: 'POST', headers: { authorization: `Bearer ${identity.session.token}`, 'content-type': 'application/json' }, body: '{}',
  })
  expect(revoked.status).toBe(200)
  expect((await runtime.worker.fetch('/macs', { headers })).status).toBe(401)
  expect((await runtime.worker.fetch('/tunnel/upstream', { headers: { ...headers, upgrade: 'websocket' } })).status).toBe(401)
})

test('bulk session revocation closes every Mac session for that user', async () => {
  const identity = await session()
  const otherResponse = await runtime.worker.fetch(`/__test/session?userId=${identity.user.id}`, { method: 'POST' })
  const other = await otherResponse.json() as Awaited<ReturnType<typeof session>>
  const sockets = await Promise.all([connect(identity.session.token), connect(other.session.token)])
  const revoked = await runtime.worker.fetch('/api/auth/revoke-sessions', {
    method: 'POST', headers: { authorization: `Bearer ${identity.session.token}`, 'content-type': 'application/json' }, body: '{}',
  })
  expect(revoked.status).toBe(200)
  const hub = runtime.env.GHOSTHAND_HUB.get(runtime.env.GHOSTHAND_HUB.idFromName(identity.user.id))
  expect(await hub.macs()).toEqual([])
  sockets.forEach((socket) => socket.close())
})

test('dashboard sign-out retries hub cleanup after the session row is already gone', async () => {
  const mac = await session()
  const socket = await connect(mac.session.token)
  const browserResponse = await runtime.worker.fetch(`/__test/session?userId=${mac.user.id}`, { method: 'POST' })
  const browser = await browserResponse.json() as Awaited<ReturnType<typeof session>>
  // A failed delete.after RPC leaves this exact state: no row, but an open socket.
  await runtime.sql('DELETE FROM session WHERE id = $1', [mac.session.id])
  const response = await runtime.worker.fetch('/__test/sign-out-mac', {
    method: 'POST', headers: { authorization: `Bearer ${browser.session.token}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ sessionId: mac.session.id }), redirect: 'manual',
  })
  expect(response.headers.get('location')).toBe('/dashboard')
  const hub = runtime.env.GHOSTHAND_HUB.get(runtime.env.GHOSTHAND_HUB.idFromName(mac.user.id))
  expect(await hub.macs()).toEqual([])
  socket.close()
})

test('a Mac whose session row is gone is closed when another Mac connects, so its slug is free', async () => {
  const zombie = await session()
  const zombieSocket = await connect(zombie.session.token)
  const hub = runtime.env.GHOSTHAND_HUB.get(runtime.env.GHOSTHAND_HUB.idFromName(zombie.user.id))
  const socketStates = async () => await (await runtime.worker.fetch(`/__test/sockets?org=${zombie.user.id}&session=${zombie.session.id}`)).json() as number[]
  expect(await socketStates()).toEqual([WebSocket.OPEN])
  // A failed delete.after RPC leaves this state: no row, but an open socket.
  await runtime.sql('DELETE FROM session WHERE id = $1', [zombie.session.id])
  const otherResponse = await runtime.worker.fetch(`/__test/session?userId=${zombie.user.id}`, { method: 'POST' })
  const other = await otherResponse.json() as Awaited<ReturnType<typeof session>>
  const otherSocket = await connect(other.session.token)
  expect((await socketStates()).every((state) => state !== WebSocket.OPEN)).toBe(true)
  expect((await hub.macs()).map((mac) => [mac.sessionId === other.session.id, mac.slug])).toEqual([[true, 'studio']])
  zombieSocket.close()
  otherSocket.close()
})

test('the HTTP API accepts a session or a live API token', async () => {
  const identity = await session()
  const macs = (token: string) => runtime.worker.fetch('/macs', { headers: { authorization: `Bearer ${token}` } })
  const created = await runtime.worker.fetch('/api/cli/tokens', {
    method: 'POST', headers: { authorization: `Bearer ${identity.session.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'script' }),
  })
  const apiToken = await created.json() as { id: string; token: string }
  expect(apiToken.token.startsWith('ghk_')).toBe(true)
  expect((await macs(identity.session.token)).status).toBe(200)
  expect((await macs(apiToken.token)).status).toBe(200)
  expect((await macs('ghk_not-a-token')).status).toBe(401)
  const deleted = await runtime.worker.fetch(`/api/cli/tokens/${apiToken.id}`, {
    method: 'DELETE', headers: { authorization: `Bearer ${identity.session.token}` },
  })
  expect(deleted.status).toBe(200)
  expect((await macs(apiToken.token)).status).toBe(401)
})

test('a client without CIMD registers dynamically, asks for consent and calls MCP', async () => {
  const identity = await session()
  const metadata = await runtime.worker.fetch('/api/auth/.well-known/oauth-authorization-server')
  const { registration_endpoint } = await metadata.json() as { registration_endpoint?: string }
  expect(registration_endpoint).toBe(new URL('/api/auth/oauth2/register', runtime.baseUrl).href)
  // Clients omit application_type. Codex, OpenCode and mcp-remote use a loopback redirect, Cursor its own scheme.
  const register = (redirectUri: string) => runtime.worker.fetch(new URL(registration_endpoint!).pathname, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Claude', redirect_uris: [redirectUri], token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
    }),
  })
  const cursor = await register('cursor://anysphere.cursor-mcp/oauth/callback')
  expect(cursor.status, await cursor.clone().text()).toBe(201)
  const redirectUri = 'http://127.0.0.1:8766/callback'
  const registered = await register(redirectUri)
  expect(registered.status, await registered.clone().text()).toBe(201)
  const { client_id: clientId } = await registered.json() as { client_id: string }
  const [client] = await runtime.sql('SELECT skip_consent, user_id FROM oauth_client WHERE client_id = $1', [clientId])
  expect(client).toMatchObject({ skip_consent: null, user_id: null })

  const resource = new URL('/mcp', runtime.baseUrl).href
  const verifier = crypto.randomBytes(32).toString('base64url')
  const query = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid offline_access',
    resource, code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  })
  const authorize = await runtime.worker.fetch(`/api/auth/oauth2/authorize?${query}`, {
    headers: { authorization: `Bearer ${identity.session.token}` }, redirect: 'manual',
  })
  const { url: consentUrl } = await authorize.json() as { url: string }
  // A self-registered client never skips the consent page.
  expect(new URL(consentUrl, runtime.baseUrl).pathname).toBe('/consent')
  const consent = await runtime.worker.fetch('/api/auth/oauth2/consent', {
    method: 'POST', headers: { authorization: `Bearer ${identity.session.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ accept: true, oauth_query: new URL(consentUrl, runtime.baseUrl).search.slice(1) }),
  })
  expect(consent.status, await consent.clone().text()).toBe(200)
  const code = new URL((await consent.json() as { url: string }).url).searchParams.get('code')!
  const token = await runtime.worker.fetch('/api/auth/oauth2/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri, client_id: clientId }),
  })
  expect(token.status, await token.clone().text()).toBe(200)
  const { access_token } = await token.json() as { access_token: string }
  expect((await mcp(access_token)).status).toBe(200)
})

test('MCP requires its audience and an unexpired, session-bound access token', async () => {
  const identity = await session()
  const grant = await oauth({ identity })
  const [{ resources: original }] = await runtime.sql('SELECT resources FROM oauth_access_token WHERE client_id = $1', [grant.clientId])
  await runtime.sql('UPDATE oauth_access_token SET resources = NULL WHERE client_id = $1', [grant.clientId])
  expect((await mcp(grant.access_token)).status).toBe(401)
  await runtime.sql('UPDATE oauth_access_token SET resources = $1 WHERE client_id = $2', [original, grant.clientId])
  expect((await mcp(grant.access_token)).status).toBe(200)
  await runtime.sql('UPDATE session SET expires_at = $1 WHERE id = $2', [new Date(Date.now() - 1), identity.session.id])
  expect((await mcp(grant.access_token)).status).toBe(401)
  await runtime.sql('UPDATE session SET expires_at = $1 WHERE id = $2', [new Date(Date.now() + DAY_MS), identity.session.id])
  expect((await mcp(grant.access_token)).status).toBe(200)
  await runtime.sql('UPDATE oauth_access_token SET session_id = NULL WHERE client_id = $1', [grant.clientId])
  expect((await mcp(grant.access_token)).status).toBe(401)
  await runtime.sql('UPDATE oauth_access_token SET session_id = $1, expires_at = $2 WHERE client_id = $3', [identity.session.id, new Date(Date.now() - 1), grant.clientId])
  expect((await mcp(grant.access_token)).status).toBe(401)
  const missing = await runtime.worker.fetch('/mcp', { method: 'POST', body: '{}' })
  expect(missing.status).toBe(401)
  expect(missing.headers.get('www-authenticate')).toContain('oauth-protected-resource')
})

test('device login rejects unknown clients, surfaces slow_down and redeems once', async () => {
  const rejectedCode = await runtime.worker.fetch('/api/auth/device/code', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: 'unknown-cli' }),
  })
  expect(rejectedCode.status).toBe(400)
  expect(await rejectedCode.json()).toMatchObject({ error: 'invalid_client' })

  const rejectedToken = await runtime.worker.fetch('/api/auth/device/token', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: 'fake', client_id: 'unknown-cli' }),
  })
  expect(rejectedToken.status).toBe(400)
  expect(await rejectedToken.json()).toMatchObject({ error: 'invalid_client' })

  const started = await runtime.worker.fetch('/api/cli/login', { method: 'POST' })
  expect(started.status).toBe(200)
  const { deviceCode, userCode } = await started.json() as { deviceCode: string; userCode: string }

  const poll = (init?: { headers?: Record<string, string>; supportsSlowDown?: boolean }) => runtime.worker.fetch('/api/cli/login/token', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...init?.headers },
    body: JSON.stringify({ deviceCode, supportsSlowDown: init?.supportsSlowDown }),
  })
  expect(await (await poll({ headers: { 'user-agent': 'ghosthand/0.14.0 (Studio)' }, supportsSlowDown: true })).json()).toEqual({ status: 'pending' })
  // Polling again inside the 2s interval must surface slow_down for updated and direct callers,
  // while legacy ghosthand/<=0.14.0 clients without supportsSlowDown keep receiving pending.
  expect(await (await poll({ headers: { 'user-agent': 'ghosthand/0.14.0 (Studio)' }, supportsSlowDown: true })).json()).toEqual({ status: 'slow_down' })
  expect(await (await poll()).json()).toEqual({ status: 'slow_down' })
  expect(await (await poll({ headers: { 'user-agent': 'ghosthand/0.14.0 (Studio)' } })).json()).toEqual({ status: 'pending' })

  const identity = await session()
  const auth = { authorization: `Bearer ${identity.session.token}`, 'content-type': 'application/json' }
  expect((await runtime.worker.fetch(`/api/auth/device?user_code=${userCode}`, { headers: auth })).status).toBe(200)
  expect((await runtime.worker.fetch('/api/auth/device/approve', { method: 'POST', headers: auth, body: JSON.stringify({ userCode }) })).status).toBe(200)

  // Move last_polled_at back past the 2s interval so concurrent redemption runs without sleeping.
  await runtime.sql('UPDATE device_code SET last_polled_at = $1 WHERE device_code = $2', [new Date(Date.now() - 10_000), deviceCode])
  const pollBody = z.object({ status: z.string(), token: z.string().optional(), userId: z.string().optional() })
  const results = await Promise.all([poll(), poll()]).then((responses) => Promise.all(responses.map(async (r) => pollBody.parse(await r.json()))))
  const approved = results.filter((r) => r.status === 'approved')
  const others = results.filter((r) => r.status !== 'approved')
  expect(approved).toHaveLength(1)
  expect(approved[0]!.userId).toBe(identity.user.id)
  expect(others).toHaveLength(1)
  expect(['expired', 'slow_down']).toContain(others[0]!.status)
  // After redemption, the device code row is gone and another poll returns expired.
  expect(await (await poll()).json()).toEqual({ status: 'expired' })

  const account = await runtime.worker.fetch('/api/cli/account', {
    headers: { authorization: `Bearer ${approved[0]!.token}` },
  })
  expect(account.status).toBe(200)
  expect(await account.json()).toMatchObject({ userId: identity.user.id })
})

test('shared OAuth clients survive user deletion and protect other users grants', async () => {
  const userA = await session()
  const userB = await session()
  const sharedClientId = `https://shared.example/${crypto.randomUUID()}`
  const grantA = await oauth({ identity: userA, clientId: sharedClientId })
  const grantB = await oauth({ identity: userB, clientId: sharedClientId })

  // Verify refresh token rotation on the official relations-v2 adapter.
  const rotated = await runtime.worker.fetch('/api/auth/oauth2/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', client_id: sharedClientId, refresh_token: grantB.refresh_token }),
  })
  expect(rotated.status, await rotated.clone().text()).toBe(200)
  const rotatedTokens = await rotated.json() as { access_token: string }
  expect((await mcp(rotatedTokens.access_token)).status).toBe(200)

  // Deleting userA cleans up userA's grants while preserving the shared client and userB's grants.
  await runtime.sql('DELETE FROM "user" WHERE id = $1', [userA.user.id])
  expect((await runtime.sql('SELECT client_id FROM oauth_client WHERE client_id = $1', [sharedClientId])).length).toBe(1)
  expect((await runtime.sql('SELECT id FROM oauth_access_token WHERE user_id = $1', [userA.user.id])).length).toBe(0)
  expect((await mcp(grantA.access_token)).status).toBe(401)
  expect((await mcp(rotatedTokens.access_token)).status).toBe(200)

  // A shared client with an owner cannot be cascade-deleted when that owner is deleted.
  const owner = await session()
  await runtime.sql('UPDATE oauth_client SET user_id = $1 WHERE client_id = $2', [owner.user.id, sharedClientId])
  await expect(runtime.sql('DELETE FROM "user" WHERE id = $1', [owner.user.id])).rejects.toThrow(/oauth_client_user_id_user_id_fkey/)
  expect((await mcp(rotatedTokens.access_token)).status).toBe(200)
})
