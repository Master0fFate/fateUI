import { lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hasNewInstanceFlag } from './launchProject';

interface InstanceProfileApp {
  getPath(name: 'userData' | 'appData'): string;
  commandLine: { hasSwitch(name: string): boolean };
  setPath(name: 'userData', value: string): void;
  requestSingleInstanceLock(additionalData?: Record<string, unknown>): boolean;
}

export type InstanceAcquisitionMode = 'single' | 'multi';

export interface InstanceProfile {
  slot: number;
  userDataPath: string;
  /**
   * Single-instance mode only. True when this process won the primary lock and
   * should run the app; false when another instance already holds it and this
   * process must hand its launch arguments off and exit.
   */
  isPrimary: boolean;
  mode: InstanceAcquisitionMode;
}

export function instanceUserDataPath(primaryUserDataPath: string, slot: number): string {
  if (!Number.isSafeInteger(slot) || slot < 1) throw new Error('The Fate UI instance slot must be a positive safe integer.');
  const primary = path.resolve(primaryUserDataPath);
  return slot === 1 ? primary : path.join(primary, 'instances', String(slot));
}

const isDirectory = (directory: string) => lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() === true;

function hasChromiumLock(directory: string): boolean {
  // SingletonLock on Unix is deliberately a dangling symlink. A stale lock
  // belongs to Chromium too. Let it recover the old profile on this launch.
  return lstatSync(path.join(directory, process.platform === 'win32' ? 'lockfile' : 'SingletonLock'),
    { throwIfNoEntry: false }) !== undefined;
}

/** Before Chromium opens any stores, move the entire default profile in one
 * same-parent rename. This includes IndexedDB, localStorage and instance slots.
 * Never combine two profiles or copy a live database. */
function migrateDefaultProfile(electronApp: InstanceProfileApp, current: string): string {
  if (electronApp.commandLine.hasSwitch('user-data-dir')) return current;
  let parent: string;
  try { parent = electronApp.getPath('appData'); }
  catch { return current; }
  if (path.relative(path.join(parent, 'fateui'), current) !== '') return current;
  const previous = path.join(parent, 'pi-fategui');
  if (!isDirectory(previous)) return current;
  // getPath('userData') normally creates an empty destination.
  const target = lstatSync(current, { throwIfNoEntry: false });
  if (target && (!target.isDirectory() || readdirSync(current).length)) return current;
  try {
    if (hasChromiumLock(previous)) return previous;
    if (process.platform === 'linux' && process.env.APPIMAGE) {
      // A manually launched AppImage may still live in the old download
      // directory. Moving it would invalidate its launch and recovery paths.
      const location = path.relative(realpathSync(previous), realpathSync(process.env.APPIMAGE));
      if (!location.startsWith('..' + path.sep) && !path.isAbsolute(location)) return previous;
    }
    const instances = path.join(previous, 'instances');
    if (isDirectory(instances) && readdirSync(instances, { withFileTypes: true })
      .some((slot) => slot.isDirectory() && /^\d+$/u.test(slot.name) && hasChromiumLock(path.join(instances, slot.name)))) return previous;
    // POSIX rename can replace an empty directory atomically. Windows needs it absent.
    if (target && process.platform === 'win32') rmdirSync(current);
    renameSync(previous, current);
    return current;
  } catch {
    // Another launch may have moved the profile, or the OS may still have it
    // open. Reuse its contents and try the move again at the next cold start.
    return isDirectory(previous) && (!isDirectory(current) || !readdirSync(current).length) ? previous : current;
  }
}

/** Occupied Chromium-slot probes must not focus or retarget the current owner.
 * acquireInstanceProfile labels environment-only multi launches in additionalData;
 * argv is a fallback for launchers which do not provide that metadata.
 */
export function isMultiInstanceProbe(commandLine: readonly string[], additionalData: unknown): boolean {
  return hasNewInstanceFlag(commandLine)
    || (typeof additionalData === 'object' && additionalData !== null
      && 'mode' in additionalData && additionalData.mode === 'multi');
}

/**
 * Resolve the Fate UI process identity.
 *
 * `single` (default): Fate UI runs as one process. The first launch wins the
 * primary lock; every later launch fails it, ships its arguments to the primary
 * via Electron's `second-instance` event, and exits. The `fate` terminal command
 * therefore adds or focuses a folder inside the live app instead of spawning a
 * new window.
 *
 * `multi`: each concurrent process gets its own persistent Chromium profile
 * slot (process and renderer storage isolated). Electron's process singleton
 * is scoped to userData, so occupied slots are skipped while the first launch
 * keeps the existing profile and renderer storage. `--new-instance` or
 * `FATE_NEW_INSTANCE=1` isolates Chromium only, not the canonical Fate/SDK data.
 * The core still refuses a second writable profile owner. Independent runtimes
 * with shared saved-session behavior require a separate reviewed ownership design.
 */
export function acquireInstanceProfile(
  electronApp: InstanceProfileApp,
  mode: InstanceAcquisitionMode = 'single',
  ensureDirectory: (directory: string) => void = (directory) => mkdirSync(directory, { recursive: true }),
  launchProjectPath: string | null = null,
  userDataOverride?: string,
): InstanceProfile {
  if (userDataOverride) electronApp.setPath('userData', path.resolve(userDataOverride));
  let primaryUserDataPath: string;
  try {
    primaryUserDataPath = path.resolve(electronApp.getPath('userData'));
  } catch {
    primaryUserDataPath = path.join(tmpdir(), 'fate-ui', 'profile');
    electronApp.setPath('userData', primaryUserDataPath);
  }
  if (!userDataOverride) primaryUserDataPath = migrateDefaultProfile(electronApp, primaryUserDataPath);
  if (mode === 'single') {
    electronApp.setPath('userData', primaryUserDataPath);
    ensureDirectory(primaryUserDataPath);
    const isPrimary = electronApp.requestSingleInstanceLock({
      instanceSlot: 1,
      mode: 'single',
      ...(launchProjectPath ? { projectPath: launchProjectPath } : {}),
    });
    return { slot: 1, userDataPath: primaryUserDataPath, isPrimary, mode };
  }
  for (let slot = 1; Number.isSafeInteger(slot); slot += 1) {
    const userDataPath = instanceUserDataPath(primaryUserDataPath, slot);
    ensureDirectory(userDataPath);
    electronApp.setPath('userData', userDataPath);
    if (electronApp.requestSingleInstanceLock({ instanceSlot: slot, mode: 'multi' })) {
      return { slot, userDataPath, isPrimary: true, mode };
    }
  }
  throw new Error('Fate UI could not allocate an Electron instance profile.');
}
