# Storage and host retest

[Measurements](../benchmarks/disk-writes.md) · [Raw test record](storage.json) · [Earlier persona retest](retest.html)

Tested on 13 December 2026 on Linux x86-64. The packaged application and host used the application code at [f9ff320](https://github.com/Master0fFate/fateUI/commit/f9ff320307b9cc16525244a01ed59068e744b529) with Pi 1.10.0. The comparison build was [420e080](https://github.com/Master0fFate/fateUI/commit/420e08044db9de3f176d9468fec8412cc35b139a). The 52 screenshot pairs document the earlier visual update.

## What users would notice

| Task | Finding | Change and retest |
| --- | --- | --- |
| Sign in to a new host | A session from Pi 1.10 could fail before the workspace loaded. Claiming control could also look like the login expired. | Pi sessions accept UUIDv4 and UUIDv7 through snapshots, commands, receipts and live events. A fresh browser signed in, claimed control, stayed signed in after lease expiry, then reclaimed and released control. |
| Connect a provider | The host reported a generic runtime problem when no provider was configured. | Setup now points to the host provider connection. The test confirmed the warning exposes no local error details. |
| Watch a slow command | New output appended correctly. Changing the event cursor also caused small recovery-file replacements. | A 200 KiB burst followed by ten updates wrote 80 more log bytes. The recovery file changed only at state transitions. Tests covered a failed save, retry, crash recovery and clean shutdown. |
| Read an unusually large result | The shell copied an entire 245 MiB line into a temporary file. | A 16 MiB ceiling keeps a prefix and recent output with an explicit omission marker. Exact-limit data, split UTF-8, concurrent commands, timeouts, failures, tail updates and exit codes were checked. |
| Keep long usage and edit histories | Full histories rewrote the whole file after each incoming record. | Both ledgers now make room in batches. The stress case kept all 32 new entries and cut 64 full replacements to two. Unit tests include byte limits, restart behavior, failed replacement and permissions. |
| Leave a workspace open | No once-per-second application write loop appeared. | A ten-minute Home sample, two five-minute workspace samples and two 150-second host samples had zero Fate UI data writes. Browser caches are listed separately in the [disk report](../benchmarks/disk-writes.md). |

The Pi ID change applies to conversation identifiers. The protocol still rejects UUIDv7 for request UUIDs, workspaces, principals, streams, run IDs and server epochs. Negative cases include malformed values, invalid variants and paths. Tests use the installed SDK to generate a real session, including journal reads after reopening.

## Regression coverage

| Linux suite | Passed |
| --- | ---: |
| Main process and renderer, including the opt-in activity benchmark | 2,746 |
| Core and protocol | 1,056 |
| Loopback network and standalone Chromium smoke | 49 |
| Desktop workflows | 116 |
| Browser workflows across legacy JSON and native durable | 40 |
| **Total** | **4,007** |

The 41 contract checks and the targeted 69 storage and 151 host checks are subsets. The total counts the independent activity benchmark and Chromium smoke once each. Repeat runs, package launches, disk probes and the offline viewer checks add no duplicates. Thirty-eight Windows-only checks remain outside this Linux run.

The core verifier completed all 13 steps on an unchanged source digest. It checked types, boundaries, tests, production bundles for six targets, the server and loopback networking. Separate package tests covered the Linux desktop renderer, speech binding, themes, media helper and terminal. Both server packages started and stopped in temporary profiles, with and without native terminal support. The terminal-enabled build also passed its native child-process check.

A loopback provider fixture streamed synthetic replies through the production browser and packaged server. The first run used the default server package and the repeat used the terminal-enabled package. Both retained the exact 204,880-byte replies. In the browser asset test, both storage modes reused all 19 measured assets on a return visit. This figure only covers those assets.

## Reproduction

From a trusted checkout with the dependencies and desktop smoke prerequisites installed, run the following in a disposable Linux workspace. The package checks used the locked dependencies already present in the local pnpm store. The desktop suite used a local copy of the bundled media helper. Set `YT_DLP_PATH` to its location if it is outside the normal vendor directory.

```sh
pnpm verify:v2 --scope core
ACTIVITY_MERGE_BENCH=1 pnpm test src/renderer/features/shell/ActivityPanel.test.tsx
export FATE_WEB_CHROMIUM_EXECUTABLE=/usr/bin/chromium
pnpm test:browser-smoke
pnpm test:web
pnpm exec vite build --config vite.e2e.config.ts
PI_OFFLINE=1 xvfb-run -a pnpm exec playwright test
pnpm package:server --offline
pnpm package:server --offline --with-terminal
```

See the [disk runner](../benchmarks/disk/measure.py) and [run instructions](../benchmarks/disk-writes.md#how-to-reproduce) for the instrumented workloads. Windows, macOS, live account authentication, external hosts, multi-day averages and physical SSD writes require separate evidence.
