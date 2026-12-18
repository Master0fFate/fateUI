# Live Control development preview

Live Control is off by default and unavailable in packaged builds. The development preview changes only a numbered sample list inside Fate UI. It cannot capture the desktop, move the system pointer, type into other apps, or send content to models or other services. Dictation remains a separate way to prepare a draft. Neither choosing a mode nor reopening a chat starts listening.

## Run the sample on a qualified workstation

Use a separate qualification workstation, not the daily-use PC on which the startup probe preceded a Windows crash. Use a normal, non-administrator account. Build the application with `pnpm build`. From a separate shell, create a fresh, private test profile with a sample project inside its `workspace` folder. This Windows PowerShell example uses an existing local Electron binary and no downloaded models:

```powershell
$root = Join-Path $env:TEMP ("fate-lc-" + [Guid]::NewGuid().ToString("N"))
$project = Join-Path $root "workspace\scroll-sample"
New-Item -ItemType Directory -Path $project | Out-Null
New-Item -ItemType File -Path (Join-Path $root '.fate-live-control-fixture') | Out-Null
$env:PI_DESKTOP_E2E_USER_DATA = $root
$env:PI_OFFLINE = "1"
$env:FATE_LIVE_CONTROL_PREVIEW = "1"
Start-Process -FilePath ".\node_modules\electron\dist\electron.exe" -ArgumentList "."
```

Run from the checkout. Use a fresh shell and synthetic files, never a copy of an active profile or real credentials. The empty `.fate-live-control-fixture` marker belongs only in the directory you created for this experiment. The preview refuses the app's normal profile, outside Fate/Pi directories, remote launch, development URL and native library overrides. Its Fate, agent and session paths stay inside `$root`. Ordinary native Computer Use and global Dictation shortcuts are off in that instance.

Open and explicitly trust `$project`. Select a local root chat with Full access. Right-click, long-press or press Shift+F10 on the composer microphone. Pick Live Control, then activate the monitor button separately. Choose a sample phrase. The numbered list moves without changing the draft. Try Pause, a manual wheel or arrow action on the list, Resume, and Stop. Alt+Shift+Esc (Option+Shift+Esc on macOS) is reserved for emergency stop; failure to register it blocks the preview. A hidden or unfocused preview window pauses instead of controlling another target. No session or pending input is restored on restart.

In Settings → Voice → Live Control, preview preferences save immediately. Stop the session before changing **Listening mode** to **Push-to-talk**. Start again from the composer monitor, then hold **Hold to speak** in the floating controller with the pointer, or focus it and hold Space or Enter. Release, press Escape, or leave the control to end the hold. Dictation’s global hotkey does not operate Live Control.

**Push-to-talk quick commands** is off by default. When enabled in the synthetic sample preview, a focused hold reveals the attached strip. Press ↑ or ↓ to move one sample row, W to wait, C to continue, X to cancel a pending action, or S to stop the session. These are control-local shortcuts, not global bindings. The grip drags both pills; when the grip has focus, its arrows move the controller and Home resets its position. The separate sample panel still contains the test phrases and diagnostics. The red Stop ends the session at any time; only the composer monitor starts a new one.

Hybrid is a preference only: both processing settings use the same local-only route. The Vision and Speech output tabs show unqualified research candidates, not available models or hardware requirements.

## Verify speech with existing local assets

Before using Electron, run the recognition verifier without a window or audio device. Use a user-authorized local copy of `parakeet-unified-en-0.6b-Q5_K_M.gguf` in a private fixture folder. It must be exactly 540,795,264 bytes with SHA-256 `f9def6f9b4e83ab7d006df3e1b676dfa1f973a3b6da232a9c99fcaa66bcd2836`. See the [pinned upstream NVIDIA terms](https://huggingface.co/nvidia/parakeet-unified-en-0.6b/raw/d4ac992/README.md); the runtime and weights have different licenses. Do not copy a live profile, install remote model code, or redistribute the weights with this preview.

```powershell
$models = Join-Path $root 'fateGUI\models\speech'
pnpm verify:speech-runtime
node scripts/verify-speech-models.mjs --offline "$models" parakeet-unified
```

Place the verified file directly in `$models` before running the verifier or launching the preview. The verifier's `--offline` option is required for this check; without it, the existing explicit verification command can fetch missing models. `--offline` does not use or create a download cache, ignores no digest mismatch, and refuses external runtime overrides. It runs the pinned machine-local runtime on the checked-in synthetic PCM, which says “Please review the current changes before sending the message.” This proves recognition only if it actually runs; the fixture is not a scroll/cancel test. `pnpm verify:speech-runtime` alone only loads the native binding.

For the sample command path, start a separate isolated instance with all three options: `FATE_LIVE_CONTROL_PREVIEW_MIC=1`, Chromium `--use-fake-device-for-media-stream`, and `--use-file-for-fake-audio-capture=<absolute synthetic WAV inside the profile>%noloop`. Without those options, leave the fixture phrases enabled and media capture off. Never use a real recording. On Windows, this creates a disposable 16 kHz mono PCM WAV without playback or microphone input, using the local English System.Speech engine:

```powershell
$wav = Join-Path $root 'scroll-stop.wav'
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
try {
    $voice.SelectVoice('Microsoft David Desktop')
    $voice.SetOutputToWaveFile($wav, $format)
    $phrase = New-Object System.Speech.Synthesis.PromptBuilder
    $phrase.AppendBreak([TimeSpan]::FromSeconds(1))
    foreach ($text in @('Scroll down.', 'Scroll down.', 'Stop.')) {
        $phrase.AppendText($text)
        $phrase.AppendBreak([TimeSpan]::FromSeconds(3))
    }
    $voice.Speak($phrase)
} finally { $voice.Dispose() }
$env:FATE_LIVE_CONTROL_PREVIEW_MIC = '1'
Start-Process -FilePath '.\node_modules\electron\dist\electron.exe' -ArgumentList '.', '--use-fake-device-for-media-stream', "--use-file-for-fake-audio-capture=`"$wav%noloop`""
```

Keep this at the app-owned list; don't try an external target. Select English Live and English or Automatic. In continuous mode, verify the prepared WAV moves the list twice, once per distinct utterance, and the spoken Stop closes the stream. Then test the red Stop/Cancel and push-to-talk release; no stale sample action or draft change may follow. Test literal/background speech separately before enabling more than the sample. With the test-audio path there are no fixture quick commands or hint strip. Downloads are off throughout the isolated preview, including first-use Dictation. Ordinary Dictation outside the preview is unchanged. For an actual offline qualification, disconnect the disposable station's networking; `PI_OFFLINE` skips startup services but is not a network sandbox.

The WAV is an input fixture, not a recording made by Live Control. The recognizer receives short PCM buffers in memory. The app turns stable text into local commands without retaining a separate transcript or a full recording. The native decoder keeps text for its current window. Source code seeks a safe rotation boundary after 10 seconds, pauses before exceeding a 30-second decoder window when no boundary is confirmed, and retains the 180-second outer capture cap. A pause requires explicit Resume. No real-model recognition, seamless rotation or long-session qualification has been run for this checkpoint.

## History and rollback

The preview can add a bounded activity summary to a writable live chat, not a model turn. It contains scroll and takeover counts and command processing time, not transcripts, audio, images or keys. Pi does not persist a new chat that has never had a conversation until its first message. A saved chat opened in read-only preview has no active history writer. Deleting a saved chat deletes its embedded summary; there is no separate index to replay.

Stop Live Control and close only the isolated instance. Verify the fixture lease and recording closed. Unset `FATE_LIVE_CONTROL_PREVIEW` and `FATE_LIVE_CONTROL_PREVIEW_MIC` and omit the Chromium fake-media switches. Reopening must not restore capture or queued input. Use a fresh fixture or a copy of the isolated fixture profile for a rollback rehearsal, never the active desktop profile. `fateGUI/live-control-preview.json` stores preferences only; keep it if you want to retest migration. Don't remove installed models or saved sessions as part of disabling the preview. Keep older builds that elevate the whole application out of the rollback path. See [Computer Use](features.md#computer-use) for known-prior-state Windows policy recovery.

## Native scroll qualification (not enabled)

Passing the sample or loading the speech runtime is not native scroll evidence. The first native checkpoint needs both a target-scoped Live Control adapter and an explicitly authorized disposable standard-user interactive desktop on real target hardware. On Windows check for `Medium Mandatory Level` (`S-1-16-8192`) and a standard result from the actual candidate, not an elevated shell with a different username. Do not use the installed daily app, a live profile, a privileged helper or a UAC workaround. If the OS/adapter cannot identify and exclude protected targets, keep the relevant capture and input disabled.

On the qualified station, disconnect outbound networking for the test. Use a fresh private profile, a trusted local root chat with Full access and one blank local scroll window with a numbered list and an independent count of wheel events/offset. No cloud sign-in, downloads, provider grants, real accounts or external effects. Before each input validate that exact target, its focus, current display bounds/scale and the lease/grant, and require an available emergency chord. Stop rather than retargeting if any check fails. Observe the scroll through the local fixture counter; don't take a full desktop screenshot to verify a row.

1. Start deliberately with an unsent draft and verified local ASR. Say “scroll down” twice as separate commands. Each accepted command must produce exactly one bounded scroll and the draft must not change. Check five reports of the same stable partial give one scroll, not five. The independent next command still works.
2. Test Pause, Cancel and Stop while recognition or dispatch is pending. Exercise the red button and emergency chord independently. Wait for old work to settle. Count zero later input, no stuck key/button/microphone and no automatic restart. Confirm a fresh start works only after explicit action and fresh scope checks. Qualify takeover during drag only after the single-scroll path is safe; don't enable drag just for this test.
3. While a command is pending, switch focus, remove the display, change scale, downgrade access, lock, suspend or occupy the emergency chord. Use other synthetic windows only. No scroll must reach the wrong window. Reconnect/wake/reopen stays off or paused until a fresh check and explicit user action. A test failure means withhold the capability and retain redacted evidence, not widen permissions.
4. Record commit, artifact hash, OS/arch, display identities and scales, input device, permission/status, runtime/model pin/backend and network condition. Use the packet protocol for 30 trials per configuration and for warm/cold timing. Report failures, median, p95 and worst where applicable; every observed takeover/emergency input release must be under 100 ms. Time recognition separately. A fake driver, Xvfb or UI screenshot does not count.

## Build and release gates

These are configured build targets, not a compatibility claim. `package.json`, [cross-platform workflow](../.github/workflows/cross-platform.yml) and [after-pack checker](../scripts/verify-packaged-native-deps.mjs) specify artifact layouts, smoke paths and runtime payload checks. The after-pack checker inspects files and architectures. Installed smoke is not native Live Control qualification. No current-branch installer, signing or notarization result is implied.

| Target | Configured formats and speech payload | Required target evidence not established by this workstation |
| --- | --- | --- |
| Windows x64 | NSIS EXE, transcribe.cpp CPU/Vulkan package | Standard-user installed control, secure-desktop denial with no elevation, shortcuts, physical mic, mixed DPI/displays, Narrator and controlled install/upgrade/rollback. The CI all-users install exercise runs as admin. |
| macOS Apple Silicon | DMG and PKG, arm64 Metal-capable runtime package; Live recognition currently selects CPU | Real arm64 device, both installer paths, permission denial/restore, VoiceOver, Retina/mixed scales, hotkeys and measured runtime/memory. |
| macOS Intel | DMG and PKG, x64 CPU runtime package | Real Intel device and both formats with the same permission/display cases and its own performance/memory record. |
| Linux x64 | AppImage and DEB, CPU/Vulkan package | Real X11 and XWayland sessions checked separately (window scope, capture source, portal/shortcut availability, Orca). Xvfb smoke doesn't qualify either. Native Wayland input is unavailable. |

Before opting in a capability, verify the exact same candidate's installed payload and model/runtime notices, offline use, exclusion and accessibility gates, and clean install/upgrade/rollback with synthetic profile data. Keep packaged activation off while any prerequisite is unresolved. Vision, spoken replies, provider routing and non-repeatable external effects stay off; their acceptance needs compatible offline artifacts, explicit authority, privacy/lifecycle checks and simulated destinations. Never test a real send, purchase or deletion to close a gate. Final Project Persona QA runs once there is a built whole-plan candidate, not on this preview.

Current exact checks and blockers: [Live Control checklist](live-control-checklist.md).
