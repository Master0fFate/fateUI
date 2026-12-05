# Long-session profiling result

## Decision

The long-session scenario in [Electron profiling](profile-electron.md) is opt-in. No paging, navigation, renderer settings or other production behavior changes relative to `e6c0bd0`. The earlier scrollbar-only change remains. This pass did not establish a GPU reduction.

Desktop already hydrates a bounded recent window (up to 5,000 timeline entities; text and image budgets apply). The main process still projects the selected Pi branch before selecting that window. `SessionSnapshotReader` reads saved JSONL and follows active ancestry for the cold preview. `runtime:history-page` in `registerIpc` serves older windows; the renderer calls it from Virtuoso’s `startReached`, incorporates results in `runtimeStore.prependHistory`, and releases expanded history on return to bottom. Live cursor replay (`App`/`RuntimeEventBuffer`) fills the event gap after hydration, not older disk history. Virtuoso bounds mounted rows independently of what the store retains. The remote bounded snapshot and saved-history page are separate protocols; neither changed. No stronger cache eviction or storage change was attempted: paging anchors, racing selection and reverse scroll need their own verification, and the saved branch, export and model context must stay intact.

The rejected renderer candidate (`bd5463a` + `98525c1`) avoided repeated fork-target scans by sharing one reverse index across mounted rows and selecting the current entry ID per row. The resolver passed 67,216 scratch comparisons against the original (including duplicates and bounded point text); on a synthetic 5,000-message batch, a cold 20-row tail lookup went from 0.095 to 0.661 ms and subsequent old and middle lookups from 4.173 and 1.094 ms to about 0.002 ms each. That isolated improvement did not translate into a useful app-level result. The candidate is not in the delivery ancestry.

## Reproduction and measurements

1. In a disposable checkout, run `pnpm install --offline --frozen-lockfile`. Build renderer A from `e6c0bd0` with `pnpm build:e2e` and save `dist/renderer`. Build renderer B with the two candidate commits applied with `pnpm build:renderer` and save `dist/renderer` separately.
2. From `4b6cde5` run `pnpm exec vite build --config vite.e2e.config.ts` for the *shared* fixture. Keep that fixture and preload fixed for all runs. Swap only `dist/renderer`; the runner’s Git revision identifies the checkout, not the swapped bundle.
3. Run A1, B1, B2, A2 in sequence, no concurrent app workload:

   ```sh
   node scripts/profile-electron.mjs --out <new-directory> --scenario history --history 3800 --deltas 6000 --seconds 10 --rounds 2 --mode normal --trace off
   ```

HTML SHA-256 A `aa691001d47f7b1054724df56dce99d96343cdc2bc23767ded90218fab2d7c6f`, B `58992823c66abb762f504a753c1a3c26dad94bbfdfce799e7d41f5b7ec568a83`; loaded entry scripts `7acb48b7239c…` / `dfe51da57cc3…`. Shared fixture SHA-256 `8c57a6a3a703f3965dfdd2b9f92ad4e8aab736a9b62910f951a0974e7d9bb83e`; runner `faf11c71d99663d5b7c79d005b7dcceaf3d4c66742006ed1b68cc65f678e15a1`.

Windows 10 19044, Electron 43.6.0, Ryzen 9 5900X, Radeon RX 7900 XTX driver 32.0.31036.15, ANGLE/D3D11, GPU compositing and rasterization enabled. 1280×720 window on 3440×1440 at 144 Hz, DPR 1. Every run passed marker/viewport, enabled Fork checks (950 points; 3–4 enabled visible rows), return to recent and unassisted stream completion. Each sweep traversed at least 667,000 px with 4,750 retained entries and approximately 12–23 mounted rows at sampled endpoints. This was the production renderer against an offline E2E Pi stub, not disk or provider latency. Navigations include polling; short phases had no eligible GPU intervals. The frames metric is a callback gap, not presentation timing.

| Metric | A: baseline | B: rejected candidate |
| --- | ---: | ---: |
| Open-to-recent wall, range (ms) | 485–959 | 459–990 |
| Seek oldest wall, range (ms) | 120–243 | 121–238 |
| Back-to-recent wall, range (ms) | 123–128 | 117–131 |
| Stream wall, range (ms) | 1,901–1,932 | 1,898–1,926 |
| Scroll CDP task, mean [range] (ms) | 9,489 [9,466–9,507] | 9,519 [9,403–9,632] |
| Scroll CDP script, mean [range] (ms) | 5,390 [5,319–5,465] | 5,318 [5,266–5,449] |
| Scroll rAF gap p95, range (ms) | 35.1–37.1 | 34.6–36.3 |
| Electron Tab CPU, mean (valid intervals) | 9.37% (9) | 9.40% (10) |
| Renderer working set, mean of samples (MiB) | 348 (13) | 357 (14) |
| Renderer JS heap at scroll end, range (MiB) | 22.4–43.2 | 25.8–39.0 |
| Renderer JS heap at stream end, range (MiB) | 33.7–37.0 | 48.1–49.0 |
| Actual owned GPU PID, WDDM `phys_0_eng_0_engtype_3d`, valid range | 1.59–2.10% (10) | 1.72–2.19% (10) |

GPU numbers are deduplicated, timestamp-valid and phase-contained, from one owned 3D engine, not total GPU utilization. Each 10 s sweep had 2–3 sample times. CPU and CDP task are separate measures. Heap endpoints are not forced-GC retained-heap measurements. Sweep cost is essentially unchanged; the small script difference did not justify the cache or its memory/cold-build cost. In the previous scrollbar pass, favorable GPU readings from one pair had not repeated across comparisons either.

## Validation and known limits

- `pnpm typecheck`, `pnpm build:e2e`, `node --check scripts/profile-electron.mjs`, `git diff --check 3fdad16..HEAD` passed. Builds have unchanged vendor mergeDefs and chunk-size warnings. Legacy default live profile (`--seconds 3 --history 600 --deltas 6000 --mode normal --trace off`) passed. The CLI rejected history sizes 99 and 3999, history with trace on, live with rounds, and an existing output directory without touching its sentinel.
- `pnpm exec vitest run src/renderer/stores/runtimeStore.test.ts src/renderer/features/chat/ConversationAutoScroll.test.tsx src/renderer/features/chat/Conversation.test.tsx src/renderer/features/chat/ConversationMemo.test.tsx src/renderer/features/chat/ConversationDetailExpansion.test.tsx src/renderer/app/App.test.tsx src/renderer/lib/RuntimeEventBuffer.test.ts src/renderer/features/shell/ActivityPanel.test.tsx`: 235 passed, 1 skipped against the unchanged renderer/store.
- `pnpm exec vitest run src/main/pi/PiRuntimeService.test.ts src/main/pi/LargeSessionRuntime.test.ts src/main/pi/LiveForkRuntime.test.ts src/main/pi/PiSessionRepository.test.ts`: 286 passed, 1 skipped. Includes real-SDK branch/compaction/context recovery with a stub provider.
- `node node_modules/@playwright/test/cli.js test tests/e2e/performance-modes.spec.ts tests/e2e/fixed-viewport-scroll.spec.ts tests/e2e/m3-compact-branches.spec.ts --output <new-directory> --workers=1`: 5/5 passed in disposable home/Pi/lock/temp roots. These existing tests use the stock Windows software-rendering fallback; the accelerated comparison did not.
- Production-entry checks used `node scripts/profile-startup.mjs --app desktop --workload restore --runs 1 --out <new-report>` plus a disposable disk fixture: seed the real SDK `SessionManager` with 5,600 alternating user/assistant entries and a separate 12-entry session under the trusted project’s encoded sessions directory; launch `dist/main/index.js` with disposable `--user-data-dir`/Pi data and offline networking; use preload `switchSession` and the real conversation surface. The 5,000-entry tail opened at recent in about 220 ms; `loadHistoryPage({ sessionId, before: 601 })` returned 601 older rows. A large wheel did not leave the tail; programmatically reaching actual `scrollTop=0` mounted the retained head but did not prepend the older page in this baseline probe. The release-at-bottom path was therefore **not** verified. End returned to recent (~44 ms); search by message content, switching away/back and unchanged source-file digest passed. This did not test a real provider stream or expand navigation to all branches. No scrolling/paging code was changed to conceal the result.
- Earlier drag probes both captured/released their pointers but settled 13 px from the bottom after an intended mid-track drag and failed the expected midpoint. This pass’s repeat timed out on a keyboard precondition before drag. The mid-track behavior was not verified; no diagnosis or fix is claimed.
- Independent xhigh roles: Luna storage researcher and renderer crawler traced the existing bounds and proposed the narrower renderer candidate. Terra built the opt-in fixture and ran a non-final sanity comparison. Sol code master and separate worker checked ordinal/fallback matching, cache validity and cold/warm cost. Astra auditor found the fixture count bound and mounted-row stale closure, both addressed in their respective comparisons; the bug tester independently traced adversarial matches and distinguished the failed drag predicate from capture/ARIA success. The separate final validator reviewed the integrated delivery after the renderer candidate was dropped.

Only aggregate evidence is retained here; raw logs, traces and private profiles are not committed.
