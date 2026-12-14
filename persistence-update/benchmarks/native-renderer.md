# Streaming a 600-message conversation

[All timing samples](native-renderer.json) · [Profiling script](../../scripts/profile-live-renderer.mjs) · [Native runners](../../.github/workflows/performance.yml)

Each test starts Electron, loads 600 history messages and sends 6,000 assistant deltas with up to 600 tool updates. The reader scrolls back during the stream. Each trial has to reach all 603 visible timeline entries, find the final reply after scrolling to the end and report zero console errors. This exercises the real desktop renderer and IPC with a local provider fixture.

**The stream finished sooner in 65 of 72 comparisons across batches 7–12.** Each comparison pairs two medians on one machine in one effects mode. With Full effects, all 24 comparisons improved. The median reduction was 13.1%, ranging from 1.2% to 44.1%.

Across the three modes, time spent in JavaScript fell in 70 comparisons, with a median drop of 26.0%. The retained JavaScript heap fell in all 72, by a median of 2.5%. Style recalculation took longer in 44 comparisons. The median working set grew 0.2%. These tests support faster streaming in most cases. Overall system memory varied.

[Batch 12](https://github.com/Master0fFate/fateUI/actions/runs/49215720282) finished sooner in 11 of 12 comparisons. With Full effects the median fell from 975 to 881 ms on Linux, 991 to 850 ms on Windows, 1,205 to 907 ms on Apple Silicon and 1,506 to 1,067 ms on Intel Mac.

**Intel Mac with Minimal effects regressed in the last three batches.** Elapsed time rose 16.5% in batch 10, 0.2% in batch 11 and 6.0% in batch 12 (1,044.57 to 1,107.43 ms). The earlier three batches in that mode were faster. Keep this configuration in regression checks.

## How smooth was it?

The Windows Minimal results warranted another look. The reported 95th percentile rose from 15.8 to 40.4 ms in batch 8 and from 15.8 to 46.9 ms in batch 9. The later measurements covered only about 50–60 frames per run on Windows. One long interval near the cutoff can change that percentile considerably.

[Raw frame intervals](frame-intervals.json) cover batches 10–12. The original profiler counted an offset from script startup to the first animation timestamp as an interval. That offset was negative in 24 of 72 runs in batch 10. Removing it changed 14 individual 95th percentiles. The historical tables retain the original outputs. The interval file separates those 72 offsets and includes the corrected percentiles. Batches 1–9 lack individual intervals, so treat their frame values as estimates.

In batch 12, **137 of 1,575** intervals exceeded 50 ms before the changes, compared with **86 of 1,654** afterward. Windows Minimal had three such intervals on each build and its median 95th percentile fell from 46.8 to 31.3 ms. Intel Mac Minimal rose from 14 of 91 to 19 of 94 and its median 95th percentile increased from 65.8 to 67.6 ms. Short trials on shared runners cannot establish a stable frame rate.

## Why we kept measuring

After scoping the style rules, five batches improved wall time in 50 of 60 comparisons and script time in 53. Apple Silicon with Minimal effects was slower in four of those five batches. In batch 6 the extra wall time was 15%. A profile pointed to a layout read inside the render path of the composer. The resize handle now obtains its accessible range on a size change or keyboard action. Streaming text no longer asks the browser to measure the composer on every render.

A [separate Linux trace](composer-layout.json) counted size requests during the stream. Across six runs per version, each of the form, workspace and text area went from **14 reads to 2**. Median style recalculations went from 39 to 33.5. Total time in the measured calls fell from 6.65 to 1.35 ms. Overall wall time in this instrumented test rose from 1,289 to 1,352 ms. The counts identify the work we removed. The native comparisons below measure the whole application against the original release.

We also tried skipping frame scheduling and enlarging the streaming queue. The three Linux medians were within 1% of each other. Skipping scheduling made the 95th percentile frame interval worse, from 33 to 50 ms. We kept the existing schedule and queue size.

## What the numbers mean

The tables show medians in milliseconds unless a heading says otherwise. Wall time includes a fixed 500 ms settling interval. Script and style are Chromium main-thread timings. They exclude work in the other processes. Frame gap is the median of each trial’s 95th percentile animation-frame interval. A lower gap usually feels smoother. Large scheduling pauses on shared runners can dominate the result.

Working set sums the processes reported by Electron and can double-count shared pages. Retained heap is the renderer’s JavaScript heap after two idle seconds and forced garbage collection. Both are in MiB. Compare each change on its own runner. Hardware and scheduling can differ across batches.

## What changed after the first run

The first comparison found higher style costs in all 12 platform and effects combinations. A Chromium trace showed chat edits invalidating unrelated settings and sidebar selectors. Loading the first message also added a global highlight rule that restyled the window. The fix uses sibling selectors for the controls that actually depend on one another and registers the highlight on the first desktop paint.

The local experiment used seven runs per stage on Linux with Full effects, from [0fc86a0](https://github.com/Master0fFate/fateUI/commit/0fc86a075dc8107d9a69d2f4a1d3ec657ce6bd78) through [aded8e3](https://github.com/Master0fFate/fateUI/commit/aded8e3b6a788952209d5879d2ba5db48c956b00). Each stage also had a separate instrumented trace. Tracing changes timing, so the trace contributes counts only.

| Stage | Style | Script | Wall | Frame gap | Selector attempts | Rule changes¹ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Original selectors | 91.1 | 252.2 | 1182.1 | 50.0 | 1,214,929 | 395 |
| Scoped selectors | 76.4 | 253.7 | 1128.2 | 50.0 | 684,438 | 395 |
| Scoped + early highlight | 58.0 | 271.6 | 1161.7 | 50.0 | 558,933 | 0 |

¹ Style recalculation records whose reason was “Style rule change”. Scheduled invalidations from the relational selector `:has()` fell from 189 in the first trace to zero in the last. Local style time fell 36%. Local script time increased 8%, and total time fell just 2%.

## Native comparison 12

[Run 49215720282](https://github.com/Master0fFate/fateUI/actions/runs/49215720282) · [2f0ba83](https://github.com/Master0fFate/fateUI/commit/2f0ba8360bb6236bf1603fcac19c322f808b946c) → [56d289d](https://github.com/Master0fFate/fateUI/commit/56d289d57b52bebcbeda7c677697bcd38514b82f) · three runs of each revision on each platform in each mode

| Platform and effects | Wall | Script | Style | Frame gap | Working set | Heap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Windows x64 · Full | 990.9 → 850.0 | 217.2 → 125.8 | 40.9 → 28.4 | 47.0 → 31.2 | 511.9 → 510.8 | 18.2 → 17.1 |
| Windows x64 · Reduced | 898.2 → 806.6 | 171.0 → 111.1 | 33.8 → 24.2 | 31.3 → 31.2 | 497.8 → 505.3 | 18.2 → 17.1 |
| Windows x64 · Minimal | 902.4 → 841.3 | 172.6 → 127.5 | 34.9 → 27.4 | 46.8 → 31.3 | 507.3 → 502.1 | 18.2 → 17.2 |
| Mac ARM · Full | 1204.5 → 907.4 | 279.9 → 148.6 | 24.6 → 35.4 | 165.1 → 33.3 | 540.6 → 551.8 | 18.3 → 17.4 |
| Mac ARM · Reduced | 964.3 → 946.9 | 236.6 → 156.9 | 26.3 → 27.4 | 83.0 → 33.4 | 549.2 → 541.0 | 18.4 → 17.3 |
| Mac ARM · Minimal | 1002.0 → 967.9 | 204.2 → 178.7 | 23.0 → 41.2 | 83.1 → 34.9 | 549.2 → 550.2 | 18.5 → 17.4 |
| Mac Intel · Full | 1505.8 → 1066.7 | 441.5 → 217.2 | 53.8 → 48.1 | 131.2 → 66.4 | 462.8 → 469.4 | 18.3 → 17.4 |
| Mac Intel · Reduced | 1140.0 → 1023.4 | 223.9 → 186.7 | 30.9 → 38.4 | 67.6 → 66.0 | 474.1 → 468.7 | 18.6 → 17.4 |
| Mac Intel · Minimal | 1044.6 → 1107.4 | 229.9 → 251.5 | 31.8 → 47.6 | 65.8 → 67.6 | 464.4 → 457.0 | 18.6 → 17.3 |
| Linux x64 · Full | 975.0 → 881.2 | 229.3 → 152.5 | 29.0 → 36.0 | 50.0 → 33.3 | 695.6 → 682.9 | 18.4 → 17.4 |
| Linux x64 · Reduced | 943.0 → 892.4 | 210.2 → 156.3 | 35.4 → 36.7 | 50.0 → 33.3 | 679.6 → 680.3 | 18.4 → 17.4 |
| Linux x64 · Minimal | 944.6 → 879.7 | 212.0 → 168.2 | 35.9 → 39.4 | 50.0 → 33.3 | 679.2 → 678.6 | 18.4 → 17.4 |

## Native comparison 11

[Run 49201017823](https://github.com/Master0fFate/fateUI/actions/runs/49201017823) · [2f0ba83](https://github.com/Master0fFate/fateUI/commit/2f0ba8360bb6236bf1603fcac19c322f808b946c) → [b196be3](https://github.com/Master0fFate/fateUI/commit/b196be38c650cac107f3df8160978b0dc9df8c8c) · three runs of each revision on each platform in each mode

| Platform and effects | Wall | Script | Style | Frame gap | Working set | Heap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Windows x64 · Full | 911.5 → 789.5 | 184.0 → 90.7 | 32.5 → 22.8 | 46.8 → 15.7 | 516.1 → 515.2 | 18.2 → 17.7 |
| Windows x64 · Reduced | 833.5 → 829.8 | 141.6 → 100.9 | 28.8 → 22.7 | 31.2 → 31.2 | 507.8 → 508.7 | 18.2 → 18.0 |
| Windows x64 · Minimal | 847.5 → 797.6 | 141.2 → 99.4 | 27.6 → 23.7 | 31.3 → 31.2 | 502.7 → 509.2 | 18.2 → 17.9 |
| Mac ARM · Full | 1712.8 → 983.0 | 356.7 → 196.3 | 39.3 → 40.1 | 332.4 → 33.9 | 533.5 → 555.5 | 18.3 → 18.0 |
| Mac ARM · Reduced | 953.2 → 953.3 | 179.2 → 165.4 | 23.0 → 39.1 | 67.6 → 35.1 | 550.2 → 553.7 | 18.4 → 18.0 |
| Mac ARM · Minimal | 1024.8 → 859.3 | 198.4 → 110.7 | 38.8 → 24.2 | 67.0 → 33.9 | 556.4 → 554.2 | 18.5 → 18.1 |
| Mac Intel · Full | 1644.7 → 1088.0 | 586.8 → 258.3 | 81.6 → 56.3 | 127.5 → 67.3 | 468.6 → 462.8 | 18.3 → 17.9 |
| Mac Intel · Reduced | 1260.8 → 1039.0 | 406.7 → 214.2 | 46.4 → 45.3 | 99.7 → 65.5 | 456.4 → 465.8 | 18.2 → 17.9 |
| Mac Intel · Minimal | 1126.2 → 1128.6 | 262.5 → 212.8 | 41.8 → 50.4 | 67.0 → 67.1 | 453.5 → 470.1 | 18.2 → 17.9 |
| Linux x64 · Full | 1015.9 → 931.5 | 257.2 → 187.3 | 31.6 → 44.5 | 66.5 → 33.3 | 695.6 → 681.1 | 18.4 → 18.0 |
| Linux x64 · Reduced | 991.7 → 910.7 | 236.9 → 180.4 | 36.7 → 42.1 | 50.0 → 33.4 | 676.8 → 678.3 | 18.4 → 17.9 |
| Linux x64 · Minimal | 985.9 → 913.5 | 229.3 → 179.9 | 35.4 → 43.9 | 50.0 → 33.3 | 680.3 → 679.6 | 18.4 → 17.9 |

## Native comparison 10

[Run 49200240764](https://github.com/Master0fFate/fateUI/actions/runs/49200240764) · [2f0ba83](https://github.com/Master0fFate/fateUI/commit/2f0ba8360bb6236bf1603fcac19c322f808b946c) → [0aa7fcb](https://github.com/Master0fFate/fateUI/commit/0aa7fcb592cc641e093b60b0e617084d40f11bbb) · three runs of each revision on each platform in each mode

| Platform and effects | Wall | Script | Style | Frame gap | Working set | Heap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Windows x64 · Full | 1044.4 → 963.1 | 252.1 → 186.1 | 48.0 → 43.6 | 46.9 → 31.3 | 493.5 → 500.4 | 18.1 → 17.7 |
| Windows x64 · Reduced | 1009.4 → 957.5 | 226.6 → 190.3 | 42.6 → 41.9 | 62.5 → 31.3 | 493.2 → 493.1 | 18.1 → 17.7 |
| Windows x64 · Minimal | 1007.3 → 957.0 | 231.5 → 193.3 | 42.5 → 42.9 | 46.8 → 31.3 | 499.4 → 494.8 | 18.1 → 17.7 |
| Mac ARM · Full | 1231.8 → 1024.4 | 262.5 → 209.7 | 28.6 → 51.6 | 146.4 → 50.0 | 540.5 → 554.7 | 18.3 → 18.0 |
| Mac ARM · Reduced | 1002.4 → 961.0 | 200.0 → 192.6 | 28.9 → 43.2 | 81.6 → 50.9 | 548.6 → 553.6 | 18.4 → 17.9 |
| Mac ARM · Minimal | 998.6 → 1069.8 | 225.0 → 206.0 | 30.1 → 44.0 | 65.9 → 66.5 | 547.1 → 549.8 | 18.4 → 18.0 |
| Mac Intel · Full | 1294.6 → 1020.0 | 361.8 → 198.5 | 57.5 → 47.8 | 99.7 → 63.2 | 460.9 → 459.3 | 18.2 → 17.9 |
| Mac Intel · Reduced | 1134.2 → 1092.9 | 281.3 → 243.0 | 39.1 → 55.2 | 66.9 → 66.7 | 462.5 → 465.7 | 18.4 → 17.9 |
| Mac Intel · Minimal | 984.9 → 1147.6 | 174.6 → 228.4 | 28.3 → 43.8 | 66.5 → 67.9 | 469.6 → 468.7 | 18.6 → 17.9 |
| Linux x64 · Full | 836.1 → 794.1 | 153.5 → 100.3 | 20.7 → 25.0 | 33.3 → 16.8 | 717.8 → 691.9 | 18.4 → 18.1 |
| Linux x64 · Reduced | 826.4 → 784.1 | 136.1 → 100.3 | 20.2 → 24.3 | 33.4 → 16.8 | 681.4 → 687.6 | 18.4 → 17.9 |
| Linux x64 · Minimal | 861.0 → 785.6 | 124.4 → 94.2 | 21.1 → 21.3 | 33.3 → 16.8 | 682.6 → 696.7 | 18.4 → 18.1 |

## Native comparison 9

[Run 49197936965](https://github.com/Master0fFate/fateUI/actions/runs/49197936965) · [2f0ba83](https://github.com/Master0fFate/fateUI/commit/2f0ba8360bb6236bf1603fcac19c322f808b946c) → [cec05a2](https://github.com/Master0fFate/fateUI/commit/cec05a264ddb3173a320b92f54b83b46b6181a2c) · three runs of each revision on each platform in each mode

| Platform and effects | Wall | Script | Style | Frame gap | Working set | Heap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Windows x64 · Full | 1020.1 → 971.5 | 239.4 → 187.5 | 44.1 → 44.3 | 46.9 → 46.9 | 489.4 → 505.4 | 18.1 → 17.7 |
| Windows x64 · Reduced | 996.8 → 946.2 | 226.7 → 179.1 | 42.5 → 42.7 | 46.8 → 46.9 | 493.2 → 497.7 | 18.1 → 17.7 |
| Windows x64 · Minimal | 999.3 → 950.1 | 220.9 → 175.9 | 43.1 → 40.7 | 15.8 → 46.9 | 492.6 → 501.3 | 18.1 → 17.7 |
| Mac ARM · Full | 1101.6 → 1039.2 | 231.1 → 192.5 | 23.5 → 44.2 | 116.1 → 49.2 | 546.3 → 552.4 | 18.3 → 18.0 |
| Mac ARM · Reduced | 976.9 → 995.9 | 179.7 → 178.2 | 24.9 → 36.0 | 66.3 → 66.6 | 551.2 → 554.0 | 18.4 → 17.9 |
| Mac ARM · Minimal | 1098.1 → 1079.9 | 245.2 → 199.3 | 53.3 → 48.8 | 68.7 → 48.9 | 549.6 → 554.8 | 18.4 → 18.0 |
| Mac Intel · Full | 2330.7 → 1303.8 | 636.7 → 331.5 | 108.8 → 86.2 | 150.4 → 100.2 | 462.6 → 457.4 | 18.3 → 17.8 |
| Mac Intel · Reduced | 1524.4 → 1382.8 | 486.6 → 360.2 | 73.0 → 82.3 | 101.7 → 101.2 | 458.8 → 453.7 | 18.4 → 17.9 |
| Mac Intel · Minimal | 2277.5 → 1287.3 | 627.0 → 314.7 | 101.0 → 69.8 | 185.8 → 67.5 | 460.6 → 458.0 | 18.4 → 17.9 |
| Linux x64 · Full | 1080.0 → 946.9 | 281.4 → 187.0 | 38.9 → 47.2 | 66.6 → 33.3 | 684.4 → 682.5 | 18.4 → 18.0 |
| Linux x64 · Reduced | 989.2 → 927.7 | 240.6 → 194.4 | 37.0 → 41.7 | 50.0 → 33.3 | 676.1 → 676.3 | 18.4 → 17.9 |
| Linux x64 · Minimal | 1001.9 → 931.5 | 241.9 → 190.2 | 37.3 → 45.2 | 50.1 → 33.3 | 677.0 → 678.8 | 18.4 → 17.9 |

## Native comparison 8

[Run 49192008571](https://github.com/Master0fFate/fateUI/actions/runs/49192008571) · [2f0ba83](https://github.com/Master0fFate/fateUI/commit/2f0ba8360bb6236bf1603fcac19c322f808b946c) → [686c26f](https://github.com/Master0fFate/fateUI/commit/686c26ffcaf7fb2cf808da225dcb37a8709b02d9) · three runs of each revision on each platform in each mode

| Platform and effects | Wall | Script | Style | Frame gap | Working set | Heap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Windows x64 · Full | 1053.8 → 985.5 | 256.8 → 189.0 | 49.0 → 45.0 | 31.3 → 46.9 | 485.3 → 502.7 | 18.1 → 17.7 |
| Windows x64 · Reduced | 1018.1 → 957.9 | 231.9 → 192.7 | 42.8 → 39.4 | 62.4 → 46.9 | 492.4 → 496.2 | 18.1 → 17.7 |
| Windows x64 · Minimal | 1027.2 → 953.2 | 243.8 → 188.2 | 44.6 → 41.9 | 15.8 → 40.4 | 501.2 → 500.3 | 18.1 → 17.7 |
| Mac ARM · Full | 1538.6 → 1149.2 | 358.3 → 261.8 | 36.7 → 58.8 | 383.5 → 51.0 | 541.2 → 553.3 | 18.3 → 17.9 |
| Mac ARM · Reduced | 1393.8 → 1158.2 | 360.6 → 272.1 | 46.1 → 49.4 | 130.8 → 65.6 | 549.0 → 553.4 | 18.4 → 18.0 |
| Mac ARM · Minimal | 1202.3 → 1208.7 | 310.7 → 281.2 | 47.2 → 67.4 | 100.0 → 82.6 | 553.1 → 553.8 | 18.4 → 18.0 |
| Mac Intel · Full | 1315.9 → 1034.8 | 301.7 → 201.6 | 43.7 → 46.7 | 99.7 → 67.1 | 456.5 → 473.0 | 18.2 → 17.9 |
| Mac Intel · Reduced | 1198.7 → 1034.3 | 321.3 → 196.4 | 63.5 → 36.3 | 97.7 → 66.2 | 460.9 → 465.5 | 18.4 → 18.2 |
| Mac Intel · Minimal | 1125.1 → 969.7 | 269.2 → 170.9 | 47.7 → 32.4 | 67.5 → 65.5 | 471.5 → 457.7 | 18.4 → 17.9 |
| Linux x64 · Full | 1004.8 → 917.8 | 245.2 → 177.4 | 30.6 → 44.4 | 50.0 → 33.3 | 692.3 → 682.4 | 18.4 → 18.0 |
| Linux x64 · Reduced | 963.1 → 927.1 | 219.4 → 179.2 | 36.0 → 43.2 | 50.1 → 33.4 | 677.5 → 679.1 | 18.4 → 17.9 |
| Linux x64 · Minimal | 975.0 → 922.9 | 223.1 → 172.9 | 38.2 → 42.5 | 50.1 → 33.3 | 680.9 → 678.5 | 18.4 → 17.9 |

## Native comparison 7

[Run 49191212635](https://github.com/Master0fFate/fateUI/actions/runs/49191212635) · [2f0ba83](https://github.com/Master0fFate/fateUI/commit/2f0ba8360bb6236bf1603fcac19c322f808b946c) → [4f145ad](https://github.com/Master0fFate/fateUI/commit/4f145ad81de5fbf51e2a822125b09f086e1df5b4) · three runs of each revision on each platform in each mode

| Platform and effects | Wall | Script | Style | Frame gap | Working set | Heap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Windows x64 · Full | 1061.8 → 969.6 | 255.4 → 185.0 | 44.3 → 40.8 | 62.5 → 46.8 | 504.8 → 501.5 | 18.2 → 17.7 |
| Windows x64 · Reduced | 1028.9 → 947.8 | 233.9 → 179.0 | 46.6 → 37.9 | 46.9 → 31.3 | 501.6 → 500.9 | 18.1 → 17.7 |
| Windows x64 · Minimal | 1027.5 → 965.1 | 231.7 → 174.9 | 53.8 → 41.6 | 62.4 → 46.9 | 501.5 → 500.4 | 18.2 → 17.7 |
| Mac ARM · Full | 1439.6 → 913.7 | 270.3 → 163.6 | 33.3 → 38.6 | 116.8 → 33.9 | 558.3 → 552.0 | 18.4 → 18.0 |
| Mac ARM · Reduced | 999.6 → 896.4 | 203.6 → 141.5 | 27.8 → 27.2 | 117.7 → 34.1 | 544.8 → 553.8 | 18.4 → 17.9 |
| Mac ARM · Minimal | 982.8 → 895.7 | 235.4 → 153.1 | 29.3 → 29.4 | 50.1 → 34.2 | 555.4 → 555.1 | 18.5 → 17.9 |
| Mac Intel · Full | 1288.1 → 1272.0 | 355.5 → 302.1 | 50.1 → 61.9 | 99.9 → 77.8 | 467.1 → 469.1 | 18.4 → 17.9 |
| Mac Intel · Reduced | 1291.2 → 1039.7 | 347.2 → 208.2 | 49.6 → 48.1 | 67.2 → 65.4 | 455.8 → 470.6 | 18.3 → 17.9 |
| Mac Intel · Minimal | 1402.9 → 1157.5 | 403.3 → 295.9 | 57.3 → 62.1 | 69.7 → 67.7 | 457.7 → 456.0 | 18.3 → 17.8 |
| Linux x64 · Full | 1002.9 → 874.7 | 240.5 → 151.3 | 32.2 → 37.4 | 50.0 → 33.3 | 700.7 → 685.5 | 18.4 → 17.9 |
| Linux x64 · Reduced | 930.6 → 859.0 | 199.2 → 142.4 | 30.7 → 29.9 | 33.4 → 33.3 | 679.5 → 681.4 | 18.4 → 17.9 |
| Linux x64 · Minimal | 920.7 → 869.2 | 192.1 → 147.8 | 31.0 → 34.9 | 50.0 → 33.3 | 679.4 → 683.7 | 18.4 → 17.9 |

## Native comparison 6

[Run 49187882153](https://github.com/Master0fFate/fateUI/actions/runs/49187882153) · [2f0ba83](https://github.com/Master0fFate/fateUI/commit/2f0ba8360bb6236bf1603fcac19c322f808b946c) → [5b4e93f](https://github.com/Master0fFate/fateUI/commit/5b4e93f6e30468c5cd479999a73fe79a5240462c) · three runs of each revision on each platform in each mode

| Platform and effects | Wall | Script | Style | Frame gap | Working set | Heap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Windows x64 · Full | 903.8 → 836.2 | 182.9 → 107.5 | 33.0 → 25.5 | 46.8 → 31.3 | 539.9 → 518.7 | 18.2 → 18.0 |
| Windows x64 · Reduced | 857.7 → 816.0 | 144.6 → 105.2 | 32.0 → 21.6 | 31.3 → 15.7 | 507.2 → 514.1 | 18.2 → 17.9 |
| Windows x64 · Minimal | 841.1 → 808.1 | 134.5 → 95.7 | 27.5 → 20.9 | 31.3 → 15.7 | 503.4 → 514.7 | 18.2 → 17.9 |
| Mac ARM · Full | 1328.9 → 857.8 | 324.6 → 135.5 | 44.7 → 36.6 | 100.0 → 33.4 | 535.1 → 559.8 | 18.3 → 18.0 |
| Mac ARM · Reduced | 1253.4 → 1066.2 | 338.1 → 212.4 | 42.8 → 56.2 | 117.5 → 66.7 | 543.9 → 558.0 | 18.4 → 17.9 |
| Mac ARM · Minimal | 981.0 → 1129.3 | 154.6 → 254.2 | 23.5 → 52.0 | 49.9 → 66.0 | 555.0 → 556.1 | 18.4 → 18.0 |
| Mac Intel · Full | 2337.6 → 1368.0 | 966.6 → 354.5 | 83.3 → 82.6 | 166.8 → 77.9 | 463.8 → 454.1 | 18.3 → 17.8 |
| Mac Intel · Reduced | 1347.9 → 1233.2 | 428.7 → 301.4 | 68.4 → 63.3 | 99.5 → 67.7 | 455.2 → 449.4 | 18.3 → 17.8 |
| Mac Intel · Minimal | 1629.3 → 1365.7 | 520.8 → 361.2 | 62.5 → 78.7 | 133.4 → 100.6 | 455.8 → 455.3 | 18.2 → 17.8 |
| Linux x64 · Full | 1029.8 → 978.1 | 252.8 → 206.7 | 34.9 → 47.9 | 50.0 → 37.8 | 694.0 → 683.5 | 18.4 → 17.9 |
| Linux x64 · Reduced | 991.8 → 967.7 | 237.6 → 201.9 | 33.7 → 47.4 | 50.0 → 33.3 | 671.7 → 679.7 | 18.4 → 17.9 |
| Linux x64 · Minimal | 999.4 → 987.6 | 239.2 → 204.9 | 37.1 → 46.3 | 50.0 → 33.3 | 676.4 → 681.2 | 18.4 → 18.0 |

## Native comparison 5

[Run 49186103954](https://github.com/Master0fFate/fateUI/actions/runs/49186103954) · [2f0ba83](https://github.com/Master0fFate/fateUI/commit/2f0ba8360bb6236bf1603fcac19c322f808b946c) → [d0633bc](https://github.com/Master0fFate/fateUI/commit/d0633bcdb63f40612a6348b62166e1bac1055fba) · three runs of each revision on each platform in each mode

| Platform and effects | Wall | Script | Style | Frame gap | Working set | Heap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Windows x64 · Full | 1074.7 → 977.1 | 256.1 → 191.6 | 48.4 → 40.0 | 46.9 → 46.9 | 493.6 → 499.4 | 18.1 → 17.7 |
| Windows x64 · Reduced | 1027.5 → 969.8 | 233.9 → 192.8 | 43.0 → 35.5 | 31.3 → 31.2 | 488.9 → 495.9 | 18.1 → 17.7 |
| Windows x64 · Minimal | 1025.8 → 1047.7 | 233.5 → 228.6 | 45.3 → 47.0 | 27.5 → 46.9 | 489.8 → 499.4 | 18.1 → 17.7 |
| Mac ARM · Full | 937.2 → 888.4 | 190.6 → 156.1 | 31.4 → 34.5 | 193.8 → 36.3 | 563.8 → 547.0 | 18.4 → 17.9 |
| Mac ARM · Reduced | 938.5 → 1141.0 | 163.8 → 261.5 | 26.2 → 45.8 | 83.4 → 66.7 | 559.0 → 551.2 | 18.4 → 17.9 |
| Mac ARM · Minimal | 868.8 → 1004.4 | 139.2 → 188.7 | 21.2 → 44.9 | 49.7 → 49.0 | 548.8 → 551.6 | 18.4 → 17.9 |
| Mac Intel · Full | 1838.8 → 1240.6 | 699.9 → 320.6 | 87.0 → 72.4 | 133.2 → 67.3 | 464.3 → 453.7 | 18.3 → 17.9 |
| Mac Intel · Reduced | 1131.6 → 1067.3 | 297.7 → 224.9 | 44.4 → 46.1 | 67.8 → 67.3 | 457.6 → 455.8 | 18.3 → 17.8 |
| Mac Intel · Minimal | 1255.1 → 1092.3 | 346.0 → 223.9 | 51.1 → 48.3 | 67.6 → 66.8 | 473.3 → 460.3 | 18.4 → 17.9 |
| Linux x64 · Full | 943.6 → 824.2 | 205.7 → 126.9 | 30.9 → 32.6 | 49.9 → 33.3 | 715.9 → 685.3 | 18.4 → 17.8 |
| Linux x64 · Reduced | 892.0 → 828.2 | 181.7 → 126.4 | 29.3 → 27.1 | 33.3 → 33.3 | 677.4 → 681.2 | 18.4 → 17.8 |
| Linux x64 · Minimal | 856.0 → 808.8 | 156.2 → 126.3 | 23.9 → 28.6 | 50.0 → 33.3 | 676.6 → 679.5 | 18.5 → 17.8 |

## Native comparison 4

[Run 49183441223](https://github.com/Master0fFate/fateUI/actions/runs/49183441223) · [2f0ba83](https://github.com/Master0fFate/fateUI/commit/2f0ba8360bb6236bf1603fcac19c322f808b946c) → [ce63c04](https://github.com/Master0fFate/fateUI/commit/ce63c04496087cc9593ae8bf5cef59c0c69772c1) · three runs of each revision on each platform in each mode

| Platform and effects | Wall | Script | Style | Frame gap | Working set | Heap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Windows x64 · Full | 945.2 → 885.1 | 190.2 → 141.8 | 37.0 → 34.6 | 46.9 → 31.3 | 511.3 → 510.4 | 18.2 → 17.7 |
| Windows x64 · Reduced | 915.7 → 843.0 | 179.1 → 129.6 | 36.3 → 27.6 | 46.9 → 31.2 | 497.3 → 498.8 | 18.2 → 17.6 |
| Windows x64 · Minimal | 915.6 → 860.6 | 179.1 → 137.0 | 39.9 → 30.6 | 46.8 → 31.3 | 501.8 → 505.9 | 18.2 → 17.7 |
| Mac ARM · Full | 1092.5 → 1095.9 | 234.8 → 259.6 | 28.5 → 50.0 | 83.5 → 49.9 | 545.2 → 552.6 | 18.3 → 17.9 |
| Mac ARM · Reduced | 1324.2 → 1059.8 | 418.6 → 181.9 | 76.1 → 34.1 | 83.3 → 46.6 | 570.6 → 552.2 | 18.6 → 17.9 |
| Mac ARM · Minimal | 1117.2 → 1053.8 | 259.9 → 213.1 | 40.2 → 38.0 | 71.0 → 50.8 | 546.9 → 553.2 | 18.5 → 17.9 |
| Mac Intel · Full | 1289.3 → 1091.6 | 353.1 → 234.7 | 49.1 → 55.2 | 67.1 → 66.6 | 460.1 → 479.5 | 18.3 → 17.9 |
| Mac Intel · Reduced | 1038.9 → 1226.1 | 196.7 → 291.2 | 27.1 → 58.6 | 67.3 → 67.2 | 469.1 → 457.3 | 18.6 → 17.9 |
| Mac Intel · Minimal | 1033.1 → 1110.1 | 212.9 → 246.3 | 29.9 → 53.8 | 67.7 → 67.1 | 458.4 → 458.5 | 18.3 → 17.9 |
| Linux x64 · Full | 872.3 → 804.5 | 175.0 → 113.0 | 26.2 → 28.6 | 33.4 → 33.3 | 719.2 → 688.7 | 18.4 → 18.0 |
| Linux x64 · Reduced | 820.0 → 811.7 | 138.3 → 114.8 | 21.0 → 26.9 | 33.3 → 16.8 | 683.9 → 685.7 | 18.3 → 18.1 |
| Linux x64 · Minimal | 815.5 → 794.6 | 133.2 → 110.9 | 21.4 → 27.8 | 33.3 → 16.7 | 680.2 → 681.1 | 18.4 → 17.8 |

## Native comparison 3

[Run 49180491221](https://github.com/Master0fFate/fateUI/actions/runs/49180491221) · [2f0ba83](https://github.com/Master0fFate/fateUI/commit/2f0ba8360bb6236bf1603fcac19c322f808b946c) → [5db0a9d](https://github.com/Master0fFate/fateUI/commit/5db0a9d09a8970ac42a47cd27ed50be00cd92ad7) · three runs of each revision on each platform in each mode

| Platform and effects | Wall | Script | Style | Frame gap | Working set | Heap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Windows x64 · Full | 1028.1 → 991.3 | 226.9 → 192.6 | 45.1 → 45.2 | 46.8 → 31.3 | 488.5 → 506.4 | 18.1 → 17.7 |
| Windows x64 · Reduced | 1008.8 → 947.4 | 228.3 → 181.4 | 42.6 → 40.0 | 62.5 → 31.2 | 493.7 → 498.0 | 18.1 → 17.7 |
| Windows x64 · Minimal | 1011.3 → 982.5 | 222.6 → 186.4 | 43.9 → 43.8 | 46.8 → 31.3 | 497.7 → 497.6 | 18.1 → 17.7 |
| Mac ARM · Full | 1289.4 → 995.5 | 211.9 → 199.0 | 22.2 → 46.3 | 168.2 → 50.0 | 540.9 → 556.6 | 18.5 → 18.0 |
| Mac ARM · Reduced | 1071.6 → 888.6 | 227.4 → 138.1 | 29.7 → 28.7 | 66.9 → 34.1 | 542.4 → 552.9 | 18.4 → 18.0 |
| Mac ARM · Minimal | 953.3 → 1101.6 | 172.7 → 231.5 | 20.4 → 45.3 | 49.9 → 50.5 | 545.1 → 549.7 | 18.4 → 17.9 |
| Mac Intel · Full | 1380.0 → 1179.9 | 393.1 → 276.8 | 53.6 → 61.1 | 101.2 → 67.2 | 463.8 → 475.8 | 18.4 → 17.9 |
| Mac Intel · Reduced | 1048.5 → 1086.7 | 232.3 → 198.4 | 30.6 → 52.6 | 67.2 → 67.4 | 466.8 → 461.4 | 18.4 → 17.9 |
| Mac Intel · Minimal | 1190.4 → 1038.8 | 280.2 → 164.2 | 44.3 → 39.3 | 67.9 → 66.3 | 464.0 → 472.0 | 18.4 → 17.8 |
| Linux x64 · Full | 989.6 → 925.1 | 236.8 → 166.4 | 32.4 → 43.7 | 50.0 → 33.3 | 679.1 → 687.3 | 18.4 → 17.9 |
| Linux x64 · Reduced | 961.7 → 895.8 | 220.0 → 166.0 | 35.9 → 32.6 | 50.0 → 33.4 | 673.3 → 680.3 | 18.4 → 17.9 |
| Linux x64 · Minimal | 960.8 → 919.1 | 214.8 → 174.2 | 35.1 → 40.0 | 50.1 → 33.4 | 679.1 → 679.1 | 18.4 → 17.9 |

## Native comparison 2

[Run 49177669190](https://github.com/Master0fFate/fateUI/actions/runs/49177669190) · [2f0ba83](https://github.com/Master0fFate/fateUI/commit/2f0ba8360bb6236bf1603fcac19c322f808b946c) → [aded8e3](https://github.com/Master0fFate/fateUI/commit/aded8e3b6a788952209d5879d2ba5db48c956b00) · three runs of each revision on each platform in each mode

| Platform and effects | Wall | Script | Style | Frame gap | Working set | Heap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Windows x64 · Full | 1009.8 → 919.7 | 229.6 → 159.6 | 41.0 → 37.4 | 46.9 → 31.3 | 510.2 → 509.0 | 18.2 → 17.7 |
| Windows x64 · Reduced | 947.2 → 909.1 | 198.3 → 156.8 | 39.1 → 35.4 | 46.8 → 31.3 | 492.1 → 505.0 | 18.2 → 17.7 |
| Windows x64 · Minimal | 963.4 → 905.3 | 205.9 → 151.2 | 43.4 → 37.0 | 46.9 → 31.2 | 499.2 → 505.1 | 18.1 → 17.7 |
| Mac ARM · Full | 1744.9 → 999.7 | 363.4 → 157.1 | 39.0 → 37.3 | 151.5 → 35.3 | 535.1 → 554.7 | 18.3 → 17.9 |
| Mac ARM · Reduced | 1216.8 → 1127.8 | 287.6 → 274.7 | 43.8 → 42.6 | 84.2 → 49.0 | 550.1 → 554.2 | 18.5 → 17.9 |
| Mac ARM · Minimal | 929.2 → 951.2 | 193.8 → 190.8 | 29.8 → 43.3 | 48.0 → 33.8 | 548.4 → 553.3 | 18.5 → 17.9 |
| Mac Intel · Full | 1260.7 → 1074.1 | 324.1 → 206.1 | 47.2 → 48.7 | 99.9 → 66.2 | 467.1 → 459.3 | 18.3 → 17.9 |
| Mac Intel · Reduced | 1181.8 → 1032.3 | 279.5 → 183.6 | 43.7 → 41.1 | 67.7 → 66.7 | 464.6 → 458.0 | 18.4 → 17.9 |
| Mac Intel · Minimal | 1021.4 → 990.5 | 204.8 → 175.6 | 28.2 → 42.0 | 65.8 → 66.0 | 468.9 → 470.2 | 18.6 → 18.0 |
| Linux x64 · Full | 977.5 → 931.3 | 234.3 → 175.1 | 30.2 → 42.4 | 33.4 → 33.4 | 687.9 → 684.8 | 18.4 → 17.9 |
| Linux x64 · Reduced | 968.6 → 927.5 | 218.0 → 177.4 | 34.6 → 42.8 | 50.1 → 33.3 | 678.9 → 677.7 | 18.4 → 17.9 |
| Linux x64 · Minimal | 984.0 → 921.7 | 226.9 → 177.5 | 35.1 → 42.3 | 49.9 → 33.4 | 674.6 → 679.4 | 18.4 → 17.9 |

## Native comparison 1

[Run 49174359132](https://github.com/Master0fFate/fateUI/actions/runs/49174359132) · [2f0ba83](https://github.com/Master0fFate/fateUI/commit/2f0ba8360bb6236bf1603fcac19c322f808b946c) → [d2b1585](https://github.com/Master0fFate/fateUI/commit/d2b1585e9dc84b6f96fb16457f915a1fdc6e8b9b) · three runs of each revision on each platform in each mode

| Platform and effects | Wall | Script | Style | Frame gap | Working set | Heap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Windows x64 · Full | 957.5 → 909.3 | 203.2 → 148.9 | 39.9 → 56.9 | 46.8 → 31.3 | 513.3 → 509.7 | 18.2 → 17.7 |
| Windows x64 · Reduced | 915.8 → 882.0 | 174.6 → 128.6 | 38.2 → 53.1 | 46.8 → 17.6 | 503.0 → 504.1 | 18.2 → 17.7 |
| Windows x64 · Minimal | 919.4 → 891.0 | 180.0 → 143.9 | 35.3 → 54.2 | 46.9 → 31.3 | 499.6 → 505.7 | 18.1 → 17.7 |
| Mac ARM · Full | 1312.6 → 1122.0 | 354.6 → 253.9 | 43.5 → 73.8 | 245.7 → 65.8 | 542.4 → 557.0 | 18.4 → 18.0 |
| Mac ARM · Reduced | 1047.1 → 992.1 | 223.9 → 197.7 | 32.1 → 67.2 | 57.4 → 65.4 | 552.3 → 554.9 | 18.4 → 17.9 |
| Mac ARM · Minimal | 1025.7 → 1331.7 | 222.7 → 352.0 | 30.3 → 156.5 | 48.9 → 89.4 | 557.2 → 549.8 | 18.4 → 17.9 |
| Mac Intel · Full | 1307.8 → 1514.3 | 442.6 → 364.0 | 52.8 → 140.5 | 100.3 → 100.1 | 461.9 → 455.7 | 18.2 → 17.8 |
| Mac Intel · Reduced | 1482.0 → 1301.0 | 455.6 → 292.1 | 83.0 → 149.9 | 68.2 → 100.0 | 458.4 → 452.7 | 18.4 → 17.8 |
| Mac Intel · Minimal | 1468.3 → 1311.8 | 434.8 → 254.4 | 78.0 → 124.4 | 99.9 → 67.7 | 456.5 → 453.6 | 18.2 → 17.8 |
| Linux x64 · Full | 819.7 → 801.6 | 142.3 → 99.2 | 21.2 → 41.5 | 33.3 → 16.8 | 715.3 → 693.4 | 18.4 → 18.0 |
| Linux x64 · Reduced | 844.0 → 852.6 | 113.5 → 92.3 | 18.8 → 40.6 | 33.3 → 16.8 | 686.7 → 691.4 | 18.4 → 18.0 |
| Linux x64 · Minimal | 839.5 → 780.7 | 118.9 → 98.6 | 20.7 → 46.6 | 33.2 → 16.8 | 687.7 → 684.9 | 18.4 → 17.8 |

## Reproduce

Run the Renderer performance profiles workflow with the full baseline commit `2f0ba8360bb6236bf1603fcac19c322f808b946c`. It builds both revisions on the same runner. The three mode arguments are `normal`, `performance` and `holy`. On a local Linux desktop with a frozen dependency install, run the following for Full effects.

```sh
pnpm build:e2e
xvfb-run -a node scripts/profile-live-renderer.mjs --runs 3 --mode normal --idle-ms 2000 --out /tmp/renderer.json
```

The JSON keeps measurements in `sampleColumns` order, including slow runs. Local counts use Chromium tracing with selector statistics and style invalidation tracking. The CPU profile files and the raw traces remain outside this repository. Measurements cover rendering on a scripted conversation. They do not predict model response time, power use or performance on every device.
