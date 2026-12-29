// Schema of the ghosthand.dev Postgres database (PlanetScale, reached through Hyperdrive).
//
//   user ──< session, account, device_code          (better-auth: Google login, CLI device flow)
//   user ──< apikey                                  (tokens for scripts: HTTP API through the Mac tunnel)
//   user ──< oauth_consent, oauth_*_token >── oauth_client   (remote MCP OAuth; jwks signs tokens)
//   user ──< org_member >── org ──< stripe_customer  one per (org, Stripe account)
//                               ──< subscription     mirrored from Stripe webhooks (kind pro | cloud_phone | virtual_iphone)
//                               ──< cloud_phone      rented virtual iPhones, one subscription each, and their
//                                                    cloud_lease rows; they run on cloud_host Macs
//                               ──< org_device       the free iPhone, the paid Macs and the add-on Macs
//                               ──< task_run         one row per phone task prompt (Free monthly limit)
//                               ──  source_access    GitHub account with read access to the daemon repo
//   cloud_access                                     emails invited to rent cloud iPhones, or waiting to hear
//
// Identity (sessions, OAuth tokens) belongs to the user; plans, devices and the Macs'
// hub belong to the org. Every user gets a personal org at signup with org_id = user.id.
// Code must still resolve the org through org_member, never use a user id as an org id.
//
// Every Stripe row stores its Stripe account id, so a later move to another Stripe
// account keeps old subscriptions working next to new ones.

import { defineRelations, sql } from 'drizzle-orm'
import * as p from 'drizzle-orm/pg-core'
import { ulid } from 'ulid'

function timestamp(name: string) {
  return p.timestamp(name, { withTimezone: true, mode: 'date' })
}

function createdAt() {
  return timestamp('created_at').notNull().$defaultFn(() => new Date())
}

function updatedAt() {
  return timestamp('updated_at').notNull().$defaultFn(() => new Date())
}

// ── better-auth ─────────────────────────────────────────────────────

export const user = p.pgTable('user', {
  id: p.text('id').primaryKey().$defaultFn(() => ulid()),
  name: p.text('name').notNull(),
  email: p.text('email').notNull().unique(),
  emailVerified: p.boolean('email_verified').notNull().default(false),
  image: p.text('image'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const session = p.pgTable('session', {
  id: p.text('id').primaryKey().$defaultFn(() => ulid()),
  userId: p.text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  token: p.text('token').notNull().unique(),
  expiresAt: timestamp('expires_at').notNull(),
  ipAddress: p.text('ip_address'),
  userAgent: p.text('user_agent'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  p.index('session_user_id_idx').on(table.userId),
])

export const account = p.pgTable('account', {
  id: p.text('id').primaryKey().$defaultFn(() => ulid()),
  userId: p.text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  accountId: p.text('account_id').notNull(),
  providerId: p.text('provider_id').notNull(),
  accessToken: p.text('access_token'),
  refreshToken: p.text('refresh_token'),
  accessTokenExpiresAt: timestamp('access_token_expires_at'),
  refreshTokenExpiresAt: timestamp('refresh_token_expires_at'),
  scope: p.text('scope'),
  idToken: p.text('id_token'),
  password: p.text('password'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  p.index('account_user_id_idx').on(table.userId),
])

export const verification = p.pgTable('verification', {
  id: p.text('id').primaryKey().$defaultFn(() => ulid()),
  identifier: p.text('identifier').notNull(),
  value: p.text('value').notNull(),
  expiresAt: timestamp('expires_at').notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  p.index('verification_identifier_idx').on(table.identifier),
])

/** better-auth deviceAuthorization plugin: the daemon's login. */
export const deviceCode = p.pgTable('device_code', {
  id: p.text('id').primaryKey().$defaultFn(() => ulid()),
  deviceCode: p.text('device_code').notNull().unique(),
  userCode: p.text('user_code').notNull().unique(),
  userId: p.text('user_id').references(() => user.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at').notNull(),
  status: p.text('status', { enum: ['pending', 'approved', 'denied', 'expired'] }).notNull().default('pending'),
  lastPolledAt: timestamp('last_polled_at'),
  pollingInterval: p.integer('polling_interval'),
  clientId: p.text('client_id'),
  scope: p.text('scope'),
}, (table) => [
  p.index('device_code_user_id_idx').on(table.userId),
])

/** better-auth api-key plugin: tokens for scripts that call the HTTP API through the Mac tunnel. */
export const apikey = p.pgTable('apikey', {
  id: p.text('id').primaryKey().$defaultFn(() => ulid()),
  configId: p.text('config_id').notNull().default('default'),
  name: p.text('name'),
  /** First characters of the token, to recognise it in a list. */
  start: p.text('start'),
  /** The owner: a user id. */
  referenceId: p.text('reference_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  prefix: p.text('prefix'),
  /** SHA-256 of the token. */
  key: p.text('key').notNull(),
  refillInterval: p.integer('refill_interval'),
  refillAmount: p.integer('refill_amount'),
  lastRefillAt: timestamp('last_refill_at'),
  enabled: p.boolean('enabled').default(true),
  rateLimitEnabled: p.boolean('rate_limit_enabled').default(true),
  rateLimitTimeWindow: p.integer('rate_limit_time_window'),
  rateLimitMax: p.integer('rate_limit_max'),
  requestCount: p.integer('request_count').default(0),
  remaining: p.integer('remaining'),
  lastRequest: timestamp('last_request'),
  expiresAt: timestamp('expires_at'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  permissions: p.text('permissions'),
  metadata: p.text('metadata'),
}, (table) => [
  p.index('apikey_config_id_idx').on(table.configId),
  p.index('apikey_reference_id_idx').on(table.referenceId),
  p.index('apikey_key_idx').on(table.key),
])

// ── remote MCP OAuth (@better-auth/mcp + cimd) ─────────────────────
// Fields copy @better-auth/oauth-provider 1.7. onDelete too, except user_id and refresh_id
// cascade so deleting a user or refresh token cleans up. client_id stays NO ACTION: a CIMD
// client is one shared row (client_id is its metadata URL), CASCADE would drop every user's
// tokens. oauth_client.user_id stays NO ACTION, as on D1 (where a rebuild would cascade).
// string[] fields are text[], json fields jsonb: the adapter leaves both to drizzle.

/** Signing keys left from the former JWT token provider. */
export const jwks = p.pgTable('jwks', {
  id: p.text('id').primaryKey().$defaultFn(() => ulid()),
  publicKey: p.text('public_key').notNull(),
  privateKey: p.text('private_key').notNull(),
  createdAt: createdAt(),
  expiresAt: timestamp('expires_at'),
  alg: p.text('alg'),
  crv: p.text('crv'),
})

export const oauthClient = p.pgTable('oauth_client', {
  id: p.text('id').primaryKey().$defaultFn(() => ulid()),
  clientId: p.text('client_id').notNull().unique(),
  clientSecret: p.text('client_secret'),
  /** "cimd" when CIMD fetched it; NULL for admin or DCR clients. */
  clientDiscoveryId: p.text('client_discovery_id'),
  disabled: p.boolean('disabled').default(false),
  skipConsent: p.boolean('skip_consent'),
  enableEndSession: p.boolean('enable_end_session'),
  subjectType: p.text('subject_type'),
  scopes: p.text('scopes').array(),
  clientCredentialsScopes: p.text('client_credentials_scopes').array(),
  userId: p.text('user_id').references(() => user.id),
  createdAt: timestamp('created_at').$defaultFn(() => new Date()),
  updatedAt: timestamp('updated_at').$defaultFn(() => new Date()),
  name: p.text('name'),
  uri: p.text('uri'),
  icon: p.text('icon'),
  contacts: p.text('contacts').array(),
  tos: p.text('tos'),
  policy: p.text('policy'),
  softwareId: p.text('software_id'),
  softwareVersion: p.text('software_version'),
  softwareStatement: p.text('software_statement'),
  redirectUris: p.text('redirect_uris').array().notNull(),
  postLogoutRedirectUris: p.text('post_logout_redirect_uris').array(),
  backchannelLogoutUri: p.text('backchannel_logout_uri'),
  backchannelLogoutSessionRequired: p.boolean('backchannel_logout_session_required'),
  tokenEndpointAuthMethod: p.text('token_endpoint_auth_method'),
  applicationType: p.text('application_type'),
  jwks: p.text('jwks'),
  jwksUri: p.text('jwks_uri'),
  grantTypes: p.text('grant_types').array(),
  responseTypes: p.text('response_types').array(),
  requirePKCE: p.boolean('require_pkce'),
  dpopBoundAccessTokens: p.boolean('dpop_bound_access_tokens').default(false),
  referenceId: p.text('reference_id'),
  metadata: p.jsonb('metadata'),
}, (table) => [
  p.index('oauth_client_user_id_idx').on(table.userId),
])

/** The MCP URL as a token audience (RFC 8707 resource). */
export const oauthResource = p.pgTable('oauth_resource', {
  id: p.text('id').primaryKey().$defaultFn(() => ulid()),
  identifier: p.text('identifier').notNull().unique(),
  name: p.text('name').notNull(),
  accessTokenTtl: p.integer('access_token_ttl'),
  refreshTokenTtl: p.integer('refresh_token_ttl'),
  signingAlgorithm: p.text('signing_algorithm'),
  signingKeyId: p.text('signing_key_id'),
  allowedScopes: p.text('allowed_scopes').array(),
  customClaims: p.jsonb('custom_claims'),
  dpopBoundAccessTokensRequired: p.boolean('dpop_bound_access_tokens_required').default(false),
  disabled: p.boolean('disabled').default(false),
  createdAt: timestamp('created_at').$defaultFn(() => new Date()),
  updatedAt: timestamp('updated_at').$defaultFn(() => new Date()),
  policyVersion: p.integer('policy_version').default(1),
  metadata: p.jsonb('metadata'),
})

export const oauthClientResource = p.pgTable('oauth_client_resource', {
  id: p.text('id').primaryKey().$defaultFn(() => ulid()),
  clientId: p.text('client_id').notNull().references(() => oauthClient.clientId, { onDelete: 'cascade' }),
  resourceId: p.text('resource_id').notNull().references(() => oauthResource.identifier, { onDelete: 'cascade' }),
  metadata: p.jsonb('metadata'),
  createdAt: timestamp('created_at').$defaultFn(() => new Date()),
}, (table) => [
  p.index('oauth_client_resource_client_id_idx').on(table.clientId),
  p.index('oauth_client_resource_resource_id_idx').on(table.resourceId),
  p.uniqueIndex('oauth_client_resource_client_id_resource_id_unique').on(table.clientId, table.resourceId),
])

export const oauthRefreshToken = p.pgTable('oauth_refresh_token', {
  id: p.text('id').primaryKey().$defaultFn(() => ulid()),
  token: p.text('token').notNull().unique(),
  clientId: p.text('client_id').notNull().references(() => oauthClient.clientId),
  sessionId: p.text('session_id').references(() => session.id, { onDelete: 'set null' }),
  userId: p.text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  referenceId: p.text('reference_id'),
  authorizationCodeId: p.text('authorization_code_id'),
  resources: p.text('resources').array(),
  requestedUserInfoClaims: p.text('requested_user_info_claims').array(),
  expiresAt: timestamp('expires_at'),
  createdAt: timestamp('created_at').$defaultFn(() => new Date()),
  revoked: timestamp('revoked'),
  rotatedAt: timestamp('rotated_at'),
  rotationReplayResponse: p.text('rotation_replay_response'),
  rotationReplayExpiresAt: timestamp('rotation_replay_expires_at'),
  authTime: timestamp('auth_time'),
  confirmation: p.jsonb('confirmation'),
  scopes: p.text('scopes').array().notNull(),
}, (table) => [
  p.index('oauth_refresh_token_client_id_idx').on(table.clientId),
  p.index('oauth_refresh_token_session_id_idx').on(table.sessionId),
  p.index('oauth_refresh_token_user_id_idx').on(table.userId),
  p.index('oauth_refresh_token_authorization_code_id_idx').on(table.authorizationCodeId),
])

/** Revocable MCP access tokens, checked against current grants and sessions. */
export const oauthAccessToken = p.pgTable('oauth_access_token', {
  id: p.text('id').primaryKey().$defaultFn(() => ulid()),
  token: p.text('token').unique(),
  clientId: p.text('client_id').notNull().references(() => oauthClient.clientId),
  sessionId: p.text('session_id').references(() => session.id, { onDelete: 'set null' }),
  userId: p.text('user_id').references(() => user.id, { onDelete: 'cascade' }),
  referenceId: p.text('reference_id'),
  authorizationCodeId: p.text('authorization_code_id'),
  resources: p.text('resources').array(),
  requestedUserInfoClaims: p.text('requested_user_info_claims').array(),
  refreshId: p.text('refresh_id').references(() => oauthRefreshToken.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at'),
  createdAt: timestamp('created_at').$defaultFn(() => new Date()),
  revoked: timestamp('revoked'),
  confirmation: p.jsonb('confirmation'),
  scopes: p.text('scopes').array().notNull(),
}, (table) => [
  p.index('oauth_access_token_client_id_idx').on(table.clientId),
  p.index('oauth_access_token_session_id_idx').on(table.sessionId),
  p.index('oauth_access_token_user_id_idx').on(table.userId),
  p.index('oauth_access_token_authorization_code_id_idx').on(table.authorizationCodeId),
  p.index('oauth_access_token_refresh_id_idx').on(table.refreshId),
])

export const oauthConsent = p.pgTable('oauth_consent', {
  id: p.text('id').primaryKey().$defaultFn(() => ulid()),
  clientId: p.text('client_id').notNull().references(() => oauthClient.clientId),
  userId: p.text('user_id').references(() => user.id, { onDelete: 'cascade' }),
  referenceId: p.text('reference_id'),
  resources: p.text('resources').array(),
  requestedUserInfoClaims: p.text('requested_user_info_claims').array(),
  scopes: p.text('scopes').array().notNull(),
  createdAt: timestamp('created_at').$defaultFn(() => new Date()),
  updatedAt: timestamp('updated_at').$defaultFn(() => new Date()),
}, (table) => [
  p.index('oauth_consent_client_id_idx').on(table.clientId),
  p.index('oauth_consent_user_id_idx').on(table.userId),
])

/** Single-use private_key_jwt assertion ids (replay guard). */
export const oauthClientAssertion = p.pgTable('oauth_client_assertion', {
  id: p.text('id').primaryKey(),
  expiresAt: timestamp('expires_at').notNull(),
})

// ── orgs ────────────────────────────────────────────────────────────

export const orgKind = p.pgEnum('org_kind', ['personal', 'team'])

/** Owns the plan, the bound devices and the hub of Macs. Personal: org_id = user.id. */
export const org = p.pgTable('org', {
  orgId: p.text('org_id').primaryKey().$defaultFn(() => ulid()),
  name: p.text('name').notNull(),
  kind: orgKind('kind').notNull().default('personal'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
})

export const orgMemberRole = p.pgEnum('org_member_role', ['admin', 'member'])

export const orgMember = p.pgTable('org_member', {
  orgMemberId: p.text('org_member_id').primaryKey().$defaultFn(() => ulid()),
  orgId: p.text('org_id').notNull().references(() => org.orgId, { onDelete: 'cascade' }),
  userId: p.text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  role: orgMemberRole('role').notNull().default('member'),
  createdAt: createdAt(),
}, (table) => [
  p.index('org_member_org_id_idx').on(table.orgId),
  p.index('org_member_user_id_idx').on(table.userId),
  p.uniqueIndex('org_member_org_id_user_id_unique').on(table.orgId, table.userId),
])

// ── Stripe ──────────────────────────────────────────────────────────

/** One Stripe customer per (org, Stripe account). The only place customer ids live. */
export const stripeCustomer = p.pgTable('stripe_customer', {
  stripeCustomerId: p.text('stripe_customer_id').primaryKey(),
  orgId: p.text('org_id').notNull().references(() => org.orgId, { onDelete: 'cascade' }),
  stripeAccountId: p.text('stripe_account_id').notNull(),
  createdAt: createdAt(),
}, (table) => [
  p.uniqueIndex('stripe_customer_org_account_unique').on(table.orgId, table.stripeAccountId),
])

/** pro: the plan; cloud_phone: one rented cloud phone; virtual_iphone: the virtual iPhone add-on, per Mac. */
export const subscriptionKind = p.pgEnum('subscription_kind', ['pro', 'cloud_phone', 'virtual_iphone'])

/** Mirror of a Stripe subscription, upserted by the webhook. */
export const subscription = p.pgTable('subscription', {
  subscriptionId: p.text('subscription_id').primaryKey(),
  orgId: p.text('org_id').notNull().references(() => org.orgId, { onDelete: 'cascade' }),
  stripeAccountId: p.text('stripe_account_id').notNull(),
  stripeCustomerId: p.text('stripe_customer_id').notNull(),
  priceId: p.text('price_id').notNull(),
  productId: p.text('product_id').notNull(),
  /** Stripe status: active, past_due, canceled, incomplete, unpaid, ... */
  status: p.text('status').notNull(),
  currentPeriodEnd: timestamp('current_period_end'),
  cancelAtPeriodEnd: p.boolean('cancel_at_period_end').notNull().default(false),
  /** The Stripe quantity: Pro and the virtual iPhone add-on are priced per Mac. */
  paidMacs: p.integer('paid_macs').notNull().default(1),
  /** From the product metadata: only `pro` counts for the plan; `cloud_phone` pays one cloud phone. */
  kind: subscriptionKind('kind').notNull().default('pro'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  p.index('subscription_org_id_idx').on(table.orgId),
])

// ── cloud phones ────────────────────────────────────────────────────
//
// What was bought and where it runs, one row each (website/src/cloud/fleet.ts):
//
//   cloud_host ──< cloud_phone ──< cloud_lease
//   a Mac of ours   a rented iPhone  `cloud:<n>`, ends by release or idle timeout
//
// Facts that follow from others are derived, never stored: access is the linked
// subscription's status, a host is online while last_seen_at is recent, a lease is live
// until last_used_at + idle_timeout_s, a phone is idle since its last lease ended.
// A phone lives on one host forever: that host's disk holds the only copy of its VM.

export const cloudHostStatus = p.pgEnum('cloud_host_status', ['active', 'draining'])
export const cloudProxyProvider = p.pgEnum('cloud_proxy_provider', ['mullvad'])
export const cloudPhoneState = p.pgEnum('cloud_phone_state', ['stopped', 'starting', 'running', 'stopping'])

/** A Mac that runs cloud iPhones, added by scripts/cloud-host.ts. */
export const cloudHost = p.pgTable('cloud_host', {
  slug: p.text('slug').primaryKey(),
  /** The ENVIRONMENT of the Worker whose HOSTS binding reaches it: preview and production share this database. */
  environment: p.text('environment').notNull(),
  /** `10.77.0.1:7400`: the private IP its Cloudflare Tunnel routes. */
  address: p.text('address').notNull(),
  /** Most phones running at once. */
  slots: p.integer('slots').notNull(),
  /** draining: no new phones are pinned to it; its own phones still start. */
  status: cloudHostStatus('status').notNull().default('active'),
  /** Its last answer to GET /v1/status. */
  lastSeenAt: timestamp('last_seen_at'),
  createdAt: createdAt(),
}, (t) => [p.unique('cloud_host_environment_key').on(t.slug, t.environment)])

export const cloudProxyAccount = p.pgTable('cloud_proxy_account', {
  id: p.text('id').primaryKey(),
  environment: p.text('environment').notNull(),
  provider: cloudProxyProvider('provider').notNull().default('mullvad'),
  label: p.text('label').notNull(),
  /** Login credential. Never include it in a view, log or index. */
  providerAccountId: p.text('provider_account_id').notNull(),
}, (t) => [
  p.unique('cloud_proxy_account_environment_key').on(t.id, t.environment),
  p.unique('cloud_proxy_account_label_key').on(t.environment, t.provider, t.label),
])

export const cloudExit = p.pgTable('cloud_exit', {
  id: p.text('id').primaryKey(),
  environment: p.text('environment').notNull(),
  hostSlug: p.text('host_slug').notNull(),
  accountId: p.text('account_id').notNull(),
  server: p.text('server').notNull(),
  unit: p.integer('unit').notNull(),
  isDefault: p.boolean('is_default').notNull().default(false),
}, (t) => [
  p.foreignKey({ name: 'cloud_exit_host_fk', columns: [t.hostSlug, t.environment], foreignColumns: [cloudHost.slug, cloudHost.environment] }).onDelete('restrict'),
  p.foreignKey({ name: 'cloud_exit_account_fk', columns: [t.accountId, t.environment], foreignColumns: [cloudProxyAccount.id, cloudProxyAccount.environment] }).onDelete('restrict'),
  p.unique('cloud_exit_host_key').on(t.hostSlug, t.id),
  p.unique('cloud_exit_unit_key').on(t.hostSlug, t.unit),
  p.uniqueIndex('cloud_exit_default_idx').on(t.hostSlug).where(sql`${t.isDefault}`),
  p.index('cloud_exit_account_idx').on(t.accountId),
])

/**
 * A rented virtual iPhone ($59/month). Pending until its first subscription; access is that
 * subscription's status. Its VM is never deleted: renewing a canceled phone runs a new
 * Checkout with the same id, and its new subscription takes over the row.
 */
export const cloudPhone = p.pgTable('cloud_phone', {
  /** "cph_" + ulid; also the VM folder name on a host. */
  cloudPhoneId: p.text('cloud_phone_id').primaryKey().$defaultFn(() => `cph_${ulid()}`),
  orgId: p.text('org_id').notNull().references(() => org.orgId, { onDelete: 'cascade' }),
  name: p.text('name').notNull(),
  /** Phone-local identity, not an app identity. NULL revokes it; ownership changes clear it. */
  phoneCredentialId: p.uuid('phone_credential_id').defaultRandom(),
  /** The subscription paying for it now, set by the webhook. Null: not paid yet. */
  subscriptionId: p.text('subscription_id').unique().references(() => subscription.subscriptionId, { onDelete: 'set null' }),
  /** Key of the template the phone was cloned from (website/src/cloud/core.ts TEMPLATES). */
  template: p.text('template').notNull(),
  state: cloudPhoneState('state').notNull().default('stopped'),
  /** The host whose disk holds its VM. Null until its first placement, then never changed:
   *  phones never move. A host with phones cannot be deleted. */
  hostSlug: p.text('host_slug').references(() => cloudHost.slug, { onDelete: 'restrict' }),
  /** Null inherits the host default on the next boot. */
  exitId: p.text('exit_id'),
  /** When its host first reported the VM running. Null: a start may clone the template
   *  (`create`). Set: the VM must already be on its host, so a host that lost it is an error
   *  instead of a fresh phone handed to the user. host_slug alone cannot tell: it is set before
   *  the first start, which may fail before the clone. Also marks unpaid rows safe to delete. */
  firstRunAt: timestamp('first_run_at'),
  /** ENVIRONMENT of the Worker that sells and fulfills this phone, set when its row is made. Null: a legacy phone. */
  environment: p.text('environment'),
  /** The signed-in user who opened the new-order Checkout. */
  buyerUserId: p.text('buyer_user_id').references(() => user.id, { onDelete: 'set null' }),
  /** Stripe's paid time of the first paid invoice. Set once by the webhook; null with environment set: not paid yet. */
  paidAt: timestamp('paid_at'),
  /** A paid order waited for a free host slot. */
  queuedAt: timestamp('queued_at'),
  /** The paid order was set up and handed to the customer. */
  readyAt: timestamp('ready_at'),
  /** Set after Cloudflare accepts each email, while the order row is locked. */
  customerQueuedEmailAt: timestamp('customer_queued_email_at'),
  operatorEmailAt: timestamp('operator_email_at'),
  readyEmailAt: timestamp('ready_email_at'),
  stateChangedAt: timestamp('state_changed_at').notNull().defaultNow(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  p.index('cloud_phone_org_id_idx').on(table.orgId),
  p.index('cloud_phone_host_slug_idx').on(table.hostSlug),
  p.index('cloud_phone_exit_idx').on(table.exitId),
  p.check('cloud_phone_exit_pinned', sql`${table.exitId} is null or ${table.hostSlug} is not null`),
  p.foreignKey({ name: 'cloud_phone_exit_fk', columns: [table.hostSlug, table.exitId], foreignColumns: [cloudExit.hostSlug, cloudExit.id] }).onDelete('restrict'),
  // One unpaid phone per org and environment: concurrent Rent clicks reuse it, and preview and
  // production never share one (each sells and fulfills its own orders).
  p.uniqueIndex('cloud_phone_org_unpaid_unique').on(table.orgId, table.environment).where(sql`${table.subscriptionId} is null`),
])

/** A lease `cloud:<n>`. Live while ended_at is null and last_used_at + idle_timeout_s is ahead. */
export const cloudLease = p.pgTable('cloud_lease', {
  /** The `<n>` of `cloud:<n>`. */
  cloudLeaseId: p.integer('cloud_lease_id').primaryKey().generatedAlwaysAsIdentity(),
  cloudPhoneId: p.text('cloud_phone_id').notNull().references(() => cloudPhone.cloudPhoneId, { onDelete: 'cascade' }),
  label: p.text('label'),
  reason: p.text('reason').notNull(),
  idleTimeoutS: p.integer('idle_timeout_s').notNull(),
  lastUsedAt: timestamp('last_used_at').notNull().defaultNow(),
  lastCommand: p.text('last_command'),
  /** Release, a forced takeover, or the VM stopped under it. */
  endedAt: timestamp('ended_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (table) => [
  p.index('cloud_lease_cloud_phone_id_idx').on(table.cloudPhoneId),
])

/**
 * Who may rent a cloud iPhone while CLOUD_PHONE_SALES is `invite`, and who is on the waitlist:
 * one row per email, so inviting a person who waits is one update. Read by
 * canRentCloudPhone (website/src/cloud/access.ts), managed on /admin/invites.
 */
export const cloudAccess = p.pgTable('cloud_access', {
  /** Lower case. An email, not a user: people are invited before they sign up. */
  email: p.text('email').primaryKey(),
  /** Joined the waitlist. Null: invited without joining it. */
  requestedAt: timestamp('requested_at'),
  /** Null: not invited. */
  invitedAt: timestamp('invited_at'),
}, (table) => [
  p.check('cloud_access_email_lower', sql`${table.email} = lower(${table.email})`),
])

// ── plan limits ─────────────────────────────────────────────────────

export const orgDeviceKind = p.pgEnum('org_device_kind', ['phone', 'mac', 'virtual_mac'])

/**
 * A device bound to the org's plan by `lease-check`: the free iPhone (kind phone), the
 * paid Macs (kind mac) and the Macs in the virtual iPhone add-on (kind virtual_mac). Ids
 * are SHA-256 hashes made on the Mac; raw UDIDs never arrive. Virtual iPhones bind only
 * their Mac, never a phone row. `slot` is unique per kind, so two Macs racing for the last
 * slot cannot both insert; a Mac is paid while its slot is below its subscriptions' quantity.
 */
export const orgDevice = p.pgTable('org_device', {
  orgDeviceId: p.text('org_device_id').primaryKey().$defaultFn(() => ulid()),
  orgId: p.text('org_id').notNull().references(() => org.orgId, { onDelete: 'cascade' }),
  kind: orgDeviceKind('kind').notNull(),
  deviceHash: p.text('device_hash').notNull(),
  /** iPhone or Mac name, only for the dashboard. */
  name: p.text('name').notNull(),
  slot: p.integer('slot').notNull(),
  boundAt: timestamp('bound_at').notNull().$defaultFn(() => new Date()),
}, (table) => [
  p.index('org_device_org_id_idx').on(table.orgId),
  p.uniqueIndex('org_device_org_kind_hash_unique').on(table.orgId, table.kind, table.deviceHash),
  p.uniqueIndex('org_device_org_kind_slot_unique').on(table.orgId, table.kind, table.slot),
])

/** One row per phone task prompt (POST /api/cli/tasks): Free counts them per UTC month. */
export const taskRun = p.pgTable('task_run', {
  taskRunId: p.text('task_run_id').primaryKey().$defaultFn(() => ulid()),
  orgId: p.text('org_id').notNull().references(() => org.orgId, { onDelete: 'cascade' }),
  /** Chosen by the client; follow-up prompts to the same task repeat it. */
  taskId: p.text('task_id').notNull(),
  userId: p.text('user_id').references(() => user.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, (table) => [
  p.index('task_run_org_id_created_at_idx').on(table.orgId, table.createdAt),
])

/** The GitHub account an org asked read access for. GitHub holds the actual access. */
export const sourceAccess = p.pgTable('source_access', {
  orgId: p.text('org_id').primaryKey().references(() => org.orgId, { onDelete: 'cascade' }),
  /** Stable across GitHub renames; the cron matches collaborators by it. */
  githubUserId: p.bigint('github_user_id', { mode: 'number' }).notNull(),
  githubLogin: p.text('github_login').notNull(),
  requestedAt: timestamp('requested_at').notNull().$defaultFn(() => new Date()),
})

export const relations = defineRelations(
  {
    user, session, account, verification, deviceCode, apikey,
    jwks, oauthClient, oauthResource, oauthClientResource, oauthRefreshToken, oauthAccessToken, oauthConsent, oauthClientAssertion,
    org, orgMember, stripeCustomer, subscription, cloudHost, cloudProxyAccount, cloudExit, cloudPhone, cloudLease, cloudAccess, orgDevice, taskRun, sourceAccess,
  },
  (r) => ({
    user: {
      sessions: r.many.session(),
      accounts: r.many.account(),
      deviceCodes: r.many.deviceCode(),
      apikeys: r.many.apikey(),
      oauthClients: r.many.oauthClient(),
      oauthRefreshTokens: r.many.oauthRefreshToken(),
      oauthAccessTokens: r.many.oauthAccessToken(),
      oauthConsents: r.many.oauthConsent(),
      memberships: r.many.orgMember(),
    },
    session: {
      user: r.one.user({ from: r.session.userId, to: r.user.id }),
      oauthRefreshTokens: r.many.oauthRefreshToken(),
      oauthAccessTokens: r.many.oauthAccessToken(),
    },
    account: {
      user: r.one.user({ from: r.account.userId, to: r.user.id }),
    },
    deviceCode: {
      user: r.one.user({ from: r.deviceCode.userId, to: r.user.id }),
    },
    apikey: {
      user: r.one.user({ from: r.apikey.referenceId, to: r.user.id }),
    },
    oauthClient: {
      user: r.one.user({ from: r.oauthClient.userId, to: r.user.id }),
      resources: r.many.oauthResource({
        from: r.oauthClient.clientId.through(r.oauthClientResource.clientId),
        to: r.oauthResource.identifier.through(r.oauthClientResource.resourceId),
      }),
      refreshTokens: r.many.oauthRefreshToken(),
      accessTokens: r.many.oauthAccessToken(),
      consents: r.many.oauthConsent(),
    },
    oauthResource: {
      clients: r.many.oauthClient({
        from: r.oauthResource.identifier.through(r.oauthClientResource.resourceId),
        to: r.oauthClient.clientId.through(r.oauthClientResource.clientId),
      }),
    },
    oauthClientResource: {
      client: r.one.oauthClient({ from: r.oauthClientResource.clientId, to: r.oauthClient.clientId }),
      resource: r.one.oauthResource({ from: r.oauthClientResource.resourceId, to: r.oauthResource.identifier }),
    },
    oauthRefreshToken: {
      client: r.one.oauthClient({ from: r.oauthRefreshToken.clientId, to: r.oauthClient.clientId }),
      user: r.one.user({ from: r.oauthRefreshToken.userId, to: r.user.id }),
      session: r.one.session({ from: r.oauthRefreshToken.sessionId, to: r.session.id }),
      accessTokens: r.many.oauthAccessToken(),
    },
    oauthAccessToken: {
      client: r.one.oauthClient({ from: r.oauthAccessToken.clientId, to: r.oauthClient.clientId }),
      user: r.one.user({ from: r.oauthAccessToken.userId, to: r.user.id }),
      session: r.one.session({ from: r.oauthAccessToken.sessionId, to: r.session.id }),
      refreshToken: r.one.oauthRefreshToken({ from: r.oauthAccessToken.refreshId, to: r.oauthRefreshToken.id }),
    },
    oauthConsent: {
      client: r.one.oauthClient({ from: r.oauthConsent.clientId, to: r.oauthClient.clientId }),
      user: r.one.user({ from: r.oauthConsent.userId, to: r.user.id }),
    },
    org: {
      members: r.many.orgMember(),
      stripeCustomers: r.many.stripeCustomer(),
      subscriptions: r.many.subscription(),
      cloudPhones: r.many.cloudPhone(),
      devices: r.many.orgDevice(),
      taskRuns: r.many.taskRun(),
      sourceAccess: r.one.sourceAccess(),
    },
    orgMember: {
      org: r.one.org({ from: r.orgMember.orgId, to: r.org.orgId }),
      user: r.one.user({ from: r.orgMember.userId, to: r.user.id }),
    },
    stripeCustomer: {
      org: r.one.org({ from: r.stripeCustomer.orgId, to: r.org.orgId }),
    },
    subscription: {
      org: r.one.org({ from: r.subscription.orgId, to: r.org.orgId }),
      cloudPhone: r.one.cloudPhone(),
    },
    cloudHost: {
      phones: r.many.cloudPhone(),
      exits: r.many.cloudExit(),
    },
    cloudProxyAccount: {
      exits: r.many.cloudExit(),
    },
    cloudExit: {
      host: r.one.cloudHost({ from: r.cloudExit.hostSlug, to: r.cloudHost.slug }),
      account: r.one.cloudProxyAccount({ from: r.cloudExit.accountId, to: r.cloudProxyAccount.id }),
      phones: r.many.cloudPhone(),
    },
    cloudPhone: {
      org: r.one.org({ from: r.cloudPhone.orgId, to: r.org.orgId }),
      subscription: r.one.subscription({ from: r.cloudPhone.subscriptionId, to: r.subscription.subscriptionId }),
      host: r.one.cloudHost({ from: r.cloudPhone.hostSlug, to: r.cloudHost.slug }),
      exit: r.one.cloudExit({ from: r.cloudPhone.exitId, to: r.cloudExit.id }),
      leases: r.many.cloudLease(),
    },
    cloudLease: {
      phone: r.one.cloudPhone({ from: r.cloudLease.cloudPhoneId, to: r.cloudPhone.cloudPhoneId }),
    },
    orgDevice: {
      org: r.one.org({ from: r.orgDevice.orgId, to: r.org.orgId }),
    },
    taskRun: {
      org: r.one.org({ from: r.taskRun.orgId, to: r.org.orgId }),
    },
    sourceAccess: {
      org: r.one.org({ from: r.sourceAccess.orgId, to: r.org.orgId }),
    },
  }),
)
