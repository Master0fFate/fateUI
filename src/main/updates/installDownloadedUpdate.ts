import { execFile, spawn } from 'node:child_process';
import { constants, lstatSync } from 'node:fs';
import { copyFile, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  MACOS_INSTALL_DIR,
  MACOS_LEGACY_APP_BUNDLE_NAMES,
  resolveMacOSUpdateBundle,
  parseSemanticVersion,
  platformAssetName,
  verifyUpdateProof,
  type UpdateProof,
  type MacOSBundleDirEntry,
} from './UpdateService';
import { assertLinuxProductTarget, assertLinuxUpdateHelper, assertSafeUpdateDirectory, assertUnprivilegedUpdate, installLinuxAppImage } from './linuxAppImageHandoff';

declare const __FATE_UPDATE_PUBLIC_KEY__: string;

/**
 * Read a mounted update image as bundle entries. Kept as a standalone default
 * adapter so production wires real fs while tests inject a fake directory.
 */
export async function readMacOSBundleDir(directoryPath: string): Promise<readonly MacOSBundleDirEntry[]> {
  const entries = await readdir(directoryPath, { withFileTypes: true });
  return entries.map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory(), isFile: entry.isFile() }));
}

/** Reasons the installer can refuse or fail after a successful download. */
export const updateInstallerMessages = {
  unremovableTarget: 'The installed application could not be replaced (a PKG install is owned by the system). Install the update manually from the releases page.',
  executableMissing: 'The installed update bundle did not contain the expected application executable. Nothing was relaunched.',
  relaunchFailed: 'The updated application could not be relaunched.',
} as const;

export interface DetachedChild {
  unref(): void;
  /** Register process lifecycle observers ('spawn' on success, 'error' on failure). */
  on(event: 'spawn' | 'error', listener: (error?: Error) => void): void;
}

export interface UpdateInstallerAdapters {
  assertSafeHandoff(): void;
  verifyProtectedStage?(filePath: string, version: string, proof: UpdateProof | undefined): Promise<string>;
  installLinux?(filePath: string, digest: string): Promise<void>;
  installedMacBundle?: string;
  /** Spawn a detached process that survives this app quitting. */
  spawn(command: string, args: readonly string[], options: { detached: true; stdio: 'ignore' }): DetachedChild;
  /** Run a platform command and notify the callback (error is null on success). */
  execFile(file: string, args: readonly string[], callback: (error: Error | null) => void): void;
  copyFile(source: string, destination: string): Promise<void>;
  makeDirectory(target: string): Promise<void>;
  rename(source: string, destination: string): Promise<void>;
  remove(target: string): Promise<void>;
  readBundleDir(directoryPath: string): Promise<readonly MacOSBundleDirEntry[]>;
  /** Quit (not exit) this process so the detached installer can take over. */
  quit(): void;
  /** Report a non-fatal problem (for example, legacy bundle cleanup failure). */
  warn?(message: string): void;
  platform: string;
  execPath: string;
  appImagePath?: string;
  temporaryDirectory: string;
  /** macOS install destination. Defaults to /Applications; smoke tests use a temp directory. */
  installDir?: string;
  /** Delay before quit after relaunch. Defaults to 800ms. */
  quitDelayMs?: number;
}

export interface UpdateInstaller {
  assertAvailable(): void;
  /** Install a downloaded updater for the current platform, then relaunch and quit. */
  install(filePath: string, version: string, proof?: UpdateProof): Promise<void>;
}

/**
 * Installs a downloaded updater for the current platform, then relaunches and
 * quits. Platform dispatch and side effects go through the injected adapters so
 * the ordering is testable without running real installer commands.
 *
 * - macOS: mounts the DMG, copies the staged bundle over /Applications under
 *   its own shipped name, verifies the launcher executable, then relaunches.
 * - Linux: replaces the running AppImage at its path, then relaunches it.
 *
 * Any relaunch failure rejects instead of quitting, so the renderer can show
 * the error; a spawn failure never surfaces as an uncaught exception.
 */
export function createUpdateInstaller(adapters: UpdateInstallerAdapters): UpdateInstaller {
  const quitDelayMs = adapters.quitDelayMs ?? 800;

  function relaunchDetached(command: string, args: readonly string[] = []): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let child: DetachedChild;
      try {
        child = adapters.spawn(command, [...args], { detached: true, stdio: 'ignore' });
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      let settled = false;
      child.on('error', (error) => {
        if (settled) return;
        settled = true;
        reject(error instanceof Error ? error : new Error(String(error)));
      });
      child.on('spawn', () => {
        if (settled) return;
        settled = true;
        resolve();
      });
      child.unref();
    });
  }

  async function relaunchOrThrow(command: string, args: readonly string[] = []): Promise<void> {
    try {
      await relaunchDetached(command, args);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`${updateInstallerMessages.relaunchFailed} ${detail}`);
    }
  }

  function scheduleQuit(): void {
    setTimeout(() => adapters.quit(), quitDelayMs);
  }

  function execRejecting(file: string, args: readonly string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      adapters.execFile(file, args, (error) => (error ? reject(error) : resolve()));
    });
  }

  function execSettling(file: string, args: readonly string[]): Promise<void> {
    return new Promise((resolve) => {
      adapters.execFile(file, args, () => resolve());
    });
  }

  /** Confirm the freshly copied bundle exposes the resolved launcher executable. */
  async function verifyInstalledExecutable(targetApp: string, executableName: string): Promise<void> {
    let entries: readonly MacOSBundleDirEntry[];
    try {
      entries = await adapters.readBundleDir(path.posix.join(targetApp, 'Contents', 'MacOS'));
    } catch {
      throw new Error(updateInstallerMessages.executableMissing);
    }
    if (!entries.some((entry) => entry.isFile && entry.name === executableName)) {
      throw new Error(updateInstallerMessages.executableMissing);
    }
  }

  /** Remove bundles left behind by earlier updaters; best-effort and never fatal. */
  async function removeLegacyBundles(targetApp: string): Promise<void> {
    const targetName = path.posix.basename(targetApp);
    for (const name of MACOS_LEGACY_APP_BUNDLE_NAMES) {
      if (name === targetName) continue;
      await adapters.remove(path.posix.join(adapters.installDir ?? MACOS_INSTALL_DIR, name))
        .catch((error: unknown) => adapters.warn?.(`Legacy bundle cleanup failed for ${name}: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  async function install(filePath: string, version: string, proof?: UpdateProof): Promise<void> {
    adapters.assertSafeHandoff();
    const digest = await adapters.verifyProtectedStage?.(filePath, version, proof);
    if (adapters.platform === 'win32') {
      throw new Error('Automatic Windows installation is unavailable until the existing installation can be preserved. Verify and install the release manually.');
    }
    if (adapters.platform === 'darwin') {
      const mountDirectory = path.join(path.dirname(path.dirname(filePath)), `fate-ui-mount-${randomUUID()}`);
      const mountPoint = path.join(mountDirectory, 'image');
      await adapters.makeDirectory(mountDirectory);
      let mounted = false;
      try {
        await adapters.makeDirectory(mountPoint);
        await execRejecting('hdiutil', ['attach', filePath, '-readonly', '-nobrowse', '-mountpoint', mountPoint]);
        mounted = true;
        const resolution = await resolveMacOSUpdateBundle(mountPoint, adapters.readBundleDir, {
          ...(adapters.installDir !== undefined ? { installDir: adapters.installDir } : {}),
        });
        const { sourceApp, executableName } = resolution;
        const targetApp = adapters.installedMacBundle ?? resolution.targetApp;
        const suffix = randomUUID();
        const stagedApp = `${targetApp}.update-${suffix}`;
        const backupApp = `${targetApp}.backup-${suffix}`;
        let backedUp = false;
        let replaced = false;
        try {
          await execRejecting('cp', ['-R', sourceApp, stagedApp]);
          await verifyInstalledExecutable(stagedApp, executableName);
          await execSettling('xattr', ['-dr', 'com.apple.quarantine', stagedApp]);
          try {
            await adapters.rename(targetApp, backupApp);
            backedUp = true;
          } catch (error: unknown) {
            if (adapters.installedMacBundle || (error as NodeJS.ErrnoException).code !== 'ENOENT') {
              throw new Error(`${updateInstallerMessages.unremovableTarget} ${error instanceof Error ? error.message : String(error)}`);
            }
          }
          await adapters.rename(stagedApp, targetApp);
          replaced = true;
          await relaunchOrThrow(path.posix.join(targetApp, 'Contents', 'MacOS', executableName));
        } catch (error) {
          try {
            if (replaced) await adapters.remove(targetApp);
            if (backedUp) await adapters.rename(backupApp, targetApp);
          } catch (restoreError) {
            throw new Error(`The update failed and the previous application could not be restored. Its backup is at ${backupApp}. ${String(restoreError)}`, { cause: error });
          }
          throw error;
        } finally {
          await adapters.remove(stagedApp).catch(() => undefined);
        }
        if (backedUp) await adapters.remove(backupApp).catch((error: unknown) => adapters.warn?.(`Update backup cleanup failed: ${error instanceof Error ? error.message : String(error)}`));
        if (!adapters.installedMacBundle) await removeLegacyBundles(targetApp);
      } finally {
        if (mounted) {
          try {
            await execRejecting('hdiutil', ['detach', mountPoint]);
            mounted = false;
          } catch (error) {
            adapters.warn?.(`Update image detach failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        if (!mounted) await adapters.remove(mountDirectory).catch(() => undefined);
      }
      scheduleQuit();
      return;
    }
    if (adapters.platform === 'linux') {
      if (!adapters.installLinux || !digest) throw new Error('A secure AppImage handoff is unavailable. Please update manually from the releases page.');
      await adapters.installLinux(filePath, digest);
      scheduleQuit();
      return;
    }
    throw new Error(`Auto-update is not supported on ${adapters.platform}.`);
  }

  return { install, assertAvailable: () => adapters.assertSafeHandoff() };
}

async function verifyProtectedStage(filePath: string, version: string, proof: UpdateProof | undefined, platform: string): Promise<string> {
  const uid = assertUnprivilegedUpdate();
  const parsed = parseSemanticVersion(version);
  if (!parsed || !proof || !path.isAbsolute(filePath)) throw new Error('The update authentication proof is missing or invalid.');
  const asset = platformAssetName(parsed.normalized, platform, process.arch);
  if (path.basename(filePath) !== asset) throw new Error('The staged update filename is invalid.');
  const publicKey = typeof __FATE_UPDATE_PUBLIC_KEY__ === 'string' ? __FATE_UPDATE_PUBLIC_KEY__ : '';
  const digest = verifyUpdateProof(proof, parsed, asset, platform, process.arch, publicKey);
  const directory = assertSafeUpdateDirectory(path.dirname(filePath), uid, true);
  if (directory !== path.dirname(filePath)) throw new Error('The update stage path is not canonical.');
  const handle = await open(path.join(directory, asset), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || (info.mode & 0o077) !== 0) throw new Error('The update stage is not private.');
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
    if (hash.digest('hex') !== digest) throw new Error('The staged update failed checksum verification.');
    return digest;
  } finally {
    await handle.close();
  }
}

/** Production adapter set: real spawn/execFile/fs against this process. */
export function createProductionUpdateInstallerAdapters(options: {
  platform?: string;
  execPath?: string;
  appImagePath?: string;
  isPackaged?: boolean;
  resourcesPath?: string;
  launchArgs?: readonly string[];
  onLinuxHandoff?: (details: { backup: string; recoveryPath: string; notePath: string }) => void;
  temporaryDirectory?: string;
  installDir?: string;
  quit: () => void;
  quitDelayMs?: number;
  warn?: (message: string) => void;
}): UpdateInstallerAdapters {
  const appImagePath = options.appImagePath ?? process.env.APPIMAGE;
  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;
  const adapters: UpdateInstallerAdapters = {
    assertSafeHandoff: () => {
      if (platform !== 'linux' || !options.isPackaged || !options.resourcesPath || !options.onLinuxHandoff) {
        throw new Error('Automatic installation is unavailable until a secure installer handoff is supported. Verify and install the release manually.');
      }
      assertLinuxUpdateHelper();
      const target = assertLinuxProductTarget(appImagePath, execPath, options.resourcesPath, options.isPackaged);
      try {
        lstatSync(`${target}.fate-update.json`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
      throw new Error('A previous update requires recovery before another update can start.');
    },
    verifyProtectedStage: (filePath, version, proof) => verifyProtectedStage(filePath, version, proof, platform),
    installLinux: async (filePath, digest) => {
      const verifyTarget = () => assertLinuxProductTarget(appImagePath, execPath, options.resourcesPath ?? '', options.isPackaged === true);
      const target = verifyTarget();
      const details = await installLinuxAppImage(filePath, target, digest, verifyTarget, options.launchArgs, options.onLinuxHandoff);
      options.warn?.(`Previous AppImage retained at ${details.backup}`);
    },
    spawn: (command, args, options) => spawn(command, [...args], options),
    execFile: (file, args, callback) => execFile(file, [...args], (error) => callback(error)),
    copyFile: (source, destination) => copyFile(source, destination, constants.COPYFILE_EXCL),
    makeDirectory: async (target) => { await mkdir(target, { mode: 0o700 }); },
    rename: (source, destination) => rename(source, destination),
    remove: (target) => rm(target, { recursive: true, force: true }),
    readBundleDir: readMacOSBundleDir,
    quit: options.quit,
    ...(options.warn !== undefined ? { warn: options.warn } : {}),
    platform,
    execPath,
    ...(appImagePath ? { appImagePath } : {}),
    temporaryDirectory: options.temporaryDirectory ?? tmpdir(),
    ...(options.installDir !== undefined ? { installDir: options.installDir } : {}),
    ...(options.quitDelayMs !== undefined ? { quitDelayMs: options.quitDelayMs } : {}),
  };
  return adapters;
}
