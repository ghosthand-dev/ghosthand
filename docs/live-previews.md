---
title: Live iPhone previews
description: Design for live screens of remote Mac iPhones and cloud iPhones in the Mac app and on ghosthand.dev, with the measurement plan that picks the codec and transport.
---

# Live iPhone previews

A person can watch any iPhone of the account live: USB iPhones on this Mac (today), USB
iPhones on another Mac of the account, and cloud iPhones. In the Mac app and on a new
**Devices** tab of ghosthand.dev. Viewing never touches leases. On the website, **Take control**
taps, swipes and types on a remote Mac's iPhone or a cloud iPhone, like the Mac app.

Plan: `plans/live-previews.md`. Decisions: `plans/decisions/live-preview-relay.md`,
`plans/decisions/live-preview-view-only.md`.

## Before (replaced)

The Mac app polled `GET /v1/phones/{udid}/preview?width=480` on daemon.sock, one request in
flight at up to 30 fps, and showed only USB iPhones of its own Mac (another Mac's phones had a
"screen only on <Mac>" placeholder, cloud phones were not listed). That route is removed.
Why remote and cloud could not reuse it:

- The tunnel carries HTTP as JSON text frames with base64 bodies, on the same socket as every
  MCP and API call of that Mac. Frames there would add a third to the size, wake the hub per
  frame, and queue agent calls behind frames.
- A cloud screenshot needs a lease and moves the lease's idle timer. A viewer must not.

## Daemon and Mac app (implemented)

```
Mac app (setup-app.swift watchPreview) ──WS daemon.sock /v1/phones/{id}/stream[?mac=<slug>]──> daemon
   one stream for the selected phone while the control plane is      (api.swift makePreviewRouter,
   visible; hello 480 px, quality 0.8, 30 fps; credit 1 per frame      only the unix-socket listener)
                                                                          │
   no mac / own slug: PreviewProducer (preview.swift) ── Controller.previewFrame, newest frame,
                      unchanged-frame skip, JPEG, no lease, no AssistiveTouch
   other slug, cloud: pipe ──WSS <server>/api/devices/stream?source=&phone= (Bearer session)──> relay

hub `preview-start {id, phone}` ──> Tunnel.startPreview ──WSS /tunnel/preview?stream=&phone=──> relay,
   served by the same PreviewProducer; ends with the tunnel socket, sign-out or the phone leaving USB
```

- The stream route is a WebSocket, so it is not in `openapi.yaml`. The tunnel listener has no
  WebSocket upgrade at all (`previewStreamOnlyOnDaemonSocket` test).
- The tunnel socket sends `Ghosthand-Features: preview`; the hub starts previews only on such Macs.
- A capture read by a preview in the last 10 s survives a lease end (`CaptureSessions.stopNow`);
  it still stops 60 s after the last frame.
- The uplink and the pipe dial with WSClient's `WebSocketClient` and the Mac's Bearer session
  (the Worker checks `Origin` only for cookie requests). The app dials daemon.sock with
  `PreviewDial` (NIO plus swift-websocket's internal handler), because `WebSocketClient` cannot
  dial unix sockets.
- `PhoneStatus.webViewers` (unix socket only) counts uplink producers of a local iPhone; the
  control plane shows an eye and "Viewed on ghosthand.dev". It is added in `listPhones`, never
  in the list sent to the hub, so it wakes nothing.
- The control plane lists cloud iPhones from `/macs/cloud/v1/devices`, fetched at most every
  10 s (`Tunnel.cloudPhones`); the Worker answers it without waking the hub.

## Design

**One protocol, one session shape, every hop.** A viewer opens a stream session to a
producer; the same messages flow whatever sits between them. Only the transport and the auth
change per hop. Local iPhones never leave the Mac.

```
                       viewer ⇄ producer, the same messages on every arrow
Mac app ──WS on daemon.sock /v1/phones/{id}/stream──> local daemon
                                                       ├─ local USB iPhone: producer (capture)
                                                       └─ other Mac or cloud: pipes the session
                                                          bytes unchanged to the relay ──┐
browser ──WSS /api/devices/stream, cookie──> Worker ──────────────────────────────────────┤
                                                                                          v
                                  PreviewRelay DO (org:source:phone): viewer to its upstream,
                                  producer to its viewers; fan-out, newest frame, adapt
                    ┌────────────────────────────────────┴───────────────────┐
  Mac B daemon: hub sends `preview-start`, daemon dials        cloud host: the relay opens
  WSS /tunnel/preview and runs the SAME producer code          the host's stream (or pulls)
```

- **One producer in the daemon.** The code that serves the Mac app on the unix socket also
  serves the relay. The uplink only reverses who dials: the daemon dials out (NAT), then acts
  as the producer of that session.
- **One viewer in the Mac app.** It opens the same local stream for every phone. The daemon
  decides: produce (local USB) or pipe to the relay (other Mac, cloud). No poll route, no
  "answer from the newest frame" cache, no source checks in the app.
- **The relay is a viewer and a producer at once.** It merges its viewers' `hello`s (largest
  width, highest fps) into one `hello` upstream, sends upstream `credit` when any viewer has
  credit, and gives each viewer the newest frame. Frames never pass the hub; the hub carries
  only `preview-start` and `preview-stop`.
- **Adaptivity lives where the internet is**, in the relay (pure TypeScript): it lowers width,
  quality or fps by re-sending `hello` upstream. The local hop needs none: the Mac app asks
  for its size at up to 30 fps, like today.
- **Cloud** speaks the same protocol from its host if the host binding carries WebSockets
  (measured in run 7); otherwise the relay runs a small pull adapter that turns one host frame
  request at a time into protocol frames. A new host frame operation reads the screen without
  a lease, without waking a locked phone, and without waiting for or consuming an agent's
  input settle.

### Protocol

Binary WebSocket messages for images, JSON text messages for control. Version 1. "Viewer" and
"producer" are roles: the relay is a producer to the browser and a viewer to the daemon.

| Message | Direction | Content |
|---|---|---|
| frame (binary) | producer → viewer | 1 byte version, 1 byte codec, u32 seq, f64 capture time (ms), u16 width, u16 height, image bytes |
| `hello` | viewer → producer | width in pixels, quality, max fps. Sent again to change them |
| `credit` | viewer → producer | frames it can take now (window of 2; local Mac app 1) |
| `state` | producer → viewer | `live`, `unchanged`, `locked`, `screen-off`, `stopped`, `mac-offline`, `needs-setup`, `needs-update`, `not-allowed`, `ended` |
| `bye` | any | reason; the receiver closes |
| `input` | viewer → producer | Take Control: `id`, then `tap` x,y, `swipe` from, to, ms, `key`, or `type` text. Points are 0..1 fractions of the screen |
| `done` | producer → viewer | `id` of the input, `error` when it failed |
| `release` | viewer → producer | control ended: AssistiveTouch goes off unless a lease holds the phone |

- **Stale frames drop at every hop.** No hop queues: a viewer without credit gets the newest
  frame when credit comes back. A producer never sends without credit. A credit window of 1
  is exactly today's "one request in flight" poll.
- **Unchanged screens cost nothing.** The producer compares a small thumbnail of each frame with
  the last one sent, and sends nothing while it is the same (a `state` keepalive every 20 s).
- Capture time lets the viewer show the frame age and measure latency.
- **Take Control runs one input at a time.** The viewer waits for `done` before the next input
  (typing joins into one `type`) and asks for 24 fps instead of 10 while in control. The relay
  passes an input to the Mac's producer socket, which runs it like the control plane's
  `POST /v1/phones/{id}/tap` (no lease, between an agent's commands), or sends it as the host's
  input line for a cloud phone (points from the template's screen size). The relay asks the
  producer for 2 frames at once, so the frame rate is not one frame per round trip.

### Codecs

ImageIO on macOS 26 encodes JPEG, PNG, HEIC and AVIF. It does not encode WebP (checked with
`CGImageDestinationCopyTypeIdentifiers()` on 2026-12-13). Choose by measurement (below).

| Codec | Encode (Mac) | Decode (browser, Mac app) | Expected tradeoff, to measure |
|---|---|---|---|
| JPEG | ImageIO, today's path | every browser, NSImage | baseline; blurs small text at low quality |
| WebP | libwebp vendored into the daemon and host builds | every browser, NSImage | smaller than JPEG; a new native dependency in two builds |
| AVIF | ImageIO | every current browser, NSImage | smallest stills; encode time is the question |
| HEIC | ImageIO, hardware | Safari only | reference only: no Chrome decode |
| H.264 | VideoToolbox, hardware | WebCodecs `VideoDecoder`; AVFoundation in the app | smallest for motion; keyframe per joining viewer, lost frames break until the next keyframe |
| PNG | ImageIO | everywhere | lossless reference for quality scores |

Default until measured: **JPEG with unchanged-frame skip.** Switch only if a candidate wins on
the rule in "Decide" below. The `codec` byte in the frame header keeps the switch additive.

## Measurement plan

No numbers are assumed. Each run writes JSON to `tmp/preview-bench/` and a summary table.

### Inputs

- **Still set:** the OCR fixtures (`daemon/Tests/ghosthandTests/fixtures/ocr`) at native size.
- **Motion set:** 60 s USB recordings of: Home Screen swipes, Settings scroll, Safari article
  scroll, TikTok video feed. Decode to frames at 10 fps with ffmpeg. The same scenes on a cloud
  iPhone for the host runs.
- **Widths:** 240, 390 (one pixel per point on most iPhones), 585 px. **Quality:** 0.4, 0.6, 0.8.

### Runs

| # | What | Measures | Tool |
|---|---|---|---|
| 1 | Encoders on Apple silicon, per codec × width × quality | encode ms p50/p95, bytes p50/p95, SSIM vs PNG, OCR text match vs PNG | Swift bench target in `daemon/` (one-off, not shipped) |
| 2 | Decoders in Chrome and Safari | `createImageBitmap` ms, WebCodecs decode ms, dropped frames at 10 fps | static page + Playwriter |
| 3 | Local transport: today's HTTP poll vs the local stream (WebSocket on daemon.sock) | daemon and app CPU % at 30 fps, frame age p50/p95 | `top -l`, frame timestamps |
| 4 | Remote path through a relay on `pnpm dev` and on preview | glass-to-glass age p50/p95, delivered fps, bytes/s, relay CPU ms per frame, relay duration per viewer hour | capture timestamps, `wrangler tail`, DO analytics |
| 5 | Backpressure | frame age and socket `bufferedAmount` under Chrome throttling (Fast 4G, Slow 4G, 3G) and a tab in the background | Playwriter, DevTools throttling |
| 6 | Hub isolation | hub DO requests during a 10 min view (must be start + stop only) | DO analytics |
| 7 | Cloud host | host CPU per viewed phone, Worker-to-host frame round trip p50/p95, 8 phones × 1 viewer | host `top`, Strada spans |
| 8 | Agent interference | settle timings (`settle.reaction_ms`, `screen.settle`) and `task-bench.ts` with and without a viewer | Strada traces |

Clocks: the producer stamps capture time; the viewer estimates the offset once per connection
with a ping pair through the relay. Report age, not one-way latency, when the offset error is
larger than 10 ms.

### Decide

- **Codec:** pick the smallest bytes per frame at the width where OCR text matches PNG, if its
  encode p95 at 10 fps uses under 10% of one core per phone. A codec that needs a new native
  dependency must save at least 30% bytes over JPEG on the motion set.
- **H.264:** only if the motion set needs it: JPEG at the chosen width cannot keep 10 fps on
  Slow 4G, and H.264 can.
- **Local transport:** the Mac app moves to the local stream for one code path. Run 3 must
  show it is not worse than today's poll (daemon and app CPU, frame age at 30 fps); if it is
  worse, fix the stream, do not keep two paths.
- **Cloud pull vs push:** keep pull with one frame in flight if run 7 shows a round trip p95
  under 100 ms; else spike a host push stream (and whether the host binding upgrades WebSockets).

## Safety and privacy

- **Viewers are people.** Only a browser session cookie (website) or a Mac session (daemon)
  opens a stream. API tokens, MCP OAuth tokens and phone-scoped credentials never do: agents
  read screens and send input with a lease. A person's input (Take Control) needs no lease,
  like in the Mac app: whoever may watch an iPhone of the account may also control it.
- **Tenant isolation.** The Worker derives the org from the session; the relay name includes it.
  A cloud phone must belong to that org; a Mac slug must be in that org's hub registry. A daemon
  can only publish phones of its own Mac (slug from its session, phone checked locally).
- **Cookie WebSockets check `Origin`** against the site (no cross-site WebSocket hijacking).
  A Bearer session (the daemon) passes without it: no other site can set that header.
- **Access is checked again**: on every connect, and every 60 s while a stream runs (session,
  Mac session, cloud subscription status). A failed check sends `bye` and closes. Streams end
  after 10 minutes and the viewer reconnects silently, so nothing outlives a revoked session.
- **No frame is stored.** The relay keeps the newest frame in memory only. No frame bytes in logs
  or Strada; events carry ids, counts and durations.
- **The person at the Mac can see it.** The control plane marks a phone viewed from the web.
  USB capture routes the iPhone's sound to the Mac while it runs, for remote viewers too: check
  this on a real Mac before release (it is today's local behavior).

## Costs and idle

- Nothing runs without a visible viewer: no timers, no alarms, no capture. A relay with no
  viewers stops its producer after a 5 s grace and closes.
- Limits: 4 viewers per phone, 8 streams per org. The upstream sends the largest wanted width.
- Durable Object cost per viewer hour is measured in run 4; incoming frames and credits are
  billed WebSocket messages (20:1).
