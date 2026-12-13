---
$schema: https://holocron.so/frontmatter.json
title: "ghosthand network stop"
sidebarTitle: "network stop"
description: "Stop a cloud iPhone app network recording and collect the HAR"
---

## Usage

```bash
ghosthand network stop [recording-id]
```

## Options

| Option | Description |
| --- | --- |
| `-o, --out <file>` | Local HAR file (default: network.har). Does not overwrite an existing file |

Also takes the [global options](/docs/cli/overview#global-options).

## Details

Use the recording ID from `network start` and the same lease; without it, the
phone's current recording is stopped.
The CLI saves the HAR to a new local file and prints the path and entry count.
MCP returns the HAR as an embedded resource.
The HAR can contain personal data, cookies, tokens, and request and response bodies.
Keep it private. Remove sensitive data before sharing it.

## Examples

```bash
$ ghosthand network stop -l cloud:7 a5b0b866-65ef-4644-ad7f-40f84d01db44 -o run.har
```

## MCP tool

The same command is the MCP tool [`network-stop`](/docs/mcp/network-stop); flags are arguments.
