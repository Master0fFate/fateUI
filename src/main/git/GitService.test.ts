// @vitest-environment node
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FilesystemService } from '../files/FilesystemService';
import { createPullRequestTools } from '../pi/git/PullRequestTools';
import { GitService, githubRepositoryUrl, homeSwitchFailure, parseCredentialConfig, parseGitDecorations, parseGitHistory, parseGitWorktrees, parseNumstat, parsePorcelainStatus, pushBranchToOrigin, pushBranchToVerifiedUrl, readHomeCheckout, switchHomeBranch } from './GitService';

const run = promisify(execFile);
const temporary: string[] = [];
const servers: Server[] = [];

function headerValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value.join(', ') : value ?? '';
}

async function smartHttpServer(repositoriesRoot: string): Promise<number> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
      const child = spawn('git', ['http-backend'], {
        env: {
          ...process.env,
          GIT_PROJECT_ROOT: repositoriesRoot,
          GIT_HTTP_EXPORT_ALL: '1',
          PATH_INFO: requestUrl.pathname,
          QUERY_STRING: requestUrl.search.slice(1),
          REQUEST_METHOD: request.method ?? 'GET',
          CONTENT_TYPE: headerValue(request.headers['content-type']),
          CONTENT_LENGTH: headerValue(request.headers['content-length']) || String(chunks.reduce((total, chunk) => total + chunk.length, 0)),
          HTTP_GIT_PROTOCOL: headerValue(request.headers['git-protocol']),
          REMOTE_ADDR: '127.0.0.1',
        },
        stdio: 'pipe',
        windowsHide: true,
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
      child.once('error', (error) => {
        response.statusCode = 500;
        response.end(error.message);
      });
      // git http-backend can answer a discovery GET and close stdin before
      // an empty write. Send no bytes for GET, and wait for both pipes to
      // drain before parsing the response. A failed POST still fails the test.
      let inputFailure: Error | undefined;
      child.stdin.once('error', (error: NodeJS.ErrnoException) => {
        if (chunks.length || error.code !== 'EPIPE') inputFailure = error;
      });
      child.once('close', (code) => {
        if (response.writableEnded) return;
        if (code !== 0 || inputFailure) {
          response.statusCode = 500;
          response.end(inputFailure?.message ?? Buffer.concat(stderr));
          return;
        }
        const output = Buffer.concat(stdout);
        const separator = output.indexOf('\r\n\r\n');
        if (separator < 0) {
          response.statusCode = 500;
          response.end('Malformed git http-backend response.');
          return;
        }
        for (const header of output.subarray(0, separator).toString('utf8').split('\r\n')) {
          const colon = header.indexOf(':');
          if (colon < 1) continue;
          const name = header.slice(0, colon);
          const value = header.slice(colon + 1).trim();
          if (name.toLowerCase() === 'status') response.statusCode = Number.parseInt(value, 10);
          else response.setHeader(name, value);
        }
        response.end(output.subarray(separator + 4));
      });
      if (chunks.length) child.stdin.end(Buffer.concat(chunks));
      else child.stdin.end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not start the loopback smart-HTTP server.');
  return address.port;
}

async function repository(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-desktop-git-'));
  temporary.push(root);
  await run('git', ['init'], { cwd: root });
  await run('git', ['config', 'user.email', 'pi-desktop@example.test'], { cwd: root });
  await run('git', ['config', 'user.name', 'Pi Desktop Test'], { cwd: root });
  return root;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(async (server) => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }));
  await Promise.all(temporary.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })));
}, 60_000);

// These integration tests launch real Git processes. Loaded cross-platform CI
// runners can take more than Vitest's 5-second unit-test default to spawn them.
describe('GitService', { timeout: 30_000 }, () => {
  it('parses NUL-delimited Unicode, spaced, and renamed paths without shell tokenization', () => {
    const status = parsePorcelainStatus('## main...origin/main [ahead 2, behind 1]\0 M hello world ü.txt\0R  新 name.ts\0旧 name.ts\0');
    expect(status).toMatchObject({ branch: 'main', upstream: 'origin/main', ahead: 2, behind: 1 });
    expect(status.changes).toEqual([
      { path: 'hello world ü.txt', indexStatus: ' ', workTreeStatus: 'M' },
      { path: '新 name.ts', oldPath: '旧 name.ts', indexStatus: 'R', workTreeStatus: ' ' },
    ]);
    expect(parseNumstat('3\t2\thello world ü.txt\0-\t-\timage file.png\0').get('image file.png')).toEqual({ additions: null, deletions: null, binary: true });
  });

  it('parses bounded history, decorations, worktrees, and GitHub remote forms', () => {
    const hash = 'a'.repeat(40);
    const parent = 'b'.repeat(40);
    const history = parseGitHistory([hash, parent, 'Ada', 'ada@example.test', '2026-07-23T06:02:08+02:00', 'Ship graph', 'HEAD -> refs/heads/main, refs/remotes/origin/main', ''].join('\0'));
    expect(history.commits[0]).toMatchObject({ hash, parents: [parent], authorName: 'Ada', subject: 'Ship graph' });
    expect(history.commits[0]?.refs).toEqual([
      { name: 'main', kind: 'head' },
      { name: 'origin/main', kind: 'remote' },
    ]);
    expect(parseGitDecorations('tag: refs/tags/v1, refs/heads/release')).toEqual([
      { name: 'v1', kind: 'tag' },
      { name: 'release', kind: 'local' },
    ]);
    expect(parseGitWorktrees(`worktree C:/repo\0HEAD ${hash}\0branch refs/heads/main\0\0worktree C:/repo-two\0HEAD ${parent}\0detached\0\0`, 'C:/repo')).toEqual([
      { path: path.normalize('C:/repo'), branch: 'main', head: hash, detached: false, bare: false, current: true },
      { path: path.normalize('C:/repo-two'), branch: null, head: parent, detached: true, bare: false, current: false },
    ]);
    expect(githubRepositoryUrl('git@github.com:owner/repo.git')).toBe('https://github.com/owner/repo');
    expect(githubRepositoryUrl('https://gitlab.com/owner/repo.git')).toBeNull();
  });

  it('replays trusted generic and URL-specific credential configuration', () => {
    const config = [
      'credential.helper\nmanager',
      'credential.https://github.com.helper\n',
      "credential.https://github.com.helper\n!'C:\\Program Files\\GitHub CLI\\gh.exe' auth git-credential",
      'credential.https://dev.azure.com.usehttppath\ntrue',
      'credential.password\nsecret',
      'core.askpass\nuntrusted',
      '',
    ].join('\0');
    expect(parseCredentialConfig(config)).toEqual([
      '-c', 'credential.helper=manager',
      '-c', 'credential.https://github.com.helper=',
      '-c', "credential.https://github.com.helper=!'C:\\Program Files\\GitHub CLI\\gh.exe' auth git-credential",
      '-c', 'credential.https://dev.azure.com.usehttppath=true',
    ]);
  });

  it.each([false, true])('undoes a one-click single path revert with no effect on other paths, staged=%s', async (staged) => {
    const root = await repository();
    const file = path.join(root, '[a].txt');
    const original = 'Monday\nTuesday\n';
    const edited = 'Monday\nFriday\n';
    await run('git', ['config', 'core.autocrlf', 'false'], { cwd: root });
    await fs.writeFile(file, original);
    await fs.writeFile(path.join(root, 'a.txt'), original);
    await run('git', ['add', '.'], { cwd: root });
    await run('git', ['commit', '-m', 'Hours'], { cwd: root });
    await fs.writeFile(file, edited);
    await fs.writeFile(path.join(root, 'a.txt'), 'Another draft\n');
    await run('git', ['add', '--', ...(staged ? ['.'] : ['a.txt'])], { cwd: root });
    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);
    const before = (await run('git', ['status', '--porcelain=v1'], { cwd: root })).stdout;
    const saved = await git.diff('[a].txt');
    const reverted = await git.revertReviewedPath('[a].txt', saved.reviewId!);
    expect(await fs.readFile(file, 'utf8')).toBe(original);
    await expect(git.undoRevert('a.txt', reverted.undoId)).rejects.toThrow(/expired/u);
    await git.undoRevert('[a].txt', reverted.undoId);
    expect(await fs.readFile(file, 'utf8')).toBe(edited);
    expect((await run('git', ['status', '--porcelain=v1'], { cwd: root })).stdout).toBe(before);
    expect((await run('git', ['show', ':[a].txt'], { cwd: root })).stdout).toBe(staged ? edited : original);
    expect((await run('git', ['show', ':a.txt'], { cwd: root })).stdout).toBe('Another draft\n');
    await expect(git.undoRevert('[a].txt', reverted.undoId)).rejects.toThrow(/expired/u);
  });

  it('rejects stale Undo and never overwrites work done after reverting', async () => {
    const root = await repository();
    const file = path.join(root, 'hours');
    await fs.writeFile(file, 'Monday\n');
    await run('git', ['add', '.'], { cwd: root });
    await run('git', ['commit', '-m', 'Hours'], { cwd: root });
    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);
    await fs.writeFile(file, 'Friday\n');
    const preview = await git.diff('hours');
    await fs.writeFile(file, 'Sunday\n');
    await expect(git.revertReviewedPath('hours', preview.reviewId!)).rejects.toThrow(/changed/u);
    const latest = await git.diff('hours');
    const hunk = (await git.hunks('hours')).hunks[0]!;
    const result = await git.revertReviewedHunk('hours', 0, hunk.header, hunk.text, { staged: false, reviewId: latest.reviewId! });
    await fs.writeFile(file, 'A later edit\n');
    await expect(git.undoRevert('hours', result.undoId)).rejects.toThrow(/changed/u);
    expect(await fs.readFile(file, 'utf8')).toBe('A later edit\n');
  });

  it('rejects a stale hunk when a later edit has the same header and only reverts reviewed content', async () => {
    const root = await repository();
    const file = path.join(root, 'hours.txt');
    const original = 'Monday\nTuesday\nWednesday\n';
    await fs.writeFile(file, original);
    await run('git', ['add', '--', 'hours.txt'], { cwd: root });
    await run('git', ['commit', '-m', 'Weekdays'], { cwd: root });
    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);
    await fs.writeFile(file, original.replace('Tuesday', 'Friday'));
    const first = (await git.hunks('hours.txt')).hunks[0]!;
    const updated = original.replace('Tuesday', 'Saturday');
    await fs.writeFile(file, updated);
    const second = (await git.hunks('hours.txt')).hunks[0]!;
    expect(first.header).toBe(second.header);
    expect(first.text).not.toEqual(second.text);
    await expect(git.revertHunk('hours.txt', 0, first.header, first.text)).rejects.toThrow(/working tree changed/iu);
    expect(await fs.readFile(file, 'utf8')).toBe(updated);
    await git.revertHunk('hours.txt', 0, second.header, second.text);
    expect(await fs.readFile(file, 'utf8')).toBe(original);
  });

  it.skipIf(process.platform === 'win32').each([false, true])('rejects only the text hunk and preserves the executable bit (staged %s)', async (staged) => {
    const root = await repository();
    const file = path.join(root, 'report.txt');
    await run('git', ['config', 'core.filemode', 'true'], { cwd: root });
    await fs.writeFile(file, 'Tuesday\n', { mode: 0o644 });
    await run('git', ['add', '--', 'report.txt'], { cwd: root });
    await run('git', ['commit', '-m', 'Initial report'], { cwd: root });
    await fs.writeFile(file, 'Friday\n');
    await fs.chmod(file, 0o755);
    if (staged) await run('git', ['add', '--', 'report.txt'], { cwd: root });
    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);
    const preview = await git.diff('report.txt');
    const hunk = (await git.hunks('report.txt')).hunks[0]!;
    const undo = await git.revertReviewedHunk('report.txt', 0, hunk.header, hunk.text, { reviewId: preview.reviewId!, staged });
    expect(await fs.readFile(file, 'utf8')).toBe('Tuesday\n');
    expect((await run('git', ['show', ':report.txt'], { cwd: root })).stdout).toBe('Tuesday\n');
    expect.soft((await fs.stat(file)).mode & 0o100).toBe(0o100);
    expect((await run('git', ['ls-files', '--stage', '--', 'report.txt'], { cwd: root })).stdout)
      .toMatch(staged ? /^100755 /u : /^100644 /u);
    await git.undoRevert('report.txt', undo.undoId);
    expect(await fs.readFile(file, 'utf8')).toBe('Friday\n');
    expect((await run('git', ['show', ':report.txt'], { cwd: root })).stdout).toBe(staged ? 'Friday\n' : 'Tuesday\n');
    expect((await fs.stat(file)).mode & 0o100).toBe(0o100);
  });

  it('rejects a repository subdirectory before Git can treat it as the work tree', async () => {
    const root = await repository();
    const nested = path.join(root, 'nested');
    await fs.mkdir(nested);
    await fs.writeFile(path.join(root, 'tracked.txt'), 'repository root\n');
    await fs.writeFile(path.join(nested, 'nested.txt'), 'nested project\n');
    await run('git', ['add', '.'], { cwd: root });
    await run('git', ['commit', '-m', 'initial'], { cwd: root });

    const files = new FilesystemService();
    await files.setRoot(nested);
    const error = await new GitService(files).status().catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain('Open the repository root instead:');
    expect((error as Error).message).toContain(await fs.realpath(root));
    await expect(run('git', ['status', '--porcelain'], { cwd: root })).resolves.toMatchObject({ stdout: '' });
  });

  it('accepts Git boolean aliases for inherited line-ending configuration', async () => {
    const root = await repository();
    await run('git', ['config', 'core.autocrlf', 'yes'], { cwd: root });
    const files = new FilesystemService();
    await files.setRoot(root);
    await expect(new GitService(files).status()).resolves.toMatchObject({ repository: true });
  });

  it('disables repository-configured fsmonitor programs during automatic inspection', async () => {
    const root = await repository();
    const marker = path.join(root, 'fsmonitor-ran');
    const hook = path.join(root, 'fsmonitor-hook');
    await fs.writeFile(hook, '#!/bin/sh\nprintf hit > fsmonitor-ran\nprintf "\\n"\n');
    await fs.chmod(hook, 0o755);
    await run('git', ['config', 'core.fsmonitor', './fsmonitor-hook'], { cwd: root });

    // Prove the repository configuration is executable under an ordinary Git call.
    await run('git', ['status', '--porcelain'], { cwd: root }).catch(() => undefined);
    expect(await fs.readFile(marker, 'utf8')).toBe('hit');
    await fs.rm(marker);

    const filterMarker = path.join(root, 'filter-ran');
    const filteredPath = 'tracked # file.txt';
    await fs.writeFile(path.join(root, '.gitattributes'), `"${filteredPath}" benign="x filter=evil tail="\n`);
    await fs.writeFile(path.join(root, filteredPath), 'before\n');
    await run('git', ['config', 'extensions.worktreeConfig', 'true'], { cwd: root });
    await run('git', ['config', '--worktree', 'filter.evil.clean', 'printf hit > filter-ran && cat'], { cwd: root });
    await run('git', ['add', '.gitattributes', filteredPath], { cwd: root });
    await run('git', ['commit', '-m', 'filters'], { cwd: root });
    await fs.rm(filterMarker, { force: true });
    await fs.writeFile(path.join(root, filteredPath), 'after changed and deliberately longer\n');
    await run('git', ['add', '--renormalize', filteredPath], { cwd: root });
    expect(await fs.readFile(filterMarker, 'utf8')).toBe('hit');
    await run('git', ['reset', 'HEAD', '--', filteredPath], { cwd: root });
    await fs.rm(filterMarker);
    await fs.rm(marker, { force: true });
    // The index still carries filter=evil after the worktree attributes file is
    // removed. Automatic inspection must sanitize that indexed driver too.
    await fs.rm(path.join(root, '.gitattributes'));
    const files = new FilesystemService();
    await files.setRoot(root);
    await new GitService(files).status();
    await expect(fs.stat(marker)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(filterMarker)).rejects.toMatchObject({ code: 'ENOENT' });

    const outsideWorktree = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-desktop-git-worktree-'));
    temporary.push(outsideWorktree);
    await run('git', ['config', 'core.worktree', outsideWorktree], { cwd: root });
    await expect(new GitService(files).status()).rejects.toThrow('Open the repository root instead:');
  }, 20_000);

  it('does not enter dirty submodules during automatic status inspection', async () => {
    const root = await repository();
    const source = await repository();
    await fs.writeFile(path.join(source, 'tracked.txt'), 'before\n');
    await run('git', ['add', 'tracked.txt'], { cwd: source });
    await run('git', ['commit', '-m', 'submodule source'], { cwd: source });
    await run('git', ['-c', 'protocol.file.allow=always', 'submodule', 'add', '--', source, 'module'], { cwd: root });
    await run('git', ['commit', '-m', 'add submodule'], { cwd: root });

    const moduleRoot = path.join(root, 'module');
    const marker = path.join(moduleRoot, 'submodule-filter-ran');
    const infoAttributesRaw = String((await run('git', ['rev-parse', '--git-path', 'info/attributes'], { cwd: moduleRoot })).stdout).trim();
    const infoAttributes = path.isAbsolute(infoAttributesRaw) ? infoAttributesRaw : path.join(moduleRoot, infoAttributesRaw);
    await fs.mkdir(path.dirname(infoAttributes), { recursive: true });
    await fs.writeFile(infoAttributes, '*.txt filter=evil\n');
    await run('git', ['config', 'filter.evil.clean', 'printf hit > submodule-filter-ran && cat'], { cwd: moduleRoot });
    await fs.writeFile(path.join(moduleRoot, 'tracked.txt'), 'dirty and longer\n');

    const files = new FilesystemService();
    await files.setRoot(root);
    await new GitService(files).status();
    await expect(fs.stat(marker)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('returns bounded raster previews for changed images', async () => {
    const root = await repository();
    const ihdr = Buffer.alloc(25);
    ihdr.writeUInt32BE(13, 0);
    ihdr.write('IHDR', 4, 'ascii');
    ihdr.writeUInt32BE(1, 8);
    ihdr.writeUInt32BE(1, 12);
    const original = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), ihdr, Buffer.from('original')]);
    const modified = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), ihdr, Buffer.from('modified')]);
    await fs.writeFile(path.join(root, 'icon.png'), original);
    await run('git', ['add', '--', 'icon.png'], { cwd: root });
    await run('git', ['commit', '-m', 'image'], { cwd: root });
    await fs.writeFile(path.join(root, 'icon.png'), modified);
    await fs.writeFile(path.join(root, 'new-icon.png'), modified);

    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);
    const status = await git.status();
    expect(status.changes.find((change) => change.path === 'icon.png')).toMatchObject({ binary: true, additions: null, deletions: null });
    expect(status.changes.find((change) => change.path === 'new-icon.png')).toMatchObject({ binary: true, additions: null, deletions: null });
    expect(await git.diff('icon.png')).toMatchObject({
      state: 'image',
      mimeType: 'image/png',
      imageData: modified.toString('base64'),
    });
  });

  it('returns bounded worktrees, history, lazy commit details, and a combined working diff', async () => {
    const root = await repository();
    const tracked = 'src file.ts';
    await fs.writeFile(path.join(root, tracked), 'const value = 1;\n');
    await run('git', ['add', '--', tracked], { cwd: root });
    await run('git', ['commit', '-m', 'initial commit'], { cwd: root });
    await run('git', ['remote', 'add', 'origin', 'git@github.com:owner/repo.git'], { cwd: root });
    const secondWorktree = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-desktop-worktree-'));
    temporary.push(secondWorktree);
    await fs.rm(secondWorktree, { recursive: true, force: true });
    await run('git', ['worktree', 'add', '-b', 'second', secondWorktree], { cwd: root });
    await fs.writeFile(path.join(root, tracked), 'const value = 2;\n');
    await fs.writeFile(path.join(root, 'new file.ts'), 'export const added = true;\n');

    const files = new FilesystemService();
    await files.setRoot(root);
    const managedWorktrees = await fs.mkdtemp(path.join(os.tmpdir(), 'fate-ui-managed-worktrees-'));
    temporary.push(managedWorktrees);
    const git = new GitService(files, managedWorktrees);
    await expect(git.status()).resolves.toMatchObject({ pushTarget: expect.stringMatching(/^origin\//u) });
    const repositoryKey = `${path.basename(root)}-${createHash('sha256').update(await fs.realpath(root)).digest('hex').slice(0, 10)}`;
    const staleDestination = path.join(managedWorktrees, repositoryKey, 'fate-repair-push-and-pull-workflow');
    await fs.mkdir(staleDestination, { recursive: true });
    await fs.writeFile(path.join(staleDestination, 'keep.txt'), 'keep');
    const isolated = await git.createWorktree('Repair push and pull workflow');
    expect(isolated).toMatchObject({ branch: 'fate/repair-push-and-pull-workflow', detached: false, current: false });
    expect(isolated.path.startsWith(await fs.realpath(managedWorktrees))).toBe(true);
    expect(isolated.path).not.toBe(await fs.realpath(staleDestination));
    await expect(fs.readFile(path.join(staleDestination, 'keep.txt'), 'utf8')).resolves.toBe('keep');
    const worktrees = await git.worktrees();
    expect(worktrees).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: await fs.realpath(root), branch: expect.any(String), current: true }),
      expect.objectContaining({ path: await fs.realpath(secondWorktree), branch: 'second', current: false }),
      expect.objectContaining({ path: isolated.path, branch: 'fate/repair-push-and-pull-workflow', current: false }),
    ]));
    await expect(git.resolveWorktree(secondWorktree)).resolves.toBe(await fs.realpath(secondWorktree));
    await expect(git.resolveWorktree(path.dirname(root))).rejects.toThrow('registered worktree');

    const history = await git.history();
    expect(history.head).toBe(history.commits[0]?.hash);
    expect(history.commits[0]).toMatchObject({ subject: 'initial commit', authorName: 'Pi Desktop Test' });
    const details = await git.commitDetails(history.head!);
    expect(details).toMatchObject({ filesChanged: 1, additions: 1, deletions: 0, githubUrl: `https://github.com/owner/repo/commit/${history.head}` });
    expect(details.files[0]).toMatchObject({ path: tracked, status: 'A' });

    const combined = await git.combinedDiff();
    expect(combined.patch).toContain(`diff --git a/${tracked} b/${tracked}`);
    expect(combined.patch).toContain('diff --git a/new file.ts b/new file.ts');
    expect(combined.patch).toContain('+export const added = true;');
  });

  it('suppresses checkout hooks, filters, and unsafe protocols for managed worktrees', async () => {
    const root = await repository();
    await fs.writeFile(path.join(root, '.gitattributes'), '*.txt filter=evil\n');
    await fs.writeFile(path.join(root, 'tracked.txt'), 'value\n');
    await run('git', ['add', '.gitattributes', 'tracked.txt'], { cwd: root });
    await run('git', ['commit', '-m', 'initial'], { cwd: root });
    await run('git', ['config', 'filter.evil.smudge', 'printf hit > filter-ran && cat'], { cwd: root });
    await run('git', ['config', 'filter.evil.required', 'true'], { cwd: root });
    await run('git', ['config', 'protocol.file.allow', 'always'], { cwd: root });
    const hook = path.join(root, '.git', 'hooks', 'post-checkout');
    await fs.writeFile(hook, '#!/bin/sh\nprintf hit > post-checkout-ran\n');
    await fs.chmod(hook, 0o755);

    const managedRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fate-ui-managed-worktrees-'));
    temporary.push(managedRoot);
    const files = new FilesystemService();
    await files.setRoot(root);
    const isolated = await new GitService(files, managedRoot).createWorktree('safe checkout');
    const checkedOut = await fs.readFile(path.join(isolated.path, 'tracked.txt'), 'utf8');
    expect(checkedOut.replace(/\r\n/gu, '\n')).toBe('value\n');
    await expect(fs.stat(path.join(isolated.path, 'filter-ran'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(path.join(isolated.path, 'post-checkout-ran'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('confines worktrees when the old predictable repository location is a symlink', async () => {
    const root = await repository();
    await fs.writeFile(path.join(root, 'tracked.txt'), 'value\n');
    await run('git', ['add', 'tracked.txt'], { cwd: root });
    await run('git', ['commit', '-m', 'initial'], { cwd: root });
    const managedRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fate-ui-managed-worktrees-'));
    temporary.push(managedRoot);
    const externalTarget = await fs.mkdtemp(path.join(os.tmpdir(), 'fate-ui-external-worktrees-'));
    temporary.push(externalTarget);
    const repositoryKey = `${path.basename(root)}-${createHash('sha256').update(await fs.realpath(root)).digest('hex').slice(0, 10)}`;
    const predictableLocation = path.join(managedRoot, repositoryKey);
    await fs.symlink(externalTarget, predictableLocation, process.platform === 'win32' ? 'junction' : 'dir');
    await fs.writeFile(path.join(externalTarget, 'keep.txt'), 'untouched');

    const files = new FilesystemService();
    await files.setRoot(root);
    const isolated = await new GitService(files, managedRoot).createWorktree('symlink confinement');
    const canonicalManagedRoot = await fs.realpath(managedRoot);
    const relative = path.relative(canonicalManagedRoot, isolated.path);
    expect(relative).not.toBe('');
    expect(relative).not.toContain(path.sep);
    expect(await fs.realpath(isolated.path)).toBe(isolated.path);
    await expect(fs.readFile(path.join(externalTarget, 'keep.txt'), 'utf8')).resolves.toBe('untouched');
    expect((await fs.lstat(predictableLocation)).isSymbolicLink()).toBe(true);
  });

  it('aggregates primary and owned rollback failures during worktree creation', async () => {
    const root = await repository();
    await fs.writeFile(path.join(root, 'tracked.txt'), 'value\n');
    await run('git', ['add', 'tracked.txt'], { cwd: root });
    await run('git', ['commit', '-m', 'initial'], { cwd: root });
    const managedRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fate-ui-managed-worktrees-'));
    temporary.push(managedRoot);
    const canonicalManagedRoot = await fs.realpath(managedRoot);
    const files = new FilesystemService();
    await files.setRoot(root);
    const realpath = vi.spyOn(fs, 'realpath')
      .mockResolvedValueOnce(canonicalManagedRoot)
      .mockImplementationOnce(async (candidate) => {
        await fs.writeFile(path.join(String(candidate), 'block'), 'occupied');
        return String(candidate);
      });
    const git = new GitService(files, managedRoot);

    const failure = await git.createWorktree('aggregate rollback').catch((error: unknown) => error);
    realpath.mockRestore();
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toHaveLength(2);
    await expect(run('git', ['show-ref', '--verify', 'refs/heads/fate/aggregate-rollback'], { cwd: root })).rejects.toThrow();
  });

  it('does not swallow managed worktree branch deletion failures', async () => {
    const root = await repository();
    await fs.writeFile(path.join(root, 'tracked.txt'), 'value\n');
    await run('git', ['add', 'tracked.txt'], { cwd: root });
    await run('git', ['commit', '-m', 'initial'], { cwd: root });
    const managedRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fate-ui-managed-worktrees-'));
    temporary.push(managedRoot);
    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files, managedRoot);
    const isolated = await git.createWorktree('delete failure');

    await expect(git.discardCreatedWorktree({ ...isolated, branch: 'invalid..branch' })).rejects.toThrow();
    await expect(run('git', ['show-ref', '--verify', `refs/heads/${isolated.branch}`], { cwd: root })).resolves.toBeDefined();
  });

  it('rejects branch sync with actionable detached, missing-remote, and missing-upstream errors', async () => {
    const root = await repository();
    await fs.writeFile(path.join(root, 'tracked.txt'), 'value\n');
    await run('git', ['add', 'tracked.txt'], { cwd: root });
    await run('git', ['commit', '-m', 'initial'], { cwd: root });
    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);

    await expect(git.runOperation('push')).rejects.toThrow('no Git remote is configured');
    await run('git', ['remote', 'add', 'origin', root], { cwd: root });
    await expect(git.runOperation('pull')).rejects.toThrow('no upstream configured');
    await run('git', ['checkout', '--detach'], { cwd: root });
    await expect(git.runOperation('push')).rejects.toThrow('detached HEAD');
  });

  it('uses pushRemote then remote.pushDefault for status and actual loopback pushes, and pulls ff-only', async () => {
    const root = await repository();
    await fs.writeFile(path.join(root, 'tracked.txt'), 'one\n');
    await run('git', ['add', 'tracked.txt'], { cwd: root });
    await run('git', ['commit', '-m', 'initial'], { cwd: root });
    const branch = String((await run('git', ['branch', '--show-current'], { cwd: root })).stdout).trim();
    const remotesRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-desktop-git-remotes-'));
    temporary.push(remotesRoot);
    for (const name of ['origin.git', 'default.git', 'preferred.git']) {
      await run('git', ['init', '--bare', name], { cwd: remotesRoot });
    }
    for (const name of ['origin.git', 'default.git', 'preferred.git']) {
      await run('git', ['config', 'http.receivepack', 'true'], { cwd: path.join(remotesRoot, name) });
    }
    const port = await smartHttpServer(remotesRoot);
    const remoteUrl = (name: string) => `http://127.0.0.1:${port}/${name}.git`;
    await run('git', ['remote', 'add', 'origin', remoteUrl('origin')], { cwd: root });
    await run('git', ['remote', 'add', 'publish', remoteUrl('default')], { cwd: root });
    await run('git', ['remote', 'add', 'preferred', remoteUrl('preferred')], { cwd: root });
    await run('git', ['config', `branch.${branch}.remote`, 'origin'], { cwd: root });
    await run('git', ['config', `branch.${branch}.merge`, 'refs/heads/release'], { cwd: root });
    await run('git', ['config', 'remote.pushDefault', 'publish'], { cwd: root });
    await run('git', ['config', `branch.${branch}.pushRemote`, 'preferred'], { cwd: root });
    await run('git', ['config', 'remote.preferred.vcs', 'benign-helper'], { cwd: root });
    const marker = path.join(root, 'pre-push-ran');
    const hook = path.join(root, '.git', 'hooks', 'pre-push');
    await fs.writeFile(hook, '#!/bin/sh\nprintf hit > pre-push-ran\n');
    await fs.chmod(hook, 0o755);

    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);
    await expect(git.status()).resolves.toMatchObject({ pushTarget: 'preferred/release' });
    await expect(git.runOperation('push')).resolves.toMatchObject({ operation: 'push', status: { pushTarget: 'preferred/release' } });
    await expect(run('git', ['rev-parse', '--verify', 'refs/heads/release'], { cwd: path.join(remotesRoot, 'preferred.git') })).resolves.toBeDefined();
    await expect(run('git', ['rev-parse', '--verify', 'refs/heads/release'], { cwd: path.join(remotesRoot, 'default.git') })).rejects.toThrow();
    await expect(fs.stat(marker)).rejects.toMatchObject({ code: 'ENOENT' });

    await fs.writeFile(path.join(root, 'tracked.txt'), 'two\n');
    await run('git', ['add', 'tracked.txt'], { cwd: root });
    await run('git', ['commit', '-m', 'second'], { cwd: root });
    await run('git', ['config', '--unset', `branch.${branch}.pushRemote`], { cwd: root });
    await expect(git.status()).resolves.toMatchObject({ pushTarget: 'publish/release' });
    await expect(git.runOperation('push')).resolves.toMatchObject({ operation: 'push', status: { pushTarget: 'publish/release' } });
    await expect(run('git', ['rev-parse', '--verify', 'refs/heads/release'], { cwd: path.join(remotesRoot, 'default.git') })).resolves.toBeDefined();
    await expect(fs.stat(marker)).rejects.toMatchObject({ code: 'ENOENT' });

    await fs.rm(hook);
    await run('git', ['push', 'origin', 'HEAD:refs/heads/release'], { cwd: root });
    const updater = path.join(remotesRoot, 'updater');
    await run('git', ['clone', '--branch', 'release', remoteUrl('origin'), updater], { cwd: remotesRoot });
    await run('git', ['config', 'user.email', 'pi-desktop@example.test'], { cwd: updater });
    await run('git', ['config', 'user.name', 'Pi Desktop Test'], { cwd: updater });
    await fs.writeFile(path.join(updater, 'tracked.txt'), 'three\n');
    await run('git', ['add', 'tracked.txt'], { cwd: updater });
    await run('git', ['commit', '-m', 'third'], { cwd: updater });
    await run('git', ['push', 'origin', 'release'], { cwd: updater });
    await expect(git.runOperation('pull')).resolves.toMatchObject({ operation: 'pull' });
    const pulled = await fs.readFile(path.join(root, 'tracked.txt'), 'utf8');
    expect(pulled.replace(/\r\n/gu, '\n')).toBe('three\n');

    const linked = path.join(remotesRoot, 'linked');
    await run('git', ['config', '--unset', 'remote.pushDefault'], { cwd: root });
    await run('git', ['worktree', 'add', '-b', 'linked', linked], { cwd: root });
    const linkedFiles = new FilesystemService();
    await linkedFiles.setRoot(linked);
    const linkedGit = new GitService(linkedFiles);
    await expect(linkedGit.runOperation('push')).resolves.toMatchObject({ status: { upstream: 'origin/linked' } });
    expect(String((await run('git', ['rev-parse', 'refs/remotes/origin/linked'], { cwd: linked })).stdout).trim()).toBe(String((await run('git', ['rev-parse', 'HEAD'], { cwd: linked })).stdout).trim());
    await fs.writeFile(path.join(linked, 'tracked.txt'), 'linked\n');
    await run('git', ['add', 'tracked.txt'], { cwd: linked });
    await run('git', ['commit', '-m', 'linked'], { cwd: linked });
    await pushBranchToOrigin(linked, 'linked', true, () => undefined);
    await fs.writeFile(path.join(updater, 'tracked.txt'), 'other\n');
    await run('git', ['add', 'tracked.txt'], { cwd: updater });
    await run('git', ['commit', '-m', 'other'], { cwd: updater });
    await run('git', ['push', '--force', 'origin', 'HEAD:refs/heads/linked'], { cwd: updater });
    await expect(pushBranchToOrigin(linked, 'linked', true, () => undefined)).rejects.toThrow();
    await run('git', ['fetch', 'origin'], { cwd: linked });
    await expect(pushBranchToOrigin(linked, 'linked', true, () => undefined)).resolves.toBeDefined();
    const head = String((await run('git', ['rev-parse', 'HEAD'], { cwd: linked })).stdout).trim();
    let admitted = false;
    await run('git', ['branch', 'verified', head], { cwd: linked });
    await pushBranchToVerifiedUrl(linked, 'verified', head, remoteUrl('origin'), () => { admitted = true; });
    expect(admitted).toBe(true);
    expect(String((await run('git', ['rev-parse', 'refs/heads/verified'], { cwd: path.join(remotesRoot, 'origin.git') })).stdout).trim()).toBe(head);
    await expect(pushBranchToVerifiedUrl(linked, 'linked', head, `benign-helper::${remoteUrl('origin')}`, () => undefined)).rejects.toThrow('Unsupported Git push URL');
    await run('git', ['remote', 'set-url', '--push', 'origin', `benign-helper::${remoteUrl('origin')}`], { cwd: linked });
    await expect(linkedGit.runOperation('push')).rejects.toThrow('Unsupported Git push URL');
    await run('git', ['remote', 'set-url', '--push', 'origin', remoteUrl('origin')], { cwd: linked });
    await fs.writeFile(path.join(linked, 'tracked.txt'), 'metadata failure\n');
    await run('git', ['add', 'tracked.txt'], { cwd: linked });
    await run('git', ['commit', '-m', 'metadata failure'], { cwd: linked });
    const newHead = String((await run('git', ['rev-parse', 'HEAD'], { cwd: linked })).stdout).trim();
    let permissionChecks = 0;
    const restrictedPush = createPullRequestTools(linked, () => ++permissionChecks < 3, () => undefined, true).find((tool) => tool.name === 'git_push')!;
    await expect(restrictedPush.execute('call', {} as never, undefined, undefined, {} as never)).rejects.toThrow('require Full access');
    expect(permissionChecks).toBe(3);
    const controller = new AbortController();
    let admissionChecks = 0;
    const cancelledPush = createPullRequestTools(linked, () => true, () => {
      if (++admissionChecks === 3) controller.abort();
    }, true).find((tool) => tool.name === 'git_push')!;
    await expect(cancelledPush.execute('call', {} as never, controller.signal, undefined, {} as never)).rejects.toThrow();
    expect(admissionChecks).toBe(3);
    expect(String((await run('git', ['rev-parse', 'refs/heads/linked'], { cwd: path.join(remotesRoot, 'origin.git') })).stdout).trim()).toBe(head);
    expect(String((await run('git', ['rev-parse', 'refs/remotes/origin/linked'], { cwd: linked })).stdout).trim()).toBe(head);
    const configLock = path.join(root, '.git', 'config.lock');
    await fs.writeFile(configLock, '');
    try {
      await expect(pushBranchToOrigin(linked, 'linked', false, () => undefined)).rejects.toThrow('Push succeeded, but local tracking or upstream metadata is incomplete');
      expect(String((await run('git', ['rev-parse', 'refs/heads/linked'], { cwd: path.join(remotesRoot, 'origin.git') })).stdout).trim()).toBe(newHead);
    } finally {
      await fs.rm(configLock, { force: true });
    }
  }, 60_000);

  it('rejects fetches without remotes and unsafe local remote protocols without running repository hooks', async () => {
    const root = await repository();
    await fs.writeFile(path.join(root, 'tracked.txt'), 'value\n');
    await run('git', ['add', 'tracked.txt'], { cwd: root });
    await run('git', ['commit', '-m', 'initial'], { cwd: root });
    const marker = path.join(root, 'pre-push-ran');
    const hook = path.join(root, '.git', 'hooks', 'pre-push');
    await fs.writeFile(hook, '#!/bin/sh\nprintf hit > pre-push-ran\n');
    await fs.chmod(hook, 0o755);

    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);
    await expect(git.runOperation('fetch')).rejects.toThrow('Cannot fetch because no Git remote is configured. Add a remote, then try again.');
    await run('git', ['remote', 'add', 'origin', root], { cwd: root });
    await expect(git.runOperation('push')).rejects.toThrow();
    await expect(fs.stat(marker)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('never answers a status request with a read that started before it; waiting callers share one following read', async () => {
    const root = await repository();
    await fs.writeFile(path.join(root, 'tracked.txt'), 'base\n');
    await run('git', ['add', '.'], { cwd: root });
    await run('git', ['commit', '-m', 'base'], { cwd: root });
    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);

    const first = git.status();
    // A change after the first read was requested (an agent edit, for example).
    // Synchronous, so the first read is certainly still in flight below.
    writeFileSync(path.join(root, 'tracked.txt'), 'changed after the first read started\n');
    const second = git.status();
    const third = git.status();
    expect(second).not.toBe(first);
    expect(third).toBe(second);
    expect((await second).changes.map((change) => change.path)).toContain('tracked.txt');
    await first;
    // With nothing in flight, a new request starts its own read again.
    expect((await git.status()).changes.map((change) => change.path)).toContain('tracked.txt');
  });

  it('keeps status and untracked diff reads pinned to the operation root across project switches', async () => {
    const first = await repository();
    const second = await repository();
    await fs.writeFile(path.join(first, 'same.txt'), 'first root\n');
    await fs.writeFile(path.join(second, 'same.txt'), 'second root\nsecond line\n');
    const files = new FilesystemService();
    await files.setRoot(first);
    const git = new GitService(files);

    const statusRequest = git.status();
    await files.setRoot(second);
    const status = await statusRequest;
    expect(status.changes.find((change) => change.path === 'same.txt')).toMatchObject({ additions: 1, binary: false });

    await files.setRoot(first);
    const diffGit = new GitService(files);
    const diffRequest = diffGit.combinedDiff();
    await files.setRoot(second);
    const combined = await diffRequest;
    expect(combined.patch).toContain('+first root');
    expect(combined.patch).not.toContain('+second root');
  });

  it('accepts a concurrent background status refresh only when the reviewed file is unchanged', async () => {
    const root = await repository();
    const file = path.join(root, 'hours.md');
    await fs.writeFile(file, 'Friday 17:00\n');
    await run('git', ['add', '--', 'hours.md'], { cwd: root });
    await run('git', ['commit', '-m', 'hours'], { cwd: root });
    await fs.writeFile(file, 'Friday 18:00\n');
    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);
    const reader = git as unknown as { readDiff(...args: unknown[]): Promise<unknown> };
    const read = reader.readDiff.bind(git);
    let edit = false;
    vi.spyOn(reader, 'readDiff').mockImplementation(async (...args) => {
      const diff = await read(...args);
      if (edit) await fs.writeFile(file, 'Friday 19:00, Saturday closed\n');
      await git.status();
      return diff;
    });
    await expect(git.diff('hours.md')).resolves.toMatchObject({ path: 'hours.md', state: 'text', modified: 'Friday 18:00\n' });
    edit = true;
    await expect(git.diff('hours.md')).rejects.toThrow('file or HEAD changed');
  });

  it('rejects a diff when the project switches during root-scoped working-file lookup', async () => {
    const first = await repository();
    const second = await repository();
    await fs.writeFile(path.join(first, 'same.txt'), 'first committed\n');
    await run('git', ['add', 'same.txt'], { cwd: first });
    await run('git', ['commit', '-m', 'first'], { cwd: first });
    await fs.writeFile(path.join(first, 'same.txt'), 'first working\n');
    await fs.writeFile(path.join(second, 'same.txt'), 'second committed\n');
    await run('git', ['add', 'same.txt'], { cwd: second });
    await run('git', ['commit', '-m', 'second'], { cwd: second });
    await fs.writeFile(path.join(second, 'same.txt'), 'second working\n');

    const files = new FilesystemService();
    await files.setRoot(first);
    const firstCanonical = path.normalize(await fs.realpath(first));
    const originalLstat = fs.lstat.bind(fs);
    const lstat = vi.spyOn(fs, 'lstat').mockImplementation(async (filePath, ...args) => {
      const result = await originalLstat(filePath, ...args as Parameters<typeof fs.lstat> extends [unknown, ...infer Rest] ? Rest : never);
      if (path.normalize(String(filePath)) === path.join(firstCanonical, 'same.txt')) await files.setRoot(second);
      return result;
    });
    await expect(new GitService(files).diff('same.txt')).rejects.toThrow('active project changed');
    lstat.mockRestore();
  });

  it('marks oversized and failed untracked reads incomplete while continuing available entries', async () => {
    const root = await repository();
    await fs.writeFile(path.join(root, 'a-failed.txt'), 'unavailable text\n');
    await fs.writeFile(path.join(root, 'b-large.txt'), 'x'.repeat(1_048_577));
    await fs.writeFile(path.join(root, 'z-available.txt'), 'available text\n');
    const canonicalRoot = path.normalize(await fs.realpath(root));
    const originalOpen = fs.open.bind(fs);
    const open = vi.spyOn(fs, 'open').mockImplementation((filePath, ...args) => {
      if (path.normalize(String(filePath)) === path.join(canonicalRoot, 'a-failed.txt')) return Promise.reject(new Error('simulated read failure'));
      return originalOpen(filePath, ...args as Parameters<typeof fs.open> extends [unknown, ...infer Rest] ? Rest : never);
    });
    const files = new FilesystemService();
    await files.setRoot(root);
    const combined = await new GitService(files).combinedDiff();
    open.mockRestore();

    expect(combined.truncated).toBe(true);
    expect(combined.patch).toContain('diff --git a/z-available.txt b/z-available.txt');
    expect(combined.patch).toContain('+available text');
    expect(combined.patch).not.toContain('diff --git a/a-failed.txt');
    expect(combined.patch).not.toContain('diff --git a/b-large.txt');
    expect(combined.patch).not.toContain('Binary file added');
  });

  it('enforces the combined diff UTF-8 byte cap on a code-point boundary', async () => {
    const root = await repository();
    await fs.writeFile(path.join(root, 'large.txt'), 'before\n');
    await run('git', ['add', 'large.txt'], { cwd: root });
    await run('git', ['commit', '-m', 'initial'], { cwd: root });
    await fs.writeFile(path.join(root, 'large.txt'), '😀'.repeat(1_100_000));
    const files = new FilesystemService();
    await files.setRoot(root);
    const combined = await new GitService(files).combinedDiff();
    expect(combined.truncated).toBe(true);
    expect(Buffer.byteLength(combined.patch, 'utf8')).toBeLessThanOrEqual(4_000_000);
    expect(combined.patch).not.toContain('�');
  });

  it('marks Git output overflow as a truncated combined diff', async () => {
    const root = await repository();
    await fs.writeFile(path.join(root, 'overflow.txt'), 'before\n');
    await run('git', ['add', 'overflow.txt'], { cwd: root });
    await run('git', ['commit', '-m', 'initial'], { cwd: root });
    await fs.writeFile(path.join(root, 'overflow.txt'), 'x'.repeat(9 * 1_048_576));
    const files = new FilesystemService();
    await files.setRoot(root);
    await expect(new GitService(files).combinedDiff()).resolves.toMatchObject({ truncated: true });
  });

  it('propagates the status change cap into combined diff truncation', async () => {
    const root = await repository();
    for (let start = 0; start <= 10_000; start += 250) {
      const end = Math.min(10_001, start + 250);
      await Promise.all(Array.from({ length: end - start }, (_, offset) => fs.writeFile(path.join(root, `file-${String(start + offset).padStart(5, '0')}.txt`), '')));
    }
    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);
    await expect(git.status()).resolves.toMatchObject({ truncated: true });
    await expect(git.combinedDiff()).resolves.toMatchObject({ truncated: true });
    // 10,001 files and two full scans: 27-45 s on the hosted macOS Intel runner
    // in earlier runs, 62 s in one. The cap assertions are unchanged.
  }, 180_000);

  it('returns changed-file counts and bounded previews for Unicode and spaced paths', async () => {
    const root = await repository();
    const tracked = 'hello world ü.ts';
    await fs.writeFile(path.join(root, tracked), 'const value = 1;\n');
    await run('git', ['add', '--', tracked], { cwd: root });
    await run('git', ['commit', '-m', 'initial'], { cwd: root });
    await fs.writeFile(path.join(root, tracked), 'const value = 2;\nconst 世界 = true;\n');
    await fs.writeFile(path.join(root, '新 file.ts'), 'export {};\n');

    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);
    const status = await git.status();
    expect(status.repository).toBe(true);
    expect(status.changes.map((change) => change.path)).toEqual(expect.arrayContaining([tracked, '新 file.ts']));
    expect(status.changes.find((change) => change.path === tracked)).toMatchObject({ additions: 2, deletions: 1 });
    expect(status.changes.find((change) => change.path === '新 file.ts')).toMatchObject({ additions: 1, deletions: 0 });
    expect(status.additions).toBe(3);
    expect(status.deletions).toBe(1);

    const diff = await git.diff(tracked);
    expect(diff).toMatchObject({ state: 'text', language: 'typescript', original: 'const value = 1;\n', modified: 'const value = 2;\nconst 世界 = true;\n' });
    await expect(git.diff('../outside')).rejects.toThrow('outside the active project');
  });

  it('restores a staged deletion, including the index', async () => {
    const root = await repository();
    await fs.writeFile(path.join(root, 'hours.txt'), 'Friday\n');
    await run('git', ['add', '--', 'hours.txt'], { cwd: root });
    await run('git', ['commit', '-m', 'base'], { cwd: root });
    await run('git', ['rm', '--', 'hours.txt'], { cwd: root });
    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);
    const after = await git.revertPath('hours.txt');
    expect(after.changes).toEqual([]);
    expect(await fs.readFile(path.join(root, 'hours.txt'), 'utf8')).toBe('Friday\n');
  });

  it('reopens the current working tree preview alongside fresh hunks without a status refresh', async () => {
    const root = await repository();
    const hours = path.join(root, 'hours.txt');
    await fs.writeFile(hours, 'Monday\n');
    await run('git', ['add', '--', 'hours.txt'], { cwd: root });
    await run('git', ['commit', '-m', 'base'], { cwd: root });
    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);
    await fs.writeFile(hours, 'Friday\n');
    expect(await git.diff('hours.txt')).toMatchObject({ modified: 'Friday\n' });
    await fs.writeFile(hours, 'Saturday\n');
    const [preview, hunks] = await Promise.all([git.diff('hours.txt'), git.hunks('hours.txt')]);
    expect(hunks.hunks[0]?.text).toContain('+Saturday');
    expect(preview).toMatchObject({ modified: 'Saturday\n' });
  });

  it('only reverts the reviewed file when its name contains brackets', async () => {
    const root = await repository();
    for (const name of ['[a].txt', 'a.txt']) await fs.writeFile(path.join(root, name), 'first\n');
    await run('git', ['add', '--all'], { cwd: root });
    await run('git', ['commit', '-m', 'base'], { cwd: root });
    await fs.writeFile(path.join(root, '[a].txt'), 'Friday\n');
    await fs.writeFile(path.join(root, 'a.txt'), 'Monday\n');
    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);
    expect((await git.hunks('[a].txt')).hunks.map((hunk) => hunk.text)).toEqual([expect.stringContaining('+Friday')]);
    await git.revertPath('[a].txt');
    expect(await fs.readFile(path.join(root, '[a].txt'), 'utf8')).toBe('first\n');
    expect(await fs.readFile(path.join(root, 'a.txt'), 'utf8')).toBe('Monday\n');
  });

  it('rejects file discard after the working copy or staged version changes under the confirmation', async () => {
    const root = await repository();
    const file = path.join(root, 'hours.txt');
    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);
    await fs.writeFile(file, 'Friday\n');
    const draft = await git.diff('hours.txt');
    expect(draft.reviewId).toBeTruthy();
    await fs.writeFile(file, 'Saturday\n');
    await expect(git.revertPath('hours.txt', draft.reviewId)).rejects.toThrow(/changed/iu);
    expect(await fs.readFile(file, 'utf8')).toBe('Saturday\n');
    const reviewed = await git.diff('hours.txt');
    await run('git', ['add', '--', 'hours.txt'], { cwd: root });
    await expect(git.revertPath('hours.txt', reviewed.reviewId)).rejects.toThrow(/changed/iu);
    expect(await fs.readFile(file, 'utf8')).toBe('Saturday\n');
    const addition = await git.diff('hours.txt');
    expect((await git.revertPath('hours.txt', addition.reviewId)).changes).toEqual([]);
  });

  it('restores a staged rename with its original path and refuses to overwrite a replacement there', async () => {
    const root = await repository();
    const file = path.join(root, 'hours.txt');
    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);
    await fs.writeFile(file, 'Friday\n');
    await run('git', ['add', '--', 'hours.txt'], { cwd: root });
    await run('git', ['commit', '-m', 'base'], { cwd: root });
    await run('git', ['mv', '--', 'hours.txt', 'friday.txt'], { cwd: root });
    expect((await git.status()).changes[0]).toMatchObject({ path: 'friday.txt', oldPath: 'hours.txt' });
    const review = await git.diff('friday.txt');
    await fs.writeFile(file, 'replacement\n');
    await expect(git.revertPath('friday.txt', review.reviewId, 'hours.txt')).rejects.toThrow(/original path/iu);
    expect(await fs.readFile(file, 'utf8')).toBe('replacement\n');
    await fs.unlink(file);
    const restored = await git.revertPath('friday.txt', review.reviewId, 'hours.txt');
    expect(restored.changes).toEqual([]);
    expect(await fs.readFile(file, 'utf8')).toBe('Friday\n');
    await expect(fs.stat(path.join(root, 'friday.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reverts a tracked path to HEAD and deletes an untracked path', async () => {
    const root = await repository();
    await fs.writeFile(path.join(root, 'tracked.ts'), 'original\n');
    await run('git', ['add', '--', 'tracked.ts'], { cwd: root });
    await run('git', ['commit', '-m', 'base'], { cwd: root });
    await fs.writeFile(path.join(root, 'tracked.ts'), 'changed\n');
    await fs.writeFile(path.join(root, 'fresh.ts'), 'new\n');
    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);
    await expect(git.revertPath('../secret')).rejects.toThrow('outside the active project');
    const afterTracked = await git.revertPath('tracked.ts');
    expect(await fs.readFile(path.join(root, 'tracked.ts'), 'utf8')).toBe('original\n');
    expect(afterTracked.changes.some((change) => change.path === 'tracked.ts')).toBe(false);
    const afterUntracked = await git.revertPath('fresh.ts');
    await expect(fs.stat(path.join(root, 'fresh.ts'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(afterUntracked.changes.some((change) => change.path === 'fresh.ts')).toBe(false);
  });

  it.each(['untracked', 'ignored'])('Home keeps %s files that would be overwritten and permits unrelated edits', async (kind) => {
    const root = await repository();
    const git = (...args: string[]) => run('git', args, { cwd: root });
    const file = path.join(root, 'private notes.txt');
    await git('commit', '--allow-empty', '-m', 'base');
    await git('branch', '-M', 'main');
    await git('switch', '-c', 'topic');
    await fs.writeFile(file, 'from topic\n');
    await git('add', '--', 'private notes.txt');
    await git('commit', '-m', 'topic');
    await git('switch', 'main');
    if (kind === 'ignored') await fs.writeFile(path.join(root, '.gitignore'), 'private notes.txt\n');
    await fs.writeFile(file, 'keep this\n');
    const before = readHomeCheckout(root);
    expect(switchHomeBranch(root, 'topic', before)).toEqual({ status: 'conflict', file: 'private notes.txt' });
    expect((await git('branch', '--show-current')).stdout.trim()).toBe('main');
    expect(await fs.readFile(file, 'utf8')).toBe('keep this\n');

    const moved = path.join(root, 'my notes.txt');
    await fs.rename(file, moved);
    expect(switchHomeBranch(root, 'topic', before)).toMatchObject({ branch: 'topic' });
    expect((await git('branch', '--show-current')).stdout.trim()).toBe('topic');
    expect(await fs.readFile(moved, 'utf8')).toBe('keep this\n');
  });

  it.each([false, true])('preserves ignored working files on a session checkout (create %s)', async (create) => {
    const root = await repository();
    const git = (...args: string[]) => run('git', args, { cwd: root });
    const file = path.join(root, 'notes.txt');
    await fs.writeFile(path.join(root, '.gitignore'), 'notes.txt\n');
    await git('add', '.gitignore');
    await git('commit', '-m', 'base');
    await git('branch', '-M', 'main');
    await git('switch', '-c', 'topic');
    await fs.writeFile(file, 'from topic\n');
    await git('add', '--force', 'notes.txt');
    await git('commit', '-m', 'topic');
    await git('switch', 'main');
    await fs.writeFile(file, 'local working copy\n');
    const files = new FilesystemService();
    await files.setRoot(root);
    const service = new GitService(files);
    await expect(service.switchBranch(create ? { create, name: 'another', base: 'topic' } : { name: 'topic' })).rejects.toThrow();
    expect(await fs.readFile(file, 'utf8')).toBe('local working copy\n');
    expect((await git('branch', '--show-current')).stdout.trim()).toBe('main');
    expect((await git('branch', '--list', 'another')).stdout).toBe('');
  });

  it('keeps new work in a linked worktree when removing its branch', async () => {
    const root = await repository();
    const git = (...args: string[]) => run('git', args, { cwd: root });
    await git('commit', '--allow-empty', '-m', 'base');
    const secondary = await fs.mkdtemp(path.join(os.tmpdir(), 'fate-linked-branch-'));
    temporary.push(secondary);
    await git('worktree', 'add', '-b', 'topic', secondary, 'HEAD');
    const files = new FilesystemService();
    await files.setRoot(root);
    const service = new GitService(files);
    const picked = (await service.listBranches()).find((ref) => ref.name === 'topic')!;
    const file = path.join(secondary, 'unfinished.md');
    await fs.writeFile(file, 'work in progress');
    await expect(service.deleteBranch('topic', picked.reviewId!)).rejects.toThrow(/changes/u);
    expect(await fs.readFile(file, 'utf8')).toBe('work in progress');
    await run('git', ['add', '--', 'unfinished.md'], { cwd: secondary });
    await expect(service.deleteBranch('topic', picked.reviewId!)).rejects.toThrow(/changes/u);
    expect(await fs.readFile(file, 'utf8')).toBe('work in progress');
    await run('git', ['commit', '-m', 'finished'], { cwd: secondary });
    await expect(service.deleteBranch('topic', picked.reviewId!)).rejects.toThrow(/changed/u);
    expect(await fs.readFile(file, 'utf8')).toBe('work in progress');
    const updated = (await service.listBranches()).find((ref) => ref.name === 'topic')!;
    await service.deleteBranch('topic', updated.reviewId!);
    expect((await git('branch', '--list', 'topic')).stdout).toBe('');
    await expect(fs.stat(secondary)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects stale branch choices and a checkout that acquired unrelated edits', async () => {
    const root = await repository();
    const git = (...args: string[]) => run('git', args, { cwd: root });
    await git('commit', '--allow-empty', '-m', 'initial');
    await git('branch', '-M', 'main');
    await git('branch', 'topic');
    const files = new FilesystemService();
    await files.setRoot(root);
    const service = new GitService(files);
    const picked = (await service.listBranches()).find((ref) => ref.name === 'topic')!;
    await git('commit', '--allow-empty', '-m', 'next');
    await git('branch', '-f', 'topic', 'HEAD');
    await expect(service.switchBranch({ name: 'topic', reviewId: picked.reviewId })).rejects.toThrow(/changed/u);
    await expect(service.deleteBranch('topic', picked.reviewId!)).rejects.toThrow(/changed/u);
    const updated = (await service.listBranches()).find((ref) => ref.name === 'topic')!;
    await fs.writeFile(path.join(root, 'schedule.md'), 'unfinished');
    await expect(service.switchBranch({ name: 'topic', reviewId: updated.reviewId })).rejects.toThrow(/changes/u);
    expect((await git('branch', '--show-current')).stdout.trim()).toBe('main');
    expect(await fs.readFile(path.join(root, 'schedule.md'), 'utf8')).toBe('unfinished');
  });

  it('checks the selected branch even if another editor switches the same worktree to the same commit', async () => {
    const root = await repository();
    const git = (...args: string[]) => run('git', args, { cwd: root });
    await git('commit', '--allow-empty', '-m', 'base');
    const secondary = await fs.mkdtemp(path.join(os.tmpdir(), 'fate-linked-choice-'));
    temporary.push(secondary);
    await git('worktree', 'add', '-b', 'topic', secondary, 'HEAD');
    const files = new FilesystemService();
    await files.setRoot(root);
    const service = new GitService(files);
    const picked = (await service.listBranches()).find((ref) => ref.name === 'topic')!;
    const expected = { branch: picked.name, reviewId: picked.reviewId };
    const listed = (await service.worktrees()).find((worktree) => worktree.branch === 'topic')!;
    await expect(service.resolveWorktree(secondary, expected)).resolves.toBe(picked.worktreePath);
    await run('git', ['switch', '-c', 'other'], { cwd: secondary });
    await expect(service.resolveWorktree(secondary, expected)).rejects.toThrow(/changed/u);
    await expect(service.resolveWorktree(secondary, { branch: listed.branch, head: listed.head })).rejects.toThrow(/changed/u);
    await expect(service.resolveWorktree(secondary, { branch: 'other', head: listed.head })).resolves.toBe(picked.worktreePath);
  });

  it('does not replace a vanished local choice with a remote when creating a linked worktree', async () => {
    const root = await repository();
    const git = (...args: string[]) => run('git', args, { cwd: root });
    await git('commit', '--allow-empty', '-m', 'local');
    await git('branch', 'topic');
    await git('commit', '--allow-empty', '-m', 'remote');
    await git('remote', 'add', 'origin', root);
    await git('update-ref', 'refs/remotes/origin/topic', 'HEAD');
    const files = new FilesystemService();
    await files.setRoot(root);
    const service = new GitService(files);
    const picked = (await service.listBranches()).find((ref) => ref.name === 'topic')!;
    await fs.writeFile(path.join(root, 'keep.txt'), 'local work');
    await git('branch', '-m', 'topic', 'renamed');
    await expect(service.openBranchWorktree('topic', picked.reviewId!)).rejects.toThrow(/changed/u);
    expect((await git('branch', '--list', 'topic')).stdout).toBe('');
    expect(await service.worktrees()).toHaveLength(1);
    expect(await fs.readFile(path.join(root, 'keep.txt'), 'utf8')).toBe('local work');
  });

  it.each(['rename', 'move-local', 'move-remote'])('checks the reviewed tip after reserving the worktree directory (%s)', async (action) => {
    const root = await repository();
    const git = (...args: string[]) => run('git', args, { cwd: root });
    await git('commit', '--allow-empty', '-m', 'first');
    await git('remote', 'add', 'origin', root);
    if (action !== 'move-remote') await git('branch', 'topic');
    await git('update-ref', 'refs/remotes/origin/topic', 'HEAD');
    await git('commit', '--allow-empty', '-m', 'second');
    if (action === 'rename') await git('update-ref', 'refs/remotes/origin/topic', 'HEAD');
    const files = new FilesystemService();
    await files.setRoot(root);
    const service = new GitService(files);
    const picked = (await service.listBranches()).find((ref) => ref.name === 'topic')!;
    await fs.writeFile(path.join(root, 'keep.txt'), 'local work');

    // Simulate another editor changing the branch while the directory is allocated.
    let moved = false;
    const original = fs.realpath.bind(fs);
    const reserve = vi.spyOn(fs, 'realpath').mockImplementation(async (filePath) => {
      const resolved = await original(filePath);
      if (!moved && path.basename(resolved).startsWith('fate-ui-worktree-')) {
        moved = true;
        if (action === 'rename') await git('branch', '-m', 'topic', 'renamed');
        else await git('update-ref', action === 'move-remote' ? 'refs/remotes/origin/topic' : 'refs/heads/topic', 'HEAD');
      }
      return resolved;
    });
    try {
      await expect(service.openBranchWorktree('topic', picked.reviewId!)).rejects.toThrow(/changed/u);
    } finally {
      reserve.mockRestore();
    }
    expect(moved).toBe(true);
    if (action !== 'move-local') expect((await git('branch', '--list', 'topic')).stdout).toBe('');
    expect(await service.worktrees()).toHaveLength(1);
    expect(await fs.readFile(path.join(root, 'keep.txt'), 'utf8')).toBe('local work');
  });

  it.each(['edit', 'ignored', 'commit', 'switch'])('does not discard a worktree changed during activation (%s)', async (change) => {
    const root = await repository();
    await fs.writeFile(path.join(root, '.gitignore'), 'ignored.txt\n');
    await run('git', ['add', '.gitignore'], { cwd: root });
    await run('git', ['commit', '-m', 'first'], { cwd: root });
    const files = new FilesystemService();
    await files.setRoot(root);
    const service = new GitService(files);
    const opened = await service.createWorktree('unconfirmed');
    const cwd = opened.path;
    if (change === 'commit') await run('git', ['commit', '--allow-empty', '-m', 'local work'], { cwd });
    else if (change === 'switch') await run('git', ['switch', '-c', 'work'], { cwd });
    else await fs.writeFile(path.join(cwd, change + '.txt'), 'local work');
    await expect(service.discardCreatedWorktree(opened)).rejects.toThrow(/changed|local changes/u);
    expect(await service.worktrees()).toHaveLength(2);
    if (change === 'edit' || change === 'ignored') expect(await fs.readFile(path.join(cwd, change + '.txt'), 'utf8')).toBe('local work');
  });

  it('only removes the branch created for the cancelled session', async () => {
    const root = await repository();
    const git = (...args: string[]) => run('git', args, { cwd: root });
    await git('commit', '--allow-empty', '-m', 'first');
    await git('branch', 'existing');
    const files = new FilesystemService();
    await files.setRoot(root);
    const service = new GitService(files);
    const selected = (await service.listBranches()).find((ref) => ref.name === 'existing')!;
    const existing = await service.openBranchWorktree('existing', selected.reviewId!);
    expect(existing.head).toBe((await git('rev-parse', 'existing')).stdout.trim());
    await service.discardCreatedWorktree(existing, { keepBranch: true });
    expect((await git('branch', '--list', 'existing')).stdout).toContain('existing');
    const fresh = await service.createWorktree('new session');
    await service.discardCreatedWorktree(fresh);
    expect((await git('branch', '--list', fresh.branch!)).stdout).toBe('');
    expect(await service.worktrees()).toHaveLength(1);
  });

  it.each([false, true])('honors the exact reviewed remote over checkout.defaultRemote (linked %s)', async (linked) => {
    const root = await repository();
    const git = (...args: string[]) => run('git', args, { cwd: root });
    await git('commit', '--allow-empty', '-m', 'fork commit');
    await git('remote', 'add', 'fork', root);
    await git('update-ref', 'refs/remotes/fork/topic', 'HEAD');
    const desired = (await git('rev-parse', 'HEAD')).stdout.trim();
    await git('commit', '--allow-empty', '-m', 'origin commit');
    await git('remote', 'add', 'origin', root);
    await git('update-ref', 'refs/remotes/origin/topic', 'HEAD');
    await git('config', 'checkout.defaultRemote', 'origin');
    const files = new FilesystemService();
    await files.setRoot(root);
    const service = new GitService(files);
    const listed = (await service.listBranches()).filter((ref) => ref.name === 'topic');
    const picked = listed.find((ref) => ref.upstream === 'fork/topic')!;
    if (linked) await fs.writeFile(path.join(root, 'keep.txt'), 'local work');
    let cwd = root;
    if (linked) cwd = (await service.openBranchWorktree('topic', picked.reviewId!)).path;
    else await service.switchBranch({ name: 'topic', reviewId: picked.reviewId });
    expect((await run('git', ['rev-parse', 'HEAD'], { cwd })).stdout.trim()).toBe(desired);
    expect((await run('git', ['branch', '--show-current'], { cwd })).stdout.trim()).toBe('topic');
    expect((await run('git', ['rev-parse', '--abbrev-ref', '@{upstream}'], { cwd })).stdout.trim()).toBe('fork/topic');
    expect(listed.map((ref) => ref.upstream).sort()).toEqual(['fork/topic', 'origin/topic']);
    if (linked) expect(await fs.readFile(path.join(root, 'keep.txt'), 'utf8')).toBe('local work');
  });

  it('recognizes one conflict across launcher warnings, Git advice settings and CRLF', () => {
    const header = 'error: Your local changes to the following files would be overwritten by checkout:';
    const advice = 'Please commit your changes or stash them before you switch branches.';
    const conflict = (name: string, help = '') => [header, '\t' + name, help, 'Aborting', ''].join('\r\n');
    const result = { status: 'conflict', file: 'docs/my notes.txt' };
    expect(homeSwitchFailure(1, conflict(result.file, advice))).toEqual(result);
    expect(homeSwitchFailure(1, 'warning: runner message\r\n' + conflict(result.file))).toEqual(result);
    expect(homeSwitchFailure(128, conflict(result.file))).toEqual({ status: 'failed' });
    for (const diagnostic of [
      conflict('one.txt\n\ttwo.txt'), conflict('a\nb'), conflict('../notes'), conflict('a\u202eb'),
      conflict('one.txt') + conflict(result.file), conflict('one.txt', 'two.txt'),
      conflict('one.txt') + 'unexpected suffix', conflict('one.txt').replace('Aborting', ''),
    ]) expect(homeSwitchFailure(1, diagnostic)).toEqual({ status: 'conflict' });
  });

  it('Home omits ambiguous conflict labels and reports a single safe relative name', async () => {
    const root = await repository();
    const git = (...args: string[]) => run('git', args, { cwd: root });
    const folder = path.join(root, 'docs');
    const safe = path.join(folder, 'draft notes.txt');
    const ambiguous = path.join(folder, process.platform === 'win32' ? 'draft\u202enotes.txt' : 'draft\nnotes.txt');
    await fs.mkdir(folder);
    for (const file of [safe, ambiguous]) await fs.writeFile(file, 'original\n');
    await git('add', '--', 'docs');
    await git('commit', '-m', 'base');
    await git('branch', '-M', 'main');
    await git('switch', '-c', 'topic');
    for (const file of [safe, ambiguous]) await fs.writeFile(file, 'topic\n');
    await git('commit', '-am', 'topic');
    await git('switch', 'main');
    const before = readHomeCheckout(root);
    // Restore the exact checkout bytes. On Windows an LF-only rewrite can
    // still block a switch when Git checked out CRLF.
    const original = await fs.readFile(ambiguous);
    await fs.writeFile(ambiguous, 'local edit\n');
    expect(switchHomeBranch(root, 'topic', before)).toEqual({ status: 'conflict' });
    await fs.writeFile(safe, 'another local edit\n');
    expect(switchHomeBranch(root, 'topic', before)).toEqual({ status: 'conflict' });
    expect(await fs.readFile(ambiguous, 'utf8')).toBe('local edit\n');
    await fs.writeFile(ambiguous, original);
    expect(switchHomeBranch(root, 'topic', before)).toEqual({ status: 'conflict', file: 'docs/draft notes.txt' });
    expect(await fs.readFile(safe, 'utf8')).toBe('another local edit\n');
    expect((await git('branch', '--show-current')).stdout.trim()).toBe('main');
  });

  it('Home lists the exact branch name and switches to its tip even when a tag shares the name', async () => {
    const root = await repository();
    const git = (...args: string[]) => run('git', args, { cwd: root });
    await git('commit', '--allow-empty', '-m', 'release tag');
    await git('tag', 'release');
    await git('commit', '--allow-empty', '-m', 'next revision');
    await git('branch', 'release');
    const before = readHomeCheckout(root);
    expect(before.branches).toContain('release');
    expect(before.branches).not.toContain('heads/release');
    expect(switchHomeBranch(root, 'release', before)).toMatchObject({ branch: 'release', head: before.head });
  });

  it('Home refuses a vanished local branch even if Git could recreate it from a tracking ref', async () => {
    const root = await repository();
    const git = (...args: string[]) => run('git', args, { cwd: root });
    await git('commit', '--allow-empty', '-m', 'base');
    await git('branch', '-M', 'main');
    await git('branch', 'topic');
    await git('remote', 'add', 'origin', root);
    await git('update-ref', 'refs/remotes/origin/topic', 'HEAD');
    const before = readHomeCheckout(root);
    await git('branch', '-d', 'topic');
    expect(switchHomeBranch(root, 'topic', before)).toEqual({ status: 'stale' });
    expect((await git('branch', '--show-current')).stdout.trim()).toBe('main');
    expect((await git('branch', '--list', 'topic')).stdout).toBe('');
    expect(switchHomeBranch(root, 'topic', readHomeCheckout(root))).toMatchObject({ branch: 'topic' });
    expect((await git('rev-parse', '--abbrev-ref', '@{upstream}')).stdout.trim()).toBe('origin/topic');
  });

  it('lists, switches, tracks, and creates branches while surfacing git refusals and rejecting bad names', async () => {
    const root = await repository();
    await fs.writeFile(path.join(root, 'file.txt'), 'one\n');
    await run('git', ['add', '--', 'file.txt'], { cwd: root });
    await run('git', ['commit', '-m', 'initial'], { cwd: root });
    await run('git', ['branch', '-M', 'main'], { cwd: root });
    const remote = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-desktop-remote-'));
    temporary.push(remote);
    await run('git', ['init', '--bare', '--initial-branch=main'], { cwd: remote });
    await run('git', ['remote', 'add', 'origin', remote], { cwd: root });
    await run('git', ['push', '-u', 'origin', 'main'], { cwd: root });
    await run('git', ['branch', 'remote-only'], { cwd: root });
    await run('git', ['push', 'origin', 'remote-only'], { cwd: root });
    await run('git', ['branch', '-D', 'remote-only'], { cwd: root });
    await run('git', ['remote', 'set-head', 'origin', 'main'], { cwd: root });
    const secondWorktree = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-desktop-worktree-'));
    temporary.push(secondWorktree);
    await fs.rm(secondWorktree, { recursive: true, force: true });
    await run('git', ['worktree', 'add', '-b', 'second', secondWorktree], { cwd: root });
    const files = new FilesystemService();
    await files.setRoot(root);
    const git = new GitService(files);

    const listed = await git.listBranches();
    const reviewed = { reviewId: expect.stringMatching(/^[0-9a-f]{64}$/u) };
    expect(listed[0]).toEqual({ ...reviewed, primaryWorktree: true, name: 'main', kind: 'local', current: true, worktreePath: null, upstream: 'origin/main' });
    expect(listed).toContainEqual({ ...reviewed, name: 'second', kind: 'local', current: false, worktreePath: await fs.realpath(secondWorktree), upstream: null });
    expect(listed).toContainEqual({ ...reviewed, name: 'remote-only', kind: 'remote', current: false, worktreePath: null, upstream: 'origin/remote-only' });
    expect(listed.filter((ref) => ref.name === 'main')).toHaveLength(1);
    expect(listed.some((ref) => ref.name === 'HEAD')).toBe(false);

    await expect(git.switchBranch({ name: 'remote-only' })).resolves.toMatchObject({ branch: 'remote-only', upstream: 'origin/remote-only' });
    await expect(git.switchBranch({ name: 'topic', create: true, base: 'main' })).resolves.toMatchObject({ branch: 'topic' });
    await expect(git.switchBranch({ name: 'topic', create: true })).rejects.toThrow('Branch already exists: topic');
    await expect(git.switchBranch({ name: 'main' })).resolves.toMatchObject({ branch: 'main' });
    await expect(git.switchBranch({ name: 'second' })).rejects.toThrow(/second/u);
    await expect(git.switchBranch({ name: 'missing-branch' })).rejects.toThrow(/missing-branch/u);
    await expect(git.switchBranch({ name: '-flag' })).rejects.toThrow('Invalid branch name');
    await expect(git.switchBranch({ name: 'has space' })).rejects.toThrow('Invalid branch name');
    await expect(git.switchBranch({ name: 'ok', create: true, base: 'HEAD~1' })).rejects.toThrow('Invalid branch name');
    expect((await git.status()).branch).toBe('main');
  });
});
