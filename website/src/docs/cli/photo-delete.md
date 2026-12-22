---
$schema: https://holocron.so/frontmatter.json
title: "ghosthand photo delete"
sidebarTitle: "photo delete"
description: "Delete items from Photos by file name (from photo list)"
---

## Usage

```bash
ghosthand photo delete <name...>
```

Also takes the [global options](/docs/cli/overview#global-options).

## Details

Only delete photos you made (e.g. screenshots); ask the user before deleting theirs.
The iPhone must be unlocked.
- Virtual iPhones: confirm deletion on the phone and check `photo list` before retrying.
- USB iPhones: ImageCaptureCore deletes permanently, skipping Recently Deleted.
- iCloud Photos on: iOS refuses every USB delete (permission-denied). Delete the photo
  in the Photos app on the iPhone instead, or tell the user it is left over.

## Examples

```bash
$ ghosthand photo delete -l 42 IMG_0004.PNG
```

## MCP tool

The same command is the MCP tool [`photo-delete`](/docs/mcp/photo-delete); flags are arguments.
