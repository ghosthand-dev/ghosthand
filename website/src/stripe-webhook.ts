// Stripe webhook: POST /api/stripe/webhook. Stripe signs the raw body, so the handler
// reads request.text() once (no zod body, no request.json()) and verifies it with the
// async Web Crypto provider, the only one that works in Workers.
// The endpoint belongs to the account in STRIPE_ACCOUNT_ID. A second Stripe account
// gets its own endpoint and secret.
// Pro subscriptions sync the daemon repo access; cloud phone subscriptions may relink their
// cloud_phone row (syncSubscription). A phone's access is its linked subscription's status,
// read at every lease and command. A paid new order of this environment starts its setup.
// The virtual iPhone add-on is only mirrored: lease-check reads it.

import { env, waitUntil } from 'cloudflare:workers'
import { Spiceflow } from 'spiceflow'
import Stripe from 'stripe'
import { stripeFor, syncSubscription, type SyncedSubscription } from './lib/stripe.ts'
import { syncCloudPhoneDiscounts } from './lib/cloud-discount.ts'
import { cloudPhoneStatus, isCloudPhoneAllowed } from './lib/billing.ts'
import { syncSourceAccess } from './lib/github.ts'
import { fulfillCloudPhones } from './cloud/fleet.ts'
import { captureException, trackEvent } from './telemetry.ts'

export const stripeWebhookApp = new Spiceflow({ basePath: '/api/stripe' })
  .post('/webhook', async ({ request }) => {
    const signature = request.headers.get('stripe-signature')
    if (!signature) return new Response('missing stripe-signature', { status: 400 })
    const accountId = env.STRIPE_ACCOUNT_ID
    const stripe = stripeFor(accountId)
    const body = await request.text()
    let event: Stripe.Event
    try {
      event = await stripe.webhooks.constructEventAsync(body, signature, env.STRIPE_WEBHOOK_SECRET, undefined, Stripe.createSubtleCryptoProvider())
    } catch (cause) {
      console.error('Stripe webhook signature check failed:', cause)
      // A wrong STRIPE_WEBHOOK_SECRET fails every webhook: report it.
      captureException(cause, { tags: { route: '/api/stripe/webhook' } })
      return new Response('bad signature', { status: 400 })
    }

    const subscriptionId = (() => {
      switch (event.type) {
        case 'customer.subscription.created':
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted':
          return event.data.object.id
        case 'checkout.session.completed': {
          const sub = event.data.object.subscription
          return typeof sub === 'string' ? sub : sub?.id ?? null
        }
        // A cloud phone order counts as paid only once its invoice is paid, which can come after
        // the subscription events (bank delays, a retried card).
        case 'invoice.paid': {
          const sub = event.data.object.parent?.subscription_details?.subscription
          return typeof sub === 'string' ? sub : sub?.id ?? null
        }
        default:
          return null
      }
    })()
    if (!subscriptionId) return new Response('ignored')

    let synced: SyncedSubscription | null
    try {
      synced = await syncSubscription({ accountId, subscriptionId })
    } catch (cause) {
      console.error(`Stripe webhook ${event.type} failed:`, cause)
      captureException(cause, { tags: { route: '/api/stripe/webhook', stripe_event: event.type } })
      return new Response('sync failed', { status: 500 })
    }
    if (!synced) return new Response('ok')
    trackEvent('subscription_updated', { org_id: synced.orgId, kind: synced.kind, status: synced.status, cancel_at_period_end: synced.cancelAtPeriodEnd })
    if (synced.kind === 'pro') {
      // Pro gives read access to the daemon repo; cancel takes it away at period end. A GitHub
      // failure still answers 200: Stripe retrying cannot fix GitHub, the daily cron does, and
      // failing webhooks for days would make Stripe disable the endpoint.
      await syncSourceAccess(synced.orgId, request.signal).catch((cause) => {
        captureException(cause, { tags: { route: '/api/stripe/webhook', handler: 'syncSourceAccess' } })
      })
      return new Response('ok')
    }
    // The add-on is read at every virtual iPhone lease-check: nothing else to tell.
    if (synced.kind === 'virtual_iphone') return new Response('ok')
    // The number of paid cloud phones may have changed: every phone of the customer moves to its
    // volume tier. In the background: a failure must not fail the webhook, the daily cron repairs it.
    waitUntil(syncCloudPhoneDiscounts({ stripe, customerId: synced.customerId }).catch((cause) => {
      captureException(cause, { tags: { route: '/api/stripe/webhook', handler: 'syncCloudPhoneDiscounts' } })
    }))
    const phone = synced.cloudPhone
    if (!phone) return new Response('ok')
    const [before, after] = [cloudPhoneStatus(phone.before), cloudPhoneStatus(phone.after)]
    const props = { org_id: synced.orgId, cloud_phone_id: phone.cloudPhoneId }
    if (isCloudPhoneAllowed(phone.after) && !isCloudPhoneAllowed(phone.before)) trackEvent('cloud_phone_activated', props)
    if (after === 'canceled' && before !== 'canceled') trackEvent('cloud_phone_canceled', props)
    console.log(`cloud phone ${phone.cloudPhoneId}: ${before} -> ${after} (${event.type}, ${subscriptionId} ${synced.status})`)
    // Every event of a paid order still waiting retries setup; fulfillCloudPhones is idempotent.
    if (phone.awaitingSetup) {
      waitUntil(fulfillCloudPhones().catch((cause) => {
        captureException(cause, { tags: { route: '/api/stripe/webhook', handler: 'fulfillCloudPhones' } })
      }))
    }
    return new Response('ok')
  })
