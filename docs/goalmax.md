# GoalMax and durable work

GoalMax keeps a longer coding objective visible alongside its completion criteria, tasks, evidence, and next action. It uses the same agent executor as ordinary delegation; it is not a second agent mode.

## Start and guide a goal

In an open chat, choose **Run → Goal** and enter the objective. Open the sliders for verification, agent strategy and optional limits. Use whole tokens and minutes, including fractions such as `1.5` for 90 seconds. Limits are checked between turns. **Start goal** begins automatic work with the session's permissions and may incur provider charges. The chat draft stays separate.

On desktop, `/goalmax` followed by the objective is also available. Be specific about the behavior to deliver and the checks that would demonstrate success.

The compact goal rail opens the Goal Flight Deck. Use its overview, criteria, evidence, and timeline to inspect progress. The task strip below it shows the current task and expands into the task list. Ordinary tasks and goal-managed criteria remain distinct: marking an ordinary task done is not independent verification.

- **Edit goal** changes the objective, criteria, verification level, delegation or limits. Rewriting a criterion requires new proof for that item. Save keeps paused work paused. **Save & resume** can restart a blocked or limited goal.
- **Pause** prevents future automatic continuations; active work can still finish.
- **Resume** re-enables eligible continuations under current permissions and workspace policy.
- **Verify** requests the configured verification flow, including an independent reviewer where required.
- **Cancel / Stop** attempts to stop root and delegated work. Failures are reported rather than disguised as successful cancellation.
- **Clear** removes the current goal from the workspace while retaining its archived record.

GoalMax can start work directly with the tools allowed by the session's selected permission and project policy. It does not require an up-front plan, a status call each turn, or delegation. A saved plan and progress reports are available when useful. **Auto** allows delegation but does not require it; **Read only** limits delegated agents and **Off** disables delegation. None changes the root's tool permissions.

GoalMax may continue an active goal automatically when the runtime is ready. Pause or cancel it when you do not want further work.

On a host, observers can follow progress. Controllers can start or change a goal when the host permits it. The host view omits some current settings. **Unchanged** keeps the saved value. Use the × beside a limit to remove it and the undo icon to keep it. If the host revision changes during editing, **Use host goal** replaces the local draft with the current version.

## Completion is a gate, not a confident sentence

The normal completion tool uses deterministic evidence checks; the separate verification flow can use an independent reviewer. Strict verification adds stronger requirements. Inspect the recorded evidence to understand which checks actually ran.

Pending workflow admission, live child tasks, parent/child joins, queued user work, and changed verification inputs prevent premature completion. Run checks separately after mutations: a command only counts if the workspace snapshot stays stable around it. In Git projects, GoalMax observes the current revision and Git-visible changes. In other folders, it scans bounded workspace metadata without following links or scanning common dependency and cache directories. Neither mode checks external state.

For verifiably Markdown- or PDF-only changes, read back the final files with `read` or `pdf_read`; a write receipt alone does not verify the result. PDF text extraction counts only for pages identified as text-only. Scans, forms, graphics and unrecognized pages require visual inspection; GoalMax reports a blocker rather than treating extracted text or a generic shell check as proof of their appearance. For other changes, help, discovery and dry-run commands do not count as executed checks. If a shell check is needed but Bash is unavailable at the selected permission (such as **Edit**), or if GoalMax cannot capture a reliable workspace snapshot, it stops with a blocker.

No gate guarantees arbitrary model output is correct. Review important changes before merging or deploying them.

## Queues and recovery

Queued messages retain stable identities and their editable original drafts. You can change their delivery mode, edit them, or cancel them. Steering and saved goal instructions remain visible above the composer.

After uncertain delivery or a restart, unacknowledged drafts reopen for review rather than being automatically resent. Restore or discard them explicitly. This prevents blind replay; it does not make external tool effects exactly-once.

A paused recovered workflow resumes only through an explicit workflow action. Individual interrupted agents use the normal follow-up lifecycle. See [Agent orchestration](agent-orchestration.md).

## Limits and failure behavior

- Goal token/time budgets constrain admission of automatic continuation. They are not hard mid-turn spending caps, and elapsed time includes paused/offline wall time.
- Workflow runtime, idle, and resource thresholds are advisory telemetry. They do not secretly abort an agent or select a replacement model.
- A provider may not stop immediately when interrupted. Fate retains failed-to-stop execution and its writer lease until actual settlement instead of admitting a competing writer.
- If a goal pause/cancel cannot be persisted, cancellation is still attempted and the running application inhibits further automatic goal execution. The error remains visible; resolve storage issues before relying on a saved control state.
- Local atomic writes protect ordinary process-crash recovery, not every filesystem or power-loss failure. Separate application instances do not provide a global execution lock.

For workspace isolation and authority, see [Architecture and security](architecture.md) and [Agent orchestration](agent-orchestration.md).
