---
title: TikTok warmup on Cloud iPhone 2 (@emma_hill84)
description: >
  Managed by kimaki routines (12 one-time sends, about hourly, started 2026-12-09).
  Do not move or delete this file without also updating them (kimaki routine list / kimaki routine edit).
---

# TikTok warmup, 10 minutes, Cloud iPhone 2

Warm up the new TikTok account **@emma_hill84** for **10 minutes** on **Cloud iPhone 2**.
Never use a physical iPhone for TikTok, and never touch Cloud iPhone 1 (Naomi).

| What | Value |
| --- | --- |
| Phone | Cloud iPhone 2, `ghosthand list` id `cph_01M9DAE6YADRR685Q7VDXFX4WR` (Mac `cloud`) |
| Identity | Sigillo project `01M4GY7B0C5A91MV9C2VMZQ00E`, env `iphonesebianco-replacement` (keys `TIKTOK_USERNAME`, `TIKTOK_PASSWORD`, `TIKTOK_WARMUP_TOPIC`, `EMAIL`, `PHONE`) |
| Like | AI-generated videos, mostly funny ones: AI skits, AI animals or characters, absurd AI clips, AI influencers |
| Skip | Everything else, and uncertain videos: leave unliked and swipe on. Skip some matching ones too, so not every match gets a like |
| Reply | On 1 or 2 liked videos per run: a short, friendly, on-topic comment in plain English (2 to 6 words, e.g. "this is hilarious", "the cat at the end lol"). A different one each time. No links, no mentions, no hashtags, no promotion |

## Steps

1. Load the `ghosthand` and `tiktok-warmup` skills.
2. `ghosthand acquire -d cph_01M9DAE6YADRR685Q7VDXFX4WR --label <session id> --reason "TikTok warmup routine, Cloud iPhone 2"`.
   Busy: never force. Skip this run, report one line, and archive the thread.
3. `ghosthand wake -l <lease>` (a cloud phone may have its screen off), then `ghosthand mute -l <lease>`.
   Note the start time with `date +%s`; the deadline is 10 minutes later.
4. Open TikTok (Home Screen or `key cmd+space`, `type TikTok`, `key enter`), go to Home > For You.
   For each video: take a screenshot, look at it (OCR alone is not enough), decide, then swipe up
   (`swipe 196 600 196 200`) to the next video. Vary the viewing time per video, about 3 to 15 s.
   - Match: like with one tap on the heart read from the screenshot, then verify it is red.
     Never tap a heart that is already red. Never repeat a like after a timeout.
   - Comment (1 or 2 per run, only on liked videos): tap the comment icon, tap the comment box,
     `type` the comment, send it, verify it posted, close comments.
   - Check `date +%s` regularly and stop at the deadline.
5. Never follow, share, save, message, post, or change the profile.
6. At the deadline: `ghosthand key -l <lease> home`, `ghosthand lock -l <lease>`, `ghosthand release -l <lease>`.

## Report

- Normal run: one short message with elapsed time, videos seen, liked, commented (with the comment text).
  Then `kimaki session archive <thread id>`. Do not mention the user.
- Mention `<@535922349652836367>` only for a blocker the user must fix: TikTok logged out, a CAPTCHA
  or verification, `subscription-required`, the phone missing or offline. Upload a screenshot with
  `kimaki upload-to-discord`. Lock and release the phone first.
- If TikTok asks for an SMS code, follow the "SMS verification" rule in AGENTS.md: the code goes to
  SIM +39 379 363 1487, received by the physical iPhone SE Bianco (`28FA2AC8-5798-489E-8B7A-AF485894ABDC`,
  passcode `IPHONE_PASSCODE` in the same Sigillo env). Use that phone only to read the SMS, then release it.
- Never type passwords into chat, never solve a CAPTCHA, never create a new account.