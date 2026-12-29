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
        <div className='grid grid-cols-1 gap-8 md:grid-cols-[13rem_minmax(0,1fr)]'>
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
      className='flex flex-col gap-0.5 rounded-lg border border-dashed border-border px-3 py-2.5 transition-colors hover:bg-muted/60'
    >
      <span className='text-sm text-foreground'>Rent a cloud iPhone</span>
      <span className='text-xs text-muted-foreground'>Real iOS in the cloud, ${CLOUD_PHONE_PRICE} per month.</span>
    </a>
  )
}

function DeviceList({ groups, selectedKey, cloudSalesOpen }: { groups: DeviceGroup[]; selectedKey?: string; cloudSalesOpen: boolean }) {
  return (
    <nav className='flex flex-col gap-6' aria-label='iPhones'>
      {groups.map((group) => (
        <section key={group.key} className='flex flex-col gap-1'>
          {/* A quiet label with the Mac's or Cloud's icon; its iPhones below are the items. */}
          <div className='flex min-w-0 items-center gap-2 px-2 pb-1 text-xs text-muted-foreground' title={group.slug}>
            <Icon name={group.kind === 'mac' ? 'laptop' : 'cloud'} size={14} strokeWidth={1.75} />
            <span className='truncate font-medium'>{group.name}</span>
            {group.kind === 'mac' && !group.online ? <span className='ml-auto shrink-0'>Offline</span> : null}
          </div>
          {group.note ? <p className='px-2 pb-1 text-xs text-muted-foreground'>{group.note}</p> : null}
          {group.rows.map((row) => {
            const active = row.key === selectedKey
            return (
              <Link
                key={row.key}
                href={router.href('/dashboard/devices', { phone: row.key })}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex items-start gap-3 rounded-md px-2 py-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  active && 'bg-muted',
                  !active && 'hover:bg-muted/50',
                )}
              >
                <span className='flex h-5 items-center'><Dot className={STATE_DOT[row.state]} /></span>
                <span className='flex min-w-0 flex-col'>
                  <span className='truncate text-sm text-foreground'>{row.name}</span>
                  <span className='truncate text-xs text-muted-foreground'>{row.subtitle}</span>
                </span>
              </Link>
            )
          })}
          {group.kind === 'mac' && !group.rows.length ? (
            <p className='px-2 py-1 text-xs leading-relaxed text-muted-foreground'>
              {group.online ? 'No iPhone yet. Plug one in with a USB cable, then finish setup in Ghosthand on this Mac.' : 'No iPhone seen on this Mac.'}
            </p>
          ) : null}
        </section>
      ))}
      {cloudSalesOpen && !groups.some((group) => group.kind === 'cloud') ? <CloudCall /> : null}
    </nav>
  )
}

function StateBadge({ state }: { state: DeviceState }) {
  return (
    <span className='flex items-center gap-1.5 rounded-full border border-border px-2.5 py-0.5 text-xs text-foreground'>
      <Dot className={STATE_DOT[state]} />
      {STATE_LABEL[state]}
    </span>
  )
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className='rounded-xl border border-border'>
      <h2 className='border-b border-border px-4 py-2.5 text-xs font-medium text-muted-foreground'>{title}</h2>
      <dl className='flex flex-col divide-y divide-border'>{children}</dl>
    </section>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className='flex min-h-10 items-center justify-between gap-4 px-4 py-2 text-sm'>
      <dt className='shrink-0 text-muted-foreground'>{label}</dt>
      <dd className='flex min-w-0 items-center justify-end gap-1 text-right text-foreground'>{children}</dd>
    </div>
  )
}

function Note({ children }: { children: ReactNode }) {
  return <p className='px-4 py-3 text-sm leading-relaxed text-pretty text-muted-foreground'>{children}</p>
}

function AgentCard({ row, now }: { row: DeviceRow; now: number }) {
  const { lease, waiting } = row
  return (
    <Card title='Agent'>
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
    </Card>
  )
}

const BLUETOOTH_LABEL = { connected: 'Connected', disconnected: 'Reconnecting', notPaired: 'Not paired' } satisfies Record<BluetoothState, string>
const CONTROL_LABEL = { bluetooth: 'Bluetooth', xctest: 'XCTest', virtual: 'Virtual iPhone' } satisfies Record<Extract<DeviceRow['connection'], { kind: 'mac' }>['control'], string>
const POWER_LABEL = { running: 'Running', starting: 'Starting', stopping: 'Stopping', stopped: 'Stopped' } satisfies Record<CloudInput['state'], string>

function ConnectionCard({ row }: { row: DeviceRow }) {
  const { connection } = row
  if (connection.kind === 'cloud') {
    return (
      <Card title='Connection'>
        <Field label='Runs on'>Cloud</Field>
        {connection.provisioning ? <Field label='Status'>Setting up</Field> : <>
          <Field label='Power'>{POWER_LABEL[connection.power]}</Field>
          <Field label='Reachable'>{connection.online ? 'Yes' : 'Not now'}</Field>
        </>}
      </Card>
    )
  }
  return (
    <Card title='Connection'>
      <Field label='Mac'>
        <Dot className={connection.online ? 'bg-emerald-500' : 'bg-muted-foreground/40'} />
        <span className='truncate'>{connection.macName}</span>
        <code className='font-mono text-xs text-muted-foreground'>{connection.slug}</code>
      </Field>
      <Field label='Control'>{CONTROL_LABEL[connection.control]}</Field>
      {connection.control === 'bluetooth' && connection.bluetooth ? <Field label='Bluetooth'>{BLUETOOTH_LABEL[connection.bluetooth]}</Field> : null}
      {connection.control === 'virtual' ? <Field label='Power'>{connection.running === false ? 'Stopped' : 'Running'}</Field> : null}
    </Card>
  )
}

function DeviceCard({ row }: { row: DeviceRow }) {
  return (
    <Card title='Device'>
      <Field label='Model'>
        <span className='truncate'>{row.modelName ?? row.model ?? 'Unknown'}</span>
        {row.modelName && row.model ? <code className='font-mono text-xs text-muted-foreground'>{row.model}</code> : null}
      </Field>
      {row.iosVersion ? <Field label='iOS'>{row.iosVersion}</Field> : null}
      {row.ids.map((id) => (
        <Field key={id.label} label={id.label}>
          <code className='truncate font-mono text-xs'>{id.value}</code>
          <CopyButton value={id.value} label={id.label} />
        </Field>
      ))}
    </Card>
  )
}

function DeviceDetail({ row, now }: { row: DeviceRow; now: number }) {
  const subtitle = [row.modelName ?? row.model, row.iosVersion && `iOS ${row.iosVersion}`].filter(Boolean).join(' · ')
  return (
    // First on phones: a tap on a row shows its screen without scrolling past the list.
    <section className='@container order-first flex min-w-0 flex-col gap-8 md:order-none'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div className='flex min-w-0 flex-col gap-1'>
          <h1 className='text-3xl tracking-tight text-pretty text-foreground' style={SERIF}>{row.name}</h1>
          {subtitle ? <p className='text-sm text-muted-foreground'>{subtitle}</p> : null}
        </div>
        <StateBadge state={row.state} />
      </div>
      {row.todo ? (
        <p className='rounded-lg border border-border px-4 py-3 text-sm leading-relaxed text-pretty text-foreground'>
          <span className='text-muted-foreground'>Next step: </span>{row.todo}
        </p>
      ) : null}
      <div className='flex flex-col items-center gap-8 @min-[38rem]:flex-row @min-[38rem]:items-start'>
        <div className='w-full max-w-64 shrink-0'>
          <LiveScreen key={row.key} source={row.source} phone={row.id} name={row.name} homeButton={row.homeButton} blocked={row.blocked} />
        </div>
        <div className='flex w-full min-w-0 flex-col gap-6'>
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
