# Subagent permission and capability parity

Outcome: a delegated agent uses the same Read-only, Edit files or Full access policy as its parent, inherits the direct parent's effective level when omitted, and can operate on its own work without borrowing a root session's identity. Stored tasks, handles, and transcripts remain readable.

## Anatomy and decisions

- `PermissionPolicy` owns the access ordering; `PiToolPolicy` owns tool-level access. Team admission intersects the request, direct caller, profile, root preset and live host/Goal ceiling. Checkout write leases remain an execution mechanism, not a role or access level.
- Pi SDK 1.5.0 binds tools and extension lifecycle to a session. Rebuild eligible Fate tools in the child, using its current authority and checkout. Do not copy root tool closures or opt children into Pi CLI built-in MCP. Fate's MCP configuration and approvals remain authoritative; unclassified user-installed extensions execute with OS privileges and are not portable child capabilities.
- `AgentWorkflowCoordinator` binds persisted work to its original Team and owning caller. Children may delegate and manage their own work, not operate other branches with root authority. Native interrupted graphs remain non-replayable. Stored legacy workflow bindings still identify their original root.
- The new live contract replaces role-based inputs and fallback execution. Historical role metadata is data only: preserve saved transcripts, names and handles without rewriting them. A saved graph without a Team binding can be read but cannot be resumed into a different Team.

## Work and gates

| ID | Deliverable | Owner | Depends on | Acceptance | State |
|---|---|---|---|---|---|
| AP1 | Same permission ordering and capability policy; child-scoped bridge and checkout tools | Conductor | Audit Pi SDK/extensions/MCP, host policy, active vs registered tools | Real SDK loadout and MCP round-trip; reject disallowed, revoked and preset-excluded calls | implemented; tested Full access, Read-only and live connector removal |
| AP2 | Child-owned workflow and lifecycle | Workflow | AP1 authority contract | Nested start, results, wait/follow-up and resume; cross-owner and replay rejection | implemented; nested Electron and existing Team lifecycle coverage; no live-provider exercise |
| AP3 | Role-free identity and access display | Roles / presentation | AP1 labels; disjoint files | Existing history remains readable; desktop/web show access without a role badge | implemented; affected renderer and history suites passed |
| AP4 | Verify and hand off isolated branch | Conductor + independent reviewer | AP1–AP3 | Typecheck, affected suites, real build/smoke, review, compare against dirty main without writing there | build and smoke passed; integration requires review of two overlapping files |

Critical path: AP1/2 contracts → join and exercises → independent review and verification. AP3 runs in parallel. First work session: trace MCP list/call, root/preset filtering, child SDK creation and restore, Team dispatch and workflow persistence before composing the new tool loadout.

If a capability requires a direct human-turn receipt, installed executable extension, another workspace identity or a root lifecycle, leave it at its authority source with the rationale in `docs/agent-orchestration.md`. Independently reviewed MCP checkout scope, in-flight permission checks, wait attribution and nested-workflow cancellation. No push, new tests, or code comments.

## Evidence and integration

- Windows: production main/preload/renderer build succeeded; dependency verification emitted a junction warning, with installed lockfile-matched dependencies in use. Typecheck and 23 affected suites passed (701 passed, 2 skipped).
- Production Electron with a synthetic provider: nested spawn → child graph → leaf join with inherited Edit files writing, and large retained workflow results across restart. A removed temporary smoke used a real local stdio MCP peer and checked an inherited Full access call, Read-only denial, and an enabled connector removed before the next dispatch.
- Executed the baseline and candidate catalog functions for 100 requests per section with instrumented loaders. Capabilities-only work went from 300 model/profile/skill loader calls to 0; models-only and skills-only from 300 to 100 each. Full catalogs stayed at 300. These are operation counts, not a 10× end-to-end latency claim.
- Main was dirty and 11 commits ahead of `origin/main` at base `5d6b82f1254235982b06cbe4bbdc6bc22a406b7b`. Read-only `git apply --check` against dirty Main reported conflicts in `AgentWorkflowCoordinator.ts` and `SubagentWorkflow.ts`; `PiRuntimeService.ts` and `docs/agent-orchestration.md` also have changes on both sides but their hunks passed the check. Preserve the existing cancellation/attempt details when merging. Rebuild and rerun checks after real integration.
