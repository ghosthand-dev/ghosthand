// Checks the cloud phone volume discount against Stripe test mode: real subscriptions of one
// throwaway customer, the real syncCloudPhoneDiscounts, and Stripe's own preview of the next
// invoice. Deletes the customer at the end. Refuses a live key.
//
//   sigillo run -c dev -- bun scripts/check-cloud-discount.ts
import Stripe from 'stripe'
import { CLOUD_PHONE_COUPON_PREFIX, CLOUD_PHONE_DISCOUNT_TIERS, CLOUD_PHONE_PRICE_LOOKUP_KEY, STRIPE_PRODUCT_APP, cloudPhoneDiscountPercent } from '../src/lib/billing.ts'
import { cloudPhoneCoupon, syncCloudPhoneDiscounts } from '../src/lib/cloud-discount.ts'

const key = process.env.STRIPE_SECRET_KEY
if (!key?.startsWith('sk_test_')) {
  console.error('STRIPE_SECRET_KEY must be a test mode key (sk_test_...)')
  process.exit(1)
}
const stripe = new Stripe(key)
const firstTier = CLOUD_PHONE_DISCOUNT_TIERS[0]
let failures = 0
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(actual)}${ok ? '' : `, expected ${JSON.stringify(expected)}`}`)
}

const prices = await stripe.prices.list({ lookup_keys: [CLOUD_PHONE_PRICE_LOOKUP_KEY], active: true })
const price = prices.data[0]
if (!price?.unit_amount) {
  console.error(`no active price with lookup key ${CLOUD_PHONE_PRICE_LOOKUP_KEY}: run scripts/stripe-cloud-phone.ts first`)
  process.exit(1)
}
console.log(`price ${price.id}: ${price.unit_amount} ${price.currency}`)

const customer = await stripe.customers.create({ name: 'ghosthand volume discount check', metadata: { app: STRIPE_PRODUCT_APP, check: 'cloud-discount' } })
console.log(`created customer ${customer.id}`)
try {
  const method = await stripe.paymentMethods.attach('pm_card_visa', { customer: customer.id })
  await stripe.customers.update(customer.id, { invoice_settings: { default_payment_method: method.id } })
  const metadata = { app: STRIPE_PRODUCT_APP, kind: 'cloud_phone', check: 'cloud-discount' }
  const subscribe = async () => {
    const sub = await stripe.subscriptions.create({ customer: customer.id, items: [{ price: price.id, quantity: 1 }], metadata })
    console.log(`created subscription ${sub.id} (${sub.status})`)
    return sub.id
  }
  /** The volume coupons on each subscription and the total of its next invoice, from Stripe. */
  const state = async (ids: string[]) => {
    const rows: string[] = []
    for (const id of ids) {
      const sub = await stripe.subscriptions.retrieve(id, { expand: ['discounts'] })
      const coupons = sub.discounts.flatMap((d) => typeof d === 'string' ? [] : [typeof d.source.coupon === 'string' ? d.source.coupon : d.source.coupon?.id ?? ''])
      const next = sub.status === 'canceled' ? null : (await stripe.invoices.createPreview({ subscription: id })).total
      rows.push(`${coupons.join('+') || 'none'} next=${next}`)
    }
    return [...new Set(rows)]
  }
  const full = `none next=${price.unit_amount}`
  const tier = `${CLOUD_PHONE_COUPON_PREFIX}${firstTier.percent} next=${(price.unit_amount * (100 - firstTier.percent)) / 100}`

  const ids: string[] = []
  for (let i = 0; i < firstTier.from - 1; i++) ids.push(await subscribe())
  check(`${ids.length} phones: sync changes`, await syncCloudPhoneDiscounts({ stripe, customerId: customer.id }), 0)
  check(`${ids.length} phones: every subscription`, await state(ids), [full])

  ids.push(await subscribe())
  check(`${ids.length} phones: percent`, cloudPhoneDiscountPercent(ids.length), firstTier.percent)
  check(`${ids.length} phones: sync changes`, await syncCloudPhoneDiscounts({ stripe, customerId: customer.id }), ids.length)
  check(`${ids.length} phones: every subscription`, await state(ids), [tier])
  check(`${ids.length} phones: second sync changes`, await syncCloudPhoneDiscounts({ stripe, customerId: customer.id }), 0)

  // Checkout of one more phone, as cloudPhoneCheckoutUrl builds it: the tier price on the first invoice.
  const coupon = await cloudPhoneCoupon({ stripe, percent: cloudPhoneDiscountPercent(ids.length + 1) })
  const checkout = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customer.id,
    line_items: [{ price: price.id, quantity: 1 }],
    success_url: 'https://ghosthand.dev/dashboard',
    ...(coupon ? { discounts: [{ coupon }] } : { allow_promotion_codes: true }),
  })
  check(`Checkout of phone ${ids.length + 1}: subtotal minus discount`, (checkout.amount_subtotal ?? 0) - (checkout.total_details?.amount_discount ?? 0), (price.unit_amount * (100 - firstTier.percent)) / 100)
  // cloudPhoneCheckoutUrl reads the coupon of an open session from the list, to never reuse another tier's.
  const listed = (await stripe.checkout.sessions.list({ customer: customer.id, status: 'open', limit: 10 })).data.find((c) => c.id === checkout.id)
  check('open Checkout in the list: coupon', listed?.discounts?.map((d) => typeof d.coupon === 'string' ? d.coupon : d.coupon?.id), coupon ? [coupon] : [])
  await stripe.checkout.sessions.expire(checkout.id)

  const canceled = ids.pop()!
  await stripe.subscriptions.cancel(canceled)
  console.log(`canceled subscription ${canceled}`)
  check(`${ids.length} phones after a cancel: sync changes`, await syncCloudPhoneDiscounts({ stripe, customerId: customer.id }), ids.length)
  check(`${ids.length} phones after a cancel: every subscription`, await state(ids), [full])
} finally {
  await stripe.customers.del(customer.id)
  console.log(`deleted customer ${customer.id} (its subscriptions are canceled)`)
}
console.log(failures ? `${failures} check(s) failed` : 'all checks passed')
process.exit(failures ? 1 : 0)
