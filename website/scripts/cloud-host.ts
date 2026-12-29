// Manages the Macs that run cloud iPhones, through the admin routes (src/cloud/admin.ts).
//
//   source <(ghosthand tunnel url --new-token)   # GHOSTHAND_URL, GHOSTHAND_TOKEN (your API key)
//   bun scripts/cloud-host.ts list
//   bun scripts/cloud-host.ts add mint --address 10.77.0.1:7400 [--draining]   # slots come from the host (0-8 by disk)
//   bun scripts/cloud-host.ts drain mint      # no new phones pinned there; its own phones still start
//   bun scripts/cloud-host.ts enable mint
//   bun scripts/cloud-host.ts remove mint     # refused while any phone is pinned to it
//   bun scripts/cloud-host.ts phones          # every phone's state, host and first run
//   bun scripts/cloud-host.ts exit cph_A mint-uk  # use default to reset
//   bun scripts/cloud-host.ts restart mint cph_A cph_B   # boot these running phones on the host's
//                                             # installed release; leases are kept (needs ~1 min)
//
// GHOSTHAND_TOKEN is the operator's normal API key; the route checks the user is in CLOUD_ADMINS.
// The origin of GHOSTHAND_URL picks the site (default https://ghosthand.dev; the preview fleet
// is https://preview.ghosthand.dev). Each site manages only the hosts of its own environment.
import { parseArgs } from 'node:util'

const REQUEST_TIMEOUT_MS = 30_000
/** A restart waits for every phone to stop and boot again. */
const RESTART_TIMEOUT_MS = 6 * 60_000
const USAGE = 'usage: bun scripts/cloud-host.ts list | add <slug> --address <ip:port> [--draining] | drain <slug> | enable <slug> | remove <slug> | phones | exit <phone> <exit-id|default> | rollback-exit <slug> <exit-id> | restart <slug> <phone>...'

type HostStatus = 'active' | 'draining'
type HostView = { slug: string; address: string; slots: number; status: HostStatus; online: boolean; lastSeenAt: number | null; running: number; stopped: number }

const { values, positionals } = parseArgs({
  options: { address: { type: 'string' }, draining: { type: 'boolean' } },
  allowPositionals: true,
})
const [command, target] = positionals
// The tunnel URL is https://ghosthand.dev/macs/<mac>: only its origin matters here.
const site = new URL(process.env.GHOSTHAND_URL ?? 'https://ghosthand.dev').origin
const token = process.env.GHOSTHAND_TOKEN
if (!token || !command) {
  console.error(token ? USAGE : 'GHOSTHAND_TOKEN is missing: run `source <(ghosthand tunnel url --new-token)` first')
  process.exit(1)
}

async function call<T>(method: string, path: string, body?: object, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
  console.log(`${method} ${site}/api/cloud-admin${path}`)
  const response = await fetch(`${site}/api/cloud-admin${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await response.text()
  if (!response.ok) {
    console.error(`failed: ${response.status} ${text}`)
    process.exit(1)
  }
  return JSON.parse(text) as T
}

function printHosts(hosts: HostView[]): void {
  if (!hosts.length) return console.log('no hosts')
  for (const h of hosts) {
    const seen = h.lastSeenAt ? new Date(h.lastSeenAt).toISOString() : 'never'
    console.log(`${h.slug}  ${h.address}  ${h.running}/${h.slots} running, ${h.stopped} stopped  ${h.online ? 'online' : 'offline'}${h.status === 'draining' ? '  [draining]' : ''}  last seen ${seen}`)
  }
}

async function setStatus(slug: string, status: HostStatus): Promise<void> {
  const { hosts } = await call<{ hosts: HostView[] }>('GET', '/hosts')
  const host = hosts.find((h) => h.slug === slug)
  if (!host) {
    console.error(`no host ${slug}; hosts: ${hosts.map((h) => h.slug).join(', ') || 'none'}`)
    process.exit(1)
  }
  printHosts((await call<{ hosts: HostView[] }>('PUT', `/hosts/${slug}`, { address: host.address, status })).hosts)
}

switch (command) {
  case 'list':
    printHosts((await call<{ hosts: HostView[] }>('GET', '/hosts')).hosts)
    break
  case 'add': {
    if (!target || !values.address) {
      console.error(USAGE)
      process.exit(1)
    }
    const existing = (await call<{ hosts: HostView[] }>('GET', '/hosts')).hosts.find((h) => h.slug === target)
    const status: HostStatus = values.draining ? 'draining' : existing?.status ?? 'active'
    printHosts((await call<{ hosts: HostView[] }>('PUT', `/hosts/${target}`, { address: values.address, status })).hosts)
    break
  }
  case 'drain':
  case 'enable':
    if (!target) {
      console.error(USAGE)
      process.exit(1)
    }
    await setStatus(target, command === 'enable' ? 'active' : 'draining')
    break
  case 'remove':
    if (!target) {
      console.error(USAGE)
      process.exit(1)
    }
    await call('DELETE', `/hosts/${target}`)
    console.log(`removed ${target}`)
    break
  case 'phones':
    console.log(JSON.stringify(await call('GET', '/phones'), null, 2))
    break
  case 'exit': {
    const id = positionals[2]
    if (positionals.length !== 3 || !/^cph_[0-9A-Za-z_]+$/.test(target) || !id) {
      console.error(USAGE)
      process.exit(1)
    }
    await call('PUT', `/phones/${target}/exit`, { exitId: id === 'default' ? null : id })
    console.log(`${target}: ${id} on next boot`)
    break
  }
  case 'rollback-exit': {
    const id = positionals[2]
    if (positionals.length !== 3 || ![target, id].every(value => /^[a-z0-9-]{1,40}$/.test(value))) {
      console.error(USAGE)
      process.exit(1)
    }
    await call('POST', `/hosts/${target}/rollback-exit/${id}`)
    console.log(`${target}: removed ${id}. No host or provider changes.`)
    break
  }
  case 'restart': {
    const phones = positionals.slice(2)
    if (!target || !phones.length) {
      console.error(USAGE)
      process.exit(1)
    }
    const result = await call<{ phones: { phoneId: string; state: string }[] }>('POST', `/hosts/${target}/restart`, { phones }, RESTART_TIMEOUT_MS)
    for (const p of result.phones) console.log(`${p.phoneId}  ${p.state}`)
    const skipped = phones.filter((id) => !result.phones.some((p) => p.phoneId === id))
    if (skipped.length) console.log(`not running on ${target}, left alone: ${skipped.join(', ')}`)
    break
  }
  default:
    console.error(USAGE)
    process.exit(1)
}
