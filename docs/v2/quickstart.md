# V2 candidate setup

Choose a host below. Check the [supported features](current-status.md#capability-matrix) and [security limits](security-and-limits.md) for your setup.

**Upgrading a native Durable profile?** Close every app and host using it, then back up the profile before launching the new build. [Pi 1.10 upgrades SQLite to schema 3](../sdk-compatibility.md#upgrading-from-pi-15-to-110). Older builds cannot open it.

## Choose the execution host

- **Local desktop:** the installed desktop app owns Pi and your project on this computer. Normal local use does not require the Node companion.
- **Local web:** a separate Node companion owns the project and serves a loopback login page. Closing the browser does not stop the host.
- **Remote desktop:** use an SSH tunnel to a separately provisioned TLS companion, with its certificate fingerprint verified and pinned before sending the client credential.

Use the local desktop for the built-in browser, native file reveal, voice or ordinary Git writes. The web client can open a terminal when the [host explicitly enables it](#local-web-login).

## Local desktop

Follow the [desktop installation guide](../../README.md#get-started-in-60-seconds) for a published build or the [development instructions](../development.md) to run from source.

```sh
fate /absolute/path/to/project
```

Review project trust before Pi initializes. New ordinary trusted local sessions use the configured default permission, initially **Full access**, within host and parent limits. Existing sessions without a saved grant fall back to **Read only**. Full access permits unsandboxed file and shell operations. Valid saved grants restore only within the host limit; unreadable or corrupt permission storage blocks execution.

Later ordinary `fate` launches forward to the running app. **File → New Window** opens a synced view. `--new-instance` requests a separate Chromium slot, but another live core owning the same canonical Fate data root prevents startup. Do not use it as a guaranteed independent shared-data runtime or bypass the lock. See [sessions and processes](../sessions-and-processes.md).

Fresh desktop profiles use `native-durable`. Existing profiles retain their storage. Selecting `native-durable` does not convert existing data. See [storage and migration](current-status.md#storage-and-pi-durable).

## Node companion prerequisites

The independent companion requires **Node 22.19 or later**; its target runtime must also support the selected native SQLite/Durable dependencies. Development uses **pnpm 12.14.0** and the frozen lockfile. Node and Electron native-module builds are separate.

The server package builder currently enables **Linux x64 only**. Use an explicitly supplied, reviewed package for the chosen commit; verify its manifest, checksums, internal-link inventory, notices and target-native results. No accepted current V2 download is established by this guide. Follow the [package guide](../../build/server-package/README.md); a server-only `--without-web` archive cannot serve the web UI. Do not reuse a desktop installation or Electron-rebuilt PTY as a Node package.

After the companion is installed with its command on PATH, use `fate-server` directly. For an extracted package, invoke its CLI entry with Node instead. For example:

```sh
node "/absolute/path/Fate server/dist/cli/main.js" help
```

Replace `help` with the same subcommand and arguments shown after `fate-server` below. For command-specific usage, run `fate-server web --help` or substitute another command for `web`. Both `--help` and `-h` work. On the desktop, `fate --help` and `fate connect --help` work without the companion installed.

The desktop launcher delegates `init`, `serve`, `web`/`--web`, `provider`, `auth-code`, `access-key`, `tls` and `doctor` to the installed companion. It does not download one or use Electron as a hidden Node server. Use direct `fate-server` commands for migration and workflow review; do not assume every Node command is a desktop-launcher alias.

## Local web login

Choose a disposable workspace for first validation. Review it before granting trust. Use a fresh named profile and an unused loopback port:

```sh
fate-server web --profile local-web --workspace "/absolute/path/project" --trust-workspace --port 47119
```

`web` initializes only a missing profile and refuses to replace a corrupt profile. To reuse a profile, specify its registered workspace and omit `--port` to use its saved port. For a different workspace or port, choose a new profile name. CLI-created profiles default to a **read-only host maximum**, terminal disabled and browser integration disabled. This is stricter than the general server-composition default of Edit files. Browser control cannot raise the host maximum.

To choose a different host maximum or native storage for a **new** profile, initialize it explicitly first:

```sh
fate-server init --profile native-web --workspace "/absolute/path/project" --trust-workspace --port 47119 --state-persistence native-durable --max-permission edit
fate-server web --profile native-web --workspace "/absolute/path/project" --trust-workspace
```

`--state-persistence` and `--max-permission` are init-only. Init refuses to overwrite an existing profile. Native selection does not migrate saved legacy data; use the [migration procedure](migration-cli.md) for that. The unspecified storage default remains legacy JSON. An explicit legacy selector deliberately refuses startup over retained native state; use the unspecified default if you plan to migrate later.

Manual terminal support is also off by default and requires a companion package built with `--with-terminal`; profile flags do not install native dependencies. Enabling it for a new profile requires **all three** init flags: `--max-permission edit --manual-terminal --accept-unsandboxed-shell` (or an explicit `full-access` host maximum). This grants an unsandboxed execution-host shell; agent Edit permission does not limit shell commands. Only a supported client with current workspace control and effective Edit or Full access can use it. Disconnect closes that client's terminal; input is never replayed. The browser client path and real PTY acceptance are tracked in [candidate status](current-status.md).

Keep the host terminal open. The command opens or prints a login-page URL such as `http://127.0.0.1:47119/`, with no secret in it. In a second host-local terminal:

```sh
fate-server doctor --profile local-web
fate-server auth-code --profile local-web
```

`doctor` observes the host without repairing ownership or starting a runtime. Exit status 0 means the diagnostic ran, even for a missing profile. Scripts can check stdout JSON for `profileConfiguration` equal to `valid` and `ownerResponse` equal to `authenticated-owner-response` to confirm that the configured host responded. Provider readiness is separate.

`auth-code` requires the running host and an interactive private terminal, or a new file in an existing private directory:

```sh
fate-server auth-code --profile local-web --out-file "/private/access/browser-code.txt"
```

Enter the one-use code in the login form before its five-minute expiry. Do not put it in a URL, command-line argument, screenshot or shared log. The code is exchanged in a POST body. The browser uses a scoped HttpOnly session cookie and an in-memory CSRF token; provider and owner secrets remain on the host.

Choose a registered workspace. New clients start as observers. Use **Claim control** before sending a prompt. Another controller can change the shared selection. Check the host, workspace, session and permission before acting.

Control expires after 15 seconds unless renewed. In **Edit goal**, choose **Claim control** to continue editing after expiry. Check your draft and press **Save** to submit it. If another controller has changed the goal, **Use host goal** replaces your draft with their version.

In desktop chat, choose **Persistence** on the effort slider for an objective that can take multiple turns. Track active time in **Run → Activity**.

In **Run → Agents / Tasks**, observers see the shared list. Controllers can add ordinary tasks or use the pencil to edit a task and **Save**. **Clear tasks** asks for confirmation. Manage criteria from **Run → Goal**. Starting a [goal](../goalmax.md) can launch automatic work and incur provider charges. Session permissions still govern what the agent can do.

**Review controls** shows the session ID and any available permission reductions. Confirm a reduction only after checking the session and both levels. Remote clients cannot raise access on an existing session. A host operator can choose Edit for fresh sessions with `fate-server serve --profile NAME --default-session-permission edit` on a profile whose maximum allows Edit. Existing grants are preserved. If a response goes missing, review the original request before doing anything else. See [limits](security-and-limits.md#control-permission-and-shared-selection).

To read text outside the current snapshot, open workspace controls and use **Saved history → Read from start**. **Next history page** replaces the previous page; it does not add archived items to the live conversation. Media and clipped items are labeled. If the saved file or selection changes, refresh and start again.

## Headless host and provider setup

For a server without the web UI, initialize once and run in the foreground:

```sh
fate-server init --profile remote --workspace "/absolute/path/project" --trust-workspace --port 47119
fate-server serve --profile remote
```

Initialization saves a private read-only profile without starting an agent. `serve` uses the existing profile. In a separate private terminal on that same execution host:

```sh
fate-server provider login --profile remote
fate-server provider status --profile remote
```

Use the supported interactive Pi login lifecycle. Provider status reports configured SDK state, not a paid validation call. Unsupported OAuth flows require Pi-supported host setup; do not invent a callback exchange. The running host is the sole profile writer. Never copy the desktop provider store or server owner credential to a client.

Ctrl+C requests controlled host shutdown. Wait for real settlement before restarting or changing versions. For independent service ownership, review the [Linux user-service guide](remote-host-service.md). Installing/enabling a service and choosing logout/linger policy are explicit operator steps. The host cannot continue executing while asleep or powered off.

For a host shared through private Tailscale Serve, see [Pair a desktop with a private HTTPS host](private-https-desktop.md).

## Desktop through SSH

Provision a separate TLS port while the host is stopped, then start it:

```sh
fate-server tls provision --profile remote --port 47120
fate-server serve --profile remote
```

The provision command and ready output report `tlsPort` and `tlsFingerprint` (64 lowercase SHA-256 hex characters). The TLS port must differ from the HTTP port. The certificate and private key stay in the private host profile. No client certificate is required. Verify the TLS fingerprint and server ID through a trusted channel independent of the connection being set up. Never use the HTTP port or bypass the pin with a manually forwarded direct profile.

1. Have the operator preinstall and start the reviewed Node package on a reachable Linux x64 host. Record the server ID, registered workspace ID/generation, TLS fingerprint and TLS port from the host's ready output. A listening port alone is not readiness.
2. Configure an exact system OpenSSH host alias on the desktop. Fate reads `~/.ssh/config` and accepts exact single-name `Host` entries, not wildcards, global options, `Include` or `Match`. The selected entry must have `HostName`; its only other supported options are `User`, `Port`, `IdentityFile`, `UserKnownHostsFile` and `IdentitiesOnly`, each at most once. Use absolute or `~/` paths for the two file options. Review and adapt the config without weakening other SSH connections. Independently verify the host-key fingerprint through a trusted channel, then establish the known-host entry using your SSH tools. Unknown or changed keys block Fate connections. Do not disable strict checking, discard known-host records, or enable agent forwarding to make a test pass. Fate's tunnel uses noninteractive key/agent authentication, not a password prompt.
3. On the running execution host, issue a workspace-scoped **Fate client credential** into a new private file:

   ```sh
   fate-server access-key create --profile remote --workspace "/absolute/path/project" --out-file "/private/access/desktop-client.json"
   ```

   Arrange an explicitly approved secure transfer of this client file to a private desktop location. The command does not transfer it. This is neither the SSH private key nor the server owner/provider credential.
4. In the desktop app, open **Settings → Hosts** and select **Add SSH host**. Enter the SSH alias, remote TLS port, verified server ID, TLS fingerprint, workspace ID/generation and label. Use the native picker for the private client file, then explicitly confirm both the server ID and fingerprint. Saving a profile does not deploy, connect or start agent work.
5. Select the saved host in **Settings → Hosts**, or open the terminal icon beside its name to copy the exact `fate connect PROFILE` command. Copying leaves the active host unchanged. The command uses the saved profile ID. The server ID is listed separately. Matching labels include part of the profile ID to distinguish them. The main process owns the tunnel and credential read. It verifies identity, protocol, workspace and readiness before permitting work. Failure does not start a local agent as a fallback.

Existing SSH profiles without a fingerprint remain saved but cannot connect. After independently verifying the fingerprint, select another host in the desktop app, then use **Settings → Hosts → Replace** on the old profile. Re-enter the SSH alias, TLS port, workspace ID/generation and credential file, verify the server ID and fingerprint, and confirm the replacement. To rotate the certificate, stop the host, run `fate-server tls rotate --profile remote`, independently verify the new fingerprint, restart the host, and replace the old desktop profile the same way. Replacement creates a new profile identifier, so update any `fate connect PROFILE` shortcuts. Old pins fail closed.

Disconnect closes only the owned tunnel. Independently hosted work may remain active and incur provider charges. [Troubleshooting](troubleshooting.md) covers host verification, stale state and uncertain outcomes. Real SSH, native picker, service and active-loss acceptance remain pending for the final candidate.
