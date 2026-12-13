// MCP tools for cloud iPhones: the hub (tunnel.ts) sends `tools/call` here for `cloud:<n>`
// leases and `mac: "cloud"`, and `list` fans out here too. Each tool calls the same ops as
// the REST routes (api.ts) and prints text like the daemon's MCP tools (daemon/.../mcp.swift),
// so an agent cannot tell a cloud iPhone from a USB one except where a tool is unsupported.
// Tools and arguments are typed from the daemon (src/generated/mcp-tools.ts, pnpm generate-docs):
// tsc fails until every tool is in HANDLERS or UNSUPPORTED_TOOLS and every argument is decided.

import { Buffer } from 'node:buffer'
import manual from '../../mcp-tools.json'
import { readBounded } from '../lib/read-bounded.ts'
import type { McpToolArgs, McpToolName } from '../generated/mcp-tools.ts'
import {
  CLOUD_NAME,
  CLOUD_SLUG,
  deletePhotos,
  listPhotos,
  listFiles,
  pullFile,
  removeFile,
  acquire,
  deviceInfo,
  key,
  listApps,
  listDevices,
  lock,
  mute,
  power,
  pushFile,
  upload,
  release,
  rename,
  screenText,
  screenshot,
  startNetworkRecording,
  startRecording,
  stopNetworkRecording,
  stopRecording,
  scroll,
  startTask,
  swipe,
  tap,
  type,
  uninstallApp,
  unlock,
  wake,
  type ActionResult,
  type After,
  type CloudDevice,
  type Ctx,
  type ScreenText,
} from './api.ts'
import { CloudProblem, finishTask } from './core.ts'
import type { LeaseInfo } from './fleet.ts'

export type McpContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
  | { type: 'resource'; resource: { uri: string; mimeType: string; blob: string } }
export type McpToolResult = { content: McpContent[]; isError: boolean }

const DEFAULT_WAIT_S = 600
const SECOND_MS = 1_000
const MAX_INLINE_FILE_BYTES = 16 * 1024 * 1024

/** Tools a cloud iPhone cannot do, with the one-line reason the agent reads. */
export const UNSUPPORTED_TOOLS = {
  assistivetouch: 'cloud iPhones take touches directly; there is no AssistiveTouch pointer',
  control: 'cloud iPhones have one control mode',
  forget: 'cloud iPhones have no Bluetooth bond',
  random: 'random values are saved on a Mac; cloud iPhones have none',
  logs: 'the system log is not available on cloud iPhones',
  setup: 'cloud iPhones need no setup: call list, then acquire one',
  account: 'the account runs on a Mac; see https://ghosthand.dev/dashboard for cloud iPhones',
} satisfies Partial<Record<McpToolName, string>>

type UnsupportedTool = keyof typeof UNSUPPORTED_TOOLS
type SupportedTool = Exclude<McpToolName, UnsupportedTool>

/** A cloud tool. `args` names every argument of the daemon's tool: `true` when `run` reads it,
 *  else why the cloud ignores it, so a new daemon argument fails tsc until it is decided. */
type Tool<T extends McpToolName> = {
  args: { [K in keyof McpToolArgs[T]]-?: true | string }
  run: (ctx: Ctx, args: McpToolArgs[T]) => Promise<McpContent[] | CloudProblem>
}

const NETWORK_HAR_INLINE_BYTES = 8 << 20
/** Read by the hub, which routes the call by it; never by a tool. */
const MAC = 'the hub routes by it'
/** The arguments of every input tool (the daemon's AfterInput). */
const AFTER = {
  waitText: true, timeoutMs: true, screenshot: true, screentext: true, language: true, scale: true, mac: MAC,
  fast: true,
} as const
const TAP_ARGS = { lease: true, x: true, y: true, text: true, index: true, ...AFTER } as const

async function inlineFiles(ctx: Ctx, { lease, paths, app }: { lease: string; paths: string[]; app?: string }): Promise<McpContent[] | CloudProblem> {
  const content: McpContent[] = []
  let remaining = MAX_INLINE_FILE_BYTES
  for (const path of paths) {
    const response = await pullFile(ctx, { lease, path, app })
    if (response instanceof Error) return response
    const bytes = await readBounded(response, remaining).catch(() => new CloudProblem('internal-error', 'download interrupted. Repeat file pull.'))
    if (bytes instanceof Error) return bytes
    if (bytes === 'too-large') return new CloudProblem('invalid-request', 'MCP downloads are limited to 16 MiB per call. Use the CLI for larger files.')
    remaining -= bytes.length
    const uri = `ghosthand:///files/${encodeURIComponent(path.split('/').at(-1)!)}`
    const blob = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
    content.push(text(`${path} (${bytes.length} bytes)`), { type: 'resource', resource: { uri, mimeType: 'application/octet-stream', blob } })
  }
  return content
}

function fileLines(files: Awaited<ReturnType<typeof listFiles>>) {
  if (files instanceof Error) return files
  return [text(files.entries.map(({ path, size, modified }) => `${size} bytes  ${modified}  ${path}`).join('\n') || 'no files')]
}

const HANDLERS: { [T in SupportedTool]: Tool<T> } = {
  'photo-list': {
    args: { lease: true, limit: true, mac: MAC },
    run: async (ctx, args) => fileLines(await listPhotos(ctx, args)),
  },
  'photo-pull': {
    args: { lease: true, last: true, mac: MAC },
    run: async (ctx, { lease, last = 1 }) => {
      const photos = await listPhotos(ctx, { lease, limit: last })
      if (photos instanceof Error) return photos
      if (!photos.entries.length) return [text('no accessible photos on the iPhone')]
      if (photos.entries.reduce((total, entry) => total + entry.size, 0) > MAX_INLINE_FILE_BYTES) {
        return new CloudProblem('invalid-request', 'MCP downloads are limited to 16 MiB per call. Use the CLI for larger files.')
      }
      return inlineFiles(ctx, { lease, paths: photos.entries.map((entry) => entry.path) })
    },
  },
  'photo-delete': { args: { lease: true, names: true, mac: MAC }, run: async (ctx, args) => message(await deletePhotos(ctx, args)) },
  'file-list': {
    args: { lease: true, path: true, app: true, recursive: 'the drop folder is flat', mac: MAC },
    run: async (ctx, args) => fileLines(await listFiles(ctx, args)),
  },
  'file-pull': {
    args: { lease: true, path: true, app: true, mac: MAC },
    run: (ctx, { lease, path, app }) => inlineFiles(ctx, { lease, paths: [path], app }),
  },
  'file-remove': { args: { lease: true, path: true, app: true, mac: MAC }, run: async (ctx, args) => message(await removeFile(ctx, args)) },
  'file-push': { args: { lease: true, path: true, data: true, app: true, mac: MAC }, run: async (ctx, args) => message(await pushFile(ctx, args)) },
  upload: {
    args: { name: true, data: true, mac: MAC },
    run: async (ctx, args) => {
      const result = await upload(ctx, args)
      if (result instanceof Error) return result
      return [text(`${result.url}\n${result.name} (${result.size} bytes). Anyone with the link can download it until ${result.expiresAt}.`)]
    },
  },
  list: { args: { mac: MAC }, run: async (ctx) => [text(listLines(await listDevices(ctx)))] },
  acquire: {
    args: { reason: true, device: true, label: true, idleTimeoutSeconds: true, force: true, mac: MAC },
    run: (ctx, { reason, device, label, idleTimeoutSeconds, force }) => acquireTool(ctx, { reason, device, label, idleTimeoutSeconds, force }),
  },
  wait: {
    args: { reason: true, device: true, label: true, idleTimeoutSeconds: true, timeout: true, mac: MAC },
    run: (ctx, { reason, device, label, idleTimeoutSeconds, timeout }) => acquireTool(ctx, { reason, device, label, idleTimeoutSeconds, waitSeconds: timeout ?? DEFAULT_WAIT_S }),
  },
  release: { args: { lease: true, mac: MAC }, run: async (ctx, args) => message(await release(ctx, args.lease)) },
  restart: { args: { lease: true, mac: MAC }, run: async (ctx, { lease }) => message(await power(ctx, { lease, action: 'restart' })) },
  shutdown: { args: { lease: true, mac: MAC }, run: async (ctx, { lease }) => message(await power(ctx, { lease, action: 'shutdown' })) },
  screenshot: {
    args: { lease: true, settle: true, screentext: true, language: true, native: 'the cloud display already shows system dialogs', scale: true, mac: MAC },
    run: async (ctx, args) => {
      const shot = await screenshot(ctx, args)
      if (shot instanceof Error) return shot
      return [text(`${shot.width}x${shot.height}${shot.screen ? `\n${screenLines(shot.screen)}` : ''}`), image(shot.data)]
    },
  },
  'record-start': {
    args: { lease: true, fps: true, maxDurationSeconds: true, audio: true, mac: MAC },
    run: async (ctx, args) => {
      const result = await startRecording(ctx, args)
      if (result instanceof Error) return result
      return [text(`Recording ${result.audio ? 'with' : 'without'} sound until ${result.stopsAt}. Call record-stop to receive the MP4.`)]
    },
  },
  'record-stop': {
    args: { lease: true, mac: MAC },
    run: async (ctx, { lease }) => {
      const result = await stopRecording(ctx, { lease, inline: true })
      if (result instanceof Error) return result
      const summary = `${result.width}x${result.height}, ${result.durationSeconds.toFixed(1)}s, ${result.bytes} bytes, ${result.audio ? 'sound' : 'no sound'}, stopped by ${result.stoppedBy}`
      if (!result.data) return [text(`${summary}\nDownload (expires in 1 day): ${result.path}`)]
      return [text(summary), { type: 'resource', resource: { uri: 'ghosthand:///recording.mp4', mimeType: 'video/mp4', blob: result.data } }]
    },
  },
  'network-start': {
    args: { lease: true, bundleId: true, mac: MAC },
    run: async (ctx, args) => {
      const result = await startNetworkRecording(ctx, args)
      return result instanceof Error ? result : [text(`Recording ID: ${result.recordingId}. Call network-stop with this ID before releasing the lease.`)]
    },
  },
  'network-stop': {
    args: { lease: true, recordingId: true, mac: MAC },
    run: async (ctx, args) => {
      const result = await stopNetworkRecording(ctx, args)
      if (result instanceof Error) return result
      // Below the host's 16 MiB cap: base64 plus JSON serialization of the HAR must fit a 128 MB isolate.
      if (Buffer.byteLength(result.har) > NETWORK_HAR_INLINE_BYTES) {
        return new CloudProblem('invalid-request', 'this HAR is too large for MCP. Use `ghosthand network stop` to download it.')
      }
      const { entries } = result
      return [
        text(`network.har: ${entries} ${entries === 1 ? 'entry' : 'entries'}`),
        { type: 'resource', resource: { uri: 'ghosthand:///network.har', mimeType: 'application/json', blob: Buffer.from(result.har).toString('base64') } },
      ]
    },
  },
  screentext: {
    args: { lease: true, settle: true, language: true, waitText: true, timeoutMs: true, scale: true, mac: MAC },
    run: async (ctx, args) => {
      const screen = await screenText(ctx, args)
      return screen instanceof Error ? screen : [text(screenLines(screen))]
    },
  },
  tap: { args: TAP_ARGS, run: (ctx, args) => tapTool(ctx, args, 'tap') },
  'double-tap': { args: TAP_ARGS, run: (ctx, args) => tapTool(ctx, args, 'double-tap') },
  'triple-tap': { args: TAP_ARGS, run: (ctx, args) => tapTool(ctx, args, 'triple-tap') },
  hold: { args: { ...TAP_ARGS, durationMs: true }, run: (ctx, args) => tapTool(ctx, args, 'hold') },
  swipe: {
    args: { lease: true, x1: true, y1: true, x2: true, y2: true, durationMs: true, ...AFTER },
    run: async (ctx, args) => actionContent(await swipe(ctx, { lease: args.lease, ...line(args), durationMs: args.durationMs, after: after(args) })),
  },
  'hold-drag': {
    args: { lease: true, x1: true, y1: true, x2: true, y2: true, durationMs: true, holdMs: true, ...AFTER },
    run: async (ctx, args) => actionContent(await swipe(ctx, {
      lease: args.lease, ...line(args), durationMs: args.durationMs, holdMs: args.holdMs ?? SECOND_MS, after: after(args),
    })),
  },
  scroll: {
    args: { lease: true, direction: true, ticks: true, x: true, y: true, ...AFTER },
    run: async (ctx, args) => {
      const { x, y } = args
      if ((x === undefined) !== (y === undefined)) return new CloudProblem('invalid-request', 'x and y go together')
      const at = x !== undefined && y !== undefined ? { x, y } : undefined
      return actionContent(await scroll(ctx, { lease: args.lease, direction: args.direction, ticks: args.ticks, at, after: after(args) }))
    },
  },
  key: { args: { lease: true, key: true, ...AFTER }, run: async (ctx, args) => actionContent(await key(ctx, { lease: args.lease, key: args.key, after: after(args) })) },
  type: {
    args: { lease: true, text: true, enter: true, ...AFTER },
    run: async (ctx, args) => actionContent(await type(ctx, { lease: args.lease, text: args.text, enter: args.enter, after: after(args) })),
  },
  mute: { args: { lease: true, mac: MAC }, run: async (ctx, args) => actionContent(await mute(ctx, { lease: args.lease, muted: true })) },
  unmute: { args: { lease: true, mac: MAC }, run: async (ctx, args) => actionContent(await mute(ctx, { lease: args.lease, muted: false })) },
  wake: { args: { lease: true, ...AFTER }, run: async (ctx, args) => actionContent(await wake(ctx, { lease: args.lease, after: after(args) })) },
  lock: { args: { lease: true, mac: MAC }, run: async (ctx, args) => actionContent(await lock(ctx, { lease: args.lease })) },
  unlock: {
    args: { lease: true, passcode: true, ...AFTER },
    run: async (ctx, args) => actionContent(await unlock(ctx, { lease: args.lease, passcode: args.passcode, after: after(args) })),
  },
  rename: { args: { lease: true, name: true, mac: MAC }, run: async (ctx, args) => message(await rename(ctx, args)) },
  task: {
    args: { lease: true, prompt: true, task: true, mac: MAC },
    run: async (ctx, args) => {
      const turn = await startTask(ctx, args)
      if (turn instanceof Error) return turn
      const result = await finishTask({ ...turn, signal: ctx.signal })
      if (result instanceof Error) return result
      return [text(`${result.text}\n\ntask ${result.task}: to continue it, call task with task "${result.task}"`)]
    },
  },
  'app-list': {
    args: { lease: true, system: true, mac: MAC },
    run: async (ctx, args) => {
      const list = await listApps(ctx, args)
      if (list instanceof Error) return list
      return [text(list.apps.length ? list.apps.map((a) => `${a.bundleId}  ${a.name}${a.version ? ` ${a.version}` : ''}${a.system ? '  [system]' : ''}`).join('\n') : 'no apps')]
    },
  },
  'app-uninstall': { args: { lease: true, bundleId: true, mac: MAC }, run: async (ctx, args) => message(await uninstallApp(ctx, args)) },
  info: {
    args: { lease: true, mac: MAC },
    run: async (ctx, args) => {
      const info = await deviceInfo(ctx, args)
      if (info instanceof Error) return info
      const lines = [`name: ${info.name}`, `udid: ${info.udid}`]
      if (info.model) lines.push(`model: ${info.modelName ? `${info.modelName} (${info.model})` : info.model}`)
      if (info.iosVersion) lines.push(`iOS: ${info.iosVersion}${info.build ? ` (${info.build})` : ''}`)
      return [text(lines.join('\n'))]
    },
  },
  'setup-status': {
    args: { device: 'every cloud iPhone is ready once its subscription is active', mac: MAC },
    run: async (ctx) => {
      const devices = await listDevices(ctx)
      const ready = devices.some((d) => d.allowed)
      const online = devices.some((d) => d.allowed && d.online)
      const next = !ready
        ? 'The subscription of every cloud iPhone ended. Renew one on https://ghosthand.dev/dashboard: its data is kept.'
        : online
          ? `The cloud iPhone is ready: call list, then acquire it with mac "${CLOUD_SLUG}".`
          : 'The machine that holds the cloud iPhone is offline right now. A cloud iPhone never moves to another machine: tell the user to try again later.'
      return [text(JSON.stringify({ ready, next, macs: [{ slug: CLOUD_SLUG, name: CLOUD_NAME, online }] }))]
    },
  },
}

/** One `tools/call` on the org's cloud iPhones. Errors are results, as only results reach the model. */
export async function callCloudTool({ ctx, name, args }: { ctx: Ctx; name: string; args: Record<string, unknown> }): Promise<McpToolResult> {
  const content = await runTool({ ctx, name, args })
  if (content instanceof CloudProblem) return { content: [text(`error ${content.code}: ${content.message}`)], isError: true }
  return { content, isError: false }
}

async function runTool({ ctx, name, args }: { ctx: Ctx; name: string; args: Record<string, unknown> }): Promise<McpContent[] | CloudProblem> {
  if (Object.hasOwn(UNSUPPORTED_TOOLS, name)) return new CloudProblem('unsupported-in-mode', UNSUPPORTED_TOOLS[name as UnsupportedTool])
  if (!isSupported(name)) return new CloudProblem('invalid-request', `unknown tool: ${name}`)
  return runSupported({ ctx, name, args })
}

function isSupported(name: string): name is SupportedTool {
  return Object.hasOwn(HANDLERS, name)
}

async function runSupported<T extends SupportedTool>({ ctx, name, args }: { ctx: Ctx; name: T; args: Record<string, unknown> }): Promise<McpContent[] | CloudProblem> {
  const checked = checkArgs({ name, args })
  if (checked instanceof Error) return checked
  if ('scale' in checked && typeof checked.scale === 'number') ctx = { ...ctx, scale: checked.scale }
  const tool: Tool<T> = HANDLERS[name]
  return tool.run(ctx, checked)
}

type ArgSchema = { type: string; enum?: string[]; items?: { type: string } }
const SCHEMAS = new Map<string, { properties: Record<string, ArgSchema | undefined>; required: string[] }>(manual.tools.map((t) => [t.name, t.inputSchema]))

/** The arguments checked against the tool's inputSchema (mcp-tools.json, the source of
 *  McpToolArgs), with the daemon's messages (`MCPArgs`). Nulls are dropped, `mac` is the hub's. */
function checkArgs<T extends McpToolName>({ name, args }: { name: T; args: Record<string, unknown> }): McpToolArgs[T] | CloudProblem {
  const schema = SCHEMAS.get(name)
  if (!schema) return new CloudProblem('invalid-request', `unknown tool: ${name}`)
  const checked: Record<string, unknown> = {}
  for (const key of Object.keys(args).sort()) {
    const value = args[key]
    if (key === 'mac' || value === undefined || value === null) continue
    const arg = schema.properties[key]
    if (!arg) return new CloudProblem('invalid-request', `unknown argument: ${key}`)
    // Models often send the lease as a number, like the daemon accepts.
    const coerced = key === 'lease' && typeof value === 'number' && Number.isInteger(value) ? String(value) : value
    const problem = argProblem({ key, value: coerced, arg })
    if (problem) return new CloudProblem('invalid-request', problem)
    checked[key] = coerced
  }
  const missing = schema.required.find((key) => checked[key] === undefined)
  if (missing) return new CloudProblem('invalid-request', `${missing} is required`)
  return checked as McpToolArgs[T]
}

function argProblem({ key, value, arg }: { key: string; value: unknown; arg: ArgSchema }): string | undefined {
  if (arg.enum && !arg.enum.includes(String(value))) return `${key} must be one of: ${arg.enum.join(', ')}`
  if (arg.type === 'string' && typeof value !== 'string') return `${key} must be a string`
  if (arg.type === 'boolean' && typeof value !== 'boolean') return `${key} must be true or false`
  if ((arg.type === 'number' || arg.type === 'integer') && (typeof value !== 'number' || !Number.isFinite(value))) return `${key} must be a number`
  if (arg.type === 'integer' && !Number.isInteger(value)) return `${key} must be a whole number`
  if (arg.type === 'array' && !(Array.isArray(value) && value.every((item) => typeof item === arg.items?.type))) return `${key} must be a list of ${arg.items?.type ?? 'values'}s`
  return undefined
}

async function acquireTool(ctx: Ctx, args: { reason: string; device?: string; label?: string; idleTimeoutSeconds?: number; force?: boolean; waitSeconds?: number }): Promise<McpContent[] | CloudProblem> {
  const lease = await acquire(ctx, args)
  if (lease instanceof Error) return lease
  const replaced = lease.replaced ? `took the iPhone from ${describeLease(lease.replaced)}\n` : ''
  return [text(`${replaced}lease ${lease.id} on ${lease.deviceName} (${lease.phoneId}); it ends after ${lease.idleTimeoutS}s without a call. Pass lease "${lease.id}" to every tool; call release when done.`)]
}

type TapArgs = McpToolArgs['tap'] & { durationMs?: number }

async function tapTool(ctx: Ctx, args: TapArgs, command: 'tap' | 'double-tap' | 'triple-tap' | 'hold'): Promise<McpContent[] | CloudProblem> {
  const { x, y, text: target, index } = args
  const point = x !== undefined && y !== undefined && target === undefined && index === undefined
  if (!point && (target === undefined || x !== undefined || y !== undefined)) {
    return new CloudProblem('invalid-request', `${command} needs x and y, or text (with an optional index)`)
  }
  const holdMs = command === 'hold' ? args.durationMs : undefined
  const request = point ? { x: x!, y: y!, holdMs } : { text: target!, index, holdMs }
  return actionContent(await tap(ctx, { lease: args.lease, command, request, after: after(args) }))
}

/** The daemon's input output: progress lines, the message with the screen text, the image. */
function actionContent(result: ActionResult | CloudProblem): McpContent[] | CloudProblem {
  if (result instanceof Error) return result
  const content: McpContent[] = result.logs.length ? [text(result.logs.join('\n'))] : []
  content.push(text(result.message + (result.screen ? `\n${screenLines(result.screen)}` : '')))
  if (result.screenshot) content.push(image(result.screenshot.data))
  return content
}

/** MCP screenshots are JPEG, like the daemon's. */
function after(args: { waitText?: string; timeoutMs?: number; screenshot?: boolean; screentext?: boolean; language?: string; fast?: boolean }): After {
  return { waitText: args.waitText, timeoutMs: args.timeoutMs, screenshot: args.screenshot ? 'jpeg' : undefined, screentext: args.screentext, language: args.language, fast: args.fast }
}

function line(args: { x1: number; y1: number; x2: number; y2: number }) {
  return { from: { x: args.x1, y: args.y1 }, to: { x: args.x2, y: args.y2 } }
}

/** `list` for the hub's fan-out: one header per Mac, then one line per iPhone. */
export function listLines(devices: CloudDevice[], now = Date.now()): string {
  const header = `mac ${CLOUD_SLUG} (${CLOUD_NAME}):`
  if (!devices.length) return `${header}\nno iPhone`
  return [header, ...devices.map((d) => {
    return `${d.phoneId}  ${d.name}  ${d.modelName} (${d.model}) iOS ${d.iosVersion}${cloudStateLabel(d)}${d.lease ? `  [leased by ${describeLease(d.lease, now)}]` : ''}`
  })].join('\n')
}

/** Same text as the CLI's list (npm/src/output.ts). */
function cloudStateLabel(d: CloudDevice): string {
  if (!d.allowed) return '  [subscription ended: renew on the dashboard]'
  if (!d.online) return '  (machine offline: try again later)'
  return d.state === 'stopped' || d.state === 'stopping' ? `  (${d.state}, starts on acquire)` : `  (${d.state})`
}

function describeLease(lease: LeaseInfo, now = Date.now()): string {
  const used = lease.lastCommand ? `last command ${lease.lastCommand} ${durationLabel(now - lease.lastUsedAt)} ago` : 'no command yet'
  return `${lease.label ? `"${lease.label}"` : 'an unlabeled client'} for "${lease.reason}": acquired ${durationLabel(now - lease.acquiredAt)} ago, `
    + `${used}, ends after ${durationLabel(lease.expiresAt - now)} idle`
}

/** 5s, 12m3s, 2h5m, like the daemon. */
function durationLabel(ms: number): string {
  const s = Math.max(0, Math.round(ms / SECOND_MS))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m${s % 60}s`
  return `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m`
}

function screenLines(screen: ScreenText): string {
  return screen.lines.map((l) => `${l.x},${l.y} ${l.width}x${l.height} ${l.text}`).join('\n')
}

function message(result: string | CloudProblem): McpContent[] | CloudProblem {
  return result instanceof Error ? result : [text(result)]
}

function text(value: string): McpContent {
  return { type: 'text', text: value }
}

function image(data: string): McpContent {
  return { type: 'image', data, mimeType: 'image/jpeg' }
}
