# Persistence · release verification

[Get 3.0.0-beta](https://github.com/Master0fFate/fateUI/releases/tag/v3.0.0-beta) · [Release commit](https://github.com/Master0fFate/fateUI/commit/36bda2d1a6c632e48a9a9ee212b591fccc45e466) · [Checksums](https://github.com/Master0fFate/fateUI/releases/download/v3.0.0-beta/SHA256SUMS) · [Raw results](../benchmarks/beta-verification/) · [52 comparisons](../README.md)

**Back up your profile before upgrading.** Stop Fate and any hosts using the profile first. Pi Durable 1.10.0 upgrades writable databases to schema 3. Keep a copy for rollback. [Upgrade details](../../docs/sdk-compatibility.md#upgrading-from-pi-15-to-110)

GitHub published **V3.0.0-beta - Persistence** on 14 December 2026. Stable remained on **2.6.0** during verification. The tag and main pointed to the same commit. The beta uses SHA-256 checksums. The release has no separate update signature, Windows Authenticode signature or macOS notarization. The checksums verify download integrity. Their authenticity relies on GitHub and the publishing account.

| User task | What the tests showed |
| --- | --- |
| Continue a task | At the last effort setting, the assistant worked through 360 continuations. After a full restart the saved clock matched exactly. Reopening made zero model calls. [Long session](#long-sessions) |
| Delegate a change | The parent applied the change and the child retired. Shared mode created no checkout. In isolation, only the parent checkout remained. Both runs asked for project trust at setup. Neither asked for a diff approval. [Handoffs](../benchmarks/beta-verification/handoff.json) |
| Recover an interrupted edit | After a forced exit, both storage backends reopened as Interrupted. The receipt and an independent edit survived. Resume sent the acknowledgement without repeating the write. [Recovery](../benchmarks/beta-verification/released-checks.json) |
| Find a new model | Public OpenAI and Codex feeds exposed 56 choices in the two-provider test. Reopening offline kept the catalog and credentials intact. [Catalog results](#model-discovery) |
| Use an interactive answer | A local model built a calculator in chat. Changing 24 builds to 25 updated the total from $58.80 to $61.25 without another model request. [Calculator](#interactive-answers) |
| Use a custom team or skin | Tested team handoffs, local skills, persistence settings, theme import and export, keyboard focus and motion. [Authoring checks](persistence/README.md) · [Pulse samples](../benchmarks/beta-verification/pulse.json) |

These checks used temporary projects and profiles. The local Qwen tests ran a real model. Other end-to-end tests used scripted providers and exercised the real application. [Persona walkthroughs and earlier findings](beta.md) cover setup, routine use, keyboard access and advanced workflows. No human participants or paid provider accounts were involved in those walkthroughs.

**Changes since the beta** · The persistence branch fixes [empty Activity rows](#activity-after-the-release-build), [a stalled inspection](#where-the-model-still-matters), [repeated replies after an edit](#checking-the-saved-file), [a spurious system message on restart](#reopening-a-compacted-session) and two calculator failures with [inline labels](#a-calculator-the-beta-could-not-display) or [repeated defaults](#when-a-model-repeats-a-starting-value). It also lowers the cost of [animating the slider](#the-persistence-slider) and [saving long runs](#changes-to-long-saves). These changes are separate from the beta downloads.

## What shipped

[Branch installers](https://github.com/Master0fFate/fateUI/actions/runs/49280535741) · [Branch browser and server](https://github.com/Master0fFate/fateUI/actions/runs/49280542081) · [Main installers](https://github.com/Master0fFate/fateUI/actions/runs/49287410120) · [Main browser and server](https://github.com/Master0fFate/fateUI/actions/runs/49287428649) · [Windows supervisor](https://github.com/Master0fFate/fateUI/actions/runs/49287434572) · [Tag and release](https://github.com/Master0fFate/fateUI/actions/runs/49287494877)

| Desktop | Branch | Main | Published build | Published unit tests, passed / skipped |
| --- | ---: | ---: | ---: | ---: |
| Windows x64 | [137](https://github.com/Master0fFate/fateUI/actions/runs/49280535741/job/151621892170) | [137](https://github.com/Master0fFate/fateUI/actions/runs/49287410120/job/151645655672) | [137](https://github.com/Master0fFate/fateUI/actions/runs/49287494877/job/151645942946) | 2,901 / 7 |
| Mac, Apple Silicon | [137](https://github.com/Master0fFate/fateUI/actions/runs/49280535741/job/151621892436) | [137](https://github.com/Master0fFate/fateUI/actions/runs/49287410120/job/151645655642) | [137](https://github.com/Master0fFate/fateUI/actions/runs/49287494877/job/151645942555) | 2,905 / 3 |
| Mac, Intel | [137](https://github.com/Master0fFate/fateUI/actions/runs/49280535741/job/151621892548) | [137](https://github.com/Master0fFate/fateUI/actions/runs/49287410120/job/151645656133) | [137](https://github.com/Master0fFate/fateUI/actions/runs/49287494877/job/151645942959) | 2,905 / 3 |
| Linux x64 | [137](https://github.com/Master0fFate/fateUI/actions/runs/49280535741/job/151621892388) | [137](https://github.com/Master0fFate/fateUI/actions/runs/49287410120/job/151645655196) | [137](https://github.com/Master0fFate/fateUI/actions/runs/49287494877/job/151645942771) | 2,905 / 3 |

All 1,644 desktop executions passed on the first attempt. Each column repeats the same 137 scenarios on a different build of the same source. The test inventory overlaps across platforms. Each installer job also checked the packaged app and its platform’s installation paths. Windows uninstall succeeded after a 6.5-second file lock. When the lock persisted, the app, shortcut and registration stayed intact.

The browser and server workflow ran **40** browser checks on the branch and again on main, plus server packages with and without terminal support. A separate Linux x64 checkout restored dependencies offline, loaded Electron and node-pty, passed type checking, ran 2,906 unit tests with two skips and passed all 137 desktop checks. All passed on the first attempt.

[Workflow results](../benchmarks/beta-verification/verification.json) · [Clean checkout](../benchmarks/beta-verification/clean-checkout.json) · [M3 Expressive stress retest](../benchmarks/beta-verification/theme-qa.json)

### Download verification

All eight installer assets matched the release job's hashes and the published checksum file. The Windows Setup alias is byte-identical to the other Windows download. These figures count it once.

| Installer | 2.6.0 | 3.0.0-beta | Change |
| --- | ---: | ---: | ---: |
| Linux x64.AppImage | 308.2 MiB | 219.3 MiB | -28.8% |
| Linux x64.deb | 236.2 MiB | 171.4 MiB | -27.4% |
| macOS arm64.dmg | 272.8 MiB | 188.2 MiB | -31.0% |
| macOS arm64.pkg | 273.1 MiB | 188.1 MiB | -31.1% |
| macOS x64.dmg | 276.5 MiB | 191.2 MiB | -30.9% |
| macOS x64.pkg | 277.0 MiB | 191.1 MiB | -31.0% |
| Windows x64.exe | 294.7 MiB | 209.9 MiB | -28.8% |

The Windows installer lists its company as `Master0fFate`. Both Mac PKGs carry version `3.0.0-beta`. Debian orders `3.0.0~beta` above `2.6.0` and below `3.0.0`. [Installer metadata](../benchmarks/beta-verification/installer-metadata.json)

The Linux DEB declares 900.8 MiB installed for 2.6.0 and 545.6 MiB for the beta. A fresh extraction contained 454 regular files. The QA directory and both showcase films stayed outside the package. This excludes profiles, later component downloads and symlinks.

The updater checks used both the original 2.6.0 service and the beta service with live GitHub data. Stable clients stayed on stable. Opted-in clients saw the beta. The beta service downloaded and checked all four platform targets without executing installers. The test ran both services on Linux with platform and CPU selected explicitly. Separate checks upgraded two temporary Linux profiles created with 2.6.0 and the default storage settings. One held a normal chat and the other a paused task. Both retained the exact transcript prefix and continued with the previous user and assistant messages in context. A second launch made no chat requests. Settings, credentials, custom models, project trust and recent project files were byte-identical. The paused task stayed paused until stopped.

[Public downloads](../benchmarks/beta-verification/downloads.json) · [Release assets](../benchmarks/beta-verification/public.json) · [Tag hashes](../benchmarks/beta-verification/installer-hashes.json) · [Branch hashes](../benchmarks/beta-verification/staged-manifest.json) · [Installer sizes](../benchmarks/beta-verification/installer-sizes.json) · [Update channels](../benchmarks/beta-verification/updater.json) · [Profile history](../benchmarks/beta-verification/upgrade-check.json)

## Long sessions

The released code ran on Linux under Xvfb with Pi Durable, a disposable project and a deterministic local provider. Non-title responses waited five seconds each. This separates the cost of running Fate from a real model's choice of tools or answers.

| Check | Result |
| --- | ---: |
| Continuations / total requests | 360 / 723 |
| Activity at rest / after restart | 1:18:27 / 1:18:27 |
| Model requests on reopen | 0 |
| Status events / total payload | 1,084 / 210,276 bytes |
| SQLite and WAL bytes written | 29,921,744 |
| All tracked storage writes | 32,307,536 bytes |

The cost of saving progress grew as the conversation grew. Between continuations 60 and 119, Fate wrote 4.95 MB. Between 300 and 359, it wrote 6.22 MB. This includes periodic checkpoints as well as incremental updates.

| Continuations | Database and log, bytes | All tracked writes, bytes | Main process JS heap at end |
| --- | ---: | ---: | ---: |
| Start to 59 | 3,769,800 | 4,192,689 | 47.4 MiB |
| 60–119 | 4,563,552 | 4,953,438 | 50.2 MiB |
| 120–179 | 4,912,440 | 5,295,515 | 51.9 MiB |
| 180–239 | 5,337,728 | 5,724,995 | 54.1 MiB |
| 240–299 | 5,296,312 | 5,684,622 | 57.3 MiB |
| 300–359 | 5,835,912 | 6,224,590 | 60.6 MiB |
| 360 and completion | 206,000 | 231,687 | — |

The first interval includes setup after Send. The final interval includes the completion check. The heap column shows a point sample after garbage collection. It excludes native memory and the renderer. Tracing and concurrent activity affect timing. [Per-interval results](../benchmarks/beta-verification/session-beta.json) · [Reproduce the test](../benchmarks/sustained.md) · [Earlier 180-turn comparison](../benchmarks/beta-verification/session-final.json)

**A timer bug surfaced on a real run.** The clock advanced while Pi summarized a long conversation and then lost that time when the model stopped. Two summaries, each delayed 3.6 seconds, reproduced it. The previous package settled at 276 ms. The public package settled at 8,618 ms on Pi Durable and 8,119 ms on legacy storage. Both restored those values exactly. Fate records the boundary when the summary finishes. The moving clock needs no per-second disk write.

[Before and after](../benchmarks/beta-verification/released-inspection.json) · [Pi Durable trace](../benchmarks/beta-verification/journal-native.json) · [Legacy trace](../benchmarks/beta-verification/journal-legacy.json)

### Completion and recovery

| Test | Result |
| --- | --- |
| Plan changed under the assistant | With the old task ID the first completion attempt remained open. Returning the current IDs let the assistant correct it. Both outcomes stayed in order after reload. |
| Answer given before a successful completion check | With a verbatim confirmation, main model calls fell from four to three and the follow-up from 2,627 to 951 bytes. The answer appeared once, including after reload. |
| Assistant corrected a previous answer | A changed answer still made the fourth call. Both messages remained visible after reload. |
| Small context window | The branch DEB passed 12 history cases at 8,192, 12,288 and 16,384 tokens, with two access levels and with or without usage information. After twelve reads the smallest reply allowance across the experiment was 343 tokens. This is a ceiling for that request. |

[Branch installer tests](../benchmarks/beta-verification/staged-checks.json) · [Context cases](../benchmarks/beta-verification/staged-linux.json) · [Correction cases](../benchmarks/beta-verification/staged-inspection.json) · [Public installer tests](../benchmarks/beta-verification/released-checks.json)

### Where the model still matters

On a local CPU, Qwen3-4B-Instruct-2507 read the real package manifest under read-only access. It found **pnpm 12.14.0**. On the earlier installer it repeated the answer four times and stalled. A shorter follow-up let it finish but left a duplicate. Checking an exact confirmation let the development build finish in three main requests with the answer visible once. On the staged installer, Qwen chose to find the file before reading it. That made four main calls including confirmation, down from six on the earlier package. The run completed with one correct answer and left the manifest unchanged.

The model also misread one shop's Saturday hours as Friday hours in an earlier experiment. The app checked that it had read the file. That check could not prove that the comparison was correct. In the test on the staged beta, it found the right answer but invented an evidence ID. Two completion checks failed. The same answer appeared four times. We stopped the test when an eleventh main request began.

The [branch change](https://github.com/Master0fFate/fateUI/commit/1de63c5f7fe5ad76921c75949da95fd4dbef1253) gives the assistant the current evidence IDs when it reports progress on a simple inspection. With the same prompt, file, model and seed, the assistant made the same first two tool calls. It then used the correct IDs and finished on its first attempt. Four main requests produced one answer. Tamarack closes at 19:15 on Friday, 35 minutes later than Linden. Neither test changed the file. [Compare the tool calls](../benchmarks/beta-verification/progress.json)

| Staged beta, still running | Follow-up on persistence, complete |
| --- | --- |
| [![Repeated answers while the task was still open](beta-proof/shop-hours-before.png)](beta-proof/shop-hours-before.png) | [![One confirmed answer and a stopped timer](beta-proof/shop-hours-after.png)](beta-proof/shop-hours-after.png) |

| Earlier installer, repeated replies | Beta installer, one reply |
| --- | --- |
| [![Earlier chat repeated the package manager answer](beta-proof/package-pin-before.png)](beta-proof/package-pin-before.png) | [![Beta chat showed a single confirmed answer](beta-proof/package-pin-after.png)](beta-proof/package-pin-after.png) |

[All model responses and outcomes](../benchmarks/beta-verification/local-model.json) · [What Persistence checks](../../docs/persistence.md)

### Checking the saved file

> In file.md, change Linden’s Friday closing time to 20:05. Keep all other hours as they are. Check the saved file and tell me which shop now closes later on Friday and by how many minutes.

The original file listed Friday and Saturday for both shops. Both builds saved just one change, from 18:40 to 20:05, and read the file back. The only dialog was the initial trust choice for the temporary project. The assistant had **Edit files** access. It had no shell or computer controls.

In the first run, Qwen compared Linden’s old and new hours, gave an incorrect interval of 115 minutes and repeated it four times. The app repeated the request in each follow-up and stopped after nine main requests without a valid completion report.

On the [revised build](https://github.com/Master0fFate/fateUI/commit/ad8b827eff1fbf258aa0ae527b9d9341cadbc91a), the model received the edit and the complete readback IDs on the next request. The reminder asked it to check the requested values in the saved document. It stayed out of the transcript and subsequent requests.

**Linden closes 50 minutes later** than Tamarack, at 20:05 versus 19:15. The model first said 85 minutes, then corrected the comparison. It twice tried to close the task with a reference from a superseded plan. The harness ended the test on main request 13 with Persistence still active. This run failed the single-answer and completion checks. It has no reload result.

An intermediate local build also saved the file correctly, but reported 95 minutes twice. The app accepted its evidence. Successful checks on a saved document cannot guarantee a correct interpretation of it.

| Earlier branch | After the review change |
| --- | --- |
| [![Same incorrect answer repeated in chat](beta-proof/shop-edit-before.png)](beta-proof/shop-edit-before.png) | [![The corrected comparison before the harness cutoff](beta-proof/shop-edit-after.png)](beta-proof/shop-edit-after.png) |

The model chose `find` → `read` → `edit` → `read` → `persistence_report` → `persistence_complete` → `read` → `persistence_report` → `persistence_complete` → `read`. Both runs used Qwen3-4B-Instruct-2507 on a local CPU with the same prompt, sampling settings and 16,384-token context. The test checked the calculation independently. Fate checks the recorded work, and the model can still misinterpret it. [File, chat, settings and tool calls](../benchmarks/beta-verification/live-edit.json)

### Reopening a compacted session

A separate 8,192-token test used a scripted provider. It sent an early answer after the edit, confirmed it against the evidence and compacted the conversation. On restart, the old renderer displayed the saved boundary as an extra system bubble and counted a third message in Activity. The fix keeps the same small notice in chat while preserving messages from extensions. At 1190 × 790 the outline icon and label shared a vertical center in both processes. The gap measured 6 px.

| After restart, earlier branch | After restart, corrected |
| --- | --- |
| [![Spurious system message and an extra Activity row](beta-proof/compact-restart-before.png)](beta-proof/compact-restart-before.png) | [![Context compacted, two Activity messages](beta-proof/compact-restart-after.png)](beta-proof/compact-restart-after.png) |

The four requests had room for 926, 889, 441 and 415 output tokens respectively in both runs. The check opened the read and completion tools from Activity in both processes. [Live view before](beta-proof/compact-live-before.png) · [Live view after](beta-proof/compact-live-after.png) · [Restart results](../benchmarks/beta-verification/compact-restart.json)

### Activity after the release build

The tagged installer sometimes labels empty assistant events **No longer retained**. The model used tools on these turns and never sent a message for the chat to display. No answer or tool result was lost. [The fix on the persistence branch](https://github.com/Master0fFate/fateUI/commit/1c4a07c0f2f984bfcee31bcb8137f3648d3ba2b5) skips the empty rows. The beta download still has the extra labels.

| Tagged behavior | Follow-up on persistence |
| --- | --- |
| [![Six entries, including two empty assistant turns](beta-proof/activity-rows-before.png)](beta-proof/activity-rows-before.png) | [![Four entries, each with a target in chat](beta-proof/activity-rows-after.png)](beta-proof/activity-rows-after.png) |

On Pi Durable and legacy JSON, both the live view and the reopened session kept all four actual entries. The read and completion rows focused the corresponding tool cards. A previously failing unit test also checks reasoning, images and errors. [Activity checks](../benchmarks/beta-verification/activity-rows.json) · [Follow-up builds](../benchmarks/beta-verification/activity-verification.json)

## Storage and drive activity

A 60-agent test on a disposable repository originally left **570,060 files** in the worktree directory. On the new defaults those 60 agents created no separate checkouts. Isolated mode removed the clean checkouts after integration. Session deletion also checks attributable worktrees. Paused agents, unmerged work, dirty files and uncertain ownership can keep a checkout alive. [Worktree tests and limitations](agent-worktrees.md) · [60-agent benchmark](../benchmarks/agent-worktrees.md)

The output checks used the public Linux package. They count successful log writes during the timed portion, after a known amount of output had accumulated.

| Storage | Existing output | Added | Additional log bytes |
| --- | ---: | ---: | ---: |
| Pi Durable | 200 KiB | 10 × 8 bytes | 80 |
| JSON | 200 KiB | 8 × 8 bytes | 64 |
| JSON | 2 MiB | 5 × 8 bytes | 40 |
| Each backend | 8 MiB | 30 × 8 bytes | 240 |

Both backends retained 16,777,134 bytes of a 245 MiB single line. The logging cap prevented a full copy of that line.

The long-line limit can leave partial output. We sampled 300 one-second intervals on the desktop and 150 per web role. Under load the actual intervals ran longer. The desktop app used separate profile, project and Pi directories. The web checks used a separate host built from the same commit.

| Idle screen | Actual seconds | Fate or Pi data written | Process write bytes | Chromium file bytes |
| --- | ---: | ---: | ---: | ---: |
| Home | 359.5 | 0 | 65,536 | 26,019 |
| Chat, Pi Durable | 360.9 | 0 | 49,152 | 6,568 |
| Chat, JSON | 353.5 | 0 | 36,864 | 5,527 |
| Browser, controlling | 154.7 | 0 | 0 | 39,044 |
| Browser, observing | 153.1 | 0 | 0 | 84,934 |

For the desktop, the process count includes Chromium. For the web, it covers the server while the separate browser is measured by file. Process write accounting and successful bytes written through file descriptors can differ because of caching, temporary files and block allocation. The columns do not add together.

Pi Durable used 4 KiB SQLite pages and a write-ahead log. These runs found no repeated rewrites of accumulated output or periodic Fate session writes while idle. The counters cannot predict physical drive wear.

[19 cases](../benchmarks/beta-verification/idle-and-output.json) · [How the probes work](../benchmarks/packaged-disk.md) · [Storage tradeoffs](../benchmarks/persistence.md)

### Changes to long saves

On the [follow-up branch](https://github.com/Master0fFate/fateUI/commit/4d3c2ca36eab2e9afaaf7f7b90eeeb8b0ba06164), small runs keep the original checkpoint interval. A document of at least 64 KiB can retain 32 extra changes if each is smaller than 2 KiB. This limits replay to 63 changes and less than 2 MiB of serialized operations. Fate still commits every change synchronously.

Four paired Linux tests used a short task, a full history with 1,000 events and the same history with 12,000 file fingerprints. The write and CPU columns cover 128 saves including all scheduled full checkpoints. First load comes from separate trials stopping after 127 saves, just before the full checkpoint. Each build value is a median and each change is a median of the paired percentages.

| Workload | Process bytes | Change | Storage bytes, change | CPU change | First load, ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Short | 2,305,176 → 2,305,152 | under 0.1% | 0% | −13.4% | 2.82 → 2.71 |
| Long | 3,342,584 → 2,886,740 | −13.6% | −11.8% | −27.7% | 6.94 → 9.38 |
| Long with inventory | 8,975,448 → 6,392,812 | −28.8% | −27.2% | −21.5% | 20.95 → 21.62 |

All 144 fresh loads matched the full state. Long runs needed less CPU in every pair. First load took longer on some profiles, particularly after a long history. Short-task timing varied. The kernel reported exactly the same storage bytes for the short task in both builds.

Five more tests terminated the writer without closing SQLite. They covered both sides of the full checkpoint, an interruption during a pending save and cross-reading between builds. The last acknowledged state survived each time. A separate test exceeded the 32 MiB document limit, recovered the original state after restarting and accepted a smaller update. These checks cover process exits on Linux and the same schema in both builds.

[Method and tradeoffs](../benchmarks/checkpoints.md) · [Save samples](../benchmarks/beta-verification/checkpoints.json) · [Other intervals tested](../benchmarks/beta-verification/checkpoint-options.json) · [Interrupted writes](../benchmarks/beta-verification/checkpoint-recovery.json)

### A second desktop run

The [branch](../benchmarks/beta-verification/session-branch.json) repeated the [released build’s test](../benchmarks/beta-verification/session-beta.json) with the same skill, team settings, 360 continuations and five-second provider delay. Both reached revision 1,084 with 723 requests. The branch recorded **1:08:35** of active time. The full restart preserved that value to the millisecond and sent no model requests.

| Measurement | Beta | Branch | Change |
| --- | ---: | ---: | ---: |
| Database and WAL bytes | 29,921,744 | 26,206,672 | −12.4% |
| All tracked bytes | 32,307,536 | 28,584,148 | −11.5% |
| WAL sync calls | 1,099 | 1,097 | −0.2% |

The desktop figures come from system calls to the same categories of files. They include the transcript, recovery records and usage history. This is one traced session per build. Inference was scripted and the host load varied, so the durations cannot establish a speed change.

## Model discovery

A [live refresh](../benchmarks/beta-verification/refresh.json) on Pi 1.10.0 grew the OpenAI and Codex picker from **53 to 56** choices with three new OpenAI healthcare entries. GPT-6.3 Astra already appeared on the installed SDK. Its Codex entry exposed Max. Replaying the Pi 1.5.0 gated lists against the public catalog added the missing Astra entry to both providers, using known transports. The test preserved the authentication file byte for byte and verified offline reuse.

The models.dev fetch returned 8,413 models across 304 providers. The first response delivered 6,951,565 bytes. The next returned HTTP 304 with no response body. The background refresh took 1,939 ms on the first launch and 199 ms on the next. Opening the picker with the index ready took 13 ms and 15 ms respectively. The Pi refresh took 1,126 ms and 313 ms. These are individual probes on a shared machine. They measure catalog work separately from app startup. A catalog entry does not establish access for an account. [Compatibility and background refresh](../benchmarks/model-catalogs.md)

## Interactive answers

| 24 builds, $58.80 | 25 builds, $61.25 |
| --- | --- |
| [![Original daily total](beta-proof/calculator-before.png)](beta-proof/calculator-before.png) | [![Updated daily total](beta-proof/calculator-after.png)](beta-proof/calculator-after.png) |

The public DEB sent a plain-language CI cost question to local Qwen3-4B-Instruct-2507 through Pi with a 40,960-token window. It chose an interactive answer without a slash command. The model had 17 tools available. In the two smaller contexts below it had six. This changes the prompt, so the trials do not isolate context length. The test verified that no raw markup appeared during streaming, no control activated early and the edit required no extra chat call. In a separate [15-prompt study](openui.md), 12 eligible prompts produced interactive replies and all 12 rendered.

[Screenshot and video hashes](../benchmarks/beta-verification/media.json) · [Calculator receipt](../benchmarks/beta-verification/interactive.json) · [OpenUI behavior and limits](../../docs/intelligent-answers.md)

### A calculator the beta could not display

With a 12,288-token window, Qwen returned a separate label followed by a number input containing its starting value and limits. The beta rejected the unsupported label and kept the source available. The [follow-up on persistence](https://github.com/Master0fFate/fateUI/commit/1dcfdeb4b5ad4e2f04c0fc525657866f3df02d33) recognizes this exact pair, uses one label and validates the result with the normal component and state limits. It also shows small models how to declare a numeric field in the prompt.

| Tagged installer | Same reply on persistence |
| --- | --- |
| [![Unsupported label warning with source available](beta-proof/inline-amounts-before.png)](beta-proof/inline-amounts-before.png) | [![Three editable fields and a daily total of $58.80](beta-proof/inline-amounts-after.png)](beta-proof/inline-amounts-after.png) |

Replaying the same assistant content in the desktop app produced **$58.80**. Changing 24 builds to 25 gave **$61.25**. The edited total survived a reload on both Pi Durable and legacy JSON without a second model call. The controls stayed disabled until the code fence closed. Invalid defaults and nonliteral expressions still failed. In a fresh chat with the same model, seed, prompt and 12,288-token window, the revised example produced three labeled numeric inputs in one row. The model sent a single chat reply. The same edit changed the total to $61.25 without another request.

| Fresh chat on the branch | After editing the second field |
| --- | --- |
| [![Three inputs and a total of $58.80](beta-proof/fresh-chat-before.png)](beta-proof/fresh-chat-before.png) | [![Updated calculation in the same chat](beta-proof/fresh-chat-after.png)](beta-proof/fresh-chat-after.png) |

The renderer now validates and serializes the same parsed tree. We measured preparation alone against the public beta in three trials of 11 alternating pairs. The first two used [the initial fix](https://github.com/Master0fFate/fateUI/commit/1dcfdeb4b5ad4e2f04c0fc525657866f3df02d33). The third used [the branch with both fixes](https://github.com/Master0fFate/fateUI/commit/ffeb6df0f70a6997881fa40aea5f5c3a7c0e8b3f). All three returned identical programs to the beta for these existing inputs. Each cell gives the median paired change in process CPU or elapsed time, excluding model inference and display. Negative numbers mean less time.

| Input | CPU, first | Repeat | Both fixes | Elapsed, first | Repeat | Both fixes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 12 examples | −12.6% | −21.1% | −26.5% | +1.4% | −37.6% | −22.4% |
| 216 partial answers | −13.8% | −27.3% | −14.1% | −23.4% | −17.2% | −22.6% |
| 128-row table | −27.4% | −21.8% | −31.4% | −23.6% | −1.7% | −31.2% |

[Original response and replay](../benchmarks/beta-verification/inline-amounts.json) · [Timing pairs](../benchmarks/beta-verification/openui-cpu.json)

To repeat the parser test in a trusted full clone with Node 24 and frozen dependencies, run `node persistence-update/benchmarks/openui-programs.mjs`. The [script](../benchmarks/openui-programs.mjs) compares the working copy against the release commit and prints JSON. It checks identical output before collecting timings.

### When a model repeats a starting value

With a 16,384-token window the same question produced a slider and two input fields. The model declared all three defaults and also placed them where the controls expect a unit or a placeholder. The beta stopped at the slider.

| Tagged installer | Same reply on persistence |
| --- | --- |
| [![The slider failed validation with a number as the unit](beta-proof/repeated-value-before.png)](beta-proof/repeated-value-before.png) | [![Working slider and number fields](beta-proof/repeated-value-after.png)](beta-proof/repeated-value-after.png) |

The [branch fix](https://github.com/Master0fFate/fateUI/commit/3f04df0c5ffdcfcf8cd99148c34e9f9114510090) accepts a repeated number only when it matches a literal already declared for that field and fits the slider range. Text units and placeholders keep their meaning. The replay on each backend preserved the 0.01 price step and the edited total after reopening. A fresh chat with the revised prompt, same model, context and seed produced three sliders and calculated both totals correctly. The model included a stray comma in the first label. The app preserved that wording. [Response and both replays](../benchmarks/beta-verification/repeated-value.json)

| New chat, 24 builds a day | Keyboard edit, 25 builds a day |
| --- | --- |
| [![Three live sliders with their initial values](beta-proof/fresh-sliders-before.png)](beta-proof/fresh-sliders-before.png) | [![Second slider focused and daily cost updated](beta-proof/fresh-sliders-after.png)](beta-proof/fresh-sliders-after.png) |

### Checks on the follow-up branch

The [Activity, Persistence, OpenUI, motion and storage updates](https://github.com/Master0fFate/fateUI/compare/v3.0.0-beta...6a348866d5eecd4b31203270751c94a5fa551409) were made after the release build. The downloads at the top of the page still contain the tagged code.

A separate [test cleanup](https://github.com/Master0fFate/fateUI/commit/0bdf3091befb1f1b5b57b813ddbe159ac638cccc) removed disposable catalog profiles after each managed-provider test. With a fresh temporary directory, all seven tests passed before and after the change. Seven profile directories remained before the fix and zero afterward. This affected local development and CI only.

[Installer checks](https://github.com/Master0fFate/fateUI/actions/runs/49433456245) ran 138 cases on each of four native targets. All 552 desktop executions passed on the first attempt. [Browser and server checks](https://github.com/Master0fFate/fateUI/actions/runs/49433446793) passed 40 browser tests on the first attempt and both package variants. Linux passed 2,924 desktop unit tests with two skips and 1,079 v2 tests with 36 skips. The three native storage suites passed all 54 cases on Linux. That server run did not include the optional Windows profile job. [Per-platform counts](../benchmarks/beta-verification/edit-verification.json) · [Storage changes](../benchmarks/beta-verification/storage-verification.json) · [Motion changes](../benchmarks/beta-verification/final-verification.json) · [First calculator fix](../benchmarks/beta-verification/branch-verification.json) · [Second calculator fix](../benchmarks/beta-verification/openui-verification.json)

## Motion and streaming

### The Persistence slider

[Watch the full animation](https://raw.githubusercontent.com/Master0fFate/fateUI/refs/tags/v3.0.0-beta/persistence-update/qa/persistence/effort.mp4) · [Customize a pulse](../../docs/skins.md) · [Installer samples](../benchmarks/beta-verification/pulse.json)

| Default | Angelcore at night |
| --- | --- |
| ![Blue wave, keyboard focus](beta-proof/default-wave.png) | ![Monochrome dither, keyboard focus](beta-proof/night-dither.png) |

The screenshots come from the public Linux DEB. The pulse covered the whole 274 px rail and made no layout changes during either 20-second sample. Reduced motion, stepping back one level and closing the picker each stopped all three animations. Changing the slider sent no model requests.

| Theme | Frame intervals | Median | 95th percentile | Over 50 ms | Layouts |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default | 1,080 | 16.7 ms | 33.2 ms | 19 | 0 |
| Angelcore | 1,189 | 16.7 ms | 16.8 ms | 1 | 0 |

This first run used a shared cloud machine with software rendering. Its intervals include other work on the machine. Two further six-second samples on the same build recorded 95th percentiles of 16.7 and 16.8 ms on Default. Adding CSS layer hints and layout containment did not improve those results.

The [follow-up](https://github.com/Master0fFate/fateUI/commit/ffeb6df0f70a6997881fa40aea5f5c3a7c0e8b3f) gives the two moving highlights their own elements. They keep the same colors, timing, positions and easing. The next test compared production builds of the app with identical main-process bundles. It ran five pairs per theme under Xvfb and reversed their order each time. Each measurement lasted nine seconds in a separate offline session.

| Pulse | Style | Change | Renderer tasks | Change | Electron CPU | Change | Frame gap, p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Default | 517.3 → 112.0 ms | −78.3% | 1,018.9 → 597.4 ms | −38.3% | 2,150.0 → 1,790.0 ms | −17.3% | 16.7 → 16.8 ms |
| Angelcore | 332.1 → 88.7 ms | −73.3% | 646.9 → 347.4 ms | −44.4% | 1,290.0 → 940.0 ms | −20.9% | 16.8 → 16.8 ms |

Times are medians. Each percentage uses the median of five paired changes. Renderer task time includes style calculation. CPU time covers Electron processes present at both ends of each sample. These measures overlap.

All ten comparisons used less CPU. Each theme kept its 2.85-second cycle. The 95th percentile stayed between 16.7 and 16.8 ms for the four sets of trials. On Default, 8 of 2,655 intervals exceeded 50 ms before the change and 7 of 2,661 did afterward. On Angelcore the counts were 1 of 2,691 and 3 of 2,688. The benefit we measured was lower CPU cost at similar frame timing. No sample triggered layout. Closing the picker, switching levels or requesting reduced motion stopped the animation.

We paused each version at nine points per theme. Seventeen of the 18 pairs matched pixel for pixel. At 23% on Default, one of 11,760 pixels differed by at most 7 on an 8-bit color channel. These images show the same point 36% through the cycle.

| Theme | Earlier | Branch |
| --- | --- | --- |
| Default | ![Default before](beta-proof/rail-default-before.png) | ![Default after](beta-proof/rail-default-after.png) |
| Angelcore | ![Angelcore before](beta-proof/rail-night-before.png) | ![Angelcore after](beta-proof/rail-night-after.png) |

[Timings, screen comparisons and frame intervals](../benchmarks/beta-verification/slider-motion.json) · [Runner](../benchmarks/slider-motion.cjs)

For reproduction, prepare trusted checkouts of the [earlier build](https://github.com/Master0fFate/fateUI/commit/3f04df0c5ffdcfcf8cd99148c34e9f9114510090) and the [change](https://github.com/Master0fFate/fateUI/commit/ffeb6df0f70a6997881fa40aea5f5c3a7c0e8b3f) on Linux. Run `pnpm install --frozen-lockfile` and `pnpm build` in each. From this report’s checkout with the same dependencies, run the command below with those paths and a new output directory. The script removes its own temporary profiles.

```sh
xvfb-run -a node persistence-update/benchmarks/slider-motion.cjs /path/to/earlier /path/to/change ./slider-results
```

### Streaming a long conversation

In Full effects, **12 of 12** paired comparisons finished sooner. The median change was **−16.0%** for elapsed time and **−41.6%** for the 95th-percentile frame gap. Pooling all Full intervals, the share longer than 50 ms fell from **12.25% to 7.14%**.

Across all modes, 31 of 36 comparisons finished sooner. Median changes were −8.0% elapsed time, −33.3% for frame gap, −24.9% scripting time, −5.4% retained JavaScript heap and −0.2% process working set. Some cases regressed. The measurements do not support a 100× speedup or a broad 99.9% resource reduction.

| Desktop | Effects | Stream | 95th-percentile frame gap | Scripting | Working set | Faster streams |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Windows x64 | Full | −10.7% | −49.8% | −39.0% | −0.2% | 3 / 3 |
| Windows x64 | Reduced | −8.1% | −0.3% | −29.4% | +0.8% | 3 / 3 |
| Windows x64 | Minimal | −6.0% | −49.5% | −23.8% | +0.6% | 3 / 3 |
| Mac, Apple Silicon | Full | −22.2% | −77.3% | −32.9% | +2.6% | 3 / 3 |
| Mac, Apple Silicon | Reduced | −2.4% | −25.1% | −5.6% | −0.3% | 2 / 3 |
| Mac, Apple Silicon | Minimal | +4.1% | −18.5% | +4.9% | +0.8% | 0 / 3 |
| Mac, Intel | Full | −21.6% | −25.6% | −46.8% | −2.6% | 3 / 3 |
| Mac, Intel | Reduced | −9.1% | −33.6% | −19.4% | ±0.0% | 3 / 3 |
| Mac, Intel | Minimal | −12.3% | −2.9% | −37.6% | −0.3% | 2 / 3 |
| Linux x64 | Full | −8.0% | −33.4% | −29.8% | −1.7% | 3 / 3 |
| Linux x64 | Reduced | −4.0% | −33.2% | −18.0% | −0.2% | 3 / 3 |
| Linux x64 | Minimal | −7.2% | −33.4% | −23.4% | −0.6% | 3 / 3 |

Each row reports median changes over three separate native runner jobs. Within every job the profiler took three samples of the original [2f0ba83](https://github.com/Master0fFate/fateUI/commit/2f0ba8360bb6236bf1603fcac19c322f808b946c) and three samples of the released commit. Negative changes mean less time or memory. This test streams 6,000 deltas and up to 600 tool updates while reading a 600-message history. Elapsed time includes a fixed 500 ms settling period. The profiler checked the final reply after scrolling to the end.

**Apple Silicon with Minimal effects needs further attention.** The three paired medians were 27, 73 and 43 ms slower. Style recalculation and layout took longer in all three. Median 95th-percentile frame gaps improved, yet the pooled share above 50 ms grew from 8.37% to 9.13%. The percentage change in a percentile and the number of intervals over a fixed threshold measure different things.

A separate Linux trace tried removing a duplicate rule and omitting some inactive skin rules in disposable builds. Both reduced the number of selectors checked per recorded style resolution. Neither reduced elapsed time in the instrumented trial. Tracing adds overhead, the number of visible rows varied and a Linux trace cannot establish the cause on a Mac. Both changes stayed out of the release.

[Paired comparisons](../benchmarks/beta-verification/native-comparison.json) · [Frame intervals and samples](../benchmarks/beta-verification/native-stream.json) · [Long frames](../benchmarks/beta-verification/frame-tails.json) · [Layout experiment](../benchmarks/beta-verification/layout-experiment.json) · [Reproduction](../benchmarks/native-renderer.md#reproduce)

### Earlier runs

The [360-turn development run](../benchmarks/beta-verification/session-360.json), [first hour-long run](../benchmarks/beta-verification/session-hour.json), [180-turn repeat](../benchmarks/beta-verification/session-final.json) and [sampling failure investigation](../benchmarks/beta-verification/sampler.json) identify their own builds. A lost Playwright memory sample interrupted an earlier measurement. The harness retries that observation once. The comparison above uses three measurements per job for the release commit and three for the original build. Older entries in the raw renderer file are included for context.
