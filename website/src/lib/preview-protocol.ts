// Live preview protocol: one viewer ⇄ producer session, the same on every hop (docs/live-previews.md).
//
//   Mac app ⇄ local daemon (daemon.sock)   browser ⇄ PreviewRelay   PreviewRelay ⇄ Mac daemon / cloud host
//
// Binary WebSocket messages are frames: a 20-byte header, then the image. Text messages are
// JSON control: `hello` and `credit` from the viewer, `state` from the producer, `bye` from
// either. A producer sends a frame only while the viewer has credit, so no hop ever queues.
// Take Control: the viewer sends `input` (points as fractions of the screen) and `release`; the
// producer answers each input with `done`, and may send a `note` for the person later (a tap
// that changed nothing). A person's input never takes or needs a lease.
// The relay policy below (who gets a frame, when to ask upstream, which size) is pure.
// The daemon implements the same wire format; daemon-parity.json `preview` checks both.

import { z } from 'zod'

export const PREVIEW_VERSION = 1
export const HEADER_BYTES = 20
export const CODEC_JPEG = 1

export type FrameHeader = { codec: number; width: number; height: number; seq: number; capturedAt: number }

/** Header layout, big-endian: u8 version, u8 codec, u16 width, u16 height, u16 reserved, u32 seq, f64 capture time (ms since epoch). */
export function encodeFrame({ header, image }: { header: FrameHeader; image: Uint8Array }): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(HEADER_BYTES + image.length)
  const view = new DataView(bytes.buffer)
  view.setUint8(0, PREVIEW_VERSION)
  view.setUint8(1, header.codec)
  view.setUint16(2, header.width)
  view.setUint16(4, header.height)
  view.setUint32(8, header.seq)
  view.setFloat64(12, header.capturedAt)
  bytes.set(image, HEADER_BYTES)
  return bytes
}

export function decodeFrameHeader(bytes: Uint8Array): FrameHeader | Error {
  if (bytes.length <= HEADER_BYTES) return new Error(`preview frame is ${bytes.length} bytes, shorter than its header`)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = view.getUint8(0)
  if (version !== PREVIEW_VERSION) return new Error(`preview frame version ${version}, expected ${PREVIEW_VERSION}`)
  return { codec: view.getUint8(1), width: view.getUint16(2), height: view.getUint16(4), seq: view.getUint32(8), capturedAt: view.getFloat64(12) }
}

export const PREVIEW_STATES = [
  'connecting', 'live', 'locked', 'screen-off', 'stopped', 'mac-offline', 'needs-setup', 'needs-update', 'not-allowed', 'unavailable', 'ended',
] as const
export type PreviewState = (typeof PREVIEW_STATES)[number]

const fraction = z.number().min(0).max(1)
const point = z.object({ x: fraction, y: fraction })
/** A person's input. `x`, `y`: fractions of the upright screen, 0 to 1 from the top left. */
const inputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('tap'), x: fraction, y: fraction }),
  z.object({ kind: z.literal('swipe'), from: point, to: point, ms: z.number().int().min(50).max(5000) }),
  z.object({ kind: z.literal('key'), key: z.string().min(1).max(40) }),
  z.object({ kind: z.literal('type'), text: z.string().min(1).max(500) }),
])
export type ViewerInput = z.infer<typeof inputSchema>

const controlSchema = z.discriminatedUnion('t', [
  z.object({ t: z.literal('hello'), width: z.number().int().min(60).max(2000), quality: z.number().min(0.1).max(1), fps: z.number().min(1).max(30) }),
  z.object({ t: z.literal('credit'), n: z.number().int().min(1).max(8) }),
  z.object({ t: z.literal('state'), state: z.enum(PREVIEW_STATES), detail: z.string().max(500).optional() }),
  z.object({ t: z.literal('bye'), reason: z.string().max(500) }),
  z.object({ t: z.literal('input'), id: z.number().int().min(1).max(2 ** 31 - 1), input: inputSchema }),
  z.object({ t: z.literal('done'), id: z.number().int().min(1).max(2 ** 31 - 1), error: z.string().max(500).optional() }),
  z.object({ t: z.literal('release') }),
  z.object({ t: z.literal('note'), detail: z.string().max(500) }),
])
export type Control = z.infer<typeof controlSchema>
export type Hello = Extract<Control, { t: 'hello' }>

export function parseControl(text: string): Control | Error {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return new Error('preview control message is not JSON')
  }
  const parsed = controlSchema.safeParse(value)
  return parsed.success ? parsed.data : new Error(`invalid preview control message: ${parsed.error.issues[0]?.message ?? 'unknown'}`)
}

// ── relay policy ──

/** A viewer of the relay: what it asked for, credits it gave, the newest frame it has. */
export type Viewer = { id: string; width: number; fps: number; credits: number; seen: number }

/** Through the internet: at most this many frames per second, this many pixels wide. Viewers
 *  ask 10 while watching and 24 while in Take Control. */
export const REMOTE_MAX_FPS = 24
export const MAX_WIDTH = 1290
export const MAX_VIEWERS = 4
export const MAX_CREDITS = 4
/** Quality steps, best first; the relay moves one step at a time. */
export const TIERS = [
  { scale: 1, quality: 0.7 },
  { scale: 1, quality: 0.5 },
  { scale: 0.75, quality: 0.5 },
  { scale: 0.5, quality: 0.45 },
] as const
/** A step up waits for this long with fast credits. */
export const CALM_MS = 10_000
/** Frames asked upstream at once: one more is on its way while the last one travels, so the
 *  frame rate is not one frame per round trip (110 to 230 ms Mac to browser, preview 2026-12-13). */
export const UPSTREAM_CREDITS = 2
/** Credits come back at least this slowly on a fast link (a round trip), so faster asks never
 *  make frames smaller. */
const ACK_FLOOR_MS = 100

/** What the relay asks its producer for: the largest viewer, at the current step. Null without viewers. */
export function upstreamHello({ viewers, tier }: { viewers: Viewer[]; tier: number }): Hello | null {
  if (!viewers.length) return null
  const step = TIERS[Math.min(Math.max(tier, 0), TIERS.length - 1)]!
  const width = Math.min(MAX_WIDTH, Math.max(...viewers.map((v) => v.width)))
  return { t: 'hello', width: Math.max(60, Math.round(width * step.scale)), quality: step.quality, fps: Math.min(REMOTE_MAX_FPS, Math.max(...viewers.map((v) => v.fps))) }
}

/** Viewers that get frame `seq` now: they have credit and an older frame. */
export function receivers({ viewers, seq }: { viewers: Viewer[]; seq: number }): string[] {
  return viewers.filter((v) => v.credits > 0 && v.seen < seq).map((v) => v.id)
}

/** Up to UPSTREAM_CREDITS frames asked upstream, only while some viewer can take a frame: the
 *  fastest viewer sets the pace, slower ones get the newest frame when they are ready. */
export function needsUpstreamCredit({ viewers, outstanding }: { viewers: Viewer[]; outstanding: number }): boolean {
  return outstanding < UPSTREAM_CREDITS && viewers.some((v) => v.credits > 0)
}

/** `ackMs`: how long the fastest viewer took to give credit back for its last frames (median).
 *  Slow credits mean the frames are too big for the link: one step down. Fast credits for
 *  CALM_MS: one step up. */
export function nextTier({ tier, ackMs, fps, calmSince, now }: { tier: number; ackMs: number; fps: number; calmSince: number; now: number }): { tier: number; calmSince: number } {
  const interval = Math.max(1000 / fps, ACK_FLOOR_MS)
  if (ackMs > 2 * interval) return { tier: Math.min(tier + 1, TIERS.length - 1), calmSince: now }
  if (ackMs > interval) return { tier, calmSince: now }
  if (tier > 0 && now - calmSince >= CALM_MS) return { tier: tier - 1, calmSince: now }
  return { tier, calmSince }
}
