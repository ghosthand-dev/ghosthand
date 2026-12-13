# Viewers never touch leases; people may take control from the web (human)

- User, 2026-12-13: "why don't we have a feature to control the iPhone like we have in the app?
  can you add it, please? so our clicks are taps and we support swipes and other things."
- A live preview never acquires, extends, releases or waits for a lease. It does not move a
  cloud lease's idle timer, start a stopped cloud phone, or wake a locked one just by watching.
- Only people open streams: a browser session on ghosthand.dev or a Mac's own session in its
  daemon. API tokens, MCP OAuth tokens and phone-scoped credentials cannot. Agents read
  screens and send input with a lease, as before.
- (agent) Take Control on the Devices tab works like the Mac app's: no lease, each input runs
  between an agent's commands (the device lock on a Mac, the host's input line for a cloud
  phone). A tap turns AssistiveTouch on; `release` turns it off unless a lease holds the phone.
  An input to a cloud phone wakes it if its screen is off, like any input.
- (agent) Who may watch may control: a session of the org. No separate permission.
- Why: an agent's lease must never be lost or have its timers changed by a person; a person's
  input must never be blocked by an agent (people are never limited, pricing.mdx).
- Lost: an agent cannot tell that a person tapped between its commands, except from the screen.
- Open: whether remote viewing and control are on by default for every Mac of the account or
  a per-Mac setting.
- Lives in: `website/src/preview.ts`, `website/src/components/live-screen.tsx`,
  `daemon/Sources/ghosthand/preview.swift`, `daemon/Sources/ghosthand/controller.swift`
  (`personInput`).
