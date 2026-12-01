import { describe, expect, it, vi } from 'vitest';
import { createProductionUpdateInstallerAdapters, createUpdateInstaller, type UpdateInstallerAdapters } from './installDownloadedUpdate';

interface FakeRuntime {
  adapters: UpdateInstallerAdapters;
  calls: string[];
  commands: Array<{ file: string; args: readonly string[] }>;
  directories: string[];
  quit: ReturnType<typeof vi.fn>;
  childUnref: ReturnType<typeof vi.fn>;
  warns: string[];
}

// macOS bundle resolution re-reads the MacOS subdir for an executable; emulate
// a mounted image that exposes the shipped .app at the mount point and the
// binary inside both the staged and the installed bundle.
function defaultReadBundleDir(directoryPath: string, targetMacOsOverride?: () => Array<{ name: string; isDirectory: boolean; isFile: boolean }>) {
  const normalized = directoryPath.replace(/\\/g, '/');
  if (normalized.endsWith('MacOS')) {
    if (targetMacOsOverride && normalized.startsWith('/Applications')) return Promise.resolve(targetMacOsOverride());
    return Promise.resolve([{ name: 'fate-ui', isDirectory: false, isFile: true }]);
  }
  return Promise.resolve([{ name: 'fate-ui.app', isDirectory: true, isFile: false }]);
}

function fakeRuntime(platform: string, overrides: {
  removeErrorFor?: (target: string) => boolean;
  spawnOutcome?: 'spawn' | 'error';
  targetMacOs?: () => Array<{ name: string; isDirectory: boolean; isFile: boolean }>;
  installDir?: string;
} = {}): FakeRuntime {
  const calls: string[] = [];
  const commands: Array<{ file: string; args: readonly string[] }> = [];
  const directories: string[] = [];
  const quit = vi.fn();
  const childUnref = vi.fn();
  const warns: string[] = [];
  const adapters: UpdateInstallerAdapters = {
    assertSafeHandoff: () => undefined,
    spawn: (command, args) => {
      calls.push(`spawn ${[command, ...args].join(' ').replace(/\\/g, '/')}`.trim());
      const listeners: Array<{ event: 'spawn' | 'error'; listener: (error?: Error) => void }> = [];
      queueMicrotask(() => {
        for (const entry of listeners) {
          if (entry.event === 'spawn' && overrides.spawnOutcome !== 'error') entry.listener();
          if (entry.event === 'error' && overrides.spawnOutcome === 'error') entry.listener(new Error('spawn ENOENT'));
        }
      });
      return { unref: childUnref, on: (event, listener) => { listeners.push({ event, listener }); } };
    },
    execFile: (file, args, callback) => {
      commands.push({ file, args });
      calls.push(`${file} ${args[0] ?? ''}`.trim());
      callback(null);
    },
    copyFile: async (source, destination) => {
      calls.push(`copyFile ${source.replace(/\\/g, '/')} ${destination.replace(/\\/g, '/').replace(/\.(update|backup)-[0-9a-f-]+/g, '.$1')}`);
    },
    makeDirectory: async (target) => { directories.push(target); },
    rename: async (source, destination) => {
      const normalized = source.replace(/\\/g, '/');
      if (overrides.removeErrorFor?.(normalized)) throw new Error('EPERM operation not permitted');
      calls.push(`rename ${normalized.replace(/\.(update|backup)-[0-9a-f-]+/g, '.$1')} ${destination.replace(/\\/g, '/').replace(/\.(update|backup)-[0-9a-f-]+/g, '.$1')}`);
    },
    remove: async (target) => {
      const normalized = target.replace(/\\/g, '/');
      if (overrides.removeErrorFor?.(normalized)) throw new Error('EPERM operation not permitted');
      calls.push(`remove ${normalized.replace(/\.(update|backup)-[0-9a-f-]+/g, '.$1').replace(/fate-ui-mount-[0-9a-f-]+/g, 'fate-ui-mount')}`);
    },
    readBundleDir: (directoryPath) => defaultReadBundleDir(directoryPath, overrides.targetMacOs),
    quit,
    warn: (message) => { warns.push(message); },
    platform,
    execPath: '/usr/bin/fate',
    appImagePath: '/home/user/fate.AppImage',
    temporaryDirectory: '/tmp',
    ...(overrides.installDir !== undefined ? { installDir: overrides.installDir } : {}),
    quitDelayMs: 0,
  };
  return { adapters, calls, commands, directories, quit, childUnref, warns };
}

const flushQuit = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

describe('downloaded update installer', () => {
  it('refuses the Windows NSIS handoff without spawning or quitting', async () => {
    const { adapters, calls, quit, childUnref } = fakeRuntime('win32');
    await expect(createUpdateInstaller(adapters).install('/dl/setup.exe', '1.2.3')).rejects.toThrow(
      /existing installation can be preserved/i,
    );
    expect(calls).toEqual([]);
    expect(childUnref).not.toHaveBeenCalled();
    await flushQuit();
    expect(quit).not.toHaveBeenCalled();
  });

  it('mounts, replaces the shipped bundle, cleans legacy bundles, detaches, relaunches, then quits on macOS', async () => {
    const { adapters, calls, commands, directories, quit, childUnref } = fakeRuntime('darwin');
    await createUpdateInstaller(adapters).install('/dl/update.dmg', '1.2.3');

    expect(directories).toHaveLength(2);
    expect(directories[1]).toBe(`${directories[0]}${directories[0]!.includes('\\') ? '\\' : '/'}image`);
    expect(commands[0]?.args).toContain('-readonly');
    expect(commands[0]?.args).toContain(directories[1]);

    expect(calls).toEqual([
      'hdiutil attach',
      'cp -R',
      'xattr -dr',
      'rename /Applications/fate-ui.app /Applications/fate-ui.app.backup',
      'rename /Applications/fate-ui.app.update /Applications/fate-ui.app',
      'spawn /Applications/fate-ui.app/Contents/MacOS/fate-ui',
      'remove /Applications/fate-ui.app.update',
      'remove /Applications/fate-ui.app.backup',
      'remove /Applications/Fate UI.app',
      'hdiutil detach',
      'remove /fate-ui-mount',
    ]);
    expect(childUnref).toHaveBeenCalledTimes(1);
    await flushQuit();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('installs into the configured install directory instead of /Applications', async () => {
    const { adapters, calls } = fakeRuntime('darwin', { installDir: '/smoke/apps' });
    await createUpdateInstaller(adapters).install('/dl/update.dmg', '1.2.3');

    expect(calls).toContain('rename /smoke/apps/fate-ui.app /smoke/apps/fate-ui.app.backup');
    expect(calls).toContain('remove /smoke/apps/Fate UI.app');
    expect(calls).toContain('spawn /smoke/apps/fate-ui.app/Contents/MacOS/fate-ui');
  });

  it('aborts before copying when the installed bundle cannot be removed', async () => {
    const { adapters, calls, quit, childUnref } = fakeRuntime('darwin', {
      removeErrorFor: (target) => target === '/Applications/fate-ui.app',
    });

    await expect(createUpdateInstaller(adapters).install('/dl/update.dmg', '1.2.3')).rejects.toThrow(
      /could not be replaced.*releases page/i,
    );
    expect(calls).toEqual(['hdiutil attach', 'cp -R', 'xattr -dr', 'remove /Applications/fate-ui.app.update', 'hdiutil detach', 'remove /fate-ui-mount']);
    expect(childUnref).not.toHaveBeenCalled();
    await flushQuit();
    expect(quit).not.toHaveBeenCalled();
  });

  it('refuses to relaunch when the copied bundle lacks the expected executable', async () => {
    const { adapters, calls, quit } = fakeRuntime('darwin', {
      targetMacOs: () => [],
    });

    await expect(createUpdateInstaller(adapters).install('/dl/update.dmg', '1.2.3')).rejects.toThrow(
      /did not contain the expected application executable/i,
    );
    expect(calls).toContain('cp -R');
    expect(calls.some((call) => call.startsWith('spawn'))).toBe(false);
    await flushQuit();
    expect(quit).not.toHaveBeenCalled();
  });

  it('rejects instead of crashing when the relaunch spawn fails', async () => {
    const { adapters, calls, quit, childUnref } = fakeRuntime('darwin', { spawnOutcome: 'error' });

    await expect(createUpdateInstaller(adapters).install('/dl/update.dmg', '1.2.3')).rejects.toThrow(
      /could not be relaunched.*ENOENT/i,
    );
    await flushQuit();
    expect(quit).not.toHaveBeenCalled();
  });

  it('warns but still installs when legacy bundle cleanup fails', async () => {
    const { adapters, warns, quit } = fakeRuntime('darwin', {
      removeErrorFor: (target) => target === '/Applications/Fate UI.app',
    });

    await createUpdateInstaller(adapters).install('/dl/update.dmg', '1.2.3');

    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain('Fate UI.app');
    await flushQuit();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('verifies the protected stage before handing it to the Linux installer', async () => {
    const { adapters, calls, quit, childUnref } = fakeRuntime('linux');
    const proof = { manifest: 'manifest', signature: 'signature' };
    const digest = 'a'.repeat(64);
    adapters.verifyProtectedStage = async (filePath, version, receivedProof) => {
      expect([filePath, version, receivedProof]).toEqual(['/dl/update.AppImage', '1.2.3', proof]);
      calls.push('verify stage');
      return digest;
    };
    adapters.installLinux = async (filePath, receivedDigest) => {
      expect([filePath, receivedDigest]).toEqual(['/dl/update.AppImage', digest]);
      calls.push('install Linux');
    };
    await createUpdateInstaller(adapters).install('/dl/update.AppImage', '1.2.3', proof);

    expect(calls).toEqual(['verify stage', 'install Linux']);
    expect(childUnref).not.toHaveBeenCalled();
    await flushQuit();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('rejects on unsupported platforms without relaunching or quitting', async () => {
    const { adapters, calls, quit, childUnref } = fakeRuntime('freebsd');
    await expect(createUpdateInstaller(adapters).install('/dl/update', '1.2.3')).rejects.toThrow(
      'Auto-update is not supported on freebsd.',
    );
    expect(calls).toEqual([]);
    expect(childUnref).not.toHaveBeenCalled();
    await flushQuit();
    expect(quit).not.toHaveBeenCalled();
    for (const platform of ['win32', 'darwin', 'linux', process.platform]) {
      const quit = vi.fn();
      const adapters = createProductionUpdateInstallerAdapters({
        platform,
        execPath: '/tmp/Electron.app/Contents/MacOS/Electron',
        appImagePath: '/home/user/unrelated.AppImage',
        quit,
      });
      const spawn = vi.spyOn(adapters, 'spawn');
      const execFile = vi.spyOn(adapters, 'execFile');
      const rename = vi.spyOn(adapters, 'rename');
      const remove = vi.spyOn(adapters, 'remove');
      const verify = vi.spyOn(adapters, 'verifyProtectedStage');
      const production = createUpdateInstaller(adapters);
      expect(() => production.assertAvailable()).toThrow(/secure installer handoff/i);
      await expect(production.install('/dl/update', '1.2.3')).rejects.toThrow(/secure installer handoff/i);
      expect(spawn).not.toHaveBeenCalled();
      expect(execFile).not.toHaveBeenCalled();
      expect(rename).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(verify).not.toHaveBeenCalled();
      expect(quit).not.toHaveBeenCalled();
    }
  });
});
