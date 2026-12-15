# Persistence 3.0.2 beta

[Release notes](../../../.github/release-notes/v3.0.2-beta.md) · [Screenshots](screenshots/) · [Before and after viewer](compare.html) · [Installer measurements](../../benchmarks/update-retry.md) · [Wallpaper measurements](../../benchmarks/background-effects.md)

These 21 pairs compare the shipped 3.0.1 beta with 3.0.2-beta on Linux x64. Open `compare.html` locally with its `screenshots` directory beside it. Choose a scene, drag the divider or use Before and After. Left and right move between scenes when focus is outside the selector and slider. The [capture list](screenshots.json) records dimensions, file sizes and SHA-256 digests.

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

The seven effects use the same NASA/CXC/JPL-Caltech/STScI [image of the Small Magellanic Cloud](https://images.nasa.gov/details/PIA16884) at 16% strength. Captures are 1920 × 1080. The sample in Settings uses the actual effect. Click it to inspect the texture at native resolution. In the [storage comparison](../../benchmarks/background-effects.md), the first import was larger while the full sequence wrote less image data to IndexedDB.

## QA before publication

| Workflow | Result |
|---|---|
| First launch, project and editing | The first pass exposed a width change between the empty session and the first prompt. Both now share the same column. The journey passed through tool output, diff, Git history, worktrees and session switching. |
| Long-running chat | A pending jump to the last row could override the first Page Up in a saved chat. Navigation now replaces that jump. The 5,000-entry journey passed twice after the fix, including search, a multiline match, zoom and an unsent draft. |
| Skin authors | Create, save, switch, reopen, import, export and remove a skin, including custom wheel and fade settings. Check the same draft across skin changes. |
| Angelcore | Check square controls, source, centered Send, chart interaction, an active-session marker and no marker on the inactive session. |
| Wallpaper | Inspect all seven modes through Settings. Decode the rendered images, measure midtone coverage and 8-pixel repetition, switch palette, reopen twice and remove the image. Invalid input leaves the existing image intact. |
| Updater | Reject a corrupt download and changes after verification. Reuse an intact file after a fresh checksum check. Retry after a refused handoff. Clear a pending beta after opt-out. Reclaim installed or abandoned files offline. Keep links, unrelated files and an active AppImage. |

The initial Electron run passed 147 of 149 journeys. Both failures are described above. All 20 affected journeys passed in the grouped rerun. The versioned candidate passed all four checks covering background storage, long history and the two update paths from 3.0.1-beta. The web run passed all 40 journeys across the JSON and Pi Durable backends. Chromium also passed the authenticated bundle smoke check. These counts overlap. [Local run results](journeys.json)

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
