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

If the model answers a simple lookup or document edit before the check, Persistence asks it to verify the answer using the current results. When the check passes and the model confirms the exact answer, that message stands. If a provider repeats the identical plain answer immediately after a successful check, chat shows it once. Corrections stay visible. An answer alone never closes the run.

For a simple edit to a Markdown file or text-only PDF, Fate can show the assistant the edit and the final read together before it answers. This requires a complete read of the saved document. The reminder applies to that request only. It adds no step for you.

The assistant uses `persistence_status`, `persistence_report` and `persistence_complete` internally. After a simple inspection, the next progress reply can include the current evidence IDs. The assistant can use them directly, without a separate status request. The runtime checks whether the requested work has current evidence. A checked box or a statement that the job is done cannot complete a run on its own. A model can still misinterpret a file it read or draw the wrong conclusion from a passing check.

Outstanding workers, unseen results, pending user input and changes to verified files can require more work. The assistant can rerun a check and link its result to an earlier failure. A delivery made entirely of text documents can be verified by reading the final files with an appropriate tool. Scans and visual changes can require other checks.

A team configured for stricter verification can require an independent reviewer. With strict worktree isolation that reviewer needs a clean, committed project. Checks reduce mistakes. Review important outcomes before deployment.

A test must cover the current workspace. For example, `PYTHONDONTWRITEBYTECODE=1 python -m unittest discover -s tests` can verify a Python change even outside Git. This works directly and inside Code Mode. A zero exit from a print command, a run with no tests or an entirely skipped suite cannot verify that change. If the check fails, the assistant can see which evidence is missing, invalidated or the wrong kind, including the recorded time and source of a known invalidation.

## Interruptions

There is no separate play control. Persistence continues across ordinary tool calls and checks. If it needs information or the provider cannot continue, the model control shows a short status. Supply the missing detail or retry in chat. To leave an idle run, change the effort level. Use **Stop** to cancel active work.

Pi discards partial calls when a response hits its output limit. Fate asks for a shorter retry without executing the incomplete arguments. Repeated failures, unchanged completion attempts and polling without progress can end automatic retries inside a single turn. Two empty replies or four turns without progress can also end retries. New instructions, changes to the files and active workers are taken into account.

A stop request can take time to reach a provider. Fate holds the writer lease until the previous worker settles.

## Restart and recovery

New desktop profiles use Pi Durable. Existing JSON profiles keep working. The runtime saves progress between turns. Opening history by itself never sends a prompt. An active session reconnecting at a settled checkpoint can continue if the current workspace, permissions and worker state allow it.

After a crash, reopen the session. If a command might already have run, the chat shows **Interrupted**. Check the last result before resuming. This avoids replaying an external action such as a deployment. A recovered draft with uncertain delivery remains available for review. Fate cannot guarantee exactly-once delivery to an external service or recover data a disk never committed.

If saving a stop request fails, Fate still attempts cancellation and inhibits further automatic work in the running app. Resolve the storage error before restarting. For a host with unresolved workflow ownership, follow [native workflow recovery](v2/native-workflow-review.md).

Before upgrading an existing database, stop Fate and back up the profile. Pi Durable 1.10 can upgrade writable databases to schema 3. See [migration and rollback](v2/migration-cli.md).
