// The ghosthand CLI on every OS. Commands are goke definitions (lease-, phone- and
// mac-commands.ts); their help text is also the MCP manual: scripts/generate-manual.ts writes
// it into the daemon as Swift constants, so CLI and MCP agents read the same rules.
//
//   cli.ts ──> lease-commands.ts  list, acquire, wait, release
//          ├─> phone-commands.ts  screen, input, task, files, photos, apps (need -l)
//          └─> mac-commands.ts    account, tunnel, setup, dashboard, daemon
//                 every command ──> client.ts ──> local daemon (macOS) | ghosthand.dev (elsewhere)
import { colors, goke } from 'goke'
import { isLocal, MCP_DOCS_URL, MCP_URL, server, version } from './client.ts'
import { AGENT_LOOP, LEASE_HELP } from './manual.ts'
import leaseCommands from './lease-commands.ts'
import macCommands from './mac-commands.ts'
import phoneCommands from './phone-commands.ts'

export const cli = goke('ghosthand')
  .option('-l, --lease <id>', LEASE_HELP)
  .use((options) => {
    // Commands read the lease from one place: -l wins over an exported GHOSTHAND_LEASE.
    if (options.lease) process.env.GHOSTHAND_LEASE = options.lease
  })
  .use(leaseCommands)
  .use(phoneCommands)
  .use(macCommands)

/** Without Ghosthand.app: what reaches what, before the command list. */
function remoteNote(): string {
  return [
    `This computer has no Ghosthand.app: commands go through ${server()} to your cloud iPhones and to the`,
    'iPhones of your signed-in Macs. Sign in once with `ghosthand account login` (a person approves it in a browser).',
    'Leases name their Mac (cloud:3, studio:42). setup, dashboard and daemon need a Mac. MCP clients can use',
    `the remote MCP ${MCP_URL} instead (${MCP_DOCS_URL}).`,
  ].join('\n')
}

/** Root help: one line per command (its first line), then the agent loop rules. Command help is goke's. */
cli.help((sections) => {
  const commands = sections.find((s) => s.title === 'Commands')
  if (!commands) return sections
  const visible = cli.commands.filter((c) => c.name && !c._hidden)
  const width = Math.max(...visible.map((c) => c.rawName.length)) + 2
  let section: string | undefined
  const rows: string[] = []
  for (const command of visible) {
    if (command.helpSection !== section) {
      section = command.helpSection
      rows.push('', `  ${colors.bold(colors.blue(`${section}:`))}`)
    }
    rows.push(`  ${command.rawName.padEnd(width)}${command.description.split('\n')[0]}`)
  }
  commands.body = rows.slice(1).join('\n')
  const intro = isLocal() ? [] : [{ body: remoteNote() }]
  const usage = sections.indexOf(commands)
  const mcp = { body: `MCP: add ${MCP_URL} as a remote MCP server in Claude, Cursor or opencode (${MCP_DOCS_URL})` }
  return [...sections.slice(0, usage), ...intro, commands, { body: AGENT_LOOP }, ...sections.slice(usage + 1), mcp]
})
cli.version(version)
cli.completions()

