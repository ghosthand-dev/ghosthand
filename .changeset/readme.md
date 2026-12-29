# Changesets

This folder contains **pending release notes**. Each `.md` file describes one user-facing change that ships in the next release. At release time the files become the next `## <version>` section of the root `CHANGELOG.md` and are deleted.

```md
---
'ghosthand': patch
---

Taps land on the right spot in landscape apps.

Fixes #6
```

## What to put here

- **User-facing changes only**: what a person or an agent that uses ghosthand sees. A new command or flag, a fixed bug, a changed limit, a faster action.
- **High level.** Say what changed and why it matters, in a few lines. No internals: no function names, protocols, file names or how the fix works. Details belong in `docs/` and in commit messages.
- One descriptive kebab-case file per logical change, for example `fix-taps-in-landscape-apps.md`.
- Read the pending files first. Update the file for the same change instead of adding a second one, and remove a file whose change no longer ships.
- `patch` for fixes, `minor` for new features, never `major`.
- The package is `ghosthand` for the CLI, the daemon and the Mac app (one release). Use `ghosthand-website` for changes people see only on ghosthand.dev.
- Present tense. Check the GitHub issues first; if the change fixes one, add `Fixes #123` on its own line.

## What not to put here

- Refactors, tests, docs-only edits, internal tooling, cloud host work that users do not see.
- Anything that shows private daemon or cloud code. This repo is public.
- Vague entries like "misc improvements".
- Do not edit `CHANGELOG.md` directly, and do not run the changeset CLI: write the file by hand.
