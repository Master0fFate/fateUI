# Signed update releases

Updates are authenticated with an Ed25519 signature over the exact bytes of `UPDATE-MANIFEST.json`. `UPDATE-MANIFEST.sig` contains the detached 64-byte signature encoded as base64. The manifest contains `version`, `channel` (`stable` or `beta` for any prerelease), and `artifacts` entries with Node platform and architecture names, asset filename, and lowercase SHA-256. It lists every published installer, including the macOS PKGs and Linux DEB. Automatic update selection remains Windows EXE, macOS DMG, and Linux AppImage. `SHA256SUMS` is retained for manual checksum checks and is not an authenticity guarantee.

## One-time operator setup

Generate an Ed25519 key pair in a secure environment with OpenSSL 1.1.1 or later:

```sh
umask 077
openssl genpkey -algorithm ED25519 -out update-private.pem
openssl pkey -in update-private.pem -pubout -out update-public.pem
```

Use the existing protected GitHub Actions environment `update-signing` and confirm its required reviewers and deployment restrictions before publishing. Store the entire PEM private key in that environment's secret `FATE_UPDATE_PRIVATE_KEY`, not in a repository secret. Store the entire PEM public key in the Actions repository variable `FATE_UPDATE_PUBLIC_KEY`. Preserve the PEM line breaks. Restrict who can change the environment, variable, and release workflow, and keep an offline backup according to your key custody policy. Never commit the private key. The public key is embedded at build time; changing the variable cannot change installed clients.

The installer workflow checks the embedded public key in every staged installer after installation or extraction, then records the public-key fingerprint for each build. Release publication and promotion require all four build fingerprints to match the current public key and require the secret private key to match it. Configure the variable before the builds to be promoted; builds without it cannot be published by this workflow. Pull-request builds from forks must not receive private secrets.

The first signed client must be installed through an independently trusted channel after verifying the release and public key fingerprint. Older clients do not authenticate update manifests and must not be relied on to bootstrap trust. Clients built without a public key refuse automatic updates, and signed clients reject earlier unsigned releases. The first signed release cannot retroactively protect earlier downloads.

## Release and verification

Automatic installation is available only for eligible Linux AppImages. Windows and macOS installation remain disabled pending a safe handoff; use the manual verification procedure below. The macOS in-app updater installation smoke remains disabled because its local DMG is not authenticated. Other macOS package and launch smoke checks remain in place.

Linux installation requires a packaged app running from its own FUSE-mounted AppImage, an unprivileged user, a user-owned writable AppImage and installation directory with safe ancestors, trusted system `/usr/bin/python3` and `/usr/bin/flock`, and Python and kernel support for Linux pidfds. The updater matches the running mount's FUSE connection to the daemon and its open AppImage inode; `APPIMAGE` or an AppImage header alone is not sufficient. Extracted AppImages, development Electron, system-owned installations, inaccessible `/proc`, unsupported FUSE implementations and missing helper tools are refused. Downloaded bytes still require a valid signed manifest, a matching ELF/AppImage header and architecture, and are checked again after staging. The header does not prove that the updated app's runtime dependencies or interface will work.

The helper starts before the app quits, waits for that exact process to exit, and keeps a synchronized backup, journal, instructions and independent recovery script beside the AppImage. Before quitting, the app displays the path to those instructions. The updated app acknowledges after it acquires its instance, initializes its core, shows its initial window and finishes loading the main frame. This does not certify every renderer feature. If the new process exits without acknowledging, the helper retains the target, backup, journal and instructions rather than automatically rolling back: another instance may have started and migrated data. A process that remains alive without acknowledging is not forcibly replaced. On the next launch of an eligible AppImage, successful startup can confirm the pending update. Successful updates retain a `*.backup-<uuid>` copy; `*.fate-update.lock` is a reusable lock file.

If the update does not start, or the helper dies or power is lost after replacement, automatic rollback is not attempted. Before using the independent recovery script, consider whether a newer app instance may already have migrated your data: restoring an older app does not undo data migrations. With all Fate UI processes stopped, find the `*.fate-recover-<uuid>.py` file beside the AppImage named in `*.fate-update.json` and invoke it with the exact absolute paths:

```sh
/usr/bin/python3 -I -S '/absolute/path/Fate.AppImage.fate-recover-<uuid>.py' recover '/absolute/path/Fate.AppImage'
```

The recovery script takes the update lock, refuses a live owner or running AppImage, checks the journal and the target and backup identities, and restores only when they still match. If it refuses, leave the files in place and inspect them before manual repair; do not delete the backup or journal. Recovery is manual; there is no automatic rollback or reboot service.

If the journal, target or backup has changed unexpectedly, recovery refuses to overwrite it and leaves the files for manual inspection. The app logs a warning if it cannot start recovery. A stopped preparation can leave partial staged files for inspection. During replacement and rollback, write-open handles on both executable inodes prevent ordinary concurrent AppImage launches using Linux's `ETXTBSY` rule. The checks detect file changes before replacement but cannot exclude a concurrent same-user writer in the interval between the last check and the filesystem rename. Do not edit or replace the AppImage while an update is in progress. Filesystems that reject hard links or file or directory synchronization are not supported. The handoff has been exercised under WSL using a real released AppImage as the parent and local launch fixtures; this is not a full signed-update or desktop GUI acceptance test.

The normal tagged release and verified-run promotion workflows generate the manifest after validating the complete installer set. They sign it using the secret, verify the signature with the configured public key, and upload both files alongside the installers. Before publishing, they download the draft assets, compare their bytes to the local files, and reverify the signature, installer hashes, and checksums. A missing, invalid, or mismatched key fails the release before publication.

To reproduce signing locally after staging the complete set and creating `SHA256SUMS`:

```sh
export FATE_UPDATE_PRIVATE_KEY="$(< update-private.pem)"
export FATE_UPDATE_PUBLIC_KEY="$(< update-public.pem)"
node scripts/release-artifacts.mjs manifest --source artifacts
node scripts/release-artifacts.mjs verify-manifest --source artifacts
```

To verify a manual download, first authenticate `update-public.pem` and its fingerprint through an independent trusted channel. Download the installer, `UPDATE-MANIFEST.json`, and `UPDATE-MANIFEST.sig` for the same release. Preserve the manifest bytes exactly. The commands below require OpenSSL and Node.js; substitute the exact installer path, release version, channel, Node platform, and architecture before running them. Stop if any command fails. Do not rely on `SHA256SUMS` for authenticity.

```sh
set -eu
installer='artifacts/Fate-UI-2.5.1-Windows-x64.exe'
version='2.5.1'
channel='stable'
platform='win32'
arch='x64'
openssl base64 -d -A -in artifacts/UPDATE-MANIFEST.sig -out manifest-signature.bin
openssl pkeyutl -verify -pubin -inkey update-public.pem -rawin -in artifacts/UPDATE-MANIFEST.json -sigfile manifest-signature.bin
node -e '
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const [installer, version, channel, platform, arch] = process.argv.slice(1);
const manifest = JSON.parse(fs.readFileSync("artifacts/UPDATE-MANIFEST.json"));
const asset = path.basename(installer);
const matches = Array.isArray(manifest.artifacts) ? manifest.artifacts.filter(a => a && a.asset === asset && a.platform === platform && a.arch === arch) : [];
if (manifest.version !== version || manifest.channel !== channel || matches.length !== 1 || !/^[0-9a-f]{64}$/.test(matches[0].sha256)) throw new Error("Manifest does not uniquely match the requested release and installer");
const digest = crypto.createHash("sha256").update(fs.readFileSync(installer)).digest("hex");
if (digest !== matches[0].sha256) throw new Error("Installer digest does not match the signed manifest");
console.log(`Verified ${asset}: ${digest}`);
' "$installer" "$version" "$channel" "$platform" "$arch"
```

This verifies the named file's bytes against the signed manifest, not the integrity of a later file opened by pathname. Keep the download protected from modification between verification and manual installation.

A compromised or lost private key requires a key-rotation release distributed through an independently trusted channel: clients embedding the old public key cannot authenticate releases signed only with a new key. Do not silently replace the repository variable and expect existing installations to trust the new signer.
