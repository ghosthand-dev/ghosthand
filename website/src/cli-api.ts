// API for the ghosthand daemon (daemon/Sources/ghosthand/account.swift). Our own small
// contract over better-auth, so a better-auth upgrade cannot break installed daemons.
//
//   daemon ── POST /api/cli/login ────────▶ device code + verification URL
//          ── POST /api/cli/login/token ──▶ pending | slow_down | approved (+ token) | denied | expired
//          ── GET  /api/cli/account ──────▶ plan, paid Macs, notice   (Bearer token)
//          ── POST /api/cli/lease-check ──▶ may this iPhone on this Mac be leased? (Bearer token)
//          ── GET  /api/cli/virtual-templates/:id ▶ template manifest, with the add-on only
//          ── GET  /api/cli/virtual-runtimes/:file ▶ virtual iPhone runtime zip, with the add-on only
//          ── POST /api/cli/virtual-phones/:id/store-token ▶ Store token of a virtual iPhone (Mac session)
//          ── POST /api/cli/logout ───────▶ revokes the token          (Bearer token)
//          ── POST /api/cli/tokens ───────▶ new API token for scripts  (Bearer token)
//          ── DELETE /api/cli/tokens/:id ─▶ revokes an API token       (Bearer token)
//          ── POST /api/cli/upload ───────▶ R2 file + share page URL   (Bearer session or API token, uploads.ts)
//          ── /api/cli/upload/multipart ──▶ same for files over 100 MB, in parts
//          script ─ POST /api/cli/upload ─▶ same, straight from another computer with an API token
//          ── POST /api/cli/tasks ──────────▶ phone task, AI SDK UI message stream (task.ts)
//          ── GET  /api/cli/tasks/:id/stream ▶ the running turn again, or 204
//          ── GET  /api/cli/tasks/:id ───────▶ the task's messages
//          ── POST /api/cli/tasks/:id/abort ─▶ stops the running turn

import { Spiceflow, json } from 'spiceflow'
import { APIError } from 'better-auth/api'
import { UI_MESSAGE_STREAM_HEADERS, validateUIMessages } from 'ai'
import { z } from 'zod'
import * as orm from 'drizzle-orm'
import * as schema from 'db/schema'
import pg from 'pg'
import { DEVICE_CLIENT_ID, getAuth, getBaseUrl, getCallerUserId, getDb, getPersonalOrg, getSessionStrict, type Org } from './db.ts'
import { entitlementFor, leaseDecision, taskDecision, taskMonthStart, virtualAddonRequired, type DeviceRef, type LeaseDecision, type PhoneKind } from './lib/billing.ts'
import { abortMultipartUpload, completeMultipartUpload, createUpload, parseUploadId, startMultipartUpload, uploadPart } from './uploads.ts'
import { getTask, TASK_LEASE_PATTERN } from './task.ts'
import { TaskPhone } from './task-agent.ts'
import { captureException, trackEvent } from './telemetry.ts'
import { catalogFile } from '@ghosthand/cloud'
import { localPhoneToken, VIRTUAL_PHONE_ID } from './cloud/phone-store.ts'
import { env } from 'cloudflare:workers'

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
const HTTP_NO_CONTENT = 204
/** Chosen by the client, like an AI SDK chat id. Scoped to the org in getTask. */
const taskId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/)

function parseTaskId(id: string): string {
  const parsed = taskId.safeParse(id)
  if (!parsed.success) throw json({ message: 'invalid task id' }, { status: 400 })
  return parsed.data
}

/** The Mac's session, or an API token of a script: the caller and its org. */
async function requireCaller(request: Request): Promise<{ userId: string; org: Org }> {
  const userId = await getCallerUserId(request)
  if (!userId) throw json({ message: 'unauthorized' }, { status: 401 })
  return { userId, org: await getPersonalOrg(userId) }
}

/** Each prompt spends AI tokens: Free gets FREE_TASKS_PER_MONTH per month, Pro is unlimited.
 *  Records the prompt when allowed. Two prompts racing past the last free one can both pass. */
async function takeTaskPrompt({ request, taskId }: { request: Request; taskId: string }): Promise<{ userId: string; orgId: string }> {
  const { userId, org } = await requireCaller(request)
  const db = getDb()
  const now = new Date()
  const entitlement = entitlementFor({ subscriptions: org.subscriptions, now })
  const used = entitlement.plan === 'pro' ? 0 : await db.$count(schema.taskRun, orm.and(
    orm.eq(schema.taskRun.orgId, org.orgId),
    orm.gte(schema.taskRun.createdAt, taskMonthStart(now)),
  ))
  const decision = taskDecision({ entitlement, used, now, subscribeUrl: new URL('/subscribe', getBaseUrl()).toString() })
  if (!decision.allowed) {
    trackEvent('task_limit_reached', { org_id: org.orgId, used }, { userId })
    throw json({ message: decision.message }, { status: 402 })
  }
  await db.insert(schema.taskRun).values({ orgId: org.orgId, taskId, userId })
  return { userId, orgId: org.orgId }
}

const deviceRef = z.object({
  /** Hex SHA-256 of "ghosthand-device:" + UDID or IOPlatformUUID, made on the Mac. */
  id: z.string().regex(/^[0-9a-f]{64}$/),
  name: z.string().trim().min(1).max(100),
})
const leasePhone = deviceRef.extend({
  /** Daemons before virtual iPhones send no kind: a USB iPhone. */
  kind: z.enum(['usb', 'virtual']).default('usb'),
})
/** Template ids of virtual iPhones: hex, as the template publisher names them. */
const templateId = z.string().regex(/^[0-9a-f]{12,64}$/)
/** Manifests sit in the private RELEASES bucket (the publisher's `templates/` folder); chunks go to a public bucket. */
const templateManifestKey = (id: string) => `templates/${id}.json`
/** Runtime zips at the root of RELEASES, as the fork's packaging names them: `vm-runtime-<ver>-<build>-<commit>.zip`. */
const RUNTIME_FILE = /^vm-runtime-\d+\.\d+\.\d+-[0-9A-Za-z.-]+\.zip$/

/** The virtual iPhone add-on must be trialing, active or past_due: 402 with the subscribe link otherwise. */
function requireVirtualAddon(org: Org): void {
  const addon = entitlementFor({ subscriptions: org.subscriptions, now: new Date() }).virtual
  if (addon.macs) return
  const subscribeUrl = new URL('/virtual-iphones/subscribe', getBaseUrl()).toString()
  throw json({ message: `${virtualAddonRequired({ addon })} ${subscribeUrl}` }, { status: 402 })
}
const PG_UNIQUE_VIOLATION = '23505'
/** Two Macs racing for the same slot: one insert wins, the other decides again. */
const LEASE_CHECK_ATTEMPTS = 3

/** Decides with `leaseDecision` and binds the device it asks for; on a lost race, reloads and decides again. */
async function checkLease({ userId, phone, mac, kind }: { userId: string; phone: DeviceRef; mac: DeviceRef; kind: PhoneKind }) {
  const db = getDb()
  for (let attempt = 1; ; attempt++) {
    const org = await getPersonalOrg(userId)
    const entitlement = entitlementFor({ subscriptions: org.subscriptions, now: new Date() })
    const decision: LeaseDecision = leaseDecision({ entitlement, devices: org.devices, phone, mac, kind })
    if (!decision.allowed || !decision.bind) return { org, entitlement, decision }
    // Only the free iPhone binds the phone; paid and add-on slots bind the Mac.
    const device = decision.bind.kind === 'phone' ? phone : mac
    try {
      await db.insert(schema.orgDevice)
        .values({ orgId: org.orgId, kind: decision.bind.kind, deviceHash: device.hash, name: device.name, slot: decision.bind.slot })
        .onConflictDoUpdate({
          target: [schema.orgDevice.orgId, schema.orgDevice.kind, schema.orgDevice.deviceHash],
          set: { slot: decision.bind.slot, name: device.name },
        })
      trackEvent('device_bound', { org_id: org.orgId, kind: decision.bind.kind, slot: decision.bind.slot }, { userId })
      return { org, entitlement, decision }
    } catch (error) {
      const cause = error instanceof orm.DrizzleQueryError ? error.cause : error
      const lostRace = cause instanceof pg.DatabaseError && cause.code === PG_UNIQUE_VIOLATION
      if (!lostRace || attempt >= LEASE_CHECK_ATTEMPTS) throw error
    }
  }
}

export const cliApp = new Spiceflow({ basePath: '/api/cli' })
  .route({
    method: 'POST',
    path: '/login',
    detail: { hide: true },
    async handler() {
      const code = await getAuth().api.deviceCode({ body: { client_id: DEVICE_CLIENT_ID } })
      return {
        deviceCode: code.device_code,
        userCode: code.user_code,
        verificationUrl: new URL(code.verification_uri_complete, getBaseUrl()).toString(),
        expiresIn: code.expires_in,
        interval: code.interval,
      }
    },
  })
  .route({
    method: 'POST',
    path: '/login/token',
    detail: { hide: true },
    request: z.object({
      deviceCode: z.string().min(1),
      // TODO: remove once no daemon or CLI <= 0.14.0 runs (they treat any status other than
      // pending/approved as expired, so slow_down would abort their sign-in).
      supportsSlowDown: z.boolean().optional(),
    }),
    async handler({ request }) {
      const { deviceCode, supportsSlowDown } = await request.json()
      try {
        const auth = getAuth()
        const token = await auth.api.deviceToken({
          body: { grant_type: DEVICE_GRANT, device_code: deviceCode, client_id: DEVICE_CLIENT_ID },
          // The session keeps the daemon's User-Agent ("ghosthand/0.4.0 (Mac name)") for the dashboard.
          headers: request.headers,
        })
        // The code is spent now: answer everything the daemon saves in one response.
        const session = await auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${token.access_token}` }) })
        if (!session) throw new Error('device token did not resolve to a session')
        return { status: 'approved' as const, token: token.access_token, userId: session.user.id, email: session.user.email }
      } catch (cause) {
        // The device plugin throws APIError with the OAuth error code in body.error.
        if (!(cause instanceof APIError)) throw cause
        switch (cause.body?.error) {
          case 'authorization_pending':
            return { status: 'pending' as const }
          case 'slow_down': {
            const isLegacyClient = !supportsSlowDown && /^ghosthand\//.test(request.headers.get('user-agent') ?? '')
            return isLegacyClient ? { status: 'pending' as const } : { status: 'slow_down' as const }
          }
          case 'access_denied':
            return { status: 'denied' as const }
          case 'expired_token':
          case 'invalid_grant':
            return { status: 'expired' as const }
        }
        throw cause
      }
    },
  })
  .route({
    method: 'GET',
    path: '/account',
    detail: { hide: true },
    async handler({ request }) {
      const session = await getSessionStrict(request)
      if (!session) throw json({ error: 'unauthorized' }, { status: 401 })
      const subscribeUrl = new URL('/subscribe', getBaseUrl()).toString()
      const org = await getPersonalOrg(session.userId)
      const entitlement = entitlementFor({ subscriptions: org.subscriptions, now: new Date() })
      return {
        userId: session.userId,
        email: session.user.email,
        name: session.user.name,
        plan: entitlement.plan,
        paidMacs: entitlement.paidMacs,
        sourceAccess: entitlement.sourceAccess,
        // TODO: remove allowed and trialEndsAt once no daemon before lease-check runs (0.12 and older
        // decode them and check only here, so they keep unlimited iPhones until they update).
        allowed: true,
        trialEndsAt: entitlement.validUntil.toISOString(),
        notice: entitlement.notice,
        subscribeUrl,
        dashboardUrl: new URL('/dashboard', getBaseUrl()).toString(),
      }
    },
  })
  // The daemon asks before every acquire and wait; it caches allowed iPhones until validUntil.
  .route({
    method: 'POST',
    path: '/lease-check',
    detail: { hide: true },
    request: z.object({ phone: leasePhone, mac: deviceRef }),
    async handler({ request }) {
      const session = await getSessionStrict(request)
      if (!session) throw json({ error: 'unauthorized' }, { status: 401 })
      const body = await request.json()
      const phone = { hash: body.phone.id, name: body.phone.name }
      const mac = { hash: body.mac.id, name: body.mac.name }
      const kind = body.phone.kind
      const { org, entitlement, decision } = await checkLease({ userId: session.userId, phone, mac, kind })
      if (!decision.allowed) trackEvent('device_limit_reached', { org_id: org.orgId, plan: entitlement.plan, limit: decision.limit }, { userId: session.userId })
      // A virtual iPhone answers for the add-on: its notice, offline time and Checkout.
      const virtual = kind === 'virtual'
      return {
        allowed: decision.allowed,
        plan: entitlement.plan,
        notice: virtual ? entitlement.virtual.notice : entitlement.notice,
        message: decision.allowed ? null : decision.message,
        validUntil: (virtual ? entitlement.virtual.validUntil : entitlement.validUntil).toISOString(),
        subscribeUrl: new URL(virtual ? '/virtual-iphones/subscribe' : '/subscribe', getBaseUrl()).toString(),
        dashboardUrl: new URL('/dashboard', getBaseUrl()).toString(),
      }
    },
  })
  // The manifest of a virtual iPhone template, for the daemon's create: signed in (Mac session
  // or API token) with the add-on trialing or active. Only the manifest is gated; the chunks it
  // lists are read by sha256 with no Worker call (cloud/cloud/plans/decisions/local-virtual-templates.md).
  .route({
    method: 'GET',
    path: '/virtual-templates/:id',
    detail: { hide: true },
    async handler({ request, params }) {
      const { org } = await requireCaller(request)
      const id = templateId.safeParse(params.id)
      if (!id.success) throw json({ message: 'invalid template id' }, { status: 400 })
      requireVirtualAddon(org)
      const manifest = await env.RELEASES.get(templateManifestKey(id.data))
      if (!manifest) throw json({ message: `no virtual iPhone template ${id.data}` }, { status: 404 })
      return new Response(manifest.body, {
        headers: { 'content-type': 'application/json', 'content-length': String(manifest.size), etag: manifest.httpEtag, 'cache-control': 'private, no-store' },
      })
    },
  })
  // The runtime that runs virtual iPhones, for the daemon's first start: gated like the template
  // manifest, since it runs iOS. The daemon pins the file name and sha256 in its build.
  // /releases/:file never serves it (RELEASE_FILE only matches Ghosthand-*).
  .route({
    method: 'GET',
    path: '/virtual-runtimes/:file',
    detail: { hide: true },
    async handler({ request, params }) {
      const { org } = await requireCaller(request)
      if (!RUNTIME_FILE.test(params.file)) throw json({ message: 'invalid runtime file name' }, { status: 400 })
      requireVirtualAddon(org)
      const object = await env.RELEASES.get(params.file)
      if (!object) throw json({ message: `no virtual iPhone runtime ${params.file}` }, { status: 404 })
      return new Response(object.body, {
        headers: { 'content-type': 'application/zip', 'content-length': String(object.size), etag: object.httpEtag, 'cache-control': 'private, no-store' },
      })
    },
  })
  // The daemon writes this token into a virtual iPhone at every start, so its Store app can sign
  // in. Signed over the Mac's session: signing the Mac out revokes it. Binds the add-on slot like
  // lease-check (cloud/cloud/plans/decisions/local-virtual-store.md).
  .route({
    method: 'POST',
    path: '/virtual-phones/:phoneId/store-token',
    detail: { hide: true },
    request: z.object({ mac: deviceRef }),
    async handler({ request, params }) {
      const session = await getSessionStrict(request)
      if (!session) throw json({ message: 'unauthorized' }, { status: 401 })
      const phoneId = VIRTUAL_PHONE_ID.safeParse(params.phoneId)
      if (!phoneId.success) throw json({ message: 'invalid virtual iPhone id' }, { status: 400 })
      const { mac } = await request.json()
      const ref = { hash: mac.id, name: mac.name }
      const { org, decision } = await checkLease({ userId: session.userId, phone: ref, mac: ref, kind: 'virtual' })
      if (!decision.allowed) throw json({ message: decision.message }, { status: 402 })
      const token = await localPhoneToken({ orgId: org.orgId, macSessionId: session.sessionId, macHash: mac.id, phoneId: phoneId.data })
      return { apiUrl: new URL(getBaseUrl()).origin, token }
    },
  })
  .route({
    method: 'POST',
    path: '/upload',
    detail: { hide: true },
    query: z.object({ name: z.string().min(1).max(255) }),
    async handler({ request, query }) {
      // The Mac's session, or an API token from a script on another computer: the file never touches the Mac.
      const { userId } = await requireCaller(request)
      return createUpload({ request, name: query.name, userId })
    },
  })
  // Files over the 100 MB request body limit, in parts (uploads.ts).
  .route({
    method: 'POST',
    path: '/upload/multipart',
    detail: { hide: true },
    query: z.object({ name: z.string().min(1).max(255), size: z.coerce.number().int().positive() }),
    async handler({ request, query }) {
      const { userId } = await requireCaller(request)
      return startMultipartUpload({ request, name: query.name, size: query.size, userId })
    },
  })
  .route({
    method: 'PUT',
    path: '/upload/multipart/:id/:part',
    detail: { hide: true },
    query: z.object({ uploadId: z.string().min(1) }),
    async handler({ request, params, query }) {
      await requireCaller(request)
      const partNumber = z.coerce.number().int().positive().safeParse(params.part)
      if (!partNumber.success) throw json({ message: 'invalid part number' }, { status: 400 })
      return uploadPart({ request, id: parseUploadId(params.id), uploadId: query.uploadId, partNumber: partNumber.data })
    },
  })
  .route({
    method: 'POST',
    path: '/upload/multipart/:id/complete',
    detail: { hide: true },
    request: z.object({
      uploadId: z.string().min(1),
      parts: z.array(z.object({ partNumber: z.number().int().positive(), etag: z.string().min(1) })).min(1),
    }),
    async handler({ request, params }) {
      const { userId } = await requireCaller(request)
      const { uploadId, parts } = await request.json()
      return completeMultipartUpload({ id: parseUploadId(params.id), uploadId, parts, userId })
    },
  })
  .route({
    method: 'DELETE',
    path: '/upload/multipart/:id',
    detail: { hide: true },
    query: z.object({ uploadId: z.string().min(1) }),
    async handler({ request, params, query }) {
      await requireCaller(request)
      await abortMultipartUpload({ id: parseUploadId(params.id), uploadId: query.uploadId })
      return { ok: true }
    },
  })
  .route({
    method: 'POST',
    path: '/tokens',
    detail: { hide: true },
    request: z.object({ name: z.string().trim().min(1).max(64) }),
    async handler({ request }) {
      const session = await getSessionStrict(request)
      if (!session) throw json({ message: 'unauthorized' }, { status: 401 })
      const { name } = await request.json()
      // Server-side create: no session cookie, the owner is passed as userId.
      const created = await getAuth().api.createApiKey({ body: { name, userId: session.userId } })
      trackEvent('api_token_created', {}, { userId: session.userId })
      return { id: created.id, name, token: created.key }
    },
  })
  .route({
    method: 'DELETE',
    path: '/tokens/:id',
    detail: { hide: true },
    async handler({ request, params }) {
      const session = await getSessionStrict(request)
      if (!session) throw json({ message: 'unauthorized' }, { status: 401 })
      // Deletes only keys the session's user owns.
      await getAuth().api.deleteApiKey({ body: { keyId: params.id }, headers: request.headers }).catch((cause) => {
        if (cause instanceof APIError) throw json({ message: 'no such token' }, { status: 404 })
        throw cause
      })
      return { ok: true }
    },
  })
  // AI SDK chat transport shape: `id` is the chat (task), the last message is the new prompt.
  // The task keeps its own history, so earlier messages in the body are ignored.
  .route({
    method: 'POST',
    path: '/tasks',
    detail: { hide: true },
    request: z.object({
      id: taskId,
      messages: z.array(z.unknown()).min(1),
      lease: z.string().regex(TASK_LEASE_PATTERN, 'lease must carry its Mac, e.g. studio:42'),
      // Ours, not AI SDK: the leased iPhone, added to the system prompt.
      phone: TaskPhone.optional(),
    }),
    async handler({ request }) {
      const body = await request.json()
      const [message] = await validateUIMessages({ messages: [body.messages.at(-1)] }).catch((cause) => {
        throw json({ message: `invalid message: ${cause instanceof Error ? cause.message : cause}` }, { status: 400 })
      })
      if (message!.role !== 'user') throw json({ message: 'the last message must be a user message' }, { status: 400 })
      const { userId, orgId } = await takeTaskPrompt({ request, taskId: body.id })
      const stream = await getTask({ orgId, taskId: body.id }).send({ orgId, taskId: body.id, lease: body.lease, phone: body.phone, message: message! })
      trackEvent('task_started', { org_id: orgId, task_id: body.id }, { userId })
      return new Response(stream, { headers: UI_MESSAGE_STREAM_HEADERS })
    },
  })
  // AI SDK resume (`GET {api}/{id}/stream`, 204 when no turn runs). `from` and `message` are
  // ours: a client that lost the stream after `from` chunks of message `message` gets the rest.
  .route({
    method: 'GET',
    path: '/tasks/:id/stream',
    detail: { hide: true },
    query: z.object({ from: z.coerce.number().int().min(0).optional(), message: z.string().optional() }),
    async handler({ request, params, query }) {
      const { org: { orgId } } = await requireCaller(request)
      const stream = await getTask({ orgId, taskId: parseTaskId(params.id) }).resume({ from: query.from, messageId: query.message })
      if (stream === 'gone') throw json({ message: 'a newer turn of this task replaced that stream' }, { status: 410 })
      if (!stream) return new Response(null, { status: HTTP_NO_CONTENT })
      return new Response(stream, { headers: UI_MESSAGE_STREAM_HEADERS })
    },
  })
  .route({
    method: 'GET',
    path: '/tasks/:id',
    detail: { hide: true },
    async handler({ request, params }) {
      const { org: { orgId } } = await requireCaller(request)
      return { messages: await getTask({ orgId, taskId: parseTaskId(params.id) }).messages() }
    },
  })
  .route({
    method: 'POST',
    path: '/tasks/:id/abort',
    detail: { hide: true },
    // `prompt`: the user message id of the turn to stop; another turn keeps running.
    query: z.object({ prompt: z.string().optional() }),
    async handler({ request, params, query }) {
      const { org: { orgId } } = await requireCaller(request)
      return { aborted: await getTask({ orgId, taskId: parseTaskId(params.id) }).abort({ prompt: query.prompt }) }
    },
  })
  // Catalog app files, for cloud hosts: no auth, the name is unguessable (one per app, set once).
  // A host checks the bytes against the hash the install sent before it keeps them.
  .route({
    method: 'GET',
    path: '/apps/files/:name',
    detail: { hide: true },
    async handler({ params }) {
      const file = await catalogFile({ store: env.CATALOG, name: params.name })
      if (!file) throw json({ message: 'Not found' }, { status: 404 })
      // R2's stream has a known length, so the response carries Content-Length.
      return new Response(file.body, {
        headers: {
          'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
          'content-disposition': `attachment; filename="${params.name}"`,
        },
      })
    },
  })
  .route({
    method: 'POST',
    path: '/logout',
    detail: { hide: true },
    async handler({ request }) {
      await getAuth().api.signOut({ headers: request.headers })
      return { ok: true }
    },
  })
