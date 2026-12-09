import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  compareSemanticVersions, digestForAsset, parseSemanticVersion, parseSha256Sums,
  platformAssetName, publishedReleaseHasAssets, releaseApiUrl, releaseChecksumsUrl, releaseDownloadUrl,
  RELEASE_LIST_URL, RELEASES_URL, REMOTE_VERSION_URL, UpdateService, updateMessages, updateVerifyMessages,
} from './UpdateService';

type Options = ConstructorParameters<typeof UpdateService>[1];
const roots: string[] = [];
const bytes = Buffer.from('new release bytes');
const digest = createHash('sha256').update(bytes).digest('hex');
const stable = '1.2.0';
const beta = '1.3.0-beta.2';
const confirmed = async () => true;
const currentDocument = () => true;
const assetName = (version: string) => platformAssetName(version, 'win32', 'x64');
const reply = (content: string, ok = true, status = ok ? 200 : 500) => ({ ok, status, text: async () => content });

function metadata(version: string, overrides: Record<string, unknown> = {}) {
  return JSON.stringify({ tag_name: `v${version}`, draft: false, prerelease: version === beta,
    assets: [{ name: assetName(version), state: 'uploaded', size: bytes.length }, { name: 'SHA256SUMS', state: 'uploaded', size: 120 }], ...overrides });
}

async function fixture(options: Options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'fate-update-test-'));
  roots.push(root);
  const fetchVersion = vi.fn(async (url: string) => {
    if (url === REMOTE_VERSION_URL) return reply(`v${stable} - Release title`);
    if (url === RELEASE_LIST_URL) return reply(JSON.stringify([{ tag_name: `v${beta}`, draft: false }, { tag_name: 'v9.0.0', draft: true }]));
    const version = url.includes(beta) ? beta : stable;
    if (url === releaseApiUrl(version)) return reply(metadata(version));
    if (url === releaseChecksumsUrl(version)) return reply(`${digest}  ${assetName(version)}\n`);
    throw new Error('Unexpected request');
  });
  const fetchAsset = vi.fn(async () => ({ ok: true, status: 200, body: (async function* () { yield bytes.subarray(0, 3); yield bytes.subarray(3); })() }));
  const launchInstaller = vi.fn(async (_file: string, _version: string, _digest: string) => undefined);
  const openExternal = vi.fn(async () => undefined);
  const reportState = vi.fn();
  const updates = new UpdateService('/installed/PRODVER', {
    readVersionFile: async () => '1.0.0', fetchVersion, fetchAsset, launchInstaller, openExternal, reportState,
    resolveAction: () => 'open-installer', platform: 'win32', arch: 'x64', downloadDir: root, ...options,
  });
  const waitFor = async (status: ReturnType<typeof updates.getState>['status']) => {
    await vi.waitFor(() => expect(updates.getState().status).toBe(status));
  };
  return { updates, root, waitFor, fetchVersion, fetchAsset, launchInstaller, openExternal, reportState };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true, maxRetries: 3 })));
});

describe('version and release matching', () => {
  it('normalizes display strings and respects SemVer precedence', () => {
    expect(parseSemanticVersion('V1.0.0 - ../Modulo?!')?.normalized).toBe('1.0.0');
    expect(parseSemanticVersion('1.4.0-beta.01')).toBeNull();
    expect(parseSemanticVersion('1.4.0/../file')).toBeNull();
    const compare = (a: string, b: string) => compareSemanticVersions(parseSemanticVersion(a)!, parseSemanticVersion(b)!);
    expect(compare('1.10.0', '1.9.0')).toBe(1);
    expect(compare('1.0.0-beta.10', '1.0.0-beta.9')).toBe(1);
    expect(compare('1.0.0-beta', '1.0.0')).toBe(-1);
    expect(compare('1.0.0+local', '1.0.0+remote')).toBe(0);
  });

  it('builds exact update paths and only offers the canonical Windows installer', () => {
    expect(releaseDownloadUrl('V1.2.0 - ../../name', 'win32', 'x64')).toBe(`https://github.com/Master0fFate/fateUI/releases/download/v${stable}/Fate-UI-${stable}-Windows-x64.exe`);
    expect(platformAssetName(stable, 'darwin', 'arm64')).toBe(`Fate-UI-${stable}-macOS-arm64.dmg`);
    expect(platformAssetName(stable, 'darwin', 'x64')).toBe(`Fate-UI-${stable}-macOS-x64.dmg`);
    expect(platformAssetName(stable, 'linux', 'x64')).toBe(`Fate-UI-${stable}-Linux-x64.AppImage`);
    expect(publishedReleaseHasAssets(metadata(stable), stable, assetName(stable), false)).toBe(true);
    expect(publishedReleaseHasAssets(metadata(stable, { draft: true }), stable, assetName(stable), false)).toBe(false);
    expect(publishedReleaseHasAssets(metadata(stable, { assets: [
      { name: `Fate-UI-${stable}-Windows-x64-Setup.exe`, state: 'uploaded', size: bytes.length },
      { name: 'SHA256SUMS', state: 'uploaded', size: 120 },
    ] }), stable, assetName(stable), false)).toBe(false);
  });

  it('accepts GNU checksum lines and refuses ambiguous checksums', () => {
    const sums = parseSha256Sums(`# ignore\n${digest}  a.exe\n${digest} *b.dmg\ninvalid\n`);
    expect(digestForAsset(sums, 'a.exe')).toBe(digest);
    expect(digestForAsset(sums, 'b.dmg')).toBe(digest);
    expect(digestForAsset(sums, 'missing')).toBeNull();
    expect(() => parseSha256Sums(`${digest}  a.exe\n${digest}  a.exe`)).toThrow(updateVerifyMessages.checksumsInvalid);
  });
});

describe('main-owned update flow', () => {
  it('streams once, verifies, and launches only after one explicit approval', async () => {
    const f = await fixture();
    expect(await f.updates.install(confirmed, currentDocument)).toMatchObject({ status: 'idle' });
    await expect(Promise.all([f.updates.check(), f.updates.check()])).resolves.toEqual([
      expect.objectContaining({ status: 'available', productionVersion: stable }), expect.objectContaining({ status: 'available' }),
    ]);
    await f.waitFor('ready');
    expect(f.fetchAsset).toHaveBeenCalledOnce();
    expect(f.launchInstaller).not.toHaveBeenCalled();
    await expect(f.updates.install(async () => false, currentDocument)).resolves.toMatchObject({ status: 'ready' });
    const consent = vi.fn(confirmed);
    await expect(Promise.all([f.updates.install(consent, currentDocument), f.updates.install(consent, currentDocument)])).resolves.toEqual([
      expect.objectContaining({ status: 'handed-off', action: 'open-installer' }), expect.objectContaining({ status: 'handed-off' }),
    ]);
    expect(consent).toHaveBeenCalledOnce();
    expect(f.launchInstaller).toHaveBeenCalledOnce();
    const [download, version, checksum] = f.launchInstaller.mock.calls[0]!;
    expect(path.basename(download)).toBe(assetName(stable));
    expect(await readFile(download)).toEqual(bytes);
    expect([version, checksum]).toEqual([stable, digest]);
    await f.updates.openDownload();
    expect(f.openExternal).toHaveBeenCalledExactlyOnceWith(RELEASES_URL);
  });

  it('switches to the newest published beta and fences an approval from the previous channel', async () => {
    const f = await fixture();
    await f.updates.check();
    await f.waitFor('ready');
    const gate = Promise.withResolvers<boolean>();
    const confirm = vi.fn(() => gate.promise);
    const install = f.updates.install(confirm, currentDocument);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    const switched = f.updates.setChannel(true);
    gate.resolve(true);
    await install;
    await expect(switched).resolves.toMatchObject({ productionVersion: beta });
    await f.waitFor('ready');
    expect(f.updates.getState()).toMatchObject({ version: beta });
    expect(f.launchInstaller).not.toHaveBeenCalled();
    expect(await readdir(f.root)).toHaveLength(1);
    await f.updates.cancel();
  });

  it('reports a missing release as not ready instead of a connection failure', async () => {
    const warn = vi.fn();
    const f = await fixture({ warn, fetchVersion: async (url: string) => {
      if (url === REMOTE_VERSION_URL) return reply(`v${stable}`);
      if (url === releaseApiUrl(stable)) return reply('Not Found', false, 404);
      throw new Error('Unexpected request');
    } });
    await expect(f.updates.check()).resolves.toMatchObject({ status: 'release-not-ready', productionVersion: stable });
    expect(f.fetchAsset).not.toHaveBeenCalled();
  });

  it('reports a rate-limited release check as unavailable and logs it', async () => {
    const warn = vi.fn();
    const f = await fixture({ warn, fetchVersion: async (url: string) => {
      if (url === REMOTE_VERSION_URL) return reply(`v${stable}`);
      if (url === releaseApiUrl(stable)) return reply('API rate limit exceeded', false, 403);
      throw new Error('Unexpected request');
    } });
    await expect(f.updates.check()).resolves.toMatchObject({ status: 'remote-unavailable', message: updateMessages.remoteUnavailable });
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('HTTP 403') }));
    expect(f.fetchAsset).not.toHaveBeenCalled();
  });

  it('does not downgrade a beta to stable or download a current version', async () => {
    const f = await fixture({ readVersionFile: async () => beta });
    await expect(f.updates.check()).resolves.toMatchObject({ status: 'beta' });
    await expect(f.updates.check({ beta: true })).resolves.toMatchObject({ status: 'current' });
    expect(f.fetchAsset).not.toHaveBeenCalled();
  });

  it.each([Buffer.from(bytes.map((byte) => byte ^ 1)), bytes.subarray(0, 2), Buffer.concat([bytes, bytes])])('rejects a corrupt, truncated or oversized payload', async (payload) => {
    const f = await fixture({ fetchAsset: async () => ({ ok: true, status: 200, body: (async function* () { yield payload; })() }) });
    await f.updates.check();
    await f.waitFor('error');
    expect(f.updates.getState().message).toBe(updateVerifyMessages.mismatch);
    expect(await readdir(f.root)).toEqual([]);
    await f.updates.install(confirmed, currentDocument);
    expect(f.launchInstaller).not.toHaveBeenCalled();
  });

  it('cancels the active download, removes the partial file, and retries', async () => {
    let attempt = 0;
    const f = await fixture({ fetchAsset: async (_url, { signal }) => ({ ok: true, status: 200, body: (async function* () {
      if (++attempt === 1) {
        yield bytes.subarray(0, 3);
        if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      } else yield bytes;
    })() }) });
    await f.updates.check();
    await vi.waitFor(() => expect(attempt).toBe(1));
    await expect(f.updates.cancel()).resolves.toMatchObject({ status: 'cancelled' });
    expect(await readdir(f.root)).toEqual([]);
    await f.updates.check();
    await f.waitFor('ready');
    await f.updates.cancel();
    expect(f.launchInstaller).not.toHaveBeenCalled();
    expect(await readdir(f.root)).toEqual([]);
  });

  it('reports timeout and deletes a partial file', async () => {
    const f = await fixture({ downloadTimeoutMs: 200, fetchAsset: async (_url, { signal }) => ({ ok: true, status: 200, body: (async function* () {
      yield bytes.subarray(0, 3);
      if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
    })() }) });
    await f.updates.check();
    await f.waitFor('error');
    expect(f.updates.getState().message).toBe(updateMessages.downloadTimeout);
    expect(await readdir(f.root)).toEqual([]);
  });
});
