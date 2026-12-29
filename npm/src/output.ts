// Text the CLI prints for each daemon API answer. Same lines as the MCP tools of the daemon
// and of cloud iPhones (website/src/cloud/mcp.ts), so agents read one format everywhere.
import type * as T from './generated/daemon/types.gen.ts'

const MS_PER_SECOND = 1_000
const SECONDS_PER_MINUTE = 60
const SECONDS_PER_HOUR = 3_600
const BYTES_PER_KB = 1_000
const BYTES_PER_GB = 1e9

/** 5s, 12m3s, 2h5m. */
export function durationLabel(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  if (s < SECONDS_PER_MINUTE) return `${s}s`
  if (s < SECONDS_PER_HOUR) return `${Math.trunc(s / SECONDS_PER_MINUTE)}m${s % SECONDS_PER_MINUTE}s`
  return `${Math.trunc(s / SECONDS_PER_HOUR)}h${Math.trunc((s % SECONDS_PER_HOUR) / SECONDS_PER_MINUTE)}m`
}

function secondsSince(date: string): number {
  return (Date.now() - Date.parse(date)) / MS_PER_SECOND
}

/** Who holds a lease and how stale it is, so a client can decide to wait or give up. */
export function describeLease(lease: T.LeaseInfo): string {
  const holder = lease.label ? `"${lease.label}"` : 'an unlabeled client'
  const used = lease.lastCommand ? `last command ${lease.lastCommand} ${durationLabel(secondsSince(lease.lastUsedAt))} ago` : 'no command yet'
  return `${holder} for "${lease.reason}": acquired ${durationLabel(secondsSince(lease.acquiredAt))} ago, ${used}, `
    + `ends after ${durationLabel(-secondsSince(lease.expiresAt))} idle`
}

function bluetoothLabel(link: T.BluetoothLink | undefined): string {
  if (!link) return ''
  const state = link.state === 'notPaired' ? 'not paired' : link.state
  return `  (bluetooth ${state}${link.pointer ? `, ${link.pointer} pointer` : ''})`
}

/** Same words as PROVISIONING_DETAIL in website/src/lib/devices-view.ts. */
const PROVISIONING_DETAIL: Record<NonNullable<T.CloudPhoneState['provisioning']>, string> = {
  queued: 'Setup may take a few days. We’ll email you when your iPhone is ready.',
  preparing: 'Setup is in progress. We’ll email you when your iPhone is ready.',
}

/** Same text as `virtualLabel` in the daemon's MCP list. */
function virtualLabel(running: boolean | undefined): string {
  return running === false ? '  (virtual, stopped: starts on acquire)' : '  (virtual)'
}

/** `virtual create`. Same text as `virtualCreateLines` in the daemon's MCP. */
export function virtualCreateLines(c: T.VirtualIPhoneCreate): string {
  return `creating ${c.name} (${c.id}): ${c.detail}. \`list\` shows its progress, then the phone once it is ready${c.notice ? `\nnote: ${c.notice}` : ''}`
}

/** Same text as the cloud MCP list (website/src/cloud/mcp.ts). */
function cloudStateLabel(c: T.CloudPhoneState): string {
  if (!c.subscriptionActive) return '  [subscription ended: renew on the dashboard]'
  if (c.provisioning) return `  (setting up: ${PROVISIONING_DETAIL[c.provisioning]})`
  if (!c.machineOnline) return '  (machine offline: try again later)'
  return c.state === 'stopped' || c.state === 'stopping' ? `  (${c.state}, starts on acquire)` : `  (${c.state})`
}

export function deviceLine(d: T.Device): string {
  const model = d.model ? `  ${d.modelName ? `${d.modelName} (${d.model})` : d.model}` : ''
  const control = d.cloud ? cloudStateLabel(d.cloud) : d.control === 'virtual' ? virtualLabel(d.running) : d.xctest ? `  (xctest ${d.xctest.state})` : bluetoothLabel(d.bluetooth)
  return `${d.id}  ${d.name}${model}${d.iosVersion ? ` iOS ${d.iosVersion}` : ''}${d.phoneNumber ? `  ${d.phoneNumber}` : ''}`
    + `${d.locked ? '  [locked]' : ''}${control}${d.lease ? `  [leased by ${describeLease(d.lease)}]` : ''}`
}

/** `list`: the iPhones grouped under `mac <slug>:` (`this Mac:` while signed out). */
export function deviceListLines(devices: T.Device[]): string {
  const macs = [...new Set(devices.map((d) => d.mac))]
  return macs.map((mac) => [mac ? `mac ${mac}:` : 'this Mac:', ...devices.filter((d) => d.mac === mac).map((d) => `  ${deviceLine(d)}`)].join('\n')).join('\n')
}

/** OCR lines as `x,y wxh text`: top-left corner and size, in the request's scale. */
export function screenTextLines(text: T.ScreenText): string {
  return text.lines.map((l) => `${l.x},${l.y} ${l.width}x${l.height} ${l.text}`).join('\n')
}

export function appLines(apps: T.App[]): string {
  if (!apps.length) return 'no apps'
  return apps.map((a) => `${a.bundleId}  ${a.name}${a.version ? ` ${a.version}` : ''}${a.installing ? '  [installing]' : ''}`
    + `${a.fileSharing ? '  [file sharing]' : ''}  (${a.homeScreen ?? 'App Library only'})`).join('\n')
}

/** 2026-12-01 16:05 in this computer's time zone. */
function localTime(date: string): string {
  const d = new Date(date)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

/** File sizes like Finder: 12 bytes, 3 KB, 1.2 MB. */
function sizeLabel(bytes: number): string {
  if (bytes < BYTES_PER_KB) return `${bytes} bytes`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / BYTES_PER_KB
  let unit = 0
  while (value >= BYTES_PER_KB && unit < units.length - 1) {
    value /= BYTES_PER_KB
    unit++
  }
  return `${unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

/** `file list`, `photo list`: `<size>  <local time>  <path>`; folders end with `/`. */
export function fileLines(entries: T.FileEntry[]): string {
  if (!entries.length) return 'no files'
  return entries.map((e) => {
    const folder = e.type === 'directory'
    return `${(folder ? '-' : sizeLabel(e.size)).padEnd(10)}${localTime(e.modified)}  ${e.path}${folder ? '/' : ''}`
  }).join('\n')
}

export function deviceInfoLines(i: T.DeviceInfo): string {
  const gb = (bytes: number) => `${(bytes / BYTES_PER_GB).toFixed(1)} GB`
  const lines = [`name: ${i.name}`, `udid: ${i.udid}`]
  if (i.model) lines.push(`model: ${i.modelName ? `${i.modelName} (${i.model})` : i.model}`)
  if (i.iosVersion) lines.push(`iOS: ${i.iosVersion}${i.build ? ` (${i.build})` : ''}`)
  if (i.serialNumber) lines.push(`serial: ${i.serialNumber}`)
  if (i.batteryPercent !== undefined) {
    lines.push(`battery: ${i.batteryPercent}%${i.charging ? ', charging' : ''}${i.externalPower && !i.charging ? ', on power' : ''}`)
  }
  if (i.storageFreeBytes !== undefined && i.storageTotalBytes !== undefined) lines.push(`storage: ${gb(i.storageFreeBytes)} free of ${gb(i.storageTotalBytes)}`)
  if (i.language) lines.push(`language: ${i.language}${i.locale ? `, region ${i.locale}` : ''}`)
  if (i.timeZone) lines.push(`time zone: ${i.timeZone}`)
  if (i.wifiAddress) lines.push(`wifi address: ${i.wifiAddress}`)
  const sim = i.sim
  if (sim?.telephony === false) lines.push('cellular: none')
  if (sim?.tray) lines.push(`sim tray: ${{ sim: 'SIM card in', empty: 'empty', absent: 'no tray', unknown: 'unknown' }[sim.tray]}`)
  if (sim?.lines?.length === 0) lines.push('sim lines: none read')
  for (const l of sim?.lines ?? []) {
    const kind = l.embedded === undefined ? undefined : l.embedded ? 'eSIM' : 'physical SIM'
    const network = l.mcc ? `MCC ${l.mcc}${l.mnc ? ` MNC ${l.mnc}` : ''}` : undefined
    lines.push(`sim line${l.slot === undefined ? '' : ` ${l.slot}`}: ${[l.carrier ?? 'unknown carrier', kind, network].filter(Boolean).join(', ')}`)
  }
  return lines.join('\n')
}

/** `account`: one fact per line. */
export function accountLines(a: T.Account): string {
  if (a.state === 'signed-out') {
    return `signed out of ${a.server}${a.lastError ? `: ${a.lastError}` : ''}\n`
      + 'Every lease needs an account, free for one iPhone. Run `ghosthand setup` and sign in with Google in its window.'
  }
  if (a.state === 'signing-in') return `signing in to ${a.server}: open ${a.verificationUrl ?? 'the setup window'} and approve code ${a.userCode ?? '?'}`
  const lines = [`signed in as ${a.email ?? '?'} on ${a.server}`]
  if (a.plan === 'free') lines.push('plan: free, one iPhone')
  if (a.plan === 'pro') {
    const macs = a.paidMacs ?? 0
    lines.push(`plan: pro, ${macs} paid Mac${macs === 1 ? '' : 's'}${a.sourceAccess ? ', daemon source on GitHub' : ''}`)
  }
  if (a.notice) lines.push(`note: ${a.notice}`)
  if (a.subscribeUrl) lines.push(`${a.plan === 'pro' ? 'billing' : 'subscribe'}: ${a.subscribeUrl}`)
  if (a.dashboardUrl) lines.push(`dashboard: ${a.dashboardUrl}`)
  if (a.serverError) lines.push(`plan unknown: ${a.serverError}`)
  return lines.join('\n')
}

export function uploadLines(u: T.Upload): string {
  const expires = new Date(u.expiresAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  return `${u.url}\n${u.name} (${u.size} bytes), expires ${expires}. Open it in Safari on the iPhone, tap Save, then Save Video or Save Image.`
}

/** `random list`: `#<id>  <local time>  <kind>  <value>  <iPhone>  lease <id> [<label>]: <reason>`. */
export function randomLines(values: T.RandomValue[]): string {
  if (!values.length) return 'no random values saved yet'
  return values.map((v) => `#${v.id}  ${localTime(v.createdAt)}  ${v.kind.padEnd(9)}${v.value}  ${v.deviceName ?? v.device}  `
    + `lease ${v.lease}${v.label ? ` ${v.label}` : ''}: ${v.reason}`).join('\n')
}

export function controlLines(c: T.ControlState): string {
  if (c.control === 'virtual') return 'virtual'
  if (!c.xctest) return 'bluetooth'
  return `xctest, runner ${c.xctest.state}, team ${c.xctest.team}${c.xctest.error ? `\n${c.xctest.error}` : ''}`
}

export function recordingSummary(r: T.RecordingResult): string {
  const fps = r.durationSeconds > 0 ? (r.frames - 1) / r.durationSeconds : 0
  return `${r.path}  ${r.durationSeconds.toFixed(1)}s  ${(r.bytes / 1e6).toFixed(1)} MB  ${r.width}x${r.height}  ${fps.toFixed(0)} fps  `
    + `${r.audio ? 'sound' : 'no sound'}  stopped by ${r.stoppedBy}${r.droppedFrames > 0 ? `  (${r.droppedFrames} frames dropped by the encoder)` : ''}`
}

// ── phone tasks ──

/** One chunk of the AI SDK UI message stream; only the fields the CLI reads. */
export type TaskChunk = { type: string; delta?: string; toolName?: string; input?: Record<string, unknown>; output?: unknown; errorText?: string }

function taskText(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** A tool call as one short line in CLI words: `tapText "General"`, `swipe 200,600 → 200,200`. */
function taskToolLabel(name: string, input: Record<string, unknown> = {}): string {
  const value = (key: string) => {
    const v = input[key]
    if (typeof v === 'string') return `"${v}"`
    if (typeof v === 'number') return String(v)
    if (v === true) return key
    return undefined
  }
  const point = (x: string, y: string) => (value(x) && value(y) ? `${value(x)},${value(y)}` : undefined)
  const words: (string | undefined)[] = {
    tap: [point('x', 'y')],
    tapText: [value('text'), value('index') && `#${value('index')}`],
    swipe: [point('x1', 'y1'), '→', point('x2', 'y2')],
    scroll: [taskText(input.direction), value('ticks'), point('x', 'y') && `at ${point('x', 'y')}`],
    key: [taskText(input.key)],
    type: [value('text'), value('enter') && '⏎'],
    screentext: [],
    unlock: [],
    screenshot: [value('native'), value('settle')],
    webfetch: [taskText(input.url), value('offset') && `from ${value('offset')}`],
  }[name] ?? [JSON.stringify(input)]
  return [name, ...words.filter(Boolean)].join(' ')
}

/** One progress line for a task chunk: tool calls and the first line of their result. */
export function taskProgressLine(chunk: TaskChunk): string | undefined {
  if (chunk.type === 'tool-input-available') return taskToolLabel(chunk.toolName ?? '?', chunk.input)
  if (chunk.type === 'tool-output-available') return `  ${taskText(chunk.output ?? '').split('\n')[0]}`
  if (chunk.type === 'tool-output-error') return `  error: ${chunk.errorText ?? 'failed'}`
  return undefined
}
