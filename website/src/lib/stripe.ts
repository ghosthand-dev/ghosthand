// Stripe: clients per account, customers, Checkout, portal, and the webhook mirror.
//
// Rows store the Stripe account id (stripe_customer, subscription). Today one account
// is configured (STRIPE_ACCOUNT_ID + STRIPE_SECRET_KEY, shared with Playwriter). To move
// to a new account: add its keys to `stripeAccounts()`, point STRIPE_ACCOUNT_ID at it.
// Old subscriptions keep renewing and opening the portal on their own account.

import { env } from 'cloudflare:workers'
import Stripe from 'stripe'
import * as orm from 'drizzle-orm'
import * as schema from 'db/schema'
import { getDb, type Org } from '../db.ts'
import {
  CLOUD_PHONE_ALLOWED_STATUSES, CLOUD_PHONE_COUPON_PREFIX, CLOUD_PHONE_PRICE_LOOKUP_KEY, cloudPhoneDiscountPercent, EXISTING_STATUSES, isCloudPhoneAllowed, isExistingStatus, linksCloudPhone,
  MAX_PAID_MACS, perMacCheckout, PRO_PRICE_LOOKUP_KEY, STRIPE_PRODUCT_APP, SUBSCRIPTION_KINDS, subscriptionKind, type SubscriptionKind,
  VIRTUAL_IPHONE_PRICE_LOOKUP_KEY, VIRTUAL_IPHONE_TRIAL_DAYS,
} from './billing.ts'
import { cloudPhoneCoupon, paidCloudSubscriptions, syncCloudPhoneDiscounts } from './cloud-discount.ts'
import { DEFAULT_TEMPLATE } from '../cloud/core.ts'
import { getCloudPhones } from '../cloud/fleet.ts'
import { canRentCloudPhone } from '../cloud/access.ts'
import { captureException } from '../telemetry.ts'

/** Secret key per Stripe account id. */
function stripeAccounts(): Record<string, string> {
  return { [env.STRIPE_ACCOUNT_ID]: env.STRIPE_SECRET_KEY }
}

/** The account new customers and checkouts use. */
export function checkoutAccountId(): string {
  return env.STRIPE_ACCOUNT_ID
}

export function stripeFor(accountId: string): Stripe {
  const key = stripeAccounts()[accountId]
  if (!key) throw new Error(`no secret key configured for Stripe account ${accountId}`)
  return new Stripe(key, { httpClient: Stripe.createFetchHttpClient() })
}

/** The only place that creates Stripe customers: one per (org, account). */
export async function getOrCreateStripeCustomer({ org, email, accountId }: { org: Org; email: string; accountId: string }): Promise<string> {
  const db = getDb()
  const existing = await db.query.stripeCustomer.findFirst({ where: { orgId: org.orgId, stripeAccountId: accountId } })
  if (existing) return existing.stripeCustomerId
  const customer = await stripeFor(accountId).customers.create({ email, name: org.name, metadata: { orgId: org.orgId, app: STRIPE_PRODUCT_APP } })
  const inserted = await db.insert(schema.stripeCustomer)
    .values({ stripeCustomerId: customer.id, orgId: org.orgId, stripeAccountId: accountId })
    .onConflictDoNothing({ target: [schema.stripeCustomer.orgId, schema.stripeCustomer.stripeAccountId] })
    .returning()
  if (inserted.length) return customer.id
  // A concurrent request won the insert: use its customer, drop ours.
  await stripeFor(accountId).customers.del(customer.id).catch((cause) => {
    captureException(cause, { tags: { handler: 'getOrCreateStripeCustomer' } })
  })
  const winner = await db.query.stripeCustomer.findFirst({ where: { orgId: org.orgId, stripeAccountId: accountId } })
  if (!winner) throw new Error(`stripe customer for org ${org.orgId} vanished`)
  return winner.stripeCustomerId
}

/** Subscriptions priced per Mac, one per org: Pro and the virtual iPhone add-on. */
export type PerMacKind = 'pro' | 'virtual_iphone'

const PER_MAC_PRICES: Record<PerMacKind, string> = { pro: PRO_PRICE_LOOKUP_KEY, virtual_iphone: VIRTUAL_IPHONE_PRICE_LOOKUP_KEY }

/**
 * Where /subscribe (Pro) and /virtual-iphones/subscribe (the add-on) send the browser: the
 * billing portal when the org already has that subscription (any account, any live status),
 * otherwise a new Checkout. Other kinds are ignored: a cloud phone never stands for Pro.
 * The add-on's Checkout starts a trial with a card, once per org.
 */
export async function subscribeRedirectUrl({ org, email, returnUrl, kind }: { org: Org; email: string; returnUrl: string; kind: PerMacKind }): Promise<string> {
  const live = org.subscriptions.find((s) => s.kind === kind && isExistingStatus(s.status))
  if (live) return portalUrl({ accountId: live.stripeAccountId, customerId: live.stripeCustomerId, returnUrl, kind })

  const accountId = checkoutAccountId()
  const stripe = stripeFor(accountId)
  const customerId = await getOrCreateStripeCustomer({ org, email, accountId })
  // The webhook can lag behind a finished Checkout: ask Stripe too. All of them: the trial check needs ended ones.
  const remote = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 }).autoPagingToArray({ limit: 1000 })
  const open = await stripe.checkout.sessions.list({ customer: customerId, status: 'open', limit: 10 })
  const decision = perMacCheckout({
    kind,
    local: org.subscriptions,
    remote: remote.map((s) => ({ kind: subscriptionKind(s.metadata), status: s.status })),
    open: open.data.filter((c) => c.mode === 'subscription' && c.metadata?.app === STRIPE_PRODUCT_APP).map((c) => ({ kind: subscriptionKind(c.metadata), url: c.url })),
  })
  if (decision.action === 'portal') return portalUrl({ accountId, customerId, returnUrl, kind })
  if (decision.action === 'reuse') return decision.url
  const { trial } = decision
  const lookupKey = PER_MAC_PRICES[kind]
  const prices = await stripe.prices.list({ lookup_keys: [lookupKey], active: true })
  const price = prices.data[0]
  if (!price) throw new Error(`no active Stripe price with lookup key ${lookupKey}`)
  const metadata = { orgId: org.orgId, app: STRIPE_PRODUCT_APP, kind }
  const create = (idempotencyKey: string) => stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customerId,
    // Priced per Mac: the quantity is the number of paid Macs.
    line_items: [{ price: price.id, quantity: 1, adjustable_quantity: { enabled: true, minimum: 1, maximum: MAX_PAID_MACS } }],
    success_url: returnUrl,
    cancel_url: returnUrl,
    allow_promotion_codes: true,
    client_reference_id: org.orgId,
    // Card required, also for the trial (plans/decisions/virtual-iphone-addon.md).
    payment_method_collection: 'always',
    ...(kind === 'virtual_iphone' && { payment_method_types: ['card'] }),
    metadata,
    subscription_data: {
      metadata,
      ...(trial && { trial_period_days: VIRTUAL_IPHONE_TRIAL_DAYS, trial_settings: { end_behavior: { missing_payment_method: 'cancel' } } }),
    },
  }, { idempotencyKey })
  // Concurrent requests (double click) get the same session instead of a second one. The site's
  // origin is in the key: preview and production send other URLs, and Stripe refuses a reused
  // key with another body. A trial keeps one key, so racing tabs never start two trials. Stripe
  // keeps keys 24 h, so a replay can answer an expired or completed session: then a new one,
  // keyed by the minute (a completed trial is caught above by the subscription lookup).
  const key = `ghosthand-checkout:${new URL(returnUrl).origin}:${customerId}:${price.id}:${trial ? 'trial' : 'paid'}`
  const minute = new Date().toISOString().slice(0, 16)
  let checkout = await create(trial ? key : `${key}:${minute}`)
  if (checkout.status !== 'open') checkout = await create(`${key}:${minute}:again`)
  if (checkout.status !== 'open' || !checkout.url) throw new Error(`Stripe Checkout session ${checkout.id} is ${checkout.status}: try again in a minute`)
  return checkout.url
}

/**
 * Where /cloud-phones/new sends the browser. Without `cloudPhoneId`, or with an unpaid
 * pending one: Checkout for a new phone on this environment's pending row, reused so double
 * clicks and abandoned Checkouts never pile up rows. With a phone that had a subscription:
 * pay for it again (same id, same storage), or the portal when it is still paid.
 * A phone sold by the other environment (preview and production share the database) is refused.
 */
export async function cloudPhoneCheckoutUrl({ org, userId, email, returnUrl, cloudPhoneId }: {
  org: Org
  userId: string
  email: string
  returnUrl: string
  cloudPhoneId?: string
}): Promise<{ url: string; cloudPhoneId: string } | null> {
  // Without access, billing management of a phone that was rented stays available.
  if (!(await canRentCloudPhone(userId))) {
    if (!cloudPhoneId) return null
    const phone = await getDb().query.cloudPhone.findFirst({ where: { cloudPhoneId, orgId: org.orgId }, with: { subscription: true } })
    if (!phone?.subscription) return null
    const { stripeAccountId: accountId, stripeCustomerId: customerId } = phone.subscription
    return { url: await portalUrl({ accountId, customerId, returnUrl }), cloudPhoneId }
  }
  const db = getDb()
  const environment: string = env.ENVIRONMENT
  const cloudPhones = await getCloudPhones(org.orgId)
  const existing = cloudPhoneId ? cloudPhones.find((p) => p.cloudPhoneId === cloudPhoneId) : undefined
  if (cloudPhoneId && !existing) throw new Error(`cloud phone ${cloudPhoneId} not found in org ${org.orgId}`)
  if (existing?.environment && existing.environment !== environment) {
    throw new Error(`cloud phone ${existing.cloudPhoneId} belongs to the ${existing.environment} site, not ${environment}`)
  }
  const accountId = checkoutAccountId()
  const stripe = stripeFor(accountId)
  const customerId = await getOrCreateStripeCustomer({ org, email, accountId })

  // Pending: never had a subscription and never ran. Legacy pending rows (no environment) are
  // left to the cron; this environment's own pending row takes their place.
  const pending = !existing || (existing.subscriptionId === null && existing.firstRunAt === null)
  const phone = pending
    ? await (async () => {
      // The unique index on the org's unpaid phone per environment makes concurrent clicks share
      // one row. The cron deletes unpaid rows by updatedAt: a reused one starts its day again.
      const t = schema.cloudPhone
      const [unpaid] = await db.insert(t)
        .values({ orgId: org.orgId, name: `Cloud iPhone ${cloudPhones.length + 1}`, template: DEFAULT_TEMPLATE, environment })
        .onConflictDoUpdate({
          target: [t.orgId, t.environment],
          targetWhere: orm.sql`${t.subscriptionId} is null`,
          set: { updatedAt: new Date() },
        })
        .returning()
      return unpaid!
    })()
    : existing!
  if (!pending && isCloudPhoneAllowed(existing!.subscription?.status)) {
    return { url: await portalUrl({ accountId, customerId, returnUrl }), cloudPhoneId: phone.cloudPhoneId }
  }
  // The webhook can lag behind a finished Checkout: a live subscription for this phone goes
  // to the portal, never to a second Checkout that would bill the phone twice.
  // Every subscription that is not canceled, all pages: the volume discount counts them too.
  const remote = await stripe.subscriptions.list({ customer: customerId, limit: 100 }).autoPagingToArray({ limit: 1000 })
  const live = remote.find((s) => s.metadata.cloudPhoneId === phone.cloudPhoneId && isExistingStatus(s.status))
  if (live) {
    await syncSubscription({ accountId, subscriptionId: live.id })
    return { url: await portalUrl({ accountId, customerId, returnUrl }), cloudPhoneId: phone.cloudPhoneId }
  }

  // Every Checkout of a phone with an environment names it, so only that Worker's webhook syncs
  // it. Legacy phones carry none. Unpaid (also after a failed or canceled first payment): a new order.
  const phoneEnvironment = phone.environment ?? undefined
  const newOrder = !!phoneEnvironment && !phone.paidAt
  // Volume discount: this phone's first invoice is at the tier it brings the account to. Once it
  // is paid, the webhook moves the other phones to that tier (syncCloudPhoneDiscounts).
  const coupon = await cloudPhoneCoupon({ stripe, percent: cloudPhoneDiscountPercent(paidCloudSubscriptions(remote).length + 1) })
  const open = await stripe.checkout.sessions.list({ customer: customerId, status: 'open', limit: 10 })
  const sessions = open.data.filter((c) => c.metadata?.cloudPhoneId === phone.cloudPhoneId && c.metadata.environment === phoneEnvironment && c.url)
  const volumeCoupon = (c: Stripe.Checkout.Session) =>
    c.discounts?.map((d) => typeof d.coupon === 'string' ? d.coupon : d.coupon?.id).find((id) => id?.startsWith(CLOUD_PHONE_COUPON_PREFIX)) ?? null
  const reusable = sessions.find((c) => volumeCoupon(c) === coupon)
  if (reusable?.url) return { url: reusable.url, cloudPhoneId: phone.cloudPhoneId }
  // An open Checkout of another volume tier would charge the wrong price: closed, never reused.
  for (const stale of sessions) await stripe.checkout.sessions.expire(stale.id)

  const prices = await stripe.prices.list({ lookup_keys: [CLOUD_PHONE_PRICE_LOOKUP_KEY], active: true })
  const price = prices.data[0]
  if (!price) throw new Error(`no active Stripe price with lookup key ${CLOUD_PHONE_PRICE_LOOKUP_KEY}`)
  const metadata = {
    orgId: org.orgId, app: STRIPE_PRODUCT_APP, kind: 'cloud_phone', cloudPhoneId: phone.cloudPhoneId,
    ...(phoneEnvironment && { environment: phoneEnvironment, buyerUserId: userId }),
  }
  const checkout = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customerId,
    // One subscription per phone, so each phone cancels and renews on its own.
    line_items: [{ price: price.id, quantity: 1 }],
    success_url: returnUrl,
    cancel_url: returnUrl,
    // Stripe takes a discount or promotion codes, never both.
    ...(coupon ? { discounts: [{ coupon }] } : { allow_promotion_codes: true }),
    client_reference_id: org.orgId,
    metadata,
    subscription_data: { metadata },
    ...(newOrder && { custom_text: { submit: { message: NEW_CLOUD_PHONE_CHECKOUT_NOTE } } }),
  }, {
    idempotencyKey: `ghosthand-cloud-checkout:${phone.cloudPhoneId}:${phoneEnvironment ?? 'legacy'}:${price.id}:${coupon ?? 'full'}:${new Date().toISOString().slice(0, 16)}`,
  })
  if (!checkout.url) throw new Error('Stripe Checkout session has no URL')
  return { url: checkout.url, cloudPhoneId: phone.cloudPhoneId }
}

const NEW_CLOUD_PHONE_CHECKOUT_NOTE =
  'Billing starts today. Setup starts right away if space is available. Otherwise, it may take a few days. We’ll email you when your iPhone is ready.'

const PENDING_CLOUD_PHONE_TTL_MS = 24 * 60 * 60 * 1000

/** Cron: drops phones nobody paid for within a day. A late payment recreates the row (syncSubscription). */
export async function deleteAbandonedCloudPhones(): Promise<number> {
  const deleted = await getDb().delete(schema.cloudPhone)
    .where(orm.and(
      orm.isNull(schema.cloudPhone.subscriptionId),
      // Never ran: a paid phone whose subscription row is gone keeps its data.
      orm.isNull(schema.cloudPhone.firstRunAt),
      orm.lt(schema.cloudPhone.updatedAt, new Date(Date.now() - PENDING_CLOUD_PHONE_TTL_MS)),
    ))
    .returning()
  return deleted.length
}

/**
 * The portal opens our own configuration (metadata.app = ghosthand): the account's default
 * belongs to Playwriter too. Ours lets customers change the number of paid Macs (1-50) of the
 * Pro price, cancel at period end, and update cards and invoices. Made once per Stripe account
 * with the API; see docs/plans/pricing-and-repo-split.md (Task 8). The add-on has its own
 * (metadata.kind = virtual_iphone, scripts/stripe-virtual-iphone.ts): listed in one
 * configuration, a customer could switch a Pro subscription to the add-on price.
 */
export async function portalUrl({ accountId, customerId, returnUrl, kind }: { accountId: string; customerId: string; returnUrl: string; kind?: SubscriptionKind }): Promise<string> {
  const stripe = stripeFor(accountId)
  const configurations = await stripe.billingPortal.configurations.list({ active: true, limit: 100 })
  const configKind = kind === 'virtual_iphone' ? kind : undefined
  const configuration = configurations.data.find((c) => c.metadata?.app === STRIPE_PRODUCT_APP && c.metadata?.kind === configKind)
  if (!configuration) throw new Error(`no active billing portal configuration with metadata.app=${STRIPE_PRODUCT_APP} kind=${configKind ?? '(none)'} on Stripe account ${accountId}`)
  const portal = await stripe.billingPortal.sessions.create({ customer: customerId, return_url: returnUrl, configuration: configuration.id })
  return portal.url
}

export type SyncedSubscription = {
  orgId: string
  customerId: string
  status: string
  cancelAtPeriodEnd: boolean
  kind: SubscriptionKind
  /** Cloud phone subscriptions only: the status of the subscription linked to the phone before and
   *  after this sync. `awaitingSetup`: a paid new order of this Worker's environment, not ready yet. */
  cloudPhone: { cloudPhoneId: string; before: string | null; after: string | null; awaitingSetup: boolean } | null
}

/**
 * The kind of one of our products: its metadata.kind. Only the Pro product predates the field: a
 * product without it is Pro only when the Pro price belongs to it. Null for anything else, so a
 * new product created without a kind never mirrors as Pro (source access, paid Macs).
 */
async function productKind({ stripe, product }: { stripe: Stripe; product: Stripe.Product }): Promise<SubscriptionKind | null> {
  const kind = product.metadata.kind
  if (kind) return SUBSCRIPTION_KINDS.find((k) => k === kind) ?? null
  const [pro] = (await stripe.prices.list({ lookup_keys: [PRO_PRICE_LOOKUP_KEY], limit: 1 })).data
  const proProduct = typeof pro?.product === 'string' ? pro.product : pro?.product.id
  return proProduct === product.id ? 'pro' : null
}

/**
 * Mirrors one subscription into Postgres. Re-fetches it, because events can arrive out of
 * order. Ignores subscriptions of other apps on the same Stripe account. A cloud phone
 * subscription may also become the one linked to its `cloud_phone` row (see
 * `linksCloudPhone`). Returns what changed, so the webhook can track it (the daily reconcile must not).
 */
export async function syncSubscription({ accountId, subscriptionId }: { accountId: string; subscriptionId: string }): Promise<SyncedSubscription | null> {
  const stripe = stripeFor(accountId)
  const sub = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['items.data.price.product', 'latest_invoice'] })
  const item = sub.items.data[0]
  const product = item?.price.product
  if (!item || !product || typeof product === 'string' || product.deleted || product.metadata.app !== STRIPE_PRODUCT_APP) return null
  // Preview and production share the database and get the same events: only the Worker that
  // sold a phone syncs its subscriptions. Legacy cloud phone and Pro subscriptions carry none.
  const environment: string = env.ENVIRONMENT
  const subEnvironment = sub.metadata.environment || null
  if (subEnvironment && subEnvironment !== environment) return null

  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id
  const db = getDb()
  const customer = await db.query.stripeCustomer.findFirst({ where: { stripeCustomerId: customerId } })
  const orgId = customer?.orgId ?? sub.metadata.orgId
  if (!orgId || !(await db.query.org.findFirst({ where: { orgId } }))) {
    console.warn(`subscription ${sub.id}: no org for customer ${customerId}`)
    return null
  }
  const kind = await productKind({ stripe, product })
  if (!kind) {
    captureException(new Error(`subscription ${sub.id}: product ${product.id} has no known kind (metadata.kind "${product.metadata.kind ?? ''}")`), { tags: { handler: 'stripe.sync' } })
    return null
  }
  const cloudPhoneId = kind === 'cloud_phone' ? sub.metadata.cloudPhoneId : undefined
  if (kind === 'cloud_phone' && !cloudPhoneId) console.warn(`cloud phone subscription ${sub.id} has no metadata.cloudPhoneId`)
  // Read before the upsert: the linked subscription may be this one.
  const phone = cloudPhoneId ? await db.query.cloudPhone.findFirst({ where: { cloudPhoneId }, with: { subscription: true } }) : undefined
  const record = {
    orgId,
    stripeAccountId: accountId,
    stripeCustomerId: customerId,
    priceId: item.price.id,
    productId: product.id,
    status: sub.status,
    // Stripe moved the period to the item in API 2025-03-31.
    currentPeriodEnd: item.current_period_end ? new Date(item.current_period_end * 1000) : null,
    cancelAtPeriodEnd: sub.cancel_at_period_end,
    paidMacs: item.quantity ?? 1,
    kind,
    updatedAt: new Date(),
  }
  await db.insert(schema.subscription)
    .values({ subscriptionId: sub.id, ...record })
    .onConflictDoUpdate({ target: schema.subscription.subscriptionId, set: record })
  const synced = { orgId, customerId, status: sub.status, cancelAtPeriodEnd: sub.cancel_at_period_end, kind }
  if (!cloudPhoneId) return { ...synced, cloudPhone: null }
  if (phone && (phone.orgId !== orgId || phone.environment !== subEnvironment)) {
    console.warn(`cloud phone ${cloudPhoneId} is ${phone.orgId}/${phone.environment}, subscription ${sub.id} ${orgId}/${subEnvironment}`)
    return { ...synced, cloudPhone: null }
  }
  const before = phone?.subscription?.status ?? null
  const linked = { subscriptionId: phone?.subscriptionId ?? null, subscriptionStatus: phone?.subscription?.status ?? null }
  if (linksCloudPhone({ phone: phone ? linked : null, subscription: { subscriptionId: sub.id, status: sub.status } })) {
    const t = schema.cloudPhone
    const allowed = orm.sql.join(CLOUD_PHONE_ALLOWED_STATUSES.map((status) => orm.sql`${status}`), orm.sql`, `)
    await db.insert(t)
      // No row: the cron deleted the pending phone before a late payment.
      .values({ cloudPhoneId, orgId, name: 'Cloud iPhone', template: DEFAULT_TEMPLATE, subscriptionId: sub.id, environment: subEnvironment })
      .onConflictDoUpdate({
        target: t.cloudPhoneId,
        set: { subscriptionId: sub.id, updatedAt: new Date() },
        // linksCloudPhone again, on the row as it is now: two webhooks that read the same
        // canceled row must not let the old subscription overwrite the renewal.
        setWhere: orm.sql`${t.orgId} = ${orgId} and (${t.subscriptionId} is null or ${t.subscriptionId} = ${sub.id}
          or (${isCloudPhoneAllowed(sub.status)} and not exists (select 1 from ${schema.subscription}
            where ${schema.subscription.subscriptionId} = ${t.subscriptionId} and ${schema.subscription.status} in (${allowed}))))`,
      })
  }
  const paidAt = verifiedPaidAt(sub)
  // The first verified payment of a phone of this environment, recorded once. Until then the
  // phone is an unpaid new order (environment set, paid_at null). Legacy phones have no environment.
  if (paidAt && subEnvironment && isCloudPhoneAllowed(sub.status)) {
    const t = schema.cloudPhone
    const buyer = sub.metadata.buyerUserId ?? null
    await db.update(t)
      .set({
        paidAt,
        // The buyer may have deleted their account since.
        buyerUserId: orm.sql`coalesce(${t.buyerUserId}, (select ${schema.user.id} from ${schema.user} where ${schema.user.id} = ${buyer}))`,
        updatedAt: new Date(),
      })
      .where(orm.and(
        orm.eq(t.cloudPhoneId, cloudPhoneId),
        orm.eq(t.orgId, orgId),
        orm.eq(t.subscriptionId, sub.id),
        orm.eq(t.environment, subEnvironment),
        orm.isNull(t.paidAt),
      ))
  }
  const current = await db.query.cloudPhone.findFirst({ where: { cloudPhoneId }, with: { subscription: true } })
  const after = current?.subscription?.status ?? null
  const awaitingSetup = !!current?.paidAt && !current.readyAt && current.environment === environment && isCloudPhoneAllowed(after)
  return { ...synced, cloudPhone: { cloudPhoneId, before, after, awaitingSetup } }
}

/** Stripe's own paid time of the subscription's latest invoice, read fresh (never from the event). */
function verifiedPaidAt(sub: Stripe.Subscription): Date | null {
  const invoice = sub.latest_invoice
  if (!invoice || typeof invoice === 'string' || invoice.status !== 'paid') return null
  const paidAt = invoice.status_transitions.paid_at
  return paidAt ? new Date(paidAt * 1000) : null
}

/**
 * Daily: mirrors every subscription that is not canceled again. Repairs a missed webhook
 * and two webhooks that wrote out of order (one fetched before a cancel, wrote after it).
 * Then sets the volume discount of every customer with cloud phones again.
 */
export async function reconcileSubscriptions(): Promise<{ synced: number; failed: number }> {
  const rows = await getDb().query.subscription.findMany({ where: { status: { in: [...EXISTING_STATUSES] } } })
  let synced = 0
  let failed = 0
  for (const row of rows) {
    try {
      await syncSubscription({ accountId: row.stripeAccountId, subscriptionId: row.subscriptionId })
      synced++
    } catch (cause) {
      failed++
      captureException(cause, { tags: { handler: 'reconcileSubscriptions' } })
    }
  }
  const cloudCustomers = new Map(rows.filter((row) => row.kind === 'cloud_phone').map((row) => [row.stripeCustomerId, row.stripeAccountId]))
  for (const [customerId, accountId] of cloudCustomers) {
    try {
      await syncCloudPhoneDiscounts({ stripe: stripeFor(accountId), customerId })
    } catch (cause) {
      failed++
      captureException(cause, { tags: { handler: 'syncCloudPhoneDiscounts' } })
    }
  }
  return { synced, failed }
}
