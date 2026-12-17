# Live Control development preview

Live Control is off by default and unavailable in packaged builds. The development preview changes only a numbered sample list inside Fate UI. It cannot capture the desktop, move the system pointer, type into other apps, or send content to models or other services. Dictation remains a separate way to prepare a draft. Neither choosing a mode nor reopening a chat starts listening.

## Run the sample on a qualified workstation

Use a normal, non-administrator account. Build the application with `pnpm build`. From a separate shell, create a fresh, private test profile with a sample project inside its `workspace` folder. This Windows PowerShell example uses an existing local Electron binary and no downloaded models:

```powershell
$root = Join-Path $env:TEMP ("fate-lc-" + [Guid]::NewGuid().ToString("N"))
$project = Join-Path $root "workspace\scroll-sample"
New-Item -ItemType Directory -Path $project | Out-Null
$env:PI_DESKTOP_E2E_USER_DATA = $root
$env:PI_OFFLINE = "1"
$env:FATE_LIVE_CONTROL_PREVIEW = "1"
Start-Process -FilePath ".\node_modules\electron\dist\electron.exe" -ArgumentList "."
```

Run from the checkout. The preview refuses outside `FATE_GUI_DATA_DIR`, `FATE_LOCK_DIR`, `PI_CODING_AGENT_DIR`, `PI_CODING_AGENT_SESSION_DIR`, a remote launch, or a development URL. Use a fresh shell and isolated synthetic files, never a copy of an active profile or real credentials. The preview builds its own data, agent and session paths inside `$root`. Ordinary native Computer Use is off in that instance.

Open and explicitly trust `$project`. Select a local root chat with Full access. Right-click, long-press or press Shift+F10 on the composer microphone. Pick Live Control, then activate the monitor button separately. Choose a sample phrase. The numbered list moves without changing the draft. Try Pause, a manual wheel or arrow action on the list, Resume, and Stop. Alt+Shift+Esc (Option+Shift+Esc on macOS) is reserved for emergency stop; failure to register it blocks the preview. A hidden or unfocused preview window pauses instead of controlling another target. No session or pending input is restored on restart.

In Settings → Voice → Live Control, preview preferences save immediately. Stop the session before changing **Listening mode** to **Push-to-talk**. Start again from the composer monitor, then hold **Hold to speak** in the floating controller with the pointer, or focus it and hold Space or Enter. Release, press Escape, or leave the control to end the hold. Dictation’s global hotkey does not operate Live Control.

**Push-to-talk quick commands** is off by default. When enabled in the synthetic sample preview, a focused hold reveals the attached strip. Press ↑ or ↓ to move one sample row, W to wait, C to continue, X to cancel a pending action, or S to stop the session. These are control-local shortcuts, not global bindings. The grip drags both pills; when the grip has focus, its arrows move the controller and Home resets its position. The separate sample panel still contains the test phrases and diagnostics. The red Stop ends the session at any time; only the composer monitor starts a new one.

Hybrid is a preference only: both processing settings use the same local-only route. The Vision and Speech output tabs show unqualified research candidates, not available models or hardware requirements.

The fake-audio path is gated separately by `FATE_LIVE_CONTROL_PREVIEW_MIC=1` and Chromium’s `--use-fake-device-for-media-stream` and `--use-file-for-fake-audio-capture=<absolute synthetic WAV inside the profile>` switches. It needs an already installed, verified English Live model. Hold to speak still controls recording in push-to-talk mode, but there are no fixture shortcuts or hint strip on this path. Model downloads are blocked in the isolated preview, including on first-use Dictation. The stream stops at its limit and needs explicit Resume. Physical Live Control microphone capture is not enabled. The ordinary Dictation device permission and download paths are unchanged outside the preview.

## History and rollback

The preview can add a bounded activity summary to a writable live chat, not a model turn. It contains scroll and takeover counts and command processing time, not transcripts, audio, images or keys. Pi does not persist a new chat that has never had a conversation until its first message. A saved chat opened in read-only preview has no active history writer. Deleting a saved chat deletes its embedded summary; there is no separate index to replay.

Stop the preview, close only the isolated instance, and unset `FATE_LIVE_CONTROL_PREVIEW` in that shell. Existing app settings stay in their original format. `fateGUI/live-control-preview.json` inside the isolated profile stores preferences only and may be removed from that profile after it closes. Keep older builds that elevate the whole application out of the rollback path. See [Computer Use](features.md#computer-use) for known-prior-state Windows policy recovery.

## Qualification still required

- Windows x64: a standard-user installed build and isolated desktop for the shortcut, takeover, target and native input/capture matrix. No isolated administrator helper is shipped.
- macOS Apple Silicon and Intel: actual devices and both installer formats; native Microphone, Accessibility and Screen Recording, VoiceOver, display scaling and the accelerator.
- Linux x64: installed DEB/AppImage, separately qualified X11 and XWayland permissions and source identity, Orca and shortcut availability. Native Wayland desktop automation remains unavailable.
- All platforms: physical recording and recognizer confidence, exclusion guarantees for capture/input, device loss, power/session changes, any real external action, vision/speech runtime availability and licensing, memory and cold/warm measurements, and upgrade/rollback rehearsals. No live model/agent routing, spoken feedback, privileged helper or external effect may be enabled from this preview.

Current exact checks and blockers: [Live Control checklist](live-control-checklist.md).
