// /dashboard/devices: every iPhone of the account, grouped like the Mac app's control plane, and
// the selected one live (view only). Server-rendered from lib/devices-view.ts; AutoRefresh loads
// the list again every 10 s while the tab is visible; LiveScreen streams the selected screen.

import type { ReactNode } from 'react'
import { Head, Link, router } from 'spiceflow/react'
import { CLOUD_PHONE_PRICE } from '../lib/billing.ts'
import { STATE_DOT, STATE_LABEL, type BluetoothState, type CloudInput, type DeviceGroup, type DeviceRow, type DeviceState } from '../lib/devices-view.ts'
import { cn } from '../lib/utils.ts'
import { AutoRefresh, CopyButton, CopyField } from './account-client.tsx'
import { Icon } from './icon.tsx'
import { LiveScreen } from './live-screen.tsx'

const SERIF = { fontFamily: "'IvarText', serif" }
const REFRESH_MS = 10_000
const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
const SETUP_COMMAND = 'npx ghosthand setup'

function ago({ at, now }: { at: number; now: number }): string {
  const ms = Math.max(0, now - at)
  if (ms < MINUTE_MS) return 'just now'
  if (ms < HOUR_MS) return `${Math.round(ms / MINUTE_MS)} min ago`
  if (ms < DAY_MS) return `${Math.round(ms / HOUR_MS)} h ago`
  return `${Math.round(ms / DAY_MS)} d ago`
}

function Dot({ className }: { className: string }) {
  return <span className={cn('size-2 shrink-0 rounded-full', className)} aria-hidden />
}

export function DevicesPage({ groups, selected, cloudSalesOpen }: { groups: DeviceGroup[]; selected: DeviceRow | null; cloudSalesOpen: boolean }) {
  return (
    <main className='mx-auto w-full max-w-6xl flex-1 px-6 py-8'>
      <Head>
        <Head.Title>Devices</Head.Title>
      </Head>
      <AutoRefresh intervalMs={REFRESH_MS} />
      {groups.length ? (
        <div className='grid gap-10 md:grid-cols-[272px_minmax(0,1fr)] md:gap-14'>
          <DeviceList groups={groups} selectedKey={selected?.key} cloudSalesOpen={cloudSalesOpen} />
          {selected ? <DeviceDetail row={selected} now={Date.now()} /> : <NoPhone groups={groups} />}
        </div>
      ) : (
        <NoMac cloudSalesOpen={cloudSalesOpen} />
      )}
    </main>
  )
}

function CloudCall() {
  return (
    <a
      href='/cloud-phones/new'
      className='flex items-center gap-3 rounded-lg border border-dashed border-border px-3 py-2.5 transition-colors outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring'
    >
      <GroupTile icon='cloud' />
      <span className='flex min-w-0 flex-col'>
        <span className='text-[13px] font-medium text-foreground'>Rent a cloud iPhone</span>
        <span className='truncate text-xs text-muted-foreground'>Real iOS in the cloud, ${CLOUD_PHONE_PRICE} per month</span>
      </span>
    </a>
  )
}

/** The square mark of a group: a laptop for a Mac, a cloud for cloud iPhones. */
function GroupTile({ icon, dim }: { icon: 'laptop' | 'cloud'; dim?: boolean }) {
  return (
    <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/60 ring-1 ring-border ring-inset', dim ? 'text-muted-foreground' : 'text-foreground')}>
      <Icon name={icon} size={16} strokeWidth={1.75} />
    </span>
  )
}

function GroupHeader({ group }: { group: DeviceGroup }) {
  const mac = group.kind === 'mac'
  return (
    <div className='flex min-w-0 items-center gap-3 px-1'>
      <GroupTile icon={mac ? 'laptop' : 'cloud'} dim={mac && !group.online} />
      <div className='flex min-w-0 flex-1 flex-col'>
        <span className='truncate text-[13px] font-medium text-foreground'>{group.name}</span>
        <span className='truncate text-[11px] text-muted-foreground'>
          {mac ? <code className='font-mono'>{group.slug}</code> : `${group.rows.length} rented iPhone${group.rows.length === 1 ? '' : 's'}`}
        </span>
      </div>
      {mac ? (
        <span className='flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground'>
          <Dot className={cn('size-1.5', group.online ? 'bg-emerald-500' : 'bg-muted-foreground/40')} />
          {group.online ? 'Online' : 'Offline'}
        </span>
      ) : null}
    </div>
  )
}

function DeviceList({ groups, selectedKey, cloudSalesOpen }: { groups: DeviceGroup[]; selectedKey?: string; cloudSalesOpen: boolean }) {
  return (
    <nav className='flex flex-col gap-6 md:sticky md:top-8 md:self-start' aria-label='iPhones'>
      <h2 className='px-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase'>Devices</h2>
      {groups.map((group) => (
        <section key={group.key} className='flex flex-col gap-2'>
          <GroupHeader group={group} />
          {group.note ? <p className='pl-12 text-xs text-muted-foreground'>{group.note}</p> : null}
          {/* The guide line hangs from the middle of the group tile: these iPhones belong to it. */}
          <div className='ml-5 flex flex-col gap-0.5 border-l border-border pl-2'>
            {group.rows.map((row) => {
              const active = row.key === selectedKey
              return (
                <Link
                  key={row.key}
                  href={router.href('/dashboard/devices', { phone: row.key })}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'group flex items-center gap-2.5 rounded-md px-2 py-1.5 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground',
                  )}
                >
                  <Icon name='smartphone' size={15} strokeWidth={1.75} className={cn(active ? 'text-foreground' : 'text-muted-foreground group-hover:text-foreground')} />
                  <span className='flex min-w-0 flex-1 flex-col'>
                    <span className='truncate text-[13px] text-foreground'>{row.name}</span>
                    <span className='truncate text-[11px] text-muted-foreground'>{row.subtitle}</span>
                  </span>
                  <Dot className={cn('size-1.5', STATE_DOT[row.state])} />
                </Link>
              )
            })}
            {group.kind === 'mac' && !group.rows.length ? (
              <p className='px-2 py-1.5 text-xs leading-relaxed text-muted-foreground'>
                {group.online ? 'No iPhone yet. Plug one in with a USB cable, then finish setup in Ghosthand on this Mac.' : 'No iPhone seen on this Mac.'}
              </p>
            ) : null}
          </div>
        </section>
      ))}
      {cloudSalesOpen && !groups.some((group) => group.kind === 'cloud') ? <CloudCall /> : null}
    </nav>
  )
}

function StateBadge({ state }: { state: DeviceState }) {
  return (
    <span className='flex shrink-0 items-center gap-1.5 rounded-full bg-muted/60 px-2.5 py-1 text-xs text-foreground ring-1 ring-border ring-inset'>
      <Dot className={cn('size-1.5', STATE_DOT[state])} />
      {STATE_LABEL[state]}
    </span>
  )
}

/** A titled list of label and value rows: hairlines only, no box. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className='flex flex-col gap-2'>
      <h2 className='text-[11px] font-medium tracking-wide text-muted-foreground uppercase'>{title}</h2>
      <dl className='flex flex-col divide-y divide-border border-y border-border'>{children}</dl>
    </section>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className='flex min-h-10 items-center justify-between gap-4 py-2 text-[13px]'>
      <dt className='shrink-0 text-muted-foreground'>{label}</dt>
      <dd className='flex min-w-0 items-center justify-end gap-1.5 text-right text-foreground'>{children}</dd>
    </div>
  )
}

function Note({ children }: { children: ReactNode }) {
  return <p className='py-3 text-[13px] leading-relaxed text-pretty text-muted-foreground'>{children}</p>
}

function AgentCard({ row, now }: { row: DeviceRow; now: number }) {
  const { lease, waiting } = row
  return (
    <Section title='Agent'>
      {lease ? (
        <>
          <Field label='Task'><span className='truncate'>{lease.reason}</span></Field>
          {lease.label ? <Field label='Agent'><code className='truncate font-mono text-xs'>{lease.label}</code></Field> : null}
          <Field label='Leased'>{ago({ at: lease.acquiredAt, now })}</Field>
          <Field label='Last command'>
            {lease.lastCommand ? <span><code className='font-mono text-xs'>{lease.lastCommand}</code><span className='text-muted-foreground'>, {ago({ at: lease.lastUsedAt, now })}</span></span> : 'none yet'}
          </Field>
        </>
      ) : (
        <Note>No agent holds this iPhone. An agent takes it with <code className='font-mono text-xs text-foreground'>ghosthand acquire</code>.</Note>
      )}
      {waiting.length ? (
        <Field label='Waiting'>
          <span className='truncate' title={waiting.map((w) => w.reason).join('\n')}>
            {waiting.length === 1 ? waiting[0]!.reason : `${waiting.length} agents`}
          </span>
        </Field>
      ) : null}
    </Section>
  )
}

const BLUETOOTH_LABEL = { connected: 'Connected', disconnected: 'Reconnecting', notPaired: 'Not paired' } satisfies Record<BluetoothState, string>
const POWER_LABEL = { running: 'Running', starting: 'Starting', stopping: 'Stopping', stopped: 'Stopped' } satisfies Record<CloudInput['state'], string>

function ConnectionCard({ row }: { row: DeviceRow }) {
  const { connection } = row
  if (connection.kind === 'cloud') {
    return (
      <Section title='Connection'>
        <Field label='Runs on'><Icon name='cloud' size={14} className='text-muted-foreground' />Cloud</Field>
        <Field label='Power'>{POWER_LABEL[connection.power]}</Field>
        <Field label='Reachable'>{connection.online ? 'Yes' : 'Not now'}</Field>
      </Section>
    )
  }
  return (
    <Section title='Connection'>
      <Field label='Mac'>
        <Icon name='laptop' size={14} className='text-muted-foreground' />
        <span className='truncate'>{connection.macName}</span>
        <Dot className={cn('size-1.5', connection.online ? 'bg-emerald-500' : 'bg-muted-foreground/40')} />
      </Field>
      <Field label='Control'>{connection.control === 'xctest' ? 'XCTest' : 'Bluetooth'}</Field>
      {connection.control === 'bluetooth' && connection.bluetooth ? <Field label='Bluetooth'>{BLUETOOTH_LABEL[connection.bluetooth]}</Field> : null}
    </Section>
  )
}

function DeviceCard({ row }: { row: DeviceRow }) {
  return (
    <Section title='Device'>
      <Field label='Model'>
        <span className='truncate'>{row.modelName ?? row.model ?? 'Unknown'}</span>
        {row.modelName && row.model ? <code className='font-mono text-xs text-muted-foreground'>{row.model}</code> : null}
      </Field>
      {row.iosVersion ? <Field label='iOS'>{row.iosVersion}</Field> : null}
      {row.ids.map((id) => (
        <Field key={id.label} label={id.label}>
          <code className='truncate font-mono text-xs text-muted-foreground'>{id.value}</code>
          <CopyButton value={id.value} label={id.label} />
        </Field>
      ))}
    </Section>
  )
}

function DeviceDetail({ row, now }: { row: DeviceRow; now: number }) {
  const subtitle = [row.modelName ?? row.model, row.iosVersion && `iOS ${row.iosVersion}`].filter(Boolean).join(' · ')
  const where = row.connection.kind === 'mac' ? row.connection.macName : 'Cloud'
  return (
    // First on phones: a tap on a row shows its screen without scrolling past the list.
    <section className='order-first flex min-w-0 flex-col gap-8 md:order-none'>
      <div className='flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6'>
        <div className='flex min-w-0 flex-col gap-2'>
          <span className='flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground'>
            <Icon name={row.connection.kind === 'mac' ? 'laptop' : 'cloud'} size={13} strokeWidth={1.75} />
            <span className='truncate'>{where}</span>
          </span>
          <h1 className='text-3xl tracking-tight text-pretty text-foreground' style={SERIF}>{row.name}</h1>
          {subtitle ? <p className='text-sm text-muted-foreground'>{subtitle}</p> : null}
        </div>
        <StateBadge state={row.state} />
      </div>
      {row.todo ? (
        <p className='flex items-start gap-3 rounded-lg bg-muted/40 px-4 py-3 text-[13px] leading-relaxed text-pretty text-foreground ring-1 ring-border ring-inset'>
          <span className='shrink-0 font-medium'>Next step</span>
          <span className='text-muted-foreground'>{row.todo}</span>
        </p>
      ) : null}
      <div className='flex flex-col items-center gap-10 xl:flex-row xl:items-start'>
        <div className='w-[260px] shrink-0 sm:w-[280px]'>
          <LiveScreen key={row.key} source={row.source} phone={row.id} name={row.name} homeButton={row.homeButton} blocked={row.blocked} />
        </div>
        <div className='flex w-full min-w-0 flex-col gap-8'>
          <AgentCard row={row} now={now} />
          <ConnectionCard row={row} />
          <DeviceCard row={row} />
        </div>
      </div>
    </section>
  )
}

function NoPhone({ groups }: { groups: DeviceGroup[] }) {
  const online = groups.find((group) => group.kind === 'mac' && group.online)
  return (
    <div className='flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border px-6 py-20 text-center text-balance'>
      <h1 className='text-2xl tracking-tight text-foreground' style={SERIF}>No iPhone yet</h1>
      <p className='max-w-sm text-sm leading-relaxed text-muted-foreground'>
        {online
          ? `Plug an iPhone into ${online.name} with a USB cable, then finish setup in Ghosthand on that Mac.`
          : 'Wake a Mac of this account and open Ghosthand on it, then plug in an iPhone.'}
      </p>
    </div>
  )
}

function NoMac({ cloudSalesOpen }: { cloudSalesOpen: boolean }) {
  return (
    <div className='mx-auto flex max-w-md flex-col items-center gap-6 py-20 text-center text-balance'>
      <div className='flex flex-col gap-2'>
        <h1 className='text-3xl tracking-tight text-foreground' style={SERIF}>No iPhones yet</h1>
        <p className='text-sm leading-relaxed text-muted-foreground'>
          On the Mac with the iPhone, run this and sign in with Google. Its iPhones show here, live.
        </p>
      </div>
      <div className='w-full text-left'><CopyField value={SETUP_COMMAND} /></div>
      {cloudSalesOpen ? <div className='w-full text-left'><CloudCall /></div> : null}
    </div>
  )
}
