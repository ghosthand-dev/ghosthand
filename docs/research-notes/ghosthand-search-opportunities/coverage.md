# Ghosthand public content coverage and editorial opportunities

## 1. What does the public site already cover?

### Takeaway

The site has extensive command documentation, but most broad use cases live inside one long homepage. The strongest gap is intent-led guidance that helps a visitor choose a method and complete an outcome, rather than more command reference pages. Audit date: 2026-12-05. Sources below were fetched directly; this is a coverage audit, not a search-volume or ranking study.

### Cited Findings

- The live sitemap contains **180 URLs**: 58 under `/docs/cli/`, 47 under `/docs/mcp/`, 63 generated API reference URLs under `/api/`, and 12 others (including API overview). Counts are from `<loc>` elements, not Google's index. There are no `/guides/`, `/compare/`, or `/blog/` entries. [Live sitemap](https://ghosthand.dev/sitemap.xml)
- The local navigation separates Docs, CLI, API and MCP. Human guides are pricing, send-media, system-dialogs and xctest-mode; scroll and relative-pointer are under Internals. Most CLI pages are generated reference. Source inspected: `website/docs.jsonc` and `website/src/docs/`. The public sitemap confirms the reference-heavy structure, but differs from the checkout. [Live sitemap](https://ghosthand.dev/sitemap.xml)
- The homepage title is **“Control your iPhone with AI agents”**. Its rendered content includes setup, manual Take Control, recording, photos/files, remote MCP, agent workflows and extensive troubleshooting. These topics are covered, but not by separate demand-led landing pages. [Homepage](https://ghosthand.dev/)
- The dedicated MCP overview already targets **“MCP server to control an iPhone from any agent”** and contains Claude Code, Cursor and OpenCode configuration plus remote setup. A generic new “iPhone MCP server” page would overlap heavily. [MCP overview](https://ghosthand.dev/docs/mcp/overview)
- `/docs/xctest-mode` already provides a substantive Bluetooth-versus-XCTest comparison, setup, Developer Mode, signing, limitations and troubleshooting. It explicitly uses WebDriverAgent, the runner Appium uses. [XCTest mode](https://ghosthand.dev/docs/xctest-mode)
- `/docs/send-media` already owns the concrete Mac-to-iPhone Photos workflow for TikTok/Instagram uploads, including Safari sharing and offline VLC transfer. This is an existing editorial asset, not a missing article. [Send media](https://ghosthand.dev/docs/send-media)
- `/docs/cli/dashboard` documents a live preview up to 30 fps and **Take Control**, which permits clicking, dragging and typing with the Mac keyboard. The title is only “ghosthand dashboard”, so the page describes the feature without explicitly targeting mirroring/control searches. [Dashboard reference](https://ghosthand.dev/docs/cli/dashboard)
- Recording is documented by `/docs/cli/record-start` and `/docs/cli/record-stop`; photo export by `/docs/cli/photo-pull`; file access by `/docs/cli/file-list`, `/file-pull`, `/file-push`. These are command-oriented pages rather than method-selection tutorials. [Recording](https://ghosthand.dev/docs/cli/record-start), [Photo export](https://ghosthand.dev/docs/cli/photo-pull), [File access](https://ghosthand.dev/docs/cli/file-list)
- The public download page is a short Mac installation funnel: open installer, sign in with the AI chat's Google account, plug in the iPhone. It is not a broad control/mirroring guide. [Download](https://ghosthand.dev/download)

### Inferences

| Cluster | Existing owner | Gap and recommended treatment |
| --- | --- | --- |
| Control iPhone from Mac | Homepage plus dashboard reference | Strong fit for a human-oriented complete setup/use guide, with mouse and keyboard demonstration. Keep homepage as brand/AI product overview. |
| Control iPhone from PC/Windows | Homepage remote MCP section; MCP overview | Conditional opportunity only. Explain Mac host requirement immediately. Do not promise direct Windows USB control. Resolve release/docs disagreement first. |
| Mirror iPhone screen | Dashboard reference and homepage preview | Preview/control use case exists. Start as a section of the Mac-control guide, not a near-duplicate landing page. Split only if query data shows a distinct mirroring intent. |
| Automation / AI / MCP | Homepage, MCP overview, task reference | Generic MCP is already owned. Add one real task-based walkthrough; expand existing overview for client setup instead of creating thin client clones. |
| Appium / iOS testing | XCTest guide plus control reference | A choice/comparison page can serve “which tool?” intent, while existing guide remains setup owner. Claims of test-runner or Appium compatibility need proof. |
| Photo / file transfer | Send-media guide and file/photo references | Outbound iPhone-to-Mac batch export is a distinct tutorial gap. Inbound Mac-to-Photos is already covered and should be improved in place. |
| Screen recording | Homepage and record-start/stop references | Good workflow tutorial gap: capture a real iPhone demo with sound while automation runs. Avoid a generic built-in iOS recording guide. |

### Gaps

- No Search Console, analytics, backlink metrics or keyword-volume data was accessed. The priority below is product-fit/coverage priority, not a measured traffic forecast.
- Sitemap presence does not establish indexation, rankings, canonical correctness or search visibility. This audit did not crawl all 180 URLs.
- The homepage contains enough overlapping material that new pages need intentional internal linking and unique scope. Existing long-page sections are not evidence of current search performance.

## 2. Which product limits must editorial pages state?

### Takeaway

Ghosthand is a Mac-hosted real-iPhone product. Its most attractive honest angles are mouse/keyboard control, AI task execution, and capture/export workflows. Public documentation contains release drift and contradictions; do not turn those into unconditional claims.

### Cited Findings

- **Host and connection:** live homepage says a real iPhone, Mac, USB cable and Bluetooth pairing are required in default mode; no jailbreak, Xcode or phone app. It lists macOS 14+ on Apple silicon/Intel, but says the Bluetooth private API was tested only on macOS 26.3. “No Xcode” is a default-mode claim, not an XCTest-mode claim. [Homepage](https://ghosthand.dev/)
- **Windows/Linux:** the live homepage says the CLI only runs on macOS and Linux, Windows and Simulator are unsupported. Remote MCP is separately documented as reaching signed-in Macs. Local `website/src/docs/cli/overview.md` adds Windows/Linux remote CLI support absent from the fetched live overview. Treat cross-platform CLI availability as unresolved release drift, not a shipped marketing fact. [Live homepage](https://ghosthand.dev/), [Live CLI overview](https://ghosthand.dev/docs/cli/overview), [Remote MCP](https://ghosthand.dev/docs/mcp/overview)
- **Human setup:** USB Trust, Bluetooth pairing, Google sign-in and Camera/Bluetooth permissions require initial user actions. Screenshots require an unlocked phone. The product is not zero-touch setup or locked-phone screen mirroring. [Homepage setup](https://ghosthand.dev/), [MCP onboarding](https://ghosthand.dev/docs/mcp/overview)
- **Mirroring:** documented dashboard preview is up to 30 fps. This is not evidence for 60/120 fps, zero latency, wireless-only use, gaming performance, or DRM capture. [Dashboard reference](https://ghosthand.dev/docs/cli/dashboard)
- **XCTest:** needs Xcode, an Apple development identity, Developer Mode, developer trust and UI Automation. A free signing identity needs rebuild after seven days. It cannot lock/unlock/mute; a runner start may need a person to enter the phone passcode. Hidden-dialog screenshot support is explicitly unverified. Default Bluetooth mode is documented as about seven phones per Mac; XCTest has no Bluetooth limit, which is not a proof of unlimited device capacity. [XCTest guide](https://ghosthand.dev/docs/xctest-mode)
- **XCTest documentation conflict:** the live guide says keyboard shortcuts such as `cmd+space` and `cmd+c` work and the runner survives daemon restarts. The live control reference says shortcuts fail and first input after daemon start starts the runner. Do not publish either behavior as settled without release verification. [Guide](https://ghosthand.dev/docs/xctest-mode), [Control reference](https://ghosthand.dev/docs/cli/control)
- **Files are not full filesystem access:** default AFC root is media storage. `/Downloads` is iOS download databases, not Files app downloads. App Documents are available only for file-sharing apps. Copying a file into `/DCIM` does not add it to Photos. [File list](https://ghosthand.dev/docs/cli/file-list)
- **Photos:** Camera Roll export reads `/DCIM`; iCloud Optimize Storage may leave older originals off-device. Remote MCP photo pull has a 16 MiB total response limit. Do not promise complete iCloud backup or unrestricted full-library export. [Photo list](https://ghosthand.dev/docs/cli/photo-list), [Photo pull](https://ghosthand.dev/docs/cli/photo-pull)
- **Sending media:** upload supports up to 2 GB with a one-day link readable by anyone holding it; Safari share-sheet actions import to Photos. Offline/larger transfers use a file-sharing app such as VLC plus Files sharing. The old send-media guide says MCP can use a Mac path, but the live upload reference and MCP overview explicitly say bytes only, never Mac paths. Prefer the latter and repair the guide before reuse. [Send media](https://ghosthand.dev/docs/send-media), [Upload reference](https://ghosthand.dev/docs/cli/upload), [MCP overview](https://ghosthand.dev/docs/mcp/overview)
- **Recording:** H.264 video plus AAC device-output audio; `.mov`/`.mp4`; default five minutes, configurable 1–3600 seconds. A lease ending also ends the recording. Only one recording per phone; cannot start while locked/dark. Starting/stopping with audio can pause playing media, so start recording before playback. The Bluetooth pointer remains in video. Remote delivery is a blob up to 16 MiB or a one-day link up to 2 GB; larger files need local collection. No microphone/call/DRM capture promise is supported. [Record start](https://ghosthand.dev/docs/cli/record-start)
- **Free does not mean unlimited hosted AI:** one free iPhone, core features and no time limit; ten hosted phone-task prompts per UTC month. Pro is $99/month/Mac. Do not describe the ten-prompt allowance as a limit on all external-agent CLI/MCP calls. [Pricing](https://ghosthand.dev/docs/pricing)
- **Live/local drift:** local navigation includes `/docs/system-dialogs`, but that live URL returned HTTP 404 and is absent from the live sitemap. Conversely, sitemap still lists app-install and daemon-run CLI pages absent from current local navigation. [System-dialogs URL, 404 observed](https://ghosthand.dev/docs/system-dialogs), [Sitemap](https://ghosthand.dev/sitemap.xml)

### Inferences

- A PC landing page has high mismatch risk unless it is explicitly about remote control through an existing Mac. Keep the hardware requirement above the first CTA.
- “Appium alternative” can mean alternative workflow, not drop-in Appium server/client compatibility. Compare screen/OCR interaction versus a testing stack only after researching Appium separately.
- “No jailbreak” is supported; “no app on phone” needs a default-mode qualifier because XCTest installs WebDriverAgent and the offline media recipe uses VLC.
- Ship documentation consistency fixes before expanding pages that quote conflicting behavior. Avoid repeating private architecture or unreleased cloud-phone material.

### Gaps

- No device tests were run. Performance and compatibility numbers above are source claims, not fresh measurements.
- No evidence here establishes DOM/accessibility selectors, test assertion framework, CI integrations, simulator support, or Appium protocol compatibility. Do not invent these for an iOS testing landing page.
- Exact Windows/Linux release status needs confirmation outside this read-only public-content audit.

## 3. Which URLs should own new demand-led content?

### Takeaway

Use one `/guides/` namespace for new outcome-led pages and `/compare/` only for researched product choices. Keep existing reference and successful task-guide URLs. The priority list is a proposal, not measured keyword demand.

### Cited Findings

- Existing MCP and XCTest pages already have focused topic titles, while dashboard and record-start pages are named after commands. This supports improving current topic pages and adding separate outcome tutorials only where the intent differs. [MCP overview](https://ghosthand.dev/docs/mcp/overview), [XCTest guide](https://ghosthand.dev/docs/xctest-mode), [Dashboard](https://ghosthand.dev/docs/cli/dashboard), [Record start](https://ghosthand.dev/docs/cli/record-start)
- The existing send-media guide contains an end-to-end import recipe, whereas photo-pull is an option table and short example. Inbound and outbound transfer therefore have different current coverage. [Send media](https://ghosthand.dev/docs/send-media), [Photo pull](https://ghosthand.dev/docs/cli/photo-pull)

### Inferences

| Priority | Proposed owner | Editorial promise and boundaries |
| --- | --- | --- |
| 1 | `/guides/control-iphone-from-mac` | Human mouse/keyboard control walkthrough: USB trust, pairing, preview, Take Control, text input and troubleshooting. Include mirroring as one section. Link setup/download and dashboard reference. Do not duplicate the homepage's generic AI positioning. |
| 2 | `/guides/record-iphone-screen-on-mac` | Record a real device demo with device audio while an agent operates it. Cover start-before-playback, duration, pointer visibility, file retrieval. Link record-start/stop for exhaustive flags. |
| 3 | `/guides/transfer-iphone-photos-to-mac-command-line` | Export latest photos/videos or a DCIM folder by USB, verify outputs, explain iCloud originals and app-file boundaries. Keep Mac-to-iPhone Photos import at existing `/docs/send-media`. |
| 4 | `/guides/automate-iphone-with-ai` | One complete reproducible task with screenshots, prompt, feedback loop and recovery. Own practical AI automation, not “iPhone MCP server.” Link the existing MCP overview for client configuration and CLI overview for syntax. Publish only if the workflow is genuinely distinct from homepage examples. |
| 5 | `/compare/ghosthand-vs-appium` | Decision guide for real-device automation: setup, interaction model, test needs, maintenance, limitations. Link XCTest setup rather than copying it. Requires separate primary-source Appium research and real comparison evidence. |
| Conditional | `/guides/control-iphone-from-windows` | Remote MCP via an existing Mac, with architecture and prerequisites explicit. Publish only after cross-platform availability is settled. No native Windows USB or standalone Windows mirroring promise. |

**Do not create initially:** `/iphone-mcp`, `/mcp-server-iphone`, `/guides/iphone-mcp-server` (existing MCP overview owns this); a second send-media tutorial; separate “mirror iPhone Mac”, “iPhone screen on Mac” and “control iPhone Mac” pages sharing most copy; Appium/XCUITest/WebDriverAgent keyword variants with the same setup text.

**Internal-link ownership:** homepage links to outcome guides; each guide links to the relevant command reference and download page. References link back to the full workflow. Keep distinct titles/H1s and self-canonicals for genuinely distinct pages. Canonicalizing a new guide to a reference page would undermine its intended search ownership. If content is actually moved, use a redirect rather than leaving two full copies.

**Improve existing assets:** MCP overview remains the server and client-connection hub; XCTest guide remains mode setup/troubleshooting; send-media remains Mac-to-Photos import. Add client-specific pages only when each has unique setup, permissions and verified screenshots, not just a JSON configuration swap.

### Gaps

- These URL patterns are not existing pages and were not tested as live routes. Implementation must register them in navigation/sitemap and validate titles, canonical tags and crawlable links.
- Search-volume, competitor SERPs and Search Console query overlap must decide final order and whether mirroring deserves a separate page.
- Every proposed tutorial needs a current real-device run before publication. This audit supplies coverage and claim boundaries, not completed editorial copy.
