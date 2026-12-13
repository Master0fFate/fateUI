# Agent orchestration

Fate UI exposes one canonical agent lifecycle; there is no selectable Legacy/Agent Teams protocol mode. A root can create children, and children can create grandchildren within the same provider-neutral Team executor. The **Subagent sessions** inspector shows the agent tree and Team status. Open an agent to inspect its retained activity. To redirect or stop a particular child, ask its parent in the main conversation. Messaging, follow-ups, interruptions, and Team lifecycle management are handled by agents through their tools. Conversations and events persist under `~/.pi/fateGUI/agent-teams/`; after restart, in-flight work is marked interrupted and remains visible through the same lifecycle. Team structure, task, and message-envelope changes are saved immediately; tool calls, model replies, and model errors are saved at most once per second, so a crash can drop up to one second of those activity rows.

`agent_workflow` schedules dependency graphs through that same Team executor rather than a separate child-session engine. Workflow workers retain the ordinary child-scoped collaboration tools: they can communicate, delegate, and synthesize their descendants' results before their graph node completes. A paused saved workflow never resumes implicitly: explicitly resume it to admit its remaining work through the current executor. Saved standalone records from the former engine remain visible as read-only history. Their persisted source identities and archive data are preserved.

A small dependency workflow looks like this:

```json
{
  "action": "start",
  "maxConcurrency": 2,
  "nodes": [
    {
      "id": "inspect",
      "task": "Inspect the affected code and return file and symbol references.",
      "permission": "read-only",
      "timeoutSeconds": 120
    },
    {
      "id": "implement",
      "task": "Implement and test the scoped change.",
      "dependsOn": ["inspect"],
      "includeDependencyResults": true,
      "permission": "edit",
      "mailboxTtlSeconds": 300
    }
  ]
}
```

`includeDependencyResults` transfers dependency result **text** as untrusted evidence; it does not copy files or integrate an isolated worktree. Files written in a shared checkout are already shared, while worktree changes require explicit review and integration as described below. Positive runtime and idle thresholds are advisory inspector checkpoints, not termination clocks. A positive workflow mailbox TTL keeps a successfully settled Team node available for `followup_task`; Team owns expiry and resets the idle deadline after an accepted follow-up. Zero disables mailbox reuse and closes the worker after it settles. Expiry closes the worker. Pause stops the timer and resume starts a fresh interval. Explicit standby cancels the timer. The graph retains its results after routine cleanup.

Teams nest agents up to depth 16. There is no cap on agent count or concurrent turns per team. `agent_workflow` defaults to `maxConcurrency: 256`; an explicit value controls that graph's parallelism. The existing native Durable graph format admits up to 256 nodes per graph; that is separate from Team count and the legacy scheduler. Writer leases are **per checkout**: shared-checkout writers serialize, while agents in separate worktrees can write concurrently. Omitted child permissions inherit the direct caller's effective authority, narrowed by the current root and Goal policy. Explicit permissions and ordinary tools can only narrow that authority.

### Hyp3rc0d3

Open **Model and reasoning settings** and toggle **Hyp3rc0d3** beside Reasoning. A prompt beginning with `hypercode:` or `hyp3rc0d3:` also enables it when that prompt is admitted. Empty, rejected, or extension-handled prompts do not enable it.

The mode supports reasoning and non-reasoning models without changing the selected model or effort. It uses direct execution for small work and staged, parallel agent graphs when delegation helps. Plans can evolve into further graphs rather than requiring one complete upfront graph. Missing decisions can be clarified while independent work continues.

The setting persists in the session's existing JSONL metadata. Switching sessions, eviction, restart, or navigating an older conversation branch does not undo it. Forks and clones inherit the source's current setting; independent new sessions start off. Disabling the mode persists and affects future orchestration; it does not cancel already-admitted graphs.

Hyp3rc0d3 adds no concurrency clamp, retained-child quota, mandatory model capability, budget, timeout, or approval gate. Caller-selected `maxConcurrency`, ordinary permissions, Goal strategy, workspace preference, and the underlying executor's existing contracts still apply.

### Getting results back

Before a final report on delegated work, `agent_workflow` action `finalize` checks all teams and workflows in the root session. It returns `wait`, `yield`, `needs_attention`, or `ready` with task outcomes and workflow result references. Use bounded `wait_agent` calls with `stateOnly: true` for active direct children; this ignores mailbox-only activity while they remain busy. A writer-lease yield is a progress-only turn, not a final report. Review paused or unresolved work explicitly; after reviewing an interrupted agent, use `followup_task` or close or release it. Collect the required results and recheck after further delegation. Outstanding isolated edits or commits produce `needs_attention` and a list of worktrees for the parent to review. A status check never changes Git.

During the turn, the parent can still read an answer after closing the child. After the parent answers, delivered messages remain in the conversation. `standby_agent` unloads a settled child session without ending reuse; `followup_task` reopens the saved Pi context. `wait_agent` returns the latest answer of each child that changed, and `inspect_agent` returns it for any owned descendant. `agent_workflow` keeps full workflow-node outcomes independently of bounded Team message envelopes and notification previews, until their linked agent history is deleted. `list` and `status` remain lightweight metadata; use `results` for retained output, including after reopening the saved session:

```json
{
  "action": "results",
  "workflowId": "workflow-id",
  "nodeIds": ["inspect"],
  "textOffset": 0,
  "textLength": 12000
}
```

Node selection and text ranges are optional. Omit `textLength` to retrieve the full remainder; there is no imposed result-page size. Offsets use UTF-16 character positions. Each node includes `result`, `error`, their original lengths, and `resultRange`/`errorRange` with `nextOffset` for continuation. `null` means absent; `""` means present but empty. Unknown node IDs are reported rather than silently omitted. Historical text already truncated by an older version cannot be reconstructed.

Graph-level `notifyParent` sends one completion preview for nodes with no notification of their own; node-level notifications deliver their previews individually. An omitted root graph notification defaults to `immediate` in Hyp3rc0d3 and remains `never` otherwise. Explicit `never` and `next-turn` are preserved. Immediate completions during an active root turn attach as context without starting another turn; an idle root can still be awakened. Once Pi accepts that notification, the workflow does not wait for the awakened root turn to finish. The root can inspect results and call `finalize` during that turn; a node preview can arrive before the graph records that outcome, and `finalize` may still report `wait`. For a child-owned graph, notifications return to the child without starting a separate turn; the Team handles resumption after descendants settle. Cancelling an already completed workflow returns its saved status without cancelling the parent or replaying the work. Delivery diagnostics appear in `results.notificationDeliveryErrors` and tool status summaries without changing successful execution into a failure or retry. `read_monitor_dashboard` stays lifecycle metadata only.

Routing uses only configured models and attempts. `maxAttempts` defaults to one. Explicitly requesting more permits whole-task retries after confirmed failures, so file changes and other effects may repeat; a completed task is not rerun merely because result delivery failed.

A `thinkingLevel` the selected model does not support is clamped to the nearest supported level instead of rejecting the launch.

### Global workspace preference

Set the workspace policy in **Settings → AI settings → Agent workspaces**. It applies across projects. Existing saved choices are respected.

- **Shared checkout** is the default for new profiles. Writers take turns in the parent checkout and readers can run together. Choose **Isolated worktree** to give writers separate Git checkouts for parallel changes. With flexible isolation, research agents with read-only permissions still share the checkout unless asked to use a worktree. Desktop stores managed checkouts in `.fate/worktrees/` under the parent checkout, excluded through `.git/info/exclude`. The server profile uses its data root.
- **Strict mode** starts off. With it off, the parent can explicitly choose the other mode for a particular task. With it on, Fate refuses incompatible launches and resumed turns in the backend; an agent cannot change this policy through a team tool.

Saving applies the policy immediately to future admissions, including in existing and background teams. Running turns finish in their current checkout: a settings change never moves files or discards work. A retained agent in the wrong mode cannot start another turn while strict enforcement applies; relax the setting or spawn a compatible replacement. The inspector can review retained workspaces. Parent agents can checkpoint, integrate, and clean them up with `agent_workspace`.

Worktrees still require a Git repository with a commit and sufficient parent permissions. An unavailable worktree is an error, not a silent downgrade; with Strict mode off, the agent can retry with an explicit shared checkout. The policy applies to all newly created agents using the canonical executor. Changing workspace policy does not require reopening the project.

Independent GoalMax verifiers explicitly share the current project when the policy is flexible, so they inspect delivered files rather than an older commit. With strict isolation selected, these reviews require a clean, committed project before launching an isolated verifier; they fail clearly instead of silently reviewing stale files.

If a failed verification command needed a syntax or encoding fix, its failed evidence stays current even when the corrected command passes. Use `goalmax_status` to get both IDs, then send a separate `goalmax_report` progress call with `resolvedFailures: [{ failedEvidenceId, passingEvidenceId, reason }]`. GoalMax accepts this only when the pass is later, current, from the same tool source, and checks the same command scope. It keeps the failed record as stale and records the reason in the timeline. Unrelated checks, older passes, and prose alone cannot clear a failure; a new failure still blocks completion. The link does not resume a blocked or paused goal; use the normal progress or resume action when appropriate. An identical command retry already supersedes the older run automatically.

The parent and children can call `get_agent_workspace_policy` to read the live preference and strict flag. `configure_agent_workspace` is no longer exposed. Older saved team defaults remain readable as historical data but no longer determine new workspace choices.

A parent can specify a workspace for each `spawn_agent` call, subject to that policy:

```json
{
  "task": "Implement the change and report your test results for review.",
  "name": "implementation",
  "permission": "edit",
  "workspace": {
    "mode": "worktree",
    "baseRef": "HEAD",
    "branch": "agents/implementation"
  }
}
```

`mode: "shared"` inherits the **direct parent's** checkout, including when that parent is already in a worktree. An omitted workspace inherits an isolated parent’s checkout. At the project root the policy above applies. An explicit mode wins only when Strict mode is off or it matches the required mode. Worktree `baseRef` defaults to `HEAD` and is resolved to a fixed commit; uncommitted parent changes are not copied. Omit `branch` for a unique generated name. Explicit branches must be new, valid Git branch names. No arbitrary output paths are accepted: worktrees live under `~/.pi/fateGUI/agent-team-worktrees/`. Model, thinking, tools, skills, and permissions remain independent controls.

### Review and integrate agent work

Open an agent's workspace to inspect its checkout, branch, base, and bounded review of diffs and commits. The parent agent manages the workspace through `agent_workspace`:

1. **Inspect** with `{ target, operation: "review" }` after the agent settles. This returns exact source and target identities and checkout status even if the diff or commit preview is clipped. A complete preview is not required for integration.
2. If it has uncommitted work, explicitly **checkpoint** with `{ target, operation: "checkpoint", message: "Describe the change" }`. This commits locally in the child checkout without changing the parent and requires both the caller and the source agent to have Edit or Full access. Edit-only children do not need shell access.
3. **Integrate** with `operation: "integrate"`, `strategy: "ff-only"` or `"cherry-pick"`, and the exact `expectedSourceHead`, `expectedTargetHead` and `expectedTargetBranch`. The target is the calling agent’s checkout. Integration requires the caller to have Edit or Full access, but the source agent can be Read-only: only the target checkout changes. The target branch can also come from a retained summary for that caller matching both heads. For a nested worktree, fast-forward requires the target to already contain the worktree’s fork base. Otherwise, integrate the parent’s work first or use cherry-pick. Cherry-pick requires `commits: ["full-commit-hash", ...]` from the source-only history; Git validates selection independently of the preview and applies commits in source history order. Dirty checkouts, changed HEADs or branches, and conflicting active agents are refused. A conflicting cherry-pick sequence is aborted; existing Git operations must be resolved separately.
4. When the work is ready, the parent reports the result. Leave the child on `standby_agent` only if you need to reopen its private context. A closed intermediate agent can stay closed while its parent integrates a descendant's work.

### Automatic cleanup

- **Shared work** is already in the current checkout. No extra branch, commit or worktree is needed. The parent reviews the edits where they were made.
- **Isolated work** stays separate until the owning agent reviews and integrates it. The target is the parent's working branch, which may be a feature branch. If a target is dirty, a head moves or a merge conflicts, the parent must resolve or report it. Fate never guesses a target branch, pushes changes or stages files during cleanup.
- **After handoff**, a successful final parent answer retires completed children whose results have been delivered or consumed. This releases their private transcripts and removes the executable agents together. The parent conversation, usage and workflow results survive. If the application exits first, reopening the saved session can finish cleanup through the last successful reply. No background scan of all your projects runs.
- **Keep working** with `standby_agent` and `followup_task`. Paused teams, active watches, waiting parents, unfinished tasks, interrupted work, unacknowledged results and retained mailboxes are protected. A retained descendant keeps its ancestors.
- **Git cleanup** proceeds from children to parents. Closing a child can free a clean checkout early. After a successful integration, Git must confirm ancestry or that all source patches landed on the recorded target. A partial cherry-pick leaves the checkout in place. Only a generated branch whose exact tip is reachable from the parent can be dropped. User-named and cherry-picked branches stay. An explicit `agent_workspace` cleanup of a closed direct child keeps its branch.
- **Delete a session** to remove its verified clean checkouts too, including nested checkouts on inactive conversation branches and in unloaded sessions. A clean, unpublished commit remains on its original branch. Dirty, untracked, ignored, locked or unverifiable work stays on disk. Check `git worktree list` if a checkout was kept. Fate never recursively deletes an unknown worktree directory.
- **Delete agent history** explicitly with `release_agent` to remove private transcripts, Team records and linked workflow output. Review and integrate isolated changes first. Force can stop active work. A result already delivered into another conversation stays there.

The live session appends independently readable Team snapshots. Large snapshots use bounded compression. Retiring a group writes one final Team checkpoint, with occasional compaction when old snapshots account for substantial space. Version 3 reads earlier snapshots. Back up profiles before upgrading since older clients cannot resume compressed Team checkpoints.

On resume, Fate validates checkout ownership, canonical parent paths, Git registration, repository identity, branch, and original base. Removed or mismatched worktrees never fall back to the original checkout. Worktree sessions inherit the approved root's settings and skill catalog rather than automatically loading another ref's project context.

**A Git worktree is not a security sandbox.** Project-confined edit tools stay in the assigned checkout; Full access can still reach other host paths, processes, databases, and services. Git object storage is shared. Fate v2 cooperates through private profile locks, canonical checkout locks across v2 profiles, and short common-Git-directory mutation locks, in addition to the Team's per-checkout writer leases. External editors, ordinary Git commands, Pi Terminal, and Fate v1 do **not** honor these locks automatically. Stop those writers before migration or recovery. A lock whose owner process no longer exists is recovered at the next start. An old heartbeat is never proof that a lock is stale; a lock that is kept needs an operator who confirmed that every possible owner stopped. See [ownership and operator recovery](v2/security-and-limits.md#ownership-and-operator-recovery).

## Historical standalone records

Saved standalone agent records from earlier versions stay visible as historical direct-root entries. They are read-only in the inspector and do not become live Team nodes merely by being viewed. Their persisted identifiers and source markers remain unchanged for archive compatibility.

## Reusable agent profiles

Open **Settings → AI settings → Skills & teams** on your local desktop. Use the plus beside **Agent profiles** to create a reviewer. Set its permission limit, model, reasoning level, skills and tools. Save with the checkmark. The profile is available to the next launch as `user/name`.

Expand **Skills**, **Agent profiles** or **Teams** and select a saved name to edit it. Use the copy icon to keep the original and save a variation under a new name. The editor checks the file again before replacing it. If another editor saved changes, reopen the file or keep your draft as a copy.

The list loads on demand and shows only Markdown that FateUI can reproduce exactly. It checks up to 256 candidates in the first 1,024 directory entries. The folder icon opens the full directory, including custom Markdown with additional fields.

User profiles live in `~/.pi/agent/agents/*.md` or the configured Pi agent directory. Trusted projects can also use `.pi/agents/*.md` with `project/name` selectors. Selectors identify an agent. The host, parent, goal and profile all limit its authority. Live spawn and workflow inputs no longer accept `role`. Existing transcripts and display names are preserved.

| Field | When present | When omitted |
| --- | --- | --- |
| `name`, `description` | Required for discovery | Profile is skipped |
| `model`, `thinkingLevel` | Default provider/model ID and native Pi level for the child | Inherit from caller |
| `permission` | Upper limit, subject to all parent and host restrictions | Inherit from caller |
| `tools` | Restrict the available tool names | Keep tools already permitted |
| `skills` | Select these skills and limit further selection to them | Use the caller’s allowed catalog |

**None** writes an empty list. **Inherit** omits the field. An explicit task may choose a different available model and reasoning level. A child cannot grant a grandchild a skill its own scope excluded. A changed or missing preselected skill blocks restoring that child until the user can review it. Start a fresh agent after intentional changes. A legacy transcript without a recorded skill scope reopens with no skills. Manual-only skills require an explicit user invocation.

### Skills and teams

- **Skills** creates a Pi `skills/name/SKILL.md` file. In an idle trusted local chat, the skill appears immediately as `/skill:name`. Use `/reload` when idle after editing files externally or saving a skill during a run. Reload also refreshes extensions, so use it in trusted projects.
- **Teams** saves a manual skill in the same folder. Pick user profiles, choose **In order** and reopen **Members** to move a reviewer up or down. Parallel work and ordered handoffs are instructions for a tool-capable model. The actual workflow and its results appear in Run. Selecting a team does not start a background worker.
- Choose **Persistence** on the root chat to apply the team's delegation and verification preferences to a new objective. A manual skill can specify `fate-persistence: { delegation: read-only, verification: strict }` in its frontmatter. Either value may be `inherit`. A team cannot enable disabled delegation or lower strict verification. The parent still controls the child tools and actual execution.
- New files never replace existing ones. Each generated file is at most 64 KiB. Discovery considers up to 200 Markdown profiles per folder. Multi-skill prompts accept up to 64 distinct tags, with a 256 KiB limit per file and 1 MiB combined.

Try the [release review example](../examples/teams/release-review) or see [the editor screenshots](../persistence-update/qa/persistence/README.md).

## Permissions and authority

Fate's governed agent tools use the active [permission level](architecture.md#permission-model): **Read-only** (`read-only`), **Edit files** (`edit`), or unsandboxed **Full access** (`full-access`). New ordinary trusted local sessions use the default selected in Settings → Workspace → Permissions (initially Full access), within host and parent limits. Changing that default does not alter existing sessions. The desktop composer confirms an increase from a lower level. Valid saved grants restore only within the host limit. Unhealthy permission storage blocks new execution and automatic continuation rather than granting more access. Omitting `permission` inherits the direct parent's current effective level; an explicit value is capped by that parent, the host and Goal policy. Child tools can only narrow the caller's available Fate tools. Profile and per-task tool allowlists narrow them further. Checkout leases serialize writes; they aren't roles or access levels. A root permission reduction narrows existing Team children even when the session is closed; a later root increase does not restore those grants. New children inherit the current direct caller grant. A reduction does not retroactively sandbox an external process that already started.

Children can use the configured Fate MCP bridge at Full access, as well as available web lookup, language-server and Git tools at their existing access levels. Each child uses its own tool definitions and assigned checkout. Git branch changes that would invalidate a managed worktree binding must go through its parent-owned workspace controls. A child can start, inspect, cancel or explicitly resume its own eligible `agent_workflow` graphs and assign follow-up tasks to its direct children. Root finalize includes the entire Team tree; child finalize covers only its own descendants. Interrupted native Durable graphs remain non-replayable.

Root-only tools stay at their authority source: whole-Team lifecycle and GoalMax, the foreground browser and computer, user questions and standing approvals, saved-session messaging, and memory. With **Autonomous GitHub watches** enabled in local settings (on by default), a trusted Full-access child explicitly granted `watch_ci` may register a bounded read-only GitHub watch from either `spawn_agent` or `agent_workflow`, with an agent-chosen expiry up to 24 hours. Fate derives and pins the Team node, child session, and checkout; on completion the result is steered into the running child turn or starts a new child turn when idle, waking the child. It grants no further execution authority. MCP watches remain direct-root-only. Standby, interruption, close, and release cancel the owned watch. A root can read its owned descendants' watches in **Run → Monitor → Watches**, grouped under **Subagents** by `@handle`; those rows are read-only and open the existing Team inspector. The canonical root task list belongs to the root session; delegated tasks use the Team ledger instead. User-installed Pi extensions remain in their originating session and are not copied as child capabilities. Fate does not import the Pi CLI's native MCP settings into a child.
