import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  mutationAttestationSchema,
  type AttestationQueryInput,
  type AttestationQueryResult,
  type MutationAttestation,
} from '../../../shared/contracts/mutationAttestation';
import type { AppLogService } from '../../logging/AppLogService';
import { replaceLedger, retentionTarget } from '../JsonlRetention';
import { pruneAttestations, projectPathHash } from './attestationRecord';

const DEFAULT_MAX_RECORDS = 4_096;
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
/** Age sweeps also run on this cadence, independent of count/byte triggers. */
const DEFAULT_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

export interface MutationAttestationLedgerOptions {
  maxRecords?: number;
  maxBytes?: number;
  maxAgeMs?: number;
  sweepIntervalMs?: number;
  /**
   * Electron instance/profile slot isolating concurrent --new-instance ledgers.
   * Slot 1 (the default) keeps the unsuffixed file for migration compatibility;
   * slots > 1 use a safe `.slot-N` suffix so concurrent processes never share one
   * per-project file (concurrent append+compaction would otherwise lose rows).
   */
  instanceSlot?: number;
}

/**
 * Per-project, logically append-only JSONL ledger of mutation attestations.
 * Bounded independently by records, bytes, and age with atomic compaction.
 * Corrupt lines are skipped with a warning, never throwing. File mode 0600 /
 * dir 0700 on POSIX. Stores only validated attestations (hashes + project-
 * relative paths + actor context); never content, diffs, commands, absolute
 * paths, or credentials.
 */
export class MutationAttestationLedger {
  private writeQueue: Promise<void> = Promise.resolve();
  private disposed = false;
  private readonly counts = new Map<string, number>();
  private readonly lastSweep = new Map<string, number>();
  private readonly maxRecords: number;
  private readonly maxBytes: number;
  private readonly maxAgeMs: number;
  private readonly sweepIntervalMs: number;
  private readonly instanceSlot: number;

  constructor(
    private readonly logs: AppLogService,
    private readonly dataRoot: string = process.env.FATE_GUI_DATA_DIR
      ? path.resolve(process.env.FATE_GUI_DATA_DIR)
      : path.join(os.homedir(), '.pi', 'fateGUI'),
    options: MutationAttestationLedgerOptions = {},
  ) {
    this.maxRecords = options.maxRecords ?? DEFAULT_MAX_RECORDS;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
    this.sweepIntervalMs = options.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS;
    if (options.instanceSlot !== undefined && (!Number.isSafeInteger(options.instanceSlot) || options.instanceSlot < 1)) {
      throw new Error('The attestation ledger instance slot must be a positive safe integer.');
    }
    this.instanceSlot = options.instanceSlot ?? 1;
  }

  /** Append a validated attestation, then compact if any bound or sweep is due. */
  record(attestation: MutationAttestation): Promise<void> {
    const parsed = mutationAttestationSchema.safeParse(attestation);
    if (!parsed.success) {
      this.logs.write('warn', 'attestations', 'Rejected an invalid mutation attestation.');
      return Promise.resolve();
    }
    const row = parsed.data;
    if (this.disposed) {
      this.logs.write('warn', 'attestations', 'Rejected an attestation recorded after disposal.');
      return Promise.resolve();
    }
    return this.enqueue(async () => {
      const hash = row.projectPathHash;
      const file = this.filePath(hash);
      await fs.mkdir(path.dirname(file), { recursive: true, mode: DIR_MODE });
      await this.enforceMode(path.dirname(file), DIR_MODE);
      // Establish the true count on first record for this project so count
      // enforcement survives restart without waiting for a byte-trigger.
      const initial = this.counts.has(hash) ? undefined : await this.readAll(hash);
      const separator = initial?.missingNewline ? '\n' : '';
      await fs.appendFile(file, `${separator}${JSON.stringify(row)}\n`, { mode: FILE_MODE });
      this.counts.set(hash, (initial?.rows.length ?? this.counts.get(hash) ?? 0) + 1);
      const stat = await fs.stat(file);
      await this.enforceMode(file, FILE_MODE, stat.mode);
      initial?.rows.push(row);
      await this.maybeCompact(hash, stat.size, initial);
    });
  }

  /** Read, validate, filter, and bound. Returns the most recent window in chronological order. */
  async query(input: AttestationQueryInput): Promise<AttestationQueryResult> {
    await this.writeQueue;
    const hash = projectPathHash(input.projectPath);
    const { rows } = await this.readAll(hash);
    // Enforce logical age on read too, so old rows do not reappear when no write
    // has triggered a sweep (for example after restart or read-only use).
    const cutoff = Date.now() - this.maxAgeMs;
    const fresh = rows.filter((row) => row.recordedAt >= cutoff);
    const prefix = input.pathPrefix ? input.pathPrefix.replace(/\/+$/, '') : '';
    const matching = prefix ? fresh.filter((row) => row.path === prefix || row.path.startsWith(`${prefix}/`)) : fresh;
    const truncated = matching.length > input.limit;
    const window = truncated ? matching.slice(matching.length - input.limit) : matching;
    return { rows: window, truncated };
  }

  /** Resolve all queued writes. */
  flush(): Promise<void> {
    return this.writeQueue;
  }

  dispose(): void {
    this.disposed = true;
  }

  private filePath(hash: string): string {
    // Slot 1 keeps the unsuffixed file (migration compatibility); slots > 1 use
    // a safe `.slot-N` suffix so concurrent --new-instance processes isolate.
    const suffix = this.instanceSlot > 1 ? `.slot-${this.instanceSlot}` : '';
    return path.join(this.dataRoot, 'attestations', `${hash}${suffix}.jsonl`);
  }

  private async readAll(hash: string) {
    const file = this.filePath(hash);
    let content: string;
    try {
      content = await fs.readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') content = '';
      else throw error;
    }
    let corrupt = false;
    const rows: MutationAttestation[] = [];
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let json: unknown;
      try {
        json = JSON.parse(trimmed);
      } catch {
        corrupt = true;
        this.logs.write('warn', 'attestations', 'Skipped a corrupt mutation attestation line.');
        continue;
      }
      const parsed = mutationAttestationSchema.safeParse(json);
      if (parsed.success) rows.push(parsed.data);
      else {
        corrupt = true;
        this.logs.write('warn', 'attestations', 'Skipped an invalid mutation attestation line.');
      }
    }
    return { rows, corrupt, missingNewline: content.length > 0 && !content.endsWith('\n') };
  }

  private async maybeCompact(hash: string, size: number, initial?: { rows: MutationAttestation[]; corrupt: boolean }): Promise<void> {
    const sizeOver = size > this.maxBytes;
    const countOver = (this.counts.get(hash) ?? 0) > this.maxRecords;
    const now = Date.now();
    const sweepDue = !this.lastSweep.has(hash) || now - this.lastSweep.get(hash)! >= this.sweepIntervalMs;
    if (!countOver && !sizeOver && !sweepDue) return;
    const { rows, corrupt } = initial ?? await this.readAll(hash);
    if (!countOver && !sizeOver && !corrupt && rows.every((row) => row.recordedAt >= now - this.maxAgeMs)) {
      this.lastSweep.set(hash, now);
      return;
    }
    const kept = pruneAttestations(rows, now, {
      maxRecords: retentionTarget(this.maxRecords, countOver),
      maxBytes: retentionTarget(this.maxBytes, sizeOver),
      maxAgeMs: this.maxAgeMs,
    });
    const text = kept.length ? `${kept.map((row) => JSON.stringify(row)).join('\n')}\n` : '';
    await replaceLedger(this.filePath(hash), text);
    this.counts.set(hash, kept.length);
    this.lastSweep.set(hash, now);
  }

  /** Tighten pre-existing files without changing metadata on every append. */
  private async enforceMode(target: string, mode: number, existing?: number): Promise<void> {
    if (process.platform === 'win32') return;
    if (((existing ?? (await fs.stat(target)).mode) & 0o7777) === mode) return;
    await fs.chmod(target, mode);
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const queued = this.writeQueue.then(async () => operation());
    this.writeQueue = queued.catch(() => undefined);
    return queued;
  }
}
