// Commands that use a leased iPhone: screen, input, task, files, photos, apps and device info.
// Each one is one daemon API route; waiting, OCR and retries happen in the daemon (or in the
// Worker for cloud iPhones), so these only parse arguments, call the route and print.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buffer } from 'node:stream/consumers'
import { goke, UserError } from 'goke'
import dedent from 'string-dedent'
import * as api from './generated/daemon/sdk.gen.ts'
import type * as T from './generated/daemon/types.gen.ts'
import { isLocal, leaseClient, localClient, ok, okResponse, readEvents, serverFetch, stderrLog, streamed, streamResult } from './client.ts'
import type { Client } from './generated/daemon/client/index.ts'
import { appLines, controlLines, deviceInfoLines, durationLabel, fileLines, randomLines, recordingSummary, screenTextLines, taskProgressLine, uploadLines, type TaskChunk } from './output.ts'
import { FILE_DETAILS, MUTE_DETAILS, OPTION_HELP, TAP_DETAILS } from './manual.ts'

const DEFAULT_SCREENSHOT = 'screenshot.png'
const DEFAULT_RECORDING_S = 300
const DEFAULT_HAR = 'network.har'
const PRIVATE_FILE_MODE = 0o600
const DEFAULT_DRAG_MS = 1_000
const DEFAULT_PHOTOS = 1
const BYTES_PER_MB = 1_000_000
/** One request to ghosthand.dev carries at most this (website/src/uploads.ts); the daemon sends bigger files in parts. */
const REMOTE_UPLOAD_MAX_BYTES = 100 * BYTES_PER_MB
/** `file push` to a cloud iPhone: one request body at most (website/src/cloud/api.ts), bigger files go in parts of this size. */
const CLOUD_PART_BYTES = 8 * 1024 * 1024
const CLOUD_PUSH_MAX_BYTES = 2_000_000_000
const CLOUD_FILE_ID_HEADER = 'x-ghosthand-file-id'
const CLOUD_LEASE = /^cloud:\d+$/
// Never use a server-supplied path to choose a local destination.
function recordingDestination(lease: string) {
  return path.join(os.homedir(), '.ghosthand', `recording-${lease.slice('cloud:'.length)}.txt`)
}
/** The upload page offers Save Video or Save Image by type, and a Copy button for text. */
const UPLOAD_TYPES = new Map([
  ['.mp4', 'video/mp4'], ['.m4v', 'video/x-m4v'], ['.mov', 'video/quicktime'],
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.png', 'image/png'], ['.heic', 'image/heic'], ['.gif', 'image/gif'], ['.webp', 'image/webp'],
  ['.txt', 'text/plain'], ['.md', 'text/markdown'],
])

/** A finite number from a flag or positional; `flag` names it in the error. */
export function number({ raw, flag }: { raw: string | undefined; flag?: string }): number | undefined {
  if (raw === undefined) return undefined
  const n = Number(raw)
  if (raw.trim() === '' || !Number.isFinite(n)) throw new UserError(flag ? `--${flag} must be a number, not \`${raw}\`` : `\`${raw}\` is not a number`)
  return n
}

function wholeNumber({ raw, flag }: { raw: string | undefined; flag: string }): number | undefined {
  if (raw === undefined) return undefined
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1) throw new UserError(`--${flag} must be a whole number from 1`)
  return n
}

function point(values: string[]): { x: number; y: number } {
  return { x: number({ raw: values[0] })!, y: number({ raw: values[1] })! }
}

type ScreenOptions = { scale?: string; language?: string }
type AfterOptions = ScreenOptions & { waitText?: string; timeoutMs?: string; screenshot?: string; screentext?: boolean; fast?: boolean }

function scale(options: ScreenOptions): number | undefined {
  const n = number({ raw: options.scale ?? process.env.GHOSTHAND_SCALE, flag: 'scale' })
  if (n !== undefined && (n <= 0 || n > 1)) throw new UserError('--scale must be greater than 0 and at most 1')
  return n
}

function language(options: ScreenOptions): string | undefined {
  return options.language ?? process.env.GHOSTHAND_LANGUAGE
}

/** `--screenshot` alone means screenshot.png. */
function screenshotPath(options: AfterOptions): string | undefined {
  if (options.screenshot === undefined) return undefined
  return options.screenshot || DEFAULT_SCREENSHOT
}

/** The daemon percent-encodes header values: they must be Latin-1 (curly quotes in iPhone names). */
function headerText(value: string | null): string | undefined {
  if (value === null) return undefined
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function isJpeg(file: string): boolean {
  return /\.jpe?g$/i.test(file)
}

/** Query of an input route: what the daemon does after the input, before it answers. */
function after(options: AfterOptions) {
  const shot = screenshotPath(options)
  return {
    scale: scale(options), language: language(options), waitText: options.waitText,
    timeoutMs: number({ raw: options.timeoutMs, flag: 'timeout-ms' }),
    screenshot: shot === undefined ? undefined : isJpeg(shot) ? 'jpeg' as const : 'png' as const,
    screentext: options.screentext || undefined, fast: options.fast || undefined,
  }
}

function printText({ text, json }: { text: T.ScreenText; json?: boolean }) {
  console.log(json ? JSON.stringify(text, null, 2) : screenTextLines(text))
}

/** Prints an input route's result: its message, then --screenshot and --screentext of the settled screen. */
async function printAction({ call, options }: { call: Promise<{ error?: unknown; response?: Response }>; options: AfterOptions }) {
  const { response } = await okResponse(call)
  const result = await streamResult<T.ActionResult>(response)
  console.log(result.message)
  const shot = screenshotPath(options)
  if (result.screenshot && shot) {
    fs.writeFileSync(shot, Buffer.from(result.screenshot.data, 'base64'))
    console.log(`${shot}  ${result.screenshot.width}x${result.screenshot.height}`)
  }
  if (result.screen) printText({ text: result.screen })
}

/** Secret input comes from a pipe or a file: a terminal would echo it. One final LF or CRLF is
 *  removed, never other whitespace; the daemon checks every character has a key before typing. */
async function readSecretStdin({ keepFinalNewline = false }: { keepFinalNewline?: boolean } = {}): Promise<string> {
  if (process.stdin.isTTY) throw new UserError('--stdin needs piped or redirected input; a terminal echoes secrets. No input was sent.')
  // Never fs.readFileSync(0): Node makes a piped stdin non-blocking, so it fails with EAGAIN until the provider has written.
  const bytes = await buffer(process.stdin)
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new UserError('stdin is not valid UTF-8; no keys were sent')
  }
  return keepFinalNewline ? text : text.replace(/\r?\n$/, '')
}

function tapTarget({ name, x, y, text, index }: { name: string; x?: string; y?: string; text?: string; index?: string }): T.TapRequest {
  if (text !== undefined) {
    if (x !== undefined) throw new UserError(`Usage: ghosthand ${name} --text <text>  (no coordinates)`)
    return { text, index: wholeNumber({ raw: index, flag: 'index' }) }
  }
  if (x === undefined || y === undefined || index !== undefined) throw new UserError(`Usage: ghosthand ${name} <x> <y>, or ${name} --text <text> [--index n]`)
  return point([x, y])
}

function fourPoints(values: string[]) {
  return { from: point(values.slice(0, 2)), to: point(values.slice(2, 4)) }
}

/** A local file as a request body, read as it is sent. */
async function fileBody({ file, type }: { file: string; type?: string }): Promise<Blob> {
  if (!fs.existsSync(file)) throw new UserError(`no such file: ${file}`)
  return fs.openAsBlob(file, { type })
}

/** One `file push` PUT; `part` adds the headers of one part of a cloud upload. */
async function putFile({ client, lease, remote, app, body, part }: {
  client: Client; lease: string; remote: string; app?: string; body: Blob
  part?: { id: string; start: number; total: number }
}): Promise<string> {
  const headers = {
    'Content-Type': 'application/octet-stream',
    ...part && { 'Content-Range': `bytes ${part.start}-${part.start + body.size - 1}/${part.total}`, [CLOUD_FILE_ID_HEADER]: part.id },
  }
  // The spec types binary bodies as string (OpenAPI 3.1 contentEncoding), so this route is called on the client with a Blob.
  const call = client.put<T.PushFileResponses, T.PushFileErrors>({
    url: '/v1/leases/{lease}/files/content', path: { lease }, query: { path: remote, app }, body, bodySerializer: null, headers,
  })
  return (await ok(call)).message
}

/** Cloud iPhones take a file over 8 MiB as 8 MiB parts of one upload (same id, Content-Range); the last answer says where it went. */
async function pushCloudFile({ client, lease, remote, app, body }: { client: Client; lease: string; remote: string; app?: string; body: Blob }): Promise<string> {
  if (body.size <= CLOUD_PART_BYTES) return putFile({ client, lease, remote, app, body })
  if (body.size > CLOUD_PUSH_MAX_BYTES) {
    const bytes = (n: number) => n.toLocaleString('en-US')
    throw new UserError(`the file is ${bytes(body.size)} bytes; a cloud iPhone takes at most ${bytes(CLOUD_PUSH_MAX_BYTES)} bytes (2 GB). Nothing was sent`)
  }
  const id = crypto.randomUUID()
  const total = body.size
  const parts = Math.ceil(total / CLOUD_PART_BYTES)
  let message = ''
  for (let n = 0; n < parts; n++) {
    const start = n * CLOUD_PART_BYTES
    message = await putFile({ client, lease, remote, app, body: body.slice(start, start + CLOUD_PART_BYTES), part: { id, start, total } })
    stderrLog(`sent part ${n + 1} of ${parts}`)
  }
  return message
}

/** Writes a response body to disk as it arrives (videos are gigabytes). A failed download leaves only `<file>.part`. */
async function saveBody({ response, file }: { response: Response; file: string }): Promise<void> {
  const partial = `${file}.part`
  await fs.promises.writeFile(partial, response.body ?? '')
  fs.renameSync(partial, file)
}

/** Downloads one iPhone file; a folder comes as a zip and is unpacked into `local` (macOS) or saved as .zip. */
async function pullFile({ client, lease, remote, local, app }: { client: Client; lease: string; remote: string; local?: string; app?: string }): Promise<string> {
  const { response } = await okResponse(api.pullFile({ client, path: { lease }, query: { path: remote, app }, parseAs: 'stream' }))
  const name = headerText(response.headers.get('x-file-name')) ?? path.basename(remote)
  const zip = response.headers.get('content-type')?.includes('application/zip') ?? false
  if (!zip) {
    const target = local ?? name
    await saveBody({ response, file: target })
    return target
  }
  const folder = local ?? '.'
  fs.mkdirSync(folder, { recursive: true })
  if (process.platform !== 'darwin') {
    const target = path.join(folder, name)
    await saveBody({ response, file: target })
    stderrLog(`a folder comes as a zip; unpack ${target} with any unzip tool`)
    return target
  }
  const temporary = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ghosthand-')), name)
  try {
    await saveBody({ response, file: temporary })
    execFileSync('/usr/bin/ditto', ['-x', '-k', temporary, folder])
  } finally {
    fs.rmSync(path.dirname(temporary), { recursive: true, force: true })
  }
  return path.join(folder, name.replace(/\.zip$/, ''))
}

const cli = goke()

cli.section('Screen')

cli
  .command('screenshot', dedent`
    Save the current iPhone screen as PNG or JPG

    The image is in screen points (375x667 on an iPhone 6s, 414x896 on an XR): small
    enough for LLM vision, and the same coordinates \`tap\` and \`swipe\` take.
    - Prefer \`screentext\` when you only need text: no image to read. Need both? Add
      --screentext: one call, image and text from the same frame.
    - "No frame" means USB gave no fresh frame; it does not prove input failed.
      Check list and the display. If off and unlocked, use \`wake -l <id>\`; if on and
      unlocked, try daemon restart. Ask the user before restarting their iPhone.
    - A locked iPhone gives no screenshot. Unlock only with a confirmed passcode.
      Never lock the phone to fix capture.
    - Read the file only after the command returns. A read started in parallel with the
      capture can show the previous image.
    - Password fields: screenshots often do not show the typed dots. An empty-looking
      secure field does not mean the password was not typed. Never type it again; check
      the result after you submit (next screen or error).
    - Expected a dialog but the image has none? Take another normal screenshot first:
      permission alerts can appear 1-2 s after the tap, after the action's screenshot.
    - Cloud iPhones already show system dialogs. --native uses the same capture without
      saving a photo. For native pixels use --scale 1 on the screenshot and on each input.
    - On USB, --native is a last resort: only when a second normal screenshot still misses a
      dialog you expect (often the screen is dimmed, but not always). A few system dialogs
      are hidden from USB capture (seen: App Store Install sheet, cellular data and
      location prompts); a real iOS screenshot shows them, at the same coordinates \`tap\`
      takes. It costs 2-7 s instead of 0.1 s and needs Bluetooth and an unlocked phone.
      The file is deleted from Photos after reading, except with iCloud Photos on: then it
      stays in the user's library. iOS shows a screenshot thumbnail at the bottom left for
      a few seconds; it does not block taps elsewhere.
    - XCTest mode: the image comes from XCTest; hidden-dialog support is not verified.
      --native is not needed.
  `)
  .option('-o, --out <path>', 'Output file, .png or .jpg (default: screenshot.png)')
  .option('--settle', 'Wait (up to 2s) until the screen stops changing; --screenshot on actions always does')
  .option('--native', 'Last resort, slow (2-7 s): a real iOS screenshot (cmd+shift+3), read over USB. Only when a second normal screenshot still misses an expected dialog')
  .option('--screentext', 'Also print the OCR text of the same frame (`x,y wxh text`); uses --language')
  .option('--language <tag>', OPTION_HELP.language)
  .option('--scale <n>', OPTION_HELP.scale)
  .example('ghosthand screenshot -l 42')
  .example('ghosthand screenshot -l 42 -o home.jpg --screentext')
  .example('ghosthand screenshot -l 42 --native -o real.png')
  .action(async (options, { console }) => {
    const { client, lease } = await leaseClient()
    const out = options.out || DEFAULT_SCREENSHOT
    const query = {
      scale: scale(options), language: options.screentext ? language(options) : undefined, screentext: options.screentext || undefined,
      settle: options.settle || undefined, native: options.native || undefined, format: isJpeg(out) ? 'jpeg' as const : 'png' as const,
    }
    const { response } = await okResponse(api.getScreenshot({ client, path: { lease }, query, parseAs: 'stream' }))
    const note = headerText(response.headers.get('x-note'))
    if (note) stderrLog(note)
    if (response.headers.get('content-type')?.includes('application/json')) {
      const shot = (await response.json()) as T.ScreenshotText
      fs.writeFileSync(out, Buffer.from(shot.screenshot.data, 'base64'))
      console.log(`${out}  ${shot.screenshot.width}x${shot.screenshot.height}`)
      printText({ text: shot.screen })
      return
    }
    fs.writeFileSync(out, Buffer.from(await response.arrayBuffer()))
    console.log(`${out}  ${response.headers.get('x-image-width')}x${response.headers.get('x-image-height')}`)
  })

cli
  .command('screentext', dedent`
    Read the text on the iPhone screen with on-device OCR. One line per text: \`x,y wxh text\` in screenshot coordinates (same space as tap)

    Output: one line per text, \`x,y wxh text\`, top-left corner and size in screen
    points. The center of a line is x+w/2, y+h/2. To tap text, use
    \`ghosthand tap --text "..."\`, which does this for you.
    Use --wait-text to wait for something slow without an input (an upload, a
    download, a reply). On timeout it fails with wait-text-timeout; read the screen.
    Add --language for non-English UIs (it-IT, de-DE, ...) or accents are misread.
    Body text and labels read at about 99% of words. Not read: red badge counts
    (Mail "6"), icons (read as stray letters like "Q", "A", "4"), text cut by
    an edge. Text inside photos comes out garbled. Use a screenshot for these.
  `)
  .option('--json', 'Print the full JSON (lines with confidence, screen size)')
  .option('--language <tag>', OPTION_HELP.language)
  .option('--settle', 'Wait (up to 2s) until the screen stops changing')
  .option('--scale <n>', OPTION_HELP.scale)
  .option('--wait-text <text>', 'Poll OCR until a line contains this case-insensitive substring, then print that screen; sends no input')
  .option('--timeout-ms <ms>', 'With --wait-text: deadline, 1...60000 ms (default: 5000)')
  .example('ghosthand screentext -l 42')
  .example('ghosthand screentext -l 42 --language it-IT --json')
  .example('ghosthand screentext -l 42 --wait-text Posted --timeout-ms 30000')
  .action(async (options) => {
    const { client, lease } = await leaseClient()
    const query = {
      scale: scale(options), settle: options.settle || undefined, language: language(options), waitText: options.waitText,
      timeoutMs: number({ raw: options.timeoutMs, flag: 'timeout-ms' }),
    }
    printText({ text: await ok(api.getScreenText({ client, path: { lease }, query })), json: options.json })
  })

cli.section('Input')

cli
  .command('tap [x] [y]', dedent`
    Tap at screenshot coordinates or on text found by OCR, via the AssistiveTouch mouse pointer

    ${TAP_DETAILS}
  `)
  .usage('tap <x> <y> | tap --text <text>')
  .option('--text <text>', OPTION_HELP.tapText)
  .option('--index <n>', OPTION_HELP.index)
  .option('--language <tag>', OPTION_HELP.language)
  .option('--screenshot [path]', OPTION_HELP.screenshot)
  .option('--screentext', OPTION_HELP.screentext)
  .option('--fast', OPTION_HELP.fast)
  .option('--scale <n>', OPTION_HELP.scale)
  .option('--wait-text <text>', OPTION_HELP.waitText)
  .option('--timeout-ms <ms>', OPTION_HELP.timeoutMs)
  .example('ghosthand tap -l 42 207 448 --screenshot after.png')
  .example('ghosthand tap -l 42 --text "General" --screentext')
  .action(async (x, y, options) => {
    const body = tapTarget({ name: 'tap', x, y, text: options.text, index: options.index })
    const { client, lease } = await leaseClient()
    await printAction({ call: api.tap({ client, path: { lease }, query: after(options), body, ...streamed }), options })
  })

cli
  .command('double-tap [x] [y]', dedent`
    Double tap at screenshot coordinates or on text found by OCR, via the AssistiveTouch mouse pointer

    ${TAP_DETAILS}
  `)
  .usage('double-tap <x> <y> | double-tap --text <text>')
  .option('--text <text>', OPTION_HELP.tapText)
  .option('--index <n>', OPTION_HELP.index)
  .option('--language <tag>', OPTION_HELP.language)
  .option('--screenshot [path]', OPTION_HELP.screenshot)
  .option('--screentext', OPTION_HELP.screentext)
  .option('--fast', OPTION_HELP.fast)
  .option('--scale <n>', OPTION_HELP.scale)
  .option('--wait-text <text>', OPTION_HELP.waitText)
  .option('--timeout-ms <ms>', OPTION_HELP.timeoutMs)
  .example('ghosthand double-tap -l 42 207 448 --screenshot after.png')
  .example('ghosthand double-tap -l 42 --text "General" --screentext')
  .action(async (x, y, options) => {
    const body = tapTarget({ name: 'double-tap', x, y, text: options.text, index: options.index })
    const { client, lease } = await leaseClient()
    await printAction({ call: api.doubleTap({ client, path: { lease }, query: after(options), body, ...streamed }), options })
  })

cli
  .command('triple-tap [x] [y]', dedent`
    Triple tap at screenshot coordinates or on text found by OCR, via the AssistiveTouch mouse pointer

    ${TAP_DETAILS}
  `)
  .usage('triple-tap <x> <y> | triple-tap --text <text>')
  .option('--text <text>', OPTION_HELP.tapText)
  .option('--index <n>', OPTION_HELP.index)
  .option('--language <tag>', OPTION_HELP.language)
  .option('--screenshot [path]', OPTION_HELP.screenshot)
  .option('--screentext', OPTION_HELP.screentext)
  .option('--fast', OPTION_HELP.fast)
  .option('--scale <n>', OPTION_HELP.scale)
  .option('--wait-text <text>', OPTION_HELP.waitText)
  .option('--timeout-ms <ms>', OPTION_HELP.timeoutMs)
  .example('ghosthand triple-tap -l 42 207 448 --screenshot after.png')
  .example('ghosthand triple-tap -l 42 --text "General" --screentext')
  .action(async (x, y, options) => {
    const body = tapTarget({ name: 'triple-tap', x, y, text: options.text, index: options.index })
    const { client, lease } = await leaseClient()
    await printAction({ call: api.tripleTap({ client, path: { lease }, query: after(options), body, ...streamed }), options })
  })

cli
  .command('hold [x] [y]', dedent`
    Press and hold (long press) at screenshot coordinates or on text found by OCR, via the AssistiveTouch mouse pointer

    The button goes down, stays still for --duration, then goes up. Same targets as tap
    (coordinates, or --text with --index).
    - Home Screen icon: opens its context menu (Edit Home Screen, Remove App, ...). Hold
      the icon, not its label. Close a menu with \`key esc\`.
    - Links, photos, messages, buttons with menus: context menu or preview.
    - A button that ignored \`tap\`: read the screen, then press it once more (tap or
      \`hold --duration 400\`). A just-opened alert can ignore the first press; the second
      worked in the iOS 18 alert tests, with tap, hold or swipe alike.
    - Still blocked: try \`hold --duration 5000\` at verified coordinates, then check the
      result. On an SE2, iOS 26.5.2, Apple Account's Do Not Sign Out accepted this after
      taps and 1500...2500 ms holds failed. One success; duration is not a proven cause.
    - To move the item after the long press (reorder icons or rows), use \`hold-drag\`.
  `)
  .usage('hold <x> <y> | hold --text <text>')
  .option('--text <text>', 'Hold the text line that contains this (case-insensitive; an exact line wins)')
  .option('--index <n>', OPTION_HELP.index)
  .option('--duration <ms>', 'How long the button stays down, 100-10000 (default: 1000)')
  .option('--language <tag>', OPTION_HELP.language)
  .option('--screenshot [path]', OPTION_HELP.screenshot)
  .option('--screentext', OPTION_HELP.screentext)
  .option('--fast', OPTION_HELP.fast)
  .option('--scale <n>', OPTION_HELP.scale)
  .option('--wait-text <text>', OPTION_HELP.waitText)
  .option('--timeout-ms <ms>', OPTION_HELP.timeoutMs)
  .example('ghosthand hold -l 42 60 120 --screenshot after.png')
  .example('ghosthand hold -l 42 --text "Allow" --duration 400 --screentext')
  .action(async (x, y, options) => {
    const target = tapTarget({ name: 'hold', x, y, text: options.text, index: options.index })
    const { client, lease } = await leaseClient()
    const body: T.HoldRequest = { ...target, durationMs: number({ raw: options.duration, flag: 'duration' }) }
    await printAction({ call: api.hold({ client, path: { lease }, query: after(options), body, ...streamed }), options })
  })

cli
  .command('swipe <x1> <y1> <x2> <y2>', dedent`
    Swipe a finger like a person from (x1,y1) to (x2,y2) in screenshot coordinates: fast, lifted while moving. For TikTok, feeds, lists, carousels, Home Screen pages

    The start point and the length (the distance to the end point) are yours; speed, easing
    and a slight sideways bow are random on every call, so no two swipes are alike. Vary the
    start and the length between calls: the same swipe every time is not human.
    - Fast start, and the finger lifts while still moving, so lists keep scrolling
      (momentum). Content moves further than the swipe length. For an exact distance use
      \`scroll\`, or --duration 400 and more, which is slower but still lifts moving.
    - TikTok: \`swipe 200 700 200 250\` swipes up from the lower middle: the next video.
      Both points must be on screen.
    - Home Screen pages: start in empty space or on an app icon, not on a widget and not
      on the AssistiveTouch button.
    - XCTest mode is fastest. Bluetooth mode needs ~100 ms more for the pointer to reach
      the start point; its first swipe after a connection measures the pointer speed (~1 s,
      one log line, the screen should be still).
    - Items that need a long press first (Home Screen icons) use \`hold-drag\`; so does exact
      drag and drop.
    Do not use it to go Home: \`ghosthand key home\`.
  `)
  .option('--duration <ms>', 'Fixed duration, 16-10000 (default: random 80-180, grows with the distance)')
  .option('--screenshot [path]', OPTION_HELP.screenshot)
  .option('--screentext', OPTION_HELP.screentext)
  .option('--fast', OPTION_HELP.fast)
  .option('--language <tag>', OPTION_HELP.language)
  .option('--scale <n>', OPTION_HELP.scale)
  .option('--wait-text <text>', OPTION_HELP.waitText)
  .option('--timeout-ms <ms>', OPTION_HELP.timeoutMs)
  .example('ghosthand swipe -l 42 200 700 200 250')
  .example('ghosthand swipe -l 42 340 500 60 500 --duration 150')
  .action(async (x1, y1, x2, y2, options) => {
    const body: T.SwipeRequest = { ...fourPoints([x1, y1, x2, y2]), durationMs: number({ raw: options.duration, flag: 'duration' }) }
    const { client, lease } = await leaseClient()
    await printAction({ call: api.swipe({ client, path: { lease }, query: after(options), body, ...streamed }), options })
  })

cli
  .command('hold-drag <x1> <y1> <x2> <y2>', dedent`
    Long press at (x1,y1), then drag to (x2,y2) with the button still held: moves items that need a long press first, like Home Screen icons

    The button goes down at (x1,y1), stays still for --hold, moves to (x2,y2) over
    --duration, then goes up. A plain \`swipe\` starts moving at once, so items that need
    a long press first do not move with it.
    - Home Screen icons, from the normal Home Screen: --hold 2500 (iOS enters edit mode
      while held, then the icon follows). Works with AssistiveTouch > Perform Touch
      Gestures on (SE2, iOS 18.6). Leave edit mode with \`key home\`.
    - Start on the icon, not on the AssistiveTouch button next to it.
    - Slow drags (default 1000 ms) let iOS follow the item.
  `)
  .option('--hold <ms>', 'How long to stay still before the drag, 100-10000 (default: 1000)')
  .option('--duration <ms>', 'Drag duration after the hold (default: 1000)')
  .option('--screenshot [path]', OPTION_HELP.screenshot)
  .option('--screentext', OPTION_HELP.screentext)
  .option('--fast', OPTION_HELP.fast)
  .option('--language <tag>', OPTION_HELP.language)
  .option('--scale <n>', OPTION_HELP.scale)
  .option('--wait-text <text>', OPTION_HELP.waitText)
  .option('--timeout-ms <ms>', OPTION_HELP.timeoutMs)
  .example('ghosthand hold-drag -l 42 60 120 300 400 --screenshot after.png')
  .action(async (x1, y1, x2, y2, options) => {
    const body: T.HoldDragRequest = {
      ...fourPoints([x1, y1, x2, y2]), holdMs: number({ raw: options.hold, flag: 'hold' }),
      durationMs: number({ raw: options.duration, flag: 'duration' }) ?? DEFAULT_DRAG_MS,
    }
    const { client, lease } = await leaseClient()
    await printAction({ call: api.holdDrag({ client, path: { lease }, query: after(options), body, ...streamed }), options })
  })

cli
  .command('scroll <direction> <ticks>', dedent`
    Scroll with the Bluetooth mouse wheel over a point (default: screen center). Use this to scroll web pages and lists; one tick is about 100 points

    down shows content further down (like a finger swipe up); up shows content above.
    right shows content further right (carousels, wide tables); left goes back.
    - One tick moves about 100 points in Safari, about 115 in Settings-style lists
      (UITableView), measured on an XR (896 points high, so \`scroll down 8\` is about
      one screen). These are estimates: check the result with --screentext.
    - Faster than \`swipe\` for long distances: swipes have no momentum.
    - --at: the content under this point scrolls (for a list inside a page or sheet).
    - ticks 1-1000. At the end of the content nothing moves; compare --screentext.
    - Date and picker wheels: \`scroll up 2 --at x,y\` over the wheel moves about 3.3 rows
      per tick (XR, iOS 18.7). Scroll near the target, tap the row, read the result.
  `)
  .usage('scroll <up|down|left|right> <ticks>')
  .option('--at <x,y>', 'Scroll over this point (default: screen center)')
  .option('--screenshot [path]', OPTION_HELP.screenshot)
  .option('--screentext', OPTION_HELP.screentext)
  .option('--fast', OPTION_HELP.fast)
  .option('--language <tag>', OPTION_HELP.language)
  .option('--scale <n>', OPTION_HELP.scale)
  .option('--wait-text <text>', OPTION_HELP.waitText)
  .option('--timeout-ms <ms>', OPTION_HELP.timeoutMs)
  .example('ghosthand scroll -l 42 down 5 --screentext')
  .example('ghosthand scroll -l 42 up 3 --at 207,500 --screenshot s.png')
  .action(async (direction, ticks, options) => {
    const count = Number(ticks)
    if (!['up', 'down', 'left', 'right'].includes(direction) || !Number.isInteger(count)) {
      throw new UserError('Usage: ghosthand scroll <up|down|left|right> <ticks>  (e.g. scroll down 5)')
    }
    const xy = options.at?.split(',')
    if (xy && xy.length !== 2) throw new UserError('--at needs x,y, e.g. --at 207,500')
    const body: T.ScrollRequest = { direction: direction as T.ScrollRequest['direction'], ticks: count, at: xy && point(xy) }
    const { client, lease } = await leaseClient()
    await printAction({ call: api.scroll({ client, path: { lease }, query: after(options), body, ...streamed }), options })
  })

cli
  .command('key <combo>', dedent`
    Press a key on the Bluetooth keyboard: home (Home Screen), enter, backspace, esc, arrows, volumeup. cmd+space opens Spotlight to open apps

    Keys: home, enter, backspace (or delete), forwarddelete, esc, tab, space, up, down,
    left, right, pageup, pagedown, end, volumeup, volumedown, playpause, and
    combos like cmd+a, shift+tab. Modifiers: cmd, shift, alt (option), ctrl, fn (Globe).
    fn alone is a Globe tap. Keys in a combo go down in order: tab+h holds tab, then h.
    - Replace text in a field: \`key cmd+a\` selects all of it, then \`key backspace\` deletes it.
    - iOS keyboard shortcuts (iPad shortcuts; most work on iPhone, check the screen after):
      cmd+a                      select all
      alt+backspace              delete the previous word
      cmd+backspace              delete to start of line
      shift+left                 extend selection by one letter
      cmd+left / cmd+right       go to start / end of line
      cmd+shift+left / right     select to start / end of line
      cmd+up / cmd+down          go to start / end of the text
      cmd+shift+up / down        select to start / end of the text
      cmd+c, cmd+v, cmd+z        copy, paste, undo
      tab / shift+tab            next / previous field or focused item
      space                      activate the focused item
      esc                        dismiss menus, suggestions, some dialogs
      cmd+l, cmd+f, cmd+r        Safari: address bar, find on page, reload
      cmd+space                  Spotlight: then \`key cmd+a\` (it can keep the last query),
                                 \`type Files\`, \`key enter\` opens the app. It also closes
                                 Spotlight when it is open: check the screen if no app opened
      fn+h                       Home Screen
      fn+up                      App Switcher
      fn+c, fn+n                 Control Center, Notification Center
    - Full Keyboard Access (user setting, off by default; never turn it on yourself):
      tab+f finds an item by name (Enter opens it), tab+b goes back, tab+h lists all
      commands, tab/arrows/space move focus and activate. The first Tab focuses the
      AssistiveTouch button. A command can do nothing once; check the screen. Never send
      ctrl+alt+shift+cmd+s (Emergency SOS) or ctrl+alt+shift+cmd+r (restart).
    - fn+h only types "h": the iPhone was paired with an older ghosthand whose report
      map dropped fn. Forget the Mac on the iPhone and pair again (\`ghosthand forget --help\`).
    - No \`key mute\`: the Mute key is a toggle. Use \`ghosthand mute\` / \`unmute\`.
    - home is the keyboard Home key (HID consumer Menu): no AssistiveTouch setup. Leaving
      an app opened from Spotlight shows Spotlight again; press home once more for the
      Home Screen. Press it again if an app was still opening.
    - No verified global Back key. esc sends Escape, not a guaranteed navigation Back.
    - pagedown/pageup scroll Safari pages after a tap on the text, not app lists (Settings).
    - enter sends a message in Messages when the text field has focus.
    - XCTest mode: home, volumeup, volumedown, enter, backspace, tab, space, and shortcuts
      with cmd, shift, ctrl, alt (cmd+space opens Spotlight; cmd+a, cmd+c, cmd+v work in
      text fields). Other keys fail with unsupported-in-mode.
  `)
  .option('--screenshot [path]', OPTION_HELP.screenshot)
  .option('--screentext', OPTION_HELP.screentext)
  .option('--language <tag>', OPTION_HELP.language)
  .option('--wait-text <text>', OPTION_HELP.waitText)
  .option('--timeout-ms <ms>', OPTION_HELP.timeoutMs)
  .example('ghosthand key -l 42 home --screenshot s.png --screentext')
  .example('ghosthand key -l 42 enter')
  .action(async (combo, options) => {
    const { client, lease } = await leaseClient()
    await printAction({ call: api.pressKey({ client, path: { lease }, query: after(options), body: { key: combo }, ...streamed }), options })
  })

cli
  .command('type [...text]', dedent`
    Type text on the Bluetooth keyboard: US-ASCII, Latin accents and symbols like €; paste emoji with \`upload\`

    Keys go to the field that has focus. Before typing, read a screenshot and check the
    cursor is in the right field; if not, tap that field first.
    - Key holds and gaps vary, averaging about 43 ms per character, with short pauses
      at spaces, tabs and newlines. No typos or extra characters are added.
    - --stdin accepts no positional text. One final LF or CRLF is removed by default;
      spaces, tabs and other LF newlines are preserved. LF sends Enter; tab moves focus.
      --keep-final-newline preserves LF, and --enter sends an additional Enter.
    - All input is validated before connecting or sending any key. Unsupported control
      characters, invalid UTF-8 and characters with no key (emoji) fail without echoing input.
    - Messages: Enter in the To: field adds the recipient but keeps focus there. Tap the
      message field, check the screenshot, then \`type "..." --enter\` (Enter sends).
    Types US-ASCII, Latin accents (àèéìòù, äöüÿ, âêîôû, ãñõ, ç, ß, œ, æ, ø, å) and the
    Option symbols of a Mac U.S. keyboard (€ £ – — … “ ” ‘ ’ « » ° ± ¿ ¡ © ™), with Option
    keys. Needs the iPhone's hardware keyboard layout U.S. (the default for English).
    - Emoji, a few: with the cursor in the field, \`key ctrl+space\` switches to the Emoji
      keyboard. \`tap --text "Search Emoji"\`, \`type pizza\`, then tap the emoji in the result
      row (read it from --screenshot; OCR does not see emoji, and the first result is not
      always the best). Tap the text field again to type text (the keyboard is back to
      English). Needs the Emoji keyboard in Settings > General > Keyboard > Keyboards.
    - Long text with emoji or other scripts: write it to a .txt file, \`ghosthand upload
      caption.txt\`, open the link in Safari, tap Copy, then tap the field and \`key cmd+v\`.
    - iOS autocorrect can change a typed word ("Wikimedia" became "Wikipedia"); check with
      --screenshot before --enter. If it does, turn off Settings > General > Keyboard >
      Hardware Keyboard > Auto-Correction.
    - XCTest mode: types any text (accents, emoji) into the field that has focus; tap the
      field first so the keyboard shows. WebDriverAgent does not check focus: with no field
      focused \`type\` still says "typed" and nothing happens. Use --screenshot or --wait-text.
    - Password fields: while a secure field has focus, screenshots show the old screen
      for 2-30 s. Type once, wait, or press \`key tab\` before you read the screen. Never
      type again because the screen looks unchanged: that once doubled a password. Never
      tap "Show password". To clear a secure field, tap it and press \`key backspace\` once
      per character; cmd+a did not clear it reliably.
    - SIM PIN sheet (Settings > Cellular > SIM PIN) ignores the Bluetooth keyboard: tap
      the on-screen keypad digits, one dot per tap, then Done ONCE. If the PIN is rejected
      or the result is unclear, stop and ask the user: 3 wrong PINs lock the SIM (PUK).
  `)
  .usage('type <text> | type --stdin')
  .option('--stdin', 'Read UTF-8 text to EOF; remove one final LF or CRLF; never echo the input')
  .option('--keep-final-newline', 'With --stdin: preserve the final newline (LF sends Enter; CR is unsupported)')
  .option('--enter', 'Press Enter after the text (sends a message in Messages)')
  .option('--screenshot [path]', OPTION_HELP.screenshot)
  .option('--screentext', OPTION_HELP.screentext)
  .option('--language <tag>', OPTION_HELP.language)
  .option('--wait-text <text>', OPTION_HELP.waitText)
  .option('--timeout-ms <ms>', OPTION_HELP.timeoutMs)
  .example('ghosthand type -l 42 "ciao" --enter --screenshot after.png')
  .example('secret-provider | ghosthand type -l 42 --stdin')
  .action(async (words, options) => {
    if (options.stdin && words.length) throw new UserError('--stdin cannot be combined with positional text')
    if (!options.stdin && (!words.length || options.keepFinalNewline)) throw new UserError('Usage: ghosthand type <text> | type --stdin [--keep-final-newline]')
    const text = options.stdin ? await readSecretStdin({ keepFinalNewline: options.keepFinalNewline }) : words.join(' ')
    const { client, lease } = await leaseClient()
    const body: T.TypeRequest = { text, enter: Boolean(options.enter) }
    await printAction({ call: api.typeText({ client, path: { lease }, query: after(options), body, ...streamed }), options })
  })

cli
  .command('wake', dedent`
    Turn the display on with a Bluetooth click at the status bar, then check that USB frames arrive
  `)
  .option('--wait-text <text>', OPTION_HELP.waitText)
  .option('--timeout-ms <ms>', OPTION_HELP.timeoutMs)
  .option('--language <tag>', OPTION_HELP.language)
  .example('ghosthand wake -l 42')
  .action(async (options) => {
    const { client, lease } = await leaseClient()
    await printAction({ call: api.wakeScreen({ client, path: { lease }, query: after(options), ...streamed }), options })
  })

cli
  .command('lock', dedent`
    Lock the iPhone over Bluetooth with Control-Command-Q; verify over USB

    Do not lock at the end of a task: a locked iPhone gives no screenshots, and the next
    task must unlock it. Lock only when the task asks for it.
    - Not available in XCTest mode (unsupported-in-mode): XCTest cannot unlock it again.
  `)
  .example('ghosthand lock -l 42')
  .action(async (options) => {
    const { client, lease } = await leaseClient()
    await printAction({ call: api.lockScreen({ client, path: { lease }, ...streamed }), options: {} })
  })

cli
  .command('unlock [passcode]', dedent`
    Unlock with the Bluetooth keyboard: Enter, Enter, passcode, then check the lock state over USB (~3s). A wrong passcode is not retried

    Rules:
    - Pipe a confirmed passcode directly to --stdin, not as an argument (arguments
      appear in logs and shell history). GHOSTHAND_PASSCODE is also supported.
      The local .passcode is stale; never read it. Use only the user-confirmed secret.
    - The passcode must be nonempty printable US-ASCII: no newline or tab. stdin must be
      a pipe or file, not a terminal.
    - A wrong passcode is not retried: failed attempts count toward the iPhone lockout.
      Call unlock at most once per passcode. If it fails, do not try again: ask the user.
    - Never guess the passcode. If the user did not give it, ask for it and stop.
    - After an iPhone restart, unlock it by hand once; before that iOS ignores the
      Bluetooth keyboard.
    - Not available in XCTest mode (unsupported-in-mode): ask the user to unlock.
  `)
  .usage('unlock [passcode] | unlock --stdin')
  .option('--stdin', 'Read the passcode without echo; strip one final LF or CRLF')
  .option('--screenshot [path]', OPTION_HELP.screenshot)
  .option('--screentext', OPTION_HELP.screentext)
  .option('--language <tag>', OPTION_HELP.language)
  .example('secret-provider | ghosthand unlock -l 42 --stdin')
  .action(async (passcode, options) => {
    if (options.stdin && passcode !== undefined) throw new UserError('--stdin cannot be combined with a positional passcode')
    const secret = options.stdin ? await readSecretStdin() : passcode ?? process.env.GHOSTHAND_PASSCODE
    if (!secret) throw new UserError('Usage: ghosthand unlock --stdin  (or set GHOSTHAND_PASSCODE)')
    const { client, lease } = await leaseClient()
    await printAction({ call: api.unlock({ client, path: { lease }, query: after(options), body: { passcode: secret }, ...streamed }), options })
  })

cli
  .command('mute', dedent`
    Mute all iPhone sound (media in every app too) with the Bluetooth keyboard Mute key, confirmed from the iPhone log over USB

    ${MUTE_DETAILS}
  `)
  .example('ghosthand mute -l 42')
  .action(async () => {
    const { client, lease } = await leaseClient()
    await printAction({ call: api.setMuted({ client, path: { lease }, body: { muted: true }, ...streamed }), options: {} })
  })

cli
  .command('unmute', dedent`
    Turn iPhone sound back on after \`mute\`, confirmed from the iPhone log over USB

    ${MUTE_DETAILS}
  `)
  .example('ghosthand unmute -l 42')
  .action(async () => {
    const { client, lease } = await leaseClient()
    await printAction({ call: api.setMuted({ client, path: { lease }, body: { muted: false }, ...streamed }), options: {} })
  })

cli
  .command('task [...prompt]', dedent`
    Do a task in plain words: a fast agent on ghosthand.dev reads the screen with OCR and taps until it is done, then answers

    The agent (Claude Haiku 5.5 on ghosthand.dev) reads the screen text after every action
    and stops when the task is done or blocked.
    Progress (each tool call and the first line of its result) goes to stderr, the answer to
    stdout, then the task id.
    - Use it for multi-step navigation, to save your own steps and context. Check the result
      with \`screentext\` when it matters.
    - It reads OCR text, not images: it can miss icons and misread text. Name the target by
      its visible text when you can.
    - It never pays, buys, deletes data or types passwords unless the prompt asks exactly
      that. Do sensitive steps yourself.
    - Ctrl-C stops the task. A dropped connection reconnects by itself; if the command still
      fails, \`task --resume <id>\` follows the running turn.
    - \`--resume <id> <prompt>\` while a turn of that task runs stops the turn and starts the
      new prompt, with the stopped turn in the history.
    - The agent knows the iPhone's name, model, iOS version, language and region, so it
      looks for labels in that language.
    - Needs a signed-in Mac (\`ghosthand account\`) and the lease. Send no other input while it
      runs. A task is kept one day after its last turn.
  `)
  .usage('task <prompt> | task --resume <id> [<prompt>]')
  .option('--resume <id>', 'Continue task <id> (printed by an earlier `task`) with its history. Without a prompt: follow its running turn')
  .example('ghosthand task -l 42 "open Settings > General > About and tell me the iOS version"')
  .example('ghosthand task -l 42 --resume tsk_8f2k3x9a1b2c "now go back to the Home Screen"')
  .action(async (words, options) => {
    const prompt = words.join(' ')
    if (!prompt && !options.resume) throw new UserError('Usage: ghosthand task <prompt>  (or --resume <id> [<prompt>])')
    const { client, lease } = await leaseClient()
    const body: T.TaskRequest = { prompt: prompt || undefined, task: options.resume }
    const { response } = await okResponse(api.runTask({ client, path: { lease }, body, ...streamed }))
    const id = response.headers.get('ghosthand-task') ?? '?'
    let answer = ''
    let error: string | undefined
    for await (const { data } of readEvents(response)) {
      if (data === '[DONE]') break
      const chunk = JSON.parse(data) as TaskChunk
      if (chunk.type === 'text-start') answer = ''
      if (chunk.type === 'text-delta') answer += chunk.delta ?? ''
      if (chunk.type === 'error') error = chunk.errorText ?? 'the task failed'
      const line = taskProgressLine(chunk)
      if (line) stderrLog(line)
    }
    if (error) throw new UserError(`${error}\ntask ${id}: follow or continue it with \`--resume ${id}\``)
    console.log(answer)
    stderrLog(`task ${id}: continue it with \`ghosthand task -l <lease> --resume ${id} "..."\``)
  })

cli.section('iPhone')

cli
  .command('record start <file>', dedent`
    Record the iPhone screen. Stop with record stop or let it stop after 5 minutes

    Returns at once. Screenshots, screentext and taps keep working.
    - Cloud iPhones: use a new .mp4 file. Silent by default, up to 30 fps and 300 seconds.
      For app sound, pass \`--audio\` (MCP: \`audio: true\`). On \`recording-consent\`, ask the
      user to approve Ghosthand Recorder on the iPhone. Never approve automatically.
      Duration starts on approval. Repeat the same start command to confirm.
      \`recording-denied\` means cancelled or expired. \`recording-unavailable\` means
      the phone's software does not support recording with sound.
      Run \`record stop\` on this computer before releasing the lease to download it.
      Anyone with the download link can read it for one day. Keep the link private.
    USB iPhones:
    - Local CLI and Unix-socket HTTP: the file is written on this Mac. The CLI makes a
      relative path absolute against its own folder. The folder must exist and the file
      must not: a recording never overwrites a file. Remote HTTP cannot choose a Mac path.
    - MCP: omit path. The daemon owns a temporary file; record-stop returns an embedded
      resource blob up to 16 MiB, or a 1-day upload link up to 2 GB. Larger files need
      local collection on the Mac. Upload failures keep the recording for another record-stop
      while the lease is active. Delivery, a new recording or lease end removes temporary files.
    - It stops by itself, and the file is complete, after --max-duration, when the
      lease ends (release, idle timeout, --force), or when the daemon stops. Run
      \`record stop\` to get its size and duration.
    - The lease idle timeout still counts: send a command at least every 10 minutes
      (or acquire with a longer --idle-timeout), or the lease ends and so does the recording.
    - One recording per iPhone at a time. A locked iPhone cannot start one.
    - Video is H.264 at the native screen size (828x1792 on an XR); sound is AAC.
      Size measured on an XR: 3-5 MB per minute on a still screen, at most about
      17 MB per minute while the screen moves. --fps 30 lowers both.
    - A dark display sends no frames: start fails with \`no-frame\`. Run \`wake\` first.
    - The sound track is the iPhone's sound output. It is silent when nothing plays.
    - With sound, record start and record stop pause media that is playing on the
      iPhone (iOS audio route change; tested on iOS 18.7). Start the recording first,
      then start playback; or press play again after record start. --no-audio does not pause it.
    - The round AssistiveTouch button is in the video unless "Always Show Menu" is off
      (Settings > Accessibility > Touch > AssistiveTouch). USB cannot change that
      setting; ask the user before you change it in Settings. The mouse pointer dot stays in the video.
  `)
  .usage('record start <path>')
  .option('--fps <n>', 'Frame rate cap, 1 up to the iPhone\'s rate (usually 60). Default: every frame')
  .option('--max-duration <s>', 'Stop by itself after this many seconds, 1-3600 (default: 300)')
  .option('--audio', 'Request app sound on cloud iPhones. USB iPhones include sound by default')
  .option('--no-audio', 'Record the screen only, no sound')
  .example('ghosthand record start -l cloud:42 demo.mp4 --audio')
  .example('ghosthand record start -l 42 /tmp/demo.mov')
  .example('ghosthand record start -l 42 /tmp/demo.mp4 --fps 30 --max-duration 60')
  .action(async (file, options, { console }) => {
    if (options.audio && options.noAudio) throw new UserError('Choose either --audio or --no-audio, not both.')
    const { client, lease } = await leaseClient()
    const cloud = CLOUD_LEASE.test(lease)
    if (!cloud && !isLocal()) throw new UserError('For a remote Mac use MCP record-start, then record-stop to receive the video.')
    const output = path.resolve(file)
    if (cloud) {
      if (!output.toLowerCase().endsWith('.mp4') || fs.existsSync(output)) throw new UserError('Choose a new .mp4 file for the cloud recording.')
      fs.accessSync(path.dirname(output), fs.constants.W_OK)
      fs.mkdirSync(path.dirname(recordingDestination(lease)), { recursive: true, mode: 0o700 })
    }
    const body: T.RecordingStartRequest = {
      path: cloud ? '/recording.mp4' : output, fps: number({ raw: options.fps, flag: 'fps' }),
      maxDurationSeconds: number({ raw: options.maxDuration, flag: 'max-duration' }) ?? DEFAULT_RECORDING_S,
      audio: cloud ? options.audio === true : !options.noAudio,
    }
    const r = await ok(api.startRecording({ client, path: { lease }, body }))
    if (cloud) {
      if (body.audio && r.audio !== true) throw new UserError('The server did not confirm sound. Run record stop to collect any silent video.')
      fs.writeFileSync(recordingDestination(lease), output, { mode: 0o600 })
      console.log('Stop on this computer to save the MP4. The download link expires after one day.')
    }
    const length = durationLabel((Date.parse(r.stopsAt) - Date.parse(r.startedAt)) / 1_000)
    console.log(`recording to ${cloud ? output : r.path}${r.audio ? ' with sound' : ''}${r.fps ? ` at up to ${Math.trunc(r.fps)} fps` : ''}; stops by itself after ${length}. Stop it with \`ghosthand record stop -l ${lease}\``)
  })

cli
  .command('record stop', dedent`
    Stop the screen recording and wait until the file is complete. Prints path, duration, size, resolution and fps

    After an automatic stop (max duration) it prints that recording once.
    Cloud iPhones: collect the MP4 before the lease ends. The CLI downloads it
    to the file you chose at start. MCP returns up to 8 MiB directly, otherwise a
    download link that anyone with the link can use for one day.
    USB iPhones:
    MCP returns bytes up to 16 MiB, or a 1-day download link up to 2 GB, not a Mac path.
    Failed delivery keeps the recording for retry while its lease is active. Files above
    2 GB cannot be delivered remotely: run this command locally on the Mac to keep the file.
    The local CLI keeps its output file, including a remote recording collected locally.
    - \`no-recording\`: nothing is recording and no finished recording is waiting.
    - \`recording-failed\`: the writer failed (for example a full disk); the file is
      incomplete or missing.
  `)
  .example('ghosthand record stop -l 42')
  .action(async (options, { console }) => {
    const { client, lease } = await leaseClient()
    const result = await ok(api.stopRecording({ client, path: { lease } }))
    if (CLOUD_LEASE.test(lease) && fs.existsSync(recordingDestination(lease))) {
      const output = fs.readFileSync(recordingDestination(lease), 'utf8')
      const url = new URL(result.path)
      if (!/^\/u\/[a-zA-Z0-9]{12}\/file$/.test(url.pathname)) throw new UserError('Invalid recording link.')
      try {
        const response = await serverFetch({ path: url.pathname, auth: false })
        const video = Buffer.from(await response.arrayBuffer())
        if (video.length !== result.bytes || video.toString('ascii', 4, 8) !== 'ftyp') throw new UserError('Incomplete MP4.')
        fs.writeFileSync(output, video, { flag: 'wx', mode: 0o600 })
      } catch (error) {
        throw new UserError(`Could not save ${output}: ${error}. Download within one day: ${result.path}`)
      } finally {
        fs.unlinkSync(recordingDestination(lease))
      }
      result.path = output
    }
    console.log(recordingSummary(result))
  })

cli
  .command('network start', dedent`
    Start recording an app's network traffic on a cloud iPhone

    Get the bundle ID from \`app list\`. Capture lasts at most 10 minutes.
    Save the recording ID this command prints. Pass it to \`network stop\` with the
    same lease before releasing it. USB iPhones are not supported.
    Record only traffic you have permission to inspect. The HAR can contain secrets.
  `)
  .option('--app <bundle-id>', 'App bundle ID (required)')
  .example('ghosthand network start -l cloud:7 --app com.zhiliaoapp.musically')
  .action(async (options, { console }) => {
    if (!options.app?.trim()) throw new UserError('Pass --app <bundle-id>. Run `ghosthand app list` to find the bundle ID.')
    const { client, lease } = await leaseClient()
    const { recordingId } = await ok(api.networkStart({ client, path: { lease }, body: { bundleId: options.app } }))
    console.log(recordingId)
  })

cli
  .command('network stop [recording-id]', dedent`
    Stop a cloud iPhone app network recording and collect the HAR

    Use the recording ID from \`network start\` and the same lease; without it, the
    phone's current recording is stopped.
    The CLI saves the HAR to a new local file and prints the path and entry count.
    MCP returns the HAR as an embedded resource.
    The HAR can contain personal data, cookies, tokens, and request and response bodies.
    Keep it private. Remove sensitive data before sharing it.
  `)
  .option('-o, --out <file>', `Local HAR file (default: ${DEFAULT_HAR}). Does not overwrite an existing file`)
  .example('ghosthand network stop -l cloud:7 a5b0b866-65ef-4644-ad7f-40f84d01db44 -o run.har')
  .action(async (recordingId, options, { console }) => {
    const file = options.out ?? DEFAULT_HAR
    if (fs.existsSync(file)) throw new UserError(`${file} already exists. Choose a new path with -o.`)
    try {
      fs.accessSync(path.dirname(file), fs.constants.W_OK)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new UserError(`no folder for ${file}. Pass an existing path with -o.`)
      throw error
    }
    const { client, lease } = await leaseClient()
    const { response } = await okResponse(api.networkStop({ client, path: { lease }, body: { recordingId }, parseAs: 'stream' }))
    const bytes = Buffer.from(await response.arrayBuffer())
    let entries: unknown
    try {
      entries = JSON.parse(bytes.toString('utf8'))?.log?.entries
    } catch {
      throw new UserError('The server did not return a JSON HAR.')
    }
    if (!Array.isArray(entries)) throw new UserError('The server did not return a HAR with log.entries.')
    try {
      fs.writeFileSync(file, bytes, { flag: 'wx', mode: PRIVATE_FILE_MODE })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new UserError(`${file} already exists. Choose a new path with -o.`)
      throw error
    }
    console.log(`${file}: ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}`)
  })

cli
  .command('assistivetouch [state]', dedent`
    Show, or turn on or off, AssistiveTouch over USB (no touch on the phone, also while locked). The first tap turns it on when off, release turns it off again

    Without an argument it prints \`on\` or \`off\`. You never need \`on\` before input.
    - AssistiveTouch is what shows the Bluetooth mouse pointer. With it off the iPhone
      ignores every click. Tap, swipe and wake turn it on when off (a ~35 ms check),
      so a lease that only types or reads the screen never shows its button.
    - When ghosthand turned it on, release turns it off again, and so does the daemon
      a few seconds after a lease expires. If it was on before, it stays on.
    - \`on\` and \`off\` set the iPhone's own setting: release leaves it as set. Use \`on\`
      when the person needs AssistiveTouch after the lease (e.g. a broken Home button).
    - \`off\` also hides the pointer during a lease. The next tap turns it on again,
      and release turns it off.
    - Keys and typing work without the pointer, so key and type do not turn it on.
  `)
  .usage('assistivetouch [on|off]')
  .example('ghosthand assistivetouch -l 42')
  .example('ghosthand assistivetouch -l 42 on')
  .action(async (state, options, { console }) => {
    if (state !== undefined && state !== 'on' && state !== 'off') throw new UserError('Usage: ghosthand assistivetouch [on|off]')
    const { client, lease } = await leaseClient()
    if (state === undefined) {
      console.log((await ok(api.getAssistiveTouch({ client, path: { lease } }))).enabled ? 'on' : 'off')
      return
    }
    const now = await ok(api.setAssistiveTouch({ client, path: { lease }, body: { enabled: state === 'on' } }))
    console.log(`AssistiveTouch ${now.enabled ? 'on' : 'off'}`)
  })

cli
  .command('rename [...name]', dedent`
    Set the iPhone's name over USB (Settings > General > About > Name), no touch needed

    Works while locked. The id does not change; input and the Bluetooth link keep working.
    - \`list\` and \`acquire -d\` use the new name at once. macOS screen capture keeps the old name
      until the cable is unplugged and plugged in again (QuickTime, logs).
  `)
  .usage('rename <name>')
  .example('ghosthand rename -l 42 "iPhone XR"')
  .action(async (words, options, { console }) => {
    if (!words.length) throw new UserError('Usage: ghosthand rename <name>')
    const { client, lease } = await leaseClient()
    console.log((await ok(api.renameDevice({ client, path: { lease }, body: { name: words.join(' ') } }))).message)
  })

cli
  .command('forget', dedent`
    Remove this Mac's Bluetooth bond with the iPhone, to pair again from scratch

    Use it when pairing fails or the iPhone no longer reconnects ("Connection
    unsuccessful", or \`list\` stays at bluetooth disconnected): one side kept an old
    bond. Then on the iPhone: Settings > Bluetooth > the Mac > (i) > Forget This Device,
    run any input command, and tap the Mac > Pair. Also clears the saved pointer mode.
  `)
  .example('ghosthand forget -l 42')
  .action(async (options, { console }) => {
    const { client, lease } = await leaseClient()
    console.log((await ok(api.forgetBluetooth({ client, path: { lease } }))).message)
  })

cli
  .command('control [mode]', dedent`
    Show or switch how input reaches the iPhone: Bluetooth mouse and keyboard (default) or XCTest (WebDriverAgent). Switch only when the user asks

    Without an argument it prints the mode, and in XCTest mode the runner state.
    XCTest mode:
    - Input and screenshots go through WebDriverAgent (Appium's XCUITest runner), built with
      the user's Xcode and signed by their Apple team. Use it for system alerts that
      ignore the Bluetooth pointer, and dialogs that USB capture hides (not proven for all).
    - The user does once: Xcode signed in to an Apple account (Xcode > Settings > Accounts;
      a free account works), Developer Mode on the iPhone, the developer trusted (Settings >
      General > VPN & Device Management), UI Automation on (Settings > Developer > Enable UI
      Automation). Errors say which step is missing. Do not change these settings yourself.
      With Developer Mode off, \`control xctest\` makes its hidden switch visible, then fails
      with the steps: tell the user, wait until they confirm, then run it again.
      Full guide: https://ghosthand.dev/docs/xctest-mode
    - \`control xctest\` builds WebDriverAgent (1-3 min the first time), starts it and waits
      until it answers. After a daemon start, the first command starts it (about 15 s).
    - Same commands. lock, unlock, mute, unmute and keyboard shortcuts fail with
      unsupported-in-mode: keep the iPhone unlocked (Auto-Lock Never). key sends only home,
      volumeup, volumedown, enter, backspace, tab, space. type types any text.
    - A free team's signature lasts 7 days: then run \`control xctest --rebuild\`.
    - Recording and the dashboard preview still use USB screen capture.
    - \`control bluetooth\` stops the runner and goes back to the Bluetooth mouse and keyboard.
  `)
  .usage('control [bluetooth|xctest]')
  .option('--team <id>', 'Apple team id that signs WebDriverAgent (default: the only Apple Development certificate)')
  .option('--rebuild', 'Build WebDriverAgent again, e.g. after a free team\'s 7-day signature expired')
  .example('ghosthand control -l 42')
  .example('ghosthand control -l 42 xctest')
  .example('ghosthand control -l 42 bluetooth')
  .action(async (mode, options, { console }) => {
    if (mode !== undefined && mode !== 'bluetooth' && mode !== 'xctest') throw new UserError('Usage: ghosthand control [bluetooth|xctest]')
    const { client, lease } = await leaseClient()
    if (mode === undefined) {
      console.log(controlLines(await ok(api.getControl({ client, path: { lease } }))))
      return
    }
    const body = { control: mode, team: options.team, rebuild: Boolean(options.rebuild) } satisfies T.ControlRequest
    await printAction({ call: api.setControl({ client, path: { lease }, body, ...streamed }), options: {} })
  })

cli
  .command('random <kind>', dedent`
    Make a random name, lastname, username, birthdate (18+) or password for a new account, saved with the lease. \`random list\` shows every saved value

    Use it when you create an account and the user gave no name or details. Never invent
    a password yourself.
      name, lastname  common US first or last name, e.g. Emma, Carter
      username        name + lastname of this lease (newest) + 4 digits, max 15 chars,
                      lowercase, e.g. emmacarter4821. Also the email username (before @)
      birthdate       YYYY-MM-DD, age 19-45, so always 18+
      password        16 chars: uppercase, lowercase, digits, !@#$%*; starts uppercase
      list            every saved value, newest first, with its iPhone, lease and reason
    - stdout is only the value. Each value is saved in ~/.ghosthand/state.db with the
      lease's --reason, label and iPhone, and never deleted. Forgot one (compacted
      context, crash)? Run \`random list\`. Name the site in --reason at acquire, so the
      list shows what each value is for.
    - Making a value needs -l. list does not; with -l it shows only that lease.
  `)
  .usage('random <kind> | random list')
  .example('ghosthand random -l 42 name  # e.g. Emma')
  .example('ghosthand random -l 42 password')
  .example('ghosthand random list')
  .action(async (kind, options, { console }) => {
    if (kind === 'list') {
      const target = process.env.GHOSTHAND_LEASE || !isLocal() ? await leaseClient() : { client: await localClient(), lease: undefined }
      console.log(randomLines((await ok(api.listRandom({ client: target.client, query: { lease: target.lease } }))).values))
      return
    }
    const kinds: T.RandomKind[] = ['name', 'lastname', 'username', 'birthdate', 'password']
    if (!kinds.includes(kind as T.RandomKind)) throw new UserError('Usage: ghosthand random <name|lastname|username|birthdate|password|list>')
    const { client, lease } = await leaseClient()
    const value = await ok(api.generateRandom({ client, path: { lease }, body: { kind: kind as T.RandomKind } }))
    stderrLog(`saved as #${value.id}; find it again with \`ghosthand random list\``)
    console.log(value.value)
  })

cli
  .command('info', dedent`
    Show battery, storage, iOS build, serial number, language, time zone and SIM over USB (works while locked)

    - sim tray: the physical SIM tray. \`SIM card in\`, \`empty\`, \`no tray\` or \`unknown\`.
      An eSIM does not use the tray.
    - sim line <slot>: one per SIM iOS reads (physical or eSIM), with its carrier bundle and
      MCC/MNC. \`sim lines: none read\`: iOS reads no SIM. A line does not prove cellular
      service works (SIM PIN, activation, plan): check Settings > Cellular.
    - A missing sim field means the iPhone did not report it, not that there is no SIM.
  `)
  .option('--json', OPTION_HELP.json)
  .example('ghosthand info -l 42')
  .action(async (options, { console }) => {
    const { client, lease } = await leaseClient()
    const info = await ok(api.getDeviceInfo({ client, path: { lease } }))
    console.log(options.json ? JSON.stringify(info, null, 2) : deviceInfoLines(info))
  })

cli
  .command('logs', dedent`
    Read the iPhone system log over USB for a few seconds, filtered by process or text

    The log has no history over USB: lines start when the command starts. Run it while the
    thing you watch happens (e.g. an App Store download: \`--process appstored\`).
    Lines look like \`Oct  9 21:30:01 iPhone appstored(AppStoreDaemon)[123] <Notice>: ...\`.
  `)
  .option('--seconds <s>', 'How long to read, 1-120 (default: 5)')
  .option('--process <name>', 'Only this process, e.g. SpringBoard, appstored')
  .option('--grep <text>', 'Only lines that contain this (case-insensitive)')
  .option('--limit <n>', 'Stop after this many lines (default: 500)')
  .example('ghosthand logs -l 42 --process appstored --grep Downloading --seconds 10')
  .action(async (options, { console }) => {
    const { client, lease } = await leaseClient()
    const query = {
      seconds: number({ raw: options.seconds, flag: 'seconds' }), grep: options.grep, process: options.process,
      limit: wholeNumber({ raw: options.limit, flag: 'limit' }),
    }
    const { lines } = await ok(api.getLogs({ client, path: { lease }, query }))
    console.log(lines.length ? lines.join('\n') : 'no matching log lines')
  })

cli
  .command('restart', dedent`
    Restart the iPhone

    Ask the user first. On a cloud iPhone, wait for the restart to finish before sending input.
    On USB, iOS ignores the Bluetooth keyboard until a person unlocks the iPhone by hand
    once, so \`unlock\` cannot do it. The USB screen and lease return in about a minute.
  `)
  .example('ghosthand restart -l 42')
  .action(async (options, { console }) => {
    const { client, lease } = await leaseClient()
    console.log((await ok(api.setPower({ client, path: { lease }, body: { action: 'restart' } }))).message)
  })

cli
  .command('shutdown', dedent`
    Turn the iPhone off

    Ask the user first. On a cloud iPhone, shutdown ends the lease. Acquire it again to
    start it. On USB, only a press of the side button turns the phone on again.
  `)
  .example('ghosthand shutdown -l 42')
  .action(async (options, { console }) => {
    const { client, lease } = await leaseClient()
    console.log((await ok(api.setPower({ client, path: { lease }, body: { action: 'shutdown' } }))).message)
  })

cli.section('File')

cli
  .command('file list <path>', dedent`
    List a folder on the iPhone

    Each line: size, modified time (this Mac's time zone), path; folders end with /.
    Cloud iPhones: list / for files in the Files drop folder. Use \`photo list\` for Photos.
    USB iPhones:
    ${FILE_DETAILS}
  `)
  .option('--recursive', 'Also list everything in subfolders')
  .option('--app <bundle id>', OPTION_HELP.app)
  .option('--json', OPTION_HELP.json)
  .example('ghosthand file list -l 42 /')
  .example('ghosthand file list -l 42 /DCIM --recursive')
  .example('ghosthand file list -l 42 /Documents --app org.videolan.vlc-ios')
  .action(async (remote, options, { console }) => {
    const { client, lease } = await leaseClient()
    const list = await ok(api.listFiles({ client, path: { lease }, query: { path: remote, app: options.app, recursive: options.recursive || undefined } }))
    console.log(options.json ? JSON.stringify(list, null, 2) : fileLines(list.entries))
  })

cli
  .command('file pull <remote> [local]', dedent`
    Copy a file from the iPhone to this computer, or a folder over USB

    Cloud iPhones: use the exact path from \`file list /\` or \`photo list\`. No folders or --app.
    A file goes to [local path] (default: its name in this folder). A folder is unpacked
    inside [local path] (default: this folder), keeping its name.
    For the newest photos use \`photo pull\`; it finds them for you.
    MCP takes only the iPhone path: it returns original bytes as an embedded resource blob
    (folders as .zip), up to 16 MiB. There is no Mac destination argument.
    USB iPhones:
    ${FILE_DETAILS}
  `)
  .usage('file pull <iphone path> [local path]')
  .option('--app <bundle id>', OPTION_HELP.app)
  .example('ghosthand file pull -l 42 /DCIM/100APPLE/IMG_0002.PNG native.png')
  .example('ghosthand file pull -l 42 /DCIM/100APPLE ./camera')
  .action(async (remote, local, options, { console }) => {
    const { client, lease } = await leaseClient()
    console.log(await pullFile({ client, lease, remote, local, app: options.app }))
  })

cli
  .command('file push <local> <remote>', dedent`
    Copy a file from this Mac to the iPhone over USB, or to a cloud iPhone's Photos or Files app

    USB iPhones: <iphone path> is the full path of the new file, with its name. It replaces
    a file with that name and makes missing folders. See "USB iPhones only" below.
    Cloud iPhones (lease cloud:<n>): <iphone path> is /<file name> only, at most 2 GB.
    Files over 8 MiB go in 8 MiB parts (progress on stderr). No folders and no --app.
    - The extension of <iphone path> picks the place. Images (.jpg .jpeg .png .heic .heif
      .gif .webp) and videos (.mp4 .mov .m4v) go to Photos, where app pickers (TikTok,
      Instagram) find them. No upload link is needed.
    - Photos needs the iPhone unlocked. On the first push to Photos, iOS shows its normal
      add-only prompt for the phone's App Store app. Allow access, then repeat file push.
    - Other files go to Files > Browse > On My iPhone. A name that is taken there gets a
      number. The printed line says where the file is.
    MCP: send data (base64, up to about 3 MB) and path (the iPhone destination), never source.
    Cloud iPhones take the same /<file name> path.
    USB iPhones only:
    ${FILE_DETAILS}
  `)
  .usage('file push <local file> <iphone path>')
  .option('--app <bundle id>', OPTION_HELP.app)
  .example('ghosthand file push -l 42 report.pdf /Downloads/report.pdf')
  .example('ghosthand file push -l 42 movie.mp4 /Documents/movie.mp4 --app org.videolan.vlc-ios')
  .example('ghosthand file push -l cloud:42 clip.mp4 /clip.mp4')
  .example('ghosthand file push -l cloud:42 report.pdf /report.pdf')
  .action(async (local, remote, options, { console }) => {
    const { client, lease } = await leaseClient()
    const file = { client, lease, remote, app: options.app, body: await fileBody({ file: local }) }
    console.log(CLOUD_LEASE.test(lease) ? await pushCloudFile(file) : await putFile(file))
  })

cli
  .command('file remove <path>', dedent`
    Remove a file from the iPhone, or a folder and its contents over USB

    Cloud iPhones: use /<file name> from \`file list /\`. No folders or --app.
    USB iPhones:
    Refuses /DCIM: a Camera Roll file removed over USB stays in Photos as a broken photo
    (tested on iOS 18.6). Use \`photo delete\`.
    ${FILE_DETAILS}
  `)
  .usage('file remove <iphone path>')
  .option('--app <bundle id>', OPTION_HELP.app)
  .example('ghosthand file remove -l 42 /Downloads/report.pdf')
  .action(async (remote, options, { console }) => {
    const { client, lease } = await leaseClient()
    console.log((await ok(api.removeFile({ client, path: { lease }, query: { path: remote, app: options.app } }))).message)
  })

cli.section('Photo')

cli
  .command('photo list', dedent`
    List the newest Camera Roll files (photos, videos, screenshots) on the iPhone, newest first

    Cloud iPhones: unlock first. The phone's App Store app needs Photos access to list,
    pull or delete items. If prompted, choose whether to grant access, then repeat the command.
    Use the names and paths exactly as listed, even for files you uploaded yourself.
    USB iPhones: reads /DCIM. Names are like IMG_0004.PNG (screenshots are PNG, camera photos
    HEIC or JPG, videos MOV). Pass a name to photo delete, or a path to file pull.
    - With iCloud Photos "Optimize iPhone Storage", older originals may not be on the phone.
  `)
  .option('--limit <n>', 'How many (default: 20)')
  .option('--json', OPTION_HELP.json)
  .example('ghosthand photo list -l 42 --limit 5')
  .action(async (options, { console }) => {
    const { client, lease } = await leaseClient()
    const list = await ok(api.listPhotos({ client, path: { lease }, query: { limit: wholeNumber({ raw: options.limit, flag: 'limit' }) } }))
    console.log(options.json ? JSON.stringify(list, null, 2) : fileLines(list.entries))
  })

cli
  .command('photo pull', dedent`
    Copy the newest photos, videos or screenshots from the iPhone to this computer

    Prints each saved path. Files use the names from \`photo list\`.
    MCP returns original bytes as embedded resource blobs, up to 16 MiB total; there is no out argument.
  `)
  .option('--last <n>', 'How many of the newest files (default: 1)')
  .option('-o, --out <folder>', 'Folder to save them in (default: this folder)')
  .example('ghosthand photo pull -l 42')
  .example('ghosthand photo pull -l 42 --last 5 -o ./photos')
  .action(async (options, { console }) => {
    const { client, lease } = await leaseClient()
    const folder = options.out || '.'
    fs.mkdirSync(folder, { recursive: true })
    const limit = wholeNumber({ raw: options.last, flag: 'last' }) ?? DEFAULT_PHOTOS
    const { entries } = await ok(api.listPhotos({ client, path: { lease }, query: { limit } }))
    if (!entries.length) return console.log('no photos on the iPhone')
    for (const entry of entries) {
      console.log(await pullFile({ client, lease, remote: entry.path, local: path.join(folder, path.basename(entry.path)) }))
    }
  })

cli
  .command('photo delete [...names]', dedent`
    Delete items from Photos by file name (from photo list)

    Only delete photos you made (e.g. screenshots); ask the user before deleting theirs.
    The iPhone must be unlocked.
    - Cloud iPhones: confirm deletion on the phone and check \`photo list\` before retrying.
    - USB iPhones: ImageCaptureCore deletes permanently, skipping Recently Deleted.
    - iCloud Photos on: iOS refuses every USB delete (permission-denied). Delete the photo
      in the Photos app on the iPhone instead, or tell the user it is left over.
  `)
  .usage('photo delete <name...>')
  .example('ghosthand photo delete -l 42 IMG_0004.PNG')
  .action(async (names, options, { console }) => {
    if (!names.length) throw new UserError('Usage: ghosthand photo delete <name...>  (e.g. IMG_0004.PNG)')
    const { client, lease } = await leaseClient()
    console.log((await ok(api.deletePhotos({ client, path: { lease }, body: { names } }))).message)
  })

cli
  .command('upload <file>', dedent`
    Upload a file to a 1-day link for Safari on the iPhone: Save puts a photo or video in Photos, Copy puts the text of a .txt on the clipboard

    The way to get a photo or video into Photos on a USB iPhone, so apps like TikTok and
    Instagram can upload it. Prints a short link to a page with a Save button. No lease:
    the upload does not touch the iPhone. Then open the link in Safari (examples above):
    - The page shows Loading... until the file is downloaded, then Save. Tap Save only
      when it says Save. The iOS share sheet opens: tap Save Video (Save Image for photos).
    - Direct file links download the file. Use this page to save it through iOS's share sheet.
    - Text with emoji or other scripts (\`type\` has no key for them): write it to a .txt
      file (UTF-8, up to 1 MB) and upload it. The page shows the text and a Copy button.
      Tap Copy (it turns into Copied), open the app, tap the field, then \`key cmd+v\`.
    - Sign in to ghosthand.dev. The link works on any iPhone. Anyone with it can
      download the file for 1 day. Limit: 2 GB on a local Mac, 100 MB remotely.
    - The file name keeps its extension, which tells iOS the type (clip.mp4, a.jpg).
    - MCP: send data (base64, up to about 3 MB) and name (e.g. clip.mp4), never a Mac path.
    - Offline, or bigger files: \`file push\` into VLC, see https://ghosthand.dev/docs/send-media
    - Cloud iPhones: \`file push -l cloud:42 clip.mp4 /clip.mp4\` puts a photo or video in
      Photos directly, with no link (up to 2 GB, iPhone unlocked). See \`file push --help\`.
  `)
  .example('ghosthand upload clip.mp4')
  .example('ghosthand key -l 42 cmd+space')
  .example('ghosthand type -l 42 Safari')
  .example('ghosthand key -l 42 enter')
  .example('ghosthand key -l 42 cmd+l')
  .example('ghosthand type -l 42 https://ghosthand.dev/u/3fK9xQ2mZr7T')
  .example('ghosthand key -l 42 enter')
  .example('ghosthand tap -l 42 --text Save --screentext')
  .example('ghosthand tap -l 42 --text "Save Video"')
  .example('ghosthand photo list -l 42 --limit 1')
  .action(async (file, options, { console }) => {
    const name = path.basename(file)
    // The daemon reads the type from the name; without it this CLI sends it to the server.
    const body = await fileBody({ file, type: isLocal() ? undefined : UPLOAD_TYPES.get(path.extname(name).toLowerCase()) })
    if (!isLocal()) {
      if (body.size > REMOTE_UPLOAD_MAX_BYTES) {
        throw new UserError(`${name} is ${Math.round(body.size / BYTES_PER_MB)} MB; from this computer an upload is at most ${REMOTE_UPLOAD_MAX_BYTES / BYTES_PER_MB} MB. Run \`ghosthand upload\` on a Mac with Ghosthand (up to 2 GB)`)
      }
      const response = await serverFetch({ path: `/api/cli/upload?name=${encodeURIComponent(name)}`, method: 'POST', body })
      console.log(uploadLines((await response.json()) as T.Upload))
      return
    }
    const call = (await localClient()).post<T.UploadFileResponses, T.UploadFileErrors>({
      url: '/v1/uploads', query: { name }, body, bodySerializer: null, headers: { 'Content-Type': 'application/octet-stream' },
    })
    console.log(uploadLines(await ok(call)))
  })

cli.section('App')

cli
  .command('app list', dedent`
    List installed apps over USB, with where each icon is on the Home Screen

    Each line: <bundle id>  <name> <version>  [installing]  [file sharing]  (<place>)
    - place: dock, page N, or page N, folder <name>. "App Library only": not on a page.
      Open any app with \`key cmd+space\`, \`type <name>\`, \`key enter\`.
    - [installing]: an App Store download that is not finished. Trust this, not the
      App Store's button label (it can show Resume while it downloads).
    - [file sharing]: file commands reach its Documents with --app <bundle id>.
    - Apps cannot be opened over USB without Developer Mode: tap the icon.
  `)
  .option('--system', 'Also list Apple\'s built-in apps')
  .option('--json', OPTION_HELP.json)
  .example('ghosthand app list -l 42')
  .action(async (options, { console }) => {
    const { client, lease } = await leaseClient()
    const list = await ok(api.listApps({ client, path: { lease }, query: { system: options.system || undefined } }))
    console.log(options.json ? JSON.stringify(list, null, 2) : appLines(list.apps))
  })

cli
  .command('app uninstall <bundle>', dedent`
    Uninstall an app and its data over USB, like Remove App > Delete App

    Its data is deleted. Ask the user first unless the task says to remove it. Bundle ids come from app list.
  `)
  .usage('app uninstall <bundle id>')
  .example('ghosthand app uninstall -l 42 com.example.app')
  .action(async (bundle, options, { console }) => {
    const { client, lease } = await leaseClient()
    console.log((await ok(api.uninstallApp({ client, path: { lease, bundle } }))).message)
  })

export default cli
