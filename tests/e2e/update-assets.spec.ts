import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { UpdateAction } from '../../src/shared/contracts/ipc';
import { UpdateService, RELEASE_LIST_URL, releaseApiUrl, releaseChecksumsUrl } from '../../src/main/updates/UpdateService';
import { InstallerError } from '../../src/main/updates/updateStage';
import { usesDebianPackage, usesMacInstaller } from '../../src/main/updates/nativePackages';
import { appImageMount } from '../../src/main/updates/appImageMount';

const version = '3.1.1-beta';
const previous = '3.0.2-beta';
const cases: [NodeJS.Platform, NodeJS.Architecture, UpdateAction, string][] = [
  ['win32', 'x64', 'open-installer', 'Windows-x64.exe'],
  ['darwin', 'arm64', 'open-pkg', 'macOS-arm64.pkg'],
  ['darwin', 'x64', 'open-pkg', 'macOS-x64.pkg'],
  ['darwin', 'arm64', 'open-dmg', 'macOS-arm64.dmg'],
  ['linux', 'x64', 'install-deb', 'Linux-x64.deb'],
  ['linux', 'x64', 'install-appimage', 'Linux-x64.AppImage'],
  ['linux', 'x64', 'restart-appimage', 'Linux-x64.AppImage'],
  ['linux', 'x64', 'show-appimage', 'Linux-x64.AppImage'],
];

test('the native update format stays bound to the approved action through verification, cancellation, retry and cleanup', async () => {
  const fullName = (suffix: string) => 'Fate-UI-' + version + '-' + suffix;
  const assets = [...new Set(cases.map(item => fullName(item[3])))];
  const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
  const sums = assets.map(name => hash(name) + '  ' + name + '\n').join('');
  const metadata = { tag_name: 'v' + version, draft: false, prerelease: true, assets: [
    { name: 'SHA256SUMS', size: sums.length, state: 'uploaded' },
    ...assets.map(name => ({ name, size: name.length, state: 'uploaded' })),
  ] };
  for (const [platform, arch, action, suffix] of cases) {
    const downloadDir = await mkdtemp(path.join(tmpdir(), 'fate-native-'));
    const expected = fullName(suffix);
    const downloads: string[] = [];
    const approvals: string[] = [];
    const launched: string[] = [];
    const service = new UpdateService('APPVER', {
      platform, arch, downloadDir, readVersionFile: async () => previous, resolveAction: () => action,
      fetchVersion: async url => {
        if (url === RELEASE_LIST_URL) return { ok: true, text: async () => JSON.stringify([metadata]) };
        if (url === releaseApiUrl(version)) return { ok: true, text: async () => JSON.stringify(metadata) };
        if (url === releaseChecksumsUrl(version)) return { ok: true, text: async () => sums };
        throw new Error('Unexpected request');
      },
      fetchAsset: async url => {
        downloads.push(url);
        return { ok: true, status: 200, body: (async function* () { yield Buffer.from(expected); })() };
      },
      launchInstaller: async (file, release, digest, kind, authorized) => {
        launched.push(file);
        expect(authorized()).toBe(true);
        expect([release, kind, digest]).toEqual([version, action, hash(expected)]);
        expect(path.basename(file)).toEqual(expected);
        expect(await readFile(file, 'utf8')).toBe(expected);
        if (launched.length === 1) throw new InstallerError('Permission was cancelled.', true);
      },
    });
    try {
      await service.check({ beta: true });
      await expect.poll(() => service.getState()).toMatchObject({ status: 'ready', action, version });
      expect(downloads).toEqual(['https://github.com/Master0fFate/fateUI/releases/download/v' + version + '/' + expected]);
      const approve = async (_version: string, kind: string) => { approvals.push(kind); return true; };
      expect(await service.install(async () => false, () => true)).toMatchObject({ status: 'ready' });
      expect(launched).toHaveLength(0);
      expect(await service.install(approve, () => true)).toMatchObject({ status: 'ready', action, message: 'Permission was cancelled.' });
      expect(await service.install(approve, () => true)).toMatchObject({ status: 'handed-off', action, version });
      expect(approvals).toEqual([action, action]);
      expect(launched[1]).toBe(launched[0]);
      expect(downloads).toHaveLength(1);
      const consumesFile = ['install-appimage', 'install-deb', 'restart-appimage'].includes(action);
      expect(await readdir(downloadDir)).toHaveLength(consumesFile ? 0 : 1);
      const updated = new UpdateService('APPVER', { downloadDir, readVersionFile: async () => version });
      await updated.confirmStartup();
      expect(await readdir(downloadDir)).toEqual([]);
    } finally {
      await service.close();
      await rm(downloadDir, { recursive: true, force: true, maxRetries: 5 });
    }
  }
});

test('custom and unpacked copies cannot select a system package by filename alone', () => {
  expect(usesMacInstaller('/Volumes/Disk/fate-ui.app/Contents/MacOS/fate-ui', '/Applications/fate-ui.app/Contents/Resources')).toBe(false);
  expect(usesMacInstaller('/Applications/fate-ui.app/Contents/MacOS/fate-ui', '/other/Contents/Resources')).toBe(false);
  expect(usesDebianPackage('/tmp/.mount-fate/fate-ui', '/opt/Fate UI/resources')).toBe(false);
  expect(usesDebianPackage('/opt/Fate UI/fate-ui', '/other/resources')).toBe(false);
});

test('AppImage mount identity requires the right descriptor, source, owner and read-only mount', () => {
  const line = String.raw`386 25 0:44 / /tmp/.mount_Fate\040U1Df2ot ro,nosuid,nodev,relatime shared:278 - fuse.Fate\040UI.AppImage Fate\040UI.AppImage ro,user_id=1001,group_id=1001`;
  const match = (mounts: string, fd = 'pos:\t0\nmnt_id:\t386\nino:\t1\n') =>
    appImageMount(mounts, fd, '/tmp/.mount_Fate U1Df2ot', 'Fate UI.AppImage', 1001);
  expect(match(line)).toEqual({ connection: '44', unique: true });
  expect(match(line + '\n' + line.replace('386', '387').replace('U1Df2ot', 'other'))).toEqual({ connection: '44', unique: false });
  expect(match(line, 'mnt_id:\t387')).toBeUndefined();
  for (const invalid of ['user_id=1001', 'ro,nosuid', 'fuse.Fate', 'U1Df2ot', '.AppImage ro']) {
    expect(match(line.replace(invalid, 'other'))).toBeUndefined();
  }
});
