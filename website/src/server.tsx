// Custom entry: account pages, the daemon API, Stripe, and the holocron docs.
//
//   /api/auth/*        better-auth (Google login, device flow, bearer tokens, MCP OAuth)
//   /.well-known/oauth-*, /.well-known/openid-configuration   OAuth discovery (better-auth)
//   /api/cli/*         the daemon's login and plan checks (cli-api.ts)
//   /api/stripe/*      Stripe webhook
//   /api/cloud-admin/* cloud host operator routes (cloud/admin.ts, scripts/cloud-host.ts)
//   /u/:id, /u/:id/file   `ghosthand upload` share page and file (uploads.ts)
//   /download          Mac installer page (download.mdx)
//   /download/ghosthand.pkg, /releases/:file   public installers and release manifest (R2)
//   /login /device /consent /dashboard /subscribe     account pages
//   /virtual-iphones/subscribe   Checkout with the trial, or the portal, of the virtual iPhone add-on
//   /dashboard/devices  every iPhone of the account, the selected one live (devices-page.tsx)
//   /admin/fleet       cloud fleet for CLOUD_ADMINS (cloud/admin.ts loadFleetPage), 404 for others
//   /admin/invites     who may rent cloud iPhones (cloud/access.ts), CLOUD_ADMINS only
//   /cloud-phones      the waitlist of cloud iPhones
//   /api/cloud-waitlist  saves an email on it
//   /cloud-phones/new  Checkout for a cloud iPhone, renew (?phone=) or its portal
//   /pricing /privacy /terms /support   301 to their /docs/* pages
//   /mcp               remote MCP, OAuth; routed to the user's Macs (tunnel.ts, before spiceflow)
//   /tunnel/upstream   each signed-in daemon's WebSocket to its user's hub (tunnel.ts)
//   /api/devices/stream, /tunnel/preview   live previews: viewers and producers (preview.ts)
//   everything else    holocron docs, plus /.well-known/agent-skills/* for `npx skills add`
// First import: Strada is initialized before anything creates a span (telemetry.ts).
import { captureException, spiceflowTracer, startSpan, trackEvent } from './telemetry.ts'
import { Spiceflow, json, redirect } from 'spiceflow'
import { env } from 'cloudflare:workers'
import { Link, router } from 'spiceflow/react'
import { z } from 'zod'
import { app as holocronApp } from '@holocron.so/vite/app'
import skillMd from '../../skills/ghosthand/SKILL.md?raw'
import { getHub, isHubPath, routeHubRequest } from './tunnel.ts'
import { isPreviewPath, routePreviewRequest } from './preview.ts'
import { cliApp } from './cli-api.ts'
import { uploadsApp } from './uploads.ts'
import { stripeWebhookApp } from './stripe-webhook.ts'
import { canRentCloudPhone, cloudEmail, joinCloudWaitlist, listCloudAccess } from './cloud/access.ts'
import { cloudAdminApp, isCloudAdmin, loadFleetPage } from './cloud/admin.ts'
import { getCloudPhones, provisioning, runFleetCron } from './cloud/fleet.ts'
import { sendProvisioningEmails } from './cloud/provisioning-email.ts'
import { listDevices as listCloudDevices } from './cloud/api.ts'
import { deviceGroups, selectDevice } from './lib/devices-view.ts'
import { phoneStoreAppRoutes } from './cloud/phone-store.ts'
import { syncCatalogList } from '@ghosthand/cloud'
import { getAuth, getBaseUrl, getDb, getMcpResource, getPersonalOrg, getSession, listMacSessions } from './db.ts'
import { cloudPhoneStatus, entitlementFor, isProStatus } from './lib/billing.ts'
import { DAEMON_INVITATIONS_URL, DAEMON_REPO_URL, reconcileSourceAccess } from './lib/github.ts'
import { cloudPhoneCheckoutUrl, deleteAbandonedCloudPhones, reconcileSubscriptions, subscribeRedirectUrl } from './lib/stripe.ts'
import {
  approveDevice, consentMcp, denyDevice, inviteToCloudAction, removeCloudInviteAction, removeDevice, removeSourceAccessAction, renameCloudPhone,
  requestSourceAccessAction, signOutMac,
} from './actions.tsx'
// wrangler main is this file, so holocron's auto-import of a root style.css never runs.
import './globals.css'
// Landing page styles (components/landing.tsx), scoped to .landing.
import './landing.css'

// Shown in the skills CLI picker. The full trigger text lives in the SKILL.md frontmatter.
const SKILL_DESCRIPTION =
  'Control a real iPhone connected to this Mac with the ghosthand CLI: screenshots and OCR over USB, taps and typing over Bluetooth.'

// The skills CLI checks this sha256 against the exact bytes served below.
let digestPromise: Promise<string> | undefined
function getSkillDigest(): Promise<string> {
  digestPromise ??= (async () => {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(skillMd))
    const hex = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('')
    return `sha256:${hex}`
  })()
  return digestPromise
}

/** Only same-site paths, so a login link cannot redirect to another site.
 *  Browsers read `/\evil.example` as `//evil.example`: no backslashes, no control chars. */
function safeCallback(value: string | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u0020\u007f]/.test(value)) return '/dashboard'
  return value
}

function urlHost(value: string): string | null {
  return URL.canParse(value) ? new URL(value).host || null : null
}

async function accountLayout({ children }: { children?: React.ReactNode }) {
  const { AccountDocument } = await import('./components/account-pages.tsx')
  return <AccountDocument>{children}</AccountDocument>
}

/** The signed-in pages: the document, then the header with the Overview and Devices tabs. */
async function dashboardLayout({ request, children }: { request: Request; children?: React.ReactNode }) {
  const session = await getSession(request)
  const { AccountDocument, DashboardShell } = await import('./components/account-pages.tsx')
  return (
    <AccountDocument>
      <DashboardShell cloudAdmin={session ? isCloudAdmin(session.userId) : false}>{children}</DashboardShell>
    </AccountDocument>
  )
}

const loginQuery = z.object({ callbackURL: z.string().optional(), response_type: z.string().optional() })
const deviceQuery = z.object({ user_code: z.string().optional(), status: z.enum(['approved', 'denied']).optional() })
/** `<source>:<id>`: a Mac slug or `cloud`, then the iPhone UDID or cloud phone id. */
const devicesQuery = z.object({ phone: z.string().max(120).optional() })
const cloudPhoneQuery = z.object({ phone: z.string().regex(/^cph_[0-9A-Z]{26}$/).optional() })

const RELEASE_FILE = /^Ghosthand-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\.(?:pkg|zip)$/
const RELEASE_CACHE = 'public, max-age=300'
const releaseSchema = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
  pkg: z.string(),
  zip: z.string(),
  publishedAt: z.iso.datetime(),
}).refine((release) => release.pkg === `Ghosthand-${release.version}.pkg` && release.zip === `Ghosthand-${release.version}.zip`)

function releaseNotFound() {
  return new Response('No Mac release is available at this link yet. Try again later, or run: npx ghosthand setup', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}

function releaseDownload({ object, file, cacheControl }: { object: R2ObjectBody; file: string; cacheControl: string }) {
  return new Response(object.body, {
    headers: {
      'content-disposition': `attachment; filename="${file}"`,
      'content-type': 'application/octet-stream',
      'content-length': String(object.size),
      'cache-control': cacheControl,
      'x-content-type-options': 'nosniff',
      etag: object.httpEtag,
    },
  })
}

// Errors that escape a route or page are recorded on its span: no captureException here.
export const app = new Spiceflow({ tracer: spiceflowTracer })
  .use(({ request }, next) => {
    const url = new URL(request.url)
    if (!url.hostname.startsWith('www.')) return next()
    url.hostname = url.hostname.slice('www.'.length)
    url.protocol = 'https:'
    throw redirect(url.toString(), { status: 301 })
  })
  .use(async ({ request }, next) => {
    const path = request.parsedUrl.pathname
    const isAuthPath = path.startsWith('/api/auth')
      || path.startsWith('/.well-known/oauth-authorization-server')
      || path.startsWith('/.well-known/oauth-protected-resource')
      || path.startsWith('/.well-known/openid-configuration')
    if (isAuthPath) {
      const response = await getAuth().handler(request)
      if (response.ok || response.status !== 404) return response
    }
    return next()
  })
  .use(cliApp)
  .use(uploadsApp)
  .use(stripeWebhookApp)
  .use(cloudAdminApp)
  .use(phoneStoreAppRoutes)
  .get('/download/ghosthand.pkg', async () => {
    const manifest = await env.RELEASES.get('latest.json')
    if (!manifest) return releaseNotFound()
    const release = releaseSchema.parse(await manifest.json())
    const object = await env.RELEASES.get(release.pkg)
    if (!object) return releaseNotFound()
    trackEvent('download_started', { version: release.version })
    return releaseDownload({ object, file: release.pkg, cacheControl: RELEASE_CACHE })
  })
  .get('/releases/:file', async ({ params }) => {
    const { file } = params
    if (file !== 'latest.json' && !RELEASE_FILE.test(file)) return releaseNotFound()
    const object = await env.RELEASES.get(file)
    if (!object) return releaseNotFound()
    if (file === 'latest.json') {
      return new Response(object.body, {
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache, max-age=300', etag: object.httpEtag },
      })
    }
    return releaseDownload({ object, file, cacheControl: 'public, max-age=31536000, immutable' })
  })
  .layout('/login', accountLayout)
  .layout('/device', accountLayout)
  .layout('/consent', accountLayout)
  .layout('/dashboard/*', dashboardLayout)
  .layout('/admin/fleet', accountLayout)
  .layout('/admin/invites', accountLayout)
  .layout('/cloud-phones', accountLayout)

  .page({
    path: '/login',
    query: loginQuery,
    handler: async ({ request, query }) => {
      const callbackURL = safeCallback(query.callbackURL)
      if (await getSession(request)) {
        // An MCP client's authorize request (signed query from /api/auth/oauth2/authorize): resume it.
        if (query.response_type === 'code') throw redirect(`/api/auth/oauth2/authorize${request.parsedUrl.search}`)
        throw redirect(callbackURL)
      }
      const { AuthShell } = await import('./components/account-pages.tsx')
      const { GoogleSignInButton } = await import('./components/account-client.tsx')
      return (
        <AuthShell title='Sign in' description='Agents use your iPhones through ghosthand. Free for one iPhone; $99 per month per Mac for more.'>
          <GoogleSignInButton callbackURL={callbackURL} />
        </AuthShell>
      )
    },
  })
  .get('/signup', () => {
    throw redirect('/login')
  })
  .get('/pricing', () => {
    throw redirect('/docs/pricing', { status: 301 })
  })
  // Standard legal paths, e.g. for plugin directory listings.
  .get('/privacy', () => {
    throw redirect('/docs/privacy', { status: 301 })
  })
  .get('/terms', () => {
    throw redirect('/docs/terms', { status: 301 })
  })
  .get('/support', () => {
    throw redirect('/docs/support', { status: 301 })
  })

  .page({
    path: '/device',
    query: deviceQuery,
    handler: async ({ request, query }) => {
      const { AuthShell } = await import('./components/account-pages.tsx')
      const userCode = query.user_code ?? ''
      if (query.status === 'approved') {
        return <AuthShell title='You are signed in' description='Go back to the ghosthand window on your Mac. It continues by itself.' />
      }
      if (query.status === 'denied') {
        return <AuthShell title='Sign-in denied' description='The Mac was not signed in. Start again from the ghosthand setup window.' />
      }
      if (!userCode) {
        return <AuthShell title='Sign in ghosthand' description='Open this page from the Sign in button in the ghosthand setup window on your Mac.' />
      }
      if (!(await getSession(request))) {
        throw redirect(router.href('/login', { callbackURL: `/device?user_code=${encodeURIComponent(userCode)}` }))
      }
      // Claims the code for this browser session; approve fails without it.
      const device = await getAuth().api.deviceVerify({ query: { user_code: userCode }, headers: request.headers }).catch(() => null)
      if (!device || device.status !== 'pending') {
        return <AuthShell title='Link expired' description='This sign-in link is used or expired. Click Sign in again in the ghosthand setup window.' />
      }
      const { DeviceButtons } = await import('./components/account-client.tsx')
      return (
        <AuthShell
          title='Sign in this Mac?'
          description={<>Check that the code matches the one in the ghosthand window: <span className='font-mono text-foreground'>{userCode}</span></>}
        >
          <DeviceButtons userCode={userCode} approve={approveDevice} deny={denyDevice} />
        </AuthShell>
      )
    },
  })

  // An MCP client asks for access: /api/auth/oauth2/authorize sends the signed query here.
  .page('/consent', async ({ request }) => {
    const { search, searchParams } = request.parsedUrl
    if (!(await getSession(request))) throw redirect(router.href('/login', { callbackURL: `/consent${search}` }))
    const { AuthShell } = await import('./components/account-pages.tsx')
    const clientId = searchParams.get('client_id')
    if (!clientId || !searchParams.get('sig')) {
      return <AuthShell title='Nothing to approve' description='Open this page from the sign-in window of your MCP client.' />
    }
    const client = await getDb().query.oauthClient.findFirst({ where: { clientId } })
    const details = {
      Client: clientId,
      Scopes: searchParams.get('scope') || 'none',
      Resource: searchParams.get('resource') || getMcpResource(),
      Redirect: searchParams.get('redirect_uri') || '',
    }
    console.log('mcp consent', { name: client?.name, ...details })
    // The client writes its own name in its metadata document; only the host of that URL is verified.
    const host = urlHost(clientId) ?? urlHost(details.Redirect) ?? clientId
    const { ConsentButtons } = await import('./components/account-client.tsx')
    return (
      <AuthShell
        title={`Allow ${client?.name || 'this MCP client'}?`}
        description={<>
          From <span className='font-mono font-semibold text-foreground'>{host}</span>. It can use the iPhones on every Mac signed
          in with this account: screenshots, taps and typing. Allow only if you started this from that site's app.
        </>}
      >
        <ConsentButtons oauthQuery={search.slice(1)} consent={consentMcp} />
        <details className='group w-full pt-2 text-xs'>
          <summary className='mx-auto flex w-fit cursor-pointer list-none items-center gap-1 text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden'>
            Technical details
            <svg viewBox='0 0 16 16' className='size-3 transition-transform group-open:rotate-180' fill='none' stroke='currentColor' strokeWidth='1.5' aria-hidden>
              <path d='M4 6l4 4 4-4' strokeLinecap='round' strokeLinejoin='round' />
            </svg>
          </summary>
          <dl className='mt-3 w-full break-all text-left'>
            {Object.entries(details).filter(([, value]) => value).map(([label, value]) => (
              <div key={label} className='border-b border-border py-2 last:border-b-0'>
                <dt className='text-muted-foreground'>{label}</dt>
                <dd className='font-mono text-foreground'>{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      </AuthShell>
    )
  })

  .page('/dashboard', async ({ request }) => {
    const session = await getSession(request)
    if (!session) throw redirect(router.href('/login', { callbackURL: '/dashboard' }))
    const [org, salesOpen] = await Promise.all([getPersonalOrg(session.userId), canRentCloudPhone(session.userId)])
    const [sessions, hubMacs, phones] = await Promise.all([
      listMacSessions(session.userId), getHub(org.orgId).macs(),
      salesOpen || org.subscriptions.some((s) => s.kind === 'cloud_phone') ? getCloudPhones(org.orgId) : [],
    ])
    const { subscriptions } = org
    const hubBySession = new Map(hubMacs.map((mac) => [mac.sessionId, mac]))
    const macs = sessions.map((mac) => ({ ...mac, slug: hubBySession.get(mac.sessionId)?.slug ?? null, online: hubBySession.get(mac.sessionId)?.online ?? false }))
    const entitlement = entitlementFor({ subscriptions, now: new Date() })
    // The Pro one, else the newest Pro, so a canceled or failed plan still shows. Cloud phone
    // subscriptions are listed with their phones.
    const proSubscriptions = subscriptions.filter((s) => s.kind === 'pro')
    const subscription = proSubscriptions.find((s) => isProStatus(s.status)) ?? proSubscriptions[0] ?? null
    const cloudPhones = phones.map((phone) => ({
      cloudPhoneId: phone.cloudPhoneId,
      name: phone.name,
      hasSubscription: phone.subscription !== null,
      status: cloudPhoneStatus(phone.subscription?.status),
      currentPeriodEnd: phone.subscription?.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: phone.subscription?.cancelAtPeriodEnd ?? false,
      provisioning: provisioning(phone),
    }))
    const { DashboardPage } = await import('./components/account-pages.tsx')
    return (
      <DashboardPage
        email={session.user.email}
        name={session.user.name}
        entitlement={entitlement}
        subscription={subscription}
        cloudPhones={cloudPhones}
        cloudSalesOpen={salesOpen}
        renameCloudPhone={renameCloudPhone}
        macs={macs}
        devices={org.devices}
        sourceAccess={org.sourceAccess ? { login: org.sourceAccess.githubLogin, repoUrl: DAEMON_REPO_URL, invitationsUrl: DAEMON_INVITATIONS_URL } : null}
        mcpUrl={getMcpResource()}
        signOutMac={signOutMac}
        removeDevice={removeDevice}
        requestSourceAccess={requestSourceAccessAction}
        removeSourceAccess={removeSourceAccessAction}
      />
    )
  })

  // Every iPhone of the account, the selected one live. Reads stored lists only: no Mac is asked.
  .page({
    path: '/dashboard/devices',
    query: devicesQuery,
    handler: async ({ request, query }) => {
      const session = await getSession(request)
      if (!session) throw redirect(router.href('/login', { callbackURL: `/dashboard/devices${request.parsedUrl.search}` }))
      const org = await getPersonalOrg(session.userId)
      const [salesOpen, macs, cloud] = await Promise.all([
        canRentCloudPhone(session.userId),
        getHub(org.orgId).devices(),
        org.subscriptions.some((s) => s.kind === 'cloud_phone') ? listCloudDevices({ orgId: org.orgId, signal: request.signal }) : [],
      ])
      const groups = deviceGroups({ macs, cloud })
      const { DevicesPage } = await import('./components/devices-page.tsx')
      return <DevicesPage groups={groups} selected={selectDevice({ groups, phone: query.phone })} cloudSalesOpen={salesOpen} />
    },
  })

  // Operators in CLOUD_ADMINS only. Everyone else, signed in or not, gets a plain 404.
  .loader('/admin/fleet', async ({ request }) => {
    const session = await getSession(request)
    if (!session || !isCloudAdmin(session.userId)) throw new Response('Not found', { status: 404 })
    return loadFleetPage({ signal: request.signal })
  })
  .page('/admin/fleet', async ({ loaderData, response }) => {
    // Automatic gzip buffers small Suspense chunks until the last check finishes.
    response.headers.set('content-encoding', 'identity')
    const { FleetPage } = await import('./components/fleet-page.tsx')
    return <FleetPage {...loaderData} />
  })

  .page('/admin/invites', async ({ request }) => {
    const session = await getSession(request)
    if (!session || !isCloudAdmin(session.userId)) throw new Response('Not found', { status: 404 })
    const { InvitesPage } = await import('./components/invites-page.tsx')
    return <InvitesPage sales={env.CLOUD_PHONE_SALES} {...await listCloudAccess()} invite={inviteToCloudAction} removeInvite={removeCloudInviteAction} />
  })

  // A stable link for the daemon's errors and the dashboard: Checkout, or the portal when subscribed.
  .get('/subscribe', async ({ request }) => {
    const session = await getSession(request)
    if (!session) throw redirect(router.href('/login', { callbackURL: '/subscribe' }))
    const org = await getPersonalOrg(session.userId)
    const url = await subscribeRedirectUrl({ org, email: session.user.email, returnUrl: new URL('/dashboard', getBaseUrl()).toString(), kind: 'pro' })
    trackEvent('subscribe_opened', { org_id: org.orgId, kind: 'pro' }, { userId: session.userId })
    throw redirect(url)
  })

  // The virtual iPhone add-on, for the daemon's lease-check refusals: Checkout with the free
  // week (once per org, card required), or its portal when subscribed. Works without Pro.
  .get('/virtual-iphones/subscribe', async ({ request }) => {
    const session = await getSession(request)
    if (!session) throw redirect(router.href('/login', { callbackURL: '/virtual-iphones/subscribe' }))
    const org = await getPersonalOrg(session.userId)
    const url = await subscribeRedirectUrl({ org, email: session.user.email, returnUrl: new URL('/dashboard', getBaseUrl()).toString(), kind: 'virtual_iphone' })
    trackEvent('subscribe_opened', { org_id: org.orgId, kind: 'virtual_iphone' }, { userId: session.userId })
    throw redirect(url)
  })

  // The Mac app links here, and /cloud-phones/new sends a user who may not rent.
  .page('/cloud-phones', async ({ request }) => {
    const session = await getSession(request)
    if (session && await canRentCloudPhone(session.userId)) throw redirect('/dashboard')
    const { AuthShell } = await import('./components/account-pages.tsx')
    const { WaitlistForm } = await import('./components/waitlist-form.tsx')
    return (
      <AuthShell
        title='Join the waitlist'
        description='Cloud iPhones run real iOS in our cloud, with no Mac. Leave your email and we write to you when access opens.'
      >
        <WaitlistForm defaultEmail={session?.user.email} />
        <Link href='/' className='text-sm text-muted-foreground hover:text-foreground'>Use your own iPhones today</Link>
      </AuthShell>
    )
  })

  // The waitlist form. Public: the answer never says if the email is known or invited.
  .route({
    method: 'POST',
    path: '/api/cloud-waitlist',
    detail: { hide: true },
    request: z.object({ email: cloudEmail }),
    handler: async ({ request }) => {
      const { email } = await request.json()
      const { success } = await env.WAITLIST_LIMITER.limit({ key: request.headers.get('cf-connecting-ip') ?? 'local' })
      if (!success) throw json({ message: 'too many tries: wait a minute' }, { status: 429 })
      await joinCloudWaitlist(email)
      trackEvent('cloud_waitlist_joined', {})
      return { ok: true }
    },
  })

  // Rent a cloud iPhone: Checkout. With ?phone=<id>: renew that canceled phone, or the portal while paid.
  .route({
    method: 'GET',
    path: '/cloud-phones/new',
    query: cloudPhoneQuery,
    detail: { hide: true },
    handler: async ({ request, query }) => {
      const session = await getSession(request)
      if (!session) throw redirect(router.href('/login', { callbackURL: `/cloud-phones/new${request.parsedUrl.search}` }))
      const org = await getPersonalOrg(session.userId)
      const checkout = await cloudPhoneCheckoutUrl({
        org, userId: session.userId, email: session.user.email, returnUrl: new URL('/dashboard', getBaseUrl()).toString(), cloudPhoneId: query.phone,
      })
      if (!checkout) throw redirect('/cloud-phones')
      const { url, cloudPhoneId } = checkout
      trackEvent('cloud_phone_checkout_opened', { org_id: org.orgId, cloud_phone_id: cloudPhoneId, existing: Boolean(query.phone) }, { userId: session.userId })
      throw redirect(url)
    },
  })

  .route({
    method: 'GET',
    path: '/.well-known/agent-skills/index.json',
    detail: { hide: true },
    handler: async () =>
      Response.json({
        $schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
        skills: [
          {
            name: 'ghosthand',
            type: 'skill-md',
            description: SKILL_DESCRIPTION,
            url: './ghosthand/SKILL.md',
            digest: await getSkillDigest(),
          },
        ],
      }),
  })
  .route({
    method: 'GET',
    path: '/.well-known/agent-skills/ghosthand/SKILL.md',
    detail: { hide: true },
    handler: () => new Response(skillMd, { headers: { 'content-type': 'text/markdown; charset=utf-8' } }),
  })
  .use(holocronApp)

declare module 'spiceflow/react' {
  interface SpiceflowRegister {
    app: typeof app
    // Holocron pages that app components link to.
    knownPaths: '/download' | '/docs/quickstart' | '/docs/pricing' | '/docs/support'
  }
}

export { GhosthandHub } from './tunnel.ts'
export { GhosthandTask } from './task.ts'
export { PreviewRelay } from './preview.ts'

/** wrangler.jsonc triggers: this one in every environment, the daily one in production only. */
const FLEET_CRON = '* * * * *'
/** Under the minute between two cron runs: a list sync is about 20 source pages. */
const CATALOG_SYNC_TIMEOUT_MS = 50_000

export default {
  fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url)
    if (isPreviewPath(pathname)) return startSpan({ name: `${request.method} ${pathname}` }, () => routePreviewRequest(request))
    if (!isHubPath(pathname)) return app.handle(request)
    // Outside Spiceflow: the span records an escaping error for Strada.
    const route = pathname.startsWith('/macs/') ? '/macs/:mac/*' : pathname
    return startSpan({ name: `${request.method} ${route}` }, () => routeHubRequest(request))
  },
  // Every minute: the cloud fleet (hosts, starts, stops, crashes), unpaid phones and the app list.
  // Daily (production only): mirrors Stripe subscriptions again, then fixes drift between Pro
  // orgs and the daemon repo's read-only collaborators (which reads those subscriptions).
  async scheduled(controller) {
    if (controller.cron === FLEET_CRON) {
      await startSpan({ name: 'cron cloud fleet' }, async () => {
        const fleet = await runFleetCron()
        const deleted = await deleteAbandonedCloudPhones()
        if (fleet.hosts || deleted) console.log(`cloud fleet: ${fleet.online}/${fleet.hosts} hosts online, ${fleet.phones} phones pinned, ${deleted} unpaid phones deleted`)
      })
      await startSpan({ name: 'cron provisioning emails' }, async () => {
        const { sent, failed } = await sendProvisioningEmails()
        if (sent || failed) console.log(`provisioning emails: ${sent} sent, ${failed} failed`)
      })
      // The app list behind the phone Store: a no-op until the stored one is a day old.
      await startSpan({ name: 'cron catalog list' }, async () => {
        const synced = await syncCatalogList({ store: env.CATALOG, signal: AbortSignal.timeout(CATALOG_SYNC_TIMEOUT_MS) })
        if (synced instanceof Error) captureException(synced, { tags: { handler: 'cron.catalog' } })
        else if (synced) console.log(`app catalog: ${synced.apps.length} apps`)
      })
      return
    }
    await startSpan({ name: 'cron reconcileSubscriptions' }, async () => {
      const { synced, failed } = await reconcileSubscriptions()
      console.log(`subscriptions: ${synced} synced, ${failed} failed`)
    })
    await startSpan({ name: 'cron reconcileSourceAccess' }, async () => {
      const { granted, revoked } = await reconcileSourceAccess()
      console.log(`source access: ${granted} granted, ${revoked} revoked`)
    })
  },
} satisfies ExportedHandler<Env>
