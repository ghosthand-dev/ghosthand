import { expect, test } from 'vitest'
import { deviceGroups, type MacInput } from './devices-view.ts'

test('virtual iPhones: stopped, starting under a lease, running, on an offline Mac', () => {
  const lease = { label: 'agent', reason: 'test', acquiredAt: '2026-12-21T10:00:00Z', lastUsedAt: '2026-12-21T10:00:00Z', expiresAt: '2026-12-21T11:00:00Z' }
  const phone = (id: string, running: boolean, leased = false) => ({
    id, captureId: id, name: id, control: 'virtual' as const, step: 'ready' as const, running, waiting: [], lease: leased ? lease : undefined,
  })
  const mac = (online: boolean, phones: MacInput['phones']): MacInput => ({ slug: online ? 'studio' : 'laptop', name: online ? 'Studio' : 'Laptop', online, preview: true, phones })
  const groups = deviceGroups({ macs: [mac(true, [phone('vm-stopped', false), phone('vm-starting', false, true), phone('vm-running', true)]), mac(false, [phone('vm-away', true)])], cloud: [] })
  const rows = groups.flatMap((group) => group.rows.map((row) => `${group.key}/${row.id}: ${row.state} | ${row.blocked ? `${row.blocked.state} "${row.blocked.detail}"` : 'live'} | ${row.ids.map((id) => id.label).join(', ')}`))
  expect('\n' + rows.join('\n')).toMatchInlineSnapshot(`
    "
    studio/vm-stopped: stopped | stopped "Starts when an agent acquires it." | Phone id
    studio/vm-starting: in-use | connecting "Starting" | Phone id
    studio/vm-running: ready | live | Phone id
    laptop/vm-away: offline | mac-offline "Wake Laptop and open Ghosthand on it." | Phone id"
  `)
})
