# Electron profiling

Opt-in only. From an isolated checkout with dependencies and Electron's binary already installed:

```sh
pnpm build:e2e
node scripts/profile-electron.mjs --out /absolute/path/to/new-output-directory --seconds 30 --history 600 --deltas 6000 --mode normal --trace off
```

The output directory must not already exist. Options are optional except `--out`; `--seconds` is 3–120, `--history` 0–20000, `--deltas` 1–100000, `--mode` is `normal`, `performance`, or `holy`, and `--trace` is `off` (default) or `on`. The runner never invokes Electron's automatic downloader. Use an OS temporary directory outside a Git working tree for the fresh project. On Windows, use a short checkout path so Electron can load its V8 snapshot.

The runner launches its own Electron, with a disposable project, home and user-data directory, the built production renderer, and a deterministic E2E Pi stub. It does not attach to an existing app or inherit its credentials. The fixture blocks non-file and non-DevTools requests on the default Electron session. Proxy variables point to loopback. This is not an OS firewall. Profiling makes hardware acceleration available, but does not force it; verify that the expected adapter is active in `gpuInfo` and hardware features in `gpuFeatureStatus`. Ordinary E2E and production defaults are unchanged.

For A/B comparisons, keep the machine, display, scaling, window geometry, workload, and build procedure fixed. Alternate revisions in a quiet slot and use several runs. A 3–10 second run is useful to check the setup; 30–60 seconds usually yields more usable counter samples. `report.json` records the fixture and launched renderer entry digests; verify those as well as the checkout revision, especially when using prebuilt bundles.

The report covers passive visible idle, deterministic streaming with unassisted completion, visible transcript scrolling, native-minimized idle, and restored idle. The scrolling workload sweeps the real transcript DOM with `requestAnimationFrame`. Its callback gaps are not presented frames. Idle phases do not install a recurring frame callback. The runner records both native and document visibility; a minimized window can still report `document.visibilityState === 'visible'` under automation, so do not equate this with renderer-hidden throttling.

`samples.json` contains Electron per-process CPU percentages and working-set snapshots, plus Windows per-owned-PID GPU Engine counters where available. Electron CPU percentages cover the interval between calls (`cpuFrom` through `metricsAt`); omit the first call and any PID not present at both ends. Working set is taken at the current call. GPU collection has its own bounds (`gpuFrom` through `gpuTo`). For each reported metric, use samples wholly inside the phase, retain valid statuses (0 or 1) for GPU, and report usable sample counts. Match PID and engine rather than aggregating engine percentages into one GPU number. An unavailable or missing sample isn't zero. The PowerShell sampler and CDP add overhead; short streams may have no complete GPU interval.

With `--trace on`, `scroll-trace.json` records a second scroll pass after sampling stops. Trace event counts and CDP task, layout, and paint timings are not GPU-utilization measurements. The trace summary records the action duration separately from collection/export time. Compare like with like and use the untraced phases for resource measurements. All output is local and can contain paths or runtime details; review it before sharing.
