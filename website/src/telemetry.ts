// Strada (https://strada.sh): errors, request spans and product events of the Worker and its
// Durable Objects. Every module imports the SDK calls from here, so the SDK is initialized at
// module scope before Spiceflow creates its first span, also in tests and Durable Objects.
//
//   Spiceflow routes, pages, actions ── span exceptions (spiceflowTracer) ───────┐
//   /mcp, /macs, /tunnel/upstream ───── startSpan (server.tsx) ──────────────────┤
//   DO alarms, WS messages ──────────── reportErrors() ──────────────────────────┼─▶ project `ghosthand`
//   errors handled inline ───────────── captureException() ──────────────────────┤   service ghosthand-website
//   product events ──────────────────── trackEvent() ────────────────────────────┘
//
// The daemon sends to the same project as service `ghosthand-daemon` (daemon/Sources/ghosthand/telemetry.swift).
// Event properties are ids, counts, names and booleans: never prompts, typed text or tokens.

import { env } from 'cloudflare:workers'
import * as strada from '@strada.sh/sdk'
import type { SpiceflowTracer } from 'spiceflow'

// The SDK returns its own failures as values and already logged them once: nothing to handle.
void strada.initStrada({
  // Empty in tests and before the secret is set: every call is a no-op then.
  projectId: env.STRADA_PROJECT_ID ?? '',
  token: env.STRADA_TOKEN,
  service: 'ghosthand-website',
  environment: env.ENVIRONMENT,
  // In the Vite dev server import.meta.hot is set: keep telemetry local.
  enabled: !import.meta.hot,
})

export { startSpan } from '@strada.sh/sdk'

const tracer = strada.trace.getTracer('ghosthand-website')

/** For `new Spiceflow({ tracer })`. Spiceflow sets url.full to request.url: the query is
 *  dropped, because OAuth callbacks carry their code and state there. */
// TODO: pass `tracer` directly once Spiceflow leaves the query out of url.full (spiceflow.js, ATTR.URL_FULL).
export const spiceflowTracer: SpiceflowTracer = {
  startActiveSpan(name: string, ...args: any[]) {
    const options = args.length === 2 ? args[0] : undefined
    const full = options?.attributes?.['url.full']
    if (typeof full === 'string') args[0] = { ...options, attributes: { ...options.attributes, 'url.full': full.replace(/[?#].*$/, '') } }
    return (tracer.startActiveSpan as (...all: any[]) => any)(name, ...args)
  },
}

/** Attributes on the span this code runs in, e.g. the request span of /mcp (server.tsx startSpan). */
export function setSpanAttributes(attributes: Record<string, string>): void {
  strada.trace.getActiveSpan()?.setAttributes(attributes)
}

/** An error handled inline. Tag it with the `handler` or `route` it happened in. */
export function captureException(error: unknown, options?: strada.CaptureExceptionOptions): void {
  void strada.captureException(error, options)
}

/** Product events of the website. The daemon's events are in telemetry.swift. */
export type WebsiteEvents = {
  /** A prompt started a turn of a phone task (POST /api/cli/tasks). */
  task_started: { org_id: string; task_id: string }
  /** A turn ended. `outcome`: finished, aborted, failed or stopped (repeated restarts). */
  task_finished: { org_id: string; task_id: string; outcome: string; steps: number; tool_calls: number; tool_errors: number; duration_ms: number }
  upload_created: { size: number }
  /** The latest Mac installer was found and its download response started. */
  download_started: { version: string }
  api_token_created: {}
  /** /subscribe (kind pro) or /virtual-iphones/subscribe (kind virtual_iphone): Checkout or the billing portal. */
  subscribe_opened: { org_id: string; kind: string }
  /** The Stripe webhook mirrored a subscription change. `kind`: pro, cloud_phone or virtual_iphone. */
  subscription_updated: { org_id: string; kind: string; status: string; cancel_at_period_end: boolean }
  /** /cloud-phones/new opened Checkout or the portal. `existing`: renew or manage a phone, not rent a new one. */
  cloud_phone_checkout_opened: { org_id: string; cloud_phone_id: string; existing: boolean }
  /** Someone left an email to hear when cloud iPhones open. */
  cloud_notice_requested: {}
  /** A cloud phone's subscription started allowing leases (first payment or renewal). */
  cloud_phone_activated: { org_id: string; cloud_phone_id: string }
  /** A cloud phone's subscription ended: no new leases, storage kept. */
  cloud_phone_canceled: { org_id: string; cloud_phone_id: string }
  /** The fleet started a stopped cloud phone on a host. */
  cloud_phone_started: { org_id: string; cloud_phone_id: string }
  mcp_consent: { accepted: boolean }
  /** A person opened a live preview of a remote Mac iPhone or a cloud iPhone. */
  device_preview_opened: { org_id: string; cloud: boolean }
  mac_signed_out: {}
  /** lease-check bound the free iPhone (kind phone), a paid Mac (kind mac) or an add-on Mac (kind virtual_mac). */
  device_bound: { org_id: string; kind: string; slot: number }
  device_removed: { org_id: string; kind: string }
  /** lease-check refused a lease: `limit` phone (free plan), mac (no paid Mac slot left) or virtual (no add-on or no add-on slot). */
  device_limit_reached: { org_id: string; plan: string; limit: string }
  /** A free org asked for a task prompt past FREE_TASKS_PER_MONTH. */
  task_limit_reached: { org_id: string; used: number }
  source_access_requested: { org_id: string }
  source_access_granted: { org_id: string }
  source_access_revoked: { org_id: string }
}

/** `userId` is sent as `user.id`, like the daemon's events and the Better Auth plugin's, so the event joins `otel_users`. */
export function trackEvent<Name extends keyof WebsiteEvents>(name: Name, properties: WebsiteEvents[Name], options?: strada.TrackOptions): void {
  void strada.track(name, properties, options)
}

/** Code that runs outside Spiceflow, so no span records its errors: Durable Object alarms and
 *  WebSocket messages. Reports the error, then rethrows it, so the runtime behaves as before.
 *  Thrown Responses are control flow; errors with a status below 500 (better-auth APIError)
 *  are expected answers. */
export async function reportErrors<T>(handler: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    const status = Reflect.get(Object(error), 'statusCode') ?? Reflect.get(Object(error), 'status')
    const expected = error instanceof Response || (typeof status === 'number' && status < 500)
    if (!expected) captureException(error, { handled: false, tags: { handler } })
    throw error
  }
}
