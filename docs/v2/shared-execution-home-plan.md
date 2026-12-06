# Execution home and shared hosts

Base: `d6e7443`. This is an implementation and verification ledger, not a release claim.

## Decision

Normal Electron startup dispatches only an explicit launch request; otherwise the workbench opens a fresh draft. Native workspace trust and native workflows remain in place. The home draft is separate from whichever session the runtime still has selected. Browsing a folder or branch is not permission to submit a prompt.

Use the existing authenticated service as the owner of shared workspaces first. The desktop in shared mode is a client of that service, like a paired browser or second desktop; the service owns the runtime, leases, event stream, and durable history. Do not mount one data root under two cores or copy sessions when a client connects. Keep native desktop mode and the explicit version-matched migration workflow for existing data. Revisit embedding the service in the desktop profile only if the independent desktop/core trust, client authorization, settings, and shutdown policies can be combined without weakening either.

T3 Code [architecture](https://github.com/pingdotgg/t3code/blob/main/docs/internals/05_remote.md) and [remote access](https://github.com/pingdotgg/t3code/blob/main/docs/user/remote-access.md) inform separation of identity, transport and ownership; Fate does not depend on T3 Code. A Tailscale peer is only a network route. The operator explicitly enables private Serve and pairs clients with workspace-scoped credentials; TLS, expected host identity, exact Host/Origin checks and revocation are independent of network reachability. Existing SSH remains separate.

## Work and release gates

| ID | Depends on | Work | Evidence required |
| --- | --- | --- | --- |
| H1 | — | Normal launch without restore; preserve CLI/forwarding and historical discovery. | Launch dispatcher checks and a clean focused home on ordinary startup; explicit launch still opens its supplied path. |
| H2 | H1, H3 contract | Centered draft and accessible inline device/project/branch rail; real profiles/local folders; don't silently change device, discard the draft or resend ambiguous admissions. | Keyboard/narrow layout check; offline and stale selection failures retain text; same-named folders never cross route. |
| H3 | — | Verified target catalog and first-send path: pin local target, verify trust and branch; for remote validate profile, host, workspace/generation and current control before session creation. | Owned fixture exercises local and remote routing; browsing does not switch a branch; no fallback or replay. |
| T1 | — | Opt-in private Serve host boundary through the authenticated service; no Funnel, SSH, router forwarding, wildcard trust or unauthenticated execution. | Exact authority/origin, pairing and revocation checks with disposable TLS/private proxy; live tailnet only if available without changing the user machine. |
| T2 | T1 contract | Saved desktop HTTPS route; verify transport and host before passing credentials; keep SSH constraints. | Real prepared client fixture with mismatches refused. |
| V1 | H1–H3, T1–T2 as available | Independent review, scoped existing tests, compile/build and two clients attached to one owning service. | Second client sees the same active chat; list actual checks, artifacts and gaps without certifying an untested live route. |

Do not install, edit real profiles, publish, push, or operate the Fate UI window. Use disposable storage, repositories, credentials and processes only. No new unit tests; update intentional behavior assertions and use throwaway integration verification. Absent Tailscale or other production prerequisites, land only the verified path and record the next release gate. Rollback is a versioned client rollback or explicit route disable, not deleting workspace locks or restarting unfinished work.
