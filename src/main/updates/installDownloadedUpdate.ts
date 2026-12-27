import { execFile } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { chmod, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { UpdateAction } from '../../shared/contracts/ipc';
import { assertWindowsStage } from './windowsSetup';
import { platformAssetName } from './UpdateService';
import { InstallerError, matchesStagedDigest, stagedFileInfo } from './updateStage';
import { assertLinuxProductTarget, assertLinuxUpdateHelper, assertSafeUpdateDirectory, assertUnprivilegedUpdate, installLinuxAppImage } from './linuxAppImageHandoff';

const run = promisify(execFile);

interface ProductionInstallerOptions {
  isPackaged: boolean;
  resourcesPath: string;
  launchArgs?: readonly string[];
  onLinuxHandoff: (details: { backup: string; recoveryPath: string; notePath: string }) => void;
  openWindowsSetup: (file: string, digest: string, requestElevation: boolean) => Promise<void>;
  openPath: (filePath: string) => Promise<string>;
  showItemInFolder: (filePath: string) => void;
  quit: () => void;
  warn?: (message: string) => void;
}

export function createProductionUpdateInstaller(options: ProductionInstallerOptions) {
  function linuxTarget(): string {
    return assertLinuxProductTarget(process.env.APPIMAGE, process.execPath, options.resourcesPath, options.isPackaged);
  }

  function resolveAction(): UpdateAction {
    if (!options.isPackaged) throw new Error('Updating requires a packaged build.');
    if (process.platform === 'win32') return 'open-installer';
    if (process.platform === 'darwin') return 'open-dmg';
    if (process.platform !== 'linux') throw new Error('This platform is unsupported.');
    assertUnprivilegedUpdate();
    try {
      assertLinuxUpdateHelper();
      const target = linuxTarget();
      try { lstatSync(`${target}.fate-update.json`); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'restart-appimage';
      }
    } catch { }
    return 'show-appimage';
  }

  async function install(filePath: string, version: string, digest: string, action: UpdateAction, stillAuthorized = () => true): Promise<void> {
    if (resolveAction() !== action) throw new InstallerError('The available update action changed. Check for updates again.');
    const requestElevation = await verifyStage(filePath, version, digest);
    if (!stillAuthorized()) throw new InstallerError('The update approval is no longer active.');
    try {
      if (action === 'open-installer') {
        await writeFile(filePath + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n', { flag: 'w' });
      } else if (action === 'open-dmg') {
        await run('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0081;' + Math.floor(Date.now() / 1000).toString(16) + ';Fate UI;', filePath], { timeout: 5000 });
      } else if (action === 'show-appimage') {
        await chmod(filePath, 0o700);
      }
    } catch (error) {
      throw new InstallerError('The operating system could not set the installer’s download permissions. Check folder permissions and try again.', true, error);
    }
    if (!stillAuthorized()) throw new InstallerError('The update approval is no longer active.');
    switch (action) {
      case 'open-installer':
      case 'open-dmg': {
        try {
          if (action === 'open-installer') {
            await options.openWindowsSetup(filePath, digest, requestElevation);
          } else {
            const error = await options.openPath(filePath);
            if (error) throw new Error(error);
          }
        } catch (error) {
          if (!stillAuthorized()) throw new InstallerError('The update approval is no longer active.');
          if (error instanceof InstallerError) throw error;
          const target = action === 'open-installer' ? 'Windows Setup' : 'the disk image';
          let revealed = false;
          try { options.showItemInFolder(filePath); revealed = true; } catch {}
          throw new InstallerError('Could not open ' + target + '. ' + (revealed
            ? 'Use the downloaded file in its folder or retry here.' : 'Retry using the downloaded file.'), true, error);
        }
        if (action === 'open-installer') setTimeout(options.quit, 800);
        break;
      }
      case 'show-appimage':
        try { options.showItemInFolder(filePath); }
        catch (error) { throw new InstallerError('The file manager could not show the AppImage. Retry using the downloaded file.', true, error); }
        break;
      case 'restart-appimage': {
        const verifyTarget = () => {
          if (!stillAuthorized()) throw new Error('The update approval is no longer active.');
          return linuxTarget();
        };
        const { backup } = await installLinuxAppImage(filePath, verifyTarget(), digest, verifyTarget, options.launchArgs, options.onLinuxHandoff);
        options.warn?.(`Previous AppImage retained at ${backup}`);
        setTimeout(options.quit, 800);
        break;
      }
    }
  }

  return { resolveAction, install };
}

async function verifyStage(filePath: string, version: string, digest: string): Promise<boolean> {
  if (!path.isAbsolute(filePath) || path.basename(filePath) !== platformAssetName(version) || !/^[0-9a-f]{64}$/u.test(digest)) {
    throw new Error('The update stage is invalid.');
  }
  const directory = path.dirname(filePath);
  const info = await stagedFileInfo(filePath);
  let requestElevation = false;
  if (process.platform === 'win32') requestElevation = await assertWindowsStage(directory, filePath);
  else if (assertSafeUpdateDirectory(directory, assertUnprivilegedUpdate(), true) !== directory) {
    throw new InstallerError('The update folder is not private. Check for updates again.');
  }
  if (!await matchesStagedDigest(filePath, info, digest)) {
    throw new InstallerError('The installer changed after download. Check for updates again.');
  }
  return requestElevation;
}
