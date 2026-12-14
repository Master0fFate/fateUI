# Room to answer on small models

A local model with a 12,288-token window could receive a request that allowed **one token** for its entire answer. With Persistence active, that first request now allows **3,461 tokens** in read-only and **2,554** in full access. Pi still enforces its 4,096-token safety margin.

[20 comparisons](model-context.json) · [Linux probe](model-context.cjs) · [Permission and tool test](../../tests/e2e/provider-hyp3rc0d3.spec.ts#L144) · [Pi search tests](../../src/main/pi/context/ToolBudget.test.ts)

## Persistence

| Window | Read-only limit | Read-only bytes | Full access limit | Full access bytes |
| ---: | ---: | ---: | ---: | ---: |
| 8,192 | 1 → 1,493 | 57,654 → 9,556 | 1 → 572 | 66,466 → 12,693 |
| 12,288 | 1 → 3,461 | 57,654 → 17,173 | 1 → 2,554 | 66,466 → 20,261 |
| 16,384 | 1 → 4,000 | 57,654 → 20,585 | 1 → 4,000 | 66,466 → 23,673 |
| 32,768 | 4,000 → 4,000 | 57,657 → 30,532 | 4,000 → 4,000 | 66,469 → 39,344 |
| 65,536 | 4,000 → 4,000 | 57,657 → 57,725 | 4,000 → 4,000 | 66,469 → 66,537 |

## Ordinary chat

| Window | Read-only limit | Read-only bytes | Full access limit | Full access bytes |
| ---: | ---: | ---: | ---: | ---: |
| 8,192 | 1 → 2,732 | 21,443 → 5,061 | 1 → 1,811 | 30,253 → 8,197 |
| 12,288 | 2,315 → 4,000 | 21,446 → 8,291 | 1 → 4,000 | 30,253 → 11,377 |
| 16,384 | 4,000 → 4,000 | 21,446 → 11,703 | 3,899 → 4,000 | 30,256 → 14,789 |
| 32,768 | 4,000 → 4,000 | 21,446 → 21,650 | 4,000 → 4,000 | 30,256 → 30,460 |
| 65,536 | 4,000 → 4,000 | 21,446 → 21,446 | 4,000 → 4,000 | 30,256 → 30,256 |

## What changed

A 12K read-only session used to send 42 tool definitions at the start of Persistence. It now sends nine. The model can use Pi’s `tool_search` to request others. Direct access to tools still depends on the session’s permissions. The desktop test loads a browser snapshot tool, delegation and a PDF reader in sequence. Searching for a shell in that read-only session returns no match.

Windows up to 32,768 tokens can defer orchestration tools. At 16,384 and below, browser and other optional tools can load on demand too. The smallest windows start with fewer file tools and compact interactive examples. Pi uses smaller in-memory compaction defaults for small windows when the user has left them unset. The larger window keeps the same tool set. Small changes in prompt wording account for a few extra bytes there.

## Reading the numbers

Each cell compares [the previous main process](https://github.com/Master0fFate/fateUI/commit/9796f5da86df12272ce3b7364e7ef53bac0821b4) with the code here. The limit is the provider request’s output ceiling in tokens. This fixture caps it at 4,000. Bytes measure the uncompressed JSON request body before transmission. Both include the effect of the instructions, prompt and tool schemas. No inference or download was timed.

Each run opens a fresh Linux x64 Electron profile with Pi 1.10.0 and no personal instructions. It asks about two stores in a local file and intercepts the first chat request before the provider receives it. Longer histories, custom extensions, discovered tools and project instructions still consume space. The 8K full-access case leaves only 572 tokens in Persistence. A bigger window is useful for multi-step work. A larger allowance cannot guarantee accurate answers.

## Reproduce

Build each trusted checkout with its pinned dependencies. Use the same probe in both. From the checkout to measure, run

```sh
pnpm install --frozen-lockfile
pnpm build
xvfb-run -a node /absolute/path/to/persistence-update/benchmarks/model-context.cjs
```

Pass one or more window sizes, such as `12288`, after the filename to restrict the run. The probe prints one JSON object per case and removes its temporary profile. Paths, dates, SDK versions and model metadata can affect the exact lengths.
