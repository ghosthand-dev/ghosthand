---
$schema: https://holocron.so/frontmatter.json
title: "ghosthand tap"
sidebarTitle: "tap"
description: "Tap at screenshot coordinates or on text found by OCR, via the AssistiveTouch mouse pointer"
---

## Usage

```bash
ghosthand tap <x> <y>
ghosthand tap --text <text>
```

## Options

| Option | Description |
| --- | --- |
| `--text <text>` | Tap the text line that contains this (case-insensitive; an exact line wins) |
| `--index <n>` | With --text: pick the nth match, top to bottom (1-based) |
| `--count <n>` | Taps at the same point, 1-20 (default: 1). 2 is a double tap, 3 a triple tap |
| `--interval <ms>` | With --count: ms from one press start to the next, 100-1000 (default: a double tap's rhythm, ~360) |
| `--language <tag>` | OCR language, e.g. it-IT; en-US is always included. Env: GHOSTHAND_LANGUAGE |
| `--screenshot [path]` | Save a screenshot after the action once the screen stops changing (default: screenshot.png); not available while locked |
| `--screentext` | Print the OCR text of the screen after the action (`x,y wxh text`, after --screenshot if both); uses --language |
| `--fast` | With --screenshot or --screentext: return the first still screen, without the wait (up to 1.5 s) for a dialog a small reaction may open late |
| `--scale <n>` | Image and coordinate size as a fraction of native pixels (default: screen points, 1/2 or 1/3; 1 = native). Env: GHOSTHAND_SCALE |
| `--wait-text <text>` | After input, poll real OCR for this case-insensitive substring; never repeat input |
| `--timeout-ms <ms>` | With --wait-text: verification deadline, 1...60000 ms (default: 5000); starts after input completes |

Also takes the [global options](/docs/cli/overview#global-options).

## Details

Rules:
- Send the numbers you read in the screenshot; do not scale them.
- Home Screen app labels do not open apps: tap the icon, ~40 points above the label.
- --text: an exact line match wins over "contains"; several matches fail with a list,
  pick one with --index. OCR resolves the target once, before input.
- The AssistiveTouch floating button can cover what you tap; hide it
  (Settings &gt; Accessibility &gt; Touch &gt; AssistiveTouch &gt; Always Show Menu off).
- App Store can show Resume while downloading. Check download/installation state
  before repeating taps; an unchanged label does not prove the click failed.
- Each press lasts 220...260 ms. --count 2 is a double tap (select a word, zoom
  supported content), --count 3 a triple tap (select a paragraph); app behavior varies.
  Taps are 100...150 ms apart (release to press), with no pointer movement between them.
  It is not a VoiceOver gesture or a side-button purchase confirmation.
- Gestures that count fast taps (e.g. 10 taps, each within 0.4 s): --count 10
  --interval 150. One command sends them all; separate tap commands are too slow
  (each waits for the screen). --interval is from one press start to the next; a
  press lasts at most half of it.
- Long press (context menus, previews): `ghosthand hold`. Move an item after a long
  press: `ghosthand hold-drag`.
First use: pair the Mac from iPhone Settings &gt; Bluetooth (tap the Mac's name, then
Pair); the command waits for it. If the Mac is not listed, turn Bluetooth off and on
again on the iPhone. Each tap turns AssistiveTouch on over USB if off.
A paired iPhone reconnects in about 2 s after a daemon start.
- Approaches accelerate then slow at the target. Timing varies; tap coordinates do not.
- Landscape: send the coordinates of the newest screenshot (852x393 in a landscape
  app, 393x852 on the Home Screen). iOS turns the pointer from the screen when the
  iPhone lies on its side, or a landscape app is in front of an upright iPhone; input
  is turned to match ("iOS pointer space is turned"). The pointer moves to 3 spots
  first (+0.3 s, no click) on the first pointer input of a lease, and again after the
  screen's orientation changed or someone turned the iPhone. No new lease is needed.
- Relative pointer (older iOS, only if absolute failed): after a daemon start, a reconnect or 60 s idle, the
  pointer first jumps to the top-left corner (+0.3 s). That is normal.

## Examples

```bash
$ ghosthand tap -l 42 207 448 --screenshot after.png
$ ghosthand tap -l 42 --text "General" --screentext
$ ghosthand tap -l 42 120 300 --count 2 --screenshot after.png  # double tap: select a word
$ ghosthand tap -l 42 320 795 --count 10 --interval 150  # 10 fast taps (a debug menu)
```

## MCP tool

The same command is the MCP tool [`tap`](/docs/mcp/tap); flags are arguments.
