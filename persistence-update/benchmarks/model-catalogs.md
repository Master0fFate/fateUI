# Model discovery on startup

On 13 December 2026 a temporary Linux profile using Pi 1.10.0 went from **53 to 56 chat choices** across OpenAI and OpenAI Codex. The Home picker kept all three additions across an offline restart. No account login, model invocation or billable prompt was part of the network test. Both credential records were dummy values. Availability to an individual account still depends on that provider.

[Pi requests and results](pi-catalog.json) · [models.dev measurements](models-dev.json) · [Desktop test](../../tests/e2e/home-models.spec.ts) · [Runtime design](../../docs/architecture.md#model-catalogs)

## Which feed changed?

| Probe | Before | After | Evidence |
| --- | ---: | ---: | --- |
| Pi 1.10.0, current OpenAI + Codex feeds | 53 | 56 | Three new OpenAI entries, all present after restart |
| Pi's OpenAI feed for 1.5.0, replayed against the public feed | 47 | 51 | GPT-6.3 Astra added using an existing Responses transport |
| Pi's Codex feed for 1.5.0, replayed against the public feed | 10 | 11 | GPT-6.3 Astra added without enabling an unsupported mid-turn effort change |

The installed SDK already included GPT-6.3 Astra. It exposed Minimal through Max on Codex. Its live OpenAI list added `gpt-6-luna-healthcare`, `gpt-6.1-terra-healthcare` and `gpt-6.3-astra-healthcare`. The two replay rows use Pi's real older responses from `?pi-version=1.5.0` as fixture data with the new compatibility code. They do not measure an old binary. Both legacy responses had a minimum version of 1.2.1. Both public ones reported 1.7.1. The application always sends its actual client identity.

The live check took 906 ms cold and 358 ms on relaunch. Both providers returned 304 to both clients on relaunch. The 68,013-byte Pi catalog cache retained its inode and modification time. The test compared the credential file byte for byte. Timings include network variability and test instrumentation. Project opening and Home do not await either request.

## models.dev

| Measured quantity | First launch | Relaunch |
| --- | ---: | ---: |
| Public feed status | 200 | 304 |
| Decoded response bytes | 6,951,624 | 0 |
| Background preparation including network | 710 ms | 192 ms |
| Open warmed list and selected provider detail | 5 ms | 6 ms |
| Longest interval on a 4 ms event-loop probe | 28 ms | 21 ms |

The usable index contained 8,413 models across 304 providers, with 366 models in the OpenRouter detail sample. The cache adds 255,012 bytes to the profile. It held the same inode and modification time on relaunch. The decoded byte count excludes headers, TLS and compression. A zero-byte body still involves one conditional HTTP request.

Five matched local trials replayed the same body. The previous synchronous full parse took a median of **143 ms**. Reading the compressed index plus a simulated 304 took **41 ms**. These measurements isolate catalog work. They do not measure total launch time, drive wear or a universal speedup.

## Regression checks

The desktop fixture held Pi's response until the user had typed a draft, selected GPT-6.3 Astra and searched for a new ID. The synthetic **Orchard Preview** entry appeared in the open picker. The draft, selected model, search string and keyboard focus stayed intact. The test also verified a real models.dev cache file from Electron's worker. These two frames show the transition in the same build.

| Waiting for refresh | Response applied |
| --- | --- |
| [![Filtered picker waiting for the fixture](../qa/model-discovery-before.png)](../qa/model-discovery-before.png) | [![Matching model in the same picker](../qa/model-discovery-after.png)](../qa/model-discovery-after.png) |

- A trusted project opened while both mock feeds were held. Releasing one updated the focused chat without switching the session or waiting for the other feed.
- Offline startup, expired personalized OAuth, a shell command credential, changed endpoint, unsupported API, invalid metadata, overlapping requests, provider removal and an SDK catching up all have regression coverage.
- An Add Provider key was saved through Pi, reopened from a separate offline runtime and removed with its provider. The unrelated key survived. No key appeared in the public request, model configuration, registry or the returned state.
- The focused Linux suite passed 421 checks with one Windows-only skip. Three production Electron flows covered live picker changes, recovery after a failed catalog read and consistent effort controls.

## Second live check

On 14 December the [Pi probe](verify16-pi-catalog.json) again showed 53 choices before refresh and 56 after. It took 863 ms cold and 307 ms on relaunch. The cached file and test credentials were unchanged. The public model also appeared in both replays of the older gated catalog. The current SDK already included it.

The [models.dev probe](verify16-models-dev.json) returned the same provider and model counts. After a fresh 6,951,589-byte response, a conditional request returned 304 with zero body bytes. The warmed picker took 13 ms and 10 ms to open. Under concurrent tests the largest event-loop interval during cold preparation reached 163 ms. These background timings depend on network and machine load.

## Release candidate

The [tested source](https://github.com/Master0fFate/fateUI/commit/56d289d57b52bebcbeda7c677697bcd38514b82f) repeated both public probes on 14 December. The [Pi picker](current26-pi-catalog.json) refreshed from 53 to 56 entries in 460 ms and revalidated in 291 ms. The offline restart still showed all three additions. The credentials and cache stayed byte-identical. Replaying the two older feeds again added GPT-6.3 Astra to both. These checks cover discovery and compatibility. They did not make billable requests or test account entitlements.

The [models.dev index](current26-models-dev.json) contained 8,413 models from 304 providers. It took 647 ms to prepare on a fresh profile and 183 ms on the next launch. A conditional HTTP 304 transferred no new body and left the cached file untouched. The warmed picker took 5 ms and 3 ms to open respectively. These are background refresh and picker timings, measured separately from app startup.

## Repeat the public probes

Use the frozen dependencies, Node 24 and a shell without provider environment variables. Leave `PI_OFFLINE` unset. Each script creates a temporary profile, makes public GET requests, prints JSON and removes its temporary files. Set `FATE_CATALOG_REPORT` to a new file to retain a result. The public lists and response times can change.

```bash
bash persistence-update/benchmarks/pi-catalog.sh
bash persistence-update/benchmarks/models-dev.sh
```

The version selection rules and reasons for previous gates are documented in Pi's [catalog protocol](https://github.com/earendil-works/pi/blob/main/scripts/model-catalog-protocol.ts) and [minimum version history](https://github.com/earendil-works/pi/blob/main/scripts/model-catalog-minimum-version.mjs).
