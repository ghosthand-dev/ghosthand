---
$schema: https://holocron.so/frontmatter.json
title: "ghosthand account login"
sidebarTitle: "account login"
description: "Sign in to ghosthand.dev: prints a page and a code for a person to approve in any browser"
---

## Usage

```bash
ghosthand account login
```

Also takes the [global options](/docs/cli/overview#global-options).

## Details

Prints the sign-in page and the code it shows, and waits until a person opens the page in
a browser and approves or denies. It never opens the browser itself.
- On a Mac the daemon signs in (agents run `ghosthand setup` instead: the setup window has a
  Sign in button). The daemon checks the server itself, so Ctrl-C does not stop the
  sign-in. Signing in also lets this Mac's CLI use the iPhones of the account's other Macs.
- On Linux or Windows this is the only sign-in. Agents run it and give the user the page
  and the code. Then `list` shows the cloud iPhones and the iPhones of every signed-in Mac.
  Scripts can set GHOSTHAND_TOKEN instead.

## Examples

```bash
$ ghosthand account login
```
