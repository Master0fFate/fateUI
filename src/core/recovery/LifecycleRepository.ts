import { isUtf8 } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { checkoutFactsSchema, type CheckoutFacts } from './GoalReviewFacts';
import { type BigIntStats, constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const id = z.string().min(1).max(500).regex(/^[^\x00-\x1f\x7f]+$/u);
const referenceSchema = z.object({
  projectPath: id, sessionId: id,
  workspaceId: id.optional(), teamId: id.optional(), nodeId: id.optional(), goalId: id.optional(), taskId: id.optional(),
  requestId: id.optional(), principalId: id.optional(), runId: id.optional(),
  worktree: z.object({ path: id, parentPath: id, branch: id, baseCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u), commonDirectory: id }).strict().optional(),
}).strict();
const recordSchema = z.object({
  version: z.literal(1), id, reference: referenceSchema, status: z.enum(['running', 'paused', 'draft', 'interrupted', 'unknown', 'completed', 'failed']),
  checkpoint: z.boolean(), at: z.number().int().nonnegative().safe(),
}).strict();
export type LifecycleRecord = z.infer<typeof recordSchema>;
export type LifecycleReference = LifecycleRecord['reference'];
export type LifecycleStatus = LifecycleRecord['status'];
export type LifecycleRead = { records: LifecycleRecord[]; health: 'ok' | 'partial-tail' | 'corrupt-interior' | 'unavailable' };
// R1 ACKs from unaccepted candidates are not authorization. The v2 filename
// keeps them intact for inspection, but recovery reads only v2 staged ACKs.
const reviewAckSchema = z.object({ version: z.literal(2), outcome: z.literal('unknown-reviewed'),
  stage: z.enum(['prepared', 'committed']),
  projectPath: id, sessionId: id, goalId: id, goalRevision: z.number().int().positive().safe(),
  principalId: id, checkout: checkoutFactsSchema, at: z.number().int().nonnegative().safe(),
}).strict();
export type GoalReviewAck = z.infer<typeof reviewAckSchema>;
const sessionReviewSchema = z.object({ version: z.literal(1), projectPath: id, sessionId: id,
  recordIds: z.array(id).min(1).max(512), principalId: id, at: z.number().int().nonnegative().safe(),
}).strict();
export type SessionReviewAck = z.infer<typeof sessionReviewSchema>;
export class LifecycleStorageError extends Error {
  constructor(message: string, options?: { cause?: unknown }) { super(message, options); this.name = 'LifecycleStorageError'; }
}
const MAX_SESSION_REVIEW_BYTES = 64 * 1024;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_RECORDS = 512;
const MAX_LINE = 4096;
const CHUNK_SIZE = 64 * 1024;

// The index belongs to the single profile writer. Keep no journal payloads
// between appends. Full reads and compaction always validate the actual bytes.
// Bound the cache even when a profile has many long paths or task IDs.
const MAX_SETTLED_KEYS = 16_384;

interface AppendIndex {
  stamp: BigIntStats;
  rows: number;
  settled: Set<string>;
}

function executionKey(ref: LifecycleReference): string {
  return JSON.stringify([ref.projectPath, ref.sessionId, ref.runId, ref.teamId, ref.nodeId, ref.goalId, ref.taskId, ref.requestId]);
}

function settledKey(ref: LifecycleReference): string {
  return createHash('sha256').update(executionKey(ref)).digest('base64url');
}

function indexStatus(settled: Set<string>, row: LifecycleRecord): void {
  if (row.status === 'completed' || row.status === 'failed') settled.add(settledKey(row.reference));
  else if (settled.size) settled.delete(settledKey(row.reference));
}

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.isFile() && b.isFile() && a.ino === b.ino && a.dev === b.dev && a.size === b.size
    && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.birthtimeNs === b.birthtimeNs;
}

/** Single profile owner only. A projection, not a Team/Goal/Pi event log. Never repair
 * an uncertain file automatically. Complete lines survive a partial tail; corrupt
 * interior is a separate operator error. No conversation, draft text or key fields. */
export class LifecycleRepository {
  private tail: Promise<void> = Promise.resolve();
  private index: AppendIndex | undefined;
  private cold = true;
  private byteTrigger: number;
  private recordTrigger: number;
  constructor(private readonly root: string, private readonly maxBytes = MAX_BYTES, private readonly maxRecords = MAX_RECORDS) {
    if (!path.isAbsolute(root) || !Number.isSafeInteger(maxBytes) || maxBytes < MAX_LINE
      || maxBytes > MAX_BYTES || !Number.isSafeInteger(maxRecords) || maxRecords < 1 || maxRecords > MAX_RECORDS) throw new Error('Invalid lifecycle storage bounds.');
    this.byteTrigger = maxBytes;
    this.recordTrigger = maxRecords;
  }
  private get file(): string { return path.join(this.root, 'status-v1.jsonl'); }
  private async syncDirectory(): Promise<void> {
    try {
      const dir = await fs.open(this.root, 'r');
      try { await dir.sync(); } finally { await dir.close(); }
    } catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EINVAL', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
  }
  private reviewFile(projectPath: string, sessionId: string, goalId: string, revision: number, checkout: CheckoutFacts): string {
    const hash = createHash('sha256').update(JSON.stringify([projectPath, sessionId, goalId, revision, checkout])).digest('hex');
    return path.join(this.root, `review-v2-${hash}.json`);
  }
  private sessionReviewFile(projectPath: string, sessionId: string): string {
    return path.join(this.root, `session-review-v1-${createHash('sha256').update(JSON.stringify([projectPath, sessionId])).digest('hex')}.json`);
  }
  async readSessionReview(projectPath: string, sessionId: string): Promise<SessionReviewAck | null> {
    await this.tail;
    try {
      const text = await fs.readFile(this.sessionReviewFile(projectPath, sessionId), 'utf8');
      if (Buffer.byteLength(text) > MAX_SESSION_REVIEW_BYTES) throw new Error('Session review exceeds its size limit.');
      const ack = sessionReviewSchema.parse(JSON.parse(text));
      if (ack.projectPath !== projectPath || ack.sessionId !== sessionId) throw new Error('Session review identity mismatch.');
      return ack;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new Error('STORAGE_UNAVAILABLE: saved session review is invalid or unavailable.', { cause: error });
    }
  }
  async saveSessionReview(input: Omit<SessionReviewAck, 'version' | 'at'>): Promise<SessionReviewAck> {
    const result = this.tail.then(async () => {
      const ack = sessionReviewSchema.parse({ ...input, version: 1, at: Date.now() });
      const text = `${JSON.stringify(ack)}\n`;
      if (Buffer.byteLength(text) > MAX_SESSION_REVIEW_BYTES) throw new Error('STORAGE_UNAVAILABLE: session review exceeds its size limit.');
      const target = this.sessionReviewFile(ack.projectPath, ack.sessionId);
      const temporary = `${target}.${randomUUID()}.tmp`;
      try {
        await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
        const handle = await fs.open(temporary, 'wx', 0o600);
        try { await handle.writeFile(text, 'utf8'); await handle.sync(); } finally { await handle.close(); }
        await fs.rename(temporary, target);
        return ack;
      } catch (error) { throw new Error('STORAGE_UNAVAILABLE: session review could not be saved.', { cause: error }); }
      finally { await fs.rm(temporary, { force: true }).catch(() => undefined); }
    });
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
  async readGoalReview(projectPath: string, sessionId: string, goalId: string, revision: number, checkout: CheckoutFacts): Promise<GoalReviewAck | null> {
    await this.tail;
    return this.readReviewFile(projectPath, sessionId, goalId, revision, checkout);
  }
  private async readReviewFile(projectPath: string, sessionId: string, goalId: string, revision: number,
    checkout: CheckoutFacts): Promise<GoalReviewAck | null> {
    const target = this.reviewFile(projectPath, sessionId, goalId, revision, checkout);
    try {
      const item = await fs.lstat(target);
      if (!item.isFile() || item.size > MAX_LINE || item.size < 1) throw new Error('Invalid review acknowledgement.');
      const file = await fs.open(target, 'r');
      try {
        const bytes = Buffer.alloc(MAX_LINE + 1);
        const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
        if (bytesRead !== item.size || (await file.stat()).size !== item.size) throw new Error('Review acknowledgement changed during read.');
        const ack = reviewAckSchema.parse(JSON.parse(bytes.toString('utf8', 0, bytesRead)));
        if (ack.projectPath !== projectPath || ack.sessionId !== sessionId || ack.goalId !== goalId || ack.goalRevision !== revision
          || JSON.stringify(ack.checkout) !== JSON.stringify(checkoutFactsSchema.parse(checkout))) throw new Error('Review acknowledgement identity mismatch.');
        return ack;
      } finally { await file.close(); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new Error('STORAGE_UNAVAILABLE: saved recovery review is invalid or unavailable.', { cause: error });
    }
  }
  async saveGoalReview(input: Omit<GoalReviewAck, 'version' | 'outcome' | 'at'> & { checkout: CheckoutFacts }): Promise<GoalReviewAck> {
    const result = this.tail.then(async () => {
      if ((await this.inspect()).health !== 'ok') throw new Error('STORAGE_UNAVAILABLE: lifecycle index needs operator review.');
      const ack = reviewAckSchema.parse({ ...input, version: 2, outcome: 'unknown-reviewed', at: Date.now() });
      const text = `${JSON.stringify(ack)}\n`;
      if (Buffer.byteLength(text) > MAX_LINE) throw new Error('STORAGE_UNAVAILABLE: recovery review exceeds its size limit.');
      const target = this.reviewFile(ack.projectPath, ack.sessionId, ack.goalId, ack.goalRevision, ack.checkout);
      const temporary = `${target}.${randomUUID()}.tmp`;
      try {
        if (ack.stage === 'committed') {
          const prepared = await this.readReviewFile(ack.projectPath, ack.sessionId, ack.goalId, ack.goalRevision, ack.checkout);
          if (!prepared || prepared.stage !== 'prepared' || prepared.principalId !== ack.principalId)
            throw new Error('A matching prepared review must precede commit.');
        }
        await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
        const directory = await fs.opendir(this.root);
        let count = 0, visited = 0;
        for await (const entry of directory) {
          if (++visited > this.maxRecords * 2 + 64) throw new Error('Review directory exceeds its scan limit.');
          if (entry.name.startsWith('review-') && entry.name.endsWith('.json') && ++count > this.maxRecords) throw new Error('Review quota reached.');
        }
        if (count >= this.maxRecords && !(await fs.lstat(target).then((item) => item.isFile(), () => false))) throw new Error('Review quota reached.');
        const handle = await fs.open(temporary, 'wx', 0o600);
        try { await handle.writeFile(text, 'utf8'); await handle.sync(); } finally { await handle.close(); }
        // Preparation must survive a restart before the final checks begin.
        // Commit has no fallible work after publication: power loss may leave
        // committed or revert it to the already durable prepared state.
        if (ack.stage === 'committed') await this.syncDirectory();
        await fs.rename(temporary, target);
        if (ack.stage === 'prepared') await this.syncDirectory();
        return ack;
      } catch (error) { throw new Error('STORAGE_UNAVAILABLE: recovery review could not be saved.', { cause: error }); }
      finally { await fs.rm(temporary, { force: true }).catch(() => undefined); }
    });
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
  private async inspect(): Promise<LifecycleRead> {
    let handle: Awaited<ReturnType<typeof fs.open>>;
    try {
      const item = await fs.lstat(this.file);
      if (!item.isFile()) return { records: [], health: 'unavailable' };
      handle = await fs.open(this.file, 'r');
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { records: [], health: 'unavailable' };
      try {
        const root = await fs.lstat(this.root);
        return { records: [], health: root.isDirectory() ? 'ok' : 'unavailable' };
      } catch (rootError) {
        return { records: [], health: (rootError as NodeJS.ErrnoException).code === 'ENOENT' ? 'ok' : 'unavailable' };
      }
    }
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || !Number.isSafeInteger(stat.size)) return { records: [], health: 'unavailable' };
      const chunk = Buffer.alloc(CHUNK_SIZE);
      const line = Buffer.alloc(MAX_LINE);
      const records: LifecycleRecord[] = [];
      let position = 0, length = 0;
      let corrupt = false, oversized = false;
      while (position < stat.size) {
        const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, stat.size - position), position);
        if (bytesRead === 0) return { records: [], health: 'unavailable' };
        position += bytesRead;
        for (let offset = 0; offset < bytesRead; offset++) {
          if (chunk[offset] === 10) {
            if (!corrupt) {
              if (oversized || length === 0 || !isUtf8(line.subarray(0, length))) corrupt = true;
              else {
                try { records.push(recordSchema.parse(JSON.parse(line.toString('utf8', 0, length)))); }
                catch { corrupt = true; }
              }
            }
            length = 0;
            oversized = false;
          } else if (length < MAX_LINE) line[length++] = chunk[offset]!;
          else oversized = true;
        }
      }
      if ((await handle.stat()).size !== stat.size) return { records: [], health: 'unavailable' };
      if (corrupt || oversized) return { records, health: 'corrupt-interior' };
      return { records, health: length > 0 ? 'partial-tail' : 'ok' };
    } catch { return { records: [], health: 'unavailable' }; }
    finally { await handle.close(); }
  }
  async read(): Promise<LifecycleRead> {
    await this.tail;
    this.index = undefined;
    return this.inspect();
  }

  private async stamp(): Promise<BigIntStats | undefined> {
    try {
      const current = await fs.lstat(this.file, { bigint: true });
      if (!current.isFile() || current.size > Number.MAX_SAFE_INTEGER) throw new Error('Invalid journal file.');
      return current;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw new LifecycleStorageError('STORAGE_UNAVAILABLE: lifecycle stat failed.', { cause: error });
    }
  }

  // A new process forgets the headroom reserved after compaction. Avoid
  // rewriting the same irreducible history on the first append of every boot.
  private restoreLimits(records: LifecycleRecord[], size: number): void {
    if (!this.cold) return;
    this.cold = false;
    if (records.length <= this.maxRecords && size <= this.maxBytes) return;
    const kept = compactRecords(records);
    if (kept.length > this.maxRecords) this.recordTrigger = kept.length * 2;
    if (size > this.maxBytes) {
      const live = kept.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item)) + 1, 0);
      if (live > this.maxBytes) this.byteTrigger = live * 2;
    }
  }

  private async appendLine(line: string, expected: BigIntStats | undefined, bytes: number): Promise<BigIntStats> {
    try {
      if (!expected) await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
      const flags = expected ? constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0) : 'ax';
      const handle = await fs.open(this.file, flags, 0o600);
      try {
        if (expected && !sameFile(expected, await handle.stat({ bigint: true }))) throw new Error('Journal changed before append.');
        await handle.writeFile(line, 'utf8');
        await handle.sync();
        const stamp = await handle.stat({ bigint: true });
        if (stamp.size !== (expected?.size ?? 0n) + BigInt(bytes)) throw new Error('Journal changed during append.');
        return stamp;
      } finally { await handle.close(); }
    } catch (error) {
      throw new LifecycleStorageError('STORAGE_UNAVAILABLE: lifecycle write failed; prior records retained.', { cause: error });
    }
  }

  /** Refuse all writes after any failed health check. External changes, a
   * failed sync, a restart or an overflow require a fresh validation pass. */
  append(reference: LifecycleReference, status: LifecycleStatus, checkpoint = false, at = Date.now()): Promise<LifecycleRecord> {
    const result = this.tail.then(async () => {
      const record = recordSchema.parse({ version: 1, id: randomUUID(), reference, status, checkpoint, at });
      const line = `${JSON.stringify(record)}\n`;
      const bytes = Buffer.byteLength(line);
      if (bytes > MAX_LINE) throw new LifecycleStorageError('STORAGE_UNAVAILABLE: lifecycle record exceeds its limit.');
      const cached = this.index;
      this.index = undefined;
      const expected = await this.stamp();
      const size = Number(expected?.size ?? 0n);
      const overflow = (rows: number) => rows >= this.recordTrigger || size > this.byteTrigger - bytes;
      let rows: number, settled: Set<string>, records: LifecycleRecord[] | undefined;
      if (cached && expected && sameFile(cached.stamp, expected) && !overflow(cached.rows)) {
        ({ rows, settled } = cached);
      } else {
        const current = await this.inspect();
        if (current.health !== 'ok') throw new LifecycleStorageError(`STORAGE_UNAVAILABLE: lifecycle ${current.health}.`);
        records = current.records;
        this.restoreLimits(records, size);
        rows = records.length;
        settled = new Set();
        for (const row of records) indexStatus(settled, row);
      }
      if (status === 'running' && settled.has(settledKey(record.reference))) {
        throw new Error('A settled lifecycle reference cannot restart; use a new execution identity.');
      }
      if (records && overflow(rows)) {
        const actual = await this.stamp();
        if (!expected || !actual || !sameFile(expected, actual)) throw new LifecycleStorageError('STORAGE_UNAVAILABLE: lifecycle changed during validation.');
        await this.compact([...records, record]);
        return record;
      }
      const stamp = await this.appendLine(line, expected, bytes);
      indexStatus(settled, record);
      // A file system with only coarse timestamps cannot safely reuse a stamp.
      if (stamp.ino !== 0n && stamp.ctimeNs !== 0n && stamp.mtimeNs % 1_000_000n !== 0n && settled.size <= MAX_SETTLED_KEYS) {
        this.index = { stamp, rows: rows + 1, settled };
      }
      return record;
    });
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }
  private async compact(records: readonly LifecycleRecord[]): Promise<void> {
    const kept = compactRecords(records);
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    let bytes = 0;
    try {
      await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
      const handle = await fs.open(temporary, 'wx', 0o600);
      try {
        let batch = '', batchBytes = 0;
        for (const record of kept) {
          const line = `${JSON.stringify(record)}\n`;
          const lineBytes = Buffer.byteLength(line);
          if (batchBytes + lineBytes > CHUNK_SIZE && batchBytes > 0) {
            await handle.writeFile(batch, 'utf8');
            batch = '';
            batchBytes = 0;
          }
          batch += line;
          batchBytes += lineBytes;
          bytes += lineBytes;
        }
        if (batchBytes > 0) await handle.writeFile(batch, 'utf8');
        await handle.sync();
      } finally { await handle.close(); }
      await fs.rename(temporary, this.file);
      await this.syncDirectory();
      this.recordTrigger = Math.max(this.maxRecords, Math.min(Number.MAX_SAFE_INTEGER, kept.length * 2));
      this.byteTrigger = Math.max(this.maxBytes, Math.min(Number.MAX_SAFE_INTEGER, bytes * 2));
    } catch (error) { throw new LifecycleStorageError('STORAGE_UNAVAILABLE: lifecycle compaction failed; checkpoint durability uncertain.', { cause: error }); }
    finally { await fs.rm(temporary, { force: true }).catch(() => undefined); }
  }
}

function compactRecords(records: readonly LifecycleRecord[]): LifecycleRecord[] {
  const latest = new Map<string, LifecycleRecord>();
  for (const record of records) {
    const key = executionKey(record.reference);
    latest.delete(key);
    latest.set(key, record);
  }
  return [...latest.values()];
}
