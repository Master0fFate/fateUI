# Tool output in a busy chat

[All seven samples](stream-ipc.json) · [Replay script](stream-ipc.mjs) · [Batching](../../src/main/pi/PiEventBatcher.ts) · [Display deadline tests](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/renderer/lib/RuntimeEventBuffer.test.ts)

During a burst the desktop now keeps the latest provisional output for each consecutive run of updates from the same tool. Completion, errors, file attribution, agent references and changes of tool still arrive in order. A first update without a start event keeps its original position and start time. The 32 ms timer starts with the first event. Switching sessions discards the pending preview.

In Reduced and Minimal effects, replacing the last snapshot used to leave a placeholder in the display queue. A burst of 257 updates from one known tool could fill the queue with empty positions and postpone the refresh. Tests now send 1,025 updates and check delivery at the original 64 ms and 200 ms deadlines.

## Results

All figures compare [5582993](https://github.com/Master0fFate/fateUI/commit/55829930bccae9b03731c38a6fa9a73478b21c04) with the revised batcher on Linux x64, Node 24.22.3. Times in milliseconds are medians of seven paired replays, after a warmup, alternating which revision ran first.

| Input | Batches | Encoded bytes | CPU ms | Elapsed ms |
| --- | ---: | ---: | ---: | ---: |
| Pi shell, 3 MiB | 14 → 14 | 885,328 → 885,328 | 67.4 → 58.4 | 23.1 → 19.5 |
| One preview per window, 200 windows | 200 → 200 | 12,820,349 → 12,820,349 | 125.8 → 127.5 | 86.3 → 81.7 |
| 60 previews per window, 20 windows | 400 → 20 | 76,920,752 → 2,500,181 | 597.9 → 62.3 | 563.1 → 27.1 |

The stress case cut encoded volume by 96.7%. The normal shell and steady stream sent the same amount of data. Pi throttles shell output to about one preview every 100 ms. Small timing differences vary between reruns.

## Method

The script runs a real local Pi shell tool with Fate’s capture adapter and normalizer. A child emits 48 blocks of 64 KiB at 25 ms intervals. Both batchers replay the same recorded 32 ms windows. Two synthetic tools supply steady and burst loads using 64,000-character snapshots. Replays verify the start, final result and latest snapshot in each window.

The timer covers batching, JSON encoding, decoding and checks on the resulting messages. It excludes the command itself, normalizing provider data, painting, disk I/O and waiting between windows. UTF-8 JSON size measures the serialized events. Electron uses its own transport, and actual network traffic and disk writes are separate measurements. Server subscribers still receive the original events.

From the repository root with frozen dependencies and the baseline Git object available, run the following command.

```sh
PI_OFFLINE=1 node --expose-gc persistence-update/benchmarks/stream-ipc.mjs
```
