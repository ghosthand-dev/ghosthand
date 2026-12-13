# One preview protocol on every hop, relayed per phone (human asked)

- User, 2026-12-13: "could we simplify the architecture by unifying the protocol between local
  and cloud devices and other mac devices? while still not making local ones go trough the
  interent".
- One session protocol (binary frame, `hello`, `credit`, `state`, `bye`) between a viewer and a
  producer, on every hop: Mac app ⇄ local daemon (WebSocket on daemon.sock), browser ⇄ relay,
  relay ⇄ another Mac's daemon, relay ⇄ cloud host. Only transport and auth differ per hop.
- (agent) The daemon has one producer. It serves the Mac app locally and the relay through a
  socket the daemon dials (`/tunnel/preview`, Mac session). For another Mac's phone or a cloud
  phone, the local daemon pipes the Mac app's session to the relay unchanged. Local iPhones
  never leave the Mac.
- (agent) One relay Durable Object per phone, `<org>:<source>:<phone>`: a viewer to its
  upstream, a producer to its viewers, newest frame only. The hub only sends `preview-start`
  and `preview-stop`; frames never pass it.
- (agent) Adaptivity only in the relay (pure TypeScript, `website/src/lib/preview-protocol.ts`),
  by re-sending `hello` upstream. The local hop needs none.
- (agent) Codec: JPEG with unchanged-frame skip until Task 1 of `plans/live-previews.md` picks one.
- Why: one producer, one viewer and one message set instead of a poll route, a relay protocol
  and a cache that bridges them. The tunnel is JSON with base64 bodies shared with agent calls;
  frames there would grow, wake the hub per frame and delay agent calls.
- Lost: the HTTP preview poll route (removed, no compatibility); one more Durable Object class.
- Open: codec; cloud host speaking the protocol vs a pull adapter in the relay (run 7).
- Lives in: `website/src/preview.ts`, `website/src/lib/preview-protocol.ts`,
  `website/src/tunnel.ts`, `daemon/Sources/ghosthand/tunnel.swift`,
  `daemon/Sources/ghosthand/setup-app.swift`.
