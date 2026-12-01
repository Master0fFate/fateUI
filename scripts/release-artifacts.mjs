import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readReleaseMetadata, shouldMarkReleaseLatest } from './release-metadata.mjs';

const root = path.resolve(import.meta.dirname, '..');

function option(args, name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a value.`);
  return value;
}


function platformArtifacts(version, platform, arch) {
  if (platform === 'win32') return [`Fate-UI-${version}-Windows-${arch}.exe`];
  if (platform === 'darwin') return [`Fate-UI-${version}-macOS-${arch}.dmg`, `Fate-UI-${version}-macOS-${arch}.pkg`];
  if (platform === 'linux') return [`Fate-UI-${version}-Linux-${arch}.AppImage`, `Fate-UI-${version}-Linux-${arch}.deb`];
  throw new Error(`Unsupported release platform: ${platform}`);
}

function releaseArtifacts(version) {
  return [
    ...platformArtifacts(version, 'win32', 'x64'),
    ...platformArtifacts(version, 'darwin', 'arm64'),
    ...platformArtifacts(version, 'darwin', 'x64'),
    ...platformArtifacts(version, 'linux', 'x64'),
  ].sort();
}

async function regularNonemptyFile(filePath) {
  const metadata = await lstat(filePath).catch(() => null);
  return metadata?.isFile() && !metadata.isSymbolicLink() && metadata.size > 0 ? metadata : null;
}

async function assertReleaseArtifactSet(source, version) {
  const entries = await readdir(source, { withFileTypes: true }).catch(() => []);
  const actual = entries.map((entry) => entry.name).filter((name) => !['SHA256SUMS', 'UPDATE-MANIFEST.json', 'UPDATE-MANIFEST.sig'].includes(name)).sort();
  const expected = releaseArtifacts(version);
  if (actual.length !== expected.length || actual.some((name, index) => name !== expected[index])) {
    throw new Error(`Release artifact set mismatch. Expected ${expected.join(', ')}; received ${actual.join(', ') || '(none)'}.`);
  }
  for (const fileName of expected) {
    const filePath = path.join(source, fileName);
    if (!await regularNonemptyFile(filePath)) throw new Error(`Invalid release artifact: ${filePath}`);
  }
  return expected;
}

async function sha256File(filePath) {
  const before = await regularNonemptyFile(filePath);
  if (!before) throw new Error(`Invalid release artifact: ${filePath}`);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  const after = await regularNonemptyFile(filePath);
  if (!after || before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
    throw new Error(`Release artifact changed while hashing: ${filePath}`);
  }
  return hash.digest('hex');
}

async function stage(args) {
  const source = path.resolve(root, option(args, '--source', 'release'));
  const output = path.resolve(root, option(args, '--output', 'artifacts'));
  const platform = option(args, '--platform', process.platform);
  const arch = option(args, '--arch', process.arch);
  const { version } = await readReleaseMetadata(root);
  const expected = platformArtifacts(version, platform, arch);
  if (source === output) throw new Error('Release staging source and output directories must be different.');

  await rm(output, { recursive: true, force: true });
  await mkdir(output, { recursive: true });
  for (const fileName of expected) {
    let sourceName = fileName;
    if (platform === 'linux' && arch === 'x64') {
      if (fileName.endsWith('.AppImage')) sourceName = fileName.replace('-x64.AppImage', '-x86_64.AppImage');
      if (fileName.endsWith('.deb')) sourceName = fileName.replace('-x64.deb', '-amd64.deb');
    }
    const from = path.join(source, sourceName);
    if (!await regularNonemptyFile(from)) throw new Error(`Missing release artifact: ${from}`);
    await copyFile(from, path.join(output, fileName));
  }
  process.stdout.write(`Staged ${expected.length} ${platform}/${arch} release artifact(s).\n`);
}

async function checksums(args) {
  const source = path.resolve(root, option(args, '--source', 'artifacts'));
  const { version } = await readReleaseMetadata(root);
  const fileNames = await assertReleaseArtifactSet(source, version);
  const lines = [];
  for (const fileName of fileNames) {
    lines.push(`${await sha256File(path.join(source, fileName))}  ${fileName}`);
  }
  await writeFile(path.join(source, 'SHA256SUMS'), `${lines.join('\n')}\n`, 'utf8');
  process.stdout.write(`Verified ${fileNames.length} release artifacts and wrote SHA256SUMS.\n`);
}

function updatePublicKey() {
  const pem = process.env.FATE_UPDATE_PUBLIC_KEY;
  if (!pem) throw new Error('FATE_UPDATE_PUBLIC_KEY is required.');
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('FATE_UPDATE_PUBLIC_KEY must be an Ed25519 public key.');
  return key;
}

async function verifyEmbeddedKey(args) {
  const asarPath = option(args, '--asar');
  if (!asarPath) throw new Error('--asar is required.');
  const { extractFile } = await import('@electron/asar');
  const main = extractFile(path.resolve(asarPath), path.join('dist', 'main', 'index.js')).toString('utf8');
  updatePublicKey();
  if (!main.includes(JSON.stringify(process.env.FATE_UPDATE_PUBLIC_KEY))) throw new Error(`Update public key missing from ${asarPath}.`);
}

async function signedManifest(args) {
  const source = path.resolve(root, option(args, '--source', 'artifacts'));
  const { version, isPrerelease } = await readReleaseMetadata(root);
  await assertReleaseArtifactSet(source, version);
  const privatePem = process.env.FATE_UPDATE_PRIVATE_KEY;
  if (!privatePem) throw new Error('FATE_UPDATE_PRIVATE_KEY is required.');
  const privateKey = createPrivateKey(privatePem);
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('FATE_UPDATE_PRIVATE_KEY must be an Ed25519 private key.');
  const publicKey = updatePublicKey();
  const derived = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  if (!derived.equals(publicKey.export({ type: 'spki', format: 'der' }))) throw new Error('Update signing keys do not match.');
  const targets = [['win32', 'x64'], ['darwin', 'arm64'], ['darwin', 'x64'], ['linux', 'x64']];
  const artifacts = [];
  for (const [platform, arch] of targets) {
    for (const asset of platformArtifacts(version, platform, arch)) {
      artifacts.push({ platform, arch, asset, sha256: await sha256File(path.join(source, asset)) });
    }
  }
  const bytes = Buffer.from(JSON.stringify({ version, channel: isPrerelease ? 'beta' : 'stable', artifacts }) + '\n');
  const signature = sign(null, bytes, privateKey);
  if (!verify(null, bytes, publicKey, signature)) throw new Error('Update manifest signature verification failed.');
  await writeFile(path.join(source, 'UPDATE-MANIFEST.json'), bytes);
  await writeFile(path.join(source, 'UPDATE-MANIFEST.sig'), `${signature.toString('base64')}\n`, 'utf8');
  process.stdout.write('Wrote and verified signed update manifest.\n');
}

async function verifyManifest(args) {
  const source = path.resolve(root, option(args, '--source', 'artifacts'));
  const bytes = await readFile(path.join(source, 'UPDATE-MANIFEST.json'));
  const encoded = (await readFile(path.join(source, 'UPDATE-MANIFEST.sig'), 'utf8')).trim();
  if (!/^[A-Za-z0-9+/]{86}==$/.test(encoded) || !verify(null, bytes, updatePublicKey(), Buffer.from(encoded, 'base64'))) {
    throw new Error('Update manifest signature verification failed.');
  }
  const { version, isPrerelease } = await readReleaseMetadata(root);
  await assertReleaseArtifactSet(source, version);
  const manifest = JSON.parse(bytes.toString('utf8'));
  const targets = [['win32', 'x64'], ['darwin', 'arm64'], ['darwin', 'x64'], ['linux', 'x64']];
  if (manifest.version !== version || manifest.channel !== (isPrerelease ? 'beta' : 'stable')
    || !Array.isArray(manifest.artifacts) || manifest.artifacts.length !== releaseArtifacts(version).length) throw new Error('Invalid update manifest.');
  for (const [platform, arch] of targets) {
    for (const asset of platformArtifacts(version, platform, arch)) {
      const matches = manifest.artifacts.filter((item) => item?.platform === platform && item?.arch === arch && item?.asset === asset);
      if (matches.length !== 1 || matches[0].sha256 !== await sha256File(path.join(source, asset))) throw new Error(`Update artifact verification failed: ${asset}`);
    }
  }
  process.stdout.write('Update manifest and artifacts verified.\n');
}

async function validateTag(args) {
  const tag = option(args, '--tag');
  const metadata = await readReleaseMetadata(root);
  if (!tag || tag !== metadata.tag) throw new Error(`Release tag ${tag ?? '(missing)'} does not match package version ${metadata.version}.`);
  process.stdout.write(`Release tag ${tag} matches package version ${metadata.version}; title ${metadata.displayVersion}.\n`);
}

async function latestPolicy(args) {
  const publishedTag = option(args, '--published-tag');
  const { version } = await readReleaseMetadata(root);
  process.stdout.write(`${shouldMarkReleaseLatest(version, publishedTag) ? '--latest' : '--latest=false'}\n`);
}

async function printMetadata(args) {
  const field = option(args, '--field');
  const metadata = await readReleaseMetadata(root);
  const fields = {
    version: metadata.version,
    'release-name': metadata.releaseName ?? '',
    'display-version': metadata.displayVersion,
    tag: metadata.tag,
    'is-prerelease': String(metadata.isPrerelease),
  };
  if (!field || !(field in fields)) throw new Error(`Unknown metadata field: ${field ?? '(missing)'}.`);
  process.stdout.write(`${fields[field]}\n`);
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'stage') await stage(args);
  else if (command === 'checksums') await checksums(args);
  else if (command === 'key-fingerprint') process.stdout.write(`${createHash('sha256').update(updatePublicKey().export({ type: 'spki', format: 'der' })).digest('hex')}\n`);
  else if (command === 'verify-embedded-key') await verifyEmbeddedKey(args);
  else if (command === 'manifest') await signedManifest(args);
  else if (command === 'verify-manifest') await verifyManifest(args);
  else if (command === 'validate-tag') await validateTag(args);
  else if (command === 'latest-policy') await latestPolicy(args);
  else if (command === 'metadata') await printMetadata(args);
  else throw new Error('Usage: node scripts/release-artifacts.mjs <stage|checksums|key-fingerprint|verify-embedded-key|manifest|verify-manifest|validate-tag|latest-policy|metadata> [options]');
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
