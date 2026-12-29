// Host reports and inventory stream separately. Only the combined check can say "All good".
// LiveStatus reloads it every 15 s while the tab is visible.

import { Suspense, use, type ReactNode } from 'react'
import type { loadFleetPage } from '../cloud/admin.ts'
import { Head, Link, router } from 'spiceflow/react'
import {
  formatDisk, formatDuration, formatGiB, shortPhoneId, toGiB,
  type FleetHost, type FleetPhone, type FleetProblem, type FleetView, type LeaseEvent,
} from '../cloud/admin-view.ts'
import { isCloudPhoneAllowed } from '../lib/billing.ts'
import { cn } from '../lib/utils.ts'
import { LiveStatus } from './account-client.tsx'

const SECOND_MS = 1_000
/** The minute cron is late after this: hosts go offline at 3 min (scheduler HOST_ONLINE_MS). */
const CRON_LATE_MS = 2 * 60_000
/** Meter bars turn amber above these shares. */
const MEMORY_WARN_SHARE = 0.9
const CPU_WARN_SHARE = 0.85
const DISK_WARN_SHARE = 0.9
/** An unpaid phone older than this: its checkout was abandoned, or the Stripe webhook is missing. */
const UNPAID_WARN_MS = 5 * 60_000
const RECENT_LEASES = 8
const PHONE_COLUMNS = 'md:grid-cols-[minmax(0,1.3fr)_minmax(0,0.5fr)_minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1.5fr)]'
const LABEL = 'text-xs text-muted-foreground'

type FleetData = ReturnType<typeof loadFleetPage>
type Tone = 'good' | 'warn' | 'bad' | 'muted'

const TONE_TEXT: Record<Tone, string> = {
  good: 'text-emerald-700 dark:text-emerald-400',
  warn: 'text-amber-700 dark:text-amber-400',
  bad: 'text-red-600 dark:text-red-400',
  muted: 'text-muted-foreground',
}
const TONE_DOT: Record<Tone, string> = { good: 'bg-emerald-500', warn: 'bg-amber-500', bad: 'bg-red-500', muted: 'bg-muted-foreground/40' }

export function FleetPage({ environment, at, recent, live, health }: FleetData) {
  return (
    <div className='min-h-screen bg-background text-sm text-foreground antialiased'>
      <Head>
        <Head.Title>Cloud fleet</Head.Title>
        <Head.Meta name='robots' content='noindex' />
      </Head>
      <nav className='border-b border-border'>
        <div className='mx-auto flex max-w-5xl flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3 sm:px-8'>
          <Link href='/dashboard' className='font-semibold tracking-tight'>ghosthand</Link>
          <span className='text-muted-foreground/50'>/</span>
          <span className='font-medium'>Cloud fleet</span>
          <span className='rounded border border-border px-1.5 text-xs text-muted-foreground'>{environment}</span>
          <div className='ml-auto flex items-center gap-3 text-xs text-muted-foreground'>
            <LiveStatus at={at} />
            <Link href={router.href('/admin/invites')} className='underline-offset-2 hover:text-foreground hover:underline'>Invites</Link>
            <a href='/api/cloud-admin/view' className='underline-offset-2 hover:text-foreground hover:underline'>JSON</a>
          </div>
        </div>
      </nav>

      <main className='mx-auto flex max-w-5xl flex-col gap-8 px-5 py-6 sm:px-8'>
        <Suspense fallback={<p role='status'>Checking fleet health…</p>}>
          <Health health={health} />
        </Suspense>
        <Suspense fallback={<p role='status'>Loading hosts and phones…</p>}>
          <LiveFleet live={live} />
        </Suspense>
        <Suspense fallback={<p role='status'>Loading Mullvad accounts…</p>}>
          <VpnAccounts health={health} />
        </Suspense>
        <Suspense fallback={<p role='status'>Loading recent leases…</p>}>
          <RecentLeases recent={recent} at={at} />
        </Suspense>
      </main>
    </div>
  )
}

function Health({ health }: Pick<FleetData, 'health'>) {
  const { problems } = use(health)
  const critical = problems.some((p) => p.severity === 'critical')
  const tone: Tone = !problems.length ? 'good' : critical ? 'bad' : 'warn'
  return (
    <>
      <h1 className='flex items-center gap-2.5 text-2xl font-semibold tracking-tight'>
        <span className={cn('size-2.5 rounded-full', TONE_DOT[tone])} />
        {problems.length ? `${problems.length} ${problems.length === 1 ? 'problem' : 'problems'}` : 'All good'}
      </h1>
      {problems.length ? <Problems problems={problems} /> : null}
    </>
  )
}

function LiveFleet({ live }: Pick<FleetData, 'live'>) {
  const fleet = use(live)
  const { totals, cron, at } = fleet
  const cronAge = cron.lastPollAt === null ? null : at - cron.lastPollAt
  const of = (value: number, total: number) => <>{value}<span className='text-muted-foreground'> / {total}</span></>
  return (
    <>
      <div className='grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 md:grid-cols-6'>
        <Stat label='Hosts online' tone={totals.online < totals.hosts ? 'bad' : undefined}>{of(totals.online, totals.hosts)}</Stat>
        <Stat label='Runtime slots used'>{of(totals.used, totals.slots)}</Stat>
        <Stat label='Leased now'>{totals.leased}</Stat>
        <Stat label='Starting or stopping' tone={totals.transitions ? 'warn' : undefined}>{totals.transitions}</Stat>
        <Stat label='Phones sold'>{totals.sold}{totals.pending ? <span className='text-sm text-muted-foreground'> +{totals.pending} unpaid</span> : null}</Stat>
        <Stat label='Cron polled' tone={cronAge === null || cronAge > CRON_LATE_MS ? 'warn' : undefined}>{cronAge === null ? 'never' : `${formatDuration(cronAge)} ago`}</Stat>
      </div>
      <Hosts fleet={fleet} />
      <Phones fleet={fleet} />
    </>
  )
}

function Problems({ problems }: { problems: FleetProblem[] }) {
  return (
    <Section title='Problems'>
      <div className='divide-y divide-border rounded-lg border border-border'>
        {problems.map((problem, i) => (
          <div key={i} className='flex gap-3 px-4 py-3'>
            <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', problem.severity === 'critical' ? 'bg-red-500' : 'bg-amber-500')} />
            <div className='flex min-w-0 flex-col gap-0.5'>
              <p className='leading-relaxed text-pretty'>{problem.detail}</p>
              <p className='font-mono text-xs text-muted-foreground'>{problem.severity} · {problem.code}</p>
            </div>
          </div>
        ))}
      </div>
    </Section>
  )
}

function Hosts({ fleet }: { fleet: FleetView }) {
  return (
    <Section
      title='Hosts'
      side={
        <div className='flex flex-wrap items-center gap-x-4 gap-y-1'>
          <Legend className={SLOT.leased}>leased</Legend>
          <Legend className={SLOT.idle}>running, no lease</Legend>
          <Legend className={SLOT.moving}>starting or stopping</Legend>
          <Legend className={SLOT.free}>not running</Legend>
        </div>
      }
    >
      {fleet.hosts.length
        ? fleet.hosts.map((host) => <HostCard key={host.slug} host={host} at={fleet.at} full={fleet.contention.full.includes(host.slug)} />)
        : <Empty>No hosts in {fleet.environment}. Add one with scripts/cloud-host.ts add.</Empty>}
    </Section>
  )
}

const SLOT = {
  leased: 'border-emerald-600 bg-emerald-500 text-white',
  idle: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-900 dark:text-emerald-200',
  moving: 'animate-pulse border-amber-500/60 bg-amber-500/15 text-amber-900 dark:text-amber-200',
  error: 'border-red-500/60 bg-red-500/15 text-red-900 dark:text-red-200',
  free: 'border-dashed border-muted-foreground/30 text-muted-foreground',
}

function slotClass(phone: FleetPhone): string {
  if (phone.report?.error) return SLOT.error
  if (phone.state !== 'running') return SLOT.moving
  return phone.lease ? SLOT.leased : SLOT.idle
}

function HostCard({ host, at, full }: { host: FleetHost; at: number; full: boolean }) {
  const report = host.report
  const machine = report?.machine
  const down = !report
  const tone: Tone = down || !host.online ? 'bad' : host.status === 'draining' ? 'muted' : full ? 'warn' : 'good'
  const holds = host.placed.length + host.stopped.length
  const leased = host.placed.filter((p) => p.lease).length
  const facts = [
    host.address,
    report ? `v${report.bundleVersion}` : null,
    machine?.uptimeS !== undefined ? `up ${formatDuration(machine.uptimeS * SECOND_MS)}` : null,
  ].filter(Boolean).join(' · ')
  return (
    <div className='flex flex-col gap-4 rounded-lg border border-border p-4'>
      <div className='flex flex-wrap items-start justify-between gap-x-4 gap-y-1'>
        <div className='flex flex-col gap-0.5'>
          <div className='flex items-center gap-2'>
            <span className={cn('size-2 rounded-full', TONE_DOT[tone])} />
            <span className='text-base font-semibold'>{host.slug}</span>
            {down ? <Tag tone='bad'>not answering</Tag> : !host.online ? <Tag tone='bad'>offline</Tag> : null}
            {full ? <Tag tone='warn'>full</Tag> : null}
            {host.status === 'draining' ? <Tag tone='muted'>draining</Tag> : null}
          </div>
          <span className='font-mono text-xs text-muted-foreground'>{facts}</span>
        </div>
        <span className='text-xs text-muted-foreground tabular-nums'>
          {host.lastSeenAt === null ? 'never polled' : `polled ${formatDuration(at - host.lastSeenAt)} ago`}
          {down ? '' : ` · answered in ${host.ms} ms`}
        </span>
      </div>

      {down ? (
        <p className='text-sm'>
          <span className={TONE_TEXT.bad}>{host.error}</span>
          {holds ? <span className='text-muted-foreground'>. Its disk holds the only copy of {holds} {holds === 1 ? 'phone' : 'phones'}: they start again when it is back.</span> : null}
        </p>
      ) : (
        <div className='flex flex-col gap-2'>
          <div className='grid gap-1.5' style={{ gridTemplateColumns: `repeat(${Math.max(host.slots, host.placed.length)}, minmax(0, 1fr))` }}>
            {host.placed.map((phone) => (
              <div
                key={phone.phoneId}
                title={`${phone.name} · ${phone.email ?? phone.orgId} · ${phone.state}${phone.lease ? ` · cloud:${phone.lease.n}` : ''}`}
                className={cn('flex h-9 items-center justify-center truncate rounded border px-1 text-xs font-medium', slotClass(phone))}
              >
                <span className='hidden truncate sm:inline'>{phone.name}</span>
              </div>
            ))}
            {Array.from({ length: Math.max(0, host.free) }, (_, i) => <div key={i} className={cn('h-9 rounded border', SLOT.free)} />)}
          </div>
          <p className='text-xs text-muted-foreground'>
            {host.placed.length} of {host.slots} runtime slots used · {leased} leased
            {' · '}{host.usable ? Math.max(0, host.free - host.stopped.length) : 0} slots for new orders
            {report?.vmMemoryBytes ? ` · ${formatGiB(report.vmMemoryBytes)} RAM per phone` : ''}
            {host.stopped.length ? ` · ${host.stopped.length} stopped on disk` : ''}
            {host.lost.length ? <span className={TONE_TEXT.bad}> · {host.lost.length} lost</span> : null}
          </p>
        </div>
      )}

      {machine && report ? (
        <div className='grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-3'>
          <Meter
            label='Memory (physical)'
            share={machine.usedBytes === undefined ? null : machine.usedBytes / machine.memoryBytes}
            warn={MEMORY_WARN_SHARE}
            value={machine.usedBytes === undefined ? '–' : <>{toGiB(machine.usedBytes)} <span className='text-muted-foreground'>/ {formatGiB(machine.memoryBytes)}</span></>}
          >
            <span className={cn(machine.pressure === 'warning' && TONE_TEXT.warn, machine.pressure === 'critical' && TONE_TEXT.bad)}>pressure {machine.pressure}</span>
            {host.footprintBytes !== null ? ` · phones ${formatGiB(host.footprintBytes)}` : ''}
            {machine.compressedBytes !== undefined ? ` · compressed ${formatGiB(machine.compressedBytes)}` : ''}
            {` · swap ${machine.swapUsedBytes === undefined ? '–' : formatGiB(machine.swapUsedBytes)}`}
          </Meter>
          <Meter
            label='CPU'
            share={machine.cpuUsage ?? null}
            warn={CPU_WARN_SHARE}
            value={machine.cpuUsage === undefined ? '–' : `${Math.round(machine.cpuUsage * 100)}%`}
          >
            {machine.cpuUsage !== undefined ? `${(machine.cpuUsage * machine.cores).toFixed(1)} of ${machine.cores} cores busy` : `${machine.cores} cores`}
            {machine.load1 !== undefined ? ` · load ${machine.load1.toFixed(1)}` : ''}
          </Meter>
          <Meter
            label='Disk'
            share={report.diskTotalBytes ? (report.diskTotalBytes - report.freeDiskBytes) / report.diskTotalBytes : null}
            warn={DISK_WARN_SHARE}
            value={report.diskTotalBytes
              ? <>{formatDisk(report.diskTotalBytes - report.freeDiskBytes)} <span className='text-muted-foreground'>/ {formatDisk(report.diskTotalBytes)}</span></>
              : '–'}
          >
            {formatDisk(report.freeDiskBytes)} free
          </Meter>
        </div>
      ) : null}
    </div>
  )
}

/** Every phone: state as the database and its host see it, and its lease or idle time. */
function Phones({ fleet }: { fleet: FleetView }) {
  return (
    <Section title='Phones'>
      {fleet.phones.length ? (
        <div className='divide-y divide-border rounded-lg border border-border'>
          <div className={cn('hidden gap-4 px-4 py-2 md:grid', PHONE_COLUMNS, LABEL)}>
            <span>Phone</span><span>Host</span><span>State</span><span>VPN exit</span><span>Lease</span>
          </div>
          {fleet.phones.map((phone) => <PhoneRow key={phone.phoneId} phone={phone} at={fleet.at} />)}
        </div>
      ) : <Empty>No phones yet.</Empty>}
    </Section>
  )
}

function PhoneRow({ phone, at }: { phone: FleetPhone; at: number }) {
  const unpaid = phone.subscriptionId === null
  const subscriptionOk = isCloudPhoneAllowed(phone.subscriptionStatus)
  const report = phone.report
  const stateTone: Tone = report?.error ? 'bad' : phone.state === 'running' ? 'good' : phone.state === 'stopped' ? 'muted' : 'warn'
  const missing = phone.ran && phone.host !== null && !report
  return (
    <div className={cn('grid grid-cols-1 gap-x-4 gap-y-1.5 px-4 py-3', PHONE_COLUMNS, unpaid && 'opacity-60')}>
      <div className='flex min-w-0 flex-col'>
        <span className='flex min-w-0 items-baseline gap-2'>
          <span className='truncate font-medium'>{phone.name}</span>
          <span className='shrink-0 font-mono text-xs text-muted-foreground' title={phone.phoneId}>{shortPhoneId(phone.phoneId)}</span>
        </span>
        <span className='flex min-w-0 items-center gap-2 text-xs text-muted-foreground'>
          <span className='truncate'>{phone.email ?? phone.orgId}</span>
          {unpaid
            ? <Tag tone={at - phone.createdAt > UNPAID_WARN_MS ? 'warn' : 'muted'}>unpaid {formatDuration(at - phone.createdAt)}</Tag>
            : !subscriptionOk ? <Tag tone={phone.subscriptionStatus === 'past_due' || phone.subscriptionStatus === 'incomplete' ? 'warn' : 'bad'}>{phone.subscriptionStatus ?? 'no subscription'}</Tag> : null}
        </span>
      </div>
      <div className='text-sm'>
        <span className='text-xs text-muted-foreground md:hidden'>on </span>
        {phone.host ?? <span className='text-muted-foreground'>–</span>}
      </div>
      <div className='flex min-w-0 flex-col'>
        <span className='flex items-center gap-2'>
          <span className={cn('size-2 shrink-0 rounded-full', TONE_DOT[stateTone], phone.state === 'starting' || phone.state === 'stopping' ? 'animate-pulse' : '')} />
          {phone.state}
          <span className='text-xs text-muted-foreground tabular-nums'>{formatDuration(at - phone.stateChangedAt)}</span>
        </span>
        <span className='text-xs text-muted-foreground'>
          {report
            ? report.state !== phone.state ? `host says ${report.state}` : 'host agrees'
            : missing ? <span className={TONE_TEXT.bad}>not reported by its host</span>
            : 'never started'}
        </span>
        {report?.footprintBytes ? (
          <span className='text-xs text-muted-foreground tabular-nums'>
            RAM {formatGiB(report.footprintBytes)}{report.cpuCores !== undefined ? ` · CPU ${report.cpuCores.toFixed(2)} cores` : ''}
          </span>
        ) : null}
        {report?.error ? <span className={cn('text-xs', TONE_TEXT.bad)}>{report.error}</span> : null}
      </div>
      <PhoneExit phone={phone} />
      <div className='flex min-w-0 flex-col'>
        <PhoneLease phone={phone} at={at} />
      </div>
    </div>
  )
}

function PhoneExit({ phone }: { phone: FleetPhone }) {
  const { desiredExit, observedExit, exitAssignment } = phone
  const health = observedExit?.health
  const healthLabel = {
    up: 'Up', unknown: 'Not verified', missing: 'Not reported', down: 'Down', stale: 'Check stale', 'wrong-country': 'Wrong country',
  } as const
  const tone: Tone = health === 'up' ? 'good' : health === 'down' || health === 'wrong-country' ? 'bad' : 'warn'
  return (
    <div className='flex min-w-0 flex-col gap-0.5 text-xs'>
      <span className='wrap-anywhere'>
        <span className={LABEL}>Desired: </span>
        {desiredExit ? `${desiredExit.country ? `${desiredExit.country} · ` : ''}${desiredExit.server}` : phone.host ? 'Unknown' : 'Not placed'}
      </span>
      <span className='wrap-anywhere'>
        <span className={LABEL}>Observed: </span>
        {observedExit
          ? `${observedExit.country ?? 'Country unknown'} · ${observedExit.relay ?? observedExit.id}`
          : exitAssignment === 'not-running' ? 'Not running' : 'Unknown'}
      </span>
      {observedExit ? (
        <span className='flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5'>
          <span className='font-mono wrap-anywhere' title={observedExit.checkedAt ?? undefined}>
            {observedExit.ip ? `${health === 'up' ? '' : 'Last IP: '}${observedExit.ip}` : 'IP unknown'}
          </span>
          {health ? <Tag tone={tone}>{healthLabel[health]}</Tag> : null}
        </span>
      ) : null}
      {exitAssignment === 'pending' ? <span className={TONE_TEXT.warn}>Change pending until restart</span> : null}
    </div>
  )
}

function VpnAccounts({ health }: Pick<FleetData, 'health'>) {
  const { accounts } = use(health)
  return (
    <Section title='Mullvad accounts' side='Device usage from the provider. Shared phone exits use one slot each.'>
      {accounts.length ? (
        <div className='divide-y divide-border rounded-lg border border-border'>
          {accounts.map((account) => {
            const { id, label, used, limit, usageStatus, expiryStatus, checkedAt, paidUntil, error, devices } = account
            return (
              <div key={id} className='grid gap-3 px-4 py-3 md:grid-cols-3'>
                <div className='flex min-w-0 flex-col gap-0.5'>
                  <span className='font-medium'>{label}</span>
                  <span className='flex flex-wrap items-baseline gap-x-1.5 text-xs text-muted-foreground'>
                    {used === null
                      ? `Usage unknown${limit > 0 ? ` · ${limit} device limit` : ''}`
                      : `${used}${limit > 0 ? ` / ${limit}` : ''} devices${usageStatus === 'current' ? '' : ' last reported'}`}
                    {usageStatus !== 'current' ? <Tag tone='warn'>{{ error: 'API error', stale: 'Stale', unknown: 'Unknown' }[usageStatus]}</Tag> : null}
                  </span>
                  <span className={LABEL}>API check: <UtcTime at={checkedAt} fallback='Never' /></span>
                  {error ? <span className={cn('wrap-anywhere text-xs', TONE_TEXT.warn)}>{error}</span> : null}
                </div>
                <div className='flex min-w-0 flex-col gap-0.5'>
                  <span className={LABEL}>{paidUntil && usageStatus !== 'current' ? 'Last reported paid until' : 'Paid until'}</span>
                  <span className='flex flex-wrap items-baseline gap-x-1.5 text-xs'>
                    <UtcTime at={paidUntil} fallback='Unknown' />
                    {expiryStatus === 'expired' ? <Tag tone='bad'>Expired</Tag> : null}
                    {expiryStatus === 'expiring' ? <Tag tone='warn'>Expires soon</Tag> : null}
                  </span>
                </div>
                <div className='flex min-w-0 flex-col gap-0.5'>
                  <span className={LABEL}>{usageStatus === 'current' ? 'Registered devices' : 'Last reported devices'}</span>
                  {devices?.length ? (
                    <ul className='flex flex-col gap-0.5 text-xs'>
                      {devices.map((device) => (
                        <li key={device.id} className='wrap-anywhere' title={device.id}>
                          {device.name}
                          <span className='text-muted-foreground'>
                            {' · '}{device.exit ? `${device.exit.hostSlug} / ${device.exit.server}` : device.exitId ? `Unmatched (${device.exitId})` : 'External / unmatched'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : <span className={LABEL}>{devices ? 'None reported' : 'Unknown'}</span>}
                </div>
              </div>
            )
          })}
        </div>
      ) : <Empty>No Mullvad account data available.</Empty>}
    </Section>
  )
}

const UTC_TIME = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })

function UtcTime({ at, fallback }: { at: string | null; fallback: string }) {
  const ms = at ? Date.parse(at) : NaN
  return Number.isFinite(ms) ? <time dateTime={at ?? undefined}>{UTC_TIME.format(ms)} UTC</time> : fallback
}

function PhoneLease({ phone, at }: { phone: FleetPhone; at: number }) {
  const lease = phone.lease
  if (lease) {
    return (
      <>
        <span>
          <span className='font-mono'>cloud:{lease.n}</span>
          <span className='text-muted-foreground'> · {lease.lastCommand ?? 'no command'} {formatDuration(at - lease.lastUsedAt)} ago · ends in {formatDuration(lease.expiresAt - at)}</span>
        </span>
        <span className='truncate text-xs text-muted-foreground' title={lease.label ? `${lease.label}: ${lease.reason}` : lease.reason}>{lease.reason}</span>
      </>
    )
  }
  if (phone.idleSince === null || phone.evictableAt === null) return <span className='hidden text-muted-foreground md:inline'>–</span>
  const wait = phone.evictableAt - at
  return (
    <span className='text-muted-foreground'>
      no lease for {formatDuration(at - phone.idleSince)} · {wait <= 0 ? 'can be stopped now' : `can be stopped in ${formatDuration(wait)}`}
    </span>
  )
}

/** One row per lease: its acquire and, once over, its end. */
type LeaseRun = { n: number; phoneId: string; host: string | null; reason: string; label: string | null; lastCommand: string | null; startedAt: number; end: LeaseEvent | null }

function leaseRuns(events: LeaseEvent[]): LeaseRun[] {
  const runs = new Map<number, LeaseRun>()
  for (const event of events) {
    const run = runs.get(event.n) ?? {
      n: event.n, phoneId: event.phoneId, host: event.host, reason: event.reason, label: event.label, lastCommand: event.lastCommand,
      startedAt: event.kind === 'acquired' ? event.at : event.at - (event.heldMs ?? 0), end: null,
    }
    if (event.kind !== 'acquired') run.end = event
    runs.set(event.n, run)
  }
  return [...runs.values()].slice(0, RECENT_LEASES)
}

function RecentLeases({ recent, at }: Pick<FleetData, 'recent' | 'at'>) {
  const { leases, names } = use(recent)
  const runs = leaseRuns(leases)
  return (
    <Section title='Recent leases'>
      {runs.length ? (
        <div className='divide-y divide-border rounded-lg border border-border'>
          {runs.map((run) => (
            <div key={run.n} className='flex flex-col gap-0.5 px-4 py-2.5 sm:flex-row sm:items-baseline sm:gap-4'>
              <span className='w-20 shrink-0 text-xs text-muted-foreground tabular-nums'>{formatDuration(at - run.startedAt)} ago</span>
              <span className='shrink-0'>
                <span className='font-mono'>cloud:{run.n}</span>
                <span className='text-muted-foreground'> · {names.get(run.phoneId) ?? shortPhoneId(run.phoneId)}{run.host ? ` on ${run.host}` : ''}</span>
              </span>
              <span className={cn('shrink-0 text-xs', run.end ? TONE_TEXT.muted : TONE_TEXT.good)}>
                {run.end ? `${run.end.kind} after ${formatDuration(run.end.heldMs ?? 0)}` : 'active'}
                {run.end && run.lastCommand ? ` · last ${run.lastCommand}` : ''}
              </span>
              <span className='min-w-0 truncate text-xs text-muted-foreground' title={run.label ? `${run.label}: ${run.reason}` : run.reason}>{run.reason}</span>
            </div>
          ))}
        </div>
      ) : <Empty>No leases yet.</Empty>}
    </Section>
  )
}

function Section({ title, side, children }: { title: string; side?: ReactNode; children: ReactNode }) {
  return (
    <section className='flex flex-col gap-3'>
      <div className='flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1'>
        <h2 className='text-base font-semibold tracking-tight text-pretty'>{title}</h2>
        {side ? <div className='text-xs text-muted-foreground'>{side}</div> : null}
      </div>
      {children}
    </section>
  )
}

function Stat({ label, tone, children }: { label: string; tone?: Tone; children: ReactNode }) {
  return (
    <div className='flex flex-col gap-0.5'>
      <span className={LABEL}>{label}</span>
      <span className={cn('text-lg font-medium tabular-nums', tone && TONE_TEXT[tone])}>{children}</span>
    </div>
  )
}

/** A labeled value with a usage bar; share null means the host does not report it. */
function Meter({ label, value, share, warn, children }: { label: string; value: ReactNode; share: number | null; warn: number; children: ReactNode }) {
  return (
    <div className='flex min-w-0 flex-col gap-1'>
      <span className={LABEL}>{label}</span>
      <span className='tabular-nums'>{value}</span>
      <div className='h-1 w-full rounded-full bg-muted'>
        {share !== null ? (
          <div
            className={cn('h-1 rounded-full', share > warn ? 'bg-amber-500' : 'bg-foreground/70')}
            style={{ width: `${Math.min(100, Math.round(share * 100))}%` }}
          />
        ) : null}
      </div>
      <span className='text-xs text-muted-foreground'>{children}</span>
    </div>
  )
}

function Legend({ className, children }: { className: string; children: ReactNode }) {
  return <span className='flex items-center gap-1.5'><span className={cn('h-3 w-4 rounded-[3px] border', className)} />{children}</span>
}

function Empty({ children }: { children: ReactNode }) {
  return <p className='rounded-lg border border-border px-4 py-3 text-muted-foreground'>{children}</p>
}

function Tag({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span
      className={cn(
        'rounded border px-1.5 text-xs font-medium',
        tone === 'muted' && 'border-border bg-muted text-muted-foreground',
        tone === 'good' && 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
        tone === 'warn' && 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
        tone === 'bad' && 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-400',
      )}
    >
      {children}
    </span>
  )
}
