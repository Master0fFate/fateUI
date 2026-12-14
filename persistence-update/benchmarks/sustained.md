# A skill that checks up to 360 schedules

[Run data](sustained.json) · [Finished chat](../qa/persistence/long-audit.png) · [After migration](../qa/persistence/session-count-after.png) · [Storage microbenchmark](persistence.md)

A user creates **Shop hours** in Settings, selects a read-only project and a model without a reasoning dial, enables Hyp3rc0d3, presses End on the effort slider and asks the skill to check Friday hours at 108 locations.

**The 108-schedule session finished from one prompt.** All 219 model requests went through Pi’s tool loop. The final answer was “Friday closes at 18:30.” Reopening the completed session sent no additional requests.

| Matched Linux x64 run | Earlier [`ce63c04`](https://github.com/Master0fFate/fateUI/commit/ce63c04496087cc9593ae8bf5cef59c0c69772c1) | Candidate [`56d289d`](https://github.com/Master0fFate/fateUI/commit/56d289d57b52bebcbeda7c677697bcd38514b82f) | Reduction |
| --- | ---: | ---: | ---: |
| SQLite database and write-ahead log, bytes | 24,408,744 | 7,369,416 | 69.81% |
| Database and log sync calls | 672 | 334 | 50.30% |
| All measured session writes, bytes | 25,156,896 | 8,095,331 | 67.82% |
| Main-process JS heap after collection at continuation 99, bytes | 78,193,684 | 51,887,112 | 33.64% |

Each build produced 328 saved revisions. The earlier observer polled the full state. The candidate observer listens to events. These are end-to-end measurements across several changes. The [development trials](#earlier-iterations) isolate the effect of incremental storage on an earlier build.

## Longer sessions

| Schedules | Provider requests | Saved revisions | Status stream, bytes | SQLite + log, bytes | All measured writes, bytes |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 108 | 219 | 328 | 63,527 | 7,369,416 | 8,095,331 |
| 180 | 363 | 544 | 105,431 | 13,126,552 | 14,296,217 |
| 360 | 723 | 1,084 | 210,276 | 29,921,744 | 32,224,729 |

The benchmark creates a skill in the desktop UI. An offline deterministic provider reads each generated schedule, requests current evidence and submits completion with Pi’s real tools. Each run checks the answer and request order, read-only permission, message count, saved revision, session identity and transcript after reopening. No paid model service was involved. A separate controlled clock checks sessions beyond 24 hours. These tests cannot establish that any model will run for a specific duration.

## Live status transport

The [earlier event-driven run](https://github.com/Master0fFate/fateUI/commit/643cc8c09d7599e301f22354a794598899584ae5) delivered 724 events with 544 full snapshots for 180 schedules. Its serialized batches contained **39,070,477 bytes**. The same workload delivered 544 updates totaling **105,431 bytes** on the candidate, a **99.73% reduction**. The runtime keeps evidence and workspace data privately. The UI receives the identity, status, revision and an optional interruption code.

The byte counts measure the UTF-8 JSON representation of the event batches observed through Electron. They exclude protocol overhead. Process writes, browser network bytes and JavaScript heap measurements each have separate scopes. See [the status read benchmark](persistence-reads.md) for cost by project size.

The JSON preserves the earlier 108, 144, 180 and 360 runs under `sessions`. The new results are under `candidate`. Timestamps, file sizes and main-process counters vary between profiles. One sample at each length was recorded with tracing enabled. Timings include tracing and concurrent activity in isolated test directories and are unsuitable for a latency comparison.

## Earlier iterations

A local desktop session used to retain a second copy of many snapshots in case a network client connected. Fate now creates that replay buffer on demand. The next change saved only changed progress in Pi Durable and skipped identical task saves. Acknowledgement and recovery checks still run.

| Development trial | Database plus log, bytes | Heap after collection at continuation 99, bytes |
| --- | ---: | ---: |
| Initial | 24,408,744 | 80,414,556 |
| Deferred network replay | 24,408,744 | 53,707,980 |
| Deferred replay and incremental saves | 7,385,872 | 53,576,892 |

The [120-update benchmark](persistence.md) isolates a different step, the move from full checkpoints to deltas. These reductions have different starting points and should not be added together.

## Existing profiles

The [legacy storage run](https://github.com/Master0fFate/fateUI/commit/4f145ad81de5fbf51e2a822125b09f086e1df5b4) requested 18,863,707 bytes in the same interval. Of these, 18,136,156 bytes were 328 snapshot and brief writes and 3,637 bytes were three task writes. The JSON backend still replaces a bounded snapshot on meaningful changes. A byte of shell output or a second on the activity clock does not trigger a full rewrite.

After measurement, the test added a reminder and a task in progress, reopened the JSON profile, and ran the actual [migration CLI](../../docs/v2/migration-cli.md) in preview, prepare and apply order. The source was a disposable JSON profile written by 3.0.0-beta. The import took three source files and one session. All four tasks kept their IDs and order. The in-progress task became blocked for review. The imported objective opened paused, untrusted and read-only, with all 109 evidence records marked historical. The transcript matched byte for byte. There was no automatic resend. Existing installations keep their storage until the owner explicitly migrates.

A repeat migration verified that the sidebar counted all 110 messages. The earlier count stopped at 64 even though the rest of the transcript was present. [Before](../qa/persistence/session-count-before.png) · [After](../qa/persistence/session-count-after.png)

The current build repeated the entire import on a disposable six-schedule run. It used 15 model calls. Closing and reopening the existing JSON session preserved its revision. The CLI activated one session from 3 files. All four tasks stayed in order, the transcript was byte-identical and the imported run remained paused. No extra model requests occurred. [Imported session](../qa/persistence/imported.png)

A second import with **108 schedules** and 219 model calls recorded 18,823,531 tracked bytes before migration. It recovered the full transcript and 4 tasks. The imported run stayed paused and made no requests. [Session count after import](../qa/persistence/session-count-after.png)

## Reproduce

Use Linux with Git, Python 3, GNU du, strace and a display or Xvfb. Tested with Electron 43.6.0, Node 24.22.3, pnpm 12.14.0, Git 2.56.1 and strace 6.13. Run in a trusted checkout. Finish any other Playwright runs first.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm build:cli
bash persistence-update/benchmarks/sustained.sh 108
bash persistence-update/benchmarks/sustained.sh 6 legacy-json
bash persistence-update/benchmarks/sustained.sh 108 legacy-json
bash persistence-update/benchmarks/sustained.sh 180 native-durable events
bash persistence-update/benchmarks/sustained.sh 360
bash persistence-update/benchmarks/sustained.sh 180 native-durable events 10000
bash persistence-update/benchmarks/sustained.sh 360 native-durable events 5000
```

The optional fourth argument delays each scripted provider response except the title by 0–10,000 milliseconds. It defaults to zero. The last two commands each add about an hour of waiting. With a delay, the benchmark also compares the Activity clock with saved work time before and after a restart, and checks for replayed requests. If Playwright loses a pending measurement to garbage collection, the sampler can retry that measurement once. It never repeats a provider request.

The [launcher](sustained.sh) uses a private temporary home, installs a temporary [Playwright test](sustained.spec.ts.inc), runs the desktop offline and removes the spec and trace on exit. It prints the directory containing the local report, screenshots and log. The [aggregator](sustained.py) counts successful writes to app data and Pi session files from just before send until after the final answer. It excludes Chromium profile traffic, setup, provider logs, test files, screenshots, reopen and migration. It counts both SQLite files, including checkpoints.

These are process writes. Filesystem caching, write coalescing, controller behavior and NAND amplification affect physical traffic. Heap samples are for one JavaScript process, excluding the renderer and native allocations. Tracing, forced collection and shared CPU time make the elapsed times unsuitable for a speed comparison.
