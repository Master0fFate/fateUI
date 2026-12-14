# Reading live Persistence status

[Raw batches](persistence-reads.json) · [Reproduction test](persistenceReadCost.test.ts.inc) · [180-schedule event replay](sustained.md#live-status-transport)

A user watching a run only needs the current state. Copying every file path, full verification history and original request into that update made the cost grow with project size. The coordinator now reads a small set of fields. The browser receives an even smaller projection.

For **12,000 changed paths** the full run occupied 1,069,922 bytes of UTF-8 JSON. The desktop status occupied **129 bytes** (99.988% less). The median read took 0.355 µs, compared with 795.6 µs for the full copy. This isolates a single read. There is no matching multiplier for overall response time.

| Changed paths | Full → status bytes | Full → status wall time, µs | Full → status CPU, µs |
| ---: | ---: | ---: | ---: |
| 0 | 1,919 → 129 | 14.751 → 0.218 | 14.748 → 0.221 |
| 100 | 10,820 → 129 | 20.094 → 0.360 | 20.099 → 0.361 |
| 12,000 | 1,069,922 → 129 | 795.6 → 0.355 | 795.0 → 0.355 |

## Method

Both paths use the same [runtime](https://github.com/Master0fFate/fateUI/tree/56d289d57b52bebcbeda7c677697bcd38514b82f/src/main/pi/persistence) on linux x64 with Node v24.22.3. A test double supplies the file inventory. The benchmark checks that the projected fields agree with the full read before timing and verifies that the original run stayed unchanged after timing.

After warming each path, the test alternates which path goes first. Each row reports the median per read over 11 batches. It performs 3,000 full reads per batch for 0 and 100 files, 64 for 12,000 files and 70,000 projected reads at each size. Timings use the process CPU counters and the monotonic performance clock. File scanning, provider calls, transport, disk writes, rendering and JSON serialization are excluded. The byte sample uses the active state without an interruption code. Path lengths and interruption details can change the count.

## Reproduce

Run in an installed checkout with the normal test dependencies. The subshell creates a unique temporary spec and deletes only that file on exit.


```sh
(
  set -eu
  spec=$(mktemp tests/v2/persistenceReadCost-XXXXXXXX.test.ts)
  trap 'rm -f -- "$spec"' EXIT
  cp persistence-update/benchmarks/persistenceReadCost.test.ts.inc "$spec"
  node scripts/run-v2-tests.mjs "$spec"
)
```
