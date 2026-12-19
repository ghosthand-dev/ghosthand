// The pure core of the cloud daemon API (api.ts, mcp.ts): problems, phone templates, and the
// daemon's Controller logic that cloud iPhones redo without a daemon: tap-by-text matching,
// waitText, scroll strokes, OCR shaping and a phone task's answer. src/fixtures/daemon-parity.json (copied from the
// daemon by pnpm generate-docs) holds cases both must answer the same: parity.test.ts here,
// parity-tests.swift in the daemon.

import type { TextBlock } from '@ghosthand/cloud'
import { parseJsonEventStream, readUIMessageStream, uiMessageChunkSchema, type UIMessage } from 'ai'
import type { components } from '../generated/daemon-api.ts'

type Schemas = components['schemas']
type ScreenText = Schemas['ScreenText']
export type ProblemCode = Schemas['Problem']['code']
export type Point = { x: number; y: number }
export type Direction = 'up' | 'down' | 'left' | 'right'

const DEFAULT_WAIT_TEXT_MS = 5_000
const MAX_WAIT_TEXT_MS = 60_000
/** Screen points one wheel tick scrolls on a USB iPhone (`ghosthand scroll --help`). */
const POINTS_PER_TICK = 100
/** A scroll drag covers at most this much of the screen side; longer scrolls repeat it. */
const SCROLL_STROKE_FRACTION = 0.7
/** Scroll drags stay between these fractions of the screen side. */
const SCROLL_LOW_FRACTION = 0.15
const SCROLL_HIGH_FRACTION = 0.85
const SCROLL_MS_PER_POINT = 1.5

const PROBLEMS: Partial<Record<ProblemCode, [status: number, title: string]>> = {
  'invalid-request': [400, 'Invalid request'],
  'not-found': [404, 'Not found'],
  'device-not-found': [404, 'Device not found'],
  'no-device': [404, 'No iPhone connected'],
  'multiple-devices': [409, 'Several iPhones connected'],
  'device-locked': [409, 'iPhone locked'],
  'permission-denied': [403, 'Permission required'],
  'recording-active': [409, 'Recording already running'],
  'recording-consent': [409, 'Recording approval required'],
  'recording-unavailable': [409, 'Recording with sound unavailable'],
  'recording-denied': [403, 'Recording not approved'],
  'no-recording': [404, 'No recording'],
  'recording-failed': [500, 'Recording failed'],
  'text-not-found': [404, 'Text not on screen'],
  'wait-text-timeout': [504, 'Expected text did not appear'],
  'lease-invalid': [403, 'Lease not valid'],
  'device-leased': [409, 'iPhone leased by another client'],
  'subscription-required': [402, 'Subscription required'],
  'unsupported-in-mode': [409, 'Not available in this control mode'],
  'tunnel-offline': [503, 'Tunnel offline'],
  'task-failed': [502, 'Task failed'],
  'cancelled': [499, 'Client closed request'],
  'internal-error': [500, 'Internal error'],
}

/** A daemon problem (`application/problem+json`), returned as a value by every op. */
export class CloudProblem extends Error {
  readonly code: ProblemCode
  readonly status: number
  readonly title: string
  constructor(code: ProblemCode, detail: string) {
    super(detail)
    this.name = 'CloudProblem'
    const [status, title] = PROBLEMS[code] ?? [500, 'Internal error']
    this.code = code
    this.status = status
    this.title = title
  }

  get body(): Schemas['Problem'] {
    return { code: this.code, title: this.title, status: this.status, detail: this.message }
  }
}

export type Template = {
  model: string
  modelName: string
  iosVersion: string
  /** Screen size in points: the coordinates of input, OCR and screenshots. */
  screen: { width: number; height: number }
}

/** What a phone is, by the template it was made from (cloud_phone.template). */
export const TEMPLATES: Record<string, Template> = {
  '070b8b292f54': { model: 'iPhone17,3', modelName: 'iPhone 16', iosVersion: '27.0.1', screen: { width: 393, height: 852 } },
  'f87defb8ca20': { model: 'iPhone17,3', modelName: 'iPhone 16', iosVersion: '27.0.1', screen: { width: 393, height: 852 } },
  '0889df472b24': { model: 'iPhone17,3', modelName: 'iPhone 16', iosVersion: '27.0.1', screen: { width: 393, height: 852 } },
}

/** The oldest iOS of any template: a catalog app has one file, so it picks versions every phone may run. */
export const FLEET_IOS = Object.values(TEMPLATES).map((template) => template.iosVersion).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))[0]!

/** Where hosts download catalog app files (cli-api.ts): `<path>/<unguessable name>`. */
export const CATALOG_FILES_PATH = '/api/cli/apps/files'

/** The template of new phones. Every host must hold it before a deploy selects it. */
export const DEFAULT_TEMPLATE = '0889df472b24'

export function templateInfo(key: string): Template {
  const template = TEMPLATES[key]
  if (!template) throw new Error(`unknown cloud iPhone template ${key}: add it to TEMPLATES in src/cloud/core.ts`)
  return template
}

/** All current cloud panels have three native pixels per point. Round each axis like the daemon. */
export function screenSpace(screen: { width: number; height: number }, scale?: number) {
  const factor = scale === undefined ? 1 : scale * 3
  const width = Math.max(1, Math.round(screen.width * factor))
  const height = Math.max(1, Math.round(screen.height * factor))
  return { width, height, sx: width / screen.width, sy: height / screen.height }
}

/** A phone's text blocks (box centers in points) as daemon lines (top-left corners, rounded), top
 *  to bottom, then left to right. Daemon: `OCR.textLines`; daemon-parity.json checks both. */
export function ocrScreen({ blocks, screen, scale }: { blocks: TextBlock[]; screen: { width: number; height: number }; scale?: number }): ScreenText {
  const { width, height, sx, sy } = screenSpace(screen, scale)
  const lines = blocks.map((b) => ({
    text: b.text, x: Math.round((b.x - b.width / 2) * sx), y: Math.round((b.y - b.height / 2) * sy),
    width: Math.round(b.width * sx), height: Math.round(b.height * sy), confidence: b.confidence,
  })).sort((a, b) => a.y - b.y || a.x - b.x)
  return { width, height, lines }
}

export type WaitText = { text: string; timeoutMs: number }

/** `waitText` and `timeoutMs` checked before any input, like the daemon's `AfterInput.verification`.
 *  Undefined: no wait. daemon-parity.json checks both. */
export function checkWaitText({ waitText, timeoutMs }: { waitText?: string; timeoutMs?: number }): WaitText | undefined | CloudProblem {
  if (waitText === undefined) {
    return timeoutMs === undefined ? undefined : new CloudProblem('invalid-request', 'timeoutMs needs waitText; no input was sent')
  }
  if (!waitText.trim()) return new CloudProblem('invalid-request', 'waitText needs nonempty text; no input was sent')
  const timeout = timeoutMs ?? DEFAULT_WAIT_TEXT_MS
  if (!Number.isFinite(timeout) || timeout < 1 || timeout > MAX_WAIT_TEXT_MS) {
    return new CloudProblem('invalid-request', `timeoutMs must be 1...${MAX_WAIT_TEXT_MS} (default: ${DEFAULT_WAIT_TEXT_MS}); no input was sent`)
  }
  return { text: waitText, timeoutMs: timeout }
}

/** A line contains the text, case-insensitive (the daemon's `TextVerification.observe`). */
export function hasText({ lines, text }: { lines: ScreenText['lines']; text: string }): boolean {
  const needle = text.toLowerCase()
  return lines.some((line) => line.text.toLowerCase().includes(needle))
}

/** The daemon's rule (`TextMatch.pick`): lines equal to the text win over lines that contain it;
 *  several need `index`. daemon-parity.json checks both. */
export function pickText({ lines, text, index }: { lines: ScreenText['lines']; text: string; index?: number }): ScreenText['lines'][number] | CloudProblem {
  const query = text.toLowerCase()
  const exact = lines.filter((line) => line.text.toLowerCase() === query)
  const matches = (exact.length ? exact : lines.filter((line) => line.text.toLowerCase().includes(query))).sort((a, b) => a.y - b.y || a.x - b.x)
  if (!matches.length) return new CloudProblem('text-not-found', `no text "${text}" on screen (${lines.length} OCR lines; run \`ghosthand screentext\` to see them)`)
  if (index !== undefined) {
    return matches[index - 1] ?? new CloudProblem('invalid-request', `index must be 1...${matches.length}`)
  }
  if (matches.length === 1) return matches[0]!
  const list = matches.map((line, i) => `  ${i + 1}. ${line.x},${line.y} ${line.text}`).join('\n')
  return new CloudProblem('invalid-request', `${matches.length} lines match "${text}"; pick one with index (CLI: --index):\n${list}`)
}

// ── input ──

/** Wheel ticks as slow drags of 100 points per tick, at most 70% of the screen each, kept between
 *  15% and 85% of it: `down` shows content further down, so the finger moves up. The daemon's XCTest
 *  mode does the same (`XCTestDriver.scrollStrokes`, plus an 80 ms pause before lifting the finger
 *  that a cloud swipe cannot do); daemon-parity.json checks both. Points in, points out. */
export function scrollStrokes({ direction, ticks, center, screen }: { direction: Direction; ticks: number; center: Point; screen: { width: number; height: number } }): { from: Point; to: Point; durationMs: number }[] {
  const vertical = direction === 'up' || direction === 'down'
  const side = vertical ? screen.height : screen.width
  const sign = direction === 'down' || direction === 'right' ? -1 : 1
  const strokes: { from: Point; to: Point; durationMs: number }[] = []
  for (let left = ticks * POINTS_PER_TICK; left > 0;) {
    const d = Math.min(left, side * SCROLL_STROKE_FRACTION)
    const c = vertical ? center.y : center.x
    const lo = side * SCROLL_LOW_FRACTION
    const hi = side * SCROLL_HIGH_FRACTION
    const [minStart, maxStart] = sign < 0 ? [lo + d, hi] : [lo, hi - d]
    const start = Math.min(Math.max(c - sign * d / 2, minStart), maxStart)
    const end = start + sign * d
    const durationMs = Math.trunc(d * SCROLL_MS_PER_POINT)
    strokes.push(vertical
      ? { from: { x: center.x, y: start }, to: { x: center.x, y: end }, durationMs }
      : { from: { x: start, y: center.y }, to: { x: end, y: center.y }, durationMs })
    left -= d
  }
  return strokes
}

/** Reads a phone task's turn (task.ts SSE) to its end, like the daemon's TaskTurn: the answer is
 *  its last text part, an `error` chunk fails it. A client that goes away cancels the stream,
 *  which stops the turn (task.ts `stopOnCancel`). */
export async function finishTask({ taskId, stream, signal }: { taskId: string; stream: ReadableStream<Uint8Array>; signal: AbortSignal }): Promise<{ task: string; text: string } | CloudProblem> {
  let error: string | undefined
  let message: UIMessage | undefined
  const bytes = stream.pipeThrough(new TransformStream(), { signal })
  const chunks = parseJsonEventStream({ stream: bytes, schema: uiMessageChunkSchema }).pipeThrough(new TransformStream({
    // task.ts writes each chunk with JSON.stringify: one that does not parse is a bug, reported as the error.
    transform: (parsed, controller) => {
      if (!parsed.success) throw parsed.error
      controller.enqueue(parsed.value)
    },
  }))
  // Stream failures (the abort too) reach onError, not the loop.
  const messages = readUIMessageStream({
    stream: chunks,
    onError: (cause) => {
      error = cause instanceof Error ? cause.message : String(cause)
    },
  })
  for await (const partial of messages) message = partial
  if (signal.aborted) return new CloudProblem('cancelled', 'the client went away')
  if (error !== undefined) return new CloudProblem('task-failed', `${error} (task ${taskId})`)
  const answer = message?.parts.findLast((part) => part.type === 'text')
  return { task: taskId, text: answer?.type === 'text' ? answer.text : '' }
}
