// Server actions: approve or deny a daemon's login (/device), an MCP client's access
// (/consent), and on /dashboard: sign a Mac out, remove a bound device, request source access,
// rename a cloud phone. On /admin/invites (CLOUD_ADMINS): invite an email, remove an invite.
'use server'

import { getActionRequest, json, parseFormData, redirect } from 'spiceflow'
import { router } from 'spiceflow/react'
import { z } from 'zod'
import * as orm from 'drizzle-orm'
import * as schema from 'db/schema'
import { cloudEmail, inviteToCloud, removeCloudInvite } from './cloud/access.ts'
import { isCloudAdmin } from './cloud/admin.ts'
import { getAuth, getDb, getPersonalOrg, requireSession } from './db.ts'
import { entitlementFor } from './lib/billing.ts'
import { findGithubUser, removeSourceAccess, requestSourceAccess } from './lib/github.ts'
import { getHub } from './tunnel.ts'
import { trackEvent } from './telemetry.ts'

const deviceForm = z.object({ userCode: z.string().min(1) })

export async function approveDevice(formData: FormData) {
  const request = getActionRequest()
  await requireSession(request)
  const { userCode } = parseFormData(deviceForm, formData)
  await getAuth().api.deviceApprove({ body: { userCode }, headers: request.headers })
  throw redirect(router.href('/device', { user_code: userCode, status: 'approved' }))
}

export async function denyDevice(formData: FormData) {
  const request = getActionRequest()
  await requireSession(request)
  const { userCode } = parseFormData(deviceForm, formData)
  await getAuth().api.deviceDeny({ body: { userCode }, headers: request.headers })
  throw redirect(router.href('/device', { user_code: userCode, status: 'denied' }))
}

const consentForm = z.object({ accept: z.enum(['true', 'false']), oauthQuery: z.string().min(1) })

/** better-auth checks the query signature, then answers with the client's redirect URL. */
export async function consentMcp(formData: FormData) {
  const request = getActionRequest()
  const session = await requireSession(request)
  const { accept, oauthQuery } = parseFormData(consentForm, formData)
  // `request` too: on accept, the endpoint resumes /oauth2/authorize, which fails with
  // "request not found" when called with headers only. With a request, better-call
  // answers a Response unless asResponse is false.
  const { url } = await getAuth().api.oauth2Consent({
    body: { accept: accept === 'true', oauth_query: oauthQuery },
    headers: request.headers,
    request,
    asResponse: false,
  })
  trackEvent('mcp_consent', { accepted: accept === 'true' }, { userId: session.userId })
  throw redirect(url)
}

const macForm = z.object({ sessionId: z.string().min(1) })

/** Deletes the Mac's session and drops its hub connection: its next call gets 401. Only the owner's sessions. */
export async function signOutMac(formData: FormData) {
  const request = getActionRequest()
  const session = await requireSession(request)
  const { sessionId } = parseFormData(macForm, formData)
  const target = await getDb().query.session.findFirst({ where: { id: sessionId, userId: session.userId } })
  if (target) await getAuth().api.revokeSession({ headers: request.headers, body: { token: target.token } })
  // Retry the hub cleanup even if an earlier attempt already deleted the row.
  const org = await getPersonalOrg(session.userId)
  await getHub(org.orgId).revoke(sessionId)
  if (target) trackEvent('mac_signed_out', {}, { userId: session.userId })
  throw redirect('/dashboard')
}

/** A message for the user, shown by the form's ErrorBoundary. A thrown Response is not an error report. */
function formError(message: string): Response {
  return json({ message }, { status: 400 })
}

const deviceRowForm = z.object({ orgDeviceId: z.string().min(1) })

/** Frees the free iPhone or a paid Mac slot: the next lease binds again. Only the owner's org. */
export async function removeDevice(formData: FormData) {
  const session = await requireSession(getActionRequest())
  const { orgDeviceId } = parseFormData(deviceRowForm, formData)
  const org = await getPersonalOrg(session.userId)
  const removed = await getDb().delete(schema.orgDevice)
    .where(orm.and(orm.eq(schema.orgDevice.orgDeviceId, orgDeviceId), orm.eq(schema.orgDevice.orgId, org.orgId)))
    .returning()
  for (const device of removed) trackEvent('device_removed', { org_id: org.orgId, kind: device.kind }, { userId: session.userId })
  throw redirect('/dashboard')
}

const renameCloudPhoneForm = z.object({
  cloudPhoneId: z.string().min(1),
  name: z.string().trim().min(1, 'Name the phone').max(40, 'At most 40 characters'),
})

/** Renames a cloud phone of the owner's org: the dashboard and `list` show the name. */
export async function renameCloudPhone(formData: FormData) {
  const session = await requireSession(getActionRequest())
  const { cloudPhoneId, name } = parseFormData(renameCloudPhoneForm, formData)
  const org = await getPersonalOrg(session.userId)
  const renamed = await getDb().update(schema.cloudPhone)
    .set({ name, updatedAt: new Date() })
    .where(orm.and(orm.eq(schema.cloudPhone.cloudPhoneId, cloudPhoneId), orm.eq(schema.cloudPhone.orgId, org.orgId)))
    .returning()
  if (!renamed.length) throw formError('This cloud phone is not in your account.')
  throw redirect('/dashboard')
}

const inviteForm = z.object({ email: cloudEmail })

async function requireCloudAdmin() {
  const session = await requireSession(getActionRequest())
  if (!isCloudAdmin(session.userId)) throw formError('Only cloud admins can change invites.')
}

export async function inviteToCloudAction(formData: FormData) {
  await requireCloudAdmin()
  await inviteToCloud(parseFormData(inviteForm, formData).email)
}

export async function removeCloudInviteAction(formData: FormData) {
  await requireCloudAdmin()
  await removeCloudInvite(parseFormData(inviteForm, formData).email)
}

// GitHub usernames: 1-39 characters, letters, digits and single hyphens.
const sourceAccessForm = z.object({ login: z.string().trim().regex(/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/, 'Not a GitHub username') })

/** Pro only: invites the GitHub account as a read-only collaborator on the daemon repo. */
export async function requestSourceAccessAction(formData: FormData) {
  const request = getActionRequest()
  const session = await requireSession(request)
  const { login } = parseFormData(sourceAccessForm, formData)
  const org = await getPersonalOrg(session.userId)
  if (!entitlementFor({ subscriptions: org.subscriptions, now: new Date() }).sourceAccess) {
    throw formError('Source access comes with ghosthand Pro. Subscribe first.')
  }
  const user = await findGithubUser(login, request.signal)
  if (!user) throw formError(`No GitHub account named ${login}.`)
  await requestSourceAccess({ orgId: org.orgId, user, signal: request.signal })
  throw redirect('/dashboard')
}

export async function removeSourceAccessAction() {
  const request = getActionRequest()
  const session = await requireSession(request)
  const org = await getPersonalOrg(session.userId)
  await removeSourceAccess({ orgId: org.orgId, signal: request.signal })
  throw redirect('/dashboard')
}
