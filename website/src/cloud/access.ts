// Who may rent a cloud iPhone. CLOUD_PHONE_SALES (wrangler.jsonc) decides, on the server, for the
// signed-in user:
//
//   closed   only CLOUD_ADMINS
//   invite   CLOUD_ADMINS and the emails invited on /admin/invites (cloud_access.invited_at)
//   open     everyone
//
// It gates new and renewal Checkouts only: a phone that is already rented keeps working and keeps
// its billing portal. While it is `closed`, texts for agents name cloud iPhones only to accounts
// that have one. Anyone can join the waitlist (cloud_access.requested_at), also while `closed`.

import { z } from 'zod'
import * as orm from 'drizzle-orm'
import * as schema from 'db/schema'
import { getDb } from '../db.ts'
import { isCloudAdmin } from './admin.ts'
import { cloudSales } from './sales.ts'

const t = schema.cloudAccess

/** An email as cloud_access stores it: lower case. */
export const cloudEmail = z.string().trim().toLowerCase().max(254).pipe(z.email('Not an email address'))

/** `userId` is the authenticated user, never an id from the request. The invite is matched to the
 *  verified email of that user in the database. */
export async function canRentCloudPhone(userId: string): Promise<boolean> {
  const sales = cloudSales()
  if (sales === 'open' || isCloudAdmin(userId)) return true
  if (sales !== 'invite') return false
  const invites = await getDb().select({ email: t.email }).from(t)
    .innerJoin(schema.user, orm.eq(t.email, orm.sql`lower(${schema.user.email})`))
    .where(orm.and(orm.eq(schema.user.id, userId), orm.eq(schema.user.emailVerified, true), orm.isNotNull(t.invitedAt)))
  return invites.length > 0
}

/** Newest first. `requested`: on the waitlist, without an invite. */
export async function listCloudAccess() {
  const rows = await getDb().query.cloudAccess.findMany()
  const newest = (key: 'requestedAt' | 'invitedAt') => (a: typeof rows[number], b: typeof rows[number]) => Number(b[key]) - Number(a[key])
  return {
    requested: rows.filter((row) => row.invitedAt === null).sort(newest('requestedAt')),
    invited: rows.filter((row) => row.invitedAt !== null).sort(newest('invitedAt')),
  }
}

/** Keeps the first time a person joined. `email` is a parsed cloudEmail, like in the next two. */
export async function joinCloudWaitlist(email: string): Promise<void> {
  const requestedAt = new Date()
  await getDb().insert(t).values({ email, requestedAt })
    .onConflictDoUpdate({ target: t.email, set: { requestedAt: orm.sql`coalesce(${t.requestedAt}, ${requestedAt})` } })
}

export async function inviteToCloud(email: string): Promise<void> {
  const invitedAt = new Date()
  await getDb().insert(t).values({ email, invitedAt })
    .onConflictDoUpdate({ target: t.email, set: { invitedAt: orm.sql`coalesce(${t.invitedAt}, ${invitedAt})` } })
}

/** Ends an invite. A person who joined the waitlist stays on it. */
export async function removeCloudInvite(email: string): Promise<void> {
  const db = getDb()
  await db.delete(t).where(orm.and(orm.eq(t.email, email), orm.isNull(t.requestedAt)))
  await db.update(t).set({ invitedAt: null }).where(orm.eq(t.email, email))
}
