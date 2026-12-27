# Changelog

## 3.1.1-beta

[Release notes and downloads](.github/release-notes/v3.1.1-beta.md) · [Streaming measurements](docs/benchmarks/streaming-3.1.1.md)

- A local burst of 6,000 streamed updates in a 600-message conversation finished displaying in 76% less time on both Windows x64 test machines. Fate UI checks the current project on each event without rebuilding the conversation history.
- Type `~` to attach recent, read-only context from a saved conversation. The message stays in the composing chat. Excerpts omit stale replies and redact more credential formats. Agent messaging requires separate permission.
- Agent plans track the active task, advance to the next step and keep backlog items separate. A verified edit can close a finished step. Failed child turns and workflow launches report the error to the parent and flag partial worktrees for review.
- Windows agent tools refuse common Bash redirects and file writes to `NUL`. The default skin aligns the text in outgoing messages with the reading edge.
- Added installer hashes, disk measurements and cross-platform upgrade results to the [3.0.2-beta QA record](persistence-update/qa/3.0.2/README.md).

## 3.0.2-beta — Persistence

The [beta release](.github/release-notes/v3.0.2-beta.md) keeps stable clients on 2.6.0. Browse the [before and after screenshots](persistence-update/qa/3.0.2/README.md) or the [installer retry measurements](persistence-update/benchmarks/update-retry.md).

- Jump between prompts with the floating wheel on the left. Hover for a preview, drag to scrub or use the keyboard. The wheel follows the accent and respects reduced motion. [Skin authors can change its color, spacing, thickness and the transcript fade.](docs/skins.md#prompt-wheel-and-transcript)
- Reach consecutive short prompts near the end of a conversation on desktop and in the browser. Activity waits for a restored transcript to become visible before focusing a tool.
- New-chat wallpaper reaches the window controls and both pane edges. Active sessions keep their own header. Expand and collapse controls float on the right, and messages fade behind the composer as you scroll.
- Adjust wallpaper **Density** and **Strength** in Settings. Each effect remembers its own spacing. Preview changes directly over your workspace. Color and Mono use an ordered pattern, Halftone uses separated circles, and Scanlines start nine pixels apart. Changing strength only writes the new number.
- Angelcore uses text controls, square edges and a centered Send action. Interactive answers have a single low-contrast dither behind their contents, including the source view.
- A refused installer launch can reuse the verified file. On Windows, a successful Setup launch now closes Fate UI. Each retry checks the file again, and the next successful startup removes installed downloads. See [update storage and recovery](docs/signed-updates.md#local-installer-files).
- The desktop package and default Chromium profile use `fateui`. A cold start moves the previous profile if the destination is empty. Existing project data and authentication paths stay in place.

## 3.0.1-beta — Persistence

The [patch](.github/release-notes/v3.0.1-beta.md) stays on the opt-in beta channel. Stable stays at 2.6.0. See the [reproduction and screenshots](persistence-update/qa/3.0.1-beta/README.md).

- Persistence accepts a passing Python unittest suite through Bash or Code Mode, including non-Git projects and buffered logs after the test summary. A check with no tests, all skips or edits since it ran cannot verify the change. Python’s exit code 5 for empty discovery no longer blocks a corrected check.
- The model sees why the check failed, when the result was recorded and what invalidated it. A new task plan returns the current IDs. An incomplete provider response can retry with one short call.
- Unchanged completion attempts, failed calls and repeated polling stop automatically. A late progress report cannot restart a blocked run. Consecutive identical plain answers appear once in chat and Activity. Corrections stay visible.
- The extra Persistence controls above chat are gone. Reply in chat to provide missing information, change effort when idle to leave the run or use Stop while work is running.
- The default skin uses one subtle accent gradient per message. It fades from the left for replies and from the right for your messages. Markdown lists show bullets, numbers or task checkboxes. Voice and Improve prompt keep their resting appearance on hover. M3 uses round Send and Stop buttons. The dithered slider uses the palette throughout its pulse.
- Switching projects keeps working sessions visible. Compact check marks are smaller and centered. Activity gives file details more room and labels the source when several agents are present. Loading saved edits now uses the refresh icon, keeping the space above the list steady.
- Escape in provider search or a provider’s model list returns focus to the button that opened it. Settings stays open.
- Returning to the stable update channel clears the staged beta and its release link. Settings only offers the verified download.
- The test commands now run end-to-end workflows. They cover real Electron sessions, browser connections, terminal processes, installer download verification, project switching and recovery after a check goes stale. The performance tools run independently.

- Large Persistence runs write fewer full snapshots. Every change still commits immediately. The [storage tests](persistence-update/benchmarks/checkpoints.md) cover abrupt exits, reopening and read compatibility with the beta.
- The Persistence slider moves two layers across the full rail. The [motion measurements](persistence-update/qa/published-beta.md#the-persistence-slider) cover Default and Angelcore.
- Activity skips empty assistant rows on turns that only called tools. The tools and their results remain available after reopening chat.
- Persistence gives the assistant the current evidence IDs when it reports progress after a simple inspection. This avoids an extra lookup and helps smaller models finish without guessing IDs.
- Persistence can show the model its saved change and the matching file read together before it replies. This helps it check the final values without another status request.
- After a restart, [context compaction](persistence-update/qa/published-beta.md#reopening-a-compacted-session) keeps its small notice in chat and no longer adds a system message to Activity.
- Interactive answers can display a numeric input with its label, initial value and limits in one row. Small models now see a working numeric example. The renderer reuses the parsed program for validation and display.
- A calculator can open when the model repeats an already declared number in a slider’s unit or an input’s placeholder. Conflicting values still fail validation.

[Published beta checks and branch fixes](persistence-update/qa/published-beta.md)

## 3.0.0-beta — Persistence

This beta is opt-in. The stable channel stays on 2.6.0. This beta uses [SHA-256 checksums](docs/signed-updates.md#verify-a-download) without a detached signature. Back up your profile before trying the new Pi Durable database format. See the [release notes](.github/release-notes/v3.0.0-beta.md) for downloads, upgrade instructions and verification.

### Persistence

- Choose **Persistence** at the end of the effort slider on Home, in chat or as a browser controller. Send a prompt. The assistant plans, carries out and verifies the work using the highest reasoning level the model supports. No special command or separate setup is needed.
- The effort slider now updates the visible level and screen reader together. Reduced motion keeps a custom Persistence color on the rail and thumb.
- Use skills and Hyp3rc0d3 with Persistence. Team authors can choose delegation and verification defaults. Track progress in chat and send corrections as ordinary messages.
- An interrupted run shows a short reason with Resume and Stop beside the composer. Reopening history never sends a prompt. A settled checkpoint on a live session can continue when the runtime reconnects.
- The first Home request now records its start for recovery and active time. Persistence catches three identical tool failures even within one turn. New input, a successful tool or a different diagnostic breaks that streak.
- The desktop now receives just the live status fields for Persistence. An [180-schedule replay](persistence-update/benchmarks/sustained.md#live-status-transport) sent 105,431 bytes of serialized status updates, down from 39,070,477.
- A model that answers before checking its work can confirm that answer without sending it twice. A correction still appears in chat. Fate checks the evidence in either case.
- **Run → Activity** shows accumulated active time, including automatic conversation summaries. The clock stops when idle and never writes a tick to disk. Completed root turns use the same timestamps [before and after a restart](persistence-update/qa/upgrade.md#does-the-clock-agree-after-reopening).
- Progress updates leave unrelated tasks and their manual ordering intact. Adding a task and clearing a list together now follow click order. Opening saved history can no longer overwrite a newer list.
- A new plan gives the assistant current task and evidence IDs. A rejected check can be corrected without another lookup. Chat distinguishes **Check incomplete** from **Check passed** and keeps the proposed answer inside the expandable details.
- At the 256-record limit, final verification now keeps the last supporting result for each required task. A failed check or the verification report itself cannot stand in for the work. [Recovery tests](persistence-update/qa/upgrade.md#what-happens-when-the-evidence-log-fills-up)
- Fresh desktop profiles use Pi Durable. Existing stores retain their format. Bounded run updates reduced process writes by 90.85% across 120 commits in the [local benchmark](persistence-update/benchmarks/persistence.md). [See the QA record](persistence-update/qa/persistence/README.md).

### Personal skills and teams

- Create, edit and copy personal skills, agent profiles and teams in **Settings → AI settings**. Reorder handoffs in **Members**. A conflicting save keeps the draft open. The folder icon opens the original Markdown. Try the [two-reviewer team](examples/teams/release-review).
- Choose delegation and verification defaults for future Persistence runs. A team may narrow delegation or request strict verification. Saved objectives keep their choices.
- Child skill scopes now follow the direct parent and survive a restart. Manual skills require explicit invocation. Direct children skip profile scans. Multi-skill expansion reads bounded files asynchronously and deduplicates repeated tags.
- On Home, a stalled first response no longer hides the new chat and its Pause control after dispatch.

### Skin creation

- Create and preview a skin locally in **Settings → Skins**. Edit all 20 palette colors, check text contrast and tune the Persistence pulse by color and cycle. Export a folder when you want to share it. [Quiet Orbit](examples/skins/quiet-orbit) is an editable example.
- Preview Wave, Dither and Static per skin. Version 2 packs can specify color and period. User and system motion preferences take priority. Default-based packs inherit the updated components without losing local layout overrides.

### Interactive answers

- Pi now gets short, runnable [OpenUI examples](docs/intelligent-answers.md). Ask for a chart, comparison, calculator or checklist in chat, or use `/openui` to request one directly. Existing extensions and prompt templates keep their command names.
- Inspect trend points by pointer or keyboard, switch charts to data tables, sort columns and check off tasks. Simple two-column data tables can also open as bar charts. Ordinary Markdown answers with plain tables gain the same controls, including saved conversations.
- Assistant messages accept `openui` and `openui-lang` fences in either case. Incomplete programs keep their controls disabled while streaming. Missing chart measurements stay visible in a table. Follow-ups still require review and a manual send.
- Calculators show their initial total immediately and keep off-step starting values. Streaming partial numbers no longer changes the first keyboard step. Completed answers finish formatting as soon as the message closes, even while the agent is busy. The composer lists each matching form value once in a follow-up draft.
- Updated the [Thesys OpenUI](https://github.com/thesysdev/openui) parser and React runtime from 1.1.1 to 1.3.0. The renderer remains local and loads on demand.

### Storage and recovery

- Windows uninstall now waits up to 15 seconds for a temporary executable lock to clear. If the app remains in use, the uninstaller stops before removing files or registration.
- Migration checks the same resolved profile and checkout locations used by a running host. Windows short paths can no longer hide an active lock or place a backup inside the original profile.
- Saved reminders on existing JSON profiles now survive a desktop restart. Unreadable task files are preserved. [Recovery checks](persistence-update/qa/persistence/README.md#reopening-an-existing-profile)
- The [108-continuation skill test](persistence-update/benchmarks/sustained.md) cut database writes from 24.4 MB to 7.4 MB. In a separate 360-schedule check, reopening the completed work caused no repeated calls.

- Large projects keep file fingerprints on the host. In the 12,000-file regression test, chat updates now fit within the live event limit and the verifier still sees every fingerprint.
- Native Persistence checkpoints update individual counters without rewriting the full file inventory. The desktop also waits until a network client needs event history before keeping a second copy of the session.
- [Clean up completed agents](docs/agent-orchestration.md#automatic-cleanup) after their results reach the parent. Shared checkouts are the default for new profiles. Reviewed isolated work can be integrated into the parent branch. Standby, paused and unresolved work stays available.
- Persistence releases an independent reviewer after saving its verdict, even when the parent already finished. Paused and blocked objectives retain their working team. An incompatible Strict workspace policy stops for a decision before another provider request.
- Deleting a session now checks its managed worktrees, including nested and unloaded ones. Git protects local files and unmerged commits. Large Team snapshots use bounded compression and batch cleanup preserves chat and workflow results.
- The [Run panel](persistence-update/qa/agent-worktrees.md#the-run-panel) no longer rebuilds retired agent rows from completed workflow results. Chat removes links to child sessions that have gone away.
- In a [60-agent Git test](persistence-update/benchmarks/agent-worktrees.md), the new default avoided 570,060 checkout files and reduced checkpoint writes by 88%. Strict isolation reclaimed all 60 clean worktrees after the parent replied. Deleting a session before that reply also reclaimed all 60.
- Automatic shell logs now keep up to **16 MiB per command**. Larger results retain the beginning, an omitted-byte count and the latest output. Redirect output to a file if you need the full log.
- Crash recovery skips file replacements when only the event cursor or timestamp changes. In the [Linux disk tests](persistence-update/benchmarks/disk-writes.md), ten 8-byte updates after a 200 KiB burst added exactly 80 log bytes. Recovery writes across the command fell from 14 to 2.
- The recovery journal no longer rereads the whole history on each append on supported file systems. After 4,096 saved runs, six [cold reopens](persistence-update/benchmarks/journal.md) wrote 2,898 bytes instead of 5.92 MB.
- Added idle checks for the desktop and web host. The Linux runs recorded zero writes to Fate UI data files while idle. Chromium still wrote to its own profile.
- Full usage and file-change histories now trim the oldest records in batches. This leaves slightly less history for Usage and Rewind. Adding 32 records to each full history wrote **96.9% fewer bytes** in the benchmark.

### Workspace

- Open a long chat to see its loaded message count in the sidebar and search. A same-size rewrite within a filesystem clock tick now triggers a [cache check](persistence-update/benchmarks/session-refresh.md).
- Resizing the composer now updates its keyboard range without forcing a layout read during each chat render. Interrupted slider drags keep the previous effort. [Desktop performance](persistence-update/benchmarks/native-renderer.md)

- Escape stays inside an active confirmation, including on the first focused frame. Cancelling a saved host removal leaves Settings open. [Escape closes the model picker and workspace dialog](persistence-update/qa/upgrade.md#does-escape-close-the-right-panel) even with a tooltip open. Closing a picker leaves focus on the next control if you already moved on.
- Session titles fall back to the request if the model invents a number before reading the project.
- Home keeps your draft through folder selection, provider setup and cancelled approvals. A fast second Enter works as soon as the folder name appears. The composer uses aligned outline icons and drops the redundant mark beside the model name.
- Changing the query, project or folder trust immediately clears file actions from the previous search in the command palette.
- Tool rows show the file, command or progress summary. Expand a row for its exact name, arguments and output. Completed checks collapse out of the way. Personal and open tasks stay visible.
- Find messages in the current chat with **Ctrl+F** or **⌘F**. Search keeps the matching line in view [even at 200% zoom](persistence-update/qa/upgrade.md#does-find-in-chat-work-at-200-zoom). Expand files and diffs without losing your review notes or draft.
- A ready teammate with a queued assignment shows a clock until work starts. Its preview and the agent list use the same task status.
- Agents can review and integrate their own isolated work without a manual diff check. The latest clean review supplies the source and target commits. A changed checkout requires a fresh review by the agent.
- Undo the last reversible text revert, hunk rejection or local note deletion. Rejected hunks leave your draft alone. Add feedback to chat only when you want it. A newer edit invalidates the old Undo action.
- Fast tools can stream output without postponing the next chat refresh. The [1,200-preview stress test](persistence-update/benchmarks/stream-ipc.md) sent 20 desktop batches instead of 400. Normal shell output kept the same volume.
- The first reply can load without restyling the entire window. Chat updates also skip unrelated style checks for the sidebar and settings.
- Repeat search time across 640 generated chats fell from 396 ms to 21 ms in the [session benchmark](persistence-update/benchmarks/performance.html).

### Pi and web hosts

- Small models load optional tools on demand. Pi counts the tools sent to the provider when deciding when to summarize. All twelve file-reading trials kept room for a reply, including six without token counts. Permissions and explicit history settings still apply. [20 first requests and 12 longer runs](persistence-update/benchmarks/model-context.md) · [Provider test](tests/e2e/provider-hyp3rc0d3.spec.ts#L144)
- Opening a task or agent from Monitor now moves keyboard focus when the selected row first appears.
- Open projects from local models while Pi, models.dev and managed providers refresh. The picker updates in place. Home keeps its draft, selection and filter. [Live checks and offline restart](persistence-update/benchmarks/model-catalogs.md)
- Discover matching OpenAI and Codex chat IDs between Pi updates. Provider login, custom endpoints and supported reasoning levels stay with Pi.
- Fixed Add Provider keys disappearing on restart. The key stays in the local Pi credential store and is removed with the provider. Unchanged catalogs no longer rewrite timestamps.

- Updated the Pi coding agent, Pi AI, Pi Durable and Chord from 1.5.0 to 1.10.0. **Stop the host and back up its profile before upgrading.** Pi Durable upgrades writable databases to schema 3. Older builds require the pre-upgrade backup. See the [upgrade guide](docs/sdk-compatibility.md#upgrading-from-pi-15-to-110).
- Observers can see a run’s status in chat. Only controllers can act on it. Old browser actions cannot wake or stop another run after a session change.
- Resume and Stop stay in place during a same-session refresh. The browser can recover one interrupted snapshot read without resending a prompt or command.
- A live refresh no longer marks an in-flight browser action as lost. Saving a task restores keyboard focus even if the first follow-up read fails. Saved edits no longer reappear as unsaved task drafts.
- Fixed new Pi sessions failing to load in the browser or appearing signed out after claiming control. Conversation IDs now accept both UUIDv4 and UUIDv7.

[39-second showcase](https://raw.githubusercontent.com/Master0fFate/fateUI/refs/heads/persistence/persistence-update/fateUI-showcase-1080p60.mp4) · [Comparison film with all 52 scenes](https://raw.githubusercontent.com/Master0fFate/fateUI/refs/heads/persistence/persistence-update/FateUI-Persistence.mp4)

[QA results](persistence-update/qa/storage.md) · [52 before-and-after comparisons](persistence-update/README.md) · [Previous release notes](.github/release-notes/)
