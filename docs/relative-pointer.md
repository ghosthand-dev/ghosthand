---
title: Relative pointer on iOS 15
description: How iOS 15 moves the AssistiveTouch pointer for relative HID mouse reports, the measurements that prove it, the timing rules ghosthand follows, how drags work on iOS 17+, and the pointer turn between iOS's pointer space and the screen (iPhone on its side, landscape apps).
---

# Relative pointer on iOS 15

**One relative report moves the pointer a fixed distance.** The distance depends only on the size of that report. ghosthand computes the reports for any move and lands within 0.2 pt.

```
HID report (dx, dy) ──▶ IOHIDPointerScrollFilter ──▶ AssistiveTouch ──▶ pointer
                           v    = floor(sqrt(dx² + dy²))
                           move = (dx, dy) · table(v) / v        points, clamped at edges
```

The code is in `daemon/Sources/ghosthand/relative-pointer.swift`, and the tests are in `daemon/Tests/ghosthandTests/relative-pointer-tests.swift`.

## The table

`table` is `defaultAccelTable` in IOHIDFamily, the curve for acceleration 1.0. Its points are 16.16 fixed-point values. x is scaled by 400 dpi / 67, and y is scaled by 96 / 67:

| Report speed v | Pointer moves | Slope |
|---|---|---|
| 0 to 2.6 | 0 to 0.54 pt | 0.20 pt per unit |
| 2.6 to 25.7 | 0.54 to 23.6 pt | 1.0 |
| 25.7 to 71.6 | 23.6 to 136 pt | 2.45 |
| 71.6 to 137 | 136 to 199 pt | 0.97 |
| 137 to 206 | 199 to 214.9 pt | small |
| 206 and more | **214.9 pt** (cap) | 0 |

Sources:
- [IOHIDPointerScrollFilter.cpp#L59-L74](https://github.com/apple-oss-distributions/IOHIDFamily/blob/IOHIDFamily-1787.140.2/IOHIDEventSystemPlugIns/IOHIDPointerScrollFilter.cpp#L59-L74): the table bytes
- [IOHIDAcceleration.cpp#L136-L171](https://github.com/apple-oss-distributions/IOHIDFamily/blob/IOHIDFamily-1787.140.2/IOHIDEventSystemPlugIns/IOHIDAcceleration.cpp#L136-L171): speed is the floor of the vector length, and time counts only when a report rate is set
- [IOHIDAccelerationAlgorithm.cpp](https://github.com/apple-oss-distributions/IOHIDFamily/blob/IOHIDFamily-1787.140.2/IOHIDEventSystemPlugIns/IOHIDAccelerationAlgorithm.cpp): table segments, flat past the last point

The parametric `HIDAccelCurves` in the same repo do **not** match the phone (off by 25% to 3x). Only the default table does.

## Measurements

The measurements used an iPhone 6s on iOS 15.8.4, with AssistiveTouch at the default Tracking Speed. For each row, the test homed the pointer in the corner, sent N reports of (d, 0), and found the pointer in a USB frame.

| d | N | Table | Measured |
|---|---|---|---|
| 1 | 400 | 81.4 pt | 81.5 pt |
| 4 | 73 | 138.6 | 138.5 |
| 8 | 25 | 147.6 | 147.5 |
| 24 | 4 | 87.7 | 87.5 |
| 64 | 1 | 117.4 | 117.5 |
| 128 | 1 | 190.6 | 190.5 |
| 200 | 1 | 214.5 | 214.5 |

Also measured:

- **Diagonals match the table.** (30,40) moved 50.0, 66.5 pt, and (3,4) × 34 moved 59.0, 79.0 pt.
- **Timing does not change the distance.** 25 × (8,0) moved 147.5 pt every time, with gaps of 0, 8, 16, 30, 60 and 100 ms.
- **Fractions add up.** 20 × (1,0) moved 4.0 pt.
- **One report has a cap.** One (−3000,−3000) report moves 152 pt per axis, not to the corner.
- **The match gain is 1.000** on x and y.
- **Accuracy is at the measuring limit.** 40 moves in a row, each from the last predicted spot, had a mean error of 0.2 pt and a max of 0.36 pt. The frame search finds the pointer to 0.25 pt.

## Timing rules

| Rule | Why |
|---|---|
| Wait **150 ms** after homing | After a report hits an edge, iOS drops moves for up to ~100 ms: 3 of 8 reports lost with a 40 ms pause, none with 100 ms |
| Wait **100 ms** between the last move and a press | Presses 0 to 30 ms after a move burst were lost, and twice opened Notification Center. 60 ms and more worked every time |
| Do not home before every tap | Homing pushes into the top edge. Keep the model's position and home only when it is unknown (daemon start, reconnect, rotation, 60 s idle) |
| Keep targets inside the screen | A clamped report makes the tracked position unreliable, so the next move homes again |

## Not tested

- Tracking Speed other than the default. Matching fits a `gain` that scales the table. If another speed changes the table shape, taps miss by a few points and the match log shows different x and y gains.
- iOS 16, and iPhones other than the 6s.

## Drags on iOS 17 and later

**The AssistiveTouch finger follows only relative motion.** This was seen on an SE2 with iOS 18.6.2, the absolute pointer, and Perform Touch Gestures on. With the button down, absolute reports (report 1) move the pointer but not the finger. Every swipe was a long tap at its start point. On the Home Screen, it opened Music, a widget or the AssistiveTouch menu, and a longer hold entered edit mode. iOS ignores the buttons in report 1. Report 7 carries them.

```
report 7 button down ──▶ report 7 (dx, dy) ...  ──▶ finger follows   ──▶ report 7 button up
report 1 (x, y) while down                      ──▶ pointer jumps, finger stays
```

Both pointer modes therefore drag with report 7. ghosthand puts the pointer on the start point with report 1, drags with report 7, then sends report 1 at the end point, so the pointer is exact again.

**The curve is not the iOS 15 table.** The table shows the points per report of (d, 0) while hovering, with any gap from 0 to 50 ms:

| d | 3 | 4 | 6 | 8 | 10 | 12 | 14 | 16 | 32 |
|---|---|---|---|---|---|---|---|---|---|
| pt | 1.09 | 1.63 | 3.01 | 4.72 | 6.83 | 9.27 | 12.12 | 15.35 | 54.67 |

`distance = len · (a + b · len)` fits within 2%. Here `a` is 0.226 and `b` is 0.0458, with Tracking Sensitivity below the default. A diagonal (6, 6) moved 5.0 pt, ~4% under the model. `a` and `b` follow Tracking Sensitivity, so `Controller.dragCurve` fits them on the first swipe of each Bluetooth connection. It sends 12 reports of (6, 0) and 5 of (14, 0), and finds each spot in a frame diff on one row. If a row fails, it tries the next one, up to 3 rows.

**iOS ignores an absolute report equal to the last one.** After relative moves, sending the same (x, y) again does not move the pointer back. The same happens when AssistiveTouch restarts: the pointer comes back at a spot of its own (187, 498 on a 375 × 667 screen), and a tap at the spot of the last tap stays there. On an SE2 with iOS 26.6, such taps pressed the Calculator key beside the target, or nothing, every time. `HIDDevice.move` remembers the last report 1 per iPhone and first sends a report one unit away when the new one would repeat it.

**Tests on the phone gave these drag rules:**

| Change | Result |
|---|---|
| Reports up to length 16 (~15 pt each) | Safari read the drag as a long press (link preview); Settings did not scroll |
| Reports up to length 8 (~4.7 pt each) | Settings and Safari: 136-141 pt for a 150 pt drag, 200 to 1000 ms |
| Bell-shaped speed (slow start), 300-1000 ms | Home Screen entered edit mode |
| Steady 225 pt/s / 112 pt/s | page changed / edit mode |
| Fast start, slow end (`1 - (1 - t)^2.5`), 250 to 2000 ms | page changed |
| Start on a widget, 400-1000 ms / 200 ms | widget opened / page changed |
| No 80 ms pause before release | no clear momentum in Safari; swipes move by the drag length |

`hold-drag --hold 2500` now moves Home Screen icons with Perform Touch Gestures on. It did not with absolute drags.

## Pointer space turned 90° (iOS 17 and later)

**iOS can map every mouse report turned by 90°.** backboardd keeps its pointer space in its "last effective interface orientation". That is the last accelerometer orientation that was not flat, not the screen's orientation. `BKMousePointerController` reads it on `deviceOrientationMayHaveChanged`, and logs `Last effective interface orientation changed to:` only when it changes. A phone lying on its side, or laid flat after it was held sideways, turns the pointer while portrait-only screens (Home Screen, Settings) stay portrait. springboardservices `getInterfaceOrientation` returns the screen's orientation, so it cannot detect the turn. An SE2 on iOS 18.6.2 showed this a day after a landscape test. The screen was portrait (springboard orientation 1), but backboardd logged `region arrangement bounds: {{0, 0}, {667, 375}}`.

```
report (u, v) ──▶ pointer at screen (1 - v, u)        absolute reports
report (dx, dy) ──▶ pointer moves (-dy, dx)           relative reports, drags too
```

| Input | Result before the fix |
|---|---|
| tap `40,42` (back button) | pointer at `350,71`, nothing tapped |
| swipe `2,300 -> 250,300` (back gesture) | drag from `206,3` down: Notification Centre |
| first swipe of a connection | "could not measure the drag speed" (moves were vertical) |

Wheel scrolling was not turned. Only a physical turn of the iPhone resets the pointer turn. Turning AssistiveTouch off and on, Bluetooth reconnects, and a daemon restart do not reset it.

**The fix measures the turn** (`BluetoothDriver.pointerTurn`). It sends absolute reports at 2 spots, then reads the newest USB frames until the pointer shows at one of the 4 places where each spot lands under a turn. Exactly one turn must match both spots. Then every absolute position and relative report goes through `PointerTurn`. The check runs on the first pointer input of a lease and takes about 0.3 s.

### Landscape apps: the turn follows the screen

**The turn has two sides, and each one changes alone.** USB frames have the frontmost app's interface orientation: 852x393 in a landscape app, 393x852 on the Home Screen, which is always portrait on an iPhone. The pointer space follows the device. So one lease sees several turns ([issue 6](https://github.com/ghosthand-dev/ghosthand/issues/6)):

```
pointer space (device, backboardd) ──┐
                                     ├──▶ turn = pointer space - screen     (quarter turns)
screen (frontmost app, USB frame) ───┘

iPhone on its side:   Home Screen (portrait) turn 90°  ──open Calculator──▶  landscape, turn 0°
iPhone upright:       Home Screen (portrait) turn 0°   ──open a game──────▶  landscape, turn 90° or 270°
```

Measured on an SE2 with iOS 18.6.2 and AssistiveTouch > Device > Rotate Screen, which turns the device orientation without a hand (it waits while Portrait Orientation Lock is on):

| Rotate Screen | Screen | `getInterfaceOrientation` | Measured turn |
|---|---|---|---|
| Portrait | Home Screen | 1 (portrait) | 0° |
| Left | Home Screen | 1 | 90° |
| Left | Calculator, 667x375 | 3 (landscapeRight) | 0° |
| Right | Home Screen | 1 | 270° |
| Right | Calculator, 667x375 | 4 (landscapeLeft) | 0° |
| Upside Down | Weather | 1 | 180° |

After Rotate Screen > Left, backboardd logged `Last effective interface orientation changed to: landscapeRight (3)` and a 667x375 pointer region: the pointer space has the orientation that a rotating app takes.

**The daemon reads the screen and listens for device turns before each pointer input, for about 1 ms:**

| Side | Source over USB (pairing only) | Cost |
|---|---|---|
| Screen | `com.apple.springboardservices`, `getInterfaceOrientation`: `[SBApp activeInterfaceOrientation]`, the frontmost app's `UIInterfaceOrientation` | 70 ms to open, 1 ms per read on the open connection |
| Pointer space | `com.apple.mobile.notification_proxy`, `ObserveNotification` of `com.apple.backboardd.orientation`: a message with no value each time the device orientation changes | a `poll` of the open connection |

- **The screen's orientation changed**: no measurement. The pointer space stayed, so the new turn is the last one plus the two orientations (`PointerTurn.afterScreenTurn`), checked against every row of the table above.
- **The device orientation changed**: the last turn is dropped and measured again. This is the only case besides lease start that needs the probe: the notification has no value on iOS 18, and no lockdown service gives the pointer space.
- **The frame's shape is checked too.** An orientation that contradicts the frame (landscape value, portrait frame) is ignored: a frame can lag a rotation.
- **iOS shows no pointer for the first absolute report after its pointer space turned.** The probe's first spot never showed; the same report sent again did. Each measurement therefore sends one report first, 100 ms before the probe.
- Both connections belong to a lease: acquire and release close them.

**Not tested:** a landscape-only app on an upright iPhone (the test iPhone had none; the rule comes from the table), iPad, iOS 26.

**Rejected sources for the orientation:**

| Idea | Why not |
|---|---|
| Frame size only | Says portrait or landscape, not which landscape |
| Per-frame stream metadata (`SymmetricTransform` in the QuickTime protocol's sample attachments) | Not documented, and not needed: springboardservices answers in 1 ms |
| backboardd syslog lines (`Last effective interface orientation changed to: landscapeRight (3)`) | Gives the pointer space with left or right, but only on a change, and needs a syslog stream open all the time |
| diagnostics_relay IORegistry, MobileGestalt | No live orientation value; MobileGestalt over lockdown fails from iOS 17.4 |
| CoreDevice `getdisplayinfo` | Needs the Developer Mode tunnel |

- **USB frames lag the report.** One frame 200 ms after the report still showed the old screen on the Home Screen. The check polls the newest frames for up to 1 s.
- **The pointer is a translucent dark disk.** On a dark wallpaper it changed the gray value by 17, below the old threshold of 24. The check uses threshold 10, because frames are lossless, and uses the mirror of its 2 spots with the brightest background. On a black background the check can still fail. Then the daemon uses the last known turn and the log says so.
- backboardd logs exact positions at debug level over the syslog relay: `-> model point (HID abs) 133.388,74.9931`, then `Pointer 300.007,133.388 (global)`. These lines help to debug, but the fix does not depend on them.

## Findings log

These findings come from opencode session `ses_f183f876dffeunVOl7gtSaEhIW` (Discord thread 1554090899112468580), on 2026-09-28.

**Rejected ideas:**

| Idea | Why not |
|---|---|
| IOHIDFamily parametric `HIDAccelCurves` | Off by 25% to 3x on the phone. iOS uses `defaultAccelTable` |
| Constant 10-unit steps every 16 ms (old code) | Correct but slow (1-3 s) and quantized: up to half a step (~3.4 pt) off per move |
| One huge report to home | Capped at 214.9 pt per report. Homing needs several |
| Declare a higher resolution in the descriptor | Changes only the unit, not the curve (`IOHIDEventService.cpp` resolution math) |
| Turn acceleration off | No setting on iPhone. A HID device cannot set `NoAcceleration` |
| Absolute or digitizer reports | iOS 15 AssistiveTouch dropped them over BLE (not tested over Classic). Absolute works from iOS 17 |
| Closed loop: check each tap with a frame | Not needed: open loop lands within the measuring limit (0.25 pt) |

**A stale Bluetooth bond blocked pairing while testing.** After the phone was reset, the Mac still had a bond ("iPhone", `Peer removed pairing information` in the daemon log) and pairing failed. Removing the Mac's bond (`blueutil --unpair <address>`) fixed it. Do it only once. Running it again after the phone re-paired deleted the new bond, and the phone showed "Connesso" but never subscribed (BLE). Over Classic, a stale bond made the iPhone reject the Mac's channels. Forget the Mac on both sides and pair again.

**Open issue.** `ghosthand lock` (Control-Command-Q) did not lock the iPhone 6s on iOS 15.8.4 in this session. Nobody has investigated it.

The experiment script is `tmp/phase0.py` (git-ignored). It used a temporary `/debug/pointer` daemon route that sent raw reports and saved frames. The route was removed after the measurements.
