---
$schema: https://holocron.so/frontmatter.json
title: "ghosthand virtual stop"
sidebarTitle: "virtual stop"
description: "Stop a virtual iPhone of this Mac to free its memory; its apps and data stay"
---

## Usage

```bash
ghosthand virtual stop <phone>
```

## Options

| Option | Description |
| --- | --- |
| `--shutdown` | Shut it down instead of saving its state; the next start boots it |

Also takes the [global options](/docs/cli/overview#global-options).

## Details

Saves its state first (about 3 s, about 2 GB of disk until the next start), so
`virtual start` or `acquire` continues it in about a second, with the same apps open.
With --shutdown, or when the disk is short, it shuts down instead and the next start boots
it (about a minute): use it when the phone misbehaves and should start fresh.
Refused while a lease holds it (`device-leased`): release it first. Under a lease,
`lock` only pauses it.

## Examples

```bash
$ ghosthand virtual stop vm-1a2b3c4d
$ ghosthand virtual stop vm-1a2b3c4d --shutdown
```

## MCP tool

The same command is the MCP tool [`virtual-stop`](/docs/mcp/virtual-stop); flags are arguments.
