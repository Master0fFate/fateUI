# Agent cleanup and recovery

[Measurements](../benchmarks/agent-worktrees.md) · [Workspace controls](../../docs/agent-orchestration.md#automatic-cleanup) · [Session recovery](storage.md)

A completed task used to leave a stopped child, a private transcript and a copy of the project. Removing the session could erase the record of ownership while leaving the checkout on disk. A 60-agent reproduction on a disposable Git repository left 570,060 files under `.fate/worktrees`.

## The Run panel

A nested workflow finished successfully. The runtime removed the child sessions, then the panel rebuilt four rows from workflow history. The revised panel keeps the workflow results retrievable and hides links to retired sessions. The screenshot pair shows separate executions of the same scripted Electron workflow. A second test covers 60 finished results alongside one retained child.

| Before | After |
| --- | --- |
| [![Four completed children in the Run panel](agent-roster-before.png)](agent-roster-before.png) | [![Main agent with no child sessions](agent-roster-after.png)](agent-roster-after.png) |

## What happens now

| Workflow | Expected result | How it was checked |
| --- | --- | --- |
| First session | The shared checkout is selected. Readers can work together. Writers in that checkout take turns. | [Settings at two window sizes](../../tests/e2e/agent-workspaces.spec.ts), [writer queue](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/multi-agent/AgentTeamCoordinator.test.ts) |
| Nested review | Parent and child can still exchange results during the turn. After synthesis the roster has zero children. Full workflow results remain retrievable. | [Production Electron with a scripted Pi provider](../../tests/e2e/provider-hyp3rc0d3.spec.ts) with three levels of delegation, a held stream and a file edit |
| Independent verification | The previous build left one ready reviewer and its isolated checkout after a successful verdict. The corrected build showed two registered worktrees while the reviewer was held, then only the parent. The generated branch was gone and the verdict remained. | Production Electron, Pi Durable and a real Git repository. The test pauses the provider mid-review and checks both Git and the runtime after handoff. |
| Read-only parent with Strict isolation | Verification stopped with a permission decision. The original implementation spent three more root requests repeating an answer. The replay made no extra requests and created no checkout. | The same test with the session set to read-only. |
| Preserve context | A paused objective kept its team. A successful or failed check of a paused objective released only the reviewer after the evidence was saved. A failed save or a mismatched task ID blocked retirement. | [Storage and handoff tests](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/persistence/PersistenceCoordinator.test.ts) and [Team tests](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/multi-agent/AgentTeamCoordinator.test.ts) |
| Parent integration | The parent checked a saved change, merged it and retired the child without a user prompt or copied hashes. The test left one checkout and zero agent branches. A branch change and a different caller both invalidated the original review. | [Real Git and the parent tool](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/multi-agent/AgentTeamCoordinator.test.ts#L570) |
| Parallel edit | Work stays in the assigned checkout until the parent reviews it. A dirty source or an outstanding commit blocks a clean finalization. A reviewed fast-forward advances the active feature branch. The repository's default branch remains untouched. | [Finalization through the workflow tool](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/multi-agent/AgentTeamCoordinator.test.ts), real local Git |
| Selected commits | A partial cherry-pick keeps the checkout. Once all source patches have landed and the recorded integration is on the parent, the checkout goes away. The original branch remains. | [Integration tests](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/multi-agent/AgentTeamCoordinator.test.ts) |
| Retained context | Standby, explicit mailbox retention, pending messages, paused teams, active monitors and unfinished tasks prevent automatic retirement. A retained descendant keeps its ancestors. | [Coordinator](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/multi-agent/AgentTeamCoordinator.test.ts) and [eligibility rules](../../src/main/pi/multi-agent/AgentRetirement.ts) |
| Interrupted session | A failed, cancelled or tool-only answer and queued user input cannot trigger retirement. A new turn cancels a cleanup that has yet to mutate Git. On a trusted reopen only delivered work through the last successful answer is eligible. | [Runtime events](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/PiRuntimeService.test.ts) and [revocation under lock](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/multi-agent/AgentTeamCoordinator.test.ts) |
| Delete one chat or a group | Look up saved ownership across its conversation branches, including inactive ones. Walk nested checkouts from the leaves up. Skip unrelated sessions. The saved chat can be unloaded. | [Session deletion with real Git and nested worktrees](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/PiRuntimeService.test.ts), [bounded history reader](../../src/main/pi/PiSessionRepository.ts) |
| Preserve local work | Modified, untracked, ignored, hidden-index, locked and unverifiable checkouts stay available. On explicit deletion, a clean unmerged commit can leave the checkout, but its branch survives. | [Git checks](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/git/AgentWorkspaceGitService.test.ts) and [storage cleanup](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/multi-agent/AgentTeamCoordinator.test.ts) |
| Reopen a saved chat | The latest active branch and paused state survive compact storage. A damaged compressed record cannot resurrect an older snapshot. | [Checkpoint round-trip and corruption tests](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/multi-agent/TeamCheckpoints.test.ts) |

## Existing projects

A saved preference for isolated worktrees still applies. Select **Settings → AI settings → Agent workspaces → Shared checkout** to let writers take turns without allocating working copies. Keep isolation for edits that must run in parallel. A read-only task can share its parent's checkout unless isolation is explicitly requested or required.

Reopen a trusted saved chat to let Fate finish an acknowledged handoff. Deleting the chat also checks the checkouts still attributable to it. Back up older projects before upgrading. A checkout can contain the only copy of uncommitted changes, including files Git ignores.

If an earlier version already erased the ownership record, Fate leaves the matching directory alone. From the project root, inspect the registered paths with `git worktree list --porcelain`. Review a retained path with `git -C "<path>" status --short --ignored`. Check the branch and its unique commits before deciding whether to keep it. Avoid deleting the entire `.fate` directory.

The benchmark used a synthetic repository in memory. It did not inspect the original Windows machine or measure SSD device wear. Results from scripted providers cover the lifecycle around an agent's answer. A model can still stop before finishing an integration. In that case the checkout stays available for review.
