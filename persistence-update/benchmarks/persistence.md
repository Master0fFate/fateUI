# Persistence write benchmark

These numbers cover the first version with bounded changes in 3.0.0-beta. The [follow-up measurements](checkpoints.md) cover the new policy on the persistence branch, including CPU time, save latency, recovery and a repeat of this 200 KiB task.

Saving a new event used to checkpoint the entire run document. With Pi Durable deltas, the same 120 commits requested **90.85% fewer bytes** at the process boundary. Each acknowledged update still committed synchronously. All six profiles reopened with the expected objective, counters, evidence and timeline.

| Linux median of three trials | Full checkpoints | Bounded deltas | Reduction |
| --- | ---: | ---: | ---: |
| Process writes, bytes | 30,743,976 | 2,812,208 | 90.85% |
| Kernel storage writes, bytes | 31,244,288 | 3,289,088 | 89.47% |
| Elapsed, ms | 1,839 | 1,502 | 18.33% |

[Raw trials](persistence.json) · [Workload](persistence.ts) · [Runner](persistence.sh)

## Workload

Each isolated local profile starts with a 100 KiB brief and 25 evidence records of 4 KiB each. Every update appends an eight-byte event summary with its envelope, adds eight tokens, advances the timestamp by one second and saves against the expected revision. The test runs the updates back to back. There is no one-second background save.

The counters come from `/proc/self/io` in the test worker. `wchar` includes system calls issued by that process. `write_bytes` is kernel accounting for storage writes. Neither measures physical NAND wear. Filesystem, SQLite and device behavior affect the totals. The window excludes initial seeding, shutdown and subsequent read-back. The read-back checks the entire state. The original source brief is saved separately in both builds.

## Bound

The initial state and clears use full checkpoints. In the beta a new base replaces up to 31 small deltas, or appears earlier if the next operations reach 64 KiB. At the end of the fixture, the beta held one base and 24 deltas. The branch held one base and 56 deltas on this task. The extra changes must each fit under 2 KiB, and replay ends at 63 changes. Atomic SQLite transactions and revision guards remain in force. Legacy JSON profiles continue to write a snapshot when a run changes.

## Reproduce

On Linux, install the frozen dependencies in each checkout. Run the current script by absolute path from the checkout under measurement.

```sh
bash persistence-update/benchmarks/persistence.sh
```

For the baseline, switch a separate checkout to `6d6153664f20e1422c50b2e703fa53201bc1eade`, install its frozen dependencies and run the same script by absolute path from that checkout. The runner uses each build's own fixture and store and removes only its temporary test file. Compare the three records after `PERSISTENCE_STORAGE=`. Use a quiet machine and the same filesystem for both runs.
