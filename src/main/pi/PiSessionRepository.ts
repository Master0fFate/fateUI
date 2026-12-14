import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, writeFileSync } from 'node:fs';
import { lstat, open, opendir, readdir, realpath, rename, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
  CURRENT_SESSION_VERSION,
  getAgentDir,
  SessionManager,
  type AgentSession,
  type FileEntry,
  type SessionEntry,
  type SessionInfo,
  type SessionTreeNode,
} from '@earendil-works/pi-coding-agent';
import type { SessionBranch, SessionSummary } from '../../shared/contracts/ipc';
import type { SnapshotItem } from '../../shared/protocol/snapshots';
import { messageText } from './PiEventNormalizer';
import { agentTeamSchema, TEAM_CHECKPOINT_PRUNED, type AgentTeam } from '../../shared/contracts/multiAgent';
import { assertSessionFitsInMemory } from './multi-agent/TeamCheckpoints';
import { packedTeamBytes, unpackTeam } from './multi-agent/TeamCheckpointCodec';
import { OversizedRecordFields, readSessionSnapshot, SessionSnapshotLimitError, type SnapshotRecord } from './SessionSnapshotReader';
import { sessionProjectMatches } from './SessionProjectIdentity';
import { HYP3RC0D3_CUSTOM_TYPE, hyp3rc0d3EntryEnabled } from './context/Hyp3rc0d3';
import { MONITOR_REPLY_TYPE, monitorReplyContent } from './monitor/MonitorReply';

export interface MonitorSessionFile {
  path: string;
  dev: number;
  ino: number;
}

export interface SessionRepositorySource {
  /** `includeSearchText` is intentionally opt-in: normal sidebar loading must not scan every transcript. */
  list(cwd: string, includeSearchText?: boolean): Promise<SessionInfo[]>;
  rename(path: string, name: string): void;
  setHyp3rc0d3?(path: string, enabled: boolean): void;
  remove?(path: string): Promise<void>;
}

export function persistHyp3rc0d3Session(manager: SessionManager, enabled: boolean): void {
  const sessionFile = manager.getSessionFile();
  if (manager.isPersisted() && sessionFile && !existsSync(sessionFile)) {
    const header = manager.getHeader();
    if (!header) throw new Error('The session header is unavailable.');
    const leafId = manager.getLeafId();
    // Pi defers directory creation until a conversation is written. A mode
    // change can be the first explicit save, before any user message.
    mkdirSync(dirname(sessionFile), { recursive: true, mode: 0o700 });
    writeFileSync(sessionFile, serializeEntries([header, ...manager.getEntries()]), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    manager.setSessionFile(sessionFile);
    if (leafId) manager.branch(leafId);
    else manager.resetLeaf();
  }
  manager.appendCustomEntry(HYP3RC0D3_CUSTOM_TYPE, { version: 1, enabled });
}

export type ColdTeamRead =
  | { state: 'ok'; teams: ReadonlyMap<string, AgentTeam | null>; inactiveTeams?: AgentTeam[] }
  | { state: 'unknown'; reason: 'missing' | 'oversized' | 'partial-tail' | 'corrupt' | 'unavailable' };

export interface SessionSnapshot {
  summary: SessionSummary;
  hyp3rc0d3: boolean;
  /** Valid non-header JSONL entries: full for ordinary files, bounded projections for large files. */
  entries: readonly Record<string, unknown>[];
  /** The active root-to-leaf path: recent records are full; older records are projections. */
  branch: readonly Record<string, unknown>[];
  /** Non-destructive clipping notice for the cold UI, if any. */
  previewNotice?: string;
}

const sdkMutationSource: Omit<SessionRepositorySource, 'list'> = {
  rename: (sessionPath, name) => {
    assertSessionFitsInMemory(sessionPath);
    SessionManager.open(sessionPath).appendSessionInfo(name);
  },
  setHyp3rc0d3: (sessionPath, enabled) => {
    assertSessionFitsInMemory(sessionPath);
    persistHyp3rc0d3Session(SessionManager.open(sessionPath), enabled);
  },
  remove: (sessionPath) => rm(sessionPath),
};

/**
 * Absolute root that owns every project session directory. The Pi SDK stores
 * each project's sessions one level below this root, in a
 * `--<encoded project path>--` folder it derives deterministically. Every
 * delete must resolve to a direct `.jsonl` child of such a folder; anything
 * else is refused so a deletion can never escape the session store.
 */
export function defaultSessionsRoot(): string {
  return resolve(join(getAgentDir(), 'sessions'));
}

/**
 * Mirrors Pi's default directory encoding without creating a throwaway session.
 * Fate only calls this with an already canonical project path, so `resolve()`
 * has the same shape as Pi's public SessionManager path resolution.
 */
export function projectSessionDirectory(cwd: string, sessionsRoot = defaultSessionsRoot()): string {
  const resolvedCwd = resolve(cwd);
  const encoded = `--${resolvedCwd.replace(/^[/\\]/u, '').replace(/[/\\:]/gu, '-')}--`;
  return join(resolve(sessionsRoot), encoded);
}

/**
 * True when `sessionPath` is a direct `.jsonl` child of a project session
 * directory that lives directly under `sessionsRoot`. This is the only shape
 * the SDK ever produces for a listed session, and it is verified here so that
 * removal safety never depends on the listing source behaving.
 */
export function isSafeSessionPath(sessionsRoot: string, sessionPath: string): boolean {
  if (!sessionPath || sessionPath.includes('\0')) return false;
  const resolved = resolve(sessionPath);
  const parent = dirname(resolved);
  if (parent === resolved) return false; // a filesystem root
  if (dirname(parent) !== sessionsRoot) return false; // not a project session directory
  const name = basename(resolved);
  if (!name.endsWith('.jsonl')) return false;
  if (name === '.' || name === '..') return false;
  return true;
}

const FALLBACK_TITLE_LIMIT = 58;
const EXPLICIT_TITLE_LIMIT = 120;
const SERIALIZED_TITLE_LIMIT = 200;
const MAX_PROJECTED_BRANCHES = 5_000;
const MAX_BRANCH_NODES_VISITED = 50_000;
const MAX_CACHED_SESSIONS = 5_000;
const MAX_SESSION_SEARCH_TEXT = 64_000;
const MAX_SESSION_SEARCH_CACHE_CHARACTERS = 20_000_000;
const SESSION_CACHE_TTL_MS = 2_000;
const MAX_PROJECT_CACHE_ENTRIES = 4;
const SESSION_BRANCH_REWRITE_RETRIES = 2;
const MAX_SESSION_METADATA_PREFIX_BYTES = 256 * 1024;
const MAX_SESSION_METADATA_TAIL_BYTES = 128 * 1024;
const MAX_SESSION_METADATA_RECORD_BYTES = 4 * 1024 * 1024;
const SESSION_METADATA_READ_CHUNK_BYTES = 64 * 1024;
const MAX_COLD_TEAM_SCAN_BYTES = 1024 * 1024 * 1024;
const MAX_COLD_TEAM_RECORD_BYTES = 8 * 1024 * 1024;
const MAX_COLD_TEAM_RECORDS = 200_000;
const MAX_COLD_TEAM_INDEX_BYTES = 16 * 1024 * 1024;
const MAX_COLD_TEAM_RESULT_BYTES = 16 * 1024 * 1024;
const MAX_SESSION_BRANCH_REWRITE_BYTES = 32 * 1024 * 1024;
const MAX_SESSION_DISCOVERY_CONCURRENCY = 8;
const sessionEntryTypes = new Set(['message', 'thinking_level_change', 'model_change', 'usage', 'compaction', 'branch_summary', 'custom', 'custom_message', 'context_edit', 'label', 'session_info']);
const hiddenHistoryEntryTypes = new Set(['thinking_level_change', 'model_change', 'usage', 'branch_summary', 'custom', 'context_edit', 'label', 'session_info']);
// Keep the record buffer below 128 KiB while the bounded streaming field
// validator is live. The shared 64 KiB read chunk is not retained per record.
const MAX_HISTORY_RECORD_BUFFER_BYTES = 96 * 1024;
// A giant record may cross the ordinary page boundary, but may not turn one
// authenticated page request into an unbounded full-transcript scan.
const MAX_HISTORY_SCAN_BYTES = 8 * 1024 * 1024;
const MAX_HISTORY_SCAN_MS = 5_000;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseJsonRecord(line: string): JsonRecord | null {
  if (!line.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(line);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content.slice(0, MAX_SESSION_SEARCH_TEXT);
  if (!Array.isArray(content)) return '';
  let text = '';
  for (const part of content) {
    if (!isRecord(part) || part.type !== 'text' || typeof part.text !== 'string') continue;
    text += part.text;
    if (text.length >= MAX_SESSION_SEARCH_TEXT) return text.slice(0, MAX_SESSION_SEARCH_TEXT);
  }
  return text;
}

interface ScannedSessionMetadata {
  header: JsonRecord;
  name?: string;
  firstMessage: string;
  messageCount: number;
  lastActivityTime?: number;
  searchText: string;
}

// A V8 substring can retain the complete prompt (for instance, a pasted log)
// until the project is evicted. Copy only clipped previews into the catalog.
function previewPrefix(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const end = text.codePointAt(limit - 1)! > 0xffff ? limit - 1 : limit;
  return structuredClone(text.slice(0, end));
}

function absorbSessionEntry(metadata: ScannedSessionMetadata, entry: JsonRecord, includeSearchText: boolean): void {
  if (entry.type === 'session_info') {
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (name) metadata.name = previewPrefix(name, 500);
    else delete metadata.name;
    return;
  }
  if (entry.type !== 'message' || !isRecord(entry.message)) return;
  const message = entry.message;
  const role = message.role;
  if (role !== 'user' && role !== 'assistant') return;
  const timestamp = typeof message.timestamp === 'number'
    ? message.timestamp
    : typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
  if (Number.isFinite(timestamp) && Math.abs(timestamp) <= 8.64e15) {
    metadata.lastActivityTime = Math.max(metadata.lastActivityTime ?? Number.NEGATIVE_INFINITY, timestamp);
  }
  const text = textFromContent(message.content);
  if (text) metadata.messageCount += 1;
  if (role === 'user' && !metadata.firstMessage && text) metadata.firstMessage = previewPrefix(text, 2_000);
  if (includeSearchText && text && metadata.searchText.length < MAX_SESSION_SEARCH_TEXT) {
    const separator = metadata.searchText ? '\n' : '';
    metadata.searchText += `${separator}${text}`.slice(0, MAX_SESSION_SEARCH_TEXT - metadata.searchText.length);
  }
}

function parseMetadataHeader(source: string): { header: JsonRecord; end: number } | null {
  for (let start = 0; start < source.length;) {
    const newline = source.indexOf('\n', start);
    const end = newline === -1 ? source.length : newline;
    const header = parseJsonRecord(source.slice(start, end));
    if (header) return header.type === 'session' && typeof header.id === 'string' && header.id
      ? { header, end: newline === -1 ? end : end + 1 } : null;
    start = end + 1;
  }
  return null;
}

function parseMetadataLines(source: string, metadata: ScannedSessionMetadata, includeSearchText: boolean, discardFirstPartialLine = false): void {
  const lines = source.split('\n'); // JSON accepts a trailing CR.
  for (let index = discardFirstPartialLine ? 1 : 0; index < lines.length; index++) {
    const line = lines[index]!;
    // Only user/assistant messages and session_info affect this projection.
    // Keep the parser for escaped JSON keys and values, including roles.
    if (line.length > 1024 && !line.includes('"assistant"') && !line.includes('"user"') && !mayContainSessionInfo(line)) continue;
    const entry = parseJsonRecord(line);
    if (entry) absorbSessionEntry(metadata, entry, includeSearchText);
  }
}

function mayContainSessionInfo(source: string): boolean {
  return source.includes('"session_info"') || source.includes('\\u');
}

async function readFileRange(handle: FileHandle, position: number, length: number): Promise<string> {
  const buffer = Buffer.allocUnsafe(length);
  for (let received = 0; received < length;) {
    const { bytesRead } = await handle.read(buffer, received, length - received, position + received);
    if (!bytesRead) throw new Error('The saved session changed during the read.');
    received += bytesRead;
  }
  return buffer.toString('utf8');
}

interface RecoveredSessionMetadata {
  metadata: ScannedSessionMetadata;
  complete: boolean;
}

type ScannedSessionRecord = { entry: JsonRecord | null; offset: number; length: number; projected: boolean; blank: boolean; terminated: boolean };

async function scanSessionRecords<T>(handle: FileHandle, size: number, parseLimit: number, consume: (line: ScannedSessionRecord) => T | undefined): Promise<T | undefined> {
  let offset = 0;
  let parts: Buffer[] = [];
  let length = 0;
  let oversized: OversizedRecordFields | null = null;
  const append = (bytes: Buffer, keepAcrossReads: boolean) => {
    length += bytes.length;
    if (oversized) oversized.write(bytes);
    else if (length <= parseLimit) parts.push(keepAcrossReads ? Buffer.from(bytes) : bytes);
    else {
      oversized = new OversizedRecordFields();
      for (const part of parts) oversized.write(part);
      oversized.write(bytes);
      parts = [];
    }
  };
  const finish = (terminated: boolean, decoded?: string) => {
    const text = oversized ? '' : decoded ?? (parts.length === 1 ? parts[0]! : Buffer.concat(parts, length)).toString('utf8');
    const entry = oversized ? oversized.finish() : parseJsonRecord(text);
    const result = consume({ entry, offset, length, projected: oversized !== null, blank: !entry && !oversized && !text.trim(), terminated });
    offset += length + 1;
    parts = [];
    length = 0;
    oversized = null;
    return result;
  };
  const buffer = Buffer.allocUnsafe(SESSION_METADATA_READ_CHUNK_BYTES);
  for (let position = 0; position < size;) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - position), position);
    if (!bytesRead) throw new Error('The saved session changed during the scan.');
    const chunk = buffer.subarray(0, bytesRead);
    let start = 0;
    for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, start)) {
      let result: T | undefined;
      if (length === 0 && end - start <= parseLimit) {
        length = end - start;
        result = finish(true, chunk.toString('utf8', start, end));
      } else {
        if (end > start) append(chunk.subarray(start, end), false);
        result = finish(true);
      }
      if (result !== undefined) return result;
      start = end + 1;
    }
    if (start < bytesRead) append(chunk.subarray(start), position + bytesRead < size);
    position += bytesRead;
  }
  return length ? finish(false) : undefined;
}

async function recoverSessionMetadata(handle: FileHandle, size: number, expectedHeader: JsonRecord, cwd: string): Promise<RecoveredSessionMetadata | null> {
  const metadata: ScannedSessionMetadata = { header: {}, firstMessage: '', messageCount: 0, searchText: '' };
  let headerSeen = false;
  let complete = true;
  const invalid = await scanSessionRecords(handle, size, MAX_SESSION_METADATA_RECORD_BYTES, ({ entry, length, projected }) => {
    if (!entry) {
      if (length > 0) complete = false;
      return;
    }
    if (!headerSeen) {
      if (projected || entry.type !== 'session' || entry.id !== expectedHeader.id || !sessionProjectMatches(entry.cwd, cwd)) return true;
      metadata.header = {
        type: 'session', id: entry.id, cwd: resolve(cwd),
        ...(typeof entry.timestamp === 'string' ? { timestamp: entry.timestamp } : {}),
        ...(typeof entry.parentSession === 'string' ? { parentSession: entry.parentSession } : {}),
      };
      headerSeen = true;
      return;
    }
    if (typeof entry.id !== 'string' || !entry.id || (entry.parentId !== null && typeof entry.parentId !== 'string')
      || typeof entry.type !== 'string' || !sessionEntryTypes.has(entry.type)) return;
    if (projected && entry.type === 'message' && (entry.messageRole === 'user' || entry.messageRole === 'assistant')) {
      metadata.messageCount += 1;
      const timestamp = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
      if (Number.isFinite(timestamp) && Math.abs(timestamp) <= 8.64e15) {
        metadata.lastActivityTime = Math.max(metadata.lastActivityTime ?? Number.NEGATIVE_INFINITY, timestamp);
      }
    } else absorbSessionEntry(metadata, entry, true);
  });
  return !invalid && headerSeen ? { metadata, complete } : null;
}

function coldTeamEvent(entry: JsonRecord, sessionId: string, indexOnly = false) {
  const event = entry.data;
  if (entry.type !== 'custom' || entry.customType !== 'fate-agent-team-event' || !isRecord(event)
    || event.kind !== 'fate-agent-team-event' || event.version !== 1 || typeof event.teamId !== 'string'
    || !Number.isSafeInteger(event.sequence) || !isRecord(event.payload)) return null;
  let team: AgentTeam | null = null;
  const bytes = packedTeamBytes(event.payload.team);
  if (!Number.isFinite(bytes)) return null;
  const snapshot = event.type !== 'team.deleted' && event.type !== TEAM_CHECKPOINT_PRUNED && event.type !== 'node.delete-applied';
  if (snapshot && !(indexOnly && bytes)) {
    const parsed = agentTeamSchema.safeParse(unpackTeam(event.payload.team));
    if (!parsed.success || parsed.data.id !== event.teamId || parsed.data.rootSessionId !== sessionId) return null;
    team = parsed.data;
  }
  return { teamId: event.teamId, sequence: event.sequence as number, team, bytes, snapshot, applied: event.type === 'node.delete-applied' };
}

interface ColdTeamIndexEntry {
  parentId: string | null;
  event?: { teamId: string; sequence: number; snapshot: { offset: number; length: number; bytes: number } | null };
}

function copyIndexId(id: string): string {
  return Buffer.from(id, 'utf16le').toString('utf16le');
}

async function scanColdTeams(handle: FileHandle, size: number, cwd: string, sessionId: string, allBranches: boolean): Promise<ColdTeamRead> {
  // A chat owns its entire fork tree. Index branch tips only for explicit
  // deletion. Ordinary readers must never surface an inactive branch.
  const tips = allBranches ? new Set<string>() : undefined;
  const entries = new Map<string, ColdTeamIndexEntry>();
  let leaf: string | null = null;
  let indexBytes = 0;
  let records = 0;
  let trailingBlank = false;
  const rejected = await scanSessionRecords<ColdTeamRead>(handle, size, MAX_COLD_TEAM_RECORD_BYTES, ({ entry, offset, length, projected, blank, terminated }) => {
    if (!terminated) return { state: 'unknown', reason: length >= MAX_COLD_TEAM_RECORD_BYTES ? 'oversized' : 'partial-tail' };
    if (offset === 0) {
      if (projected) return { state: 'unknown', reason: 'oversized' };
      if (entry?.type !== 'session' || entry.id !== sessionId || !sessionProjectMatches(entry.cwd, cwd)) return { state: 'unknown', reason: 'corrupt' };
      return;
    }
    if (++records > MAX_COLD_TEAM_RECORDS) return { state: 'unknown', reason: 'oversized' };
    if (blank) { trailingBlank = true; return; }
    if (trailingBlank || !entry || typeof entry.id !== 'string' || !entry.id || entries.has(entry.id)
      || (entry.parentId !== null && typeof entry.parentId !== 'string')) return { state: 'unknown', reason: 'corrupt' };
    indexBytes += 2 * (entry.id.length + (entry.parentId?.length ?? 0));
    if (indexBytes > MAX_COLD_TEAM_INDEX_BYTES) return { state: 'unknown', reason: 'oversized' };
    const node: ColdTeamIndexEntry = { parentId: entry.parentId === null ? null : copyIndexId(entry.parentId) };
    if (entry.type === 'custom' && entry.customType === 'fate-agent-team-event') {
      if (projected) return { state: 'unknown', reason: 'oversized' };
      const event = coldTeamEvent(entry, sessionId, true);
      if (!event) return { state: 'unknown', reason: 'corrupt' };
      indexBytes += 2 * event.teamId.length;
      if (indexBytes > MAX_COLD_TEAM_INDEX_BYTES) return { state: 'unknown', reason: 'oversized' };
      if (!event.applied) node.event = { teamId: copyIndexId(event.teamId), sequence: event.sequence, snapshot: event.snapshot ? { offset, length, bytes: event.bytes } : null };
    }
    leaf = copyIndexId(entry.id);
    if (tips && node.parentId !== null) {
      if (!entries.has(node.parentId)) return { state: 'unknown', reason: 'corrupt' };
      tips.delete(node.parentId);
    }
    tips?.add(leaf);
    entries.set(leaf, node);
  });
  if (rejected !== undefined) return rejected;
  const teams = new Map<string, AgentTeam | null>();
  const inactiveTeams: AgentTeam[] = [];
  let resultBytes = 0;
  if (leaf !== null) tips?.delete(leaf);
  // Walk shared ancestors only once. The active branch always gets first
  // choice. All forks share one bounded index and one expansion budget.
  for (const tip of [leaf, ...(tips ?? [])]) {
    const sequences = new Map<string, number>();
    let cursor = tip;
    while (cursor !== null) {
      const node = entries.get(cursor);
      if (!node) {
        if (tip !== leaf) break; // Parent links already verified in the forward pass.
        return { state: 'unknown', reason: 'corrupt' };
      }
      entries.delete(cursor);
      const event = node.event;
      if (event?.teamId) {
        const last = sequences.get(event.teamId);
        if (last !== undefined && event.sequence > last) return { state: 'unknown', reason: 'corrupt' };
        sequences.set(event.teamId, event.sequence);
        if (last === undefined) {
          let team: AgentTeam | null = null;
          if (event.snapshot) {
            const { offset, length } = event.snapshot;
            resultBytes += Math.max(length, event.snapshot.bytes);
            if (resultBytes > MAX_COLD_TEAM_RESULT_BYTES) return { state: 'unknown', reason: 'oversized' };
            const entry = parseJsonRecord(await readFileRange(handle, offset, length));
            const saved = entry && coldTeamEvent(entry, sessionId);
            if (entry?.id !== cursor || entry.parentId !== node.parentId || !saved?.team
              || saved.teamId !== event.teamId || saved.sequence !== event.sequence) return { state: 'unknown', reason: 'unavailable' };
            team = saved.team;
          }
          if (tip === leaf) teams.set(event.teamId, team);
          else if (team) inactiveTeams.push(team);
        }
      }
      cursor = node.parentId;
    }
  }
  return inactiveTeams.length ? { state: 'ok', teams, inactiveTeams } : { state: 'ok', teams };
}

class SessionMetadataRecoveryCache {
  private readonly completed = new Map<string, { recovered: RecoveredSessionMetadata; retainedBytes: number }>();
  private readonly pending = new Map<string, Promise<RecoveredSessionMetadata | null>>();
  private retainedBytes = 0;

  recover(key: string, handle: FileHandle, size: number, header: JsonRecord, cwd: string): Promise<RecoveredSessionMetadata | null> {
    const cached = this.completed.get(key);
    if (cached && cached.recovered.metadata.header.id === header.id && sessionProjectMatches(cached.recovered.metadata.header.cwd, cwd)) {
      this.completed.delete(key);
      this.completed.set(key, cached);
      return Promise.resolve(cached.recovered);
    }
    const pending = this.pending.get(key);
    if (pending) return pending;
    const result = recoverSessionMetadata(handle, size, header, cwd).finally(() => {
      if (this.pending.get(key) === result) this.pending.delete(key);
    });
    if (this.pending.size < MAX_CACHED_SESSIONS) this.pending.set(key, result);
    return result;
  }

  store(key: string, recovered: RecoveredSessionMetadata): void {
    if (this.completed.has(key)) return;
    const retainedBytes = (key.length + JSON.stringify(recovered).length) * 2;
    this.completed.set(key, { recovered, retainedBytes });
    this.retainedBytes += retainedBytes;
    while (this.completed.size > MAX_CACHED_SESSIONS || this.retainedBytes > MAX_SESSION_SEARCH_CACHE_CHARACTERS) {
      const oldest = this.completed.keys().next().value!;
      this.retainedBytes -= this.completed.get(oldest)!.retainedBytes;
      this.completed.delete(oldest);
    }
  }
}

interface CatalogSession extends SessionInfo {
  readonly fileVersion?: string;
  pendingSample?: { digest: string; until: number };
}

// A second same-length edit can share the same ctime tick, even on a
// filesystem exposing nanoseconds. Remember a digest only for recent files.
// One settled read restores stat-only reuse without retaining any raw text.
function sessionTimestampWindow(ctimeNs: bigint): number {
  // Allow for coarse two-second filesystems and for the kernel's timestamp
  // tick on filesystems that report fractional seconds.
  return ctimeNs % 1_000_000_000n === 0n ? 2_000 : 50;
}

async function readSessionMetadata(filePath: string, cwd: string, includeSearchText: boolean, recoveryCache: SessionMetadataRecoveryCache,
  previous?: CatalogSession): Promise<CatalogSession | null> {
  let handle: FileHandle | undefined;
  try {
    // Keep the short collision window independent of cache TTL and wall
    // clock adjustments. A remote filesystem can be ahead of this host.
    const observedAt = performance.timeOrigin + performance.now();
    const stats = await lstat(filePath, { bigint: true });
    const size = Number(stats.size);
    if (!stats.isFile() || stats.isSymbolicLink() || !Number.isSafeInteger(size)) return null;
    const version = (value: typeof stats) =>
      [value.dev, value.ino, value.size, value.mtimeNs, value.ctimeNs, value.birthtimeNs, value.mode].join(':');
    const fileVersion = version(stats);
    const cached = previous?.fileVersion === fileVersion ? previous : undefined;
    if (cached && !cached.pendingSample) return cached;
    const until = cached?.pendingSample?.until
      ?? Math.min(observedAt, Number(stats.ctimeMs)) + sessionTimestampWindow(stats.ctimeNs);
    const recent = observedAt < until;
    handle = await open(filePath, 'r');
    const sameFile = (other: typeof stats) => other.isFile() && other.dev === stats.dev && other.ino === stats.ino
      && other.size === stats.size && other.ctimeNs === stats.ctimeNs && other.mtimeNs === stats.mtimeNs
      && other.birthtimeNs === stats.birthtimeNs && other.mode === stats.mode;
    if (!sameFile(await handle.stat({ bigint: true }))) return null;
    const prefixLength = Math.min(size, MAX_SESSION_METADATA_PREFIX_BYTES);
    const prefix = await readFileRange(handle, 0, prefixLength);
    const tailStart = Math.max(prefixLength, size - MAX_SESSION_METADATA_TAIL_BYTES);
    const tail = tailStart < size ? await readFileRange(handle, tailStart, size - tailStart) : '';
    const sampleDigest = () => createHash('sha256').update(prefix).update(tail).digest('base64');
    const digest = recent || cached ? sampleDigest() : undefined;
    const stillCurrent = async (opened: FileHandle) => sameFile(await lstat(filePath, { bigint: true }))
      && sameFile(await opened.stat({ bigint: true }));
    if (cached && cached.pendingSample?.digest === digest) {
      if (!await stillCurrent(handle)) return null;
      if (!recent) delete cached.pendingSample;
      return cached;
    }
    const parsedHeader = parseMetadataHeader(prefix);
    if (!parsedHeader || !sessionProjectMatches(parsedHeader.header.cwd, cwd)) return null;
    const prefixEntries = prefix.slice(parsedHeader.end);
    let metadata: ScannedSessionMetadata = { header: parsedHeader.header, firstMessage: '', messageCount: 0, searchText: '' };
    // A tail beginning immediately after a newline already starts on a valid
    // JSONL boundary. Otherwise discard its first partial record.
    const sampledRecordsOmitted = size > prefixLength && (tailStart !== prefixLength || !prefix.endsWith('\n'));
    let recovered: RecoveredSessionMetadata | null = null;
    let recoveryKey: string | undefined;
    if (!sampledRecordsOmitted || mayContainSessionInfo(prefixEntries) || mayContainSessionInfo(tail)) {
      parseMetadataLines(prefixEntries, metadata, includeSearchText);
      if (tail) parseMetadataLines(tail, metadata, includeSearchText, sampledRecordsOmitted);
    }
    if (sampledRecordsOmitted && (!metadata.messageCount || !metadata.firstMessage || !metadata.name)) {
      const project = resolve(cwd);
      recoveryKey = `${process.platform === 'win32' ? project.toLowerCase() : project}\0${resolve(filePath)}\0${fileVersion}\0${digest ?? sampleDigest()}`;
      recovered = await recoveryCache.recover(recoveryKey, handle, size, metadata.header, cwd);
      if (!recovered) return null;
      metadata = recovered.metadata;
    }

    // One handle binds prefix and tail to the validated header. Do not mix a
    // replaced file's tail into another project's catalog entry.
    if (!await stillCurrent(handle)) return null;
    if (recovered && recoveryKey) recoveryCache.store(recoveryKey, recovered);
    const id = typeof metadata.header.id === 'string' ? metadata.header.id : '';
    if (!id) return null;
    const createdAt = typeof metadata.header.timestamp === 'string' ? new Date(metadata.header.timestamp) : null;
    const created = createdAt && !Number.isNaN(createdAt.getTime()) ? createdAt : stats.birthtime;
    const parentSessionPath = typeof metadata.header.parentSession === 'string' ? metadata.header.parentSession : undefined;
    return {
      path: filePath,
      fileVersion,
      ...(recent && digest ? { pendingSample: { digest, until } } : {}),
      id,
      cwd,
      ...(metadata.name === undefined ? {} : { name: metadata.name }),
      ...(parentSessionPath === undefined ? {} : { parentSessionPath }),
      created,
      // Pi sorts by user/assistant activity rather than title/ledger writes.
      // Prefix/tail metadata finds the recent activity in the common case and
      // avoids turning every sidebar open into a transcript-wide scan.
      modified: metadata.lastActivityTime === undefined ? created : new Date(metadata.lastActivityTime),
      // The catalog deliberately reads bounded metadata rather than a full
      // transcript. Counts remain an inexpensive sidebar estimate for very
      // large sessions instead of a hidden transcript scan.
      messageCount: Math.max(metadata.messageCount, metadata.firstMessage ? 1 : 0),
      firstMessage: metadata.firstMessage || (metadata.messageCount ? '[Large message omitted from preview]' : '(no messages)'),
      allMessagesText: metadata.searchText,
    };
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

async function mapWithConcurrency<T, R>(values: readonly T[], limit: number, operation: (value: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(values.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= values.length) return;
      results[index] = await operation(values[index]!);
    }
  });
  await Promise.all(workers);
  return results;
}

async function listSessionMetadata(cwd: string, sessionsRoot: string, recoveryCache: SessionMetadataRecoveryCache, includeSearchText = false,
  previous?: ReadonlyMap<string, CachedSessionInfo>): Promise<CatalogSession[]> {
  const directory = projectSessionDirectory(cwd, sessionsRoot);
  const entries: Array<{ name: string; isFile(): boolean }> = [];
  try {
    const handle = await opendir(directory);
    let count = 0;
    for await (const entry of handle) {
      if (++count > MAX_CACHED_SESSIONS * 2) break; // Keep bounded sidebar history; cold reader checks overflow separately.
      entries.push(entry);
    }
  } catch {
    return [];
  }
  const paths = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
    .map((entry) => join(directory, entry.name))
    .slice(0, MAX_CACHED_SESSIONS);
  const sessions = await mapWithConcurrency(paths, MAX_SESSION_DISCOVERY_CONCURRENCY, (filePath) =>
    readSessionMetadata(filePath, cwd, includeSearchText, recoveryCache, previous?.get(filePath)?.session));
  return sessions.filter((session): session is CatalogSession => session !== null)
    .sort((left, right) => right.modified.getTime() - left.modified.getTime());
}

function isSessionEntry(value: FileEntry): value is SessionEntry {
  return value.type !== 'session';
}

function isValidSessionEntry(value: FileEntry): value is SessionEntry {
  return isSessionEntry(value)
    && sessionEntryTypes.has(value.type)
    && typeof value.id === 'string'
    && value.id.length > 0
    && (typeof value.parentId === 'string' || value.parentId === null);
}

function parseEntriesForBranchRewrite(source: string): FileEntry[] {
  const entries: FileEntry[] = [];
  for (const line of source.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof (parsed as { type?: unknown }).type !== 'string') {
        throw new Error('invalid entry');
      }
      entries.push(parsed as FileEntry);
    } catch {
      throw new Error('The saved session is malformed and cannot be safely rewritten.');
    }
  }
  return entries;
}

function referencedRemovedEntry(entry: SessionEntry, removedIds: ReadonlySet<string>): boolean {
  if (entry.type === 'label') return removedIds.has(entry.targetId);
  if (entry.type === 'compaction') return removedIds.has(entry.firstKeptEntryId);
  if (entry.type === 'branch_summary') return removedIds.has(entry.fromId);
  return false;
}

function serializeEntries(entries: readonly FileEntry[]): string {
  return entries.map((entry) => JSON.stringify(entry)).join('\n').concat(entries.length ? '\n' : '');
}

/** A separate cap for destructive operations. Never use the streaming preview
 * reader to authorize a rewrite: that projection intentionally omits payload. */
async function readBoundedBranchRewriteSource(filePath: string): Promise<string> {
  const handle = await open(filePath, 'r');
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.size > MAX_SESSION_BRANCH_REWRITE_BYTES || !Number.isSafeInteger(stats.size)) {
      throw new Error('This session is too large to safely rewrite a conversation fork. Its history was not changed.');
    }
    const buffer = Buffer.allocUnsafe(stats.size);
    let received = 0;
    while (received < buffer.length) {
      const { bytesRead } = await handle.read(buffer, received, buffer.length - received, received);
      if (bytesRead === 0) throw new Error('The saved session changed while its fork was being deleted. Try again.');
      received += bytesRead;
    }
    // A concurrent append or truncation must not be silently overwritten.
    if ((await handle.stat()).size !== stats.size) throw new Error('The saved session changed while its fork was being deleted. Try again.');
    return buffer.toString('utf8');
  } finally {
    await handle.close();
  }
}

async function replaceFileAtomically(temporaryPath: string, destinationPath: string): Promise<void> {
  try {
    await rename(temporaryPath, destinationPath);
    return;
  } catch (initialError) {
    const code = (initialError as { code?: unknown }).code;
    if (code !== 'EPERM' && code !== 'EEXIST' && code !== 'ENOTEMPTY') throw initialError;
    const backupPath = `${destinationPath}.${process.pid}.${Date.now()}.branch-delete.backup`;
    await rename(destinationPath, backupPath);
    try {
      await rename(temporaryPath, destinationPath);
    } catch (replacementError) {
      await rename(backupPath, destinationPath).catch(() => undefined);
      throw replacementError;
    }
    await rm(backupPath, { force: true }).catch(() => undefined);
  }
}

function clipTitle(value: string, characterLimit: number, serializedLimit: number): { text: string; truncated: boolean } {
  let text = '';
  let characters = 0;
  for (const character of value) {
    if (characters >= characterLimit || text.length + character.length > serializedLimit) return { text, truncated: true };
    text += character;
    characters += 1;
  }
  return { text, truncated: false };
}

export function sessionDisplayTitle(name: string | undefined, firstMessage: string): string {
  const explicitName = name?.replace(/\s+/g, ' ').trim();
  if (explicitName) {
    const bounded = clipTitle(explicitName, EXPLICIT_TITLE_LIMIT, SERIALIZED_TITLE_LIMIT);
    if (!bounded.truncated) return bounded.text;
    const clipped = clipTitle(explicitName, EXPLICIT_TITLE_LIMIT - 1, SERIALIZED_TITLE_LIMIT - 1).text;
    return `${clipped.trimEnd()}…`;
  }
  const prompt = firstMessage.replace(/\s+/g, ' ').trim();
  if (!prompt || prompt === '(no messages)') return 'Untitled session';
  const bounded = clipTitle(prompt, FALLBACK_TITLE_LIMIT, SERIALIZED_TITLE_LIMIT);
  if (!bounded.truncated) return bounded.text;
  const clipped = clipTitle(prompt, FALLBACK_TITLE_LIMIT - 1, SERIALIZED_TITLE_LIMIT - 1).text;
  const wordBoundary = clipped.lastIndexOf(' ');
  const readable = wordBoundary >= Math.floor(FALLBACK_TITLE_LIMIT * 0.6)
    ? clipped.slice(0, wordBoundary)
    : clipped;
  return `${readable.trimEnd()}…`;
}

interface CachedSessionInfo { session: CatalogSession; searchText: string; capacity: number }

function boundedSessionSearchText(session: SessionInfo, limit: number): string {
  if (limit <= 0) return '';
  let text = '';
  for (const value of [session.name, session.firstMessage, session.allMessagesText]) {
    if (!value || text.length >= limit) continue;
    if (text) text += '\n'.slice(0, limit - text.length);
    text += value.slice(0, limit - text.length);
  }
  return text.toLocaleLowerCase();
}

/** Project-scoped, bounded projection of Pi's persistent JSONL session store. */
export class PiSessionRepository {
  private readonly cache = new Map<string, { expiresAt: number; value: Promise<CachedSessionInfo[]> }>();
  private readonly sessionsRoot: string;
  private readonly source: SessionRepositorySource;
  private readonly diskCatalog: boolean;
  private readonly metadataRecoveryCache = new SessionMetadataRecoveryCache();

  constructor(source?: SessionRepositorySource, sessionsRoot: string = defaultSessionsRoot()) {
    this.sessionsRoot = resolve(sessionsRoot);
    this.diskCatalog = !source;
    this.source = source ?? {
      ...sdkMutationSource,
      list: (cwd, includeSearchText = false) => listSessionMetadata(cwd, this.sessionsRoot, this.metadataRecoveryCache, includeSearchText),
    };
  }

  /**
   * Validate a batch of session paths before any removal happens. Every path
   * must be a direct `.jsonl` child of ONE shared project session directory
   * under the sessions root. Any violation aborts the whole batch so nothing
   * outside the project's own session folder can ever be deleted.
   */
  private assertSafeSessionPaths(paths: readonly string[]): string[] {
    if (paths.length === 0) return [];
    const resolvedPaths = paths.map((sessionPath) => resolve(sessionPath));
    const root = dirname(resolvedPaths[0]!);
    for (const sessionPath of resolvedPaths) {
      if (dirname(sessionPath) !== root || !isSafeSessionPath(this.sessionsRoot, sessionPath)) {
        throw new Error('Refusing to delete a session outside this project’s session directory.');
      }
    }
    return resolvedPaths;
  }

  invalidate(cwd: string): void {
    this.cache.delete(this.cacheKey(cwd, false));
    this.cache.delete(this.cacheKey(cwd, true));
  }

  private cacheKey(cwd: string, includeSearchText: boolean): string {
    return `${cwd}\0${includeSearchText ? 'search' : 'summary'}`;
  }

  private load(cwd: string, includeSearchText: boolean): Promise<CachedSessionInfo[]> {
    const key = this.cacheKey(cwd, includeSearchText);
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached.value;
    }
    if (cached) this.cache.delete(key);
    // A prior sidebar listing gives first search an activity order. Verify its
    // file identities again, then fetch bodies only up to the search budget.
    const sidebar = includeSearchText && !cached && this.diskCatalog ? this.cache.get(this.cacheKey(cwd, false)) : undefined;
    const value = this.readCatalog(cwd, includeSearchText, cached?.value ?? sidebar?.value, !!sidebar).then((sessions) => {
      const entry = this.cache.get(key);
      if (entry?.value === value) entry.expiresAt = Date.now() + SESSION_CACHE_TTL_MS;
      return sessions;
    }).catch((error) => {
      if (this.cache.get(key)?.value === value) this.cache.delete(key);
      throw error;
    });
    this.cache.set(key, { expiresAt: Number.POSITIVE_INFINITY, value });
    while (this.cache.size > MAX_PROJECT_CACHE_ENTRIES) this.cache.delete(this.cache.keys().next().value!);
    return value;
  }

  private async readCatalog(cwd: string, includeSearchText: boolean, previous?: Promise<CachedSessionInfo[]>,
    fromSidebar = false): Promise<CachedSessionInfo[]> {
    // Only reuse an expired projection after re-listing and checking every
    // path. Explicit invalidation and mutation lookups start from scratch.
    const prior = previous && this.diskCatalog ? await previous : undefined;
    const byPath = prior && new Map(prior.map(row => [row.session.path, row]));
    const sessions: CatalogSession[] = byPath
      ? await listSessionMetadata(cwd, this.sessionsRoot, this.metadataRecoveryCache, includeSearchText, byPath)
      : await (includeSearchText ? this.source.list(cwd, true) : this.source.list(cwd));
    if (!fromSidebar && prior && sessions.length === prior.length && sessions.every((item, i) => item === prior[i]!.session)) return prior;
    const ordered = this.diskCatalog ? sessions : sessions
      .filter(session => sessionProjectMatches(session.cwd, cwd))
      .sort((left, right) => right.modified.getTime() - left.modified.getTime());

    const rows: CachedSessionInfo[] = [];
    let remaining = includeSearchText ? MAX_SESSION_SEARCH_CACHE_CHARACTERS : 0;
    for (let index = 0; index < ordered.length && index < MAX_CACHED_SESSIONS; index++) {
      const item = ordered[index]!;
      const capacity = Math.min(MAX_SESSION_SEARCH_TEXT, remaining);
      const cached = byPath?.get(item.path);
      let session = item;
      if (cached?.session === item) {
        if (capacity === cached.capacity) {
          rows.push(cached);
          remaining = Math.max(0, remaining - cached.searchText.length);
          continue;
        }
        if (capacity) {
          // First search reads in bounded batches. After edits, only a few
          // sessions will cross the index boundary, so reopen them one by one.
          const batch = ordered.slice(index, index + (fromSidebar ? MAX_SESSION_DISCOVERY_CONCURRENCY : 1));
          const refreshed = await Promise.all(batch.map(row => byPath?.get(row.path)?.session === row
            ? readSessionMetadata(row.path, cwd, true, this.metadataRecoveryCache) : row));
          for (const [offset, row] of refreshed.entries()) {
            // A concurrent write changes the ordering. Retry without reusing
            // rows once, as a fresh listing cannot enter this branch.
            if (!row || row.fileVersion !== batch[offset]!.fileVersion) return this.readCatalog(cwd, true);
            ordered[index + offset] = row;
          }
          session = ordered[index]!;
        }
      }
      const searchText = capacity ? boundedSessionSearchText(session, capacity) : '';
      remaining = Math.max(0, remaining - searchText.length);
      const boundedSession: CatalogSession = {
        ...(session.fileVersion ? { fileVersion: session.fileVersion } : {}),
        ...(session.pendingSample ? { pendingSample: session.pendingSample } : {}),
        path: session.path,
        id: session.id,
        cwd: session.cwd,
        ...(session.name === undefined ? {} : { name: previewPrefix(session.name, 500) }),
        ...(session.parentSessionPath === undefined ? {} : { parentSessionPath: session.parentSessionPath }),
        created: session.created,
        modified: session.modified,
        messageCount: session.messageCount,
        firstMessage: previewPrefix(session.firstMessage, 2_000),
        allMessagesText: '',
      };
      rows.push({ session: boundedSession, searchText, capacity });
    }
    return rows;
  }

  async list(cwd: string, activeSessionId: string | null, query = ''): Promise<SessionSummary[]> {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const sessions = await this.load(cwd, normalizedQuery.length > 0);
    return sessions
      // A full transcript index must never hide an older title or first prompt.
      .filter(({ searchText, session, capacity }) => !normalizedQuery || searchText.includes(normalizedQuery)
        || (capacity < MAX_SESSION_SEARCH_TEXT && (session.name?.toLocaleLowerCase().includes(normalizedQuery)
          || session.firstMessage.toLocaleLowerCase().includes(normalizedQuery))))
      .map(({ session }) => ({
        id: session.id,
        title: sessionDisplayTitle(session.name, session.firstMessage),
        firstMessage: session.firstMessage.slice(0, 2_000),
        path: session.path,
        createdAt: session.created.toISOString(),
        modifiedAt: session.modified.toISOString(),
        messageCount: session.messageCount,
        ...(session.parentSessionPath ? { parentSessionPath: session.parentSessionPath } : {}),
        active: session.id === activeSessionId,
        attention: null,
      }));
  }

  /** Side-effect-free cold Team lookup. SDK getBranch follows parentId from the last
   * complete entry; never infer the selected branch from a tail alone. Refuse large
   * transcripts rather than loading a user's multi-GB conversation into memory. */
  async readColdTeams(cwd: string, sessionId: string, listed?: SessionSummary, scope: 'active' | 'session' = 'active'): Promise<ColdTeamRead> {
    try {
      // Bulk deletion already has the project listing. Reuse its candidate
      // path, while still verifying the file, header and active branch below.
      if (!listed) {
        const directory = await opendir(projectSessionDirectory(cwd, this.sessionsRoot));
        let count = 0;
        for await (const _entry of directory) {
          if (++count > MAX_CACHED_SESSIONS * 2) return { state: 'unknown', reason: 'oversized' };
        }
      }
      const summary = listed ?? await this.resolve(cwd, sessionId);
      if (!summary || summary.id !== sessionId || !isSafeSessionPath(this.sessionsRoot, summary.path)
        || dirname(resolve(summary.path)) !== projectSessionDirectory(cwd, this.sessionsRoot)) return { state: 'unknown', reason: 'missing' };
      const [file, canonicalRoot, canonicalDir, canonicalFile] = await Promise.all([
        lstat(summary.path), realpath(this.sessionsRoot), realpath(dirname(summary.path)), realpath(summary.path),
      ]);
      if (!file.isFile() || canonicalDir !== join(canonicalRoot, basename(dirname(summary.path)))
        || canonicalFile !== join(canonicalDir, basename(summary.path))) return { state: 'unknown', reason: 'unavailable' };
      if (file.size < 1 || file.size > MAX_COLD_TEAM_SCAN_BYTES) return { state: 'unknown', reason: 'oversized' };
      const sameFile = (other: typeof file) => other.isFile() && other.dev === file.dev && other.ino === file.ino
        && other.size === file.size && other.mtimeMs === file.mtimeMs && other.ctimeMs === file.ctimeMs;
      const handle = await open(summary.path, 'r');
      try {
        if (!sameFile(await handle.stat())) return { state: 'unknown', reason: 'unavailable' };
        const result = await scanColdTeams(handle, file.size, cwd, sessionId, scope === 'session');
        if (!sameFile(await handle.stat()) || !sameFile(await lstat(summary.path)) || await realpath(summary.path) !== canonicalFile) {
          return { state: 'unknown', reason: 'unavailable' };
        }
        return result;
      } finally { await handle.close(); }
    } catch { return { state: 'unknown', reason: 'unavailable' }; }
  }

  async resolve(cwd: string, sessionId: string): Promise<SessionSummary | undefined> {
    return (await this.list(cwd, null)).find((session) => session.id === sessionId);
  }

  /** Stream only the selected saved JSONL. No whole-file string is allocated;
   * the cold view keeps bounded recent content plus compact tree/usage metadata. */
  async snapshot(cwd: string, sessionId: string, knownSummary?: SessionSummary): Promise<SessionSnapshot | undefined> {
    const summary = knownSummary?.id === sessionId ? knownSummary : await this.resolve(cwd, sessionId);
    if (!summary || !isSafeSessionPath(this.sessionsRoot, summary.path)
      || dirname(resolve(summary.path)) !== projectSessionDirectory(cwd, this.sessionsRoot)) return undefined;
    try {
      const stats = await lstat(summary.path);
      if (!stats.isFile() || stats.isSymbolicLink()) return undefined;
      const read = await readSessionSnapshot(summary.path, sessionId, cwd);
      if (!read) return undefined;
      const firstMessage = read.firstMessage ?? summary.firstMessage;
      const title = read.name !== undefined ? sessionDisplayTitle(read.name ?? undefined, firstMessage) : summary.title;
      return {
        summary: {
          ...summary, title, firstMessage,
          messageCount: Math.max(read.messageCount, summary.messageCount),
          ...(read.lastActivityTime === undefined ? {} : { modifiedAt: new Date(read.lastActivityTime).toISOString() }),
        },
        entries: read.entries,
        branch: read.branch,
        hyp3rc0d3: read.hyp3rc0d3,
        ...(read.previewNotice === undefined ? {} : { previewNotice: read.previewNotice }),
      };
    } catch (error) {
      if (error instanceof SessionSnapshotLimitError) throw error;
      return undefined;
    }
  }

  /** Read one bounded display page directly from the saved JSONL. Never constructs
   * a SessionManager or changes selection. Cursor offsets are internal to the
   * caller's server-side token table, never accepted from a renderer. */
  async readHistoryPage(cwd: string, sessionId: string, offset = 0, expectedStamp?: string): Promise<{ items: SnapshotItem[]; nextOffset: number | null; stamp: string; oversizedItems: number; mediaOmitted: boolean } | undefined> {
    const summary = await this.resolve(cwd, sessionId);
    if (!summary || !isSafeSessionPath(this.sessionsRoot, summary.path)
      || dirname(resolve(summary.path)) !== projectSessionDirectory(cwd, this.sessionsRoot)) return undefined;
    // Refuse symlinked session files or redirected project directories. A
    // listed ID is not authority to read an arbitrary path outside Pi storage.
    const directory = projectSessionDirectory(cwd, this.sessionsRoot);
    const [fileLink, canonicalRoot, canonicalDir, canonicalFile] = await Promise.all([
      lstat(summary.path), realpath(this.sessionsRoot), realpath(directory), realpath(summary.path),
    ]).catch(() => [null, '', '', ''] as const);
    if (!fileLink?.isFile() || fileLink.isSymbolicLink() || canonicalDir !== join(canonicalRoot, basename(directory))
      || dirname(canonicalFile) !== canonicalDir) return undefined;
    const handle = await open(summary.path, 'r').catch(() => null);
    if (!handle) return undefined;
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) return undefined;
      const finalPath = await realpath(summary.path).catch(() => null);
      const finalStat = finalPath ? await lstat(summary.path).catch(() => null) : null;
      if (finalPath !== canonicalFile || !finalStat?.isFile() || finalStat.isSymbolicLink()
        || stat.dev !== finalStat.dev || stat.ino !== finalStat.ino) return undefined;
      const stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
      if (expectedStamp && stamp !== expectedStamp) throw new Error('RESYNC_REQUIRED');
      if (!Number.isSafeInteger(offset) || offset < 0 || offset >= stat.size) throw new Error('RESYNC_REQUIRED');
      // Verify the session header on every read; a replaced file cannot borrow an old listing.
      const headerBuffer = Buffer.alloc(Math.min(64 * 1024, stat.size));
      const headerRead = await handle.read(headerBuffer, 0, headerBuffer.length, 0);
      const headerEnd = headerBuffer.subarray(0, headerRead.bytesRead).indexOf(10);
      if (headerEnd < 0) throw new Error('The saved session header is unavailable.');
      const header = parseJsonRecord(headerBuffer.subarray(0, headerEnd).toString('utf8'));
      if (header?.type !== 'session' || header.id !== sessionId || !sessionProjectMatches(header.cwd, cwd)) {
        throw new Error('The saved session header does not match its identity.');
      }
      const items: SnapshotItem[] = [];
      let mediaOmitted = false;
      let oversizedItems = 0;
      let position = offset === 0 ? headerEnd + 1 : offset;
      let lineStart = position;
      let nextOffset: number | null = null;
      let pageFull = false;
      let pageBytes = 1024;
      const addItem = (item: SnapshotItem): boolean => {
        const size = Buffer.byteLength(JSON.stringify(item), 'utf8') + 2;
        if (items.length && pageBytes + size > 768 * 1024) {
          nextOffset = lineStart; // Retry this whole line on the next page.
          pageFull = true;
          return false;
        }
        items.push(item);
        pageBytes += size;
        return true;
      };
      const pushLine = (line: Buffer, oversized: SnapshotRecord | null | undefined, lineEnd: number): void => {
        if (oversized !== undefined) {
          // A malformed/ambiguous large record cannot be declared a visible
          // message OR silently skipped. Refuse this history page explicitly.
          if (!oversized || typeof oversized.type !== 'string' || typeof oversized.id !== 'string' || !oversized.id
            || !(typeof oversized.parentId === 'string' || oversized.parentId === null)) {
            throw new Error('Oversized saved record cannot be classified safely.');
          }
          if (hiddenHistoryEntryTypes.has(oversized.type) || oversized.type === 'custom_message' && oversized.display !== true) return;
          if (oversized.type === 'message' && !['user', 'assistant', 'toolResult'].includes(String(oversized.messageRole))) {
            throw new Error('Oversized saved message cannot be classified safely.');
          }
          if (oversized.type === 'compaction') {
            addItem({ kind: 'message', id: oversized.id.slice(0, 500), role: 'system', text: 'Context compacted',
              timestamp: typeof oversized.timestamp === 'string' && Number.isFinite(Date.parse(oversized.timestamp)) ? Date.parse(oversized.timestamp) : 0,
              clipped: false, mediaOmitted: false });
            return;
          }
          if (oversized.type !== 'message' && oversized.type !== 'custom_message') {
            throw new Error('Oversized saved record cannot be classified safely.');
          }
          if (addItem({ kind: 'message', id: `oversized:${lineEnd}`, role: 'system', text: 'Saved item exceeds the display read limit; original JSONL is unchanged.', timestamp: 0, clipped: true, mediaOmitted: true })) {
            oversizedItems++;
            mediaOmitted = true; // Displayable content might include unsupported media.
          }
          return;
        }
        const entry = parseJsonRecord(line.toString('utf8'));
        // Match PiRuntimeService's saved-branch display projection: custom
        // messages marked display=true and compaction boundaries are transcript
        // rows, not disposable ledger metadata. Do not serialize raw records.
        const message = entry?.type === 'message' && isRecord(entry.message) ? entry.message : null;
        const displayedCustom = entry?.type === 'custom_message' && entry.display === true;
        const compaction = entry?.type === 'compaction';
        const monitorReply = entry && monitorReplyContent(entry);
        if (message || displayedCustom || compaction || monitorReply) {
          const contentSource = message ?? entry!;
          const isTool = message?.role === 'toolResult';
          const role = monitorReply ? 'assistant' : message?.role === 'user' || message?.role === 'assistant' ? message.role : 'system';
          // Compaction summaries can include private context. Pi's timeline
          // shows only this fixed marker, so the history page does the same.
          const content = monitorReply || (compaction ? 'Context compacted' : messageText(contentSource));
          const encoded = Buffer.from(content, 'utf8');
          let limit = Math.min(4096, encoded.length);
          if (limit < encoded.length) while (limit > 0 && (encoded[limit]! & 0xc0) === 0x80) limit--;
          const hasMedia = !compaction && Array.isArray(contentSource.content)
            && contentSource.content.some((part) => isRecord(part) && part.type === 'image');
          const entryTime = typeof entry?.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
          const timestamp = typeof message?.timestamp === 'number' && Number.isFinite(message.timestamp) ? message.timestamp
            : Number.isFinite(entryTime) ? entryTime : 0;
          const added = addItem({ kind: isTool ? 'tool' : 'message', id: typeof entry?.id === 'string' ? entry.id.slice(0, 500) : `entry:${lineEnd}`,
            ...(isTool ? { name: typeof message?.toolName === 'string' ? message.toolName.slice(0, 200) : 'Tool', status: message?.isError === true ? 'error' : 'succeeded' } : { role }),
            text: encoded.subarray(0, limit).toString('utf8'), timestamp,
            clipped: limit < encoded.length, mediaOmitted: hasMedia });
          if (added && hasMedia) mediaOmitted = true;
        } else if (!entry || entry.type === 'message') {
          if (addItem({ kind: 'message', id: `unreadable:${lineEnd}`, role: 'system', text: 'Saved item cannot be displayed; original JSONL is unchanged.',
            timestamp: 0, clipped: true, mediaOmitted: true })) mediaOmitted = true;
        }
      };
      let consumed = 0;
      const scanStarted = performance.now();
      let carry = Buffer.alloc(0);
      let oversized: OversizedRecordFields | null = null;
      const chunk = Buffer.alloc(64 * 1024);
      // Finish a partially consumed line only within the hard scan budget.
      // Refuse rather than issue a cursor inside a record and silently lose it.
      while (position < stat.size && items.length < 128 && (consumed < 768 * 1024 || carry.length > 0 || oversized !== null)) {
        if (consumed >= MAX_HISTORY_SCAN_BYTES || performance.now() - scanStarted >= MAX_HISTORY_SCAN_MS) {
          throw new Error('Saved history exceeds the bounded page scan limit; original JSONL is unchanged.');
        }
        const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, stat.size - position, MAX_HISTORY_SCAN_BYTES - consumed), position);
        if (performance.now() - scanStarted >= MAX_HISTORY_SCAN_MS) {
          throw new Error('Saved history exceeds the bounded page scan limit; original JSONL is unchanged.');
        }
        if (!bytesRead) break;
        let start = 0;
        while (start < bytesRead) {
          const newline = chunk.subarray(start, bytesRead).indexOf(10);
          const end = newline < 0 ? bytesRead : start + newline;
          const part = chunk.subarray(start, end);
          if (!oversized && carry.length + part.length <= MAX_HISTORY_RECORD_BUFFER_BYTES) carry = Buffer.concat([carry, part]);
          else {
            if (!oversized) {
              oversized = new OversizedRecordFields();
              oversized.write(carry);
              carry = Buffer.alloc(0);
            }
            oversized.write(part);
          }
          consumed += part.length + Number(newline >= 0);
          if (newline < 0) { position += bytesRead - start; break; }
          position += end - start + 1;
          pushLine(carry, oversized?.finish(), position);
          carry = Buffer.alloc(0); oversized = null;
          start = end + 1;
          if (pageFull) break;
          lineStart = position;
          if (items.length >= 128 || consumed >= 768 * 1024) { nextOffset = position < stat.size ? position : null; break; }
        }
        if (nextOffset !== null) break;
      }
      if (!pageFull && position === stat.size && (carry.length || oversized)) pushLine(carry, oversized?.finish(), position);
      if (nextOffset === null && position < stat.size) nextOffset = position;
      const after = await handle.stat();
      if (performance.now() - scanStarted >= MAX_HISTORY_SCAN_MS) {
        throw new Error('Saved history exceeds the bounded page scan limit; original JSONL is unchanged.');
      }
      if (`${after.dev}:${after.ino}:${after.size}:${after.mtimeMs}:${after.ctimeMs}` !== stamp) throw new Error('RESYNC_REQUIRED');
      return { items, nextOffset, stamp, oversizedItems, mediaOmitted };
    } finally { await handle.close(); }
  }

  appendMonitorReply(cwd: string, sessionId: string, file: MonitorSessionFile, live: SessionManager | undefined,
    reply: { id: string; text: string }, assertCurrent: () => void): void {
    const sessionPath = this.assertSafeSessionPaths([file.path])[0];
    const directory = projectSessionDirectory(cwd, this.sessionsRoot);
    if (!sessionPath || dirname(sessionPath) !== directory) throw new Error('Monitor chat path is unavailable.');
    const assertFile = () => {
      const stat = lstatSync(sessionPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.dev !== file.dev || stat.ino !== file.ino
        || dirname(realpathSync(sessionPath)) !== join(realpathSync(this.sessionsRoot), basename(directory))) {
        throw new Error('Monitor chat file changed.');
      }
      return stat;
    };
    assertCurrent();
    const before = assertFile();
    if (!live) {
      if (before.size > 16 * 1024 * 1024) throw new Error('The saved chat is too large to update in the background.');
      const fd = openSync(sessionPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.dev !== file.dev || stat.ino !== file.ino || stat.size !== before.size) throw new Error('Monitor chat file changed.');
        const bytes = Buffer.alloc(Math.min(stat.size, 64 * 1024));
        const end = bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, 0)).indexOf(10);
        const header: unknown = end < 0 ? null : JSON.parse(bytes.subarray(0, end).toString('utf8'));
        const last = Buffer.alloc(1);
        if (!isRecord(header) || header.type !== 'session' || header.id !== sessionId || header.version !== CURRENT_SESSION_VERSION
          || !sessionProjectMatches(header.cwd, cwd) || readSync(fd, last, 0, 1, stat.size - 1) !== 1 || last[0] !== 10) {
          throw new Error('Open the original chat before saving a Monitor reply.');
        }
      } finally { closeSync(fd); }
    }
    const manager = live ?? SessionManager.open(sessionPath, directory, cwd);
    const header = manager.getHeader();
    if (!manager.isPersisted() || manager.getSessionId() !== sessionId || !sessionProjectMatches(header?.cwd, cwd)
      || !manager.getSessionFile() || resolve(manager.getSessionFile()!) !== sessionPath
      || !manager.getEntries().some((entry) => entry.type === 'message' && (entry.message.role === 'user' || entry.message.role === 'assistant'))) {
      throw new Error('Monitor chat is not a saved conversation.');
    }
    const after = assertFile();
    if (!live && (after.size !== before.size || after.mtimeMs !== before.mtimeMs)) throw new Error('Monitor chat file changed.');
    assertCurrent();
    if (!manager.getEntries().some((entry) => entry.type === 'custom' && entry.customType === MONITOR_REPLY_TYPE
      && isRecord(entry.data) && entry.data.id === reply.id)) manager.appendCustomEntry(MONITOR_REPLY_TYPE, reply);
    this.invalidate(cwd);
  }

  async setHyp3rc0d3(cwd: string, sessionId: string, enabled: boolean, assertCurrent: () => void = () => undefined): Promise<void> {
    this.invalidate(cwd);
    const session = await this.resolve(cwd, sessionId);
    assertCurrent();
    if (!session) throw new Error('The selected session no longer exists.');
    const sessionPath = this.assertSafeSessionPaths([session.path])[0];
    if (!sessionPath || dirname(sessionPath) !== projectSessionDirectory(cwd, this.sessionsRoot)) throw new Error('The selected session path is unavailable.');
    const stats = await lstat(sessionPath);
    assertCurrent();
    if (!stats.isFile() || stats.isSymbolicLink()) throw new Error('The selected session is not a regular saved session file.');
    if (!this.source.setHyp3rc0d3) throw new Error('Changing saved session mode is unavailable.');
    this.source.setHyp3rc0d3(sessionPath, enabled);
    this.invalidate(cwd);
  }

  async rename(cwd: string, sessionId: string, name: string): Promise<void> {
    this.invalidate(cwd); // A cached catalog row is not current mutation authority.
    const session = await this.resolve(cwd, sessionId);
    if (!session) throw new Error('The selected session no longer exists.');
    this.source.rename(session.path, name);
    this.invalidate(cwd);
  }

  async renameIfUnnamed(cwd: string, sessionId: string, name: string): Promise<boolean> {
    const session = (await this.source.list(cwd)).find((candidate) => candidate.id === sessionId && sessionProjectMatches(candidate.cwd, cwd));
    if (!session || session.name?.trim()) return false;
    this.source.rename(session.path, name);
    this.invalidate(cwd);
    return true;
  }

  async delete(cwd: string, sessionId: string): Promise<void> {
    this.invalidate(cwd);
    const session = await this.resolve(cwd, sessionId);
    if (!session) throw new Error('The selected session no longer exists.');
    if (!this.source.remove) throw new Error('Deleting sessions is unavailable.');
    this.assertSafeSessionPaths([session.path]);
    await this.source.remove(session.path);
    this.invalidate(cwd);
  }

  /**
   * Rewrites one persisted session file after removing an inactive branch: its
   * leaf, its descendants, and the ancestors that are not shared with the
   * active path. The active branch stays intact. This function only accepts a
   * direct listed session child and validates every JSONL entry before write.
   */
  async deleteBranch(cwd: string, sessionId: string, branchId: string, activeLeafId: string | null): Promise<void> {
    this.invalidate(cwd);
    const session = await this.resolve(cwd, sessionId);
    if (!session) throw new Error('The selected session no longer exists.');
    const resolvedPath = this.assertSafeSessionPaths([session.path])[0];
    if (!resolvedPath) throw new Error('The selected session path is unavailable.');
    const stats = await lstat(resolvedPath);
    if (!stats.isFile() || stats.isSymbolicLink()) throw new Error('The selected session is not a regular saved session file.');
    if (stats.size > MAX_SESSION_BRANCH_REWRITE_BYTES) {
      throw new Error('This session is too large to safely rewrite a conversation fork. Its history was not changed.');
    }
    for (let attempt = 0; attempt < SESSION_BRANCH_REWRITE_RETRIES; attempt += 1) {
      const before = await readBoundedBranchRewriteSource(resolvedPath);
      const parsed = parseEntriesForBranchRewrite(before);
      const header = parsed.find((entry) => entry.type === 'session');
      if (!header || header.id !== sessionId || !sessionProjectMatches(header.cwd, cwd)) throw new Error('The saved session header is invalid.');
      const entries = parsed.filter(isValidSessionEntry);
      if (entries.length !== parsed.filter(isSessionEntry).length) throw new Error('The saved session contains an invalid entry.');
      const byId = new Map(entries.map((entry) => [entry.id, entry]));
      if (byId.size !== entries.length || !byId.has(branchId)) throw new Error('That conversation path is no longer available.');
      const activePath = new Set<string>();
      if (activeLeafId) {
        let current = byId.get(activeLeafId);
        while (current && !activePath.has(current.id)) {
          activePath.add(current.id);
          current = current.parentId ? byId.get(current.parentId) : undefined;
        }
      }
      if (activePath.has(branchId)) {
        // The branch sits on the active path (it is the active leaf or one of its ancestors).
        throw new Error('Switch to a different conversation path before deleting this fork.');
      }

      // Index children once, then traverse the fork subtree and its unshared
      // ancestor chain once. Repeated parent walks make deep histories quadratic.
      const childrenByParent = new Map<string, string[]>();
      for (const entry of entries) {
        if (!entry.parentId) continue;
        const children = childrenByParent.get(entry.parentId);
        if (children) children.push(entry.id);
        else childrenByParent.set(entry.parentId, [entry.id]);
      }
      const removedIds = new Set<string>();
      const descendants = [branchId];
      while (descendants.length > 0) {
        const entryId = descendants.pop()!;
        if (removedIds.has(entryId)) continue;
        removedIds.add(entryId);
        const children = childrenByParent.get(entryId);
        if (children) for (const child of children) descendants.push(child);
      }
      const ancestors = new Set<string>();
      let ancestor = byId.get(branchId);
      while (ancestor && !ancestors.has(ancestor.id)) {
        ancestors.add(ancestor.id);
        if (!activePath.has(ancestor.id)) removedIds.add(ancestor.id);
        ancestor = ancestor.parentId ? byId.get(ancestor.parentId) : undefined;
      }
      if (!removedIds.size || (activeLeafId && removedIds.has(activeLeafId))) throw new Error('Switch to a different conversation path before deleting this fork.');
      const next = parsed.filter((entry) => !isValidSessionEntry(entry) || (!removedIds.has(entry.id) && !referencedRemovedEntry(entry, removedIds)));
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const mode = entries[index]!;
        if (hyp3rc0d3EntryEnabled(mode) === undefined) continue;
        if (!next.includes(mode)) next.push({ ...mode, parentId: activeLeafId });
        break;
      }
      const latest = await readBoundedBranchRewriteSource(resolvedPath);
      if (latest !== before) continue;
      const temporaryPath = `${resolvedPath}.${process.pid}.${Date.now()}.branch-delete.tmp`;
      try {
        await writeFile(temporaryPath, serializeEntries(next), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        if (await readBoundedBranchRewriteSource(resolvedPath) !== before) continue;
        await replaceFileAtomically(temporaryPath, resolvedPath);
        this.invalidate(cwd);
        return;
      } finally {
        await rm(temporaryPath, { force: true }).catch(() => undefined);
      }
    }
    throw new Error('The saved session changed while its fork was being deleted. Try again.');
  }

  /**
   * Delete every listed session except the excluded ones in a single pass.
   * The listing is read ONCE, every path is containment-checked up front
   * (fail closed: a single bad path deletes nothing), and the summary/search
   * cache is invalidated once at the end so the next read reloads from disk.
   */
  async deleteAll(cwd: string, excludedSessionIds: ReadonlySet<string> = new Set()): Promise<number> {
    if (!this.source.remove) throw new Error('Deleting sessions is unavailable.');
    const sessions = await this.source.list(cwd);
    const paths = this.assertSafeSessionPaths(
      sessions.filter((session) => sessionProjectMatches(session.cwd, cwd) && !excludedSessionIds.has(session.id)).map((session) => session.path),
    );
    let deleted = 0;
    for (const sessionPath of paths) {
      await this.source.remove(sessionPath);
      deleted += 1;
    }
    this.invalidate(cwd);
    return deleted;
  }

  branches(session: AgentSession): SessionBranch[] {
    const manager = session.sessionManager;
    if (!manager || typeof manager.getTree !== 'function') return [];
    const activePath = new Set(manager.getBranch().slice(-MAX_BRANCH_NODES_VISITED).map((entry) => entry.id));
    const result: SessionBranch[] = [];
    const stack: Array<{
      node: SessionTreeNode;
      depth: number;
      branchPreview: string;
      latestPreview: string;
      inheritedLabel?: string;
    }> = manager.getTree()
      .slice()
      .reverse()
      .map((node) => ({ node, depth: 0, branchPreview: '', latestPreview: '' }));
    let visited = 0;
    while (stack.length > 0 && visited < MAX_BRANCH_NODES_VISITED && result.length < MAX_PROJECTED_BRANCHES) {
      const { node, depth, branchPreview, latestPreview, inheritedLabel } = stack.pop()!;
      visited += 1;
      const entry = node.entry;
      const preview = entry.type === 'message'
        ? messageText(entry.message).replace(/\s+/g, ' ').trim().slice(0, 100)
        : entry.type === 'branch_summary'
          ? entry.summary.replace(/\s+/g, ' ').trim().slice(0, 100)
          : '';
      const nextBranchPreview = branchPreview || preview;
      const nextLatestPreview = preview || latestPreview;
      const label = node.label?.trim() || inheritedLabel;
      if (node.children.length === 0) {
        result.push({
          id: entry.id.slice(0, 500),
          parentId: entry.parentId?.slice(0, 500) ?? null,
          depth: Math.min(depth, MAX_BRANCH_NODES_VISITED),
          ...(label ? { label: label.slice(0, 500) } : {}),
          preview: nextBranchPreview || nextLatestPreview,
          kind: entry.type.slice(0, 100),
          active: activePath.has(entry.id),
        });
      }
      const startsDistinctPaths = node.children.length > 1;
      for (let index = node.children.length - 1; index >= 0 && stack.length + visited < MAX_BRANCH_NODES_VISITED; index -= 1) {
        stack.push({
          node: node.children[index]!,
          depth: depth + 1,
          branchPreview: startsDistinctPaths ? '' : nextBranchPreview,
          latestPreview: nextLatestPreview,
          ...(label ? { inheritedLabel: label } : {}),
        });
      }
    }
    return result;
  }
}
