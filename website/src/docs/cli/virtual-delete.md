---
$schema: https://holocron.so/frontmatter.json
title: "ghosthand virtual delete"
sidebarTitle: "virtual delete"
description: "Delete a virtual iPhone of this Mac and all its data. Cannot be undone"
---

## Usage

```bash
ghosthand virtual delete <phone>
```

Also takes the [global options](/docs/cli/overview#global-options).

## Details

Ask the user before deleting a phone you did not create in this task. Refused while a
lease holds it. Also stops a create that still runs; its template download stays for a
day, for the next create.

## Examples

```bash
$ ghosthand virtual delete vm-1a2b3c4d
```

## MCP tool

The same command is the MCP tool [`virtual-delete`](/docs/mcp/virtual-delete); flags are arguments.
