// Plan rules: pure functions, no I/O. Plans limit devices and phone tasks, never time.
//
//   free ── one iPhone (any Mac), ──▶ subscribe ──▶ pro: $99/month per Mac, unlimited
//           10 task prompts/month                       iPhones on each paid Mac and tasks,
//                                                       plus read access to the daemon source
//
// The daemon asks /api/cli/lease-check at every acquire and does what `leaseDecision`
// says, so a running lease is never stopped. Devices bind on their first lease; the
// dashboard removes them to switch.
//
// Cloud phones are separate subscriptions (kind cloud_phone, $59/month each). They never
// make an org Pro; an allowed one only lifts the Free task limit.
//
// Virtual iPhones on the user's own Mac need the add-on (kind virtual_iphone): $99/month per
// Mac (Stripe quantity), 7-day trial with a card, on Free or Pro. A Mac takes an add-on slot
// (org_device kind virtual_mac) on its first virtual iPhone lease; virtual iPhones never bind
// a phone row, so they never take Free's one iPhone. plans/decisions/virtual-iphone-addon.md

export const PRO_PRICE_LOOKUP_KEY = 'ghosthand_pro_monthly'
export const CLOUD_PHONE_PRICE_LOOKUP_KEY = 'ghosthand_cloud_phone_monthly'
export const VIRTUAL_IPHONE_PRICE_LOOKUP_KEY = 'ghosthand_virtual_iphone_monthly'
/** USD per Mac per month for the virtual iPhone add-on (the Stripe price; only for page text). */
export const VIRTUAL_IPHONE_PRICE_PER_MAC = 99
/** Free days before the first charge; once per org, with a card. */
export const VIRTUAL_IPHONE_TRIAL_DAYS = 7
/** USD per cloud phone per month (the Stripe price; only for page text). */
export const CLOUD_PHONE_PRICE = 59
/**
 * Volume discount on cloud phones: every cloud phone of an account gets the percent of the
 * highest tier its number of paid cloud phones reaches. Each phone is its own subscription, so
 * the discount is a Stripe coupon on every one of them (lib/stripe.ts). The pricing slider shows it.
 */
export const CLOUD_PHONE_DISCOUNT_TIERS = [
  { from: 5, percent: 10 },
  { from: 10, percent: 20 },
  { from: 20, percent: 30 },
] as const
/** Coupon ids are this plus the percent, so a tier with a new percent is a new coupon. */
export const CLOUD_PHONE_COUPON_PREFIX = 'ghosthand_cloud_volume_'
/** Products of other apps share the Stripe account; ours have metadata.app = ghosthand. */
export const STRIPE_PRODUCT_APP = 'ghosthand'
/** USD per paid Mac per month (the Stripe price; only for page text). */
export const PRO_PRICE_PER_MAC = 99
/** Highest Mac quantity Checkout offers; more through support. */
export const MAX_PAID_MACS = 50

/** Stripe statuses that keep Pro. past_due: Stripe is still retrying the card. */
export const PRO_STATUSES = ['active', 'past_due'] as const
/** Statuses that must go to the billing portal instead of a second Checkout. */
export const EXISTING_STATUSES = ['active', 'past_due', 'trialing', 'incomplete', 'unpaid', 'paused'] as const

const DAY_MS = 24 * 60 * 60 * 1000
/** How long the daemon may allow a known iPhone offline after the last answer. */
const FREE_OFFLINE_DAYS = 7
/** Pro offline grace after the paid period ends, so a late renewal webhook stops nobody. */
const PRO_GRACE_DAYS = 3
/** A trial past its end still counts this long: Stripe charges and sets active at the end, but the
 *  webhook can be late or lost until the daily reconcile. */
const TRIAL_GRACE_DAYS = 1

/** Percent off each cloud phone for an account with `phones` paid cloud phones. 0: no discount. */
export function cloudPhoneDiscountPercent(phones: number): number {
  return CLOUD_PHONE_DISCOUNT_TIERS.findLast((tier) => phones >= tier.from)?.percent ?? 0
}

/** USD per cloud phone per month for an account with `phones` paid cloud phones. */
export function cloudPhoneUnitPrice(phones: number): number {
  return (CLOUD_PHONE_PRICE * (100 - cloudPhoneDiscountPercent(phones))) / 100
}

export function isProStatus(status: string): boolean {
  return PRO_STATUSES.some((s) => s === status)
}

export function isExistingStatus(status: string): boolean {
  return EXISTING_STATUSES.some((s) => s === status)
}

export type Plan = 'free' | 'pro'
export const SUBSCRIPTION_KINDS = ['pro', 'cloud_phone', 'virtual_iphone'] as const
export type SubscriptionKind = (typeof SUBSCRIPTION_KINDS)[number]

/** Products and Checkouts carry metadata.kind (cloud_phone, virtual_iphone); old Pro ones have none. */
export function subscriptionKind(metadata: Record<string, string> | null | undefined): SubscriptionKind {
  return SUBSCRIPTION_KINDS.find((kind) => kind === metadata?.kind) ?? 'pro'
}

/** Stripe statuses that keep the add-on: trialing is the free week, past_due Stripe still retrying. */
export const VIRTUAL_IPHONE_ALLOWED_STATUSES = ['active', 'trialing', 'past_due'] as const

export function isVirtualIphoneAllowed(status: string | null | undefined): boolean {
  return VIRTUAL_IPHONE_ALLOWED_STATUSES.some((s) => s === status)
}

export type Entitlement = {
  plan: Plan
  /** Subscription quantity: Macs with unlimited iPhones. 0 on free. */
  paidMacs: number
  /** Cloud phone subscriptions that allow leases. Never part of the plan. */
  cloudPhones: number
  /** Read access to ghosthand-dev/ghosthand-daemon. */
  sourceAccess: boolean
  /** One line for the user, without links: the daemon adds them. */
  notice: string | null
  /** The daemon caches an allowed iPhone until then when ghosthand.dev is unreachable. */
  validUntil: Date
  /** The virtual iPhone add-on, apart from the plan. */
  virtual: VirtualAddon
}

export type VirtualAddon = {
  /** Subscription quantity of the allowed add-on (trial included): Macs that may run virtual iPhones. */
  macs: number
  /** The org had an add-on subscription before, so Checkout gives no second trial. */
  trialUsed: boolean
  /** End of the free week while trialing. */
  trialEndsAt: Date | null
  notice: string | null
  /** Offline cache of an allowed virtual iPhone, like `validUntil`. */
  validUntil: Date
}

type SubscriptionRow = { kind: SubscriptionKind; status: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: Date | null; paidMacs: number }

export function entitlementFor({ subscriptions, now }: { subscriptions: SubscriptionRow[]; now: Date }): Entitlement {
  const pro = subscriptions.filter((s) => s.kind === 'pro' && isProStatus(s.status))
  const cloudPhones = subscriptions.filter((s) => s.kind === 'cloud_phone' && isCloudPhoneAllowed(s.status)).length
  const virtual = virtualAddonFor({ subscriptions, now })
  if (!pro.length) {
    return { plan: 'free', paidMacs: 0, cloudPhones, sourceAccess: false, notice: null, validUntil: new Date(now.getTime() + FREE_OFFLINE_DAYS * DAY_MS), virtual }
  }
  const first = pro[0]!
  const notice = first.status === 'past_due'
    ? 'Your last ghosthand payment failed. Update the card before Stripe cancels the plan.'
    : first.cancelAtPeriodEnd && first.currentPeriodEnd
      ? `Your ghosthand plan ends on ${formatDay(first.currentPeriodEnd)}.`
      : null
  const periodEnd = first.currentPeriodEnd ?? now
  return {
    plan: 'pro',
    paidMacs: pro.reduce((sum, s) => sum + s.paidMacs, 0),
    cloudPhones,
    sourceAccess: true,
    notice,
    validUntil: new Date(Math.max(periodEnd.getTime(), now.getTime()) + PRO_GRACE_DAYS * DAY_MS),
    virtual,
  }
}

function virtualAddonFor({ subscriptions, now }: { subscriptions: SubscriptionRow[]; now: Date }): VirtualAddon {
  const rows = subscriptions.filter((s) => s.kind === 'virtual_iphone')
  // A trial past its end and its grace counts as ended even before Stripe's webhook says so.
  const trialOver = (s: SubscriptionRow) => s.status === 'trialing' && (!s.currentPeriodEnd || s.currentPeriodEnd.getTime() + TRIAL_GRACE_DAYS * DAY_MS <= now.getTime())
  const allowed = rows.filter((s) => isVirtualIphoneAllowed(s.status) && !trialOver(s))
  const first = allowed[0]
  if (!first) return { macs: 0, trialUsed: rows.length > 0, trialEndsAt: null, notice: null, validUntil: now }
  const end = first.currentPeriodEnd
  const trialEndsAt = first.status === 'trialing' ? end : null
  const notice = first.status === 'past_due'
    ? 'Your last payment for virtual iPhones failed. Update the card before Stripe cancels the add-on.'
    : first.cancelAtPeriodEnd && end
      ? `Virtual iPhones end on ${formatDay(end)}: the add-on is canceled.`
      : trialEndsAt
        ? `The virtual iPhone trial ends on ${formatDay(trialEndsAt)}; then the add-on costs $${VIRTUAL_IPHONE_PRICE_PER_MAC}/month per Mac.`
        : null
  return {
    macs: allowed.reduce((sum, s) => sum + s.paidMacs, 0),
    trialUsed: true,
    trialEndsAt,
    notice,
    // Offline, a trial counts until its end and grace only; a paid add-on gets Pro's grace.
    validUntil: trialEndsAt ? new Date(trialEndsAt.getTime() + TRIAL_GRACE_DAYS * DAY_MS) : new Date(Math.max((end ?? now).getTime(), now.getTime()) + PRO_GRACE_DAYS * DAY_MS),
  }
}

export type DeviceKind = 'phone' | 'mac' | 'virtual_mac'
export type BoundDevice = { kind: DeviceKind; deviceHash: string; name: string; slot: number }
export type DeviceRef = { hash: string; name: string }
/** usb: a real iPhone on the Mac; virtual: a virtual iPhone running on the Mac. */
export type PhoneKind = 'usb' | 'virtual'

export type LeaseDecision =
  | { allowed: true; bind: { kind: DeviceKind; slot: number } | null }
  | { allowed: false; limit: 'phone' | 'mac' | 'virtual'; message: string }

/**
 * May this iPhone on this Mac be leased? A paid Mac (slot below `paidMacs`) takes any
 * iPhone, and the one free iPhone works on any Mac. Another iPhone on an unpaid Mac binds
 * this Mac to a free paid slot, if one is left. `bind` is the slot to upsert for this device first; it can lose a race
 * (unique slot), then the caller decides again. A virtual iPhone follows only the add-on
 * (`virtualLeaseDecision`).
 */
export function leaseDecision({ entitlement, devices, phone, mac, kind = 'usb' }: {
  entitlement: Entitlement
  devices: BoundDevice[]
  phone: DeviceRef
  mac: DeviceRef
  kind?: PhoneKind
}): LeaseDecision {
  if (kind === 'virtual') return virtualLeaseDecision({ addon: entitlement.virtual, devices, mac })
  const macs = devices.filter((d) => d.kind === 'mac')
  const thisMac = macs.find((d) => d.deviceHash === mac.hash)
  if (thisMac && thisMac.slot < entitlement.paidMacs) return { allowed: true, bind: null }
  // The free iPhone first: using it on a laptop must not take a paid Mac slot.
  const freePhone = devices.find((d) => d.kind === 'phone' && d.slot === 0)
  if (!freePhone) return { allowed: true, bind: { kind: 'phone', slot: 0 } }
  if (freePhone.deviceHash === phone.hash) return { allowed: true, bind: null }
  // Also moves a bound Mac left above a lowered quantity into a slot freed since.
  const freeSlot = firstFreeSlot(macs, entitlement.paidMacs)
  if (freeSlot !== null) return { allowed: true, bind: { kind: 'mac', slot: freeSlot } }

  if (entitlement.paidMacs > 0) {
    const paid = macs.filter((d) => d.slot < entitlement.paidMacs).map((d) => d.name)
    return {
      allowed: false,
      limit: 'mac',
      message: `${mac.name} is not a paid Mac: the plan pays for ${plural(entitlement.paidMacs, 'Mac')} (${paid.join(', ')}). `
        + `Here only the free iPhone (${freePhone.name}) can be leased. Add a Mac in billing, or remove one on the dashboard.`,
    }
  }
  return {
    allowed: false,
    limit: 'phone',
    message: `The free plan covers one iPhone: ${freePhone.name}. Remove it on the dashboard to switch, `
      + `or subscribe to Pro ($99/month per Mac) for unlimited iPhones.`,
  }
}

/** Why an org without the add-on cannot use virtual iPhones, without links: callers add them. */
export function virtualAddonRequired({ addon, macName }: { addon: VirtualAddon; macName?: string }): string {
  const price = `$${VIRTUAL_IPHONE_PRICE_PER_MAC}/month per Mac`
  const where = macName ? ` on ${macName}` : ''
  // Checkout decides the trial (it also asks Stripe), so this text never promises one.
  return addon.trialUsed
    ? `Virtual iPhones need the virtual iPhone add-on, and it is not active on this account (the trial or the subscription ended). Subscribe (${price}) to use them${where}.`
    : `Virtual iPhones need the virtual iPhone add-on (${price}, a first subscription starts with ${VIRTUAL_IPHONE_TRIAL_DAYS} days free). Subscribe to use them${where}.`
}

/** What /subscribe (Pro) and /virtual-iphones/subscribe (the add-on) do. */
export type PerMacCheckout = { action: 'portal' } | { action: 'reuse'; url: string } | { action: 'checkout'; trial: boolean }

/**
 * From the org's rows, its subscriptions in Stripe (the webhook can lag) and its open Checkouts:
 * the portal when one of `kind` exists, the open Checkout of `kind` (two tabs, one subscription),
 * else a new Checkout. The add-on's trial only once per org: never after any earlier add-on
 * subscription in Postgres or Stripe.
 */
export function perMacCheckout({ kind, local, remote, open }: {
  kind: 'pro' | 'virtual_iphone'
  local: { kind: SubscriptionKind }[]
  remote: { kind: SubscriptionKind; status: string }[]
  open: { kind: SubscriptionKind; url: string | null }[]
}): PerMacCheckout {
  const remoteOfKind = remote.filter((s) => s.kind === kind)
  if (remoteOfKind.some((s) => isExistingStatus(s.status))) return { action: 'portal' }
  const reusable = open.find((c) => c.kind === kind && c.url)
  if (reusable?.url) return { action: 'reuse', url: reusable.url }
  const trial = kind === 'virtual_iphone' && !local.some((s) => s.kind === kind) && remoteOfKind.length === 0
  return { action: 'checkout', trial }
}

/**
 * May a virtual iPhone run on this Mac? Only the add-on decides: a Mac in an add-on slot
 * (below `addon.macs`) runs any number of them; another Mac takes a free slot. Never binds
 * the phone, so the Free plan's one iPhone and Pro's paid Macs are untouched.
 */
function virtualLeaseDecision({ addon, devices, mac }: { addon: VirtualAddon; devices: BoundDevice[]; mac: DeviceRef }): LeaseDecision {
  if (addon.macs === 0) return { allowed: false, limit: 'virtual', message: virtualAddonRequired({ addon, macName: mac.name }) }
  const macs = devices.filter((d) => d.kind === 'virtual_mac')
  const thisMac = macs.find((d) => d.deviceHash === mac.hash)
  if (thisMac && thisMac.slot < addon.macs) return { allowed: true, bind: null }
  const freeSlot = firstFreeSlot(macs, addon.macs)
  if (freeSlot !== null) return { allowed: true, bind: { kind: 'virtual_mac', slot: freeSlot } }
  const paid = macs.filter((d) => d.slot < addon.macs).map((d) => d.name)
  return {
    allowed: false,
    limit: 'virtual',
    message: `${mac.name} is not in the virtual iPhone add-on: it pays for ${plural(addon.macs, 'Mac')} (${paid.join(', ')}). `
      + 'Add a Mac to the add-on in billing, or remove one on the dashboard.',
  }
}

/** Phone task prompts per UTC calendar month on Free. Each prompt runs the model, so it costs us tokens. */
export const FREE_TASKS_PER_MONTH = 10

/** First instant of `now`'s UTC month: Free task prompts count from here. */
export function taskMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
}

export type TaskDecision = { allowed: true } | { allowed: false; message: string }

/** May the org start one more task prompt? `used`: prompts since `taskMonthStart(now)`. */
export function taskDecision({ entitlement, used, now, subscribeUrl }: {
  entitlement: Entitlement
  used: number
  now: Date
  subscribeUrl: string
}): TaskDecision {
  if (entitlement.plan === 'pro' || entitlement.cloudPhones > 0 || used < FREE_TASKS_PER_MONTH) return { allowed: true }
  const start = taskMonthStart(now)
  const reset = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1))
  return {
    allowed: false,
    message: `The free plan includes ${FREE_TASKS_PER_MONTH} phone tasks per month, and this month's are used up (they reset on ${formatDay(reset)}). `
      + `Subscribe to Pro ($${PRO_PRICE_PER_MAC}/month per Mac) for unlimited tasks: ${subscribeUrl}`,
  }
}

/** Stripe statuses that allow leases of a cloud phone. past_due: Stripe is still retrying. */
export const CLOUD_PHONE_ALLOWED_STATUSES = ['active', 'trialing', 'past_due'] as const

/** The one access rule of a cloud phone: the status of the subscription linked to it (null: none yet). */
export function isCloudPhoneAllowed(subscriptionStatus: string | null | undefined): boolean {
  return CLOUD_PHONE_ALLOWED_STATUSES.some((s) => s === subscriptionStatus)
}

export type CloudPhoneStatus = 'pending' | 'active' | 'past_due' | 'canceled'

/** What the dashboard says about a phone, from its linked subscription. canceled keeps the storage. */
export function cloudPhoneStatus(subscriptionStatus: string | null | undefined): CloudPhoneStatus {
  if (!subscriptionStatus || subscriptionStatus === 'incomplete') return 'pending'
  if (subscriptionStatus === 'past_due') return 'past_due'
  if (isCloudPhoneAllowed(subscriptionStatus)) return 'active'
  return 'canceled'
}

/**
 * Whether a subscription of a cloud phone becomes the one linked to its row. The linked
 * one stays; another (a renewal after cancel) takes over only when it allows leases and the
 * linked one does not, so late events of the old canceled subscription never block the renewal.
 */
export function linksCloudPhone({ phone, subscription }: {
  phone: { subscriptionId: string | null; subscriptionStatus: string | null } | null
  subscription: { subscriptionId: string; status: string }
}): boolean {
  if (!phone || phone.subscriptionId === null || phone.subscriptionId === subscription.subscriptionId) return true
  return isCloudPhoneAllowed(subscription.status) && !isCloudPhoneAllowed(phone.subscriptionStatus)
}

function firstFreeSlot(rows: BoundDevice[], limit: number): number | null {
  for (let slot = 0; slot < limit; slot++) {
    if (!rows.some((r) => r.slot === slot)) return slot
  }
  return null
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

/** "$59", "$53.10", "$1,062": cents only when there are some. */
export function formatUsd(dollars: number): string {
  return '$' + dollars.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(dollars) ? 0 : 2, maximumFractionDigits: 2 })
}

/** "Oct 15, 2026" in UTC, the same on server and client. */
export function formatDay(date: Date): string {
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}
