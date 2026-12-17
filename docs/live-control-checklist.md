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
- [x] Grouped verification on the integrated branch, for the supported offline preview only. Native/installed checks are marked separately.
- [x] Final Project Persona QA on the built result, with six independent read-only perspectives (plus a qualified performance pass).
- [x] Four separate post-QA UI mockups are ready. Each change is unimplemented and awaits its own approval.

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

## Grouped verification · built QA baseline `dc5a27a`

Windows x64 `10.0.19044`, Electron `43.6.0`, Node `24.21.0`, pnpm `12.14.0`. Build hashes, output and synthetic evidence are under `artifacts/live-control/`; no installer or model weights were fetched. The running installed app was not restarted or used.

- `pnpm typecheck` passed after fixing exact-optional and diagnostic wiring errors. `pnpm check:boundaries` passed: 553 source/mode pairs, zero violations. `git diff HEAD --check` and `git diff a0ccade HEAD --check` passed. The unrelated deletion remains unstaged.
- `pnpm build:e2e` passed, including main, preload, renderer and fixture build. `pnpm build:renderer` passed after the final Stop icon CSS correction. Vite reported large chunks; no bundle-size improvement is claimed.
- `pnpm verify:speech-runtime` passed for transcribe.cpp `0.6.0` on Windows x64. This is native library loading only. `sha256sum -c SHA256SUMS` from the absolute source-packet folder verified all 40 listed files.
- `node --disable-warning=ExperimentalWarning --experimental-transform-types <temp>/lc-host-probe.mjs` and `<temp>/lc-safety-probe.mjs` passed the host/audit cases above. `<temp>/lc-history-probe.mjs` passed the real Pi SessionManager custom entry restore, no model-context inclusion, redacted projection export and no replay file. No user profile was opened.
- With `LC_CHROMIUM` set to the existing `chromium_headless_shell-1232` executable, `node --disable-warning=ExperimentalWarning --experimental-transform-types <temp>/lc-renderer-probe.mjs` passed against the built renderer and real synthetic coordinator over a test bridge: 48 requests, 118 state updates, zero page errors, native dialogs or outbound requests. Keyboard selector and focus return preserved an unsent draft; one repeated partial moved one row, another request moved a second row. Wait/Continue, pause/resume, takeover, Stop, history expansion, four Voice tabs and push-to-talk passed. Stop fit at 320×620 in Daylight with reduced motion; Graphite used 1100×780. Evidence: numbered PNGs, `narrow-accessibility.txt` and `renderer-final.txt`.
- Same headless run: 30 warm synthetic click-to-first-RAF `scrollTop` changes, median 16.55 ms, p95 18.0 ms, worst 18.5 ms. This includes the test bridge and is not the native local-command, microphone, takeover, emergency-stop or cold overlay performance protocol.
- `node_modules/electron/dist/electron.exe .` with `PI_OFFLINE=1`, preview enabled and two fresh mismatched profile paths exited `1` before creating either data root (`preview-guard.txt`). The no-window integrity probe exited `1` on `high` as recorded above. The full Electron Playwright suite, `pnpm smoke`, packaging, native shortcuts, hardware displays and screen readers were not run here. In this elevated session, they would not establish standard-user support; they require an isolated standard-user interactive workstation for each platform. No secondary GUI or keyboard hook was started to get around that.

## Packet acceptance disposition

- A01, A02, A04–A06, A08–A09: controls and authority demonstrated only on the synthetic path or a mocked adapter. Real desktop input, physical capture, OS shortcut timing and display of protected content are not qualified.
- A03 and A18: preview captures and keyboard path checked for the rendered states above. All approved images, native/focus variants, high contrast, real spoken recovery and screen-reader test matrix remain unrun.
- A07, A10, A12–A14, A16: privileged broker, real protected-window exclusion, offline vision/output, provider routing and external actions are disabled. The preview excludes those paths structurally; the release scenarios did not run.
- A11: synthetic recognition download and safe activation checked. Disk-pressure device matrix and vision/speech output installation are blocked on qualified artifacts/runtimes and license review.
- A15 and A17: synthetic history, local Pi custom entry, projected export and no provider-context inclusion checked. No voice objective/Persistence integration, full search/export/deletion journey or Memory Learning qualification.
- A19 and A20: host lock/suspend/owner loss fences and rollback procedure are implemented for the preview; native lock/sleep/account-switch, clean/upgrade install and rollback rehearsals remain undone. See [development preview](live-control-preview.md) for the non-disruptive remainder.

## Final QA and disposition

All reviewers were fresh named read-only `openai-codex/gpt-6.1-terra` max sessions against one built `dc5a27a` baseline. These are professional/user simulations, not human research. The complete Software QA roster ran: Jan Bláha (contracts), Vera Stein (validation/side effects), Owen Shaw (keyboard/recovery), Caleb Ng (performance) and Sam Rivera (failure/control). Ruth Bell supplemented first use. Caleb disclosed seeing the embedded earlier audit while locating the packet; his source analysis is supporting evidence, not independent. Fresh Milan Král independently recomputed the 30 samples and verified the median/p95/worst arithmetic. None re-ran the shared suite or claimed native usability.

- Jan’s delayed state-read case was reproduced in Chromium with the original built UI. A saved Live Control preference allowed one unintended Dictation claim attempt before the UI learned the mode; the fixture blocked it from using media. `3a7b455` now checks the saved preference and host on the claim path. The unchanged built renderer with that gate denied the Live Control case and allowed the Dictation neighbor (`renderer-delayed-mode.txt`).
- Vera separated synthetic zero outbound requests from possible speech-model fetches. `3a7b455` blocks explicit and first-use model downloads in this isolated preview, while keeping installed-model use and leaving ordinary Dictation unchanged. Fake audio must resolve to a file under the isolated profile. Path double passed and the actual Electron launch against an outside sample exited `1` before creating a profile (`preview-audio-guard.txt`).
- Sam’s focused renderer recheck checked a zero-offset/count clamp, a measured 30 px valid row, a Pause before queued dispatch, and a fresh opposite movement after Resume. The default-off Dictation button was still present (`renderer-qa-recheck.txt`). The requested normal-user positive Electron boot/restart could not run here.
- Narrow accessibility recheck confirmed a 71 CSS px overlay intersection with a three-line draft, that Tab drops the PTT hold and disables the other sample phrases, and that simulated emergency Stop from the sample left focus on `BODY`. Draft text remained intact. The timing, status reordering and screen-reader matrix is not qualified. Ruth’s cost uncertainty was a predicted hesitation supported by the actual idle/hover screens, not observed human behavior.
- After the non-UI fixes: `pnpm typecheck`, `pnpm check:boundaries` (553 pairs), `pnpm build:main`, and `git diff HEAD --check` passed. The renderer and preload are unchanged from the QA baseline; the main build changed (`delivery-hashes.txt`). No full-suite rerun or native claims.

## Approval only · no product edits

Four independent [proposal mockups](../artifacts/live-control/approval/README.md) are ready: first-use offline cue, narrow editor clearance, keyboard sample phrases during hold, and Stop focus return. All are raster compositions of the built baseline and kept under `artifacts/live-control/approval/`. None is implemented. No rollout, version change, publication or push was done.
