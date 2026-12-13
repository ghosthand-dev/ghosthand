# Live iPhone previews plan

Live, view-only screens of every iPhone of the account: other Macs' USB iPhones and cloud
iPhones, in the Mac app and on a new Devices tab of ghosthand.dev. Local previews and Take
Control stay as they are. Design, protocol, codecs and measurement plan: `docs/live-previews.md`.

Check a box only when its evidence exists (command output, screenshot, log line, commit
SHA). Write the evidence next to the box. Verify on the real artifact, not tests alone.
No production deploys, paid rentals or customer devices. Cloud host work follows its private
plan (`cloud/cloud/plans/live-previews-host.md`). Do not edit recording code: the cloud
recording audio work changes it in parallel.

## Task 1: Measure codecs and local transport (parallel with Tasks 2 and 3)

Progress: skipped at the user's "proceed now, simplify"; JPEG with unchanged skip ships.
Real-iPhone stream probe and host CPU numbers stand in for runs 3 and 7. Runs 1, 2 still open.

- [ ] Runs 1, 2 and 3 of `docs/live-previews.md` done; results in `docs/live-previews.md`
  "Results". Pass when the codec, width, quality and the local-transport call are written
  there with the numbers behind them.
- [ ] Update `plans/decisions/live-preview-relay.md` with the chosen codec. Pass when it names
  the codec and the run that chose it.

## Task 2: Relay spike on local workerd (parallel with Tasks 1 and 3)

Progress: skipped; the real relay was built and tested instead. Runs 4 and 5 still open.

- [ ] A throwaway relay Durable Object with a fake producer and two browser viewers (one
  throttled) on `pnpm dev`. Pass when run 5 shows the slow viewer's frame age stays within two
  frames and the fast viewer still gets every frame, and run 4 gives relay CPU ms per frame.
- [ ] Delete the spike code; keep the numbers in the design doc.

## Task 3: Cloud host frame operation (parallel with Tasks 1 and 2, after the recording audio work lands)

- [x] Done per the private plan. Pass when a disposable phone gives frames without a lease,
  stays paused while locked, and run 7 and run 8 numbers are in the private plan. Evidence:
  private plan (2026-12-13, mint): paused phone answers screen off in 16 ms, settle unchanged
  with frames in between, host CPU and round trips recorded. Worker-to-host round trip and 8
  phones not measured (shared fleet service).

## Task 4: Protocol core (sequential, after Tasks 1 and 2)

- [x] `website/src/lib/preview-protocol.ts`: frame header, control messages (one set for
  every hop: frame, `hello`, `credit`, `state`, `bye`), and the pure relay policy (credits, newest-frame drop, adaptive width/quality/fps, viewer and org limits).
  Pass when `preview-protocol.test.ts` table tests cover slow viewer, fast viewer, joining
  viewer, all viewers gone, unchanged screen and quality step-down and step-up. Evidence:
  `preview-protocol.test.ts` 3 passed. Unchanged skip lives in the producers (`PreviewPacer`).
- [x] One shared fixture: the `preview` section of `daemon/Tests/ghosthandTests/fixtures/parity.json`
  (copied to `website/src/fixtures/daemon-parity.json`), read by `preview-protocol.test.ts` and
  `parity-tests.swift`. Evidence: both pass.

## Task 5: Relay and routes (sequential, after Task 4)

- [x] `website/src/preview.ts`: `PreviewRelay` Durable Object (`<org>:<source>:<phone>`),
  wrangler binding and migration `preview-v1` in both environments. Hub RPC `startPreview`;
  the relay stops a producer by closing its socket (no `preview-stop`). Frames never pass the hub.
- [x] Worker routes in `website/src/tunnel.ts`/`server.tsx`: `/api/devices/stream` (browser:
  session cookie, Origin check, org owns the Mac slug or cloud phone) and `/tunnel/preview`
  (daemon: Mac session; slug from the session). Reject API tokens and MCP OAuth tokens.
  The Origin check applies to cookie requests only: a Bearer header cannot come from a page.
- [x] Cloud upstream: the host's stream in the same protocol, or (per run 7) a pull adapter
  with one host frame request in flight, only while a viewer has credit; `stopped` without a
  start call; `screen-off` without a wake; no lease row change.
- [x] Re-check access every 60 s while streaming; end streams after 10 min.
- [x] `website/src/preview.test.ts` on the real test runtime (`test-runtime.ts`, fake daemon
  socket like `tunnel-auth.test.ts`, scripted cloud host). Pass when it covers: no session,
  API token and wrong Origin refused; another org's Mac slug and cloud phone refused; a daemon
  cannot publish for another slug; two viewers share one upstream; last viewer gone stops the
  producer; canceled cloud subscription ends the stream at the next check; cloud
  `last_used_at` unchanged after a stream; the hub gets no frame messages. Evidence: 3 tests
  pass (no lease row at all after a cloud stream; one `preview-start` for two viewers).

## Task 6: Local stream, one producer (sequential, after Task 4; parallel with Task 5)

- [x] Daemon producer: one session type over the protocol, fed by the newest capture frame,
  with unchanged-frame skip and the session's width, quality and fps. Never acquires, extends
  or ends a lease, never turns on AssistiveTouch. A lease that ends does not stop a capture a
  stream still uses. Evidence (2026-12-13, Balck iPhone SE): a ws probe on daemon.sock got
  28 frames in its best second during a slow drag, frame age p50 10 ms; 1 frame in 14 s on a
  still screen; a lease released mid-stream logged no "stopped: lease ended". `previewPacer` test.
- [x] `/v1/phones/{id}/stream` WebSocket on daemon.sock only (Hummingbird WebSocket). Remove
  `GET /v1/phones/{id}/preview` and its OpenAPI entry, docs and telemetry name. Evidence:
  `previewStreamOnlyOnDaemonSocket` (real listeners: state first on daemon.sock, refused on
  tunnel.sock); `swift test` 68 passed; website `pnpm typecheck` passes after `generate-docs`.
- [x] Mac app: `pollPreview` becomes one stream per selected, visible phone (credit 1,
  30 fps); closes on hide, occlusion, minimize and selection change. Evidence: `watchPreview`
  in setup-app.swift; mock snapshots render. Not seen in the real window yet (it stayed covered).
- [ ] `swift test` passes, including the shared protocol fixture. Pass when run 3 shows the
  stream is not worse than the old poll, and a real iPhone shows 30 fps with Take Control.

## Task 7: Devices tab (sequential, after Task 5)

- [x] Tab navigation on the account pages: Overview (today's dashboard) and Devices, shared
  header, `/dashboard` and `/dashboard/devices?phone=<source>:<id>`. Spiceflow pages and
  layouts, Tailwind, dark only; load the `spiceflow` and `tailwind` skills first.
- [x] Device list grouped like the Mac app: each Mac (online dot, name, slug) with its
  iPhones, then Cloud. Row: state dot, name, lease reason or state. States from the hub's
  stored phone lists and `listPhones`; refresh every 10 s only while the tab is visible.
- [x] Selected phone: header (name, model, iOS, state badge), live screen in an HTML phone
  frame, cards Agent, Connection, Device. Overlays: connecting, locked, screen off, stopped,
  Mac offline, needs setup (with the step to do), not allowed, reconnecting (last frame dimmed
  with its age). Onboarding empty states (no Mac, no iPhone, cloud call) follow
  `docs/onboarding-flows.md`.
- [x] Client viewer (`'use client'`): one WebSocket while the tab is visible and the screen is
  on screen; closes on hide, navigation and selection change; reconnects with jittered backoff;
  decodes off the main thread when possible and draws only the newest frame.
- [ ] Pass with Playwriter on `pnpm dev`: screenshots of desktop and mobile widths, each
  overlay state, and a 30 s run where hiding the tab stops the producer within 2 s.
  Progress: screenshots in `tmp/devices-tab/` against a fake relay; the socket closed within
  500 ms of hiding the tab. Real relay frames not seen yet.

## Task 8: Remote and cloud through the same session (sequential, after Tasks 5 and 6)

- [ ] Uplink: `preview-start` from the hub makes the daemon dial `/tunnel/preview` and run the
  Task 6 producer on that socket. Ends on `bye`, `preview-stop`, account change, phone gone and
  tunnel loss. Pass when a browser on `pnpm dev` shows a real iPhone and the daemon log shows
  the capture stop 60 s after the tab closes.
- [x] Pipe: the local stream for another Mac's phone or a cloud phone opens the relay with the
  Mac session and copies messages both ways, unchanged. Cloud phones appear in the control
  plane, fetched at most every 10 s and only while it is on screen. Code done; a cloud dial
  reaches production, which has no relay yet ("refused"). End to end not run.
- [x] App: drop the `phone.mac == nil` gate for viewing only; Take Control and the Home button
  stay local USB only. Mark a local phone that is viewed from the web (`webViewers`, eye in the
  header and sidebar; `--mock fleet` snapshot).
- [ ] Pass with `ghosthand dashboard --background` and cua-driver on two Macs of one account:
  a remote phone and a cloud phone live in the detail view; a local phone still at 30 fps with
  Take Control working; `--mock remote` snapshot updated.

## Task 9: Docs, privacy and release checks (sequential, after Tasks 7 and 8)

- [ ] Docs: dashboard CLI help (`npm/src`), a Devices page in `website/src/docs/`, privacy
  page Telemetry section for the new events (`WebsiteEvents`, `Telemetry.Event`). Run
  `pnpm generate-docs`.
- [ ] `website/scripts/release-check.ts`: an anonymous `/api/devices/stream` is refused.
- [x] Mixed versions: the relay sends `preview-start` only to a Mac whose tunnel socket sent
  `Ghosthand-Features: preview`; older Macs and hosts without the frame operation show
  `needs-update` instead of a stuck "connecting". Pass with a test against an old-version fake
  daemon and a scripted host that refuses the frame operation. Evidence: `preview.test.ts`
  "an older Mac says it needs an update" and the cloud test's `frames = false` step.
- [ ] Rollout order (each step needs the user's go): website first with the live screen behind
  `CLOUD_ADMINS`, then host bundles, then the daemon release (`latest.json` reaches every Mac
  within an hour), then open the screen to everyone.

## Done

- [ ] On preview: a browser shows a remote Mac's iPhone and a disposable cloud iPhone live at
  the target from Task 1; hiding the tab stops both producers within 2 s; hub requests during a
  10 min view are only start and stop; an agent's settle timings are within the no-viewer
  baseline; the Mac app shows local, remote and cloud phones through one stream path, local at
  30 fps with Take Control and without any internet hop.
  Partly met on preview, 2026-12-13: a Mac iPhone streams live through the relay; it stops
  about 1 s after the tab hides. Italy to Italy: 4 fps and about 230 ms per frame with the
  Worker's us-east placement, 5 to 6 fps and 110 ms without it (frames about 85 KB). Open:
  serve /api/devices/stream and /tunnel/preview from a Worker without placement, and a cloud
  iPhone (preview reaches no host).

Decisions: `plans/decisions/live-preview-relay.md`, `plans/decisions/live-preview-view-only.md`
