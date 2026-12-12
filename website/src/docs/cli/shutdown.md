---
$schema: https://holocron.so/frontmatter.json
title: "ghosthand shutdown"
sidebarTitle: "shutdown"
description: "Turn the iPhone off"
---

## Usage

```bash
ghosthand shutdown
```

Also takes the [global options](/docs/cli/overview#global-options).

## Details

Ask the user first. On a cloud iPhone, shutdown ends the lease. Acquire it again to
start it. On USB, only a press of the side button turns the phone on again.

## Examples

```bash
$ ghosthand shutdown -l 42
```

## MCP tool

The same command is the MCP tool [`shutdown`](/docs/mcp/shutdown); flags are arguments.
