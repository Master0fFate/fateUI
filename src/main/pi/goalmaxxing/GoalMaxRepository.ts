import { createHash, randomUUID } from 'node:crypto';
import { promises as fs, renameSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GOALMAX_BRIEF_LIMIT, GOALMAX_MAX_SNAPSHOT_BYTES, goalMaxStateSchema, type GoalMaxState } from '../../../shared/contracts/goalmaxxing';
import { migrateGoalMaxSnapshot } from './GoalMaxMigrations';

const MAX_JOURNAL_BYTES = 2 * 1024 * 1024;
const MAX_JOURNAL_EVENTS = 1_000;

export interface GoalMaxPublicationGuard {
  prepare(): Promise<void>;
  validate(): void;
  published?(): void;
}

export interface GoalMaxPersistence {
  load(projectPath: string, sessionId: string): Promise<GoalMaxState | null>;
  save(state: GoalMaxState, expectedRevision: number | null, guard?: GoalMaxPublicationGuard): Promise<void>;
  saveBrief(projectPath: string, sessionId: string, goalId: string, brief: string): Promise<{ ref: string; hash: string }>;
  readBrief(goal: GoalMaxState): Promise<string>;
  archiveAndClear(state: GoalMaxState): Promise<void>;
  deleteSession(projectPath: string, sessionId: string): Promise<void>;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function verifiedBrief(brief: string | undefined, goal: GoalMaxState): string {
  if (brief === undefined || brief.length > GOALMAX_BRIEF_LIMIT || createHash('sha256').update(brief).digest('hex') !== goal.originalBriefHash) {
    throw new Error('The saved original brief failed its integrity check.');
  }
  return brief;
}

function canonicalProjectPath(projectPath: string): string {
  const resolved = path.resolve(projectPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function stateKey(projectPath: string, sessionId: string): string {
  return `${canonicalProjectPath(projectPath)}\0${sessionId}`;
}

export class InMemoryGoalMaxRepository implements GoalMaxPersistence {
  private readonly states = new Map<string, GoalMaxState>();
  readonly archives: GoalMaxState[] = [];
  readonly briefs = new Map<string, string>();

  async load(projectPath: string, sessionId: string): Promise<GoalMaxState | null> {
    const state = this.states.get(stateKey(projectPath, sessionId));
    return state ? clone(state) : null;
  }

  async save(state: GoalMaxState, expectedRevision: number | null, guard?: GoalMaxPublicationGuard): Promise<void> {
    const parsed = goalMaxStateSchema.parse(state);
    const key = stateKey(parsed.projectPath, parsed.sessionId);
    await guard?.prepare();
    const current = this.states.get(key);
    if ((current?.revision ?? null) !== expectedRevision) throw new Error('GoalMax snapshot changed before this mutation could commit.');
    if (parsed.revision !== (expectedRevision ?? 0) + 1) throw new Error('GoalMax snapshots must advance by exactly one revision.');
    guard?.validate();
    this.states.set(key, clone(parsed));
    guard?.published?.();
  }

  async saveBrief(projectPath: string, sessionId: string, goalId: string, brief: string): Promise<{ ref: string; hash: string }> {
    const hash = createHash('sha256').update(brief).digest('hex');
    const ref = `brief-${safeHash(goalId).slice(0, 16)}-${hash.slice(0, 16)}.txt`;
    this.briefs.set(`${stateKey(projectPath, sessionId)}\0${ref}`, brief);
    return { ref, hash };
  }

  async readBrief(goal: GoalMaxState): Promise<string> {
    return verifiedBrief(this.briefs.get(`${stateKey(goal.projectPath, goal.sessionId)}\0${goal.originalBriefRef}`), goal);
  }

  async archiveAndClear(state: GoalMaxState): Promise<void> {
    const key = stateKey(state.projectPath, state.sessionId);
    const current = this.states.get(key);
    if (!current || current.id !== state.id || current.revision !== state.revision) throw new Error('GoalMax snapshot changed before it could be cleared.');
    this.archives.push(clone(current));
    this.states.delete(key);
  }

  async deleteSession(projectPath: string, sessionId: string): Promise<void> {
    const key = stateKey(projectPath, sessionId);
    this.states.delete(key);
    for (const id of this.briefs.keys()) if (id.startsWith(`${key}\0`)) this.briefs.delete(id);
    for (let i = this.archives.length - 1; i >= 0; i--) {
      const state = this.archives[i]!;
      if (stateKey(state.projectPath, state.sessionId) === key) this.archives.splice(i, 1);
    }
  }
}

interface LogSink {
  write(level: 'info' | 'warn' | 'error', scope: string, message: string): void;
}

/** Atomic, revision-checked host-owned goal snapshots plus a bounded audit journal. */
export class GoalMaxRepository implements GoalMaxPersistence {
  private readonly queues = new Map<string, Promise<void>>();
  private readonly revisions = new Map<string, number | null>();

  constructor(
    private readonly logs: LogSink,
    private readonly dataRoot = process.env.FATE_GUI_DATA_DIR
      ? path.join(path.resolve(process.env.FATE_GUI_DATA_DIR), 'goalmaxxing', 'v1')
      : path.join(os.homedir(), '.pi', 'fateGUI', 'goalmaxxing', 'v1'),
  ) {}

  async load(projectPath: string, sessionId: string): Promise<GoalMaxState | null> {
    const key = stateKey(projectPath, sessionId);
    await this.queues.get(key)?.catch(() => undefined);
    const state = await this.readCurrent(projectPath, sessionId);
    this.revisions.set(key, state?.revision ?? null);
    return state;
  }

  save(state: GoalMaxState, expectedRevision: number | null, guard?: GoalMaxPublicationGuard): Promise<void> {
    const parsed = goalMaxStateSchema.parse(state);
    const serialized = `${JSON.stringify(parsed)}\n`;
    if (Buffer.byteLength(serialized, 'utf8') > GOALMAX_MAX_SNAPSHOT_BYTES) return Promise.reject(new Error('GoalMax snapshot exceeds its size limit; the previous snapshot is preserved.'));
    return this.enqueue(parsed.projectPath, parsed.sessionId, async () => {
      const key = stateKey(parsed.projectPath, parsed.sessionId);
      const known = this.revisions.has(key)
        ? this.revisions.get(key)!
        : (await this.readCurrent(parsed.projectPath, parsed.sessionId))?.revision ?? null;
      if (known !== expectedRevision) throw new Error('GoalMax snapshot changed before this mutation could commit.');
      if (parsed.revision !== (expectedRevision ?? 0) + 1) throw new Error('GoalMax snapshots must advance by exactly one revision.');
      const directory = this.sessionDirectory(parsed.projectPath, parsed.sessionId);
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      await this.atomicWrite(path.join(directory, 'current.json'), serialized, guard && {
        prepare: () => guard.prepare(),
        validate: () => guard.validate(),
        published: () => {
          this.revisions.set(key, parsed.revision);
          guard.published?.();
        },
      });
      if (!guard) this.revisions.set(key, parsed.revision);
      await this.appendJournal(directory, {
        goalId: parsed.id,
        revision: parsed.revision,
        status: parsed.status,
        phase: parsed.phase,
        timestamp: parsed.updatedAt,
      });
    });
  }

  saveBrief(projectPath: string, sessionId: string, goalId: string, brief: string): Promise<{ ref: string; hash: string }> {
    return this.enqueue(projectPath, sessionId, async () => {
      const directory = this.sessionDirectory(projectPath, sessionId);
      const hash = createHash('sha256').update(brief).digest('hex');
      const ref = `brief-${safeHash(goalId).slice(0, 16)}-${hash.slice(0, 16)}.txt`;
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      await this.atomicWrite(path.join(directory, ref), brief);
      return { ref, hash };
    });
  }

  async readBrief(goal: GoalMaxState): Promise<string> {
    const ref = goal.originalBriefRef;
    if (!ref || !/^brief-[a-f0-9-]+\.txt$/u.test(ref)) throw new Error('Invalid original brief reference.');
    const filename = path.join(this.sessionDirectory(goal.projectPath, goal.sessionId), ref);
    const stat = await fs.lstat(filename);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > GOALMAX_BRIEF_LIMIT * 4) throw new Error('Saved source brief is unsafe or too large.');
    return verifiedBrief(await fs.readFile(filename, 'utf8'), goal);
  }

  archiveAndClear(state: GoalMaxState): Promise<void> {
    const parsed = goalMaxStateSchema.parse(state);
    return this.enqueue(parsed.projectPath, parsed.sessionId, async () => {
      const key = stateKey(parsed.projectPath, parsed.sessionId);
      const current = await this.readCurrent(parsed.projectPath, parsed.sessionId);
      if (!current || current.id !== parsed.id || current.revision !== parsed.revision) throw new Error('GoalMax snapshot changed before it could be cleared.');
      const directory = this.sessionDirectory(parsed.projectPath, parsed.sessionId);
      const archiveDirectory = path.join(directory, 'archive');
      await fs.mkdir(archiveDirectory, { recursive: true, mode: 0o700 });
      await this.atomicWrite(path.join(archiveDirectory, `${safeHash(parsed.id).slice(0, 24)}-${parsed.revision}.json`), `${JSON.stringify(parsed, null, 2)}\n`);
      const briefFiles = (await fs.readdir(directory)).filter((name) => /^brief-[0-9a-f-]+\.txt$/u.test(name));
      for (const name of briefFiles) {
        const source = path.join(directory, name);
        const destination = path.join(archiveDirectory, name);
        await fs.copyFile(source, destination).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
      await fs.rm(path.join(directory, 'current.json'), { force: true });
      this.revisions.set(key, null);
      await Promise.all(briefFiles.map((name) => fs.rm(path.join(directory, name), { force: true }).catch((error: unknown) => {
        this.logs.write('warn', 'goalmaxxing', `Archived goal brief cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
      })));
      await this.appendJournal(directory, { goalId: parsed.id, revision: parsed.revision, status: 'cleared', timestamp: Date.now() });
    });
  }

  deleteSession(projectPath: string, sessionId: string): Promise<void> {
    return this.enqueue(projectPath, sessionId, async () => {
      await fs.rm(this.sessionDirectory(projectPath, sessionId), { recursive: true, force: true });
      this.revisions.delete(stateKey(projectPath, sessionId));
    });
  }

  private enqueue<T>(projectPath: string, sessionId: string, operation: () => Promise<T>): Promise<T> {
    const key = stateKey(projectPath, sessionId);
    const previous = this.queues.get(key) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    const settled = result.then(() => undefined, () => undefined);
    this.queues.set(key, settled);
    void settled.finally(() => { if (this.queues.get(key) === settled) this.queues.delete(key); });
    return result;
  }

  private async readCurrent(projectPath: string, sessionId: string): Promise<GoalMaxState | null> {
    const target = path.join(this.sessionDirectory(projectPath, sessionId), 'current.json');
    let snapshotExists = false;
    try {
      const stat = await fs.stat(target);
      snapshotExists = true;
      if (!stat.isFile() || stat.size <= 0 || stat.size > GOALMAX_MAX_SNAPSHOT_BYTES) throw new Error('Saved GoalMax snapshot exceeds its size limit.');
      const state = migrateGoalMaxSnapshot(JSON.parse(await fs.readFile(target, 'utf8')));
      if (state.sessionId !== sessionId || !sameProjectPath(state.projectPath, projectPath)) throw new Error('Saved GoalMax snapshot identity does not match its session directory.');
      if (state.originalBriefRef || state.originalBriefHash) await this.readBrief(state);
      return state;
    } catch (error) {
      if (!snapshotExists && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      const message = `Saved goal state could not be restored; its files are preserved: ${error instanceof Error ? error.message : String(error)}`;
      this.logs.write('warn', 'goalmaxxing', message);
      throw new Error(message, { cause: error });
    }
  }

  private sessionDirectory(projectPath: string, sessionId: string): string {
    return path.join(this.dataRoot, safeHash(canonicalProjectPath(projectPath)).slice(0, 32), safeHash(sessionId).slice(0, 32));
  }

  private async atomicWrite(target: string, content: string, guard?: GoalMaxPublicationGuard): Promise<void> {
    const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
    let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
    try {
      handle = await fs.open(temporary, 'w', 0o600);
      await handle.writeFile(content, 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      if (guard) {
        await guard.prepare();
        guard.validate();
        renameSync(temporary, target);
        guard.published?.();
      } else await fs.rename(temporary, target);
    } catch (error) {
      await handle?.close().catch(() => undefined);
      await fs.rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  private async appendJournal(directory: string, event: Record<string, unknown>): Promise<void> {
    const target = path.join(directory, 'events.jsonl');
    try {
      await fs.appendFile(target, `${JSON.stringify(event)}\n`, { encoding: 'utf8', mode: 0o600 });
      const stat = await fs.stat(target);
      if (stat.size <= MAX_JOURNAL_BYTES) return;
      const lines = (await fs.readFile(target, 'utf8')).trimEnd().split('\n').slice(-MAX_JOURNAL_EVENTS);
      await this.atomicWrite(target, `${lines.join('\n')}\n`);
    } catch (error) {
      this.logs.write('warn', 'goalmaxxing', `Goal snapshot committed, but the audit journal could not be updated: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function sameProjectPath(left: string, right: string): boolean {
  return canonicalProjectPath(left) === canonicalProjectPath(right);
}

function safeHash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
