# Disk writes under live output and at idle

[Offline charts](disk-writes.html) · [Measured bytes](disk-writes.json) · [Linux runner](disk/measure.py) · [QA record](../qa/storage.md)

**An 8-byte update added 8 bytes to Fate UI’s task log.** Once the command printed 200 KiB, ten more updates added exactly 80 bytes. The old and new builds both appended. These Linux runs showed no full-log rewrite or one-second idle flush.

Three other sources of unnecessary writes did show up. The new build caps automatic shell logs, skips redundant recovery snapshots and trims full history files in batches. The measurements compare the [visual QA build](https://github.com/Master0fFate/fateUI/commit/420e08044db9de3f176d9468fec8412cc35b139a) with [the build after the storage and host fixes](https://github.com/Master0fFate/fateUI/commit/f9ff320307b9cc16525244a01ed59068e744b529). The screenshot gallery uses an earlier baseline for the design comparison.

## Live output

A local model fixture requested the real Bash tool inside packaged Electron. A Node process printed one long line, emitted eight bytes per second and exited. The fixture waited for the tool result and final chat response. The terminal case ran through the integrated shell instead, in 64-byte rows.

| Workload | Before | After | What was counted |
| --- | ---: | ---: | --- |
| 200 KiB + 10 updates, native durable | 204,880 B | 204,880 B | Entire temporary log |
| 200 KiB + 8 updates, legacy JSON | 204,864 B | 204,864 B | Entire temporary log |
| Crash recovery, native durable | 14 writes · 4,300 B | 2 writes · 616 B | Entire 10-update command, including setup and settling |
| Recovery during just those updates | 3,377 B | 0 B | From 500 ms before the first update to 500 ms after the last |
| 245 MiB + 5 updates | 256,901,160 B | 16,777,134 B | Entire temporary log, **93.47% fewer bytes** |
| Manual terminal, 200 KiB + 8 updates | 0 B | 0 B | Automatic task logs |

Two extra controls on the new build confirmed that 8 KiB plus 40 bytes stayed out of temporary logs, while 2 MiB plus 40 bytes wrote exactly 2,097,192 bytes. Small results still enter the conversation. The giant-line test generated a finite stream with backpressure, without creating a huge input file or running a recursive search.

### Streamed assistant replies

A browser sent a prompt through the packaged host to a loopback model fixture. The fixture streamed 200 KiB of text and ten more eight-byte chunks. On both storage modes, the session ended with exactly one assistant message containing **204,880 bytes**, checked byte-for-byte. The host wrote zero file bytes during the ten updates. In the first run, each complete turn wrote 230,752 transcript bytes including the system and user messages, plus 2,859 bytes for the command journal, lifecycle and usage. Those totals include admission and completion. The temporary workspace path is part of the transcript and recovery snapshot, so the byte totals can vary slightly across runs.

### What changes for users

- **Agent shell** keeps at most 16 MiB per command in the automatic temporary log. After overflow it saves the beginning, an omitted-byte marker and a rolling tail. The tool reports a partial log, preserves the exit status and keeps draining output. The 245 MiB test checked both the marker and the last update. For a larger complete log, redirect to a file you control. The cap leaves command-created files, manual shells and other commands independent. Repeated commands can create multiple temporary files.
- **Crash recovery** still checkpoints project, session, permissions, running tool and queue changes. A changing clock or event cursor alone no longer replaces the file. The in-memory cursor stays current. Crash recovery reopens the session and does not replay from that cursor.
- **History** removes a small batch of the oldest entries when an existing row or byte ceiling is crossed. This can shorten the history available for Usage and Rewind. At the row limit a trim keeps 19,688 of 20,000 usage rows or 4,032 of 4,096 mutation records. The existing byte and age limits still apply.

## Full histories

Each production ledger started at its real row ceiling, then received 32 valid synthetic rows. The trace excludes the initial seed and includes appends, replacements and staging files. The check verified the newest 32 rows in order and matched JavaScript byte counters against the system calls.

| History | Incoming | Bytes before | Bytes after | Full replacements |
| --- | ---: | ---: | ---: | ---: |
| Usage | 5,760 B | 115,200,000 | 3,549,600 | 32 → 1 |
| File mutations | 14,464 B | 59,259,008 | 1,836,928 | 32 → 1 |
| Combined | 20,224 B | 174,459,008 | 5,386,528 | 64 → 2 |

This is a **96.91% reduction** for this full-history workload. An ordinary append below the limits was already cheap. The first overflow still pays for an atomic replacement. Neither percentage describes a whole-machine speedup or an estimate of SSD life.

## Idle behavior

The Home run stayed on the opening screen. Both desktop workspace runs opened a real Git project, completed a chat and settled for 15 seconds. The web runs used an authenticated, loopback-only browser with a new host profile and a 10-second settle. Each sample was at least a second apart. Desktop storage figures include the main process and Electron children. Web storage figures cover the host process. The browser has separate cache writes.

| Updated build | Observed | Fate / Pi file writes | Chromium file writes | Linux process write_bytes |
| --- | ---: | ---: | ---: | ---: |
| Desktop · Home | 640.6 s | 0 B | 26,955 B | 90,112 B |
| Desktop · legacy JSON | 314.0 s | 0 B | 27,108 B | 86,016 B |
| Desktop · native durable | 317.9 s | 0 B | 26,220 B | 65,536 B |
| Web host · observer, legacy JSON | 150.6 s | 0 B | 84,932 B | 0 B |
| Web host · control lease, native durable | 150.7 s | 0 B | 84,926 B | 0 B |

The old desktop also wrote zero Fate / Pi bytes during two shorter 123-second idle runs. Both native profiles used a **4,096-byte** SQLite page size with WAL enabled. No durable database, session, usage, recovery or summary writes appeared during the measured idle intervals. Logging in, finishing work, claiming or releasing control and shutting down happen outside those intervals. The controller became an observer when the normal lease expired and could reclaim and release control without signing in again.

## Repeat check

The second run reproduced the log byte totals, 14 to 2 recovery replacements, both full-history totals, zero idle data-file writes and byte-exact streamed replies. The [JSON record](disk-writes.json) separates the first measurements in `cases` from the reruns in `repeat`. The additional `controlRun` uses the longer temporary directory path from the self-cleaning runner.

## How to reproduce

Use a trusted Linux x86-64 checkout with frozen dependencies, a packaged desktop build and the web and CLI bundles. The recorded environment used Node 24.22.3, pnpm 12.14.0, Pi 1.10.0, Electron 43.6.0, Chromium 156.0.8078.79, Python 3.12 and strace 6.13. The runner needs `/usr/bin/git`, `/usr/bin/chromium`, a local display or Xvfb, and permission to trace its own children. No live model account is required.

```sh
# From the project root, after building the release/linux-unpacked desktop
pnpm build:cli
pnpm build:web
runner=persistence-update/benchmarks/disk/measure.py
xvfb-run -a python3 -B "$runner" --case stream-native
xvfb-run -a python3 -B "$runner" > /tmp/fate-write-results.json
xvfb-run -a python3 -B "$runner" --case home --idle 600
```

The default run includes both desktop storage modes, the manual shell, the two web idle cases and both streamed chat cases, the giant line and both ledgers. It can take about 20 minutes. Pass `--desktop` or `--cli` to select other local builds. To compare the older build, keep this runner outside the old checkout, run it from that checkout and pass `--before`. That mode measures the old limits, uses shorter idle periods and omits the fresh web cases that failed before the session ID fix. The runner creates private temporary profiles, traces only its children and removes its scratch directory after each case.

### A short manual check on another OS

In a disposable project, have the agent run `node persistence-update/benchmarks/disk/produce.cjs 200 10` with its shell tool. The generator runs for about 11 seconds and prints 204,880 bytes in total. Observe file-write events for the temporary `pi-bash-*.log` using your platform’s file activity monitor. Each tick should add eight bytes. Checking final size alone cannot detect repeated replacement of an equally sized file. A manual terminal exercises a different path.

### Reading the evidence

- `fileGroups` sums successful write and writev calls and their positional equivalents by file group. The trace follows the process tree and joins interrupted calls. The web browser profile is counted separately. IPC pipes, network traffic and the profiler’s own logs are excluded. `lastWrites` lists elapsed milliseconds since the first log write paired with bytes written.
- `procWriteBytes` is the change in Linux `/proc/PID/io` storage charges. Block allocation, shared files, caching, cancellations and filesystem behavior affect it. `procCancelledWriteBytes` is recorded separately. Do not add these counters to the file-write totals. Timings inside traced workloads include instrumentation overhead.
- The tests ran on Linux with an overlay filesystem, isolated workspaces and synthetic provider replies. They cannot establish physical NAND writes, lifetime TBW, behavior on Windows or macOS, multi-day rates, or the behavior of third-party extensions, arbitrary commands and real remote providers. Memory-mapped writes and filesystem metadata can fall outside the system-call totals. The measurements cover Fate UI only.
