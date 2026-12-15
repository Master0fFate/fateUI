# Disk checks on the Persistence beta

[All 19 cases](packaged-disk.json) · [Measurement code](disk/) · [Earlier comparisons](disk-writes.md) · [Long-running work](sustained.md)

**An 8-byte update added 8 log bytes.** On both storage backends 30 small updates to an existing 8 MiB log wrote 240 additional log bytes. A 245 MiB line triggered the 16 MiB capture limit. Three desktop idle tests recorded zero writes to Fate data or Pi session files.

These results cover the [Linux x64 installer build](https://github.com/Master0fFate/fateUI/actions/runs/49213517104) from [`56d289d`](https://github.com/Master0fFate/fateUI/commit/56d289d57b52bebcbeda7c677697bcd38514b82f). We checked the GitHub archive digest and ran the binary unpacked from the DEB. The web tests used a separate [locally built host](https://github.com/Master0fFate/fateUI/commit/56d289d57b52bebcbeda7c677697bcd38514b82f). The package digest below identifies the tested build. Use the published SHA256SUMS to check a release download.

Tested DEB SHA-256 `ada5eb7ee44de9a8f8c0c97b646cb9dce3cc9a9f0c224bd4113c391a7ead6c09`.

## Command output

Each burst was followed by an 8-byte line once a second. The first five cases verified each append, the total file size and the absence of session or recovery writes in the update window.

| Test | Initial bytes | Updates | Log write calls | Total log bytes |
| --- | ---: | ---: | ---: | ---: |
| Pi Durable · 200 KiB | 204,800 | 10 | 11 | 204,880 |
| JSON · 200 KiB | 204,800 | 8 | 9 | 204,864 |
| JSON · 2 MiB | 2,097,152 | 5 | 6 | 2,097,192 |
| Pi Durable · 8 MiB | 8,388,608 | 30 | 34 | 8,388,848 |
| JSON · 8 MiB | 8,388,608 | 30 | 42 | 8,388,848 |
| Pi Durable · one oversized line | 256,901,120 | 5 | 9 | 16,777,134 |
| JSON · one oversized line | 256,901,120 | 5 | 8 | 16,777,134 |
| Pi Durable · short inline result | 8,192 | 5 | 0 | 0 |
| JSON · short inline result | 8,192 | 5 | 0 | 0 |
| Pi Durable · interactive terminal | 204,800 | 8 | 0 | 0 |
| JSON · interactive terminal | 204,800 | 8 | 0 | 0 |

Both oversized tests returned partial results with the last update and the number of omitted bytes. Use explicit redirection if the complete output matters. A short tool result stays in the conversation. The interactive terminal created no shell capture file.

In a browser, each storage backend saved a single complete 204,880-byte reply. The host wrote no files while the ten fragments arrived. The traces include writes for dispatch and completion outside that interval.

The [Windows job](https://github.com/Master0fFate/fateUI/actions/runs/49212327481/job/151394671110) also passed the [installed SDK stream test](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/BashOutputCapture.test.ts). It fed the 200 KiB burst and ten small chunks into the tool and checked that one stream wrote exactly 204,880 bytes. The table above uses timed Linux process traces. Windows did not run strace.

## Idle

| Window | Samples at one-second intervals | Fate / Pi data bytes | Process write bytes | Cancelled bytes |
| --- | ---: | ---: | ---: | ---: |
| Home | 130 | 0 | 49,152 | 4,096 |
| Durable chat | 130 | 0 | 45,056 | 0 |
| Legacy chat | 130 | 0 | 36,864 | 0 |
| Observer host | 150 | 0 | 0 | 0 |
| Host during a control lease and expiry | 150 | 0 | 0 | 0 |

Chromium maintained its own profile and temporary files. The web rows cover the host process. The lease test claimed control, let it expire while idle, then reclaimed and released it after measurement. The JSON records browser profile writes separately. The Durable databases used 4,096-byte pages and write-ahead logging.

## Full histories

- Usage started at 20,000 entries. Across 32 new entries it replaced the file once, wrote 3,549,600 bytes and kept 19,719 entries.
- Attestations started at 4,096 entries. Across 32 new entries it replaced the file once, wrote 1,836,928 bytes and kept 4,063 entries.

## Reproduce

The original test profiles supplied only part of the settings file, so the loader could choose defaults. The scripts now specify the required fields and use normal motion. A [subsequent Linux build](https://github.com/Master0fFate/fateUI/actions/runs/49222021415/job/151425742441) repeated the 200 KiB, 8 MiB and 245 MiB cases with those profiles on both backends. The command log byte totals matched the table above. Both 150-second host sessions again recorded zero process write bytes.

Use Linux with strace, Xvfb and a trusted build. Install the frozen dependencies and build the web client and CLI as described in the [disk test guide](disk-writes.md#how-to-reproduce). Set FATE_DESKTOP to the absolute path of the extracted executable.

```sh
probe=persistence-update/benchmarks/disk/measure.py
for c in stream-native stream-legacy medium long-native long-legacy large-line-native large-line small-native small terminal-native terminal idle-native idle-legacy home; do
  xvfb-run -a python3 -B "$probe" --desktop "$FATE_DESKTOP" --case "$c" --idle 130
done
for c in ledgers chat-native chat-legacy web-observer web-controller; do
  python3 -B "$probe" --case "$c"
done
```

Each test uses an isolated profile and synthetic local data. The process counters and the bytes sent through file write calls measure different things. Filesystem caching, mappings and controller behavior affect what reaches a drive. The test does not measure physical NAND writes, a full day of activity or Windows and macOS disk behavior.
