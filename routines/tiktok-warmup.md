---
title: TikTok warmup every 2 hours
description: >
  Managed by a kimaki routine. Do not move or delete this file
  without also updating the routine (kimaki routine list / kimaki routine edit).
---

# TikTok warmup, 10 minutes

Warm up the live TikTok account `tommaso.de.rossi5` for **10 minutes** on the iPhone XR
connected to this Mac, with the production `ghosthand` CLI (this Mac's daemon). Keep it cheap:
`ghosthand task` does the phone work, you only start tasks, check the clock and report.

| What | Value |
| --- | --- |
| Phone | iPhone XR, `ghosthand list` id `7EF219AD-69B4-423E-B8C4-4F4A6140822F` |
| Identity | Sigillo project `01M4GY7B0C5A91MV9C2VMZQ00E`, env `ihponexrghosthand` |
| Like | Funny AI-generated videos where people are replaced by cats or other animals (cats doing human jobs, animal versions of people, absurd AI animal skits) |
| Skip | Everything else: leave it unliked and scroll on |
| Reply | On 2 or 3 liked videos per run: a short emoji-only comment from TikTok's emoji row, a different one each time |

## Steps

1. Load the `ghosthand` and `tiktok-warmup` skills. Read `ghosthand task --help` once.
2. `ghosthand acquire -d 7EF219AD-69B4-423E-B8C4-4F4A6140822F --label <session id> --reason "TikTok warmup routine"`.
   Busy: do not wait or force. Skip this run and archive the thread.
3. `ghosthand mute -l <lease>`. Then note the start time with `date +%s`; the deadline is 10 minutes later.
4. Run `ghosthand task -l <lease> "<prompt>"` with this prompt, and repeat it with `--resume <task id>`
   ("continue the same way") until the deadline, checking `date +%s` after each task:

   > Open TikTok, go to Home > For You. For each video: read the caption and look at the screen.
   > If it is a funny AI-generated video where people are replaced by cats or other animals, like
   > it with one tap on the heart (never tap a heart that is already red). On at most one of those
   > liked videos in this task, open comments, tap the comment box, add one or two emoji by tapping
   > TikTok's emoji row above the keyboard (the keyboard cannot type emoji), post it, then close
   > comments. Skip every other video without liking it. Move to the next
   > video with a swipe up. Do about 15 videos, then stop and report: videos seen, liked,
   > commented (with the emoji used). Do not follow, share, save or message anyone.

   Emoji cannot be typed (`type` is US-ASCII); the task taps TikTok's emoji row instead. If a
   task reports it found no emoji row, leave comments out of the later tasks of this run.
5. At the deadline: `ghosthand key -l <lease> home --screenshot /tmp/tiktok-warmup.png`, then
   `ghosthand release -l <lease>`. Leave the phone unlocked.

## Report

- Normal run: one short message with videos seen, liked, commented. Then run
  `kimaki session archive <thread id>`. Do not mention the user.
- Mention `<@535922349652836367>` only for a blocker the user must fix: TikTok logged out, a
  CAPTCHA or verification, the phone missing or locked, a `subscription-required` error, or 3
  runs in a row with no matching video. Upload the screenshot with `kimaki upload-to-discord`.
- Never type passwords, never solve a CAPTCHA, never log in or sign up. Report it instead.
