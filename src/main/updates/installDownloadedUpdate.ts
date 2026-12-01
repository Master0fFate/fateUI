import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, lstatSync } from 'node:fs';
import { chmod, lstat, open, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { UpdateAction } from '../../shared/contracts/ipc';
import { platformAssetName } from './UpdateService';
import { assertLinuxProductTarget, assertLinuxUpdateHelper, assertSafeUpdateDirectory, assertUnprivilegedUpdate, installLinuxAppImage } from './linuxAppImageHandoff';

const run = promisify(execFile);

interface ProductionInstallerOptions {
  isPackaged: boolean;
  resourcesPath: string;
  launchArgs?: readonly string[];
  onLinuxHandoff: (details: { backup: string; recoveryPath: string; notePath: string }) => void;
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
    if (resolveAction() !== action) throw new Error('The available update action changed. Check for updates again.');
    await verifyStage(filePath, version, digest);
    if (action === 'open-installer') {
      await writeFile(`${filePath}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n', { flag: 'w' });
    } else if (action === 'open-dmg') {
      await run('/usr/bin/xattr', ['-w', 'com.apple.quarantine', `0081;${Math.floor(Date.now() / 1000).toString(16)};Fate UI;`, filePath], { timeout: 5000 });
    } else if (action === 'show-appimage') {
      await chmod(filePath, 0o700);
    }
    if (!stillAuthorized()) throw new Error('The update approval is no longer active.');
    switch (action) {
      case 'open-installer':
      case 'open-dmg': {
        const error = await options.openPath(filePath);
        if (error) throw new Error(error);
        break;
      }
      case 'show-appimage':
        options.showItemInFolder(filePath);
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

async function verifyStage(filePath: string, version: string, digest: string): Promise<void> {
  if (!path.isAbsolute(filePath) || path.basename(filePath) !== platformAssetName(version) || !/^[0-9a-f]{64}$/u.test(digest)) {
    throw new Error('The update stage is invalid.');
  }
  const directory = path.dirname(filePath);
  const info = await lstat(filePath);
  if (!info.isFile() || info.nlink !== 1 || await realpath(filePath) !== filePath || !/^fate-ui-update-[0-9A-Za-z]+$/u.test(path.basename(directory))) {
    throw new Error('The update stage is not private.');
  }
  const windows = process.platform === 'win32';
  if (windows) await assertWindowsStage(directory, filePath);
  else {
    const uid = assertUnprivilegedUpdate();
    if (assertSafeUpdateDirectory(directory, uid, true) !== directory || info.uid !== uid || (info.mode & 0o077) !== 0) {
      throw new Error('The update stage is not private.');
    }
  }
  const handle = await open(filePath, constants.O_RDONLY | (windows ? 0 : constants.O_NOFOLLOW));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino || opened.nlink !== 1) throw new Error('The update file changed.');
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
    if (hash.digest('hex') !== digest) throw new Error('The staged file failed checksum verification.');
  } finally { await handle.close(); }
}

async function assertWindowsStage(directory: string, filePath: string): Promise<void> {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !/^[a-z]:\\/iu.test(systemRoot) || !/^[a-z]:\\/iu.test(directory)) throw new Error('A private Windows update stage is unavailable.');
  const powershell = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = `$ErrorActionPreference='Stop'; $env:PSModulePath="$PSHOME\\Modules";
    $i=[Security.Principal.WindowsIdentity]::GetCurrent(); $p=[Security.Principal.WindowsPrincipal]::new($i);
    if ($i.IsSystem -or $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Close the elevated copy of Fate UI and run it without administrator rights to update.' }
    $trusted=@($i.User.Value,'S-1-5-18','S-1-5-32-544');
    foreach($path in @($env:FATE_UPDATE_DIR, $env:FATE_UPDATE_FILE, [IO.Path]::GetDirectoryName($env:FATE_UPDATE_DIR))) {
      $acl=Get-Acl -LiteralPath $path;
      if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $i.User.Value) { throw 'The update stage is not user-owned.' }
      foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band 0x500d0156) -and $trusted -notcontains $rule.IdentityReference.Value) { throw 'The update stage is writable by other users.' }
      }
    }`;
  await run(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    timeout: 10000, windowsHide: true,
    env: { ...process.env, FATE_UPDATE_DIR: directory, FATE_UPDATE_FILE: filePath },
  });
}
