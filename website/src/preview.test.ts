// Live previews end to end on the real Worker, hub and relay Durable Objects: a scripted daemon
// on the tunnel, browser-like viewers, and the scripted cloud host of @ghosthand/cloud/testing.
import { readFileSync } from 'node:fs'
import type http from 'node:http'
import { fakeHost } from '@ghosthand/cloud/testing'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startTestRuntime } from './test-runtime.ts'
import { DEFAULT_TEMPLATE } from './cloud/core.ts'
import { CODEC_JPEG, decodeFrameHeader, encodeFrame, type Control } from './lib/preview-protocol.ts'

let runtime: Awaited<ReturnType<typeof startTestRuntime>>
const servers: http.Server[] = []
beforeAll(async () => { runtime = await startTestRuntime() })
afterAll(async () => {
  for (const server of servers) server.close()
  await runtime?.close()
})

type Identity = { user: { id: string }; session: { id: string; token: string } }
const UDID = '00008020-001A2B3C4D5E002E'

async function session(userId?: string): Promise<Identity> {
  const response = await runtime.worker.fetch(`/__test/session${userId ? `?userId=${userId}` : ''}`, { method: 'POST' })
  return await response.json() as Identity
}

/** A WebSocket with every message it got, and a wait for the next one that matches. */
async function open(path: string, headers: Record<string, string>) {
  const response = await runtime.worker.fetch(path, { headers: { upgrade: 'websocket', ...headers } })
  if (response.status !== 101) return { status: response.status, body: await response.json() as { code: string } }
  const socket = response.webSocket!
  socket.accept()
  const got: (string | ArrayBuffer)[] = []
  let closed = false
  const waiters = new Set<() => void>()
  socket.addEventListener('message', (event) => { got.push(event.data as string | ArrayBuffer); waiters.forEach((w) => w()) })
  socket.addEventListener('close', () => { closed = true; waiters.forEach((w) => w()) })
  const controls = () => got.filter((m): m is string => typeof m === 'string').map((m) => JSON.parse(m) as Control & { type?: string; id?: string; phone?: string })
  const frames = () => got.filter((m): m is ArrayBuffer => typeof m !== 'string').map((m) => decodeFrameHeader(new Uint8Array(m)))
  const until = (done: () => boolean, ms = 3_000) => new Promise<void>((resolve, reject) => {
    if (done()) return resolve()
    const timer = setTimeout(() => { waiters.delete(check); reject(new Error(`timed out (${String(done).slice(0, 80)}); got ${JSON.stringify(controls())}, ${got.length - controls().length} frames`)) }, ms)
    const check = () => { if (done()) { clearTimeout(timer); waiters.delete(check); resolve() } }
    waiters.add(check)
  })
  const send = (value: object) => socket.send(JSON.stringify(value))
  return { status: 101 as const, socket, controls, frames, until, send, get closed() { return closed } }
}
type Socket = Extract<Awaited<ReturnType<typeof open>>, { status: 101 }>

/** A signed-in Mac's daemon on the tunnel, announcing previews unless `old`. */
async function daemon({ identity, name, old = false }: { identity: Identity; name: string; old?: boolean }) {
  const socket = await open('/tunnel/upstream', {
    authorization: `Bearer ${identity.session.token}`, 'user-agent': `ghosthand/0.15.0 (${name})`, ...(old ? {} : { 'ghosthand-features': 'preview' }),
  }) as Socket
  await socket.until(() => socket.controls().some((m) => m.type === 'accepted'))
  socket.socket.send(JSON.stringify({ type: 'phones', macName: name, phones: [{ id: UDID, name: 'Test iPhone', step: 'ready', waiting: [] }] }))
  return socket
}

const viewerHeaders = (token: string) => ({ authorization: `Bearer ${token}` })
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9])

test('a Mac iPhone streams to two viewers through one producer, and only to its own account', async () => {
  const owner = await session()
  const mac = await daemon({ identity: owner, name: 'Studio' })
  const browser = await session(owner.user.id)
  const path = `/api/devices/stream?source=studio&phone=${UDID}`

  // People only, from ghosthand.dev, in their own account.
  const stranger = await session()
  const refused = await Promise.all([
    open(path, { origin: runtime.baseUrl }),
    open(path, { authorization: 'Bearer ghk_not_a_session' }),
    open(path, { origin: 'https://evil.example', cookie: 'better-auth.session_token=x' }),
    open(path, viewerHeaders(stranger.session.token)),
  ])
  expect(refused.map((r) => r.status)).toEqual([401, 403, 403, 404])

  const a = await open(path, viewerHeaders(browser.session.token)) as Socket
  a.send({ t: 'hello', width: 400, quality: 0.7, fps: 10 })
  a.send({ t: 'credit', n: 2 })
  await mac.until(() => mac.controls().some((m) => m.type === 'preview-start'))
  const start = mac.controls().find((m) => m.type === 'preview-start')!
  expect(start.phone).toBe(UDID)

  // Another Mac of a stranger cannot feed this stream, even with its id.
  const strangerMac = await daemon({ identity: stranger, name: 'Studio' })
  const injected = await open(`/tunnel/preview?stream=${start.id}&phone=${UDID}`, { authorization: `Bearer ${stranger.session.token}` })
  expect(injected.status).toBe(409)
  strangerMac.socket.close()

  const producer = await open(`/tunnel/preview?stream=${start.id}&phone=${UDID}`, { authorization: `Bearer ${owner.session.token}` }) as Socket
  await producer.until(() => producer.controls().some((m) => m.t === 'credit'))
  expect(producer.controls().find((m) => m.t === 'hello')).toEqual({ t: 'hello', width: 400, quality: 0.7, fps: 10 })
  producer.send({ t: 'state', state: 'live' })
  producer.socket.send(encodeFrame({ header: { codec: CODEC_JPEG, width: 400, height: 866, seq: 1, capturedAt: Date.now() }, image: jpeg }))
  await a.until(() => a.frames().length === 1)

  const b = await open(path, viewerHeaders(browser.session.token)) as Socket
  b.send({ t: 'hello', width: 800, quality: 0.7, fps: 10 })
  b.send({ t: 'credit', n: 1 })
  // The newest frame at once, and the larger size asked upstream; still one producer.
  await b.until(() => b.frames().length === 1)
  await producer.until(() => producer.controls().some((m) => m.t === 'hello' && m.width === 800))
  expect(mac.controls().filter((m) => m.type === 'preview-start')).toHaveLength(1)
  expect(a.controls().some((m) => m.t === 'state' && m.state === 'live')).toBe(true)

  // Take Control: the input reaches the Mac under the relay's id, `done` returns to its viewer.
  a.send({ t: 'input', id: 7, input: { kind: 'tap', x: 0.5, y: 0.25 } })
  await producer.until(() => producer.controls().some((m) => m.t === 'input'))
  const input = producer.controls().find((m) => m.t === 'input') as Extract<Control, { t: 'input' }>
  expect(input.input).toEqual({ kind: 'tap', x: 0.5, y: 0.25 })
  producer.send({ t: 'done', id: input.id, error: 'iPhone locked' })
  await a.until(() => a.controls().some((m) => m.t === 'done'))
  expect(a.controls().find((m) => m.t === 'done')).toEqual({ t: 'done', id: 7, error: 'iPhone locked' })
  expect(b.controls().some((m) => m.t === 'done')).toBe(false)
  producer.send({ t: 'note', detail: 'The tap changed nothing on the screen.' })
  await a.until(() => a.controls().some((m) => m.t === 'note'))
  a.send({ t: 'release' })
  await producer.until(() => producer.controls().some((m) => m.t === 'release'))

  // Locked: a viewer who joins now gets no old screen.
  producer.send({ t: 'state', state: 'locked' })
  const late = await open(path, viewerHeaders(browser.session.token)) as Socket
  late.send({ t: 'credit', n: 1 })
  await late.until(() => late.controls().some((m) => m.t === 'state' && m.state === 'locked'))
  expect(late.frames()).toEqual([])

  // Last viewer gone: the producer is told and closed.
  for (const viewer of [a, b, late]) viewer.socket.close()
  await producer.until(() => producer.closed)
  expect(producer.controls().at(-1)).toEqual({ t: 'bye', reason: 'no viewers' })

  // Watching again starts a new producer.
  const again = await open(path, viewerHeaders(browser.session.token)) as Socket
  await mac.until(() => mac.controls().filter((m) => m.type === 'preview-start').length === 2)
  again.socket.close()
  mac.socket.close()
})

test('an older Mac says it needs an update', async () => {
  const owner = await session()
  const mac = await daemon({ identity: owner, name: 'Old Mac', old: true })
  const browser = await session(owner.user.id)
  const opened = await open(`/api/devices/stream?source=old-mac&phone=${UDID}`, viewerHeaders(browser.session.token))
  expect(opened.status).toBe(101)
  const viewer = opened as Socket
  await viewer.until(() => viewer.controls().some((m) => m.t === 'bye'))
  expect(viewer.controls().find((m) => m.t === 'state' && m.state === 'needs-update')).toBeTruthy()
  mac.socket.close()
})

test('a cloud iPhone streams without a lease, never starts, and stops with its subscription', async () => {
  const image = (screen: string) => readFileSync(new URL(`./fixtures/task-${screen}.jpg`, import.meta.url)).toString('base64')
  const host = await fakeHost({ name: 'preview-host', slots: 2, templates: [DEFAULT_TEMPLATE], image })
  servers.push(host.server)
  const admin = await session()
  await runtime.sql(`INSERT INTO cloud_host (slug, address, slots, status, environment, last_seen_at, created_at) VALUES ('preview-host', $1, 2, 'active', 'test', now(), now())`, [host.address])
  const renter = await session()
  const orgId = renter.user.id
  const phoneId = 'cph_PREVIEW0000000000000000000'
  await runtime.sql(`INSERT INTO subscription (subscription_id, org_id, stripe_account_id, stripe_customer_id, price_id, product_id, status, kind, created_at, updated_at)
    VALUES ('sub_preview', $1, 'acct_test', 'cus_test', 'price_test', 'prod_test', 'active', 'cloud_phone', now(), now())`, [orgId])
  await runtime.sql(`INSERT INTO cloud_phone (cloud_phone_id, org_id, name, subscription_id, template, state, host_slug, first_run_at, created_at, updated_at)
    VALUES ($1, $2, 'Preview iPhone', 'sub_preview', $3, 'stopped', 'preview-host', now(), now(), now())`, [phoneId, orgId, DEFAULT_TEMPLATE])
  const path = `/api/devices/stream?source=cloud&phone=${phoneId}`
  expect((await open(path, viewerHeaders(admin.session.token))).status).toBe(404)

  // Stopped: says so, and never starts it.
  const stopped = await open(path, viewerHeaders(renter.session.token)) as Socket
  stopped.send({ t: 'hello', width: 390, quality: 0.6, fps: 10 })
  stopped.send({ t: 'credit', n: 2 })
  await stopped.until(() => stopped.controls().some((m) => m.t === 'state' && m.state === 'stopped'))
  expect(host.calls).toEqual([])
  stopped.socket.close()

  // Running (an agent started it earlier): frames, with no lease and nothing else sent.
  host.phones.set(phoneId, { state: 'running', template: DEFAULT_TEMPLATE, screen: 'home', screenOff: false })
  await runtime.sql(`UPDATE cloud_phone SET state = 'running' WHERE cloud_phone_id = $1`, [phoneId])
  const viewer = await open(path, viewerHeaders(renter.session.token)) as Socket
  viewer.send({ t: 'hello', width: 390, quality: 0.6, fps: 10 })
  viewer.send({ t: 'credit', n: 2 })
  await viewer.until(() => viewer.frames().length >= 1)
  expect(host.lines.every((line) => line.t === 'frame')).toBe(true)
  expect(await runtime.sql('SELECT count(*)::int AS n FROM cloud_lease')).toEqual([{ n: 0 }])

  // Take Control: a tap at a screen fraction is the host's input line in points, with no lease.
  viewer.send({ t: 'input', id: 3, input: { kind: 'tap', x: 0.5, y: 0.5 } })
  await viewer.until(() => viewer.controls().some((m) => m.t === 'done'))
  expect(viewer.controls().find((m) => m.t === 'done')).toEqual({ t: 'done', id: 3 })
  const tap = host.lines.find((line) => line.t !== 'frame')!
  expect([tap.method, tap.params, tap.lease]).toEqual(['input.tap', { x: 197, y: 426 }, undefined])
  expect(await runtime.sql('SELECT count(*)::int AS n FROM cloud_lease')).toEqual([{ n: 0 }])

  // Subscription ended: closed at the next access check.
  await runtime.sql(`UPDATE subscription SET status = 'canceled' WHERE subscription_id = 'sub_preview'`)
  await runtime.worker.fetch(`/__test/preview/check?org=${orgId}&source=cloud&phone=${phoneId}`)
  await viewer.until(() => viewer.controls().some((m) => m.t === 'bye'))
  expect(viewer.controls().some((m) => m.t === 'state' && m.state === 'not-allowed')).toBe(true)

  // An older host without the frame operation.
  await runtime.sql(`UPDATE subscription SET status = 'active' WHERE subscription_id = 'sub_preview'`)
  host.frames = false
  const old = await open(path, viewerHeaders(renter.session.token)) as Socket
  old.send({ t: 'hello', width: 390, quality: 0.6, fps: 10 })
  old.send({ t: 'credit', n: 1 })
  await old.until(() => old.controls().some((m) => m.t === 'state' && m.state === 'needs-update'))
  old.socket.close()
})
