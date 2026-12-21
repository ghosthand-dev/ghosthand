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

Also takes the [global options](/docs/cli/overview#global-options).

## Details

Refused while a lease holds it (`device-leased`): release it first. `virtual start` or
`acquire` starts it again in about 30 seconds. Under a lease, `lock` only pauses it.

## Examples

```bash
$ ghosthand virtual stop vm-1a2b3c4d
```

## MCP tool

The same command is the MCP tool [`virtual-stop`](/docs/mcp/virtual-stop); flags are arguments.
