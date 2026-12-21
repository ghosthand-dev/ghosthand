---
$schema: https://holocron.so/frontmatter.json
title: "ghosthand virtual create"
sidebarTitle: "virtual create"
description: "Create a virtual iPhone on this Mac. Answers at once; `list` shows its progress, then the phone"
---

## Usage

```bash
ghosthand virtual create
```

## Options

| Option | Description |
| --- | --- |
| `--name <name>` | Its name, e.g. "Test iPhone" (default: Virtual iPhone &lt;n&gt;) |

Also takes the [global options](/docs/cli/overview#global-options).

## Details

A virtual iPhone runs iOS on this Mac, with no cable and no Bluetooth. Once `list` shows
it as `(virtual)`, it works like a USB iPhone: `acquire -d <id>`, then the same commands.
- Needs the virtual iPhone add-on on ghosthand.dev; a first subscription starts with a
  free trial. Without it: subscription-required with the links. Show them to the user and
  try again after they subscribe; never retry in a loop.
- Needs a Mac with Apple silicon M3 or later and macOS 15.2 or later. Else:
  unsupported-in-mode with the reason. Use another Mac of the account, or an iPhone on USB.
- Each running virtual iPhone takes about 3 GB of memory, at most half of the Mac's.
  One too many, or too little free disk: daemon-busy with the reason. Stop one with
  `virtual stop`, or tell the user to free disk space.
- Apps: install them with the App Store app on the virtual iPhone (ghosthand's catalog,
  not Apple's): search, open the app's page, tap Get.
- Not on virtual iPhones: `logs`, `assistivetouch`, `rename`, `forget`, media keys and
  `unmute`. `control` prints `virtual` and cannot change it.
- Over MCP, pass mac to pick the Mac. A virtual iPhone stays on the Mac that made it.
- Progress: while it is made, `list` prints a warning line for it, e.g. "Test iPhone
  (vm-1a2b3c4d) is being created: downloading 4.1 of 11.5 GB". Poll `list` every 30
  seconds. Never create again while one runs: that makes a second phone. A failed create
  is a warning line too; then create again (the download resumes).
- The first create on a Mac downloads the phone template, about 12 GB (about 15 minutes at
  100 Mbit/s), and needs about 50 GB of free disk. Later creates download nothing and take
  about a minute. A daemon restart continues a create.
- The add-on is checked first, so a Mac without it downloads nothing. A note about a
  free trial goes to the user.

## Examples

```bash
$ ghosthand virtual create --name "Test iPhone"
```

## MCP tool

The same command is the MCP tool [`virtual-create`](/docs/mcp/virtual-create); flags are arguments.
