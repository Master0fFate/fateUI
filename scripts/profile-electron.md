# Electron profiling

Opt-in only. From an isolated checkout with dependencies already installed:

```sh
pnpm build:e2e
node scripts/profile-electron.mjs --out /absolute/path/to/new-output-directory --seconds 10 --history 600 --deltas 6000 --mode normal --trace off
```

The output directory must not already exist. Options are optional except `--out`; `--seconds` is 3–120, `--history` 0–20000, `--deltas` 1–100000, `--mode` is `normal`, `performance`, or `holy`, and `--trace` is `off` (default) or `on`. Electron's executable must already be installed; the runner never invokes its automatic downloader. For comparisons use the same OS, machine, screen, display scaling, renderer geometry, options, build procedure and workload, and alternate revisions in a quiet measurement slot. Runs are not automatically repeated or summarized.

The harness launches its own Electron, a disposable project, home and user-data directory, and the built production renderer with the deterministic E2E fake Pi runtime. It does not attach to an existing app. It clears inherited credentials by constructing a minimal child environment. Electron default-session requests other than file/devtools are blocked and proxy variables point to loopback. This is not an OS-level firewall; do not treat it as a sandbox against arbitrary subprocesses or native networking. The profile hardware flag only bypasses the Windows E2E harness's default software-rendering override; it does not force the GPU to be used. Inspect `gpuFeatureStatus` and `gpuInfo` in the report. The temporary profile is removed when the owned Electron exits.

`report.json` contains environment, per-phase wall times, CDP metrics, scroll-only frame gaps, visibility and errors. `samples.json` contains timestamped Electron per-process CPU/working-set samples and, on Windows when available, per-owned-PID GPU Engine counters. Sampling is asynchronous, and its start and completion times can straddle phase boundaries. The GPU counters are per-engine percentages, not a GPU-wide percentage; missing or unavailable counters are not zero utilization. Check individual counter status and exclude invalid or phase-edge samples when comparing. PowerShell is spawned per sample and adds overhead. PowerShell sampling and CDP affect measurements, and short streaming bursts may not overlap a sample. The visible-scroll workload sweeps the real transcript DOM with requestAnimationFrame; it is synthetic rather than real user input. Hidden rAF is throttled and does not indicate presentation rate.

If `--trace on` is requested, after sampling stops `scroll-trace.json` records a second scroll pass with Chromium timeline events. Trace event counts are not presentation frame counts or GPU utilization. Tracing itself perturbs execution; compare like with like and use the untraced phases for resource measurements. All output is local, untracked evidence and may contain paths or runtime details; review before sharing.
