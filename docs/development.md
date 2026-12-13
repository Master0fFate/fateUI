# Development and release

How to build, verify, package, and release Fate UI from source. For the contribution workflow, code review expectations, and licensing of contributions, see [CONTRIBUTING.md](../CONTRIBUTING.md).

## Prerequisites

- Node.js **22.19.0 or newer**
- pnpm **12.14.0**
- Git on `PATH`
- A Windows, macOS, or Linux desktop environment
- Build tools for native modules on Linux (`build-essential` and Python 3)

## Setup

```bash
git clone https://github.com/Master0fFate/fateUI.git
cd fateUI
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

The launcher starts Vite and watches the main and preload builds in parallel. Electron opens when both builds and the renderer are ready. Dependency checks run in the background. Use `pnpm deps:check` to see available updates or `PI_OFFLINE=1` to skip the background check.

Each checkout gets its own Chromium profile in the system temporary directory. Override it with `PI_DESKTOP_DEV_PROFILE`. By default, development and installed copies still share Fate data (`~/.pi/fateGUI`) and Pi sessions (`~/.pi/agent`). Close the other copy before using the same data. To run both, set `FATE_GUI_DATA_DIR` and `PI_CODING_AGENT_DIR` to separate development directories. Keep the same profile lock root for all processes that use a data directory.

Before opening an existing native Durable profile with Pi 1.10, stop its owners and back it up. The database upgrade is one-way. See [SDK compatibility](sdk-compatibility.md).

## Verification

```bash
pnpm typecheck       # strict TypeScript
pnpm test            # Vitest unit/integration suite
pnpm test:e2e        # Playwright Electron suite
pnpm test:v2         # portable host and adapters
pnpm test:network    # isolated loopback host and CLI
pnpm test:web        # Chromium with both host storage modes
pnpm test:browser-smoke  # built browser bundle against a temporary host
pnpm verify          # typecheck + tests + E2E
pnpm build           # production main/preload/renderer bundles
pnpm smoke           # production-entry smoke test
pnpm package         # target-native unpacked package + packaged smoke
pnpm dist            # target-native installer artifacts
```

Both browser commands use an installed Chromium from the Playwright cache. For a separate installation, set `FATE_WEB_CHROMIUM_EXECUTABLE` to its absolute executable path. The runners reject an invalid override and never download a browser. Use the matching Playwright browser for release verification.

The production smoke test also checks the music player. For `pnpm smoke`, install `yt-dlp` on `PATH` or set `YT_DLP_PATH` to the absolute path of a verified executable outside the checkout. Installer builds prepare a pinned copy automatically.

The `test` and `test:watch` scripts resolve Electron before starting Vitest workers. Electron 43 installs its binary on first use; doing this once prevents parallel test imports from extracting into the same directory on a fresh checkout.

`node-pty`, transcription libraries, and other native dependencies are built or selected on the target operating system. Do not treat cross-compilation as equivalent to a native build.

To refresh the README examples, run `pnpm build:e2e` followed by `node scripts/capture-readme-shot.mjs --mode dark` and `node scripts/capture-readme-shot.mjs --mode light`. The capture uses a temporary Git project and simulated replies. Use `--out PATH` to preview a screenshot elsewhere.

## Performance checks

Run these fixtures on the same machine, one at a time, and compare medians. They use synthetic sessions and local browser traffic.

```bash
FATE_PROFILE_SESSIONS=1 pnpm exec vitest run scripts/session-workload.test.mjs --maxWorkers=1
FATE_PROFILE_PREVIEWS=1 pnpm exec vitest run scripts/session-workload.test.mjs --maxWorkers=1
FATE_PROFILE_RUNTIME=1 pnpm exec vitest run scripts/runtime-workload.test.mjs --maxWorkers=1
pnpm test:web assetDelivery.spec.ts --repeat-each=3
pnpm profile:live
```

On Linux, run `pnpm build` once, then `xvfb-run -a node scripts/profile-sidebar.mjs 24 64 8`. The arguments set the folder count, chats in the active folder and open/close repetitions. The fixture creates a temporary offline profile. It toggles a second folder with the active folder first collapsed and then expanded. Divide `scriptMs` or `taskMs` by `operations` for the work per toggle. Each value in `times` measures milliseconds from a simulated click to the second animation frame. For comparisons, run the same script from each checkout after building it.

The session fixture uses 640 JSONL files. Its Linux read counter includes cached reads. The preview check measures retained JavaScript heap after collection with 320 large pasted logs. The runtime fixture measures the event buffer and store. The live profile adds Electron, IPC and rendering. The browser test counts built assets on first and repeat visits.

## Independent Node server package

Build the Linux x64 server-only preparation with `pnpm package:server --without-web --with-terminal --store-dir /absolute/pnpm-store`. Packaging builds the CLI and server entries, then installs a minimal runtime closure into a clean stage from the existing frozen lock. It prefers the approved store and preserves the existing supply-chain policies. Use `--offline` only when the locked package data and policy metadata are cached. Supply supported Node headers through `npm_config_nodedir` when the terminal package needs a source build. Omit `--with-terminal` to exclude that optional native dependency, or use `--without-web` to omit browser assets.

The package uses no copied checkout or Electron native module tree. It contains exact dependency/license records, unchanged existing patches, a public manifest, checksums and a package smoke command. Only a completed real target smoke adds a tested target to the manifest. The web-enabled package additionally captures exact browser/worker module and font owners, versions and license texts. The [fixed-viewport adaptation](v2/fixed-viewport-scroll.md) removes `react-remove-scroll-bar@2.3.8` from the current source dependency graph; its attribution remains unresolved for older artifacts that include it. Preserve the strict notice gate and verify the actual candidate's emitted modules and complete notices; a passing standalone web build does not establish web-enabled package notice closure. Windows verification and manual host-service checks remain separate gates. See [the server package guide](../build/server-package/README.md) for startup, verification and rollback commands.

## Build an installer from source

To build an installer from source, install the platform prerequisites above, check out the desired tag, run `pnpm install --frozen-lockfile`, then run `pnpm dist` (or `pnpm dist:artifacts` to skip the speech-runtime and full-build gates) on the target operating system.

Desktop packages include the built renderer and the runtime dependencies used by the main process. Third-party JS and TypeScript source maps stay in the development checkout. For source-level debugging use `pnpm dev` with the matching lockfile.

## Release process

The cross-platform GitHub Actions package matrix runs for pull requests, pushes to `main`, version tags, and non-promotion manual dispatches.

- Native hosted runners build, install or mount, and smoke-test Windows x64, macOS Apple Silicon and Intel, and Linux x64 packages: Windows NSIS, macOS DMG and PKG, Linux AppImage and DEB.
- Set `build/APPVER` to the exact `package.json` version without a trailing newline. Electron packages it as `resources/PRODVER`. The release tag is `v<version>`. Run `node scripts/release-artifacts.mjs metadata --field display-version` to check the title.
- Stable clients read the root `PRODVER` on `main`. For stable releases set it to the same version as `build/APPVER`. For a prerelease leave it at the last published stable version and check it against GitHub's latest stable tag. Beta clients use the public releases list. Run `pnpm verify:version` before committing either channel.

The current source version is `3.0.0-beta` (Persistence). The stable update feed remains at `2.6.0` (Y26 Finale).

1. Merge the version bump and `.github/release-notes/v<version>.md` into `main`.
2. Manually run **Cross-platform installers** on `main` with the promotion inputs empty. Confirm the run used the intended commit, all four native jobs passed, and `verified-release-installers` contains seven installers, the Windows compatibility download, and `SHA256SUMS`. This artifact is retained for 14 days. This run does not publish anything.
3. Push the version tag pointing to that verified commit. Let the tag workflow build, verify, and publish the release with its notes. Do not create a GitHub draft or publish it separately: the tag workflow owns publication and refuses to overwrite an existing release for the tag.

Publication requires the seven platform installers, a byte-identical Windows compatibility download, `SHA256SUMS` and reviewer approval through `update-signing`. The workflow downloads each draft asset, compares it with the staged bytes and rechecks all installer hashes. Only the exact `v3.0.0-beta` tag push at the verified `main` commit may publish these nine files without a signature. Other releases and all verified-run promotions also require the reviewed public-key fingerprint, matching signing key and a verified detached Ed25519 update manifest. For a withdrawn draft, do not rerun an old tag workflow or replace its notes or binaries. See [key custody and retained-draft recovery](signed-updates.md#release-operator-custody-and-publication).

The Renderer performance profiles workflow compares **Full**, **Reduced**, and **Minimal** visual effects on all four native targets. The internal profiling flags and stored settings keep their previous names. Both revisions use the candidate’s profiling harness. Manual runs accept `baseline_ref`, defaulting to the nearest version tag. CPU timing is separate from post-GC retained-heap measurements and final-output checks.

Cross-platform or native dependency changes must pass the GitHub Actions matrix. A local test pass or a cross-compiled installer is not a substitute for a passing installed smoke test on the target platform.

[Pi SDK compatibility](sdk-compatibility.md) records the current upstream release check, retained integration responsibilities, and patch policy. Performance reports are produced by the Renderer performance profiles workflow rather than maintained as release-specific implementation diaries. Main-process and SDK-backed logic tests run in Node; renderer DOM tests run in jsdom. When validating from inside an installed Fate UI, unset `TRANSCRIBE_LIBRARY` only in the validation subprocess so it loads the checkout's native speech library.
