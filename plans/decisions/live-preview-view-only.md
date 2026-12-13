# Viewers are people, view-only, and never touch leases (agent)

- A live preview never acquires, extends, releases or waits for a lease. It does not move a
  cloud lease's idle timer, start a stopped cloud phone, wake a locked one, or turn on
  AssistiveTouch.
- Only people open streams: a browser session on ghosthand.dev or a Mac's own session in its
  daemon. API tokens, MCP OAuth tokens and phone-scoped credentials cannot. Agents read
  screens with a lease, as before.
- Input stays where it is: Take Control only in the Mac app, only for USB iPhones on that Mac.
  Remote and cloud screens are view-only in the Mac app and on the website.
- Why: an agent that holds a lease must never lose it or see its timers change because a
  person watches; a lease-free screen read for agents would bypass the lease model.
- Lost: web Take Control for now. If wanted later, it takes a short visible lease labeled for
  the person, only when the phone is free, so it never takes over an agent's lease.
- Open: whether remote viewing is on by default for every Mac of the account or a per-Mac
  setting (asked of the user).
- Lives in: `website/src/preview.ts`, `daemon/Sources/ghosthand/controller.swift`,
  `daemon/Sources/ghosthand/setup-app.swift`, `daemon/Sources/ghosthand/control-plane.swift`.
