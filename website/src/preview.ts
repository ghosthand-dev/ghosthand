// Live previews of remote Mac iPhones and cloud iPhones (docs/live-previews.md).
//
//   browser, or a Mac's daemon for its app ── WSS /api/devices/stream?source=<mac|cloud>&phone=<id> ──┐
//                                                                                                      v
//   Worker: session (never an API or MCP token), Origin, org owns the Mac or the cloud phone ──> PreviewRelay
//                                                                                     one per org:source:phone
//   Mac phone:   relay ── hub.startPreview ──tunnel `preview-start`──> daemon ── WSS /tunnel/preview ──> relay
//   cloud phone: relay ── one host frame request at a time (no lease, no wake) ──> host
//   Take Control: viewer `input` ──> relay ──> the Mac's producer socket, or the host's input
//                 line for a cloud phone; `done` back to that viewer. People's input needs no lease.
//
// Every hop speaks lib/preview-protocol.ts. The relay is a producer to its viewers and a viewer
// to its upstream: it merges their `hello`s, asks upstream for one frame at a time while a viewer
// has credit, and gives each viewer the newest frame. Frames never pass the hub, never touch a
// lease and are never stored. Nothing runs without a viewer: no producer, no loop, no alarm.

import { Buffer } from 'node:buffer'
import { DurableObject, env } from 'cloudflare:workers'
import { getBaseUrl, getDb, getPersonalOrg, getSessionStrict } from './db.ts'
import { getHub } from './tunnel.ts'
import { hostAt, previewTarget, type PreviewTarget } from './cloud/fleet.ts'
import { templateInfo } from './cloud/core.ts'
import { CLOUD_SLUG } from './lib/mcp-routing.ts'
import {
  CODEC_JPEG, MAX_CREDITS, MAX_VIEWERS, decodeFrameHeader, encodeFrame, needsUpstreamCredit, nextTier, parseControl, receivers, upstreamHello,
  type Control, type Hello, type PreviewState, type Viewer, type ViewerInput,
} from './lib/preview-protocol.ts'
import { captureException, reportErrors, trackEvent } from './telemetry.ts'

export const PREVIEW_VIEWER_PATH = '/api/devices/stream'
export const PREVIEW_PRODUCER_PATH = '/tunnel/preview'

const ROLE_HEADER = 'x-ghosthand-preview-role'
const ORG_HEADER = 'x-ghosthand-preview-org'
const SOURCE_HEADER = 'x-ghosthand-preview-source'
const PHONE_HEADER = 'x-ghosthand-preview-phone'
const SESSION_HEADER = 'x-ghosthand-preview-session'
const STREAM_HEADER = 'x-ghosthand-preview-stream'

const SOURCE = /^[a-z0-9-]{1,40}$/
const PHONE = /^[A-Za-z0-9_-]{1,64}$/
/** Access is checked again this often while a stream runs. */
const RECHECK_MS = 60_000
/** A viewer reconnects after this long, so nothing outlives a revoked session. */
const MAX_VIEWER_MS = 10 * 60_000
/** A Mac that does not dial back after `preview-start`. */
const PRODUCER_WAIT_MS = 15_000
/** A producer that ends sooner is not started again for that viewer: no restart loop. */
const MIN_PRODUCER_MS = 5_000
const CLOUD_TARGET_TTL_MS = 5_000
const CLOUD_IDLE_MS = 500
const CLOUD_RETRY_MS = 2_000
const CLOUD_STOPPED_MS = 5_000
const CLOUD_FRAME_TIMEOUT_MS = 10_000
const CLOUD_INPUT_TIMEOUT_MS = 15_000

export function isPreviewPath(pathname: string): boolean {
  return pathname === PREVIEW_VIEWER_PATH || pathname === PREVIEW_PRODUCER_PATH
}

export async function routePreviewRequest(request: Request): Promise<Response> {
  if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return problem(426, 'upgrade-required', 'Connect with a WebSocket.')
  const url = new URL(request.url)
  return url.pathname === PREVIEW_VIEWER_PATH ? openViewer(request, url) : openProducer(request, url)
}

/** A person: a browser session (cookie) or a Mac's daemon for its app (Bearer session). */
async function openViewer(request: Request, url: URL): Promise<Response> {
  const authorization = request.headers.get('authorization')
  // A cookie rides along on any site's WebSocket; a Bearer header never does. So cookie sessions
  // must come from ghosthand.dev itself.
  if (!authorization && request.headers.get('origin') !== new URL(getBaseUrl()).origin) return problem(403, 'permission-denied', 'Open live previews from ghosthand.dev.')
  if (/^Bearer\s+ghk_/i.test(authorization ?? '')) {
    return problem(403, 'permission-denied', 'API tokens cannot open live previews: agents read the screen with a lease.')
  }
  const session = await getSessionStrict(request)
  if (!session) return problem(401, 'unauthorized', 'Sign in on ghosthand.dev.')
  const source = url.searchParams.get('source') ?? ''
  const phone = url.searchParams.get('phone') ?? ''
  if (!SOURCE.test(source) || !PHONE.test(phone)) return problem(400, 'invalid-request', 'Pass source (a Mac or cloud) and phone.')
  const org = await getPersonalOrg(session.userId)
  const owned = source === CLOUD_SLUG
    ? !!(await previewTarget({ orgId: org.orgId, phoneId: phone }))
    : (await getHub(org.orgId).devices()).some((mac) => mac.slug === source)
  if (!owned) return problem(404, 'device-not-found', `No iPhone ${phone} on ${source} in this account.`)
  trackEvent('device_preview_opened', { org_id: org.orgId, cloud: source === CLOUD_SLUG })
  return relay({ orgId: org.orgId, source, phone, request }).fetch(new Request(request, {
    headers: trusted(request.headers, { [ROLE_HEADER]: 'viewer', [ORG_HEADER]: org.orgId, [SOURCE_HEADER]: source, [PHONE_HEADER]: phone, [SESSION_HEADER]: session.sessionId }),
  }))
}

/** The daemon of the Mac with the phone, after `preview-start`. Only its own Mac's phones. */
async function openProducer(request: Request, url: URL): Promise<Response> {
  const session = await getSessionStrict(request)
  if (!session) return problem(401, 'unauthorized', 'This Mac is signed out.')
  const stream = url.searchParams.get('stream') ?? ''
  const phone = url.searchParams.get('phone') ?? ''
  if (!PHONE.test(stream) || !PHONE.test(phone)) return problem(400, 'invalid-request', 'Pass stream and phone.')
  const org = await getPersonalOrg(session.userId)
  const slug = await getHub(org.orgId).macOfSession(session.sessionId)
  if (!slug) return problem(403, 'permission-denied', 'This Mac is not connected to ghosthand.dev.')
  return relay({ orgId: org.orgId, source: slug, phone, request }).fetch(new Request(request, {
    headers: trusted(request.headers, { [ROLE_HEADER]: 'producer', [ORG_HEADER]: org.orgId, [SOURCE_HEADER]: slug, [PHONE_HEADER]: phone, [SESSION_HEADER]: session.sessionId, [STREAM_HEADER]: stream }),
  }))
}

/** The relay is created near the person who opens it first, usually also near the Mac or host.
 *  Without a hint it starts beside the Worker, which runs in us-east (placement in wrangler.jsonc).
 *  TODO: the sockets still pass the placed Worker in us-east: a Mac and a browser in Italy saw
 *  about 230 ms per frame and 4 fps with placement, 110 ms and 5 to 6 fps without (preview,
 *  2026-12-13). Serve the two preview paths from a Worker without placement. */
const LOCATION_HINTS: Record<string, DurableObjectLocationHint> = { EU: 'weur', NA: 'enam', SA: 'sam', AS: 'apac', OC: 'oc', AF: 'afr' }

function relay({ orgId, source, phone, request }: { orgId: string; source: string; phone: string; request: Request }) {
  const continent = (request.cf as { continent?: string } | undefined)?.continent
  const locationHint = continent ? LOCATION_HINTS[continent] : undefined
  return env.PREVIEW_RELAY.get(env.PREVIEW_RELAY.idFromName(`${orgId}:${source}:${phone}`), locationHint ? { locationHint } : undefined)
}

function trusted(source: Headers, values: Record<string, string>): Headers {
  const headers = new Headers(source)
  for (const key of [...headers.keys()]) if (key.startsWith('x-ghosthand-')) headers.delete(key)
  for (const [key, value] of Object.entries(values)) headers.set(key, value)
  return headers
}

type Context = { orgId: string; source: string; phone: string }
type ViewerInfo = Viewer & { sessionId: string; connectedAt: number }
type ProducerInfo = { sessionId: string; connectedAt: number }

export class PreviewRelay extends DurableObject<Env> {
  // In memory only: lost when the object sleeps, which only happens without frames.
  private latest: { seq: number; bytes: ArrayBuffer } | null = null
  /** The relay's own frame number, compared with each viewer's `seen`: producer seqs restart
   *  with each producer. Starts at the clock so it only grows, also after the object slept. */
  private counter = Date.now()
  private state: { state: PreviewState; detail?: string } = { state: 'connecting' }
  private outstanding = 0
  private tier = 0
  private calmSince = Date.now()
  private sentAt = new Map<string, number>()
  private sentHello: string | null = null
  private producerWait: ReturnType<typeof setTimeout> | null = null
  private cloud: { wake: () => void; running: boolean } | null = null
  private cloudStop = () => {}
  /** Inputs sent to the Mac by relay id: the viewer socket and its own id, for `done`. */
  private inputs = new Map<number, { socket: WebSocket; id: number }>()
  private inputCounter = 0

  async fetch(request: Request): Promise<Response> {
    const context: Context = { orgId: request.headers.get(ORG_HEADER)!, source: request.headers.get(SOURCE_HEADER)!, phone: request.headers.get(PHONE_HEADER)! }
    this.ctx.storage.kv.put('context', context)
    const sessionId = request.headers.get(SESSION_HEADER)!
    const [client, server] = Object.values(new WebSocketPair())
    if (request.headers.get(ROLE_HEADER) === 'producer') {
      if (request.headers.get(STREAM_HEADER) !== this.ctx.storage.kv.get<string>('stream')) return problem(409, 'stream-ended', 'This preview is no longer wanted.')
      for (const old of this.producers()) bye(old, 'replaced by a newer producer')
      this.ctx.acceptWebSocket(server, ['producer'])
      server.serializeAttachment({ sessionId, connectedAt: Date.now() } satisfies ProducerInfo)
      this.clearProducerWait()
      this.outstanding = 0
      this.sentHello = null
      this.pumpUpstream()
    } else {
      if (this.viewers().length >= MAX_VIEWERS) return problem(429, 'too-many-viewers', `At most ${MAX_VIEWERS} viewers watch one iPhone at once.`)
      this.ctx.acceptWebSocket(server, ['viewer'])
      server.serializeAttachment({ id: crypto.randomUUID(), sessionId, connectedAt: Date.now(), width: 390, fps: 10, credits: 0, seen: 0 } satisfies ViewerInfo)
      sendControl(server, { t: 'state', ...this.state })
      // After the 101: a refusal (old Mac, offline) is sent on an open socket.
      this.ctx.waitUntil(reportErrors('PreviewRelay.upstream', () => this.ensureUpstream(context)))
    }
    // Keeps an earlier check: new viewers must not postpone it.
    if (await this.ctx.storage.getAlarm() === null) await this.scheduleCheck()
    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await reportErrors('PreviewRelay.webSocketMessage', async () => {
      if (this.ctx.getTags(socket).includes('producer')) return this.fromProducer(socket, message)
      if (typeof message !== 'string') return
      const control = parseControl(message)
      if (control instanceof Error) return
      this.fromViewer(socket, control)
    })
  }

  async webSocketClose(socket: WebSocket): Promise<void> {
    await reportErrors('PreviewRelay.webSocketClose', async () => this.closed(socket))
  }

  async webSocketError(socket: WebSocket): Promise<void> {
    await reportErrors('PreviewRelay.webSocketError', async () => this.closed(socket))
  }

  /** Access again, for every socket; streams past their age reconnect. Only while sockets are open. */
  async alarm(): Promise<void> {
    await reportErrors('PreviewRelay.alarm', async () => {
      const sockets = this.ctx.getWebSockets()
      if (!sockets.length) return
      const context = this.ctx.storage.kv.get<Context>('context')
      const ids = [...new Set(sockets.map((s) => (s.deserializeAttachment() as { sessionId: string }).sessionId))]
      const live = new Set((await getDb().query.session.findMany({ where: { id: { in: ids }, expiresAt: { gt: new Date() } } })).map((row) => row.id))
      const allowed = context?.source === CLOUD_SLUG ? (await previewTarget({ orgId: context.orgId, phoneId: context.phone }))?.allowed === true : true
      const now = Date.now()
      for (const socket of sockets) {
        const info = socket.deserializeAttachment() as { sessionId: string; connectedAt: number }
        const viewer = this.ctx.getTags(socket).includes('viewer')
        if (!live.has(info.sessionId) || (viewer && !allowed)) {
          if (viewer) sendControl(socket, { t: 'state', state: 'not-allowed', detail: 'access ended' })
          bye(socket, 'access ended')
        } else if (viewer && now - info.connectedAt > MAX_VIEWER_MS) {
          sendControl(socket, { t: 'state', state: 'ended', detail: 'renew' })
          bye(socket, 'renew')
        }
      }
      await this.scheduleCheck()
    })
  }

  // ── upstream ──

  private async ensureUpstream(context: Context): Promise<void> {
    if (context.source === CLOUD_SLUG) return this.runCloud(context)
    if (this.producers().length || this.producerWait) return
    const stream = crypto.randomUUID()
    this.ctx.storage.kv.put('stream', stream)
    // Set before the hub call, so a second viewer joining meanwhile does not start another.
    this.producerWait = setTimeout(() => {
      this.producerWait = null
      if (!this.producers().length) this.endViewers('unavailable', 'The Mac did not answer. Try again.')
    }, PRODUCER_WAIT_MS)
    const started = await getHub(context.orgId).startPreview({ slug: context.source, phone: context.phone, stream })
    if (started === 'needs-update') return this.endViewers('needs-update', 'This Mac runs an older ghosthand: update it there to watch its iPhones.')
    if (started === 'mac-offline') return this.endViewers('mac-offline', 'The Mac with this iPhone is offline.')
  }

  private clearProducerWait(): void {
    if (this.producerWait) clearTimeout(this.producerWait)
    this.producerWait = null
  }

  private fromProducer(socket: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message !== 'string') return this.deliver(new Uint8Array(message))
    const control = parseControl(message)
    if (control instanceof Error) return
    if (control.t === 'state') this.setState(control.state, control.detail)
    if (control.t === 'bye') socket.close(1000, 'bye')
    if (control.t === 'note') for (const viewer of this.viewers()) sendControl(viewer, control)
    if (control.t === 'done') {
      const pending = this.inputs.get(control.id)
      this.inputs.delete(control.id)
      if (pending) sendControl(pending.socket, { t: 'done', id: pending.id, error: control.error })
    }
  }

  /** The newest frame to every viewer that can take it, then maybe one more credit upstream. */
  private deliver(bytes: Uint8Array): void {
    const header = decodeFrameHeader(bytes)
    if (header instanceof Error) return
    this.outstanding = Math.max(0, this.outstanding - 1)
    const seq = ++this.counter
    this.latest = { seq, bytes: bytes.slice().buffer }
    if (this.state.state !== 'live') this.setState('live')
    const now = Date.now()
    const ids = new Set(receivers({ viewers: this.viewerStates(), seq }))
    for (const socket of this.viewers()) {
      const info = socket.deserializeAttachment() as ViewerInfo
      if (!ids.has(info.id)) continue
      socket.send(this.latest.bytes)
      socket.serializeAttachment({ ...info, credits: info.credits - 1, seen: seq } satisfies ViewerInfo)
      this.sentAt.set(info.id, now)
    }
    this.pumpUpstream()
  }

  /** Credits upstream while a viewer can take a frame, and the merged `hello` when it changed. */
  private pumpUpstream(): void {
    const viewers = this.viewerStates()
    const hello = upstreamHello({ viewers, tier: this.tier })
    if (this.cloud) return this.cloud.wake()
    const producer = this.producers()[0]
    if (!producer || !hello) return
    const text = JSON.stringify(hello)
    if (text !== this.sentHello) {
      producer.send(text)
      this.sentHello = text
    }
    while (needsUpstreamCredit({ viewers, outstanding: this.outstanding })) {
      sendControl(producer, { t: 'credit', n: 1 })
      this.outstanding += 1
    }
  }

  private fromViewer(socket: WebSocket, control: Control): void {
    const info = socket.deserializeAttachment() as ViewerInfo
    if (control.t === 'bye') return socket.close(1000, 'bye')
    if (control.t === 'hello') {
      socket.serializeAttachment({ ...info, width: control.width, fps: control.fps } satisfies ViewerInfo)
      return this.pumpUpstream()
    }
    if (control.t === 'input') return this.input(socket, control.id, control.input)
    if (control.t === 'release') {
      const producer = this.producers()[0]
      if (producer) sendControl(producer, control)
      return
    }
    if (control.t !== 'credit') return
    const sent = this.sentAt.get(info.id)
    if (sent !== undefined) {
      this.sentAt.delete(info.id)
      const hello = upstreamHello({ viewers: this.viewerStates(), tier: this.tier })
      const next = nextTier({ tier: this.tier, ackMs: Date.now() - sent, fps: hello?.fps ?? 10, calmSince: this.calmSince, now: Date.now() })
      this.tier = next.tier
      this.calmSince = next.calmSince
    }
    const updated: ViewerInfo = { ...info, credits: Math.min(MAX_CREDITS, info.credits + control.n) }
    if (this.latest && this.latest.seq > updated.seen) {
      socket.send(this.latest.bytes)
      updated.credits -= 1
      updated.seen = this.latest.seq
      this.sentAt.set(info.id, Date.now())
    }
    socket.serializeAttachment(updated)
    this.pumpUpstream()
  }

  private closed(socket: WebSocket): void {
    try { socket.close(1000, 'closed') } catch {}
    const producer = this.ctx.getTags(socket).includes('producer')
    const viewers = this.viewers().filter((s) => s !== socket)
    if (!producer) {
      this.sentAt.delete((socket.deserializeAttachment() as ViewerInfo).id)
      if (viewers.length) return this.pumpUpstream()
      // Nobody watches: stop everything now, and keep no old screen.
      this.latest = null
      this.clearProducerWait()
      for (const p of this.producers()) bye(p, 'no viewers')
      this.ctx.storage.kv.delete('stream')
      this.stopCloud()
      return
    }
    if (this.producers().some((s) => s !== socket)) return
    for (const [id, pending] of this.inputs) sendControl(pending.socket, { t: 'done', id: pending.id, error: 'The Mac stopped the live screen before the input ran.' })
    this.inputs.clear()
    if (!viewers.length) return
    this.outstanding = 0
    const info = socket.deserializeAttachment() as ProducerInfo
    if (Date.now() - info.connectedAt < MIN_PRODUCER_MS) return this.endViewers('unavailable', 'The Mac stopped the preview. Try again.')
    this.setState('connecting')
    const context = this.ctx.storage.kv.get<Context>('context')
    if (context) this.ctx.waitUntil(reportErrors('PreviewRelay.upstream', () => this.ensureUpstream(context)))
  }

  // ── Take Control ──

  private input(socket: WebSocket, id: number, input: ViewerInput): void {
    const context = this.ctx.storage.kv.get<Context>('context')
    if (context?.source === CLOUD_SLUG) {
      this.ctx.waitUntil(reportErrors('PreviewRelay.cloudInput', async () => {
        sendControl(socket, { t: 'done', id, error: await this.cloudInput({ context, input }) })
      }))
      return
    }
    const producer = this.producers()[0]
    if (!producer) return sendControl(socket, { t: 'done', id, error: 'The Mac is not sending this screen yet. Try again in a moment.' })
    const relayId = (this.inputCounter = (this.inputCounter % (2 ** 31 - 1)) + 1)
    this.inputs.set(relayId, { socket, id })
    sendControl(producer, { t: 'input', id: relayId, input })
  }

  /** A person's input on a cloud iPhone, straight to its host: no lease, like the Mac app's. Undefined when it ran. */
  private async cloudInput({ context, input }: { context: Context; input: ViewerInput }): Promise<string | undefined> {
    const target = await previewTarget({ orgId: context.orgId, phoneId: context.phone })
    if (!target?.allowed) return 'The subscription of this cloud iPhone ended.'
    if (target.state !== 'running') return 'This cloud iPhone is stopped. It starts when an agent acquires it.'
    if (!target.online || !target.address) return 'The machine of this cloud iPhone is offline.'
    const { screen } = templateInfo(target.template)
    const at = (p: { x: number; y: number }) => ({ x: Math.round(p.x * screen.width), y: Math.round(p.y * screen.height) })
    const line = input.kind === 'tap' ? { kind: 'tap' as const, ...at(input) }
      : input.kind === 'swipe' ? { kind: 'swipe' as const, from: at(input.from), to: at(input.to), ms: input.ms }
      : input
    const result = await hostAt(target.address).phone(context.phone).send({ input: line, settle: false, fast: true, signal: AbortSignal.timeout(CLOUD_INPUT_TIMEOUT_MS) })
    if (!(result instanceof Error)) return undefined
    // Host messages name machines: never to a person as they are (AGENTS.md, cloud phones).
    captureException(result, { tags: { handler: 'preview.cloudInput' } })
    return result.reason ?? 'The cloud iPhone did not take the input.'
  }

  // ── cloud: one host frame at a time ──

  private async runCloud(context: Context): Promise<void> {
    if (this.cloud?.running) return this.cloud.wake()
    const cloud = { running: true, wake: () => {} }
    this.cloud = cloud
    // `demand`: a credit or hello may end the wait early. Pacing waits only end for a stop, so
    // credits never push frames past the fps.
    let stop = () => {}
    const wait = (ms: number, { demand = false } = {}) => new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); resolve() }
      const timer = setTimeout(done, ms)
      stop = done
      cloud.wake = demand ? done : () => {}
    })
    const stopped = () => !cloud.running
    // Not awaited by the caller's fetch: the loop lives while viewers do.
    this.ctx.waitUntil(reportErrors('PreviewRelay.cloud', async () => {
      let target: { value: PreviewTarget | null; at: number } | null = null
      let seq = 0
      try {
        while (!stopped() && this.viewers().length) {
          const viewers = this.viewerStates()
          const hello = upstreamHello({ viewers, tier: this.tier })
          if (!hello || !viewers.some((v) => v.credits > 0)) { await wait(CLOUD_IDLE_MS * 10, { demand: true }); continue }
          if (!target || Date.now() - target.at > CLOUD_TARGET_TTL_MS) target = { value: await previewTarget({ orgId: context.orgId, phoneId: context.phone }), at: Date.now() }
          if (stopped()) break
          const t = target.value
          if (!t || !t.allowed) { this.endViewers('not-allowed', 'The subscription of this cloud iPhone ended.'); break }
          // Without a screen the next image must reach viewers even if the host saw it before.
          if (t.state !== 'running') { seq = 0; this.setState('stopped', 'It starts when an agent acquires it.'); await wait(CLOUD_STOPPED_MS); continue }
          if (!t.online || !t.address) { seq = 0; this.setState('unavailable', 'The machine of this cloud iPhone is offline.'); await wait(CLOUD_STOPPED_MS); continue }
          const started = Date.now()
          const frame = await this.cloudFrame({ address: t.address, phone: context.phone, hello, since: seq })
          if (stopped()) break
          if (frame === 'needs-update') { seq = 0; this.setState('needs-update', 'Live screens are not available on this cloud iPhone yet.'); await wait(CLOUD_STOPPED_MS * 6); continue }
          if (frame === 'error') { seq = 0; this.setState('unavailable', 'The cloud iPhone did not answer.'); await wait(CLOUD_RETRY_MS); continue }
          if (frame.screenOff) { seq = 0; this.setState('screen-off'); await wait(CLOUD_RETRY_MS); continue }
          if (!frame.unchanged && frame.image) {
            seq = frame.seq
            this.deliver(encodeFrame({
              header: { codec: CODEC_JPEG, width: frame.width ?? hello.width, height: frame.height ?? 0, seq: frame.seq, capturedAt: started },
              image: Buffer.from(frame.image, 'base64'),
            }))
          }
          await wait(Math.max(frame.unchanged ? CLOUD_IDLE_MS : 0, 1000 / hello.fps - (Date.now() - started)))
        }
      } finally {
        cloud.running = false
        if (this.cloud === cloud) this.cloud = null
      }
    }))
    this.cloudStop = () => { cloud.running = false; stop() }
  }

  private async cloudFrame({ address, phone, hello, since }: { address: string; phone: string; hello: Hello; since: number }) {
    const frame = await hostAt(address).phone(phone).frame({ width: hello.width, quality: hello.quality, since, signal: AbortSignal.timeout(CLOUD_FRAME_TIMEOUT_MS) })
    if (!(frame instanceof Error)) return frame
    if (frame.status === 403) return 'needs-update' as const
    captureException(frame, { tags: { handler: 'preview.cloud' } })
    return 'error' as const
  }

  private stopCloud(): void {
    this.cloudStop()
    this.cloud = null
  }

  // ── helpers ──

  private viewers(): WebSocket[] {
    return this.ctx.getWebSockets('viewer').filter((s) => s.readyState === WebSocket.OPEN)
  }

  private producers(): WebSocket[] {
    return this.ctx.getWebSockets('producer').filter((s) => s.readyState === WebSocket.OPEN)
  }

  private viewerStates(): Viewer[] {
    return this.viewers().map((s) => s.deserializeAttachment() as ViewerInfo)
  }

  private setState(state: PreviewState, detail?: string): void {
    if (this.state.state === state && this.state.detail === detail) return
    this.state = { state, detail }
    // A locked, off or missing screen must not reach a viewer who joins later.
    if (state !== 'live') this.latest = null
    for (const socket of this.viewers()) sendControl(socket, { t: 'state', state, detail })
  }

  /** Tells every viewer why there is no screen and closes: the viewer retries with backoff. */
  private endViewers(state: PreviewState, detail: string): void {
    this.setState(state, detail)
    for (const socket of this.viewers()) bye(socket, detail)
    for (const socket of this.producers()) bye(socket, 'no viewers')
    this.ctx.storage.kv.delete('stream')
    this.clearProducerWait()
    this.stopCloud()
    this.latest = null
    this.state = { state: 'connecting' }
  }

  private async scheduleCheck(): Promise<void> {
    if (this.ctx.getWebSockets().length) await this.ctx.storage.setAlarm(Date.now() + RECHECK_MS)
    else await this.ctx.storage.deleteAlarm()
  }
}

function sendControl(socket: WebSocket, control: Control): void {
  try { socket.send(JSON.stringify(control)) } catch {}
}

function bye(socket: WebSocket, reason: string): void {
  sendControl(socket, { t: 'bye', reason })
  try { socket.close(1000, reason.slice(0, 120)) } catch {}
}

function problem(status: number, code: string, detail: string): Response {
  return Response.json({ code, status, detail }, { status, headers: { 'content-type': 'application/problem+json' } })
}
