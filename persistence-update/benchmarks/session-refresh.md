# Searching 640 sessions after a quick edit

[Timing samples](session-refresh.json) · [Workload](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/scripts/session-workload.test.mjs) · [Regression test](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/PiSessionRepository.test.ts) · [Original speed comparison](performance.html)

A Linux runner exposed a stale project entry. A file changed twice within the same filesystem timestamp tick, kept its length and now belonged to a different project. The sidebar could still show the old preview. The test holds the timestamps and identity constant while changing the message and then the project. It runs with and without a search query.

[The fix](https://github.com/Master0fFate/fateUI/commit/643cc8c09d7599e301f22354a794598899584ae5) keeps a SHA-256 digest of the normal metadata sample only for recently changed files. The sample covers up to 256 KiB at the start and 128 KiB at the end, with no overlap. A subsequent refresh checks those bytes again. Once the timestamp settles, matching metadata is enough. The check uses a 50 ms window for fractional timestamps and 2 seconds for whole seconds. It adds no index on disk. It cannot detect every possible change to the unsampled middle of an older file.

## Measured cost

Medians across four runs per build in a quieter interval. The [earlier build](https://github.com/Master0fFate/fateUI/commit/b0ce7bbcae6c9c6d753b61b2e22f7534e358b542) already included the search optimization. These results isolate the later correctness check. The shared machine still had an idle web probe running.

| Operation | Samples per build | Earlier wall ms | Revised wall ms | Earlier CPU ms | Revised CPU ms | Earlier read bytes | Revised read bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Initial list | 4 | 410.49 | 331.13 | 670.64 | 558.00 | 47,416,684 | 47,414,080 |
| Refresh after one turn | 28 | 28.06 | 23.08 | 36.48 | 29.92 | 75,754 | 75,860 |
| Immediate repeat | 28 | 2.08 | 1.74 | 2.32 | 1.90 | 117 | 117 |
| Repeat text search | 20 | 23.47 | 18.96 | 30.15 | 25.38 | 1,053 | 1,049 |
| Search after a different session changed | 20 | 22.99 | 23.16 | 37.22 | 41.26 | 149,382 | 223,672 |

Checking the changed session cost about one additional transcript read in this workload. Under concurrent test load, median wall times went from 38.38 to 49.64 ms for repeat search, 36.95 to 43.56 ms for refresh and 52.28 to 51.68 ms for search after another edit. Timing moved in both directions. Repeat search still read about 1 KiB in both series.

The rejected trial used the simulated cache clock to judge the age of real files. Its clock was behind the file timestamps. Repeating the search read a median of 47,412,955 bytes. The final implementation uses elapsed process time anchored to the process start for the short check, and caps future timestamps at observation time.

## Compare with a running desktop

The timings above used the linked fixture at its recorded revision. For the current browser-to-host workflow, build the production desktop once and run the [sidebar profiler](../../scripts/profile-sidebar.mjs) on Linux. This includes IPC, rendering and actual folder switches, so compare new samples only with runs of the same profiler.

```sh
pnpm build
xvfb-run -a node scripts/profile-sidebar.mjs 24 64 8
```
