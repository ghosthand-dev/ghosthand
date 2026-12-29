// Server-rendered account pages: the centered auth shell (login, device approval)
// and the dashboard. Minimal on purpose: serif headings, hairlines, no cards.

import type { ReactNode } from 'react'
import { Head, Link, ProgressBar, router } from 'spiceflow/react'
import {
  CLOUD_PHONE_DISCOUNT_TIERS, CLOUD_PHONE_PRICE, cloudPhoneUnitPrice, formatDay, formatUsd, PRO_PRICE_PER_MAC, VIRTUAL_IPHONE_PRICE_PER_MAC,
  type CloudPhoneStatus, type DeviceKind, type Entitlement, type VirtualAddon,
} from '../lib/billing.ts'
import { cn } from '../lib/utils.ts'
import { PROVISIONING_DETAIL, type CloudProvisioning } from '../lib/devices-view.ts'
import { AccountTabs, CopyField, QuickStart, RowAction, SignOutButton, SourceAccessForm, SubscribeLink } from './account-client.tsx'
import { PRIMARY, SECONDARY } from './button-styles.ts'
import type { MacSession } from '../db.ts'

const SERIF = { fontFamily: "'IvarText', serif" }

function Logo({ className }: { className?: string }) {
  return (
    <>
      <img src='/logo-ink.svg' alt='ghosthand' className={cn('h-7.5 w-auto dark:hidden', className)} />
      <img src='/logo-white.svg' alt='ghosthand' className={cn('hidden h-7.5 w-auto dark:block', className)} />
    </>
  )
}

/** Document shell of the account pages. Holocron's wildcard layout only renders a Fragment
 *  around app pages, so without this they have no <html>, no viewport and no theme.
 *  The site is dark only, like the docs (appearance in docs.jsonc). */
export function AccountDocument({ children }: { children: ReactNode }) {
  return (
    <html lang='en' className='dark'>
      <Head>
        <Head.Meta charSet='utf-8' />
        <Head.Meta name='viewport' content='width=device-width, initial-scale=1' />
        <link rel='icon' href='/favicon.svg' />
      </Head>
      <body>
        <ProgressBar color='var(--primary)' />
        {children}
      </body>
    </html>
  )
}

/** Header of the signed-in pages: logo, links, and the Overview and Devices tabs. */
export function DashboardShell({ cloudAdmin, children }: { cloudAdmin: boolean; children: ReactNode }) {
  return (
    <div className='flex min-h-screen flex-col'>
      <Head>
        <Head.Meta name='robots' content='noindex' />
      </Head>
      <header className='border-b border-border'>
        <div className='mx-auto flex w-full max-w-6xl flex-col gap-5 px-6 pt-6'>
          <div className='flex items-center justify-between'>
            <Link href={router.href('/')}><Logo /></Link>
            <nav className='flex items-center gap-3 text-sm text-muted-foreground sm:gap-6'>
              {cloudAdmin ? <Link href={router.href('/admin/fleet')} className='hover:text-foreground'>Cloud fleet</Link> : null}
              <Link href={router.href('/')} className='hover:text-foreground'>Docs</Link>
              <SignOutButton />
            </nav>
          </div>
          <AccountTabs />
        </div>
      </header>
      {children}
    </div>
  )
}

export function AuthShell({ title, description, children }: { title: string; description: ReactNode; children?: ReactNode }) {
  return (
    <main className='flex min-h-[80vh] items-center justify-center px-6 py-16'>
      <Head>
        <Head.Title>{title}</Head.Title>
        <Head.Meta name='robots' content='noindex' />
      </Head>
      <div className='flex w-full max-w-xs flex-col items-center gap-8 text-center'>
        <Link href='/'><Logo /></Link>
        <div className='flex flex-col gap-2'>
          <h1 className='text-3xl tracking-tight text-balance text-foreground' style={SERIF}>{title}</h1>
          <p className='text-sm leading-relaxed text-balance text-muted-foreground'>{description}</p>
        </div>
        {children ? <div className='flex w-full flex-col items-center gap-3'>{children}</div> : null}
      </div>
    </main>
  )
}

function Section({ title, description, children }: { title: string; description: ReactNode; children: ReactNode }) {
  return (
    <section className='flex flex-col gap-6'>
      <div className='flex flex-col gap-1'>
        <h2 className='text-2xl tracking-tight text-pretty text-foreground' style={SERIF}>{title}</h2>
        <p className='text-sm text-muted-foreground'>{description}</p>
      </div>
      {children}
    </section>
  )
}

/** A signed-in Mac, with its MCP slug and hub connection once it connected. */
export type DashboardMac = MacSession & { slug: string | null; online: boolean }

type Subscription = { status: string; currentPeriodEnd: Date | null; cancelAtPeriodEnd: boolean; paidMacs: number }

/** A device bound by lease-check: the free iPhone, a paid Mac slot or a virtual iPhone add-on slot. */
export type DashboardDevice = { orgDeviceId: string; kind: DeviceKind; name: string; slot: number; boundAt: Date }

/** The org's GitHub account for the daemon repo, once requested. */
export type DashboardSourceAccess = { login: string; repoUrl: string; invitationsUrl: string }

function Badge({ tone, children }: { tone?: 'good' | 'bad'; children: ReactNode }) {
  return (
    <span
      className={cn(
        'rounded-full px-2 py-0.5 text-xs font-medium tabular-nums',
        !tone && 'bg-muted text-muted-foreground',
        tone === 'good' && 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
        tone === 'bad' && 'bg-red-500/10 text-red-700 dark:text-red-400',
      )}
    >
      {children}
    </span>
  )
}

/** Plan name and one sentence on what it means now. */
function PlanStatus({ entitlement, subscription }: { entitlement: Entitlement; subscription: Subscription | null }) {
  const status: { label: string; badge: string | null; tone?: 'good' | 'bad'; detail: string } = (() => {
    if (entitlement.plan === 'free') {
      return { label: 'Free', badge: null, detail: 'Your agents can use one iPhone, on any Mac, with no time limit.' }
    }
    const macs = `${entitlement.paidMacs} ${entitlement.paidMacs === 1 ? 'Mac' : 'Macs'}`
    const end = subscription?.currentPeriodEnd ? formatDay(subscription.currentPeriodEnd) : null
    if (subscription?.status === 'past_due') {
      return { label: 'Pro', badge: 'Payment failed', tone: 'bad' as const, detail: 'Update your card in Stripe, or Stripe cancels the plan.' }
    }
    if (subscription?.cancelAtPeriodEnd) {
      return { label: 'Pro', badge: 'Canceled', tone: 'bad' as const, detail: end ? `Your plan stays active until ${end}.` : 'Your plan stays active until the end of the period.' }
    }
    const price = `$${PRO_PRICE_PER_MAC * entitlement.paidMacs}`
    return { label: 'Pro', badge: macs, tone: 'good' as const, detail: end ? `Unlimited iPhones on ${macs}. Renews on ${end} for ${price}.` : `Unlimited iPhones on ${macs}, ${price} per month.` }
  })()

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex items-center gap-2'>
        <span className='text-base font-medium text-foreground'>{status.label}</span>
        {status.badge ? <Badge tone={status.tone}>{status.badge}</Badge> : null}
      </div>
      <p className='text-sm text-pretty text-muted-foreground'>{status.detail}</p>
    </div>
  )
}

/** Badge of a bound device: paid while its slot is below its subscriptions' quantity. */
function deviceLabel({ device, paidMacs, virtualMacs }: { device: DashboardDevice; paidMacs: number; virtualMacs: number }): { label: string; tone?: 'good' | 'bad' } {
  switch (device.kind) {
    case 'phone': return { label: 'Free iPhone' }
    case 'mac': return device.slot < paidMacs ? { label: 'Paid Mac', tone: 'good' } : { label: 'Mac, not paid', tone: 'bad' }
    case 'virtual_mac': return device.slot < virtualMacs ? { label: 'Virtual iPhones', tone: 'good' } : { label: 'Virtual iPhones, not paid', tone: 'bad' }
  }
}

/** Virtual iPhone add-on, once the org started it: trial or renewal, and its portal. */
function VirtualAddonStatus({ addon }: { addon: VirtualAddon }) {
  const macs = `${addon.macs} ${addon.macs === 1 ? 'Mac' : 'Macs'}`
  const status = !addon.macs
    ? { badge: 'Ended', tone: 'bad' as const, detail: 'Virtual iPhones cannot be leased. Subscribe again to use them.' }
    : addon.trialEndsAt
      ? { badge: 'Free trial', tone: 'good' as const, detail: `Free until ${formatDay(addon.trialEndsAt)}, then $${VIRTUAL_IPHONE_PRICE_PER_MAC * addon.macs} per month for ${macs}.` }
      : { badge: macs, tone: 'good' as const, detail: `Virtual iPhones on ${macs}, $${VIRTUAL_IPHONE_PRICE_PER_MAC * addon.macs} per month.` }
  return (
    <div className='flex flex-col gap-4'>
      <div className='flex items-center gap-2'>
        <Badge tone={status.tone}>{status.badge}</Badge>
        <p className='text-sm text-pretty text-muted-foreground'>{addon.notice ?? status.detail}</p>
      </div>
      <a href='/virtual-iphones/subscribe' className={cn(SECONDARY, 'w-auto px-5')}>{addon.macs ? 'Manage add-on' : 'Subscribe'}</a>
    </div>
  )
}

/** The free iPhone and the paid Macs, each with Remove to switch. */
function BoundDevices({ devices, paidMacs, virtualMacs, removeDevice }: {
  devices: DashboardDevice[]
  paidMacs: number
  virtualMacs: number
  removeDevice: (formData: FormData) => Promise<void>
}) {
  if (!devices.length) {
    return (
      <div className='rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-balance text-muted-foreground'>
        Nothing bound yet. The first iPhone your agents lease becomes the free iPhone.
      </div>
    )
  }
  return (
    <ul className='flex flex-col divide-y divide-border rounded-xl border border-border'>
      {devices.map((device) => {
        const { label, tone } = deviceLabel({ device, paidMacs, virtualMacs })
        return (
          <li key={device.orgDeviceId} className='flex items-center gap-4 px-4 py-3.5'>
            <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
              <span className='truncate text-sm font-medium text-foreground'>{device.name}</span>
              <span className='text-xs text-muted-foreground'>Since {formatDay(device.boundAt)}</span>
            </div>
            <Badge tone={tone}>{label}</Badge>
            <RowAction action={removeDevice} name='orgDeviceId' value={device.orgDeviceId} pendingText='Removing…'>Remove</RowAction>
          </li>
        )
      })}
    </ul>
  )
}

/** A rented cloud iPhone with the subscription paying for it. */
export type DashboardCloudPhone = {
  cloudPhoneId: string
  name: string
  status: CloudPhoneStatus
  hasSubscription: boolean
  currentPeriodEnd: Date | null
  cancelAtPeriodEnd: boolean
  /** Paid, but its machine is not ready yet. */
  provisioning?: CloudProvisioning
}

/** `price` is what each paid phone of the account costs per month today, with the volume discount. It can change before a renewal. */
function cloudPhoneRow(phone: DashboardCloudPhone, price: string): { badge: string; tone?: 'good' | 'bad'; detail: string; action: string } {
  const end = phone.currentPeriodEnd ? formatDay(phone.currentPeriodEnd) : null
  switch (phone.status) {
    case 'pending':
      return { badge: 'Not paid', detail: 'Checkout was not finished.', action: 'Continue checkout' }
    case 'past_due':
      return { badge: 'Payment failed', tone: 'bad', detail: 'Update your card in Stripe, or Stripe cancels the phone.', action: 'Manage' }
    case 'canceled':
      return { badge: 'Ended', tone: 'bad', detail: 'No new leases. Its apps and data are kept: renew to get the same phone back.', action: 'Renew' }
    case 'active':
      if (phone.provisioning) return { badge: 'Setting up', detail: PROVISIONING_DETAIL[phone.provisioning], action: 'Manage' }
      if (phone.cancelAtPeriodEnd) return { badge: 'Canceled', tone: 'bad', detail: end ? `Works until ${end}, then its data is kept.` : 'Works until the end of the period.', action: 'Manage' }
      return { badge: 'Active', tone: 'good', detail: end ? `Renews on ${end}. Current rate: ${price} per month.` : `${price} per month.`, action: 'Manage' }
  }
}

/** The phones the volume discount counts: the ones with a paid subscription. */
function paidCloudPhones(phones: DashboardCloudPhone[]): number {
  return phones.filter((phone) => phone.status === 'active' || phone.status === 'past_due').length
}

/** Rented cloud iPhones: status, Manage or Renew (both through /cloud-phones/new), Rename. */
function CloudPhones({ phones, rename, salesOpen }: { phones: DashboardCloudPhone[]; rename: (formData: FormData) => Promise<void>; salesOpen: boolean }) {
  if (!phones.length) {
    return (
      <div className='rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-balance text-muted-foreground'>
        No cloud iPhone yet. It runs real iOS in our cloud: your agents use it through MCP, the CLI or the API, without a Mac or iPhone of yours.
      </div>
    )
  }
  return (
    <ul className='flex flex-col divide-y divide-border rounded-xl border border-border'>
      {phones.map((phone) => {
        const row = cloudPhoneRow(phone, formatUsd(cloudPhoneUnitPrice(paidCloudPhones(phones))))
        return (
          <li key={phone.cloudPhoneId} className='flex flex-col gap-3 px-4 py-3.5'>
            <div className='flex items-center gap-4'>
              <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
                <span className='truncate text-sm font-medium text-foreground'>{phone.name}</span>
                <span className='text-xs text-pretty text-muted-foreground'>{!salesOpen && phone.status === 'canceled' ? 'No new leases. Its apps and data are kept. A renewal needs an invite.' : row.detail}</span>
              </div>
              <Badge tone={row.tone}>{row.badge}</Badge>
              {salesOpen || phone.hasSubscription ? <a
                href={`/cloud-phones/new?phone=${phone.cloudPhoneId}`}
                className='flex h-8 items-center whitespace-nowrap rounded-md border border-border px-3 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring'
              >
                {salesOpen ? row.action : 'Manage'}
              </a> : null}
            </div>
            <details className='group text-xs'>
              <summary className='w-fit cursor-pointer list-none text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden'>Rename</summary>
              <form action={rename} className='mt-2 flex max-w-sm items-center gap-2'>
                <input type='hidden' name='cloudPhoneId' value={phone.cloudPhoneId} />
                <input
                  name='name'
                  required
                  maxLength={40}
                  defaultValue={phone.name}
                  autoComplete='off'
                  className='h-8 min-w-0 flex-1 rounded-md border border-border bg-transparent px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring'
                />
                <button type='submit' className='h-8 cursor-pointer rounded-md border border-border px-3 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground'>Save</button>
              </form>
            </details>
          </li>
        )
      })}
    </ul>
  )
}

function SourceAccess({ isPro, access, request, remove }: {
  isPro: boolean
  access: DashboardSourceAccess | null
  request: (formData: FormData) => Promise<void>
  remove: (formData: FormData) => Promise<void>
}) {
  if (!isPro) {
    return (
      <p className='text-sm text-muted-foreground'>
        Pro subscribers get read access to the daemon repo and the private skills on GitHub, under the{' '}
        <a href='/docs/source-license' className='underline underline-offset-4 hover:text-foreground'>source license</a>.
      </p>
    )
  }
  return (
    <div className='flex flex-col gap-4'>
      {access ? (
        <div className='flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground'>
          <span>
            Invited <code className='font-mono text-foreground'>{access.login}</code>.{' '}
            Accept the invite on <a href={access.invitationsUrl} className='underline underline-offset-4 hover:text-foreground'>GitHub</a>,
            then open <a href={access.repoUrl} className='underline underline-offset-4 hover:text-foreground'>the repo</a>.
          </span>
          <RowAction action={remove} name='confirm' value='1' pendingText='Removing…'>Remove</RowAction>
        </div>
      ) : null}
      <SourceAccessForm action={request} defaultLogin={access?.login} />
      <p className='text-xs text-muted-foreground'>
        By requesting access you accept the{' '}
        <a href='/docs/source-license' className='underline underline-offset-4 hover:text-foreground'>source license</a>:
        do not publish, share or redistribute the code.
      </p>
    </div>
  )
}

export function DashboardPage({
  email,
  name,
  entitlement,
  subscription,
  cloudPhones,
  cloudSalesOpen,
  renameCloudPhone,
  macs,
  devices,
  sourceAccess,
  mcpUrl,
  signOutMac,
  removeDevice,
  requestSourceAccess,
  removeSourceAccess,
}: {
  email: string
  name: string
  entitlement: Entitlement
  subscription: Subscription | null
  cloudPhones: DashboardCloudPhone[]
  cloudSalesOpen: boolean
  renameCloudPhone: (formData: FormData) => Promise<void>
  macs: DashboardMac[]
  devices: DashboardDevice[]
  sourceAccess: DashboardSourceAccess | null
  mcpUrl: string
  signOutMac: (formData: FormData) => Promise<void>
  removeDevice: (formData: FormData) => Promise<void>
  requestSourceAccess: (formData: FormData) => Promise<void>
  removeSourceAccess: (formData: FormData) => Promise<void>
}) {
  const isPro = entitlement.plan === 'pro'

  return (
    <div className='mx-auto flex w-full max-w-2xl flex-1 flex-col gap-16 px-6 py-10'>
      <Head>
        <Head.Title>Dashboard</Head.Title>
      </Head>

      <div className='flex flex-col gap-2'>
        <h1 className='text-4xl tracking-tight text-pretty text-foreground' style={SERIF}>
          {name ? `Hi, ${name.split(' ')[0]}` : 'Your account'}
        </h1>
        <p className='text-sm text-muted-foreground'>{email}</p>
      </div>

      <Section title='Plan' description='Free for one iPhone and 10 phone tasks per month. Pro is $99 per month per Mac, for unlimited iPhones on it and unlimited tasks.'>
        <PlanStatus entitlement={entitlement} subscription={subscription} />
        <div className='flex flex-wrap items-center gap-x-4 gap-y-2'>
          <SubscribeLink className={cn(isPro ? SECONDARY : PRIMARY, 'w-auto px-5')}>
            {isPro ? 'Manage subscription' : 'Subscribe for $99/month per Mac'}
          </SubscribeLink>
          <span className='text-xs text-muted-foreground'>
            {isPro ? 'Add Macs, change card, get invoices or cancel in Stripe.' : 'Secure checkout with Stripe. Cancel anytime.'}
          </span>
        </div>
      </Section>

      {cloudSalesOpen || cloudPhones.length > 0 ? (
        <Section title='Cloud iPhones (Alpha)' description={`Real iOS in our cloud, $${CLOUD_PHONE_PRICE} per month each, ${CLOUD_PHONE_DISCOUNT_TIERS[0].percent}% less from ${CLOUD_PHONE_DISCOUNT_TIERS[0].from} phones. Billed apart from the plan.`}>
          <CloudPhones phones={cloudPhones} rename={renameCloudPhone} salesOpen={cloudSalesOpen} />
          {cloudSalesOpen ? (
            <div className='flex flex-wrap items-center gap-x-4 gap-y-2'>
              <a href='/cloud-phones/new' className={cn(cloudPhones.length ? SECONDARY : PRIMARY, 'w-auto px-5')}>
                Rent a cloud iPhone for {formatUsd(cloudPhoneUnitPrice(paidCloudPhones(cloudPhones) + 1))}/month
              </a>
              <span className='text-xs text-muted-foreground'>Cancel anytime. A canceled phone keeps its apps and data.</span>
            </div>
          ) : <p className='text-sm text-muted-foreground'>New cloud iPhones have a waitlist. Your phones and their billing stay available.</p>}
        </Section>
      ) : null}

      <Section
        title='iPhones and paid Macs'
        description='Bound on their first lease. Remove one to switch: the next lease binds again.'
      >
        <BoundDevices devices={devices} paidMacs={entitlement.paidMacs} virtualMacs={entitlement.virtual.macs} removeDevice={removeDevice} />
      </Section>

      {entitlement.virtual.trialUsed ? (
        <Section title='Virtual iPhones' description={`iPhones that run on your own Mac, $${VIRTUAL_IPHONE_PRICE_PER_MAC} per month per Mac. Billed apart from the plan.`}>
          <VirtualAddonStatus addon={entitlement.virtual} />
        </Section>
      ) : null}

      <Section title='Source code' description='Read-only access to the Swift daemon and the private skills on GitHub.'>
        <SourceAccess isPro={isPro} access={sourceAccess} request={requestSourceAccess} remove={removeSourceAccess} />
      </Section>

      <Section title='MCP server' description='Add this URL as a remote MCP server in Claude, Cursor or opencode.'>
        <CopyField value={mcpUrl} />
      </Section>

      <Section title='Macs' description='Macs signed in with this account. MCP clients reach the iPhones on online Macs; use the MCP name to pick one.'>
        {macs.length ? (
          <ul className='flex flex-col divide-y divide-border rounded-xl border border-border'>
            {macs.map((mac) => (
              <li key={mac.sessionId} className='flex items-center gap-4 px-4 py-3.5'>
                <span className={cn('size-2 shrink-0 rounded-full', mac.online ? 'bg-emerald-500' : 'bg-muted-foreground/40')} aria-hidden />
                <div className='flex min-w-0 flex-1 flex-col gap-0.5'>
                  <span className='truncate text-sm font-medium text-foreground'>{mac.name}</span>
                  <span className='flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground'>
                    {mac.slug ? <code className='font-mono text-foreground/80'>{mac.slug}</code> : null}
                    {mac.slug ? <span aria-hidden>·</span> : null}
                    {mac.version ? <span className='tabular-nums'>v{mac.version}</span> : null}
                    {mac.version ? <span aria-hidden>·</span> : null}
                    <span className='whitespace-nowrap'>Signed in {formatDay(mac.signedInAt)}</span>
                  </span>
                </div>
                <span className={cn('whitespace-nowrap text-xs', mac.online ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground')}>
                  {mac.online ? 'Online' : `Last seen ${formatDay(mac.lastUsedAt)}`}
                </span>
                <RowAction action={signOutMac} name='sessionId' value={mac.sessionId} pendingText='Signing out…'>Sign out</RowAction>
              </li>
            ))}
          </ul>
        ) : (
          <div className='rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-balance text-muted-foreground'>
            No Mac yet. Run <code className='font-mono text-foreground'>npx ghosthand setup</code> and click Sign in with Google.
          </div>
        )}
      </Section>

      <Section title='Get started' description='Give your agent the skill or the MCP server, then connect the iPhone once.'>
        <QuickStart mcpUrl={mcpUrl} />
      </Section>

      <footer className='mt-auto flex gap-6 border-t border-border pt-6 text-sm text-muted-foreground'>
        <Link href='/' className='hover:text-foreground'>Docs</Link>
        <a href='https://github.com/ghosthand-dev/ghosthand' className='hover:text-foreground'>GitHub</a>
        <a href='https://x.com/ghosthandapp' className='hover:text-foreground'>X</a>
        {/* A holocron page: Link's typed routes only know this app's pages. */}
        <a href='/docs/privacy' className='hover:text-foreground'>Privacy</a>
      </footer>
    </div>
  )
}
