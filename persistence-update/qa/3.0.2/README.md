# Persistence 3.0.2 beta

[Release notes](../../../.github/release-notes/v3.0.2-beta.md) · [Screenshots](screenshots/) · [Before and after viewer](compare.html) · [Installer measurements](../../benchmarks/update-retry.md) · [Wallpaper measurements](../../benchmarks/background-effects.md)

These 21 pairs compare the shipped 3.0.1 beta with 3.0.2-beta on Linux x64. Open `compare.html` locally with its `screenshots` directory beside it. Choose a scene, drag the divider or use Before and After. Left and right move between scenes when focus is outside the selector and slider. The [capture list](screenshots.json) records dimensions, file sizes and SHA-256 digests.

[![Angelcore with Orbit, a chart and code changes](detail/orbit-session.png)](detail/orbit-session.png)

[Watch the 37-second screen recording](https://raw.githubusercontent.com/Master0fFate/fateUI/refs/heads/persistence/persistence-update/qa/3.0.2/motion.mp4) · 1080p60 · Silent

The recording opens with prompt navigation. The Angelcore chart appears at 0:11 and the wallpaper controls at 0:21. All three scenes use local demo data.

For the look above, download [Orbit](../../../examples/wallpapers/Orbit.png), choose Angelcore and Monochrome, then set Mono dither to 34% density and 18% strength. The RX-7 conversation and change to the gearing are a local demonstration.

## Chat

[![Angelcore interactive answer](detail/angelcore-chart.png)](screenshots/angelcore-chart-full-after.png)

| View | 3.0.1-beta | 3.0.2-beta |
|---|---|---|
| Angelcore · Interactive answer | [Before](screenshots/angelcore-chart-full-before.png) | [After](screenshots/angelcore-chart-full-after.png) |
| Angelcore · Source | [Before](screenshots/angelcore-source-before.png) | [After](screenshots/angelcore-source-after.png) |
| Angelcore · Prompt wheel | [Before](screenshots/wheel-angelcore-before.png) | [After](screenshots/wheel-angelcore-after.png) |
| Graphite · Prompt wheel | [Before](screenshots/wheel-graphite-before.png) | [After](screenshots/wheel-graphite-after.png) |
| Forest · Prompt wheel | [Before](screenshots/wheel-forest-before.png) | [After](screenshots/wheel-forest-after.png) |
| M3 Expressive · Prompt wheel | [Before](screenshots/wheel-expressive-before.png) | [After](screenshots/wheel-expressive-after.png) |
| Transcript · Scroll | [Before](screenshots/windows-scrolled-before.png) | [After](screenshots/windows-scrolled-after.png) |

The left wheel shows at most 17 marks even in a 5,000-entry session. Keyboard, pointer, wheel and drag input reach earlier prompts without sending or changing the draft. A single long answer uses page stops. Hover previews are temporary. The current session keeps its left edge in Angelcore.

[Long history](detail/history-wheel.png) · [Graphite](detail/wheel-graphite-preview.png) · [Forest](detail/wheel-forest-preview.png) · [Angelcore](detail/wheel-angelcore-preview.png) · [M3 Expressive](detail/wheel-expressive-preview.png)

## Window layout

| View | 3.0.1-beta | 3.0.2-beta |
|---|---|---|
| Windows layout · New chat | [Before](screenshots/windows-home-before.png) | [After](screenshots/windows-home-after.png) |
| Windows layout · Session | [Before](screenshots/windows-session-before.png) | [After](screenshots/windows-session-after.png) |
| macOS layout · New chat | [Before](screenshots/macos-home-before.png) | [After](screenshots/macos-home-after.png) |
| macOS layout · Session | [Before](screenshots/macos-session-before.png) | [After](screenshots/macos-session-after.png) |
| Linux · New chat | [Before](screenshots/linux-home-before.png) | [After](screenshots/linux-home-after.png) |
| Linux · Session | [Before](screenshots/linux-session-before.png) | [After](screenshots/linux-session-after.png) |

The Windows and macOS images use the app’s platform styles in a Linux Electron window, including left-side macOS controls. These captures demonstrate layout only. They cannot establish native window behavior. The Orbit illustration is a deterministic canvas drawing. The Orchard Spring conversation is an offline sample with scripted responses.

At 1664 × 960, the new-chat image starts at y = 0, up from y = 72. In a session, the image spans x = 264–1332 between the panes, removing both 6-pixel gaps. The transcript starts at the bottom of the header. In all four wheel captures the right control has 18 pixels of space above and to its right, directly below the inspector toggle. The wheel stays outside the transcript. The centers of the transcript and composer coincide. Messages travel 96–114 pixels under the editor area as they fade. The last message remains readable when scrolled to the bottom. [Layout measurements in CSS pixels](layout.json)

## Wallpapers

Choose **Settings → Skins → Conversation background**. Open the eye control for live adjustments. Escape returns to the same place in Settings. Each pattern retains its own spacing. Strength applies to the whole wallpaper.

[![Changing density on the workspace](detail/mono-16.png)](detail/mono-16.png)

| Check | Captures |
|---|---|
| Mono at constant 16% strength | [12% density](detail/mono-sparse.png) · [34%](detail/mono-16.png) · [65%](detail/mono-dense.png) |
| Pattern and spacing | [Chooser](detail/pattern-selector.png) · [Halftone](detail/halftone.png) · [Scanlines](detail/scanlines.png) |
| Angelcore controls | [Wide](detail/angelcore-live.png) · [830 × 610 at 175% zoom](detail/zoomed-live.png) |

A first-use review with an isolated profile exposed three problems. People could miss the sample zoom, the settings dialog obscured the real workspace, and switching patterns could swallow the next strength adjustment. The sample now has a zoom control, the picker includes swatches, and the workspace preview accepts changes while the previous pattern finishes rendering. Both sliders stayed inside the window at 175% zoom.

The [Zeron prompt wheel](https://github.com/zeronsh/zeron/pull/1548) and [ordered wallpaper effect](https://github.com/zeronsh/zeron/blob/83e151355fd61f063cc3ab758b50d16f6ae5eb08/apps/zgx/ui/ds/effects.luau) informed the design. We compared [Paper’s dithering](https://github.com/paper-design/shaders/blob/0b37965274993bdc37217cdb70bbbed6360a3b40/packages/shaders/src/shaders/image-dithering.ts) and [halftone dots](https://github.com/paper-design/shaders/blob/0b37965274993bdc37217cdb70bbbed6360a3b40/packages/shaders/src/shaders/halftone-dots.ts). Fate UI uses an ordered 8 × 8 matrix with softened dot edges. Halftone varies the size of circles on a square grid. Scanlines are horizontal and start nine CSS pixels apart. Angelcore answers keep their own fine mask independent of the wallpaper.

### Same photograph in both builds

| View | 3.0.1-beta | 3.0.2-beta |
|---|---|---|
| Wallpaper · Color dither | [Before](screenshots/wallpaper-color-before.png) | [After](screenshots/wallpaper-color-after.png) |
| Wallpaper · Mono dither | [Before](screenshots/wallpaper-mono-before.png) | [After](screenshots/wallpaper-mono-after.png) |
| Wallpaper · Halftone | [Before](screenshots/wallpaper-halftone-before.png) | [After](screenshots/wallpaper-halftone-after.png) |
| Wallpaper · Diamond | [Before](screenshots/wallpaper-diamond-before.png) | [After](screenshots/wallpaper-diamond-after.png) |
| Wallpaper · ASCII | [Before](screenshots/wallpaper-ascii-before.png) | [After](screenshots/wallpaper-ascii-after.png) |
| Wallpaper · Scanlines | [Before](screenshots/wallpaper-scanlines-before.png) | [After](screenshots/wallpaper-scanlines-after.png) |
| Wallpaper · Original | [Before](screenshots/wallpaper-original-before.png) | [After](screenshots/wallpaper-original-after.png) |
| Wallpaper · Settings | [Before](screenshots/wallpaper-settings-before.png) | [After](screenshots/wallpaper-settings-after.png) |

The seven effects use the same NASA/CXC/JPL-Caltech/STScI [image of the Small Magellanic Cloud](https://images.nasa.gov/details/PIA16884) at 16% strength. Captures are 1920 × 1080. The sample in Settings uses the actual effect. Click it to inspect the texture at native resolution. In the [storage comparison](../../benchmarks/background-effects.md), the first import was larger and the full sequence wrote 30.4% fewer image bytes to IndexedDB.

## Verified installers

[Release workflow](https://github.com/Master0fFate/fateUI/actions/runs/49624210453) · [Installer hashes, run results and measurements](verified-build.json)

Both [main](https://github.com/Master0fFate/fateUI/actions/runs/49615517637) and the [release tag](https://github.com/Master0fFate/fateUI/actions/runs/49624210453) built commit [`6cf7e04`](https://github.com/Master0fFate/fateUI/commit/6cf7e048beabde1f79a78fe949209f6d6984eb60). All four platforms passed the 149 desktop journeys on main without a retry. On the tag, Windows needed one retry for the Code Mode CLI scenario. The first attempt recorded a successful exit as an ordinary command and kept the task open. The retry recognized the check. No journey was skipped. Windows also passed a native installation and upgrade. The original report did not include a Windows error code, so we could not establish the cause on that PC.

We checked the eight installer files against the tag workflow archives and verified the staged `SHA256SUMS`. The workflow tracks publication separately. The two Windows filenames contain identical bytes. Stable remains at 2.6.0. This beta uses SHA-256 checksums and has no detached signature, Authenticode signature, Apple Developer ID signature or notarization.

The packaged Linux 3.0.1 beta checked an isolated feed using the tagged AppImage. Opting into pre-releases staged the 230,025,306-byte download. Turning them off removed it without launching it. The check used the staged files before publication.

### Disk writes in the packaged Linux app

| Exercise | Pi Durable | Legacy JSON |
|---|---:|---:|
| Task log writes after a 200 KiB prefix at 8 B/s | 80 B in 10 s | 64 B in 8 s |
| Task log writes after an 8 MiB prefix at 8 B/s | 240 B in 30 s | 240 B in 30 s |
| Task log bytes written for a 245 MiB line | 16,777,134 B | 16,777,134 B |
| Idle process storage writes over 90 s | 53,248 B | 65,536 B |

Both large-line runs marked the output as partial. Both terminal runs created no task log. The idle traces contained only Chromium profile and temporary-file activity. These Linux measurements cover the sampled workloads. Physical SSD wear and other operating systems require separate measurement. [Reproduction harness](../../benchmarks/disk/)

## QA before publication

| Workflow | Result |
|---|---|
| First launch, project and editing | The first pass exposed a width change between the empty session and the first prompt. Both now share the same column. The journey passed through tool output, diff, Git history, worktrees and session switching. |
| Long-running chat | The first Page Up occasionally stayed at the bottom under load. Short jumps now finish on the requested virtual row, and new input cancels the previous motion. The expanded journey covers End, Page Up and Arrow Up in rapid succession, search, a multiline match, zoom and an unsent draft. |
| Skin authors | Create, save, switch, reopen, import, export and remove a skin, including custom wheel and fade settings. Check the same draft across skin changes. |
| Angelcore | Check square controls, source, centered Send, chart interaction, an active-session marker and no marker on the inactive session. |
| Wallpaper | Inspect all seven modes through Settings. Decode the rendered images, measure midtone coverage and 8-pixel repetition, switch palette, reopen twice and remove the image. Invalid input leaves the existing image intact. |
| Updater | Reject a corrupt download and changes after verification. Reuse an intact file after a fresh checksum check. Retry after a refused handoff. Clear a pending beta after opt-out. Reclaim installed or abandoned files offline. Keep links, unrelated files and an active AppImage. |

The initial Electron run passed 147 of 149 journeys. The two failures involved the chat width and Page Up. After corrections, 20 affected journeys passed and the versioned candidate passed four checks covering background storage, long history and two update paths from 3.0.1-beta. The web run passed all 40 journeys across the JSON and Pi Durable backends. Chromium passed the authenticated bundle smoke check.

After the wallpaper redesign, 66 desktop journeys passed. A later check of the new workspace preview expected four writes where the trace showed three. It now verifies the exact keys before, during and after each drag. That check passed. The same run reproduced the long-history failure under load. All eight final journeys passed, covering the revised navigation, streamed output in three performance modes, background persistence and all built-in skins. Counts overlap. [Local run results including failures](journeys.json)

Recording the wheel revealed that several short prompts shared the same final scroll position. Three mouse notches now select prompts 13, 12 and 11 in order from prompt 14. Six desktop journeys passed. The first browser fixture omitted the previous turns. After enabling transcript retention, it sent a prompt before the next reply rendered. The browser check now waits for each visible reply and the Send action to become available. All six browser journeys passed across both storage backends.

[The first cross-platform run of this redesign](https://github.com/Master0fFate/fateUI/actions/runs/49602512343) caught an Activity focus failure on Linux and Windows after restoring a compacted chat. Focus now waits for the transcript and the requested card. Five local journeys passed at 1280 × 1024, including that exact edit, restart and keyboard-focus check.

[The next run](https://github.com/Master0fFate/fateUI/actions/runs/49607093227) passed the Linux restart check. It exposed a separate 12-pixel shift when the list measured the top spacer after Home during streaming. Home and search now account for the spacer in their target. The full browser suite passed all 42 journeys before this adjustment. Five targeted desktop journeys and the updated browser check on both backends passed after it. The Home check requires a scroll offset below one pixel.

[The following Linux job](https://github.com/Master0fFate/fateUI/actions/runs/49610788697) passed the streaming check. In a separate 5,000-entry session, End → Page Up → Up sometimes left the view at the bottom. The local diagnostic did not reproduce that failure in 24 sequences before the change. The wheel now handles rapid keyboard input immediately, and delayed scroll events cannot resume automatic following while reading a selected prompt. Five standard desktop journeys and a temporary 12-sequence stress run passed after the change. All 12 sequences landed on prompt 2,493. Both browser backends passed the same key sequence in a short session.

The Linux upgrade opened the **packaged** 3.0.1 beta and 3.0.2 beta with an isolated home directory and no user-data override. The new build moved the default profile, preserved local storage, the wallpaper and another instance slot, and removed the staged installer while keeping the neighboring text file. Chromium collected superseded images. The active files retained identical hashes, inodes, sizes and timestamps across cold starts. The home draft is memory-only in both builds. Save unsent text before quitting. [Upgrade measurements](profile.json)

A package-manager simulation using a private status file selected removal of the previous desktop package and installation of `fateui 3.0.2~beta`. It changed no system packages. The [installer retry benchmark](../../benchmarks/update-retry.md) uses an inert payload and a simulated file-manager refusal. No real installer runs inside that benchmark. The original Windows refusal has no supplied OS error code. The local run cannot establish its precise cause.

### Reproduce

From a checkout with dependencies, Electron and the matching Playwright browser installed, use a standard Linux user with a display or Xvfb.

```sh
pnpm typecheck
pnpm check:boundaries
pnpm build:e2e
xvfb-run -a -s '-screen 0 1920x1200x24' pnpm exec playwright test --retries=0
pnpm test:web
pnpm test:browser-smoke
```
