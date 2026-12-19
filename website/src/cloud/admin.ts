// Operator routes for the cloud fleet, called by scripts/cloud-host.ts with the operator's normal
// ghosthand API key, or by a signed-in browser. Only users listed in the CLOUD_ADMINS var get in.
// Each Worker manages only the hosts of its own environment (fleet.ts).
//
//   GET    /api/cloud-admin/view                the /admin/fleet page as JSON: {ok, problems, ...view}
//   GET    /api/cloud-admin/hosts               hosts with running and stopped phones
//   PUT    /api/cloud-admin/hosts/:slug         add or change {address, status}; slots come from the host
//   DELETE /api/cloud-admin/hosts/:slug         remove (refused while any phone is pinned to it)
//   GET    /api/cloud-admin/phones              every phone's runtime columns
//   PUT    /api/cloud-admin/phones/:id/exit     choose an exit for the next boot

import { env } from 'cloudflare:workers'
import { mullvadInventory } from '@ghosthand/cloud'
import { Spiceflow, json } from 'spiceflow'
import { z } from 'zod'
import { getCallerUserId, getDb } from '../db.ts'
import { captureException } from '../telemetry.ts'
import { buildFleetView, fleetProblems, type FleetProblem, type FleetView, type HostProbe } from './admin-view.ts'
import { hostAt, listFleetPhones, listHosts, readFleet, removeHost, restartPhones, rollbackExit, setHost, setPhoneExit } from './fleet.ts'

const HOST_SLUG = /^[a-z0-9-]{1,40}$/
/** Shorter than the cron's poll timeout: an offline host must not hold the page. */
const PROBE_TIMEOUT_MS = 3_000
const INVENTORY_TIMEOUT_MS = 6_000

export function isCloudAdmin(userId: string): boolean {
  return String(env.CLOUD_ADMINS).split(',').map((id) => id.trim()).includes(userId)
}

/** The whole admin view, for the /admin/fleet loader and GET /view. Asks every host of this
 *  environment for its status now; nothing of it is stored. */
export async function loadFleetView({ signal }: { signal: AbortSignal }): Promise<FleetView & { ok: boolean; problems: FleetProblem[] }> {
  const rows = await readFleet()
  const accounts = await getDb().query.cloudProxyAccount.findMany({ where: { environment: rows.environment }, orderBy: { label: 'asc' } })
  const hostChecks = rows.hosts.map(async (host): Promise<HostProbe> => {
    const started = Date.now()
    const status = await hostAt(host.address).status({ signal: AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]) })
    const ms = Date.now() - started
    return status instanceof Error ? { slug: host.slug, ms, status: null, error: status.message } : { slug: host.slug, ms, status, error: null }
  })
  const accountChecks = accounts.map(async ({ id, label, provider, providerAccountId }) => {
    const result = await mullvadInventory({ accountNumber: providerAccountId, signal: AbortSignal.any([signal, AbortSignal.timeout(INVENTORY_TIMEOUT_MS)]) })
    return { id, label, provider, result, checkedAt: new Date().toISOString() }
  })
  const [probes, inventory] = await Promise.all([Promise.all(hostChecks), Promise.all(accountChecks)])
  const keys = new Map<string, string>()
  for (const { slug, status } of probes) {
    for (const report of status?.exits ?? []) {
      if (report.publicKey && rows.exits?.some((e) => e.hostSlug === slug && e.id === report.id)) keys.set(report.id, report.publicKey)
    }
  }
  rows.accounts = inventory.map(({ result, ...account }) => {
    if (result instanceof Error) {
      captureException(result, { tags: { handler: 'cloud.inventory' } })
      return { ...account, error: result.message, paidUntil: null, devices: null, limit: 0 }
    }
    const devices = result.devices.map(({ id, name, publicKey }) => ({
      id, name, exitId: rows.exits?.find((e) => e.accountId === account.id && keys.get(e.id) === publicKey)?.id ?? null,
    }))
    return { ...account, error: null, paidUntil: result.paidUntil, devices, limit: result.limit }
  })
  const now = Date.now()
  const view = buildFleetView({ rows, probes, now })
  const problems = fleetProblems(view, now)
  return { ok: problems.length === 0, problems, ...view }
}

export const cloudAdminApp = new Spiceflow({ basePath: '/api/cloud-admin' })
  .use(async ({ request }, next) => {
    const userId = await getCallerUserId(request)
    if (!userId) throw json({ message: 'unauthorized: pass an API key (ghosthand tunnel url --new-token)' }, { status: 401 })
    if (!isCloudAdmin(userId)) throw json({ message: `user ${userId} is not in CLOUD_ADMINS` }, { status: 403 })
    return next()
  })
  .route({
    method: 'GET',
    path: '/view',
    detail: { hide: true },
    handler: ({ request }) => loadFleetView({ signal: request.signal }),
  })
  .route({
    method: 'GET',
    path: '/hosts',
    detail: { hide: true },
    handler: async () => ({ hosts: await listHosts() }),
  })
  .route({
    method: 'PUT',
    path: '/hosts/:slug',
    detail: { hide: true },
    request: z.object({
      address: z.string().regex(/^[0-9.]+:\d{1,5}$/, 'address is <private IP>:<port>, e.g. 10.77.0.1:7400'),
      status: z.enum(['active', 'draining']),
    }),
    handler: async ({ request, params }) => {
      if (!HOST_SLUG.test(params.slug)) throw json({ message: 'slug is lowercase letters, digits and -' }, { status: 400 })
      const hosts = await setHost({ slug: params.slug, ...await request.json() })
      if (hosts instanceof Error) throw json({ message: hosts.message }, { status: 409 })
      return { hosts }
    },
  })
  .route({
    method: 'DELETE',
    path: '/hosts/:slug',
    detail: { hide: true },
    handler: async ({ params }) => {
      const result = await removeHost({ slug: params.slug })
      if (!result.ok) throw json({ message: result.detail }, { status: 409 })
      return { ok: true }
    },
  })
  .route({
    method: 'POST',
    path: '/hosts/:slug/rollback-exit/:exitId',
    detail: { hide: true },
    handler: async ({ request, params }) => {
      const result = await rollbackExit({ slug: params.slug, exitId: params.exitId, signal: request.signal })
      if (result instanceof Error) throw json({ message: result.message }, { status: 409 })
      return result
    },
  })
  // A host update: these running phones boot on its new release (cloud setup script, cloud-host.ts restart).
  .route({
    method: 'POST',
    path: '/hosts/:slug/restart',
    detail: { hide: true },
    request: z.object({ phones: z.array(z.string().regex(/^cph_[0-9A-Za-z_]+$/)).max(64) }),
    handler: async ({ request, params }) => {
      const { phones } = await request.json()
      return { phones: await restartPhones({ slug: params.slug, phoneIds: phones, signal: request.signal }) }
    },
  })
  .route({
    method: 'PUT',
    path: '/phones/:id/exit',
    detail: { hide: true },
    request: z.object({ exitId: z.string().regex(HOST_SLUG).nullable() }),
    handler: async ({ request, params }) => {
      const { exitId } = await request.json()
      const updated = await setPhoneExit({ phoneId: params.id, exitId })
      if (!updated) throw json({ message: 'Phone or exit not found on the same host in this environment.' }, { status: 409 })
      return updated
    },
  })
  .route({
    method: 'GET',
    path: '/phones',
    detail: { hide: true },
    handler: async () => ({ phones: await listFleetPhones() }),
  })
