import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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

  it('reports a clean tag, exact titled release, and stable classification', async () => {
    const metadata = async (field) => (await execFileAsync(process.execPath, [script, 'metadata', '--field', field], { cwd: root })).stdout.trim();
    await expect(metadata('version')).resolves.toBe(version);
    await expect(metadata('tag')).resolves.toBe(`v${version}`);
    await expect(metadata('display-version')).resolves.toBe(displayVersion);
    await expect(metadata('is-prerelease')).resolves.toBe('false');
    await expect(execFileAsync(process.execPath, [script, 'validate-tag', '--tag', `v${version}`], { cwd: root })).resolves.toMatchObject({
      stdout: expect.stringContaining(`title ${displayVersion}`),
    });
    await expect(execFileAsync(process.execPath, [script, 'validate-tag', '--tag', 'V1.1.0 - Modulo'], { cwd: root }))
      .rejects.toMatchObject({ stderr: expect.stringContaining(`does not match package version ${version}`) });
  });

  it('prints a safe gh latest flag from the current package and published tag', async () => {
    const policy = async (...args) => (await execFileAsync(process.execPath, [script, 'latest-policy', ...args], { cwd: root })).stdout.trim();
    await expect(policy()).resolves.toBe('--latest');
    await expect(policy('--published-tag', 'v0.9.9')).resolves.toBe('--latest');
    await expect(policy('--published-tag', 'v0.9.9-beta4')).resolves.toBe('--latest');
    await expect(policy('--published-tag', 'v1.0.1-beta1')).resolves.toBe('--latest');
    await expect(policy('--published-tag', 'v1.0.0')).resolves.toBe('--latest');
    await expect(policy('--published-tag', 'v1.1.1')).resolves.toBe('--latest');
    await expect(policy('--published-tag', 'v2.2.0-beta')).resolves.toBe('--latest');
    await expect(policy('--published-tag', 'v2.2.2')).resolves.toBe('--latest');
    await expect(policy('--published-tag', 'v2.2.3')).resolves.toBe('--latest');
    await expect(policy('--published-tag', 'v2.2.4')).resolves.toBe('--latest');
    await expect(policy('--published-tag', 'v2.2.5')).resolves.toBe('--latest');
    await expect(policy('--published-tag', 'v2.2.6')).resolves.toBe('--latest');
    await expect(policy('--published-tag', `v${version}`)).resolves.toBe('--latest=false');
    const [major, minor] = version.split('.').map(Number);
    await expect(policy('--published-tag', `v${major}.${minor + 1}.0-beta1`)).resolves.toBe('--latest=false');
    await expect(policy('--published-tag', 'V1.0.0 - Old Title')).rejects.toMatchObject({
      stderr: expect.stringContaining('Published release tag is invalid'),
    });
  });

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
