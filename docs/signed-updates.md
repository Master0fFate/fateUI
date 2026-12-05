# Release verification and updater migration

Download installers only from the official [Fate UI GitHub Releases](https://github.com/Master0fFate/fateUI/releases). Current releases use `SHA256SUMS` to verify downloads. The Windows `-Setup.exe` compatibility download contains the same installer as the plain `.exe`. The trust boundary is the official GitHub repository and its release permissions. A checksum from the same release detects changed or mismatched bytes; it is not an independent publisher signature and cannot protect against someone who can replace both assets. Installers are still unsigned, and macOS packages are not notarized.

## Upgrade from an older client

Clients that require a signed manifest cannot install the first release published without one through the in-app updater. Back up your work, quit Fate UI, then download and verify the installer for your platform and architecture from the official Releases page. Install it manually using the platform guidance below. Do not copy a manifest from an older release or disable verification. Existing signed releases and their assets are unchanged; use the documentation at their tag for historical verification and recovery instructions.

## Verify a manual download

Download the installer and `SHA256SUMS` from the same release tag. Compute the SHA-256 of your download. Replace `DOWNLOADED_FILENAME` below with the installer’s exact filename:

- Windows (PowerShell): `Get-FileHash -Algorithm SHA256 -LiteralPath 'DOWNLOADED_FILENAME'`
- macOS: `shasum -a 256 'DOWNLOADED_FILENAME'`
- Linux: `sha256sum 'DOWNLOADED_FILENAME'`

Compare the result with the digest on the `SHA256SUMS` line for that exact filename (hexadecimal letter case does not matter). If the entry is missing or the digest differs, do not run the file. Do not bypass SmartScreen or Gatekeeper warnings based on a checksum alone.

## Platform installation and recovery

For in-app downloads, Fate UI checks the installer’s byte count against the uploaded GitHub asset size and its SHA-256 against `SHA256SUMS` before handing it off. This checks download integrity, not publisher identity.

- **Windows:** Quit Fate UI from the tray, then run `Fate-UI-<version>-Windows-x64.exe`. Setup upgrades the registered installation in its existing folder. All-users upgrades can require administrator approval. If Setup finds multiple copies, use Installed Apps to remove the extra entries before retrying. The `-Setup.exe` download serves clients such as v2.5.2 that expect that filename.
- **macOS:** Open the DMG and use Finder to copy the new app separately. If Finder asks to replace the existing app, cancel and use a separate location or name.
- **Linux:** Protected replacement requires an eligible packaged AppImage running from its own FUSE mount, a user-owned writable installation with safe ancestors, and supported system helper tools. If it is unavailable, the updater reveals the downloaded AppImage. Move it next to the existing one under a different name, mark it executable, and launch it manually. Update DEB installs using the package manager.

If a protected AppImage update is interrupted, keep the backup, journal and recovery script beside the AppImage. Use the generated recovery instructions with all Fate UI processes stopped. Restoring the previous AppImage does not undo data migrations.

## Release operator cutover

1. Start with a new verified cross-platform build from the migration commit. Do not reuse a pre-migration run or rename an old installer to match a new release asset name.
2. Follow the [release process](development.md#release-process). Tag publication and verified-run promotion require seven installers, the byte-identical Windows compatibility download, and `SHA256SUMS`. The draft’s asset names must match, every asset is downloaded and compared byte for byte with the staged copy, and the downloaded installers must pass `sha256sum -c SHA256SUMS` before publication.
3. Before pushing a version tag or running promotion, confirm that the GitHub Actions environment `update-signing` has the required reviewers and deployment restrictions configured. If they are missing, stop: referencing the environment in the workflow does not itself require approval. The environment is for publication approval only; it no longer reads its `FATE_UPDATE_PRIVATE_KEY` secret or the repository’s `FATE_UPDATE_PUBLIC_KEY` variable. Retire those settings under your key custody policy after the older workflows that need them have been retired. Do not delete the approval gate or modify previously published assets as part of this migration.
