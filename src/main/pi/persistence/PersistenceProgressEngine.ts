import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { PERSISTENCE_MAX_WORKSPACE_PATHS, type PersistenceArtifactBaseline, type PersistenceEvidence } from '../../../shared/contracts/persistence';
import { defaultFilledPdfPath } from '../PiPdfTools';
import { executeGitAtPath, safeFilterConfig } from '../../git/GitService';

const execFileAsync = promisify(execFile);
const MAX_REPORTED_PATHS = 2_000;
export const UNAVAILABLE_WORKSPACE_FINGERPRINT = 'workspace-unavailable';
const MAX_GIT_OUTPUT = 4 * 1024 * 1024;
const GIT_STATUS_TIMEOUT_MS = 15_000;
const STAT_CONCURRENCY = 32;
const NON_GIT_DEPENDENCY_DIRECTORIES = new Set(['node_modules', '.venv', '.cache', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache']);

export interface WorkspaceSnapshot {
  fingerprint: string;
  changedFileCount: number;
  paths: string[];
  repository: boolean;
  legacyFingerprint?: string;
  artifactScope?: string;
  fileFacts?: ReadonlyMap<string, { value: string; regular: boolean }>;
  pdfFacts?: ReadonlyMap<string, { value: string; regular: boolean }>;
}

export class PersistenceProgressEngine {
  async capture(projectPath: string): Promise<WorkspaceSnapshot> {
    const options = {
      cwd: projectPath,
      encoding: 'utf8' as const,
      maxBuffer: MAX_GIT_OUTPUT,
      timeout: GIT_STATUS_TIMEOUT_MS,
      windowsHide: true,
      env: { ...process.env, LC_ALL: 'C' },
    };
    try {
      const root = (await execFileAsync('git', ['rev-parse', '--show-toplevel'], options)).stdout.replace(/\r?\n$/u, '');
      const pdfPathspec = ':(glob,icase)**/*.pdf';
      const [stdout, head, index, pdfFiles, ignoredPdfs, stagedPaths] = await Promise.all([
        readGitStatus(projectPath, ['--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'], root).then((output) => output.toString('utf8')),
        execFileAsync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], options).then((result) => result.stdout.trim(), (error: { code?: unknown }) => {
          if (error.code === 1) return 'unborn';
          throw error;
        }),
        execFileAsync('git', ['--no-optional-locks', 'diff', '--cached', '--raw', '--no-abbrev', '-z', '--no-renames', '--ignore-submodules=none'], options).then((result) => result.stdout),
        execFileAsync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', pdfPathspec], options).then((result) => result.stdout),
        execFileAsync('git', ['ls-files', '--others', '--ignored', '--exclude-standard', '-z', '--', pdfPathspec], options).then((result) => result.stdout),
        execFileAsync('git', ['ls-files', '-z', '--format=%(objectmode)%x09%(path)'], options).then((result) => result.stdout),
      ]);
      const entries = parsePersistencePorcelain(stdout);
      const links = stagedPaths.split('\0').flatMap((entry) => entry.startsWith('160000\t') ? [entry.slice(7)] : []);
      const submodules = await captureGitlinks(projectPath, links);
      const pdfPaths = [...new Set([...(pdfFiles + ignoredPdfs).split('\0').filter((entry) => /\.pdf$/iu.test(entry)), ...submodules.pdfPaths])].sort();
      if (entries.length + pdfPaths.length > PERSISTENCE_MAX_WORKSPACE_PATHS) return unavailableWorkspace();
      const pdfFacts = new Map<string, { value: string; regular: boolean }>();
      const pdfStats = await mapWithConcurrency(pdfPaths, STAT_CONCURRENCY, async (file) => {
        const target = path.resolve(projectPath, file);
        const relative = path.relative(projectPath, target);
        if (!relative || path.isAbsolute(relative) || relative.split(path.sep).includes('..')) throw new Error('Unsafe PDF path in workspace snapshot.');
        try {
          const stat = await fs.lstat(target, { bigint: true });
          const real = stat.isFile() ? await fs.realpath(target) : null;
          const regular = real !== null && path.relative(target, real) === '';
          return { value: JSON.stringify([stat.mode.toString(), stat.size.toString(), stat.ino.toString(), stat.mtimeNs.toString(), stat.ctimeNs.toString(), regular]), regular };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        }
      });
      pdfPaths.forEach((file, i) => { const fact = pdfStats[i]; if (fact) pdfFacts.set(file, fact); });
      const indexFields = index.split('\0');
      const indexFacts = new Map<string, string>();
      for (let i = 0; i + 1 < indexFields.length; i += 2) indexFacts.set(indexFields[i + 1]!, indexFields[i]!);
      const facts = await mapWithConcurrency(entries, STAT_CONCURRENCY, async ({ status, filePath }): Promise<[string, string, boolean]> => {
        const prefix = `${status}\0${filePath}\0`;
        try {
          const target = path.resolve(root, filePath);
          const stat = await fs.lstat(target);
          const link = stat.isSymbolicLink() ? await fs.readlink(target) : '';
          return [`${prefix}${stat.mode}\0${stat.size}\0${stat.mtimeMs}\0${stat.ctimeMs}${link ? `\0${link}` : ''}`, `${prefix}${stat.size}\0${Math.round(stat.mtimeMs)}\0${Math.round(stat.ctimeMs)}`, stat.isFile() && !/[U]/u.test(status) && status !== 'AA' && status !== 'DD'];
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !status.includes('D')) throw error;
          return [`${prefix}missing`, `${prefix}missing`, false];
        }
      });
      return {
        fingerprint: `git2:${digest(JSON.stringify([head, index, facts.map(([fact]) => fact), ...(pdfFacts.size ? [[...pdfFacts]] : []), ...(submodules.fingerprint ? [submodules.fingerprint] : [])]))}`,
        changedFileCount: entries.length,
        paths: entries.slice(0, MAX_REPORTED_PATHS).map((entry) => entry.filePath),
        repository: true,
        pdfFacts,
        ...(path.relative(root, projectPath) === '' ? {
          artifactScope: submodules.fingerprint ? `git-submodules:${digest(JSON.stringify([head, submodules.fingerprint]))}` : `git-doc-v1:${head}`,
          fileFacts: new Map(entries.map(({ filePath }, i) => [filePath, {
            value: `${facts[i]![0]}\0${indexFacts.get(filePath) ?? ''}`,
            regular: facts[i]![2],
          }])),
        } : {}),
        ...(entries.length <= MAX_REPORTED_PATHS && path.relative(root, projectPath) === ''
          ? { legacyFingerprint: digest(facts.map(([, legacy]) => legacy).join('\n')) }
          : {}),
      };
    } catch (error) {
      const gitError = error as { code?: unknown; stderr?: string };
      if (gitError.code === 128 && /^fatal: not a git repository\b/mu.test(gitError.stderr ?? '')) {
        return captureDirectory(projectPath).catch(unavailableWorkspace);
      }
      if (gitError.code === 'ENOENT') {
        return captureWithoutGit(projectPath).catch(unavailableWorkspace);
      }
      return unavailableWorkspace();
    }
  }
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function unavailableWorkspace(): WorkspaceSnapshot {
  return { fingerprint: UNAVAILABLE_WORKSPACE_FINGERPRINT, changedFileCount: 0, paths: [], repository: false };
}

async function captureWithoutGit(projectPath: string): Promise<WorkspaceSnapshot> {
  if (process.env.GIT_DIR || process.env.GIT_WORK_TREE) return unavailableWorkspace();
  let directory = await fs.realpath(projectPath);
  for (;;) {
    try {
      await fs.lstat(path.join(directory, '.git'));
      return unavailableWorkspace();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return captureDirectory(projectPath);
}

async function captureGitlinks(root: string, links: string[]): Promise<{ pdfPaths: string[]; fingerprint: string | null }> {
  const pdfPaths: string[] = [];
  const facts: string[] = [];
  const pending = [...links];
  const deadline = Date.now() + GIT_STATUS_TIMEOUT_MS;
  let entries = 0;
  while (pending.length) {
    const relative = pending.pop()!;
    if (!relative || path.isAbsolute(relative) || relative.split('/').includes('..')) throw new Error('Unsafe Git link path in workspace snapshot.');
    const target = path.resolve(root, relative);
    const real = await fs.realpath(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (real === null) continue;
    if (path.relative(target, real) !== '') throw new Error('Git link escaped its workspace path.');
    const listing = await fs.opendir(real);
    for await (const entry of listing) {
      if (++entries > PERSISTENCE_MAX_WORKSPACE_PATHS || Date.now() > deadline) throw new Error('Git link workspace snapshot exceeded its limits.');
      if (entry.name === '.git') continue;
      const file = `${relative}/${entry.name}`;
      const stat = await fs.lstat(path.join(root, file), { bigint: true });
      if (stat.isDirectory()) pending.push(file);
      else if (/\.pdf$/iu.test(entry.name)) pdfPaths.push(file);
      facts.push(JSON.stringify([file, stat.mode.toString(), stat.size.toString(), stat.ino.toString(), stat.mtimeNs.toString(), stat.ctimeNs.toString()]));
    }
  }
  return { pdfPaths, fingerprint: links.length > 0 ? digest(facts.sort().join('\n')) : null };
}

async function captureDirectory(projectPath: string): Promise<WorkspaceSnapshot> {
  const facts: string[] = [];
  const fileFacts = new Map<string, { value: string; regular: boolean }>();
  const directories = [''];
  const deadline = Date.now() + GIT_STATUS_TIMEOUT_MS;
  let entries = 0;
  while (directories.length > 0) {
    const directory = directories.pop()!;
    const listing = await fs.opendir(path.join(projectPath, directory));
    for await (const entry of listing) {
      if (++entries > PERSISTENCE_MAX_WORKSPACE_PATHS || Date.now() > deadline || entry.name === '.git') return unavailableWorkspace();
      const relative = path.join(directory, entry.name);
      const stat = await fs.lstat(path.join(projectPath, relative), { bigint: true });
      if (stat.isDirectory() && NON_GIT_DEPENDENCY_DIRECTORIES.has(entry.name)) continue;
      const key = relative.split(path.sep).join('/');
      const fact = JSON.stringify([stat.mode.toString(), stat.size.toString(), stat.ino.toString(), stat.mtimeNs.toString(), stat.ctimeNs.toString(), stat.isSymbolicLink() ? await fs.readlink(path.join(projectPath, relative)) : null]);
      if (stat.isDirectory()) directories.push(relative);
      else if (stat.isFile() || stat.isSymbolicLink()) fileFacts.set(key, { value: fact, regular: stat.isFile() });
      else return unavailableWorkspace();
      facts.push(JSON.stringify([key, fact]));
    }
  }
  const pdfFacts = new Map([...fileFacts].filter(([file]) => /\.pdf$/iu.test(file)));
  return { fingerprint: `dir2:${digest(facts.sort().join('\n'))}`, changedFileCount: 0, paths: [], repository: false, artifactScope: 'directory-doc-v1', fileFacts, pdfFacts };
}

function compactDigest(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

export function workspaceArtifactBaseline(snapshot: WorkspaceSnapshot): PersistenceArtifactBaseline | undefined {
  if ((!snapshot.artifactScope || !snapshot.fileFacts) && !snapshot.pdfFacts) return undefined;
  const digests = (facts: WorkspaceSnapshot['fileFacts']) => [...(facts ?? [])].map(([file, fact]) => compactDigest(file) + compactDigest(fact.value)).sort();
  return {
    scope: snapshot.artifactScope ?? 'pdf-scope',
    facts: digests(snapshot.fileFacts),
    ...(snapshot.pdfFacts ? { pdfFacts: digests(snapshot.pdfFacts) } : {}),
  };
}

export function documentChanges(before: PersistenceArtifactBaseline | undefined, after: WorkspaceSnapshot): { documents: string[] | null; pdfs: string[] } {
  const priorPdfs = new Map(before?.pdfFacts?.map((fact) => [fact.slice(0, 43), fact.slice(43)]));
  const pdfs = new Set<string>();
  for (const [file, fact] of after.pdfFacts ?? []) {
    if (priorPdfs.get(compactDigest(file)) !== compactDigest(fact.value)) pdfs.add(file);
  }
  if (!before || !after.fileFacts) return { documents: null, pdfs: [...pdfs] };
  const prior = new Map(before.facts.map((fact) => [fact.slice(0, 43), fact.slice(43)]));
  const changed: string[] = [];
  let documentsOnly = before.scope === after.artifactScope;
  for (const [file, fact] of after.fileFacts) {
    const key = compactDigest(file);
    const previous = prior.get(key);
    prior.delete(key);
    if (previous === compactDigest(fact.value)) continue;
    if (/\.pdf$/iu.test(file)) pdfs.add(file);
    if (!fact.regular || !/\.(?:md|markdown|pdf)$/iu.test(file)) documentsOnly = false;
    else changed.push(file);
  }
  return { documents: documentsOnly && prior.size === 0 && changed.length ? changed : null, pdfs: [...pdfs] };
}

async function mapWithConcurrency<T, R>(items: readonly T[], concurrency: number, visit: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await visit(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

export function parsePersistencePorcelain(output: string): Array<{ status: string; filePath: string }> {
  const fields = output.split('\0').filter(Boolean);
  const entries: Array<{ status: string; filePath: string }> = [];
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]!;
    if (field.length < 4) continue;
    const status = field.slice(0, 2);
    let filePath = field.slice(3);
    // In -z mode Git reverses rename fields: the current path comes first and
    // the original path follows as a second NUL-delimited field.
    if ((status[0] === 'R' || status[0] === 'C') && fields[index + 1]) index += 1;
    const normalized = filePath.replace(/^\.\//u, '');
    if (!normalized || normalized.split('/').includes('..') || path.isAbsolute(normalized)) continue;
    entries.push({ status, filePath: normalized });
  }
  return entries;
}

export interface ToolObservation {
  kind: PersistenceEvidence['kind'];
  title: string;
  summary: string;
  command?: string;
  path?: string;
  exitCode?: number;
  output?: string;
  meaningful: boolean;
  investigation: boolean;
  verification: boolean;
  failureFingerprint: string | null;
}

export function classifyPersistenceTool(name: string, input: string, output: string, error: boolean): ToolObservation | null {
  const normalizedName = name.toLocaleLowerCase();
  if (normalizedName === 'persistence_status' || normalizedName === 'persistence_report' || normalizedName === 'persistence_complete') return null;
  const parsed = safeObject(input);
  const command = typeof parsed?.command === 'string' ? parsed.command.trim() : undefined;
  const target = normalizedName === 'pdf_fill' ? parsed?.output ?? (typeof parsed?.path === 'string' ? defaultFilledPdfPath(parsed.path) : undefined) : parsed?.path;
  const filePath = typeof target === 'string' ? (process.platform === 'win32' ? target.replace(/\\/gu, '/') : target).slice(0, 4_096) : undefined;
  const failureFingerprint = error
    ? createHash('sha256').update(`${normalizedName}\0${input}\0${output.slice(-2_000)}`).digest('hex')
    : null;
  if (['write', 'edit', 'pdf_create', 'pdf_fill'].includes(normalizedName)) {
    return {
      kind: 'file',
      title: `${error ? 'Failed' : 'Changed'} ${filePath ?? 'project file'}`,
      summary: output.slice(-8_000),
      ...(filePath ? { path: filePath } : {}),
      ...(error ? { exitCode: 1 } : { exitCode: 0 }),
      meaningful: !error,
      investigation: false,
      verification: false,
      failureFingerprint,
    };
  }
  if (normalizedName === 'bash' && command) {
    const kind = persistenceCommandKind(command);
    const checkKind = kind === 'test' || kind === 'build' || kind === 'lint';
    const report = !error && checkKind ? successfulCheckSummary(command, output) : undefined;
    const verification = report !== undefined;
    // Python 3.12+ exits with 5 for empty discovery. Like the older
    // zero-exit form, it proves nothing. A real failure must still be
    // rerun, but an empty selector can never pass under that exact name.
    const emptyDiscovery = error && kind === 'test' && exitedWithoutPythonTests(command, output);
    const evidenceKind = emptyDiscovery || (!error && !verification) ? 'command' : kind;
    return {
      kind: evidenceKind,
      title: `${emptyDiscovery ? 'No tests discovered by' : error ? 'Failed' : verification ? 'Passed' : 'Ran'} ${commandTitle(command, evidenceKind)}`,
      summary: report ?? output.slice(-8_000),
      command: command.slice(0, 8_000),
      exitCode: emptyDiscovery ? 5 : error ? 1 : 0,
      output: output.slice(-8_000),
      meaningful: verification,
      investigation: !error && kind === 'command' && readOnlyInvestigationCommand(command),
      verification,
      failureFingerprint,
    };
  }
  if (['read', 'pdf_read', 'grep', 'find', 'ls'].includes(normalizedName)) {
    const subject = filePath ?? investigationSubject(parsed) ?? 'project state';
    return {
      kind: 'runtime',
      title: `${error ? 'Failed to inspect' : 'Inspected'} ${subject}`,
      summary: output.slice(-8_000),
      ...(filePath ? { path: filePath } : {}),
      exitCode: error ? 1 : 0,
      meaningful: false,
      investigation: !error,
      verification: false,
      failureFingerprint,
    };
  }
  if (normalizedName === 'generate_image') {
    return {
      kind: 'screenshot', title: error ? 'Image generation failed' : 'Generated visual evidence', summary: output.slice(-8_000),
      ...(error ? { exitCode: 1 } : { exitCode: 0 }), meaningful: !error, investigation: false, verification: false, failureFingerprint,
    };
  }
  return error ? {
    kind: 'runtime', title: `${name} failed`, summary: output.slice(-8_000), exitCode: 1,
    meaningful: false, investigation: false, verification: false, failureFingerprint,
  } : null;
}

function shellWords(command: string): string[] | null {
  let quote: "'" | '"' | null = null;
  for (const char of command) {
    if (quote === "'") {
      if (char.codePointAt(0)! <= 0x1f) return null;
      if (char === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (char.codePointAt(0)! <= 0x1f) return null;
      if (char === '"') quote = null;
      else if (char === '$' || char === '`' || char === '\\' || char === '!') return null;
      continue;
    }
    if (char.codePointAt(0)! <= 0x1f && char !== '\t') return null;
    if (char === "'" || char === '"') quote = char;
    else if (';&|<>$`()\\{}#!'.includes(char) || (char !== ' ' && char !== '\t' && /\s/u.test(char))) return null;
  }
  if (quote) return null;
  return Array.from(command.matchAll(/(?:[^\s'"]|'[^']*'|"[^"]*")+/gu), ([word]) => word.replace(/'([^']*)'|"([^"]*)"/gu, (_match, single, double) => single ?? double));
}

const NO_CHECK_FLAGS = /^--?(?:help|version|(?:list|show|print)[a-z-]*|dry-?run|collect-?only|enumerate|no-?(?:run|tests?|build|check|exec(?:ute)?)|skip-?(?:tests?|build|checks?)|pass-?with-?no-?tests|test-only|if-present|init)$/iu;

// Parse a module invocation, not a substring of a script, argument or echo.
// Keep launcher options and environment prefixes deliberately narrow.
function pythonTestModule(words: readonly string[]): 'unittest' | 'pytest' | undefined {
  let index = words[0] === 'env' ? 1 : 0;
  while (/^PYTHON(?:DONTWRITEBYTECODE|UTF8|UNBUFFERED|NOUSERSITE)=[01]$/u.test(words[index] ?? '')) index++;
  const executable = path.win32.basename(words[index++] ?? '');
  const launcher = /^py(?:\.exe)?$/iu.test(executable);
  if (!launcher && !/^python(?:3(?:\.\d+)?)?(?:\.exe)?$/iu.test(executable)) return;
  if (launcher && /^-3(?:\.\d+)?(?:-32|-64)?$/u.test(words[index] ?? '')) index++;
  while (/^-[BEIOPqsu]+$/u.test(words[index] ?? '')) index++;
  if (words[index++] !== '-m') return;
  const name = words[index];
  return name === 'unittest' || name === 'pytest' ? name : undefined;
}

function stripTerminalColors(output: string): string {
  return output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/gu, '');
}

function exitedWithoutPythonTests(command: string, output: string): boolean {
  if (pythonTestModule(shellWords(command) ?? []) !== 'unittest') return false;
  const text = stripTerminalColors(output).trimEnd();
  // Require the runner's empty report and Pi's actual exit status. A
  // traceback, a failed assertion or a process abort remains a failure.
  return /(?:^|\n)Ran 0 tests in \d+(?:\.\d+)?s[ \t]*\r?\n\s*NO TESTS RAN[ \t]*\r?\n\s*Command exited with code 5$/u.test(text);
}

function passingUnittestSummary(output: string): string | undefined {
  // unittest writes to stderr. Captured stdout can flush *after* OK, even
  // thousands of bytes later. Keep the actual report in the bounded ledger
  // so the completion gate can validate the same result after a restart.
  const start = output.lastIndexOf('\nRan ') + 1;
  const summary = output.slice(start);
  const result = /^Ran ([1-9]\d*) tests? in \d+(?:\.\d+)?s[ \t]*\r?\n\s*OK(?: \(([^()\r\n]+)\))?[ \t]*(?=\r?\n|$)/u.exec(summary);
  if (!result || result[0].length > 8_000 || /^FAILED(?: \(|\s*$)/mu.test(summary)) return;
  const skipped = /\bskipped=(\d+)/u.exec(result[2] ?? '');
  const total = Number(result[1]);
  return Number.isSafeInteger(total) && total > Number(skipped?.[1] ?? 0) ? result[0] : undefined;
}

export function persistenceCommandKind(command: string): ToolObservation['kind'] {
  const words = shellWords(command);
  if (!words?.length) return 'command';
  const [first, ...rest] = words;
  const manager = /^(?:pnpm|npm|yarn|bun|npx)$/u.test(first!);
  const subcommand = manager && /^(?:run|exec)$/u.test(rest[0] ?? '') ? rest.shift() : undefined;
  const invocation = manager ? rest : words;
  const [runner, mode, ...args] = invocation;
  const packageScript = manager && first !== 'npx' && subcommand !== 'exec';
  const noCheck = (word: string) => NO_CHECK_FLAGS.test(word.split('=', 1)[0]!) || /^-(?:n|N|V|\?|[a-z]*[hH][a-z]*)$/u.test(word);
  if (invocation.slice(1).some(noCheck) || ((runner === 'node' || runner === 'tsc' || runner === 'eslint') && invocation.includes('-v'))) return 'command';
  if (pythonTestModule(words)) return 'test';
  if ((packageScript && /^test[:\w-]*$/u.test(runner ?? '')) || /^(?:vitest|jest|pytest)$/u.test(runner ?? '')
    || ((runner === 'playwright' || runner === 'go' || runner === 'cargo') && mode === 'test') || (runner === 'node' && mode === '--test')) {
    if ((runner === 'vitest' && /^(?:list|related|init|bench)$/u.test(mode ?? ''))
      || (runner === 'cargo' && args.includes('--no-run')) || (runner === 'go' && args.includes('-c'))
      || (runner === 'node' && args.some((word) => /^-(?:e|p)|^--(?:eval|print)(?:=|$)/u.test(word)))) return 'command';
    return 'test';
  }
  if ((packageScript && /^(?:build[:\w-]*|package|dist)$/u.test(runner ?? '')) || (/^(?:vite|cargo|go)$/u.test(runner ?? '') && mode === 'build')) return 'build';
  if ((packageScript && /^(?:lint[:\w-]*|typecheck[:\w-]*)$/u.test(runner ?? '')) || /^(?:tsc|eslint|mypy)$/u.test(runner ?? '') || (runner === 'ruff' && mode === 'check')) return 'lint';
  return 'command';
}

export function persistenceCheckRan(command: string, output: string): boolean {
  return successfulCheckSummary(command, output) !== undefined;
}

function successfulCheckSummary(command: string, output: string): string | undefined {
  const cleaned = stripTerminalColors(output);
  const words = shellWords(command) ?? [];
  const module = pythonTestModule(words);
  if (module === 'unittest') return passingUnittestSummary(cleaned);
  return checkOutput(words, module === 'pytest' || words[0] === 'pytest', cleaned) ? output.slice(-8_000) : undefined;
}

function checkOutput(words: string[], pytest: boolean, cleaned: string): boolean {
  const executed = /\b[1-9]\d*\s+(?:tests?\s+)?passed\b|^ok[ \t]+(?:(?!\[)[^\n\r])*$/mu.test(cleaned);
  if (/(?:^|\n)\s*Usage:/imu.test(cleaned)) return false;
  if (!executed && /\bno tests? (?:found|collected|ran|to run|files(?: found)?)\b|\brunning 0 tests?\b|\b0 tests? (?:collected|passed)\b|\b0 passed\b/iu.test(cleaned)) return false;
  if (pytest) {
    // At -qq pytest omits the summary. Only dots indicate actual passes.
    return /\b[1-9]\d* passed\b/u.test(cleaned)
      || (words.some((word) => /^-q{2,}$/u.test(word)) && /^[sxX]*\.[.sxX]*[ \t]*(?:\[\s*\d+%\])?[ \t]*\r?$/mu.test(cleaned));
  }
  const node = words.indexOf('node');
  if (node >= 0 && words[node + 1] === '--test') {
    return /^# pass [1-9]\d*\s*$/mu.test(cleaned) || /^ℹ pass [1-9]\d*\s*$/mu.test(cleaned)
      || (words.slice(node + 2).some((arg) => /^--test-reporter=(?:dot)$/u.test(arg)) && /(?:^|\n)\.+\s*$/u.test(cleaned));
  }
  return true;
}

function commandTitle(command: string, kind: ToolObservation['kind']): string {
  const label = kind === 'test' ? 'tests' : kind === 'build' ? 'build' : kind === 'lint' ? 'validation' : 'command';
  const compact = command.replace(/\s+/gu, ' ').trim();
  return `${label}: ${compact.length <= 120 ? compact : `${compact.slice(0, 117).trimEnd()}…`}`;
}

export function isReadOnlyWorkspaceCommand(command: string): boolean {
  if (/[?*\[\]~%]/u.test(command)) return false;
  const words = shellWords(command);
  if (!words?.length) return false;
  const [program, subcommand, ...args] = words;
  if (program === 'git' && subcommand === 'status') return /^[ \t]*git[ \t]+status(?:[ \t]|$)/u.test(command) && args.every((word) => !word.startsWith('-')
    || /^(?:--(?:short|branch|porcelain(?:=v[12])?|untracked-files(?:=(?:all|normal|no))?|ignored(?:=(?:traditional|matching|no))?)?|-[sbuz]+)$/u.test(word));
  if (program === 'pwd') return words.length === 1 || (words.length === 2 && /^-[LP]$/u.test(subcommand ?? ''));
  if (program !== 'ls') return false;
  return words.slice(1).every((word) => !word.startsWith('-') || /^(?:--(?:all|almost-all|directory|human-readable|classify|color(?:=(?:auto|never|always))?)?|-[aAdFhlrStU1]+)$/u.test(word));
}

export function passiveGitStatusArgs(command: string): string[] | null {
  if (!/^[ \t]*git[ \t]+status(?:[ \t]|$)/u.test(command) || !isReadOnlyWorkspaceCommand(command)) return null;
  return shellWords(command)!.slice(2);
}

export async function readGitStatus(cwd: string, args: string[], knownRoot?: string): Promise<Buffer> {
  const root = knownRoot ?? (await executeGitAtPath(cwd, ['rev-parse', '--show-toplevel'], 32_768)).toString('utf8').replace(/\r?\n$/u, '');
  const filters = await safeFilterConfig(root);
  const output = await executeGitAtPath(cwd, ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', ...filters,
    'status', '--ignore-submodules=dirty', ...args], MAX_GIT_OUTPUT);
  if (knownRoot) return output;
  const entries = await executeGitAtPath(root, ['ls-files', '-z', '--format=%(objectmode)%x09%(path)'], MAX_GIT_OUTPUT);
  return /(?:^|\x00)160000\t/u.test(entries.toString('utf8'))
    ? Buffer.concat([output, Buffer.from('\nGit status did not inspect dirty submodule worktrees. Run the command in each relevant submodule to inspect it.\n')])
    : output;
}

export function stableWorkspaceCapture(before: WorkspaceSnapshot | undefined, after: WorkspaceSnapshot | undefined): boolean {
  return !!before && !!after && before.fingerprint !== UNAVAILABLE_WORKSPACE_FINGERPRINT && before.fingerprint === after.fingerprint;
}

export function readOnlyInvestigationCommand(command: string): boolean {
  const segments = command.toLocaleLowerCase().split(/(?:&&|\|\||\||;|\r?\n)/u).map((part) => part.trim()).filter(Boolean);
  return segments.length > 0 && segments.every((segment) => /^(?:git\s+(?:status|diff|show|log|grep|ls-files)\b|rg\b|grep\b|find\b|ls\b|pwd\b|wc\b|head\b|tail\b|type\s+[^>]+$)/u.test(segment));
}

function investigationSubject(input: Record<string, unknown> | null): string | null {
  if (!input) return null;
  for (const key of ['query', 'pattern', 'glob']) {
    const value = input[key];
    if (typeof value === 'string' && value.trim()) return value.trim().replace(/\s+/gu, ' ').slice(0, 160);
  }
  return null;
}

function safeObject(value: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}
