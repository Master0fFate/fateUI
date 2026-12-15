# Persistence

[3.0.2-beta QA and 21 new pairs](qa/3.0.2/README.md) · [3.0.1-beta QA and visual comparisons](qa/3.0.1-beta/README.md) · [3.0.0-beta release verification](qa/published-beta.md)

[Download the showcase](https://raw.githubusercontent.com/Master0fFate/fateUI/refs/heads/persistence/persistence-update/fateUI-showcase-1080p60.mp4) · 0:39 · 1080p60 · [Visual transcript and video checks](qa/showcase.md)

[Download the full comparison film](https://raw.githubusercontent.com/Master0fFate/fateUI/refs/heads/persistence/persistence-update/FateUI-Persistence.mp4) · 2:42 · 1080p60 · 52 comparisons with chapters and an original instrumental score

[104 original PNGs](screenshots/) · [Shot list for editing](shots.csv) · [Offline viewer](index.html)

Download this directory and open `index.html` in a browser. Use **←** and **→** to move between scenes, **B** for before, **A** for after, and **S** to drag a split across the same frame. The viewer works offline. On GitHub, use the direct links below.

| Before | After |
| --- | --- |
| [![Original workspace](screenshots/workbench-before.png)](screenshots/workbench-before.png) | [![Updated workspace](screenshots/workbench-after.png)](screenshots/workbench-after.png) |

### Video assets

Each `component-before.png` shares its pixel dimensions with `component-after.png`. All images are separate, without comparison labels. [shots.csv](shots.csv) gives the order, resolution, relative paths and a short note for each scene. Sizes vary between scenes to show narrow layouts and 200% zoom.

- **Before** uses the original [2f0ba83](https://github.com/Master0fFate/fateUI/commit/2f0ba8360bb6236bf1603fcac19c322f808b946c) application, recaptured with equivalent test data. Where a feature was missing, the image shows the original way to approach that task. Check the notes when choosing transitions.
- **After** shows the 3.0.0-beta interface. The [tested build](https://github.com/Master0fFate/fateUI/commit/56d289d57b52bebcbeda7c677697bcd38514b82f) supplied the desktop, Git, browser and packaged captures. Unchanged theme, layout, settings and Home scenes were also captured on [9a112d1](https://github.com/Master0fFate/fateUI/commit/9a112d1) in the same redesign. The original controls are visible in the historical **Before** frames.
- These are Linux desktop and browser captures using disposable workspaces, synthetic conversations and local provider fixtures. Zoom, pane visibility, theme and task state are intentional. The desktop and web routes can differ across versions.

### Evidence

See the [published beta checks](qa/published-beta.md) for the downloadable installers, update channels, recovery tests and changes made after the release. The [persona QA summary](qa/beta.md) covers the workflows that led to the redesign.

| Record | Contents |
| --- | --- |
| [Persistence saves](benchmarks/checkpoints.md) · [Trials](benchmarks/beta-verification/checkpoints.json) · [Crash tests](benchmarks/checkpoint-recovery.mjs) | Write volume, CPU time and recovery after abrupt exits with up to 12,000 file fingerprints. |
| [Slider motion](qa/published-beta.md#the-persistence-slider) · [Measurements](benchmarks/beta-verification/slider-motion.json) · [Runner](benchmarks/slider-motion.cjs) | Ten paired comparisons of the Default and Angelcore pulses, including CPU cost, frame timing and pixel checks. |
| [Status updates](benchmarks/persistence-reads.md) · [Samples](benchmarks/persistence-reads.json) | Cost of projecting a live run into the UI with up to 12,000 changed files. |
| [Sustained work](benchmarks/sustained.md) · [Traces](benchmarks/sustained.json) | A custom skill at 108, 180 and 360 automatic continuations, restart checks and a legacy migration |
| [Native renderers](benchmarks/native-renderer.md) · [Timing samples](benchmarks/native-renderer.json) · [Frame intervals](benchmarks/frame-intervals.json) | Twelve batches of 600-message streaming tests on Windows, Linux, Apple Silicon and Intel Mac |
| [Installer disk checks](benchmarks/packaged-disk.md) · [Measurements](benchmarks/packaged-disk.json) | The live log, huge single line, idle, terminal and browser tests repeated on the beta |
| [Session history](benchmarks/session-refresh.md) · [Trials](benchmarks/session-refresh.json) | A 640-chat search benchmark and same-time file changes in the sidebar and search |
| [Persistence](qa/persistence/README.md) · [Effort slider](qa/persistence/effort.mp4) · [Durable state](benchmarks/persistence.md) | Long sessions, interruption, personal skills, team policies, skins and checkpoint writes |
| [Tool previews](benchmarks/stream-ipc.md) · [Raw runs](benchmarks/stream-ipc.json) | Real shell output, rapid extension updates and display deadlines under sustained load |
| [Recovery journal](benchmarks/journal.md) · [Raw runs](benchmarks/journal.json) | Reopen and append costs with over four thousand stored runs, including bytes read and written |
| [Room to answer](benchmarks/model-context.md) · [20 first requests](benchmarks/model-context.json) · [12 longer runs](benchmarks/model-history.json) · [Linux probe](benchmarks/model-context.cjs) | The 12K read-only Persistence example went from one token to 3,466 on the first request. See reply limits and summarization costs across twelve file reads. |
| [Model discovery](benchmarks/model-catalogs.md) · [Pi feeds](benchmarks/pi-catalog.json) · [models.dev](benchmarks/models-dev.json) | Live refresh, offline restart, cache writes and picker captures |
| [60 agents](benchmarks/agent-worktrees.md) · [Chart](benchmarks/agent-worktrees.html) · [Raw runs](benchmarks/agent-worktrees.json) · [Cleanup QA](qa/agent-worktrees.md) | The shared default avoided 570,060 checkout files and cut checkpoint writes by 88%. Strict isolation reclaimed all 60 clean worktrees. |
| [Interactive answers](qa/openui.md) · [Model results](benchmarks/openui.json) | A live calculator, eight paired prompts, 20 checks on the revised instructions and seven Electron screenshots. |
| [Disk writes](benchmarks/disk-writes.md) · [Charts](benchmarks/disk-writes.html) · [Raw counts](benchmarks/disk-writes.json) | A 200 KiB burst followed by 10 eight-byte updates added 80 log bytes. The 245 MiB case stayed below 16 MiB. Includes [reproduction scripts](benchmarks/disk/). |
| [Storage and host QA](qa/storage.md) · [Verification data](qa/storage.json) | Fresh host sign-in, session compatibility, idle data writes and regression results after the visual retest. |
| [Initial QA](qa/initial.html) | Persona walkthroughs, setup friction and original findings |
| [Retest](qa/retest.html) · [Verification data](qa/verification.json) | Persona findings, all 52 comparison pairs and individual desktop and browser cases. |
| [Performance](benchmarks/performance.html) · [Raw results](benchmarks/FateUI-Benchmarks.json) | Timings, build sizes, workloads and limitations. On 640 generated chats, repeat search fell from 396 ms to 21 ms and refresh after one turn from 247 ms to 21 ms. |
| [Desktop probe](benchmarks/packaged-home.cjs) · [Cache experiment](benchmarks/cache-probe.cjs) | Optional Linux probes for trusted local builds. Run from the repository root with installed dependencies, following the comments in each file. |

The initial audit and historic performance measurements describe their original test environments. The [beta QA report](qa/beta.md) links the candidate checks. Download the whole directory to read the HTML reports and browse images locally.

## Shot list

### Getting started

| # | Scene | Pixels | Images |
| ---: | --- | --- | --- |
| 01 | New chat | 1280 × 760 | [Before](screenshots/new-chat-before.png) · [After](screenshots/new-chat-after.png) |
| 02 | Unsent draft | 1280 × 760 | [Before](screenshots/draft-before.png) · [After](screenshots/draft-after.png) |
| 03 | Provider search | 1280 × 760 | [Before](screenshots/providers-before.png) · [After](screenshots/providers-after.png) |
| 04 | Model picker | 1280 × 760 | [Before](screenshots/models-before.png) · [After](screenshots/models-after.png) |
| 05 | Model prices | 1280 × 760 | [Before](screenshots/pricing-before.png) · [After](screenshots/pricing-after.png) |
| 06 | Access menu | 1280 × 760 | [Before](screenshots/access-before.png) · [After](screenshots/access-after.png) |
| 07 | Branch picker | 1280 × 760 | [Before](screenshots/branch-before.png) · [After](screenshots/branch-after.png) |
| 08 | Blocked checkout | 1280 × 760 | [Before](screenshots/branch-conflict-before.png) · [After](screenshots/branch-conflict-after.png) |

### Conversation

| # | Scene | Pixels | Images |
| ---: | --- | --- | --- |
| 09 | Workbench | 1400 × 900 | [Before](screenshots/workbench-before.png) · [After](screenshots/workbench-after.png) |
| 10 | Workbench at 200% | 2240 × 1440 | [Before](screenshots/workbench-zoom-before.png) · [After](screenshots/workbench-zoom-after.png) |
| 11 | Two-turn chat | 1280 × 760 | [Before](screenshots/chat-before.png) · [After](screenshots/chat-after.png) |
| 12 | Context breakdown | 1280 × 760 | [Before](screenshots/chat-context-before.png) · [After](screenshots/chat-context-after.png) |
| 13 | Daylight chat | 1280 × 760 | [Before](screenshots/chat-daylight-before.png) · [After](screenshots/chat-daylight-after.png) |
| 14 | Find in chat | 1280 × 720 | [Before](screenshots/chat-search-before.png) · [After](screenshots/chat-search-after.png) |
| 15 | Find at 200% | 640 × 760 | [Before](screenshots/chat-search-zoom-before.png) · [After](screenshots/chat-search-zoom-after.png) |
| 16 | Questionnaire | 784 × 284 | [Before](screenshots/questionnaire-before.png) · [After](screenshots/questionnaire-after.png) |
| 17 | Queued messages | 900 × 700 | [Before](screenshots/message-queue-before.png) · [After](screenshots/message-queue-after.png) |
| 18 | Queue at 200% | 640 × 760 | [Before](screenshots/message-queue-zoom-before.png) · [After](screenshots/message-queue-zoom-after.png) |
| 19 | Slash commands | 640 × 760 | [Before](screenshots/commands-before.png) · [After](screenshots/commands-after.png) |

### Review

| # | Scene | Pixels | Images |
| ---: | --- | --- | --- |
| 20 | Terminal and diagram | 1480 × 950 | [Before](screenshots/terminal-before.png) · [After](screenshots/terminal-after.png) |
| 21 | Local review note | 1280 × 760 | [Before](screenshots/diff-note-before.png) · [After](screenshots/diff-note-after.png) |
| 22 | Diff at 200% | 640 × 760 | [Before](screenshots/diff-zoom-before.png) · [After](screenshots/diff-zoom-after.png) |
| 23 | Expanded preview | 640 × 760 | [Before](screenshots/diff-expanded-before.png) · [After](screenshots/diff-expanded-after.png) |
| 24 | 360 changed files | 1280 × 720 | [Before](screenshots/changed-files-before.png) · [After](screenshots/changed-files-after.png) |
| 25 | Undo hunk rejection | 1280 × 760 | [Before](screenshots/discard-hunk-before.png) · [After](screenshots/discard-hunk-after.png) |
| 26 | Remote branches | 1280 × 720 | [Before](screenshots/remote-branches-before.png) · [After](screenshots/remote-branches-after.png) |
| 27 | Linked worktree | 1280 × 720 | [Before](screenshots/worktree-edits-before.png) · [After](screenshots/worktree-edits-after.png) |

### Persistence

| # | Scene | Pixels | Images |
| ---: | --- | --- | --- |
| 28 | Effort slider | 1280 × 720 | [Before](screenshots/persistence-effort-before.png) · [After](screenshots/persistence-effort-after.png) |
| 29 | Active time | 1280 × 720 | [Before](screenshots/persistence-active-before.png) · [After](screenshots/persistence-active-after.png) |
| 30 | Recovery at 200% | 640 × 760 | [Before](screenshots/persistence-zoom-before.png) · [After](screenshots/persistence-zoom-after.png) |
| 31 | Resume and stop | 1280 × 720 | [Before](screenshots/persistence-recovery-before.png) · [After](screenshots/persistence-recovery-after.png) |

### Browser

| # | Scene | Pixels | Images |
| ---: | --- | --- | --- |
| 32 | Browser workspace | 1280 × 760 | [Before](screenshots/browser-workspace-before.png) · [After](screenshots/browser-workspace-after.png) |
| 33 | Narrow browser | 320 × 568 | [Before](screenshots/browser-narrow-before.png) · [After](screenshots/browser-narrow-after.png) |
| 34 | Observer tasks | 1440 × 1000 | [Before](screenshots/browser-tasks-before.png) · [After](screenshots/browser-tasks-after.png) |
| 35 | Editing a task | 1440 × 1000 | [Before](screenshots/browser-edit-task-before.png) · [After](screenshots/browser-edit-task-after.png) |
| 36 | Observer status | 1440 × 1000 | [Before](screenshots/browser-persistence-before.png) · [After](screenshots/browser-persistence-after.png) |

### Preferences

| # | Scene | Pixels | Images |
| ---: | --- | --- | --- |
| 37 | General settings | 1280 × 760 | [Before](screenshots/settings-general-before.png) · [After](screenshots/settings-general-after.png) |
| 38 | AI settings | 1280 × 760 | [Before](screenshots/settings-ai-before.png) · [After](screenshots/settings-ai-after.png) |
| 39 | MCP settings | 1280 × 760 | [Before](screenshots/settings-mcp-before.png) · [After](screenshots/settings-mcp-after.png) |
| 40 | Voice settings | 1280 × 760 | [Before](screenshots/settings-voice-before.png) · [After](screenshots/settings-voice-after.png) |
| 41 | Update status | 640 × 760 | [Before](screenshots/settings-updates-before.png) · [After](screenshots/settings-updates-after.png) |
| 42 | Update details | 640 × 760 | [Before](screenshots/settings-update-details-before.png) · [After](screenshots/settings-update-details-after.png) |
| 43 | Saved hosts | 1280 × 720 | [Before](screenshots/settings-hosts-before.png) · [After](screenshots/settings-hosts-after.png) |
| 44 | Host command | 640 × 760 | [Before](screenshots/settings-host-command-before.png) · [After](screenshots/settings-host-command-after.png) |
| 45 | Code intelligence | 640 × 760 | [Before](screenshots/settings-code-before.png) · [After](screenshots/settings-code-after.png) |

### Themes

| # | Scene | Pixels | Images |
| ---: | --- | --- | --- |
| 46 | Graphite | 1600 × 960 | [Before](screenshots/theme-graphite-before.png) · [After](screenshots/theme-graphite-after.png) |
| 47 | Daylight | 1600 × 960 | [Before](screenshots/theme-daylight-before.png) · [After](screenshots/theme-daylight-after.png) |
| 48 | Angelcore | 1600 × 960 | [Before](screenshots/theme-angelcore-before.png) · [After](screenshots/theme-angelcore-after.png) |

### Layouts

| # | Scene | Pixels | Images |
| ---: | --- | --- | --- |
| 49 | Narrow workspace | 600 × 620 | [Before](screenshots/layout-narrow-before.png) · [After](screenshots/layout-narrow-after.png) |
| 50 | Compact workspace | 980 × 820 | [Before](screenshots/layout-compact-before.png) · [After](screenshots/layout-compact-after.png) |
| 51 | Angelcore layout | 1440 × 820 | [Before](screenshots/layout-angelcore-before.png) · [After](screenshots/layout-angelcore-after.png) |
| 52 | M3 Expressive | 980 × 820 | [Before](screenshots/layout-m3-expressive-before.png) · [After](screenshots/layout-m3-expressive-after.png) |
