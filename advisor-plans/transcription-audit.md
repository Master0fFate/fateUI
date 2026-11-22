# Transcription audit

Revision: `907997e10c16c5160704840b91d1dd632ed4846d` (`main`, Fate UI 2.4.1). Scope: local desktop composer, batch and live dictation, global shortcuts, model downloads, native inference, and release QA. Web and remote mode deliberately disable microphone capture (`src/renderer/platform/api.ts:160,248–249`); that is not a missing implementation. Astra subagents reviewed capture, delivery, the engine and release coverage independently. The findings below distinguish what ran from what the source shows. This report does not change the application.

## Fix verification (working tree based on `907997e`)

The findings below describe the original revision. The follow-up used Luna for exploration, Astra workers for implementation, and separate Astra auditors for browser and IPC verification. Verification was local; no release was published.

| Original failure | Result after the changes |
|---|---|
| Send during capture or finalization | In isolated Chromium, recording-click and pending Enter sent **zero** prompts. Live Ctrl+Enter sent **zero** follow-ups, even after Stop resolved while the final event was still held. The corrected final text stayed in the draft; a fresh Ctrl+Enter queued it exactly once. Stop Pi made one abort and zero prompt calls. |
| Push-to-talk starts after release | Releasing during delayed preparation, then allowing it to finish, produced **zero microphone requests and zero recorder starts**. Hotkey input was injected at the desktop bridge. |
| One window can interrupt another | **20/20** synthetic ownership, teardown and routing checks passed against the integrated handlers and production speech service. The non-owner got no transcript; stale or foreign attempts could not start, feed, stop or cancel a replacement. Key-up went to the window that received key-down after focus changed. |
| Stuck download or worklet | Disposable service checks covered terminal download errors and retry. A worklet that never acknowledged Stop released the mic track in about **1 s** and reported an incomplete recording; a normal Stop preserved its final chunk. |
| Duplicate or mistimed audio | All **60** identified frames appeared once. Ten seconds at 16, 44.1 and 48 kHz each produced **160,000** output samples. A stalled renderer feed triggered the backlog warning at **5.1 s** and cleared it on recovery. |
| Native recognition and release smoke | Windows CPU Parakeet recognized the fixture in batch and live modes, with and without live refinement. An unavailable binding produced no success marker. Release promotion now requires a packaged Linux spoken-fixture check; the new hosted job was **not** run here. |

`pnpm typecheck`, desktop main/preload/renderer builds, and the Windows native runtime check passed. Production code now also preserves edits before the insertion target, omits the English hint for auto-detecting multilingual models, and retains full live audio only if refinement is on. Physical microphones, native OS hotkeys, macOS/Linux installers, non-English recognition and the full six-model matrix still need platform QA. The checked-in desktop E2E journey still checks the mic button's pressed style; the send-lock reproduction above was run in a separate disposable Chromium fixture, not by that journey.

## First fix: block sending until transcription finishes

**P1 · Reproduced in Chromium.** In the production desktop Composer, clicking Send while recording dispatched `typed draft` and cleared the editor before transcription had even started. After Stop, with the batch transcription promise still unresolved, pressing Enter dispatched `pending draft` and cleared the editor again. That was **two prompt calls when there should have been zero**. When the result arrived, `spoken words` appeared in the now-empty draft. Completion did not auto-send; a separate Enter did. The destination was a fake desktop API: no real message was sent.

A separate live-mode run confirmed this also affects queued messages: with a running agent and final accuracy enabled, Ctrl+Enter queued `live prefix` as a follow-up while Stop was pending. The final `live prefix corrected` appeared only in the editor. As a control, clicking **Stop Pi** invoked abort once and sent no additional prompt. Both browser checks used the production Composer in isolated headless Chrome 156 with simulated audio and desktop APIs.

The send button, keyboard action, and shared submission handler do not check voice state. Sending directly to a live agent has a separate handler with the same omission. By contrast, Improve Prompt already disables itself when voice is not idle. See `src/renderer/features/chat/Composer.tsx:1442–1479,1683–1687,1792–1800,2843–2855,3183–3188`.

**Required behavior:** A send attempt during active transcription must do nothing to the draft, attachments, or message queue. Do not remember the click and replay it when transcription finishes. The user should see the finished draft and decide whether to send it.

**Recommended boundary:** Lock message submission when this composer starts a dictation attempt, including model preparation and microphone permission. Keep it locked through recording, audio drain, decoding and optional final refinement. Unlock after the final text has been applied, or after cancellation/failure has settled and any retained words are visible. A model download started independently in Settings should not lock ordinary text chat. Keep **Stop recording** and **Stop Pi** available when they are stop actions, not send actions.

**Acceptance:** Exercise Send, Enter, Ctrl/⌘+Enter, queue-follow-up and direct-to-agent delivery with an unfinished transcript. Expect zero dispatches, no queued work, no draft or attachment loss, and an accessible reason why sending is unavailable. Repeat with an empty draft that gains a live prefix. Finishing must not send; one fresh send must deliver the complete reviewed text exactly once. Put the guard at the action handlers as well as on the button.

## Other findings, in priority order

### P1 — Global dictation has no single window or attempt owner

`File → New Window` is supported (`README.md:209`). Hotkey edges and live transcript updates are broadcast to every window, but there is one speech service. Feed, stop and cancel carry no owner or recording ID. A second window whose live start is rejected calls global cancel; even unmounting an idle composer requests cancellation. An old stop, delayed while its audio drains, can also reach the service after a replacement recording has started. This does **not** imply that every idle draft displays every transcript: insertion checks for an active text anchor.

One part was reproduced against the production service with a delayed model loader: cancel returned during startup, then releasing the loader still emitted `active`. The cross-window consequences are source-traced, not a two-window field observation. Evidence: `src/main/index.ts:188–194`; `src/main/ipc/registerIpc.ts:652–659,1659–1684`; `src/main/speech/SpeechService.ts:211–239,375–380`; `src/renderer/features/chat/Composer.tsx:1307–1312,2091–2114`.

Choose one eligible window when the hotkey goes down; reserve the operation before the first await and tie controls, results, and cleanup to it. **Check:** start A, reject B, close B, and change focus; A alone must finish. Then hold A's stop, start a new attempt, and release the old stop. The new attempt must receive neither old audio nor cancellation.

### P1 — Releasing push-to-talk can start recording later

Main emits Stop on key-up, but the composer only acts on Stop in `recording`. Both capture paths first await model setup and microphone access. If the user releases the key during either wait, capture can start afterwards, when the user is no longer holding the key. We reproduced this in Chromium by injecting hotkey edges at the desktop bridge: at release there were zero microphone requests and zero recorder starts. Resolving the pending model preparation, with no second key-down, produced one microphone request, one recorder start and the visible “Stop voice recording” control. This verifies the renderer behavior, not the OS hook. Settings calls this “hold to talk.” The same handler subscribes once and closes over the initial model, live-mode flag and device settings; the toolbar and hotkey can consequently use different settings after a change. `src/main/speech/GlobalHotkeyService.ts:170–181`; `src/renderer/features/chat/Composer.tsx:769–773,1380–1390,2058–2090,2247–2305`.

**Check:** release during a deliberately delayed model load or permission prompt in both modes. No live track may remain and nothing may be inserted. Change the device and model without remounting: the next hotkey and toolbar attempts must use the same new settings.

### P1 — A failed model request can disable dictation, including installed models

With the production downloader and a disposable directory, both a simulated HTTP 503 and a rejected fetch emitted exactly `downloading`, rejected the request, and left no operation for Cancel to cancel. Neither emitted `error`. The app retains the global download flag until a terminal event; the composer refuses to start any model while it is set. A notification about the failure does not clear that flag. `src/main/speech/SpeechService.ts:564–578,606–619`; `src/renderer/app/App.tsx:371–375`; `src/renderer/features/chat/Composer.tsx:2047,2228,3202–3205`.

**Check:** after either failure, expect one terminal event, a useful error, immediate access to an installed model and a working retry without restarting the app. Preserve resumable partial downloads.

### P1 — Live capture can stay open after its time limit or a failed Stop

The three-minute live limit counts **forwarded audio**, not elapsed microphone time. The renderer drops silence, and only the batch recorder has a wall-clock stop timer. A quiet live session can therefore keep the mic open beyond three minutes. Separately, Stop waits for the audio worklet to acknowledge its final flush **before** stopping tracks. If the port accepts the request but never replies or signals an error, that wait has no bound. These are source-confirmed conditions, not observed OS hangs. `src/renderer/features/chat/voiceStream.ts:51–56,230–240,254–268`; `src/renderer/features/chat/Composer.tsx:2089–2114,2299–2305`; `src/main/speech/SpeechService.ts:285–307`.

**Check:** three minutes of silence releases the mic once; a nonresponding worklet releases it within a documented deadline, reports any missing tail, and returns the composer to a usable state. A healthy flush must still deliver the final partial chunk. This matters more once sending is correctly blocked.

### P2 — A delayed result can overwrite unrelated edits or take focus

Batch saves numeric selection offsets and later applies them to the **latest** draft. Live updates replace a numeric anchor and previous span length and focus the textarea on each update. Editing before the original range shifts the text but not the anchor. Batch replaces a selected range; live starts at the selection start without capturing its end. The existing batch selection check appends text *after* the range, which leaves that range undisturbed. `src/renderer/features/chat/Composer.tsx:966–980,2050–2052,2122–2162,2231–2240`; `ComposerVoice.test.tsx:99–123` in the same directory.

**Check:** edit before and inside the dictated range, or focus another field before the result arrives. Preserve unrelated text and focus. If the target no longer matches, offer the transcript for insertion rather than silently replacing other words. Define the same selection behavior for both modes.

### P2 — “Automatic detection” and the actual batch request disagree

The catalog advertises auto-detection for Parakeet TDT v3 and Whisper Turbo. In both cases the production Auto path supplies `en` to batch inference. Nemotron live omits the language on Auto, but switching it to batch supplies `en-US`. These are verified option values, **not** measurements of recognition failure: individual decoders may handle or ignore the hint differently. `src/main/speech/speechModels.ts:63–72,84–85,110–111,126–135`; `src/main/speech/SpeechService.ts:173–179,218–226`; `src/renderer/features/chat/Composer.tsx:2204`.

**Check:** verify the engine contract per model, then decode known non-English speech on Auto and an explicitly selected language. Correct either the request or the catalog promise. English recognition alone cannot validate detection.

## Audio correctness and performance

| Finding | Evidence and effect | Acceptance check |
|---|---|---|
| P2 · Silence gate replays already-sent audio | In the production gate, 60 identifiable 30 ms input frames produced 73 output frames. Speech resumed just after the 55-frame hangover: **13 frames (390 ms)** were forwarded twice. No repeated transcript words were demonstrated. `src/shared/speechGate.ts:33–38,150–175` | Keep pre-roll only for unsent frames; each emitted frame must occur exactly once and in capture order across close/reopen. |
| P2 · Fallback resampler runs fast | Executed the actual worklet processor with 128-sample blocks for 10 seconds. Expected about 160,000 samples. At 16 kHz: **160,000**; at 44.1 kHz: **160,248**; at 48 kHz: **161,250**. This affects the fallback graph, not the normal 16 kHz graph; no word-error impact was measured. `src/renderer/features/chat/voiceStream.ts:157–172,210–216` | Stream a ramp in blocks and compare its sample count and positions with continuous conversion at all three rates. |
| P2 · Lag warning observes the wrong queue | The renderer awaits one IPC feed at a time. Main reports its own backlog (normally at most a 2 s feed), while the UI waits for **5 s**. Holding the first feed pending and pushing 34 × 300 ms voiced chunks produced **one send and a backlog failure**; the waiting audio was in the renderer. `src/renderer/features/chat/voiceStream.ts:77–105`; `src/main/speech/SpeechService.ts:399–409,441–443`; `src/renderer/features/chat/Composer.tsx:177,1349–1355`; `src/shared/speech.ts:5–14` | Show lag as the renderer backlog crosses 5 s, before the 10 s limit, even if no IPC reply arrives; clear it after recovery. |
| P2 · Live PCM retained with refinement off | Main keeps every accepted PCM buffer until teardown, though only the optional accuracy pass needs the history. At the cap, **180 × 16,000 × 4 = 11,520,000 bytes** of sample payload, apart from native memory and allocation overhead. This is a bounded retention cost, not a leak or a measured process-RSS figure. `src/main/speech/SpeechService.ts:285–307,357–359,512–529` | Keep counting samples, but release completed feeds when refinement is off. Verify the cap, output order and final text remain unchanged. |

### Measured native baseline

Windows x64, AMD Ryzen 9 5900X, Node 24.21.0, checkout `transcribe-cpp` 0.2.3, production `SpeechService`, existing Parakeet Unified English model, CPU. A local speech synthesizer generated 3.920 s of 16 kHz mono audio saying “Please review the current changes before sending the message.” No microphone, model download or network request was used. The runtime verification command also passed: `env -u TRANSCRIBE_LIBRARY node scripts/verify-speech-runtime.mjs`.

| Mode | Measured time | Output |
|---|---|---|
| Batch, first model load in this process | 1,048 ms | All expected words and punctuation |
| Batch, model already loaded | 507 ms, 508 ms | Same text both times |
| Live, warm, no final accuracy pass | 683 ms feeding; 639 ms from Stop to final | All expected words; no final period |
| Live, warm, final accuracy pass on | 710 ms feeding; 1,133 ms from Stop to final | All expected words and the final period |

Live chunks were delivered in order **without real-time pacing**; feed time is not time-to-first-word. The extra pass added 494 ms after Stop in this comparison. These are service timings for one short, clean English clip and one machine, not a p95, word-error rate or all-model benchmark. There is no basis here to blame the decoder for freezing the UI: the installed binding dispatches model load and inference asynchronously (`transcribe-cpp/dist/index.js:169,635,1087`). Profile low-end hardware before changing engine threads or backend policy.

## What QA currently misses

- **Packaged health is not recognition.** A failed runtime import/probe is converted to CPU status. The ordinary packaged smoke prints `PI_DESKTOP_SPEECH_OK` from that status; actual batch/live inference is a manual, default-off workflow option. Even the optional checks use zero-filled PCM and do not require expected words. That is a false-green path, not evidence that a shipped installer is broken. Separate “binding loaded” from “speech decoded”; require a real local binding probe per installer target and a known spoken fixture before release promotion. `src/main/speech/SpeechService.ts:659–672`; `src/main/bootstrap/productionSmoke.ts:45–60,65–88`; `.github/workflows/cross-platform.yml:18–21,60–62`.
- **The E2E fixture is materially different from production.** It defines three of six models, marks Nemotron non-streaming, discards events and returns constant text. The desktop journey checks the mic button's pressed style; it does not prove that the finished words arrive or that sending is blocked. The separate model verifier duplicates three definitions, uses tones and logs text rather than asserting expected words. Keep deterministic fixtures for interaction tests, use production catalog metadata, and keep native recognition coverage separate. `tests/e2e/main.ts:123–140`; `tests/e2e/pi-desktop.spec.ts:174–195`; `scripts/verify-speech-models.mjs:21–59,126–152`.
- **Settings can overstate what is active.** Detected Metal hardware can show “GPU acceleration active” while a live model is intentionally forced to CPU. A conflicting toggle hotkey can be saved even though registration failed; Settings then displays instructions to use it. On macOS an undetermined microphone permission is requested and awaited before the first window, not at first dictation. Show the effective backend and binding, and request access when the user chooses voice. `src/main/speech/SpeechService.ts:659–670,703–712`; `src/renderer/features/settings/SettingsDialog.tsx:651–653,964–973`; `src/main/speech/GlobalHotkeyService.ts:98–124`; `src/main/ipc/registerIpc.ts:1603–1608`; `src/main/index.ts:487–498,560`.

## Recommended order

1. Fix and verify the send rule first. It is a stated requirement with a browser reproduction. Pair it with bounded stop/error recovery so a stuck recorder cannot permanently lock the draft.
2. Give each recording a single owner and lifecycle from preparation through final insertion; use it for key-up, window/session changes, cancellation and stale results. Fix the independent download terminal-event bug in parallel.
3. Fix gate duplication, sample-rate drift and language routing before comparing model accuracy. Then measure actual first-word and stop-to-edit latency, peak memory and recognized words over short/long, clean/noisy and multilingual fixtures on representative hardware.

Not exercised here: physical mics, OS-level hotkey registration, two actual Electron windows, installed macOS/Linux artifacts, the other five models, noisy or accented human speech, or a full CI run. No new unit tests, dependency installs or application changes were made.
