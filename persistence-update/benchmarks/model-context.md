# Room to answer on small models

A local model with a 12,288-token window could receive a request that allowed **one token** for its entire answer. With Persistence active, that first request now allows **3,466 tokens** in read-only and **2,558** in full access. Pi still enforces its 4,096-token safety margin.

[20 first requests](model-context.json) · [12 long sessions](model-history.json) · [Linux probe](model-context.cjs) · [Permission and tool test](../../tests/e2e/provider-hyp3rc0d3.spec.ts#L144) · [Pi search tests](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/main/pi/context/ToolBudget.test.ts)

## Persistence

| Window | Read-only limit | Read-only bytes | Full access limit | Full access bytes |
| ---: | ---: | ---: | ---: | ---: |
| 8,192 | 1 → 1,503 | 57,654 → 9,522 | 1 → 887 | 66,466 → 11,618 |
| 12,288 | 1 → 3,466 | 57,654 → 17,155 | 1 → 2,558 | 66,466 → 20,243 |
| 16,384 | 1 → 4,000 | 57,654 → 20,567 | 1 → 4,000 | 66,466 → 23,655 |
| 32,768 | 4,000 → 4,000 | 57,657 → 30,514 | 4,000 → 4,000 | 66,469 → 39,326 |
| 65,536 | 4,000 → 4,000 | 57,657 → 57,707 | 4,000 → 4,000 | 66,469 → 66,519 |

## Ordinary chat

| Window | Read-only limit | Read-only bytes | Full access limit | Full access bytes |
| ---: | ---: | ---: | ---: | ---: |
| 8,192 | 1 → 2,722 | 21,443 → 5,094 | 1 → 1,802 | 30,253 → 8,230 |
| 12,288 | 2,315 → 4,000 | 21,446 → 8,324 | 1 → 4,000 | 30,253 → 11,410 |
| 16,384 | 4,000 → 4,000 | 21,446 → 11,736 | 3,899 → 4,000 | 30,256 → 14,822 |
| 32,768 | 4,000 → 4,000 | 21,446 → 21,683 | 4,000 → 4,000 | 30,256 → 30,493 |
| 65,536 | 4,000 → 4,000 | 21,446 → 21,479 | 4,000 → 4,000 | 30,256 → 30,289 |

## After twelve file reads

The first fix restored the initial reply budget. [That build](https://github.com/Master0fFate/fateUI/commit/d9aec4b105fe2d386a5f8328a8c10f5b1c993a5e) could still run out of room as the conversation grew. Here each session reads twelve schedules, asks for its latest evidence IDs and reaches the final reply. Minimum covers all fourteen main requests. The last column counts separate requests to summarize earlier messages.

| Window | Access | Usage | Minimum reply | Final reply | Summary requests |
| ---: | --- | --- | ---: | ---: | ---: |
| 8,192 | Read | Missing | 1 → 517 | 1 → 946 | 5 → 3 |
| 8,192 | Read | Reported | 1 → 849 | 1 → 849 | 5 → 4 |
| 8,192 | Full | Missing | 1 → 330 | 1 → 330 | 5 → 4 |
| 8,192 | Full | Reported | 1 → 620 | 1 → 832 | 5 → 8 |
| 12,288 | Read | Missing | 397 → 700 | 733 → 2,356 | 2 → 2 |
| 12,288 | Read | Reported | 35 → 1,529 | 733 → 2,909 | 2 → 3 |
| 12,288 | Full | Missing | 1 → 810 | 1 → 2,001 | 2 → 3 |
| 12,288 | Full | Reported | 1 → 1,519 | 1 → 2,001 | 2 → 5 |
| 16,384 | Read | Missing | 2,579 → 2,964 | 2,579 → 2,964 | 0 → 0 |
| 16,384 | Read | Reported | 2,155 → 2,540 | 2,155 → 2,540 | 0 → 0 |
| 16,384 | Full | Missing | 1,671 → 2,056 | 1,671 → 2,056 | 0 → 0 |
| 16,384 | Full | Reported | 1,321 → 2,379 | 1,321 → 4,000 | 0 → 2 |

The fixture runs the production app against a simulated provider. **Missing** omits token counts. **Reported** supplies an estimate of one input token per 3.7 request bytes, rounded up, and 24 output tokens. The provider always requests the next file, including when a real model would have too little room to do so. [Every request](model-history.json) includes the limit and body size.

Pi now counts only visible tool declarations when estimating history. After a change of plan, Fate sends the model the current task IDs and up to four recent evidence IDs. It keeps the final verification ID out of the model’s list of work. Earlier summarization costs extra calls in some cases. The 8K full-access run with reported usage needed eight summary requests. Larger windows remain better for sustained tool use.

## What changed

A 12K read-only session used to send 42 tool definitions at the start of Persistence. It now sends nine. The model can use Pi’s `tool_search` to request others. Direct access to tools still depends on the session’s permissions. The desktop test loads a browser snapshot tool, delegation and a PDF reader in sequence. Searching for a shell in that read-only session returns no match.

Models with windows up to 32,768 tokens can load orchestration tools on demand. At 16,384 and below, browser and other optional tools can load on demand too. Below 10,240 tokens, Persistence keeps file editing directly available in full access and puts the shell behind tool search. Ordinary prompts keep direct shell access. Read-only sessions cannot discover it. Pi uses smaller in-memory compaction defaults for small windows when the user has left them unset. The larger window keeps the same tool set. Small changes in prompt wording account for a few extra bytes there.

## Reading the numbers

The first two tables compare [the previous main process](https://github.com/Master0fFate/fateUI/commit/9796f5da86df12272ce3b7364e7ef53bac0821b4) with the code here. The limit is the provider request’s output ceiling in tokens. This fixture caps it at 4,000. Bytes measure the uncompressed JSON request body before transmission. Both include the effect of the instructions, prompt and tool schemas. No inference or download was timed.

Each run opens a fresh Linux x64 Electron profile with Pi 1.10.0 and no personal instructions. It asks about two stores in a local file and intercepts the first chat request before the provider receives it. Longer histories, custom extensions, discovered tools and project instructions still consume space. The 8K full-access case leaves 887 tokens in Persistence. A bigger window is useful for multi-step work. A larger allowance cannot guarantee accurate answers.

## Reproduce

Build each trusted checkout with its pinned dependencies. Use 9796f5d for the original first request and d9aec4b for the history baseline. Use the same probe in both. From the checkout to measure, run

```sh
pnpm install --frozen-lockfile
pnpm build
xvfb-run -a node /absolute/path/to/persistence-update/benchmarks/model-context.cjs
xvfb-run -a node /absolute/path/to/persistence-update/benchmarks/model-context.cjs --history
```

Pass one or more window sizes, such as `12288`, after the filename to restrict the run. The probe prints one JSON object per case and removes its temporary profile. Paths, dates, SDK versions and model metadata can affect the exact lengths.
