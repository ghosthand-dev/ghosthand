// The ghosthand daemon API for cloud iPhones, answered with the phone operations of @ghosthand/cloud.
// A cloud iPhone is one more Mac, slug `cloud`, so every client that speaks the daemon API
// (the CLI through lease forwarding, scripts, phone tasks) works unchanged:
//
//   /macs/cloud/v1/... (tunnel.ts, in the Worker) ──> cloudApi() ──> ops below ──> fleet.ts (lease check)
//   MCP tools for cloud:<n> (mcp.ts) ─────────────────────┘   │
//   task tools (task.ts, slug `cloud`) ───────────────────────┘   └──> fleet.ts hostAt().phone() ──> the phone
//
// Phone inputs are always in screen points. Convert client coordinates at the requested scale.
// The website is the only tenant gate: only the routes below exist, never a raw host call.
// Types come from the daemon's OpenAPI (src/generated/daemon-api.ts): ROUTES must name every
// daemon route, as a handler or an unsupported reason. Pure logic shared with the daemon is in core.ts.
// A host failure never reaches a tenant as it is (hostProblem): its detail goes to Strada.

import { Buffer } from 'node:buffer'
import { photoName, type HostError, type NetworkProblem, type Phone as PhoneDriver, type PhoneInput, type Screen } from '@ghosthand/cloud'
import { waitUntil } from 'cloudflare:workers'
import { generateId, type UIMessage } from 'ai'
import * as orm from 'drizzle-orm'
import * as schema from 'db/schema'
import { z } from 'zod'
import { getDb } from '../db.ts'
import { readBounded } from '../lib/read-bounded.ts'
import { REQUEST_BODY_MAX_BYTES, shareCloudFile } from '../uploads.ts'
import type { components, paths } from '../generated/daemon-api.ts'
import { getTask } from '../task.ts'
import type { TaskPhone } from '../task-agent.ts'
import { captureException, startSpan } from '../telemetry.ts'
import { acquire as acquireLease, canReadLease, hostAt, leaseRestarting, listPhones, release as releaseLease, requestPower, useLease, type FleetPhone, type LeaseInfo, type LeaseTarget, type LeaseView } from './fleet.ts'
import { DEFAULT_IDLE_TIMEOUT_S } from './scheduler.ts'
import { ensurePhoneStore } from './phone-store.ts'
import { CloudProblem, checkWaitText, finishTask, hasText, ocrScreen, pickText, screenSpace, scrollStrokes, templateInfo, type Direction, type Point, type ProblemCode, type WaitText } from './core.ts'

type Schemas = components['schemas']
export type Device = Schemas['Device']
export type ScreenText = Schemas['ScreenText']
export type ActionResult = Schemas['ActionResult']

export const CLOUD_SLUG = 'cloud'
export const CLOUD_NAME = 'Cloud'
const FILE_PART_BYTES = 8 * 1024 * 1024
const MAX_FILE_BYTES = 2_000_000_000
const MAX_MCP_BASE64_CHARS = 4 * 1024 * 1024 // 3 MiB decoded
const MAX_FILENAME_BYTES = 240
const MAX_SAVED_FILENAME_BYTES = 255 // Files can add a number to a duplicate upload.
const OCR_POLL_MS = 150
const DEFAULT_HOLD_MS = 1_000
const DEFAULT_DRAG_MS = 1_000
const DEFAULT_SWIPE_MS = 150
const MAX_SCROLL_TICKS = 1_000
const MIN_HOLD_MS = 100
const MIN_SWIPE_MS = 16
const MAX_GESTURE_MS = 10_000
const KEEPALIVE_MS = 15_000
const MAX_NAME_LENGTH = 100
const MAX_BUNDLE_ID_LENGTH = 255
const bundleIdSchema = z.string().max(MAX_BUNDLE_ID_LENGTH).regex(/^[A-Za-z0-9][A-Za-z0-9.-]*$/)
const recordingIdSchema = z.uuid()
/** The phone takes points up to, not at, its far edges. */
const EDGE_INSET = 0.5

export type Ctx = { orgId: string; signal: AbortSignal; scale?: number }

/** One of the org's cloud iPhones, with its model from the template. */
export type CloudDevice = FleetPhone & { model: string; modelName: string; iosVersion: string }

/** Input options every input route takes after the input (daemon `AfterInput`). */
export type After = { waitText?: string; timeoutMs?: number; screenshot?: 'png' | 'jpeg'; screentext?: boolean; language?: string; fast?: boolean }

/** The phone of a live lease: its operations, and the command they run for. */
type Phone = LeaseTarget & { n: number; command: string; device: PhoneDriver; signal: AbortSignal; scale?: number }
/** The last input of a command, sent with the screen request; what ran before it is done. */
type FinalInput = { input: PhoneInput; message: string; logs?: string[] }

// ── devices and leases ──

export async function listDevices(ctx: Ctx): Promise<CloudDevice[]> {
  const phones = await listPhones({ orgId: ctx.orgId })
  return phones.map((phone) => {
    const template = templateInfo(phone.template)
    return { ...phone, model: template.model, modelName: template.modelName, iosVersion: template.iosVersion }
  })
}

/** `device`: a phone id, a name, or `default` (the only one). Like the daemon's device lookup. */
export function pickDevice({ devices, device }: { devices: CloudDevice[]; device?: string }): CloudDevice | CloudProblem {
  if (!devices.length) return new CloudProblem('no-device', 'this account has no cloud iPhone. Rent one on https://ghosthand.dev/dashboard.')
  if (!device || device === 'default') {
    if (devices.length === 1) return devices[0]!
    return new CloudProblem('multiple-devices', `this account has ${devices.length} cloud iPhones: pass device (one of: ${devices.map((d) => `${d.phoneId} "${d.name}"`).join(', ')})`)
  }
  const found = devices.find((d) => d.phoneId === device) ?? devices.find((d) => d.name.toLowerCase() === device.toLowerCase())
  return found ?? new CloudProblem('device-not-found', `no cloud iPhone "${device}". Cloud iPhones: ${devices.map((d) => `${d.phoneId} "${d.name}"`).join(', ')}`)
}

/** `log` gets progress lines for a streamed acquire. */
export type AcquireInput = { device?: string; label?: string; reason: string; idleTimeoutSeconds?: number; waitSeconds?: number; force?: boolean; log?: (message: string) => void }
export type CloudLease = Omit<LeaseView, 'n'> & { id: string; deviceName: string }

/** Takes the phone; starts it first when it is stopped (seconds to minutes). */
export async function acquire(ctx: Ctx, input: AcquireInput): Promise<CloudLease | CloudProblem> {
  if (input.force && input.waitSeconds !== undefined) return new CloudProblem('invalid-request', 'force cannot be combined with waitSeconds')
  const device = pickDevice({ devices: await listDevices(ctx), device: input.device })
  if (device instanceof Error) return device
  if (device.allowed && device.online && device.state !== 'running') input.log?.(`starting ${device.name}, which can take a minute`)
  const result = await acquireLease({
    orgId: ctx.orgId, phoneId: device.phoneId, label: input.label, reason: input.reason,
    idleTimeoutS: input.idleTimeoutSeconds ?? DEFAULT_IDLE_TIMEOUT_S, waitS: input.waitSeconds, force: input.force, signal: ctx.signal,
  })
  if (!result.ok) return new CloudProblem(result.code, result.detail)
  waitUntil(ensurePhoneStore({ phoneId: device.phoneId, orgId: ctx.orgId, signal: AbortSignal.timeout(120_000) })
    .catch((cause) => captureException(cause, { tags: { handler: 'cloud.store.bootstrap' } })))
  const { n, ...lease } = result.lease
  return { ...lease, id: leaseId(n), deviceName: device.name }
}

export async function release(ctx: Ctx, lease: string): Promise<string | CloudProblem> {
  const n = parseLease(lease)
  if (n instanceof Error) return n
  return await releaseLease({ orgId: ctx.orgId, n }) ? 'lease released' : 'lease was already ended (expired, released, or taken with --force)'
}

export async function power(ctx: Ctx, { lease, action }: { lease: string } & Schemas['PowerRequest']): Promise<string | CloudProblem> {
  const n = parseLease(lease)
  if (n instanceof Error) return n
  const result = await requestPower({ ...ctx, n, action })
  switch (result) {
    case 'invalid': return new CloudProblem('lease-invalid', `lease ${leaseId(n)} is not active on a running cloud iPhone. Check list before acquiring it again.`)
    case 'lost': return new CloudProblem('no-device', 'this cloud iPhone is no longer available. Contact support.')
    case 'pending': return new CloudProblem('no-device', 'restart requested but not yet confirmed. Check list before sending more commands.')
    case 'stopping': return 'shutdown requested; lease ended. Acquire the cloud iPhone to start it again.'
    case 'running': return 'cloud iPhone restarted'
  }
}

export function leaseId(n: number): string {
  return `${CLOUD_SLUG}:${n}`
}

/** `cloud:7` or `7`, as the daemon accepts its own prefix. */
export function parseLease(lease: string): number | CloudProblem {
  const match = lease.match(/^(?:([a-z0-9-]+):)?([1-9][0-9]*)$/)
  if (!match || (match[1] !== undefined && match[1] !== CLOUD_SLUG)) {
    return new CloudProblem('lease-invalid', `lease ${lease} is not a cloud lease. Pass the lease exactly as acquire printed it, e.g. cloud:7`)
  }
  return Number(match[2])
}

async function openLease(ctx: Ctx, { lease, command }: { lease: string; command: string }): Promise<Phone | CloudProblem> {
  if (ctx.scale !== undefined && !(ctx.scale > 0 && ctx.scale <= 1)) return new CloudProblem('invalid-request', 'scale must be greater than 0 and at most 1 (1 = native pixels)')
  const n = parseLease(lease)
  if (n instanceof Error) return n
  const target = await useLease({ orgId: ctx.orgId, n, command })
  if (!target && await leaseRestarting({ orgId: ctx.orgId, n })) return new CloudProblem('tunnel-offline', RESTARTING)
  if (!target) return new CloudProblem('lease-invalid', `lease ${leaseId(n)} is unknown, expired or released. Acquire the cloud iPhone again.`)
  return { ...target, n, command, device: hostAt(target.address).phone(target.phoneId, { n, expiresAt: target.expiresAt }), signal: ctx.signal, scale: ctx.scale }
}

/** A host failure as the tenant reads it. The error names hosts, paths and host methods, so it
 *  goes to Strada only; `reason` is set when the phone refused, and is safe to show. */
function hostProblem({ phone, error, detail = 'the cloud iPhone did not answer' }: { phone: Phone; error: HostError; detail?: string }): CloudProblem {
  // A client that went away aborts the host call: not a host failure.
  if (!phone.signal.aborted) captureException(error, { tags: { handler: 'cloud.phone', command: phone.command } })
  return new CloudProblem('internal-error', error.reason ? `the cloud iPhone refused ${phone.command}: ${error.reason}` : detail)
}

/** One phone operation in its own span (`cloud.<op>`), so a slow or failed action can be
 *  explained from Strada: the host's error, and for screens how long the host waited. */
async function ask<T>({ phone, op, run, describe }: { phone: Phone; op: string; run: () => Promise<T | HostError>; describe?: (answer: T) => Attributes }): Promise<T | CloudProblem> {
  return startSpan({ name: `cloud.${op}`, attributes: { 'cloud.command': phone.command, 'cloud.phone_id': phone.phoneId } }, async (span) => {
    const answer = await run()
    if (answer instanceof Error) {
      span.setAttribute('cloud.error', answer.message)
      if (op === 'file-push' && answer.status === 409 && answer.reason) {
        return new CloudProblem('invalid-request', answer.reason)
      }
      return hostProblem({ phone, error: answer })
    }
    for (const [key, value] of Object.entries(describe?.(answer) ?? {})) if (value !== undefined) span.setAttribute(key, value)
    return answer
  })
}

type Attributes = Record<string, string | number | boolean | undefined>

function screenAttributes(screen: Screen): Attributes {
  return {
    'cloud.screen_off': screen.screenOff, 'cloud.screen_error': screen.screenError,
    'settle.ms': screen.settle?.ms, 'settle.frames': screen.settle?.frames, 'settle.changed': screen.settle?.changed, 'settle.reaction_ms': screen.settle?.reactionMs,
  }
}

// ── screen ──

export type Screenshot = { data: string; width: number; height: number; format: 'png' | 'jpeg'; screen?: ScreenText }

/** An off screen keeps its last lit frame in the host's capture: an image or its text would
 *  show a screen that is not there. Like a locked USB iPhone, it gives none. */
const NO_SPEAKER = 'cloud iPhones have no speaker, so their sound cannot be turned on: it plays nowhere'
const RESTARTING = 'this cloud iPhone is restarting (an update or a restart). Retry in about a minute: the lease is kept, and its apps and data too.'
const SCREEN_OFF = 'the cloud iPhone\'s screen is off, so it has no screen to show. Wake it first (wake), then read the screen.'

export async function screenshot(ctx: Ctx, { lease, settle, screentext, language, format }: { lease: string; settle?: boolean; screentext?: boolean; language?: string; format?: 'png' | 'jpeg' }): Promise<Screenshot | CloudProblem> {
  const phone = await openLease(ctx, { lease, command: 'screenshot' })
  if (phone instanceof Error) return phone
  const shot = await captureScreen(phone, { settle: settle ?? false, format })
  if (shot instanceof Error || !screentext) return shot
  const screen = await readScreen(phone, { language })
  if (screen instanceof Error) return screen
  return { ...shot, screen }
}

const MAX_RECORDING_FPS = 30
const MAX_RECORDING_SECONDS = 300
const INLINE_RECORDING_BYTES = 8 * 1024 * 1024
const recordingErrors = {
  'device-locked': SCREEN_OFF,
  'recording-active': 'a recording is already running. Stop it first.',
  'recording-consent': 'Ask the user to approve Ghosthand Recorder on the iPhone. Do not approve it automatically. Duration starts on approval. Then repeat the same start request with the same parameters to confirm.',
  'recording-unavailable': 'This cloud iPhone does not support recording with sound. To record silently, omit audio.',
  'recording-denied': 'The recording request was cancelled or expired. Ask the user before requesting audio again.',
  'no-recording': 'no recording is waiting for this lease. Start a recording first.',
  'recording-failed': 'could not finish the video. Try a shorter recording.',
}

export async function startRecording(ctx: Ctx, { lease, fps = MAX_RECORDING_FPS, maxDurationSeconds = MAX_RECORDING_SECONDS, audio }: {
  lease: string; fps?: number; maxDurationSeconds?: number; audio?: boolean
}): Promise<Schemas['Recording'] | CloudProblem> {
  if (!(fps >= 1 && fps <= MAX_RECORDING_FPS && maxDurationSeconds >= 1 && maxDurationSeconds <= MAX_RECORDING_SECONDS)) {
    return new CloudProblem('invalid-request', `cloud recordings support 1...${MAX_RECORDING_FPS} fps and 1...${MAX_RECORDING_SECONDS} seconds`)
  }
  const phone = await openLease(ctx, { lease, command: 'record start' })
  if (phone instanceof Error) return phone
  const result = await ask({ phone, op: 'record-start', run: () => phone.device.startRecording({ fps, duration: maxDurationSeconds, audio, signal: phone.signal }) })
  if (result instanceof Error) return result
  if (typeof result === 'string') return new CloudProblem(result, recordingErrors[result])
  return { path: 'recording.mp4', audio: result.audio, fps, startedAt: iso(result.started * 1_000), stopsAt: iso((result.started + maxDurationSeconds) * 1_000) }
}

export async function stopRecording(ctx: Ctx, { lease, inline = false }: { lease: string; inline?: boolean }): Promise<(Schemas['RecordingResult'] & { data?: string }) | CloudProblem> {
  const phone = await openLease(ctx, { lease, command: 'record stop' })
  if (phone instanceof Error) return phone
  const result = await ask({ phone, op: 'record-stop', run: () => phone.device.stopRecording({ signal: phone.signal }) })
  if (result instanceof Error) return result
  if (typeof result === 'string') return new CloudProblem(result, recordingErrors[result])
  const { id, ...summary } = result
  // A fixed length lets R2 stream the file without buffering the whole movie in the Worker.
  const stream = new FixedLengthStream(summary.bytes)
  const writer = stream.writable.getWriter()
  const send = async () => {
    let offset = 0
    while (offset < summary.bytes) {
      const part = await phone.device.readRecording({ id, offset, signal: phone.signal })
      if (part instanceof Error) throw part
      const bytes = Buffer.from(part.data, 'base64')
      await writer.write(bytes)
      offset += bytes.length
    }
    await writer.close()
  }
  const receive = inline && summary.bytes <= INLINE_RECORDING_BYTES
    ? new Response(stream.readable).arrayBuffer().then((bytes) => ({ path: 'recording.mp4', data: Buffer.from(bytes).toString('base64') }))
    : shareCloudFile({ body: stream.readable, orgId: ctx.orgId, name: 'recording.mp4' }).then(({ url }) => ({ path: `${url}/file` }))
  try {
    const [delivery] = await Promise.all([receive, send()])
    const consumed = await ask({ phone, op: 'record-consume', run: () => phone.device.consumeRecording({ id, signal: phone.signal }) })
    if (consumed instanceof Error) return consumed
    return { ...summary, ...delivery }
  } catch (error) {
    await writer.abort(error).catch(() => undefined)
    if (!phone.signal.aborted) captureException(error, { tags: { handler: 'cloud.recording' } })
    return new CloudProblem('recording-failed', 'video delivery failed. Retry record stop while the lease is active.')
  }
}

const networkErrors: Record<NetworkProblem, [code: ProblemCode, detail: string]> = {
  'recording-unavailable': ['unsupported-in-mode', 'network recording is not available on this cloud iPhone'],
  'tunnel-offline': ['tunnel-offline', 'this cloud iPhone is offline for network recording'],
  'app-not-installed': ['invalid-request', 'the app is not installed. Check the bundle ID with app list.'],
  'app-not-recordable': ['unsupported-in-mode', 'this app cannot be recorded. Reinstall it from the Store, then retry. Built-in apps cannot be recorded.'],
  'app-not-foreground': ['recording-failed', 'could not open the app in the foreground. Wake the iPhone and retry.'],
  'lease-invalid': ['lease-invalid', 'the lease ended. Acquire the cloud iPhone again.'],
  'recording-active': ['recording-active', 'a network recording is already active. Stop it before starting another, or release the lease to discard it.'],
  'no-recording': ['no-recording', 'no network recording matches this ID and lease'],
  'recording-too-large': ['invalid-request', 'the HAR is too large to download. Try a shorter recording.'],
  'recording-failed': ['recording-failed', 'could not complete the network recording. Try again.'],
}

/**
 * A cloud phone runs `--hosted`, which captures its virtual USB device so CoreDevice never sees
 * it: Instruments cannot attach yet, so the answer is permanent, not a retry hint.
 * `cloud/cloud/plans/decisions/coredevice-path-for-hosted-phones.md`.
 */
const NETWORK_RECORDING_BLOCKED: CloudProblem | undefined = new CloudProblem(
  'unsupported-in-mode',
  'network recording is not available on cloud iPhones yet. Release the lease and use a Mac-connected iPhone.',
)

export async function startNetworkRecording(ctx: Ctx, { lease, bundleId }: { lease: string; bundleId: string }) {
  if (NETWORK_RECORDING_BLOCKED) return NETWORK_RECORDING_BLOCKED
  if (!bundleIdSchema.safeParse(bundleId).success) return new CloudProblem('invalid-request', 'pass the app bundle ID from app list')
  const phone = await openLease(ctx, { lease, command: 'network start' })
  if (phone instanceof Error) return phone
  const result = await ask({
    phone, op: 'network-start',
    run: () => phone.device.networkStart({ bundleId, signal: phone.signal }),
    describe: (answer) => ({ 'cloud.problem': typeof answer === 'string' ? answer : undefined }),
  })
  if (result instanceof Error) return result
  if (typeof result === 'string') return new CloudProblem(...networkErrors[result])
  return result
}

export async function stopNetworkRecording(ctx: Ctx, { lease, recordingId }: { lease: string; recordingId?: string }) {
  if (NETWORK_RECORDING_BLOCKED) return NETWORK_RECORDING_BLOCKED
  if (recordingId !== undefined && !recordingIdSchema.safeParse(recordingId).success) return new CloudProblem('invalid-request', 'pass the recording ID from network start')
  const phone = await openLease(ctx, { lease, command: 'network stop' })
  if (phone instanceof Error) return phone
  const result = await ask({
    phone, op: 'network-stop',
    run: () => phone.device.networkStop({ recordingId, signal: phone.signal }),
    describe: (answer) => typeof answer === 'string' ? { 'cloud.problem': answer } : { 'cloud.har_entries': answer.entries },
  })
  if (result instanceof Error) return result
  if (typeof result === 'string') return new CloudProblem(...networkErrors[result])
  if (!await canReadLease({ orgId: ctx.orgId, n: phone.n })) {
    return new CloudProblem('lease-invalid', 'the lease ended before the network recording could be downloaded')
  }
  return result
}

export async function screenText(ctx: Ctx, { lease, settle, language, waitText, timeoutMs }: { lease: string; settle?: boolean; language?: string; waitText?: string; timeoutMs?: number }): Promise<ScreenText | CloudProblem> {
  const wait = checkWaitText({ waitText, timeoutMs })
  if (wait instanceof Error) return wait
  const phone = await openLease(ctx, { lease, command: 'screentext' })
  if (phone instanceof Error) return phone
  if (wait) {
    const found = await waitForText(ctx, phone, { wait, language })
    if (found instanceof Error || !settle) return found
  }
  if (settle) {
    const shot = await captureScreen(phone, { settle: true })
    if (shot instanceof Error) return shot
  }
  return readScreen(phone, { language })
}

async function captureScreen(phone: Phone, { settle, format }: { settle: boolean; format?: 'png' | 'jpeg' }): Promise<Screenshot | CloudProblem> {
  const reply = await ask({ phone, op: 'screenshot', run: () => phone.device.screenshot({ settle, scale: phone.scale, format, signal: phone.signal }), describe: screenAttributes })
  if (reply instanceof Error) return reply
  return screenshotOf(phone, reply)
}

function screenshotOf(phone: Phone, screen: Screen): Screenshot | CloudProblem {
  if (screen.screenOff) return new CloudProblem('device-locked', SCREEN_OFF)
  if (!screen.image) return new CloudProblem('internal-error', 'the cloud iPhone sent no screen image')
  const bytes = Buffer.from(screen.image, 'base64')
  const png = bytes.length >= 24 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71
  const size = png ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) } : jpegSize(bytes)
  if (!size) return new CloudProblem('internal-error', 'the cloud iPhone sent an unreadable screen image')
  if (phone.scale !== undefined) {
    const expected = screenSpace(templateInfo(phone.template).screen, phone.scale)
    if (size.width !== expected.width || size.height !== expected.height) return new CloudProblem('unsupported-in-mode', 'the screen size does not match the requested scale. Omit scale and read the screen again.')
  }
  return { data: screen.image, format: png ? 'png' : 'jpeg', ...size }
}

async function readScreen(phone: Phone, { language }: { language?: string }): Promise<ScreenText | CloudProblem> {
  const languages = ['en-US', ...(language && language !== 'en-US' ? [language] : [])]
  const read = await ask({ phone, op: 'ocr', run: () => phone.device.ocr({ languages, signal: phone.signal }), describe: (r) => ({ 'cloud.screen_off': r.screenOff, 'ocr.blocks': r.blocks.length }) })
  if (read instanceof Error) return read
  if (read.screenOff) return new CloudProblem('device-locked', SCREEN_OFF)
  return ocrScreen({ blocks: read.blocks, screen: templateInfo(phone.template).screen, scale: phone.scale })
}

async function waitForText(ctx: Ctx, phone: Phone, { wait, language }: { wait: WaitText; language?: string }): Promise<ScreenText | CloudProblem> {
  const deadline = Date.now() + wait.timeoutMs
  let reads = 0
  for (;;) {
    if (ctx.signal.aborted) return new CloudProblem('cancelled', 'the client went away')
    const screen = await readScreen(phone, { language })
    if (screen instanceof Error) return screen
    reads++
    if (hasText({ lines: screen.lines, text: wait.text })) return screen
    if (Date.now() + OCR_POLL_MS > deadline) {
      return new CloudProblem('wait-text-timeout', `"${wait.text}" did not appear in ${wait.timeoutMs} ms (${reads} OCR reads). The input was sent: never repeat it blindly; read the screen first.`)
    }
    await sleep({ ms: OCR_POLL_MS, signal: ctx.signal })
  }
}

// ── input ──

/** Runs an input, then the steps after it (waitText, then the settled screen and its text).
 *  Without a screenshot the input answers at once; the host makes the next input or screen
 *  read wait for its screen to settle, as the daemon does for USB iPhones. */
async function input(ctx: Ctx, { lease, command, after, prepare }: { lease: string; command: string; after: After; prepare: (phone: Phone) => Promise<FinalInput | CloudProblem> }): Promise<ActionResult | CloudProblem> {
  const wait = checkWaitText(after)
  if (wait instanceof Error) return wait
  const phone = await openLease(ctx, { lease, command })
  if (phone instanceof Error) return phone
  const final = await prepare(phone)
  if (final instanceof Error) return final
  // The host settles best on the input itself: it saw the screen before the input.
  const settle = !!after.screenshot && !wait
  const reply = await ask({ phone, op: 'send', run: () => phone.device.send({ input: final.input, settle, scale: phone.scale, format: after.screenshot, fast: after.fast ?? false, signal: phone.signal }), describe: screenAttributes })
  if (reply instanceof Error) return reply
  // The input happened; only its screen is missing. Not the tenant's to read, but Strada's.
  if (reply.screenError) captureException(new Error(`no settled screen after ${command}: ${reply.screenError}`), { tags: { handler: 'cloud.phone', command } })
  const result: ActionResult = { message: final.message, logs: final.logs ?? [] }
  const sent = (problem: CloudProblem) => new CloudProblem(problem.code, `${final.message}, then: ${problem.message}`)
  if (wait) {
    const found = await waitForText(ctx, phone, { wait, language: after.language })
    if (found instanceof Error) return sent(found)
  }
  if (after.screenshot) {
    const shot = wait ? await captureScreen(phone, { settle: true, format: after.screenshot }) : screenshotOf(phone, reply)
    if (shot instanceof Error) return sent(shot)
    result.screenshot = shot
  }
  if (after.screentext) {
    const screen = await readScreen(phone, { language: after.language })
    if (screen instanceof Error) return sent(screen)
    result.screen = screen
  }
  return result
}

/** The point as the phone takes it. Outside the screen it is refused before any input, with the
 *  daemon's message. The far edges (x = width, y = height) are on the screen for the daemon but
 *  not for the phone, so they move just inside. */
function screenPoint(phone: Phone, point: Point): Point | CloudProblem {
  const screen = templateInfo(phone.template).screen
  const { width, height, sx, sy } = screenSpace(screen, phone.scale)
  if (!(point.x >= 0 && point.x <= width && point.y >= 0 && point.y <= height)) {
    return new CloudProblem('invalid-request', `point ${point.x},${point.y} is outside the ${width}x${height} screen`)
  }
  return { x: Math.min(point.x / sx, screen.width - EDGE_INSET), y: Math.min(point.y / sy, screen.height - EDGE_INSET) }
}

export type TapInput = ({ x: number; y: number } | { text: string; index?: number }) & { clicks?: 1 | 2 | 3; holdMs?: number }

/** Points in messages, as the daemon prints them (`Int()`). */
const pointLabel = ({ x, y }: Point) => `${Math.trunc(x)},${Math.trunc(y)}`

export async function tap(ctx: Ctx, { lease, command, request, after }: { lease: string; command: 'tap' | 'double-tap' | 'triple-tap' | 'hold'; request: TapInput; after: After }) {
  const holdMs = command === 'hold' ? request.holdMs ?? DEFAULT_HOLD_MS : undefined
  if (holdMs !== undefined && !(holdMs >= MIN_HOLD_MS && holdMs <= MAX_GESTURE_MS)) {
    return new CloudProblem('invalid-request', `durationMs must be between ${MIN_HOLD_MS} and ${MAX_GESTURE_MS}`)
  }
  return input(ctx, {
    lease, command, after,
    prepare: async (phone) => {
      const logs: string[] = []
      let point = 'x' in request ? { x: request.x, y: request.y } : null
      if (!point && 'text' in request) {
        const screen = await readScreen(phone, { language: after.language })
        if (screen instanceof Error) return screen
        const line = pickText({ lines: screen.lines, text: request.text, index: request.index })
        if (line instanceof Error) return line
        point = { x: line.x + line.width / 2, y: line.y + line.height / 2 }
        logs.push(`found "${line.text}" at ${pointLabel(point)}`)
      }
      const target = screenPoint(phone, point!)
      if (target instanceof Error) return target
      const { x, y } = target
      if (holdMs !== undefined) {
        return { input: { kind: 'hold', x, y, ms: holdMs }, message: `held ${pointLabel(point!)} for ${Math.trunc(holdMs)} ms`, logs }
      }
      if (command === 'double-tap') return { input: { kind: 'tap', x, y, clicks: 2 }, message: `double-tapped ${pointLabel(point!)}`, logs }
      if (command === 'triple-tap') return { input: { kind: 'tap', x, y, clicks: 3 }, message: `triple-tapped ${pointLabel(point!)}`, logs }
      return { input: { kind: 'tap', x, y }, message: `tapped ${pointLabel(point!)}`, logs }
    },
  })
}

export async function swipe(ctx: Ctx, { lease, from, to, durationMs, holdMs, after }: { lease: string; from: Point; to: Point; durationMs?: number; holdMs?: number; after: After }) {
  const drag = holdMs !== undefined
  const ms = durationMs ?? (drag ? DEFAULT_DRAG_MS : DEFAULT_SWIPE_MS)
  if (!(ms >= MIN_SWIPE_MS && ms <= MAX_GESTURE_MS)) return new CloudProblem('invalid-request', `durationMs must be between ${MIN_SWIPE_MS} and ${MAX_GESTURE_MS}`)
  if (drag && !(holdMs >= MIN_HOLD_MS && holdMs <= MAX_GESTURE_MS)) return new CloudProblem('invalid-request', `holdMs must be between ${MIN_HOLD_MS} and ${MAX_GESTURE_MS}`)
  return input(ctx, {
    lease, command: drag ? 'hold-drag' : 'swipe', after,
    prepare: async (phone) => {
      const start = screenPoint(phone, from)
      if (start instanceof Error) return start
      const end = screenPoint(phone, to)
      if (end instanceof Error) return end
      const path = `${pointLabel(from)} -> ${pointLabel(to)}`
      if (drag) return { input: { kind: 'drag', from: start, to: end, holdMs, ms }, message: `held ${Math.trunc(holdMs)} ms, then dragged ${path}` }
      return { input: { kind: 'swipe', from: start, to: end, ms }, message: `swiped ${path} in ${Math.trunc(ms)} ms` }
    },
  })
}

export async function scroll(ctx: Ctx, { lease, direction, ticks, at: point, after }: { lease: string; direction: Direction; ticks: number; at?: Point; after: After }) {
  if (!(Number.isInteger(ticks) && ticks >= 1 && ticks <= MAX_SCROLL_TICKS)) return new CloudProblem('invalid-request', `ticks must be between 1 and ${MAX_SCROLL_TICKS}`)
  return input(ctx, {
    lease, command: 'scroll', after,
    prepare: async (phone) => {
      const screen = templateInfo(phone.template).screen
      const center = point ? screenPoint(phone, point) : { x: screen.width / 2, y: screen.height / 2 }
      if (center instanceof Error) return center
      const swipes = scrollStrokes({ direction, ticks, center, screen })
        .map((s): PhoneInput => ({ kind: 'swipe', from: s.from, to: s.to, ms: s.durationMs }))
      for (const input of swipes.slice(0, -1)) {
        const done = await ask({ phone, op: 'send', run: () => phone.device.send({ input, settle: false, signal: phone.signal }) })
        if (done instanceof Error) return done
      }
      return { input: swipes.at(-1)!, message: `scrolled ${direction} ${ticks} ticks` }
    },
  })
}

export function key(ctx: Ctx, { lease, key, after }: { lease: string; key: string; after: After }) {
  return input(ctx, {
    lease, command: 'key', after,
    prepare: async () => {
      const name = key.toLowerCase()
      if (name === 'mute') return new CloudProblem('invalid-request', 'the Mute key is a toggle: use mute or unmute')
      if (name === 'playpause') return new CloudProblem('unsupported-in-mode', 'cloud iPhones have no media keys')
      return { input: { kind: 'key', key: name }, message: `pressed ${name}` }
    },
  })
}

export function type(ctx: Ctx, { lease, text, enter, after }: { lease: string; text: string; enter?: boolean; after: After }) {
  return input(ctx, {
    lease, command: 'type', after,
    prepare: async (phone) => {
      const message = `typed ${text.length} characters${enter ? ' and Enter' : ''}`
      if (!enter) return { input: { kind: 'type', text }, message }
      if (text) {
        const typed = await ask({ phone, op: 'send', run: () => phone.device.send({ input: { kind: 'type', text }, settle: false, signal: phone.signal }) })
        if (typed instanceof Error) return typed
      }
      return { input: { kind: 'key', key: 'enter' }, message }
    },
  })
}

export function wake(ctx: Ctx, { lease, after }: { lease: string; after: After }) {
  return input(ctx, { lease, command: 'wake', after, prepare: async () => ({ input: { kind: 'wake' }, message: 'woke the screen' }) })
}

/** Turns the screen off, and the cloud iPhone stops running on its machine until a command needs
 *  it again (wake, unlock, any input, apps, info): apps in the background stop too. Screenshots
 *  and screen text leave it stopped and answer device-locked. Safe to repeat. */
export async function lock(ctx: Ctx, { lease }: { lease: string }): Promise<ActionResult | CloudProblem> {
  const phone = await openLease(ctx, { lease, command: 'lock' })
  if (phone instanceof Error) return phone
  const locked = await ask({ phone, op: 'lock', run: () => phone.device.lock({ signal: phone.signal }), describe: (r) => ({ 'cloud.pressed': r.pressed }) })
  if (locked instanceof Error) return locked
  return { message: locked.pressed ? 'locked' : 'already locked', logs: [] }
}

export function unlock(ctx: Ctx, { lease, passcode, after }: { lease: string; passcode: string; after: After }) {
  return input(ctx, { lease, command: 'unlock', after, prepare: async () => ({ input: { kind: 'unlock', passcode }, message: 'unlocked' }) })
}

/** A cloud iPhone's sound never leaves its host (the VM has no speaker), so it is always muted. */
export async function mute(ctx: Ctx, { lease, muted }: { lease: string; muted: boolean }): Promise<ActionResult | CloudProblem> {
  const phone = await openLease(ctx, { lease, command: muted ? 'mute' : 'unmute' })
  if (phone instanceof Error) return phone
  if (!muted) return new CloudProblem('unsupported-in-mode', NO_SPEAKER)
  return { message: 'muted: cloud iPhones have no speaker, their sound plays nowhere', logs: [] }
}

// ── apps, info, name ──

export async function listApps(ctx: Ctx, { lease, system }: { lease: string; system?: boolean }): Promise<Schemas['AppList'] | CloudProblem> {
  const phone = await openLease(ctx, { lease, command: 'app list' })
  if (phone instanceof Error) return phone
  const apps = await ask({ phone, op: 'apps', run: () => phone.device.apps({ system: system ?? false, signal: phone.signal }) })
  if (apps instanceof Error) return apps
  return {
    apps: apps
      .map((app) => ({ bundleId: app.bundleId, name: app.name ?? app.bundleId, ...(app.version ? { version: app.version } : {}), ...(app.system ? { system: true } : {}) }))
      .sort((a, b) => Number(a.system ?? false) - Number(b.system ?? false) || a.name.localeCompare(b.name)),
  }
}

type FileArgs = { lease: string; path: string; app?: string }

function dropName({ path, app, maxBytes = MAX_SAVED_FILENAME_BYTES }: { path: string; app?: string; maxBytes?: number }) {
  const name = path.slice(1)
  if (app !== undefined || !path.startsWith('/') || !name || name.startsWith('.') || name !== name.trim() ||
      /[/\\:\p{Cc}\p{Cf}\p{Cs}]/u.test(name) || Buffer.byteLength(name) > maxBytes) {
    return new CloudProblem('invalid-request', `use a single visible filename such as /report.pdf (up to ${maxBytes} bytes), without folders or --app`)
  }
  return name
}

export async function listFiles(ctx: Ctx, { lease, path, app }: FileArgs): Promise<Schemas['FileList'] | CloudProblem> {
  if (app !== undefined || path !== '/') return new CloudProblem('invalid-request', 'list / without --app for the cloud iPhone’s Files drop folder')
  const phone = await openLease(ctx, { lease, command: 'file list' })
  if (phone instanceof Error) return phone
  const files = await ask({ phone, op: 'file-list', run: () => phone.device.listFiles({ signal: phone.signal }) })
  if (files instanceof Error) return files
  return { entries: files.sort((a, b) => a.name.localeCompare(b.name)).map(({ name, size, modified }) =>
    ({ path: `/${name}`, type: 'file', size, modified: modified.toISOString() })) }
}

export async function removeFile(ctx: Ctx, args: FileArgs) {
  const name = dropName(args)
  if (name instanceof Error) return name
  const phone = await openLease(ctx, { lease: args.lease, command: 'file remove' })
  if (phone instanceof Error) return phone
  const result = await ask({ phone, op: 'file-remove', run: () => phone.device.removeFile({ name, signal: phone.signal }) })
  return result instanceof Error ? result : `removed ${args.path}`
}

export async function pullFile(ctx: Ctx, { lease, path, app }: FileArgs): Promise<Response | CloudProblem> {
  if (app === undefined && path.startsWith(PHOTO_DIRECTORY)) return pullPhoto(ctx, { lease, path })
  const name = dropName({ path, app })
  if (name instanceof Error) return name
  return downloadFile(ctx, { lease, name, kind: 'file' })
}

const MAX_PHOTOS = 10_000
const DEFAULT_PHOTO_LIMIT = 20
const PHOTO_DIRECTORY = '/DCIM/'

export async function listPhotos(ctx: Ctx, { lease, limit = DEFAULT_PHOTO_LIMIT }: { lease: string; limit?: number }): Promise<Schemas['FileList'] | CloudProblem> {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PHOTOS) return new CloudProblem('invalid-request', 'photo limit must be an integer from 1 to 10000')
  const phone = await openLease(ctx, { lease, command: 'photo list' })
  if (phone instanceof Error) return phone
  const photos = await ask({ phone, op: 'photo-list', run: () => phone.device.listPhotos({ limit, signal: phone.signal }) })
  if (photos instanceof Error) return photos
  return { entries: photos.map(({ name, size, modified }) => ({ path: PHOTO_DIRECTORY + name, type: 'file', size, modified })) }
}

export async function deletePhotos(ctx: Ctx, { lease, names }: { lease: string; names: string[] }): Promise<string | CloudProblem> {
  if (!names.length || names.length > MAX_PHOTOS || names.some((name) => !photoName.test(name)) || new Set(names).size !== names.length) {
    return new CloudProblem('invalid-request', 'use distinct filenames from photo list, without /DCIM/')
  }
  const phone = await openLease(ctx, { lease, command: 'photo delete' })
  if (phone instanceof Error) return phone
  const result = await ask({ phone, op: 'photo-delete', run: () => phone.device.deletePhotos({ names, signal: phone.signal }) })
  if (result instanceof Error) return result
  if (result.pending) return new CloudProblem('permission-denied', 'deletion not confirmed. Review the Delete prompt on the iPhone, then run photo list to verify. Do not repeat photo delete.')
  return `deleted ${names.length} ${names.length === 1 ? 'item' : 'items'} from Photos`
}

async function pullPhoto(ctx: Ctx, { lease, path }: { lease: string; path: string }): Promise<Response | CloudProblem> {
  const name = path.slice(PHOTO_DIRECTORY.length)
  if (!photoName.test(name)) return new CloudProblem('invalid-request', 'use the exact /DCIM/ path from photo list')
  return downloadFile(ctx, { lease, name, kind: 'photo' })
}

async function downloadFile(ctx: Ctx, { lease, name, kind }: { lease: string; name: string; kind: 'file' | 'photo' }) {
  const readPart = async (offset: number, version?: string) => {
    const phone = await openLease(ctx, { lease, command: `${kind} pull` })
    if (phone instanceof Error) return phone
    if (kind === 'photo') return ask({ phone, op: 'photo-pull', run: () => phone.device.readPhoto({ name, offset, version, signal: phone.signal }) })
    return ask({ phone, op: 'file-pull', run: () => phone.device.readFile({ name, offset, signal: phone.signal }) })
  }
  const first = await readPart(0)
  if (first instanceof Error) return first
  const { size, version } = first
  let offset = first.bytes.length
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (offset) controller.enqueue(first.bytes)
      if (offset === size) controller.close()
    },
    async pull(controller) {
      const part = await readPart(offset, version)
      if (part instanceof Error) return controller.error(part)
      if (part.version !== version || part.size !== size) return controller.error(new CloudProblem('invalid-request', 'file changed. Restart file pull.'))
      controller.enqueue(part.bytes)
      offset += part.bytes.length
      if (offset === size) controller.close()
    },
  }, { highWaterMark: 0 })
  return new Response(body, { headers: {
    'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name),
    'content-disposition': 'attachment', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
  } })
}

function decodeFile(data: string) {
  if (data.length > MAX_MCP_BASE64_CHARS) return new CloudProblem('invalid-request', 'send up to 3 MiB over MCP. Use the CLI for larger files.')
  const bytes = Buffer.from(data, 'base64')
  if (bytes.toString('base64') !== data) return new CloudProblem('invalid-request', 'send data as standard base64')
  return bytes
}

export async function upload(ctx: Ctx, { name, data }: { name: string; data: Request | string }): Promise<Schemas['Upload'] | CloudProblem> {
  const file = dropName({ path: `/${name}` })
  if (file instanceof Error) return new CloudProblem('invalid-request', 'send a single filename such as clip.mp4 without a folder')
  const body = typeof data === 'string' ? decodeFile(data) : data.body
  if (body instanceof Error) return body
  const size = typeof data === 'string' ? data.length : Number(data.headers.get('content-length'))
  if (!body || !Number.isSafeInteger(size) || size <= 0 || size > REQUEST_BODY_MAX_BYTES) {
    return new CloudProblem('invalid-request', 'send a nonempty file with Content-Length, up to 100 MB')
  }
  try {
    return await shareCloudFile({ body, orgId: ctx.orgId, name: file })
  } catch (error) {
    if (!ctx.signal.aborted) captureException(error, { tags: { handler: 'cloud.upload' } })
    return new CloudProblem('internal-error', 'could not create the share link. Try again.')
  }
}

export async function pushFile(ctx: Ctx, { lease, path, app, data }: FileArgs & { data: Request | string }): Promise<string | CloudProblem> {
  const name = dropName({ path, app, maxBytes: MAX_FILENAME_BYTES })
  if (name instanceof Error) return name
  const tooLarge = new CloudProblem('invalid-request', 'use the latest ghosthand CLI to send files up to 2 GB in parts of at most 8 MiB')
  let part: { id: string; offset: number; end: number; total: number } | undefined
  let encoded: string
  if (typeof data === 'string') {
    const bytes = decodeFile(data)
    if (bytes instanceof Error) return bytes
    encoded = data
  } else {
    if (Number(data.headers.get('content-length')) > FILE_PART_BYTES) return tooLarge
    const bytes = await readBounded(data, FILE_PART_BYTES)
    if (bytes === 'too-large') return tooLarge
    const range = data.headers.get('content-range')
    const id = data.headers.get('x-ghosthand-file-id')
    if (range !== null || id !== null) {
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range ?? '')
      if (!id || !z.uuid().safeParse(id).success || !match) {
        return new CloudProblem('invalid-request', 'send X-Ghosthand-File-Id (UUID) and Content-Range: bytes start-end/total together')
      }
      const offset = Number(match[1])
      const end = Number(match[2])
      const total = Number(match[3])
      if (total > MAX_FILE_BYTES) return tooLarge
      if (!bytes.length || end >= total || offset + bytes.length !== end + 1) {
        return new CloudProblem('invalid-request', 'Content-Range must match the part length and file size')
      }
      part = { id, offset, end, total }
    }
    encoded = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
  }
  // A slow upload can outlive its lease. Check ownership just before sending the file.
  const phone = await openLease(ctx, { lease, command: 'file push' })
  if (phone instanceof Error) return phone
  const chunk = part && { transfer: `${phone.n}:${part.id}`, offset: part.offset, total: part.total }
  const saved = await ask({ phone, op: 'file-push', run: () => phone.device.saveFile({ name, data: encoded, part: chunk, signal: phone.signal }) })
  if (saved instanceof Error) return saved
  if (part && part.end + 1 < part.total) {
    if (saved.received !== part.end + 1) return new CloudProblem('internal-error', 'unexpected file offset. Restart the upload.')
    return `received ${saved.received} of ${part.total} bytes`
  }
  if (saved.received !== undefined) return new CloudProblem('internal-error', 'the file was not saved. Restart the upload.')
  if (saved.photos) return `saved ${saved.name} to Photos`
  return `saved to Files > Browse > On My iPhone > ${saved.folder} > ${saved.name}`
}

export async function uninstallApp(ctx: Ctx, { lease, bundleId }: { lease: string; bundleId: string }): Promise<string | CloudProblem> {
  const phone = await openLease(ctx, { lease, command: 'app uninstall' })
  if (phone instanceof Error) return phone
  const done = await ask({ phone, op: 'uninstall', run: () => phone.device.uninstall({ bundleId, signal: phone.signal }) })
  if (done instanceof Error) return done
  return `uninstalled ${bundleId}`
}

export async function deviceInfo(ctx: Ctx, { lease }: { lease: string }): Promise<Schemas['DeviceInfo'] | CloudProblem> {
  const phone = await openLease(ctx, { lease, command: 'info' })
  if (phone instanceof Error) return phone
  const [info, name] = await Promise.all([ask({ phone, op: 'info', run: () => phone.device.info({ signal: phone.signal }) }), phoneName(ctx, phone.phoneId)])
  if (info instanceof Error) return info
  const template = templateInfo(phone.template)
  return {
    udid: phone.phoneId,
    name,
    model: info.model ?? template.model,
    modelName: template.modelName,
    iosVersion: info.iosVersion ?? template.iosVersion,
    ...(info.build ? { build: info.build } : {}),
  }
}

export async function rename(ctx: Ctx, { lease, name }: { lease: string; name: string }): Promise<string | CloudProblem> {
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > MAX_NAME_LENGTH) return new CloudProblem('invalid-request', `the name must be 1 to ${MAX_NAME_LENGTH} characters`)
  const phone = await openLease(ctx, { lease, command: 'rename' })
  if (phone instanceof Error) return phone
  await getDb().update(schema.cloudPhone).set({ name: trimmed })
    .where(orm.and(orm.eq(schema.cloudPhone.cloudPhoneId, phone.phoneId), orm.eq(schema.cloudPhone.orgId, ctx.orgId)))
  return `renamed to ${trimmed}`
}

async function phoneName(ctx: Ctx, phoneId: string): Promise<string> {
  const row = await getDb().query.cloudPhone.findFirst({ where: { cloudPhoneId: phoneId, orgId: ctx.orgId }, columns: { name: true } })
  return row?.name ?? phoneId
}

// ── phone tasks ──

const TASK_ID = /^[A-Za-z0-9_-]{8,64}$/

/** One turn of a phone task on the lease (task.ts). A valid cloud lease means an allowed
 *  cloud phone, whose org has unlimited tasks (billing.ts taskDecision): no quota check here. */
export async function startTask(ctx: Ctx, { lease, prompt, task }: { lease: string; prompt?: string; task?: string }): Promise<{ taskId: string; stream: ReadableStream<Uint8Array> } | CloudProblem> {
  if (!prompt && !task) return new CloudProblem('invalid-request', 'pass a prompt, or the id of a running task to follow it')
  if (task && !TASK_ID.test(task)) return new CloudProblem('invalid-request', 'task ids are 8 to 64 letters, digits, - and _, e.g. tsk_8f2k3x9a1b2c')
  const phone = await openLease(ctx, { lease, command: 'task' })
  if (phone instanceof Error) return phone
  const taskId = task ?? `tsk_${generateId()}`
  const stub = getTask({ orgId: ctx.orgId, taskId })
  if (!prompt) {
    const running = await stub.resume({ stopOnCancel: true })
    if (!running || running === 'gone') return new CloudProblem('invalid-request', `task ${taskId} has no running turn: pass a prompt to continue it`)
    return { taskId, stream: running }
  }
  const template = templateInfo(phone.template)
  const taskPhone: TaskPhone = { name: await phoneName(ctx, phone.phoneId), model: template.modelName, iosVersion: template.iosVersion }
  const message: UIMessage = { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: prompt }] }
  const stream = await stub.send({ orgId: ctx.orgId, taskId, lease: leaseId(phone.n), phone: taskPhone, message, stopOnCancel: true })
  return { taskId, stream }
}

// ── HTTP: the daemon routes under /macs/cloud/v1 ──

const pointSchema = z.object({ x: z.number().min(0), y: z.number().min(0) })
const tapSchema = z.union([pointSchema.strict(), z.object({ text: z.string().min(1), index: z.number().int().min(1).optional() }).strict()])
const holdSchema = z.union([
  pointSchema.extend({ durationMs: z.number().min(MIN_HOLD_MS).max(MAX_GESTURE_MS).optional() }).strict(),
  z.object({ text: z.string().min(1), index: z.number().int().min(1).optional(), durationMs: z.number().min(MIN_HOLD_MS).max(MAX_GESTURE_MS).optional() }).strict(),
])
const BODIES = {
  deletePhotos: z.object({ names: z.array(z.string()).min(1).max(MAX_PHOTOS) }).strict(),
  recording: z.object({ path: z.string().optional(), fps: z.number().optional(), maxDurationSeconds: z.number().optional(), audio: z.boolean().optional() }).strict(),
  networkStart: z.strictObject({ bundleId: z.string() }),
  networkStop: z.strictObject({ recordingId: z.string().optional() }),
  acquire: z.object({
    reason: z.string().min(1), device: z.string().min(1).optional(), mac: z.string().optional(), label: z.string().optional(),
    idleTimeoutSeconds: z.number().min(1).max(86_400).optional(), force: z.boolean().optional(), waitSeconds: z.number().min(1).max(3600).optional(),
  }).strict(),
  swipe: z.object({ from: pointSchema, to: pointSchema, durationMs: z.number().min(MIN_SWIPE_MS).max(MAX_GESTURE_MS).optional() }).strict(),
  holdDrag: z.object({ from: pointSchema, to: pointSchema, holdMs: z.number().min(MIN_HOLD_MS).max(MAX_GESTURE_MS).optional(), durationMs: z.number().min(MIN_SWIPE_MS).max(MAX_GESTURE_MS).optional() }).strict(),
  scroll: z.object({ direction: z.enum(['up', 'down', 'left', 'right']), ticks: z.number().int().min(1).max(MAX_SCROLL_TICKS), at: pointSchema.optional() }).strict(),
  key: z.object({ key: z.string().min(1) }).strict(),
  type: z.object({ text: z.string(), enter: z.boolean().optional() }).strict(),
  unlock: z.object({ passcode: z.string().min(1) }).strict(),
  mute: z.object({ muted: z.boolean() }).strict(),
  name: z.object({ name: z.string().min(1) }).strict(),
  power: z.object({ action: z.enum(['restart', 'shutdown']) }).strict(),
  task: z.object({ prompt: z.string().min(1).optional(), task: z.string().optional() }).strict(),
}

/** Methods openapi.yaml may give a path. */
type Method = 'get' | 'put' | 'post' | 'delete' | 'patch'
/** Every daemon route as `METHOD /path`, from the daemon's openapi.yaml (src/generated/daemon-api.ts). */
type DaemonRoute = {
  [P in keyof paths]: { [M in Method]: [NonNullable<paths[P][M]>] extends [never] ? never : `${Uppercase<M>} ${P}` }[Method]
}[keyof paths]
/** `{lease}` and the other path parameters of a route. */
type PathParams<R> = R extends `${string}{${infer K}}${infer Rest}` ? Record<K, string> & PathParams<Rest> : unknown
type RouteInput<R> = { ctx: Ctx; request: Request; query: URLSearchParams; params: PathParams<R>; after: After }
/** A cloud handler, or why cloud iPhones cannot do the route. */
type Route<R> = ((input: RouteInput<R>) => Promise<Response | CloudProblem | object>) | { unsupported: string }

const NO_MAC = 'cloud iPhones have no Mac: this route belongs to a Mac\'s daemon'

/** Every daemon route: a missing or unknown one fails tsc, so a new daemon route needs a decision here. */
const ROUTES: { [R in DaemonRoute]: Route<R> } = {
  'GET /v1/devices': async ({ ctx }) => {
    const devices = await listDevices(ctx)
    return { devices: devices.map(deviceSchema) } satisfies Schemas['DeviceList']
  },
  'POST /v1/leases': async ({ ctx, request }) => {
    const body = await parseBody(request, BODIES.acquire)
    if (body instanceof Error) return body
    if (body.mac && body.mac !== CLOUD_SLUG) return new CloudProblem('invalid-request', `mac must be ${CLOUD_SLUG} or omitted here`)
    const run = (log?: (message: string) => void) => acquire(ctx, { ...body, log }).then((lease) => (lease instanceof Error ? lease : leaseSchema(lease)))
    // 201 like the daemon: the CLI's generated client reads any other status as a problem.
    if (wantsStream(request)) return eventStream(run, 201)
    const lease = await run()
    return lease instanceof Error ? lease : Response.json(lease, { status: 201 })
  },
  'DELETE /v1/leases/{lease}': async ({ ctx, params }) => messageBody(await release(ctx, params.lease)),
  'GET /v1/leases/{lease}/screenshot': async ({ ctx, query, params, after }) => {
    // The cloud display already includes system dialogs. Native needs no Photos round trip.
    const format = query.get('format') ?? 'png'
    if (format !== 'png' && format !== 'jpeg') return new CloudProblem('invalid-request', 'format must be png or jpeg')
    const shot = await screenshot(ctx, { lease: params.lease, settle: boolParam(query.get('settle')), screentext: boolParam(query.get('screentext')), language: after.language, format })
    if (shot instanceof Error) return shot
    // The size headers are required in every 200 of this route, also the JSON one.
    const size = { 'x-image-width': String(shot.width), 'x-image-height': String(shot.height) }
    if (shot.screen) {
      const { screen, ...screenshot } = shot
      const body = { screenshot, screen } satisfies Schemas['ScreenshotText']
      return Response.json(body, { headers: size })
    }
    const headers: Record<string, string> = { 'content-type': `image/${shot.format}`, ...size }
    if (format === 'png' && shot.format !== 'png') headers['x-note'] = 'this cloud iPhone sends JPEG screenshots'
    return new Response(base64Bytes(shot.data), { headers })
  },
  'POST /v1/leases/{lease}/recording/start': async ({ ctx, request, params }) => {
    const body = await parseBody(request, BODIES.recording)
    if (body instanceof Error) return body
    const result = await startRecording(ctx, { lease: params.lease, ...body })
    return result instanceof Error ? result : Response.json(result, { status: 201 })
  },
  'POST /v1/leases/{lease}/recording/stop': ({ ctx, params }) => stopRecording(ctx, { lease: params.lease }),
  'POST /v1/leases/{lease}/network/start': async ({ ctx, request, params }) => {
    const body = await parseBody(request, BODIES.networkStart)
    if (body instanceof Error) return body
    const result = await startNetworkRecording(ctx, { lease: params.lease, ...body })
    return result instanceof Error ? result : Response.json(result, { status: 201 })
  },
  'POST /v1/leases/{lease}/network/stop': async ({ ctx, request, params }) => {
    const body = await parseBody(request, BODIES.networkStop)
    if (body instanceof Error) return body
    const result = await stopNetworkRecording(ctx, { lease: params.lease, ...body })
    return result instanceof Error ? result : new Response(result.har, {
      headers: {
        'content-type': 'application/json',
        'content-disposition': 'attachment; filename="network.har"',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    })
  },
  'GET /v1/leases/{lease}/text': ({ ctx, query, params, after }) =>
    screenText(ctx, { lease: params.lease, settle: boolParam(query.get('settle')), language: after.language, waitText: after.waitText, timeoutMs: after.timeoutMs }),
  'POST /v1/leases/{lease}/tap': ({ ctx, request, params, after }) =>
    inputRoute({ request, schema: tapSchema, run: (body) => tap(ctx, { lease: params.lease, command: 'tap', request: body, after }) }),
  'POST /v1/leases/{lease}/double-tap': ({ ctx, request, params, after }) =>
    inputRoute({ request, schema: tapSchema, run: (body) => tap(ctx, { lease: params.lease, command: 'double-tap', request: body, after }) }),
  'POST /v1/leases/{lease}/triple-tap': ({ ctx, request, params, after }) =>
    inputRoute({ request, schema: tapSchema, run: (body) => tap(ctx, { lease: params.lease, command: 'triple-tap', request: body, after }) }),
  'POST /v1/leases/{lease}/hold': ({ ctx, request, params, after }) =>
    inputRoute({ request, schema: holdSchema, run: ({ durationMs, ...body }) => tap(ctx, { lease: params.lease, command: 'hold', request: { ...body, holdMs: durationMs }, after }) }),
  'POST /v1/leases/{lease}/swipe': ({ ctx, request, params, after }) =>
    inputRoute({ request, schema: BODIES.swipe, run: (body) => swipe(ctx, { lease: params.lease, ...body, after }) }),
  'POST /v1/leases/{lease}/hold-drag': ({ ctx, request, params, after }) =>
    inputRoute({ request, schema: BODIES.holdDrag, run: (body) => swipe(ctx, { lease: params.lease, ...body, holdMs: body.holdMs ?? DEFAULT_HOLD_MS, after }) }),
  'POST /v1/leases/{lease}/scroll': ({ ctx, request, params, after }) =>
    inputRoute({ request, schema: BODIES.scroll, run: (body) => scroll(ctx, { lease: params.lease, ...body, after }) }),
  'POST /v1/leases/{lease}/key': ({ ctx, request, params, after }) =>
    inputRoute({ request, schema: BODIES.key, run: (body) => key(ctx, { lease: params.lease, key: body.key, after }) }),
  'POST /v1/leases/{lease}/type': ({ ctx, request, params, after }) =>
    inputRoute({ request, schema: BODIES.type, run: (body) => type(ctx, { lease: params.lease, ...body, after }) }),
  'POST /v1/leases/{lease}/wake': async ({ ctx, request, params, after }) => {
    const run = () => wake(ctx, { lease: params.lease, after })
    return wantsStream(request) ? eventStream(run) : run()
  },
  'POST /v1/leases/{lease}/lock': ({ ctx, params }) => lock(ctx, { lease: params.lease }),
  'POST /v1/leases/{lease}/unlock': ({ ctx, request, params, after }) =>
    inputRoute({ request, schema: BODIES.unlock, run: (body) => unlock(ctx, { lease: params.lease, passcode: body.passcode, after }) }),
  'POST /v1/leases/{lease}/mute': ({ ctx, request, params }) =>
    inputRoute({ request, schema: BODIES.mute, run: (body) => mute(ctx, { lease: params.lease, muted: body.muted }) }),
  'GET /v1/leases/{lease}/apps': ({ ctx, query, params }) => listApps(ctx, { lease: params.lease, system: boolParam(query.get('system')) }),
  'DELETE /v1/leases/{lease}/apps/{bundle}': async ({ ctx, params }) => messageBody(await uninstallApp(ctx, { lease: params.lease, bundleId: params.bundle })),
  'GET /v1/leases/{lease}/info': ({ ctx, params }) => deviceInfo(ctx, { lease: params.lease }),
  'PUT /v1/leases/{lease}/name': async ({ ctx, request, params }) => {
    const body = await parseBody(request, BODIES.name)
    if (body instanceof Error) return body
    return messageBody(await rename(ctx, { lease: params.lease, name: body.name }))
  },
  'POST /v1/leases/{lease}/task': async ({ ctx, request, params }) => {
    const body = await parseBody(request, BODIES.task)
    if (body instanceof Error) return body
    const turn = await startTask(ctx, { lease: params.lease, prompt: body.prompt, task: body.task })
    if (turn instanceof Error) return turn
    if (!wantsStream(request)) {
      const result = await finishTask({ ...turn, signal: ctx.signal })
      return result instanceof Error ? result : Response.json(result, { headers: { 'ghosthand-task': turn.taskId } })
    }
    // Closing the stream stops the turn (stopOnCancel), like the daemon.
    return new Response(turn.stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'ghosthand-task': turn.taskId } })
  },
  'GET /v1/leases/{lease}/assistive-touch': { unsupported: 'cloud iPhones take touches directly; there is no AssistiveTouch pointer' },
  'PUT /v1/leases/{lease}/assistive-touch': { unsupported: 'cloud iPhones take touches directly; there is no AssistiveTouch pointer' },
  'GET /v1/leases/{lease}/control': { unsupported: 'cloud iPhones have one control mode' },
  'PUT /v1/leases/{lease}/control': { unsupported: 'cloud iPhones have one control mode' },
  'DELETE /v1/leases/{lease}/bluetooth': { unsupported: 'cloud iPhones have no Bluetooth bond' },
  'GET /v1/leases/{lease}/files': ({ ctx, params, query }) =>
    listFiles(ctx, { lease: params.lease, path: query.get('path') ?? '', app: query.get('app') ?? undefined }),
  'DELETE /v1/leases/{lease}/files': async ({ ctx, params, query }) =>
    messageBody(await removeFile(ctx, { lease: params.lease, path: query.get('path') ?? '', app: query.get('app') ?? undefined })),
  'GET /v1/leases/{lease}/files/content': ({ ctx, params, query }) =>
    pullFile(ctx, { lease: params.lease, path: query.get('path') ?? '', app: query.get('app') ?? undefined }),
  'PUT /v1/leases/{lease}/files/content': async ({ ctx, params, query, request }) =>
    messageBody(await pushFile(ctx, { lease: params.lease, path: query.get('path') ?? '', app: query.get('app') ?? undefined, data: request })),
  'GET /v1/leases/{lease}/photos': ({ ctx, params, query }) =>
    listPhotos(ctx, { lease: params.lease, limit: query.has('limit') ? Number(query.get('limit')) : undefined }),
  'POST /v1/leases/{lease}/photos/delete': async ({ ctx, request, params }) => {
    const body = await parseBody(request, BODIES.deletePhotos)
    if (body instanceof Error) return body
    return messageBody(await deletePhotos(ctx, { lease: params.lease, names: body.names }))
  },
  'GET /v1/leases/{lease}/logs': { unsupported: 'the system log is not available on cloud iPhones' },
  'POST /v1/leases/{lease}/power': async ({ ctx, request, params }) => {
    const body = await parseBody(request, BODIES.power)
    if (body instanceof Error) return body
    return messageBody(await power(ctx, { lease: params.lease, action: body.action }))
  },
  'POST /v1/leases/{lease}/random': { unsupported: 'random values are saved on a Mac; cloud iPhones have none' },
  'GET /v1/random': { unsupported: 'random values are saved on a Mac; cloud iPhones have none' },
  'POST /v1/uploads': async ({ ctx, query, request }) => {
    const result = await upload(ctx, { name: query.get('name') ?? '', data: request })
    return result instanceof Error ? result : Response.json(result, { status: 201 })
  },
  'GET /v1/phones': { unsupported: NO_MAC },
  'PUT /v1/phones/{phone}/control': { unsupported: NO_MAC },
  'POST /v1/phones/{phone}/key': { unsupported: NO_MAC },
  'POST /v1/phones/{phone}/type': { unsupported: NO_MAC },
  'POST /v1/phones/{phone}/tap': { unsupported: NO_MAC },
  'POST /v1/phones/{phone}/swipe': { unsupported: NO_MAC },
  'POST /v1/phones/{phone}/release': { unsupported: NO_MAC },
  'GET /v1/setup/status': { unsupported: 'cloud iPhones need no setup: list them, then acquire one' },
  'POST /v1/setup/pairing': { unsupported: 'cloud iPhones need no setup: list them, then acquire one' },
  'POST /v1/setup/permissions': { unsupported: 'cloud iPhones need no setup: list them, then acquire one' },
  'GET /v1/account': { unsupported: NO_MAC },
  'DELETE /v1/account': { unsupported: NO_MAC },
  'POST /v1/account/login': { unsupported: NO_MAC },
  'POST /v1/tunnel/tokens': { unsupported: NO_MAC },
  'DELETE /v1/tunnel/tokens/{id}': { unsupported: NO_MAC },
  'GET /v1/daemon': { unsupported: NO_MAC },
  'POST /v1/daemon/stop': { unsupported: NO_MAC },
  'POST /v1/daemon/restart': { unsupported: NO_MAC },
  'POST /v1/daemon/update': { unsupported: NO_MAC },
  'GET /v1/openapi.yaml': { unsupported: NO_MAC },
}

/** The routes as matchers, with fixed paths before parameterized paths. */
const MATCHERS = (Object.keys(ROUTES) as DaemonRoute[]).map((key) => {
  const [method = '', template = ''] = key.split(' ')
  const names = [...template.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!)
  const pattern = new RegExp(`^${template.replace(/\{[^}]+\}/g, '([^/]+)')}$`)
  return { key, method, template, names, pattern }
}).sort((a, b) => a.names.length - b.names.length)

/** One daemon API request for the org's cloud iPhones. `path` is `/v1/...` with its query. */
export async function cloudApi({ orgId, request, path }: { orgId: string; request: Request; path: string }): Promise<Response> {
  const url = new URL(path, 'https://cloud')
  const ctx: Ctx = { orgId, signal: request.signal }
  const answer = await route({ ctx, request, url })
  if (answer instanceof Response) return answer
  if (answer instanceof CloudProblem) return problemResponse(answer)
  return Response.json(answer)
}

async function route({ ctx, request, url }: { ctx: Ctx; request: Request; url: URL }): Promise<Response | CloudProblem | object> {
  const { pathname, searchParams: query } = url
  let found: { key: DaemonRoute; template: string; params: Record<string, string> } | undefined
  for (const m of MATCHERS) {
    const match = m.method === request.method ? pathname.match(m.pattern) : null
    if (!match) continue
    const values = m.names.map((_, i) => decodeParam(match[i + 1]!))
    if (values.includes(null)) return new CloudProblem('invalid-request', `${pathname} has malformed percent-encoding`)
    found = { key: m.key, template: m.template, params: Object.fromEntries(m.names.map((name, i) => [name, values[i]!])) }
    break
  }
  if (!found) return new CloudProblem('unsupported-in-mode', `${request.method} ${pathname} is not available for cloud iPhones`)
  if (query.has('scale')) ctx = { ...ctx, scale: Number(query.get('scale')) }
  const after: After = {
    waitText: query.get('waitText') ?? undefined,
    timeoutMs: numberParam(query.get('timeoutMs')),
    screenshot: query.get('screenshot') === 'png' || query.get('screenshot') === 'jpeg' ? query.get('screenshot') as 'png' | 'jpeg' : undefined,
    screentext: boolParam(query.get('screentext')),
    fast: boolParam(query.get('fast')),
    language: query.get('language') || undefined,
  }
  return runRoute(found.key, { ctx, request, query, params: found.params, after })
}

function runRoute<R extends DaemonRoute>(key: R, input: Omit<RouteInput<R>, 'params'> & { params: Record<string, string> }): Promise<Response | CloudProblem | object> | CloudProblem {
  const handler: Route<R> = ROUTES[key]
  if ('unsupported' in handler) return new CloudProblem('unsupported-in-mode', `${key} is not available for cloud iPhones: ${handler.unsupported}`)
  // The matcher read exactly the parameters the route's template names.
  return handler({ ...input, params: input.params as PathParams<R> })
}

/** An input route: the body, then the input, as a stream when the client asks for one. */
async function inputRoute<T extends z.ZodType>({ request, schema, run }: { request: Request; schema: T; run: (body: z.infer<T>) => Promise<ActionResult | CloudProblem> }) {
  const body = await parseBody(request, schema)
  if (body instanceof Error) return body
  return wantsStream(request) ? eventStream(() => run(body)) : run(body)
}

function messageBody(message: string | CloudProblem): Schemas['Message'] | CloudProblem {
  return message instanceof Error ? message : { message }
}

export function deviceSchema(device: CloudDevice): Device {
  return {
    id: device.phoneId, mac: CLOUD_SLUG, name: device.name, model: device.model, modelName: device.modelName,
    iosVersion: device.iosVersion, control: 'bluetooth', ...(device.lease ? { lease: leaseInfoSchema(device.lease) } : {}),
    cloud: { state: device.state, subscriptionActive: device.allowed, machineOnline: device.online },
  }
}

export function leaseInfoSchema(info: LeaseInfo): Schemas['LeaseInfo'] {
  return {
    ...(info.label ? { label: info.label } : {}), reason: info.reason, acquiredAt: iso(info.acquiredAt),
    lastUsedAt: iso(info.lastUsedAt), ...(info.lastCommand ? { lastCommand: info.lastCommand } : {}), expiresAt: iso(info.expiresAt),
  }
}

function leaseSchema(lease: CloudLease): Schemas['Lease'] {
  return {
    id: lease.id, device: lease.phoneId, deviceName: lease.deviceName, ...(lease.label ? { label: lease.label } : {}), reason: lease.reason,
    idleTimeoutSeconds: lease.idleTimeoutS, expiresAt: iso(lease.expiresAt), ...(lease.replaced ? { replaced: leaseInfoSchema(lease.replaced) } : {}),
  }
}

function problemResponse(problem: CloudProblem): Response {
  return Response.json(problem.body, { status: problem.status, headers: { 'content-type': 'application/problem+json' } })
}

function wantsStream(request: Request): boolean {
  return request.headers.get('accept')?.includes('text/event-stream') ?? false
}

/** The daemon's stream mode: `: ping` comments, then `result` or `error` (the status is the route's success status). */
/** SSE like the daemon's: `log` events (the CLI prints them on stderr), then `result` or `error`. */
function eventStream(run: (log: (message: string) => void) => Promise<object | CloudProblem>, status = 200): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const ping = setInterval(() => controller.enqueue(encoder.encode(': ping\n\n')), KEEPALIVE_MS)
      const log = (message: string) => controller.enqueue(encoder.encode(`event: log\ndata: ${JSON.stringify({ message })}\n\n`))
      // Problems are returned, never thrown: a throw is unexpected, and its message is not for a tenant.
      const result = await run(log).catch((cause) => {
        captureException(cause, { tags: { handler: 'cloud.stream' } })
        return new CloudProblem('internal-error', 'the cloud iPhone request failed unexpectedly')
      })
      clearInterval(ping)
      const [event, data] = result instanceof CloudProblem ? ['error', result.body] : ['result', result]
      controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
      controller.close()
    },
  })
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } })
}

async function parseBody<T extends z.ZodType>(request: Request, schema: T): Promise<z.infer<T> | CloudProblem> {
  const text = await request.text()
  let value: unknown
  try {
    value = text ? JSON.parse(text) : {}
  } catch {
    return new CloudProblem('invalid-request', 'the body is not JSON')
  }
  const parsed = schema.safeParse(value)
  if (parsed.success) return parsed.data
  return new CloudProblem('invalid-request', parsed.error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`).join('; '))
}

/** A path parameter, or null when its percent-encoding is malformed. */
function decodeParam(value: string): string | null {
  try {
    return decodeURIComponent(value)
  } catch {
    return null
  }
}

function boolParam(value: string | null): boolean {
  return value === 'true' || value === '1'
}

function numberParam(value: string | null): number | undefined {
  if (value === null || value === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

function iso(ms: number): string {
  return new Date(ms).toISOString()
}

export function base64Bytes(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/** Width and height from a JPEG's start-of-frame marker. */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let i = 2
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) return null
    const marker = bytes[i + 1]!
    const length = (bytes[i + 2]! << 8) | bytes[i + 3]!
    // SOF0-SOF15, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: (bytes[i + 5]! << 8) | bytes[i + 6]!, width: (bytes[i + 7]! << 8) | bytes[i + 8]! }
    }
    i += 2 + length
  }
  return null
}

function sleep({ ms, signal }: { ms: number; signal: AbortSignal }): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}
