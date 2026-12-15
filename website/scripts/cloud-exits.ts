import { text } from 'node:stream/consumers'
import { parseArgs } from 'node:util'
import { mullvadInventory, mullvadRelays } from '@ghosthand/cloud'
import pg from 'pg'
import dedent from 'string-dedent'

const TIMEOUT_MS = 15_000
const FIRST_UNIT = 77
const LAST_UNIT = 255
const DEFAULT_SERVER = 'us-nyc-wg-001'
const USAGE = dedent`
  bun scripts/cloud-exits.ts relays [prefix]
  bun scripts/cloud-exits.ts --environment production|preview <command>
    import                     Pipe one Mullvad number per line. Labels are automatic.
    list                       Show exits and live account capacity.
    declare <host> <exit-id> [--server ${DEFAULT_SERVER}] [--account fleet-01] [--default]
    retire <exit-id>           Remove a non-default declaration. Never revoke a provider device.
  Database commands require DATABASE_URL. Existing exits keep their account, unit and omitted settings.
  On the first exit, use --account to adopt unit 77 even when that account is full.
`

type Account = { id: string; label: string; provider_account_id: string; declared: number }
type Exit = { id: string; host_slug: string; account_id: string; server: string; unit: number; is_default: boolean }
type Context = { db: pg.Client; environment: string }

async function accounts({ db, environment }: Context) {
  const { rows } = await db.query<Account>(dedent`
    select a.id, a.label, a.provider_account_id, count(e.id)::int as declared
    from cloud_proxy_account a left join cloud_exit e on e.account_id = a.id
    where a.environment = $1 and a.provider = 'mullvad'
    group by a.id order by a.label
  `, [environment])
  return rows
}

async function importAccounts({ db, environment }: Context) {
  if (process.stdin.isTTY) return new Error('Pipe account numbers through stdin.')
  const lines = (await text(process.stdin)).split(/\r?\n/).filter(line => line.trim())
  if (!lines.length || lines.some(line => !/^\d{16}$/.test(line.replace(/\s/g, '')))) {
    return new Error('Expected one 16-digit Mullvad number per line.')
  }

  await db.query('begin')
  // Serialize imports even when the table is empty, without indexing credentials.
  await db.query('lock table cloud_proxy_account in share row exclusive mode')
  const existing = await accounts({ db, environment })
  const seen = new Set(existing.map(row => row.provider_account_id.replace(/\s/g, '')))
  const before = seen.size
  const labels = new Set(existing.map(row => row.label))
  let next = 1
  for (const number of lines) {
    const digits = number.replace(/\s/g, '')
    if (seen.has(digits)) continue
    seen.add(digits)
    let label = ''
    do {
      label = `fleet-${String(next++).padStart(2, '0')}`
    } while (labels.has(label))
    console.log(`Adding ${label}`)
    await db.query(dedent`
      insert into cloud_proxy_account (id, environment, provider, label, provider_account_id)
      values ($1, $2, 'mullvad', $3, $4)
    `, [crypto.randomUUID(), environment, label, number])
  }
  await db.query('commit')
  console.log(`Imported ${seen.size - before} new accounts.`)
}

async function inspect({ account, explicit = false, adopting = false }: { account: Account; explicit?: boolean; adopting?: boolean }) {
  const result = await mullvadInventory({
    accountNumber: account.provider_account_id,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (result instanceof Error) {
    console.error(`${account.label}: inventory unavailable`)
    return false
  }
  const { limit, devices, paidUntil } = result
  const free = Math.max(0, limit - devices.length)
  console.log(`${account.label}: paid until ${paidUntil ?? 'unknown'}, ${free}/${limit} free, ${account.declared} declared`)
  if (!paidUntil || Date.parse(paidUntil) <= Date.now()) return false
  // Without host keys any declaration could still need registration. An operator can
  // confirm the overlap in the admin view and select the account explicitly.
  return adopting || (explicit ? free > 0 && account.declared < limit : free > account.declared)
}

async function list({ db, environment }: Context) {
  const { rows } = await db.query<{ slug: string; is_default: boolean | null }>(dedent`
    select h.slug, e.id, a.label as account, e.server, e.unit, e.is_default
    from cloud_host h left join cloud_exit e on e.host_slug = h.slug
    left join cloud_proxy_account a on a.id = e.account_id
    where h.environment = $1 order by h.slug, e.unit
  `, [environment])
  console.table(rows)
  const missing = new Set(rows.map(row => row.slug))
  for (const row of rows) {
    if (row.is_default) missing.delete(row.slug)
  }
  for (const slug of missing) console.warn(`${slug}: no default exit`)
  for (const account of await accounts({ db, environment })) await inspect({ account })
}

async function declare({ db, environment, host, id, label, server, makeDefault }: Context & {
  host: string; id: string; label?: string; server?: string; makeDefault: boolean
}) {
  await db.query('begin')
  // Only operators contend for this lock. Do not block fleet updates during inventory checks.
  await db.query("select pg_advisory_xact_lock(hashtext('cloud-exits'), hashtext($1))", [environment])
  const hosts = await db.query('select 1 from cloud_host where environment = $1 and slug = $2', [environment, host])
  if (!hosts.rowCount) return new Error('Host not found in this environment.')
  const { rows } = await db.query<Exit>(dedent`
    select id, host_slug, account_id, server, unit, is_default from cloud_exit
    where environment = $1 and host_slug = $2 order by unit desc
  `, [environment, host])
  const current = rows.find(row => row.id === id)
  const unit = current?.unit ?? (rows.length ? rows[0].unit + 1 : FIRST_UNIT)
  if (unit > LAST_UNIT) return new Error('No interface units left on this host.')
  const relay = server ?? current?.server ?? DEFAULT_SERVER
  const relays = await mullvadRelays({ signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (relays instanceof Error) return new Error('Cannot verify active relays. Retry later.')
  if (!relays.includes(relay)) return new Error('Unknown or inactive server. Run relays to see active servers.')
  const candidates = await accounts({ db, environment })
  let account = candidates.find(row => row.id === current?.account_id)
  if (current && (!account || (label !== undefined && label !== account.label))) {
    return new Error('An existing exit must keep its account.')
  }
  if (!current) {
    for (const candidate of candidates) {
      if (label !== undefined && label !== candidate.label) continue
      if (await inspect({ account: candidate, explicit: !!label, adopting: !!label && unit === FIRST_UNIT })) {
        account = candidate
        break
      }
    }
  }
  if (!account) return new Error('No eligible account. Automatic selection reserves a slot for each declaration. Check device matches in /admin/fleet before using --account.')

  const isDefault = makeDefault || current?.is_default || !rows.length
  if (isDefault) {
    await db.query('update cloud_exit set is_default = false where environment = $1 and host_slug = $2 and is_default and id <> $3', [environment, host, id])
  }
  if (current) {
    await db.query('update cloud_exit set server = $1, is_default = $2 where id = $3', [relay, isDefault, id])
  } else {
    await db.query(dedent`
      insert into cloud_exit (id, environment, host_slug, account_id, server, unit, is_default)
      values ($1, $2, $3, $4, $5, $6, $7)
    `, [id, environment, host, account.id, relay, unit, isDefault])
  }
  await db.query('commit')
  console.log(`${host}: ${id} ${account.label} ${relay} unit ${unit}${isDefault ? ' default' : ''}`)
}

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      environment: { type: 'string' }, account: { type: 'string' }, server: { type: 'string' },
      default: { type: 'boolean' }, help: { type: 'boolean' },
    },
    allowPositionals: true,
  })
  if (values.help) return console.log(USAGE)
  const [command, host, id] = positionals
  const { environment, account, server } = values
  if (command === 'relays') {
    if (positionals.length > 2 || account !== undefined || server !== undefined || values.default) return new Error(USAGE)
    const relays = await mullvadRelays({ signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (relays instanceof Error) return new Error('Cannot load active relays. Retry later.')
    for (const relay of relays) {
      if (relay.startsWith(host ?? '')) console.log(relay)
    }
    return
  }
  if (environment !== 'production' && environment !== 'preview') return new Error(USAGE)
  if (command === 'declare') {
    if (positionals.length !== 3) return new Error(USAGE)
    if (id === 'default') return new Error('The exit ID default is reserved. Use --default with another ID.')
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(id) || /\d{16}/.test(id)) return new Error('Invalid exit ID. Use up to 40 lowercase letters, digits or hyphens. Do not use account numbers.')
  } else if (!['import', 'list', 'retire'].includes(command) || positionals.length !== (command === 'retire' ? 2 : 1) || account !== undefined || server !== undefined || values.default) {
    return new Error(USAGE)
  }
  if (!process.env.DATABASE_URL) return new Error('DATABASE_URL is required.')
  const db = new pg.Client({
    connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: TIMEOUT_MS, statement_timeout: TIMEOUT_MS,
  })
  db.on('error', () => {
    console.error('Database connection lost.')
    process.exitCode = 1
  })
  await db.connect()
  try {
    if (command === 'import') return await importAccounts({ db, environment })
    if (command === 'list') return await list({ db, environment })
    if (command === 'retire') {
      const result = await db.query(dedent`
        delete from cloud_exit e where e.environment = $1 and e.id = $2 and not e.is_default
          and not exists (select 1 from cloud_phone p where p.exit_id = e.id)
        returning host_slug
      `, [environment, positionals[1]])
      if (!result.rowCount) return new Error('Exit not found, still assigned, or the host default. Change assignments and the default first.')
      return console.log(`Declaration removed. Apply setup on ${result.rows[0].host_slug} to retire the tunnel. Provider device retained.`)
    }
    return await declare({ db, environment, host, id, label: account, server, makeDefault: !!values.default })
  } finally {
    // Disconnect rolls back any uncommitted transaction, including an early return.
    await db.end()
  }
}

// Driver and argument errors can contain credentials. Only print our own messages.
const error = await main().catch(() => new Error('Command failed. Check arguments, database access and exit ID uniqueness.'))
if (error instanceof Error) {
  console.error(error.message)
  process.exitCode = 1
}
