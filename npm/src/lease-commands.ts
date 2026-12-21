// Finding iPhones and taking leases: list, acquire, wait, release. Locally the daemon lists
// every Mac of the account and forwards an acquire; remotely the CLI asks each Mac itself.
import { goke, UserError } from 'goke'
import dedent from 'string-dedent'
import * as api from './generated/daemon/sdk.gen.ts'
import type * as T from './generated/daemon/types.gen.ts'
import { isLocal, leaseClient, localClient, ok, okResponse, remoteClient, serverFetch, stderrLog, streamed, streamResult } from './client.ts'
import { describeLease, deviceListLines } from './output.ts'
import { OPTION_HELP } from './manual.ts'
import { number } from './phone-commands.ts'

const DEFAULT_IDLE_TIMEOUT_S = 600
const DEFAULT_WAIT_S = 600

/** Remote: the iPhones of each online Mac of the account, and the cloud iPhones (Mac `cloud`). */
async function remoteDevices(): Promise<{ mac: string; devices: T.Device[] }[]> {
  const { macs } = (await (await serverFetch({ path: '/macs' })).json()) as { macs: { slug: string; name: string; online: boolean }[] }
  for (const mac of macs.filter((m) => !m.online)) stderrLog(`mac ${mac.slug} (${mac.name}) is offline`)
  return Promise.all(macs.filter((m) => m.online).map(async ({ slug }) => {
    const result = await api.listDevices({ client: remoteClient(slug) })
    // A Mac without iPhones answers no-device: it is not listed, like on a Mac.
    if (result.error) {
      if (result.error.code !== 'no-device') stderrLog(`warning: mac ${slug}: ${result.error.detail ?? 'no answer'}`)
      return { mac: slug, devices: [] }
    }
    for (const warning of result.data.warnings ?? []) stderrLog(`warning: mac ${slug}: ${warning}`)
    return { mac: slug, devices: result.data.devices.map((d) => ({ ...d, mac: slug })) }
  }))
}

function noIphone(): UserError {
  return new UserError('no iPhone on this account. Connect one to a Mac with Ghosthand (https://ghosthand.dev/download)')
}

/** Remote acquire: `-d` (id or name) or the account's only iPhone, and its Mac. */
async function pickRemoteDevice(wanted: string | undefined): Promise<{ mac: string; device: T.Device }> {
  const found = (await remoteDevices()).flatMap(({ mac, devices }) => devices.map((device) => ({ mac, device })))
  if (!found.length) throw noIphone()
  const matches = wanted ? found.filter(({ device }) => device.id === wanted || device.name === wanted) : found
  if (matches.length === 1) return matches[0]!
  const choices = found.map(({ mac, device }) => `${device.id} "${device.name}" (mac ${mac})`).join(', ')
  if (!matches.length) throw new UserError(`no iPhone ${wanted} on this account. Pass -d with one of: ${choices}`)
  throw new UserError(`${matches.length} iPhones: pass -d with one of: ${choices}`)
}

/** acquire and wait: prints the lease id on stdout, everything else on stderr. */
async function acquire(options: { reason?: string; label?: string; idleTimeout?: string; device?: string; force?: boolean; waitSeconds?: number }) {
  const reason = options.reason?.trim()
  if (!reason) throw new UserError('--reason is required: say which task you need the iPhone for, e.g. --reason "reply to Anna in Messages"')
  const remote = isLocal() ? undefined : await pickRemoteDevice(options.device)
  const client = remote ? remoteClient(remote.mac) : await localClient()
  const body: T.AcquireLeaseRequest = {
    reason, label: options.label, device: remote?.device.id ?? options.device, mac: remote?.mac,
    idleTimeoutSeconds: number({ raw: options.idleTimeout, flag: 'idle-timeout' }) ?? DEFAULT_IDLE_TIMEOUT_S,
    force: Boolean(options.force), waitSeconds: options.waitSeconds,
  }
  const { response } = await okResponse(api.acquireLease({ client, body, ...streamed }))
  const lease = await streamResult<T.Lease>(response)
  if (lease.replaced) stderrLog(`took the iPhone from ${describeLease(lease.replaced)}`)
  if (lease.notice) stderrLog(lease.notice)
  const mac = lease.id.includes(':') ? ` on Mac ${lease.id.split(':')[0]}` : ''
  stderrLog(`leased ${lease.deviceName} (${lease.device})${mac}; ends after ${lease.idleTimeoutSeconds}s without a command`)
  stderrLog(`pass -l ${lease.id} to every command, e.g. \`ghosthand screenshot -l ${lease.id} -o s.png\`; end with \`ghosthand release -l ${lease.id}\``)
  return lease.id
}

const cli = goke()

cli.section('Leases')

cli
  .command('list', dedent`
    List iPhones on USB and virtual iPhones (this Mac and the account's other Macs), and the account's cloud iPhones

    Of real iPhones, only those on a USB cable are listed; a phone near the Mac over Bluetooth or
    Wi-Fi is not (macOS gives its screen only over USB). The iPhones are grouped by Mac,
    always under a \`mac <slug>:\` header (\`this Mac:\` while signed out). Each line:
      <id>  <name>  <model> iOS <version>  <phone number>  [locked]  (bluetooth <state>, <pointer> pointer)
    - id: stable on its Mac (same after rename, iOS update, cable replug). Pass it to \`acquire -d\`.
    - Cloud iPhones: virtual iPhones rented on https://ghosthand.dev/dashboard, listed under
      \`mac cloud:\`. They need no setup and no Mac. Their state ends the line:
      - \`(running)\`, \`(starting)\`: \`acquire\` takes it.
      - \`(stopped, starts on acquire)\`: \`acquire\` starts it first, which can take a minute.
      - \`(machine offline: try again later)\`: \`acquire\` fails until its machine is back.
      - \`[subscription ended: renew on the dashboard]\`: \`acquire\` fails until it is renewed.
    - Virtual iPhones: iOS running on a Mac (\`virtual create --help\`), listed under that Mac
      with \`(virtual)\`, or \`(virtual, stopped: starts on acquire)\`: \`acquire\` starts it
      first (about 30 s). One still being created is a warning line with its progress.
    - Other Macs: while this Mac is signed in, list also shows the iPhones of every other
      online Mac of the account. \`acquire -d <id>\` takes one on its Mac and prints a lease
      like studio:42; every command then works from here. \`daemon status\` shows this
      Mac's slug. A Mac that does not answer is a warning; a Mac without iPhones is not listed.
    - phone number: read from the SIM over USB. Missing without a SIM, but also when the
      carrier did not write it to the SIM: check \`ghosthand info\` for the SIM state.
    - [locked]: unlock with \`ghosthand unlock\` before screenshots or input.
    - The JSON \`assistiveTouch\` field says if AssistiveTouch is on. Off is normal: tap
      and swipe turn it on by themselves.
    - bluetooth connected: input works.
    - bluetooth disconnected: paired; the Mac reconnects it in about 2 s. If it stays so,
      Bluetooth is off on the iPhone or it is out of range: tell the user to turn it on.
    - bluetooth not paired: the next input command waits while the user pairs the Mac
      from iPhone Settings > Bluetooth (tap the Mac's name, then Pair). If the Mac is not
      listed, turn Bluetooth off and on again on the iPhone.
    - pointer: absolute, or relative when the first tap proved absolute does not move
      the pointer (seen on iOS 15 over BLE). Shown after the first tap.
    - (xctest <state>) instead of bluetooth: the iPhone uses XCTest mode (\`control --help\`).
      stopped: the next command starts the runner (about 15 s); failed: see \`control -l <id>\`.
    - Names do not matter: each screen is matched to its USB iPhone once and saved.
      Only several new iPhones with one name, plugged in together, cannot be matched:
      list warns. Plug them in one at a time once.
    When no phone is found, the error says why per phone: not on USB, not trusted
    (unlock it and tap Trust), or locked.
    - Warning "macOS screen capture does not list it": a trusted iPhone was locked or
      untrusted when plugged in. Tell the user to replug its cable. Without a person,
      \`ghosthand daemon restart\` also fixes it (all screen capture stops for a few seconds).
    - No iPhone listed, or one that is not trusted or paired: run \`ghosthand setup\` once.
      Tell the user to complete setup in the small Ghosthand window. Do not interact
      with it. Poll \`ghosthand setup status\` every 2 seconds until ready is true.
      Continue automatically; do not reopen setup or retry input.
  `)
  .example('ghosthand list')
  .action(async (options, { console }) => {
    if (!isLocal()) {
      const all = (await remoteDevices()).filter((m) => m.devices.length)
      if (!all.length) throw noIphone()
      console.log(deviceListLines(all.flatMap((m) => m.devices)))
      return
    }
    const result = await ok(api.listDevices({ client: await localClient() }))
    for (const warning of result.warnings ?? []) process.stderr.write(`warning: ${warning}\n`)
    // Empty only while a virtual iPhone is being created (a warning); the daemon's MCP says the same.
    console.log(result.devices.length ? deviceListLines(result.devices) : 'no iPhone')
  })

cli
  .command('acquire', dedent`
    Take exclusive use of an iPhone for a task. Prints a short lease id; pass it explicitly with -l to every other command

    Every command that uses an iPhone (screenshot, screentext, tap, hold, swipe, key, mute,
    unmute, type, unlock, lock, wake, record start, record stop, assistivetouch, rename, forget, control, random,
    file, photo, app, info, logs, restart, shutdown) needs a lease and runs on its
    iPhone; list and \`random list\` do not. -d picks the iPhone here only.
    - Always pass --reason with the task you need the iPhone for. Other agents read it
      to decide if they wait or give up.
    - stdout is only the lease ID with the Mac of the iPhone, e.g. studio:42 (\`42\` only
      while this Mac is signed out). Pass it exactly so on every device command.
      Tool-call environments may not persist. Do not rely on an exported lease.
    - The ID works from every Mac of the account: for an iPhone on another Mac (see
      \`list\`), this Mac's daemon sends each command there through ghosthand.dev.
      Without -d, a Mac with no iPhone takes the account's only one.
    - IDs increase in state.db and are never reused there. Do not delete or restore
      state.db: that resets the counter. --label is only display text, not proof of
      ownership; acquiring again with the same label does not resume an active lease.
    - Lease numbers are not authentication. The tunnel needs an account token.
    - The lease ends by itself after --idle-timeout seconds without a command, so a
      crashed agent never blocks the phone. Run \`ghosthand release -l studio:42\` when done.
    - The first tap or swipe turns AssistiveTouch on over USB (the pointer) if it is
      off; release then turns it off again. If it was on, it stays on.
    - Busy: acquire fails at once and shows the label, its reason, when it was
      acquired and its last command. Read them, then decide: give up or tell the user
      the iPhone is busy, or run \`ghosthand wait\` to wait for it.
    - Use --force only when that lease is stale (its holder is gone); the old holder's
      next command then fails. After --force, take a screenshot first.
    - Plan: the free plan covers one iPhone; Pro covers every iPhone on each paid Mac.
      subscription-required: show the user the links in the error and stop; never retry
      in a loop. tunnel-offline: ghosthand.dev is unreachable and this iPhone was not
      checked recently; check the internet connection, then acquire again.
  `)
  .usage('acquire --reason <task>')
  .option('--reason <task>', OPTION_HELP.reason)
  .option('--label <text>', OPTION_HELP.label)
  .option('--idle-timeout <s>', OPTION_HELP.idleTimeout)
  .option('-d, --device <id>', OPTION_HELP.device)
  .option('--force', 'End another lease on the iPhone and take it')
  .example('ghosthand acquire -d 7EF219AD-69B4-423E-B8C4-4F4A6140822F --label ses_123 --reason "reply to Anna in Messages"  # prints e.g. studio:42')
  .example('ghosthand screenshot -l studio:42 -o s.png')
  .action(async (options, { console }) => {
    console.log(await acquire(options))
  })

cli
  .command('wait', dedent`
    Wait until another lease on the iPhone ends, then acquire it. Use only after \`acquire\` said it is busy and you decided to wait

    Prints the lease id like \`acquire\`. Retries every second (no queue order).
    - Run \`acquire\` first and read who holds the iPhone and why. Wait only when your
      task can wait; otherwise give up or tell the user the iPhone is busy.
    - On timeout it fails with the current lease's label and reason. Do not loop on wait.
    - After wait, take a screenshot first: someone else used the phone.
  `)
  .usage('wait --reason <task>')
  .option('--reason <task>', OPTION_HELP.reason)
  .option('--label <text>', OPTION_HELP.label)
  .option('--idle-timeout <s>', OPTION_HELP.idleTimeout)
  .option('-d, --device <id>', OPTION_HELP.device)
  .option('--timeout <s>', 'Give up after this long, 1-3600 (default: 600)')
  .example('ghosthand wait -d 7EF219AD-69B4-423E-B8C4-4F4A6140822F --label ses_123 --reason "reply to Anna in Messages" --timeout 600  # prints e.g. 43')
  .action(async (options, { console }) => {
    const waitSeconds = number({ raw: options.timeout, flag: 'timeout' }) ?? DEFAULT_WAIT_S
    console.log(await acquire({ ...options, force: false, waitSeconds }))
  })

cli
  .command('release', dedent`
    End the lease from -l or GHOSTHAND_LEASE, so another client can acquire the iPhone

    Waits for a running command of the lease to finish, then ends it.
    - Turns AssistiveTouch off only when ghosthand turned it on (it was off before).
      AssistiveTouch that was on before the lease stays on.
    - A lease that ends by its idle timeout does the same, a few seconds later.
    - The output says "AssistiveTouch turned off" when it did. An iPhone not on USB
      is turned off later, when it is plugged in again with no lease.
  `)
  .example('ghosthand release -l 42')
  .action(async (options, { console }) => {
    const { client, lease } = await leaseClient()
    console.log((await ok(api.releaseLease({ client, path: { lease } }))).message)
  })

export default cli
