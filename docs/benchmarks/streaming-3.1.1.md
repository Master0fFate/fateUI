# How long does Fate UI take to display a streamed reply?

![Before and after the streaming change on Windows and Linux](streaming-3.1.1.svg)

The Windows median fell by **76% on each of two machines**. On Linux the median fell by **79.5%**. Each pair compares the same desktop app with a single change to the way it checks access during a stream.

## What we measured

The timer starts immediately before Send and ends when the final text is visible and the Send button has returned. Each trial opens 600 saved messages, scrolls up and back three times, then sends a prompt. The Pi SDK reads a file and handles 6,000 streamed text updates. The local test provider receives 602 messages on the first request and 604 on the second, including the tool result. It sends a fixed response in a burst to isolate work in the desktop app.

We compared [the original build](https://github.com/Master0fFate/fateUI/commit/a0ccade3b3e30815eac6fa871edb7364ba640f0b) with [the IPC change](https://github.com/Master0fFate/fateUI/commit/b4a73a991bf88b2d8ff478b3dd5ee914142db455). The two builds shared an Electron executable, preload and production renderer. The original access check also shipped in 3.0.2-beta. This comparison isolates the patch, so it excludes the other changes between release installers.

Each trial used an isolated profile. We rotated build order, kept each machine’s results separate and took the middle of three runs. All machines used software rendering on AMD EPYC 9V45 hosts. The two Windows Server 2025 x64 jobs ran at 960 × 640. Linux x64 ran at 1440 × 854. These results describe local processing under heavy streaming load. A remote model may deliver updates slowly enough that the difference is much smaller.

## Send to completed answer, milliseconds

| Machine | Build | Run 1 | Run 2 | Run 3 | Median |
| --- | --- | ---: | ---: | ---: | ---: |
| [Windows A](https://github.com/Master0fFate/fateUI/actions/runs/52094238441) | Before | 1,987.1 | 1,971.7 | 2,170.0 | 1,987.1 |
| Windows A | After | 473.3 | 492.8 | 454.4 | 473.3 |
| [Windows B](https://github.com/Master0fFate/fateUI/actions/runs/52094990189) | Before | 2,213.5 | 2,275.8 | 2,516.2 | 2,275.8 |
| Windows B | After | 534.2 | 613.6 | 537.5 | 537.5 |
| Linux | Before | 2,961.8 | 3,465.3 | 2,625.4 | 2,961.8 |
| Linux | After | 589.8 | 606.3 | 630.6 | 606.3 |

Time saved is 100 × (1 − median after ÷ median before). The chart rounds times to tenths of a millisecond.

## What else changed during the test?

The app finished sooner, but the longest frame callback intervals during the burst increased. On Windows, peak streaming memory and scrolling after warm-up changed little. We measured the intervals between animation callbacks, which can differ from the actual display refresh rate.

| Machine | Stream p95, ms | Third scroll p95, ms | Peak streaming memory, MiB |
| --- | ---: | ---: | ---: |
| Windows A | 18.2 → 23.0 | 19.1 → 19.2 | 648.1 → 646.1 |
| Windows B | 22.4 → 27.5 | 19.9 → 19.8 | 647.5 → 645.6 |
| Linux | 24.8 → 33.2 | 22.4 → 21.0 | 592.0 → 570.2 |

Each p95 is the median of the three per-run 95th percentiles over 75 callback intervals after Send or 80 while scrolling. Memory is the median of each run’s peak sample. Windows sums process working sets and can count shared pages more than once. Linux uses proportional set size.

## Why this helped

The desktop process needs to know whether a stream still belongs to the focused, trusted workspace. Reading the entire UI state also rebuilt the conversation branch, budget estimates and fork points. Fate UI now reads the project directly and uses one permission decision per synchronous authorization. It reads access again for the next event.

The [regression tests](../../tests/e2e/stream-admission.spec.ts) check 6,000 successive events without another session snapshot and verify that a change in focus, trust, window, runtime, workspace generation or membership invalidates the stream. Run them with `pnpm exec playwright test tests/e2e/stream-admission.spec.ts`.
