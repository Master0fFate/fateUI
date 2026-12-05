# Electron profiling

Opt-in only. From an isolated checkout with dependencies and Electron's binary already installed:

```sh
pnpm build:e2e
node scripts/profile-electron.mjs --out /absolute/path/to/new-output-directory --seconds 30 --history 600 --deltas 6000 --mode normal --trace off
```

The output directory must not already exist. Options are optional except `--out`; `--seconds` is 3–120, `--history` 0–20000, `--deltas` 1–100000, `--mode` is `normal`, `performance`, or `holy`, `--trace` is `off` (default) or `on`, `--scenario` is `live` (default) or `history`, and `--rounds` is 1–10 (history only). The runner never invokes Electron's automatic downloader. Use an OS temporary directory outside a Git working tree for the fresh project. On Windows, use a short checkout path so Electron can load its V8 snapshot.

The runner launches its own Electron, with a disposable project, home and user-data directory, the built production renderer, and a deterministic E2E Pi stub. It does not attach to an existing app or inherit its credentials. The fixture blocks non-file and non-DevTools requests on the default Electron session. Proxy variables point to loopback. This is not an OS firewall. Profiling makes hardware acceleration available, but does not force it; verify that the expected adapter is active in `gpuInfo` and hardware features in `gpuFeatureStatus`. Ordinary E2E and production defaults are unchanged.

For A/B comparisons, keep the machine, display, scaling, window geometry, workload, and build procedure fixed. Alternate revisions in a quiet slot and use several runs. A 3–10 second run is useful to check the setup; 30–60 seconds usually yields more usable counter samples. `report.json` records the runner, fixture and launched renderer entry digests. When swapping prebuilt renderers, record a revision-to-digest mapping: the runner’s Git revision does not identify a swapped renderer.

The default live report covers passive visible idle, deterministic streaming with unassisted completion, visible transcript scrolling, native-minimized idle, and restored idle. The scrolling workload sweeps the real transcript DOM with `requestAnimationFrame`. Its callback gaps are not presented frames. Idle phases do not install a recurring frame callback. The runner records both native and document visibility; a minimized window can still report `document.visibilityState === 'visible'` under automation, so do not equate this with renderer-hidden throttling.

`samples.json` contains Electron per-process CPU percentages and working-set snapshots, plus Windows per-owned-PID GPU Engine counters where available. Electron CPU percentages cover the interval between calls (`cpuFrom` through `metricsAt`); omit the first call and any PID not present at both ends. Working set is taken at the current call. GPU collection has its own bounds (`gpuFrom` through `gpuTo`). For each reported metric, use samples wholly inside the phase, retain valid statuses (0 or 1) for GPU, and report usable sample counts. Match PID and engine rather than aggregating engine percentages into one GPU number. An unavailable or missing sample isn't zero. The PowerShell sampler and CDP add overhead; short streams may have no complete GPU interval.

To measure opening and navigating a long session instead, for example:

```sh
node scripts/profile-electron.mjs --out /absolute/path/to/new-output-directory --scenario history --history 3000 --deltas 6000 --seconds 10 --rounds 2 --mode normal --trace off
```

This opt-in fixture hydrates session 2 with 100–3,998 mixed user and Markdown assistant messages (`--history`) and an additional tool for every four messages. The cap leaves space for the streamed reply under the renderer’s 5,000-entry limit. It is synthetic, not a production session file or disk-loading benchmark. The runner opens that session through the UI and requires the recent marker, then seeks the oldest and recent markers, sweeps the virtualized transcript, returns to recent, and streams a deterministic reply. Each navigation round reuses the same renderer. Seek polls every 100 ms, so its elapsed time includes at least that delay and is not precise navigation latency. Outside timed phases, the runner verifies an enabled row-level Fork at recent and old positions and records the bridge session ID and fork-point count. A phase succeeds only if its marker or scroll/stream condition was observed; failure stops the run and is recorded. Open and seek phases can be too short to contain a full counter interval. `--trace on` is not supported for this scenario.

Each phase contains CDP before/after snapshots and a `resourceSummary` with task-duration difference, JS heap endpoints, phase-contained CPU intervals and working-set snapshots. GPU values are restricted to phase-contained collection intervals with valid status and counter timestamps inside the phase, deduplicated by engine instance and actual counter timestamp; distinct timestamp and engine-value counts are both reported. Zero usable values means no observation, not zero utilization. Read the raw samples for collection failures and timestamps. GPU observations cannot be fabricated to fill short phases, and sample counts are not necessarily comparable to CPU counts.

With `--trace on`, `scroll-trace.json` records a second scroll pass after sampling stops. Trace event counts and CDP task, layout, and paint timings are not GPU-utilization measurements. The trace summary records the action duration separately from collection/export time. Compare like with like and use the untraced phases for resource measurements. All output is local and can contain paths or runtime details; review it before sharing.
