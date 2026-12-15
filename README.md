<div align="center">

<a href="https://raw.githubusercontent.com/Master0fFate/fateUI/refs/heads/persistence/persistence-update/fateUI-showcase-1080p60.mp4">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="persistence-update/showcase-light.png">
    <img src="persistence-update/showcase-dark.png" alt="Your agent. Your rules. Download the 39-second Fate UI showcase." width="100%">
  </picture>
</a>

<sub><a href="https://raw.githubusercontent.com/Master0fFate/fateUI/refs/heads/persistence/persistence-update/fateUI-showcase-1080p60.mp4">Download showcase</a> · MP4 · 1080p60 · <a href="persistence-update/qa/showcase.md">Transcript</a></sub>

# Fate UI

### Your coding agent. A workspace you control.

A local-first desktop workspace for the real [Pi coding agent](https://github.com/earendil-works/pi).<br>
Keep conversations, agents, browser context, files, Git, and terminals in one place.

[![Platforms](https://img.shields.io/badge/Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-Desktop-333a46?style=flat-square)](#download)
[![License](https://img.shields.io/badge/License-Apache--2.0-6f63ff?style=flat-square)](LICENSE)
[![Build and package](https://github.com/Master0fFate/fateUI/actions/workflows/cross-platform.yml/badge.svg)](https://github.com/Master0fFate/fateUI/actions/workflows/cross-platform.yml)

[**Download**](#download) · [**Get started**](#get-started-in-60-seconds) · [**Skins**](#skins-and-themes) · [**Documentation**](docs/README.md) · [**Changelog**](CHANGELOG.md) · [**Contribute**](CONTRIBUTING.md)

</div>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="screenshots/fate-ui-light.png">
  <img src="screenshots/fate-ui-dark.png" alt="Fate UI: a coding conversation beside project navigation and a Git diff" width="100%">
</picture>

<p align="center"><sub>Actual Electron interface. Screenshots use a local demonstration project and illustrative agent messages.</sub></p>

## Built for the whole coding session

An agent should not turn your workspace into a black box. Fate UI brings the conversation and the evidence together: see the tools running, inspect the changes, follow delegated work, and decide what happens next.

<table>
<tr>
<td width="50%" valign="top">

### Delegate with clear ownership

Run individual agents or dependency-based workflows through one execution engine. Choose each agent’s model, reasoning effort, tools, and skills. Agents share the current checkout by default. Choose isolated Git worktrees for parallel edits. The parent reviews and integrates isolated changes. [Finished agents and their clean checkouts retire automatically](docs/agent-orchestration.md#automatic-cleanup) after handoff.

Build a [reusable team](examples/teams/release-review) under **Settings → AI settings → Skills & teams**. Save the members, handoff order and Persistence preferences as a Pi skill.

[Agent orchestration →](docs/agent-orchestration.md)

</td>
<td width="50%" valign="top">

### Give the agent useful context

Browse inside the workspace, select page elements, and attach browser annotations to the conversation. Add files, images, and saved-session references without losing your place.

[Browser and session context →](docs/features.md)

</td>
</tr>
<tr>
<td valign="top">

### Review the work, not just the answer

Inspect changes in Monaco, attach local notes to changed lines, and check GitHub PR status for the current commit. Preview Word documents and leave notes without modifying the source. Use Git history and the activity timeline to investigate changes.

[Files, Git, and activity →](docs/features.md)

</td>
<td valign="top">

### Keep working across turns

Choose **Persistence** at the end of the effort slider and send a prompt. Fate uses the model’s best available reasoning setting, continues across turns and checks the result. On desktop, **Run → Activity** shows how long the session has worked.

[Persistence and recovery →](docs/persistence.md)

</td>
</tr>
<tr>
<td valign="top">

### Restyle the workspace

**Default**, optional **Angelcore** and **M3 Expressive** presets, independent palettes and fonts, and [local skin packs](docs/skins.md). Drop in an image that Fate dithers locally behind the conversation.

[Skins and themes →](#skins-and-themes)

</td>
<td valign="top">

### Voice, images, and memory

Optional local voice transcription, image generation, and ambient audio. Reviewed Memory Learning stores global preferences and project notes you actually accept.

[Memory Learning →](docs/project-learning.md)

</td>
</tr>
<tr>
<td valign="top">

### Let the agent use your computer

Turn on computer use for a Full access session and the agent can see your screen and use the mouse and keyboard. An overlay shows only while it acts and goes away when it is done; its Stop button or Alt+Shift+Esc stops Pi from anywhere. It is off by default and relaunches Fate UI elevated.

[Computer use →](docs/features.md#computer-use)

</td>
<td valign="top">

### Run Fate where the code lives

Keep the agent running on another machine with the Node companion. Work on it from the desktop app over SSH or from a browser, with one controller at a time and an explicit permission ceiling.

[Remote hosts →](docs/v2/current-status.md)

</td>
</tr>
</table>

## Skins and themes

<img src="persistence-update/qa/3.0.2/detail/orbit-session.png" alt="Fate UI with the Angelcore skin, Monochrome palette, and a locally dithered conversation background" width="100%">

<p align="center"><sub>Angelcore with the Monochrome palette and the <a href="examples/wallpapers/Orbit.png">Orbit wallpaper</a>. For this look, choose Mono dither, 34% density and 18% strength.</sub></p>

You can change how Fate UI looks without changing how it works. Skins restyle the chrome. Colors, fonts, and a background stay independent, so Angelcore can sit on Monochrome, Default can keep a Pi theme, and an imported pack does not rewrite models, permissions, or the session.

<table>
<tr>
<td width="50%" valign="top">

### Skins

**Default** is the established workbench. **Angelcore** is the compact terminal-style surface: text actions, a command composer, labeled transcript entries, and a numeric context gauge. **M3 Expressive** uses a continuous tonal shell, shaped navigation, and a floating composer; its matching dark palette is selected independently. All three remain the same GUI underneath — browser, Monaco, trust prompts, and the manual terminal. See [M3 Expressive design and screenshots](docs/m3-expressive.md).

[Design your own skin](docs/skins.md#create-a-pack-in-settings) in **Settings → Skins** or try [Quiet Orbit](examples/skins/quiet-orbit). Edit 20 colors and preview the Persistence rail as Wave, Dither or Static. Install directly or export a folder to share. Packs can restyle owned surfaces, bundle fonts, and ship a still background. They cannot add scripts, remote assets, or new privileges.

[Skins →](docs/skins.md)

</td>
<td valign="top">

### Color, type, and background

New profiles start in Graphite. Choose another built-in palette, a custom `themes.json` or a Pi theme from a trusted project. Interface font and code font are separate.

In **Settings → Skins**, choose a PNG, JPEG or WebP. Adjust the spacing with **Density** and the opacity with **Strength**. Click the eye to preview changes over your workspace. Fate UI remembers each effect’s density on this device. [See the seven effects](persistence-update/qa/3.0.2/README.md#wallpapers).

[Themes →](docs/themes.md)

</td>
</tr>
</table>

## Download

[**Latest stable**](https://github.com/Master0fFate/fateUI/releases/latest) · [**3.0.2-beta · Persistence**](https://github.com/Master0fFate/fateUI/releases/tag/v3.0.2-beta) · [Beta notes](.github/release-notes/v3.0.2-beta.md) · [All releases](https://github.com/Master0fFate/fateUI/releases)

Choose your installer under **Assets**. Beta updates are opt-in. Stable clients stay on the stable channel.

| Platform | Architecture | Installer |
| :-- | :-- | :-- |
| Windows | x64 | `.exe` |
| macOS | Apple Silicon · Intel | `.dmg` or `.pkg` |
| Linux | x64 | `.AppImage` or `.deb` |

> [!IMPORTANT]
> **Windows SmartScreen and macOS Gatekeeper may warn or block launch.** Windows Authenticode, Apple Developer ID signing and macOS notarization are unavailable. The 3.0.2-beta download includes `SHA256SUMS` for integrity checks. It has no separate update signature. See [how to verify downloads and upgrade](docs/signed-updates.md).

## Get started in 60 seconds

### 1. Install Fate UI

**Using native Pi Durable?** Stop Fate UI and any host that owns the profile. [Back it up before upgrading to Pi 1.10](docs/sdk-compatibility.md#upgrading-from-pi-15-to-110). Older versions cannot reopen the upgraded database.

- **Windows:** run the installer. Keep **Add Fate UI to PATH** selected for the `fate` command, then open a new terminal.
- **macOS:** choose your architecture. The `.pkg` installs the app and the `fate` launcher; the `.dmg` lets you copy the app to Applications.
- **Linux:** install the `.deb`, or make the AppImage executable and launch it. Use the **actual published filename** from Releases; a source-tree version does not mean its installer exists.

```bash
# Debian / Ubuntu (replace VERSION with the downloaded release number)
sudo apt install ./Fate-UI-VERSION-Linux-x64.deb

# Portable AppImage (same downloaded version)
chmod +x Fate-UI-VERSION-Linux-x64.AppImage
./Fate-UI-VERSION-Linux-x64.AppImage
```

If a pinned Linux shortcut stops opening Fate UI after an upgrade, unpin it and pin the new entry from Applications. The profile location and `fate` command are unchanged.

### 2. Connect your provider

On Home choose **Connect provider** or enter `/login`. Sign in with a supported account or API key. The model picker appears once a model is available. If all models are hidden, **Enable models** opens their visibility settings.

The provider dialog searches built-in providers and, when available, the **models.dev** catalog. Use the pricing icon beside a selected model to check published rates. Your provider plan determines the actual charge.

**No separate Pi terminal installation is required.** Fate UI embeds the Pi SDK directly. Switching from Pi Terminal? Fate shares your Pi sessions, user settings, skills, prompts, and global extensions. It copies provider files on first use; if you already used Fate, open **Settings → MCP → Switch from Pi Terminal** to import missing provider entries and compatible global MCP servers. Keep `~/.pi/agent` and any third-party server runtimes when you uninstall the Pi command. [Migration checks and limits →](docs/mcp.md#existing-pi-agent-mcp-setups)

### 3. Open a project and start working

Use **Choose folder** to prepare a new chat. Type your request before or after choosing the folder. If setup is incomplete, Enter and the icon beside your draft perform only the next setup step. Check the folder, model and access level before sending with the up arrow. **Switch branch now** changes the local Git checkout immediately, including when agent access is Read-only.

Use **Open project** to browse the workspace and sessions, or launch from your terminal.

```bash
cd /path/to/project
fate
# Or: fate /path/to/project
```

Run `fate --help` for desktop options or `fate connect --help` for saved profiles. Use `fate -- PATH` for folders named like a command or flag.

For a first run, choose **Read-only** in a small project, send the following request, and review the trust prompt. Only trust folders whose code you are willing to run.

```text
List the top-level files and tell me which command runs the project's tests.
```

Check the reply against the files in the project sidebar. Open the tool activity to see which files the agent read.

Later `fate` launches reuse the running workspace. **File → New Window** opens another synced view. In the current V2 candidate, `--new-instance` selects a separate Chromium profile slot, but startup is refused while another core owns the same canonical Fate data root. Independent shared-data runtimes remain an unresolved ownership requirement. [Sessions and processes →](docs/sessions-and-processes.md) · [V2 candidate status →](docs/v2/current-status.md)

On Windows and macOS, closing the last Fate UI window hides it to the tray without stopping the app or reloading the window. Double-click the tray icon or choose **Open Fate UI** from its menu to restore it. On Linux, the last window minimizes so it remains accessible from the taskbar even if your desktop doesn't show tray icons. Desktops with tray support can also use their native tray activation or **Open Fate UI** from the tray menu; some shells require an extension to display StatusNotifierItem icons. Closing an extra window still closes that window. To stop the app, choose **Quit Fate UI**.

## Local-first, with explicit boundaries

Projects, session history, settings, and credentials are stored locally. **Prompts and selected context are sent to the AI provider you configure.** Browser pages, provider discovery, optional downloads, and other network-enabled features also use the network; local-first does not mean offline-only.

| Boundary | What it means |
| :-- | :-- |
| Project trust | **Open project** offers **Trust and open**, **Open without Pi**, and **Cancel**. Sending from Home offers **Trust and start chat** and **Cancel**. Cancel keeps your draft. |
| Read only | Fate's governed project-write and shell tools are unavailable. |
| Edit files | Agent file operations remain project-confined; agent shell execution is unavailable. |
| Full access | The initial default for fresh trusted local chats. This grants unsandboxed access with your account’s permissions. You can change the default in **Settings → Workspace**. |
| Computer use | Off by default. Needs Full access, relaunches Fate UI elevated, and lets the agent see the screen and use the mouse and keyboard. The overlay shows only while the agent acts; its Stop button stops the session. |
| Agent worktrees | Worktrees separate files while retaining the same operating system permissions. The parent agent [reviews and integrates isolated edits](docs/agent-orchestration.md#automatic-cleanup) into its current branch. |
| Local credentials | Fate’s provider store is separate from Pi Terminal’s; existing credentials copy on first run, and missing entries can be imported later without replacing Fate values. |

Project trust and chat permissions are separate. Existing sessions without a saved grant fall back to Read-only. Saved grants restore within host and parent limits. Corrupt or unreadable permission storage blocks execution. A higher grant takes effect after a successful save. Preserve any incomplete write record for recovery. The manual terminal and trusted user extensions have separate authority.

Keep important work backed up and review changes before merging or deploying. Activity links and local hash records aid investigation; they are not tamper-proof proof of authorship. [Architecture and security →](docs/architecture.md)

Fate UI is an independent community project, not an official Pi distribution.

## Explore the documentation

| You want to… | Start here |
| :-- | :-- |
| Understand the workspace | [Features](docs/features.md) |
| Use charts, calculators and forms in chat | [Interactive answers](docs/intelligent-answers.md) |
| Delegate and review agent work | [Agent orchestration](docs/agent-orchestration.md) |
| Run longer tasks and manage the queue | [Persistence](docs/persistence.md) · [Sessions](docs/sessions-and-processes.md) |
| Customize the interface | [Skins](docs/skins.md) · [Themes](docs/themes.md) |
| Review and save useful project knowledge | [Memory Learning](docs/project-learning.md) |
| Build or stage a release | [Development and release](docs/development.md) |
| Evaluate the V2 desktop/web/remote candidate | [Status and support matrix](docs/v2/current-status.md) · [Setup](docs/v2/quickstart.md) · [Limits](docs/v2/security-and-limits.md) |
| Report a security issue | [Security policy](SECURITY.md) |

## Build with us

Found a bug or have a focused feature idea? [Open an issue](https://github.com/Master0fFate/fateUI/issues). For code contributions, start with [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities privately through [GitHub Security Advisories](https://github.com/Master0fFate/fateUI/security/advisories/new).

[OpenUI by Thesys](https://github.com/thesysdev/openui) powers interactive answers in Fate UI. Charts and controls run locally with your selected Pi model.

Fate UI is licensed under [Apache-2.0](LICENSE). Distribution requirements and third-party attribution are documented in [NOTICE](NOTICE), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), and [FONT_LICENSES.md](FONT_LICENSES.md). The license does not grant trademark rights; see [TRADEMARKS.md](TRADEMARKS.md).
