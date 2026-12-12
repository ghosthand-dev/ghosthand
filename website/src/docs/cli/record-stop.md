---
$schema: https://holocron.so/frontmatter.json
title: "ghosthand record stop"
sidebarTitle: "record stop"
description: "Stop the screen recording and wait until the file is complete. Prints path, duration, size, resolution and fps"
---

## Usage

```bash
ghosthand record stop
```

Also takes the [global options](/docs/cli/overview#global-options).

## Details

After an automatic stop (max duration) it prints that recording once.
Cloud iPhones: collect the silent MP4 before the lease ends. The CLI downloads it
to the file you chose at start. MCP returns up to 8 MiB directly, otherwise a
download link that anyone with the link can use for one day.
USB iPhones:
MCP returns bytes up to 16 MiB, or a 1-day download link up to 2 GB, not a Mac path.
Failed delivery keeps the recording for retry while its lease is active. Files above
2 GB cannot be delivered remotely: run this command locally on the Mac to keep the file.
The local CLI keeps its output file, including a remote recording collected locally.
- `no-recording`: nothing is recording and no finished recording is waiting.
- `recording-failed`: the writer failed (for example a full disk); the file is
  incomplete or missing.

## Examples

```bash
$ ghosthand record stop -l 42
```

## MCP tool

The same command is the MCP tool [`record-stop`](/docs/mcp/record-stop); flags are arguments.
