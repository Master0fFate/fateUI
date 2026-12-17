# FateUI Live Control progress

Branch: `live-control`, opened at `a0ccade`. The implementation plan and release acceptance scenarios are in `plans/FateUI-Live-Control/docs/`.

- [x] Open `live-control` before implementation.
- [x] Reconcile the reviewed baseline with this checkout and record any scope or platform gaps.
- [x] LC01 — Host ownership, permission checks, IPC contracts and cancellation on the synthetic path.
- [ ] LC02 — Dictation/Live Control composer and overlay.
- [ ] LC03 — Streaming speech, local controls and draft isolation.
- [ ] LC04 — Standard desktop permissions and legacy elevation removal.
- [ ] LC05 — First offline scroll command, with stop and takeover verified before expanding input.
- [ ] LC06 — Settings, model catalog and verified downloads.
- [ ] LC07 — Offline vision and spoken feedback.
- [ ] LC08 — Provider routing, scoped authorization and privacy.
- [ ] LC09 — History, persistence and recovery without replay.
- [ ] LC10 — Recovery states and accessibility.
- [ ] LC11 — Platform packaging and native capability records.
- [ ] LC12 — Release readiness and rollback evidence. No publication.
- [x] Independent systems audit and disposition of findings (see audit and controlled retests below).
- [ ] Grouped verification on the integrated branch. Run in the background where possible; record the exact checks and any skips.
- [ ] Final Project Persona QA on the built result, with at least five independent reviewers.
- [ ] Present a separate mockup for each post-QA UI/UX proposal. Leave those changes unimplemented until approved.

## Baseline and safety envelope

`git status --short --branch`, `git rev-parse HEAD`, `git merge-base HEAD 52a9fdbbce2f452d577da385b738d342ccf93b8a` and `git log --oneline 52a9fdbbce2f452d577da385b738d342ccf93b8a..HEAD`: `live-control` starts at `a0ccade3b3e30815eac6fa871edb7364ba640f0b`. The reviewed baseline is its ancestor, six commits back. Those commits changed Windows bounded bash, composer layout and session references, and the task/workflow lifecycle. Build on those versions, not the packet's line numbers. Initial unrelated work: deleted `plans/subagent-permission-parity.md` and this new checklist. The packet is ignored by `/plans/`; it is not an edit target.

Node `24.21.0`, pnpm `12.14.0`, Windows development checkout with local dependencies. Keep release activation off. Preview input may affect only an app-owned, synthetic scroll surface. No screenshot acquisition, native input, credential surfaces, downloads without explicit request, cloud routing, external effects or live-session replay. Do not equate role simulations or isolated fixture evidence with platform qualification.

## LC01–05 engineering checkpoint

`023678c` defines strict desktop-only requests and state. `e8f13f4` adds private native speech-attempt ownership and renderer mic cancellation independent of Dictation. `a4293ec` wires current trusted root grants, a unique activation/generation, emergency registration, and the synthetic scroll target. `aba6a73` removes app relaunch and secure desktop writes; stored elevation is normalized off, and ordinary Computer Use now checks the trusted root, stop shortcut and standard privileges. The unchanged legacy native driver can finish a batch already handed to it. No Live Control path calls that driver.

Disposable `node --disable-warning=ExperimentalWarning --experimental-transform-types <temp>/lc-host-probe.mjs`: the checkpoint's 48 state updates were schema-checked. Passed two contenders/one owner, wrong sender, missing Full access, lost grant, unavailable shortcut, duplicate stable sample, second independent scroll, Wait/Continue, Stop before queued dispatch, takeover, host loss, delayed admission and PTT release/device-loss. The first run rejected the approved `scroll down, actually scroll up` correction; the focused rerun passed after recognizing the comma without accepting arbitrary clauses. Fixture feed and capture are simulated. See `artifacts/live-control/host-checkpoint.txt`. `pnpm check:boundaries` passed at the host checkpoint (544 source/mode pairs). No physical microphone or OS input used.

## LC06–12 implementation status

The preview stays unpackaged and offline, with matching Fate, Pi agent, Pi session and lock paths. Live Control accepts only a trusted project in the isolated profile’s `workspace` folder. This instance cannot enable ordinary native Computer Use. English Live only has an explicitly opted-in Chromium fake-audio-file route; installed weights must already be present. No physical microphone is enabled for Live Control. A three-minute cap ends capture until explicit Resume. No live recognition, native takeover or mixed-display claim follows from the synthetic probe.

Vision, speech output, provider dispatch and external actions have no enabled implementation. The candidate model catalog uses the packet's research estimates and no download controls for unqualified engines. Existing recognition downloads remain explicit and now atomically replace the verified model file without first deleting the destination. The history path uses a strict local preview aggregate (scrolls, active command time, takeovers) in a Pi custom entry; it does not become provider context or create a Persistence run. Writable live chats can record a group; an unopened saved chat is read-only and an existing empty chat is not persisted by Pi until its first message. No abandoned action is replayed. The composer, bar, sample pane and four Voice tabs are integrated in `42e4830`. Platform and release procedure: [development preview](live-control-preview.md). No install or publication.

## Independent systems audit

Terry A. Davis – Operating system and compiler developer, `openai-codex/gpt-6.3-astra` (xhigh), professional simulation, independent read-only source audit. The review traced authenticated main-frame IPC through durable root access, a shared owner reservation, generation checks and a bounded row change. It did not run native input or inspect user activity.

- Isolated Fate storage did not isolate the SDK. `previewProfile.ts` now pins the Fate data/lock and Pi agent/session roots before core startup, rejects outside overrides, and restricts Live Control to the profile’s synthetic workspace. The path-double recheck rejects an outside agent root and confirms the four paths are under the fixture.
- Validated stale PCM could previously return without closing the capture. Feed, recognition and the identity-bound capture deadline now fence a stale grant. The capture double closed on a valid late frame with no feed or dispatch and released its reservation.
- One cumulative ASR update could swallow Stop; rapid independent scrolls could replace each other. The bounded reader accepts complete clauses, and the bounded FIFO preserves independent sample actions. Split and combined `Wait. Stop.`, distinct commands, five repeated partials, a delayed Stop and commands following a >1,024-character unknown prefix passed in the host probe. Native recognizer accuracy is unverified.
- A preference write could race new capture. Scope-changing writes fence Start until saved; a delayed switch to Dictation was paired with a concurrent Start in the host probe. The Start was denied and no capture began.
- Ordinary Computer Use no longer drops shutdown settlement, long key holds wait on the host’s abort signal, and unknown display identity fails closed. A mocked hold sent key-up immediately on Stop and shutdown stayed pending until the fake driver acknowledged release. A nonmatching display result was refused; the exact matched control succeeded. This does not qualify existing native driver batches or whole-display exclusion.

`artifacts/live-control/host-audit-recheck.txt` records the 68 validated state updates from the disposable host probe. `safety-probe.txt` records fake native adapters and a synthetic model download: digest rejection, failed activation preserving the old target, retry, language validation and cancellation. The verifier did not make any HTTP request. The no-window Electron 43.6.0 privilege probe observed `integrity=high`, not standard user; `windows-integrity.txt` exits `1` for that reason. No OS hotkey was registered and no real action or capture was attempted. Native end-to-end testing needs a standard-user interactive test machine.
