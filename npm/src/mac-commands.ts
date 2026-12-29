// The account, and the commands that manage a Mac: setup, dashboard, daemon, tunnel. Windows
// and the daemon's lifecycle are Swift (Ghosthand.app), so those commands run the app's
// executable with the same arguments. On Linux and Windows only the account commands work.
import { goke, UserError } from 'goke'
import dedent from 'string-dedent'
import * as api from './generated/daemon/sdk.gen.ts'
import type * as T from './generated/daemon/types.gen.ts'
import { isLocal, localClient, ok, okResponse, requireMac, runApp, saveAccount, savedAccount, server, serverFetch, stderrLog, streamed, streamResult } from './client.ts'
import { accountLines, virtualCreateLines } from './output.ts'
import { APP_WINDOW_DETAILS, OPTION_HELP, REMOTE_MCP_DETAILS, VIRTUAL_IPHONE_DETAILS } from './manual.ts'

const LOGIN_POLL_MS = 1_000
const TUNNEL_WAIT_MS = 10_000
const MS_PER_SECOND = 1_000
const SLOW_DOWN_INCREMENT_MS = 5_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Runs the same command in Ghosthand.app (Swift) and exits with its code. */
async function inApp(command: string): Promise<void> {
  requireMac(command)
  process.exitCode = await runApp(process.argv.slice(2))
}

function shellQuoted(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** Remote sign-in: the device flow of /api/cli, approved by a person in any browser. */
async function remoteLogin(): Promise<string> {
  const saved = savedAccount()
  if (saved) return `already signed in as ${saved.email} on ${server()}. Run \`ghosthand account logout\` first to switch accounts`
  type Start = { deviceCode: string; userCode: string; verificationUrl: string; expiresIn: number; interval: number }
  const start = (await (await serverFetch({ path: '/api/cli/login', method: 'POST', body: {}, auth: false })).json()) as Start
  console.log(`Open ${start.verificationUrl} and check that it shows the code ${start.userCode}.`)
  stderrLog('waiting for the browser…')
  let intervalMs = Math.max(1, start.interval) * MS_PER_SECOND
  const deadline = Date.now() + start.expiresIn * MS_PER_SECOND
  while (Date.now() < deadline) {
    await sleep(intervalMs)
    type Poll = { status: 'pending' | 'slow_down' | 'approved' | 'denied' | 'expired'; token?: string; email?: string }
    const poll = (await (await serverFetch({ path: '/api/cli/login/token', method: 'POST', body: { deviceCode: start.deviceCode, supportsSlowDown: true }, auth: false })).json()) as Poll
    if (poll.status === 'pending') continue
    if (poll.status === 'slow_down') {
      intervalMs += SLOW_DOWN_INCREMENT_MS
      continue
    }
    if (!poll.token || !poll.email) throw new UserError(`sign-in ${poll.status}: run \`ghosthand account login\` again`)
    saveAccount({ token: poll.token, email: poll.email })
    return `signed in as ${poll.email} on ${server()}`
  }
  throw new UserError('sign-in expired: run `ghosthand account login` again')
}

/** Local sign-in: the daemon runs the same device flow and saves the Mac's session. */
async function localLogin(): Promise<string> {
  const client = await localClient()
  let account = await ok(api.login({ client }))
  if (account.state === 'signed-in') return `already signed in as ${account.email ?? '?'} on ${account.server}`
  if (!account.verificationUrl) throw new UserError('the daemon returned no sign-in page')
  console.log(`Open ${account.verificationUrl} and check that it shows the code ${account.userCode ?? '?'}.`)
  stderrLog('waiting for the browser…')
  while (account.state === 'signing-in') {
    await sleep(LOGIN_POLL_MS)
    account = (await ok(api.listPhones({ client }))).account
  }
  if (account.state !== 'signed-in') throw new UserError(account.lastError ?? 'sign-in did not finish')
  return `signed in as ${account.email ?? '?'} on ${account.server}`
}

const cli = goke()

cli.section('Mac')

cli
  .command('dashboard', dedent`
    Open the control plane window: every iPhone, which agent uses it and why, and its live screen

    For a person, not an agent. Shows every iPhone on USB in a sidebar with a status dot
    (blue in use, green free, orange locked, yellow connecting, red needs setup). The
    detail shows the lease (agent label, task, lease age, last command, idle timeout),
    agents waiting for it, the USB and Bluetooth state, the ids, and a live screen at up
    to 30 fps. The screen view needs no lease and does not reset the agent's idle timer.
    Hover the screen and click Take Control to tap it with clicks, swipe with drags and type
    with the Mac keyboard; Esc or Release Control stops. Take Control needs no lease either: while an
    agent holds the iPhone, the person's input goes between its commands. Updates every
    second. "Set Up iPhone" opens the setup window.
    The Agent chat on the right (toggle with the sidebar button) runs \`task\` on the selected
    iPhone: each prompt takes a lease labeled "Control plane chat", streams the agent's tool
    calls, and releases the lease when the agent answers or Stop is clicked. The next prompt
    continues the same task; the pencil button starts a new one. Needs a signed-in Mac.
    ${APP_WINDOW_DETAILS}
  `)
  .option('--mock <scene>', OPTION_HELP.mock)
  .option('--snapshot <path>', OPTION_HELP.snapshot)
  .option('--foreground', OPTION_HELP.foreground)
  .option('--background', OPTION_HELP.background)
  .example('ghosthand dashboard')
  .example('ghosthand dashboard --foreground --mock fleet --snapshot control-plane.png')
  .allowUnknownOptions()
  .action(() => inApp('dashboard'))

cli
  .command('setup', dedent`
    Open the setup window: connect a new iPhone over USB and Bluetooth, step by step

    For a person, not an agent: shows Sign in with Google first (once per Mac), then
    permissions (Allow Camera and Allow Bluetooth buttons), then one step at a time (plug
    in, trust, unlock, pair over Bluetooth) and updates by itself every second. The Mac is discoverable over
    Bluetooth only while this window shows the pairing step. When the iPhone is ready it
    offers a prompt to copy for an agent.
    - Agents: run this when the user chose to connect their own iPhone, or when an error shows
      an untrusted iPhone or a Bluetooth link that never connects. No iPhone yet and no choice
      made? Explain the ways to get one first (\`ghosthand --help\`): this is only one of them.
      A locked iPhone that is trusted and paired needs \`unlock\` or the user, not setup.
      Tell the user to complete setup in the small Ghosthand window. All window actions
      are user-only; do not interact with it. Poll \`ghosthand setup status\` every 2 seconds until
      ready is true. Continue automatically. Do not retry input or reopen setup while waiting.
    - Do not open it when an iPhone already works, or twice in a row.
    - The daemon runs as Ghosthand.app, so permissions belong to Ghosthand, not your
      editor. Normal commands never show permission dialogs or open System Settings.
      Only user clicks in setup request permissions or open settings.
    - The first setup adds the daemon to Login Items (LaunchAgent
      ~/Library/LaunchAgents/com.remorses.ghosthand.daemon.plist), so it starts at login and
      after a crash. macOS may show a "Background Items Added" notification. A running
      daemon is kept. The user can turn it off in System Settings > General > Login Items;
      setup never turns it on again. Without it, commands still start the daemon on demand.
    - In a sandboxed agent shell (Codex default), run setup with sandbox escalation: the
      sandbox blocks Launch Services. Never add --foreground: the app and daemon start
      outside the agent's process, so restarting the agent does not stop them.
    - --permissions keeps the permissions checklist open even when access is already
      allowed. It never requests permission by itself.
    ${APP_WINDOW_DETAILS}
  `)
  .option('--mock <scene>', OPTION_HELP.mock)
  .option('--snapshot <path>', OPTION_HELP.snapshot)
  .option('--foreground', OPTION_HELP.foreground)
  .option('--background', OPTION_HELP.background)
  .option('--permissions', 'Show the permissions checklist, even if access is already allowed. Only user clicks request dialogs')
  .option('--xctest', 'Also show the choice between Bluetooth and XCTest control. Shown anyway for iPhones with Developer Mode on. Only when the user asks for XCTest')
  .example('ghosthand setup')
  .example('ghosthand setup --foreground --mock pair --snapshot pair.png')
  .allowUnknownOptions()
  .action(() => inApp('setup'))

cli
  .command('setup status', dedent`
    Read setup readiness as JSON, including missing permissions and disconnected phones; no lease needed

    Open setup once, then poll this command every 2 seconds while the user follows the app.
    Returns ready, next (the step the window shows, one sentence for the user), device
    (selected USB id) and overview (permissions and each phone's step).
    Missing permissions, no phone, and incomplete setup are normal JSON results, not errors.
    - ready is true only when the Mac is signed in (overview.account.state signed-in),
      Camera is allowed and one selected iPhone is unlocked,
      present in USB capture, and connected over Bluetooth. AssistiveTouch may be off;
      acquire turns it on. This check does not acquire a lease or send input.
    - With several iPhones, pass --device. Missing or ambiguous selection returns ready false;
      never continue on a different ready phone. Once a phone is selected, use its device id
      on later polls so a cable change cannot switch your target. When ready, acquire
      that phone with its captureId from overview (the id shown by list).
    - All actions in the Ghosthand app window are user-only. Agents must not interact with the window or complete setup for the user. Poll \`ghosthand setup status\` (MCP: setup-status) every 2 seconds until ready is true (remote MCP at ghosthand.dev/mcp: every 10 seconds). Its \`next\` is the step the window shows: tell it to the user when it changes (a remote user may not look at the Mac). Pass --device (MCP: device) for the intended iPhone if known or if several are connected; use the returned device id on later polls. When ready, acquire that phone using its captureId from overview. Wait while the user completes setup, then continue automatically when ready. Do not reopen setup, request permissions, or retry input while waiting. If setup is still incomplete after 10 minutes, report the current status instead of retrying forever.
    - This Mac only: setup of an iPhone on another Mac happens on that Mac.
  `)
  .option('-d, --device <id>', 'USB id, capture id or exact name of the intended iPhone; required when several are connected')
  .example('ghosthand setup status')
  .example('ghosthand setup status --device "iPhone XR"')
  .action(async (options, { console }) => {
    requireMac('setup status')
    const status = await ok(api.getSetupStatus({ client: await localClient(), query: { device: options.device } }))
    console.log(JSON.stringify(status, null, 2))
  })

cli.section('Account')

cli
  .command('account', dedent`
    Show this Mac's ghosthand.dev account: who is signed in, the plan, and the subscribe link

    Every lease needs a signed-in account. Free for one iPhone; Pro is $99/month per Mac
    for more iPhones and the daemon source. Only acquire and wait check it; a lease that
    runs is never stopped. People (preview, Take Control) are never limited.
    - signed out: run \`ghosthand setup\`. Tell the user to complete setup in its small
      window; do not interact with it. Poll \`setup status\` until ready.
    - another iPhone than the plan covers: acquire fails with subscription-required.
      Show the user the subscribe and dashboard links, then acquire again after they
      change the plan. Never retry in a loop.
    - Asks ghosthand.dev once per call (GHOSTHAND_SERVER at daemon start overrides it).
    ${REMOTE_MCP_DETAILS}
  `)
  .example('ghosthand account')
  .action(async (options, { console }) => {
    if (isLocal()) return console.log(accountLines(await ok(api.getAccount({ client: await localClient() }))))
    type Remote = { email: string; plan: 'free' | 'pro'; paidMacs: number; sourceAccess: boolean; notice?: string; subscribeUrl: string; dashboardUrl: string }
    const a = (await (await serverFetch({ path: '/api/cli/account' })).json()) as Remote
    console.log(accountLines({ ...a, state: 'signed-in', server: server() } satisfies T.Account))
  })

cli
  .command('account login', dedent`
    Sign in to ghosthand.dev: prints a page and a code for a person to approve in any browser

    Prints the sign-in page and the code it shows, and waits until a person opens the page in
    a browser and approves or denies. It never opens the browser itself.
    - On a Mac the daemon signs in (agents run \`ghosthand setup\` instead: the setup window has a
      Sign in button). The daemon checks the server itself, so Ctrl-C does not stop the
      sign-in. Signing in also lets this Mac's CLI use the iPhones of the account's other Macs.
    - On Linux or Windows this is the only sign-in. Agents run it and give the user the page
      and the code. Then \`list\` shows the iPhones of the account, on every signed-in Mac.
      Scripts can set GHOSTHAND_TOKEN instead.
  `)
  .example('ghosthand account login')
  .action(async (options, { console }) => {
    console.log(isLocal() ? await localLogin() : await remoteLogin())
  })

cli
  .command('account logout', dedent`
    Sign this Mac out of ghosthand.dev; leases fail until it signs in again
  `)
  .example('ghosthand account logout')
  .action(async (options, { console }) => {
    if (isLocal()) return console.log((await ok(api.logout({ client: await localClient() }))).message)
    if (!savedAccount()) return console.log(`not signed in to ${server()}`)
    // A session revoked already (dashboard) is forgotten here anyway.
    await serverFetch({ path: '/api/cli/logout', method: 'POST' }).catch((error: Error) => stderrLog(`could not revoke the session: ${error.message}`))
    saveAccount(undefined)
    console.log(`signed out of ${server()}`)
  })

cli.section('Tunnel')

cli
  .command('tunnel url', dedent`
    Print this Mac's tunnel URL, to call the HTTP API from a script (curl, Linux). --new-token also creates the API token

    While this Mac is signed in, the daemon keeps a connection to ghosthand.dev. The URL
    is https://ghosthand.dev/macs/<mac>: the same API as the local socket (openapi.yaml)
    plus an API token. It stays the same while the Mac keeps its name and session.
    - For scripts: curl with \`Authorization: Bearer <token>\`. The ghosthand CLI does not
      need it: on another Mac, sign that Mac in and \`list\` shows this Mac's iPhones.
    - A token works for every Mac of the account and is shown once. Store it like a password.
      Revoke it with \`ghosthand tunnel revoke <id>\` (the id goes to stderr).
    - Through the tunnel a request body is at most 20 MB, and acquire returns leases like
      \`studio:42\` (the plain \`42\` works too, on its own Mac's URL).
    - Signed out or connecting: run \`ghosthand setup\` or try again in a few seconds.
  `)
  .usage('tunnel url [--new-token] [--name <label>]')
  .option('--new-token', 'Create an API token and print `export GHOSTHAND_URL=...` and `export GHOSTHAND_TOKEN=...`')
  .option('--name <label>', 'With --new-token: a label to recognise the token (default: tunnel-token)')
  .example('ghosthand tunnel url')
  .example('ghosthand tunnel url --new-token --name ci  # copy the two export lines to the script\'s computer')
  .action(async (options, { console }) => {
    requireMac('tunnel url')
    const client = await localClient()
    let url: string | undefined
    const deadline = Date.now() + TUNNEL_WAIT_MS
    while (!url && Date.now() < deadline) {
      url = (await ok(api.getDaemon({ client }))).listen.tunnel?.url
      if (!url) await sleep(LOGIN_POLL_MS)
    }
    if (!url) {
      throw new UserError('the tunnel is not connected: this Mac is signed out, or the daemon is still connecting. Run `ghosthand setup` if signed out, else try again in a few seconds. See `ghosthand daemon status`')
    }
    if (!options.newToken) return console.log(url)
    const token = await ok(api.createTunnelToken({ client, body: { name: options.name || 'tunnel-token' } }))
    stderrLog(`token ${token.id} (${token.name}) created; revoke it with \`ghosthand tunnel revoke ${token.id}\``)
    console.log(`export GHOSTHAND_URL=${shellQuoted(url)}`)
    console.log(`export GHOSTHAND_TOKEN=${shellQuoted(token.token)}`)
  })

cli
  .command('tunnel revoke <id>', dedent`
    Revoke an API token made with \`tunnel url --new-token\`; scripts that use it get 401
  `)
  .example('ghosthand tunnel revoke 01K7Q2')
  .action(async (id, options, { console }) => {
    requireMac('tunnel revoke')
    console.log((await ok(api.revokeTunnelToken({ client: await localClient(), path: { id } }))).message)
  })

cli.section('Daemon')

cli
  .command('daemon start', dedent`
    Start the background daemon. Other commands start it on demand

    ${REMOTE_MCP_DETAILS}
  `)
  .example('ghosthand daemon start')
  .action(() => inApp('daemon start'))

cli
  .command('daemon stop', dedent`
    Stop the daemon
  `)
  .example('ghosthand daemon stop')
  .action(() => inApp('daemon stop'))

cli
  .command('daemon restart', dedent`
    Restart the daemon

    - The daemon restarts on ~/Applications/Ghosthand.app. A CLI that is a newer build installs
      itself there first, so \`npx ghosthand@latest daemon restart\` also updates it; an older CLI
      never downgrades it. Leases stay valid (state.db); running commands get 2 s to finish.
    - After a restart, macOS screen capture needs about 5 s, sometimes over a minute:
      screenshots fail with no-frame or no-device until then. Ask before restarting while
      another agent holds a lease.
    - You rarely need it: when the installed app is a newer build than the daemon (an update
      from npm or the installer, or a rebuild), the daemon restarts on it by itself, but only
      when no lease is active. Until then commands use the running daemon.
    - Older daemons without safe restart support are not upgraded automatically. After
      agents finish, run \`ghosthand daemon stop\`, then \`ghosthand daemon start\`.
    - If the daemon comes back on another build than the installed app, it is stopped and
      started again.
    - A daemon that does not answer in 10 s is stopped (SIGTERM, then SIGKILL) and started again.
  `)
  .example('ghosthand daemon restart')
  .action(() => inApp('daemon restart'))

cli
  .command('daemon status', dedent`
    Show daemon state, listeners, Bluetooth state and the log path

    - When a command fails without a clear reason, read the daemon log:
      \`tail -n 100 ~/.ghosthand/daemon.log\`. Lines start with a UTC timestamp.
  `)
  .example('ghosthand daemon status')
  .action(() => inApp('daemon status'))

cli
  .command('daemon update', dedent`
    Install the latest release now, or turn auto-update on or off

    - Auto-update is on by default, for the installer and for npm: the daemon checks
      https://ghosthand.dev/releases/latest.json every hour, downloads a newer notarized
      Ghosthand.app, checks its Developer ID and Gatekeeper, and installs it in
      ~/Applications. It never installs while a lease is active and never downgrades.
      The daemon then restarts on it once no lease is active.
    - A local build in ~/Applications (\`build.ts --dev\`) is never replaced by itself.
    - Without --auto: checks now and installs a newer build, also with auto-update off.
    - \`ghosthand daemon status\` shows the update state.
  `)
  .usage('daemon update [--auto <on|off>]')
  .option('--auto <on|off>', 'Only save the setting: off stops the daemon from installing new releases by itself')
  .example('ghosthand daemon update')
  .example('ghosthand daemon update --auto off')
  .action(() => inApp('daemon update'))

cli.section('Virtual iPhones')

cli
  .command('virtual create', dedent`
    Create a virtual iPhone on this Mac. Answers at once; \`list\` shows its progress, then the phone

    A virtual iPhone runs iOS on this Mac, with no cable and no Bluetooth. Once \`list\` shows
    it as \`(virtual)\`, it works like a USB iPhone: \`acquire -d <id>\`, then the same commands.
    ${VIRTUAL_IPHONE_DETAILS}
    - Progress: while it is made, \`list\` prints a warning line for it, e.g. "Test iPhone
      (vm-1a2b3c4d) is being created: downloading 4.1 of 11.5 GB". Poll \`list\` every 30
      seconds. Never create again while one runs: that makes a second phone. A failed create
      is a warning line too; then create again (the download resumes).
    - The first create on a Mac downloads the phone template, about 12 GB (about 15 minutes at
      100 Mbit/s), and needs about 50 GB of free disk. Later creates download nothing and take
      about a minute. A daemon restart continues a create.
    - The add-on is checked first, so a Mac without it downloads nothing. A note about a
      free trial goes to the user.
  `)
  .option('--name <name>', 'Its name, e.g. "Test iPhone" (default: Virtual iPhone <n>)')
  .example('ghosthand virtual create --name "Test iPhone"')
  .action(async (options, { console }) => {
    requireMac('virtual create')
    const created = await ok(api.createVirtualIPhone({ client: await localClient(), body: { name: options.name } }))
    console.log(virtualCreateLines(created))
  })

cli
  .command('virtual start <phone>', dedent`
    Start a stopped virtual iPhone of this Mac. \`acquire\` also starts it

    Answers once it is ready: about a second after \`virtual stop\` saved its state, about a
    minute after a shutdown. Needs the virtual iPhone add-on, like \`acquire\`. Refused while
    a lease holds it.
    ${VIRTUAL_IPHONE_DETAILS}
  `)
  .example('ghosthand virtual start vm-1a2b3c4d')
  .action(async (phone, options, { console }) => {
    requireMac('virtual start')
    const { response } = await okResponse(api.startVirtualIPhone({ client: await localClient(), path: { phone }, ...streamed }))
    console.log((await streamResult<T.Message>(response)).message)
  })

cli
  .command('virtual stop <phone>', dedent`
    Stop a virtual iPhone of this Mac to free its memory; its apps and data stay

    Saves its state first (about 3 s, about 2 GB of disk until the next start), so
    \`virtual start\` or \`acquire\` continues it in about a second, with the same apps open.
    With --shutdown, or when the disk is short, it shuts down instead and the next start boots
    it (about a minute): use it when the phone misbehaves and should start fresh.
    Refused while a lease holds it (\`device-leased\`): release it first. Under a lease,
    \`lock\` only pauses it.
  `)
  .option('--shutdown', 'Shut it down instead of saving its state; the next start boots it')
  .example('ghosthand virtual stop vm-1a2b3c4d')
  .example('ghosthand virtual stop vm-1a2b3c4d --shutdown')
  .action(async (phone, options, { console }) => {
    requireMac('virtual stop')
    const query = { shutdown: options.shutdown === true }
    console.log((await ok(api.stopVirtualIPhone({ client: await localClient(), path: { phone }, query }))).message)
  })

cli
  .command('virtual delete <phone>', dedent`
    Delete a virtual iPhone of this Mac and all its data. Cannot be undone

    Ask the user before deleting a phone you did not create in this task. Refused while a
    lease holds it. Also stops a create that still runs; its template download stays for a
    day, for the next create.
  `)
  .example('ghosthand virtual delete vm-1a2b3c4d')
  .action(async (phone, options, { console }) => {
    requireMac('virtual delete')
    console.log((await ok(api.deleteVirtualIPhone({ client: await localClient(), path: { phone } }))).message)
  })

export default cli
