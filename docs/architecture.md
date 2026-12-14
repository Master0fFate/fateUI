# Architecture and security

Fate UI is a local-first Electron desktop app that embeds the real Pi SDK. Security comes from a hard main/renderer boundary and explicit project trust.

```mermaid
flowchart LR
  R[React renderer] -->|validated named IPC| P[Preload bridge]
  P --> M[Electron main process]
  M --> PI[Embedded Pi SDK]
  M --> FS[Filesystem and Git]
  M --> PTY[Terminal PTYs]
  M --> CFG[Local settings and logs]
```

## Process boundary

The renderer has no Node.js, Electron, filesystem, credential, shell, or child-process access. Electron runs with context isolation, sandboxing, web security, denied popup and new-window navigation, and main-frame-only IPC; only trusted renderer audio permission requests are accepted. Project paths are canonicalized and containment-checked in the main process.

- The **main process** owns Pi, credentials, projects, files, Git, terminal PTYs, settings, dialogs, and logs.
- The **preload** exposes only narrow, named, Zod-validated methods and events.
- The **renderer** is presentation-only and must never gain Node, Electron, filesystem, credential, shell, or child-process access.

Word review reads only bounded, project-confined `.docx` files in the main process and sends structured text, not document HTML, across IPC. Its paragraph notes are stored in the desktop data folder. Diff notes stay in this desktop profile; neither kind of note becomes an agent instruction. The desktop PR status query uses the authenticated `gh` executable outside the project, is gated to the trusted active checkout, and returns a bounded summary for an exact commit. It does not write to GitHub.

## Trust model

Every project — opened from the terminal or picked by hand — gets the same **Trust / Open without Pi / Cancel** choice. Project-local resources (for example `.pi/agents`, `.pi` themes) never bypass that decision. The manual terminal remains visually distinct from Pi-generated tool execution.

## Permission model

New ordinary trusted local Pi sessions use the default permission selected in **Settings → Workspace → Permissions**, initially **Full access**, within host and parent limits. Existing sessions restore valid host-owned grants within the current host limit; changing the default does not change them. The active level controls Fate's governed tools:

- Every level can read, search and list the active project with `read`, `grep`, `find` and `ls`, and read PDFs with `pdf_read`.
- Every level can also use `web_fetch` and `web_search`. `web_fetch` reads one public http or https URL on port 80 or 443 and refuses private, loopback, link-local and cloud-metadata addresses, including after DNS resolution and redirects. `web_search` sends its objective and queries to Parallel (search.parallel.ai); **Settings → AI settings → Web search** turns it off. Agent Teams children do not get these tools.
- **Read only** removes project and host mutation tools. `generate_image` can still make a billable provider request (autodetected from the active provider) and save its output under `~/.pi/agent/generated-images/`; it never writes into the project.
- **Edit files** adds `write`, `edit`, `pdf_fill` and `pdf_create`, and confines Pi file operations to the active project.
- **Full access** is intentionally unsandboxed. Pi can run shell commands and access host paths with your user account's permissions. Raising a lower session level to Full access in the desktop composer requires confirmation. Full access is also the only level where the optional `computer` tool can see the screen and use the mouse and keyboard, after you turn computer use on.

Permissions belong to the host's project/session record, not to permission claims in conversation text. The selected default is pinned for new ordinary sessions; a missing record for an existing session in a healthy store falls back to Read only. Corrupt or unreadable metadata blocks execution and automatic continuation. Permission writes retain `session-permissions.intent.json` until the grant transaction finishes. A pending, unreadable, or malformed intent blocks fresh stores too; failed storage does not become a Full-access grant.

To recover, stop Fate and inspect both the grant file and intent. Restore a known-good grant state or explicitly review the intended grant before removing the intent, then restart. **Do not delete the intent alone or start an older Fate binary over it:** the grant file can contain an uncommitted higher permission. There is no automatic replay or same-process retry after an incomplete transaction.

Increased effective authority requires a durable save. Reductions fence new higher-authority work and retained governed tool handles, but cannot undo an already running external effect. A failed reduction save may leave an older valid grant on disk; the error must be resolved before relying on the lower level across a restart. The manual terminal and trusted global extension code remain separate host capabilities, not a hostile-code sandbox.

In Agent Teams, descendant permissions can only narrow the caller and host limits. See [Agent orchestration](agent-orchestration.md).

## One agent system

Delegation, Persistence and memory share a runtime.

- **Agent Teams** is the only executor for child Pi sessions. `spawn_agent`, `agent_workflow` nodes, and independent Persistence verifiers all run as Team nodes under the same permission, workspace, and writer-lease rules. Runs saved by the retired standalone subagent engine load as read-only history that can only be renamed.
- **Persistence** extends the root conversation. Choosing the final effort setting starts automatic continuation on the next prompt. The runtime tracks evidence, progress and child outcomes. Clients receive a compact status update. They cannot edit the plan, evidence or run state directly.
- **Memory Learning** attaches reviewed memory at the provider boundary of root turns. A turn that attaches or skips nothing writes nothing.

## Credentials

Fate UI embeds `@earendil-works/pi-coding-agent` in the Electron main process. It does not execute or require the `pi` terminal program.

Fate UI stores provider credentials and model configuration under `~/.pi/fateGUI/`. On its first run, it copies existing `~/.pi/agent/auth.json` and `models.json` when present. Settings → MCP → Switch from Pi Terminal can later import only missing provider entries without replacing Fate's values. New Fate profiles also import Pi's default model and thinking level if Fate has no saved settings. Pi sessions, settings, skills, and user extensions remain shared. Fate UI's built-in MCP server list is instead stored in its own provider-independent data root; third-party Pi MCP extensions can still read their own Pi configuration. Supported environment credentials remain available through the Pi SDK. Raw API keys are never stored or displayed in renderer state.

The provider store is private: Fate UI creates its directory with user-only permissions on supported POSIX systems, writes imported credential files with user-only permissions, and refuses a non-regular provider file. Git ignores the mutable provider files for repository-root development overrides. After the first run, Fate UI never silently falls back to Pi Terminal credential or model files; a later import requires an explicit user action.

## Model catalogs

Local startup and the serving web host check provider metadata in the background. The project runtime reads disk first. Home uses a bounded in-memory snapshot and can see newly discovered IDs without reopening a project. Settings keeps hidden models available for re-enabling. Switching to a remote target cancels local startup work. A profile preflight does not start catalog traffic. Setting `PI_OFFLINE` to any value disables network discovery, following Pi's convention.

- **Pi** checks configured provider feeds with its own version and authentication rules. Its locked catalog store retains the native list and validator. Unchanged catalog bodies skip timestamp-only writes. Startup uses a separate filtered snapshot of credentials and configuration. Shell-backed credentials, custom personalized gateways and OAuth renewal for personalized catalogs wait for a trusted project.
- **OpenAI and Codex** also revalidate Pi's public feed with no cookies, provider credentials or redirects. Only missing chat IDs on the two built-in Responses routes are eligible. Fate creates an entry from a bundled model with matching transport, inputs, tools, compatibility and thinking settings. Only bounded identity, pricing and token limits can vary. For a new Pi 1.x gate, an identical reference model must exist in the SDK and both feeds, with identical limits for the new ID. Unrecognized major versions are ignored. Local overrides still apply. The supplemental entries disappear when Pi catches up. Discovery does not grant account access.
- **models.dev** uses a shared, conditional public GET, a bounded worker and a compressed per-profile index. Managed OpenAI-compatible endpoints get separate checks at their saved destinations. Changes are batched and rechecked against the current profile before writing. A failed account endpoint preserves its previous list. A newly supplied key uses Pi's local credential store. Removing the provider also removes a key saved with it.
- **Refresh events** carry a revision so an open Home picker can reread its local snapshot. Model choices are revalidated when a chat starts. The installed SDK still controls model execution and the separate Persistence setting never goes to a provider as a reasoning value.

See [live feeds, cache measurements and offline restart tests](../persistence-update/benchmarks/model-catalogs.md).

## Recovery and evidence limits

Saved-session selection uses a streaming, read-only preview instead of rejecting a file because it exceeds 128 MiB. The preview bounds individual records, its entry index, recent visible history, and retained child state. Omissions are retained internally without a routine chat notice; an unreadable newer child snapshot cannot leave an older snapshot looking current. The original JSONL is not truncated or rewritten. On the first new prompt, the Pi SDK reopens the original session and restores its full active-branch context. That live load still retains SDK history in memory and can take substantial memory for very large sessions. Destructive branch rewrites have a separate safety limit; increasing preview capacity does not authorize a larger in-memory rewrite.

Historical lifecycle uncertainty does not block new requests or session controls. Recovery preserves uncertain outcomes without verifying or replaying earlier work. Native workflow recovery has separate admission checks. Queued and compaction-held drafts use a bounded local outbox. Unacknowledged delivery reopens for review instead of automatically replaying work. SDK acceptance is not proof that a recipient recorded or acted on a message, and exactly-once external effects require tool-level idempotency.

Agent execution, result delivery, and resource cleanup have separate states. A successful task is not rerun merely because its result could not be delivered. A failed-to-stop writer remains tracked with its lease until actual settlement; cancellation errors are surfaced after all requested stop attempts.

Worktree leases coordinate this application runtime, not other processes, external editors, or manual terminals. Outboxes and session records are local plaintext and may include user drafts or attachments. File flushes and atomic replacements mitigate ordinary crashes but do not guarantee recovery from every filesystem or power-loss failure.

Activity path correlation and local SHA-256 records are useful investigation evidence, not cryptographic authorship or tamper-proof audit trails. Automatic model verification does not replace review of important changes. See [Persistence](persistence.md), [Agent orchestration](agent-orchestration.md), and [Features](features.md).

## Reporting vulnerabilities

Please report vulnerabilities privately according to [SECURITY.md](../SECURITY.md). Do not open a public issue for an unpatched security vulnerability.
