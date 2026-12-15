# OpenUI in chat

[Public installer and compact model checks](published-beta.md#interactive-answers) · [Recorded prompts and answers](../benchmarks/openui.json) · [Component reference](../../docs/intelligent-answers.md) · [Automated checks](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/renderer/features/chat/InteractiveAnswers.test.tsx)

## What a user sees

Ask for a cost calculator, checklist, comparison or trend in ordinary language. Use `/openui` when you specifically want an interactive reply. Buttons can prepare a draft. The user decides whether to send it.

| [Build trend](openui/build-trend.png) | [Sign-in checklist](openui/sign-in-checklist.png) |
| --- | --- |
| [![Time in seconds across four releases](openui/build-trend.png)](openui/build-trend.png) | [![Three checks completed and two left](openui/sign-in-checklist.png)](openui/sign-in-checklist.png) |

[Deployment choice in a draft](openui/deployment-draft.png) · [Test counts](openui/test-dashboard.png) · [Proofreading estimate](openui/proofreading.png)

## A live chat

> Our CI costs $0.35 per minute. We run 24 builds a day and each build takes 7 minutes. Give me a daily cost calculator here in chat so I can vary all three inputs.

The Electron app sent the request through Pi to a local Qwen3-4B-Instruct-2507 server. The model streamed a three-slider calculator. One right arrow on “Builds per Day” changed 24 to 25 and **$58.80 to $61.25**. The edit stayed local. The server saw one chat request with 17 tools and one separate request for the title.

| [24 builds](openui/cost-before.png) | [25 builds](openui/cost-after.png) |
| --- | --- |
| [![Daily cost at 24 builds](openui/cost-before.png)](openui/cost-before.png) | [![Daily cost at 25 builds](openui/cost-after.png)](openui/cost-after.png) |

An earlier run caught a keyboard step of 0.001. The renderer had saved an unfinished number while the model was still writing the slider limits. The [streaming regression test](https://github.com/Master0fFate/fateUI/blob/6f2e7a691c6fc6a95330f320de072959a443468e/src/renderer/features/chat/InteractiveAnswers.test.tsx) now sends the answer in pieces and checks the first keyboard edit.

## Paired model test

One local 4B model received eight independent prompts with the old and revised production instructions. Six invited an interactive answer. Two asked for prose or source code. We counted a working control or data display in Electron. A request to write a file or a tool-shaped string did not count. The comparison covers complete responses. The initial display during streaming was tested separately.

| Measurement | [Earlier instructions](https://github.com/Master0fFate/fateUI/commit/f9ff320307b9cc16525244a01ed59068e744b529) | [Persistence instructions](https://github.com/Master0fFate/fateUI/commit/b3619b48f88d0f98e6dbe49392065e413ee9f71b) |
| --- | ---: | ---: |
| Interactive results where useful | 3 / 6 | 6 / 6 |
| Plain or code answers where requested | 2 / 2 | 2 / 2 |
| System tokens in the first request | 5,371 | 2,796 |
| First request including 24 tool schemas | 9,856 | 7,281 |
| Total response tokens over all eight | 1,490 | 722 |

The earlier prompt produced a chart, calculator and plan comparison. For the checklist and dashboard, it proposed file writes. The deployment choice elicited a question. The revised answers added a working checklist, deployment choice and dashboard. None of the eight prompts named OpenUI.

### Extended check

Across **20** prompts including the first eight, the revised model chose OpenUI **12 times out of 15** candidates. All 12 rendered without a reported component error or unintended horizontal overflow at 1440 × 970. All five prose or code controls stayed free of interactive widgets. The last four prompts were held back from prompt development. They produced a working trend, checklist, two-input estimate and plain explanation.

- The CI failure-rate question produced pseudo-tool text. It was never executed. The database comparison and weekly CI estimate were prose. The weekly totals were correct.
- The model asked for details when explicitly asked for a plain two-item list. This was an instruction-following miss, even though no widget appeared.
- A longer experimental prompt improved two comparisons but lost the deployment draft and an explicit `/openui` response. We kept the shorter prompt.
- A small deterministic sample cannot predict every provider or guarantee correct calculations. Check the starting values and units.

## Interaction checks

- Navigate a line graph by keyboard, switch to its data table, sort and return to the chart. The four values remain in the original order in the chart.
- Change a migration estimate from 8 to 9 engineers, then set the rate to $100.25. Totals moved from $9,120.00 to $10,260.00 to $10,827.00.
- Check three of five sign-in steps. Two remained. Choose production and review the draft. It contained the choice once, with no follow-up request.
- Sort the test dashboard by failures. The totals stayed at 918 passed, 23 failed and 97.56% passed. Change the `/openui` storage estimate from 144 GB at $0.35 to 500 GB at $0.12. The initial $50.40 became $60.00.
- A 3,250-word estimate used a model-suggested step of 100. Chromium rounded the thumb to 3,300 while the formula used 3,250. The revised grid accepts 3,250. One right arrow moves to 3,300 and one left arrow returns to 3,250. At $0.075 per word, the total is $243.75.

## Method and limits

The CPU run used Qwen3-4B-Instruct-2507, Unsloth Q4_K_M, with node-llama-cpp 3.22.4 and a 16,384-token context. Electron supplied the system and tool schemas. The temporary project path was normalized. The harness used Qwen ChatML, greedy generation, seed 42, no repetition penalty and at most 550 generated tokens, with prompt-prefix reuse. Tool execution was disabled. The recorded answers were streamed through the Pi provider adapter into the real Electron renderer, then exercised with Playwright. The figures describe this model and test set. CPU contention makes latency comparisons unreliable.

The renderer uses Thesys OpenUI 1.3.0 with Fate's local component library. User text and ordinary code fences stay inert. Automated tests cover incomplete streams, initial values, numeric bounds, disabled actions, source visibility and following up through a draft. See [the upstream project](https://github.com/thesysdev/openui) and [Fate's credits](../../THIRD_PARTY_NOTICES.md).
