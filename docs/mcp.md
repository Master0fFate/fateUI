# MCP in Fate UI

Fate UI includes an opt-in MCP client built on the official Model Context Protocol SDK. It does not install `pi-mcp-adapter`, start a server when opening a project, or read a project's `.mcp.json`. Fate uses its own bridge rather than enabling the Pi CLI's built-in MCP extension.

1. Open **Settings → MCP**.
2. Add a local command (executable plus JSON array of arguments) or an HTTPS endpoint. A local `http://localhost` endpoint is also allowed.
3. Enable the server and save. Select **Test saved server** to start it once and check its tool catalog. This explicit user action works even if the current agent session is Read-only. Reopen the project to load the changed list into new session runtimes.
4. In a **Full access** session, ask the agent to list the server's tools. It uses `fate_mcp` to list, then call a named tool. A Full access child can use the same bridge if its caller and tool allowlists permit it. Read-only and Edit files agents cannot connect, even to list tools.

Config is stored globally in `~/.pi/fateGUI/mcp-servers.json` (or `$FATE_GUI_DATA_DIR/mcp-servers.json`). It is separate from Pi CLI's MCP bridge configuration. No server is enabled by default. If a local server needs Node, Python, or another runtime, install that runtime separately; Fate UI does not download or update third-party server programs. Pin package versions in `npx` arguments where possible.

## Existing Pi Agent MCP setups

Fate UI still loads trusted **global Pi extensions** through the Pi SDK. A global Pi MCP bridge can keep using its own `mcp` tool and its own `~/.pi/agent/mcp.json` or other supported config files; `fate_mcp` is a separate tool name and does not replace it. An isolated test loaded the locally installed `pi-mcp-adapter@2.34.0` beside `fate_mcp` under Pi SDK 0.87.1, without reading personal MCP config or connecting to servers. Other bridge versions and authenticated server flows still need their own checks. Context Mode's Pi extension has its own bridge for `ctx_*` tools. Do not add the same server to both paths unless you want duplicate tool surfaces. When the bridge is configured, **Settings → MCP** lists its servers read-only: name, command file name or URL host, and on/off. Arguments, environment, headers, and full URLs are never sent to the renderer.

A CLI configuration alone does not enable MCP in Fate: the SDK's native MCP extension is opt-in and Fate does not load it. In **Settings → MCP → Switch from Pi Terminal**, Fate can import compatible servers from Pi's global `mcp.json` and shared global MCP files on demand. It never overwrites existing Fate servers or edits Pi files, and it skips advanced settings (OAuth, headers, environment, SSE, and adapter policy) rather than dropping them. When `pi-mcp-adapter` is configured as a global Pi package, Fate leaves its servers with that bridge and does not create duplicates. Project-local Pi extensions remain blocked by Fate UI, even in a trusted project; project MCP configuration therefore requires the global Pi bridge and project trust.

**Important:** Tools supplied by a separate global Pi extension are owned by that extension. Fate UI's `fate_mcp` Full-access gate does not wrap those legacy tools. This preserves extension compatibility, not a Read-only security guarantee for them.

## Trust and limits

A local server process has the current user's OS rights, not Fate UI's project file gate. Remote servers receive tool inputs. Enable only servers you trust. The first-party bridge rechecks Full access and the exact enabled server configuration before connecting, paging the catalog, or dispatching a call. It keeps the approved stdio launch behavior; delegating to a worktree does not change the server's working directory. Revocation blocks subsequent dispatch, not effects already dispatched. Full access is **not a sandbox**. User-installed Pi extensions have their own authority; this gate cannot constrain another extension's MCP implementation.

For a full Pi Terminal switch: install Fate UI, open **Settings → MCP**, review **Switch from Pi Terminal**, and use **Import missing Pi providers and MCP servers** if there are provider entries or basic global MCP servers to move. Restart Fate after importing providers and reopen the project after changing MCP servers. Test each MCP server before removing Pi CLI; Fate does not install the server program or its Node/Python runtime. Pi sessions, user settings, global skills, prompts and extensions use the same `~/.pi/agent` directory after Pi CLI is uninstalled, so keep that directory and any needed Node/Python installation. Package dependencies must remain installed there. Existing advanced servers stay with a compatible global Pi MCP extension; inspect the reported conflicts and unsupported entries before uninstalling anything. Fate does not copy project-local executable extensions, and it cannot guarantee every third-party extension's terminal-only UI works in the desktop SDK. Do not claim a complete migration while these checks fail.\n\nThis initial bridge supports stdio and Streamable HTTP, tool discovery and tool calls. It does **not** implement OAuth, bearer-token management, SSE fallback, MCP prompts/resources, per-tool approvals, or per-project configuration. Servers needing these features require a separately installed, trusted Pi extension until Fate UI adds them. It creates and closes one connection per operation to avoid child processes leaking across project/session switches; some servers may start slowly. Large responses are truncated for model context.

Context Mode's current Pi extension also includes its own MCP bridge. Install it as a trusted global Pi package if you want its extension hooks; adding its server here is not necessary for the extension's own registered `ctx_*` tools. Do not configure both paths without a reason.

## Local Monitor watch connectors

A Monitor watch uses a separate, one-shot connection to a named, enabled **local stdio** server from Settings → MCP. It does not list or call tools, and an ordinary MCP tool server will not work unless it explicitly implements the watch protocol. The connector runs with your OS rights. Fate asks for native confirmation before enabling a new, changed, or previously disabled local command. Imported local commands stay disabled until approved. HTTP MCP servers are not supported for watches.

### Connector example

1. Install the repository dependencies with `pnpm install` and have Node.js installed locally.
2. Add and enable a stdio server named `watch-demo` in **Settings → MCP**. Set the command to your Node.js executable (use its absolute path if needed), and set the arguments to a JSON array with the absolute path to [`examples/mcp-monitor-watch.mjs`](../examples/mcp-monitor-watch.mjs). On Windows, use forward slashes in the argument path or escape backslashes in JSON.
3. In a trusted desktop chat, ask: “Watch event example-job revision demo-1 on MCP connector watch-demo and tell me when it finishes.” The example returns `success` roughly one second after subscribing. It provides no tools.

### Wire protocol (version 1)

- Advertise `"experimental": { "fate.monitorWatch": { "version": 1 } }` in the MCP initialize result's `capabilities`.
- Handle the `fate/watch/subscribe` JSON-RPC request with params `{"eventId":"example-job","revision":"demo-1"}` and acknowledge it with result `{}`. Reject unknown identities rather than subscribing to something else.
- Send a JSON-RPC notification (no `id`) with method `notifications/fate/watch` and params `{"eventId":"example-job","revision":"demo-1","result":"success"}`. The other terminal results are `failure`, `cancelled`, and `other`. Fate also requires the exact event ID and revision; unrelated notifications are ignored.
- Reserve stdout for newline-delimited MCP messages. The client ignores stderr, allows up to 10 seconds to initialize and subscribe, and accepts at most 64 KiB of stdout total. Fate closes the connection after one terminal result, on cancellation, or on failure. Stop connector work when stdin closes. Fate manages the connector process, not its descendants; do not use a launcher that leaves background processes behind.

## Watch CI from chat

In an idle chat in a trusted local desktop project, ask in your own words. For example: “Check what this Actions link points to, then let me know here how the run turns out.” The assistant can do a lookup first. You can also ask to be notified about the current workspace PR without supplying a link. GitHub watches require a signed-in local `gh` CLI with access to the target repository.

The assistant calls `watch_ci` with one of these argument forms:

- `{ "target": "current_pr" }` resolves the open PR for the checked-out branch on GitHub and verifies that its head matches the local commit.
- `{ "target": "github_url", "url": "https://github.com/OWNER/REPO/actions/runs/123" }` pins an Actions run and its commit. GitHub PR URLs, including the PR’s `/checks` URL, pin the PR head at registration instead.
- `{ "target": "mcp_event", "connector": "watch-demo", "eventId": "example-job", "revision": "demo-1" }` uses the exact event identity on a previously enabled local watch connector.

There is no trigger phrase. Only direct requests to report back later count; quoted requests, attachments, tool results and one-time status checks are not instructions to start a watch. The assistant interprets the request, so review the confirmed target. The host permits at most one registration per direct prompt and does not grant wake-ups to queued prompts, saved agents, remote sessions or automated continuations. `watch_ci` cannot rerun CI, merge, publish, or schedule another action for when the watch completes.

**Run → Monitor → Watches** shows the pinned target and lets you stop the watch. Registration confirms the watch was added, not that CI passed or that the connector already accepted its subscription. If registration fails, the assistant can correct the target and retry within the same prompt. For PRs, a confirmed failure can report before other checks finish; success requires a complete, nonempty set of checks.

When a GitHub watch starts from chat with a supported model (OpenAI-compatible Chat Completions or Codex Responses), a desktop confirmation lets you allow one model reply for the exact target. **Status only** is the default and is used automatically for other models. If you allow it and GitHub provides a verified result, Fate uses the original chat’s model selected at registration, sending only the pinned target and outcome with a fixed follow-up request. It does not send chat history or logs. This is a separate, no-tools model request, not a new user message or authorization to take action. Fate saves the observed result with the model’s separately labeled wording in one plain-text Monitor update in the original chat. If the model is unavailable or returns an unusable or mismatched response, Monitor shows that only a status notice was saved. MCP watches from chat continue to use status notices without a model request. If the connector fails or GitHub polling exhausts its retries, the notice says the outcome could not be verified.

If the chat is busy, the reply waits. A temporarily busy session file is retried without querying the source or asking the model again. Once Fate attempts a model reply for a GitHub result, another watch for the same target in the same chat cannot retry it during this app run. Stop cancels pending work. If delivery fails permanently, Monitor shows that the reply was not saved. Switching chats or projects does not retarget or stop a registered watch. Watches last at most one hour and do not resume after quitting.
