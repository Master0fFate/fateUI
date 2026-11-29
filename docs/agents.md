# Agents

An **Agent** is a saved persona with exactly one ongoing conversation of its own. You talk to it like any chat; it can start work in your trusted projects, which keeps running in the background and reports back into the same conversation.

## Use an Agent

1. Select **Agents** in the sidebar and **+** to create one. The editor opens in **Settings → Saved agents**: name, avatar, model, thinking level, permission, tone, Skills and instructions. Select **Save agent**.
2. Click the Agent in the sidebar. Its conversation opens in the main pane and the sidebar stays on **Agents**. There is one conversation per Agent; it is not listed under any project.
3. Ask for work in a project, for example “check why the build fails in fateUI”. The Agent starts a **run** with the `run_in_project` tool and answers right away. When the run finishes, its result is posted into the Agent's conversation and the Agent continues from there. The Agent is an orchestrator: it delegates every task, either to a run in your project or to a spawned child agent with its own model and effort, replies immediately with a short line such as “Let me get that task started for you”, and reports results when they land.

The dot next to an Agent shows a run in progress, or unread items in its inbox (red when one of them failed). The **Monitor** in the inspector lists an Agent's runs while its conversation is open, and a project's Agent runs while that project is open. **Open run** shows the run's own conversation.

## Inbox and notifications

- Finished, failed and interrupted runs and Routine messages land in the **Inbox**. Select the bell in the Agents toolbar to open it; the bell shows a dot while something is unread. **Unread** filters the list and **Read all** clears it.
- Click an item to open its source: a run opens its own conversation; a Routine, or a run that never got a conversation, opens the Agent's chat. Opening an item marks it read, and so does looking at the Agent's chat.
- The inbox is kept on disk under `agents/v1/inbox/<agent id>` in the data directory, with the latest 100 items per Agent. After a crash, runs that were cut off show up as **Interrupted** once their lease runs out, about a minute after the last heartbeat. They are not replayed. Runs stopped because Fate UI closed show up as interrupted on the next start.
- While Fate UI is not the focused window, every finished or failed run raises a desktop notification; clicking it opens the same place as the inbox item. While Fate UI is focused you get the in-app toast instead, and nothing at all for the Agent chat you are looking at.
- **Mute notifications** on an Agent's row turns off its desktop notifications. Its inbox keeps filling.
- A Routine that could not send its message always notifies. A Routine that sent its message notifies only if that Routine had desktop notifications on in an earlier version.

## Where an Agent works

- **What it can do.** Ask an Agent what it can do, or for something it lacks such as mail or a schedule. It calls `fate_capabilities`, which lists what is on right now and the exact setup steps for the rest, and walks you through them.
- **Its own folder.** Each Agent's conversation runs in a folder Fate UI owns, under the data directory at `agents/v1/homes/<agent id>`. Files, terminal and Memory Learning follow it like a project. Memory Learning's **PROJECT** store for that folder is the Agent's own memory; the **GLOBAL** profile applies as usual.
- **Your projects, through runs.** A run is an ordinary conversation in a trusted project, started with the Agent's instructions. It can use Agent Teams, GoalMax (the Agent picks `goal` mode for multi-step outcomes) and that project's Memory Learning. You can open it, read it and steer it like any session. A project switch or a session switch does not stop it.
- **Persona.** The **avatar** is one emoji shown before the Agent's name in the sidebar, in the chat header and on its replies. Nothing is downloaded. The **tone** (up to 500 characters, for example “warm and brief”) is added to the Agent's system prompt after its instructions. Runs keep the plain instructions; the Agent reports their results in its own tone.
- **Memory.** When you state or confirm something worth keeping, the Agent saves it with the `remember` tool. A preference about how you work goes to your **GLOBAL** profile, shared with every chat. Anything about the Agent itself goes to its **PROJECT** store. Each save is a pending draft: nothing is used until you approve it in **Learning**, and **Memory drafts** above the composer shows how many wait. Memory Learning must be on in **Settings → Memory Learning**; when it or the layer is off, the Agent is told that nothing was saved. Approved memory reaches the chat when that store is set to **Automatic**, or when you pick it for a turn. Runs do not save memory. See [Memory Learning](project-learning.md#saving-from-a-chat).
- **PDFs.** In its folder and in runs, an Agent reads PDF text and form fields with `pdf_read` at any permission. With Edit files or Full access it fills forms into a new copy with `pdf_fill` and renders Markdown to PDF with `pdf_create`. See [PDFs](features.md#pdfs).
- **Routines** send a message into the Agent's conversation on an interval, for example “every morning, check the open pull requests”. Add them on the Agent's card in Settings. They run only while Fate UI is open; missed intervals are skipped, not replayed.
- **Watches** check a public web page on an interval without waking the Agent. Add them on the Agent's card in Settings with **+ Watch**: a page address, a condition and how often to check. Only a hit posts a message into the Agent's conversation, which starts a turn, and shows a notification.

## Watches

| Condition | Hits when |
| --- | --- |
| Any change | The page's visible text differs from the last check. The first check only records the page. Edits that only change relative times such as “5 minutes ago” are ignored. The message lists up to 20 added and 20 removed lines. |
| Text appears | The text is on the page and was not at the last check, including the first check. Case and spacing are ignored. |
| Text disappears | The text is not on the page and was there at the last check, including the first check. |
| Price below / Price above | The first US dollar amount on the page (`$1,299.99`, `US$ 20`, `20 USD`) is strictly below or above the threshold and was not at the last check. A page without one counts as a failed check. |

- A watch fires once when its condition starts to hold and again only after it stopped holding. The last page fingerprint, text match and price are kept on disk, so a restart does not fire again.
- A check reads the page itself, not a browser: pages that build their text with JavaScript have no readable text and fail. The **Watch on** line shows the next check, the last price and the last hit.
- A failed check retries after 2, 4, 8 and 16 minutes. The fifth failure in a row pauses the watch with a notification, and the Agent shows **Watch paused** in the sidebar. **Resume** on the watch checks again right away. Saving a watch also checks right away; it keeps the last result unless the page, condition, text or price changed.
- Checks run only while Fate UI is open. Missed checks are skipped, not replayed, the same as Routines.
- Only public `http` and `https` pages on ports 80 and 443 are fetched. Private, loopback, link-local and cloud metadata addresses are refused, also after DNS resolution and redirects. A page may redirect five times, answer within 20 seconds and be at most 2 MB.
- Each hit is listed with the Agent's runs; **Open run** opens the Agent's conversation.

## Gmail and Google Calendar

An Agent can read your Gmail and primary Google Calendar. Sending mail or changing events requires approval by default. You use your own Google OAuth client.

1. In Google Cloud Console, create a project and enable the **Gmail API** and the **Google Calendar API**.
2. On the OAuth consent screen, choose External, add your address as a test user, then publish the app to **In production**. In Testing, Google ends the sign-in every 7 days. Google shows an unverified-app warning at sign-in; the app is your own.
3. Create an OAuth client of type **Desktop app**.
4. In **Settings → Saved agents → Google**, paste the client ID and secret, select **Save client**, then **Connect**. Your browser opens Google's sign-in. Fate UI asks only to read Gmail and Calendar events.
5. To let Agents send mail and change events, select **Allow sending**. Google asks for those two permissions.
6. Turn on **Google** on the card of each Agent that should use it.

- `google_mail_search`, `google_mail_read` and `google_calendar_read` read without asking. Search returns up to 20 messages; a thread shows its last 20 messages.
- `google_mail_send` and `google_calendar_change` normally show the exact message or change and wait up to 30 minutes for your answer. Writing your own answer declines and passes your note to the Agent.
- In a trusted local **Full access** Agent chat, **Allow Google writes for this live chat** approves the current action and lets future direct prompts in the selected chat send mail or create, edit, and delete events on that Google account without asking again. This does not apply to Routines, Watches, or other background work. If the card cannot verify the account, reconnect Google to make this option available.
- To approve autonomous work, enter `/google-writes allow-workflow`. The desktop confirmation names the Agent and Google account and offers **Allow for 8 hours** or **Allow with no time limit**. While the grant is active in that live local Full-access Agent chat, direct foreground prompts and newly started or explicitly resumed GoalMax goals and their automatic continuations can send mail and change events without individual approvals. A project run inherits the same grant only when a direct desktop prompt or authorized goal starts it, the target project is trusted, and the run independently has Full access. The separate direct-only chat grant does not authorize workflows.
- Routines, watches, queued prompts, and other Agents cannot inherit workflow approval. Unapproved input or changes to a goal can invalidate its Google authorization; review the goal before resuming it from the local desktop. Recovered goals and reopened project runs never recover a write grant.
- Use `/google-writes` in the local desktop chat to check its grants, or `/google-writes revoke` to turn them off even when the chat is idle. Revoking in the originating chat also revokes descendant project runs. Stop, goal pause or cancel, `/reload`, turning the Agent or Google access off, lowering permissions, replacing or closing the live chat, or changing the Google connection also ends the relevant authority. Even a grant with no time limit ends when its authority is lost; grants exist only in memory and do not survive restart. To change an active grant’s duration, revoke it and approve a new one.
- Each decision and outcome is appended to `google/receipts.jsonl` in the data directory.
- If Google does not confirm a send or change, for example after a timeout or a server error, the outcome is reported as unknown and nothing is retried. Check Sent or the calendar before asking again.
- Recurring events are not changed, and attendees are not notified. If an event changes after it is previewed, the edit or deletion is refused rather than applied to the newer version.
- Google tools work in the enabled Agent's own conversation and in specifically authorized project runs. Mail is text from other people: a message could steer an Agent into sending your data elsewhere. Give a Google Agent Full access only if you accept that.
- The client secret and the sign-in are encrypted with the operating system's key store in `google/account.bin`. **Disconnect** revokes the sign-in at Google.
- A Routine such as “every morning, summarize my unread mail” reads without asking. A send it proposes waits in the Agent's conversation until you open it and answer; the taskbar flashes while Fate UI is in the background.

## Permissions and limits

- An Agent's **permission** (Read only, Edit files or Full access) applies to its conversation and caps every run it starts. The permission menu in its conversation and the one on its card are the same setting: changing either saves the Agent and restarts its idle conversation at the new level. Project trust still applies; a run can only target a trusted project.
- **Edit files** writes without asking per file, like a normal conversation. Every change is in the run's conversation.
- **Full access** adds shell commands and MCP servers, for that Agent only. Choose it per Agent; existing Agents keep their permission.
- Agent Teams children in a run are capped at the run's permission.
- The browser is available only in the Agent's own conversation while it is the selected conversation. Runs do not use the browser.
- The Agent's conversation and its runs have `web_search` and `web_fetch` at every permission level, and the Agent uses them before the browser for simple lookups. Search queries go to Parallel; **Settings → AI settings → Web search** turns search off. See [Web search and fetch](features.md#web-search-and-fetch).
- User-installed Pi extensions and project-local code are not loaded into Agent conversations or runs.
- A project run has a 30-minute cutoff by default. To remove it for new local project runs, turn on **Settings → AI settings → No time limit for project Agent runs** and save. This does not change active runs or other limits. At most four runs are active at once, and a project keeps at most four live conversations; when they are full, the run fails instead of closing your work. Interrupted runs are not replayed.
- **Turn off** on an Agent's row stops its conversation for real: any reply in progress is aborted, the session process ends, its runs are cancelled and nothing can be sent into the chat until you turn it back on. The saved conversation is kept and readable.
- Editing an Agent applies to its conversation the next time it starts; an idle conversation restarts right away.
- A Git worktree is a separate checkout, **not** a security sandbox. Check the diff before you integrate or publish it.
- Runs contact your configured AI provider. The app does not run Routines while closed, offline, or asleep.

## Earlier versions

- Agents saved for one project are now available everywhere.
- Earlier home chats stay as normal sessions in the projects where they were created; each Agent starts a fresh conversation in its own folder.
- A Routine from an earlier version takes the prompt of its TaskTemplate and starts turned off. TaskTemplate files stay on disk unchanged.
- Old Automations are not run. On an Agent's card, **Copy Automation** turns one into a Routine that starts turned off; the original file is unchanged.
