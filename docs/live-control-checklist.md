# FateUI Live Control progress

Branch: `live-control`, opened at `a0ccade`. The implementation plan and release acceptance scenarios are in `plans/FateUI-Live-Control/docs/`.

- [x] Open `live-control` before implementation.
- [x] Reconcile the reviewed baseline with this checkout and record any scope or platform gaps.
- [ ] LC01 — Host ownership, permission checks, IPC contracts and cancellation.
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
- [ ] Independent systems audit and disposition of findings.
- [ ] Grouped verification on the integrated branch. Run in the background where possible; record the exact checks and any skips.
- [ ] Final Project Persona QA on the built result, with at least five independent reviewers.
- [ ] Present a separate mockup for each post-QA UI/UX proposal. Leave those changes unimplemented until approved.

## Baseline and safety envelope

`git status --short --branch`, `git rev-parse HEAD`, `git merge-base HEAD 52a9fdbbce2f452d577da385b738d342ccf93b8a` and `git log --oneline 52a9fdbbce2f452d577da385b738d342ccf93b8a..HEAD`: `live-control` starts at `a0ccade3b3e30815eac6fa871edb7364ba640f0b`. The reviewed baseline is its ancestor, six commits back. Those commits changed Windows bounded bash, composer layout and session references, and the task/workflow lifecycle. Build on those versions, not the packet's line numbers. Initial unrelated work: deleted `plans/subagent-permission-parity.md` and this new checklist. The packet is ignored by `/plans/`; it is not an edit target.

Node `24.21.0`, pnpm `12.14.0`, Windows development checkout with local dependencies. Keep release activation off. Preview input may affect only an app-owned, synthetic scroll surface. No screenshot acquisition, native input, credential surfaces, downloads without explicit request, cloud routing, external effects or live-session replay. Do not equate role simulations or isolated fixture evidence with platform qualification.

Contract foundation: strict desktop-only activation, controls, PCM and state shapes. The preload bridge does not add a Pi tool or a network route. Build and runtime verification pending.
