// The admin fleet page and `GET /api/cloud-admin/view` as one value. Pure: fleet.ts reads the
// rows (readFleet), admin.ts asks every host for its live status (never stored), and these
// functions build the view and list what is wrong.
//
//   loadFleetView() in admin.ts ──> readFleet() + GET /v1/status of each host
//        ──> buildFleetView() ──> fleetProblems() ──> /admin/fleet page, GET /api/cloud-admin/view

import type { HostStatus } from '@ghosthand/cloud'
import { isCloudPhoneAllowed } from '../lib/billing.ts'
import { GRACE_MS, HOST_ONLINE_MS, type HostPhone, type PhoneState } from './scheduler.ts'

const SECOND_MS = 1_000
const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
const HOURS_BEFORE_DAYS = 48
const GIB = 1024 ** 3
const GB = 1e9
const TB = 1e12
const SWAP_WARNING_BYTES = 1 * GIB
const LOW_DISK_BYTES = 50 * GB
const CRITICAL_DISK_BYTES = 15 * GB
/** A start or a stop that takes longer is stuck. */
const STUCK_MS = 15 * MINUTE_MS
// Allow a full refresh after the host's five-minute observation expires.
const EXIT_STALE_MS = 10 * MINUTE_MS
const ACCOUNT_STALE_MS = DAY_MS
const ACCOUNT_EXPIRY_WARNING_MS = 7 * DAY_MS
const RECENT_EVENTS = 20
/** One color per org on every admin page, picked by orgColor(). */
export const ORG_COLORS = ['#5B7BD5', '#3E9C8F', '#C8924A', '#B86A84', '#8473C9', '#6B9A5A', '#4C93B8', '#B07A5E'] as const

// ── rows (fleet.ts readFleet) and live host answers (admin.ts) ──

export type FleetHostRow = { slug: string; address: string; slots: number; status: 'active' | 'draining'; lastSeenAt: number | null }

export type FleetPhoneRow = {
  phoneId: string
  name: string
  orgId: string
  state: PhoneState
  hostSlug: string | null
  exitId?: string | null
  /** first_run_at is set: its VM must be on its host. */
  ran: boolean
  stateChangedAt: number
  createdAt: number
  /** Null while its checkout is not paid: the webhook links the subscription. */
  subscriptionId: string | null
  subscriptionStatus: string | null
  /** Running without a live lease: since when (fleet.ts idleSince). */
  idleSince: number | null
}

export type FleetLeaseRow = {
  n: number
  phoneId: string
  label: string | null
  reason: string
  idleTimeoutS: number
  lastCommand: string | null
  createdAt: number
  lastUsedAt: number
  endedAt: number | null
}

export type FleetRows = {
  environment: string
  hosts: FleetHostRow[]
  /** Every phone of every environment, also the ones whose checkout is not paid yet. */
  phones: FleetPhoneRow[]
  liveLeases: FleetLeaseRow[]
  /** The latest lease activity, newest first. */
  recentLeases: FleetLeaseRow[]
  orgs: { orgId: string; emails: string[] }[]
  exits?: FleetExitRow[]
  accounts?: FleetAccountRow[]
}

type FleetExitRow = { id: string; hostSlug: string; accountId: string; server: string; unit: number; isDefault: boolean }
type FleetAccountRow = {
  id: string
  label: string
  provider: string
  paidUntil: string | null
  checkedAt: string | null
  error: string | null
  devices: { id: string; name: string; exitId: string | null }[] | null
  limit: number
}

/** One host's answer to GET /v1/status during this page load. */
export type HostProbe = { slug: string; ms: number; status: HostStatus | null; error: string | null }

// ── the view ──

type ExitHealth = 'up' | 'unknown' | 'missing' | 'down' | 'stale' | 'wrong-country'
type DesiredExit = FleetExitRow & { country: string | null }
type ObservedExit = { id: string; country: string | null; ip: string | null; relay: string | null; unit: number | null; health: ExitHealth; checkedAt: string | null; error: string | null }
type FleetExit = { desired: DesiredExit | null; observed: ObservedExit }
type FleetAccount = Omit<FleetAccountRow, 'devices'> & {
  devices: ({ id: string; name: string; exitId: string | null; exit: DesiredExit | null })[] | null
  used: number | null
  usageStatus: 'current' | 'unknown' | 'stale' | 'error'
  expiryStatus: 'active' | 'unknown' | 'expiring' | 'expired'
}

export type FleetPhone = {
  phoneId: string
  name: string
  orgId: string
  email: string | null
  /** Index in ORG_COLORS. */
  color: number
  state: PhoneState
  host: string | null
  ran: boolean
  stateChangedAt: number
  createdAt: number
  subscriptionId: string | null
  /** Null: no subscription linked yet (checkout open, or its webhook did not arrive). */
  subscriptionStatus: string | null
  lease: { n: number; label: string | null; reason: string; lastUsedAt: number; lastCommand: string | null; expiresAt: number } | null
  idleSince: number | null
  /** When the scheduler may stop it to free its slot: idle since + grace. */
  evictableAt: number | null
  /** Its host's report of it in this load. */
  report: HostPhone | null
  desiredExit: DesiredExit | null
  observedExit: ObservedExit | null
  exitAssignment: 'pending' | 'applied' | 'not-running' | 'unknown'
}

export type FleetHost = {
  slug: string
  address: string
  status: 'active' | 'draining'
  slots: number
  lastSeenAt: number | null
  /** Seen by the cron within HOST_ONLINE_MS: the scheduler's view. */
  online: boolean
  /** Online and active: new phones may start here. */
  usable: boolean
  /** Round trip of this load's status call. */
  ms: number
  error: string | null
  report: Omit<HostStatus, 'phones' | 'exits'> | null
  exits: FleetExit[]
  /** Phones taking a slot: starting, running or stopping. */
  placed: FleetPhone[]
  /** Stopped phones pinned to this host: their VM is on its disk. */
  stopped: FleetPhone[]
  /** Phones that ran here and are missing from this load's report: their VM is lost. */
  lost: FleetPhone[]
  free: number
  /** Sum of the placed VMs' footprints, when every one reported it. */
  footprintBytes: number | null
}

export type LeaseEvent = {
  at: number
  kind: 'acquired' | 'ended' | 'expired'
  n: number
  phoneId: string
  color: number | null
  host: string | null
  label: string | null
  reason: string
  /** The last command sent with it, e.g. `tap`. */
  lastCommand: string | null
  /** ended and expired: how long the lease lasted. */
  heldMs: number | null
}

export type FleetCustomer = { orgId: string; emails: string[]; color: number; phones: number; running: number; leased: number }

export type FleetView = {
  environment: string
  at: number
  totals: { slots: number; used: number; leased: number; transitions: number; hosts: number; online: number; sold: number; pending: number }
  /** The newest host status the minute cron stored: when it last ran, as far as the rows tell. */
  cron: { lastPollAt: number | null }
  hosts: FleetHost[]
  /** Every phone: paid ones by host and state, then the ones waiting for their checkout. */
  phones: FleetPhone[]
  contention: {
    /** Usable hosts with no free slot. */
    full: string[]
    /** Starting or stopping, oldest first. */
    transitions: FleetPhone[]
    /** Running without a lease, the next one the scheduler stops first. */
    idle: FleetPhone[]
  }
  leases: LeaseEvent[]
  customers: FleetCustomer[]
  exitConfigLoaded: boolean
  accounts: FleetAccount[]
}

export type FleetProblem = {
  severity: 'critical' | 'warning'
  code: 'host-offline' | 'host-memory-pressure' | 'host-low-disk' | 'bundle-versions-differ' | 'phone-lost' | 'phone-stuck' | 'fleet-full' | 'no-usable-host'
    | 'exit-default-missing' | 'exit-config-mismatch' | 'exit-missing' | 'exit-down' | 'exit-stale' | 'exit-unknown' | 'exit-wrong-country' | 'phone-exit-unknown'
    | 'account-usage-error' | 'account-usage-stale' | 'account-usage-unknown' | 'account-expiring' | 'account-expired'
  host?: string
  phone?: string
  account?: string
  detail: string
}

/** FNV-1a of the org id: the same color for an org on every page and every load. */
export function orgColor(orgId: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < orgId.length; i++) hash = Math.imul(hash ^ orgId.charCodeAt(i), 0x01000193)
  return (hash >>> 0) % ORG_COLORS.length
}

export function fleetLeases({ rows, now }: { rows: FleetRows; now: number }) {
  const phones = rows.phones.filter((p) => p.subscriptionId !== null)
  const byPhone = new Map(phones.map((p) => [p.phoneId, p]))
  return rows.recentLeases.flatMap((row): LeaseEvent[] => {
    const phone = byPhone.get(row.phoneId)
    const base = { n: row.n, phoneId: row.phoneId, color: phone ? orgColor(phone.orgId) : null, host: phone?.hostSlug ?? null, label: row.label, reason: row.reason, lastCommand: row.lastCommand }
    const events: LeaseEvent[] = [{ ...base, at: row.createdAt, kind: 'acquired', heldMs: null }]
    // A crashed VM ends leases that had already expired: the expiry came first.
    const expiry = row.lastUsedAt + row.idleTimeoutS * SECOND_MS
    if (row.endedAt !== null && row.endedAt <= expiry) events.push({ ...base, at: row.endedAt, kind: 'ended', heldMs: row.endedAt - row.createdAt })
    else if (expiry <= now) events.push({ ...base, at: expiry, kind: 'expired', heldMs: expiry - row.createdAt })
    return events
  }).sort((a, b) => b.at - a.at || b.n - a.n).slice(0, RECENT_EVENTS)
}

export function buildFleetView({ rows, probes, now }: { rows: FleetRows; probes: HostProbe[]; now: number }): FleetView {
  const emails = new Map(rows.orgs.map((org) => [org.orgId, org.emails]))
  const live = new Map<string, FleetLeaseRow>()
  for (const row of rows.liveLeases) if ((live.get(row.phoneId)?.n ?? -1) < row.n) live.set(row.phoneId, row)
  const probeOf = new Map(probes.map((probe) => [probe.slug, probe]))
  const desiredExits = fleetExits(rows)
  const exitsByHost = new Map(rows.hosts.map((host) => {
    const desired = desiredExits.filter((exit) => exit.hostSlug === host.slug)
    const reports = probeOf.get(host.slug)?.status?.exits
    const ids = new Set([...desired.map((exit) => exit.id), ...(reports ?? []).map((exit) => exit.id)])
    const exits = [...ids].map((id): FleetExit => {
      const requested = desired.find((exit) => exit.id === id) ?? null
      return { desired: requested, observed: observeExit({ id, reports, desired: requested, now }) }
    })
    return [host.slug, exits]
  }))

  const all = rows.phones.map((row): FleetPhone => {
    const lease = live.get(row.phoneId)
    const hostStatus = row.hostSlug ? probeOf.get(row.hostSlug)?.status : null
    const report = hostStatus?.phones.find((p) => p.id === row.phoneId) ?? null
    const hostExits = row.hostSlug ? exitsByHost.get(row.hostSlug) : null
    const desiredExit = (row.exitId
      ? hostExits?.find((exit) => exit.desired?.id === row.exitId)
      : hostExits?.find((exit) => exit.desired?.isDefault))?.desired ?? null
    const observedExit = report?.exitId && report.state !== 'stopped'
      ? hostExits?.find((exit) => exit.observed.id === report.exitId)?.observed
        ?? observeExit({ id: report.exitId, reports: hostStatus?.exits, desired: null, now })
      : null
    const desiredId = row.exitId ?? desiredExit?.id
    return {
      phoneId: row.phoneId, name: row.name, orgId: row.orgId, email: emails.get(row.orgId)?.[0] ?? null, color: orgColor(row.orgId),
      state: row.state, host: row.hostSlug, ran: row.ran, stateChangedAt: row.stateChangedAt, createdAt: row.createdAt,
      subscriptionId: row.subscriptionId, subscriptionStatus: row.subscriptionStatus,
      lease: lease ? {
        n: lease.n, label: lease.label, reason: lease.reason, lastUsedAt: lease.lastUsedAt, lastCommand: lease.lastCommand,
        expiresAt: lease.lastUsedAt + lease.idleTimeoutS * SECOND_MS,
      } : null,
      idleSince: row.idleSince,
      evictableAt: row.idleSince === null ? null : row.idleSince + GRACE_MS,
      report, desiredExit, observedExit,
      exitAssignment: (report?.state ?? row.state) === 'stopped' ? 'not-running'
        : !observedExit || !desiredId ? 'unknown'
        : desiredId === observedExit.id ? 'applied' : 'pending',
    }
  })
  // Only paid phones take part in hosts, leases and customers.
  const phones = all.filter((p) => p.subscriptionId !== null)

  const hosts = rows.hosts.map((row): FleetHost => {
    const probe = probeOf.get(row.slug)
    const { phones: _phones, exits: _exits, ...report } = probe?.status ?? { phones: [], exits: undefined, host: null }
    const online = row.lastSeenAt !== null && now - row.lastSeenAt < HOST_ONLINE_MS
    const here = phones.filter((p) => p.host === row.slug)
    const placed = here.filter((p) => p.state !== 'stopped').sort((a, b) => cellOrder(a) - cellOrder(b) || a.phoneId.localeCompare(b.phoneId))
    const footprints = placed.map((p) => p.report?.footprintBytes)
    return {
      slug: row.slug, address: row.address, status: row.status, slots: row.slots, lastSeenAt: row.lastSeenAt, online,
      usable: online && row.status === 'active', ms: probe?.ms ?? 0, error: probe?.error ?? null,
      report: report.host === null ? null : report,
      exits: exitsByHost.get(row.slug) ?? [],
      placed, stopped: here.filter((p) => p.state === 'stopped'), free: row.slots - placed.length,
      lost: probe?.status ? here.filter((p) => p.ran && !p.report) : [],
      footprintBytes: placed.length && footprints.every((f) => f !== undefined) ? footprints.reduce((sum, f) => sum + f!, 0) : null,
    }
  })

  const onHosts = hosts.flatMap((h) => h.placed)
  const lastPolls = rows.hosts.flatMap((h) => (h.lastSeenAt === null ? [] : [h.lastSeenAt]))
  const customers = rows.orgs.map((org): FleetCustomer => {
    const owned = phones.filter((p) => p.orgId === org.orgId)
    return {
      orgId: org.orgId, emails: org.emails, color: orgColor(org.orgId), phones: owned.length,
      running: owned.filter((p) => p.state === 'running').length, leased: owned.filter((p) => p.lease).length,
    }
  }).filter((c) => c.phones > 0).sort((a, b) => b.phones - a.phones || (a.emails[0] ?? a.orgId).localeCompare(b.emails[0] ?? b.orgId))

  return {
    environment: rows.environment,
    at: now,
    totals: {
      slots: hosts.reduce((sum, h) => sum + h.slots, 0), used: onHosts.length, leased: onHosts.filter((p) => p.lease).length,
      transitions: onHosts.filter((p) => p.state === 'starting' || p.state === 'stopping').length,
      hosts: hosts.length, online: hosts.filter((h) => h.online && !h.error).length,
      sold: rows.phones.filter((p) => isCloudPhoneAllowed(p.subscriptionStatus)).length,
      pending: all.length - phones.length,
    },
    cron: { lastPollAt: lastPolls.length ? Math.max(...lastPolls) : null },
    hosts,
    phones: [...[...phones].sort((a, b) => phoneOrder(a) - phoneOrder(b) || (a.host ?? '').localeCompare(b.host ?? '') || a.phoneId.localeCompare(b.phoneId)),
      ...all.filter((p) => p.subscriptionId === null).sort((a, b) => b.createdAt - a.createdAt)],
    contention: {
      full: hosts.filter((h) => h.usable && h.free <= 0).map((h) => h.slug),
      transitions: onHosts.filter((p) => p.state === 'starting' || p.state === 'stopping').sort((a, b) => a.stateChangedAt - b.stateChangedAt),
      idle: onHosts.filter((p) => p.state === 'running' && !p.lease && p.idleSince !== null).sort((a, b) => a.idleSince! - b.idleSince! || a.phoneId.localeCompare(b.phoneId)),
    },
    leases: fleetLeases({ rows, now }),
    customers,
    exitConfigLoaded: !!rows.exits?.length || probes.some((p) => p.status?.exits !== undefined),
    accounts: fleetAccounts({ accounts: rows.accounts ?? [], rows, now }),
  }
}

function fleetExits(rows: FleetRows) {
  return (rows.exits ?? []).map(({ id, hostSlug, accountId, server, unit, isDefault }): DesiredExit => ({
    id, hostSlug, accountId, server, unit, isDefault, country: relayCountry(server),
  }))
}

export function fleetAccounts({ accounts, rows, now }: { accounts: FleetAccountRow[]; rows: FleetRows; now: number }) {
  const desiredExits = fleetExits(rows)
  const desiredOf = new Map(desiredExits.map((exit) => [exit.id, exit]))
  return accounts.map(({ id: accountId, label, provider, paidUntil, checkedAt, error, devices, limit }): FleetAccount => {
    const checked = checkedAt ? Date.parse(checkedAt) : NaN
    const expiry = paidUntil ? Date.parse(paidUntil) : NaN
    return {
      id: accountId, label, provider, paidUntil, checkedAt, error, limit,
      devices: devices?.map(({ id, name, exitId }) => {
        const exit = exitId ? desiredOf.get(exitId) : null
        return { id, name, exitId, exit: exit?.accountId === accountId ? exit : null }
      }) ?? null,
      used: devices?.length ?? null,
      usageStatus: error ? 'error' : devices === null || !Number.isFinite(checked) ? 'unknown'
        : now - checked >= ACCOUNT_STALE_MS ? 'stale' : 'current',
      expiryStatus: !Number.isFinite(expiry) ? 'unknown' : expiry <= now ? 'expired'
        : expiry - now <= ACCOUNT_EXPIRY_WARNING_MS ? 'expiring' : 'active',
    }
  })
}

function relayCountry(relay: string): string | null {
  // Mullvad relay names start with the country code.
  return /^([a-z]{2})-/.exec(relay)?.[1]?.toUpperCase() ?? null
}

function observeExit({ id, reports, desired, now }: { id: string; reports: HostStatus['exits']; desired: DesiredExit | null; now: number }): ObservedExit {
  const report = reports?.find((exit) => exit.id === id)
  const checkedAt = report?.checkedAt ?? null
  const checked = checkedAt ? Date.parse(checkedAt) : NaN
  const country = report?.country ?? null
  const ip = report?.ip ?? null
  const expected = desired?.country ?? (report ? relayCountry(report.relay) : null)
  const wrongCountry = country && expected && country.toUpperCase() !== expected
  const health: ExitHealth = !reports ? 'unknown' : !report ? 'missing' : !report.present ? 'down'
    : now - checked >= EXIT_STALE_MS ? 'stale' : report.error ? 'down'
    : !Number.isFinite(checked) || !ip || !country ? 'unknown' : wrongCountry ? 'wrong-country' : 'up'
  return { id, country, ip, relay: report?.relay ?? null, unit: report?.unit ?? null, health, checkedAt, error: report?.error ?? null }
}

/** The phones table top to bottom: leased, running, moving, then stopped. */
function phoneOrder(phone: FleetPhone): number {
  if (phone.state === 'stopped') return 3
  if (phone.state !== 'running') return 2
  return phone.lease ? 0 : 1
}

/** Slot cells left to right: leased, unleased, then phones in a transition. */
function cellOrder(phone: FleetPhone): number {
  if (phone.state !== 'running') return 2
  return phone.lease ? 0 : 1
}

/** What needs the operator, critical first. The JSON route answers `ok` when this is empty. */
export function fleetProblems(view: FleetView, now: number): FleetProblem[] {
  const problems: FleetProblem[] = []
  for (const host of view.hosts) {
    const holds = host.placed.length + host.stopped.length
    const seen = host.lastSeenAt === null ? 'has never answered the cron' : `was last seen by the cron ${formatDuration(now - host.lastSeenAt)} ago`
    if (!host.online || host.error) {
      // Answering now but not polled: the cron is not running (in `pnpm dev` it runs only on request).
      const why = host.error ? `did not answer now (${host.error})` : 'answered now but'
      const phones = holds ? ` Its disk holds the only copy of ${holds} ${holds === 1 ? 'phone' : 'phones'}: they cannot start until it is back.` : ''
      const cron = host.error ? '' : ' Is the cron running? Locally: curl "localhost:8047/cdn-cgi/handler/scheduled?cron=*+*+*+*+*".'
      problems.push({ severity: !host.online && holds ? 'critical' : 'warning', code: 'host-offline', host: host.slug, detail: `${host.slug} ${why} ${host.error ? 'and ' : ''}${seen}.${phones}${cron}` })
    }
    if (view.exitConfigLoaded && !host.exits.some((exit) => exit.desired?.isDefault)) {
      problems.push({ severity: 'warning', code: 'exit-default-missing', host: host.slug, detail: `${host.slug} has no default exit configured.` })
    }
    const report = host.report
    if (!report) continue
    for (const { desired, observed } of host.exits) {
      const { id, relay, unit, health, country, error } = observed
      const label = `${host.slug} exit ${id}`
      if (desired && relay !== null && (desired.server !== relay || desired.unit !== unit)) {
        problems.push({
          severity: 'warning', code: 'exit-config-mismatch', host: host.slug,
          detail: `${label} is configured for ${desired.server} on unit ${desired.unit}, but the host reports ${relay} on unit ${unit}.`,
        })
      }
      if (health === 'up') continue
      const detail = health === 'wrong-country' ? `reported ${country}; expected ${desired?.country ?? (relay ? relayCountry(relay) : null)}`
        : health === 'missing' ? 'is missing from the host report'
        : health === 'down' ? `is down${error ? `: ${error}` : ''}`
        : health === 'stale' ? 'has a stale connection check'
        : 'has no verified connection check'
      problems.push({
        severity: health === 'missing' || health === 'down' || health === 'wrong-country' ? 'critical' : 'warning',
        code: `exit-${health}`, host: host.slug, detail: `${label} ${detail}.`,
      })
    }
    for (const phone of host.placed) {
      if (phone.report?.state !== 'running' || (!view.exitConfigLoaded && !host.exits.length)) continue
      if (phone.observedExit && host.exits.some((exit) => exit.observed.id === phone.observedExit?.id)) continue
      const detail = phone.observedExit ? `reported exit ${phone.observedExit.id}, which the host did not report separately` : 'has no reported running exit'
      problems.push({ severity: 'warning', code: 'phone-exit-unknown', host: host.slug, phone: phone.phoneId, detail: `${phone.phoneId} ${detail}.` })
    }
    const machine = report.machine
    const swap = machine?.swapUsedBytes ?? 0
    if (machine && (machine.pressure !== 'normal' || swap > SWAP_WARNING_BYTES)) {
      problems.push({
        severity: machine.pressure === 'critical' ? 'critical' : 'warning', code: 'host-memory-pressure', host: host.slug,
        detail: `${host.slug} is at memory pressure ${machine.pressure} with ${formatGiB(swap)} swap. Its ${host.slots} slots are not sized by RAM: drain it or stop idle phones (decision cloud-host-slots).`,
      })
    }
    if (report.freeDiskBytes < LOW_DISK_BYTES) {
      problems.push({
        severity: report.freeDiskBytes < CRITICAL_DISK_BYTES ? 'critical' : 'warning', code: 'host-low-disk', host: host.slug,
        detail: `${host.slug} has ${formatDisk(report.freeDiskBytes)} of free disk.`,
      })
    }
    for (const phone of host.lost) {
      problems.push({
        severity: 'critical', code: 'phone-lost', host: host.slug, phone: phone.phoneId,
        detail: `${host.slug} no longer reports ${phone.phoneId} (${phone.email ?? phone.orgId}), which ran there. Restore the host's disk from its machine backup; until then its user is told the phone is lost.`,
      })
    }
  }

  const versions = view.hosts.flatMap((h) => (h.report ? [`${h.slug} ${h.report.bundleVersion}`] : []))
  if (new Set(view.hosts.flatMap((h) => (h.report ? [h.report.bundleVersion] : []))).size > 1) {
    problems.push({ severity: 'warning', code: 'bundle-versions-differ', detail: `Hosts run different bundle versions: ${versions.join(', ')}.` })
  }

  for (const phone of view.contention.transitions) {
    if (now - phone.stateChangedAt <= STUCK_MS) continue
    const report = phone.report ? ` (host says ${phone.report.state}${phone.report.error ? `: ${phone.report.error}` : ''})` : ''
    problems.push({
      severity: 'warning', code: 'phone-stuck', host: phone.host ?? undefined, phone: phone.phoneId,
      detail: `${phone.phoneId} has been ${phone.state} on ${phone.host} for ${formatDuration(now - phone.stateChangedAt)}${report}.`,
    })
  }

  for (const account of view.accounts) {
    const { id, label, usageStatus, expiryStatus } = account
    if (usageStatus !== 'current') {
      const detail = usageStatus === 'error' ? `usage check failed: ${account.error}`
        : usageStatus === 'stale' ? 'device usage is stale' : 'device usage is unknown'
      problems.push({ severity: 'warning', code: `account-usage-${usageStatus}`, account: id, detail: `${label}: ${detail}.` })
    }
    if (expiryStatus === 'expired' || expiryStatus === 'expiring') {
      problems.push({
        severity: expiryStatus === 'expired' ? 'critical' : 'warning',
        code: `account-${expiryStatus}`, account: id,
        detail: `${label} ${expiryStatus === 'expired' ? 'expired' : 'expires'} at ${account.paidUntil}.`,
      })
    }
  }

  const usable = view.hosts.filter((h) => h.usable)
  if (!usable.length) {
    problems.push({ severity: 'critical', code: 'no-usable-host', detail: `No host can start a phone in ${view.environment}: every host is offline or draining.` })
  } else if (usable.every((h) => h.free <= 0)) {
    problems.push({
      severity: 'warning', code: 'fleet-full',
      detail: `Every usable host is full (${usable.map((h) => `${h.slug} ${h.placed.length}/${h.slots}`).join(', ')}): a stopped phone starts only after an idle one passes its ${formatDuration(GRACE_MS)} grace.`,
    })
  }
  return problems.sort((a, b) => Number(a.severity === 'warning') - Number(b.severity === 'warning'))
}

// ── text ──

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / SECOND_MS))
  if (seconds < 60) return `${seconds}s`
  if (ms < HOUR_MS) return `${Math.floor(ms / MINUTE_MS)}m`
  if (ms < HOURS_BEFORE_DAYS * HOUR_MS) return `${Math.floor(ms / HOUR_MS)}h`
  return `${Math.floor(ms / DAY_MS)}d`
}

/** `19.1`: GiB with one decimal, no unit. */
export function toGiB(bytes: number): string {
  return (bytes / GIB).toFixed(1)
}

export function formatGiB(bytes: number): string {
  return `${toGiB(bytes)} GiB`
}

export function formatDisk(bytes: number): string {
  return bytes >= TB ? `${(bytes / TB).toFixed(1)} TB` : `${Math.round(bytes / GB)} GB`
}

/** `cph_…X4K2`: enough to tell phones apart on the page. */
export function shortPhoneId(phoneId: string): string {
  return `${phoneId.slice(0, 4)}…${phoneId.slice(-4)}`
}
