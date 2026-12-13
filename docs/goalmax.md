# Persistence and durable work

On desktop, open the model picker in **Home** or chat. Move the effort slider all the way to **Persistence**. Send an objective, such as “Fix the empty checkout, reproduce it in a test and run the cart suite.” You can also send a skill. Select this mode for each new objective. The old `/goalmax` shortcut has retired.

Pi uses the highest reasoning effort the model supports, including **Max** or **X High** where available. Models without reasoning keep it off. Fate manages the extra turns, including with Hyp3rc0d3 enabled. Tool use, verification and the quality of the result depend on the provider. Automatic turns can incur charges.

In **Settings → AI settings → Persistence**, save **Delegation** (Auto, Read only or Off) and **Verification** (Normal or Strict) for future slider launches. Existing objectives keep their settings. [Create a team](agent-orchestration.md#skills-and-teams) to apply tighter preferences to a particular workflow. Send its `/skill:name` in an open chat. Persistence belongs to the root, so a child uses native reasoning levels without recursively creating another objective.

## Start and guide a goal

The goal above the composer opens the criteria, evidence and timeline. Expand the task row to see the next steps. Checking off an ordinary task does not verify a criterion.

For limits before the first turn, use **Run → Goal**. Enter the objective and open its settings. Token limits are whole numbers. Time is in minutes, so `1.5` means 90 seconds. **Start goal** leaves your chat draft in place.

- **Edit goal** changes the objective, criteria, verification level, delegation or limits. Rewriting a criterion requires new proof for that item. Save keeps paused work paused. **Save & resume** can restart a blocked or limited goal.
- **Pause** prevents future automatic turns. A turn in flight can finish. Choosing a lower effort during Persistence also pauses it.
- **Resume** re-enables eligible continuations under current permissions and workspace policy.
- **Verify** requests the configured verification flow, including an independent reviewer where required.
- **Cancel / Stop** attempts to stop root and delegated work. Failures are reported rather than disguised as successful cancellation.
- **Clear** removes the current goal from the workspace while retaining its archived record.

Fate can start work directly with the tools allowed by the session's selected permission and project policy. It does not require an up-front plan, a status call each turn, or delegation. A saved plan and progress reports are available when useful. **Auto** allows delegation but does not require it. **Read only** limits delegated agents and **Off** disables delegation. None changes the root's tool permissions.

Fate may continue an active goal automatically when the runtime is ready. Pause or cancel it when you do not want further work.

On a host, observers can follow progress. Controllers can start or change a goal when the host permits it. The host view omits some current settings. **Unchanged** keeps the saved value. Use the × beside a limit to remove it and the undo icon to keep it. If the host revision changes during editing, **Use host goal** replaces the local draft with the current version.

## What counts as complete

The normal completion tool uses deterministic evidence checks. The separate verification flow can use an independent reviewer. Strict verification adds stronger requirements. Inspect the recorded evidence to understand which checks actually ran.

A separate reviewer reads the current project. Under **Strict mode → Isolated worktree**, verification needs a clean, committed Git project and permission to create a checkout. A read-only parent cannot create one. Choose **Shared checkout** or resolve the permission or Git issue before checking again. Fate keeps the original team when work pauses. It can release the temporary reviewer and its clean checkout as soon as the verdict is stored.

Pending workflow admission, live child tasks, parent/child joins, queued user work, and changed verification inputs prevent premature completion. Run checks separately after mutations: a command only counts if the workspace snapshot stays stable around it. In Git projects, Fate observes the current revision and Git-visible changes. In other folders, it scans bounded workspace metadata without following links or scanning common dependency and cache directories. Neither mode checks external state.

For verifiably Markdown- or PDF-only changes, read back the final files with `read` or `pdf_read`. A write receipt alone does not verify the result. PDF text extraction counts only for pages identified as text-only. Scans, forms, graphics and unrecognized pages require visual inspection. Fate reports a blocker rather than treating extracted text or a generic shell check as proof of their appearance. For other changes, help, discovery and dry-run commands do not count as executed checks. If a shell check is needed but Bash is unavailable at the selected permission (such as **Edit**), or if Fate cannot capture a reliable workspace snapshot, it stops with a blocker.

No gate guarantees arbitrary model output is correct. Review important changes before merging or deploying them.

## Progress and time

**Run → Activity** shows accumulated active time in the local session. Overlapping root and delegated work counts once. The clock stops when nothing is running. It never writes a tick to disk. After a reload, Fate estimates past activity from the timestamps on the current Pi branch. Older or incomplete transcripts can undercount delegated time. Time limits use wall time separately.

If a provider fails, review the error before resuming. Fate also stops automatic turns after two empty turns, four without new evidence or changes, or a repeated tool failure without progress. A model can call tools many times in one turn. On the third consecutive batch of identical failed calls, Persistence ends that turn and shows **Needs input**. Changing the tool inputs or error, a partial success, pending delegation or new user input breaks the streak. A long-running tool can still consume time and tokens. Use **Stop** to interrupt it.

## Queues and recovery

Fate saves the objective, criteria, evidence, work state and budgets. After a restart, reopen the chat. Browsing history never starts work. A saved Persistence run without a live worker shows **Needs input**. Review the transcript and any file changes, then choose **Resume**. If the run changed in another window, review the new version first.

When an active runtime reconnects between turns, a settled checkpoint can continue if trust, access, workspace state and delegated work still match. An interrupted Persistence turn needs explicit review. Paused and cancelled objectives stay stopped. A closed app does no work.

New desktop profiles use Pi Durable. Acknowledged updates commit in SQLite. Small changes use bounded deltas between full checkpoints. Existing JSON profiles keep their original store and write atomic snapshots on changes. For an existing installation, [back up and migrate explicitly](v2/migration-cli.md). See the [storage measurements](../persistence-update/benchmarks/persistence.md).

Queued messages retain stable identities and their editable original drafts. You can change their delivery mode, edit them, or cancel them. Steering and saved goal instructions remain visible above the composer.

After uncertain delivery or a restart, unacknowledged drafts reopen for review rather than being automatically resent. Restore or discard them explicitly. This prevents blind replay. It does not make external tool effects exactly-once.

A paused recovered workflow resumes only through an explicit workflow action. Individual interrupted agents use the normal follow-up lifecycle. See [Agent orchestration](agent-orchestration.md).

## Limits and failures

- Goal token/time budgets constrain admission of automatic continuation. They are not hard mid-turn spending caps, and elapsed time includes paused/offline wall time.
- Workflow runtime, idle, and resource thresholds are advisory telemetry. They do not secretly abort an agent or select a replacement model.
- A provider may not stop immediately when interrupted. Fate retains failed-to-stop execution and its writer lease until actual settlement instead of admitting a competing writer.
- If a goal pause/cancel cannot be persisted, cancellation is still attempted and the running application inhibits further automatic goal execution. The error remains visible. Resolve storage issues before relying on a saved control state.
- Local atomic writes protect ordinary process-crash recovery, not every filesystem or power-loss failure. Separate application instances do not provide a global execution lock.

For workspace isolation and authority, see [Architecture and security](architecture.md) and [Agent orchestration](agent-orchestration.md).
