---
title: Fix iPhone dialogs, ignored taps and failed unlocks
description: What to do when an iPhone dialog is hidden from screenshots, a button ignores taps, or unlock fails with the right passcode. Real cases and fixes.
---

# Fix iPhone dialogs, ignored taps and failed unlocks

**Most stuck phones have one of a few causes.** Find the symptom, then apply the fix.

| Symptom                                      | Likely cause                                | Fix                                                   |
| -------------------------------------------- | ------------------------------------------- | ----------------------------------------------------- |
| Taps do nothing, the screenshot looks normal | an alert hidden from USB capture            | [Hidden dialogs](#dialogs-hidden-from-the-screenshot) |
| The first tap on a button does nothing       | a just-opened alert ignores the first press | [Press again](#a-button-ignores-the-first-press)      |
| A tap by text does nothing                   | the tap hit a label, not the control        | tap the control's x,y from the screenshot             |
| Unlock fails with the right passcode         | StandBy on a phone charging on its side     | [Turn off StandBy](#turn-off-standby)                 |
| A "Share Your Contact" sheet appears         | NameDrop between nearby iPhones             | [Turn off NameDrop](#turn-off-namedrop)               |
| A dialog came after the screenshot           | the app showed it late                      | take another screenshot                               |

## Prepare test iPhones

**Change these settings once on every iPhone you control with ghosthand.** Each one removes a
screen that blocks input.

### Turn off StandBy

**StandBy replaces the Lock Screen** when a locked iPhone charges lying on its side. It shows a
big clock, widgets and the battery percentage. Orientation lock does not stop it.

1. Open **Settings > StandBy**.
2. Turn off **StandBy**.

On an iPhone XR in StandBy, `ghosthand unlock` failed with the correct passcode. The keys
arrived and the passcode screen opened, but the phone stayed locked. Typing the same passcode
into a normal passcode screen unlocked it.

### Turn off NameDrop

**Nearby iPhones open a Share Your Contact sheet** when they touch or lie close together. Press
Home to close it without sharing, then turn the feature off:

1. Open **Settings > General > AirDrop**.
2. Turn off **Bringing Devices Together** under **Start Sharing By**.

This setting controls NameDrop only. AirDrop receiving and Bluetooth do not change.

### Use Wi-Fi with internet

**A Wi-Fi network without internet opens an alert that capture can hide.** The alert says
"The Wi-Fi network ... does not appear to be connected to the internet", with **Use Mobile
Data** and **Keep Trying Wi-Fi**. While it is open, taps on the screen behind it do nothing.
Close it, then fix the network: the alert comes back while the network has no internet.

## Dialogs hidden from the screenshot

**First take another normal screenshot.** Some alerts come up to 1.5 s after the tap that opens
them, so the screenshot of the tap itself can miss them.

**If the second screenshot still misses it, the dialog is hidden from USB capture.** The screen is
often dimmed, but not always. Take a real iOS screenshot and tap at the positions in it:

```bash
ghosthand screenshot -l 42 --native -o real.png
ghosthand tap -l 42 <x> <y> --screenshot after.png --screentext
```

`--native` is slow (2 to 7 s). With iCloud Photos on, the screenshot stays in the user's Photos,
because ghosthand cannot delete photos over USB then.

**Seen hidden: an app's location prompt.** On an iPhone SE (iOS 18.6) TikTok's "Allow TikTok to
use your location?" was missing from USB capture and the live screen, while the screen looked
normal and undimmed. Every tap did nothing; keys still reached Spotlight behind it. The first
tap on Don't Allow was ignored, the second closed it. Take Control on the Devices tab says
when a tap changed nothing on the screen.

**An invisible dialog is not proof that taps are blocked.** Use a position read from a native
screenshot, not a guess, before you decide a dialog rejects input.

## A button ignores the first press

**Press it once more.** A just-opened alert often ignores the first press, whatever kind of
press it is:

| First and second press         | First press | Second press     |
| ------------------------------ | ----------- | ---------------- |
| `tap`                          | ignored     | closed the alert |
| `hold --duration 400`          | ignored     | closed the alert |
| `swipe x y x y --duration 400` | ignored     | closed the alert |

**A tap on a label can do nothing.** On the Home Screen, tapping an app's name under its icon
did not open the app; tapping the icon did. `tap --text` aims at the text, so it can hit only
the label. When the screen does not change, ghosthand prints a tip: tap again at the x,y of the
control itself, read from the screenshot.

**Never repeat an input after an error that says it was sent.** Take a screenshot first.

## Known dialogs

### Weather location prompt

**Tapping the Weather widget opens a location prompt that capture hides.** Normal taps on Don't
Allow are ignored. A double tap (`tap --count 2`) on Don't Allow closed it; so did `lock` followed by `unlock`.
Do not use the Weather widget as a harmless test target.

### Apple two-factor code alert

**Nothing remote closed it.** Escape, Enter, Home, lock and unlock, and the AssistiveTouch menu
had no effect, and native screenshots came back black. Ask the user to tap **OK** on the phone.

### Apple Account "Do Not Sign Out"

**A 5-second hold closed it once** after normal taps and shorter holds failed:

```bash
ghosthand hold -l 42 --text "Do Not Sign Out" --duration 5000 --screentext
```

### App Store download alert and the Resume label

**The App Store can show Resume while the app downloads.** The label does not reflect the real
state. Read the download progress from the iPhone log instead of tapping again:

```bash
ghosthand logs -l 42 --process appstored --grep Downloading --seconds 10
```

## Unlock fails with the right passcode

**Check these before anything else:**

- **StandBy is on** and the phone charges on its side. [Turn it off](#turn-off-standby).
- **The iPhone restarted.** After a restart, iOS ignores the Bluetooth keyboard until a person
  types the passcode once.
- **XCTest mode** cannot type a passcode. Ask the user to unlock.

**Never retry a passcode that failed.** Failed attempts count toward the iPhone lockout. Look at
the screen, fix the cause, then try once.

## Apple Pay

**Apple Pay works with AssistiveTouch confirm and the passcode.** Face ID never sees a face, and
the side-button double press cannot be sent over Bluetooth. A person sets this up once in
**Settings > Accessibility > Touch > AssistiveTouch**:

| Setting                                                       | Why                                                           |
| ------------------------------------------------------------- | ------------------------------------------------------------- |
| **Confirm with AssistiveTouch** on                            | replaces the side-button double press                         |
| **Always Show Menu** on                                       | otherwise the round button hides while a mouse is connected   |
| **Customize Top Level Menu**: 2 or more icons, one **Device** | with one icon, the button runs it instead of opening the menu |

Then each payment is:

```text
Apple Pay sheet ──> AssistiveTouch button ──> Device ──> More ──> Confirm Apple Pay
   ──> Face ID fails ──> Pay with Passcode ──> Confirm Apple Pay again
   ──> passcode keypad (hidden from capture) ──> tap the digits ──> Done
```

- **The keypad is hidden from capture** and `type` does not reach it. Read the digit positions
  once from a native screenshot, then tap them.
- **A cancelled sheet can void the order.** Check the order before you pay again, so you never
  pay twice.

## Photos you cannot delete

**iCloud Photos blocks every photo delete over USB.** `photo delete` answers with a permission
error, and native screenshots stay in Photos. Delete them in the Photos app on the iPhone.
