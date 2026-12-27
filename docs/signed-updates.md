# Verifying desktop updates

Use the official [Fate UI releases](https://github.com/Master0fFate/fateUI/releases). There are three different checks:

- `SHA256SUMS` detects a mismatched download. Someone who can replace both the installer and that checksum list can replace both consistently.
- `UPDATE-MANIFEST.sig` authenticates the **exact bytes** of `UPDATE-MANIFEST.json` with Ed25519. The signature is 64 bytes, base64-encoded. The manifest binds the version (without `v`), channel (`stable` or `beta`), Node platform, architecture, exact asset filename and lowercase SHA-256. A verifier must already trust the public key independently of this download.
- Neither is Windows Authenticode, Apple Developer ID signing or macOS notarization. Do not bypass SmartScreen or Gatekeeper on the strength of a checksum or update manifest.

## Which updater do I have?

The published v2.5.1–v2.5.4 tags use `SHA256SUMS`. Windows v2.5.1 needs the plain `.exe`. The original v2.5.2 needs `-Setup.exe`. The [refreshed Windows v2.5.2](https://github.com/Master0fFate/fateUI/releases/tag/v2.5.2), v2.5.3 and v2.5.4 use the plain name. Both Windows names must resolve to identical bytes. These clients and the published 3.1.1-beta download a DMG on macOS and an AppImage on Linux. For those clients, the PKGs and DEB are manual downloads.

The [historical signed updater](https://github.com/Master0fFate/fateUI/tree/f13cf45789dcda69fc01a3af12ccad2fe8b8505b/src/main/updates) existed between v2.5.1 and v2.5.2. It embeds its trust anchor at build time and requires both manifest assets. Its protected automatic installation was limited to eligible Linux AppImages. A missing manifest, missing anchor or wrong signature is a refusal, **not** a reason to try checksums instead. No signed release or production key fingerprint was found in the public release inventory during v2.6.0 recovery. A private or independently distributed build must be identified from its actual package, not just its version number.

Stable clients compare their installed version with `main/PRODVER`, then require a public release for that version. If a release is withdrawn to draft, a newer `PRODVER` can produce “release not ready” even for checksum clients. A draft hidden from clients cannot be used for a live upgrade acceptance test.

## Verify a download

**3.0.0-beta, 3.0.1-beta, 3.0.2-beta and 3.1.1-beta** use `SHA256SUMS` without a detached manifest. The beta channel reads public GitHub releases. The stable channel still reads `main/PRODVER`. A checksum verifies the bytes against the list on GitHub. It cannot authenticate a replacement of both files. Historical clients that require a signature will refuse these releases.

For checksum verification, download `SHA256SUMS` from the same tag and compare the line for the **exact filename** with `Get-FileHash -Algorithm SHA256 -LiteralPath 'DOWNLOADED_FILENAME'` (Windows), `shasum -a 256 'DOWNLOADED_FILENAME'` (macOS), or `sha256sum 'DOWNLOADED_FILENAME'` (Linux). Stop on a missing or mismatched entry.

To verify a signed release set, check out the reviewed commit used by the signing job. The unmodified v2.6.0 tag has no `verify-manifest` command. The tooling reads `package.json`, `build/APPVER`, `PRODVER` and `build/update-signing-key.sha256` from its own checkout. The installed version comes from `build/APPVER`. Root `PRODVER` tracks the stable channel. The `--source` option selects the downloaded assets. Confirm the checkout identifies the intended version and the fingerprint is independently authenticated. Supply the matching public PEM in `FATE_UPDATE_PUBLIC_KEY`. Place the eight installers, `SHA256SUMS` and both manifest files in `artifacts` and run:

```sh
node scripts/release-artifacts.mjs verify-manifest --source artifacts
```

This command needs **no private key**. It verifies the signature, version, channel, filenames, hashes of every installer (including the Windows alias), and the checksum list. It does not execute any installer.

## Local installer files

Fate UI streams the platform installer to a private folder while checking its size and SHA-256. Fate UI rechecks the digest before handing the file to the operating system. If the OS refuses to open it, use **Retry** in Settings. An installer that fails verification cannot be launched.

| Platform | Default update folder since 3.0.2-beta |
|---|---|
| Windows | `%APPDATA%\fateui\updates` |
| macOS | `~/Library/Application Support/fateui/updates` |
| Linux | `$XDG_CONFIG_HOME/fateui/updates` or `~/.config/fateui/updates` |

On the first cold start, Fate UI moves its previous default Chromium profile into the new location if the destination is empty. A live profile stays in its current location. Explicit user data directories keep their existing paths. Additional instance slots use `instances/<slot>/updates` below the primary profile. The separate `~/.pi/fateGUI` project data and Pi credentials stay in their existing locations.

With the permission fix, a macOS or Linux session running as root stages downloads under the root account’s own `.cache/fateui/updates` directory. It keeps a separate folder for each profile.

After a successful startup, the app removes staged installers for its current version and older versions, even offline. It also clears abandoned downloads older than seven days. A pending upgrade can reuse a matching file after a fresh release and checksum check. **Discard download** removes a pending file immediately. Cleanup leaves unrelated files, links, an AppImage currently in use, and recovery backups alone. Files saved manually from GitHub Releases remain under your control.

## Installation and recovery

**Upgrading from the published 3.1.1-beta on Windows** — That client can still ask you to turn off administrator access. Save your work, quit Fate UI from the tray and run a verified Windows installer containing the fix manually. Use the Windows account that installed Fate UI. You can leave computer access enabled. A source change alone does not update an installed copy.

**Builds containing the permission fix** — Checking and downloading never request administrator access. Save your work before confirming installation.

- **Windows** — Setup upgrades the registered installation in its current folder. Writable per-user installs normally need no prompt. For protected folders such as Program Files, approve Windows UAC when asked. A session already running as administrator can proceed directly. Declining the in-app UAC request keeps Fate UI open and the download ready for **Retry**. Setup also checks folder permissions when launched manually. If it finds conflicting registrations or the selected account owns a different copy, check Installed Apps before retrying.
- **macOS** — Protected installs in `/Applications/fate-ui.app` use the matching PKG. Fate UI closes when macOS Installer opens. Follow its prompts to update the app and the `fate` launcher. Other locations use the DMG. Copy the app with Finder, which handles folder permissions. Use a separate location or **Keep Both** to keep the previous copy.
- **Debian and Ubuntu** — For a registered `fateui` package in `/opt/Fate UI`, approve the package installation through the system authentication dialog. The app closes after installation. Reopen it normally. If authentication is unavailable, check your desktop’s polkit agent or install the verified DEB with your package manager.
- **Linux AppImage** — A secure, writable, user-owned image can restart automatically. A verified protected image uses polkit to replace the file in place, keeps the previous image beside it as a `.backup-…` file and leaves reopening to you. Both paths require a verifiable running FUSE mount. If Fate UI cannot match the mount, finds an unsafe location or sees a pending recovery, it offers a separate download. Save it under a new name, make it executable and quit the running copy before launching it.

The Linux system installer uses Python 3 and `pkexec`. An existing root session skips `pkexec`. If you cancel authentication, the verified download stays available for **Retry**. If an automatic AppImage restart is interrupted, keep its backup, journal and recovery script together. Follow the generated instructions with all Fate UI processes stopped. Restoring the previous AppImage does not undo data migrations.

## Release operator: custody and publication

Only the `v3.0.0-beta`, `v3.0.1-beta`, `v3.0.2-beta` and `v3.1.1-beta` tag pushes in `Master0fFate/fateUI` at the exact `main` commit use checksum-only publication. The four installed smoke tests, protected environment approval, exact asset list, draft byte comparison and checksum verification still apply. The following key custody steps apply to all other releases and to verified-run promotion.

1. Authenticate the **original** public key using an independently trusted custody record or known-good signed-client package and verify its provenance. The historical workflow used the SHA-256 of DER-encoded SubjectPublicKeyInfo, not a hash of the PEM text. For an authenticated `public.pem`, use `openssl pkey -pubin -in public.pem -outform DER | openssl dgst -sha256` (with `pipefail`). Review and commit only the 64 lowercase hex digits and a newline in `build/update-signing-key.sha256`. There is deliberately no substitute pin in the recovery patch.
2. Restore the matching public PEM in the repository variable `FATE_UPDATE_PUBLIC_KEY`. The custodian must restore the matching private key **only** to `FATE_UPDATE_PRIVATE_KEY` in the protected `update-signing` environment, never at repository scope, in a worktree, in a chat or in logs. The signer checks the public pin and the private/public match. If the original anchor cannot be authenticated, or the private key is lost or compromised, **stop**. A new key requires an explicitly authorized, independently distributed trust bootstrap; it cannot repair an existing signed client.
3. Confirm required reviewers and deployment ref restrictions on `update-signing`. A job's `environment:` line alone does not require approval. Approve only reviewed source and the expected artifact provenance; do not bypass the reviewer. Tag publication and promotion sign after checksum validation, then re-download the draft and verify both byte identity and the signed proof before publishing. See [release process](development.md#release-process).

### Retained v2.6.0 draft

Keep the original tag at `88e1451350dd3b9000704f84da991c17280fe825`, all nine original assets and the exact existing release body (including the video). Never rebuild or replace a v2.6.0 binary under the same name. The successful [four-target verification run](https://github.com/Master0fFate/fateUI/actions/runs/47876681483) produced `verified-release-installers` (artifact ID `16088770938`, archive SHA-256 `d36590e70d24cd72653b8ea2ac02a60fed0ad8aa8cc7022242fb566329928815`). The [promotion](https://github.com/Master0fFate/fateUI/actions/runs/47893035088) used that run. If that source is expired or differs, stop rather than signing a rebuild or trusting replacement checksums.

The [recovery workflow](../.github/workflows/recover-v2.6.0.yml) is **proof only**. Dispatch it from reviewed `main` after custody is restored and approve `update-signing`. It rehashes the pinned CI archive and all eight installers and requires the regenerated `SHA256SUMS` to match the hash of the original draft checksum asset. It uploads only `v2.6.0-update-proofs` as a workflow artifact. It has no release write permission and does not rely on being able to see the draft. Before publication the release owner must separately confirm draft ID `472747930`, the nine original asset IDs, names, sizes and digests, and the untouched body against the pre-withdrawal backup, add **only** `UPDATE-MANIFEST.json` and `UPDATE-MANIFEST.sig`, download the complete draft and run `verify-manifest` against those bytes. Stop on any difference. Keep the existing notes when taking it out of draft, and check the public feed and client again afterward.

A proof over the retained binary authenticates an **incoming** download. It cannot change what the installed v2.6.0 binary trusts for its **next** update: that updater still uses checksums. Do not present this as continuous signed-update protection or use it to migrate signed-only installations that require such protection. That requires an independently verified successor binary with the correct embedded anchor and a new version/tag. Already installed v2.6.0 copies will not update to another v2.6.0.
