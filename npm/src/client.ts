// How the CLI reaches the daemon API (website/openapi.yaml, typed by the Hey API SDK in
// src/generated/daemon). The commands are the same everywhere; only the base URL changes.
//
//   macOS, Ghosthand.app ──unix socket ~/.ghosthand/daemon.sock──> local daemon
//                          (it forwards studio:42 to its Mac and cloud:3 to ghosthand.dev)
//   Linux, Windows, GHOSTHAND_REMOTE=1 ──https://ghosthand.dev/macs/<mac>/v1/... (Bearer token)──>
//                          cloud iPhones (Worker) | the account's Macs (tunnel)
//
// The daemon's lifecycle (install the app, start, restart an older build) stays in Swift:
// ensureDaemon() runs `Ghosthand.app/Contents/MacOS/ghosthand daemon ensure` only when needed.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { UserError } from 'goke'
import { createClient, type Client } from './generated/daemon/client/index.ts'
import * as api from './generated/daemon/sdk.gen.ts'

const require = createRequire(import.meta.url)
export const version = (require('../package.json') as { version: string }).version

export const DEFAULT_SERVER = 'https://ghosthand.dev'
export const MCP_URL = 'https://ghosthand.dev/mcp'
export const MCP_DOCS_URL = 'https://ghosthand.dev/docs/mcp/overview'
export const EVENT_STREAM = 'text/event-stream'
const SOCKET = path.join(os.homedir(), '.ghosthand', 'daemon.sock')
const ACCOUNTS_FILE = path.join(os.homedir(), '.ghosthand', 'cli-accounts.json')
const DAEMON_INFO_TIMEOUT_MS = 10_000
const HTTP_UNAUTHORIZED = 401
/** The daemon prints an update notice when this CLI is older than the latest release. */
const LATEST_VERSION_HEADER = 'ghosthand-latest-version'


export function stderrLog(text: string) {
  process.stderr.write(`\u001B[2m[ghosthand]\u001B[0m ${text}\n`)
}

// ── where the CLI runs ──

/** macOS with Ghosthand.app uses its local daemon; everything else goes through the server. */
export function isLocal(): boolean {
  return process.platform === 'darwin' && process.env.GHOSTHAND_REMOTE !== '1'
}

export function server(): string {
  return (process.env.GHOSTHAND_SERVER || DEFAULT_SERVER).replace(/\/+$/, '')
}

/** Ghosthand.app: GHOSTHAND_APP (a dev build), else the one in this npm package. */
export function appPath(): string {
  return process.env.GHOSTHAND_APP || fileURLToPath(new URL('./Ghosthand.app', import.meta.url))
}

/** Runs the app's executable with these arguments in this terminal; resolves with its exit code. */
export function runApp(args: string[]): Promise<number> {
  const binary = path.join(appPath(), 'Contents', 'MacOS', 'ghosthand')
  if (!fs.existsSync(binary)) {
    return Promise.reject(new UserError(`Ghosthand.app is missing at ${appPath()}. Install ghosthand again: npx ghosthand@latest`))
  }
  const child = spawn(binary, args, { stdio: 'inherit' })
  // Ctrl-C reaches the child through the terminal's process group; it decides when to exit.
  const ignore = () => {}
  process.on('SIGINT', ignore)
  return new Promise((resolve, reject) => {
    child.on('error', (error) => reject(new UserError(`cannot run ${binary}: ${error.message}`)))
    child.on('exit', (code, signal) => {
      process.off('SIGINT', ignore)
      resolve(code ?? (signal ? 1 : 0))
    })
  })
}

/** For commands that manage this Mac (setup, dashboard, daemon): only with a local app. */
export function requireMac(command: string): void {
  if (isLocal()) return
  if (command === 'setup' || command === 'setup status') {
    throw new UserError('setup connects an iPhone over USB to a Mac and runs only there. On this computer: `ghosthand account login` signs in, then `ghosthand list` shows the iPhones of the account. No iPhone yet? `ghosthand --help` has the ways to get one: explain them to the user first')
  }
  throw new UserError(`\`ghosthand ${command}\` manages a Mac with Ghosthand.app and runs only there. From this computer, use the commands that take a lease, or the remote MCP ${MCP_URL} (${MCP_DOCS_URL})`)
}

// ── local daemon (macOS) ──

/** fetch over the daemon's unix socket, with streamed request and response bodies. */
function unixFetch(input: Request | string | URL, init?: RequestInit): Promise<Response> {
  const request = input instanceof Request ? input : new Request(input, init)
  const url = new URL(request.url)
  return new Promise((resolve, reject) => {
    const outgoing = http.request({
      socketPath: SOCKET, method: request.method, path: url.pathname + url.search,
      headers: Object.fromEntries(request.headers), signal: request.signal,
    }, (incoming) => {
      const headers = new Headers()
      for (const [key, value] of Object.entries(incoming.headers)) {
        if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(', ') : value)
      }
      const empty = incoming.statusCode === 204 || request.method === 'HEAD'
      const body = empty ? null : (Readable.toWeb(incoming) as ReadableStream<Uint8Array>)
      resolve(new Response(body, { status: incoming.statusCode, statusText: incoming.statusMessage, headers }))
    })
    outgoing.on('error', reject)
    if (!request.body) return outgoing.end()
    Readable.fromWeb(request.body as import('node:stream/web').ReadableStream).pipe(outgoing)
  })
}

let printedNotice = false

/** Prints the daemon's update notice once per run (it compares our User-Agent version). */
function updateNotice(response: Response): Response {
  const latest = response.headers.get(LATEST_VERSION_HEADER)
  if (latest && !printedNotice) {
    printedNotice = true
    const update = process.argv[1]?.includes('/_npx/') ? '`npx ghosthand@latest`' : '`npm install -g ghosthand@latest`'
    stderrLog(`ghosthand ${latest} is out, this CLI is ${version}. Update with ${update}`)
  }
  return response
}

function newLocalClient(): Client {
  const client = createClient({ baseUrl: 'http://localhost', fetch: unixFetch, headers: { 'user-agent': `ghosthand-cli/${version}` } })
  client.interceptors.response.use(updateNotice)
  return client
}

/** `1.2.3+20261201120000` → comparable parts. */
function parseBuild(id: string): number[] {
  const [semver = '', build = ''] = id.split('+')
  return [...semver.split('.').map(Number), Number(build) || 0]
}

function buildIsNewer({ build, than }: { build: string; than: string }): boolean {
  const a = parseBuild(build)
  const b = parseBuild(than)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff) return diff > 0
  }
  return false
}

/** GhosthandSourceBuildID of the app this CLI would install, from its Info.plist. */
function bundledBuildId(): string | undefined {
  const plist = path.join(appPath(), 'Contents', 'Info.plist')
  if (!fs.existsSync(plist)) return undefined
  return /<key>GhosthandSourceBuildID<\/key>\s*<string>([^<]+)<\/string>/.exec(fs.readFileSync(plist, 'utf8'))?.[1]
}

/** The running daemon's build, or undefined when it is not running or does not answer. */
async function runningBuild(client: Client): Promise<string | undefined> {
  if (!fs.existsSync(SOCKET)) return undefined
  const result = await api.getDaemon({ client, signal: AbortSignal.timeout(DAEMON_INFO_TIMEOUT_MS) })
  return result.data?.buildId
}

/** Starts the daemon, or moves it to a newer bundled build, through the Swift app. */
async function ensureDaemon(client: Client): Promise<void> {
  const running = await runningBuild(client)
  const bundled = bundledBuildId()
  if (running && !(bundled && buildIsNewer({ build: bundled, than: running }))) return
  const code = await runApp(['daemon', 'ensure'])
  if (code !== 0) throw new UserError('the ghosthand daemon could not start. See `ghosthand daemon status` and ~/.ghosthand/daemon.log')
}

let local: Promise<Client> | undefined

/** The local daemon's client, started or updated first (once per run). */
export function localClient(): Promise<Client> {
  local ??= (async () => {
    const client = newLocalClient()
    await ensureDaemon(client)
    return client
  })()
  return local
}

// ── remote (ghosthand.dev) ──

type SavedAccount = { token: string; email: string }

function readAccounts(): Record<string, SavedAccount> {
  if (!fs.existsSync(ACCOUNTS_FILE)) return {}
  return JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8')) as Record<string, SavedAccount>
}

export function savedAccount(): SavedAccount | undefined {
  return readAccounts()[server()]
}

/** Saves (or with undefined, forgets) the sign-in for the current server; only the user can read it. */
export function saveAccount(account: SavedAccount | undefined): void {
  const accounts = readAccounts()
  if (account) accounts[server()] = account
  else delete accounts[server()]
  fs.mkdirSync(path.dirname(ACCOUNTS_FILE), { recursive: true })
  fs.writeFileSync(ACCOUNTS_FILE, JSON.stringify(accounts, null, 2) + '\n', { mode: 0o600 })
}

/** GHOSTHAND_TOKEN (an API token or a session) wins over the saved sign-in. */
function token(): string {
  const fromEnv = process.env.GHOSTHAND_TOKEN
  if (fromEnv) return fromEnv
  const account = savedAccount()
  if (account) return account.token
  throw new UserError(`signed out of ${server()}. Run \`ghosthand account login\` once on this computer (a person approves it in a browser), or set GHOSTHAND_TOKEN`)
}

/** The dashboard lists signed-in sessions by the name in parentheses. */
export function remoteUserAgent(): string {
  const names: Partial<Record<NodeJS.Platform, string>> = { linux: 'Linux', win32: 'Windows', darwin: 'macOS' }
  const system = names[process.platform] ?? process.platform
  return `ghosthand/${version} (${os.hostname()}, ${system})`
}

export function authHeaders(): Record<string, string> {
  return { authorization: `Bearer ${token()}`, 'user-agent': remoteUserAgent() }
}

/** The daemon API of one Mac of the account (`cloud` for cloud iPhones), through the server. */
export function remoteClient(mac: string): Client {
  return createClient({ baseUrl: `${server()}/macs/${mac}`, headers: authHeaders() })
}

/** A request to the server's own routes (/macs, /api/cli/...), not the daemon API. */
export async function serverFetch({ path: route, method = 'GET', body, auth = true }: {
  path: string; method?: string; body?: object | Blob; auth?: boolean
}): Promise<Response> {
  const headers: Record<string, string> = auth ? authHeaders() : { 'user-agent': remoteUserAgent() }
  if (body !== undefined) headers['content-type'] = body instanceof Blob ? body.type || 'application/octet-stream' : 'application/json'
  const payload = body === undefined || body instanceof Blob ? body : JSON.stringify(body)
  const response = await fetch(new URL(route, server()), { method, headers, body: payload }).catch((cause: Error) => {
    throw new UserError(`cannot reach ${server()}: ${cause.cause instanceof Error ? cause.cause.message : cause.message}`)
  })
  if (!response.ok) throw problem({ status: response.status, body: await response.text() })
  return response
}

// ── leases ──

/** `-l` or GHOSTHAND_LEASE (cli.ts copies `-l` there), as acquire printed it. */
export function leaseId(): string {
  const lease = process.env.GHOSTHAND_LEASE
  if (lease) return lease
  throw new UserError('this command needs a lease (-l <id>), so two agents never use the same iPhone at once. Run `ghosthand acquire --reason "<your task>"`, which prints an id like studio:42, then pass -l <id> to this and every other command. Pass it explicitly: tool-call environments may not keep exported variables')
}

/** The lease and the client that reaches its iPhone: the local daemon, or its Mac through the server. */
export async function leaseClient(): Promise<{ client: Client; lease: string }> {
  const lease = leaseId()
  if (isLocal()) return { client: await localClient(), lease }
  const mac = /^([a-z0-9-]+):\d+$/.exec(lease)?.[1]
  if (!mac) throw new UserError(`lease ${lease} has no Mac: pass it exactly as acquire printed it, e.g. studio:42`)
  return { client: remoteClient(mac), lease }
}

// ── responses ──

/** One error from a problem+json body (daemon, cloud, hub) or a plain `{ message }` (/api/cli). */
function problem({ status, body }: { status?: number; body: unknown }): UserError {
  let value = body
  if (typeof body === 'string') {
    try {
      value = JSON.parse(body)
    } catch {
      value = body
    }
  }
  const fields = (typeof value === 'object' && value ? value : {}) as { detail?: string; message?: string; title?: string; code?: string; error?: string }
  // A body that is not JSON (a proxy's HTML error page) says nothing useful: show the status.
  const text = typeof value === 'string' && !value.trimStart().startsWith('<') ? value.slice(0, 500) : `HTTP ${status ?? 'error'}`
  const message = fields.detail ?? fields.message ?? fields.title ?? fields.error ?? fields.code ?? text
  if (status !== HTTP_UNAUTHORIZED || isLocal()) return new UserError(message)
  return new UserError(`${message} (${process.env.GHOSTHAND_TOKEN ? 'GHOSTHAND_TOKEN was refused' : 'signed out: run `ghosthand account login`'})`)
}

type Fields = { data?: unknown; error?: unknown; response?: Response }

/** The data and response of an SDK call, or its error thrown as a UserError. */
export async function okResponse<R extends Fields>(call: Promise<R>): Promise<{ data: Exclude<R['data'], undefined>; response: Response }> {
  const result = await call
  if (result.error !== undefined || !result.response) {
    if (result.error instanceof Error) {
      const cause = result.error.cause instanceof Error ? result.error.cause.message : result.error.message
      throw new UserError(isLocal() ? `cannot reach the ghosthand daemon: ${cause}` : `cannot reach ${server()}: ${cause}`)
    }
    throw problem({ status: result.response?.status, body: result.error })
  }
  return { data: result.data as Exclude<R['data'], undefined>, response: result.response }
}

export async function ok<R extends Fields>(call: Promise<R>): Promise<Exclude<R['data'], undefined>> {
  return (await okResponse(call)).data
}

/** Server-sent events: `event:` and `data:` lines; comments (`: ping`) are skipped. */
export async function* readEvents(response: Response): AsyncGenerator<{ event: string; data: string }> {
  if (!response.body) return
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true }).replace(/\r\n/g, '\n')
    let end = buffer.indexOf('\n\n')
    while (end >= 0) {
      const block = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      end = buffer.indexOf('\n\n')
      let event = 'message'
      const data: string[] = []
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice('event:'.length).trim()
        if (line.startsWith('data:')) data.push(line.slice('data:'.length).replace(/^ /, ''))
      }
      if (data.length) yield { event, data: data.join('\n') }
    }
  }
}

/** The result of a route asked for `text/event-stream`: `log` events go to stderr as they come. */
export async function streamResult<T>(response: Response): Promise<T> {
  if (!response.headers.get('content-type')?.includes(EVENT_STREAM)) return (await response.json()) as T
  for await (const { event, data } of readEvents(response)) {
    if (event === 'log') stderrLog((JSON.parse(data) as { message: string }).message)
    if (event === 'result') return JSON.parse(data) as T
    if (event === 'error') throw problem({ body: data })
  }
  throw new UserError('the event stream ended without a result; check the iPhone with `screentext`')
}

/** Options of an SDK call that streams logs (input routes, acquire, task). */
export const streamed = { headers: { accept: EVENT_STREAM }, parseAs: 'stream' } as const
