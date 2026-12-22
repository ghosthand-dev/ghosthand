// Pure MCP routing for the per-user hub (tunnel.ts): which Mac gets a JSON-RPC message,
// what to answer locally when none can, and how `list` replies from several Macs merge.
// No Cloudflare imports, so vitest runs it in Node.
//
// With no Mac online the hub answers initialize, server/discover and tools/list itself from
// mcp-tools.json (generated from the daemon), so a new account can connect before any Mac is
// set up. Its instructions and every tool call then explain the next step for the user.
//
// Cloud iPhones are one more Mac, slug `cloud`, that is always online when the org has one:
// `cloud:<n>` leases and `mac: "cloud"` route to src/cloud/mcp.ts, and `list` fans out to it.

import manual from '../../mcp-tools.json'
import type { CloudSales } from '../cloud/sales.ts'
import { MCP_PROTOCOL_VERSIONS } from '../generated/mcp-tools.ts'

export type JsonRpcId = string | number | null

/** One JSON-RPC message: a request, a notification or a response. No batches in MCP 2025-06+. */
export type JsonRpcMessage = {
  jsonrpc?: string
  id?: JsonRpcId
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: { code?: number; message?: string }
}

/** An online Mac, newest connection first in every list. */
export type OnlineMac = { slug: string; name: string }
/** A Mac signed in to the account but not connected now. */
export type OfflineMac = { slug: string; name: string; lastSeenAt: number }

export type McpRoute =
  /** Stream the daemon's answer through unchanged. */
  | { kind: 'forward'; slug: string }
  /** Answer the tool call with the org's cloud iPhones (src/cloud/mcp.ts). */
  | { kind: 'cloud' }
  /** Ask every Mac (`cloud` too), merge with mergeListReplies. */
  | { kind: 'fanout'; slugs: string[] }
  /** Answer here. `offline` marks errors that a reconnecting daemon could fix. */
  | { kind: 'reply'; status: number; body: object | null; offline?: boolean }

export const DOWNLOAD_URL = 'https://ghosthand.dev/download'
const DASHBOARD_URL = 'https://ghosthand.dev/dashboard'
const WAITLIST_URL = 'https://ghosthand.dev/cloud-phones'
export const CLOUD_SLUG = 'cloud'
const CLOUD_MAC: OnlineMac = { slug: CLOUD_SLUG, name: 'Cloud' }

const { modern: MODERN_VERSIONS, legacy: LEGACY_VERSIONS } = MCP_PROTOCOL_VERSIONS
const MODERN_VERSION_KEY = 'io.modelcontextprotocol/protocolVersion'
const TOOLS_TTL_MS = 300_000
/** Clients choose method and version strings: cap what reaches a span. */
const MAX_ATTRIBUTE_LENGTH = 64
const LEASE_PATTERN = /^([a-z0-9-]+):(.+)$/

// The bot cannot see the Mac: it polls setup-status, which answers here until a Mac
// connects and then from the daemon, with the same `ready` and `next` fields.
const WAIT_HINT = [
  'To wait, call `setup-status` every 10 seconds, for up to 15 minutes. It returns `ready` and `next`, the step the user must do now; tell the user `next` each time it changes. When ready is true, call `list` and acquire the iPhone.',
  'If you cannot wait within this reply, ask the user to tell you when the Ghosthand window says the iPhone is ready.',
].join(' ')

/** The cloud line of a text for an account without a cloud iPhone. Null while they are not on sale. */
function cloudOption(sales: CloudSales): string | null {
  if (sales === 'closed') return null
  const what = 'A cloud iPhone: real iOS in the cloud, no Mac needed.'
  return sales === 'open' ? `${what} Billed per iPhone. Rent it on ${DASHBOARD_URL}.` : `${what} It has a waitlist: ${WAITLIST_URL}.`
}

/** What the bot must tell the user when no Mac of the account is online. */
export function noMacMessage({ offline, now, sales }: { offline: OfflineMac[]; now: number; sales: CloudSales }): string {
  if (!offline.length) {
    const cloud = cloudOption(sales)
    const steps = [
      `${cloud ? 'For the first two' : 'For both'}, send the user the link ${DOWNLOAD_URL} and ask them to open it on their Mac, not on the phone.`,
      'The installer opens Ghosthand. In its window the user signs in with Google, with the same account they connected to this AI app, then chooses their own iPhone or a virtual one. The window shows each step.',
      'For a virtual iPhone, wait with `list` every 30 seconds instead of `setup-status`: it shows the progress, then the iPhone as (virtual).',
      'Do not ask the user to run commands in a terminal, and do not try to do the setup for them.',
      WAIT_HINT,
    ].join(' ')
    return [
      'This ghosthand account has no iPhone yet. There is more than one way to get one. Explain every way below to the user first and ask which one they want:',
      '- Their own iPhone on USB: a Mac, a USB cable and Bluetooth, no app on the phone. Free for one iPhone.',
      '- A virtual iPhone on their Mac: iOS that runs on the Mac, no phone and no cable. Needs Apple silicon M3 or later and macOS 15.2 or later. A paid add-on that starts with a free trial.',
      ...(cloud ? [`- ${cloud}`] : []),
      steps,
    ].join('\n')
  }
  return [
    `This ghosthand account has ${offline.length === 1 ? 'a Mac' : 'Macs'} but none is online: ${describeOffline({ offline, now })}.`,
    'Ghosthand needs that Mac awake, on the internet, with the iPhone plugged in. Ask the user to wake the Mac (or turn it on and log in) and open the Ghosthand app from Applications; it starts the background service and reconnects in a few seconds.',
    `To use a different Mac, they install Ghosthand on it from ${DOWNLOAD_URL} and sign in with the same Google account.`,
    WAIT_HINT,
  ].join(' ')
}

/** `setup-status` with no Mac online: not an error, so a bot keeps polling it. Same fields as the daemon's. */
export function noMacSetupStatus({ offline, now, sales }: { offline: OfflineMac[]; now: number; sales: CloudSales }): object {
  const next = offline.length
    ? `Wake ${offline.map((mac) => `${mac.name} (last seen ${ago(now - mac.lastSeenAt)})`).join(' or ')} and open the Ghosthand app from Applications. To use another Mac, install Ghosthand on it from ${DOWNLOAD_URL}.`
    : [
        `On your Mac, open ${DOWNLOAD_URL}, install Ghosthand and sign in with Google, with the same account you use in this AI app.`,
        'Then choose in its window: your own iPhone over USB, or a virtual iPhone that runs on the Mac (M3 or later).',
        ...(sales === 'closed' ? [] : [`No Mac? ${cloudOption(sales)}`]),
      ].join(' ')
  return { ready: false, next, macs: offline.map((mac) => ({ slug: mac.slug, name: mac.name, online: false })) }
}

function describeOffline({ offline, now }: { offline: OfflineMac[]; now: number }): string {
  return offline.map((mac) => `${mac.name} (${mac.slug}, last seen ${ago(now - mac.lastSeenAt)})`).join(', ')
}

export function parseJsonRpc(text: string): { ok: true; message: JsonRpcMessage } | { ok: false; status: number; body: object } {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return { ok: false, status: 400, body: rpcError(null, -32700, 'Parse error: the body is not JSON') }
  }
  if (Array.isArray(value)) return { ok: false, status: 400, body: rpcError(null, -32600, 'Batches are not supported: send one JSON-RPC message per request') }
  if (!value || typeof value !== 'object') return { ok: false, status: 400, body: rpcError(null, -32600, 'Invalid request: expected a JSON-RPC object') }
  const message = value as JsonRpcMessage
  if (message.jsonrpc !== '2.0') {
    const id = typeof message.id === 'string' || typeof message.id === 'number' ? message.id : null
    return { ok: false, status: 400, body: rpcError(id, -32600, 'Invalid request: send one JSON-RPC 2.0 request object (no batches)') }
  }
  return { ok: true, message }
}

/** What a bot reads when the org has cloud iPhones and no Mac online: no setup is needed. */
export const CLOUD_READY_MESSAGE = [
  `This ghosthand account has cloud iPhones: real iOS in the cloud, under the Mac "${CLOUD_SLUG}".`,
  `They need no setup and no Mac: call \`list\`, then \`acquire\` (pass mac "${CLOUD_SLUG}" when other Macs are online). A stopped cloud iPhone starts on acquire, which can take a minute.`,
].join(' ')

export function routeMcpCall({ message, online, offline, cloud, sales, now, site }: {
  message: JsonRpcMessage
  /** Website origin (https://ghosthand.dev): the serverInfo logo and websiteUrl. */
  site: string
  online: OnlineMac[]
  /** Signed-in Macs that are not connected, for the onboarding text. */
  offline: OfflineMac[]
  /** The org has cloud iPhones. */
  cloud: boolean
  sales: CloudSales
  now: number
}): McpRoute {
  const newest = online[0]
  const isRequest = typeof message.method === 'string' && message.id !== undefined && message.id !== null
  // Notifications and client responses: any Mac may take them; nothing to answer.
  if (!isRequest) return newest ? { kind: 'forward', slug: newest.slug } : { kind: 'reply', status: 202, body: null }
  const id = message.id ?? null
  const params = message.params ?? {}
  const meta = params._meta as Record<string, unknown> | undefined
  const modernVersion = meta?.[MODERN_VERSION_KEY]
  const modern = modernVersion !== undefined
  const info = serverInfo(site)
  // Same checks as the daemon (MCPServer.handle), so a hub answer equals a Mac's.
  if (modern && !MODERN_VERSIONS.includes(String(modernVersion))) {
    const error = { code: -32022, message: 'Unsupported protocol version', data: { supported: [...MODERN_VERSIONS, ...LEGACY_VERSIONS], requested: modernVersion } }
    return { kind: 'reply', status: 200, body: { jsonrpc: '2.0', id, error } }
  }
  const capabilities = meta?.['io.modelcontextprotocol/clientCapabilities']
  if (modern && (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities))) {
    return { kind: 'reply', status: 200, body: rpcError(id, -32602, 'Invalid params: _meta needs io.modelcontextprotocol/clientCapabilities') }
  }
  // Tool errors are results, not JSON-RPC errors: only results reach the model.
  const toolError = (text: string, isOffline = false): McpRoute => ({
    kind: 'reply',
    status: 200,
    body: result({ id, modern, info, value: { content: [{ type: 'text', text }], isError: true } }),
    offline: isOffline,
  })

  if (message.method === 'tools/call') {
    const target = toolCallTarget(message)
    // Every place a call can go, Macs first, newest connection first.
    const reachable = cloud ? [...online, CLOUD_MAC] : online
    const to = (slug: string): McpRoute => (slug === CLOUD_SLUG && cloud ? { kind: 'cloud' } : { kind: 'forward', slug })
    const noMac = (): McpRoute => {
      if (params.name !== 'setup-status') return toolError(noMacMessage({ offline, now, sales }), true)
      const value = { content: [{ type: 'text', text: JSON.stringify(noMacSetupStatus({ offline, now, sales })) }], isError: false }
      return { kind: 'reply', status: 200, body: result({ id, modern, info, value }), offline: true }
    }
    if (target !== undefined) {
      if (reachable.some((mac) => mac.slug === target)) return to(target)
      if (!reachable.length) return noMac()
      const known = offline.find((mac) => mac.slug === target)
      if (!known) return toolError(`This account has no Mac "${target}". Online: ${describe(reachable)}. Call \`list\` for the Macs and their iPhones.`)
      return toolError([
        `${known.name} (${target}) is offline. Online: ${describe(reachable)}.`,
        `Ask the user to wake ${known.name} and open the Ghosthand app, then try again; or call \`list\` and acquire an iPhone on an online Mac (a lease works only on the Mac that gave it).`,
      ].join(' '), true)
    }
    if (params.name === 'list' && reachable.length > 1) return { kind: 'fanout', slugs: reachable.map((mac) => mac.slug) }
    if (reachable.length === 1) return to(reachable[0]!.slug)
    if (reachable.length === 0) return noMac()
    return toolError(`Several Macs are online: pass mac (one of: ${describe(reachable)})`)
  }

  if (newest) return { kind: 'forward', slug: newest.slug }
  const ok = (value: object): McpRoute => ({ kind: 'reply', status: 200, body: result({ id, modern, info, value }), offline: !cloud })
  const instructions = `${cloud ? CLOUD_READY_MESSAGE : noMacMessage({ offline, now, sales })}\n\n${manual.instructions}`
  // Each era has its own methods, like the daemon: 2026-07-28 removed initialize and ping.
  switch (`${modern ? 'modern' : 'legacy'} ${message.method}`) {
    case 'legacy ping':
      return { kind: 'reply', status: 200, body: { jsonrpc: '2.0', id, result: {} } }
    case 'legacy initialize': {
      const asked = String(params.protocolVersion ?? '')
      return ok({
        protocolVersion: LEGACY_VERSIONS.includes(asked) ? asked : LEGACY_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: info,
        instructions,
      })
    }
    case 'modern server/discover':
      return ok({ supportedVersions: MODERN_VERSIONS, capabilities: { tools: {} }, instructions })
    case 'legacy tools/list':
    case 'modern tools/list':
      return ok(modern ? { tools: manual.tools, ttlMs: TOOLS_TTL_MS, cacheScope: 'private' } : { tools: manual.tools })
    default:
      return { kind: 'reply', status: 200, body: rpcError(id, -32601, `Method not found: ${message.method}`) }
  }
}

/** Request span attributes for Strada (OTel MCP names). The protocol version is what the
 *  client sent: `_meta` on every modern request, `params.protocolVersion` on legacy
 *  `initialize` (asked for, not the negotiated one). Other legacy requests carry none: `unspecified`. */
export function mcpSpanAttributes(message: JsonRpcMessage): Record<string, string> {
  const modern = (message.params?._meta as Record<string, unknown> | undefined)?.[MODERN_VERSION_KEY]
  const version = modern !== undefined ? modern : message.method === 'initialize' ? message.params?.protocolVersion : undefined
  return {
    'mcp.method.name': typeof message.method === 'string' ? message.method.slice(0, MAX_ATTRIBUTE_LENGTH) : 'none',
    // A client's response to a server request has no method, so no era.
    'mcp.protocol.era': modern !== undefined ? 'modern' : typeof message.method === 'string' ? 'legacy' : 'unspecified',
    'mcp.protocol.version': typeof version === 'string' ? version.slice(0, MAX_ATTRIBUTE_LENGTH) : 'unspecified',
  }
}

/** The Mac a tool call names: its lease prefix (`studio:42`), else its `mac` argument. The
 *  Worker answers calls naming `cloud` itself, without waking the hub. */
export function toolCallTarget(message: JsonRpcMessage): string | undefined {
  if (message.method !== 'tools/call') return undefined
  const args = (message.params?.arguments ?? {}) as Record<string, unknown>
  const leaseSlug = typeof args.lease === 'string' ? args.lease.match(LEASE_PATTERN)?.[1] : undefined
  return leaseSlug ?? (typeof args.mac === 'string' ? args.mac : undefined)
}

/** Same as MCPServer.serverInfo in the daemon. `icons` (MCP 2025-11-25) is the logo MCP clients show for the connector. */
function serverInfo(site: string) {
  return {
    name: 'ghosthand',
    title: 'Ghosthand',
    version: manual.version,
    websiteUrl: new URL(site).origin,
    icons: [{ src: new URL('/favicon.png', site).href, mimeType: 'image/png', sizes: ['512x512'] }],
  }
}

/** The JSON-RPC answer to a tool call answered in the Worker (cloud iPhones), shaped like a Mac's. */
export function toolCallResult({ message, site, value }: { message: JsonRpcMessage; site: string; value: object }): object {
  const meta = message.params?._meta as Record<string, unknown> | undefined
  return result({ id: message.id ?? null, modern: meta?.[MODERN_VERSION_KEY] !== undefined, info: serverInfo(site), value })
}

/** A JSON-RPC result; requests with the modern `_meta` version get its extra fields, like the daemon's. */
function result({ id, modern, info, value }: { id: JsonRpcId; modern: boolean; info: object; value: object }): object {
  if (!modern) return { jsonrpc: '2.0', id, result: value }
  return { jsonrpc: '2.0', id, result: { resultType: 'complete', ...value, _meta: { 'io.modelcontextprotocol/serverInfo': info } } }
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

function ago(ms: number): string {
  if (ms < 2 * MINUTE_MS) return 'just now'
  if (ms < 2 * HOUR_MS) return `${Math.round(ms / MINUTE_MS)} minutes ago`
  if (ms < 2 * DAY_MS) return `${Math.round(ms / HOUR_MS)} hours ago`
  return `${Math.round(ms / DAY_MS)} days ago`
}

/** The JSON-RPC message of an SSE body: the last `data:` event. */
export function parseSseMessage(text: string): unknown {
  let last: string | null = null
  let data: string[] = []
  for (const line of text.split(/\r?\n/)) {
    if (line === '') {
      if (data.length) last = data.join('\n')
      data = []
    } else if (line.startsWith('data:')) {
      data.push(line.slice(5).replace(/^ /, ''))
    }
  }
  if (data.length) last = data.join('\n')
  if (last === null) throw new Error('no data event in the stream')
  return JSON.parse(last)
}

export type MacReply = { slug: string; message?: unknown; error?: string }

type ToolResult = { content?: unknown[]; isError?: boolean; [key: string]: unknown }

/** One `list` answer for every Mac: content blocks in Mac order, failures as text blocks. */
export function mergeListReplies(id: JsonRpcId, replies: MacReply[]): object {
  let first: ToolResult | null = null
  const content: unknown[] = []
  let failed = 0
  for (const { slug, message, error } of replies) {
    const rpc = message as { result?: ToolResult; error?: { message?: string } } | undefined
    const result = rpc?.result
    if (error || !result || rpc?.error || result.isError) {
      failed++
      const reason = error ?? rpc?.error?.message ?? textOf(result) ?? 'no result'
      content.push({ type: 'text', text: `mac ${slug}: error ${reason}` })
      continue
    }
    first ??= result
    content.push(...(result.content ?? []))
  }
  const result: ToolResult = { ...first, content }
  if (failed === replies.length) result.isError = true
  else delete result.isError
  return { jsonrpc: '2.0', id, result }
}

/** Lowercase ASCII slug of a Mac name, unique among `taken`: "Tommy's MacBook Pro" → "tommys-macbook-pro". */
export function macSlug(name: string, taken: Iterable<string>): string {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'mac'
  const used = new Set(taken)
  if (!used.has(base)) return base
  for (let n = 2; ; n++) if (!used.has(`${base}-${n}`)) return `${base}-${n}`
}

export function rpcError(id: JsonRpcId, code: number, message: string): object {
  return { jsonrpc: '2.0', id, error: { code, message } }
}

function describe(online: OnlineMac[]): string {
  return online.length ? online.map((mac) => `${mac.slug} (${mac.name})`).join(', ') : 'none'
}

function textOf(result: ToolResult | undefined): string | undefined {
  const text = result?.content
    ?.flatMap((block) => (block && typeof block === 'object' && (block as { type?: string }).type === 'text' ? [(block as { text: string }).text] : []))
    .join(' ')
  return text || undefined
}
