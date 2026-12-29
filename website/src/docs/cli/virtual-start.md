---
$schema: https://holocron.so/frontmatter.json
title: "ghosthand virtual start"
sidebarTitle: "virtual start"
description: "Start a stopped virtual iPhone of this Mac. `acquire` also starts it"
---

## Usage

```bash
ghosthand virtual start <phone>
```

Also takes the [global options](/docs/cli/overview#global-options).

## Details

Answers once it is ready: about a second after `virtual stop` saved its state, about a
minute after a shutdown. Needs the virtual iPhone add-on, like `acquire`. Refused while
a lease holds it.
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

## Examples

```bash
$ ghosthand virtual start vm-1a2b3c4d
```

## MCP tool

The same command is the MCP tool [`virtual-start`](/docs/mcp/virtual-start); flags are arguments.
