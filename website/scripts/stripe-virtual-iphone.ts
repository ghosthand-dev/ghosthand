// Creates the Stripe product, price and billing portal configuration of the virtual iPhone
// add-on, once per Stripe account. Idempotent: finds each by lookup key or metadata and
// creates only what is missing. A changed VIRTUAL_IPHONE_PRICE_PER_MAC makes a new price that
// takes the lookup key; the old one is archived (its subscriptions keep it).
//
//   sigillo run -c dev -- bun scripts/stripe-virtual-iphone.ts             # test mode
//   sigillo run -c prod -- bun scripts/stripe-virtual-iphone.ts --live     # live mode, only with Tommy's go
//
// Product `ghosthand virtual iPhones` (metadata app=ghosthand, kind=virtual_iphone): syncSubscription
// reads `kind` from it. Price per Mac (quantity), $ and € per month. The 7-day trial is set by
// Checkout (subscribeRedirectUrl), not by the price.
//
// The add-on has its own portal configuration (metadata app=ghosthand, kind=virtual_iphone):
// quantity 1-MAX_PAID_MACS of the add-on price, cancel at period end. Pro's configuration must not
// list the add-on product: listed together, a customer could switch Pro to the add-on price.
import { parseArgs } from 'node:util'
import Stripe from 'stripe'
import { MAX_PAID_MACS, STRIPE_PRODUCT_APP, VIRTUAL_IPHONE_PRICE_LOOKUP_KEY, VIRTUAL_IPHONE_PRICE_PER_MAC } from '../src/lib/billing.ts'

const KIND = 'virtual_iphone'

const { values } = parseArgs({ options: { live: { type: 'boolean', default: false } } })
const key = process.env.STRIPE_SECRET_KEY
if (!key) {
  console.error('STRIPE_SECRET_KEY is not set')
  process.exit(1)
}
const live = /^(sk|rk)_live_/.test(key)
if (live !== values.live) {
  console.error(live ? 'STRIPE_SECRET_KEY is a live key: pass --live to change live mode.' : '--live given with a test key.')
  process.exit(1)
}
const stripe = new Stripe(key)
const account = await stripe.accounts.retrieve()
console.log(`stripe account ${account.id} (${live ? 'LIVE' : 'test'} mode)`)

const cents = VIRTUAL_IPHONE_PRICE_PER_MAC * 100
const existing = await stripe.prices.list({ lookup_keys: [VIRTUAL_IPHONE_PRICE_LOOKUP_KEY], expand: ['data.product', 'data.currency_options'] })
const current = existing.data[0]
const upToDate = current && current.unit_amount === cents && current.currency_options?.eur?.unit_amount === cents
const price = upToDate ? current : await (async () => {
  const products = await stripe.products.search({ query: `metadata['app']:'${STRIPE_PRODUCT_APP}' AND metadata['kind']:'${KIND}' AND active:'true'` })
  const product = products.data[0] ?? await stripe.products.create({
    name: 'ghosthand virtual iPhones',
    description: 'Virtual iPhones on your own Mac, controlled with the ghosthand MCP, CLI and API. Priced per Mac.',
    metadata: { app: STRIPE_PRODUCT_APP, kind: KIND },
  })
  console.log(`${products.data[0] ? 'found' : 'created'} product ${product.id}`)
  // Stripe prices are immutable: a new amount is a new price that takes the lookup key.
  const created = await stripe.prices.create({
    product: product.id,
    currency: 'usd',
    unit_amount: cents,
    tax_behavior: 'exclusive',
    currency_options: { eur: { unit_amount: cents, tax_behavior: 'exclusive' } },
    recurring: { interval: 'month' },
    lookup_key: VIRTUAL_IPHONE_PRICE_LOOKUP_KEY,
    transfer_lookup_key: true,
    nickname: 'Virtual iPhones per Mac Monthly',
  }, { idempotencyKey: `ghosthand-virtual-iphone-price:${product.id}:${cents}` })
  console.log(`created price ${created.id}`)
  if (current) {
    await stripe.prices.update(current.id, { active: false })
    console.log(`archived old price ${current.id} (${current.unit_amount} ${current.currency}); its subscriptions keep it`)
  }
  return created
})()
const productId = typeof price.product === 'string' ? price.product : price.product.id
console.log(`price ${price.id}: ${price.unit_amount} ${price.currency}/${price.recurring?.interval}, eur ${price.currency_options?.eur?.unit_amount ?? '(not expanded)'}, product ${productId}`)

const configurations = await stripe.billingPortal.configurations.list({ active: true, limit: 100 })
const ours = configurations.data.filter((c) => c.metadata?.app === STRIPE_PRODUCT_APP)
const features: Stripe.BillingPortal.ConfigurationCreateParams.Features = {
  subscription_update: {
    enabled: true,
    default_allowed_updates: ['quantity'],
    products: [{ product: productId, prices: [price.id], adjustable_quantity: { enabled: true, minimum: 1, maximum: MAX_PAID_MACS } }],
    proration_behavior: 'create_prorations',
    // Adding a Mac during the free week keeps the trial.
    trial_update_behavior: 'continue_trial',
  },
  subscription_cancel: { enabled: true, mode: 'at_period_end' },
  payment_method_update: { enabled: true },
  invoice_history: { enabled: true },
}
const addonPortal = ours.find((c) => c.metadata?.kind === KIND)
const portal = addonPortal
  ? await stripe.billingPortal.configurations.update(addonPortal.id, { features })
  : await stripe.billingPortal.configurations.create({
    name: 'ghosthand virtual iPhones',
    business_profile: { headline: 'ghosthand virtual iPhones' },
    features,
    metadata: { app: STRIPE_PRODUCT_APP, kind: KIND },
  })
console.log(`${addonPortal ? 'updated' : 'created'} portal ${portal.id}: quantity 1-${MAX_PAID_MACS} of ${price.id}, cancel at period end`)

const proPortal = ours.find((c) => !c.metadata?.kind)
if (!proPortal) {
  console.warn(`no Pro billing portal configuration (metadata.app=${STRIPE_PRODUCT_APP}, no kind): /subscribe portal redirects fail on this account`)
} else if (proPortal.features.subscription_update.products?.some((p) => p.product === productId)) {
  console.warn(`Pro portal ${proPortal.id} lists the add-on product: remove it, or Pro could switch to the add-on price`)
  process.exit(1)
}
console.log('done')
