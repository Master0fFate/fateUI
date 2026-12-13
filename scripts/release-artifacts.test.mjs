import { execFile } from 'node:child_process';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { platformAssetName } from '../src/main/updates/UpdateService';

const execFileAsync = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');
const script = path.join(root, 'scripts', 'release-artifacts.mjs');
const { version, releaseName, build } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const displayVersion = `V${version}${releaseName ? ` - ${releaseName}` : ''}`;
const isPrerelease = version.split('+')[0].includes('-');
const windowsInstaller = `Fate-UI-${version}-Windows-x64.exe`;
const windowsAlias = `Fate-UI-${version}-Windows-x64-Setup.exe`;
const expected = [
  windowsInstaller,
  windowsAlias,
  `Fate-UI-${version}-macOS-arm64.dmg`,
  `Fate-UI-${version}-macOS-arm64.pkg`,
  `Fate-UI-${version}-macOS-x64.dmg`,
  `Fate-UI-${version}-macOS-x64.pkg`,
  `Fate-UI-${version}-Linux-x64.AppImage`,
  `Fate-UI-${version}-Linux-x64.deb`,
].sort();
const temporaryDirectories = [];
const fixtureBytes = (name) => `fresh artifact: ${name === windowsAlias ? windowsInstaller : name}\n`;
const builderName = (platform, arch, ext) => build[platform].artifactName
  .replace('${version}', version).replace('${arch}', arch).replace('${ext}', ext);

async function artifactDirectory() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'fate-release-artifacts-'));
  temporaryDirectories.push(directory);
  for (const name of expected) await writeFile(path.join(directory, name), fixtureBytes(name));
  return directory;
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('release artifact verification', () => {
  it('requires all seven installers and the Windows alias, then writes streaming SHA-256 checksums', async () => {
    const directory = await artifactDirectory();

    await execFileAsync(process.execPath, [script, 'checksums', '--source', directory], { cwd: root });

    const expectedChecksums = expected.map((name) => {
      const digest = createHash('sha256').update(fixtureBytes(name)).digest('hex');
      return `${digest}  ${name}\n`;
    }).join('');
    expect(await readFile(path.join(directory, 'SHA256SUMS'), 'utf8')).toBe(expectedChecksums);
    expect((await readdir(directory)).sort()).toEqual([...expected, 'SHA256SUMS'].sort());
  });

  it('authenticates the exact installed version, channel and installer bytes with a disposable test identity', async () => {
    // All files here are tiny test strings. Keep this identity in memory and
    // use a separate checkout so no test can touch a release trust anchor.
    const fixture = await mkdtemp(path.join(os.tmpdir(), 'fate-release-proof-'));
    temporaryDirectories.push(fixture);
    await mkdir(path.join(fixture, 'build'));
    await mkdir(path.join(fixture, 'scripts'));
    for (const relative of ['package.json', 'PRODVER', 'build/APPVER', 'scripts/release-artifacts.mjs', 'scripts/release-metadata.mjs']) {
      await copyFile(path.join(root, relative), path.join(fixture, relative));
    }

    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const fingerprint = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
    const pin = path.join(fixture, 'build', 'update-signing-key.sha256');
    await writeFile(pin, fingerprint + '\n');

    const directory = await artifactDirectory();
    const run = (command) => execFileAsync(process.execPath, ['scripts/release-artifacts.mjs', command, '--source', directory], {
      cwd: fixture,
      env: {
        ...process.env,
        FATE_UPDATE_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }),
        FATE_UPDATE_PRIVATE_KEY: command === 'manifest' ? privateKey.export({ type: 'pkcs8', format: 'pem' }) : '',
      },
    });
    await run('checksums');
    await run('manifest');
    await run('verify-manifest');
    const manifestFile = path.join(directory, 'UPDATE-MANIFEST.json');
    const source = await readFile(manifestFile);
    const proof = JSON.parse(source);
    expect(proof.version).toBe(version);
    expect(proof.channel).toBe(isPrerelease ? 'beta' : 'stable');
    expect(proof.artifacts.map((item) => item.asset).sort()).toEqual(expected);
    const signature = await readFile(path.join(directory, 'UPDATE-MANIFEST.sig'), 'utf8');
    expect(verify(null, source, publicKey, Buffer.from(signature.trim(), 'base64'))).toBe(true);

    await writeFile(manifestFile, Buffer.concat([source, Buffer.from(' ')]));
    await expect(run('verify-manifest')).rejects.toMatchObject({ stderr: expect.stringContaining('signature verification failed') });
    await writeFile(manifestFile, source);
    await writeFile(path.join(directory, expected.find((name) => name.endsWith('.deb'))), 'changed');
    await expect(run('verify-manifest')).rejects.toMatchObject({ stderr: expect.stringContaining('SHA256SUMS does not match') });
    await writeFile(pin, '0'.repeat(64) + '\n');
    await expect(run('verify-manifest')).rejects.toMatchObject({ stderr: expect.stringContaining('does not match the pinned') });
  });

  it('stages native builder output under canonical public names on every platform', async () => {
    const source = await mkdtemp(path.join(os.tmpdir(), 'fate-release-source-'));
    temporaryDirectories.push(source);
    const sourceNames = [
      builderName('win', 'x64', 'exe'),
      builderName('mac', 'arm64', 'dmg'), builderName('mac', 'arm64', 'pkg'),
      builderName('mac', 'x64', 'dmg'), builderName('mac', 'x64', 'pkg'),
      builderName('linux', 'x86_64', 'AppImage'), builderName('linux', 'amd64', 'deb'),
    ];
    for (const name of sourceNames) await writeFile(path.join(source, name), `builder artifact: ${name}\n`);

    for (const [platform, arch, names] of [
      ['win32', 'x64', [windowsInstaller, windowsAlias]],
      ['darwin', 'arm64', [`Fate-UI-${version}-macOS-arm64.dmg`, `Fate-UI-${version}-macOS-arm64.pkg`]],
      ['darwin', 'x64', [`Fate-UI-${version}-macOS-x64.dmg`, `Fate-UI-${version}-macOS-x64.pkg`]],
      ['linux', 'x64', [`Fate-UI-${version}-Linux-x64.AppImage`, `Fate-UI-${version}-Linux-x64.deb`]],
    ]) {
      const output = await mkdtemp(path.join(os.tmpdir(), 'fate-release-stage-'));
      temporaryDirectories.push(output);
      await execFileAsync(process.execPath, [script, 'stage', '--source', source, '--output', output, '--platform', platform, '--arch', arch], { cwd: root });
      expect((await readdir(output)).sort()).toEqual(names.sort());
      expect(names).toContain(platformAssetName(version, platform, arch));
      if (platform === 'win32') {
        const canonical = await readFile(path.join(output, windowsInstaller), 'utf8');
        expect(canonical).toBe(`builder artifact: ${windowsInstaller}\n`);
        expect(await readFile(path.join(output, windowsAlias), 'utf8')).toBe(canonical);
      }
      expect((await readdir(output)).join('\n')).not.toContain('Modulo');
    }
  });

  it('rejects a stale installer, legacy updater metadata, or changed alias before writing checksums', async () => {
    const directory = await artifactDirectory();
    for (const name of [`Fate-UI-${version}-Windows-x64-legacy.exe`, 'UPDATE-MANIFEST.json', 'UPDATE-MANIFEST.sig']) {
      const unexpected = path.join(directory, name);
      await writeFile(unexpected, 'stale');
      await expect(execFileAsync(process.execPath, [script, 'checksums', '--source', directory], { cwd: root }))
        .rejects.toMatchObject({ stderr: expect.stringContaining('Release artifact set mismatch') });
      await rm(unexpected);
    }
    await writeFile(path.join(directory, windowsAlias), 'different alias content');
    await expect(execFileAsync(process.execPath, [script, 'checksums', '--source', directory], { cwd: root }))
      .rejects.toMatchObject({ stderr: expect.stringContaining('The Windows compatibility alias differs from the installer') });
    expect((await readdir(directory)).sort()).toEqual(expected);
  });

  it('reports a clean tag, exact titled release, and correct release channel', async () => {
    const metadata = async (field) => (await execFileAsync(process.execPath, [script, 'metadata', '--field', field], { cwd: root })).stdout.trim();
    await expect(metadata('version')).resolves.toBe(version);
    await expect(metadata('tag')).resolves.toBe(`v${version}`);
    await expect(metadata('display-version')).resolves.toBe(displayVersion);
    await expect(metadata('is-prerelease')).resolves.toBe(String(isPrerelease));
    await expect(execFileAsync(process.execPath, [script, 'validate-tag', '--tag', `v${version}`], { cwd: root })).resolves.toMatchObject({
      stdout: expect.stringContaining(`title ${displayVersion}`),
    });
    await expect(execFileAsync(process.execPath, [script, 'validate-tag', '--tag', 'V1.1.0 - Modulo'], { cwd: root }))
      .rejects.toMatchObject({ stderr: expect.stringContaining(`does not match package version ${version}`) });
  });

  it('prints a safe gh latest flag from the current package and published tag', async () => {
    const policy = async (...args) => (await execFileAsync(process.execPath, [script, 'latest-policy', ...args], { cwd: root })).stdout.trim();
    const expectedFlag = isPrerelease ? '--latest=false' : '--latest';
    await expect(policy()).resolves.toBe(expectedFlag);
    for (const tag of [
      'v0.9.9', 'v0.9.9-beta4', 'v1.0.1-beta1', 'v1.0.0', 'v1.1.1', 'v2.2.0-beta',
      'v2.2.2', 'v2.2.3', 'v2.2.4', 'v2.2.5', 'v2.2.6',
    ]) {
      await expect(policy('--published-tag', tag)).resolves.toBe(expectedFlag);
    }
    await expect(policy('--published-tag', `v${version}`)).resolves.toBe('--latest=false');
    const [major, minor] = version.split('.').map(Number);
    await expect(policy('--published-tag', `v${major}.${minor + 1}.0-beta1`)).resolves.toBe('--latest=false');
    await expect(policy('--published-tag', 'V1.0.0 - Old Title')).rejects.toMatchObject({
      stderr: expect.stringContaining('Published release tag is invalid'),
    });
  }, 30_000);

  it.skipIf(process.platform === 'win32')('limits checksum-only publication to the reviewed Persistence tag at the tip of main', async () => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'fate-tag-test-'));
    temporaryDirectories.push(cwd);
    for (const dir of ['build', 'scripts', '.github/release-notes']) await mkdir(path.join(cwd, dir), { recursive: true });
    for (const name of ['release-artifacts.mjs', 'release-metadata.mjs']) {
      await copyFile(path.join(root, 'scripts', name), path.join(cwd, 'scripts', name));
    }
    const git = (...args) => execFileAsync('git', args, { cwd });
    const output = path.join(cwd, 'result');
    const check = (tag, overrides = {}) => execFileAsync('bash', [path.join(root, '.github/scripts/check-release-source.sh'), tag], {
      cwd, env: { ...process.env, GITHUB_REPOSITORY: 'Master0fFate/fateUI', GITHUB_EVENT_NAME: 'push',
        GITHUB_REF: 'refs/tags/' + tag, GITHUB_OUTPUT: output, ...overrides },
    });
    const commit = async (version) => {
      await writeFile(path.join(cwd, 'package.json'), JSON.stringify({ version }));
      await writeFile(path.join(cwd, 'build/APPVER'), version);
      await writeFile(path.join(cwd, 'PRODVER'), version.includes('-') ? '2.6.0' : version);
      await writeFile(path.join(cwd, '.github/release-notes/v' + version + '.md'), 'Notes');
      await git('add', '--', 'package.json', 'build', 'PRODVER', '.github');
      await git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', version);
      await git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    };
    await git('init', '-q', '-b', 'main');
    const beta = 'v3.0.0-beta';
    await commit(beta.slice(1));
    await git('tag', beta);
    await check(beta);
    expect(await readFile(output, 'utf8')).toBe('checksum_only=true\n');
    await writeFile(output, '');
    for (const override of [{ GITHUB_EVENT_NAME: 'workflow_dispatch' }, { GITHUB_REF: 'refs/heads/main' }, { GITHUB_REPOSITORY: 'other/fork' }]) {
      await expect(check(beta, override)).rejects.toThrow();
    }
    await commit(beta.slice(1));
    await expect(check(beta)).rejects.toThrow();
    for (const next of ['3.0.0-beta.1', '3.0.0']) {
      await commit(next);
      await git('tag', 'v' + next);
      await expect(check('v' + next)).rejects.toThrow();
    }
    expect(await readFile(output, 'utf8')).toBe('');
  }, 30_000);

  it('keeps computed latest policy off drafts and verifies latest through gh release list', async () => {
    const workflow = await readFile(path.join(root, '.github', 'workflows', 'cross-platform.yml'), 'utf8');
    const lines = workflow.split(/\r?\n/u).map((line) => line.trim());
    const draftCreates = lines.filter((line) => line.startsWith('gh release create ') && line.includes(' --draft '));
    const draftEdits = lines.filter((line) => line.startsWith('gh release edit ') && line.includes(' --draft '));
    const publications = lines.filter((line) => line.startsWith('gh release edit ') && line.includes(' --draft=false '));
    expect(draftCreates).toHaveLength(2);
    expect(draftEdits).toHaveLength(2);
    expect(publications).toHaveLength(2);
    expect([...draftCreates, ...draftEdits].every((line) => line.includes(' --latest=false '))).toBe(true);
    expect([...draftCreates, ...draftEdits].some((line) => line.includes('$latest_flag'))).toBe(false);
    expect(publications.every((line) => line.includes('"$latest_flag"'))).toBe(true);
    expect(workflow).not.toMatch(/gh release view[^\n]+--json[^\n]+isLatest/u);
    expect(workflow.match(/gh release list --limit 100 --json tagName,isLatest/gu)).toHaveLength(2);
  });
});
