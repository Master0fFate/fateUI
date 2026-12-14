# Persistence

Open the model picker on Home or in chat. Move the effort slider to **Persistence**, type your request and send it. In a connected browser, claim control of the session first.

> Update Friday’s closing time everywhere we display it. Check the website and the schedule export, run the tests and summarize what changed.

Fate keeps the request active across turns. The assistant plans the work, uses the available tools, checks the result and continues when there is more to do. You can send a correction in the same chat. **Stop** cancels the run. Changing effort becomes available again after it ends.

## Effort and access

Persistence follows the model’s highest available reasoning level. If the provider supports **Max**, Fate uses it. Otherwise it uses the highest setting the model offers, such as **X High**. A model without reasoning controls can still work across turns with reasoning off. The model must be able to use the tools required by your request.

The session’s permissions, project trust and host policies still apply. A read-only session can examine files. A task that needs edits or shell commands needs the corresponding access. Continuing across turns can consume provider credits.

When space is tight, Pi can look up extra tools as it works. The picker, permissions and effort level stay the same. Large project instructions, long files and tool output still count against the model’s context window.

Use a [skill or a saved team](agent-orchestration.md) to define repeatable work. An author can choose delegation and verification defaults for a team. You can combine Persistence with Hyp3rc0d3. [Skins](skins.md) control the pulse and color. Reduced motion keeps the rail still.

## During a run

- **Chat** shows messages, tool results and the current task when one is available. Expand the task strip to see more. The assistant manages its own plan. Your separate tasks stay editable.
- **Run → Activity** on desktop shows active time. Overlapping work counts once. The clock stops when idle and writes no ticks to disk. Time spent summarizing a long conversation during a run counts toward active time. Completed turns use the same recorded timestamps after reopening. A partial timeline, including interrupted or overlapping work, can give an estimate.
- **Work → Changes** lets you inspect edits whenever you like. Opening the diff is optional. For delegated work the parent can review, checkpoint and integrate a clean branch using its tools. See [automatic cleanup](agent-orchestration.md#automatic-cleanup).

## Completion

If the model answers a simple lookup before the check, Persistence asks it to verify the answer using the current results. When the check passes and the model confirms the exact answer, that message stands. A correction can still follow. An answer alone never closes the run.

The assistant uses `persistence_status`, `persistence_report` and `persistence_complete` internally. The runtime checks whether the requested work has current evidence. A checked box or a statement that the job is done cannot complete a run on its own. A model can still misinterpret a file it read or draw the wrong conclusion from a passing check.

Outstanding workers, unseen results, pending user input and changes to verified files can require more work. The assistant can rerun a check and link its result to an earlier failure. A delivery made entirely of text documents can be verified by reading the final files with an appropriate tool. Scans and visual changes can require other checks.

A team configured for stricter verification can require an independent reviewer. With strict worktree isolation that reviewer needs a clean, committed project. Checks reduce mistakes. Review important outcomes before deployment.

## Interruptions

If a provider fails, a tool repeatedly fails or the model stops making progress, automatic turns stop. The composer shows the reason when available. Send missing information in chat, or use **Resume** to retry after the issue is resolved. Use **Stop** to end the run.

Fate stops after two empty replies or four turns without progress. Repeated identical tool failures can stop work within one turn. A stop request can take time to reach a provider. Fate holds the writer lease until the previous worker settles.

## Restart and recovery

New desktop profiles use Pi Durable. Existing JSON profiles keep working. The runtime saves progress between turns. Opening history by itself never sends a prompt. An active session reconnecting at a settled checkpoint can continue if the current workspace, permissions and worker state allow it.

After a crash, reopen the session. If a command might already have run, the chat shows **Interrupted**. Check the last result before resuming. This avoids replaying an external action such as a deployment. A recovered draft with uncertain delivery remains available for review. Fate cannot guarantee exactly-once delivery to an external service or recover data a disk never committed.

If saving a stop request fails, Fate still attempts cancellation and inhibits further automatic work in the running app. Resolve the storage error before restarting. For a host with unresolved workflow ownership, follow [native workflow recovery](v2/native-workflow-review.md).

Before upgrading an existing database, stop Fate and back up the profile. Pi Durable 1.10 can upgrade writable databases to schema 3. See [migration and rollback](v2/migration-cli.md).
