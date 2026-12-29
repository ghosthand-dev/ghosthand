// Where cloud iPhones run: Postgres holds every fact (cloud_host, the runtime columns of
// cloud_phone, cloud_lease), this file reads and writes it and calls the hosts. The rules
// are pure functions in scheduler.ts. Nothing runs on a timer here: expiry and grace are
// compared with now() in SQL, and a cron every minute moves the fleet forward.
//
//   acquire ──> decide(): one transaction, the phone row FOR UPDATE ──> lease, or a start or
//               a stop committed ──> waitUntil(advance()): the host call ──> poll, decide again
//   power ──> requestPower(): commit stop and lease together, then advance on the pinned host
//   other commands ──> useLease(): one UPDATE ... RETURNING, joined to the org and subscription
//   cron ──> runFleetCron(): host status, advance() for every pinned phone
//
// A phone is pinned to one host forever (scheduler.ts rule 1): its VM lives only on that host's
// disk. advance() is level-triggered: it compares a phone's row with its host's report
// (reconcile) and writes the change with compare-and-set before any host call, so the cron and
// an acquire can both run it for one phone. The host refuses a second start while one runs.
//
// How a host is spoken to is not here: hostAt() gives the operations of @ghosthand/cloud.
// This file never builds a host request itself.

import { HostError, connectHost, type HostStatus } from '@ghosthand/cloud'
import { env, waitUntil } from 'cloudflare:workers'
import * as orm from 'drizzle-orm'
import * as schema from 'db/schema'
import { getDb } from '../db.ts'
import { CLOUD_PHONE_ALLOWED_STATUSES, isCloudPhoneAllowed } from '../lib/billing.ts'
import { captureException, trackEvent } from '../telemetry.ts'
import type { FleetLeaseRow, FleetRows } from './admin-view.ts'
import { notifyProvisioning } from './provisioning-email.ts'
import { cloudSales } from './sales.ts'
import { DEFAULT_START_WAIT_S, HOST_ONLINE_MS, bootExit, place, reconcile, type PhoneState, type Placement } from './scheduler.ts'

const SECOND_MS = 1_000
/** Between two attempts of a waiting acquire. */
const ACQUIRE_POLL_MS = 3_000
/** One advance of one phone: a status call and at most one start or stop call. */
const ADVANCE_TIMEOUT_MS = 60_000
/** The minute cron: a status call per host, then one step per phone. */
const CRON_TIMEOUT_MS = 5 * 60_000
const POLL_TIMEOUT_MS = 6_000
const HTTP_CONFLICT = 409
/** Leases on the admin page's activity list. */
const RECENT_LEASES = 30

const HOST_OFFLINE_DETAIL = 'the machine that holds this cloud iPhone is offline right now. A cloud iPhone never moves to another machine: tell the user to try again later.'
const phoneLostDetail = () => `the machine of this cloud iPhone no longer has it: its data is lost and cannot be restored. Tell the user to ${cloudSales() === 'closed' ? 'contact support' : 'rent a new cloud iPhone on https://ghosthand.dev/dashboard and sign in to its apps again'}.`

/** Who holds a phone, like the daemon's LeaseInfo. Never the lease number. */
export type LeaseInfo = { label?: string; reason: string; acquiredAt: number; lastUsedAt: number; lastCommand?: string; expiresAt: number }

export type LeaseView = { n: number; phoneId: string; label?: string; reason: string; idleTimeoutS: number; expiresAt: number; replaced?: LeaseInfo }

export type RejectCode = 'device-not-found' | 'device-leased' | 'subscription-required' | 'tunnel-offline' | 'no-device' | 'cancelled'

export type AcquireResult = { ok: true; lease: LeaseView } | { ok: false; code: RejectCode; detail: string }

/** One of the org's paid cloud iPhones. `online`: a machine that may run it answers now: its own
 *  host, or for a phone never placed, any active host of this environment. */
export type FleetPhone = { phoneId: string; name: string; template: string; allowed: boolean; online: boolean; state: PhoneState; lease?: LeaseInfo; provisioning?: Provisioning }

/** A paid order not usable yet. queued: no machine has room, no host yet. preparing: pinned,
 *  its first start runs until the guest answers. Legacy rows (no paid_at) are never provisioning. */
export type Provisioning = 'queued' | 'preparing'

/** What an input route needs for a live lease: the phone and where to reach it. */
export type LeaseTarget = { phoneId: string; template: string; address: string; expiresAt: number }

type LeaseRow = typeof schema.cloudLease.$inferSelect
type HostRow = typeof schema.cloudHost.$inferSelect
type Db = ReturnType<typeof getDb>

/** preview and production share the database; each Worker runs only the hosts its HOSTS binding reaches. */
function environment(): string {
  return env.ENVIRONMENT
}

/** The host at `address` (`10.77.0.1:7400`), reached through the HOSTS Workers VPC binding: a
 *  private IP per host, no auth (nothing else can reach it). Tests bind HOSTS to a scripted host. */
export function hostAt(address: string) {
  return connectHost({ address, fetch: (request) => env.HOSTS.fetch(request) })
}

const lease = schema.cloudLease
const phone = schema.cloudPhone
const host = schema.cloudHost
const liveLease = orm.sql`${lease.endedAt} is null and ${lease.lastUsedAt} + ${lease.idleTimeoutS} * interval '1 second' > now()`
const allowedStatuses = orm.sql.join(CLOUD_PHONE_ALLOWED_STATUSES.map((status) => orm.sql`${status}`), orm.sql`, `)

function leaseInfo(row: LeaseRow): LeaseInfo {
  return {
    label: row.label ?? undefined, reason: row.reason, acquiredAt: row.createdAt.getTime(), lastUsedAt: row.lastUsedAt.getTime(),
    lastCommand: row.lastCommand ?? undefined, expiresAt: row.lastUsedAt.getTime() + row.idleTimeoutS * SECOND_MS,
  }
}

function isOnline(row: HostRow, now: number): boolean {
  return row.lastSeenAt !== null && now - row.lastSeenAt.getTime() < HOST_ONLINE_MS
}

export function provisioning(row: Pick<typeof phone.$inferSelect, 'paidAt' | 'readyAt' | 'hostSlug' | 'queuedAt'>): Provisioning | undefined {
  if (!row.paidAt || row.readyAt) return undefined
  return !row.hostSlug && row.queuedAt ? 'queued' : 'preparing'
}

const QUEUED_DETAIL = "This cloud iPhone is queued. Setup may take a few days. We'll email you when it's ready. Check progress with ghosthand list or on https://ghosthand.dev/dashboard."
const PREPARING_DETAIL = "Setup is in progress. We'll email you when your cloud iPhone is ready. Check progress with ghosthand list or on https://ghosthand.dev/dashboard."

// ── tenants ──

// Legacy phones predate environment-specific Checkout.
function orderScope() {
  return { OR: [{ environment: environment() }, { environment: { isNull: true as const } }] }
}

/** Dashboard and checkout include pending phones; device discovery does not. */
export function getCloudPhones(orgId: string) {
  return getDb().query.cloudPhone.findMany({
    where: { orgId, ...orderScope() },
    orderBy: { createdAt: 'asc' },
    with: { subscription: true },
  })
}

/** What a live preview needs: never a lease. Null: not a paid phone of this org. */
export type PreviewTarget = { allowed: boolean; state: PhoneState; online: boolean; address: string | null; template: string }

export async function previewTarget({ orgId, phoneId }: { orgId: string; phoneId: string }): Promise<PreviewTarget | null> {
  const row = await getDb().query.cloudPhone.findFirst({
    where: { cloudPhoneId: phoneId, orgId, subscriptionId: { isNotNull: true }, ...orderScope() },
    with: { subscription: true, host: true },
  })
  if (!row || (row.environment && !row.readyAt)) return null
  const online = !!row.host && row.host.environment === environment() && isOnline(row.host, Date.now())
  return { allowed: isCloudPhoneAllowed(row.subscription?.status), state: row.state, online, address: row.host?.address ?? null, template: row.template }
}

/** The org's paid cloud iPhones (pending ones are not phones yet), oldest first. */
export async function listPhones({ orgId }: { orgId: string }): Promise<FleetPhone[]> {
  const rows = await getDb().query.cloudPhone.findMany({
    where: { orgId, subscriptionId: { isNotNull: true }, ...orderScope() },
    orderBy: { createdAt: 'asc' },
    with: { subscription: true, host: true, leases: { where: { endedAt: { isNull: true } }, orderBy: { cloudLeaseId: 'desc' }, limit: 1 } },
  })
  const now = Date.now()
  const unplaced = rows.some((row) => !row.host && !row.environment)
  const anyHost = unplaced && (await getDb().query.cloudHost.findMany({ where: { environment: environment(), status: 'active' } }))
    .some((h) => isOnline(h, now))
  return rows.map((row) => {
    const live = row.leases[0] && leaseInfo(row.leases[0])
    const allowed = isCloudPhoneAllowed(row.subscription?.status) && (!row.environment || !!row.paidAt)
    const pending = allowed && provisioning(row)
    return {
      phoneId: row.cloudPhoneId, name: row.name, template: row.template, allowed,
      online: row.host ? row.host.environment === environment() && isOnline(row.host, now) : !row.environment && anyHost, state: row.state,
      ...(live && live.expiresAt > now ? { lease: live } : {}),
      ...(pending ? { provisioning: pending } : {}),
    }
  })
}

type AcquireInput = { orgId: string; phoneId: string; label?: string; reason: string; idleTimeoutS: number; waitS?: number; force?: boolean }

type Decision =
  | { kind: 'lease'; lease: LeaseView; replaced?: { n: number; address: string } }
  | { kind: 'reject'; code: RejectCode; detail: string }
  | { kind: 'leased'; holder: LeaseRow }
  /** `advance`: phones whose state this decision changed: their host calls run after commit. */
  | { kind: 'wait'; reason: 'starting' | 'host-quiet' | Exclude<Extract<Placement, { kind: 'wait' }>['reason'], 'host-offline'>; advance: string[] }

/** Leases the phone now, or starts it (stopping an idle one for its slot) and polls until it
 *  runs. `waitS`: also wait for another lease to end, like `ghosthand wait`. */
export async function acquire(input: AcquireInput & { signal: AbortSignal }): Promise<AcquireResult> {
  const started = Date.now()
  const deadline = started + (input.waitS ?? DEFAULT_START_WAIT_S) * SECOND_MS
  let hostError: string | undefined
  for (;;) {
    // Pushes a start along, and checks the VM of a running phone still runs before leasing it.
    const pushed = advance(input.phoneId, { acquiring: true })
    waitUntil(pushed)
    const progress = await untilDeadline(pushed, deadline)
    if (progress?.lost) return { ok: false, code: 'no-device', detail: phoneLostDetail() }
    hostError = progress?.error ?? hostError
    const decision = await decide({ ...input, hostAnswered: progress?.answered ?? false })
    if (decision.kind === 'lease') {
      if (decision.replaced) waitUntil(releaseRecording({ ...decision.replaced, phoneId: input.phoneId }))
      return { ok: true, lease: decision.lease }
    }
    if (decision.kind === 'reject') return { ok: false, code: decision.code, detail: decision.detail }
    if (decision.kind === 'leased' && input.waitS === undefined) {
      return { ok: false, code: 'device-leased', detail: `the cloud iPhone is in use by ${describeHolder(decision.holder)}. Decide first: if that task is still active, give up or tell the user the iPhone is busy.` }
    }
    if (decision.kind === 'wait') {
      for (const phoneId of decision.advance) waitUntil(advance(phoneId))
    }
    if (input.signal.aborted) return { ok: false, code: 'cancelled', detail: 'the client went away' }
    if (Date.now() + ACQUIRE_POLL_MS > deadline) return timedOut({ decision, phoneId: input.phoneId, hostError, waitedS: Math.round((Date.now() - started) / SECOND_MS) })
    await sleep({ ms: ACQUIRE_POLL_MS, signal: input.signal })
  }
}

function timedOut({ decision, phoneId, hostError, waitedS }: { decision: Decision; phoneId: string; hostError?: string; waitedS: number }): AcquireResult {
  const waited = `waited ${waitedS}s`
  if (decision.kind === 'leased') return { ok: false, code: 'device-leased', detail: `${waited}; the cloud iPhone is still used by ${describeHolder(decision.holder)}. Give up or tell the user it is busy.` }
  const reason = decision.kind === 'wait' ? decision.reason : 'full'
  if (reason === 'host-quiet') return { ok: false, code: 'tunnel-offline', detail: `${waited}; ${HOST_OFFLINE_DETAIL}` }
  if (reason === 'starting') {
    // The host's own words name machines and internals: Strada gets them, the tenant does not.
    if (hostError) captureException(new Error(`cloud phone ${phoneId} is still starting after ${waitedS}s; last host error: ${hostError}`), { tags: { handler: 'cloud.acquire' } })
    return { ok: false, code: 'no-device', detail: `${waited}; the cloud iPhone is still starting. Acquire again to keep waiting.` }
  }
  return { ok: false, code: 'no-device', detail: `${waited}; no cloud machine has a free slot for this iPhone right now (other cloud iPhones are in use). Acquire again later.` }
}

/** One acquire attempt, in one transaction: the phone row is locked, so two acquires of one
 *  phone take turns, and the environment's host rows are locked before a placement, so two
 *  starts never count the same free slot. Host calls happen after commit. */
function decide(input: AcquireInput & { hostAnswered: boolean }): Promise<Decision> {
  const { orgId, phoneId } = input
  return getDb().transaction(async (tx): Promise<Decision> => {
    const [row] = await tx.select({ phone, status: schema.subscription.status, home: host })
      .from(phone)
      .leftJoin(schema.subscription, orm.eq(schema.subscription.subscriptionId, phone.subscriptionId))
      .leftJoin(host, orm.eq(host.slug, phone.hostSlug))
      .where(orm.and(orm.eq(phone.cloudPhoneId, phoneId), orm.eq(phone.orgId, orgId), orm.isNotNull(phone.subscriptionId)))
      .for('update', { of: phone })
    if (!row || (row.phone.environment && row.phone.environment !== environment())) return { kind: 'reject', code: 'device-not-found', detail: 'this account has no such cloud iPhone. Call list for its cloud iPhones.' }
    if (!isCloudPhoneAllowed(row.status)) return { kind: 'reject', code: 'subscription-required', detail: 'the subscription of this cloud iPhone ended. Renew it on the dashboard: its data is kept.' }
    if (row.phone.environment && !row.phone.paidAt) return { kind: 'reject', code: 'no-device', detail: 'Confirming payment. Check the dashboard before retrying.' }
    // A new order is placed and started only by fulfillCloudPhones(), in paid order: acquire never jumps the queue.
    const pending = provisioning(row.phone)
    if (pending) return { kind: 'reject', code: 'no-device', detail: pending === 'queued' ? QUEUED_DETAIL : PREPARING_DETAIL }
    if (row.home && row.home.environment !== environment()) return { kind: 'reject', code: 'tunnel-offline', detail: HOST_OFFLINE_DETAIL }
    // Lock every unended lease, expired ones too: a command renewing one at its expiry commits
    // first, and the liveness read below sees its new last_used_at.
    await tx.select({ n: lease.cloudLeaseId }).from(lease).where(orm.and(orm.eq(lease.cloudPhoneId, phoneId), orm.isNull(lease.endedAt))).for('update')
    const live = (await tx.select().from(lease).where(orm.and(orm.eq(lease.cloudPhoneId, phoneId), liveLease)).orderBy(orm.desc(lease.cloudLeaseId)).limit(1)).at(0)
    if (live && !input.force) return { kind: 'leased', holder: live }

    // Its host did not answer just now, nor the cron for a while: nothing there starts, stops or
    // runs, and the phone never moves, whatever its state.
    if (row.home && !input.hostAnswered && !isOnline(row.home, Date.now())) return { kind: 'reject', code: 'tunnel-offline', detail: HOST_OFFLINE_DETAIL }
    if (row.phone.state === 'running') {
      // Its host did not answer just now: the VM may be gone. The next poll decides.
      if (!input.hostAnswered) return { kind: 'wait', reason: 'host-quiet', advance: [] }
      if (live) await tx.update(lease).set({ endedAt: orm.sql`now()` }).where(orm.eq(lease.cloudLeaseId, live.cloudLeaseId))
      const [created] = await tx.insert(lease).values({ cloudPhoneId: phoneId, label: input.label ?? null, reason: input.reason, idleTimeoutS: input.idleTimeoutS }).returning()
      const view = leaseInfo(created!)
      return {
        kind: 'lease',
        replaced: live && row.home ? { n: live.cloudLeaseId, address: row.home.address } : undefined,
        lease: {
          n: created!.cloudLeaseId, phoneId, label: view.label, reason: view.reason, idleTimeoutS: created!.idleTimeoutS,
          expiresAt: view.expiresAt, ...(live ? { replaced: leaseInfo(live) } : {}),
        },
      }
    }
    if (row.phone.state !== 'stopped') return { kind: 'wait', reason: 'starting', advance: [] }

    const hosts = await tx.select().from(host).where(orm.eq(host.environment, environment())).orderBy(host.slug).for('update')
    const clock = (await tx.execute<{ now: Date }>(orm.sql`select now() as now`)).rows[0]!
    const nowMs = new Date(clock.now).getTime()
    const slugs = hosts.map((h) => h.slug)
    const placed = slugs.length ? await tx.select({ id: phone.cloudPhoneId, host: phone.hostSlug, state: phone.state, idleSince: idleSince() })
      .from(phone).where(orm.and(orm.inArray(phone.hostSlug, slugs), orm.ne(phone.state, 'stopped'))) : []
    const placement = place({
      phone: { host: row.phone.hostSlug },
      hosts: hosts.map((h) => ({ slug: h.slug, slots: h.slots, online: isOnline(h, nowMs), active: h.status === 'active' })),
      placed: placed.map((p) => ({ id: p.id, host: p.host!, state: p.state, idleSince: p.idleSince ? new Date(p.idleSince).getTime() : null })),
      now: nowMs,
    })
    if (placement.kind === 'wait' && placement.reason === 'host-offline') return { kind: 'reject', code: 'tunnel-offline', detail: HOST_OFFLINE_DETAIL }
    // Pushes the stops it waits for, so their slots free before the next cron.
    if (placement.kind === 'wait') return { kind: 'wait', reason: placement.reason, advance: placement.reason === 'freeing' ? placement.stopping : [] }
    if (placement.kind === 'start') {
      // place() starts a pinned phone only on its own host: this sets host_slug once, at the first start.
      await tx.update(phone).set({ state: 'starting', hostSlug: placement.host, stateChangedAt: orm.sql`now()`, updatedAt: new Date() })
        .where(orm.eq(phone.cloudPhoneId, phoneId))
      return { kind: 'wait', reason: 'starting', advance: [phoneId] }
    }
    // A victim being acquired right now is locked: skip it and decide again at the next poll.
    const [victim] = await tx.select({ id: phone.cloudPhoneId }).from(phone)
      .where(orm.and(
        orm.eq(phone.cloudPhoneId, placement.victim), orm.eq(phone.state, 'running'),
        orm.notExists(tx.select({ n: lease.cloudLeaseId }).from(lease).where(orm.and(orm.eq(lease.cloudPhoneId, phone.cloudPhoneId), liveLease))),
      ))
      .for('update', { skipLocked: true })
    if (!victim) return { kind: 'wait', reason: 'full', advance: [] }
    await tx.update(phone).set({ state: 'stopping', stateChangedAt: orm.sql`now()`, updatedAt: new Date() }).where(orm.eq(phone.cloudPhoneId, victim.id))
    return { kind: 'wait', reason: 'freeing', advance: [victim.id] }
  })
}

/** A running phone without a live lease: when its last lease ended, or when it started. */
function idleSince() {
  return orm.sql<Date | null>`case when ${phone.state} <> 'running' then null
    when exists (select 1 from ${lease} where ${lease.cloudPhoneId} = ${phone.cloudPhoneId} and ${liveLease}) then null
    else greatest(${phone.stateChangedAt}, (select max(least(coalesce(${lease.endedAt}, 'infinity'), ${lease.lastUsedAt} + ${lease.idleTimeoutS} * interval '1 second'))
      from ${lease} where ${lease.cloudPhoneId} = ${phone.cloudPhoneId})) end`
}

async function releaseRecording({ n, phoneId, address }: { n: number; phoneId: string; address: string }) {
  const result = await hostAt(address).phone(phoneId).releaseRecording({ n, signal: AbortSignal.timeout(POLL_TIMEOUT_MS) })
  if (result instanceof Error) captureException(result, { tags: { handler: 'cloud.releaseRecording' } })
}

/** False when the lease had already ended. */
export async function release({ orgId, n }: { orgId: string; n: number }): Promise<boolean> {
  const { rows } = await getDb().execute<{ cloud_phone_id: string; address: string | null }>(orm.sql`
    update ${lease} set ended_at = now()
    from ${phone} left join ${host} on ${host.slug} = ${phone.hostSlug}
    where ${lease.cloudLeaseId} = ${n} and ${liveLease}
      and ${phone.cloudPhoneId} = ${lease.cloudPhoneId} and ${phone.orgId} = ${orgId}
      and (${phone.hostSlug} is null or ${host.environment} = ${environment()})
    returning ${phone.cloudPhoneId}, ${host.address}`)
  const ended = rows.at(0)
  if (ended?.address) waitUntil(releaseRecording({ n, phoneId: ended.cloud_phone_id, address: ended.address }))
  return !!ended
}

/** Lock the phone before its lease, as in decide(). A concurrent release or forced acquire
 *  that ended this lease prevents the stop. Only restart keeps a lease through stopping. */
export async function requestPower({ orgId, n, action, signal }: {
  orgId: string; n: number; action: 'restart' | 'shutdown'; signal: AbortSignal
}) {
  const db = getDb()
  const { rows } = await db.execute<{ cloud_phone_id: string }>(orm.sql`
    with target as (
      select ${phone.cloudPhoneId} from ${phone}
      join ${lease} on ${lease.cloudPhoneId} = ${phone.cloudPhoneId}
      join ${schema.subscription} on ${schema.subscription.subscriptionId} = ${phone.subscriptionId}
      join ${host} on ${host.slug} = ${phone.hostSlug}
      where ${lease.cloudLeaseId} = ${n} and ${phone.orgId} = ${orgId} and ${host.environment} = ${environment()}
        and ${phone.state} = 'running' and ${schema.subscription.status} in (${allowedStatuses})
      for update of ${phone}
    ), holder as (
      update ${lease} set last_used_at = now(), last_command = ${action},
        ended_at = ${action === 'shutdown' ? orm.sql`now()` : orm.sql`null`}
      where ${lease.cloudLeaseId} = ${n} and ${lease.cloudPhoneId} in (select cloud_phone_id from target) and ${liveLease}
      returning ${lease.cloudPhoneId}
    )
    update ${phone} set state = 'stopping', state_changed_at = now(), updated_at = now()
    where ${phone.cloudPhoneId} in (select cloud_phone_id from holder)
    returning ${phone.cloudPhoneId}`)
  const phoneId = rows[0]?.cloud_phone_id
  if (!phoneId) return 'invalid'
  if (action === 'shutdown') {
    waitUntil(advance(phoneId))
    return 'stopping'
  }

  // Drive the same transitions as the cron. A disconnected caller leaves no local job.
  const deadline = Date.now() + DEFAULT_START_WAIT_S * SECOND_MS
  while (!signal.aborted && Date.now() < deadline) {
    const work = advance(phoneId)
    waitUntil(work)
    const progress = await untilDeadline(work, deadline)
    if (progress?.lost) return 'lost'
    const [current] = await db.select({ state: phone.state }).from(phone)
      .innerJoin(lease, orm.eq(lease.cloudPhoneId, phone.cloudPhoneId))
      .where(orm.and(orm.eq(lease.cloudLeaseId, n), liveLease))
    if (!current) return 'invalid'
    if (current.state === 'running') return 'running'
    await sleep({ ms: ACQUIRE_POLL_MS, signal })
  }
  return 'pending'
}

export type RestartResult = { phoneId: string; state: PhoneState }

/** Operator update (scripts/cloud-host.ts restart): these running phones of host `slug` stop and
 *  boot again on the host's installed release. A leased phone keeps its lease and starts again
 *  (rule 8); an idle one stays stopped until its next acquire. Waits until each settles. */
export async function restartPhones({ slug, phoneIds, signal }: { slug: string; phoneIds: string[]; signal: AbortSignal }): Promise<RestartResult[]> {
  if (!phoneIds.length) return []
  const db = getDb()
  const rows = await db.update(phone)
    .set({ state: 'stopping', stateChangedAt: orm.sql`now()`, updatedAt: new Date() })
    .where(orm.and(
      orm.eq(phone.hostSlug, slug), orm.inArray(phone.cloudPhoneId, phoneIds), orm.eq(phone.state, 'running'),
      orm.inArray(phone.hostSlug, db.select({ slug: host.slug }).from(host).where(orm.eq(host.environment, environment()))),
    ))
    .returning({ phoneId: phone.cloudPhoneId })
  const deadline = Date.now() + DEFAULT_START_WAIT_S * SECOND_MS
  return Promise.all(rows.map(async ({ phoneId }): Promise<RestartResult> => {
    while (!signal.aborted && Date.now() < deadline) {
      await untilDeadline(advance(phoneId), deadline)
      const [current] = await db.select({ state: phone.state }).from(phone).where(orm.eq(phone.cloudPhoneId, phoneId))
      if (current?.state === 'running' || current?.state === 'stopped') return { phoneId, state: current.state }
      await sleep({ ms: ACQUIRE_POLL_MS, signal })
    }
    const [current] = await db.select({ state: phone.state }).from(phone).where(orm.eq(phone.cloudPhoneId, phoneId))
    return { phoneId, state: current?.state ?? 'stopped' }
  }))
}

/** A live lease whose phone is stopping or starting: a restart, by its holder or an update. */
export async function leaseRestarting({ orgId, n }: { orgId: string; n: number }): Promise<boolean> {
  const { rows } = await getDb().execute<{ n: number }>(orm.sql`
    select ${lease.cloudLeaseId} as n from ${lease}
    join ${phone} on ${phone.cloudPhoneId} = ${lease.cloudPhoneId}
    join ${host} on ${host.slug} = ${phone.hostSlug}
    where ${lease.cloudLeaseId} = ${n} and ${phone.orgId} = ${orgId} and ${host.environment} = ${environment()}
      and ${liveLease} and ${phone.state} in ('stopping', 'starting')`)
  return rows.length > 0
}

/** The running phone of a live lease of this org, in one statement; it restarts the idle timeout.
 *  Another org's number, an ended subscription or a stopped VM all answer null. */
export async function useLease({ orgId, n, command }: { orgId: string; n: number; command: string }): Promise<LeaseTarget | null> {
  const { rows } = await getDb().execute<{ cloud_phone_id: string; template: string; address: string; expires: string }>(orm.sql`
    update ${lease} set last_used_at = now(), last_command = ${command}
    from ${leasedPhone}
    join ${host} on ${host.slug} = ${phone.hostSlug}
    where ${runningLease({ orgId, n })} and ${host.environment} = ${environment()}
    returning ${phone.cloudPhoneId}, ${phone.template}, ${host.address},
      extract(epoch from ${lease.lastUsedAt}) + ${lease.idleTimeoutS} as expires`)
  const row = rows.at(0)
  return row ? { phoneId: row.cloud_phone_id, template: row.template, address: row.address, expiresAt: Number(row.expires) * SECOND_MS } : null
}

const leasedPhone = orm.sql`${phone}
  join ${schema.subscription} on ${schema.subscription.subscriptionId} = ${phone.subscriptionId}`

function runningLease({ orgId, n }: { orgId: string; n: number }) {
  return orm.sql`${lease.cloudLeaseId} = ${n} and ${lease.cloudPhoneId} = ${phone.cloudPhoneId} and ${phone.orgId} = ${orgId}
    and ${liveLease} and ${phone.state} = 'running' and ${schema.subscription.status} in (${allowedStatuses})`
}

/** Recheck access after an export without extending the lease again. */
export async function canReadLease({ orgId, n }: { orgId: string; n: number }): Promise<boolean> {
  const { rows } = await getDb().execute<{ allowed: number }>(orm.sql`
    select 1 as allowed from ${leasedPhone}
    join ${host} on ${host.slug} = ${phone.hostSlug}
    cross join ${lease}
    where ${runningLease({ orgId, n })} and ${host.environment} = ${environment()}`)
  return rows.length > 0
}

// ── moving phones forward ──

type Progress = {
  /** The phone's host answered its status call. */
  answered: boolean
  /** The host's last error for this phone, or a failed call. */
  error?: string
  /** The host no longer has a VM that ran (scheduler.ts rule 5). */
  lost?: true
}

/** One advance per phone at a time in this isolate: an acquire's poll joins the one its
 *  waitUntil started. The cron runs in another isolate; the host refuses its overlapping calls. */
const advancing = new Map<string, Promise<Progress>>()

/** Reads the phone, asks its host, and takes the next step (scheduler.ts reconcile). */
function advance(phoneId: string, { acquiring = false } = {}): Promise<Progress> {
  const running = advancing.get(phoneId)
  if (running) return running
  const work = (async (): Promise<Progress> => {
    const signal = AbortSignal.timeout(ADVANCE_TIMEOUT_MS)
    const db = getDb()
    const row = await db.query.cloudPhone.findFirst({ where: { cloudPhoneId: phoneId }, with: { host: true } })
    if (!row?.host || row.host.environment !== environment() || (acquiring && provisioning(row))) return { answered: false }
    const status = await pollHost({ db, row: row.host, signal })
    if (status instanceof Error) return { answered: false, error: status.message }
    return { answered: true, ...await step({ db, row, hostRow: row.host, status, signal }) }
  })().catch((cause) => {
    captureException(cause, { tags: { handler: 'cloud.advance' } })
    return { answered: false, error: cause instanceof Error ? cause.message : String(cause) }
  }).finally(() => advancing.delete(phoneId))
  advancing.set(phoneId, work)
  return work
}

/** The host reports the number of phones its disk can support, up to eight. */
async function pollHost({ db, row, signal }: { db: Db; row: HostRow; signal: AbortSignal }): Promise<HostStatus | HostError> {
  const status = await hostAt(row.address).status({ signal: AbortSignal.any([signal, AbortSignal.timeout(POLL_TIMEOUT_MS)]) })
  if (status instanceof Error) return status
  await db.update(host).set({ lastSeenAt: orm.sql`now()`, slots: status.slots }).where(orm.eq(host.slug, row.slug))
  return status
}

/** reconcile() for one phone, read before its host's report. The row is written only if it is
 *  still as read, and the host call is made only after that write. */
async function step({ db, row, hostRow, status, signal }: {
  db: Db; row: typeof schema.cloudPhone.$inferSelect; hostRow: HostRow; status: HostStatus; signal: AbortSignal
}): Promise<Omit<Progress, 'answered'>> {
  const report = status.phones.find((p) => p.id === row.cloudPhoneId)
  const leased = row.state === 'stopping' && report?.state === 'stopped' &&
    (await db.select({ n: lease.cloudLeaseId }).from(lease).where(orm.and(orm.eq(lease.cloudPhoneId, row.cloudPhoneId), liveLease)).limit(1)).length > 0
  const next = reconcile({ phone: { state: row.state, ran: row.firstRunAt !== null, leased }, report })
  const lost = next.lost ? { lost: true as const, error: `${hostRow.slug} no longer has this phone` } : {}
  if (!next.state && !next.ran && !next.call) return { error: report?.error, ...lost }
  const written = await db.update(phone)
    .set({
      updatedAt: new Date(),
      ...(next.state ? { state: next.state, stateChangedAt: orm.sql`now()` } : {}),
      ...(next.ran ? { firstRunAt: orm.sql`now()` } : {}),
    })
    .where(orm.and(
      orm.eq(phone.cloudPhoneId, row.cloudPhoneId), orm.eq(phone.state, row.state), orm.eq(phone.hostSlug, hostRow.slug),
      // Also claims the step: of two advances that read the same row, one sends the host call.
      // Milliseconds, as the row was read into a Date.
      orm.sql`date_trunc('milliseconds', ${phone.updatedAt}) = ${row.updatedAt}`,
    ))
    .returning()
  // Someone else moved or claimed the phone since it was read: their step wins.
  if (!written.length) return {}
  if (next.endLeases) await db.update(lease).set({ endedAt: orm.sql`now()` }).where(orm.and(orm.eq(lease.cloudPhoneId, row.cloudPhoneId), orm.isNull(lease.endedAt)))
  // Reported once, when the row leaves its old state; the admin page keeps showing it.
  if (next.lost) captureException(new Error(`host ${hostRow.slug} lost cloud phone ${row.cloudPhoneId}`), { tags: { handler: 'cloud.lost' } })
  if (!next.call) return { error: report?.error, ...lost }

  const client = hostAt(hostRow.address)
  const phoneId = row.cloudPhoneId
  const exitId = next.call === 'start' ? bootExit({
    override: row.exitId, installed: status.exits,
    exits: await db.query.cloudExit.findMany({ where: { hostSlug: hostRow.slug } }),
  }) : undefined
  if (exitId instanceof Error) {
    captureException(exitId, { tags: { handler: 'cloud.bootExit', host: hostRow.slug, phone: phoneId } })
    return { error: exitId.message }
  }
  const result = next.call === 'start'
    ? await client.start({ phoneId, template: row.template, create: row.firstRunAt === null, exitId, signal })
    : await client.stop({ phoneId, hibernate: !(await bootsAgain({ db, phoneId })), signal })
  if (result instanceof Error) {
    // A targeted start can also return 409 if its exit changed after the status check.
    if (result.status !== HTTP_CONFLICT || exitId) captureException(result, { tags: { handler: `cloud.${next.call}` } })
    return { error: result.message }
  }
  if (next.call === 'start') trackEvent('cloud_phone_started', { org_id: row.orgId, cloud_phone_id: phoneId })
  return {}
}

/** A stop that must boot the phone: a restart (its lease lives on, by its holder or an operator
 *  update) or the tenant's last power command. Any other stop keeps the phone's state on the host,
 *  so its next start continues in seconds with its apps open. */
async function bootsAgain({ db, phoneId }: { db: Db; phoneId: string }): Promise<boolean> {
  const [last] = await db.select({ live: orm.sql<boolean>`${liveLease}`, command: lease.lastCommand }).from(lease)
    .where(orm.eq(lease.cloudPhoneId, phoneId)).orderBy(orm.desc(lease.cloudLeaseId)).limit(1)
  return !!last && (last.live || last.command === 'restart' || last.command === 'shutdown')
}

/** Every minute: asks each host of this environment for its status, then moves every phone
 *  pinned to one (start, stop, crash). */
export async function runFleetCron(): Promise<{ hosts: number; online: number; phones: number }> {
  const signal = AbortSignal.timeout(CRON_TIMEOUT_MS)
  const db = getDb()
  const hosts = await db.query.cloudHost.findMany({ where: { environment: environment() } })
  // Rows first, reports second: a report is never older than the row it is compared with.
  const phones = hosts.length ? await db.query.cloudPhone.findMany({ where: { hostSlug: { in: hosts.map((h) => h.slug) } }, orderBy: { cloudPhoneId: 'asc' } }) : []
  const statuses = new Map(await Promise.all(hosts.map(async (h) => [h.slug, await pollHost({ db, row: h, signal })] as const)))
  for (const row of phones) {
    // Fulfillment checks cancellation before it advances a first start.
    if (provisioning(row) && row.state !== 'stopping') continue
    const hostRow = hosts.find((h) => h.slug === row.hostSlug)!
    const status = statuses.get(hostRow.slug)
    if (!status || status instanceof Error) continue
    await step({ db, row, hostRow, status, signal })
  }
  const online = [...statuses.values()].filter((s) => !(s instanceof Error)).length
  // After the host polls above, so placement sees fresh last_seen_at and slots.
  await fulfillCloudPhones(statuses).catch((cause) => captureException(cause, { tags: { handler: 'cloud.fulfill' } }))
  return { hosts: hosts.length, online, phones: phones.length }
}

// ── new orders (paid_at set): queue, first start, ready ──
//
//   payment, cron ──> fulfillCloudPhones() ──> allocate(): oldest paid first, a pin per host slot
//                                          └─> per unready pinned phone: start, advance(), confirmReady()
//
// A pin is permanent (stopped phones keep their disk), so a host takes at most `slots` pinned
// phones. Acquire never places a new order (decide() rejects it until ready_at).

/** Pinned phones per host, every state: each one owns a slot forever. */
async function pinCounts(tx: Pick<Db, 'select'>, slugs: string[]): Promise<Map<string, number>> {
  if (!slugs.length) return new Map()
  const rows = await tx.select({ slug: phone.hostSlug, n: orm.count() }).from(phone)
    .where(orm.inArray(phone.hostSlug, slugs)).groupBy(phone.hostSlug)
  return new Map(rows.map((r) => [r.slug!, Number(r.n)]))
}

const paidOrder = (db: Db) => orm.and(
  orm.isNotNull(phone.paidAt), orm.isNull(phone.readyAt), orm.eq(phone.environment, environment()),
  orm.inArray(phone.subscriptionId, db.select({ id: schema.subscription.subscriptionId }).from(schema.subscription)
    .where(orm.inArray(schema.subscription.status, [...CLOUD_PHONE_ALLOWED_STATUSES]))),
)

type HostReports = Map<string, HostStatus | HostError>

/** Lock orders in payment order, then hosts as in decide(). Never pin without a fresh report
 *  that confirms the phone's template is installed. */
async function allocate(db: Db, reports: HostReports) {
  const newlyQueued = await db.transaction(async (tx) => {
    const queued = await tx.select({ id: phone.cloudPhoneId, template: phone.template }).from(phone)
      .where(orm.and(paidOrder(db), orm.isNull(phone.hostSlug)))
      .orderBy(phone.paidAt, phone.cloudPhoneId)
      .for('update', { of: phone })
    if (!queued.length) return []
    const hosts = await tx.select().from(host).where(orm.eq(host.environment, environment())).orderBy(host.slug).for('update')
    const clock = (await tx.execute<{ now: Date }>(orm.sql`select now() as now`)).rows[0]!
    const nowMs = new Date(clock.now).getTime()
    const active = hosts.filter((h) => h.status === 'active')
    const usable = active.filter((h) => isOnline(h, nowMs))
    const pins = await pinCounts(tx, usable.map((h) => h.slug))
    const free = new Map(usable.map((h) => [h.slug, h.slots - (pins.get(h.slug) ?? 0)]))
    const left: string[] = []
    for (const { id, template } of queued) {
      const best = [...free].filter(([slug, n]) => {
        const report = reports.get(slug)
        return n > 0 && report && !(report instanceof Error) && report.templates.includes(template)
      }).sort((a, b) => b[1] - a[1]).at(0)
      if (!best) {
        left.push(id)
        continue
      }
      free.set(best[0], best[1] - 1)
      // Pinned and asked to start: from here advance() and reconcile() drive it like any phone.
      await tx.update(phone).set({ hostSlug: best[0], state: 'starting', stateChangedAt: orm.sql`now()`, updatedAt: new Date() })
        .where(orm.and(orm.eq(phone.cloudPhoneId, id), orm.isNull(phone.hostSlug)))
    }
    // An outage or a missing template is not proof that we need another Mac.
    const full = active.every((h) => {
      const report = reports.get(h.slug)
      return report && !(report instanceof Error) && (free.get(h.slug) ?? Infinity) <= 0
    })
    if (!left.length) return []
    const changed = await tx.update(phone).set({ queuedAt: full ? orm.sql`now()` : null, updatedAt: new Date() })
      .where(orm.and(orm.inArray(phone.cloudPhoneId, left), full ? orm.isNull(phone.queuedAt) : orm.isNotNull(phone.queuedAt)))
      .returning({ id: phone.cloudPhoneId })
    return full ? changed : []
  })
  for (const { id } of newlyQueued) notifyProvisioning({ phoneId: id, state: 'queued' })
}

/** Only a responsive guest can trigger a ready email. */
async function confirmReady(db: Db, phoneId: string) {
  const row = await db.query.cloudPhone.findFirst({ where: { cloudPhoneId: phoneId }, with: { host: true } })
  if (!row?.host || row.state !== 'running' || row.host.environment !== environment() || !provisioning(row)) return
  const info = await hostAt(row.host.address).phone(phoneId).info({ signal: AbortSignal.timeout(POLL_TIMEOUT_MS) })
  if (info instanceof Error) {
    captureException(info, { tags: { handler: 'cloud.confirmReady' } })
    return
  }
  const [marked] = await db.update(phone).set({ readyAt: orm.sql`now()`, updatedAt: new Date() })
    .where(orm.and(orm.eq(phone.cloudPhoneId, phoneId), paidOrder(db), orm.eq(phone.state, 'running')))
    .returning({ id: phone.cloudPhoneId })
  if (marked) notifyProvisioning({ phoneId, state: 'ready' })
}

/** Moves every paid order of this environment toward ready: places queued ones, restarts a first
 *  start that fell back to stopped, stops one whose subscription ended before it was ready, and
 *  confirms the guest. Safe to repeat and to run concurrently (compare-and-set everywhere).
 *  Called right after payment and by the minute cron. */
export async function fulfillCloudPhones(reports?: HostReports): Promise<void> {
  const db = getDb()
  const orders = await db.select({ hostSlug: phone.hostSlug, status: schema.subscription.status })
    .from(phone).leftJoin(schema.subscription, orm.eq(phone.subscriptionId, schema.subscription.subscriptionId))
    .where(orm.and(
      orm.eq(phone.environment, environment()), orm.isNotNull(phone.paidAt), orm.isNull(phone.readyAt),
      orm.or(orm.inArray(schema.subscription.status, [...CLOUD_PHONE_ALLOWED_STATUSES]), orm.inArray(phone.state, ['starting', 'running'])),
    ))
  if (!orders.length) return
  if (orders.some((row) => !row.hostSlug && isCloudPhoneAllowed(row.status))) {
    if (!reports) {
      const hosts = await db.query.cloudHost.findMany({ where: { environment: environment(), status: 'active' } })
      const signal = AbortSignal.timeout(POLL_TIMEOUT_MS)
      reports = new Map(await Promise.all(hosts.map(async (row) => [row.slug, await pollHost({ db, row, signal })] as const)))
    }
    await allocate(db, reports)
  }
  // A host crash or a failed first start leaves a pinned order stopped: ask for its start again.
  await db.update(phone).set({ state: 'starting', stateChangedAt: orm.sql`now()`, updatedAt: new Date() })
    .where(orm.and(paidOrder(db), orm.isNotNull(phone.hostSlug), orm.eq(phone.state, 'stopped')))
  // Cancellation frees runtime only. The pin stays, and a renewal starts it again.
  const canceled = await db.update(phone).set({ state: 'stopping', stateChangedAt: orm.sql`now()`, updatedAt: new Date() })
    .where(orm.and(
      orm.isNotNull(phone.paidAt), orm.isNull(phone.readyAt), orm.eq(phone.environment, environment()),
      orm.isNotNull(phone.hostSlug), orm.inArray(phone.state, ['starting', 'running']),
      orm.notInArray(phone.cloudPhoneId, db.select({ id: phone.cloudPhoneId }).from(phone).where(paidOrder(db))),
    ))
    .returning({ id: phone.cloudPhoneId })
  const pending = await db.select({ id: phone.cloudPhoneId }).from(phone)
    .where(orm.and(paidOrder(db), orm.isNotNull(phone.hostSlug)))
  const ids = [...new Set([...canceled.map((c) => c.id), ...pending.map((p) => p.id)])]
  await Promise.all(ids.map(async (id) => {
    const progress = await advance(id)
    if (progress.answered && !progress.lost) await confirmReady(db, id)
  }))
}

// ── operator (scripts/cloud-host.ts through admin.ts) ──

export type HostView = { slug: string; address: string; slots: number; status: 'active' | 'draining'; online: boolean; lastSeenAt: number | null; running: number; stopped: number }

export async function listHosts(): Promise<HostView[]> {
  const rows = await getDb().query.cloudHost.findMany({ where: { environment: environment() }, orderBy: { slug: 'asc' }, with: { phones: true } })
  const now = Date.now()
  return rows.map((row) => ({
    slug: row.slug, address: row.address, slots: row.slots, status: row.status, online: isOnline(row, now), lastSeenAt: row.lastSeenAt?.getTime() ?? null,
    running: row.phones.filter((p) => p.state !== 'stopped').length, stopped: row.phones.filter((p) => p.state === 'stopped').length,
  }))
}

/** Adds or changes a host of this environment, then asks it for its status once. A new host has
 *  0 slots until it answers. */
export async function setHost({ slug, address, status }: { slug: string; address: string; status: 'active' | 'draining' }): Promise<HostView[] | Error> {
  const [row] = await getDb().insert(host).values({ slug, environment: environment(), address, slots: 0, status })
    .onConflictDoUpdate({ target: host.slug, set: { address, status }, setWhere: orm.eq(host.environment, environment()) })
    .returning()
  if (!row) return new Error(`host ${slug} belongs to another environment`)
  // An unreachable host is added anyway: the list shows it offline.
  const answer = await pollHost({ db: getDb(), row, signal: AbortSignal.timeout(POLL_TIMEOUT_MS) })
  if (answer instanceof Error) console.warn(`host ${slug} did not answer: ${answer.message}`)
  return listHosts()
}

/** Refused while any phone is pinned to it: its disk holds their only copy (the FK restricts it too). */
export async function removeHost({ slug }: { slug: string }): Promise<{ ok: true } | { ok: false; detail: string }> {
  const db = getDb()
  const pinned = await db.query.cloudPhone.findMany({ where: { hostSlug: slug } })
  if (pinned.length) return { ok: false, detail: `${slug} holds ${pinned.length} cloud ${pinned.length === 1 ? 'phone' : 'phones'} (${pinned.map((p) => p.cloudPhoneId).join(', ')}): phones never move, so it stays until they are deleted. Drain it to stop new phones landing there.` }
  if (await db.query.cloudExit.findFirst({ where: { hostSlug: slug, environment: environment() } })) {
    return { ok: false, detail: `Retire the exits on ${slug} first.` }
  }
  await db.delete(host).where(orm.and(orm.eq(host.slug, slug), orm.eq(host.environment, environment())))
  return { ok: true }
}

/** Undo the first declaration only while the host still serves its legacy route. */
export async function rollbackExit({ slug, exitId, signal }: { slug: string; exitId: string; signal: AbortSignal }) {
  const db = getDb()
  const scope = environment()
  const row = await db.query.cloudHost.findFirst({ where: { slug, environment: scope } })
  if (!row) return new Error('Host not found in this environment.')
  const status = await hostAt(row.address).status({ signal: AbortSignal.any([signal, AbortSignal.timeout(POLL_TIMEOUT_MS)]) })
  if (status instanceof Error || status.host !== slug || status.exits !== undefined) return new Error('Cannot confirm a live legacy host. Keep the declaration and repair setup.')
  return db.transaction(async (tx) => {
    // Serialize with cloud-exits.ts declare. The row lock also excludes new phone assignments.
    await tx.execute(orm.sql`select pg_advisory_xact_lock(hashtext('cloud-exits'), hashtext(${scope}))`)
    const exit = schema.cloudExit
    const rows = await tx.select().from(exit).where(orm.and(orm.eq(exit.hostSlug, slug), orm.eq(exit.environment, scope))).for('update')
    const first = rows[0]
    if (rows.length !== 1 || !first || first.id !== exitId || !first.isDefault || first.unit !== 77) {
      return new Error('Only the first and sole default exit can be rolled back.')
    }
    if (await tx.query.cloudPhone.findFirst({ where: { exitId } })) return new Error('Clear phone overrides first.')
    await tx.delete(exit).where(orm.eq(exit.id, exitId))
    return { ok: true }
  })
}

/** Changes the desired exit only. A running phone keeps its route until its next boot. */
export async function setPhoneExit({ phoneId, exitId }: { phoneId: string; exitId: string | null }) {
  const db = getDb()
  const exit = schema.cloudExit
  const [updated] = await db.update(phone).set({ exitId, updatedAt: new Date() }).where(orm.and(
    orm.eq(phone.cloudPhoneId, phoneId),
    orm.inArray(phone.hostSlug, db.select({ slug: exit.hostSlug }).from(exit).where(orm.and(
      orm.eq(exit.environment, environment()), exitId === null ? orm.eq(exit.isDefault, true) : orm.eq(exit.id, exitId),
    ))),
  )).returning({ phoneId: phone.cloudPhoneId, exitId: phone.exitId })
  return updated
}

/** Rows of the admin fleet page (admin-view.ts): this environment's hosts, every phone (also unpaid)
 *  with its live lease and idle time, the latest lease activity, and each org's emails. */
export async function readFleet(): Promise<FleetRows> {
  const db = getDb()
  // Ordered by its newest event: its end (release, or the idle expiry if that came first) once
  // passed, else when it was acquired. A crashed VM ends expired leases late; their expiry counts.
  const endedAt = orm.sql`least(coalesce(${lease.endedAt}, 'infinity'), ${lease.lastUsedAt} + ${lease.idleTimeoutS} * interval '1 second')`
  const activity = orm.sql`case when ${endedAt} <= now() then ${endedAt} else ${lease.createdAt} end`
  const [hosts, phones, live, recent, exits] = await Promise.all([
    db.query.cloudHost.findMany({ where: { environment: environment() }, orderBy: { slug: 'asc' } }),
    db.select({ phone, subscriptionStatus: schema.subscription.status, idleSince: idleSince() })
      .from(phone)
      .leftJoin(schema.subscription, orm.eq(schema.subscription.subscriptionId, phone.subscriptionId))
      .orderBy(phone.cloudPhoneId),
    db.select().from(lease).where(liveLease),
    db.select().from(lease).orderBy(orm.desc(activity)).limit(RECENT_LEASES),
    db.query.cloudExit.findMany({ where: { environment: environment() }, orderBy: { id: 'asc' } }),
  ])
  const orgIds = [...new Set(phones.map((p) => p.phone.orgId))]
  const members = orgIds.length ? await db.query.orgMember.findMany({ where: { orgId: { in: orgIds } }, orderBy: { createdAt: 'asc' }, with: { user: true } }) : []
  const leaseRow = (row: LeaseRow): FleetLeaseRow => ({
    n: row.cloudLeaseId, phoneId: row.cloudPhoneId, label: row.label, reason: row.reason, idleTimeoutS: row.idleTimeoutS, lastCommand: row.lastCommand,
    createdAt: row.createdAt.getTime(), lastUsedAt: row.lastUsedAt.getTime(), endedAt: row.endedAt?.getTime() ?? null,
  })
  return {
    environment: environment(),
    exits,
    hosts: hosts.map((h) => ({ slug: h.slug, address: h.address, slots: h.slots, status: h.status, lastSeenAt: h.lastSeenAt?.getTime() ?? null })),
    phones: phones.map(({ phone: p, subscriptionStatus, idleSince }) => ({
      phoneId: p.cloudPhoneId, name: p.name, orgId: p.orgId, state: p.state, hostSlug: p.hostSlug, exitId: p.exitId, ran: p.firstRunAt !== null,
      stateChangedAt: p.stateChangedAt.getTime(), createdAt: p.createdAt.getTime(), subscriptionId: p.subscriptionId, subscriptionStatus, idleSince: idleSince ? new Date(idleSince).getTime() : null,
    })),
    liveLeases: live.map(leaseRow),
    recentLeases: recent.map(leaseRow),
    orgs: orgIds.map((orgId) => ({ orgId, emails: members.filter((m) => m.orgId === orgId).flatMap((m) => (m.user ? [m.user.email] : [])) })),
  }
}

/** Every phone's runtime columns, for debugging a decision. */
export async function listFleetPhones() {
  const rows = await getDb().query.cloudPhone.findMany({ where: { subscriptionId: { isNotNull: true } }, orderBy: { cloudPhoneId: 'asc' } })
  return rows.map(({ cloudPhoneId, orgId, state, hostSlug, exitId, firstRunAt, stateChangedAt }) => ({ cloudPhoneId, orgId, state, hostSlug, exitId, firstRunAt, stateChangedAt }))
}

function describeHolder(row: LeaseRow): string {
  return `${row.label ? `"${row.label}"` : 'an unlabeled client'} for "${row.reason}"`
}

/** The promise's value, or undefined when the deadline passes first (the work goes on). */
async function untilDeadline<T>(promise: Promise<T>, deadline: number): Promise<T | undefined> {
  const done = new AbortController()
  const timeout = sleep({ ms: Math.max(0, deadline - Date.now()), signal: done.signal }).then(() => undefined)
  try {
    return await Promise.race([promise, timeout])
  } finally {
    done.abort()
  }
}

function sleep({ ms, signal }: { ms: number; signal: AbortSignal }): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    if (signal.aborted) return done()
    signal.addEventListener('abort', done, { once: true })
  })
}
