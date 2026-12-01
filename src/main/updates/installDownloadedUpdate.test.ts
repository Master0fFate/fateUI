import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createProductionUpdateInstaller } from './installDownloadedUpdate';
import { platformAssetName } from './UpdateService';

const options = () => ({
  isPackaged: true, resourcesPath: '/installed/resources', openPath: vi.fn(async () => ''),
  showItemInFolder: vi.fn(), onLinuxHandoff: vi.fn(), quit: vi.fn(),
});

const unprivilegedHost = process.getuid?.() !== 0;

describe('production update installer', () => {
  it('refuses production installer handoff from an unpackaged build', () => {
    const installer = createProductionUpdateInstaller({ ...options(), isPackaged: false });
    expect(() => installer.resolveAction()).toThrow(/packaged build/u);
  });

  it.runIf(unprivilegedHost)('resolves the native action without replacing a running app', () => {
    const adapters = options();
    const installer = createProductionUpdateInstaller(adapters);
    expect(installer.resolveAction()).toBe(process.platform === 'win32' ? 'open-installer' : process.platform === 'darwin' ? 'open-dmg' : 'show-appimage');
    expect(adapters.openPath).not.toHaveBeenCalled();
    expect(adapters.quit).not.toHaveBeenCalled();
  });

  it.runIf(unprivilegedHost)('refuses paths outside the verified stage or with the wrong checksum', async () => {
    const adapters = options();
    const installer = createProductionUpdateInstaller(adapters);
    const version = '9.0.0';
    const digest = createHash('sha256').update('verified original').digest('hex');
    const stage = await mkdtemp(path.join(tmpdir(), 'fate-ui-update-'));
    try {
      const target = path.join(stage, platformAssetName(version));
      await writeFile(target, 'changed download', { mode: 0o600 });
      const action = installer.resolveAction();
      await expect(installer.install('relative-installer', version, digest, action)).rejects.toThrow();
      await expect(installer.install(target, version, digest, action)).rejects.toThrow();
      expect(adapters.openPath).not.toHaveBeenCalled();
      expect(adapters.showItemInFolder).not.toHaveBeenCalled();
      expect(adapters.quit).not.toHaveBeenCalled();
    } finally { await rm(stage, { recursive: true, force: true }); }
  });
});
