import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readReleaseMetadata, shouldMarkReleaseLatest } from './release-metadata.mjs';

const root = path.resolve(import.meta.dirname, '..');
const targets = [['win32', 'x64'], ['darwin', 'arm64'], ['darwin', 'x64'], ['linux', 'x64']];
const manifestName = 'UPDATE-MANIFEST.json';
const signatureName = 'UPDATE-MANIFEST.sig';

function option(args, name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a value.`);
  return value;
}


function windowsInstallers(version, arch) {
  const stem = `Fate-UI-${version}-Windows-${arch}`;
  return [`${stem}.exe`, `${stem}-Setup.exe`];
}

function platformArtifacts(version, platform, arch) {
  if (platform === 'win32') return windowsInstallers(version, arch);
  if (platform === 'darwin') return [`Fate-UI-${version}-macOS-${arch}.dmg`, `Fate-UI-${version}-macOS-${arch}.pkg`];
  if (platform === 'linux') return [`Fate-UI-${version}-Linux-${arch}.AppImage`, `Fate-UI-${version}-Linux-${arch}.deb`];
  throw new Error(`Unsupported release platform: ${platform}`);
}

function releaseArtifacts(version) {
  return targets.flatMap(([platform, arch]) => platformArtifacts(version, platform, arch)).sort();
}

async function regularNonemptyFile(filePath) {
  const metadata = await lstat(filePath).catch(() => null);
  return metadata?.isFile() && !metadata.isSymbolicLink() && metadata.size > 0 ? metadata : null;
}

async function assertReleaseArtifactSet(source, version, signed) {
  const entries = await readdir(source, { withFileTypes: true });
  const metadataNames = signed ? ['SHA256SUMS', manifestName, signatureName] : ['SHA256SUMS'];
  const actual = entries.map((entry) => entry.name).filter((name) => !metadataNames.includes(name)).sort();
  if (entries.some((entry) => !entry.isFile())) throw new Error('Release artifacts must be regular files.');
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
    const isWindowsAlias = platform === 'win32' && fileName !== expected[0];
    let sourceName = isWindowsAlias ? expected[0] : fileName;
    if (platform === 'linux' && arch === 'x64') {
      if (fileName.endsWith('.AppImage')) sourceName = fileName.replace('-x64.AppImage', '-x86_64.AppImage');
      if (fileName.endsWith('.deb')) sourceName = fileName.replace('-x64.deb', '-amd64.deb');
    }
    const from = path.join(isWindowsAlias ? output : source, sourceName);
    if (!await regularNonemptyFile(from)) throw new Error(`Missing release artifact: ${from}`);
    await copyFile(from, path.join(output, fileName));
  }
  process.stdout.write(`Staged ${expected.length} ${platform}/${arch} release artifact(s).\n`);
}

async function artifactDigests(source, version, signed = false) {
  const fileNames = await assertReleaseArtifactSet(source, version, signed);
  const digests = new Map();
  for (const fileName of fileNames) {
    digests.set(fileName, await sha256File(path.join(source, fileName)));
  }
  const [installer, alias] = windowsInstallers(version, 'x64');
  if (digests.get(installer) !== digests.get(alias)) throw new Error('The Windows compatibility alias differs from the installer.');
  return digests;
}

function checksumBytes(digests) {
  return Buffer.from([...digests].map(([fileName, digest]) => `${digest}  ${fileName}\n`).join(''));
}

async function checksums(args) {
  const source = path.resolve(root, option(args, '--source', 'artifacts'));
  const { version } = await readReleaseMetadata(root);
  const digests = await artifactDigests(source, version);
  await writeFile(path.join(source, 'SHA256SUMS'), checksumBytes(digests));
  process.stdout.write(`Verified ${digests.size} release artifacts and wrote SHA256SUMS.\n`);
}

async function trustedUpdateKey() {
  const fingerprint = await readFile(path.join(root, 'build/update-signing-key.sha256'), 'utf8').catch(() => '');
  if (!/^[a-f0-9]{64}$/u.test(fingerprint.trim())) throw new Error('Missing authenticated update signing fingerprint in build/update-signing-key.sha256.');
  const pem = process.env.FATE_UPDATE_PUBLIC_KEY?.trim();
  if (!pem?.startsWith('-----BEGIN PUBLIC KEY-----')) throw new Error('FATE_UPDATE_PUBLIC_KEY must contain the authenticated public key.');
  const key = createPublicKey(pem);
  const spki = key.export({ type: 'spki', format: 'der' });
  if (key.asymmetricKeyType !== 'ed25519' || createHash('sha256').update(spki).digest('hex') !== fingerprint.trim()) {
    throw new Error('The update public key does not match the pinned Ed25519 trust anchor.');
  }
  return key;
}

function matchingPrivateKey(publicKey) {
  if (!process.env.FATE_UPDATE_PRIVATE_KEY) throw new Error('Missing environment signing secret FATE_UPDATE_PRIVATE_KEY.');
  const key = createPrivateKey(process.env.FATE_UPDATE_PRIVATE_KEY);
  if (key.asymmetricKeyType !== 'ed25519' || !createPublicKey(key).equals(publicKey)) throw new Error('Update signing keys do not match.');
  return key;
}

async function signedProof(args, verifying) {
  const key = await trustedUpdateKey();
  const privateKey = verifying ? null : matchingPrivateKey(key);
  const source = path.resolve(root, option(args, '--source', 'artifacts'));
  const { version, isPrerelease } = await readReleaseMetadata(root);
  const digests = await artifactDigests(source, version, verifying);
  if (!checksumBytes(digests).equals(await readFile(path.join(source, 'SHA256SUMS')))) throw new Error('SHA256SUMS does not match the release bytes.');
  const artifacts = targets.flatMap(([platform, arch]) => platformArtifacts(version, platform, arch)
    .map((asset) => ({ platform, arch, asset, sha256: digests.get(asset) })));
  const expected = Buffer.from(JSON.stringify({ version, channel: isPrerelease ? 'beta' : 'stable', artifacts }) + '\n');
  const manifestPath = path.join(source, manifestName);
  const signaturePath = path.join(source, signatureName);
  if (verifying) {
    const bytes = await readFile(manifestPath);
    const signature = (await readFile(signaturePath, 'utf8')).trim();
    if (!/^[A-Za-z0-9+/]{86}==$/u.test(signature) || !verify(null, bytes, key, Buffer.from(signature, 'base64'))) {
      throw new Error('Update manifest signature verification failed.');
    }
    if (!expected.equals(bytes)) throw new Error('The signed manifest does not describe this exact release.');
    process.stdout.write(`Verified signed manifest, SHA256SUMS and ${digests.size} release artifacts.\n`);
    return;
  }
  const signature = sign(null, expected, privateKey);
  if (!verify(null, expected, key, signature)) throw new Error('Update manifest signature verification failed.');
  await writeFile(manifestPath, expected, { flag: 'wx' });
  await writeFile(signaturePath, `${signature.toString('base64')}\n`, { flag: 'wx' });
  process.stdout.write('Wrote signed update proof.\n');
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
  else if (command === 'manifest' || command === 'verify-manifest') await signedProof(args, command === 'verify-manifest');
  else if (command === 'validate-tag') await validateTag(args);
  else if (command === 'latest-policy') await latestPolicy(args);
  else if (command === 'metadata') await printMetadata(args);
  else throw new Error('Usage: node scripts/release-artifacts.mjs <stage|checksums|manifest|verify-manifest|validate-tag|latest-policy|metadata> [options]');
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
