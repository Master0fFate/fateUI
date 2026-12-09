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

The development launcher uses an isolated Electron profile, so it can run alongside an installed Fate UI without activating the installed process. That Chromium profile is stable per checkout under the operating system's temporary directory. Provider credentials, models, and other Fate data still use the production store (`~/.pi/fateGUI`). Set `PI_DESKTOP_DEV_PROFILE` to override the Electron profile location; set `FATE_GUI_DATA_DIR` only if you actually want a separate Fate data directory.

## Verification

```bash
pnpm typecheck       # strict TypeScript
pnpm test            # Vitest unit/integration suite
pnpm test:e2e        # Playwright Electron suite
pnpm verify          # typecheck + tests + E2E
pnpm build           # production main/preload/renderer bundles
pnpm smoke           # production-entry smoke test
pnpm package         # target-native unpacked package + packaged smoke
pnpm dist            # target-native installer artifacts
pnpm dist:portable   # Windows x64 portable EXE only (leaves the NSIS target unchanged)
```

The portable build writes `release/Fate-UI-<version>-Windows-x64-Portable.exe`. At runtime it detects the portable launcher (or `FATE_PORTABLE=1`), keeps all state in a unique run-local temp root deleted on clean exit, skips updater checks/elevation relaunch/tray, and offers a one-step fresh-vs-folder-import choice before startup completes. `FATE_PORTABLE_IMPORT_DIR=<folder>` imports that folder without the prompt (fixture/automation use); `FATE_PORTABLE_NO_PROMPT=1` skips the choice.

The `test` and `test:watch` scripts resolve Electron before starting Vitest workers. Electron 43 installs its binary on first use; doing this once prevents parallel test imports from extracting into the same directory on a fresh checkout.

`node-pty`, transcription libraries, and other native dependencies are built or selected on the target operating system. Do not treat cross-compilation as equivalent to a native build.

## Independent Node server package

Build the Linux x64 server-only preparation with `pnpm package:server --without-web --with-terminal --store-dir /absolute/pnpm-store`. Packaging builds the CLI and server entries, then installs a minimal runtime closure into a clean stage from the existing frozen lock. It prefers the approved store and preserves the existing supply-chain policies. Use `--offline` only when the locked package data and policy metadata are cached. Supply supported Node headers through `npm_config_nodedir` when the terminal package needs a source build. Omit `--with-terminal` to exclude that optional native dependency, or use `--without-web` to omit browser assets.

The package uses no copied checkout or Electron native module tree. It contains exact dependency/license records, unchanged existing patches, a public manifest, checksums and a package smoke command. Only a completed real target smoke adds a tested target to the manifest. The web-enabled package additionally captures exact browser/worker module and font owners, versions and license texts. The [fixed-viewport adaptation](v2/fixed-viewport-scroll.md) removes `react-remove-scroll-bar@2.3.8` from the current source dependency graph; its attribution remains unresolved for older artifacts that include it. Preserve the strict notice gate and verify the actual candidate's emitted modules and complete notices; a passing standalone web build does not establish web-enabled package notice closure. Windows verification and manual host-service checks remain separate gates. See [the server package guide](../build/server-package/README.md) for startup, verification and rollback commands.

## Build an installer from source

To build an installer from source, install the platform prerequisites above, check out the desired tag, run `pnpm install --frozen-lockfile`, then run `pnpm dist` (or `pnpm dist:artifacts` to skip the speech-runtime and full-build gates) on the target operating system.

## Release process

The cross-platform GitHub Actions package matrix runs for pull requests, pushes to `main`, version tags, and non-promotion manual dispatches.

- Native hosted runners build, install or mount, and smoke-test Windows x64, macOS Apple Silicon and Intel, and Linux x64 packages: Windows NSIS, macOS DMG and PKG, Linux AppImage and DEB.
- The version in `package.json` and `PRODVER` must match. The release tag is `v<version>`, and `node scripts/release-artifacts.mjs metadata --field display-version` combines that version with the optional `package.json.releaseName` for the display title.

The current source version is `2.6.0` (Y26 Finale).

1. Merge the version bump and `.github/release-notes/v<version>.md` into `main`.
2. Manually run **Cross-platform installers** on `main` with the promotion inputs empty. Confirm the run used the intended commit, all four native jobs passed, and `verified-release-installers` contains seven installers, the Windows compatibility download, and `SHA256SUMS`. This artifact is retained for 14 days. This run does not publish anything.
3. Push the version tag pointing to that verified commit. Let the tag workflow build, verify, and publish the release with its notes. Do not create a GitHub draft or publish it separately: the tag workflow owns publication and refuses to overwrite an existing release for the tag.

Tag publication and verified-run promotion require the seven platform installers, a byte-identical Windows compatibility download, `SHA256SUMS`, and the detached Ed25519 update manifest and signature. Both require the protected `update-signing` environment, the reviewed public-key fingerprint and matching signing key. Before publication the workflow compares every downloaded draft asset with the staged bytes and verifies the signed manifest and installer hashes again. For a withdrawn draft, do not rerun an old tag workflow or replace its notes or binaries. See [key custody and retained-draft recovery](signed-updates.md#release-operator-custody-and-publication).

The Renderer performance profiles workflow compares normal, Performance, and Holy sh*t modes on all four native targets. It freezes the candidate's profiling harness for both revisions; manual runs accept `baseline_ref`, defaulting to the nearest version tag. CPU work is timed separately from post-GC retained-heap measurements and final-output checks.

Cross-platform or native dependency changes must pass the GitHub Actions matrix. A local test pass or a cross-compiled installer is not a substitute for a passing installed smoke test on the target platform.

[Pi SDK compatibility](sdk-compatibility.md) records the current upstream release check, retained integration responsibilities, and patch policy. Performance reports are produced by the Renderer performance profiles workflow rather than maintained as release-specific implementation diaries. Main-process and SDK-backed logic tests run in Node; renderer DOM tests run in jsdom. When validating from inside an installed Fate UI, unset `TRANSCRIBE_LIBRARY` only in the validation subprocess so it loads the checkout's native speech library.
