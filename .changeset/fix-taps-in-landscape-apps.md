---
'ghosthand': patch
---

Taps, swipes and scrolls land on the right spot in landscape apps and after the iPhone is turned.

Within one lease, input was 90° off after the screen changed between portrait and landscape, for example from the Home Screen to a landscape app and back. The daemon now sees when the screen's orientation changes or the iPhone is turned, and corrects its input. You no longer need a new lease after a rotation.

Send the coordinates of the newest screenshot: 852x393 in a landscape app, 393x852 on the Home Screen.

Fixes #6
