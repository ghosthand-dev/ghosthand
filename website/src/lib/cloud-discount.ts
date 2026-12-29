// Volume discount of cloud phones in Stripe. The rule is in billing.ts (cloudPhoneDiscountPercent).
// Each cloud phone is its own subscription, so the discount is one coupon on every paid cloud
// phone subscription of a customer:
//
//   Checkout of a phone ── coupon of the tier it brings the customer to (stripe.ts)
//   webhook, daily cron ── syncCloudPhoneDiscounts: every paid phone gets the coupon of the tier
//
// Every function takes the Stripe client, so scripts can run them against Stripe test mode.

import Stripe from 'stripe'
import { CLOUD_PHONE_COUPON_PREFIX, cloudPhoneDiscountPercent, isCloudPhoneAllowed, STRIPE_PRODUCT_APP, subscriptionKind } from './billing.ts'

/** The cloud phone subscriptions of a customer that are paid for: the number the volume discount counts. */
export function paidCloudSubscriptions(subscriptions: Stripe.Subscription[]): Stripe.Subscription[] {
  return subscriptions.filter((s) => s.metadata.app === STRIPE_PRODUCT_APP && subscriptionKind(s.metadata) === 'cloud_phone' && isCloudPhoneAllowed(s.status))
}

/** The coupon of a volume discount percent (null for 0), created in the Stripe account on first use. */
export async function cloudPhoneCoupon({ stripe, percent }: { stripe: Stripe; percent: number }): Promise<string | null> {
  if (!percent) return null
  const id = `${CLOUD_PHONE_COUPON_PREFIX}${percent}`
  const hasCode = (cause: unknown, code: string) => cause instanceof Stripe.errors.StripeError && cause.code === code
  try {
    await stripe.coupons.retrieve(id)
  } catch (cause) {
    if (!hasCode(cause, 'resource_missing')) throw cause
    await stripe.coupons.create({ id, percent_off: percent, duration: 'forever', name: `Cloud iPhone volume discount ${percent}%`, metadata: { app: STRIPE_PRODUCT_APP } })
      // Two first uses at once: the other one created it.
      .catch((raced) => { if (!hasCode(raced, 'resource_already_exists')) throw raced })
  }
  return id
}

/**
 * Gives every paid cloud phone subscription of a customer the coupon of the volume tier their
 * number reaches, and removes it below the first tier. Reads the subscriptions from Stripe, so
 * test and live mode never mix. Safe to repeat: it changes only subscriptions whose coupon
 * differs. Stripe applies a changed discount from the next invoice. Other discounts (promotion
 * codes) stay. Returns how many subscriptions it changed.
 */
export async function syncCloudPhoneDiscounts({ stripe, customerId }: { stripe: Stripe; customerId: string }): Promise<number> {
  const subscriptions = await stripe.subscriptions.list({ customer: customerId, limit: 100, expand: ['data.discounts'] }).autoPagingToArray({ limit: 1000 })
  const paid = paidCloudSubscriptions(subscriptions)
  const coupon = await cloudPhoneCoupon({ stripe, percent: cloudPhoneDiscountPercent(paid.length) })
  let changed = 0
  for (const sub of paid) {
    const discounts = sub.discounts.filter((d) => typeof d !== 'string')
    const couponOf = (d: Stripe.Discount) => typeof d.source.coupon === 'string' ? d.source.coupon : d.source.coupon?.id ?? null
    const volume = discounts.filter((d) => couponOf(d)?.startsWith(CLOUD_PHONE_COUPON_PREFIX))
    if (volume.length === (coupon ? 1 : 0) && volume.every((d) => couponOf(d) === coupon)) continue
    const next = [...discounts.filter((d) => !volume.includes(d)).map((d) => ({ discount: d.id })), ...(coupon ? [{ coupon }] : [])]
    await stripe.subscriptions.update(sub.id, { discounts: next.length ? next : '' })
    changed++
  }
  return changed
}
