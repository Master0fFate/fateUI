# Upgrade and recovery checks

[Run data](upgrade.json) · [Release QA](beta.md) · [Disk checks](../benchmarks/packaged-disk.md) · [Profile backup](../../docs/sdk-compatibility.md#upgrading-from-pi-15-to-110)

## Can I keep working in a 2.6.0 chat?

Yes, in both Linux profiles tested. Each test started the [published 2.6.0 app](https://github.com/Master0fFate/fateUI/releases/tag/v2.6.0), closed it and launched the [staged 3.0.0-beta app](https://github.com/Master0fFate/fateUI/actions/runs/49213517104) with the same profile. The DEBs were checksum verified and unpacked in separate directories. Each app used a disposable Git project and a local provider fixture.

| Starting point | Result |
| --- | --- |
| Ordinary conversation | The assistant received the earlier question and reply with the follow-up. The 41,375 original transcript bytes remained intact as the file grew to 55,714 bytes. |
| Work already paused | Persistence opened paused and kept the same run ID. Stop cancelled the run. The next ordinary message stayed in the conversation. All 86,915 original transcript bytes survived. |
| Restart the beta | Both profiles reopened with the earlier and later replies. Neither sent another model request. Settings, authentication, provider definitions, trusted projects and the recent project file stayed byte-identical. |

These profiles used the existing JSON store. [Database upgrades](../../docs/v2/migration.md) have a separate backup and rollback procedure. The Linux x64 DEB went from 247,662,716 bytes to 179,702,184 bytes in this comparison, a 27.4% reduction. The run data includes both hashes. The final release workflow builds its own installers.

## What happens if Windows still has the app open?

In a [Windows installer check](https://github.com/Master0fFate/fateUI/actions/runs/49217904283/job/151412581761), the installed app exited successfully. About five seconds later the uninstaller returned code 7. The log does not identify which process held the executable.

The uninstaller now waits up to 15 seconds for sharing or lock errors. Other errors still fail immediately. The Windows installer test holds the actual upgraded executable open for two cases.

- A lock that remains in place must return code 7 and leave the app, uninstaller, shortcut and registration in place.
- A lock released after 6.5 seconds must let the same uninstall finish and remove the installation. The test also checks that the user and system PATH values stay intact.

The [Windows rerun](https://github.com/Master0fFate/fateUI/actions/runs/49222021415/job/151425742689) passed both cases, the normal per-user upgrade and uninstall, and 132 desktop workflows.

## Can a worker finish without making me review a diff?

In a plain folder and in a Git project, the shared default let an editor update Friday hours with no Git identity configured. Both tests kept a separate notes file untouched. After delivery only the parent remained active. The plain folder gained no Git metadata. The Git project kept its original commit, one checkout and the requested unstaged edit.

The packaged app opened a temporary Git repository with an author configured. The tester trusted the project and used Full access with strict workspace isolation. A scripted provider then drove Pi's tools from one prompt.

1. The worker wrote the new Friday hours in its isolated checkout.
2. The parent waited for delivery, reviewed the edit, saved a checkpoint and reviewed the committed change.
3. The parent requested a fast-forward using only the target and strategy. Fate obtained the reviewed revision IDs internally.
4. The final answer left the change on `main`, one checkout, no agent branches and a clean Git status. No dialog appeared after project trust.

The script verified tool execution and the resulting files. Different models may choose different actions. Fate preserves unmerged edits and detects a changed target branch. [Ownership and recovery](agent-worktrees.md) covers interrupted handoffs.

The [60-worker benchmark](../benchmarks/agent-worktrees.md#reproduce) also ran on [the merged source](https://github.com/Master0fFate/fateUI/commit/b0c5bf93f1c54647045f28937a6c711b90e31ec0) with 9,500 tracked files. Each run delivered all 60 results. Extra checkouts and files lived in RAM.

| Mode | Extra files before handoff | Extra files after handoff | Extra files after session deletion |
| --- | ---: | ---: | ---: |
| Shared default | 0 | 0 | 0 |
| Strict isolation | 570,060 | 0 | 0 |
| Strict isolation, session deleted before handoff | 570,060 | Skipped | 0 |

## Can a model create an interactive answer on its own?

In the same beta package, a local Qwen3-4B-Instruct-2507 model received the [cost prompt](openui.md#a-live-chat) through Pi. This time it chose three editable number fields. The question asked for a calculator in ordinary language. The user supplied no slash command or example markup. One chat request produced the calculator. The model received the app's production instructions and 17 tools. A separate request generated the chat title.

| 24 builds per day | 25 builds per day |
| --- | --- |
| [![Daily cost of 58.80 dollars](openui/packaged-input-before.png)](openui/packaged-input-before.png) | [![Daily cost of 61.25 dollars](openui/packaged-input-after.png)](openui/packaged-input-after.png) |

The streamed markup stayed hidden. The controls became editable only after the answer was complete. Each build took seven minutes at $0.35 per minute. The result updated locally from **$58.80 to $61.25**. This is one live example. The [wider prompt study](openui.md) includes cases where the model chose prose.

## Does Monitor take keyboard focus to the right row?

One desktop component test found a highlighted task while the page body still held keyboard focus. In 70 instrumented jumps, one task had that gap at the instant its row appeared. All eight Chromium runs focused the right row by the first animation frame.

Task and agent navigation now transfers focus before painting the selection. The component test waits for the lazy panel to load, then checks focus immediately. All 50 task jumps and 50 agent jumps had focus when the selection appeared. All eight repeat browser runs passed. The [browser workflow](../../tests/web/workspace.spec.ts#L286) now verifies keyboard focus as well as the selected row ID.

## Can I stop when a host update is interrupted?

The [first verification on main](https://github.com/Master0fFate/fateUI/actions/runs/49217870074) timed out on both storage backends. Chrome Headless Shell 151.0.7922.34 reproduced the failure in three of 12 local trials. A late status update could take the deliberately interrupted response before Stop reached the host. The paused controls disappeared and the browser stayed in an error state.

The browser now keeps the controls visible and disabled during a same-session refresh. It can repeat one interrupted page read per snapshot. A newer selection, lost connection, invalid payload or second failure prevents further retries. The [adapter tests](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/tests/v2/webAdapter.test.ts) cover recovery, superseded reads, malformed data and the retry limit.

The original browser test passed 18 consecutive trials with the read fix. The [stronger test](../../tests/web/layout.spec.ts#L100) interrupts a refresh as the host pauses and another around Stop. With the controls kept in place it passed six times on each backend. Each trial confirmed one prompt, one Stop and a cancelled run. No mutation was replayed.

## Does Find in chat work at 200% zoom?

The [Apple Silicon check](https://github.com/Master0fFate/fateUI/actions/runs/49225323760/job/151436383340) lost a match on line 150 of a 170-line message in a 5,000-message chat. In six Linux traces, the list briefly skipped 21 messages past the target. The message measured 3,863 pixels high while the list still assumed 120.

Search now waits for that row's measurement before scrolling to the highlighted line. A manual scroll cancels the jump. All ten Linux traces kept the match on screen after centering at widths of 320 CSS pixels and heights of 320, 342 and 380. The [desktop test](../../tests/e2e/home-models.spec.ts#L528) also checks for a temporary loss. Two runs against the old build caught one lasting miss and one that recovered.

[See the search result and unsent draft at 200%](find-chat-zoom.png)

## Does Escape close the right panel?

Two retries in the [Linux installer run](https://github.com/Master0fFate/fateUI/actions/runs/49230217940/job/151452155837) exposed a focus problem. Escape could dismiss a tooltip and leave the picker open. In the workspace dialog, focus could arrive before the document listener was ready.

| Interaction | Before | After |
| --- | --- | --- |
| Hover the model, enter the filter and press Escape | The picker stayed open in 14 of 15 trials | All 100 checks passed across keyboard, hover, early focus and outside clicks |
| Press Escape as soon as the workspace close button gains focus | One miss in 40 rapid opens | 40 of 40 returned focus to the opener |

[Picker test](../../tests/e2e/home-models.spec.ts#L360) · [Workspace test](../../tests/e2e/agent-workspaces.spec.ts) · [Input method test](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/renderer/features/shell/AgentWorkspaceControls.test.tsx)

## Does the clock agree after reopening?

An hour-long run across 360 test schedules stopped at 1:08:30. Reconstructing the work from the transcript gave 1:08:16. The live clock had counted a little setup and cleanup on every turn. Each completed root turn now uses the same timestamps in memory that Pi saves for reopening. A child that keeps working after the root still keeps the live clock running.

An 18-schedule replay with 39 provider requests showed 43,506 ms at rest and exactly 43,506 ms after restarting. Reopening sent no further prompts. The [sustained test](../benchmarks/sustained.spec.ts.inc) now compares the two readings to the millisecond. Time for interrupted or overlapping work can still be approximate when the transcript has only partial intervals.

A slow local provider exposed a second issue. Two automatic summaries took over six minutes after the last answer. Activity counted that time live and lost it at settlement. Pi records when a summary finishes, but a later manual summary could follow hours of idle time. When automatic summarization ends, Fate records the active interval once. It counts the time since the last recorded reply, including preparation. There are no writes per second.

A controlled desktop replay delayed each of two summary requests by 3.6 seconds. The previous Linux package showed over seven seconds and saved just 276 ms. An early fix missed preparation time under load. The corrected build saved 7,452 ms on Pi Durable and 7,460 ms on legacy storage. Both readings matched exactly after quitting and launching a new process. Neither session replayed a request. Each added one 168-byte journal entry. A subsequent prompt caused no extra summary. These are logical record sizes. Device writes depend on the filesystem.

## What happens when the evidence log fills up?

The log holds 256 records. In a run with two required tasks, the last verification receipt could evict the only evidence for one task just as the run finished. That left a verified run active. Finalization now keeps one current, successful result for every required task it satisfies. Older duplicates still expire. The log stays bounded.

The [regression cases](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/persistence/PersistenceCoordinator.test.ts#L805) cover direct completion with and without newer evidence, plus independent review when the oldest result is the only proof. [Transition tests](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/persistence/PersistenceStateMachine.test.ts#L52) reject failed checks and the verifier’s own report as proof of user work.

## What happens if the assistant uses an old task ID?

On an intermediate build a real Qwen3-4B session saved a plan, submitted old task IDs and guessed the ID for a file read. The host rejected the attempt. The model saw a short acknowledgement when the plan changed, with no replacement IDs. Chat showed a green tick even when the check failed, because the tool itself ran successfully.

Plan changes and failed checks now return the current task IDs and recent eligible evidence directly to the model. The host still validates each reference. Chat shows the outcome of the check. Expand a row to see the proposed answer and details.

| Before | After |
| --- | --- |
| [![Two green ticks and repeated copies of the answer](completion-check-before.png)](completion-check-before.png) | [![One retry, one passed check and a single answer](completion-check-after.png)](completion-check-after.png) |

These screenshots compare two development builds using the same scripted provider. It read `file.md`, saved a two-task plan and used the file read as evidence. The direct path took four model requests. Deliberately reusing an obsolete task ID took five, including the retry. Neither needed a status lookup or changed the file. After reopening, both checks still showed their original outcomes, details opened and the client sent zero new requests. This tests how the app handles a retry. A real model can still misunderstand the file or ignore the response.

## Can a small local model finish the job?

A real Qwen3-4B-Instruct-2507 run using a 12,288-token window read a schedule, calculated the 35-minute difference and called the completion tool. It also said that the store closing at 18:40 was open later than the one closing at 19:15. The first check looked for both times and the difference. It missed that contradiction.

The follow-up test checks which store the model names. The model now receives an instruction to compare its conclusion with its sources before submitting evidence and to wait for the completion result. The first reply in the repeat run correctly identified Tamarack, 19:15 and the 35-minute difference. This checks the visible answer separately from the run state. Evidence can confirm that the assistant read a file. Its interpretation can still be wrong.

On an intermediate build the same model repeated its correct answer and checked status again without closing the run. The status response had asked it to fetch the IDs it had just received. The shorter response now identifies the next action and a continued turn can reuse the current IDs until further work changes them. The host still verifies the evidence before accepting completion.

## What if a model answers before checking its work?

A local model correctly found the package manager in this repository but repeated its answer four times. The original question was at the top of each automatic follow-up. The run stalled with 1,804 tokens left for an answer.

For a single inspection with successful reads, the next turn now asks for the remaining work or a completion check using the current IDs. Plans, edits, steering, limits, strict verification and longer histories keep the full instructions. A failed check never accepts the answer. The runtime skips a redundant final call only when Pi receives an exact confirmation of the immediately preceding visible answer and the completion check passes.

The controlled Friday-hours comparison went from four provider requests and two copies of the answer to three requests and one answer. The serialized follow-up content fell from 2,627 to 951 bytes. Reopening retained one answer. A separate run changed the summary and preserved the correction after reopening. Automated tests also check intervening work, missing history, stale evidence and an unrelated run.

The [first requests and twelve-read comparisons](../benchmarks/model-context.md) measure available reply length separately from answer quality. The [desktop test](../../tests/e2e/provider-hyp3rc0d3.spec.ts#L144) checks that a read-only session can look up allowed tools without gaining a shell.
