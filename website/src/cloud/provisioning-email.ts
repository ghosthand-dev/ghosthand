// Send on each paid order transition. The minute cron picks up unsent emails (production only).
//
//   paid, queued, no host yet ──> operator: provision another Mac (operator_email_at)
//                             └─> buyer: ready in a few days (customer_queued_email_at)
//   ready (also instantly) ──────> buyer: ready, dashboard link (ready_email_at)
//
// Each send runs in a short transaction that locks the phone row (FOR UPDATE SKIP LOCKED),
// sends, then sets the email column. A concurrent run skips the locked row; a failed send or a
// Worker killed before commit rolls back, so the next minute retries. Only a kill between the
// send and the commit sends the email twice.

import { env, waitUntil } from 'cloudflare:workers'
import * as orm from 'drizzle-orm'
import * as schema from 'db/schema'
import { getBaseUrl, getDb } from '../db.ts'
import { CLOUD_PHONE_ALLOWED_STATUSES } from '../lib/billing.ts'
import { captureException } from '../telemetry.ts'

const FROM = { email: 'tommy@ghosthand.dev', name: 'Tommy' }
const REPLY_TO = { email: 'tommy@holocron.so', name: 'Tommy' }
const OPERATOR_EMAIL = 'tommy@holocron.so'
/** The phone row stays locked during the send: an acquire of it waits at most this long. */
const SEND_TIMEOUT_MS = 15_000
/** Sends of one kind per cron run. */
const BATCH = 20

type Kind = 'operator' | 'queued' | 'ready'

const phone = schema.cloudPhone

const sentColumn = {
  operator: 'operatorEmailAt',
  queued: 'customerQueuedEmailAt',
  ready: 'readyEmailAt',
} as const satisfies Record<Kind, keyof typeof phone.$inferSelect>

const buyerIsMember = orm.sql`exists (select 1 from ${schema.orgMember} where ${schema.orgMember.orgId} = ${phone.orgId} and ${schema.orgMember.userId} = ${phone.buyerUserId})`
/** Queued and not yet placed: once a host is pinned, capacity is no longer the problem. */
const waiting = orm.and(orm.isNull(phone.readyAt), orm.isNotNull(phone.queuedAt), orm.isNull(phone.hostSlug))

/** Facts each email needs besides a paid phone of this environment. A buyer email needs a buyer still in the org. */
const dueWhen: Record<Kind, orm.SQL | undefined> = {
  operator: waiting,
  queued: orm.and(waiting, orm.isNotNull(schema.user.email), buyerIsMember),
  ready: orm.and(orm.isNotNull(phone.readyAt), orm.isNotNull(schema.user.email), buyerIsMember),
}

function message({ kind, cloudPhoneId, buyerEmail }: { kind: Kind; cloudPhoneId: string; buyerEmail: string | null }) {
  if (kind === 'operator') {
    return {
      to: OPERATOR_EMAIL,
      subject: 'Another Mac is needed',
      text: `Paid order ${cloudPhoneId} is waiting. Add a Mac: ${new URL('/admin/fleet', getBaseUrl()).href}`,
    }
  }
  if (kind === 'queued') {
    return {
      to: buyerEmail!,
      subject: 'Your cloud iPhone is being set up',
      text: 'Your cloud iPhone should be ready in a few days. We’ll email you when it’s ready.',
    }
  }
  return {
    to: buyerEmail!,
    subject: 'Your cloud iPhone is ready',
    text: `Open ${new URL('/dashboard', getBaseUrl()).href} or run npx ghosthand list.`,
  }
}

/** Sends the oldest due email of this kind, skipping phones whose send failed in this run. Null: none due. */
async function sendNext({ kind, mailer, failedIds, phoneId }: { kind: Kind; mailer: SendEmail; failedIds: string[]; phoneId?: string }): Promise<{ cloudPhoneId: string; sent: boolean } | null> {
  return getDb().transaction(async (tx) => {
    const [row] = await tx
      .select({ cloudPhoneId: phone.cloudPhoneId, buyerEmail: schema.user.email })
      .from(phone)
      .innerJoin(schema.subscription, orm.eq(schema.subscription.subscriptionId, phone.subscriptionId))
      .leftJoin(schema.user, orm.eq(schema.user.id, phone.buyerUserId))
      .where(orm.and(
        orm.eq(phone.environment, env.ENVIRONMENT),
        phoneId ? orm.eq(phone.cloudPhoneId, phoneId) : undefined,
        orm.isNotNull(phone.paidAt),
        orm.inArray(schema.subscription.status, [...CLOUD_PHONE_ALLOWED_STATUSES]),
        orm.isNull(phone[sentColumn[kind]]),
        dueWhen[kind],
        failedIds.length ? orm.notInArray(phone.cloudPhoneId, failedIds) : undefined,
      ))
      .orderBy(phone.paidAt)
      .limit(1)
      .for('update', { of: phone, skipLocked: true })
    if (!row) return null
    const email = message({ kind, ...row })
    const sent = await Promise.race([
      mailer.send({ from: FROM, replyTo: REPLY_TO, ...email }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('email send timed out')), SEND_TIMEOUT_MS)),
    ]).catch((error) => (error instanceof Error ? error : new Error(String(error))))
    if (sent instanceof Error) {
      captureException(sent, { tags: { handler: 'cron.provisioning-email', kind } })
      return { cloudPhoneId: row.cloudPhoneId, sent: false }
    }
    await tx.update(phone).set({ [sentColumn[kind]]: new Date() }).where(orm.eq(phone.cloudPhoneId, row.cloudPhoneId))
    console.log(`cloud phone ${row.cloudPhoneId}: ${kind} email sent`)
    return { cloudPhoneId: row.cloudPhoneId, sent: true }
  })
}

/** Only after commit: the sender locks the same phone row. */
export function notifyProvisioning(order: { phoneId: string; state: 'queued' | 'ready' }) {
  if (env.ENVIRONMENT !== 'production') return
  waitUntil(sendProvisioningEmails(order).catch((cause) => {
    captureException(cause, { tags: { handler: 'cloud.provisioning-email' } })
  }))
}

/** One phone immediately, or a batch of outstanding emails from the minute cron. */
export async function sendProvisioningEmails(order?: { phoneId: string; state: 'queued' | 'ready' }): Promise<{ sent: number; failed: number }> {
  if (env.ENVIRONMENT !== 'production') return { sent: 0, failed: 0 }
  const mailer = env.EMAIL
  if (!mailer) {
    captureException(new Error('send_email binding EMAIL is missing'), { tags: { handler: 'cron.provisioning-email' } })
    return { sent: 0, failed: 0 }
  }
  let sent = 0
  const failedIds: string[] = []
  const kinds: Kind[] = !order ? ['operator', 'queued', 'ready'] : order.state === 'ready' ? ['ready'] : ['operator', 'queued']
  for (const kind of kinds) {
    const kindFailed: string[] = []
    for (let i = 0; i < (order ? 1 : BATCH); i++) {
      const result = await sendNext({ kind, mailer, failedIds: kindFailed, phoneId: order?.phoneId })
      if (!result) break
      if (result.sent) sent++
      else kindFailed.push(result.cloudPhoneId)
    }
    failedIds.push(...kindFailed)
  }
  return { sent, failed: failedIds.length }
}
