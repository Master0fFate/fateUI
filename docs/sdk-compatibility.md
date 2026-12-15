# Pi SDK compatibility

## Current release pin

Fate UI uses matching, exact `1.10.0` pins for `@earendil-works/pi-coding-agent`, `@earendil-works/pi-ai`, `@earendil-works/pi-durable`, and `@earendil-works/chord`.

The upstream source authority is [Pi v1.10.0](https://github.com/earendil-works/pi/releases/tag/v1.10.0), dated **2026-12-11**, at commit [`23b38e60d3506a7fefc2b31db65e680f4d7a8350`](https://github.com/earendil-works/pi/commit/23b38e60d3506a7fefc2b31db65e680f4d7a8350). The exact published npm distributions were inspected and their integrity hashes are retained in `pnpm-lock.yaml`. The lockfile also fixes transitive Pi packages to the matching release. Registry `latest` and unreleased source are not version authorities.

All four native packages declare MIT. Their published tarballs omit separate license files; the complete upstream license from this exact commit is retained in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). The server notice writer retains these full terms and verifies their source-commit link, exact license-content hash, and package pins before generating notices. Separately, the [fixed-viewport adaptation](v2/fixed-viewport-scroll.md) removes `react-remove-scroll-bar@2.3.8` from the current source dependency graph without substituting unsupported license text or a dependency downgrade. Its attribution remains unresolved for older artifacts that include it; strict web notice and package validation remain required for each candidate.

## What Fate uses

- Public `AgentSessionRuntime`, `ModelRuntime`, `SessionManager`, and service-construction APIs for real provider-backed sessions, direct resume, and fork-at-leaf cloning
- Public Pi Durable and Chord entry points for native durable execution and storage integration; test-only provider substitutes are never production adapters
- SDK model discovery, `getSupportedThinkingLevels`, SDK version metadata, and supported authentication flows
- Public queue, steering, follow-up, cancellation, compaction, and transcript reconstruction APIs
- Typed tool definitions and the SDK's transcript-backed system prompt/tool loadout
- Native provider payloads and built-in model catalogs rather than duplicate application-side transport implementations

## Pi 1.0 compatibility boundary

`AgentSession.prompt()` now reports `started`, `queued`, or `handled` through `preflightResult`. Rejected prompts throw without invoking the acknowledgment. Fate validates these exact dispositions instead of coercing strings to booleans. A locally handled extension command is acknowledged without retaining a phantom queue item, consuming staged model/thinking choices, or generating a first-turn title. Errors before admission restore the reservation; errors after acknowledgment still report a run failure without retracting accepted input. Queue-capable requests reserve bounded durable bookkeeping before entering SDK hooks, so idle-to-queued and queued-to-started races follow the actual native disposition. Identity-bound consumption preserves staged settings even when hooks transform the user text. An unknown disposition throws synchronously and leaves a host-lifetime execution/model/permission fence, including when abort rejects or does not settle. Restart is required to clear an SDK compatibility fence.

Pi 1.0 supports OpenAI ChatGPT sign-in as well as API keys. Offline wire tests use an explicitly fake `sk-`-prefixed API key when checking the native 30-minute long-cache payload, because token-authenticated requests intentionally omit fields unsupported by ChatGPT. OpenRouter payload tests select the `openai-completions` API explicitly; OpenRouter also has native Anthropic-API models now.

## Pi 1.4 compatibility boundary

Pi Durable 1.4 adds a `sleeping` task status and migrates native SQLite storage to schema version 2 when it opens it. Fate accepts every schema version from 1 up to the SDK's own `CURRENT_SQLITE_SCHEMA_VERSION`, both when it opens storage and when it inspects workflow history read-only, and still refuses newer versions. A migrated database cannot be opened by Fate builds on Pi 1.3.0 or earlier, so native-Durable profiles cannot be downgraded past this pin. Fate's own documents state `checkpointWhen` explicitly, as 1.4 requires; the small workflow identity and execution fence documents keep the earlier delta behavior. Native workflow diagnostics logged the `ReportInfo` `type` Durable passed with each report at the time; the 1.5 boundary below supersedes this with `kind`.

## Pi 1.5 compatibility boundary

Pi Durable 1.5 tags every `ReportInfo` variant with `kind` instead of `type`, and `HarnessOptions.onReport` now receives a single `Report` (`ReportInfo & { error: unknown }`) rather than a separate error and info object. The error object is forwarded to the host callback, while Fate's existing diagnostic closure logs only the report's `kind` and does not retain the error object in its log line.

The Session API replaces `documentState` with `watchDoc` for live views and `snapshot` for one-shot reads, and replaces `subscribeCommits(listener)` with `observeCommits(observer)`, whose observation detaches with `detach()`. `Storage.commit` now takes an array of write batches plus a `receive` callback and returns a `CommitResult` whose `refused` is a value rather than a thrown rejection; Fate's execution fence reads `refused` and rethrows, preserving the prior fail-closed semantics. `ToolRenderContext` extends `KeybindingHints`, so render contexts supply `keyText` and `keyHint`.

`@earendil-works/pi-ai` 1.5.0 no longer re-exports typebox's `Type`, `Static`, or `TSchema`, and its `StringEnum` returns a `@earendil-works/pi-schema` `Schema` that typebox's static engine cannot read. Fate keeps typebox as its only schema runtime and declares literal-union parameters with `Type.Unsafe<...>` at every former `StringEnum` site; the runtime JSON is identical. `@earendil-works/pi-schema@1.5.0` is now present transitively, pulled in by `@earendil-works/pi-ai` and `@earendil-works/chord`, but it is not a direct dependency, is not among the packaged server roots, and is not used by Fate's own tool schemas. Both carried patches still target the same behaviours against 1.5.0.

## Upgrading from Pi 1.5 to 1.10

Stop the host and back up the profile before its first writable open. Pi Durable upgrades SQLite databases to schema 3. Older builds cannot open an upgraded database. To roll back, restore the backup with the previous build. Indexed document kinds, document keys, task kinds and submission request IDs now use plain strings. Read-only workflow inspection understands schemas 1–3 and keeps the original files unchanged.

Regenerate pending migration plans before applying them. Migration plans, envelopes and workflow review receipts must match the installed `nativeSdkVersion` exactly. A `NativeWorkflowReviewVersionMismatchError` names both versions and the affected records root. With the host stopped, confirm the retained evidence is still on disk, move the stale `review-*.json` receipt aside under that root and repeat the stopped-owner review. Fate never rewrites or deletes an old receipt automatically.

Chord exports context and JSON utilities from `@earendil-works/chord/context` and `@earendil-works/chord/json`. The execution fence checks `CommitResult.kind` so every refused commit stops work even with a falsy reason. The Pi session manager creates its directory on first write. Server sessions use explicit per-project directories under the selected profile, including when a transcript is reopened. Runtime disposal calls `abort()` even for an idle session.

Pi 1.10 creates UUIDv7 session IDs. Fate accepts lowercase UUIDv4 and UUIDv7 for Pi conversations, including restored sessions, control events and command receipts. Workspace, stream, request and principal UUIDs remain v4.

## Carried patches

Fate carries three patches against 1.10.0.

1. `pi-coding-agent` adds `includeHomeAgentSkills` to exclude HOME and ancestor skills before discovery on servers. Desktop discovery keeps upstream defaults. It also guards message admission, separates live steering from after-run delivery, and lets Home read a scoped snapshot of `models.json` with provider defaults from registered extensions. The context estimate now filters the same hidden tool declarations as the outgoing request. This keeps message order and reported usage intact. On upgrades, run the [small-window tests](../tests/e2e/provider-hyp3rc0d3.spec.ts#L144) and compare [history requests](../persistence-update/benchmarks/model-context.md#after-twelve-file-reads) before retiring this patch.
2. `pi-agent-core` removes specific steering messages by identity, preserving the rest of the queue.
3. `pi-ai` omits OpenRouter reasoning when the off mapping is absent or null and preserves explicit off mappings. Upstream still sends `effort: "none"` for an undefined mapping.

The patches change only the public unbundled SDK entry points Fate imports. The separately bundled upstream CLI is not a Fate runtime entry and is not represented as patched. Patch paths and content hashes are retained by the lockfile and server closure projection.

## What stays application-owned

Fate keeps its renderer/main boundary, project trust, isolated provider store, permissions, editable queues, recovered drafts, browser boundaries, worktree ownership, and Persistence evidence gates. Native Pi execution/storage must sit behind these host-owned boundaries; installing a newer SDK must not implicitly enable upstream CLI built-in MCP or codemode extensions.

The independent server closure explicitly lists native Durable/Chord roots. Both host source-build configs keep their subpath imports external to preserve Chord async-context identity, along with Node built-ins such as `node:sqlite`. Source builds do not establish packaged target readiness or authorize service installation.

## Verification and upgrade policy

1. Inspect the tagged upstream source, release notes, exact distributions, and licenses before changing pins
2. Review sessions, prompt admission, queues, cancellation, reasoning, provider payloads, and tool schemas
3. Install with the pinned pnpm version and exact lockfile integrity; verify a frozen install
4. Port only necessary patches and verify both positive and negative behavior
5. Run `pnpm verify:v2 --scope desktop` with Chromium and a display. Include provider, session, agent, resource and model-picker journeys in the release evidence.
6. Keep native packaging and real-provider/target-OS validation separate. Offline tests establish integration contracts, not live-provider quality or release readiness

The full platform release gates remain those in [Development and release](development.md).
