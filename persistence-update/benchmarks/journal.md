# Recovery journal I/O

Fate appends a short record on a lifecycle transition, such as a run starting or settling. A large history used to cause a full read and validation on **each** append. On reopening, an already compacted log above the default threshold was replaced even when every entry was still needed.

The single profile writer now checks file identity, size, change and modification times, and reuses a bounded index of hashed settled IDs after a successful sync. It restores the compaction threshold from the distinct saved executions. It keeps the same JSONL format. A restart, changed file, failed sync or compaction still requires full validation. File systems with coarse timestamps or no usable file identity take the slower path. Explicit reads always validate the file. This assumes one profile writer. Editing the live data files with another program is unsupported.

## Measurements

Medians from three trials on Linux x64, Node 24.22.3 and an overlay filesystem. We compared [af7b4c6](https://github.com/Master0fFate/fateUI/commit/af7b4c66afc26740e9973a3ba95776149666e18a) with the revised [repository](../../src/core/recovery/LifecycleRepository.ts). The fixture uses the actual writer, a synthetic private profile and two synced transitions per turn. The restart case reopens the repository for each turn. The fixture checks the latest status of **every** execution after a fresh read.

| History and workload | Logical bytes read | Logical bytes written | Replacements | CPU time | Wall time |
| --- | ---: | ---: | ---: | ---: | ---: |
| 256 saved, 60 turns | 9,066,000 → 61,240 | 28,860 → 28,860 | 0 → 0 | 377 → 82 ms | 483 → 160 ms |
| 4,096 saved, 60 turns | 119,916,660 → 984,936 | 1,013,916 → 28,980 | 1 → 0 | 3,614 → 139 ms | 3,721 → 239 ms |
| 4,096 saved, 6 restarts | 11,829,124 → 5,916,861 | 5,916,129 → 2,898 | 6 → 0 | 470 → 199 ms | 500 → 209 ms |

For the large continuous run the writer used **99.18% fewer logical read bytes**, **97.14% fewer logical write bytes** and **96.16% less process CPU time**. The elapsed time improved by **15.5×**. In the restart case the journal wrote **99.95% fewer bytes**. Each cold start still reads the file once.

The byte counters cover journal file handles and replacement files. The process counters include runtime overhead. Median Linux `write_bytes` dropped from 1,503,232 to 516,096 in the large continuous run and from 5,947,392 to 49,152 across six reopens. The read cache was warm. These results do not estimate physical drive writes, SSD life, or end-to-end app speed. The seed, final verification, model calls, session files and the rest of application startup are outside the measured interval.

## Reproduction

Run `node persistence-update/benchmarks/journal.mjs` from the repository root with frozen dependencies installed on Linux. For a comparison, run the same [script](journal.mjs) from inside the baseline checkout. [Raw runs](journal.json) include sizes, process I/O and timing for every trial. Timing varies with storage and runner load.

[Recovery tests](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/tests/v2/lifecycleRecovery.test.ts) exercise compaction after the log actually accumulates superseded records, partial writes, same-size corruption, file replacement, failed sync, ambiguous execution, and rejection of settled run reuse.
