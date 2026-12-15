// The admin fleet view from rows and host answers, and the problems it reports.
import { expect, test } from 'vitest'
import { buildFleetView, fleetProblems, type FleetLeaseRow, type FleetPhoneRow, type FleetRows, type HostProbe } from './admin-view.ts'
import type { HostStatus } from '@ghosthand/cloud'
import type { HostPhone } from './scheduler.ts'

const MIN = 60_000
const NOW = 1_000 * MIN
const GIB = 1024 ** 3

const phone = (id: string, fields: Partial<FleetPhoneRow>): FleetPhoneRow => ({
  phoneId: id, name: `Phone ${id}`, orgId: `org_${id}`, state: 'stopped', hostSlug: null, ran: true,
  stateChangedAt: NOW - 60 * MIN, createdAt: NOW - 600 * MIN, subscriptionId: `sub_${id}`, subscriptionStatus: 'active', idleSince: null, ...fields,
})

const lease = (n: number, phoneId: string, fields: Partial<FleetLeaseRow>): FleetLeaseRow => ({
  n, phoneId, label: null, reason: `task ${n}`, idleTimeoutS: 600, lastCommand: 'tap', createdAt: NOW - 30 * MIN, lastUsedAt: NOW - MIN, endedAt: null, ...fields,
})

const answer = (slug: string, fields: Partial<HostStatus>, phones: HostPhone[]): HostProbe => ({
  slug, ms: 50, error: null,
  status: {
    host: slug, slots: 2, freeDiskBytes: 600e9, bundleVersion: '2.18.0', templates: ['13e3716a2e12'], phones,
    machine: { memoryBytes: 24 * GIB, usedBytes: 19 * GIB, compressedBytes: GIB, swapUsedBytes: 0, pressure: 'normal', load1: 3.1, cores: 10, uptimeS: 86_400 },
    ...fields,
  },
})

const rows: FleetRows = {
  environment: 'production',
  hosts: [
    { slug: 'mini-3', address: '10.77.0.3:7400', slots: 6, status: 'active', lastSeenAt: NOW - 14 * MIN },
    { slug: 'mint', address: '10.77.0.1:7400', slots: 2, status: 'active', lastSeenAt: NOW - MIN },
    { slug: 'studio', address: '10.77.0.2:7400', slots: 1, status: 'active', lastSeenAt: NOW - MIN },
  ],
  phones: [
    phone('A', { state: 'running', hostSlug: 'mint' }),
    phone('B', { state: 'starting', hostSlug: 'mint', stateChangedAt: NOW - 20 * MIN }),
    phone('C', { state: 'running', hostSlug: 'studio', idleSince: NOW - 15 * MIN }),
    phone('D', { hostSlug: 'mini-3' }),
    phone('E', { hostSlug: 'mint', stateChangedAt: NOW - 40 * MIN }),
    phone('F', { subscriptionStatus: 'canceled', ran: false }),
    // Ran on studio, which no longer reports it: its disk was lost.
    phone('G', { hostSlug: 'studio' }),
    // Checkout opened, not paid (or its webhook did not arrive): listed, never on a host.
    phone('P', { orgId: 'org_A', ran: false, createdAt: NOW - 7 * MIN, subscriptionId: null, subscriptionStatus: null }),
  ],
  liveLeases: [lease(7, 'A', {})],
  recentLeases: [
    lease(7, 'A', {}),
    lease(6, 'C', { createdAt: NOW - 40 * MIN, lastUsedAt: NOW - 25 * MIN }),
    lease(5, 'A', { createdAt: NOW - 50 * MIN, endedAt: NOW - 31 * MIN }),
    // Expired, then ended late by a crash: the expiry is its end.
    lease(4, 'E', { createdAt: NOW - 120 * MIN, lastUsedAt: NOW - 100 * MIN, endedAt: NOW - 45 * MIN }),
  ],
  orgs: ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((id) => ({ orgId: `org_${id}`, emails: [`${id.toLowerCase()}@example.com`] })),
}

const probes: HostProbe[] = [
  { slug: 'mini-3', ms: 3_000, status: null, error: 'ProxyError: destination_unavailable' },
  answer('mint', {
    freeDiskBytes: 12e9,
    machine: { memoryBytes: 24 * GIB, usedBytes: 23 * GIB, compressedBytes: 4 * GIB, swapUsedBytes: 2.4 * GIB, pressure: 'warning', load1: 9.8, cores: 10, uptimeS: 172_800 },
  }, [
    { id: 'A', state: 'running', footprintBytes: 2.2 * GIB },
    { id: 'B', state: 'starting' },
    { id: 'E', state: 'stopped' },
  ]),
  answer('studio', { bundleVersion: '2.17.1', slots: 1 }, [{ id: 'C', state: 'running', footprintBytes: 2.1 * GIB }]),
]

test('every problem of a fleet in trouble, critical first', () => {
  const view = buildFleetView({ rows, probes, now: NOW })
  expect('\n' + fleetProblems(view, NOW).map((p) => `${p.severity} ${p.code}${p.host ? ` [${p.host}]` : ''}: ${p.detail}`).join('\n')).toMatchInlineSnapshot(`
    "
    critical host-offline [mini-3]: mini-3 did not answer now (ProxyError: destination_unavailable) and was last seen by the cron 14m ago. Its disk holds the only copy of 1 phone: they cannot start until it is back.
    critical host-low-disk [mint]: mint has 12 GB of free disk.
    critical phone-lost [studio]: studio no longer reports G (g@example.com), which ran there. Restore the host's disk from its machine backup; until then its user is told the phone is lost.
    warning host-memory-pressure [mint]: mint is at memory pressure warning with 2.4 GiB swap. Its 2 slots are not sized by RAM: drain it or stop idle phones (decision cloud-host-slots).
    warning bundle-versions-differ: Hosts run different bundle versions: mint 2.18.0, studio 2.17.1.
    warning phone-stuck [mint]: B has been starting on mint for 20m (host says starting).
    warning fleet-full: Every usable host is full (mint 2/2, studio 1/1): a stopped phone starts only after an idle one passes its 10m grace."
  `)
})

test('a healthy fleet has no problems; one with no usable host has one', () => {
  const healthy: FleetRows = { ...rows, hosts: [{ slug: 'mint', address: '10.77.0.1:7400', slots: 2, status: 'active', lastSeenAt: NOW - MIN }], phones: [phone('A', { state: 'running', hostSlug: 'mint' })] }
  const answered = [answer('mint', {}, [{ id: 'A', state: 'running' }])]
  expect(fleetProblems(buildFleetView({ rows: healthy, probes: answered, now: NOW }), NOW)).toEqual([])
  // It answers now, but the cron has not polled it: the cron is not running.
  const unpolled: FleetRows = { ...healthy, hosts: [{ ...healthy.hosts[0]!, lastSeenAt: NOW - 120 * MIN }] }
  expect(fleetProblems(buildFleetView({ rows: unpolled, probes: answered, now: NOW }), NOW).map((p) => p.detail)).toMatchInlineSnapshot(`
    [
      "mint answered now but was last seen by the cron 2h ago. Its disk holds the only copy of 1 phone: they cannot start until it is back. Is the cron running? Locally: curl "localhost:8047/cdn-cgi/handler/scheduled?cron=*+*+*+*+*".",
      "No host can start a phone in production: every host is offline or draining.",
    ]
  `)
  const drained: FleetRows = { ...healthy, hosts: [{ ...healthy.hosts[0]!, status: 'draining' }] }
  expect(fleetProblems(buildFleetView({ rows: drained, probes: answered, now: NOW }), NOW)).toMatchInlineSnapshot(`
    [
      {
        "code": "no-usable-host",
        "detail": "No host can start a phone in production: every host is offline or draining.",
        "severity": "critical",
      },
    ]
  `)
})

test('slot cells, contention, lease events, customers and the phones table', () => {
  const view = buildFleetView({ rows, probes, now: NOW })
  const ids = (phones: { phoneId: string }[]) => phones.map((p) => p.phoneId).join(' ')
  expect({
    totals: view.totals,
    hosts: view.hosts.map((h) => `${h.slug}: placed ${ids(h.placed)}, stopped ${ids(h.stopped)}, lost ${ids(h.lost)}, free ${h.free}, footprint ${h.footprintBytes === null ? '–' : (h.footprintBytes / GIB).toFixed(1)}`),
    contention: { full: view.contention.full, transitions: ids(view.contention.transitions), idle: view.contention.idle.map((p) => `${p.phoneId} stoppable at -${(NOW - p.evictableAt!) / MIN}m`) },
    leases: view.leases.map((e) => `-${(NOW - e.at) / MIN}m ${e.kind} cloud:${e.n}${e.heldMs === null ? '' : ` after ${e.heldMs / MIN}m`}`),
    customers: view.customers.map((c) => `${c.emails[0]} ${c.phones}/${c.running}/${c.leased} color ${c.color}`),
    phones: view.phones.map((p) => `${p.phoneId} ${p.state} ${p.host ?? '-'} ${p.subscriptionStatus ?? 'unpaid'}${p.lease ? ` cloud:${p.lease.n}` : ''}`),
    cron: `-${(NOW - view.cron.lastPollAt!) / MIN}m`,
  }).toMatchInlineSnapshot(`
    {
      "contention": {
        "full": [
          "mint",
          "studio",
        ],
        "idle": [
          "C stoppable at -5m",
        ],
        "transitions": "B",
      },
      "cron": "-1m",
      "customers": [
        "a@example.com 1/1/1 color 1",
        "b@example.com 1/0/0 color 0",
        "c@example.com 1/1/0 color 3",
        "d@example.com 1/0/0 color 2",
        "e@example.com 1/0/0 color 5",
        "f@example.com 1/0/0 color 4",
        "g@example.com 1/0/0 color 7",
      ],
      "hosts": [
        "mini-3: placed , stopped D, lost , free 6, footprint –",
        "mint: placed A B, stopped E, lost , free 0, footprint –",
        "studio: placed C, stopped G, lost G, free 0, footprint 2.1",
      ],
      "leases": [
        "-15m expired cloud:6 after 25m",
        "-30m acquired cloud:7",
        "-31m ended cloud:5 after 19m",
        "-40m acquired cloud:6",
        "-50m acquired cloud:5",
        "-90m expired cloud:4 after 30m",
        "-120m acquired cloud:4",
      ],
      "phones": [
        "A running mint active cloud:7",
        "C running studio active",
        "B starting mint active",
        "F stopped - canceled",
        "D stopped mini-3 active",
        "E stopped mint active",
        "G stopped studio active",
        "P stopped - unpaid",
      ],
      "totals": {
        "hosts": 3,
        "leased": 1,
        "online": 2,
        "pending": 1,
        "slots": 9,
        "sold": 6,
        "transitions": 1,
        "used": 3,
      },
    }
  `)
})

test('phone exit intent is independent of its running route and that route’s health', () => {
  const checkedAt = new Date(NOW - MIN).toISOString()
  const exitRows = {
    ...rows,
    hosts: rows.hosts.filter((h) => h.slug !== 'mini-3').map((h) => ({ ...h, slots: 8 })),
    phones: [
      phone('A', { hostSlug: 'mint', state: 'running', exitId: 'uk' }),
      phone('B', { hostSlug: 'mint', state: 'running' }),
      phone('C', { hostSlug: 'mint', state: 'running', exitId: 'missing' }),
      phone('D', { hostSlug: 'mint' }),
      phone('E', { hostSlug: 'mint', state: 'running', exitId: 'ca' }),
    ],
    exits: [
      { id: 'us', hostSlug: 'mint', accountId: 'fleet', server: 'us-nyc-wg-001', unit: 77, isDefault: true },
      { id: 'uk', hostSlug: 'mint', accountId: 'fleet', server: 'gb-lon-wg-001', unit: 78, isDefault: false },
      { id: 'ca', hostSlug: 'mint', accountId: 'fleet', server: 'ca-tor-wg-001', unit: 79, isDefault: false },
      { id: 'missing', hostSlug: 'mint', accountId: 'fleet', server: 'se-sto-wg-001', unit: 80, isDefault: false },
      { id: 'down', hostSlug: 'mint', accountId: 'fleet', server: 'fr-par-wg-001', unit: 81, isDefault: false },
    ],
  } satisfies FleetRows
  const status = answer('mint', {}, [])
  const view = buildFleetView({
    rows: exitRows, now: NOW, probes: [
      { ...status, status: {
        ...status.status!,
        phones: [
          { id: 'A', state: 'running', exitId: 'us' }, { id: 'B', state: 'running' },
          { id: 'C', state: 'running', exitId: 'missing' }, { id: 'D', state: 'stopped' },
          { id: 'E', state: 'running', exitId: 'ca' },
        ],
        exits: [
          { id: 'us', relay: 'us-nyc-wg-001', unit: 77, present: true, checkedAt, country: 'US', ip: '192.0.2.1' },
          { id: 'uk', relay: 'gb-lon-wg-001', unit: 78, present: true, checkedAt, country: 'SE', ip: '192.0.2.2' },
          { id: 'ca', relay: 'ca-tor-wg-001', unit: 79, present: true, checkedAt: new Date(NOW - 60 * MIN).toISOString(), country: 'CA', ip: '192.0.2.3', error: 'Old check failed' },
          { id: 'down', relay: 'fr-par-wg-001', unit: 81, present: false, error: 'Interface is down' },
        ],
      } },
      answer('studio', {}, []),
    ],
  })
  expect('\n' + view.phones.map(({ phoneId, desiredExit, observedExit, exitAssignment }) =>
    `${phoneId}: ${desiredExit?.country ?? '–'} → ${observedExit?.country ?? '–'} ${observedExit?.ip ?? '–'} (${observedExit?.health ?? '–'}), ${exitAssignment}`,
  ).join('\n')).toMatchInlineSnapshot(`
    "
    A: GB → US 192.0.2.1 (up), pending
    B: US → – – (–), unknown
    C: SE → – – (missing), applied
    E: CA → CA 192.0.2.3 (stale), applied
    D: US → – – (–), not-running"
  `)
  expect(fleetProblems(view, NOW).map(({ code, phone }) => phone ? `${code}:${phone}` : code)).toMatchInlineSnapshot(`
    [
      "exit-wrong-country",
      "exit-missing",
      "exit-down",
      "exit-stale",
      "phone-exit-unknown:B",
      "exit-default-missing",
    ]
  `)
})

test('provider usage includes external devices and distinguishes unknown from stale or failed data', () => {
  const checkedAt = new Date(NOW - MIN).toISOString()
  const base = { provider: 'mullvad', checkedAt, paidUntil: new Date(NOW + MIN).toISOString(), error: null, limit: 2 }
  const view = buildFleetView({
    rows: {
      ...rows,
      exits: [{ id: 'us', hostSlug: 'mint', accountId: 'fresh', server: 'us-nyc-wg-001', unit: 77, isDefault: true }],
      accounts: [
        { ...base, id: 'fresh', label: 'Fleet', devices: [{ id: 'd1', name: 'Fleet Device', exitId: 'us' }, { id: 'd2', name: 'Laptop', exitId: null }] },
        { ...base, id: 'stale', label: 'Old', checkedAt: new Date(NOW - 48 * 60 * MIN).toISOString(), paidUntil: new Date(NOW).toISOString(), devices: [] },
        { ...base, id: 'error', label: 'Failed', paidUntil: null, error: 'API unavailable', devices: [{ id: 'd3', name: 'Unlinked', exitId: 'us' }] },
        { ...base, id: 'unknown', label: 'Unchecked', paidUntil: null, checkedAt: null, devices: null },
      ],
    }, probes, now: NOW,
  })
  expect('\n' + view.accounts.map(({ label, usageStatus, used, limit, expiryStatus, devices }) =>
    `${label}: ${used ?? '?'}/${limit} (${usageStatus}), expiry ${expiryStatus}, devices ${devices?.map((d) => `${d.name} (${d.exit?.id ?? 'unmatched'})`).join(', ') || '–'}`,
  ).join('\n')).toMatchInlineSnapshot(`
    "
    Fleet: 2/2 (current), expiry expiring, devices Fleet Device (us), Laptop (unmatched)
    Old: 0/2 (stale), expiry expired, devices –
    Failed: 1/2 (error), expiry unknown, devices Unlinked (unmatched)
    Unchecked: ?/2 (unknown), expiry unknown, devices –"
  `)
  expect(fleetProblems(view, NOW).filter((p) => p.account).map(({ account, code }) => `${account}:${code}`)).toMatchInlineSnapshot(`
    [
      "stale:account-expired",
      "fresh:account-expiring",
      "stale:account-usage-stale",
      "error:account-usage-error",
      "unknown:account-usage-unknown",
    ]
  `)
})
