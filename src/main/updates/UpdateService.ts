import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { UpdateAction, UpdateCheckInput, UpdateCheckResult, UpdateState } from '../../shared/contracts/ipc';
import { createStage, InstallerError, matchesStagedDigest, removeStagedFile, stagedDownloads } from './updateStage';

export const REMOTE_VERSION_URL = 'https://raw.githubusercontent.com/Master0fFate/fateUI/main/PRODVER';
export const RELEASES_URL = 'https://github.com/Master0fFate/fateUI/releases';
export const RELEASE_DOWNLOAD_BASE = `${RELEASES_URL}/download`;
export const RELEASE_API_BASE = 'https://api.github.com/repos/Master0fFate/fateUI/releases/tags';
export const RELEASE_LIST_URL = 'https://api.github.com/repos/Master0fFate/fateUI/releases?per_page=30';
export const UPDATE_CHECK_TIMEOUT_MS = 10_000;
export const UPDATE_DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const maxInstallerBytes = 2 ** 31;
const maxMetadataBytes = 2 ** 20;
const abandonedStageAge = 7 * 24 * 60 * 60 * 1_000;
const updateHeaders = { 'cache-control': 'no-cache', 'user-agent': 'Fate-UI-update-check' };
const updateHosts = new Set(['raw.githubusercontent.com', 'api.github.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const cancelledResult = { status: 'cancelled', message: 'The update was cancelled.' } as const;

export const updateVerifyMessages = {
  checksumsUnavailable: 'The update checksum list could not be downloaded.',
  checksumsInvalid: 'The update checksum list is invalid.',
  digestMissing: 'The update checksum list does not include this installer.',
  mismatch: 'The download failed checksum or size verification. It was not installed.',
} as const;

export const updateMessages = {
  localUnreadable: 'Cannot read local version. Please reinstall Fate UI.',
  localInvalid: 'The local version information is invalid. Please reinstall Fate UI.',
  remoteUnavailable: 'Unable to check for updates. Please check your internet connection and try again.',
  remoteInvalid: 'The update server returned invalid version information.',
  releaseNotReady: 'A newer version is listed, but its installer and checksum are not published yet. Try again later.',
  current: 'Fate UI is up to date.',
  available: 'Update available. Downloading in the background.',
  development: 'You are running a newer or development version of Fate UI.',
  beta: 'You are running a beta version of Fate UI.',
  currentBeta: 'This Fate UI beta is up to date.',
  unavailable: 'Background updates are unavailable for this build. You can update from GitHub Releases.',
  downloadFailed: 'The update could not be downloaded. Check your connection and free disk space, then try again.',
  downloadTimeout: 'The update download timed out. Check your connection and try again.',
  installFailed: 'Fate UI could not prepare the installer. Check for updates again.',
} as const;

// These actions consume the download before the app exits. Native GUI
// installers still need the staged file until their own process is finished.
function completesInstall(action: UpdateAction): boolean {
  return action === 'restart-appimage' || action === 'install-appimage' || action === 'install-deb';
}

const handoffMessages: Record<UpdateAction, string> = {
  'open-installer': 'Windows accepted Setup. Fate UI is closing to finish the upgrade.',
  'open-pkg': 'macOS Installer is opening. Fate UI will close so you can finish the upgrade.',
  'install-deb': 'The Debian package is installed. Reopen Fate UI after it closes.',
  'install-appimage': 'The AppImage is updated. Reopen Fate UI after it closes.',
  'open-dmg': 'Quit Fate UI, then copy the app from the disk image in Finder. Approve folder access if prompted. Choose Keep Both or a different folder to keep this version.',
  'restart-appimage': 'The update helper is ready. Fate UI will close so it can apply the update and try to reopen the app.',
  'show-appimage': 'The downloaded AppImage was revealed. Move it to a folder you own without overwriting the old version, then quit Fate UI before launching it.',
};

export interface UpdateAssetDownload {
  ok: boolean;
  status: number;
  body: AsyncIterable<Uint8Array>;
}

type FetchUpdateAsset = (url: string, init: { signal: AbortSignal }) => Promise<UpdateAssetDownload>;
type FetchVersion = (url: string, init: { signal: AbortSignal; headers: Record<string, string> }) => Promise<{ ok: boolean; status?: number; text: () => Promise<string> }>; 
type LaunchUpdateInstaller = (filePath: string, version: string, digest: string, action: UpdateAction, stillAuthorized: () => boolean) => Promise<void>;
type ConfirmInstall = (version: string, action: UpdateAction) => Promise<boolean>;

export function platformAssetName(version: string, platform = process.platform, arch = process.arch, action?: UpdateAction): string {
  const normalized = requireNormalizedReleaseVersion(version);
  if (!['x64', 'arm64'].includes(arch)) throw new Error(updateMessages.unavailable);
  if (platform === 'win32') return `Fate-UI-${normalized}-Windows-${arch}.exe`;
  if (platform === 'darwin') return `Fate-UI-${normalized}-macOS-${arch}.${action === 'open-pkg' ? 'pkg' : 'dmg'}`;
  if (platform === 'linux') return `Fate-UI-${normalized}-Linux-${arch}.${action === 'install-deb' ? 'deb' : 'AppImage'}`;
  throw new Error(updateMessages.unavailable);
}

export function releaseDownloadUrl(version: string, platform = process.platform, arch = process.arch, action?: UpdateAction): string {
  return `${RELEASE_DOWNLOAD_BASE}/v${requireNormalizedReleaseVersion(version)}/${platformAssetName(version, platform, arch, action)}`;
}

export function releaseChecksumsUrl(version: string): string {
  return `${RELEASE_DOWNLOAD_BASE}/v${requireNormalizedReleaseVersion(version)}/SHA256SUMS`;
}

export function releaseApiUrl(version: string): string {
  return `${RELEASE_API_BASE}/v${requireNormalizedReleaseVersion(version)}`;
}

export function parseSha256Sums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([0-9a-f]{64})(?: {2}| \*)(.+)$/iu.exec(line);
    if (!match) continue;
    const digest = match[1]!.toLowerCase();
    const name = match[2]!.trim();
    if (sums.has(name)) throw new UpdateFailure(updateVerifyMessages.checksumsInvalid);
    sums.set(name, digest);
  }
  return sums;
}

export function digestForAsset(sums: Map<string, string>, assetName: string): string | null {
  return sums.get(assetName) ?? null;
}

export interface SemanticVersion {
  core: readonly [bigint, bigint, bigint];
  prerelease: readonly string[] | null;
  normalized: string;
  releaseName: string | null;
}

const semanticVersionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const numericIdentifierPattern = /^(?:0|[1-9]\d*)$/u;
const displaySuffixSeparatorPattern = /\s+-\s+/u;

export function parseSemanticVersion(value: string): SemanticVersion | null {
  const input = value.trim();
  if (input.length === 0 || input.length > 100) return null;
  const separator = displaySuffixSeparatorPattern.exec(input);
  const versionWithPrefix = separator ? input.slice(0, separator.index) : input;
  const releaseName = separator ? input.slice(separator.index + separator[0].length) : null;
  if (releaseName !== null && releaseName.length === 0) return null;
  const normalized = /^[vV]/u.test(versionWithPrefix) ? versionWithPrefix.slice(1) : versionWithPrefix;
  const match = semanticVersionPattern.exec(normalized);
  if (!match) return null;
  return {
    core: [BigInt(match[1]!), BigInt(match[2]!), BigInt(match[3]!)],
    prerelease: match[4]?.split('.') ?? null,
    normalized,
    releaseName,
  };
}

function requireNormalizedReleaseVersion(value: string): string {
  const parsed = parseSemanticVersion(value);
  if (!parsed) throw new Error('The available update version is invalid.');
  return parsed.normalized;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function publishedAssetSize(text: string, version: string, expectedAssetName: string, expectedPrerelease: boolean): number | null {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  if (!isRecord(value) || value.tag_name !== `v${version}` || value.draft !== false
    || value.prerelease !== expectedPrerelease || !Array.isArray(value.assets)) return null;
  const assets: unknown[] = value.assets;
  const sizeOf = (name: string, limit: number) => {
    const matches = assets.filter((asset): asset is Record<string, unknown> => isRecord(asset) && asset.name === name);
    const asset = matches[0];
    return matches.length === 1 && asset?.state === 'uploaded' && typeof asset.size === 'number'
      && Number.isSafeInteger(asset.size) && asset.size > 0 && asset.size <= limit ? asset.size : null;
  };
  return sizeOf('SHA256SUMS', maxMetadataBytes) ? sizeOf(expectedAssetName, maxInstallerBytes) : null;
}

export function publishedReleaseHasAssets(text: string, version: string, expectedAssetName: string, expectedPrerelease: boolean): boolean {
  return publishedAssetSize(text, version, expectedAssetName, expectedPrerelease) !== null;
}

export function newestPublishedVersion(text: string): SemanticVersion | null {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  if (!Array.isArray(value)) return null;
  let newest: SemanticVersion | null = null;
  for (const release of value) {
    if (!isRecord(release) || release.draft !== false || typeof release.tag_name !== 'string') continue;
    const version = parseSemanticVersion(release.tag_name);
    if (version && (!newest || compareSemanticVersions(version, newest) > 0)) newest = version;
  }
  return newest;
}

function comparePrerelease(left: readonly string[] | null, right: readonly string[] | null): number {
  if (left === null) return right === null ? 0 : 1;
  if (right === null) return -1;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const leftIdentifier = left[index];
    const rightIdentifier = right[index];
    if (leftIdentifier === undefined) return -1;
    if (rightIdentifier === undefined) return 1;
    if (leftIdentifier === rightIdentifier) continue;
    const leftNumeric = numericIdentifierPattern.test(leftIdentifier);
    const rightNumeric = numericIdentifierPattern.test(rightIdentifier);
    if (leftNumeric && rightNumeric) return BigInt(leftIdentifier) < BigInt(rightIdentifier) ? -1 : 1;
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return leftIdentifier < rightIdentifier ? -1 : 1;
  }
  return 0;
}

export function compareSemanticVersions(left: SemanticVersion, right: SemanticVersion): number {
  for (let index = 0; index < left.core.length; index += 1) {
    if (left.core[index]! < right.core[index]!) return -1;
    if (left.core[index]! > right.core[index]!) return 1;
  }
  return comparePrerelease(left.prerelease, right.prerelease);
}

class UpdateFailure extends Error {}

function metadataStatus(error: unknown): number | undefined {
  return isRecord(error) && typeof error.status === 'number' ? error.status : undefined;
}

interface ReleaseCandidate {
  action: UpdateAction;
  version: string;
  asset: string;
  digest: string;
  size: number;
}

interface StagedUpdate extends ReleaseCandidate {
  beta: boolean;
  path: string;
}

interface UpdateRun {
  beta: boolean;
  controller: AbortController;
  result: Promise<UpdateCheckResult>;
  finished: Promise<void>;
}

type UpdateSnapshot = Omit<UpdateState, 'revision'>;

export interface UpdateServiceOptions {
  fetchVersion?: FetchVersion;
  openExternal?: (url: string) => Promise<void>;
  readVersionFile?: (filePath: string) => Promise<string>;
  timeoutMs?: number;
  fetchAsset?: FetchUpdateAsset;
  launchInstaller?: LaunchUpdateInstaller;
  resolveAction?: () => UpdateAction;
  reportState?: (state: UpdateState) => void;
  downloadDir?: string;
  platform?: NodeJS.Platform;
  arch?: NodeJS.Architecture;
  downloadTimeoutMs?: number;
  warn?: (error: unknown) => void;
}

export class UpdateService {
  private readonly fetchVersion: FetchVersion;
  private readonly fetchAsset: FetchUpdateAsset;
  private readonly readVersionFile: NonNullable<UpdateServiceOptions['readVersionFile']>;
  private readonly platform: NodeJS.Platform;
  private readonly arch: NodeJS.Architecture;
  private state: UpdateState = { revision: 0, status: 'idle' };
  private run: UpdateRun | undefined;
  private staged: StagedUpdate | undefined;
  private disposal: Promise<void> | undefined;
  private installing: Promise<UpdateState> | undefined;
  private dispatching = false;
  private lastCheck: UpdateCheckResult | undefined;
  private beta = false;
  private checkEpoch = 0;
  private closed = false;

  constructor(private readonly localVersionPath: string, private readonly options: UpdateServiceOptions = {}) {
    this.fetchVersion = options.fetchVersion ?? fetchVersionText;
    this.fetchAsset = options.fetchAsset ?? fetchInstaller;
    this.readVersionFile = options.readVersionFile ?? ((filePath) => fs.readFile(filePath, 'utf8'));
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
  }

  getState(): UpdateState { return this.state; }

  async confirmStartup(): Promise<void> {
    const root = this.options.downloadDir;
    if (!root || this.closed) return;
    try {
      const current = parseSemanticVersion(await this.readVersionFile(this.localVersionPath));
      if (!current) return;
      for await (const { file, version, info } of stagedDownloads(root, this.options.warn)) {
        if (this.closed || this.run || this.installing) return;
        const staged = parseSemanticVersion(version);
        if (!staged || staged.normalized !== version || this.staged?.path === file) continue;
        if (compareSemanticVersions(staged, current) <= 0 || Date.now() - info.mtimeMs > abandonedStageAge) {
          await this.removeStage(file);
        }
      }
    } catch (error) { this.options.warn?.(error); }
  }

  check({ beta = false }: UpdateCheckInput = {}): Promise<UpdateCheckResult> {
    if (this.closed) return Promise.resolve(cancelledResult);
    if (this.beta !== beta) {
      this.beta = beta;
      this.checkEpoch += 1;
      this.run?.controller.abort();
    }
    if (this.installing) {
      const epoch = this.checkEpoch;
      return this.installing.then(() => this.checkEpoch === epoch ? this.check({ beta }) : cancelledResult);
    }
    if (this.staged && this.staged.beta !== beta) void this.discardStage(this.state.status === 'handed-off');
    if (this.state.status === 'handed-off' && this.state.action && completesInstall(this.state.action)) return Promise.resolve(this.lastCheck ?? cancelledResult);
    if (this.run) {
      const running = this.run;
      if (running.beta === beta && !running.controller.signal.aborted) return running.result;
      const epoch = this.checkEpoch;
      return running.finished.then(() => this.checkEpoch === epoch ? this.check({ beta }) : cancelledResult);
    }
    if (this.staged && this.lastCheck) return Promise.resolve(this.lastCheck);
    const controller = new AbortController();
    const { promise: result, resolve } = Promise.withResolvers<UpdateCheckResult>();
    const finished = Promise.resolve().then(() => this.runCheck(beta, controller, resolve)).finally(() => { this.run = undefined; });
    this.run = { beta, controller, result, finished };
    this.publish({ status: 'checking' });
    return result;
  }

  setChannel(beta: boolean): Promise<UpdateCheckResult> { return this.check({ beta }); }

  refreshChannel(beta: boolean): void {
    if (this.beta !== beta) void this.setChannel(beta);
  }

  async openDownload(): Promise<void> {
    if (!this.options.openExternal) throw new Error('The releases page opener is unavailable.');
    await this.options.openExternal(RELEASES_URL);
  }

  async cancel(): Promise<UpdateState> {
    if (this.installing || this.state.status === 'handed-off') return this.state;
    if (!this.run && !this.staged && !this.disposal) return this.state;
    this.checkEpoch += 1;
    const running = this.run;
    running?.controller.abort();
    this.publish(cancelledResult);
    await this.discardStage();
    await running?.finished;
    return this.state;
  }

  close(): Promise<UpdateState> {
    this.closed = true;
    if (this.dispatching && this.installing) return this.installing;
    if (this.options.downloadDir && this.staged && !this.run) return Promise.resolve(this.state);
    if (this.installing && this.staged) {
      return this.discardStage().then(() => { this.publish(cancelledResult); return this.state; });
    }
    return this.cancel();
  }

  install(confirm: ConfirmInstall, documentIsCurrent: () => boolean): Promise<UpdateState> {
    if (this.installing) return this.installing;
    if (this.closed || !this.staged || this.staged.beta !== this.beta || !['ready', 'handed-off'].includes(this.state.status)) return Promise.resolve(this.state);
    const staged = this.staged;
    if (this.state.status === 'handed-off' && staged.action !== 'open-dmg' && staged.action !== 'show-appimage') return Promise.resolve(this.state);
    const epoch = this.checkEpoch;
    const previous = this.state;
    const authorized = () => !this.closed && this.checkEpoch === epoch && documentIsCurrent();
    const installing = Promise.resolve().then(() => this.handoff(staged, previous, confirm, authorized)).finally(() => {
      this.installing = undefined;
      this.dispatching = false;
    });
    this.installing = installing;
    this.publish({ status: 'installing', version: staged.version, action: staged.action });
    return installing;
  }

  private async handoff(staged: StagedUpdate, previous: UpdateState, confirm: ConfirmInstall, authorized: () => boolean): Promise<UpdateState> {
    try {
      const current = parseSemanticVersion(await this.readVersionFile(this.localVersionPath));
      if (!current || compareSemanticVersions(parseSemanticVersion(staged.version)!, current) <= 0) {
        throw new UpdateFailure('The update is no longer newer than the installed version.');
      }
      if (!authorized() || !await confirm(staged.version, staged.action) || !authorized()) {
        if (this.closed) return this.state;
        if (staged.beta !== this.beta) {
          await this.discardStage(previous.status === 'handed-off');
          this.publish(cancelledResult);
        } else {
          const { revision: _, ...snapshot } = previous;
          this.publish(snapshot);
        }
        return this.state;
      }
      this.dispatching = true;
      await this.options.launchInstaller!(staged.path, staged.version, staged.digest, staged.action, authorized);
      if (completesInstall(staged.action)) await this.discardStage();
      this.publish({ status: 'handed-off', version: staged.version, action: staged.action, message: handoffMessages[staged.action] });
    } catch (error) {
      this.options.warn?.(error);
      const message = error instanceof UpdateFailure || error instanceof InstallerError ? error.message : updateMessages.installFailed;
      if (error instanceof InstallerError && error.retryable && authorized() && staged.beta === this.beta) {
        this.publish({ status: previous.status, version: staged.version, action: staged.action, message });
      } else {
        await this.discardStage(previous.status === 'handed-off');
        this.publish({ status: 'error', version: staged.version, message });
      }
    }
    return this.state;
  }

  private async discardStage(retainFile = false): Promise<void> {
    if (this.staged) {
      if (!retainFile) this.disposal = this.removeStage(this.staged.path);
      this.staged = undefined;
    }
    const disposal = this.disposal;
    await disposal;
    if (this.disposal === disposal) this.disposal = undefined;
  }

  private async removeStage(file: string): Promise<void> {
    try { await removeStagedFile(file); }
    catch (error) { this.options.warn?.(error); }
  }

  private async findPending(candidate: ReleaseCandidate, signal: AbortSignal): Promise<string | undefined> {
    const root = this.options.downloadDir;
    if (!root) return undefined;
    let pending: string | undefined;
    for await (const { file, info } of stagedDownloads(root, this.options.warn)) {
      signal.throwIfAborted();
      if (path.basename(file) !== candidate.asset) continue;
      if (!pending && info.size === candidate.size && await matchesStagedDigest(file, info, candidate.digest, signal)) {
        pending = file;
      } else {
        signal.throwIfAborted();
        await this.removeStage(file);
      }
    }
    return pending;
  }

  private publish(snapshot: UpdateSnapshot): void {
    this.state = { ...snapshot, revision: this.state.revision + 1 };
    try { this.options.reportState?.(this.state); } catch (error) { this.options.warn?.(error); }
  }

  private async runCheck(beta: boolean, controller: AbortController, resolve: (value: UpdateCheckResult) => void): Promise<void> {
    const signal = controller.signal;
    let candidate: ReleaseCandidate | undefined;
    let filePath: string | undefined;
    let publishedResult: UpdateCheckResult | undefined;
    let updateStatus: UpdateSnapshot | undefined;
    try {
      await this.disposal;
      signal.throwIfAborted();
      if (!this.options.resolveAction || !this.options.launchInstaller) throw new UpdateFailure(updateMessages.unavailable);
      let action: UpdateAction;
      try { action = this.options.resolveAction(); }
      catch { throw new UpdateFailure(updateMessages.unavailable); }
      const checkSignal = AbortSignal.any([signal, AbortSignal.timeout(this.options.timeoutMs ?? UPDATE_CHECK_TIMEOUT_MS)]);
      const check = await this.inspect(beta, action, checkSignal);
      signal.throwIfAborted();
      const { result } = check;
      this.lastCheck = publishedResult = result;
      candidate = check.candidate;
      if (!candidate) {
        const status = ['current', 'development', 'beta'].includes(result.status) ? 'idle' : 'error';
        updateStatus = { status, message: result.message };
        return;
      }
      this.publish({ status: 'downloading', version: candidate.version, progress: 0 });
      resolve(result);
      const downloadSignal = AbortSignal.any([signal, AbortSignal.timeout(this.options.downloadTimeoutMs ?? UPDATE_DOWNLOAD_TIMEOUT_MS)]);
      filePath = await this.findPending(candidate, downloadSignal);
      downloadSignal.throwIfAborted();
      if (!filePath) {
        filePath = await createStage(this.options.downloadDir, candidate.asset);
        await this.download(candidate, filePath, downloadSignal);
      }
      signal.throwIfAborted();
      this.staged = { ...candidate, beta, path: filePath };
      filePath = undefined;
      updateStatus = { status: 'ready', version: candidate.version, action };
    } catch (error) {
      if (!signal.aborted) {
        const message = error instanceof UpdateFailure ? error.message : updateMessages.downloadFailed;
        if (!(error instanceof UpdateFailure)) this.options.warn?.(error);
        const status = message === updateMessages.unavailable ? 'unavailable' : 'error';
        publishedResult ??= { status: status === 'unavailable' ? status : 'remote-unavailable', message };
        updateStatus = { status, message, ...(candidate ? { version: candidate.version } : {}) };
      }
    } finally {
      if (filePath) await this.removeStage(filePath);
      if (signal.aborted) {
        if (this.state.status !== 'cancelled') this.publish(cancelledResult);
        resolve(cancelledResult);
      } else {
        if (updateStatus) this.publish(updateStatus);
        resolve(publishedResult ?? cancelledResult);
      }
    }
  }

  private async inspect(beta: boolean, action: UpdateAction, signal: AbortSignal): Promise<{ result: UpdateCheckResult; candidate?: ReleaseCandidate }> {
    let localText: string;
    try { localText = await this.readVersionFile(this.localVersionPath); }
    catch { return { result: { status: 'local-unreadable', message: updateMessages.localUnreadable } }; }
    const local = parseSemanticVersion(localText);
    if (!local) return { result: { status: 'local-invalid', message: updateMessages.localInvalid } };
    let remoteText: string;
    try { remoteText = await this.readPublishedText(beta ? RELEASE_LIST_URL : REMOTE_VERSION_URL, signal); }
    catch (error) {
      if (!signal.aborted) this.options.warn?.(new Error(`Update version check failed for ${beta ? RELEASE_LIST_URL : REMOTE_VERSION_URL}: ${error instanceof Error ? error.message : String(error)}`));
      return { result: { status: 'remote-unavailable', message: updateMessages.remoteUnavailable } };
    }
    const remote = beta ? newestPublishedVersion(remoteText) : parseSemanticVersion(remoteText);
    if (!remote || (!beta && remote.prerelease !== null)) return { result: { status: 'remote-invalid', message: updateMessages.remoteInvalid } };
    const versions = { installedVersion: local.normalized, productionVersion: remote.normalized };
    const comparison = compareSemanticVersions(local, remote);
    const isBeta = local.prerelease !== null;
    if (comparison === 0) {
      return { result: { status: 'current', message: `${isBeta ? updateMessages.currentBeta : updateMessages.current} Installed version: ${local.normalized}`, ...versions } };
    }
    if (comparison > 0) {
      return { result: { status: isBeta ? 'beta' : 'development', message: isBeta ? `${updateMessages.beta} Installed version: ${local.normalized}` : updateMessages.development, ...versions } };
    }
    const version = remote.normalized;
    const asset = platformAssetName(version, this.platform, this.arch, action);
    let size: number | null;
    try { size = publishedAssetSize(await this.readPublishedText(releaseApiUrl(version), signal), version, asset, remote.prerelease !== null); }
    catch (error) {
      if (metadataStatus(error) === 404) return { result: { status: 'release-not-ready', message: updateMessages.releaseNotReady, ...versions } };
      if (!signal.aborted) this.options.warn?.(new Error(`Update release check failed for version ${version}: ${error instanceof Error ? error.message : String(error)}`));
      return { result: { status: 'remote-unavailable', message: updateMessages.remoteUnavailable, ...versions } };
    }
    if (!size) return { result: { status: 'release-not-ready', message: updateMessages.releaseNotReady, ...versions } };
    let sums: string;
    try { sums = await this.readPublishedText(releaseChecksumsUrl(version), signal); }
    catch (error) {
      if (metadataStatus(error) === 404) return { result: { status: 'release-not-ready', message: updateVerifyMessages.checksumsUnavailable, ...versions } };
      if (!signal.aborted) this.options.warn?.(new Error(`Update checksum check failed for version ${version}: ${error instanceof Error ? error.message : String(error)}`));
      return { result: { status: 'remote-unavailable', message: updateMessages.remoteUnavailable, ...versions } };
    }
    let digest: string | null;
    try { digest = digestForAsset(parseSha256Sums(sums), asset); }
    catch { return { result: { status: 'release-not-ready', message: updateVerifyMessages.checksumsInvalid, ...versions } }; }
    if (!digest) return { result: { status: 'release-not-ready', message: updateVerifyMessages.digestMissing, ...versions } };
    return { result: { status: 'available', message: updateMessages.available, ...versions }, candidate: { version, asset, size, digest, action } };
  }

  private async readPublishedText(url: string, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const response = await this.fetchVersion(url, { signal, headers: updateHeaders });
    if (!response.ok) {
      const failure = new Error(`Update metadata request failed${response.status ? ` (HTTP ${response.status})` : ''} for ${url}.`) as Error & { status?: number };
      if (response.status) failure.status = response.status;
      throw failure;
    }
    const content = await response.text();
    signal.throwIfAborted();
    return content;
  }

  private async download(candidate: ReleaseCandidate, target: string, signal: AbortSignal): Promise<void> {
    const hash = createHash('sha256');
    let downloaded = 0;
    let lastProgress = 0;
    try {
      const response = await this.fetchAsset(releaseDownloadUrl(candidate.version, this.platform, this.arch, candidate.action), { signal });
      if (!response.ok) throw new UpdateFailure(response.status ? `The update download failed (HTTP ${response.status}).` : updateMessages.downloadFailed);
      const verify = new Transform({ transform: (chunk: Buffer, _encoding, done) => {
        if (signal.aborted) return done(new Error('Update download stopped.'));
        downloaded += chunk.length;
        if (downloaded > candidate.size) return done(new UpdateFailure(updateVerifyMessages.mismatch));
        hash.update(chunk);
        const progress = Math.floor(downloaded * 100 / candidate.size);
        if (progress !== lastProgress) {
          lastProgress = progress;
          this.publish({ status: 'downloading', version: candidate.version, progress: progress / 100 });
        }
        done(null, chunk);
      } });
      await pipeline(Readable.from(response.body), verify, createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal });
    } catch (error) {
      if (signal.reason instanceof DOMException && signal.reason.name === 'TimeoutError') throw new UpdateFailure(updateMessages.downloadTimeout);
      throw error;
    }
    signal.throwIfAborted();
    if (downloaded !== candidate.size || hash.digest('hex') !== candidate.digest) throw new UpdateFailure(updateVerifyMessages.mismatch);
  }
}

async function updateFetch(url: string, init: RequestInit): Promise<Response> {
  let target = new URL(url);
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    if (target.protocol !== 'https:' || target.port || target.username || target.password || !updateHosts.has(target.hostname)) {
      throw new Error('Unexpected update download host.');
    }
    const response = await fetch(target, { ...init, redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location) break;
    target = new URL(location, target);
  }
  throw new Error('Invalid update redirect.');
}

async function fetchVersionText(url: string, init: Parameters<FetchVersion>[1]): ReturnType<FetchVersion> {
  const response = await updateFetch(url, init);
  if (!response.ok) await response.body?.cancel();
  return { ok: response.ok, status: response.status, text: async () => {
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Empty update metadata.');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxMetadataBytes) throw new Error('Update metadata exceeds the maximum size.');
        chunks.push(value);
      }
      return Buffer.concat(chunks, size).toString('utf8');
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  } };
}

async function fetchInstaller(url: string, init: { signal: AbortSignal }): Promise<UpdateAssetDownload> {
  const response = await updateFetch(url, { signal: init.signal, headers: updateHeaders });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return { ok: false, status: response.status, body: Readable.from([]) };
  }
  return {
    ok: true,
    status: response.status,
    body: Readable.fromWeb(response.body as unknown as Parameters<typeof Readable.fromWeb>[0]),
  };
}
