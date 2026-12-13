---
title: Phonedriver competitor content evidence
description: Public sitemap inventory, actual page readings, and physical-iPhone topic seeds for Ghosthand.
---

# Phonedriver competitor content evidence

Research date: 2026-12-05. Primary-source website reading, not a product test or search-ranking audit. All competitor feature and performance statements below are attributed claims, not independently verified. Scope excludes Ghosthand cloud product recommendations.

## What public pages exist, and what was actually read?

### Takeaway
The site has 47 sitemap URLs: home, 25 docs URLs (index plus 24 guides), benchmarks, 11 comparison URLs (index plus 10 pages), FAQ, changelog, and seven blog URLs (index plus six articles). Its content combines client setup, device setup, practical jobs, comparisons, and engineering evidence. [Sitemap](https://phonedriver.dev/sitemap.xml)

### Cited Findings
- robots.txt permits all crawlers, explicitly including major AI crawlers, and declares one sitemap. It is a URL set, not a nested sitemap index. Both returned HTTP 200. [Robots](https://phonedriver.dev/robots.txt); [sitemap](https://phonedriver.dev/sitemap.xml)
- All 47 sitemap URLs returned HTTP 200 with substantive server-delivered HTML. No HTTP failures occurred. Reading used extracted main-body text, not search snippets. Full-body reads cover 24 pages (marked below); other successful fetches are inventory only.
- The linked RSS feed lists the same six blog articles. Internal-link inspection found no additional substantive HTML pages outside the sitemap; no dedicated /use-cases/ section was found. Use cases live in guides, home examples, and blog articles. [Feed](https://phonedriver.dev/blog/feed.xml); [docs index](https://phonedriver.dev/docs/); [home](https://phonedriver.dev/)
- Exact HTML titles and reading status:

| URL | HTML title | Reading status |
|---|---|---|
| [/](https://phonedriver.dev/) | phonedriver: MCP server for AI agents on Android and iOS phones | Read full extracted body |
| [/docs/](https://phonedriver.dev/docs/) | phonedriver docs: set up an AI agent to control a phone | Read full extracted body |
| [/docs/install/](https://phonedriver.dev/docs/install/) | Install phonedriver: npx, Homebrew, plugin or one prompt | Fetched; title inventoried only |
| [/docs/claude-code/](https://phonedriver.dev/docs/claude-code/) | How to let Claude Code control an Android phone or iPhone | Read full extracted body |
| [/docs/codex/](https://phonedriver.dev/docs/codex/) | How to let Codex control an Android phone or iPhone | Read full extracted body |
| [/docs/vs-code/](https://phonedriver.dev/docs/vs-code/) | How to let GitHub Copilot in VS Code control a phone over MCP | Read full extracted body |
| [/docs/cursor-and-mcp-clients/](https://phonedriver.dev/docs/cursor-and-mcp-clients/) | How to let Cursor, Gemini CLI, Zed or Cline control a phone | Read full extracted body |
| [/docs/android-emulator/](https://phonedriver.dev/docs/android-emulator/) | How to let an AI agent control an Android emulator over MCP | Fetched; title inventoried only |
| [/docs/android-phone/](https://phonedriver.dev/docs/android-phone/) | How to let an AI agent control a real Android phone over MCP | Fetched; title inventoried only |
| [/docs/ios-simulator/](https://phonedriver.dev/docs/ios-simulator/) | How to let an AI agent control the iOS Simulator over MCP | Fetched; title inventoried only |
| [/docs/several-agents-on-one-phone/](https://phonedriver.dev/docs/several-agents-on-one-phone/) | Run several AI agents on one Android phone at the same time | Fetched; title inventoried only |
| [/docs/iphone/](https://phonedriver.dev/docs/iphone/) | How to let an AI agent control a real iPhone or iPad over MCP | Read full extracted body |
| [/docs/iphone-from-windows/](https://phonedriver.dev/docs/iphone-from-windows/) | Control a real iPhone from Windows with an AI agent, no Mac | Read full extracted body |
| [/docs/test-a-mobile-app/](https://phonedriver.dev/docs/test-a-mobile-app/) | How to have Claude Code test an Android or iOS app on a device | Read full extracted body |
| [/docs/replay-in-ci/](https://phonedriver.dev/docs/replay-in-ci/) | Replay AI mobile test runs in GitHub Actions with no model | Fetched; title inventoried only |
| [/docs/qa-and-ci/](https://phonedriver.dev/docs/qa-and-ci/) | Assertions, self-healing replays and build diffs for mobile CI | Fetched; title inventoried only |
| [/docs/sdks/](https://phonedriver.dev/docs/sdks/) | Mobile UI tests in TypeScript or Python, with no model | Fetched; title inventoried only |
| [/docs/forks-and-scenes/](https://phonedriver.dev/docs/forks-and-scenes/) | Fork an emulator, rewind app data, test two phones at once | Fetched; title inventoried only |
| [/docs/app-sight/](https://phonedriver.dev/docs/app-sight/) | Source lines, network requests and frame costs for a mobile app | Fetched; title inventoried only |
| [/docs/approval-guard/](https://phonedriver.dev/docs/approval-guard/) | How to keep an AI agent from spending your money on a phone | Fetched; title inventoried only |
| [/docs/live/](https://phonedriver.dev/docs/live/) | Watch an AI agent use a phone live, and approve its taps | Fetched; title inventoried only |
| [/docs/passwords/](https://phonedriver.dev/docs/passwords/) | Let an AI agent log in on a phone without seeing your password | Read full extracted body |
| [/docs/no-telemetry/](https://phonedriver.dev/docs/no-telemetry/) | Does phonedriver send telemetry? No, and a test proves it | Read full extracted body |
| [/docs/shell/](https://phonedriver.dev/docs/shell/) | How to run device commands with the phonedriver shell | Fetched; title inventoried only |
| [/docs/read-a-web-page/](https://phonedriver.dev/docs/read-a-web-page/) | Read a web page on Android as text with phonedriver page | Fetched; title inventoried only |
| [/docs/troubleshooting/](https://phonedriver.dev/docs/troubleshooting/) | phonedriver troubleshooting: doctor, exit codes, common errors | Read full extracted body |
| [/benchmarks/](https://phonedriver.dev/benchmarks/) | phonedriver benchmarks: 6.9x fewer tokens, 247x faster than adb | Fetched; title inventoried only |
| [/compare/](https://phonedriver.dev/compare/) | Mobile MCP servers compared: phonedriver and alternatives | Read full extracted body |
| [/compare/adb/](https://phonedriver.dev/compare/adb/) | phonedriver vs adb: 204x faster screen reads for AI agents | Fetched; title inventoried only |
| [/compare/mobile-mcp/](https://phonedriver.dev/compare/mobile-mcp/) | phonedriver vs mobile-mcp: 6.9x fewer tokens on mobile jobs | Read full extracted body |
| [/compare/mobile-mcp-alternatives/](https://phonedriver.dev/compare/mobile-mcp-alternatives/) | mobile-mcp alternatives in 2026: 7 tools for AI agents on phones | Read full extracted body |
| [/compare/phone-harness/](https://phonedriver.dev/compare/phone-harness/) | phonedriver vs phone-harness: speed, tokens and iOS paths | Fetched; title inventoried only |
| [/compare/appium/](https://phonedriver.dev/compare/appium/) | phonedriver vs Appium MCP: an Appium alternative for AI agents | Read full extracted body |
| [/compare/maestro/](https://phonedriver.dev/compare/maestro/) | phonedriver vs Maestro MCP: YAML suites vs live AI agents | Read full extracted body |
| [/compare/zerotap/](https://phonedriver.dev/compare/zerotap/) | phonedriver vs zerotap: Android & iOS MCP servers compared | Fetched; title inventoried only |
| [/compare/simulator-use/](https://phonedriver.dev/compare/simulator-use/) | phonedriver vs simulator-use: iOS Simulator & real phones | Fetched; title inventoried only |
| [/compare/argent/](https://phonedriver.dev/compare/argent/) | phonedriver vs Argent: an Argent alternative with shorter replies | Fetched; title inventoried only |
| [/compare/agent-device/](https://phonedriver.dev/compare/agent-device/) | phonedriver vs agent-device: tokens, speed, and targets | Fetched; title inventoried only |
| [/faq/](https://phonedriver.dev/faq/) | phonedriver FAQ: AI agents on Android phones and iPhones | Fetched; title inventoried only |
| [/changelog/](https://phonedriver.dev/changelog/) | phonedriver changelog: every release and what changed | Fetched; title inventoried only |
| [/blog/](https://phonedriver.dev/blog/) | phonedriver blog: AI phone agents, benchmarks and design | Read full extracted body |
| [/blog/phonedriver-0-2-0/](https://phonedriver.dev/blog/phonedriver-0-2-0/) | phonedriver 0.2.0: the iOS Simulator without XCTest | Read full extracted body |
| [/blog/how-phonedriver-works/](https://phonedriver.dev/blog/how-phonedriver-works/) | How phonedriver works: reading a phone without uiautomator dump | Read full extracted body |
| [/blog/how-phonedriver-reads-a-screen-170x-faster-than-adb/](https://phonedriver.dev/blog/how-phonedriver-reads-a-screen-170x-faster-than-adb/) | How phonedriver reads a phone's screen 170x faster than adb | Read full extracted body |
| [/blog/phonedriver-vs-mobile-mcp-vs-phone-harness-vs-adb-real-phone-jobs/](https://phonedriver.dev/blog/phonedriver-vs-mobile-mcp-vs-phone-harness-vs-adb-real-phone-jobs/) | phonedriver vs mobile-mcp, phone-harness and adb benchmark | Read full extracted body |
| [/blog/letting-claude-order-dinner-without-letting-it-spend-your-money/](https://phonedriver.dev/blog/letting-claude-order-dinner-without-letting-it-spend-your-money/) | Letting Claude order dinner without letting it spend your money | Read full extracted body |
| [/blog/benchmarking-ai-agents-on-jobs-only-a-phone-can-do/](https://phonedriver.dev/blog/benchmarking-ai-agents-on-jobs-only-a-phone-can-do/) | Benchmarking AI agents on jobs only a phone can do \| phonedriver | Read full extracted body |

### Inferences
- This is an intent-organized library, not just a command reference. Separate client and device guides can each answer a specific setup search and link to a working example.
- The RSS and sitemap agree on blog coverage. This does not prove that no unlinked pages exist.

### Gaps
- No Search Console, rankings, clicks, backlinks, keyword volumes, conversion data, or indexing status was available. No volume estimates were made.
- Fetching is not full reading: benchmarks, changelog, FAQ, and the unmarked docs/comparisons were not substantively reviewed. External repositories and benchmark datasets were not independently audited.
- Videos and interactive diagrams were not played; text, captions, and embedded transcripts were read. No browser-render or accessibility audit was performed.

## What substantive value do the reviewed pages provide?

### Takeaway
The strongest pattern is a concrete setup or problem, commands and observed output, then platform limits. Engineering articles and comparisons link claims to tests and disclose weaknesses. These are useful editorial patterns; the competitor's results are not Ghosthand evidence.

### Cited Findings
- **Client-specific setup:** Claude Code distinguishes controlling the phone from Claude Remote Control, offers MCP and plugin routes, device selection, example tasks, output, and headless behavior. Codex adds TOML configuration and explicitly says its plugin was checked while benchmarks ran in Claude Code. [Claude Code](https://phonedriver.dev/docs/claude-code/); [Codex](https://phonedriver.dev/docs/codex/)
- **Other clients:** VS Code explains its distinct `servers` config key; the combined Cursor/Gemini/Zed/Cline page covers file locations and protocol differences. Both say these instructions derive from client docs rather than all being daily-tested integrations. [VS Code](https://phonedriver.dev/docs/vs-code/); [other clients](https://phonedriver.dev/docs/cursor-and-mcp-clients/)
- **Physical iPhone setup:** Explains signing, free Apple IDs, Developer Mode, USB/Wi-Fi, locking, tested devices, and limitations. The Windows guide gives an actual Sideloadly/runner/DDI setup, a tested-vs-untested matrix, and warns that Windows cannot build iOS apps. These are much more substantive than generic “AI controls iPhone” pages. [iPhone](https://phonedriver.dev/docs/iphone/); [Windows](https://phonedriver.dev/docs/iphone-from-windows/)
- **Testing use case:** Build install, checking what the agent sees, exploratory bug-hunt prompts, saved replay, recording, accessibility checks, crash/permission diagnosis, and framework caveats. It explicitly says direct physical-iPhone installation is not implemented and React Native/Expo/Flutter apps were not personally tested. Its planted-bug results are Android-emulator results, not physical-iPhone evidence. [Test a mobile app](https://phonedriver.dev/docs/test-a-mobile-app/)
- **Privacy and credentials:** Separates “model never received password” from “typed value redacted in logs”; explains manual handoff and environment-fed replay limits. Network documentation lists connections, local artifacts, its sandbox-test scope, and that the MCP client still sends screen content to the selected model provider. [Passwords](https://phonedriver.dev/docs/passwords/); [network/telemetry](https://phonedriver.dev/docs/no-telemetry/)
- **Troubleshooting:** Specific symptoms, diagnostics, log locations, exit codes, device conflicts, empty trees, iOS latency, and recovery commands. This serves failure-state searches instead of just repeating setup. [Troubleshooting](https://phonedriver.dev/docs/troubleshooting/)
- **Comparison intent:** Mobile-mcp page covers output shape, token totals, licensing, platforms, telemetry, limitations, and when to choose the other tool. Alternatives page maps seven alternatives to different jobs, rather than claiming one universal winner. [Mobile-mcp](https://phonedriver.dev/compare/mobile-mcp/); [alternatives](https://phonedriver.dev/compare/mobile-mcp-alternatives/)
- **Appium and Maestro:** Separates live agent exploration from maintained test suites and discusses real-iPhone versus simulator coverage. Appium page limits its measured result to WDA screen reads on a simulator, not whole-Appium or Android performance. Maestro page explicitly says it has no head-to-head speed/token benchmark. [Appium](https://phonedriver.dev/compare/appium/); [Maestro](https://phonedriver.dev/compare/maestro/)
- **Architecture article:** Covers stale element references in recycled lists, resident helpers versus repeated startup, screen settling, compact screen output, iOS runner trade-offs, and empty accessibility-tree fallback. Value comes from concrete failure modes and measured scope. [How it works](https://phonedriver.dev/blog/how-phonedriver-works/)
- **Latency article:** Explains the process-startup cost behind its adb claim, stale screenshot bugs, profiling a settled tap, and why model turns can matter more than tiny device optimizations. It distinguishes screenshots, reads, taps, and settled actions. [Speed article](https://phonedriver.dev/blog/how-phonedriver-reads-a-screen-170x-faster-than-adb/)
- **Task benchmark article:** Reports 6.9x aggregate token difference versus mobile-mcp over nine Android-emulator jobs; explains history growth, tool-schema overhead, and extra observation turns. It discloses author-selected tasks, unequal pass counts, fixes applied only to its own tool, discarded runs, and competitor wins. Tokens include cached tokens, so this is not a direct API-bill ratio. [Nine-job comparison](https://phonedriver.dev/blog/phonedriver-vs-mobile-mcp-vs-phone-harness-vs-adb-real-phone-jobs/)
- **Benchmark-method article:** Rejects tasks solved by a shell shortcut when evaluating screen interaction. Covers photo cropping, message flags, app settings, cross-app transfer, and planted UI bugs; checks resulting device state and tests graders before running agents. Explicitly excludes physical phones, iOS, and real sign-in from its evidence. [Method](https://phonedriver.dev/blog/benchmarking-ai-agents-on-jobs-only-a-phone-can-do/)
- **Concrete demo story:** Describes a pizza-order flow ending at a declined payment; explains deterministic label matching, client approval handling, and blind spots. Useful as a worked demonstration, not proof of a universal payment safeguard. [Dinner demo](https://phonedriver.dev/blog/letting-claude-order-dinner-without-letting-it-spend-your-money/)
- **Release engineering:** The 0.2.0 article details simulator startup, hardware-keyboard behavior, Android unchanged-screen caching, and a source-mapping feature disabled after incorrect results. It marks fake-only tests and says comparative benchmarks were being rerun. [0.2.0](https://phonedriver.dev/blog/phonedriver-0-2-0/)
- **Inconsistencies to preserve:** The speed article retains 170x in its title and opening while embedded tables show 247x; the compare index mixes 204x and 247x. The testing guide says saved replay does not self-heal while also linking `replay --heal`. The release article says the comparative suites are pre-0.2.0, while the architecture article labels a speed summary 0.2.0. Treat version-sensitive claims cautiously. [Speed](https://phonedriver.dev/blog/how-phonedriver-reads-a-screen-170x-faster-than-adb/); [compare index](https://phonedriver.dev/compare/); [testing](https://phonedriver.dev/docs/test-a-mobile-app/); [release](https://phonedriver.dev/blog/phonedriver-0-2-0/); [architecture](https://phonedriver.dev/blog/how-phonedriver-works/)

### Inferences
- Setup pages can serve acquisition while technical articles provide reasons to trust the tool. A command reference alone does not provide both.
- A comparison should state who should choose the other product and clearly separate measurements from feature claims.
- Failure stories with screenshots, commands, and verified outcomes are stronger source material than unsupported “best tool” lists.
- The repeated cross-links between setup, comparisons, use cases, and evidence give readers a clear next step.

### Gaps
- No competitor claim was reproduced on a phone. Do not reuse its ratios, coverage claims about other products, or feature tables as independently established facts.
- Internal freshness problems mean any new comparison needs a date, exact versions, and fresh checks of both tools.

## Which topic seeds fit Ghosthand's released physical-iPhone product?

### Takeaway
Prioritize physical-iPhone setup by agent, verified app workflows, troubleshooting, and honest comparisons. These are editorial inferences from the competitor pages, not measured keyword opportunities. Confirm Ghosthand capabilities and existing page coverage before writing.

### Cited Findings
- Client pages demonstrate distinct questions for Claude Code, Codex, Cursor, and Copilot. Physical-iPhone and Windows pages demonstrate that host prerequisites materially change the answer. [Claude Code](https://phonedriver.dev/docs/claude-code/); [Codex](https://phonedriver.dev/docs/codex/); [Windows](https://phonedriver.dev/docs/iphone-from-windows/)
- The site turns actual task transcripts and engineering failures into articles rather than relying only on feature lists. [Home](https://phonedriver.dev/); [architecture](https://phonedriver.dev/blog/how-phonedriver-works/); [benchmark method](https://phonedriver.dev/blog/benchmarking-ai-agents-on-jobs-only-a-phone-can-do/)
- Its comparisons and troubleshooting pages address tool selection and failed setup, respectively. [Appium](https://phonedriver.dev/compare/appium/); [Maestro](https://phonedriver.dev/compare/maestro/); [troubleshooting](https://phonedriver.dev/docs/troubleshooting/)

### Inferences
Potential titles/angles, all conditional on a verified released Ghosthand workflow:

| Topic seed | Reader need / required evidence |
|---|---|
| Let Claude Code control your real iPhone | Exact current install and MCP/CLI setup, permissions, first successful screenshot and action. Explain distinction from controlling Claude on a phone. |
| Connect Codex to a physical iPhone | Tested client configuration and a short real-phone task, not a renamed Claude tutorial. |
| Use Cursor or Copilot with an iPhone MCP server | Test each client's current remote-MCP authentication flow; split only where instructions differ materially. |
| Control an iPhone from Windows or Linux through your Mac | Clearly state the paired-Mac requirement and released remote path. Never imply local USB control without a Mac merely because a competitor offers it. |
| Test iPhone onboarding with an AI agent | A real installed app, invalid-input and first-run paths, screenshots, reproduction steps, and verified final state. Do not claim deterministic replay or CI features without product evidence. |
| Why iPhone automation taps fail | Reproduce supported cases such as locked screen, permissions, hidden system alerts, stale screens, and animations; show diagnostics and precise recovery. |
| Automate an iPhone app that has no API | One concrete released workflow using a real app, a recording, and a verified result. Choose the app from customer demand, not invented volume. |
| Read iPhone screen text and tap a label | Show OCR output, supported language behavior, coordinates versus labels, and failure cases. Do not claim an accessibility-tree implementation if Ghosthand uses OCR. |
| Record a real iPhone workflow for a bug report | Show screen recording plus reproducible steps and the resulting artifact. Confirm the current recording interface. |
| Ghosthand vs phonedriver for physical iPhones | Freshly test setup requirements, host support, control methods, remote access, signing, supported tasks, licensing/pricing, and limits. No borrowed benchmark ratios. |
| Ghosthand vs Appium or Maestro for real-iPhone tasks | Help choose between existing automation suites and live app operation. Verify current upstream physical-device support directly. |
| What an iPhone AI agent sends to its model | Document actual Ghosthand telemetry, screen transport, logs, retention, credential handoff, and model-provider boundaries. Do not borrow “no telemetry.” |
| How to measure whether an iPhone agent finished the job | Publish a small reproducible physical-phone evaluation, with exact devices/versions, final-state checks, failed runs, and separate timings/tokens. |

### Gaps
- This assignment did not audit Ghosthand's current public pages, so the seeds are not confirmed missing pages.
- No recommendation to market rented/cloud iPhones, unreleased cloud installation, or simulator features.
- These seeds have no search-volume or ranking-difficulty estimates. Priorities need first-party customer questions, Search Console data, or a separate demand study.
