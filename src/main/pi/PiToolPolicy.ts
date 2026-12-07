import { createHash, randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
} from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import type { PermissionLevel } from '../../shared/contracts/ipc';
import { childToolNames, legacyChildToolNames, type ChildToolName } from '../../shared/contracts/multiAgent';
import { permissionRank } from '../../core/security/PermissionPolicy';
import { BASH_TIMEOUT_GUIDELINE, BASH_TIMEOUT_HINT, createBoundedBashOperations, DEFAULT_BASH_TIMEOUT_SECONDS } from './BoundedBashOperations';
import { rasterImageMimeType } from '../files/FilesystemService';
import { PiDesktopError } from './errors';
import { createConfiguredImageGenerator, createGenerateImageTool, createGeneratedImageStore, type ImageGenerationSettingsResolver } from './PiImageTool';
import { createPdfTools, MAX_PDF_BYTES } from './PiPdfTools';
import { passiveGitStatusArgs, readGitStatus } from './goalmaxxing/GoalMaxProgressEngine';
import { captureMarkdownRead, withMarkdownReadback } from './goalmaxxing/GoalMaxArtifactRead';
import {
  MAX_PRE_HASH_BYTES,
  type AttestationContext,
  type AttestationRecordInput,
  type AttestationSink,
} from './provenance/attestationRecord';

const MAX_PI_READ_BYTES = 8 * 1024 * 1024;

const rootToolNames = [...legacyChildToolNames, 'computer'] as const;
const permissionControlledTools = new Set<string>(rootToolNames);

const toolMinimumPermission: Record<ChildToolName | 'computer', PermissionLevel> = {
  read: 'read-only',
  grep: 'read-only',
  find: 'read-only',
  ls: 'read-only',
  pdf_read: 'read-only',
  generate_image: 'read-only',
  write: 'edit',
  edit: 'edit',
  pdf_fill: 'edit',
  pdf_create: 'edit',
  bash: 'full-access',
  computer: 'full-access',
  fate_mcp: 'full-access',
  git_branch: 'read-only',
  git_push: 'full-access',
  pr_create: 'full-access',
  pr_status: 'read-only',
  watch_ci: 'full-access',
  web_search: 'read-only',
  web_fetch: 'read-only',
  lsp_diagnostics: 'read-only',
  lsp_definition: 'read-only',
  lsp_references: 'read-only',
  lsp_symbols: 'read-only',
};

export function requiredPermissionForTool(tool: string): PermissionLevel | undefined {
  return Object.hasOwn(toolMinimumPermission, tool) ? toolMinimumPermission[tool as ChildToolName] : undefined;
}

function loadouts<T extends keyof typeof toolMinimumPermission>(names: readonly T[]) {
  const atLevel = (level: PermissionLevel) => names.filter((name) => permissionRank[toolMinimumPermission[name]] <= permissionRank[level]);
  return { 'read-only': atLevel('read-only'), edit: atLevel('edit'), 'full-access': atLevel('full-access') };
}

const toolsByPermissionLevel = loadouts(rootToolNames);
const childLoadouts = loadouts(childToolNames);

export function childToolsForPermission(level: PermissionLevel): readonly ChildToolName[] {
  return childLoadouts[level];
}

export function activeToolsForPermission(activeTools: readonly string[], level: PermissionLevel): string[] {
  const allowed = new Set<string>(toolsByPermissionLevel[level]);
  const selected = activeTools.filter((name) => !permissionControlledTools.has(name) || allowed.has(name));
  for (const name of toolsByPermissionLevel[level]) if (name !== 'generate_image' && !selected.includes(name)) selected.push(name);
  return selected;
}

export function toolNamesForPermission(level: PermissionLevel): string[] {
  return [...toolsByPermissionLevel[level]];
}

function isContained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

export interface ProjectToolAccess {
  /** A live host fence independent of file permission level; includes read/image tools. */
  readonly assertExecutionAdmission?: () => void;
  readonly captureToolAdmission?: (name: string) => () => void;
  observeGoalWorkspace?: () => boolean;
  fullAccess: boolean;
  /** A live ceiling for managed sessions; omitted for existing foreground callers. */
  readonly permissionLevel?: PermissionLevel;
}

function assertWritePermission(access: ProjectToolAccess): void {
  access.assertExecutionAdmission?.();
  if (access.permissionLevel === 'read-only') {
    throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'Live session authority no longer permits file changes.', retryable: false });
  }
}

type ReadableRoots = readonly string[] | (() => readonly string[]);

export class ProjectPathPolicy {
  private constructor(
    private readonly root: string,
    private readonly access: ProjectToolAccess,
    private readonly readableRoots: ReadableRoots,
  ) {}

  static async create(
    root: string,
    access: ProjectToolAccess = { fullAccess: false },
    readableRoots: ReadableRoots = [],
  ): Promise<ProjectPathPolicy> {
    return new ProjectPathPolicy(path.normalize(await fs.realpath(root)), access, readableRoots);
  }

  async readable(input: string): Promise<string> {
    const target = this.resolveInput(input);
    const canonical = path.normalize(await fs.realpath(target));
    if (this.access.fullAccess || isContained(this.root, canonical)) return canonical;
    const configuredRoots = typeof this.readableRoots === 'function' ? this.readableRoots() : this.readableRoots;
    for (const configuredRoot of new Set(configuredRoots)) {
      try {
        const approvedRoot = path.normalize(await fs.realpath(configuredRoot));
        if (isContained(approvedRoot, canonical)) return canonical;
      } catch {
        // A resource removed during reload is no longer readable.
      }
    }
    throw this.denied('Pi can read only the active project and currently loaded skill resources.');
  }

  async existing(input: string): Promise<string> {
    const target = this.lexical(input);
    const canonical = path.normalize(await fs.realpath(target));
    if (!this.access.fullAccess) this.assertContained(canonical);
    return canonical;
  }

  async writable(input: string): Promise<string> {
    const target = this.lexical(input);
    if (this.access.fullAccess) return target;
    try {
      const canonical = path.normalize(await fs.realpath(target));
      this.assertContained(canonical);
      return canonical;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    let ancestor = path.dirname(target);
    while (true) {
      try {
        const canonicalAncestor = path.normalize(await fs.realpath(ancestor));
        this.assertContained(canonicalAncestor);
        const canonicalTarget = path.resolve(canonicalAncestor, path.relative(ancestor, target));
        this.assertContained(canonicalTarget);
        return canonicalTarget;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        const parent = path.dirname(ancestor);
        if (parent === ancestor) throw error;
        ancestor = parent;
      }
    }
  }

  private resolveInput(input: string): string {
    if (!input.trim()) throw this.denied();
    return path.resolve(this.root, input);
  }

  private lexical(input: string): string {
    const target = this.resolveInput(input);
    if (!this.access.fullAccess) this.assertContained(target);
    return target;
  }

  private assertContained(candidate: string): void {
    if (!isContained(this.root, candidate)) throw this.denied();
  }

  private denied(message = 'Pi file tools can access only the active project directory.'): PiDesktopError {
    return new PiDesktopError({
      code: 'INVALID_PROJECT',
      message,
      retryable: false,
    });
  }
}

/** Minimal handle surface for a seek-safe positioned write loop. */
export interface PositionedFileHandle {
  write(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesWritten: number }>;
}

/**
 * Seek-safe positioned write loop. Never assumes a single `handle.write` writes
 * all bytes: it advances the offset and position until the whole buffer is
 * flushed. Exposed so partial-write behavior can be unit-tested directly.
 */
export async function writeAllPositioned(handle: PositionedFileHandle, buffer: Buffer, assertAuthority?: () => void): Promise<void> {
  assertAuthority?.();
  let written = 0;
  while (written < buffer.length) {
    const { bytesWritten } = await handle.write(buffer, written, buffer.length - written, written);
    if (bytesWritten <= 0) throw new Error('Unable to write the complete file content.');
    written += bytesWritten;
  }
}

export interface SecureWriteDeps {
  policy: ProjectPathPolicy;
  access: ProjectToolAccess;
  canonicalCwd: string;
  /** When provided, successful controlled write/edit operations are attested. */
  attestations?: AttestationSink;
  /** Maximum prior-state bytes hashed in memory before recording oversize. */
  maxPreHashBytes?: number;
}

/**
 * Builds the controlled write function used by the write and edit tools. On
 * success it attests the exact hash transition; on refusal it throws and emits
 * nothing. Full-access writes outside the active project are written but not
 * attested (a project-relative path cannot truthfully represent them).
 */
export function createSecureWriteFile(deps: SecureWriteDeps): (filePath: string, content: string | Uint8Array, operation: 'write' | 'edit') => Promise<void> {
  const { policy, access, canonicalCwd } = deps;
  const attestations = deps.attestations;
  const maxPreHashBytes = deps.maxPreHashBytes ?? MAX_PRE_HASH_BYTES;

  // Emits an attestation only for project-confined paths. Full-access writes
  // outside the active project are skipped: a project-relative path cannot
  // truthfully represent them.
  const attest = (operation: 'write' | 'edit', target: string, content: string | Uint8Array, preHash: string | null, preState: 'missing' | 'hashed' | 'oversize', priorContent?: Buffer): void => {
    if (!attestations) return;
    const context: AttestationContext | null = attestations.resolveContext();
    if (!context) return;
    const input: AttestationRecordInput = {
      operation,
      projectRoot: canonicalCwd,
      targetPath: target,
      content,
      preHash,
      preState,
      ...(priorContent ? { priorContent } : {}),
      actor: context.actor,
      sessionId: context.sessionId,
      permissionLevel: context.permissionLevel,
    };
    attestations.record(input);
  };

  // For full-access writes, follow symlinks and require the REAL path inside the
  // project. A symlink that lives inside the project but escapes it must not be
  // attested, because its project-relative path would be untruthful.
  const resolveProjectTarget = async (target: string): Promise<string | null> => {
    try {
      const real = path.normalize(await fs.realpath(target));
      return isContained(canonicalCwd, real) ? real : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    // New target: the nearest existing ancestor must resolve inside the project.
    let ancestor = path.dirname(target);
    while (true) {
      try {
        const realAncestor = path.normalize(await fs.realpath(ancestor));
        if (!isContained(canonicalCwd, realAncestor)) return null;
        const resolved = path.normalize(path.resolve(realAncestor, path.relative(ancestor, target)));
        return isContained(canonicalCwd, resolved) ? resolved : null;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        const parent = path.dirname(ancestor);
        if (parent === ancestor) return null;
        ancestor = parent;
      }
    }
  };

  // Original controlled write with no attestation: O_WRONLY, no prior-state read.
  // Preserved exactly so write-only project files do not regress when no sink is wired.
  const writeWithoutAttestation = async (target: string, content: string | Uint8Array, assertAuthority: () => void, admitWrite: () => void): Promise<void> => {
    let create = false;
    try {
      await fs.lstat(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      create = true;
    }
    const noFollow = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW;
    const flags = constants.O_WRONLY | noFollow | (create ? constants.O_CREAT | constants.O_EXCL : 0);
    if (create) admitWrite(); else assertAuthority();
    const handle = await fs.open(target, flags, 0o600);
    try {
      const [stat, verifiedTarget] = await Promise.all([handle.stat(), policy.existing(target)]);
      if (!stat.isFile() || stat.nlink > 1 || path.relative(target, verifiedTarget) !== '') {
        throw new PiDesktopError({
          code: 'INVALID_PROJECT',
          message: 'Pi refused to write a linked or concurrently replaced project file.',
          retryable: true,
        });
      }
      // A file replacement is admitted once, before its first destructive IO.
      // Revocation must not strand an already-truncated file without its new bytes.
      admitWrite();
      await handle.truncate(0);
      await handle.writeFile(content, 'utf8');
    } finally {
      await handle.close();
    }
  };

  // Attested controlled write. O_RDWR lets the same handle that truncates also
  // hash the prior state, eliminating the window between hashing and truncating.
  // After the write, the path is re-stated and compared by dev/ino: if the inode
  // was replaced, the attestation is skipped so no false row is recorded.
  //
  // When the attested write cannot proceed safely, it falls back to the original
  // write without emitting an attestation: a write-only file that rejects O_RDWR
  // (EACCES/EPERM), or — in full-access mode only — a linked/replaced in-project
  // file the old flow wrote plainly. Project-confined mode keeps refusing those.
  const writeWithAttestation = async (args: {
    target: string;
    content: string | Uint8Array;
    operation: 'write' | 'edit';
    attestTarget: string;
    enforceContainment: boolean;
    /** Original (non-attesting) write used when the attested write cannot proceed safely. */
    fallback: () => Promise<void>;
    assertAuthority: () => void;
    admitWrite: () => void;
  }): Promise<void> => {
    const { target, content, operation, attestTarget, enforceContainment, fallback, assertAuthority, admitWrite } = args;
    let create = false;
    try {
      await fs.lstat(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      create = true;
    }
    const noFollow = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW;
    const flags = constants.O_RDWR | noFollow | (create ? constants.O_CREAT | constants.O_EXCL : 0);
    let handle: Awaited<ReturnType<typeof fs.open>>;
    try {
      if (create) admitWrite(); else assertAuthority();
      handle = await fs.open(target, flags, 0o600);
    } catch (error) {
      // A write-only file cannot be opened read-write. If the original write can
      // still succeed, preserve that behavior without emitting an attestation.
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EACCES' || code === 'EPERM') {
        await fallback();
        return;
      }
      throw error;
    }
    let fallbackInstead = false;
    try {
      const [stat, verifiedTarget] = await Promise.all([
        handle.stat(),
        enforceContainment ? policy.existing(target) : Promise.resolve(target),
      ]);
      if (!stat.isFile() || stat.nlink > 1 || (enforceContainment && path.relative(target, verifiedTarget) !== '')) {
        if (enforceContainment) {
          throw new PiDesktopError({
            code: 'INVALID_PROJECT',
            message: 'Pi refused to write a linked or concurrently replaced project file.',
            retryable: true,
          });
        }
        // Full-access: the original flow wrote linked/replaced in-project files
        // plainly. Defer to the plain write (after this handle closes) and emit
        // no attestation, preserving the previously allowed operation.
        fallbackInstead = true;
      }
      if (!fallbackInstead) {
        let preHash: string | null = null;
        let preState: 'missing' | 'hashed' | 'oversize' = 'missing';
        let priorContent: Buffer | undefined;
        if (!create) {
          if (stat.size > maxPreHashBytes) {
            preState = 'oversize';
          } else {
            priorContent = await handle.readFile();
            preHash = createHash('sha256').update(priorContent).digest('hex');
            preState = 'hashed';
          }
        }
        admitWrite();
        await handle.truncate(0);
        // Seek-safe positioned write loop: do not assume one handle.write writes
        // all bytes, and do not depend on the cursor advanced by readFile.
        await writeAllPositioned(handle, typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content.buffer, content.byteOffset, content.byteLength), assertAuthority);
        // Confirm the path still resolves to the inode we wrote; otherwise skip the row.
        const afterStat = await fs.stat(target).catch(() => null);
        if (afterStat && afterStat.dev === stat.dev && afterStat.ino === stat.ino) {
          attest(operation, attestTarget, content, preHash, preState, priorContent);
        }
      }
    } finally {
      await handle.close();
    }
    if (fallbackInstead) await fallback();
  };

  return async (filePath: string, content: string | Uint8Array, operation: 'write' | 'edit'): Promise<void> => {
    const startingPermission = access.permissionLevel;
    let admitted = false;
    const assertAuthority = () => {
      if (admitted) return;
      assertWritePermission(access);
      if (access.permissionLevel !== startingPermission) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'Live session authority changed during the file operation.', retryable: false });
    };
    const admitWrite = () => { assertAuthority(); admitted = true; };
    assertAuthority();
    const target = await policy.writable(filePath);
    assertAuthority();
    if (access.fullAccess) {
      // No sink, or a target whose real path is outside the project: plain write, no attestation.
      if (!attestations) {
        await fs.writeFile(target, content);
        return;
      }
      const projectTarget = await resolveProjectTarget(target);
      if (!projectTarget) {
        assertAuthority();
        await fs.writeFile(target, content);
        return;
      }
      // Same-handle attested write against the resolved inside-project path.
      await writeWithAttestation({ target: projectTarget, content, operation, attestTarget: projectTarget, enforceContainment: !access.fullAccess, assertAuthority, admitWrite, fallback: () => { assertAuthority(); return fs.writeFile(projectTarget, content); } });
      return;
    }
    if (!attestations) {
      await writeWithoutAttestation(target, content, assertAuthority, admitWrite);
      return;
    }
    await writeWithAttestation({ target, content, operation, attestTarget: target, enforceContainment: true, assertAuthority, admitWrite, fallback: () => writeWithoutAttestation(target, content, assertAuthority, admitWrite) });
  };
}

export interface ProjectConfinedToolsOptions {
  searchTools?: boolean;
  getImageGenerationSettings?: ImageGenerationSettingsResolver;
  imageAgentDir?: string;
  /** When provided, successful controlled write/edit operations are attested. */
  attestations?: AttestationSink;
  /** Maximum prior-state bytes hashed in memory before recording oversize. */
  maxPreHashBytes?: number;
}

export async function createProjectConfinedTools(
  cwd: string,
  access: ProjectToolAccess = { fullAccess: false },
  readableRoots: ReadableRoots = [],
  options: ProjectConfinedToolsOptions = {},
) {
  const canonicalCwd = path.normalize(await fs.realpath(cwd));
  const { attestations, maxPreHashBytes = MAX_PRE_HASH_BYTES } = options;
  const policy = await ProjectPathPolicy.create(canonicalCwd, access, readableRoots);
  const withReadable = async (filePath: string, read: boolean, maxBytes?: number, maxFileBytes = MAX_PI_READ_BYTES): Promise<Buffer | undefined> => {
    access.assertExecutionAdmission?.();
    const target = await policy.readable(filePath);
    access.assertExecutionAdmission?.();
    const handle = await fs.open(target, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > maxFileBytes) {
        throw new PiDesktopError({
          code: 'INVALID_PROJECT',
          message: `Pi reads are limited to regular project files smaller than ${maxFileBytes / 1024 / 1024} MiB.`,
          retryable: false,
        });
      }
      const verifiedTarget = await policy.readable(target);
      if (path.relative(target, verifiedTarget) !== '') throw new PiDesktopError({ code: 'INVALID_PROJECT', message: 'Pi refused a concurrently replaced project or skill file.', retryable: true });
      if (!read) return undefined;
      if (maxBytes === undefined) return handle.readFile();
      const sample = Buffer.alloc(Math.min(stat.size, maxBytes));
      const { bytesRead } = await handle.read(sample, 0, sample.length, 0);
      return sample.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  };
  const readOperations = {
    readFile: async (filePath: string) => {
      const content = (await withReadable(filePath, true))!;
      if (content.toString('latin1', 0, 5) === '%PDF-') {
        throw new PiDesktopError({ code: 'INVALID_REQUEST', message: `${filePath} is a PDF. Use pdf_read for its text, pages and form fields.`, retryable: false });
      }
      captureMarkdownRead(filePath, content);
      return content;
    },
    access: async (filePath: string) => { await withReadable(filePath, false); },
    detectImageMimeType: async (filePath: string) => rasterImageMimeType((await withReadable(filePath, true, 4_100))!),
  };
  const secureWriteFile = createSecureWriteFile({
    policy,
    access,
    canonicalCwd,
    ...(attestations ? { attestations } : {}),
    maxPreHashBytes,
  });
  const writeOperations = {
    mkdir: async (directoryPath: string) => {
      const startingPermission = access.permissionLevel;
      assertWritePermission(access);
      const target = await policy.writable(directoryPath);
      assertWritePermission(access);
      if (access.permissionLevel !== startingPermission) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'Live session authority changed during directory preparation.', retryable: false });
      await fs.mkdir(target, { recursive: true });
    },
    writeFile: (filePath: string, content: string) => secureWriteFile(filePath, content, 'write'),
  };
  const searchTools = options.searchTools ? [
    createGrepToolDefinition(canonicalCwd, {
      operations: {
        isDirectory: async (target) => (await fs.stat(await policy.readable(target))).isDirectory(),
        readFile: async (target) => (await withReadable(target, true))!.toString('utf8'),
      },
    }),
    createFindToolDefinition(canonicalCwd, {
      operations: {
        exists: async (target) => {
          try { await policy.readable(target); return true; } catch { return false; }
        },
        glob: async (pattern, directory, globOptions) => {
          if (path.isAbsolute(pattern) || pattern.includes('..')) {
            throw new PiDesktopError({ code: 'INVALID_PROJECT', message: 'Pi find patterns must stay inside the approved search directory.', retryable: false });
          }
          const canonicalDirectory = await policy.readable(directory);
          const results: string[] = [];
          for await (const match of fs.glob(pattern, { cwd: canonicalDirectory, exclude: globOptions.ignore })) {
            const candidate = path.resolve(canonicalDirectory, String(match));
            try {
              await policy.readable(candidate);
              results.push(String(match));
            } catch {
              // A glob that escapes the approved roots is omitted.
            }
            if (results.length >= globOptions.limit) break;
          }
          return results;
        },
      },
    }),
    createLsToolDefinition(canonicalCwd, {
      operations: {
        exists: async (target) => {
          try { await policy.readable(target); return true; } catch { return false; }
        },
        stat: async (target) => fs.stat(await policy.readable(target)),
        readdir: async (target) => fs.readdir(await policy.readable(target)),
      },
    }),
  ] : [];
  const bashOperations = createBoundedBashOperations();
  const bash = createBashToolDefinition(canonicalCwd, { operations: {
    async exec(command, cwd, options) {
      const status = access.observeGoalWorkspace?.() ? passiveGitStatusArgs(command) : null;
      if (!status) return bashOperations.exec(command, cwd, options);
      if (options.signal?.aborted) throw new Error('aborted');
      try {
        const output = await readGitStatus(cwd, status);
        if (options.signal?.aborted) throw new Error('aborted');
        options.onData(output);
        return { exitCode: 0 };
      } catch (error) {
        if (options.signal?.aborted) throw new Error('aborted');
        options.onData(Buffer.from(error instanceof Error ? error.message : String(error)));
        const code = (error as { code?: unknown }).code;
        return { exitCode: typeof code === 'number' ? code : 1 };
      }
    },
  } });
  // The SDK schema says "no default timeout". Fate always applies one, so the
  // model must see the real contract.
  bash.parameters = Type.Object({
    command: Type.String({ description: 'Shell command to execute' }),
    timeout: Type.Optional(Type.Number({ description: `Timeout in seconds (default ${DEFAULT_BASH_TIMEOUT_SECONDS}). Pass a larger value for long builds or test suites.` })),
  });
  bash.description = bash.description.replace('Optionally provide a timeout in seconds.', `Default timeout is ${DEFAULT_BASH_TIMEOUT_SECONDS} seconds; pass timeout (seconds) to change it.`);
  bash.promptGuidelines = [...(bash.promptGuidelines ?? []), BASH_TIMEOUT_GUIDELINE];
  const executeBash = bash.execute;
  bash.execute = (...args) => {
    // Shell authority has always refused synchronously. Keep that contract at
    // the actual capability boundary, including after a host admission fence.
    access.assertExecutionAdmission?.();
    if (access.permissionLevel !== undefined && access.permissionLevel !== 'full-access') {
      throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'Live session authority no longer permits shell execution.', retryable: false });
    }
    return executeBash(...args).catch((error: unknown) => {
      if (error instanceof Error && /Command timed out after \S+ seconds$/.test(error.message)) error.message += `\n${BASH_TIMEOUT_HINT}`;
      throw error;
    });
  };
  const guardedImageFetch: typeof fetch = (request, init) => { access.assertExecutionAdmission?.(); return fetch(request, init); };
  const tools = [
    bash,
    withMarkdownReadback(createReadToolDefinition(canonicalCwd, { operations: readOperations })),
    createWriteToolDefinition(canonicalCwd, { operations: writeOperations }),
    createEditToolDefinition(canonicalCwd, { operations: { ...readOperations, writeFile: (filePath: string, content: string) => secureWriteFile(filePath, content, 'edit') } }),
    createGenerateImageTool(createConfiguredImageGenerator(options.getImageGenerationSettings, guardedImageFetch), options.imageAgentDir ? createGeneratedImageStore(options.imageAgentDir) : undefined),
    ...createPdfTools({
      read: async (filePath) => (await withReadable(filePath, true, undefined, MAX_PDF_BYTES))!,
      sameFile: async (source, output) => {
        const canonicalSource = await policy.readable(source);
        return policy.readable(output).then((canonicalOutput) => canonicalOutput === canonicalSource, () => false);
      },
      write: async (filePath, content) => {
        await writeOperations.mkdir(path.dirname(path.resolve(canonicalCwd, filePath)));
        await secureWriteFile(filePath, content, 'write');
      },
    }),
    ...searchTools,
  ];
  for (const tool of tools) {
    if (tool === bash) continue; // Already guarded by its synchronous wrapper.
    const execute = tool.execute;
    tool.execute = ((...args: Parameters<typeof execute>) => {
      try { access.assertExecutionAdmission?.(); } catch (error) { return Promise.reject(error); }
      // Preserve the original SDK/permission method's sync-vs-async behavior.
      return Reflect.apply(execute, tool, args);
    }) as typeof tool.execute;
  }
  return tools;
}
