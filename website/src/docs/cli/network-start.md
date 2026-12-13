---
$schema: https://holocron.so/frontmatter.json
title: "ghosthand network start"
sidebarTitle: "network start"
description: "Start recording an app's network traffic on a cloud iPhone"
---

## Usage

```bash
ghosthand network start
```

## Options

| Option | Description |
| --- | --- |
| `--app <bundle-id>` | App bundle ID (required) |

Also takes the [global options](/docs/cli/overview#global-options).

## Details

Get the bundle ID from `app list`. Capture lasts at most 10 minutes.
Save the recording ID this command prints. Pass it to `network stop` with the
same lease before releasing it. USB iPhones are not supported.
Record only traffic you have permission to inspect. The HAR can contain secrets.

## Examples

```bash
$ ghosthand network start -l cloud:7 --app com.zhiliaoapp.musically
```

## MCP tool

The same command is the MCP tool [`network-start`](/docs/mcp/network-start); flags are arguments.
