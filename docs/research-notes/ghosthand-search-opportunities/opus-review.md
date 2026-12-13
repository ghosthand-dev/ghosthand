---
title: Ghosthand page opportunities, independent review (Opus)
description: Second pass on the Dec 2026 SEO research. Re-measured demand with Celato, added EU and UK data, live SERP checks, and a revised first batch.
---

# Ghosthand page opportunities, independent review

Date: 2026-12-05. Source: DataForSEO Labs `keywords overview` via Celato (/Users/morse/Documents/GitHub/celato).
Keyword data updated 2026-11-12 to 2026-11-23. Volume is the vendor's average monthly searches
(latest monthly point: Oct 2026). **Searches are not visits.** No traffic forecast is made.
Variants inside one country are not summed. Geography is US/English unless a row says otherwise.
Raw JSON: `$TMPDIR/opencode/seo/` (temporary).

## Gist

PhoneDriver's pages target developer queries with little demand (`mobile mcp` 320, `appium mcp` 210,
`appium alternative` 40). The large, winnable demand that Ghosthand already serves is **iPhone
mirroring and control on a Mac**, and especially **Apple's iPhone Mirroring being unavailable in the
EU** ([Apple support](https://support.apple.com/en-us/120421) confirms it, and says Apple's feature
needs the iPhone locked). Ghosthand's dashboard shows the live screen (up to 30 fps) and Take Control
lets the Mac mouse and keyboard drive it ([dashboard docs](https://ghosthand.dev/docs/cli/dashboard)).

Neither ghosthand.dev nor phonedriver.dev has ranked keywords in DataForSEO's US index
(`keywords for-site`, 0 items). Both are new domains, so pages must target low-difficulty SERPs.

## Ranked pages

| # | Proposed URL | Main queries (volume/mo) | KD | SERP today | Fit |
|---|---|---|---|---|---|
| 1 | `/guides/iphone-mirroring-mac` | iphone mirroring mac 4,400; mirror iphone to mac 4,400; how to mirror iphone to mac 3,600; iphone mirroring app 2,900; how to screen mirror iphone to mac 1,900 | 9-34 | anyviewer, avica, Reddit, MacRumors, Facebook, YouTube | High |
| 2 | `/guides/iphone-mirroring-eu` | DE: iphone-synchronisierung 1,000, iphone mirroring 880, iphone mirroring deutschland 880, iphone mirroring eu 480. FR: iphone mirroring 590, ... france 390. IT: 480, ... italia 170. ES: 480, ... españa 210. NL: 480 | 0-12 | Forums, news, a "bypass region lock" thread | Highest |
| 3 | `/guides/iphone-mirroring-not-working` | iphone mirroring not working 1,600 (UK 210); iphone mirroring mac not working 110 | 1-11 | Reddit, discussions.apple.com, Facebook | High |
| 4 | `/guides/control-iphone-from-mac` | control iphone from mac 320; how to control iphone from mac 260; can i control my iphone from my mac 260; remote control iphone from mac 140; DE iphone mit mac steuern 110 | 0-16 | gizchina, thetechhacker, iphonetap, Reddit | Exact |
| 5 | `/guides/iphone-auto-clicker` | auto clicker iphone 8,100 (UK 1,300); auto clicker ios 2,400; how to auto click on iphone 260 | 0-15 | Reddit, YouTube, Quora, softonic | Medium |
| 6 | `/guides/transfer-iphone-photos-to-mac` | how to transfer photos from iphone to mac 6,600 (UK 880); transfer photos from iphone to mac 1,900 | 2-11 | Small blogs, Threads, Reddit | Low |
| 7 | `/compare/mobile-mcp-alternatives` | xcode mcp 720; mobile mcp 320; appium mcp 210 | 4-18 | mcpmarket, mcp.so, HN, Medium | High, small |

Notes per page:

1. **Mirroring hub.** Compare Apple iPhone Mirroring with Ghosthand honestly: Apple's is wireless and
   needs a locked iPhone, the same Apple ID, and is not in the EU. Ghosthand needs USB plus Bluetooth
   pairing, keeps the phone unlocked, has no audio mirroring claim, preview up to 30 fps.
2. **EU page.** Strongest fit: a working replacement where Apple has none. Volumes are per country,
   so the countries are separate audiences. Consider a German version later (largest EU demand).
3. **Not working.** Use Apple's checklist (locked iPhone, same Apple ID, 2FA, Wi-Fi and Bluetooth, no
   AirPlay or Sidecar, EU), then offer the USB route.
4. **Control.** Small volume, but the query is the product. Could be a section of #1 if we want fewer pages.
5. **Auto clicker.** Ghosthand has no repeat command; a shell loop over `ghosthand tap` waits for the
   screen to settle, so speed is unknown. Measure taps per second first. Cover the native Switch
   Control method too. Game terms of service risk.
6. **Photos.** Ranks are winnable, but searchers want Photos, Image Capture or AirDrop. Ghosthand's
   `photo pull` serves a few. Expect low conversion.
7. **Developer comparison.** Matches PhoneDriver's compare pages. Low volume, high intent. Xcode MCP is
   simulator and build oriented; verify before positioning against it.

## Rejected or parked

| Query | Volume | Why |
|---|---|---|
| how to screen record on iphone | 165,000 | Native Control Center answer; Mac recording variants are 20-70 |
| auto scroll tiktok / how to turn on auto scroll on tiktok | 4,400 / 4,400 | TikTok has a native setting; SERP is YouTube and TikTok |
| letsview, airserver, lonelyscreen, apowermirror, reflector 4 | 8,100 / 6,600 / 5,400 / 4,400 / 1,000 | Navigational brand searches; "<brand> alternative" is 10-30 |
| iphone automation | 1,600 | SERP is all Apple Shortcuts |
| control iphone remotely | 1,600 | Remote help for relatives (FaceTime, Switch Control) |
| iphone bluetooth mouse | 1,900 | Physical mouse on iPhone (AssistiveTouch) |
| phone farm | 1,900 | SERP is ad fraud and "passive income"; brand risk. Owner decision |
| openclaw / hermes agent | 301,000 / 90,500 | Navigational. openclaw ios 320 is its companion app |
| control iphone from pc | 480 | Needs a Mac; publish only when remote CLI status is settled |

## Changes from the first pass

- Auto clicker moves from #1 to #5: no repeat command, speed unverified.
- iPhone automation is dropped: SERP intent is Shortcuts.
- The 165,000 screen-recording experiment is dropped: no product fit.
- New: EU mirroring page, with measured DE, FR, IT, ES, NL and UK data.
- New: wider mirroring hub cluster (how to mirror 3,600, mirroring app 2,900, screen mirror 1,900).
- New rejects: TikTok auto scroll, mirroring brand names, phone farm.

## Cross-check with the first pass, and what was built

The first pass also proposed developer comparisons: `libimobiledevice` 880, `maestro testing` 480,
`pymobiledevice3` 390, `scrcpy ios` 90 plus `scrcpy iphone` 50. They are parked: small volume and each
needs fresh primary-source and device tests. Its `iphone screen on mac` 170 and `use iphone on mac` 140
fold into the mirroring page. No other page beats the mirroring cluster on demand times fit.

Built (not deployed): `/docs/mirror-iphone-to-mac`, `/docs/iphone-mirroring-eu`,
`/docs/iphone-mirroring-not-working`, a "Mirror and control" sidebar group, and two README links.
Control from Mac is a section of the mirroring page, not its own URL, to avoid near-duplicate pages.
