#!/usr/bin/env bun
import { $ } from 'bun'
import fs from 'node:fs/promises'
import path from 'node:path'

const root = path.resolve(import.meta.dir, '..')
const repositories = ['.', 'daemon', 'cloud', 'global-egress']
const rows: { repository: string; file: string; lines: number; boundary: string }[] = []

for (const repository of repositories) {
  console.error(`Inventory: ${repository}`)
  const directory = path.join(root, repository)
  const files = (await $`git -C ${directory} ls-files -z --cached --others --exclude-standard`.quiet().text())
    .split('\0').filter(Boolean)
  for (const file of new Set(files)) {
    const absolute = path.join(directory, file)
    const stat = await fs.lstat(absolute).catch(() => null)
    if (!stat?.isFile() || stat.size > 2 * 1024 * 1024) continue
    const extension = /\.(?:sh|bash|zsh)$/.test(file)
    if (!extension && !(stat.mode & 0o111)) continue
    const contents = await fs.readFile(absolute, 'utf8')
    const shebang = /^#![^\n]*(?:\b(?:bash|zsh)\b|\/sh\b)/.test(contents)
    if (!extension && !shebang) continue
    const boundary = file.startsWith('Research/Guest/Evidence/')
      ? 'Archived experiment evidence. Preserve original reproduction inputs.'
      : repository === 'global-egress'
        ? 'Maintained collector service. Build its runtime as a standalone executable.'
        : file.includes('/Build/')
          ? 'Build tool. Check Xcode callers and signing constraints.'
          : file.includes('/fixtures/')
            ? 'Executable test fixture. Convert its callers and test contract together.'
            : 'Maintained tool or test runner.'
    rows.push({ repository, file, lines: contents.split('\n').length - 1, boundary })
  }
}

console.log('# Shell script inventory\n')
console.log('Tracked and non-ignored source files only. Dependencies, build outputs, Git hooks, and vendor caches are not scanned.\n')
console.log(`Found ${rows.length} shell entry points across ${repositories.length} repositories.\n`)
console.log('| Repository | File | Lines | Boundary |')
console.log('|---|---|---:|---|')
for (const row of rows) {
  console.log(`| ${row.repository} | \`${row.file}\` | ${row.lines} | ${row.boundary} |`)
}
console.log('\n## Embedded entry points\n')
console.log('- Upstream build phases and scripts remain unchanged here. Their optional Bun conversion is isolated on refactor/upstream-shell-to-bun.')
console.log('- Fleet installation and launchd startup use the packaged standalone fleet-host executable. Worker Macs do not need an installed Bun interpreter.')
console.log('- The upstream SOCKS5 add-on remains unchanged. The collector compiles to its deployment target and does not need an installed Bun interpreter.')
console.log('- Shell programs inside Swift guest operations, Make recipes, CI run steps, documentation examples, and generated test fixtures require individual boundary review, not blind filename replacement.')
