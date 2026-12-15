import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const stageDirectory = /^fate-ui-update-[0-9A-Za-z]{6}$/u;
const installerName = /^Fate-UI-([0-9][0-9A-Za-z.+-]*)-(?:Windows-(?:x64|arm64)\.exe|macOS-(?:x64|arm64)\.dmg|Linux-(?:x64|arm64)\.AppImage)$/u;
const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const samePath = (a: string, b: string) => path.relative(a, b) === '';
const owned = (info: Stats) => process.platform === 'win32' || info.uid === process.getuid?.();

/** Only these curated messages may cross IPC. Keep OS errors and paths in the main process. */
export class InstallerError extends Error {
  constructor(message: string, readonly retryable = false, cause?: unknown) {
    super(message, { cause });
  }
}

async function canonicalRoot(directory: string): Promise<string> {
  const info = await lstat(directory);
  if (!info.isDirectory() || !owned(info)) throw new Error('Invalid update directory.');
  // Resolve system aliases (e.g. /var on macOS) once, before making the child.
  return realpath(directory);
}

export async function createStage(root: string | undefined, asset: string): Promise<string> {
  if (root) await mkdir(root, { recursive: true, mode: 0o700 });
  const parent = root ? await canonicalRoot(root) : await realpath(tmpdir());
  const directory = await mkdtemp(path.join(parent, 'fate-ui-update-'));
  return path.join(directory, asset);
}

async function privateStage(directory: string): Promise<boolean> {
  if (!stageDirectory.test(path.basename(directory))) return false;
  const info = await lstat(directory);
  return info.isDirectory() && owned(info) && (process.platform === 'win32' || (info.mode & 0o077) === 0)
    && samePath(await realpath(directory), directory);
}

/** A file revealed by a previous version may itself be the running AppImage. */
async function inUse(file: string): Promise<boolean> {
  const image = process.platform === 'linux' && process.env.APPIMAGE;
  return !!image && (samePath(image, file) || samePath(await realpath(image).catch(() => image), file));
}

export async function stagedFileInfo(file: string): Promise<Stats> {
  const info = await lstat(file);
  if (!installerName.test(path.basename(file)) || !info.isFile() || !owned(info) || info.nlink !== 1
    || (process.platform !== 'win32' && (info.mode & 0o077) !== 0)
    || !await privateStage(path.dirname(file)) || !samePath(await realpath(file), file) || await inUse(file)) {
    throw new InstallerError('The downloaded update is no longer in a private folder. Check for updates again.');
  }
  return info;
}

/** Never traverse links, remove an entire tree, or touch a sibling of the installer. */
export async function removeStagedFile(file: string): Promise<void> {
  const directory = path.dirname(file);
  try {
    await stagedFileInfo(file);
    await unlink(file);
  } catch (error) {
    if (!absent(error)) throw error;
  }
  await removeEmptyStage(directory);
}

async function removeEmptyStage(directory: string): Promise<void> {
  try {
    if (await privateStage(directory)) await rmdir(directory);
  } catch (error) {
    if (!absent(error) && (error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error;
  }
}

// Scan only the application's dedicated updates folder, never the system temp
// directory. Interrupted downloads leave no journal, so validate every entry.
export async function* stagedDownloads(root: string, warn?: (error: unknown) => void) {
  let directory: string;
  try { directory = await canonicalRoot(root); }
  catch (error) {
    if (!absent(error)) warn?.(error);
    return;
  }
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !stageDirectory.test(entry.name)) continue;
    const stage = path.join(directory, entry.name);
    try {
      if (!await privateStage(stage)) continue;
      const children = await readdir(stage, { withFileTypes: true });
      if (!children.length) await removeEmptyStage(stage);
      for (const child of children) {
        const version = installerName.exec(child.name)?.[1];
        if (!version || !child.isFile()) continue;
        const file = path.join(stage, child.name);
        const info = await stagedFileInfo(file);
        yield { file, version, info };
      }
    } catch (error) {
      // Ignore an in-use image, linked entries, and files just moved in Finder.
      if (!(error instanceof InstallerError) && !absent(error)) warn?.(error);
    }
  }
}

export async function matchesStagedDigest(file: string, info: Stats, digest: string, signal?: AbortSignal): Promise<boolean> {
  const handle = await open(file, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino || opened.nlink !== 1) return false;
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false, highWaterMark: 256 * 1024, signal })) hash.update(chunk);
    const current = await stagedFileInfo(file);
    return current.dev === opened.dev && current.ino === opened.ino && current.size === opened.size
      && current.mtimeMs === opened.mtimeMs && hash.digest('hex') === digest;
  } finally { await handle.close(); }
}
