# Signed update releases

Updates are authenticated with an Ed25519 signature over the exact bytes of `UPDATE-MANIFEST.json`. `UPDATE-MANIFEST.sig` contains the detached 64-byte signature encoded as base64. The manifest contains `version`, `channel` (`stable` or `beta` for any prerelease), and `artifacts` entries with Node platform and architecture names, asset filename, and lowercase SHA-256. It lists the updater's Windows EXE, macOS DMGs, and Linux AppImage; the PKG and DEB remain available as manual downloads. `SHA256SUMS` is retained for manual checksum checks and is not an authenticity guarantee.

## One-time operator setup

Generate an Ed25519 key pair in a secure environment with OpenSSL 1.1.1 or later:

```sh
umask 077
openssl genpkey -algorithm ED25519 -out update-private.pem
openssl pkey -in update-private.pem -pubout -out update-public.pem
```

Store the entire PEM private key in the GitHub Actions secret `FATE_UPDATE_PRIVATE_KEY`, and the entire PEM public key in the Actions repository variable `FATE_UPDATE_PUBLIC_KEY`. Preserve the PEM line breaks. Protect the private key, restrict who can change the secret, variable, and release workflow, and keep an offline backup according to your key custody policy. Never commit the private key. The public key is embedded at build time; changing the variable cannot change installed clients.

The installer workflow records the public-key fingerprint for each build. Release publication and promotion require all four build fingerprints to match the current public key and require the secret private key to match it. Configure the variable before the builds to be promoted; builds without it cannot be published by this workflow. Pull-request builds from forks must not receive private secrets.

## Release and verification

The normal tagged release and verified-run promotion workflows generate the manifest after validating the complete installer set. They sign it using the secret, verify the signature with the configured public key, and upload both files alongside the installers. A missing, invalid, or mismatched key fails the release before publication.

To reproduce signing locally after staging the complete set and creating `SHA256SUMS`:

```sh
export FATE_UPDATE_PRIVATE_KEY="$(< update-private.pem)"
export FATE_UPDATE_PUBLIC_KEY="$(< update-public.pem)"
node scripts/release-artifacts.mjs manifest --source artifacts
node scripts/release-artifacts.mjs verify-manifest --source artifacts
```

For independent signature verification, use the trusted public key and preserve the manifest's bytes exactly:

```sh
openssl base64 -d -A -in artifacts/UPDATE-MANIFEST.sig -out manifest-signature.bin
openssl pkeyutl -verify -pubin -inkey update-public.pem -rawin -in artifacts/UPDATE-MANIFEST.json -sigfile manifest-signature.bin
```

A compromised or lost private key requires a key-rotation release distributed through an independently trusted channel: clients embedding the old public key cannot authenticate releases signed only with a new key. Do not silently replace the repository variable and expect existing installations to trust the new signer.
