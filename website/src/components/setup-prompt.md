# Set up Ghosthand

Set up ghosthand so you can control an iPhone for me.

## First, explain my options

There are **three ways** to get an iPhone that you can control. Explain all three to me in a few short lines, then ask which one I want. **Do not install or open anything before I answer.** If I already told you which one, skip the question.

1. **My own iPhone, on USB.** It needs a Mac, a USB cable and Bluetooth. No app and no jailbreak on the phone. Free for one iPhone.
2. **A virtual iPhone on my Mac.** iOS runs on the Mac, with no phone and no cable. It needs Apple silicon M3 or later and macOS 15.2 or later. It is a paid add-on that starts with a free trial.
3. **A cloud iPhone.** Real iOS in the cloud, with no Mac. It has a waitlist: I join it on https://ghosthand.dev/cloud-phones.

Prices are on https://ghosthand.dev/docs/pricing.md. To tell me if this computer can run a virtual iPhone, you can read its chip and macOS version.

If I choose the cloud iPhone, give me the waitlist link and stop. The next steps are for the first two.

## Before you start

- If you do not run on a Mac (`uname` does not print `Darwin`), install nothing. Tell me to open https://ghosthand.dev/download on my Mac, and to add https://ghosthand.dev/mcp to you as a remote MCP server. Then stop.
- The next steps need the **harness sandbox disabled**, because Ghosthand installs and launches its Mac app and daemon outside the current workspace.
- For example, in **Codex**, select **Full access** in the permissions menu below the message box before you run these commands.
- If the sandbox is still enabled, ask me to change it before you continue.

## Open setup

Run `npx -y ghosthand@latest setup`. It opens the small Ghosthand setup window on this Mac and starts the daemon. Tell me to sign in there, then to choose the iPhone I told you about and follow the window.

**I must do every action in the setup window, not you. Do not interact with the window or complete setup for me. Do not open setup again.**

## Learn and verify

1. While I follow the window, install the skill: `npx -y skills add https://ghosthand.dev -g -y`.
2. Read the skill to learn the CLI. Also read the [Ghosthand docs](https://ghosthand.dev/index.md).
3. Wait for the iPhone:
   - **My own iPhone:** poll `npx -y ghosthand@latest setup status` every 2 seconds until `ready` is true. When its `next` field changes, tell me the new step in one line.
   - **A virtual iPhone:** poll `npx -y ghosthand@latest list` every 30 seconds until it shows the iPhone as `(virtual)`. The first one downloads about 12 GB. `list` prints the progress; tell me when it changes a lot.
4. Then run `npx -y ghosthand@latest list` and take a screenshot of the iPhone to confirm that it works.
