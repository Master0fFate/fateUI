# Persistence 3.0.1 beta

[Release notes](../../../.github/release-notes/v3.0.1-beta.md) · [Image manifest](screenshots.json) · [Long-session storage](../../benchmarks/checkpoints.md) · [Original 52 comparisons](../../README.md)

[Graphite at 2×](hd/chat-gradients.png) · [Forest](hd/forest.png) · [Daylight](hd/daylight.png) · [White text with white accent](hd/white-ink.png) · [Chat and composer](hd/conversation.png) · [Input controls](hd/composer.png) · [Full window](hd/graphite.png)

The 3.0.0 beta could receive a passing Python report, reject it as stale and display the same answer five times. Both Bash and Code Mode now finish the same job with one answer. The separate play and dismiss controls above the editor are gone.

## What changed

| Workflow | Before | After |
| --- | --- | --- |
| Bash in a 21-file project without Git | 42 passed, run blocked, 9 provider steps | Completed in 5 steps with one answer |
| One Code Mode batch | 42 passed, run blocked, 7 provider steps | Completed in 3 steps with one answer |
| Repeated model reply without evidence | Four requests followed by a separate control bar | One visible reply, bounded retries and a short status on the existing slider |
| Compact session marker | 16 px, center 4 px below the title | 12 px, aligned to the title center |
| M3 Send and Stop | Rounded rectangles | 34 px circle on Home, 48 px circle in the desktop chat capture |
| Activity with one source | Repeated root labels and 16 px filter targets | Redundant labels hidden and 26 px targets |

### Chat gradients

The default skin paints one linear gradient across each message. It starts on the left for replies and on the right for your messages. Both use the palette accent at 9% opacity. The fade spans the full width of the card and ends 8 CSS pixels beyond the content box. Long paragraphs, lists and blank space between paragraphs all share that gradient. The sender, timestamp, controls and tool rows remain outside it.

[Four desktop captures](chat-gradients.json) compare a one-line answer with a 10-line answer. In each capture, the short answer used a 291 px gradient and the long one used a 720 px gradient. Both matched the full height of their messages. The longest included 543 pixels down each edge after excluding rounded corners. Sampling those columns found at most one level of variation per 8-bit channel, including across paragraph gaps.

| Palette | Text | Accent | Body text contrast at peak tint |
| --- | --- | --- | ---: |
| [Graphite](hd/chat-gradients.png) | #f1f2f4 | #79a7ff | 15.28∶1 |
| [Forest](hd/forest.png) | #edf5f1 | #62c79a | 15.00∶1 |
| [Daylight](hd/daylight.png) | #171b26 | #5f50d8 | 14.17∶1 |
| [White Ink](hd/white-ink.png) | #ffffff | #ffffff | 15.59∶1 |

The long reply exposed a list reset in the base stylesheet. The current desktop correctly renders two bullets and three numbered steps. A follow-up reply included a checked and an unchecked task. Both kept their native checkbox without an extra bullet.

White Ink is a test palette based on Graphite. The contrast calculation uses each palette’s canvas without a wallpaper. The gradient is disabled in forced colors and when the user requests extra contrast.

### Why a successful check failed

The old classifier missed the module form of the Python command. The completion message then blamed evidence age even when the command was current. The recognizer now reads the actual result summary. A real edit after a check still invalidates it. The model gets the recording time and the reason an older result was replaced or invalidated. A successful unrelated command, empty discovery, all-skipped run or failed check cannot establish success.

The [Bash and Code Mode comparison](unittest.json) used production Electron, a controlled provider and a real Python interpreter. The saved report predates the test migration. The current [desktop regression](../../../tests/e2e/provider-hyp3rc0d3.spec.ts) drives a complete checkout CLI through the same discovery command, including a second edit, empty discovery, a failed run followed by a passing subset, and a clean restart. It reads the evidence IDs returned by Fate.

Python 3.12 exits with code 5 when discovery finds nothing. The desktop run exposed a second issue. A filter with no matches stayed in the ledger as a failed test even after a corrected command passed. Fate now keeps the empty result as a command with no verification credit. A real failure still blocks completion if the model runs only a passing subset.

### Working across projects

The sidebar now uses the same normalized folder key for live sessions, cached previews and in-flight reads. It seeds a background folder from the session that was just visible. This keeps the working chat selectable during a refresh. The desktop journey holds an actual provider stream open while switching between two folders twice, returns to the same session and checks for duplicate effects.

### Limits

Persistence can proceed without a progress prompt when it has more work to do. Repeating the same unsuccessful action still has a limit. A crash during an uncertain external action leaves the saved conversation visible without replaying that action. A new message can continue the work. The [recovery guide](../../../docs/persistence.md#restart-and-recovery) describes this boundary.

### Recovery after interruption

A [desktop recovery run](recovery.json) used a custom skill, Hypercode, Pi Durable and a controlled provider to read 360 files in a read-only project. The process stopped after 159 confirmed reads. Fate had requested file 160 but had no result for it. Opening the saved chat made zero provider calls. After one continuation message the first read was file 160. The run completed all 360 without repeating a confirmed read. A clean restart preserved the answer and the timer and made zero provider calls.

The provider matched work against the recorded results. This exercise covers the app’s recovery path with a cooperative model. It cannot establish that every provider will choose the same next action.

## End-to-end verification

[Workflow inventory](journeys.json) · [Runner and package records](platforms.json) · [Batch build](https://github.com/Master0fFate/fateUI/commit/b255cf6e03236ca9f3e2b7cd52914ae4671b865a)

| Linux x64 | Passed | What ran |
| --- | ---: | --- |
| Desktop | 147 | Electron, real project folders and local providers |
| Browser | 40 | 20 Chromium workflows each on JSON and Pi Durable |
| Browser bundle | 1 | Production assets against a temporary authenticated host |
| Network and CLI | 44 | Live HTTP, sockets, a compiled CLI, terminal output and process shutdown |

The [chat update](https://github.com/Master0fFate/fateUI/commit/bfc59d3024c7ac6f3d38c7e57efdf0ed122bc711) passed the desktop chat workflow with a single gradient across each message at 100% and 200% zoom. The restored list styles were checked in a separate HD capture. The browser and server counts above describe the earlier full batch. The server code is unchanged.

The [first Linux installer job](https://github.com/Master0fFate/fateUI/actions/runs/49462727523/job/152263535817) passed 146 of 147 workflows. Its three traces show Improve prompt sampled 89, 103 and 109 ms after typing. The 120 ms transition from disabled to enabled was still running. The hover check now waits for CSS transitions on both samples before requiring an exact match for foreground, background and shadow.

The [Windows job](https://github.com/Master0fFate/fateUI/actions/runs/49462727523/job/152263536911) also failed the color comparison. In a reopened session it showed the Read card and its saved edit, but the check for keyboard focus timed out. The Activity panel now shows loading progress inside Refresh so that removing a loading row cannot shift the list. The workflow brings the window forward, verifies the saved edit and its rewind action, then checks which card owns focus in the document and whether its heading is visible. It exercises both Read and Check passed before and after restart.

A single local rerun with retries disabled passed the eight affected Electron workflows in 2.9 minutes. It covered all three skins, the single gradient at 100% and 200% zoom, plus automatic Persistence checks and saved Activity targets after restarting.

The first [Intel Mac installer build at 061f256](https://github.com/Master0fFate/fateUI/actions/runs/49466709720/job/152276812826) needed one retry in provider search. An offline check in the Linux package reproduced the problem. Pressing Escape 11 ms after the search input received focus closed Settings too. The provider dialog now handles Escape before the outer dialog can use it. Both provider dialogs restore focus to their opener. A portal inside the dialog, such as a menu, still handles its own Escape key.

All nine affected Electron workflows passed with retries disabled. The [keyboard trace and follow-up](provider-keyboard.json) cover twelve openings of provider search with the keyboard, the pointer and a quick Escape. All twelve returned focus to Add provider. A second Escape closed Settings.

The local desktop batch passed 144 of 146 initially. The two fixes covered empty discovery and a stale release link. Both passed in a focused follow-up alongside the new partial-rerun check. A separate headless run exercised both storage backends. The inventory counts each journey once and records attempts.

During the test migration, a JSON import prevented network discovery and a CLI check tried to parse a Node warning as JSON. The corrected runner keeps diagnostics separate from the machine-readable receipt and checks both streams for accidental disclosure. The transport workload initially missed its minimum event count while browser and inference work were active. It passed on an idle host with the same thresholds.

[GitHub verified the server and package builds](https://github.com/Master0fFate/fateUI/actions/runs/49457036658) with 44 Linux and 45 Windows network journeys. Linux also passed 40 browser cases and both server package variants. During eight seconds of socket pressure, the unaffected workspace received 158 of 158 events on Linux and 143 of 143 on Windows. Both native terminal runs closed with zero remaining owners. The [Windows supervisor run](https://github.com/Master0fFate/fateUI/actions/runs/49457139752) passed 17 process-lifecycle cases and skipped its POSIX-only case.

The test providers exercise deterministic outcomes without live billing. The real catalog requests and local inference checks are recorded separately below. The local SSH scenario uses a forwarded test socket. An external SSH server was outside this run.

### Local model

[Qwen3 4B Instruct with an 8K context](channels.json) received one instruction to move Linux to Stable in a rollout table. With Edit files access, it read the table, changed just that row, read it again and completed the run. Its one visible answer correctly identified Windows as the remaining Preview platform. The saved file, answer and timer survived a reload. No additional tool-enabled request was observed.

This run used local CPU inference. The project trust prompt appeared once. There were no prompts for the edit, file review or completion.

**The second model answer failed the consistency check.** In the [16K scheduling run](hours.json), Qwen changed only Linden’s Friday closing time, read the file back and preserved the answer and clock on reload. It correctly ended with a 50-minute difference between 19:15 and 20:05. Earlier in the same reply it claimed 85 minutes twice. Fate can verify the file edit and surface the values to the model, but completion cannot certify every calculation in its reply.

### Opening a stalled chat from the previous beta

A real [3.0.0 beta installer](https://github.com/Master0fFate/fateUI/releases/tag/v3.0.0-beta) saved the same stalled conversation in two separate profiles, one with Pi Durable and one with JSON. A scripted provider asked for the schedule four times. The [Linux build at 061f256](https://github.com/Master0fFate/fateUI/actions/runs/49466709720/job/152276812865) showed a single copy of that reply and no separate resume controls. Selecting the existing chat on Home made zero model requests.

In both profiles, one clarification sent from the composer continued the original run. The provider read `hours.md`, compared the closing times and cited evidence returned by Fate. Reopening preserved one final answer and made zero additional model requests. The original transcript bytes remained intact. The settings, models, authentication, trusted projects and recent project files had identical hashes before and after the upgrade.

| Saved in 3.0.0 beta | Opened in 3.0.1 beta |
| --- | --- |
| [![Four repeated replies](upgrade/upgraded-chat-before.png)](upgrade/upgraded-chat-before.png) | [![Restored conversation](upgrade/upgraded-chat-after.png)](upgrade/upgraded-chat-after.png) |

[Completion](upgrade/upgraded-chat-completed.png) · [After a second launch](upgrade/upgraded-chat-reopened.png) · [File checks and provider calls](upgrade/upgrade.json)

### Changing update channels

The [updater journey](../../../tests/e2e/update-channel.spec.ts) used the production update service in Electron with a simulated release feed and inert installer bytes. Stable ignored the beta. After opting in, the updater rejected a payload with one changed byte and discarded it. The retry staged the verified payload. Returning to stable removed both the download and the old link. This caught a Settings bug where the download was gone but its release link survived.

The journey never launches an installer. GitHub’s platform jobs cover installation and startup separately.

### Storage and model catalogs

The [live catalog and storage records](workloads.json) cover these workflows on Linux.

| Workflow | Observed result |
| --- | --- |
| Refresh the Pi picker | 53 to 56 entries across the two configured providers. An offline restart preserved the list and authentication. |
| Start from the older public feed | Both OpenAI feeds gained GPT‑6.3 Astra with the compatible API and base URL. No inference request was sent to either service. |
| Refresh models.dev twice | 8,437 models across 304 providers. The second response was HTTP 304 with no body and no cache rewrite. |
| Retire nine workers under the default policy | Nine deliveries. No worktree files created and no workers left after the parent answered. |
| Delete a session with strict isolation before the parent answers | All six checkouts, 3,006 files and six Git registrations removed. |
| Interrupt a database writer | Five profiles reopened with the exact saved state and passed SQLite integrity checks, including cross-reading with 3.0.0-beta. |

The agent measurements used a RAM-backed filesystem and scripted children. They measure what the app retained. They cannot measure SSD wear. The catalog and storage checks overlapped other work, so their elapsed times should not be used to compare performance.

### Slider motion

The [motion benchmark](../../benchmarks/slider-motion.cjs) opened the model picker, selected Persistence with the keyboard and measured five pairs of nine-second runs for each skin. Each pair used 3.0.0-beta and the [patch candidate](https://github.com/Master0fFate/fateUI/commit/f4dd3cf9bd57510a08c98dd23b7eeb4e0ab4c289). The order alternated. No model requests were made.

| Skin | Style time | Change | Renderer task time | Change | Electron CPU time | Change | p95 frame interval |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Default | 498.4 → 154.7 ms | −66.5% | 1,125.7 → 748.5 ms | −27.7% | 2,410.0 → 2,160.0 ms | −0.9% | 16.7 → 16.8 ms |
| Angelcore | 418.2 → 146.0 ms | −60.1% | 778.6 → 550.7 ms | −21.8% | 1,560.0 → 1,420.0 ms | −8.6% | 16.8 → 16.8 ms |

Style calculation took less time in all ten pairs. Total CPU fell in four of five Default pairs and three of five Angelcore pairs. The earlier [slider-only comparison](../published-beta.md#the-persistence-slider) showed larger CPU gains. Here the change in frame cadence was small. Intervals longer than 50 ms went from 0 of 2,700 to 3 of 2,685 on Default and from 4 of 2,672 to 7 of 2,653 on Angelcore. This sample does not establish fewer stalls.

The later chat styling affects messages only. The motion runs used an empty conversation.

The full 274 px rail still pulses every 2.85 seconds. Closing the picker, using reduced motion or selecting an ordinary effort level left zero running pulse animations. These frames show 36% of the cycle.

| Skin | 3.0.0 beta | 3.0.1 beta |
| --- | --- | --- |
| Default | ![Wave before](motion/rail-default-before.png) | ![Wave after](motion/rail-default-after.png) |
| Angelcore | ![Dither before](motion/rail-night-before.png) | ![Dither after](motion/rail-night-after.png) |

[Raw timings, frame intervals and image hashes](slider-motion.json) include all 20 active samples and 12 control samples. Each time column compares medians. Each percentage is the median of changes within pairs. CPU time sums the Electron processes present at both boundaries. The display used software rendering on Linux. Results on a physical GPU can differ.

To reproduce, build each revision in a separate directory with its locked dependencies and `pnpm build`. In the 3.0.1-beta checkout on Linux, run the following command with both build roots and a new output path.

```sh
xvfb-run -a node persistence-update/benchmarks/slider-motion.cjs /path/to/3.0.0-beta /path/to/3.0.1-beta /tmp/fate-motion
```

## Captures

Each image opens at native size. These are 21 additional pairs from Linux desktop builds. The first three pairs compare 3.0.0-beta with the current message design. The [layout measurements](chat-gradients.json) include the renderer and main build hashes. The other workspace and Python comparisons use 3.0.0-beta and the recorded [patch build](https://github.com/Master0fFate/fateUI/commit/9dc38b31cc576c30cfb8a46b9c64f09226bd744e). The composer comparison includes the [later retry fix](https://github.com/Master0fFate/fateUI/commit/6f2e7a691c6fc6a95330f320de072959a443468e). Activity uses two adjacent renderer builds with the same main process. Each set has its own build hashes.

[Chat gradients](chat-gradients.json) · [Workspace controls](workspace.json) · [Composer behavior](composer.json) · [Activity geometry](activity.json) · [Capture dimensions and SHA-256](screenshots.json)

### Conversation

| View | Before | After |
| --- | --- | --- |
| Graphite | [![Graphite before](screenshots/graphite-chat-before.png)](screenshots/graphite-chat-before.png) | [![Graphite after](screenshots/graphite-chat-after.png)](screenshots/graphite-chat-after.png) |
| Daylight | [![Daylight before](screenshots/daylight-chat-before.png)](screenshots/daylight-chat-before.png) | [![Daylight after](screenshots/daylight-chat-after.png)](screenshots/daylight-chat-after.png) |
| Forest | [![Forest before](screenshots/forest-chat-before.png)](screenshots/forest-chat-before.png) | [![Forest after](screenshots/forest-chat-after.png)](screenshots/forest-chat-after.png) |

### Compact sessions

| View | Before | After |
| --- | --- | --- |
| Graphite | [![Graphite before](screenshots/graphite-compact-before.png)](screenshots/graphite-compact-before.png) | [![Graphite after](screenshots/graphite-compact-after.png)](screenshots/graphite-compact-after.png) |
| Daylight | [![Daylight before](screenshots/daylight-compact-before.png)](screenshots/daylight-compact-before.png) | [![Daylight after](screenshots/daylight-compact-after.png)](screenshots/daylight-compact-after.png) |
| Forest | [![Forest before](screenshots/forest-compact-before.png)](screenshots/forest-compact-before.png) | [![Forest after](screenshots/forest-compact-after.png)](screenshots/forest-compact-after.png) |

### Composer

| View | Before | After |
| --- | --- | --- |
| Voice on hover | [![Voice on hover before](screenshots/graphite-voice-hover-before.png)](screenshots/graphite-voice-hover-before.png) | [![Voice on hover after](screenshots/graphite-voice-hover-after.png)](screenshots/graphite-voice-hover-after.png) |
| Improve on hover | [![Improve on hover before](screenshots/graphite-improve-hover-before.png)](screenshots/graphite-improve-hover-before.png) | [![Improve on hover after](screenshots/graphite-improve-hover-after.png)](screenshots/graphite-improve-hover-after.png) |
| M3 Home | [![M3 Home before](screenshots/m3-expressive-home-before.png)](screenshots/m3-expressive-home-before.png) | [![M3 Home after](screenshots/m3-expressive-home-after.png)](screenshots/m3-expressive-home-after.png) |
| M3 Send | [![M3 Send before](screenshots/m3-expressive-chat-before.png)](screenshots/m3-expressive-chat-before.png) | [![M3 Send after](screenshots/m3-expressive-chat-after.png)](screenshots/m3-expressive-chat-after.png) |
| M3 Stop | [![M3 Stop before](screenshots/m3-expressive-stop-before.png)](screenshots/m3-expressive-stop-before.png) | [![M3 Stop after](screenshots/m3-expressive-stop-after.png)](screenshots/m3-expressive-stop-after.png) |
| Stopped retry | [![Stopped retry before](screenshots/persistence-composer-before.png)](screenshots/persistence-composer-before.png) | [![Stopped retry after](screenshots/persistence-composer-after.png)](screenshots/persistence-composer-after.png) |

### Dithered Persistence pulse

| View | Before | After |
| --- | --- | --- |
| 5% of cycle | [![5% of cycle before](screenshots/dreamcore-pulse-5-before.png)](screenshots/dreamcore-pulse-5-before.png) | [![5% of cycle after](screenshots/dreamcore-pulse-5-after.png)](screenshots/dreamcore-pulse-5-after.png) |
| 25% of cycle | [![25% of cycle before](screenshots/dreamcore-pulse-25-before.png)](screenshots/dreamcore-pulse-25-before.png) | [![25% of cycle after](screenshots/dreamcore-pulse-25-after.png)](screenshots/dreamcore-pulse-25-after.png) |
| 43% of cycle | [![43% of cycle before](screenshots/dreamcore-pulse-43-before.png)](screenshots/dreamcore-pulse-43-before.png) | [![43% of cycle after](screenshots/dreamcore-pulse-43-after.png)](screenshots/dreamcore-pulse-43-after.png) |
| 58% of cycle | [![58% of cycle before](screenshots/dreamcore-pulse-58-before.png)](screenshots/dreamcore-pulse-58-before.png) | [![58% of cycle after](screenshots/dreamcore-pulse-58-after.png)](screenshots/dreamcore-pulse-58-after.png) |
| 75% of cycle | [![75% of cycle before](screenshots/dreamcore-pulse-75-before.png)](screenshots/dreamcore-pulse-75-before.png) | [![75% of cycle after](screenshots/dreamcore-pulse-75-after.png)](screenshots/dreamcore-pulse-75-after.png) |

### Completion and Activity

| View | Before | After |
| --- | --- | --- |
| Bash | [![Bash before](screenshots/python-bash-before.png)](screenshots/python-bash-before.png) | [![Bash after](screenshots/python-bash-after.png)](screenshots/python-bash-after.png) |
| Code Mode | [![Code Mode before](screenshots/python-codemode-before.png)](screenshots/python-codemode-before.png) | [![Code Mode after](screenshots/python-codemode-after.png)](screenshots/python-codemode-after.png) |
| Activity | [![Activity before](screenshots/activity-before.png)](screenshots/activity-before.png) | [![Activity after](screenshots/activity-after.png)](screenshots/activity-after.png) |
| Filter | [![Filter before](screenshots/activity-filter-before.png)](screenshots/activity-filter-before.png) | [![Filter after](screenshots/activity-filter-after.png)](screenshots/activity-filter-after.png) |
