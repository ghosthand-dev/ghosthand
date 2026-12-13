// Store HTTPS -> current phone credential + entitlement -> cached catalog file -> host install.
// A credential identifies an untrusted phone, not an app. Each service must authorize its own
// operations; today only installed apps, catalog installs and opening them. No lease writes.
// Revocation persists across bootstrap. Only an authenticated owner can explicitly reissue.
import { getCatalogApp, phoneStoreApp, phoneStoreCatalog, type HostError } from '@ghosthand/cloud'
import { env } from 'cloudflare:workers'
import * as orm from 'drizzle-orm'
import * as schema from 'db/schema'
import { Spiceflow, json } from 'spiceflow'
import { z } from 'zod'
import { getBaseUrl, getCallerUserId, getDb, getPersonalOrg } from '../db.ts'
import { isCloudPhoneAllowed } from '../lib/billing.ts'
import { captureException, spiceflowTracer } from '../telemetry.ts'
import { CATALOG_FILES_PATH, FLEET_IOS } from './core.ts'
import { hostAt } from './fleet.ts'
import { HOST_ONLINE_MS } from './scheduler.ts'

const INSTALL_TIMEOUT_MS = 60 * 60_000
const BOOTSTRAP_TIMEOUT_MS = 120_000
const KEEPALIVE_MS = 15_000
const TOKEN_PATTERN = /^Bearer ghs_(cph_[a-zA-Z0-9_]+)\.([0-9a-f]{64})$/
const phones = schema.cloudPhone
const onMetadataError = (error: Error) => captureException(error, { tags: { handler: 'cloud.store.metadata' } })
type Credential = typeof phones.$inferSelect

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
const tokenData = (row: Credential) => new TextEncoder().encode(JSON.stringify([
  'ghosthand-cloud-phone', 1, env.ENVIRONMENT, new URL(getBaseUrl()).origin,
  row.cloudPhoneId, row.orgId, row.phoneCredentialId,
]))
const signingKey = () => crypto.subtle.importKey('raw', new TextEncoder().encode(env.BETTER_AUTH_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])

/** Domain-separated phone identity; rotating the auth secret invalidates every phone token. */
async function phoneToken(row: Credential): Promise<string> {
  const mac = await crypto.subtle.sign('HMAC', await signingKey(), tokenData(row))
  return `ghs_${row.cloudPhoneId}.${hex(new Uint8Array(mac))}`
}

function refusal({ code, detail, status }: { code: string; detail: string; status: number }) {
  return json({ code, detail, message: detail }, { status, headers: { 'cache-control': 'no-store' } })
}

/** No caller-supplied phone/org target. Every operation resolves the credential's current row. */
export async function authorizePhone(request: Request) {
  const match = TOKEN_PATTERN.exec(request.headers.get('authorization') ?? '')
  if (!match) return refusal({ code: 'store-unlinked', detail: 'This iPhone is not linked to the Store. Acquire it again to finish setup.', status: 401 })
  const phone = await getDb().query.cloudPhone.findFirst({
    where: { cloudPhoneId: match[1]! }, with: { host: true, subscription: true },
  })
  const invalid = () => refusal({ code: 'store-unlinked', detail: 'Store access changed. Reacquire this iPhone to reconnect. If access was revoked, ask its owner to reissue the link.', status: 401 })
  if (!phone?.phoneCredentialId) return invalid()
  const signature = Uint8Array.from(match[2]!.match(/../g)!, (byte) => Number.parseInt(byte, 16))
  if (!await crypto.subtle.verify('HMAC', await signingKey(), signature, tokenData(phone))) return invalid()
  if (!phone.subscription || phone.subscription.orgId !== phone.orgId || phone.subscription.kind !== 'cloud_phone' || !isCloudPhoneAllowed(phone.subscription.status)) {
    return refusal({ code: 'subscription-required', detail: 'This iPhone subscription ended. Renew it on ghosthand.dev/dashboard.', status: 402 })
  }
  if (phone.state !== 'running' || !phone.host || phone.host.environment !== env.ENVIRONMENT || !phone.host.lastSeenAt || Date.now() - phone.host.lastSeenAt.getTime() >= HOST_ONLINE_MS) {
    return refusal({ code: 'phone-offline', detail: 'This iPhone is offline. Acquire it again, then retry.', status: 409 })
  }
  return { phoneId: phone.cloudPhoneId, orgId: phone.orgId, credentialId: phone.phoneCredentialId, device: hostAt(phone.host.address).phone(phone.cloudPhoneId) }
}

/** Called after acquire: the phone's template has the Store, this delivers its current link.
 *  A conflicting bootstrap reads the same row and delivers the same token. No row lock across the
 *  host call: a late write may deliver a revoked link, which the Worker rejects; reacquire repairs it. */
export async function ensurePhoneStore({ phoneId, orgId, signal }: { phoneId: string; orgId: string; signal: AbortSignal }): Promise<void> {
  const phone = await getDb().query.cloudPhone.findFirst({ where: { cloudPhoneId: phoneId, orgId }, with: { host: true, subscription: true } })
  if (!phone?.host || phone.host.environment !== env.ENVIRONMENT || phone.state !== 'running' || phone.subscription?.orgId !== orgId || phone.subscription.kind !== 'cloud_phone' || !isCloudPhoneAllowed(phone.subscription.status)) return
  if (!phone.phoneCredentialId || signal.aborted) return
  const delivered = await hostAt(phone.host.address).phone(phoneId).provisionStore({ apiUrl: new URL(getBaseUrl()).origin, token: await phoneToken(phone), signal })
  if (delivered instanceof Error) captureException(delivered, { tags: { handler: 'cloud.store.bootstrap' } })
}

function hostFailure(error: HostError, signal: AbortSignal) {
  if (!signal.aborted) captureException(error, { tags: { handler: 'cloud.store' } })
  return refusal({ code: 'phone-unavailable', detail: 'The iPhone could not complete this request. Return to the Store and retry.', status: 502 })
}

const catalogQuery = z.object({ search: z.string().max(200).optional(), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(50) })
const appParams = z.object({ id: z.string().min(1).max(200) })

export const phoneStoreAppRoutes = new Spiceflow({ basePath: '/api/phone-store', tracer: spiceflowTracer })
  .onError(() => refusal({ code: 'store-unavailable', detail: 'The Store is unavailable. Try again later.', status: 503 }))
  .route({
    method: 'GET', path: '/catalog', query: catalogQuery,
    async handler({ request, query }) {
      const result = await phoneStoreCatalog({ store: env.CATALOG, signal: request.signal, ...query, onMetadataError })
      if (result instanceof Error) {
        captureException(result, { tags: { handler: 'cloud.store.catalog' } })
        return refusal({ code: 'catalog-unavailable', detail: 'The catalog is unavailable. Try again later.', status: 503 })
      }
      return result
    },
  })
  .route({
    method: 'GET', path: '/apps/:id', params: appParams,
    async handler({ request, params }) {
      const result = await phoneStoreApp({ store: env.CATALOG, signal: request.signal, app: params.id, onMetadataError })
      if (result instanceof Error) {
        captureException(result, { tags: { handler: 'cloud.store.detail' } })
        return refusal({ code: 'catalog-unavailable', detail: 'The catalog is unavailable. Try again later.', status: 503 })
      }
      return result ?? refusal({ code: 'app-unavailable', detail: 'This app is not in the catalog. Search for another app.', status: 404 })
    },
  })
  .get('/installed', async ({ request }) => {
    const target = await authorizePhone(request)
    if (target instanceof Response) return target
    const apps = await target.device.apps({ system: false, signal: request.signal })
    if (apps instanceof Error) return hostFailure(apps, request.signal)
    return json({ apps: apps.map(({ bundleId, version }) => ({ bundleId, version })) }, { headers: { 'cache-control': 'no-store' } })
  })
  .route({
    method: 'POST', path: '/install/:id', params: appParams,
    async handler({ request, params }) {
      const target = await authorizePhone(request)
      if (target instanceof Response) return target
      const app = await phoneStoreApp({ store: env.CATALOG, signal: request.signal, app: params.id, onMetadataError })
      if (app instanceof Error) {
        captureException(app, { tags: { handler: 'cloud.store.install' } })
        return refusal({ code: 'catalog-unavailable', detail: 'The catalog is unavailable. Try again later.', status: 503 })
      }
      if (!app) return refusal({ code: 'app-unavailable', detail: 'This app is not in the catalog. Search for another app.', status: 404 })
      return installStream({ request, target, app: app.id })
    },
  })
  .route({
    method: 'POST', path: '/open/:bundleId', params: z.object({ bundleId: z.string().min(1).max(200) }),
    async handler({ request, params }) {
      const target = await authorizePhone(request)
      if (target instanceof Response) return target
      const app = await phoneStoreApp({ store: env.CATALOG, signal: request.signal, app: params.bundleId, onMetadataError })
      if (app instanceof Error) {
        captureException(app, { tags: { handler: 'cloud.store.open' } })
        return refusal({ code: 'catalog-unavailable', detail: 'The catalog is unavailable. Try again later.', status: 503 })
      }
      if (!app || app.bundleId !== params.bundleId) return refusal({ code: 'app-unavailable', detail: 'This app is not in the catalog. Search for another app.', status: 404 })
      const apps = await target.device.apps({ system: false, signal: request.signal })
      if (apps instanceof Error) return hostFailure(apps, request.signal)
      if (!apps.some((installed) => installed.bundleId === app.bundleId)) return refusal({ code: 'not-installed', detail: 'Install this app first.', status: 409 })
      const result = await target.device.open({ bundleId: app.bundleId, signal: request.signal })
      return result instanceof Error ? hostFailure(result, request.signal) : {}
    },
  })
  .route({
    method: 'DELETE', path: '/credentials/:phoneId', params: z.object({ phoneId: z.string().min(1).max(100) }),
    async handler({ request, params }) {
      const orgId = await ownerOrg({ request, phoneId: params.phoneId })
      if (orgId instanceof Response) return orgId
      await getDb().update(phones).set({ phoneCredentialId: null }).where(orm.and(orm.eq(phones.cloudPhoneId, params.phoneId), orm.eq(phones.orgId, orgId)))
      return {}
    },
  })
  .route({
    method: 'POST', path: '/credentials/:phoneId', params: z.object({ phoneId: z.string().min(1).max(100) }),
    async handler({ request, params }) {
      const orgId = await ownerOrg({ request, phoneId: params.phoneId })
      if (orgId instanceof Response) return orgId
      await getDb().update(phones).set({ phoneCredentialId: crypto.randomUUID() }).where(orm.and(orm.eq(phones.cloudPhoneId, params.phoneId), orm.eq(phones.orgId, orgId)))
      await ensurePhoneStore({ phoneId: params.phoneId, orgId, signal: AbortSignal.any([request.signal, AbortSignal.timeout(BOOTSTRAP_TIMEOUT_MS)]) })
      return { message: 'Store link reissued. If the iPhone is stopped, acquire it to finish setup.' }
    },
  })

async function ownerOrg({ request, phoneId }: { request: Request; phoneId: string }): Promise<string | Response> {
  if (!/^Bearer (?!ghs_)\S+$/i.test(request.headers.get('authorization') ?? '')) return refusal({ code: 'unauthorized', detail: 'Use an owner API key to manage Store access.', status: 401 })
  const userId = await getCallerUserId({ headers: new Headers({ authorization: request.headers.get('authorization')! }) })
  if (!userId) return refusal({ code: 'unauthorized', detail: 'Sign in at ghosthand.dev to manage Store access.', status: 401 })
  const org = await getPersonalOrg(userId)
  const phone = await getDb().query.cloudPhone.findFirst({ where: { cloudPhoneId: phoneId, orgId: org.orgId } })
  return phone ? org.orgId : refusal({ code: 'not-found', detail: 'This account has no such iPhone.', status: 404 })
}

/** The host downloads the cached catalog file and installs it. Access is checked again before install. */
function installStream({ request, target, app }: { request: Request; target: Exclude<Awaited<ReturnType<typeof authorizePhone>>, Response>; app: string }): Response {
  const cancelled = new AbortController()
  const signal = AbortSignal.any([request.signal, cancelled.signal, AbortSignal.timeout(INSTALL_TIMEOUT_MS)])
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: 'progress' | 'result' | 'error', value: { phase?: 'downloading' | 'installing'; completedBytes?: number; totalBytes?: number; code?: string; detail?: string }) => {
        if (!cancelled.signal.aborted) controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`))
      }
      const fail = (code: string, detail: string) => emit('error', { code, detail })
      const ping = setInterval(() => {
        if (!cancelled.signal.aborted && (controller.desiredSize ?? 0) > 0) controller.enqueue(encoder.encode(': ping\n\n'))
      }, KEEPALIVE_MS)
      try {
        emit('progress', { phase: 'downloading' })
        const got = await getCatalogApp({
          store: env.CATALOG, app, fleetIos: FLEET_IOS, filesUrl: new URL(CATALOG_FILES_PATH, getBaseUrl()).href, signal,
          onProgress: (progress) => emit('progress', { phase: 'downloading', completedBytes: progress.receivedBytes, totalBytes: progress.totalBytes }),
          // The stored versions and file still serve; the failed refresh or download only goes to Strada.
          onSourceError: (error) => captureException(error, { tags: { handler: 'cloud.catalog.source' } }),
        })
        if (got instanceof Error) {
          if (got.reason === 'unknown-app') return fail('not-found', `no app "${app.slice(0, 100)}" in the catalog. Search for another app in the Store.`)
          if (got.reason === 'no-version') return fail('app-unavailable', 'this app has no version that cloud iPhones can install. Choose another app in the Store.')
          if (signal.aborted) return fail('cancelled', 'the client went away')
          // A running backoff was reported when it started.
          if (!got.waiting) captureException(got, { tags: { handler: 'cloud.catalog.get' } })
          return fail('app-unavailable', 'ghosthand.dev could not get this app right now. Try again later.')
        }
        const current = await authorizePhone(request)
        if (current instanceof Response || current.credentialId !== target.credentialId) return fail('cancelled', 'Store access changed. Return to the Store and retry.')
        if (signal.aborted) return fail('cancelled', 'the client went away')
        emit('progress', { phase: 'installing' })
        // Debuggable install: the app allows a debugger to attach, which is what `network start`
        // needs to record its requests and responses.
        const installed = await target.device.install({ app: got, debug: true, signal })
        if (installed instanceof Error) {
          if (!signal.aborted) captureException(installed, { tags: { handler: 'cloud.phone', command: 'store install' } })
          return fail('internal-error', installed.reason
            ? `the cloud iPhone refused store install: ${installed.reason}`
            : `installation of ${got.app.name} was not confirmed. Check installed apps before retrying; it may have finished on the iPhone.`)
        }
        emit('result', {})
      } catch (cause) {
        if (!signal.aborted) captureException(cause, { tags: { handler: 'cloud.store.stream' } })
        emit('error', { code: 'install-failed', detail: 'The install did not finish. Return to the Store and check installed apps before retrying.' })
      } finally {
        clearInterval(ping)
        if (!cancelled.signal.aborted) controller.close()
      }
    },
    cancel() { cancelled.abort() },
  })
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } })
}
