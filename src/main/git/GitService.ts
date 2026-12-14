import { execFile, execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, promises as fs, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import type {
  GitBranchRef,
  GitChange,
  GitCombinedDiff,
  GitCommitDetails,
  GitCommitFile,
  GitCommitSummary,
  GitHistory,
  GitOperation,
  GitOperationResult,
  GitRef,
  GitStatus,
  GitRenameBranchInput,
  GitSwitchBranchInput,
  GitDiff,
  GitWorktree,
  GitWorktreeChoice,
} from '../../shared/contracts/ipc';
import { homeBranchFailureSchema, type HomeBranchFailure } from '../../shared/contracts/executionHome';
import { FilesystemService, isBinaryBuffer, isSafeExternalPath, languageForPath, MAX_FILE_PREVIEW_BYTES, previewImageMimeType } from '../files/FilesystemService';
import { worktreeBranchName } from './GitBranchNames';
import { createHash, randomUUID } from 'node:crypto';
import { validBranchName } from '../../shared/gitBranchName';
import { GIT_HUNK_TEXT_MAX, type GitHunk, type GitHunksResult } from '../../shared/contracts/ipc';
import type { CheckoutOwnership } from '../../core/ownership/CheckoutOwnership';

const MAX_GIT_OUTPUT = 8 * 1024 * 1024;
const MAX_GIT_RUNTIME_MS = 20_000;
const MAX_GIT_NETWORK_RUNTIME_MS = 60_000;
const MAX_CHANGES = 10_000;
const MAX_UNTRACKED_LINE_COUNTS = 16;
const MAX_ATTRIBUTE_PATHS = 256;
const MAX_ATTRIBUTE_FILE_BYTES = 1_048_576;
const MAX_ATTRIBUTE_TOTAL_BYTES = 2 * 1_048_576;
const MAX_FILTER_DRIVERS = 64;
const MAX_WORKTREES = 500;
const MAX_BRANCHES = 2_000;
const MAX_BRANCH_NAME_LENGTH = 250;
const MAX_HISTORY_COMMITS = 500;
const MAX_COMMIT_FILES = 500;
const MAX_COMBINED_DIFF_BYTES = 4_000_000;
const MAX_GIT_OPERATION_OUTPUT = 2_000;
export const MANAGED_DIRECTORY = '.fate';
const MANAGED_EXCLUDE_LINE = `/${MANAGED_DIRECTORY}/`;
const SAFE_GIT_CONFIG = [
  '-c', 'core.fsmonitor=false',
  '-c', 'diff.external=',
  '-c', 'core.attributesFile=',
  '-c', 'submodule.recurse=false',
] as const;

type ExecFailure = Error & { code?: string | number; killed?: boolean };

function gitEnvironment(): NodeJS.ProcessEnv {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_')));
  return {
    ...environment,
    GIT_ATTR_NOSYSTEM: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '',
    GIT_PROTOCOL_FROM_USER: '0',
    GIT_PAGER: 'cat',
    GIT_TERMINAL_PROMPT: '0',
  };
}

let resolvedGitExecutable: string | null = null;

function trustedGitExecutable(): string {
  if (resolvedGitExecutable) return resolvedGitExecutable;
  const configured = process.env.FATE_UI_GIT_PATH?.trim();
  const candidates = configured && path.isAbsolute(configured) ? [configured] : [];
  if (process.platform === 'win32') {
    const locator = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'where.exe');
    try {
      candidates.push(...execFileSync(locator, ['git'], { cwd: homedir(), encoding: 'utf8', windowsHide: true }).split(/\r?\n/u));
    } catch { /* Report the stable error below. */ }
  } else {
    candidates.push('/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git');
    try {
      candidates.push(...execFileSync('/usr/bin/which', ['git'], { cwd: homedir(), encoding: 'utf8' }).split(/\r?\n/u));
    } catch { /* Conventional absolute paths are still checked. */ }
  }
  for (const candidate of candidates) {
    if (!candidate || !path.isAbsolute(candidate) || !existsSync(candidate)) continue;
    resolvedGitExecutable = realpathSync(candidate);
    return resolvedGitExecutable;
  }
  throw new Error('A trusted Git executable could not be located outside the project directory.');
}

function executeWithoutWorkTree(root: string, args: string[], maxBuffer = MAX_GIT_OUTPUT, environment = gitEnvironment()): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const executable = trustedGitExecutable();
    const executableRelative = path.relative(root, executable);
    if (executableRelative === '' || (executableRelative !== '..' && !executableRelative.startsWith(`..${path.sep}`) && !path.isAbsolute(executableRelative))) {
      reject(new Error('Refusing to execute Git from inside the untrusted project directory.'));
      return;
    }
    execFile(executable, args, { cwd: root, env: environment, encoding: 'buffer', maxBuffer, timeout: MAX_GIT_RUNTIME_MS, windowsHide: true }, (error, stdout) => {
      if (error) reject(error);
      else resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
    });
  });
}

export async function validateSelectedRoot(root: string): Promise<void> {
  const output = await executeWithoutWorkTree(root, [...SAFE_GIT_CONFIG, 'rev-parse', '--show-toplevel'], 32_768);
  const topLevel = output.toString('utf8').trim();
  const canonicalTopLevel = topLevel ? path.normalize(realpathSync(topLevel)) : '';
  if (!canonicalTopLevel || canonicalTopLevel !== path.normalize(root)) {
    throw new Error(`The selected project is not the Git worktree root. Open the repository root instead: ${canonicalTopLevel || topLevel}`);
  }
}

export async function excludeManagedDirectory(root: string): Promise<void> {
  const commonDirectory = (await executeWithoutWorkTree(root, [...SAFE_GIT_CONFIG, 'rev-parse', '--path-format=absolute', '--git-common-dir'], 32_768)).toString('utf8').trim();
  const excludePath = path.join(commonDirectory, 'info', 'exclude');
  const existing = await fs.readFile(excludePath, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return ''; throw error; });
  if (existing.split(/\r?\n/u).includes(MANAGED_EXCLUDE_LINE)) return;
  await fs.mkdir(path.dirname(excludePath), { recursive: true });
  await fs.appendFile(excludePath, `${existing && !existing.endsWith('\n') ? '\n' : ''}${MANAGED_EXCLUDE_LINE}\n`);
}

// Read only core.autocrlf with the machine defaults included. Git for Windows
// often defines it at system scope. All other commands keep NOSYSTEM enabled.
// The resolved value includes any more specific project or user override.
function lineEndingQuery() {
  const env = gitEnvironment();
  delete env.GIT_CONFIG_NOSYSTEM;
  return { env, args: ['config', '--includes', '--get', 'core.autocrlf'] };
}

function lineEndingConfig(output: Buffer): string[] {
  const value = output.toString('utf8').trim().toLowerCase();
  if (['true', 'yes', 'on', '1', ''].includes(value)) return ['-c', 'core.autocrlf=true'];
  if (['false', 'no', 'off', '0'].includes(value)) return ['-c', 'core.autocrlf=false'];
  if (value === 'input') return ['-c', 'core.autocrlf=input'];
  throw new Error('Git core.autocrlf has an unsupported value.');
}

export async function inheritedLineEndingConfig(root: string): Promise<string[]> {
  const { args, env } = lineEndingQuery();
  try {
    return lineEndingConfig(await executeWithoutWorkTree(root, args, 16_384, env));
  } catch (error) {
    if ((error as ExecFailure).code === 1) return [];
    throw error;
  }
}

function homeLineEndingConfig(root: string, executable: string): string[] {
  const { args, env } = lineEndingQuery();
  try {
    return lineEndingConfig(execFileSync(executable, args, {
      cwd: root, env, maxBuffer: 16_384, windowsHide: true, timeout: 2_000, stdio: 'pipe',
    }));
  } catch (error) {
    if ((error as { status?: number }).status === 1) return [];
    throw error;
  }
}

function execute(root: string, args: string[], maxBuffer = MAX_GIT_OUTPUT, additionalConfig: readonly string[] = [], input?: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const executable = trustedGitExecutable();
    const executableRelative = path.relative(root, executable);
    if (executableRelative === '' || (executableRelative !== '..' && !executableRelative.startsWith(`..${path.sep}`) && !path.isAbsolute(executableRelative))) {
      reject(new Error('Refusing to execute Git from inside the untrusted project directory.'));
      return;
    }
    const child = execFile(executable, [`--work-tree=${root}`, ...SAFE_GIT_CONFIG, '-c', `core.worktree=${root}`, ...additionalConfig, ...args], { cwd: root, env: gitEnvironment(), encoding: 'buffer', maxBuffer, timeout: MAX_GIT_RUNTIME_MS, windowsHide: true }, (error, stdout) => {
      if (error) reject(error);
      else resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout));
    });
    if (input) {
      // Git can reject a patch and close stdin before all input has drained.
      child.stdin?.on('error', (error: NodeJS.ErrnoException) => { if (error.code !== 'EPIPE') reject(error); });
      child.stdin?.end(input);
    }
  });
}

export { execute as executeGitInWorktree, executeWithoutWorkTree as executeGitAtPath };

export async function readExecutionBranch(root: string): Promise<string | null> {
  const inspect = (args: string[]) => executeWithoutWorkTree(root, [...SAFE_GIT_CONFIG, '--no-replace-objects', ...args], 1_024);
  try {
    if ((await inspect(['rev-parse', '--is-inside-work-tree'])).toString('utf8').trim() !== 'true') return null;
  } catch (error) {
    if (error instanceof Error && error.message.includes('not a git repository')) return null;
    throw error;
  }
  try {
    const ref = (await inspect(['symbolic-ref', '--quiet', 'HEAD'])).toString('utf8').trimEnd();
    if (!ref.startsWith('refs/heads/') || /[\p{Cc}\p{Cf}]/u.test(ref)) throw new Error('Git branch context is unavailable.');
    return ref.slice('refs/heads/'.length);
  } catch (error) {
    if ((error as ExecFailure).code !== 1) throw error;
    const head = (await inspect(['rev-parse', '--verify', 'HEAD^{commit}'])).toString('utf8').trim();
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(head)) throw new Error('Git checkout context is unavailable.');
    return `detached @ ${head}`;
  }
}

export function readHomeCheckout(root: string): { branch: string | null; head: string | null; identity: string; branches: string[] } {
  const executable = trustedGitExecutable();
  const relative = path.relative(root, executable);
  if (!relative || !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) throw new Error('Git is not outside the selected folder.');
  const inspect = (args: string[]) => execFileSync(executable, [...SAFE_GIT_CONFIG, '--no-replace-objects', ...args], {
    cwd: root, env: { ...gitEnvironment(), LC_ALL: 'C' }, encoding: 'utf8', maxBuffer: 96 * 1024, timeout: 2_000, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).replace(/\r?\n$/u, '');
  const identify = (directory: string) => {
    if (!path.isAbsolute(directory)) throw new Error('Git worktree identity is unavailable.');
    const canonical = path.normalize(realpathSync(directory));
    const stat = lstatSync(canonical, { bigint: true });
    if (!stat.isDirectory() || stat.ino <= 0n) throw new Error('Git worktree identity is unavailable.');
    return [canonical, String(stat.dev), String(stat.ino)];
  };
  const optional = (args: string[]) => {
    try { return inspect(args); }
    catch (error) { if ((error as { status?: number }).status === 1) return null; throw error; }
  };
  let layout: string[];
  try {
    layout = inspect(['rev-parse', '--path-format=absolute', '--is-inside-work-tree', '--show-toplevel', '--absolute-git-dir', '--git-common-dir']).split(/\r?\n/u);
  } catch (error) {
    if ((error as { status?: number; stderr?: string }).status !== 128
      || !/^fatal: not a git repository\b/u.test((error as { stderr?: string }).stderr ?? '')) throw error;
    return { branch: null, head: null, identity: 'no-git', branches: [] };
  }
  if (layout.length !== 4 || layout[0] !== 'true') throw new Error('Git worktree identity is unavailable.');
  const worktree = identify(layout[1]!);
  const metadata = identify(layout[2]!);
  const common = identify(layout[3]!);
  const directRef = optional(['symbolic-ref', '--quiet', '--no-recurse', 'HEAD']);
  const ref = directRef ? optional(['symbolic-ref', '--quiet', 'HEAD']) : null;
  const head = optional(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  if (ref !== null && (!ref.startsWith('refs/heads/') || /[\p{Cc}\p{Cf}]/u.test(ref))) throw new Error('Git branch context is unavailable.');
  if (head !== null && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(head)) throw new Error('Git checkout context is unavailable.');
  if (!ref && !head || directRef && !ref) throw new Error('Git checkout context is unavailable.');
  let branches: string[] = [];
  try {
    // :short prefixes ambiguous names with "heads/" when a tag has the same name.
    const listed = execFileSync(executable, [...SAFE_GIT_CONFIG, '--no-replace-objects', 'for-each-ref', '--format=%(refname:strip=2)', 'refs/heads'], {
      cwd: root, env: { ...gitEnvironment(), LC_ALL: 'C' }, encoding: 'utf8', maxBuffer: 1_000_000, timeout: 2_000, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    branches = listed.split(/\r?\n/u).filter((name) => name && !/[\p{Cc}\p{Cf}]/u.test(name)).slice(0, 1_000);
  } catch {
    branches = [];
  }
  return { branch: ref ? ref.slice('refs/heads/'.length) : `detached @ ${head}`, head, identity: JSON.stringify([worktree, metadata, common, directRef, ref, head]), branches };
}

type HomeCheckout = ReturnType<typeof readHomeCheckout>;

export function homeSwitchFailure(status: number | undefined, stderr: string): HomeBranchFailure {
  const text = stderr.replace(/\r\n/gu, '\n').trimEnd();
  const header = /^error: (?:Your local changes to the following files|The following untracked working tree files) would be (?:overwritten|removed) by checkout:$/mu.exec(text);
  if (status !== 1 || !header) return { status: 'failed' };

  // Git launchers can emit diagnostics before checkout, and advice is optional.
  // Git does not escape embedded newlines. Never pick a line from a longer
  // path list or pass through an arbitrary diagnostic as a filename.
  if (/^(?:error:|\t)/mu.test(text.slice(0, header.index))) return { status: 'conflict' };
  const [, entry, advice, abort, extra] = text.slice(header.index).split('\n', 5);
  if (!entry?.startsWith('\t') || abort !== 'Aborting' || extra !== undefined
    || (advice !== '' && advice !== 'Please commit your changes or stash them before you switch branches.'
      && advice !== 'Please move or remove them before you switch branches.')) return { status: 'conflict' };
  const result = homeBranchFailureSchema.safeParse({ status: 'conflict', file: entry.slice(1) });
  return result.success ? result.data : { status: 'conflict' };
}

export function switchHomeBranch(root: string, name: string, expected?: HomeCheckout): HomeCheckout | HomeBranchFailure {
  if (!name || name.startsWith('-') || name.includes('..') || /[\p{Cc}\p{Cf}]/u.test(name)) return { status: 'failed' };
  try {
    const executable = trustedGitExecutable();
    const before = readHomeCheckout(root);
    if (before.identity === 'no-git' || expected && expected.identity !== before.identity) return { status: 'stale' };
    const local = before.branches.includes(name);
    if (!local) {
      // A local branch removed since the picker opened must not be recreated from a remote.
      if (expected?.branches.includes(name)) return { status: 'stale' };
      const remotes = execFileSync(executable, [...SAFE_GIT_CONFIG, '--no-replace-objects', 'for-each-ref', '--format=%(refname:short)', 'refs/remotes'], {
        cwd: root, env: { ...gitEnvironment(), LC_ALL: 'C' }, encoding: 'utf8', maxBuffer: 1_000_000, timeout: 2_000, windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (!remotes.split(/\r?\n/u).some((ref) => ref.endsWith(`/${name}`))) return { status: 'stale' };
    }
    const hooksDirectory = mkdtempSync(path.join(tmpdir(), 'fate-home-hooks-'));
    try {
      execFileSync(executable, [...SAFE_GIT_CONFIG, ...homeLineEndingConfig(root, executable), '-c', `core.hooksPath=${hooksDirectory}`, '-c', 'protocol.allow=never', '-c', 'protocol.file.allow=never', '-c', 'protocol.ext.allow=never',
        '-c', 'advice.commitBeforeMerge=false', '-c', 'color.ui=false',
        'switch', '--no-overwrite-ignore', local ? '--no-guess' : '--guess', '--', name], {
        cwd: root, env: { ...gitEnvironment(), LC_ALL: 'C' }, encoding: 'utf8', maxBuffer: 1_000_000, timeout: MAX_GIT_RUNTIME_MS, windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } finally {
      rmSync(hooksDirectory, { recursive: true, force: true });
    }
    const checkout = readHomeCheckout(root);
    return checkout.branch === name ? checkout : { status: 'stale' };
  } catch (error) {
    const { status, stderr } = error as { status?: number; stderr?: string | Buffer };
    return homeSwitchFailure(status, stderr?.toString() ?? '');
  }
}

export async function readGitReviewHead(root: string): Promise<string | null> {
  try {
    const head = (await execute(root, ['--no-replace-objects', 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], 1_024)).toString('utf8').trim();
    return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(head) ? head : null;
  } catch (error) {
    if ((error as ExecFailure).code === 1) return null;
    throw error;
  }
}

let resolvedSshExecutable: string | null | undefined;

function trustedSshExecutable(): string | null {
  if (resolvedSshExecutable !== undefined) return resolvedSshExecutable;
  const candidates: string[] = [];
  if (process.platform === 'win32') {
    candidates.push(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe'));
    try {
      const locator = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'where.exe');
      candidates.push(...execFileSync(locator, ['ssh'], { cwd: homedir(), encoding: 'utf8', windowsHide: true }).split(/\r?\n/u));
    } catch { /* HTTPS remotes remain available. */ }
  } else {
    candidates.push('/usr/bin/ssh', '/opt/homebrew/bin/ssh', '/usr/local/bin/ssh');
  }
  const selected = candidates.find((candidate) => candidate && path.isAbsolute(candidate) && existsSync(candidate));
  resolvedSshExecutable = selected ? realpathSync(selected) : null;
  return resolvedSshExecutable;
}

function executeConfigScope(root: string, scope: '--system' | '--global', pattern = '^credential\\.'): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const environment = gitEnvironment();
    if (scope === '--system') delete environment.GIT_CONFIG_NOSYSTEM;
    execFile(
      trustedGitExecutable(),
      ['config', scope, '--includes', '--show-origin', '-z', '--get-regexp', pattern],
      { cwd: root, env: environment, encoding: 'buffer', maxBuffer: 64_000, timeout: MAX_GIT_RUNTIME_MS, windowsHide: true },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? ''));
      },
    );
  });
}

function executeWithStderr(root: string, args: string[], additionalConfig: readonly string[], environment: NodeJS.ProcessEnv, timeout: number): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const executable = trustedGitExecutable();
    const executableRelative = path.relative(root, executable);
    if (executableRelative === '' || (executableRelative !== '..' && !executableRelative.startsWith(`..${path.sep}`) && !path.isAbsolute(executableRelative))) {
      reject(new Error('Refusing to execute Git from inside the untrusted project directory.'));
      return;
    }
    execFile(
      executable,
      [`--work-tree=${root}`, ...SAFE_GIT_CONFIG, '-c', `core.worktree=${root}`, ...additionalConfig, ...args],
      { cwd: root, env: environment, encoding: 'buffer', maxBuffer: MAX_GIT_OUTPUT, timeout, windowsHide: true },
      (error, stdout, stderr) => {
        const stdoutText = (Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? '')).toString('utf8');
        const stderrText = (Buffer.isBuffer(stderr) ? stderr : Buffer.from(stderr ?? '')).toString('utf8');
        if (error) {
          const message = stderrText.trim() || error.message;
          const failure = Object.assign(new Error(message), { code: (error as ExecFailure).code, killed: (error as ExecFailure).killed });
          reject(failure);
        } else resolve({ stdout: stdoutText, stderr: stderrText });
      },
    );
  });
}

async function createHooksDirectory(temporaryRoot: string): Promise<string> {
  await fs.mkdir(temporaryRoot, { recursive: true, mode: 0o700 });
  return fs.mkdtemp(path.join(temporaryRoot, 'fate-ui-git-hooks-'));
}

async function executeNetwork(root: string, args: string[], temporaryRoot = tmpdir()): Promise<{ stdout: string; stderr: string }> {
  const hooksDirectory = await createHooksDirectory(temporaryRoot);
  try {
    const credentialConfig = await trustedCredentialConfig(root);
    const ssh = trustedSshExecutable();
    const networkConfig = [
      ...await inheritedLineEndingConfig(root),
      ...(await safeFilterConfig(root)),
      '-c', `core.hooksPath=${hooksDirectory}`,
      '-c', 'protocol.allow=never',
      '-c', 'protocol.https.allow=always',
      '-c', 'protocol.http.allow=always',
      '-c', 'protocol.ssh.allow=always',
      '-c', 'protocol.git.allow=always',
      '-c', 'protocol.file.allow=never',
      '-c', 'protocol.ext.allow=never',
      '-c', 'credential.helper=',
      ...credentialConfig,
      '-c', `core.sshCommand=${ssh ? `"${ssh.replace(/\\/g, '/')}"` : 'false'}`,
    ];
    const environment = gitEnvironment();
    environment.GIT_ALLOW_PROTOCOL = 'https:http:ssh:git';
    environment.GIT_PROXY_COMMAND = 'none';
    if (ssh) environment.GIT_SSH = ssh;
    return await executeWithStderr(root, args, networkConfig, environment, MAX_GIT_NETWORK_RUNTIME_MS);
  } finally {
    await fs.rm(hooksDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function pushBranchToOrigin(root: string, branch: string, force: boolean | undefined, admit: () => void): Promise<{ stdout: string; stderr: string }> {
  return pushToRemote(root, branch, 'origin', branch, true, force ?? false, tmpdir(), admit);
}

async function rawPushUrl(root: string, remote: string): Promise<string> {
  const get = async (key: string): Promise<string[]> => {
    try {
      const output = (await execute(root, ['config', '--local', '-z', '--get-all', key], 16_384)).toString('utf8');
      return output.split('\0').slice(0, -1);
    } catch (error) {
      if ((error as ExecFailure).code === 1) return [];
      throw error;
    }
  };
  const pushUrls = await get(`remote.${remote}.pushurl`);
  const urls = pushUrls.length ? pushUrls : await get(`remote.${remote}.url`);
  if (urls.length !== 1 || !urls[0]) throw new Error('Push requires exactly one remote push URL.');
  assertNetworkPushUrl(urls[0]);
  return urls[0];
}

export async function originPushUrl(root: string): Promise<string> {
  return rawPushUrl(root, 'origin');
}

export async function pushBranchToVerifiedUrl(root: string, branch: string, head: string, url: string, admit: () => void): Promise<{ stdout: string; stderr: string }> {
  await assertBranchName(root, branch);
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(head)) throw new Error('Invalid Git commit.');
  const trackingRef = await pushTrackingRef(root, 'origin', branch);
  const trackingHead = trackingRef ? await readDirectRef(root, trackingRef) : null;
  const output = await isolatedPush(root, branch, head, url, tmpdir(), admit, undefined, true);
  await updatePushMetadata(root, branch, 'origin', branch, head, trackingRef, trackingHead, true, tmpdir());
  return output;
}

function assertNetworkPushUrl(url: string): void {
  if (!url || /[\u0000-\u0020\u007f]/u.test(url) || /^[a-z0-9][a-z0-9+.-]*::/iu.test(url)) throw new Error('Unsupported Git push URL.');
  if (/^(?:https?|ssh|git):\/\//iu.test(url)) {
    try {
      const parsed = new URL(url);
      if (parsed.hostname && !parsed.hostname.startsWith('-')) return;
    } catch {
      throw new Error('Unsupported Git push URL.');
    }
  } else if (/^(?:[^@/:]+@)?(?:[a-z0-9][a-z0-9.-]*|\[[0-9a-f:.]+\]):[^/].*$/iu.test(url)) {
    return;
  }
  throw new Error('Unsupported Git push URL.');
}

async function isolatedPush(root: string, branch: string, head: string, url: string, temporaryRoot: string, admit: () => void, lease?: string, noRedirects = false): Promise<{ stdout: string; stderr: string }> {
  assertNetworkPushUrl(url);
  const objectDirectory = (await execute(root, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'], 32_768)).toString('utf8').trim();
  const objectFormat = (await execute(root, ['rev-parse', '--show-object-format'], 1_024)).toString('utf8').trim();
  if (!path.isAbsolute(objectDirectory) || /[\r\n]/u.test(objectDirectory) || !['sha1', 'sha256'].includes(objectFormat)) throw new Error('Cannot isolate this Git object database.');
  const [credentialConfig, httpConfig] = await Promise.all([trustedCredentialConfig(root), trustedHttpConfig(root)]);
  await fs.mkdir(temporaryRoot, { recursive: true, mode: 0o700 });
  const directory = await fs.mkdtemp(path.join(temporaryRoot, 'fate-ui-git-push-'));
  const environment = gitEnvironment();
  environment.GIT_CONFIG_GLOBAL = path.join(directory, 'empty-config');
  environment.GIT_ALLOW_PROTOCOL = 'https:http:ssh:git';
  environment.GIT_PROXY_COMMAND = 'none';
  const ssh = trustedSshExecutable();
  if (ssh) environment.GIT_SSH = ssh;
  environment.GIT_SSH_VARIANT = 'ssh';
  try {
    if (!ssh && (/^ssh:\/\//iu.test(url) || !/^(?:https?|git):\/\//iu.test(url))) throw new Error('A trusted SSH executable could not be located.');
    await fs.writeFile(environment.GIT_CONFIG_GLOBAL, '', { mode: 0o600 });
    await executeWithoutWorkTree(directory, ['init', '--bare', '--template=', `--object-format=${objectFormat}`, '.'], MAX_GIT_OUTPUT, environment);
    await fs.mkdir(path.join(directory, 'objects', 'info'), { recursive: true });
    await fs.writeFile(path.join(directory, 'objects', 'info', 'alternates'), `${objectDirectory}\n`, { mode: 0o600 });
    const hooksDirectory = path.join(directory, 'empty-hooks');
    await fs.mkdir(hooksDirectory);
    const config = [
      '-c', `core.hooksPath=${hooksDirectory}`,
      '-c', 'protocol.allow=never',
      '-c', 'protocol.https.allow=always',
      '-c', 'protocol.http.allow=always',
      '-c', 'protocol.ssh.allow=always',
      '-c', 'protocol.git.allow=always',
      '-c', 'credential.helper=',
      ...credentialConfig,
      ...httpConfig,
      ...(noRedirects ? ['-c', 'http.followRedirects=false'] : []),
    ];
    const args = ['--git-dir', directory, '--no-replace-objects', ...config, 'push', '--recurse-submodules=no', '--no-signed', '--no-follow-tags', '--no-mirror', '--receive-pack=git-receive-pack', ...(lease !== undefined ? [`--force-with-lease=refs/heads/${branch}:${lease}`] : []), '--', url, `${head}:refs/heads/${branch}`];
    const executable = trustedGitExecutable();
    return await new Promise((resolve, reject) => {
      admit();
      execFile(executable, args, { cwd: directory, env: environment, encoding: 'buffer', maxBuffer: MAX_GIT_OUTPUT, timeout: MAX_GIT_NETWORK_RUNTIME_MS, windowsHide: true }, (error, stdout, stderr) => {
        const stdoutText = (Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? '')).toString('utf8');
        const stderrText = (Buffer.isBuffer(stderr) ? stderr : Buffer.from(stderr ?? '')).toString('utf8');
        if (error) {
          const detail = stderrText.trim() || error.message;
          reject(Object.assign(new Error((error as ExecFailure).killed ? `Push timed out or was interrupted; the remote may already have accepted it. Check the remote before retrying. ${detail}` : detail), { code: (error as ExecFailure).code, killed: (error as ExecFailure).killed }));
        }
        else resolve({ stdout: stdoutText, stderr: stderrText });
      });
    });
  } finally {
    await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

interface AttributeBudget { bytes: number }

function gitAttributeTokens(line: string): string[] {
  const trimmed = line.trimStart();
  if (!trimmed || trimmed.startsWith('#')) return [];
  let pattern = '';
  let remainder = '';
  if (trimmed.startsWith('"')) {
    let escaped = false;
    let closedAt = -1;
    for (let index = 1; index < trimmed.length; index += 1) {
      const character = trimmed[index]!;
      if (escaped) { pattern += character; escaped = false; }
      else if (character === '\\') escaped = true;
      else if (character === '"') { closedAt = index; break; }
      else pattern += character;
    }
    if (escaped || closedAt < 0) throw new Error('Git attributes contain malformed pattern quoting.');
    remainder = trimmed.slice(closedAt + 1);
  } else {
    if (!trimmed.includes('filter=')) return [];
    const separator = trimmed.search(/\s/u);
    pattern = separator < 0 ? trimmed : trimmed.slice(0, separator);
    remainder = separator < 0 ? '' : trimmed.slice(separator);
  }
  return [pattern, ...remainder.trim().split(/\s+/u).filter(Boolean)];
}

function addFilterDriver(driver: string, drivers: Set<string>): void {
  if (!/^[^\u0000-\u001f\u007f=]{1,128}$/u.test(driver)) throw new Error('Git attributes contain an unsupported filter driver.');
  drivers.add(driver);
  if (drivers.size > MAX_FILTER_DRIVERS) throw new Error('Git attributes define too many filter drivers.');
}

function collectFilterDrivers(content: string, drivers: Set<string>): void {
  if (!content.includes('filter=') && !content.includes('"')) return;
  for (const line of content.split(/\r?\n/u)) {
    for (const token of gitAttributeTokens(line).slice(1)) {
      if (token.startsWith('filter=')) addFilterDriver(token.slice('filter='.length), drivers);
    }
  }
}

async function readAttributeFile(attributePath: string, drivers: Set<string>, budget: AttributeBudget): Promise<void> {
  let stat;
  try {
    stat = await fs.lstat(attributePath);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return;
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_ATTRIBUTE_FILE_BYTES || budget.bytes + stat.size > MAX_ATTRIBUTE_TOTAL_BYTES) {
    throw new Error('Git attributes are too large or linked for safe automatic inspection.');
  }
  const content = await fs.readFile(attributePath, 'utf8');
  budget.bytes += Buffer.byteLength(content);
  collectFilterDrivers(content, drivers);
}

export async function safeFilterConfig(root: string): Promise<string[]> {
  const drivers = new Set<string>();
  const budget: AttributeBudget = { bytes: 0 };
  const output = await execute(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.gitattributes', ':(glob)**/.gitattributes'], 512_000);
  const attributePaths = [...new Set(output.toString('utf8').split('\0').filter(Boolean))];
  if (attributePaths.length > MAX_ATTRIBUTE_PATHS) throw new Error('The repository contains too many Git attribute files for safe automatic inspection.');
  for (const attributePath of attributePaths) {
    const segments = attributePath.split('/');
    if (path.isAbsolute(attributePath) || segments.some((segment) => segment === '..' || segment === '.')) {
      throw new Error('Git reported an invalid attributes path.');
    }
    await readAttributeFile(path.join(root, ...segments), drivers, budget);
    try {
      const indexed = await execute(root, ['show', `:${attributePath}`], MAX_ATTRIBUTE_FILE_BYTES + 1);
      if (indexed.length > MAX_ATTRIBUTE_FILE_BYTES || budget.bytes + indexed.length > MAX_ATTRIBUTE_TOTAL_BYTES) throw new Error('Git attributes are too large for safe automatic inspection.');
      budget.bytes += indexed.length;
      collectFilterDrivers(indexed.toString('utf8'), drivers);
    } catch (error) {
      if (outputTooLarge(error)) throw error;
      const code = (error as ExecFailure).code;
      if (typeof code !== 'number' || code === 0) throw error;
    }
  }
  const configured = (await execute(root, ['config', '--includes', '--name-only', '--list'], 256_000)).toString('utf8');
  for (const name of configured.split(/\r?\n/u).filter(Boolean)) {
    const match = /^filter\.(.+)\.(?:clean|smudge|process|required)$/iu.exec(name);
    if (match?.[1]) addFilterDriver(match[1], drivers);
  }
  try {
    const gitAttributePath = (await execute(root, ['rev-parse', '--git-path', 'info/attributes'], 16_384)).toString('utf8').trim();
    if (gitAttributePath) await readAttributeFile(path.isAbsolute(gitAttributePath) ? gitAttributePath : path.join(root, gitAttributePath), drivers, budget);
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
  return [...drivers].flatMap((driver) => [
    '-c', `filter.${driver}.clean=`,
    '-c', `filter.${driver}.smudge=`,
    '-c', `filter.${driver}.process=`,
    '-c', `filter.${driver}.required=false`,
  ]);
}

function outputTooLarge(error: unknown): boolean {
  const candidate = error as ExecFailure;
  return candidate?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || candidate?.message?.includes('maxBuffer') === true;
}

interface Numstat { additions: number | null; deletions: number | null; binary: boolean }

async function mapLimited<T, R>(items: readonly T[], concurrency: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = Array<R>(items.length);
  let cursor = 0;
  const run = async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index]!, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
  return results;
}

function countTextLines(content: string): number {
  if (content.length === 0) return 0;
  let lines = 1;
  for (let index = 0; index < content.length; index += 1) if (content.charCodeAt(index) === 10) lines += 1;
  return content.charCodeAt(content.length - 1) === 10 ? lines - 1 : lines;
}

export function parseNumstat(output: string): Map<string, Numstat> {
  const records = output.split('\0');
  const result = new Map<string, Numstat>();
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record) continue;
    const firstTab = record.indexOf('\t');
    const secondTab = firstTab < 0 ? -1 : record.indexOf('\t', firstTab + 1);
    if (firstTab < 0 || secondTab < 0) continue;
    const added = record.slice(0, firstTab);
    const deleted = record.slice(firstTab + 1, secondTab);
    let filePath = record.slice(secondTab + 1);
    if (!filePath) {
      // With -z, rename records are: counts + NUL + old path + NUL + new path.
      index += 2;
      filePath = records[index] ?? '';
    }
    if (!filePath) continue;
    const binary = added === '-' || deleted === '-';
    result.set(filePath, {
      additions: binary ? null : Number.parseInt(added, 10) || 0,
      deletions: binary ? null : Number.parseInt(deleted, 10) || 0,
      binary,
    });
  }
  return result;
}

interface ParsedStatus { branch: string; upstream: string | null; ahead: number; behind: number; changes: Array<Omit<GitChange, 'additions' | 'deletions' | 'binary'>> }

export function parsePorcelainStatus(output: string): ParsedStatus {
  const records = output.split('\0');
  let branch = '';
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const changes: ParsedStatus['changes'] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (!record) continue;
    if (record.startsWith('## ')) {
      const branchText = record.slice(3);
      const relation = branchText.indexOf('...');
      const local = (relation >= 0 ? branchText.slice(0, relation) : branchText).replace('No commits yet on ', '').trim();
      branch = local === 'HEAD (no branch)' ? '' : local;
      if (relation >= 0) upstream = branchText.slice(relation + 3).split(/[ []/u)[0] || null;
      ahead = Number.parseInt(/ahead (\d+)/.exec(branchText)?.[1] ?? '0', 10);
      behind = Number.parseInt(/behind (\d+)/.exec(branchText)?.[1] ?? '0', 10);
      continue;
    }
    if (record.length < 4) continue;
    const indexStatus = record[0] ?? ' ';
    const workTreeStatus = record[1] ?? ' ';
    const currentPath = record.slice(3);
    if (!currentPath) continue;
    if (indexStatus === 'R' || indexStatus === 'C' || workTreeStatus === 'R' || workTreeStatus === 'C') {
      const oldPath = records[index + 1];
      index += 1;
      changes.push({ path: currentPath, ...(oldPath ? { oldPath } : {}), indexStatus, workTreeStatus });
    } else {
      changes.push({ path: currentPath, indexStatus, workTreeStatus });
    }
  }
  return { branch, upstream, ahead, behind, changes };
}

export function parseGitDecorations(value: string): GitRef[] {
  const refs: GitRef[] = [];
  const seen = new Set<string>();
  const add = (name: string, kind: GitRef['kind']) => {
    const key = `${kind}\0${name}`;
    if (!name || seen.has(key) || refs.length >= 64) return;
    seen.add(key);
    refs.push({ name: name.slice(0, 1_000), kind });
  };
  for (const raw of value.split(', ')) {
    const ref = raw.trim();
    if (!ref) continue;
    if (ref.startsWith('HEAD -> refs/heads/')) add(ref.slice('HEAD -> refs/heads/'.length), 'head');
    else if (ref === 'HEAD') add('HEAD', 'head');
    else if (ref.startsWith('refs/heads/')) add(ref.slice('refs/heads/'.length), 'local');
    else if (ref.startsWith('refs/remotes/')) add(ref.slice('refs/remotes/'.length), 'remote');
    else if (ref.startsWith('tag: refs/tags/')) add(ref.slice('tag: refs/tags/'.length), 'tag');
    else if (ref.startsWith('refs/tags/')) add(ref.slice('refs/tags/'.length), 'tag');
    else add(ref.replace(/^refs\//u, ''), 'other');
  }
  return refs;
}

export function parseGitHistory(output: string, limit = MAX_HISTORY_COMMITS): GitHistory {
  const fields = output.split('\0');
  const commits: GitCommitSummary[] = [];
  for (let index = 0; index + 6 < fields.length && commits.length < limit; index += 7) {
    const hash = fields[index] ?? '';
    if (!/^[0-9a-f]{40,64}$/u.test(hash)) break;
    commits.push({
      hash,
      parents: (fields[index + 1] ?? '').split(' ').filter((parent) => /^[0-9a-f]{40,64}$/u.test(parent)).slice(0, 64),
      authorName: (fields[index + 2] || 'Unknown author').slice(0, 500),
      authorEmail: (fields[index + 3] ?? '').slice(0, 500),
      authoredAt: fields[index + 4] ?? new Date(0).toISOString(),
      subject: (fields[index + 5] ?? '').slice(0, 2_000),
      refs: parseGitDecorations(fields[index + 6] ?? ''),
    });
  }
  return { head: commits.find((commit) => commit.refs.some((ref) => ref.kind === 'head'))?.hash ?? commits[0]?.hash ?? null, commits, truncated: false };
}

export function parseGitWorktrees(output: string, currentRoot: string): GitWorktree[] {
  const result: GitWorktree[] = [];
  let candidate: Partial<GitWorktree> = {};
  const flush = () => {
    if (!candidate.path || result.length >= MAX_WORKTREES) { candidate = {}; return; }
    const normalized = path.normalize(candidate.path);
    result.push({
      path: normalized,
      branch: candidate.branch ?? null,
      head: candidate.head ?? null,
      detached: candidate.detached ?? false,
      bare: candidate.bare ?? false,
      current: path.normalize(currentRoot) === normalized,
    });
    candidate = {};
  };
  for (const field of output.split('\0')) {
    if (!field) { flush(); continue; }
    if (field.startsWith('worktree ')) candidate.path = field.slice('worktree '.length);
    else if (field.startsWith('HEAD ')) {
      const head = field.slice('HEAD '.length);
      candidate.head = /^[0-9a-f]{40,64}$/u.test(head) ? head : null;
    } else if (field.startsWith('branch refs/heads/')) candidate.branch = field.slice('branch refs/heads/'.length);
    else if (field === 'detached') candidate.detached = true;
    else if (field === 'bare') candidate.bare = true;
  }
  flush();
  return result;
}

type BranchSnapshot = GitBranchRef & { tip: string };

function branchSwitchTarget(name: string, choice: GitBranchRef | null): string[] {
  return choice?.kind === 'remote' && choice.upstream
    ? ['--track', '-c', name, '--', `refs/remotes/${choice.upstream}`]
    : [choice ? '--no-guess' : '--guess', '--', name];
}

export function parseGitBranchRefs(output: string, worktrees: readonly GitWorktree[], originHead: string): BranchSnapshot[] {
  const worktreeByBranch = new Map<string, GitWorktree>();
  for (const worktree of worktrees) if (worktree.branch && !worktree.bare) worktreeByBranch.set(worktree.branch, worktree);
  const locals: BranchSnapshot[] = [];
  const remotes: BranchSnapshot[] = [];
  const seen = new Set<string>();
  for (const line of output.split('\n')) {
    const [refname = '', upstream = '', head = '', tip = ''] = line.replace(/\r$/u, '').split('\0');
    // The same reviewed branch may be deleted from the primary worktree
    // after leaving its linked worktree. Its commit and path must still match.
    const review = (held?: GitWorktree) => tip ? { reviewId: createHash('sha256')
      .update(JSON.stringify([worktrees[0]?.path, refname, tip, held?.path])).digest('hex') } : {};
    if (refname.startsWith('refs/heads/')) {
      const name = refname.slice('refs/heads/'.length);
      seen.add(name);
      const held = worktreeByBranch.get(name);
      locals.push({ name, tip, kind: 'local', current: head === '*', worktreePath: held && !held.current ? held.path : null,
        upstream: upstream || null, ...review(held), ...(held && held === worktrees[0] ? { primaryWorktree: true } : {}) });
    } else if (refname.startsWith('refs/remotes/')) {
      const remoteRef = refname.slice('refs/remotes/'.length);
      const separator = remoteRef.indexOf('/');
      const name = remoteRef.slice(separator + 1);
      if (separator < 0 || name === 'HEAD') continue;
      remotes.push({ name, tip, kind: 'remote', current: false, worktreePath: null, upstream: remoteRef, ...review() });
    }
  }
  const remoteOnly = remotes.filter((ref) => !seen.has(ref.name));
  const defaultName = originHead.startsWith('origin/') ? originHead.slice('origin/'.length) : locals.find((ref) => ref.current)?.name;
  const defaultIndex = locals.findIndex((ref) => ref.name === defaultName);
  if (defaultIndex > 0) locals.unshift(...locals.splice(defaultIndex, 1));
  return [...locals, ...remoteOnly].slice(0, MAX_BRANCHES);
}

export function assertBranchNameShape(name: string): void {
  if (!validBranchName(name)) {
    throw new Error(`Invalid branch name: ${name}`);
  }
}

async function assertBranchName(root: string, name: string): Promise<void> {
  assertBranchNameShape(name);
  try {
    await execute(root, ['check-ref-format', '--branch', name], 16_384);
  } catch {
    throw new Error(`Invalid branch name: ${name}`);
  }
}

async function resolveBranchBase(root: string, base: string): Promise<string> {
  try {
    await assertBranchName(root, base);
    return base;
  } catch {
    if (base && base.length <= MAX_BRANCH_NAME_LENGTH && !base.startsWith('-') && !/[\u0000-\u001f\u007f]/u.test(base)) {
      const raw = await execute(root, ['--no-replace-objects', 'rev-parse', '--verify', '--quiet', '--end-of-options', `${base}^{commit}`], 1_024).catch(() => null);
      const commit = raw?.toString('utf8').trim();
      if (commit && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(commit)) return `${commit}^{commit}`;
    }
    throw new Error('Invalid branch name or start point. Use a local commit-ish that resolves to a commit, or use Bash if the session already has Full access.');
  }
}

async function refExists(root: string, ref: string): Promise<boolean> {
  try {
    await execute(root, ['show-ref', '--verify', '--quiet', ref], 16_384);
    return true;
  } catch {
    return false;
  }
}

export function parseCommitFiles(nameStatusOutput: string, stats: Map<string, Numstat>, limit = MAX_COMMIT_FILES): { files: GitCommitFile[]; total: number; truncated: boolean } {
  const fields = nameStatusOutput.split('\0');
  const files: GitCommitFile[] = [];
  let total = 0;
  for (let index = 0; index < fields.length;) {
    const status = fields[index++] ?? '';
    if (!status) continue;
    const renamed = status.startsWith('R') || status.startsWith('C');
    const oldPath = renamed ? fields[index++] : undefined;
    const filePath = fields[index++] ?? '';
    if (!filePath) continue;
    total += 1;
    if (files.length >= limit) continue;
    const stat = stats.get(filePath);
    files.push({
      path: filePath.slice(0, 4_096),
      ...(oldPath ? { oldPath: oldPath.slice(0, 4_096) } : {}),
      status: status.slice(0, 10),
      additions: stat?.additions ?? null,
      deletions: stat?.deletions ?? null,
      binary: stat?.binary ?? false,
    });
  }
  return { files, total, truncated: total > files.length };
}

export function githubRepositoryUrl(remote: string): string | null {
  const value = remote.trim();
  let match = /^https:\/\/github\.com\/([^/\s]+)\/([^\s]+?)(?:\.git)?\/?$/iu.exec(value);
  if (!match) match = /^git@github\.com:([^/\s]+)\/([^\s]+?)(?:\.git)?$/iu.exec(value);
  if (!match) match = /^ssh:\/\/git@github\.com\/([^/\s]+)\/([^\s]+?)(?:\.git)?\/?$/iu.exec(value);
  return match?.[1] && match[2] ? `https://github.com/${match[1]}/${match[2]}` : null;
}

export function parseCredentialConfig(output: string): string[] {
  return output.split('\0').filter(Boolean).slice(0, 64).flatMap((entry) => {
    const separator = entry.indexOf('\n');
    if (separator < 1) return [];
    const key = entry.slice(0, separator);
    const value = entry.slice(separator + 1);
    return /^credential\.(?:helper|usehttppath|username)$/iu.test(key)
      || /^credential\.[^\u0000-\u0020=]{1,2048}\.(?:helper|usehttppath|username)$/iu.test(key)
      ? ['-c', `${key}=${value}`]
      : [];
  });
}

async function trustedScopeEntries(root: string, output: string): Promise<string> {
  const commonDirectory = realpathSync((await execute(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'], 32_768)).toString('utf8').trim());
  const parts = output.split('\0');
  const entries: string[] = [];
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const origin = parts[index]!;
    const entry = parts[index + 1]!;
    if (!origin.startsWith('file:')) throw new Error('Unsupported trusted Git config origin.');
    const originPath = path.resolve(root, origin.slice(5));
    const file = realpathSync(originPath);
    if ([root, commonDirectory].some((directory) => [originPath, file].some((candidate) => {
      const relative = path.relative(directory, candidate);
      return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
    }))) throw new Error('Trusted Git config includes a file inside the project or Git directory.');
    entries.push(entry);
  }
  return entries.join('\0');
}

async function trustedCredentialConfig(root: string): Promise<string[]> {
  const readScope = async (scope: '--system' | '--global') => {
    try {
      return parseCredentialConfig(await trustedScopeEntries(root, (await executeConfigScope(root, scope)).toString('utf8')));
    } catch (error) {
      const code = (error as ExecFailure).code;
      if (code === 1) return [];
      throw error;
    }
  };
  const [system, global] = await Promise.all([readScope('--system'), readScope('--global')]);
  return [...system, ...global];
}

async function trustedHttpConfig(root: string): Promise<string[]> {
  const readScope = async (scope: '--system' | '--global') => {
    try {
      const output = await trustedScopeEntries(root, (await executeConfigScope(root, scope, '^http\\.')).toString('utf8'));
      return output.split('\0').filter(Boolean).slice(0, 64).flatMap((entry) => {
        const separator = entry.indexOf('\n');
        if (separator < 1) return [];
        const key = entry.slice(0, separator);
        const value = entry.slice(separator + 1);
        return /^http\.(?:[^\u0000-\u0020=]{1,2048}\.)?(?:extraheader|proxy|proxyauthmethod|sslverify|sslcainfo|sslcapath|sslcert|sslkey|sslcertpasswordprotected|sslbackend|cookiefile|emptyauth|useragent)$/iu.test(key)
          ? ['-c', `${key}=${value}`] : [];
      });
    } catch (error) {
      const code = (error as ExecFailure).code;
      if (code === 1) return [];
      throw error;
    }
  };
  const [system, global] = await Promise.all([readScope('--system'), readScope('--global')]);
  return [...system, ...global];
}

interface GitUpstream { remote: string; branch: string; ref: string }
interface GitPushTarget { remote: string; branch: string }
interface RootScopedPreview { state: 'text' | 'binary' | 'image' | 'large' | 'unavailable'; content?: string; data?: Buffer; unavailableReason?: 'directory' | 'symlink' }

function parseGitUpstream(output: string): GitUpstream | null {
  const [remote = '', remoteRef = ''] = output.replace(/\r?\n$/u, '').split('\0');
  const prefix = 'refs/heads/';
  if (!remote || !remoteRef.startsWith(prefix)) return null;
  const branch = remoteRef.slice(prefix.length);
  return branch ? { remote, branch, ref: `${remote}/${branch}` } : null;
}

async function currentUpstream(root: string, branch: string): Promise<GitUpstream | null> {
  try {
    const output = await execute(root, ['for-each-ref', '--count=1', '--format=%(upstream:remotename)%00%(upstream:remoteref)', `refs/heads/${branch}`], 16_384);
    return parseGitUpstream(output.toString('utf8'));
  } catch {
    return null;
  }
}

async function assertPushDestination(root: string, remote: string, branch: string): Promise<void> {
  await assertBranchName(root, branch);
  if (!remote || remote.startsWith('-') || /[\u0000-\u0020\u007f]/u.test(remote)) throw new Error('Invalid Git remote name.');
  try {
    await execute(root, ['check-ref-format', `refs/remotes/${remote}/validation`], 16_384);
  } catch {
    throw new Error('Invalid Git remote name.');
  }
}

async function pushTrackingRef(root: string, remote: string, branch: string): Promise<string | null> {
  let specs: string[];
  try {
    specs = (await execute(root, ['config', '--get-all', `remote.${remote}.fetch`], 64_000)).toString('utf8').trimEnd().split('\n').map((value) => value.replace(/\r$/u, ''));
  } catch (error) {
    if ((error as ExecFailure).code === 1) return null;
    throw error;
  }
  const source = `refs/heads/${branch}`;
  const match = (pattern: string): string | null => {
    const star = pattern.indexOf('*');
    if (star < 0) return pattern === source ? '' : null;
    const before = pattern.slice(0, star);
    const after = pattern.slice(star + 1);
    return source.startsWith(before) && source.endsWith(after) && source.length >= before.length + after.length ? source.slice(before.length, source.length - after.length) : null;
  };
  if (specs.some((spec) => spec.startsWith('^') && match(spec.slice(1)) !== null)) return null;
  for (const raw of specs) {
    const spec = raw.startsWith('+') ? raw.slice(1) : raw;
    const separator = spec.indexOf(':');
    if (separator < 0) continue;
    const from = spec.slice(0, separator);
    const to = spec.slice(separator + 1);
    const matched = match(from);
    if (matched === null || (from.includes('*') !== to.includes('*'))) continue;
    const ref = to.replace('*', matched);
    if (!ref.startsWith('refs/remotes/')) throw new Error('The remote fetch mapping uses an unsupported tracking ref.');
    await execute(root, ['check-ref-format', ref], 16_384);
    return ref;
  }
  return null;
}

async function readRef(root: string, ref: string): Promise<string | null> {
  try {
    const value = (await execute(root, ['--no-replace-objects', 'rev-parse', '--verify', '--quiet', ref], 1_024)).toString('utf8').trim();
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(value)) throw new Error('Invalid Git object ID.');
    return value;
  } catch (error) {
    if ((error as ExecFailure).code === 1) return null;
    throw error;
  }
}

async function readDirectRef(root: string, ref: string): Promise<string | null> {
  try {
    await execute(root, ['symbolic-ref', '-q', ref], 16_384);
  } catch (error) {
    if ((error as ExecFailure).code === 1) return readRef(root, ref);
    throw error;
  }
  throw new Error('The remote tracking ref is symbolic.');
}

async function pushToRemote(root: string, localBranch: string, remote: string, remoteBranch: string, setUpstream: boolean, force: boolean, temporaryRoot: string, admit: () => void): Promise<{ stdout: string; stderr: string }> {
  await assertPushDestination(root, remote, remoteBranch);
  await assertBranchName(root, localBranch);
  const head = await readRef(root, `refs/heads/${localBranch}^{commit}`);
  if (!head) throw new Error('Cannot push a branch without a commit.');
  const url = await rawPushUrl(root, remote);
  const trackingRef = await pushTrackingRef(root, remote, remoteBranch);
  const trackingHead = trackingRef ? await readDirectRef(root, trackingRef) : null;
  const output = await isolatedPush(root, remoteBranch, head, url, temporaryRoot, admit, force ? trackingHead ?? '' : undefined);
  await updatePushMetadata(root, localBranch, remote, remoteBranch, head, trackingRef, trackingHead, setUpstream, temporaryRoot);
  return output;
}

async function updatePushMetadata(root: string, localBranch: string, remote: string, remoteBranch: string, head: string, trackingRef: string | null, trackingHead: string | null, setUpstream: boolean, temporaryRoot: string): Promise<void> {
  let hooksDirectory: string | undefined;
  try {
    hooksDirectory = await createHooksDirectory(temporaryRoot);
    if (trackingRef) await execute(root, ['update-ref', '--no-deref', trackingRef, head, trackingHead ?? ''], 16_384, ['-c', `core.hooksPath=${hooksDirectory}`]);
    if (setUpstream) {
      if (await readRef(root, `refs/heads/${localBranch}^{commit}`) !== head) throw new Error('The local branch changed during the push.');
      await execute(root, ['config', '--local', `branch.${localBranch}.remote`, remote], 16_384);
      await execute(root, ['config', '--local', `branch.${localBranch}.merge`, `refs/heads/${remoteBranch}`], 16_384);
    }
  } catch (error) {
    throw new Error(`Push succeeded, but local tracking or upstream metadata is incomplete: ${(error as Error).message}`);
  } finally {
    if (hooksDirectory) await fs.rm(hooksDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function resolvePushTarget(root: string, branch: string, upstream: GitUpstream | null): Promise<GitPushTarget | null> {
  const remotes = (await execute(root, ['remote'], 64_000)).toString('utf8').split(/\r?\n/u).map((remote) => remote.trim()).filter(Boolean);
  if (remotes.length === 0) return null;
  const configured = async (key: string): Promise<string | null> => {
    try {
      const value = (await execute(root, ['config', '--get', key], 16_384)).toString('utf8').trim();
      return remotes.includes(value) ? value : null;
    } catch { return null; }
  };
  const remote = (await configured(`branch.${branch}.pushRemote`))
    ?? (await configured('remote.pushDefault'))
    ?? (upstream && remotes.includes(upstream.remote) ? upstream.remote : null)
    ?? (await configured(`branch.${branch}.remote`))
    ?? (remotes.includes('origin') ? 'origin' : null)
    ?? (remotes.length === 1 ? remotes[0]! : null);
  return remote ? { remote, branch: upstream?.branch ?? branch } : null;
}

async function resolveRemoteTracking(root: string, branch: string): Promise<{ upstream: GitUpstream | null; target: GitPushTarget | null }> {
  const upstream = await currentUpstream(root, branch);
  return { upstream, target: await resolvePushTarget(root, branch, upstream) };
}

function utf8Prefix(value: string, maxBytes: number): { value: string; truncated: boolean } {
  const encoded = Buffer.from(value, 'utf8');
  if (encoded.length <= maxBytes) return { value, truncated: false };
  let end = Math.max(0, maxBytes);
  while (end > 0 && encoded[end] !== undefined && (encoded[end]! & 0xc0) === 0x80) end -= 1;
  return { value: encoded.subarray(0, end).toString('utf8'), truncated: true };
}

function boundedGitMessage(operation: GitOperation, stdout: string, stderr: string): string {
  const output = `${stdout}\n${stderr}`.replace(/\u001b\[[0-9;]*m/gu, '').replace(/\r/g, '').trim();
  if (output) return output.slice(0, MAX_GIT_OPERATION_OUTPUT);
  if (operation === 'fetch') return 'Fetched all configured remotes.';
  if (operation === 'pull') return 'Pull completed with a fast-forward update.';
  return 'Push completed.';
}

interface ManagedWorktreeSetup {
  head: string;
  managedRoot: string;
  hooksDirectory: string;
  config: string[];
}

const UNDO_TTL_MS = 60_000;
const MAX_UNDO_BYTES = 6 * MAX_FILE_PREVIEW_BYTES;
type RevertReceipt = {
  id: string; root: string; path: string; reviewId: string; staged: boolean;
  patch: Buffer; expires: number;
};

export class GitService {
  // A single bounded in-memory undo. No temporary files, stash entries or backup commits.
  private lastRevert: RevertReceipt | undefined;
  private forgetRevert?: ReturnType<typeof setTimeout>;
  private statusRequest: { root: string; promise: Promise<GitStatus>; next?: Promise<GitStatus> } | null = null;
  private statusGeneration = 0;
  private readonly diffRequests = new Map<string, Promise<GitDiff>>();
  private historyRequest: { root: string; promise: Promise<GitHistory> } | null = null;
  private readonly commitDetailsCache = new Map<string, GitCommitDetails>();

  constructor(
    private readonly files: FilesystemService,
    private readonly worktreesRoot?: string,
    private readonly temporaryRoot = tmpdir(),
    private readonly ownership?: CheckoutOwnership,
  ) {}

  private managedWorktreeRoot(root: string): string {
    return this.worktreesRoot ?? path.join(root, MANAGED_DIRECTORY, 'worktrees');
  }

  private hooksDirectory(): Promise<string> {
    return createHooksDirectory(this.temporaryRoot);
  }

  status(): Promise<GitStatus> {
    const root = this.files.getRoot();
    const running = this.statusRequest;
    // The read in flight may have started before a change this caller already
    // made or saw (an agent edit, for example). Never hand out that possibly
    // older result: every caller arriving now shares ONE following read.
    if (running?.root === root) return running.next ??= running.promise.then(() => this.startStatus(root), () => this.startStatus(root));
    return this.startStatus(root);
  }

  private startStatus(root: string): Promise<GitStatus> {
    // A read that began after the waiting callers asked is fresh enough to share.
    if (this.statusRequest?.root === root) return this.statusRequest.promise;
    const promise = this.readStatus(root)
      .then((value) => {
        try {
          if (this.files.getRoot() === root) {
            this.statusGeneration += 1;
            this.diffRequests.clear();
          }
        } catch { /* The project closed while status was running. */ }
        return value;
      })
      .finally(() => {
        if (this.statusRequest?.promise === promise) this.statusRequest = null;
      });
    this.statusRequest = { root, promise };
    return promise;
  }

  private rootScopedCandidate(root: string, relativePath: string): string {
    if (
      !relativePath
      || relativePath.includes('\0')
      || relativePath.includes('\\')
      || path.isAbsolute(relativePath)
      || /^[A-Za-z]:[\\/]/u.test(relativePath)
      || /^[/\\]{2}/u.test(relativePath)
      || relativePath.split('/').some((segment) => segment === '.' || segment === '..')
    ) throw new Error('Git reported an invalid project path.');
    const candidate = path.resolve(root, ...relativePath.split('/'));
    const relative = path.relative(root, candidate);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('Git reported a path outside the selected project root.');
    return candidate;
  }

  private async readRootScopedPreview(root: string, relativePath: string): Promise<RootScopedPreview> {
    const candidate = this.rootScopedCandidate(root, relativePath);
    const pathStat = await fs.lstat(candidate);
    if (pathStat.isSymbolicLink()) return { state: 'unavailable', unavailableReason: 'symlink' };
    if (!pathStat.isFile()) return { state: 'unavailable', unavailableReason: 'directory' };
    const canonical = path.normalize(await fs.realpath(candidate));
    const canonicalRelative = path.relative(root, canonical);
    if (!canonicalRelative || canonicalRelative === '..' || canonicalRelative.startsWith(`..${path.sep}`) || path.isAbsolute(canonicalRelative)) {
      throw new Error('Git reported a path outside the selected project root.');
    }
    const handle = await fs.open(canonical, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) return { state: 'unavailable' };
      const identity = await handle.stat({ bigint: true });
      const assertOpenedFileConfined = async () => {
        // Use the captured root, not the legacy desktop's mutable focused root:
        // an already-started status still projects A when focus switches to B.
        const current = path.normalize(await fs.realpath(candidate));
        const relative = path.relative(root, current);
        if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
          throw new Error('Git project file changed during opening.');
        }
        const currentStat = await fs.stat(current, { bigint: true });
        if (identity.ino <= 0n || currentStat.dev !== identity.dev || currentStat.ino !== identity.ino) throw new Error('Git project file changed during opening.');
      };
      await assertOpenedFileConfined();
      const sample = Buffer.alloc(Math.min(stat.size, 8_192));
      await handle.read(sample, 0, sample.length, 0);
      const imageMimeType = previewImageMimeType(sample);
      if (stat.size > MAX_FILE_PREVIEW_BYTES) { await assertOpenedFileConfined(); return { state: 'large' }; }
      const data = await handle.readFile();
      await assertOpenedFileConfined();
      if (imageMimeType) return { state: 'image', data };
      if (isBinaryBuffer(sample)) return { state: 'binary', data };
      return { state: 'text', content: data.toString('utf8'), data };
    } finally {
      await handle.close();
    }
  }

  private async readStatus(root: string): Promise<GitStatus> {
    let statusOutput: string;
    let filterConfig: string[];
    let head: string | null;
    try {
      await validateSelectedRoot(root);
      const [observedHead, config, filters] = await Promise.all([readGitReviewHead(root), inheritedLineEndingConfig(root), safeFilterConfig(root)]);
      head = observedHead;
      filterConfig = [...config, ...filters];
      statusOutput = (await execute(root, ['--no-replace-objects', 'status', '--porcelain=v1', '-z', '--branch', '--untracked-files=all', '--ignore-submodules=all'], MAX_GIT_OUTPUT, filterConfig)).toString('utf8');
    } catch (error) {
      const message = error instanceof Error ? error.message.toLowerCase() : '';
      if (message.includes('not a git repository')) {
        return { repository: false, branch: '', upstream: null, pushTarget: null, ahead: 0, behind: 0, changes: [], additions: 0, deletions: 0, truncated: false };
      }
      throw error;
    }
    const parsed = parsePorcelainStatus(statusOutput);
    const [stats, remote, currentHead] = await Promise.all([
      head ? execute(root, ['--no-replace-objects', 'diff', '--numstat', '-z', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', head, '--'], MAX_GIT_OUTPUT, filterConfig)
        .then((numstat) => parseNumstat(numstat.toString('utf8')), (error: unknown) => {
          // Repositories without HEAD and oversized diff summaries still retain
          // useful status. Their directly-read untracked counts are filled below.
          const code = (error as ExecFailure).code;
          if (!outputTooLarge(error) && !(typeof code === 'number' && code !== 0)) throw error;
          return new Map<string, Numstat>();
        }) : new Map<string, Numstat>(),
      parsed.branch ? resolveRemoteTracking(root, parsed.branch) : { upstream: null, target: null },
      readGitReviewHead(root),
    ]);
    const pushTarget = remote.target ? `${remote.target.remote}/${remote.target.branch}` : null;
    const truncated = parsed.changes.length > MAX_CHANGES;
    const projected = parsed.changes.slice(0, MAX_CHANGES);
    const changes = await mapLimited(projected, 16, async (change, index): Promise<GitChange> => {
      let numstat = stats.get(change.path);
      const untracked = change.indexStatus === '?' && change.workTreeStatus === '?';
      if (!numstat && untracked && index < MAX_UNTRACKED_LINE_COUNTS) {
        try {
          const preview = await this.readRootScopedPreview(root, change.path);
          if (preview.state === 'text') {
            const content = preview.content ?? '';
            numstat = { additions: countTextLines(content), deletions: 0, binary: false };
          } else if (preview.state === 'binary' || preview.state === 'image') numstat = { additions: null, deletions: null, binary: true };
        } catch {
          // The file may disappear while status is being projected; retain unknown counts.
        }
      }
      return {
        ...change,
        additions: numstat?.additions ?? null,
        deletions: numstat?.deletions ?? null,
        binary: numstat?.binary ?? false,
      };
    });
    return {
      repository: true,
      head: currentHead === head ? head : null,
      branch: parsed.branch,
      upstream: parsed.upstream,
      pushTarget,
      ahead: parsed.ahead,
      behind: parsed.behind,
      changes,
      additions: changes.reduce((sum, change) => sum + (change.additions ?? 0), 0),
      deletions: changes.reduce((sum, change) => sum + (change.deletions ?? 0), 0),
      truncated,
    };
  }

  async worktrees(): Promise<GitWorktree[]> {
    const root = this.files.getRoot();
    await validateSelectedRoot(root);
    const output = await execute(root, ['worktree', 'list', '--porcelain', '-z'], 1_000_000);
    const parsed = parseGitWorktrees(output.toString('utf8'), root);
    const result: GitWorktree[] = [];
    for (const worktree of parsed) {
      if (result.length >= MAX_WORKTREES || worktree.bare) continue;
      try {
        const canonical = path.normalize(await fs.realpath(worktree.path));
        const stat = await fs.stat(canonical);
        if (!stat.isDirectory()) continue;
        result.push({ ...worktree, path: canonical, current: canonical === path.normalize(root) });
      } catch { /* Worktrees can be prunable or disappear while the menu opens. */ }
    }
    return result;
  }

  async listBranches(): Promise<GitBranchRef[]> {
    return (await this.readBranches()).branches.map(({ tip: _tip, ...ref }) => ref);
  }

  private async readBranches() {
    const root = this.files.getRoot();
    await validateSelectedRoot(root);
    const [refs, worktrees, originHead] = await Promise.all([
      execute(root, ['for-each-ref', '--format=%(refname)%00%(upstream:short)%00%(HEAD)%00%(objectname)', 'refs/heads', 'refs/remotes'], 1_200_000),
      this.worktrees(),
      execute(root, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], 16_384).catch(() => Buffer.alloc(0)),
    ]);
    if (this.files.getRoot() !== root) throw new Error('The active project changed while reading branches.');
    return { worktrees, branches: parseGitBranchRefs(refs.toString('utf8'), worktrees, originHead.toString('utf8').trim()) };
  }

  private async reviewedBranch(name: string, reviewId: string) {
    const { worktrees, branches } = await this.readBranches();
    const selected = branches.find((ref) => ref.name === name && ref.reviewId === reviewId);
    if (!selected || !reviewId) throw new Error('The branch changed. Reopen the branch picker.');
    return { selected, worktrees };
  }

  async switchBranch(input: GitSwitchBranchInput, assertMutation?: () => void): Promise<GitStatus> {
    const root = this.files.getRoot();
    const mutate = () => this.switchBranchUnlocked(root, input, assertMutation);
    return this.ownership ? this.ownership.mutation(root, mutate) : mutate();
  }

  private async switchBranchUnlocked(root: string, { name, create, base, reviewId }: GitSwitchBranchInput, assertMutation?: () => void): Promise<GitStatus> {
    const initial = await this.readStatus(root);
    if (!initial.repository) throw new Error('Branch controls require a repository.');
    await assertBranchName(root, name);
    if (!create && base !== undefined) await assertBranchName(root, base);
    const start = create && base !== undefined ? await resolveBranchBase(root, base) : undefined;
    const hooksDirectory = await this.hooksDirectory();
    try {
      const switchConfig = [
        ...await inheritedLineEndingConfig(root),
        ...await safeFilterConfig(root),
        '-c', `core.hooksPath=${hooksDirectory}`,
        '-c', 'protocol.allow=never',
        '-c', 'protocol.file.allow=never',
        '-c', 'protocol.ext.allow=never',
      ];
      if (create) {
        if (await refExists(root, `refs/heads/${name}`)) throw new Error(`Branch already exists: ${name}`);
        assertMutation?.();
        await executeWithStderr(root, [...(start ? ['--no-replace-objects'] : []), 'switch', '--no-overwrite-ignore', '-c', name, ...(start ? ['--', start] : [])], switchConfig, gitEnvironment(), MAX_GIT_RUNTIME_MS);
      } else {
        const choice = reviewId ? (await this.reviewedBranch(name, reviewId)).selected : null;
        if (choice && (initial.changes.length || initial.truncated)) throw new Error('New local changes. Refresh Git status before switching branches.');
        assertMutation?.();
        const target = branchSwitchTarget(name, choice);
        await executeWithStderr(root, ['switch', '--no-overwrite-ignore', ...target], switchConfig, gitEnvironment(), MAX_GIT_RUNTIME_MS);
      }
      if (this.files.getRoot() !== root) throw new Error('The active project changed before the branch switch completed.');
      return this.statusAfterCheckoutChange(root);
    } finally {
      await fs.rm(hooksDirectory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async reviewBranchRemoval(name: string, reviewId: string) {
    const { selected, worktrees } = await this.reviewedBranch(name, reviewId);
    if (selected.kind !== 'local' || selected.primaryWorktree) throw new Error('Switch the primary worktree to another branch first.');
    const held = worktrees.find((worktree) => worktree.branch === name);
    if (held) await this.ensureWorktreeClean(held.path, false);
    return { held, primary: worktrees[0] };
  }

  private async ensureWorktreeClean(directory: string, includeIgnored: boolean) {
    await validateSelectedRoot(directory);
    const args = ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignore-submodules=none'];
    if (includeIgnored) args.push('--ignored=matching');
    const status = await execute(directory, args, MAX_GIT_OUTPUT, [...await inheritedLineEndingConfig(directory), ...await safeFilterConfig(directory)]);
    if (status.length) throw new Error('This worktree has local changes. Save them before removing it.');
  }

  async deleteBranch(name: string, reviewId: string): Promise<void> {
    const root = this.files.getRoot();
    const remove = () => this.deleteBranchUnlocked(root, name, reviewId);
    return this.ownership ? this.ownership.mutation(root, remove) : remove();
  }

  private async deleteBranchUnlocked(root: string, name: string, reviewId: string): Promise<void> {
    const status = await this.readStatus(root);
    if (!status.repository) throw new Error('Branch controls require a repository.');
    await assertBranchName(root, name);
    if (status.branch === name) throw new Error(`Switch away from ${name} before deleting it.`);
    if (!await refExists(root, `refs/heads/${name}`)) throw new Error(`Branch does not exist: ${name}`);
    const { held } = await this.reviewBranchRemoval(name, reviewId);
    const hooksDirectory = await this.hooksDirectory();
    const config = [
      '-c', `core.hooksPath=${hooksDirectory}`,
      '-c', 'protocol.allow=never',
      '-c', 'protocol.file.allow=never',
      '-c', 'protocol.ext.allow=never',
    ];
    try {
      if (held) await execute(root, ['worktree', 'remove', held.path], MAX_GIT_OUTPUT, config);
      await execute(root, ['branch', '-D', '--', name], 64_000, config);
      this.statusRequest = null;
      this.historyRequest = null;
    } finally {
      await fs.rm(hooksDirectory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async renameBranch(input: GitRenameBranchInput, assertMutation?: () => void): Promise<GitStatus> {
    const root = this.files.getRoot();
    const mutate = () => this.renameBranchUnlocked(root, input, assertMutation);
    return this.ownership ? this.ownership.mutation(root, mutate) : mutate();
  }

  private async renameBranchUnlocked(root: string, { from, to }: GitRenameBranchInput, assertMutation?: () => void): Promise<GitStatus> {
    const initial = await this.readStatus(root);
    if (!initial.repository) throw new Error('Branch controls require a repository.');
    const source = from ?? initial.branch;
    if (!source) throw new Error('HEAD is detached. Name the branch to rename.');
    await assertBranchName(root, source);
    await assertBranchName(root, to);
    if (!await refExists(root, `refs/heads/${source}`)) throw new Error(`Branch does not exist: ${source}`);
    if (await refExists(root, `refs/heads/${to}`)) throw new Error(`Branch already exists: ${to}`);
    assertMutation?.();
    await executeWithStderr(root, ['branch', '-m', '--', source, to], [], gitEnvironment(), MAX_GIT_RUNTIME_MS);
    if (this.files.getRoot() !== root) throw new Error('The active project changed before the branch rename completed.');
    return this.statusAfterCheckoutChange(root);
  }

  private statusAfterCheckoutChange(root: string): Promise<GitStatus> {
    this.files.invalidate(root);
    this.statusRequest = null;
    this.historyRequest = null;
    this.diffRequests.clear();
    this.commitDetailsCache.clear();
    return this.status();
  }

  async resolveWorktree(candidatePath: string, choice?: GitWorktreeChoice): Promise<string> {
    const canonical = path.normalize(await fs.realpath(candidatePath));
    const worktrees = choice?.reviewId && choice.branch
      ? (await this.reviewedBranch(choice.branch, choice.reviewId)).worktrees
      : await this.worktrees();
    const match = worktrees.find((worktree) => path.normalize(worktree.path) === canonical && !worktree.bare);
    if (!match) throw new Error('The selected directory is not a registered worktree for this repository.');
    if (choice && (choice.branch !== match.branch || choice.head !== undefined && choice.head !== match.head)) {
      throw new Error('The worktree changed. Select it again.');
    }
    return canonical;
  }

  async createWorktree(branchSeed: string): Promise<GitWorktree> {
    const root = this.files.getRoot();
    return this.ownership ? this.ownership.mutation(root, () => this.createWorktreeUnlocked(branchSeed)) : this.createWorktreeUnlocked(branchSeed);
  }

  private async createWorktreeUnlocked(branchSeed: string): Promise<GitWorktree> {
    const root = this.files.getRoot();
    const setup = await this.prepareManagedWorktree(root, 'An isolated session requires a Git repository.', 'Create the first commit before starting an isolated worktree session.');
    const baseBranch = worktreeBranchName(branchSeed);
    let branch: string | null = null;
    try {
      for (let suffix = 1; suffix <= 100; suffix += 1) {
        const candidate = suffix === 1 ? baseBranch : `${baseBranch}-${suffix}`;
        try {
          await execute(root, ['branch', '--', candidate, setup.head], 64_000, setup.config);
          branch = candidate;
          break;
        } catch (error) {
          try {
            await execute(root, ['show-ref', '--verify', '--quiet', `refs/heads/${candidate}`], 16_384, setup.config);
          } catch {
            throw error;
          }
        }
      }
      if (!branch) throw new Error(`Could not find an available branch name based on ${baseBranch}.`);
      const canonical = await this.addManagedWorktree(root, branch, setup);
      return { path: canonical, branch, head: setup.head, detached: false, bare: false, current: false };
    } catch (error) {
      if (!branch) throw error;
      try {
        await execute(root, ['branch', '-D', '--', branch], 64_000, setup.config);
      } catch (cleanupError) {
        const errors = error instanceof AggregateError ? error.errors : [error];
        throw new AggregateError([...errors, cleanupError], 'Managed worktree creation failed and rollback was incomplete.');
      }
      throw error;
    } finally {
      await fs.rm(setup.hooksDirectory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async openBranchWorktree(name: string, reviewId: string): Promise<GitWorktree> {
    const root = this.files.getRoot();
    const open = () => this.openBranchWorktreeUnlocked(root, name, reviewId);
    return this.ownership ? this.ownership.mutation(root, open) : open();
  }

  private async openBranchWorktreeUnlocked(root: string, name: string, reviewId: string): Promise<GitWorktree> {
    await assertBranchName(root, name);
    const { selected } = await this.reviewedBranch(name, reviewId);
    const setup = await this.prepareManagedWorktree(root, 'Branch worktrees require a Git repository.', 'Create the first commit before opening a branch in its own worktree.');
    try {
      const directory = await this.addManagedWorktree(root, name, setup, reviewId);
      const choice = { branch: name, head: selected.tip };
      await this.resolveWorktree(directory, choice);
      return { path: directory, ...choice, detached: false, bare: false, current: false };
    } finally {
      await fs.rm(setup.hooksDirectory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async prepareManagedWorktree(root: string, repositoryError: string, headError: string): Promise<ManagedWorktreeSetup> {
    const status = await this.readStatus(root);
    if (!status.repository) throw new Error(repositoryError);
    const head = (await execute(root, ['rev-parse', '--verify', 'HEAD'], 16_384)).toString('utf8').trim();
    if (!/^[0-9a-f]{40,64}$/u.test(head)) throw new Error(headError);

    const worktreesRoot = this.managedWorktreeRoot(root);
    if (!this.worktreesRoot) await excludeManagedDirectory(root);
    await fs.mkdir(worktreesRoot, { recursive: true });
    const managedRoot = path.normalize(await fs.realpath(worktreesRoot));
    const hooksDirectory = await this.hooksDirectory();
    const config = [
      ...await inheritedLineEndingConfig(root),
      ...await safeFilterConfig(root),
      '-c', `core.hooksPath=${hooksDirectory}`,
      '-c', 'protocol.allow=never',
      '-c', 'protocol.file.allow=never',
      '-c', 'protocol.ext.allow=never',
    ];
    return { head, managedRoot, hooksDirectory, config };
  }

  private async addManagedWorktree(root: string, branch: string, { managedRoot, config }: ManagedWorktreeSetup, reviewId?: string): Promise<string> {
    let destination: string | null = null;
    try {
      const reserved = await fs.mkdtemp(path.join(managedRoot, 'fate-ui-worktree-'));
      const canonical = path.normalize(await fs.realpath(reserved));
      const relative = path.relative(managedRoot, canonical);
      if (!relative || relative.includes(path.sep) || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw new Error('Refusing to create a worktree outside Fate UI managed storage.');
      }
      destination = canonical;
      if (reviewId) {
        // The reservation can outlive a ref rename. Even --no-guess-remote allows
        // worktree add to recreate an explicitly named branch from another remote.
        const { selected } = await this.reviewedBranch(branch, reviewId);
        await execute(root, ['worktree', 'add', '--detach', destination, selected.tip], MAX_GIT_OUTPUT, config);
        await execute(destination, ['switch', '--no-overwrite-ignore', ...branchSwitchTarget(branch, selected)], MAX_GIT_OUTPUT, config);
      } else {
        await execute(root, ['worktree', 'add', destination, branch], MAX_GIT_OUTPUT, config);
      }
      this.statusRequest = null;
      this.historyRequest = null;
      return canonical;
    } catch (error) {
      const cleanupErrors: unknown[] = [];
      if (destination) {
        try {
          const listed = parseGitWorktrees((await execute(root, ['worktree', 'list', '--porcelain', '-z'], 1_000_000, config)).toString('utf8'), root);
          if (listed.some((worktree) => path.normalize(worktree.path) === path.normalize(destination!))) {
            await this.ensureWorktreeClean(destination, true);
            await execute(root, ['worktree', 'remove', destination], MAX_GIT_OUTPUT, config);
          } else {
            await fs.rmdir(destination).catch((error: NodeJS.ErrnoException) => {
              if (error.code !== 'ENOENT') throw error;
            });
          }
        } catch (cleanupError) {
          cleanupErrors.push(cleanupError);
        }
      }
      if (cleanupErrors.length > 0) throw new AggregateError([error, ...cleanupErrors], 'Managed worktree creation failed and rollback was incomplete.');
      throw error;
    }
  }

  async discardCreatedWorktree(worktree: Pick<GitWorktree, 'path' | 'branch' | 'head'>, { keepBranch = false } = {}): Promise<void> {
    const root = this.files.getRoot();
    const discard = () => this.discardCreatedWorktreeUnlocked(worktree, keepBranch);
    return this.ownership ? this.ownership.mutation(root, discard) : discard();
  }

  private async discardCreatedWorktreeUnlocked(worktree: Pick<GitWorktree, 'path' | 'branch' | 'head'>, keepBranch: boolean): Promise<void> {
    const root = this.files.getRoot();
    const canonical = await this.resolveWorktree(worktree.path, { branch: worktree.branch, head: worktree.head });
    const managedRoot = path.normalize(await fs.realpath(this.managedWorktreeRoot(root)));
    const relative = path.relative(managedRoot, canonical);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error('Refusing to remove a worktree outside Fate UI managed storage.');
    }
    const hooksDirectory = await this.hooksDirectory();
    const cleanupConfig = [
      '-c', `core.hooksPath=${hooksDirectory}`,
      '-c', 'protocol.allow=never',
      '-c', 'protocol.file.allow=never',
      '-c', 'protocol.ext.allow=never',
    ];
    try {
      await this.ensureWorktreeClean(canonical, true);
      await execute(root, ['worktree', 'remove', canonical], MAX_GIT_OUTPUT, cleanupConfig);
      if (!keepBranch && worktree.branch) await execute(root, ['branch', '-d', '--', worktree.branch], 64_000, cleanupConfig);
      this.statusRequest = null;
      this.historyRequest = null;
    } finally {
      await fs.rm(hooksDirectory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  history(): Promise<GitHistory> {
    const root = this.files.getRoot();
    if (this.historyRequest?.root === root) return this.historyRequest.promise;
    const promise = validateSelectedRoot(root).then(() => Promise.all([
      execute(root, ['log', '-z', '--all', '--topo-order', '--date-order', `-${MAX_HISTORY_COMMITS + 1}`, '--decorate=full', '--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%s%x00%D'], MAX_GIT_OUTPUT),
      execute(root, ['rev-parse', '--verify', 'HEAD'], 16_384).catch(() => Buffer.alloc(0)),
    ])).then(([log, headOutput]) => {
      const parsed = parseGitHistory(log.toString('utf8'), MAX_HISTORY_COMMITS + 1);
      const head = headOutput.toString('utf8').trim();
      return {
        head: /^[0-9a-f]{40,64}$/u.test(head) ? head : parsed.head,
        commits: parsed.commits.slice(0, MAX_HISTORY_COMMITS),
        truncated: parsed.commits.length > MAX_HISTORY_COMMITS,
      };
    }).catch(async (error: unknown) => {
      const code = (error as ExecFailure).code;
      // An ordinary directory without Git metadata keeps the desktop's empty
      // history view. A damaged repository (including a bad ref or .git file)
      // is NOT an empty success, even when Git exits with a numeric code.
      if (typeof code === 'number' && code !== 0 && error instanceof Error && /not a git repository/iu.test(error.message)) {
        let missingMetadata = false;
        try { await fs.lstat(path.join(root, '.git')); }
        catch (metadataError) {
          if ((metadataError as NodeJS.ErrnoException).code !== 'ENOENT') throw metadataError;
          missingMetadata = true;
        }
        if (missingMetadata && !(await this.readStatus(root)).repository) return { head: null, commits: [], truncated: false };
      }
      throw error;
    }).finally(() => {
      if (this.historyRequest?.promise === promise) this.historyRequest = null;
    });
    this.historyRequest = { root, promise };
    return promise;
  }

  async commitDetails(hash: string): Promise<GitCommitDetails> {
    if (!/^[0-9a-f]{40,64}$/u.test(hash)) throw new Error('The commit hash is invalid.');
    const root = this.files.getRoot();
    const key = `${root}\0${hash}`;
    const cached = this.commitDetailsCache.get(key);
    if (cached) return cached;
    await validateSelectedRoot(root);
    const [summaryOutput, numstatOutput, nameStatusOutput, remoteOutput] = await Promise.all([
      execute(root, ['show', '-s', '-z', '--decorate=full', '--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%s%x00%D', hash], 256_000),
      execute(root, ['show', '--format=', '--numstat', '-z', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '-M', hash, '--'], MAX_GIT_OUTPUT),
      execute(root, ['diff-tree', '--root', '--no-commit-id', '--name-status', '-r', '-z', '-M', hash, '--'], MAX_GIT_OUTPUT),
      execute(root, ['remote', 'get-url', 'origin'], 16_384).catch(() => Buffer.alloc(0)),
    ]);
    const summary = parseGitHistory(summaryOutput.toString('utf8'), 1).commits[0];
    if (!summary || summary.hash !== hash) throw new Error('The selected commit no longer exists.');
    const stats = parseNumstat(numstatOutput.toString('utf8'));
    const projected = parseCommitFiles(nameStatusOutput.toString('utf8'), stats);
    const repositoryUrl = githubRepositoryUrl(remoteOutput.toString('utf8'));
    const details: GitCommitDetails = {
      ...summary,
      filesChanged: projected.total,
      additions: [...stats.values()].reduce((total, stat) => total + (stat.additions ?? 0), 0),
      deletions: [...stats.values()].reduce((total, stat) => total + (stat.deletions ?? 0), 0),
      files: projected.files,
      filesTruncated: projected.truncated,
      githubUrl: repositoryUrl ? `${repositoryUrl}/commit/${hash}` : null,
    };
    this.commitDetailsCache.set(key, details);
    while (this.commitDetailsCache.size > 64) this.commitDetailsCache.delete(this.commitDetailsCache.keys().next().value!);
    return details;
  }

  async combinedDiff(): Promise<GitCombinedDiff> {
    const root = this.files.getRoot();
    const status = await this.readStatus(root);
    if (!status.repository) return { patch: '', truncated: false };
    const filterConfig = [...await inheritedLineEndingConfig(root), ...await safeFilterConfig(root)];
    let tracked = '';
    let trackedOverflow = false;
    try {
      tracked = (await execute(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules=all', 'HEAD', '--'], MAX_GIT_OUTPUT, filterConfig)).toString('utf8');
    } catch (error) {
      const code = (error as ExecFailure).code;
      trackedOverflow = outputTooLarge(error);
      if (!trackedOverflow && !(typeof code === 'number' && code !== 0)) throw error;
    }
    const boundedTracked = utf8Prefix(tracked, MAX_COMBINED_DIFF_BYTES);
    let patch = boundedTracked.value;
    let incomplete = status.truncated || trackedOverflow || boundedTracked.truncated;
    let capacityReached = boundedTracked.truncated;
    let patchBytes = Buffer.byteLength(patch, 'utf8');
    const append = (value: string) => {
      if (capacityReached || !value) return;
      const bounded = utf8Prefix(value, MAX_COMBINED_DIFF_BYTES - patchBytes);
      patch += bounded.value;
      patchBytes += Buffer.byteLength(bounded.value, 'utf8');
      if (bounded.truncated) {
        incomplete = true;
        capacityReached = true;
      }
    };
    for (const change of status.changes) {
      if (change.indexStatus !== '?' || change.workTreeStatus !== '?' || capacityReached) continue;
      const safePath = change.path.replace(/[\u0000-\u001f\u007f]/gu, '�');
      try {
        const preview = await this.readRootScopedPreview(root, change.path);
        if (preview.state === 'text') {
          const content = preview.content ?? '';
          const lines = content.split('\n');
          const body = lines.map((line, index) => index === lines.length - 1 && line === '' ? '' : `+${line}`).filter((line) => line !== '').join('\n');
          append(`${patch && !patch.endsWith('\n') ? '\n' : ''}diff --git a/${safePath} b/${safePath}\nnew file mode 100644\n--- /dev/null\n+++ b/${safePath}\n@@ -0,0 +1,${Math.max(0, lines.length - (content.endsWith('\n') ? 1 : 0))} @@\n${body}${body ? '\n' : ''}`);
        } else if (preview.state === 'binary' || preview.state === 'image') {
          append(`${patch && !patch.endsWith('\n') ? '\n' : ''}diff --git a/${safePath} b/${safePath}\nnew file mode 100644\nBinary file added\n`);
        } else {
          incomplete = true;
        }
      } catch {
        incomplete = true;
      }
    }
    return { patch, truncated: incomplete };
  }

  async runOperation(operation: GitOperation): Promise<GitOperationResult> {
    const root = this.files.getRoot();
    return this.ownership ? this.ownership.mutation(root, () => this.runOperationUnlocked(operation)) : this.runOperationUnlocked(operation);
  }

  private async runOperationUnlocked(operation: GitOperation): Promise<GitOperationResult> {
    const root = this.files.getRoot();
    const initial = await this.readStatus(root);
    if (!initial.repository) throw new Error('Git controls require a repository.');
    let args: string[] | undefined;
    let output: { stdout: string; stderr: string } | undefined;
    if (operation === 'fetch') {
      const remotes = (await execute(root, ['remote'], 64_000)).toString('utf8').split(/\r?\n/u).map((remote) => remote.trim()).filter(Boolean);
      if (remotes.length === 0) throw new Error('Cannot fetch because no Git remote is configured. Add a remote, then try again.');
      args = ['fetch', '--all', '--prune', '--no-recurse-submodules'];
    } else {
      const branch = initial.branch;
      if (!branch) throw new Error(`Cannot ${operation} from detached HEAD. Check out a branch first.`);
      const upstream = await currentUpstream(root, branch);
      if (operation === 'pull') {
        if (!upstream) throw new Error('Current branch has no upstream configured. Push the branch first to publish it and set its upstream.');
        args = ['pull', '--ff-only', '--no-rebase', '--no-recurse-submodules', upstream.remote, upstream.branch];
      } else {
        const target = await resolvePushTarget(root, branch, upstream);
        if (!target) throw new Error('Cannot push because no Git remote is configured. Add a remote, then try again.');
        try {
          output = await pushToRemote(root, branch, target.remote, target.branch, !upstream, false, this.temporaryRoot, () => undefined);
        } finally {
          this.files.invalidate(root);
          this.statusRequest = null;
          this.historyRequest = null;
        }
      }
    }
    output ??= await executeNetwork(root, args!, this.temporaryRoot);
    if (this.files.getRoot() !== root) throw new Error('The active project changed before the Git operation completed.');
    this.files.invalidate(root);
    this.statusRequest = null;
    this.historyRequest = null;
    const status = await this.status();
    return { operation, message: boundedGitMessage(operation, output.stdout, output.stderr), status };
  }

  private async reviewChange(root: string, relativePath: string, literal: string) {
    const [endings, filters] = await Promise.all([inheritedLineEndingConfig(root), safeFilterConfig(root)]);
    const read = async (paths: string[]) => {
      const output = await execute(root, ['--no-replace-objects', 'status', '--porcelain=v1', '-z', '--ignore-submodules=all',
        '--untracked-files=no', '--', ...paths], MAX_GIT_OUTPUT, [...endings, ...filters]);
      return parsePorcelainStatus(output.toString('utf8')).changes.find((entry) => entry.path === relativePath);
    };
    const change = await read([literal]);
    // Git reports a staged rename as a new file when only its destination is in the pathspec.
    return change?.indexStatus === 'A' ? await read([]) ?? change : change;
  }

  /** A path can change without HEAD or Git status changing (including while the confirmation is open). */
  private async reviewFile(root: string, relativePath: string, head: string | null) {
    const file = this.rootScopedCandidate(root, relativePath);
    const literal = `:(literal)${relativePath}`;
    const [stat, index, tracked] = await Promise.all([
      fs.lstat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      }),
      execute(root, ['ls-files', '--stage', '-z', '--', literal]),
      this.reviewChange(root, relativePath, literal),
    ]);
    const indexed = index.length > 0;
    const fallback = stat && !indexed ? '?' : ' ';
    const change = tracked ?? { path: relativePath, indexStatus: fallback, workTreeStatus: fallback };
    const reviewId = createHash('sha256')
      .update([root, relativePath, head, stat?.dev, stat?.ino, stat?.mode, stat?.size, stat?.mtimeNs, stat?.ctimeNs].join('\0'))
      .update(index).update(JSON.stringify(change)).digest('hex');
    return { reviewId, indexed, stat, change };
  }

  /** Restore the reviewed path and index. An explicitly confirmed rename includes the old name. */
  async revertPath(relativePath: string, expectedReviewId?: string, renameFrom?: string): Promise<GitStatus> {
    await this.files.confinePath(relativePath);
    const root = this.files.getRoot();
    await validateSelectedRoot(root);
    const literal = `:(literal)${relativePath}`;
    const head = await readGitReviewHead(root);
    const changed = new Error('The file changed since review. Refresh Git status and try again.');
    const paths = [literal];
    if (renameFrom) {
      await this.files.confinePath(renameFrom);
      const original = await this.reviewFile(root, renameFrom, head);
      if (original.stat || original.indexed) throw new Error('The original path is occupied. Move the replacement before reverting the rename.');
      paths.push(`:(literal)${renameFrom}`);
    }
    const [review, committed] = await Promise.all([
      this.reviewFile(root, relativePath, head),
      head && execute(root, ['--no-replace-objects', 'ls-tree', '-z', '--name-only', head, '--', literal], 32_768),
    ]);
    if (expectedReviewId && review.reviewId !== expectedReviewId) throw changed;
    if ((review.change.indexStatus === 'R' ? review.change.oldPath : undefined) !== renameFrom) throw changed;
    if (review.stat && !review.stat.isFile()) throw new Error('Only individual files can be reverted.');
    if (this.files.getRoot() !== root || await readGitReviewHead(root) !== head) throw changed;
    if (head && (review.indexed || committed?.length)) {
      await execute(root, ['restore', `--source=${head}`, '--staged', '--worktree', '--', ...paths]);
    } else if (review.indexed && !head) {
      // A repository without its first commit has no HEAD to restore from.
      await execute(root, ['rm', '-f', '--', literal]);
    } else if (review.stat) {
      await execute(root, ['clean', '-f', '--', literal]);
    } else {
      throw changed;
    }
    if (this.files.getRoot() !== root) throw new Error('The active project changed before the Git revert completed.');
    this.files.invalidate(root);
    this.statusRequest = null;
    this.historyRequest = null;
    this.diffRequests.clear();
    this.statusGeneration += 1;
    return this.status();
  }

  private async unifiedDiff(relativePath: string, root: string): Promise<{ fileHeader: string; hunks: GitHunk[] } | null> {
    const literal = `:(literal)${relativePath}`;
    const diffOutput = execute(root, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', '--unified=3', 'HEAD', '--', literal]);
    const listed = (await execute(root, ['ls-files', '-z', '--', literal])).toString('utf8').replace(/\0/gu, '').trim();
    if (!listed) {
      diffOutput.catch(() => undefined);
      return null;
    }
    const output = (await diffOutput).toString('utf8');
    const lines = output.split('\n');
    if (lines.at(-1) === '') lines.pop();
    const headerLines: string[] = [];
    const hunks: GitHunk[] = [];
    let current: string[] | null = null;
    let header: RegExpExecArray | null = null;
    const flush = () => {
      if (!current || !header) return;
      const text = current.join('\n');
      hunks.push({
        index: hunks.length,
        header: current[0]!,
        oldStart: Number(header[1]),
        oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart: Number(header[3]),
        newLines: header[4] === undefined ? 1 : Number(header[4]),
        text: text.length > GIT_HUNK_TEXT_MAX ? text.slice(0, GIT_HUNK_TEXT_MAX) : text,
        truncated: text.length > GIT_HUNK_TEXT_MAX,
      });
    };
    for (const line of lines) {
      const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line);
      if (match) {
        flush();
        current = [line];
        header = match;
      } else if (current) current.push(line);
      // Reverting a text hunk must leave the file's independent executable-bit edit
      // intact. Keep "new file mode" and "deleted file mode" for file creation/deletion.
      else if (!/^(?:old|new) mode 100(?:644|755)$/u.test(line)) headerLines.push(line);
    }
    flush();
    return { fileHeader: headerLines.join('\n'), hunks };
  }

  async hunks(relativePath: string): Promise<GitHunksResult> {
    await this.files.confinePath(relativePath);
    const root = this.files.getRoot();
    await validateSelectedRoot(root);
    const parsed = await this.unifiedDiff(relativePath, root);
    return { path: relativePath, tracked: parsed !== null, hunks: parsed?.hunks ?? [] };
  }

  private async reviewedPatch(root: string, relativePath: string, expectedReviewId: string, staged: boolean, patch: Buffer) {
    const head = await readGitReviewHead(root);
    const file = await this.reviewFile(root, relativePath, head);
    if (!head || file.reviewId !== expectedReviewId || file.change.oldPath || file.stat && !file.stat.isFile()
      || this.files.getRoot() !== root || !patch.length || patch.length > MAX_UNDO_BYTES) {
      throw new Error('The file changed since review. Refresh Git status and try again.');
    }
    await this.applyReviewPatch(root, patch, staged, true);
    const after = await this.reviewFile(root, relativePath, head);
    const receipt: RevertReceipt = {
      root, path: relativePath, id: randomUUID(), reviewId: after.reviewId, staged, patch, expires: Date.now() + UNDO_TTL_MS,
    };
    clearTimeout(this.forgetRevert);
    this.lastRevert = receipt;
    this.forgetRevert = setTimeout(() => { this.lastRevert = undefined; }, UNDO_TTL_MS);
    this.forgetRevert.unref?.();
    return { path: relativePath, status: await this.refreshAfterRevert(root), undoId: receipt.id };
  }

  private async applyReviewPatch(root: string, patch: Buffer, staged: boolean, reverse: boolean) {
    await execute(root, ['apply', ...(reverse ? ['--reverse'] : []), ...(staged ? ['--index'] : []),
      '--whitespace=nowarn', '-'], MAX_GIT_OUTPUT, [], patch);
  }

  private async refreshAfterRevert(root: string) {
    if (this.files.getRoot() !== root) throw new Error('The active project changed during the revert.');
    this.files.invalidate(root);
    this.statusRequest = null;
    this.historyRequest = null;
    this.diffRequests.clear();
    this.statusGeneration += 1;
    return this.status();
  }

  async undoRevert(relativePath: string, undoId: string): Promise<GitStatus> {
    const receipt = this.lastRevert;
    const root = this.files.getRoot();
    if (!receipt || receipt.id !== undoId || receipt.root !== root || receipt.path !== relativePath || receipt.expires <= Date.now()) {
      throw new Error('This undo has expired.');
    }
    await this.files.confinePath(relativePath);
    await validateSelectedRoot(root);
    const file = await this.reviewFile(root, relativePath, await readGitReviewHead(root));
    if (receipt !== this.lastRevert || this.files.getRoot() !== root || file.reviewId !== receipt.reviewId) {
      throw new Error('The file or index changed. Newer work has been kept.');
    }
    this.lastRevert = undefined;
    clearTimeout(this.forgetRevert);
    await this.applyReviewPatch(root, receipt.patch, receipt.staged, false);
    return this.refreshAfterRevert(root);
  }

  async revertReviewedPath(relativePath: string, expectedReviewId: string) {
    await this.files.confinePath(relativePath);
    const root = this.files.getRoot();
    await validateSelectedRoot(root);
    const head = await readGitReviewHead(root);
    const { change, reviewId, stat } = await this.reviewFile(root, relativePath, head);
    const staged = change.workTreeStatus === ' ' && ['A', 'M', 'D'].includes(change.indexStatus);
    const unstaged = change.indexStatus === ' ' && ['M', 'D'].includes(change.workTreeStatus);
    if (!head || reviewId !== expectedReviewId || !staged && !unstaged || change.oldPath
      || stat && (!stat.isFile() || stat.size > BigInt(MAX_FILE_PREVIEW_BYTES))) {
      throw new Error('The file changed since review. Refresh Git status and try again.');
    }
    // Generate the forward patch on the host. Reversing and reapplying the same
    // patch keeps other paths, including unrelated staged changes, untouched.
    const patch = await execute(root, ['--no-replace-objects', 'diff', '--binary', '--no-color', '--no-ext-diff',
      '--no-textconv', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', head, '--', ':(literal)' + relativePath], MAX_UNDO_BYTES);
    return this.reviewedPatch(root, relativePath, expectedReviewId, staged, patch);
  }

  async revertReviewedHunk(relativePath: string, index: number, header: string, expectedText: string, review?: { reviewId: string; staged: boolean }) {
    await this.files.confinePath(relativePath);
    const root = this.files.getRoot();
    await validateSelectedRoot(root);
    const parsed = await this.unifiedDiff(relativePath, root);
    const hunk = parsed?.hunks[index];
    if (!parsed || !hunk || hunk.header !== header || hunk.text !== expectedText) throw new Error('The working tree changed since this hunk was listed. Refresh the diff and try again.');
    if (hunk.truncated) throw new Error('This hunk is too large to revert on its own. Revert the whole file instead.');
    const file = await this.reviewFile(root, relativePath, await readGitReviewHead(root));
    const staged = file.change.indexStatus !== ' ' && file.change.workTreeStatus === ' ';
    if (review && (file.reviewId !== review.reviewId || staged !== review.staged)) throw new Error('The file changed since review. Refresh Git status and try again.');
    return this.reviewedPatch(root, relativePath, file.reviewId, staged, Buffer.from(parsed.fileHeader + '\n' + hunk.text + '\n'));
  }

  async revertHunk(relativePath: string, index: number, header: string, expectedText: string, review?: { reviewId: string; staged: boolean }): Promise<GitStatus> {
    return (await this.revertReviewedHunk(relativePath, index, header, expectedText, review)).status;
  }

  async diff(relativePath: string): Promise<GitDiff> {
    await this.files.confinePath(relativePath);
    const root = this.files.getRoot();
    await validateSelectedRoot(root);
    const head = await readGitReviewHead(root);
    const generation = this.statusGeneration;
    const key = `${root}\0${generation}\0${head ?? ''}\0${relativePath}`;
    const pending = this.diffRequests.get(key);
    if (pending) return pending;
    const request = this.reviewFile(root, relativePath, head).then(async ({ reviewId, change }) => {
      const diff = await this.readDiff(relativePath, root, head, change.oldPath);
      if (await readGitReviewHead(root) !== head) throw new Error('HEAD changed while reading the diff. Refresh Git status.');
      const value = { ...diff, head, reviewId, reviewChange: change };
      if (this.files.getRoot() !== root) throw new Error('The active project changed before the Git diff completed.');
      // Background status refreshes invalidate the cache, even when no path
      // changed. Recheck the file and index identity across an overlapping
      // refresh instead of rejecting a valid preview of the same version.
      if (this.statusGeneration !== generation) {
        const latest = await this.reviewFile(root, relativePath, head);
        if (latest.reviewId !== reviewId || await readGitReviewHead(root) !== head) {
          throw new Error('The file or HEAD changed while reading the diff. Refresh Git status.');
        }
        if (this.files.getRoot() !== root) throw new Error('The active project changed before the Git diff completed.');
      }
      return value;
    }).finally(() => {
      if (this.diffRequests.get(key) === request) this.diffRequests.delete(key);
    });
    this.diffRequests.set(key, request);
    return request;
  }

  private async readDiff(relativePath: string, root: string, head: string | null, oldPath?: string): Promise<GitDiff> {
    const language = languageForPath(relativePath);
    const openable = isSafeExternalPath(relativePath);
    let modified: Buffer | null = null;
    try {
      const preview = await this.readRootScopedPreview(root, relativePath);
      if (preview.state === 'unavailable') {
        return preview.unavailableReason === 'symlink'
          ? { path: relativePath, state: 'unavailable', language, openable: false, message: 'Symbolic-link changes are not dereferenced for safety.' }
          : { path: relativePath, state: 'unavailable', language, openable: false, message: 'Submodule and directory changes do not have a text-file preview.' };
      }
      if (preview.state === 'large') {
        return { path: relativePath, state: 'large', language, openable, message: 'The working file is larger than the 1 MiB diff preview limit.' };
      }
      modified = preview.data ?? Buffer.from(preview.content ?? '', 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const normalizedCode = (error as { normalized?: { code?: string; message?: string } }).normalized?.code;
      const normalizedMessage = (error as { normalized?: { message?: string } }).normalized?.message;
      if (code !== 'ENOENT' && !(normalizedCode === 'INVALID_REQUEST' && normalizedMessage?.includes('no longer exists'))) throw error;
    }

    let original: Buffer | null = null;
    const headPath = oldPath ?? relativePath;
    if (oldPath) this.rootScopedCandidate(root, oldPath);
    try {
      if (head) original = await execute(root, ['--no-replace-objects', 'show', '--no-ext-diff', '--no-textconv', `${head}:${headPath.split(path.sep).join('/')}`], MAX_FILE_PREVIEW_BYTES + 1);
      if (original && original.length > MAX_FILE_PREVIEW_BYTES) {
        return { path: relativePath, state: 'large', language, openable, message: 'The committed file is larger than the 1 MiB diff preview limit.' };
      }
    } catch (error) {
      if (outputTooLarge(error)) {
        return { path: relativePath, state: 'large', language, openable, message: 'The committed file is larger than the 1 MiB diff preview limit.' };
      }
      const code = (error as ExecFailure).code;
      if (typeof code !== 'number' || code === 0) throw error;
      if (!head) throw error;
      const tree = await execute(root, ['--no-replace-objects', 'ls-tree', '-z', head, '--', `:(literal)${headPath}`], 32_768);
      if (tree.length) return { path: relativePath, state: 'unavailable', language, openable, message: 'The committed file could not be read.' };
    }

    const originalValue = original ?? Buffer.alloc(0);
    const modifiedValue = modified ?? Buffer.alloc(0);
    const imageValue = modifiedValue.length > 0 ? modifiedValue : originalValue;
    const imageMimeType = previewImageMimeType(imageValue.subarray(0, 8_192));
    if (imageMimeType) {
      return {
        path: relativePath,
        state: 'image',
        imageData: imageValue.toString('base64'),
        mimeType: imageMimeType,
        language,
        openable: false,
        message: modifiedValue.length > 0 ? 'Working-tree image preview' : 'Deleted image from HEAD',
      };
    }
    if (isBinaryBuffer(originalValue.subarray(0, 8_192)) || isBinaryBuffer(modifiedValue.subarray(0, 8_192))) {
      return { path: relativePath, state: 'binary', language, openable, message: 'Binary files cannot be displayed as text.' };
    }
    return {
      path: relativePath,
      state: 'text',
      original: originalValue.toString('utf8'),
      modified: modifiedValue.toString('utf8'),
      language,
      openable,
    };
  }
}
