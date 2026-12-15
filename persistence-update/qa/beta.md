# Persistence beta QA

[Published build and follow-up fixes](published-beta.md) · [Download 3.0.0-beta](https://github.com/Master0fFate/fateUI/releases/tag/v3.0.0-beta)

[Release notes](../../.github/release-notes/v3.0.0-beta.md) · [Changelog](../../CHANGELOG.md) · [Screenshots and videos](../README.md) · [Earlier test build](https://github.com/Master0fFate/fateUI/commit/56d289d57b52bebcbeda7c677697bcd38514b82f)

## Can people finish their work?

The [first pass](initial.html) found nine problems. The [retest](retest.html) covers each fix and the follow-up cases. The Project Persona walkthroughs simulated nine perspectives. The observations helped choose specific tasks to run in Fate UI. They give no estimate of real users’ success rates.

| Perspective | Task and result |
| --- | --- |
| Walt Dunn and Bea Wójcik, first project | The folder button opened the native picker. Cancelling setup preserved the message. The empty model picker offered a route to connect, enable or retry. Identifying the correct project folder still requires knowing where it is stored. |
| Ruth Bell, checking cost | Model prices and offline status reflected the available catalog. A public list price cannot tell someone their private plan balance. |
| Devon Hart and Nina Park, daily project work | Changing a branch was explicit and immediate. A manual checkout respected local changes. A command from Home could no longer run in the next project by accident. Review distinguished a historical commit from the working tree. |
| Imani Wade and Jan Bláha, developer tools and architecture | Checked failed CLI startup, profile ownership, offline migration, stale changes, duplicate branch names on two remotes, interrupted agents and recovery. The cleanup checks include uncommitted and unmerged work. |
| Keisha Wells and Tomáš Varga, keyboard and accessibility | Walked a long chat, opened search, chose Persistence and recovered focus at 200% zoom. Tested reduced motion, long labels, narrow panels and dismissing a picker without dismissing its parent. |

## What failed on the way to the release

[Packaged upgrade and interruption tests](upgrade.md) cover a 2.6.0 profile, independent Git edits, the live calculator and a browser failure caught during release verification.

| Symptom | Change and regression check |
| --- | --- |
| A dropped background response could strand a paused browser session without Stop | The browser retries one interrupted read within the same view. The [regression](../../tests/web/layout.spec.ts#L100) drops two responses and checks for exactly one prompt and one Stop. |
| Enter could be lost just as a folder opened | Sent on the first frame with the new folder name. A pending approval still blocks sending. [Home tests](../../tests/e2e/home-workflow.spec.ts) |
| Escape closed the host settings window along with a confirmation | The focused dialog handles Escape before its parent. A fast follow-up command also keeps focus when the previous picker finishes closing. [Host tests](../../tests/e2e/host-settings.spec.ts) · [Picker tests](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/renderer/components/SelectControl.test.tsx) |
| An ordinary text revert interrupted the user and changed the draft | Reverted tracked text, undid the action and verified the saved draft. A newer edit blocked stale Undo. The agent can integrate clean work without a user diff check. |
| Pressing Escape could strand a tooltip over the composer | Changed effort by keyboard and returned to chat. Verified focus and the absence of a stale tooltip at 200% zoom. |
| A shortened Windows path could disagree with the running host about ownership | Used resolved paths for migration and offline review. Checked the host lock under the short and long names and tested private profile permissions on Windows. [Migration cases](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/tests/v2/migration.test.ts) |
| Search returned an old project entry after a fast rewrite | Rewrote a same-length record in the same clock tick and checked the refreshed title, project and search results. [Measurements and limits](../benchmarks/session-refresh.md) |

### One prompt through recovery

| Choose Persistence | Resume after a stall at 200% |
| --- | --- |
| [![The final effort setting on Home](../screenshots/persistence-effort-after.png)](../screenshots/persistence-effort-after.png) | [![Resume and stop in a narrow window](../screenshots/persistence-zoom-after.png)](../screenshots/persistence-zoom-after.png) |

The assistant owns its plan. The browser test sent one prompt without opening another panel, exercised the observer and checked an interrupted run. The desktop test stepped back from Persistence to Max and X High, then switched to a model with no native reasoning setting. Both could continue. The clock in [Activity](../screenshots/persistence-active-after.png) advanced during the next request and stopped on cancellation.

[Status projection](../benchmarks/persistence-reads.md) covers 0, 100 and 12,000 changed paths. The test compares reads of a live run. It excludes model time.

## Long tasks and storage

- [Skills, teams and skins](persistence/README.md) cover creating a skill, changing a team’s handoff order, setting delegation and verification, customizing the rail and using a model without a reasoning dial.
- [Long run](../benchmarks/sustained.md) records up to **360 continuations** with a deterministic local provider and the Pi SDK. Reopening the session left completed work alone. Interrupted actions still require review. This exercise measures continuation and recovery, with no guarantee about how long a hosted model can run.
- [Agent cleanup](agent-worktrees.md) covers 60 workers, shared checkouts, isolated edits, integration and deletion. A clean handoff releases the checkout. Paused work, dirty checkouts and incomplete integrations keep their data. Existing isolation choices carry forward.
- [Installer disk checks](../benchmarks/packaged-disk.md) separate successful log writes, application storage, Chromium profile activity and Linux process accounting. A 200 KiB task followed by ten 8-byte ticks added 80 log bytes. A 245 MiB line stayed inside the automatic log limit. Physical SSD wear depends on the device and filesystem.
- [Native profiles](../benchmarks/native-renderer.md) include every platform and visual mode, with slower cases. [The original workload](../benchmarks/performance.html) covers startup, chat history, browser asset reuse and renderer memory.

## What used a real service?

[Catalog checks](../benchmarks/model-catalogs.md) fetched public Pi and models.dev feeds. They exercised a cold launch, conditional requests, compatibility checks, restart and offline fallback. Visibility in a catalog does not grant account access.

[OpenUI checks](openui.md) used a local Qwen3-4B model through Pi. It chose an interactive reply in 12 of 15 eligible prompts. All 12 rendered. The wider suite used test providers, temporary profiles and local Git remotes. Production provider login, account billing and every vendor’s tool choices remain outside these results.

On 14 December 2026 the npm registry listed 1.10.0 for the Pi coding agent, Pi AI, Pi Durable and Chord, and 1.3.0 for OpenUI Lang Core and React Lang. The release uses those versions. [Pi compatibility notes](../../docs/sdk-compatibility.md) describe the local patches.

## Release checks

These jobs tested [`56d289d`](https://github.com/Master0fFate/fateUI/commit/56d289d57b52bebcbeda7c677697bcd38514b82f) on the persistence branch. The evidence files were added afterward. The [release workflow](../../.github/workflows/cross-platform.yml) rebuilds the tagged revision. Compare downloaded installers against the SHA-256 list attached to the release. A package hash in the testing record identifies the earlier package used for tracing.

| Check | Result |
| --- | --- |
| [Linux source and browser](https://github.com/Master0fFate/fateUI/actions/runs/49212327481/job/151394671599) | 1,071 host, 41 contract, 2,874 unit and 48 network tests passed. The suites skipped 36, 0, 2 and 2 respectively. All 40 Chromium workflows passed across JSON and Pi Durable. |
| Browser asset reuse | Each fresh browser transferred 728,131 bytes across 22 assets. A second visit reused all 22 assets with zero payload bytes for them. The app still checked the session with the host. |
| [Windows profiles](https://github.com/Master0fFate/fateUI/actions/runs/49212327481/job/151394671110) | 38 shell log and session history tests, 129 profile, migration and ownership checks, and one network permissions test passed. The Windows checks overlap the portable suites. |
| [Server](https://github.com/Master0fFate/fateUI/actions/runs/49212327481/job/151397003021) · [Server with terminal](https://github.com/Master0fFate/fateUI/actions/runs/49212327481/job/151397002998) | Both standalone Linux packages passed the extracted-archive smoke tests. |
| [Linux x64](https://github.com/Master0fFate/fateUI/actions/runs/49213517104/job/151398513494) | 132 desktop tests passed. 2,873 unit tests passed and 3 were skipped. AppImage, spoken transcript and DEB installation passed. |
| [Windows x64](https://github.com/Master0fFate/fateUI/actions/runs/49213517104/job/151398513188) | 132 desktop tests passed. 2,869 unit tests passed and 7 were skipped. Installer, upgrade and launch passed. |
| [macOS Apple Silicon](https://github.com/Master0fFate/fateUI/actions/runs/49213517104/job/151398513571) | 132 desktop tests passed. 2,873 unit tests passed and 3 were skipped. Mounted DMG and installed PKG passed. |
| [macOS Intel](https://github.com/Master0fFate/fateUI/actions/runs/49213517104/job/151398513536) | 132 desktop tests passed. 2,873 unit tests passed and 3 were skipped. Mounted DMG and installed PKG passed. |
| [Staged downloads](https://github.com/Master0fFate/fateUI/actions/runs/49213517104/job/151410195972) | Verified seven installers, an identical Windows compatibility download and the SHA-256 list. The DEB used for the disk checks matched this staged package. |

The 52 [before and after pairs](../shots.csv) compare the original application with the Persistence redesign. The [showcase](showcase.md) uses the current effort slider, team views and interactive chart.

Back up your profile before upgrading. Pi Durable may migrate an existing database to schema 3. Restore the backup before rolling back to an older SDK.
