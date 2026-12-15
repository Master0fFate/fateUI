# Saving long Persistence runs

[Before](https://github.com/Master0fFate/fateUI/commit/ffeb6df0f70a6997881fa40aea5f5c3a7c0e8b3f) · [After](https://github.com/Master0fFate/fateUI/commit/4d3c2ca36eab2e9afaaf7f7b90eeeb8b0ba06164) · [Raw pairs](beta-verification/checkpoints.json) · [Recovery checks](beta-verification/checkpoint-recovery.json)

**On a long run with 12,000 file fingerprints, the branch used 28.8% fewer process write bytes and 21.5% less CPU across 128 saves.** The shorter task used the same number of storage bytes as before. These changes are on the persistence branch, after the 3.0.0-beta release.

## What changed

Fate still waits for a FULL-synchronous SQLite commit on every save. A checkpoint records a complete document. Between checkpoints Pi Durable records just the changes. A full document may include a large file inventory even when only one new observation has arrived.

The branch retains up to 31 changes smaller than 64 KiB, as in the beta. For a document of at least 64 KiB, it can then retain up to 32 more changes if each is smaller than 2 KiB. A larger change at that point triggers a checkpoint. The additional changes together occupy less than 64 KiB of serialized operations. Replay is bounded by 63 changes and less than 2 MiB of operations, excluding database overhead. The format and synchronization settings are unchanged.

Fate now checks the prepared document size without visiting every tracked property of the mutable draft again for ordinary updates. For a new run or a guarded completion, it still checks the draft before preparing the commit. The message queue, tasks and Persistence also use a single JSON round trip to validate byte size and take a private copy.

## Four paired runs

Each pair used one worker per build and alternated which build ran first. Each worker started six fresh profiles on Linux x64, Node 24.22.3 and Pi Durable 1.10.0. All 6,120 saves went through the production store. Each profile reopened three times. All **144** first reads matched the full expected state.

- The short task started with a single event and advanced counters.
- The long task started with 1,000 events, 256 observations and 256 timeline entries. Each save retired an old observation and timeline entry and added new ones.
- The last task carried the same history plus 12,000 file fingerprints.

### Complete cycles

**128 saves** include the full checkpoint at the end of both policies. Counts below exclude setup and reopening. Build values are medians. Each percentage is the median of four paired changes, so it can differ from a ratio of the two displayed medians.

| Workload | Process write bytes, before → after | Change | Storage bytes, before → after | Change |
| --- | ---: | ---: | ---: | ---: |
| Short | 2,305,176 → 2,305,152 | under 0.1% | 2,818,048 → 2,818,048 | 0% |
| Long | 3,342,584 → 2,886,740 | −13.6% | 3,842,048 → 3,387,392 | −11.8% |
| Long with inventory | 8,975,448 → 6,392,812 | −28.8% | 9,469,952 → 6,897,664 | −27.2% |

| Workload | CPU, ms | Change | Elapsed, ms | Change | 95th percentile save, ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Short | 626 → 498 | −13.4% | 631 → 531 | −2.5% | 10.3 → 7.1 |
| Long | 5,459 → 3,891 | −27.7% | 5,166 → 3,603 | −27.4% | 61.1 → 41.6 |
| Long with inventory | 9,550 → 7,520 | −21.5% | 9,295 → 7,271 | −23.5% | 126.4 → 96.8 |

On both long workloads all four pairs used less CPU and elapsed time. On the short one, only two did. Its paired 95th percentile rose by 1.6% despite the lower median time in the table. This machine was shared and short timings varied substantially.

The process measure is Linux `wchar` from `/proc/self/io`. The storage measure is `write_bytes`. They track different parts of the write path and overlap. Neither tells us how many bytes the SSD controller wrote to flash.

### First read after restarting

A separate set of profiles stopped after **127 saves**, one change before the next full checkpoint. This exposes the longest replay in each policy. Times below cover the first call to load the run after opening the store. The operating system could still cache data.

| Workload | Stored changes | First load, ms | Difference between medians |
| --- | ---: | ---: | ---: |
| Short | 31 → 31 | 2.82 → 2.71 | −0.11 ms |
| Long | 31 → 63 | 6.94 → 9.38 | +2.44 ms |
| Long with inventory | 31 → 63 | 20.95 → 21.62 | +0.67 ms |

The inventory run wrote 51.3% fewer bytes at 127 saves. That excludes the scheduled full save, which is why the headline uses 128 saves.

[Earlier trials](beta-verification/checkpoint-options.json) also tried a fixed interval of 128 on the previous build. At 128 saves the inventory workload fell from 8.96 MB to 3.68 MB of process writes. With the longest replay, the first load rose from 23.4 to 37.3 ms and CPU time across the 127 saves rose from 10.05 to 11.94 seconds. The branch caps replay earlier and restricts the extra changes by size.

### Original 200 KiB task

The [original benchmark](persistence.md) appends 120 events to a task with a large brief and observations. We repeated it on the same two builds in six alternating pairs of three profiles per side. All six pairs wrote less. Median process bytes fell from 2,812,172 to 2,334,712 (−17.0%). Storage bytes fell from 3,289,088 to 2,813,952 (−14.4%).

The first pair took 58.1% longer. We kept it and ran five more. Four of the six pairs finished sooner and one other pair took 5.8% longer. The median paired change was −10.5%. See `task120` in the [raw pairs](beta-verification/checkpoints.json).

## Abrupt exit and the document limit

A separate Linux test stopped the writer process without allowing it to close SQLite or release ownership. A new owner acquired the profile, checked the complete saved state, ran SQLite’s integrity check, saved one change and reopened again. The current and previous builds used the same Pi Durable version. The previous storage source is identical to the [tagged release](https://github.com/Master0fFate/fateUI/tree/v3.0.0-beta/src/core/durable).

| Writer → reader | Last saved revision | Stop point | Changes on reopen → after next save |
| --- | ---: | --- | ---: |
| Branch → branch | 64 | Acknowledged | 63 → 0 |
| Branch → branch | 64 | Preparing revision 65 | 63 → 0 |
| Branch → branch | 65 | Acknowledged | 0 → 1 |
| Beta → branch | 32 | Acknowledged | 31 → 32 |
| Branch → beta | 64 | Acknowledged | 63 → 0 |

All five cases recovered exactly. A process exit cannot reproduce every power or hardware fault. The cross-read checks apply to these two builds with schema 3. Keep a backup before moving a pre-3.0.0 profile to schema 3.

One more profile held 33,400,000 bytes of briefs. Fate rejected a 1,069,275-byte state update because the combined document would exceed 32 MiB. The previous state survived immediately and on reopening. A smaller change succeeded at the same revision.

## Repeat the measurements

Install the frozen dependencies in each trusted checkout. Run the current [persistence.sh](persistence.sh) by absolute path from each checkout to compare identical [checkpoint workloads](checkpoints.ts). The runner bundles the selected checkout’s source and removes the temporary output. Use a quiet Linux host with local storage and alternate the order per pair.

```sh
bash /path/to/persistence-update/benchmarks/persistence.sh checkpoints
bash /path/to/persistence-update/benchmarks/persistence.sh writes
```

The first command emits six `ROLLING_SAVES` records. The second emits `PERSISTENCE_STORAGE` with three trials. The [crash test](checkpoint-recovery.mjs) builds each store in a temporary directory and terminates five disposable child processes. Use the beta checkout first and the branch checkout second.

```sh
node /path/to/persistence-update/benchmarks/checkpoint-recovery.mjs /path/to/beta /path/to/branch
```
