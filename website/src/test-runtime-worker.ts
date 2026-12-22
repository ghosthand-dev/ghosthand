// This entry is bundled only by security tests, never by the website build.
import { WorkerEntrypoint, env } from 'cloudflare:workers'
import { getAuth, getPersonalOrg, requireSession } from './db.ts'
import { cloudPhoneCheckoutUrl } from './lib/stripe.ts'
import { GhosthandHub, getHub, isHubPath, routeHubRequest } from './tunnel.ts'
import { cliApp } from './cli-api.ts'
import { GhosthandTask, getTask } from './task.ts'
import { uploadsApp } from './uploads.ts'
import { runAction } from 'spiceflow/testing'
import { signOutMac } from './actions.tsx'

import { canRentCloudPhone, cloudEmail, inviteToCloud, listCloudAccess, removeCloudInvite, requestCloudAccess } from './cloud/access.ts'
import { cloudAdminApp } from './cloud/admin.ts'
import { runFleetCron } from './cloud/fleet.ts'
import { authorizePhone, ensurePhoneStore, phoneStoreAppRoutes } from './cloud/phone-store.ts'
import { PreviewRelay, isPreviewPath, routePreviewRequest } from './preview.ts'

/** HOSTS in tests: fleet.ts hostAt() reaches http://127.0.0.1:<port>, a scripted host in the test. */
export class TestHosts extends WorkerEntrypoint {
  override fetch(request: Request): Promise<Response> {
    return fetch(request)
  }
}

export class TestHub extends GhosthandHub {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/__test/expire') return Response.json(await this.expireNow())
    // readyState of each socket of a session: 1 open, 2 closing, 3 closed.
    if (url.pathname === '/__test/sockets') return Response.json(this.ctx.getWebSockets(url.searchParams.get('session')!).map((socket) => socket.readyState))
    return super.fetch(request)
  }

  async expireNow() {
    // Tests call the real alarm without sleeping until a wall-clock deadline.
    for (const socket of this.ctx.getWebSockets()) {
      socket.serializeAttachment({ ...socket.deserializeAttachment(), expiresAt: Date.now() - 1 })
    }
    await this.alarm()
    return { deadline: await this.ctx.storage.getAlarm(), macs: await this.macs() }
  }
}

/** The real relay; `/__test/preview/check` runs its access alarm now. */
export class TestPreviewRelay extends PreviewRelay {
  override async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname === '/__test/preview/check') {
      await this.alarm()
      return Response.json({ sockets: this.ctx.getWebSockets().length })
    }
    return super.fetch(request)
  }
}

export class TestTask extends GhosthandTask {
  async fetch(request: Request): Promise<Response> {
    switch (new URL(request.url).pathname) {
      // The real alarm, without waiting for its wall-clock time.
      case '/__test/task/alarm':
        await this.alarm()
        return Response.json({ meta: this.ctx.storage.kv.get('meta') ?? null })
      // When the alarm fires next: a heartbeat (seconds) or the expiry (a day).
      case '/__test/task/alarm-at':
        return Response.json({ at: await this.ctx.storage.getAlarm() })
      // Stored keys, to check that chunks are written in batches.
      case '/__test/task/keys':
        return Response.json([...this.ctx.storage.kv.list()].map(([key]) => key))
      // Resets the object like a deploy or crash: the running turn stops, storage stays.
      case '/__test/task/crash':
        this.ctx.abort('test restart')
    }
    return new Response(null, { status: 404 })
  }
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/__test/cloud-checkout') {
      const session = await requireSession(request)
      const org = await getPersonalOrg(session.userId)
      return Response.json(await cloudPhoneCheckoutUrl({ org, userId: session.userId, email: session.user.email, returnUrl: url.origin, cloudPhoneId: url.searchParams.get('phone') ?? undefined }))
    }
    if (url.pathname === '/__test/cloud-sales') {
      const session = await requireSession(request)
      return Response.json({ open: await canRentCloudPhone(session.userId) })
    }
    if (url.pathname === '/__test/cloud-access') {
      const email = cloudEmail.parse(url.searchParams.get('email'))
      const change = { ask: requestCloudAccess, invite: inviteToCloud, remove: removeCloudInvite }[url.searchParams.get('do')!]!
      await change(email)
      const { requested, invited } = await listCloudAccess()
      return Response.json({ requested: requested.map((row) => row.email), invited: invited.map((row) => row.email) })
    }
    if (url.pathname === '/__test/store-authorize') {
      const target = await authorizePhone(request)
      return target instanceof Response ? target : Response.json({ phoneId: target.phoneId })
    }
    if (url.pathname === '/__test/store-bootstrap') {
      await ensurePhoneStore({ phoneId: url.searchParams.get('phone')!, orgId: url.searchParams.get('org')!, signal: request.signal })
      return Response.json({})
    }
    if (url.pathname === '/__test/session') {
      const auth = getAuth()
      const context = await auth.$context
      const userId = url.searchParams.get('userId')
      const user = userId ? await context.internalAdapter.findUserById(userId) : await context.internalAdapter.createUser({
        name: 'Security test', email: `${crypto.randomUUID()}@example.com`, emailVerified: true,
      }, { method: 'admin' })
      if (!user) return new Response(null, { status: 404 })
      const session = await context.internalAdapter.createSession(user.id)
      return Response.json({ user, session })
    }
    // The minute cron of the cloud fleet, without waiting for the minute.
    if (url.pathname === '/__test/cloud-cron') return Response.json(await runFleetCron())
    if (url.pathname.startsWith('/__test/task/')) {
      return getTask({ orgId: url.searchParams.get('org')!, taskId: url.searchParams.get('task')! }).fetch(request)
    }
    if (url.pathname === '/__test/expire' || url.pathname === '/__test/sockets') {
      return getHub(url.searchParams.get('org')!).fetch(request)
    }
    if (url.pathname === '/__test/sign-out-mac') {
      const form = await request.formData()
      try {
        await runAction(() => signOutMac(form), { request })
      } catch (error) {
        if (error instanceof Response) return error
        throw error
      }
      return new Response(null, { status: 204 })
    }
    if (url.pathname === '/__test/preview/check') {
      const name = `${url.searchParams.get('org')}:${url.searchParams.get('source')}:${url.searchParams.get('phone')}`
      return env.PREVIEW_RELAY.get(env.PREVIEW_RELAY.idFromName(name)).fetch(request)
    }
    if (url.pathname.startsWith('/api/auth/')) return getAuth().handler(request)
    if (isPreviewPath(url.pathname)) return routePreviewRequest(request)
    if (isHubPath(url.pathname)) return routeHubRequest(request)
    if (url.pathname.startsWith('/api/cli/')) return cliApp.handle(request)
    if (url.pathname.startsWith('/api/cloud-admin/')) return cloudAdminApp.handle(request)
    if (url.pathname.startsWith('/api/phone-store/')) return phoneStoreAppRoutes.handle(request)
    return uploadsApp.handle(request)
  },
} satisfies ExportedHandler<typeof env>
