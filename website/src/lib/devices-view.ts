// The Devices tab as plain values: every iPhone of the account, grouped like the Mac app's
// control plane (one group per Mac, then Cloud), with the state word, the setup step to do and
// why its live screen cannot open right now. Pure: server.tsx loads the inputs, devices-page.tsx
// renders the result, live-screen.tsx streams the selected phone.
//
//   hub.devices() (stored phone lists) ─┐
//                                        ├──> deviceGroups() ──> DeviceGroup[] ──> selectDevice(?phone=)
//   cloud listDevices() ────────────────┘

import type { components } from '../generated/daemon-api.ts'
import type { PreviewState } from './preview-protocol.ts'

type PhoneStatus = components['schemas']['PhoneStatus']
type Step = PhoneStatus['step']
export type BluetoothState = components['schemas']['BluetoothLink']['state']

/** A Mac from GhosthandHub.devices(); `phones` are the daemon's PhoneStatus, stored as sent. */
export type MacInput = { slug: string; name: string; online: boolean; preview: boolean; phones: PhoneStatus[] }
/** A cloud phone from cloud/api.ts listDevices(). */
export type CloudInput = {
  phoneId: string
  name: string
  allowed: boolean
  online: boolean
  state: 'stopped' | 'starting' | 'running' | 'stopping'
  /** Paid, but its machine is not ready yet (cloud/fleet.ts). */
  provisioning?: CloudProvisioning
  lease?: Lease
  model: string
  modelName: string
  iosVersion: string
}

export type CloudProvisioning = 'queued' | 'preparing'

export const CLOUD_SOURCE = 'cloud'

/** What a person reads about a paid cloud iPhone that is not ready yet. Same words in the CLI and MCP. */
export const PROVISIONING_DETAIL: Record<CloudProvisioning, string> = {
  queued: 'Setup may take a few days. We’ll email you when your iPhone is ready.',
  preparing: 'Setup is in progress. We’ll email you when your iPhone is ready.',
}

/** The Mac app's words (control-plane.swift PhoneState), plus the states of Macs and cloud phones. */
export type DeviceState = 'in-use' | 'ready' | 'locked' | 'connecting' | 'starting' | 'needs-setup' | 'offline' | 'stopped' | 'not-allowed' | 'preparing'

export const STATE_LABEL: Record<DeviceState, string> = {
  'in-use': 'In use',
  ready: 'Ready',
  locked: 'Locked',
  connecting: 'Connecting',
  starting: 'Starting',
  'needs-setup': 'Needs setup',
  offline: 'Offline',
  stopped: 'Stopped',
  'not-allowed': 'Not allowed',
  preparing: 'Setting up',
}

export const STATE_DOT: Record<DeviceState, string> = {
  'in-use': 'bg-blue-500',
  ready: 'bg-emerald-500',
  locked: 'bg-orange-500',
  connecting: 'bg-yellow-400',
  starting: 'bg-yellow-400',
  'needs-setup': 'bg-red-500',
  offline: 'bg-muted-foreground/40',
  stopped: 'bg-muted-foreground/40',
  'not-allowed': 'bg-red-500',
  preparing: 'bg-yellow-400',
}

/** Who holds the phone, times in ms since epoch. */
export type Lease = { label?: string; reason: string; acquiredAt: number; lastUsedAt: number; lastCommand?: string; expiresAt: number }

/** Why the live screen cannot open now: shown as its overlay, and no stream is opened. */
export type Blocked = { state: PreviewState; detail: string }

export type Connection =
  | { kind: 'mac'; macName: string; slug: string; online: boolean; control: PhoneStatus['control']; bluetooth?: BluetoothState; running?: boolean }
  | { kind: 'cloud'; online: boolean; power: CloudInput['state']; provisioning?: CloudProvisioning }

export type DeviceRow = {
  /** `<source>:<id>`, the `phone` query of the page. */
  key: string
  source: string
  id: string
  name: string
  state: DeviceState
  /** Second line of the list row: the lease's task, else the state. */
  subtitle: string
  model?: string
  modelName?: string
  iosVersion?: string
  lease?: Lease
  waiting: { label?: string; reason: string; since: number }[]
  /** The setup step a person must do, when there is one. */
  todo?: string
  blocked?: Blocked
  connection: Connection
  ids: { label: string; value: string }[]
  homeButton: boolean
}

export type DeviceGroup = { key: string; kind: 'mac' | 'cloud'; name: string; slug?: string; online: boolean; note?: string; rows: DeviceRow[] }

/** Product types with a Home button: 16:9 screens with square corners. */
const HOME_BUTTON_MODELS = new Set([
  'iPhone8,1', 'iPhone8,2', 'iPhone8,4', 'iPhone9,1', 'iPhone9,2', 'iPhone9,3', 'iPhone9,4',
  'iPhone10,1', 'iPhone10,2', 'iPhone10,4', 'iPhone10,5', 'iPhone12,8', 'iPhone14,6',
])

export function hasHomeButton(model: string | undefined): boolean {
  return HOME_BUTTON_MODELS.has(model ?? '')
}

/** What a person does for each setup step. `unlock` and `ready` have none. */
const STEP_TODO: Partial<Record<Step, string>> = {
  trust: 'Unlock the iPhone and tap Trust, so the Mac can read its screen.',
  usbUnreadable: 'The Mac cannot read this iPhone over USB. Unplug the cable and plug it in again.',
  bluetoothUnavailable: 'Bluetooth is not ready on the Mac. Open Ghosthand on the Mac for the next step.',
  pair: 'Pair the Mac in the iPhone\'s Settings > Bluetooth. If the Mac is not listed, turn Bluetooth off and on again on the iPhone.',
  connecting: 'The Bluetooth link is down. Turn on Bluetooth on the iPhone and keep it near the Mac.',
  developerMode: 'Turn on Developer Mode in the iPhone\'s Settings > Privacy & Security.',
  xctestStarting: 'The XCTest runner is starting. The first build takes 1 to 3 minutes.',
  xctestFailed: 'The XCTest runner did not start. Open Ghosthand on the Mac for the cause.',
}

function stepState(step: Step): DeviceState {
  if (step === 'ready') return 'ready'
  if (step === 'unlock') return 'locked'
  if (step === 'connecting' || step === 'xctestStarting') return 'connecting'
  return 'needs-setup'
}

function time(iso: string): number {
  return new Date(iso).getTime()
}

function macRow({ mac, phone }: { mac: MacInput; phone: PhoneStatus }): DeviceRow {
  const lease: Lease | undefined = phone.lease && {
    label: phone.lease.label,
    reason: phone.lease.reason,
    acquiredAt: time(phone.lease.acquiredAt),
    lastUsedAt: time(phone.lease.lastUsedAt),
    lastCommand: phone.lease.lastCommand,
    expiresAt: time(phone.lease.expiresAt),
  }
  // A stopped virtual iPhone is like a stopped cloud iPhone: a viewer never starts it.
  const stopped = phone.control === 'virtual' && phone.running === false
  const state: DeviceState = !mac.online ? 'offline' : lease ? 'in-use' : stopped ? 'stopped' : stepState(phone.step)
  const todo = STEP_TODO[phone.step]
  // Without Trust there is no USB screen at all; other steps still have one.
  const blocked: Blocked | undefined = !mac.online
    ? { state: 'mac-offline', detail: `Wake ${mac.name} and open Ghosthand on it.` }
    : !mac.preview
      ? { state: 'needs-update', detail: `Update ghosthand on ${mac.name} to watch its iPhones here: run npx ghosthand@latest setup on it.` }
      // Leased and still stopped: the acquire is booting it.
      : stopped ? (lease ? { state: 'connecting', detail: 'Starting' } : { state: 'stopped', detail: 'Starts when an agent acquires it.' })
        : phone.step === 'trust' ? { state: 'needs-setup', detail: todo! } : undefined
  return {
    key: `${mac.slug}:${phone.id}`,
    source: mac.slug,
    id: phone.id,
    name: phone.name,
    state,
    subtitle: lease?.reason ?? STATE_LABEL[state],
    model: phone.model,
    modelName: phone.modelName,
    iosVersion: phone.iosVersion,
    lease,
    waiting: phone.waiting.map((w) => ({ label: w.label, reason: w.reason, since: time(w.since) })),
    // The overlay already says it when the step blocks the screen.
    todo: mac.online && !lease && !blocked ? todo : undefined,
    blocked,
    connection: { kind: 'mac', macName: mac.name, slug: mac.slug, online: mac.online, control: phone.control, bluetooth: phone.bluetooth?.state, running: phone.running },
    // A virtual iPhone has one id: the daemon sends it as both id and capture id.
    ids: phone.control === 'virtual' ? [{ label: 'Phone id', value: phone.id }] : [
      { label: 'UDID', value: phone.id },
      ...(phone.captureId ? [{ label: 'Capture id', value: phone.captureId }] : []),
    ],
    homeButton: hasHomeButton(phone.model),
  }
}

function cloudState(phone: CloudInput): DeviceState {
  if (!phone.allowed) return 'not-allowed'
  if (phone.provisioning) return 'preparing'
  if (!phone.online) return 'offline'
  if (phone.lease) return 'in-use'
  if (phone.state === 'running') return 'ready'
  if (phone.state === 'starting') return 'starting'
  return 'stopped'
}

function cloudBlocked(phone: CloudInput): Blocked | undefined {
  if (!phone.allowed) return { state: 'not-allowed', detail: 'Its subscription ended. Renew it on the Overview tab to watch it again.' }
  if (phone.provisioning) return { state: 'unavailable', detail: PROVISIONING_DETAIL[phone.provisioning] }
  if (!phone.online) return { state: 'unavailable', detail: 'This cloud iPhone is offline right now. Try again later.' }
  if (phone.state === 'starting') return { state: 'connecting', detail: 'Starting' }
  if (phone.state !== 'running') return { state: 'stopped', detail: 'Starts when an agent acquires it.' }
  return undefined
}

function cloudRow(phone: CloudInput): DeviceRow {
  const state = cloudState(phone)
  return {
    key: `${CLOUD_SOURCE}:${phone.phoneId}`,
    source: CLOUD_SOURCE,
    id: phone.phoneId,
    name: phone.name,
    state,
    subtitle: phone.lease?.reason ?? STATE_LABEL[state],
    model: phone.model,
    modelName: phone.modelName,
    iosVersion: phone.iosVersion,
    lease: phone.lease,
    waiting: [],
    blocked: cloudBlocked(phone),
    connection: { kind: 'cloud', online: phone.online, power: phone.state, provisioning: phone.provisioning },
    ids: [{ label: 'Phone id', value: phone.phoneId }],
    homeButton: hasHomeButton(phone.model),
  }
}

/** One group per Mac (online first, then by name), then Cloud when the account has cloud phones. */
export function deviceGroups({ macs, cloud }: { macs: MacInput[]; cloud: CloudInput[] }): DeviceGroup[] {
  const sorted = [...macs].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name))
  const groups: DeviceGroup[] = sorted.map((mac) => ({
    key: mac.slug,
    kind: 'mac',
    name: mac.name,
    slug: mac.slug,
    online: mac.online,
    note: mac.online && !mac.preview ? 'Update ghosthand to watch' : undefined,
    rows: mac.phones.map((phone) => macRow({ mac, phone })),
  }))
  if (cloud.length) groups.push({ key: CLOUD_SOURCE, kind: 'cloud', name: 'Cloud', online: true, rows: cloud.map(cloudRow) })
  return groups
}

/** The phone of `?phone=<source>:<id>`, else the first phone. */
export function selectDevice({ groups, phone }: { groups: DeviceGroup[]; phone?: string }): DeviceRow | null {
  const rows = groups.flatMap((group) => group.rows)
  return rows.find((row) => row.key === phone) ?? rows[0] ?? null
}
