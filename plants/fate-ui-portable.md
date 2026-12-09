# Fate UI Portable — implementation plan

**State:** Plan only. Implementation and acceptance checks are pending. Baseline: Fate UI `v2.5.4`, commit `3cb3313`. This plan does not change the published 2.5.4 assets.

## Outcome

Ship one Windows x64 file, `Fate-UI-<version>-Windows-x64-Portable.exe`. Double-click it to open the familiar Fate UI, with bundled Pi SDK, Pi AI, Pi Durable, Chord, and the native components used by the desktop app. No setup, updater, auto-start, service registration, or separate SDK installation. Keep the same desktop UI and execution engine; trim installation and persistence, not the normal chat, project, model, tools, or workflow experience.

On first launch of each portable run, show one short choice:

- **Start fresh** — default. Keep credentials, chats, settings, and customizations for this run only.
- **Load credentials and MCP from a folder** — use the existing folder picker. Read recognized files from that one folder, load the usable credentials and MCP entries independently into the current run, and continue directly into Fate. The folder is a read-only input, not a save location or a new profile manager. Credentials only, MCP only, both, neither, and picker cancellation all work without a blocking notice. Missing or unsupported entries do not stop launch; sign in with `/login` or use the existing MCP settings when needed.

Keep `/login` and supported browser OAuth, not just API keys. Reuse the provider's existing supported sign-in flow, but keep tokens and refresh state session-only. No new vault, identity screen, host-ID workflow, or automatic import from an installed profile. Browser OAuth is provider-specific; a host browser can keep its own cookies. Portable does not promise to erase browser or Windows records, undo explicit project edits, or enable unsupported subscription sign-in.

## Execution contract

One AI agent owns all implementation, integration, and verification in one continuous session. Start at Phase 1 and keep going through Phase 5, including diagnosing failures, fixing them, rebuilding, and rerunning the affected checks. Do not stop at a plan, prototype, or mid-phase status report. Do not split implementation across agents or require routine approval between phases. Keep this file as the sole progress record; mark a checkbox done only after its gate has evidence. If genuinely blocked by a missing Windows test environment, required human sign-in, or a hard constraint, finish independent work first and record what was tried, what remains, and the exact next action. Use disposable fixtures, not a user's installed Fate profile or personal credentials. Do not publish, tag, or change existing release assets without separate authorization.

## Current anatomy and planned changes

- **Package and startup:** [`package.json`](../package.json) currently targets NSIS Setup on Windows; Electron Builder's pinned portable launcher can start a bundled application. [`src/main/index.ts`](../src/main/index.ts) and [`instanceProfile.ts`](../src/main/instanceProfile.ts) compose the desktop profile and updater. Add a separate Portable target and early startup mode; leave the installed target, updater, and instance behavior unchanged.
- **Runtime state:** [`FatePaths.ts`](../src/core/FatePaths.ts) currently resolves ordinary Fate and Pi roots. [`FateDurableStore.ts`](../src/core/durable/FateDurableStore.ts) uses owned Durable storage. Portable needs one run-local state path through the existing composition points, not a second application. The Pi SDK already has in-memory session and settings entry points in this checkout; whether the complete Durable path can run without a file is a Phase 1 proof, not an assumption.
- **Onboarding, providers, and MCP:** [`FateProviderStorage.ts`](../src/main/pi/FateProviderStorage.ts) currently resolves `auth.json` and `models.json` and can import the installed Pi files. [`PiRuntimeService.ts`](../src/main/pi/PiRuntimeService.ts) owns the login flow; [`ProviderLoginDeviceId.ts`](../src/main/pi/ProviderLoginDeviceId.ts) currently flushes SDK settings. [`McpConfigService.ts`](../src/main/pi/McpConfigService.ts) reads Fate's `mcp-servers.json`; [existing MCP import docs](../docs/mcp.md) describe compatible Pi `mcp.json` input. Reuse the existing formats, parsers, and interfaces without reusing their installed-profile persistence defaults.
- **Projects:** [`ProjectTrustService.ts`](../src/core/projects/ProjectTrustService.ts) and [`DesktopProjectAdapter.ts`](../src/main/projects/DesktopProjectAdapter.ts) implement current admissions. In Portable, opening a project through a user action admits that exact workspace for this run without a separate trust dialog or writing a trusted-project entry. Keep installed trust unchanged. Do not use the removed dialog as a reason to grant access to unrelated paths, change tool permission levels, or auto-run project extensions or commands.

**Deliverables:** the Portable startup path, one onboarding screen, a local Windows x64 EXE and checksum, and brief usage documentation. The build, any disposable fixtures, and evidence logs should not add another plan file. The critical path is packaged runtime proof → run-local state and login → onboarding and project parity → full tests and packaged Windows smoke → handoff.

## Phase 1 — Prove the actual portable runtime

**State:** Pending. **Input:** clean baseline, frozen dependencies, native Windows x64 fixture environment.

- [ ] **P1.1** Read the installed pinned Pi SDK, auth, sessions, MCP, and Durable documentation and relevant examples in full before editing the integration. Trace startup order, model credential storage and refresh, SDK settings identity writes, Electron profile/instance lock, native Durable storage, and existing project admission. Verify shipped dependency names against the manifest and lockfile.
- [ ] **P1.2** Build the smallest throwaway Portable EXE using the pinned Electron Builder toolchain. Prove it launches as a standard user without an installed Fate UI or a separately installed Pi SDK, can unpack its native payload, and can open a disposable project and run a first turn with an offline provider fixture.
- [ ] **P1.3** Prove the real Pi Durable runtime can complete a flow in the same process lifetime with run-local storage. Prefer supported memory storage. If some internals require a filesystem, distinguish extracted program files and disposable scratch from app profile data: no secrets or user customizations in scratch and no installed-profile fallback. If an essential flow cannot meet that contract, record its exact limitation before choosing an architecture; do not mock away the feature or quietly persist state.

**Exit gate:** A disposable packaged executable is proven to start, load the real bundled runtime, and complete one turn and one Durable flow. Record the chosen storage path and evidence.

## Phase 2 — Isolate a portable run without a second app

**State:** Pending. **Depends on:** Phase 1.

- [ ] **P2.1** Select Portable mode before any storage, settings migration, Chromium profile, instance coordination, or updater construction. Use a distinct run-local identity so Portable never hands off to or writes into an installed instance. Disable installed-only updates and OS registration; retain normal on-demand desktop capabilities where applicable.
- [ ] **P2.2** Wire session-only chats, settings, customizations, provider credentials, MCP choices, tasks, and Durable workflow state through existing runtime interfaces. Retain normal in-run behavior, including changing models/settings and running workflows. Quitting or relaunching starts clean; no recovery or startup replay from an earlier portable run. Manage only scratch created by this run and clean it on normal exit; do not delete host files, project files, or anything in the selected input folder.
- [ ] **P2.3** Keep the existing `/login` surface and provider-approved OAuth paths. Route their credential operations to the same run-local store as API keys. Verify refresh and switching providers, not just the login UI. Use existing SDK identity handling only where compatible with session-only operation; do not repurpose the installed device identity, add a host-ID feature, or bypass a provider requirement. Show only supported methods; identify a provider-specific blocker rather than silently writing to the host. See [OpenAI's supported plan sign-in flow](https://developers.openai.com/siwc/token-sharing-open-source) and [Anthropic's authentication rules](https://code.claude.com/docs/en/legal-and-compliance) when deciding provider support.

**Exit gate:** An existing installed profile seeded with inert values is unchanged before and after the Portable run, no secret or user state is persisted by Portable, and ordinary in-run changes plus an authorized provider sign-in still work.

## Phase 3 — Keep onboarding and projects simple

**State:** Pending. **Depends on:** Phase 2.

- [ ] **P3.1** Add the one-step first-run choice using existing UI components. For the selected folder, read `auth.json`, supported companion `models.json`, and Fate `mcp-servers.json` or compatible Pi `mcp.json` using the existing formats. Treat provider and MCP inputs independently. Skip missing, invalid, or unsupported input without an onboarding error dialog. Do not recurse into projects, start a parallel MCP bridge, point the app's writable stores at the folder, or search for credentials elsewhere. Preserve existing connector enable and tool rules; loading a config is not auto-executing every connector.
- [ ] **P3.2** Exercise an OAuth credential loaded from a folder through its real refresh behavior. Do not overwrite imports or silently invalidate a shared source credential; when renewal cannot be used without doing so, use fresh `/login` for that provider in Portable. A broken or expired entry must not prevent usable credentials or MCP entries from loading.
- [ ] **P3.3** Let a deliberate project chooser or equivalent explicit open reach the normal workspace without the extra Portable trust step. Keep the ordinary installed prompt and preferences. Don't let startup, imported data, or model output mark a project trusted. Verify project switching, permissions, and intended file edits using disposable repositories.

**Exit gate:** Both onboarding choices reach the same usable desktop. The default, cancelled selection, empty folder, credentials only, MCP only, both, and one unusable input with one usable input behave as specified. An explicitly opened portable project is usable without a trust dialog; the installed flow is unchanged.

## Phase 4 — Run full tests and prove the final EXE

**State:** Pending. **Depends on:** Phase 3. **Resources:** isolated Windows profile or VM, pinned dependencies, existing test harness, synthetic credentials and local fixture connector.

- [ ] **P4.1** Run `pnpm install --frozen-lockfile`, `pnpm verify`, and `pnpm verify:v2 --scope full` on the final candidate. Use the existing full default, desktop E2E, V2, contract, network, and browser coverage. Fix relevant failures and rerun after final edits. Update broken existing expectations only; use disposable runtime probes for the new paths rather than adding tracked tests. Document any optional suite outside the scoped runner, and never count a missing required gate as a pass.
- [ ] **P4.2** Build the actual Portable EXE with publishing disabled. Run the existing native dependency verifier on its payload. In a clean Windows x64 fixture, launch by double-click or equivalent native invocation, without admin or a previous install. Verify startup, project open, model turn, an actual MCP call, and a Pi Durable workflow. Exercise supported browser OAuth with user participation only if necessary; distinguish an offline mocked callback from a real provider sign-in.
- [ ] **P4.3** Validate state by comparing host Fate, Pi, and Electron-profile trees before and after; use inert canaries, not real secrets. Exercise normal exit, a forced exit, reopening, an unavailable selected folder, and coexistence with the installed build in a disposable environment. Verify no installed-state consumption or modification, no remembered run data, no updater checks, no setup/auto-start registration, input files unchanged, and no credentials in app-managed persistence. Confirm Windows may leave execution or crash metadata; do not claim forensic erasure.
- [ ] **P4.4** Build and smoke the ordinary NSIS target separately, including the usual updater settings and project trust behavior. Recheck that portable packaging does not replace existing release assets or break naming, checksums, or supported updater URLs. Record only the native platforms actually verified.

**Exit gate:** Required full suites and real Portable/installed Windows smoke pass on the final source and artifacts. Record commands, pass/fail/skip counts, fixture or real provider status, and reproducible evidence paths. A missing required check blocks the final verified verdict.

## Phase 5 — Hand off the verified build

**State:** Pending. **Depends on:** Phase 4.

- [ ] **P5.1** Retain the final Portable EXE and its SHA-256, with the exact source SHA or tree, artifact location, and results recorded below. Add short usage instructions to existing user-facing docs: run the EXE, optionally choose an input folder, use `/login`, expect a clean run next time, and replace the EXE manually to upgrade.
- [ ] **P5.2** Review the final diff for installed-path regressions, fail-open storage defaults, and unnecessary prompts or duplicate paths. If Portable fails a required gate, leave the regular installer alone and retain the candidate with the exact blocker. The rollback is to withhold the separate Portable target/asset, not to change or remove the installed release.

**Exit gate:** One downloadable local candidate, matching checksum, plain run instructions, and completed acceptance evidence. No publication is implied.

## First work and evidence

Start by tracing the current installed-profile writes and the already pinned SDK/Durable entry points. Build the disposable Portable launch from Phase 1 before designing the onboarding screen. Then continue the same session through every phase.

When executing, record the candidate SHA or tree, each phase gate's result, the artifact/checksum path, and any blocker in this section. No implementation checks have been run for this plan.

## Execution record (started 2026-08-04, branch `project-portable`, worktree `C:\kanban\piagent-fategui\.fate\worktrees\agent-bcede5bc1775f192819d5da6-6kuG2M`)

- Baseline actual: `6928fa3` ("Sync the SDK patch lock and reload check") on `main`; branch `project-portable` created fresh from it (verified `git branch --show-current` = `project-portable`). Plan baseline `v2.5.4 @3cb3313` superseded by actual package version `2.6.0`.
- User override recorded: **no intermediate test-suite runs during implementation**; tests run only at phase-completion gates. Phase 4 full suites (`pnpm verify`, `pnpm verify:v2 --scope full`) still run on the final candidate. Phase-deliverable runtime proofs (P1 packaged launch/Durable flow) count as that phase's gate verification.
- **P1.1 done (evidence: three read-only traces this session).** Startup order traced in `src/main/index.ts`/`instanceProfile.ts`/`FatePaths.ts`: first storage touch is `acquireInstanceProfile` (`index.ts:103` → `instanceProfile.ts:64-73`); service ctors snapshot `FATE_GUI_DATA_DIR` env from `index.ts:~126` on; `createFateCore` runs `OwnerLock`, `prepareFateProviderStorage` (first-run copies Pi `auth.json`/`models.json` from `piAgentDir`), settings migration, native-durable SQLite under `<dataRoot>/durable/v1/state.sqlite`. Pinned SDK 1.5.0 (`@earendil-works/pi-coding-agent|pi-ai|pi-durable|chord`): `ModelRuntime.create` accepts injected credentials + `modelsPath:null`/`modelsJson` (auto in-memory models store); `SettingsManager.inMemory()` and `SessionManager.inMemory()` exported from package root; pi-durable exports `MemoryStorage` + `createSession(storage)` (in-tree precedent `tests/v2/nativeWorkflowScheduler.test.ts`); login/OAuth-refresh write only via `credentials.modify`. MCP: Fate `mcp-servers.json` via `McpConfigService`, Pi `mcp.json` conversion in `PiMigrationService.legacyMcp`; loading never auto-starts connectors (connect is per-call in `McpService`).
- **Architecture chosen:** select Portable mode at the very top of `src/main/index.ts`, before `acquireInstanceProfile` and every service ctor. Mint a unique temp run root (`mkdtemp` under `os.tmpdir()/fate-ui-portable-`); set `FATE_GUI_DATA_DIR`, `PI_CODING_AGENT_DIR`, `FATE_LOCK_DIR` under it and `app.setPath('userData', <run>/electron)` before the lock. Env-injection passes `assertDefaultSdkPaths` (desktop profile requires paths equal to live env-resolved defaults). This gives run-local file state through existing interfaces (chosen over full in-memory rewiring of `PiRuntimeService`/`createFateCore`, which would churn the installed path): fresh empty roots each run, deleted on clean exit, unique identity so Portable never hands off to or locks against an installed instance. Detection: `FATE_PORTABLE=1`, or packaged + `PORTABLE_EXECUTABLE_FILE` env (electron-builder portable launcher). Updater auto-check, startup elevation relaunch, and tray are skipped in Portable. Folder import copies validated `auth.json`/`models.json`/`mcp-servers.json` (or converted Pi `mcp.json`) into the run-local roots before `createFateCore`; source folder read-only, each file independent. Project trust: reuse `prepareRegisteredProject` (persist=false) with a one-shot registration for the exact user-picked path — no dialog, no `trusted-projects.json` write. Two hardcoded roots need env seams: `~/.pi/fate-v2-checkouts` (`CheckoutOwnership.ts`) gets a `FATE_CHECKOUTS_DIR` override (default unchanged); legacy agent-teams fallback read gated off in Portable.
- P1.2/P1.3 in progress: portable target config + throwaway EXE build/smoke next.
