# Features

What Fate UI adds beyond the terminal Pi agent: transparent observability, first-class Git and files, a manual terminal and browser, native media, and themeable presentation.

## Start a chat from Home

Type a request before or after choosing a folder. On **This PC**, **Choose folder** opens the local picker. **Connect provider** or `/login` opens provider setup. If setup is incomplete, Enter opens the next required step and keeps your draft. Other slash commands run in an open chat.

**Switch branch now** changes the working tree immediately, even before you send a message. The access choice controls the agent in the next chat. **Read-only** still allows you to switch branches yourself.

**Access** and **Model** start with your defaults. Changes apply to the next chat and leave your other chats and saved defaults intact. The model picker, command palette and settings use the reasoning levels Pi reports for the chosen model. Use the arrow keys to adjust the slider. Trying a model without reasoning keeps the previous preference. The pricing icon shows published rates when available.

Sending with increased access requires native approval for that chat and folder. If approval is cancelled or the selection cannot be verified, Home keeps your draft. The selected folder may remain open.

For a paired device, the host supplies the model and access level. Starting a remote chat requires control and a verified checkout. Home cannot increase the remote permission.

## Find a message

In the desktop conversation, press **Ctrl+F** (**⌘F** on macOS) or select **Find in chat** from the command palette. The count covers matching messages in the loaded conversation. **Enter** jumps to the next message and **Shift+Enter** goes back. Choose the history icon to include an earlier page when available. **Esc** closes search and returns focus. The draft stays unsent.

Search covers message text in the current chat. Tool inputs, reasoning and other chats are outside its scope. In a file or diff, **Ctrl+F** opens the code viewer’s own search.

The double chevron above the transcript expands or collapses reasoning and tool results together. The separate chevron beside extension output opens the complete status, including a single line that no longer fits.

## Keep working across turns

Choose **Persistence** at the end of the effort slider and send a prompt. Follow the work in chat and see active time in **Run → Activity** on desktop. See [Persistence and recovery](persistence.md) for verification and restart behavior.

## Flight Deck: see what your agents are doing

The Flight Deck is Fate UI's observability surface. It shows real Pi runtime state, not inferred or mocked activity.

- **Activity Pulse** — the live current-execution summary: runtime status, queue depth, context usage, changed files, and what is running right now (a tool, a writer node, a blocked agent).
- **Activity** — one merged chronology in the Run destination. It joins **live, bounded** session events (root, historical standalone, and Agent Team activity; 256-row window, **not durable**) with the current project's **direct-write ledger** rows. When a ledger record matches a retained `write`/`edit` tool row (same actor, path, operation, and a bounded time window), the two render as one row tagged `ledger`; ledger rows with no retained tool row still appear after a restart. A single row of toggles narrows the list — **Writes** (write/edit rows only) plus one of **Root / Historical / Team** — and no toggle selected shows everything.
- **Review Runway** — pairs working-tree diffs with review status (reviewed/unreviewed, navigate, mark, explain, test, revise).

### Honest about file attribution

When a diff shows a link to agent activity, that link is **related direct-file activity (path correlation)**, not causal provenance. It records the tool that *declared* an affected path. Keep these limits in mind:

- A failed `edit` can still be listed as related activity.
- A later manual edit to the same path can be attributed to an earlier tool.
- Two agents touching the same path are ambiguous.
- Shell commands, formatters, scripts, external editors, and manual terminal mutations are generally invisible.
- Commit history has no automatic causal link to recorded tool events.

So read these links as "related activity to investigate," never as proof of who caused the current file state.

### Direct-write ledger rows (limited)

Activity's ledger rows list successful direct `write`/`edit` tool calls, PDFs saved by `pdf_fill` and `pdf_create` (recorded as writes), and checkpoint `restore` operations for the current project: each row records the project-relative path, the actor (main agent, historical standalone agent, or team node), the permission level at write time, and a prior→post SHA-256 transition (or `new file` / `oversize prior` when no prior hash was captured). The list is virtualized and bounded to the most recent 1,000 rows shown.

It is deliberately narrow. It does **not** cover shell commands, formatters, scripts, external editor edits, manual terminal mutations, the current working-tree diff, or commit history. It records that a controlled write completed and produced the recorded written-content hash — not authorship, not causality, and not a durable audit log.

The SHA-256 values fingerprint the file content Fate supplied to the tool; they are **not** a signature, and the local JSONL ledger is **not tamper-evident** — a stored row can be edited or removed on disk without detection. Retention is bounded to 4,096 records, 16 MiB, and 90 days per project, and rows are local to the current process/profile slot: each `--new-instance` process keeps its own ledger and rows are not merged across processes.

When the row or size limit is exceeded, Fate removes the oldest entries in batches to leave roughly 1/64 of that limit free. At the row limit this leaves 4,032 entries. Rewind depends on the retained history.

### Checkpoints and Rewind

Every attested `write`/`edit` also stores the file's **prior bytes** in a content-addressed checkpoint store under the Fate data directory (`checkpoints/v1/<project-hash>/<sha256>`). A ledger row therefore doubles as a restore point. **Rewind** on an Activity ledger row restores every file the ledger touched from that row onward to its state **before** that row: hashed priors are written back, files the agent created are removed. Each restored file is recorded as a `restore` row with its own prior blob, so a rewind can itself be rewound. Rewind is refused while the session is streaming.

Rewind skips a file and reports why when its current content no longer matches the ledger (`changed`: a shell command, formatter, or external editor touched it), when the prior state was too large to capture (`oversize`, above 8 MiB), when the blob was evicted (`evicted`: the store keeps 256 MiB per project and 90 days), or when the path is not a regular file (`unavailable`). Bash, git, and formatters are invisible to the ledger and therefore to Rewind; Git remains the authority for anything outside direct tool writes.

## File and diff previews

Use **Expand preview** in a file or diff header to give the preview the full workspace. Press **Esc** or choose **Restore preview** to return to the same panels. The chat draft and open review editor stay in place. In a note editor, **Esc** cancels the edit first.

## Hunk review

Move through changed files with the arrow keys or **J** and **K**. **Home** and **End** jump to the first and last file. When Git returns partial line counts, **+16…** means at least 16 added lines. **+?** or **−?** marks an unknown count. This can happen when only a sample of new files has been read.

Open **Work → Changes** and select a file. **Keep hunk** marks the section reviewed. **Reject hunk** reverts that section immediately. **Undo** restores the last eligible change. Use the separate add-to-chat action to put feedback in your draft. For a fully staged file, the reversal updates both file and index. For mixed staged and unstaged edits, rejecting a hunk preserves the index. Fate refuses a stale patch if the file, commit or staging state has moved.

**Explain**, **Test** and **Revise** add a request to your draft. A reversible tracked text revert or local note deletion offers **Undo**. Whole-file operations such as removing an untracked file or discarding both staged and unstaged edits can still require confirmation. These controls are optional. They never hold up an agent waiting for someone to open a diff.

### Local diff notes

On the local desktop, open **Work → Changes** and select a changed text file. Choose **Add local note** on a hunk and pick a Before or After range, or select changed lines in Monaco and press **Ctrl+Alt+N** (**⌘+⌥+N** on macOS). An unsaved note stays with its file when you switch between changes in this project. Save it before changing projects or quitting. **Save locally** keeps one note per file in this desktop profile. A note does not edit the file, stage changes, post a GitHub comment, or send anything to the agent. When a refresh shows a different commit or different diff contents, the note is marked **Stale** and stays at its original range. **Local notes** is also available when the file is no longer in the changes list.

## Pull requests

In **Work → Changes**, **Check pull request status** looks up the published current commit on `github.com` without changing Git refs. Public repositories use an anonymous lookup. Private repositories require a host-enrolled origin and a signed-in GitHub CLI. The row summarizes up to 30 checks and labels partial results. When Fate sees a new HEAD, the previous result is marked **Stale** until you check again.

`pr_status` is available at every permission level. Read-only and Edit sessions can inspect the verified published current commit; Full access also supports PR numbers, review decision, mergeability and failed CI logs. For a private repository at a restricted permission level, the host can set `FATE_UI_PR_ORIGINS` to a JSON object mapping absolute checkout paths to GitHub `OWNER/REPO` slugs, then restart Fate UI. The local `origin` tracking ref must match the current commit.

Full-access root sessions also get `git_push` and `pr_create`. `git_push` pushes the current branch to `origin` and sets its upstream. `pr_create` verifies the target, pushes the captured commit to the verified origin destination, then opens the PR through the GitHub CLI. For fork PRs, provide the authorized `baseRepo` and `headRepo`. The GitHub CLI must be installed and signed in; Fate never stores GitHub credentials.

## Context inspector

Before every provider request a Pi inline extension estimates what fills the context window: system prompt, active tool schemas, user and assistant messages, tool results, and the three largest tool results. It appears as the `context` widget in the extension status rail beside the composer. Token counts are UTF-8 byte estimates, not provider tokenization; the first line also shows the SDK's own context usage when it is known.

## Usage and budget

Every assistant turn records provider-reported tokens and cost in `usage/v1/<project-hash>.jsonl` under the Fate data directory, bounded to 20,000 rows and 8 MiB per project. **Settings → Usage** shows today, a 7 to 365 day window, cost per day, and the top models and sessions.

On overflow, Fate trims the oldest usage records to leave room for new turns. A row-based trim keeps 19,688 turns. A size-based trim targets just under 8 MiB. Totals and alerts reflect the retained records.

Set **Settings → AI settings → Daily spend alert per project (USD)** to a nonnegative amount. Each project tracks its own total for the local day. A blank field turns alerts off. Zero warns after the first positive reported charge. The alert appears after a turn takes that project over the threshold. It does not cap spending or cancel runs.

## Codemode and tool search

Root sessions load the Pi SDK's `tool_search` extension. Rarely used tools (agent orchestration, tasks, Monitor, session messages, image generation, branch, push and pull request tools, and `fate_mcp`) stay deferred until the model looks them up. **Settings → AI settings → Codemode** also loads the `codemode` extension into new root sessions, so the model can run several tools from one script. Codemode is off by default.

## Web search and fetch

Root sessions have two network tools at every permission level.

- `web_search` sends an objective and up to five queries to Parallel's free Search MCP at `search.parallel.ai` and returns up to 10 results as title, URL and excerpt, at most 16,000 characters. Searches time out after 45 seconds. Use of the service is subject to Parallel's customer terms and privacy policy. **Settings → AI settings → Web search** turns it off: open sessions stop searching once the setting is saved, and turning it back on applies to new sessions.
- `web_fetch` reads one public http or https URL on port 80 or 443 and returns the page as markdown, or as text for plain text, JSON and XML. It returns 20,000 characters per call; `offset` continues a longer page. It refuses private, loopback, link-local, multicast and cloud-metadata addresses, checks every DNS answer and every redirect target, follows at most 5 redirects, stops after 20 seconds and reads at most 2 MiB. Images, PDFs and other binary types are refused. Fetching never goes through Parallel.

Agent Teams children do not get these tools. Use the embedded browser for pages that need scripts, clicks or sign-in.

## Desktop updates

The installed app checks for updates at launch. In Settings, the refresh icon beside the version checks again. Select **Update check failed** for the reason and the link to releases. Download progress and install actions appear in the footer.

## Hooks and Code Intelligence

Each list saves independently. A dot marks a tab with unsaved edits. You can switch tabs and come back before choosing **Save hooks**, **Save servers** or **Save MCP servers**. Closing Settings with an unfinished list offers **Keep editing** and **Discard**.

**Hooks** (Settings → Hooks) run your own shell commands on the agent tool lifecycle: before a tool call, after a tool result, when the agent stops, and at session start. They apply to the root agent and every Agent Team member. See [Hooks](hooks.md).

**Code Intelligence** (Settings → Code Intelligence) gives the agent `lsp_diagnostics`, `lsp_definition`, `lsp_references`, and `lsp_symbols`, backed by language servers found on PATH or in the project's `node_modules/.bin`. Every `write`/`edit` result also carries fresh errors and warnings for the touched file. See [Code Intelligence](code-intelligence.md).

## First-class Git and files

Status, history, commits, Monaco diffs, and project-confined file browsing without leaving the app. Worktrees are switchable; the working-tree diff and branch history are both reachable. Isolated session and agent worktrees are plain Git worktrees inside the project at `.fate/worktrees/`; that directory is added to `.git/info/exclude` and hidden from the file tree, so the parent checkout stays clean. The server profile keeps them under its data root instead.

### Word review

In the local desktop app, open a `.docx` in **Work → Files**. **Word review** previews body paragraphs and headings with basic bold, italic, and underline. It does not reproduce page layout or render tables, images, embedded objects, or active links. Word is not launched and the preview does not contact external resources. Preview files are limited to 16 MiB and 512 body paragraphs; oversized or unsupported documents show an explanation.

Use **Add note** beside a paragraph, then **Save note**. **Edit note** lets you revise it; clear the text and save to remove it. Notes live in Fate’s local data folder, not in the document or repository. They reappear when you reopen the same file revision. When the file changes, reload the preview; notes from the earlier revision are not moved to the new text.

### Branches

In a trusted project with an empty desktop chat, the branch picker also works before you connect a model. Use **↑** and **↓** to move between branches. The action depends on the checkout.

- **Switch branch now** changes this checkout. Git refuses a switch that would overwrite an ignored local file.
- **Open in a new worktree** keeps your uncommitted changes here. A branch already in another worktree opens there.
- Type a new branch name to create it from the current branch and switch. This keeps local edits in place.

If two remotes offer the same branch, filter by the full name, such as **fork/topic**. Selecting the remote checks out **topic** and tracks that remote. **Create local** starts a separate branch from your current checkout. If a reviewed branch or linked checkout changes before it opens, refresh the picker and select it again.

If opening a new worktree fails, Fate UI checks for new commits, a branch switch and edits, including ignored files. When it finds a change it leaves the worktree in place for review.

After the first message the picker becomes read-only. The agent can list, switch, create and rename branches through the `git_branch` tool. Listing works at every permission level. Mutations need **Edit files** or **Full access**. The app refreshes status, changes and history after a tool call.

Deleting a local branch requires confirmation. The branch checked out in the primary worktree has no delete action. Before removing a linked worktree, Fate UI checks for running sessions, local changes and changes to the branch since selection. A confirmed deletion also removes the linked worktree, including ignored files. Unmerged commits can be lost.

## Long conversations

A long session opens on its most recent window of history. Scroll up to load earlier messages in pages. Images outside the recent budget stay as placeholders and load when you open them. Attached and received images are grouped into two-per-row tiles that open the full-size viewer. Sessions of any project can be deleted from the sidebar.

## Computer use

![Fate UI with the computer use overlay: a frame around the screen, a pill with a Stop button and the agent cursor](../screenshots/computer-use-overlay.png)

The `computer` tool lets the agent take screenshots and use the mouse and keyboard: click, drag, scroll, type, key chords, zoom into a region and choose a display. Every action except `list_displays` and `cursor_position` returns a fresh screenshot.

- Computer use starts off. In an idle, trusted local chat with Full access, turn it on in the composer's permission menu or **Settings → Workspace**. It applies to that root session only. Changing chats or permissions requires a fresh opt-in.
- Fate UI must run with standard user privileges. Computer use never relaunches the app, requests administrator rights or changes Windows' secure desktop. Privileged operations are unavailable. Handle OS prompts yourself.
- The overlay appears while the agent acts. Its Stop button or **Alt+Shift+Esc** (**⌥⇧Esc** on macOS) stops the session and turns computer use off. If the shortcut is taken, free it before enabling computer use. Closing the last window also turns it off.
- macOS needs Accessibility and Screen Recording permission. Linux needs an X11 or XWayland display. Capture refuses a source that cannot be matched to the requested display.
- Everything on screen is untrusted input. The agent is told not to enter secrets or take irreversible actions without asking, but that is guidance, not a sandbox.

**Upgrading on Windows:** Older releases kept the previous secure desktop policy only in memory. An interrupted exit could leave that policy changed. Fate UI ignores old elevation preferences and cannot reconstruct the previous policy. Ask your administrator to check it against a known backup or managed policy and restore only the verified prior setting. Do not guess its value.

The [Live Control development preview](live-control-preview.md) is separate. It is disabled in packaged builds and limited to an offline, app-owned sample list in an isolated profile.

## PDFs

Root sessions and Agent Team members work with PDFs through three tools:

- `pdf_read`, at every permission level, returns the page count, document metadata, the AcroForm fields (name, type, current value, options, tooltip label, required and read-only flags) and the text of the selected pages, for example `pages: "1-3,7"`. One call returns up to 50,000 characters or 100 pages and names the pages to request next. Files can be up to 25 MiB. `read` refuses PDFs and points to `pdf_read`.
- `pdf_fill`, at Edit files and Full access, sets text, checkbox, radio, dropdown and list fields and saves a new PDF, by default `<name>-filled.pdf` next to the source. It overwrites the source only when the call sets `replaceSource`. It writes nothing when any field name or value is invalid, can flatten the form, and removes an XFA layer so viewers show the filled values.
- `pdf_create`, at Edit files and Full access, renders simple Markdown (headings, paragraphs, lists, quotes, code blocks, rules) to a new A4 or Letter PDF.

Both write tools use the same confined write path as `write`, so every saved PDF appears in Activity as a ledger row and can be rewound.

Limits: text comes from the PDF's text layer, so scanned pages return no text and there is no OCR. PDFs that rely on external CJK character maps can return incomplete text. Encrypted PDFs that open without a password can be read but not filled; password-protected PDFs cannot be read. Signature and button fields are listed but cannot be set. The built-in PDF fonts cover Windows-1252 only: other characters in `pdf_fill` values are saved and drawn by the PDF viewer, and such forms cannot be flattened; `pdf_create` prints them as `?`.

## Agent shell output

The agent’s shell tool keeps at most **16 MiB per command** in its automatic temporary log. Larger output keeps the beginning, an omitted-byte count and the latest output. The result labels the file as partial. The command keeps running under the usual timeout and exit rules.

For a complete large log, redirect output explicitly to a file you control. The limit applies only to the automatic log. Commands can still write their own files, and separate commands can leave separate temporary logs.

On Windows, use `>/dev/null` or `2>/dev/null` in the agent’s Bash tool. Git Bash can create a literal file named `NUL` when given a `cmd.exe` redirect such as `>NUL`. Fate rejects common direct redirects to `NUL` and direct agent file writes to that name. It does not rewrite commands or delete existing files. Scripts, nested shells, terminal commands and third-party MCP servers can still write files independently.

## Manual terminal and embedded browser

A manual terminal and an embedded browser sit alongside agent activity. The manual terminal is labeled and kept visibly **separate from Pi-generated tool activity**.

## Session references and direct session messages

Type `~` to attach recent chat context without leaving your current conversation. Sending an agent message to a saved session requires separate authorization. See [Sessions and processes](sessions-and-processes.md).

## Native media (optional)

- **Voice transcription** — Settings → Voice lists devices without starting the microphone. If device names are hidden, **Allow microphone access** requests permission and releases the temporary audio stream. Audio is decoded locally and the result stays in the draft. Send and queue actions are unavailable from microphone preparation until the transcript is ready; stopping dictation never sends a message. Push-to-talk is bound to one window until release. A recording stops after three minutes.
- **Ambient audio** — disabled by default; resolved through a bundled, pinned `yt-dlp` runtime and streamed without saving media into the project.
- **Generated images** — detected automatically from the active chat provider at generation time. Fate UI supports authenticated OpenAI, Google, OpenRouter, and ChatGPT OAuth routes, plus compatible custom Pi providers (using their configured base URL and credential), and falls back to another configured image-capable provider when the active one cannot generate images. Custom endpoints require HTTPS except on loopback addresses. Generated raster output is validated, rendered inline, and stored under `~/.pi/agent/generated-images/<session-id>/`.

See [FONT_LICENSES.md](../FONT_LICENSES.md) for bundled font redistribution notices.
