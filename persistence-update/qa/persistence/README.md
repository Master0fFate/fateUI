# Persistence in the desktop app

[Watch both slider treatments at 60 fps](effort.mp4) · [CPU and frame timing](../published-beta.md#the-persistence-slider) · [Activity during a run](activity.png) · [Usage and recovery](../../../docs/persistence.md) · [Write measurements](../../benchmarks/persistence.md)

## Skills and teams

[Create a skill](skill-creator.png) · [Agent profile](agent-creator.png) · [420 px window](agent-compact.png) · [Ordered handoff](team-creator.png) · [Example files](../../../examples/teams/release-review)

[Saved teams](saved-teams.png) · [Change the handoff order](team-order.png) · [Team preferences](edit-team.png) · [Conflicting edit](skill-conflict.png)

The production Electron build used the real Pi SDK, an isolated profile, native Pi Durable storage and a deterministic local provider. The provider inspected the actual prompt and tools it received. These checks cover app behavior. They do not measure how often a particular hosted model will elect to delegate.

| Task | Check |
| --- | --- |
| Make a skill from a chat | “Shop hours” appeared as `/skill:shop-hours` in the same chat and ran under Hyp3rc0d3 and Persistence. |
| Use an ordinary message | The provider saw the new automatic skill in its system prompt. The manual-only skill remained out of automatic discovery. A duplicate create preserved the original and the new draft. |
| Edit a saved skill | Changing a manual skill to automatic made its new description available on the next prompt. An external edit blocked a stale save. Copying the draft under a new name kept the external file byte for byte. |
| Edit a team by keyboard | Expanding the saved list preserved focus. The reviewer and auditor could swap positions and move back without removing either profile. Their controls fit inside the menu. Switching verification from Inherit to Strict applied to the next objective. |
| Build a reviewer | Kept the form after Escape and Keep editing. A model without reasoning offered no High setting. Selecting Orchard Spring routed the child to that test model. The intended skill and read tool arrived. Billing instructions and write tools stayed out. |
| Reuse an ordered pair | The test provider read the two named profiles from the generated team skill and requested an ordered workflow. The auditor received the reviewer's result. Both were read-only. Pausing and reopening preserved the Strict and Read only settings without another request. |
| Protect private context | A grandchild could not acquire skills its parent lacked. Cold reopen restored the selected scope and rejected changes to selected skill contents. |
| Start from the composer | [AI settings](../../../tests/e2e/home-models.spec.ts#L708) offered no second Persistence control. Opening and closing settings left the prompt intact. |

## What we exercised

| Workflow | Observed result |
| --- | --- |
| First project, keyboard only | End selected Persistence. Two steps back selected Max and X High. Selecting a model without reasoning preserved the objective and sent native effort off. |
| A reply before the check | [Before](inspection-reply-before.png), the model sent a second copy of its answer. [After](inspection-reply-after.png), the same scripted answer appears once and stays that way on restart. The completion result remains visible. See the [request comparison](../upgrade.md#what-if-a-model-answers-before-checking-its-work). |
| Reopening a small session | An [8K desktop test](../published-beta.md#reopening-a-compacted-session) changed a document and checked its contents. A full restart preserved one answer and one context notice. The temporary review stayed out of later model requests. |
| Stalled provider | The fixture deliberately returned the same answer four times. Exactly four requests, one user message and a visible **No progress** state. The Activity capture uses a second fixture with different replies and a follow-up. |
| A missing file on the first Home turn | In a capped replay, the old build made 14 provider requests, including all 12 failed reads. The same fixture now stops after three, with the errors visible and the run awaiting input. The regression test caps reads at five. An ordinary chat reached its sixth request and finished normally. |
| Fresh request in the same chat | After Stop, switching to Orchard Spring and choosing Persistence started a new run at Max. The test stopped that run and confirmed the model’s native effort stayed at Max. |
| Real Pi SDK, fixture provider | A user-created shop-hours skill under Hyp3rc0d3 continued after the first answer, read the project file under Read only and completed against evidence. Reopening made no further provider calls. No paid provider was used for this check. |
| Existing paused work | The run, task list and draft returned without automatic execution. |
| Long session | A simulated 40 hours included a delegated wait. Visible time advanced past 24 hours, stopped when inactive and caught up when the window returned. This uses a controlled clock. |
| Concurrent controls | Stop during admission, a second starter, late verification and failed publication cannot turn an unaccepted draft into a runnable request. |
| Real SQLite | A fresh desktop selected Pi Durable. A process killed after a FULL commit preserved its acknowledged state. An uncommitted transaction rolled back. Existing stores keep their original selection. |
| Reduced motion | The full-width rail becomes static. The level remains legible without animation. |

## A finished chat

| Earlier | Updated |
| --- | --- |
| [![Raw tool names and two completed rows](tool-rows-before.png)](tool-rows-before.png) | [![Readable file actions and the final answer](long-audit.png)](long-audit.png) |

These are production desktop captures of the same 108-turn local workload. The assistant reads 108 opening schedules with a personal skill, checks the evidence and answers. Expanding a tool still reveals its registered name, exact input and output. A separate task list stays visible if it contains personal work, open checks or a list already under review.

[One-line task row before](task-strip-before.png) · [After](cold-recovery-after.png) · [The 108-schedule run](../../benchmarks/sustained.md) · [Result](long-audit.png)

An interrupted run now shows one concise reason in chat. Expanding the strip shows progress. Only personal tasks have editing controls. Tool rows keep the original result in their expandable detail.

## Reopening an existing profile

| Earlier | Updated |
| --- | --- |
| [![Missing reminder after restart](legacy-task-before.png)](legacy-task-before.png) | [![Personal reminder restored](legacy-task-after.png)](legacy-task-after.png) |
| [![Sidebar says 64 messages](session-count-before.png)](session-count-before.png) | [![Same workflow shows all 110 messages](session-count-after.png)](session-count-after.png) |

On a legacy profile a task existed only in memory. Restarting dropped it. Both the desktop and host now use the file-backed task repository. A corrupt or oversized save is rejected without replacing the existing file. Tasks lost in earlier versions cannot be reconstructed from the fix.

The project list samples long chats to limit startup reads. Opening one already obtains a more accurate count. The sidebar and search now use it while that session is selected. After a restart and an [offline migration](../../../docs/v2/migration-cli.md), the chat with 108 reads showed 110 messages. All four tasks survived and the objective stayed paused for review.

## Abrupt exit and recovery

[Reopened before](cold-recovery-before.png) · [Reopened after](cold-recovery-after.png) · [Production Electron test](../../../tests/e2e/provider-hyp3rc0d3.spec.ts)

With both Pi Durable and legacy JSON, the fixture asked the SDK to write a meeting note and held the next provider response after receiving the write result. The test terminated the isolated Electron process without a graceful shutdown, edited the note outside Fate and reopened the same project and session. The initial build showed **Pursuing**, Pause and a red Stop button in an idle transcript.

After the fix the prompt and receipt returned with **Interrupted**, Resume and Stop. Browsing caused no extra provider request. After Resume the fixture saw the saved write result and requested no second write. The external edit survived. The same test passed twice on each backend. The user must still check external effects when a receipt is missing. This exercise simulated an abrupt process exit on Linux. We did not cut power to the storage device.

Additional tests cover a pending continuation, interrupted verification and a settled checkpoint in history. Opening the previews neither started the agent nor changed the stored revision. A stale action cannot control a different run.

## Personal skins

[Previous designer](skin-creator-before.png) · [Choose colors and motion](skin-creator-after.png) · [200% zoom](skin-creator-compact.png)

[Custom pack before](custom-skin-before.png) · [Same pack after](custom-skin-after.png)

A new [desktop test](../../../tests/e2e/skin-creator.spec.ts) caught a mismatch when applying a Default-based pack. In the first build the composer acquired a filled background, text shrank from 15 to 14 px and line height fell from 24 to 21 px. The two captures show the same Home draft in the same window. The fix made inherited styles follow the component base. The 1280 × 800 retest matched all five geometry and color checks. Dither, a custom 3.7-second wave, Static, operating-system reduced motion, reset, app reload and switching back to Default passed.

A second desktop flow built **Field Notes** in Settings. It checked the wrong-length hex warning, arrow keys, reset, a 1.0:1 contrast warning, clearing a custom color and a 1.65-second Dither cycle. At 320 logical pixels wide and 200% zoom the action buttons and cycle control stayed reachable without horizontal scrolling. Install opened no folder picker. A duplicate kept the draft and the original file byte for byte. Closing Settings after previewing a copy restored the saved palette and motion. The copy was still available after reload.

[Reduced motion before](static-rail-before.png) · [After](static-rail-after.png) · [Stale label before](effort-label-before.png) · [After](effort-label-after.png)

The **Field Notes** palette uses gold for ordinary effort and teal for Persistence. With motion off, the real model picker initially lost the teal. Both rail and thumb now keep the custom color until you step down. Inspecting the new capture showed the visible label could still read Medium with Persistence selected. A [regression test](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/renderer/features/chat/EffortSlider.test.tsx) reproduced it from High. Keyboard selection previously waited on an animation or a 400 ms fallback. The label and accessible value now use the same render, including while a selection is pending or rolls back.

The filesystem test exports a design to a new folder, refuses to overwrite it and imports it into a clean profile. It also checks that no personal assets or operational settings enter the exported file. Both official presets and version 1 and 2 packs were exercised in Electron.

## Reproduce

Run the [Home and chat suite](../../../tests/e2e/home-models.spec.ts) and [provider suite](../../../tests/e2e/provider-hyp3rc0d3.spec.ts) against the production Electron build with the repository's Playwright setup. Focus with `-g 'Persistence|returning to a saved session'`. The tests use isolated application data. The provider test registers a local reply sequence and uses Pi's tool loop.

The [coordinator tests](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/persistence/PersistenceCoordinator.test.ts) exercise progress, interruption, evidence, completion and explicit controls. The [state](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/tests/v2/durableState.test.ts), [startup](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/tests/v2/nativeStateComposition.test.ts) and [process termination](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/tests/v2/durableStorage.test.ts) cases exercise live SQLite.

## Design references and limits

The [public Codex extension](https://github.com/openai/codex/tree/9596d6e4c133bab37753d10b1595fc7c8d772d38/codex-rs/ext/goal) describes how to return to the original objective, distinguish progress from repeated statements and require current evidence. Fate uses its own coordinator and [Pi Durable](https://github.com/earendil-works/pi/tree/main/packages/durable) state. It preserves the native model contract. The original brief remains available in bounded pages after a long context is compacted.

Reopening checks trust, access, workspace state and possible unfinished effects. An interrupted Persistence turn needs review. This avoids resending a write whose result the model may never have seen. A local run cannot execute while the app is closed. A storage acknowledgement cannot prove that a third-party service completed a request. No test establishes tolerance of every hardware failure, correctness for every model or 40 hours of real provider availability.
