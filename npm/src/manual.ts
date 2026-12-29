// Help text shared by several commands, and the agent loop rules of the root help.
// Also the MCP manual: scripts/generate-manual.ts copies every command's help into the daemon.
import dedent from 'string-dedent'
import { CLOUD_PHONE_SALES } from './generated/cloud-sales.ts'

function indent(text: string): string {
  return text.replace(/^(?=.)/gm, '  ')
}

const CLOUD_OPTION = {
  closed: [],
  invite: ['- A cloud iPhone: real iOS in the cloud, no Mac needed. It has a waitlist: the user joins it on https://ghosthand.dev/cloud-phones.'],
  open: ['- A cloud iPhone: real iOS in the cloud, no Mac needed. Billed per iPhone. Next: the user rents it on https://ghosthand.dev/dashboard.'],
}[CLOUD_PHONE_SALES]

/** The ways to get an iPhone. Also in the daemon's error for a Mac that never had one (cli-manual.swift). */
export const IPHONE_OPTIONS = [
  '- Their own iPhone on USB: a Mac, a USB cable and Bluetooth, no app on the phone. Free for one iPhone. Next: `ghosthand setup`.',
  '- A virtual iPhone on their Mac: iOS that runs on the Mac, no phone and no cable. Needs Apple silicon M3 or later and macOS 15.2 or later. A paid add-on that starts with a free trial. Next: `ghosthand virtual create`.',
  ...CLOUD_OPTION,
].join('\n')

/** Rules for every command, printed by `ghosthand --help` and sent as MCP server instructions (indented like a help section). */
export const AGENT_LOOP = indent(dedent`
    Agent loop (each tool call is the slow part, so get the result of an action in the
    same call as the action):
      1. ghosthand list                               # which iPhones, locked, leased by whom
         ghosthand acquire -d <id> --label <session id> --reason "<task>"  # prints e.g. studio:42 (42 below)
      2. ghosthand screentext -l 42                   # read text and boxes (cheap, no image)
         ghosthand screenshot -l 42 -o s.png          # or look at the screen (~500 tokens)
      3. ghosthand tap -l 42 --text "Label" --screenshot s.png --screentext
         ghosthand tap -l 42 <x> <y> --screenshot s.png --screentext   # x,y read from s.png
      4. read the printed text and s.png, decide the next action toward the task, repeat 3
      5. ghosthand release -l 42                      # when the task is done

    No iPhone yet (a new user, an empty list)? There is more than one way to get one. Explain
    every way below to the user first and ask which one they want. Do not start with setup:
      ${IPHONE_OPTIONS.replaceAll('\n', '\n  ')}

    Rules:
      - Ghosthand app windows are user-only. Never interact with them for the user.
      - Missing macOS Camera or Bluetooth permission: run \`ghosthand setup\` once and tell
        the user to complete setup in the small Ghosthand window. Poll \`setup status\`
        every 2 seconds until ready is true, then continue automatically. Do not request
        permissions yourself. No normal command or preview shows permission dialogs.
      - Leases: every command that uses an iPhone needs one (list does not). Always pass
        --reason with your task. An iPhone leased by someone else fails at once and shows
        the label, reason, and how long ago it was acquired and last used. Decide: give
        up or tell the user, or run \`ghosthand wait\`. Never --force unless its holder is
        gone. A lease ends after 10 min without a command.
        Pass -l explicitly: tool-call environments may not persist. --label is display only.
      - --wait-text checks a known expected text after input, with --timeout-ms 1...60000
        (default 5000). A timeout says input was sent; never repeat input automatically.
        Already-present matching text does not prove the action caused a transition.
        To wait without an input (upload, download, reply): screentext --wait-text.
      - Non-English phone: export GHOSTHAND_LANGUAGE=it-IT (or pass --language) once, so
        screentext and tap --text read accents and local words right.
      - Coordinates are screen points by default: the numbers you read in a screenshot or in
        screentext are the numbers you send to tap/swipe. Never rescale them yourself.
      - Add --screenshot and/or --screentext to every action: they wait until the screen
        is still, then save the image / print the text. No separate screenshot call.
      - Before \`type\`, read a screenshot: the cursor must be in the field you want. Keys go
        to the focused field (in Messages, Enter in To: keeps focus there).
      - Leave the iPhone unlocked when done. Locked phones give no screenshots. The daemon
        keeps every unlocked USB- and Bluetooth-connected iPhone awake (a Control key press
        after 10 s idle). Locked or unplugged iPhones get no key, so Auto-Lock works normally.
        Switch Control with a keyboard switch sees that key as a press: tell the user to run
        \`defaults write com.remorses.ghosthand KeepAwake -bool false\` and set Auto-Lock to Never.
      - A wrong unlock passcode is never retried (failed attempts count toward lockout).
      - Account: acquire needs this Mac signed in to ghosthand.dev. The free plan covers one
        iPhone. login-required: run \`ghosthand setup\`, tell the user to sign in there, poll
        setup status. subscription-required: show the user the links in the error, acquire
        again after they change the plan; never retry in a loop. On a Mac, do not run \`account login\`
        yourself. On Linux or Windows (no Ghosthand.app) \`ghosthand account login\` is the only sign-in:
        run it and give the user the printed page and code.
      - New account and the user gave no details: get each from \`ghosthand random <kind>\`
        (name, lastname, username, birthdate, password). Never invent a password. Every
        value is saved: \`ghosthand random list\` finds one you forgot.
      - ghosthand drives the iPhone as a Bluetooth keyboard and mouse, so iOS keyboard
        shortcuts work with \`key\`: cmd+a then backspace clears a field, alt+backspace,
        cmd+shift+left, cmd+c, cmd+z, fn+h (Home), fn+up (App Switcher), fn+c (Control
        Center), fn+n (notifications). Full list: \`ghosthand key --help\`.
      - Go Home with \`key home\`, not the AssistiveTouch menu.
      - Screen shrunk to the bottom half (iOS Reachability), sheets look stale: tap the
        empty top area (\`tap 207 100\`) to restore it. Check this before anything else.
      - Expected dialog missing from the screenshot: take another normal \`screenshot\`. Permission
        alerts can appear 1-2 s after the tap. Only if that one still misses it (often dimmed,
        not always), the dialog is hidden from USB capture: \`screenshot --native\` (slow, 2-7 s,
        may stay in Photos) shows it at the same coordinates tap takes. Never use it by default.
      - A button that ignores \`tap\`: press it once more (tap or \`hold x y --duration 400\`);
        a just-opened alert can ignore the first press.
      - Long press (context menus, Home Screen icon menu, previews): \`hold x y\`. Move an
        item that needs a long press first (Home Screen icons): \`hold-drag --hold 2500\`.
      - Files, photos, apps, battery and logs go over USB without the screen: file list,
        file pull, file push, photo list, photo pull, app list, info, logs (see each --help).
        To add media to Photos over USB, use \`ghosthand upload <file>\`, then Safari (\`upload --help\`).
        On a virtual iPhone, use \`ghosthand file push -l 42 clip.mp4 /clip.mp4\` instead.
        Unlock it first. If prompted, allow the phone's App Store to add photos, then retry.
      - Dialog not responding or invisible to capture: try \`lock\`, then \`unlock\` once
        to dismiss it without accepting an option (tested on an XR, iOS 18.7).
        First obtain a user-confirmed passcode and pipe it to \`unlock --stdin\`.
        Without one, ask the user before locking. Check the screen afterward; this may
        not dismiss every dialog. Never retry a failed passcode or guess hidden taps.
      - Scroll far with \`scroll down <ticks>\` (mouse wheel, ~100 pt per tick). \`swipe\`
        moves content by the drag length (no momentum): use it for pages and short moves.
      - Swipe Home Screen pages from empty space or an icon, not from a widget, the dock
        or the AssistiveTouch button.
      - Install apps through the App Store app on the iPhone: Apple's on USB iPhones,
        Ghosthand's store with the same name on virtual iPhones. Search, read the app page, and tap the install button.
        Read the screen after each action. Confirm installation with \`app list\` before opening.
      - Open an app: \`key cmd+space\`, \`type <app name>\`, \`key enter\` (works from any app;
        tested on an SE2, iOS 18.6). Faster than swiping Home Screen pages.
      - An iPhone in XCTest mode (\`list\` shows \`xctest\`) takes the same commands through
        Apple's UI testing instead of Bluetooth. No lock, unlock, mute or shortcuts there; see
        \`control --help\`. Switch modes only when the user asks.
      - On errors, read the whole message: it says what failed and what to do.
      - The user chose their own iPhone and it is not in \`list\`, or errors about USB, Trust, a
        never-paired iPhone, or Bluetooth that never connects: the user must connect or fix
        the phone. Run \`ghosthand setup\` once (MCP: use the setup tool). Tell the user to complete setup
        in the small Ghosthand window. All actions in the Ghosthand app window are user-only. Agents must not interact with the window or complete setup for the user. Poll \`ghosthand setup status\` (MCP: setup-status) every 2 seconds until ready is true (remote MCP at ghosthand.dev/mcp: every 10 seconds). Its \`next\` is the step the window shows: tell it to the user when it changes (a remote user may not look at the Mac). Pass --device (MCP: device) for the intended iPhone if known or if several are connected; use the returned device id on later polls. When ready, acquire that phone using its captureId from overview. Wait while the user completes setup, then continue automatically when ready. Do not reopen setup, request permissions, or retry input while waiting. If setup is still incomplete after 10 minutes, report the current status instead of retrying forever. Do not tap Trust or pair for them. A locked iPhone that is trusted
        and paired is not a setup problem: use \`unlock\` only with a passcode the user
        confirmed, otherwise ask the user to unlock it. \`ghosthand dashboard\` is a window to
        watch every iPhone and its agent; open it only if the user asks to see it.
      - No clever loops that wait for a text you guess ("Open", "Done"): the next screen
        is hard to predict (App Store "Install" confirm, "requires a newer iOS", alerts).
        Loop only when a skill or document you follow says so. Otherwise: one action,
        read the whole screen, decide the next action.
`)

export const LEASE_HELP = 'Lease id from `ghosthand acquire` (or GHOSTHAND_LEASE) with its Mac, e.g. studio:42 for an iPhone on Mac studio. Every command that uses an iPhone needs it and runs on its iPhone'

/** Option descriptions used by more than one command. */
export const OPTION_HELP = {
  reason: 'Required. The task you need the iPhone for, e.g. "reply to Anna in Messages". Others see it in `list` and busy errors',
  label: 'Optional display text, e.g. your agent session id, so others can find who holds the iPhone. Shown in `list` and busy errors',
  idleTimeout: 'End the lease this long after its last command (default: 600)',
  device: 'Device id or name from `ghosthand list` (default: the only one)',
  language: 'OCR language, e.g. it-IT; en-US is always included. Env: GHOSTHAND_LANGUAGE',
  scale: 'Image and coordinate size as a fraction of native pixels (default: screen points, 1/2 or 1/3; 1 = native). Env: GHOSTHAND_SCALE',
  tapText: 'Tap the text line that contains this (case-insensitive; an exact line wins)',
  index: 'With --text: pick the nth match, top to bottom (1-based)',
  screenshot: 'Save a screenshot after the action once the screen stops changing (default: screenshot.png); not available while locked',
  screentext: 'Print the OCR text of the screen after the action (`x,y wxh text`, after --screenshot if both); uses --language',
  fast: 'With --screenshot or --screentext: return the first still screen, without the wait (up to 1.5 s) for a dialog a small reaction may open late',
  waitText: 'After input, poll real OCR for this case-insensitive substring; never repeat input',
  timeoutMs: 'With --wait-text: verification deadline, 1...60000 ms (default: 5000); starts after input completes',
  app: 'Use the Documents folder of this app (only apps with file sharing, see app list) instead of the media folder',
  json: 'Print JSON',
  mock: 'Run on fixed state without a phone: sign-in, signing-in, permissions, no-phone, trust, unlock, unreadable, bluetooth-off, bluetooth-permission, bluetooth-restricted, bluetooth-unsupported, bluetooth-starting, bluetooth-error, pair, connecting, ready, developer-mode, xctest-starting, xctest-failed, xctest-ready, home-button, several, fleet, remote, chat, virtual, virtual-empty, virtual-unsupported, virtual-new, virtual-disk-full, virtual-addon, virtual-create, virtual-boot, virtual-failed, virtual-stopped, tour',
  snapshot: 'Save the window to PNG after 2.5 s and quit (with --foreground). Mocks render in process; live backdrop blur needs Screen Recording',
  foreground: 'Stay in this process instead of detaching',
  background: 'Open the window behind the user\'s windows without taking focus: for agents that check the window with accessibility tools (cua-driver)',
}

export const TAP_DETAILS = dedent`
  Rules:
  - Send the numbers you read in the screenshot; do not scale them.
  - Home Screen app labels do not open apps: tap the icon, ~40 points above the label.
  - --text: an exact line match wins over "contains"; several matches fail with a list,
    pick one with --index. OCR resolves the target once, before input.
  - The AssistiveTouch floating button can cover what you tap; hide it
    (Settings > Accessibility > Touch > AssistiveTouch > Always Show Menu off).
  - App Store can show Resume while downloading. Check download/installation state
    before repeating taps; an unchanged label does not prove the click failed.
  - Each press lasts 220...260 ms. --count 2 is a double tap (select a word, zoom
    supported content), --count 3 a triple tap (select a paragraph); app behavior varies.
    Taps are 100...150 ms apart (release to press), with no pointer movement between them.
    It is not a VoiceOver gesture or a side-button purchase confirmation.
  - Gestures that count fast taps (e.g. 10 taps, each within 0.4 s): --count 10
    --interval 150. One command sends them all; separate tap commands are too slow
    (each waits for the screen). --interval is from one press start to the next; a
    press lasts at most half of it.
  - Long press (context menus, previews): \`ghosthand hold\`. Move an item after a long
    press: \`ghosthand hold-drag\`.
  First use: pair the Mac from iPhone Settings > Bluetooth (tap the Mac's name, then
  Pair); the command waits for it. If the Mac is not listed, turn Bluetooth off and on
  again on the iPhone. Each tap turns AssistiveTouch on over USB if off.
  A paired iPhone reconnects in about 2 s after a daemon start.
  - Approaches accelerate then slow at the target. Timing varies; tap coordinates do not.
  - Landscape: send the coordinates of the newest screenshot (852x393 in a landscape
    app, 393x852 on the Home Screen). iOS turns the pointer from the screen when the
    iPhone lies on its side, or a landscape app is in front of an upright iPhone; input
    is turned to match ("iOS pointer space is turned"). The pointer moves to 3 spots
    first (+0.3 s, no click) on the first pointer input of a lease, and again after the
    screen's orientation changed or someone turned the iPhone. No new lease is needed.
  - Relative pointer (older iOS, only if absolute failed): after a daemon start, a reconnect or 60 s idle, the
    pointer first jumps to the top-left corner (+0.3 s). That is normal.
`

export const MUTE_DETAILS = dedent`
  Safe to run again: it sets a state, it does not toggle. The output says muted or
  unmuted only after iOS confirmed it.
  - How: the keyboard Mute key toggles iOS full mute (all output, media in every app).
    After each press SpringBoard logs the new state; the daemon reads it from the
    iPhone system log over USB. If the phone was already in that state, the first press
    toggles it away and a second press toggles it back (sound for about 50 ms).
  - The silent/ringer switch is separate: it does not silence app media.
  - Full mute stays on when screen capture starts or stops. Works while capture runs.
  - \`mute-unconfirmed\` error: the key was sent but iOS logged no change. The state is
    unknown and it was not pressed again. Take a screenshot before you retry.
  - Not available in XCTest mode (unsupported-in-mode).
`

export const FILE_DETAILS = dedent`
  Files go over USB (AFC), no Developer Mode. Paths start with /. The default root is the
  iPhone's media folder (/var/mobile/Media):
    /DCIM        Camera Roll: photos, videos, screenshots (IMG_0001.PNG ...). Use the photo commands
    /Downloads   iOS download databases, not the Files app
    /Books, /PublicStaging, /iTunes_Control, /PhotoData (mostly not readable)
  - The Files app ("On My iPhone") and app data are not in this folder. --app <bundle id>
    reaches an app's Documents (/Documents/...), only for apps with [file sharing] in app list.
  - A file copied to /DCIM does not appear in Photos. To get a photo or video into Photos
    (for TikTok, Instagram): \`ghosthand upload <file>\`, open the link in Safari, tap Save,
    then Save Video or Save Image (see \`upload --help\`). Offline: push it to VLC's
    Documents (--app org.videolan.vlc-ios), then Files > Share > Save Video. Steps:
    https://ghosthand.dev/docs/send-media
  - Works while the iPhone is locked, after its first unlock since boot.
`

export const APP_WINDOW_DETAILS = dedent`
  Detaches at once, so the terminal is free and the window stays open after the
  command exits. \`dashboard\` and \`setup\` share one process: running either again shows its
  window. Starts the daemon when needed.
`

/** Rules shared by the `virtual` commands. */
export const VIRTUAL_IPHONE_DETAILS = dedent`
  - Needs the virtual iPhone add-on on ghosthand.dev; a first subscription starts with a
    free trial. Without it: subscription-required with the links. Show them to the user and
    try again after they subscribe; never retry in a loop.
  - Needs a Mac with Apple silicon M3 or later and macOS 15.2 or later. Else:
    unsupported-in-mode with the reason. Use another Mac of the account, or an iPhone on USB.
  - Each running virtual iPhone takes about 3 GB of memory, at most half of the Mac's.
    One too many, or too little free disk: daemon-busy with the reason. Stop one with
    \`virtual stop\`, or tell the user to free disk space.
  - Apps: install them with the App Store app on the virtual iPhone (ghosthand's catalog,
    not Apple's): search, open the app's page, tap Get.
  - Not on virtual iPhones: \`logs\`, \`assistivetouch\`, \`rename\`, \`forget\`, media keys and
    \`unmute\`. \`control\` prints \`virtual\` and cannot change it.
  - Over MCP, pass mac to pick the Mac. A virtual iPhone stays on the Mac that made it.
`

export const REMOTE_MCP_DETAILS = dedent`
  - Remote MCP: while this Mac is signed in, the daemon keeps a connection to ghosthand.dev
    (no port, works behind NAT). Add https://ghosthand.dev/mcp as a remote MCP server in
    Claude, Cursor or opencode and sign in with the same Google account. It reaches every
    signed-in Mac of the account; \`daemon status\` shows this Mac's name there.
  - The CLI on any signed-in Mac reaches the iPhones of every Mac of the account through
    the same connection: \`list\` shows them, leases look like studio:42.
  - Scripts (curl, other languages, Linux) call the HTTP API through it, see \`ghosthand tunnel url\`.
  - ghosthand.dev relays the requests and responses (screenshots, typed text).
    Signing the Mac out (\`ghosthand account logout\` or the ghosthand.dev dashboard) closes the connection.
`
