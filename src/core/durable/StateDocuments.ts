import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { defineDoc, defineDocFamily } from '@earendil-works/pi-durable';
import type { JsonRepresentation, JsonValue } from '@earendil-works/chord/json';
import { isDeepStrictEqual } from 'node:util';
import { queuedMessageSchema } from '../../shared/contracts/ipc';
import { taskListSchema } from '../../shared/contracts/tasks';
import { PERSISTENCE_BRIEF_LIMIT, PERSISTENCE_MAX_SNAPSHOT_BYTES, persistenceStateSchema } from '../../shared/contracts/persistence';

export const QUEUE_MAX_BYTES = 64 * 1024 * 1024;
export const TASK_MAX_BYTES = 1024 * 1024;
export const RUN_MAX_BYTES = PERSISTENCE_MAX_SNAPSHOT_BYTES;
export const BRIEF_MAX_BYTES = PERSISTENCE_BRIEF_LIMIT * 4;
export const RUN_DOCUMENT_MAX_BYTES = 32 * 1024 * 1024;
export const IMPORT_MAX_BYTES = 256 * 1024 * 1024;
export const MAX_ARCHIVES = 10_000;

export const identitySchema = z.object({ projectPath: z.string().min(1).max(32_768), sessionId: z.string().min(1).max(500) }).strict();
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/u);
export const briefsSchema = z.record(z.string().regex(/^brief-[a-f0-9-]+\.txt$/u), z.string().max(PERSISTENCE_BRIEF_LIMIT));
export const runEventSchema = z.object({ goalId: z.string().min(1).max(160), revision: z.number().int().positive().safe(), status: z.string().min(1).max(80), phase: z.string().min(1).max(80).optional(), timestamp: z.number().int().nonnegative().safe() }).strict();
export const queueDocumentSchema = identitySchema.extend({ schemaVersion: z.literal(1), instanceSlot: z.number().int().nonnegative().safe(), messages: z.array(queuedMessageSchema).max(100) }).strict();
export const taskDocumentSchema = identitySchema.extend({ schemaVersion: z.literal(1), state: taskListSchema.nullable() }).strict();
export const persistenceDocumentSchema = identitySchema.extend({ schemaVersion: z.literal(1), state: persistenceStateSchema.nullable(), briefs: briefsSchema, archives: z.array(digestSchema).max(MAX_ARCHIVES), events: z.array(runEventSchema).max(1000) }).strict();
export const archiveDocumentSchema = identitySchema.extend({ schemaVersion: z.literal(1), state: persistenceStateSchema, briefs: briefsSchema }).strict();

export const durableSessionImportSchema = identitySchema.extend({
  queues: z.array(z.object({ instanceSlot: z.number().int().nonnegative().safe(), messages: z.array(queuedMessageSchema).max(100) }).strict()).max(1000),
  tasks: taskListSchema.nullable(), goal: persistenceStateSchema.nullable(), briefs: briefsSchema,
  archives: z.array(z.object({ state: persistenceStateSchema, briefs: briefsSchema }).strict()).max(MAX_ARCHIVES),
  goalEvents: z.array(runEventSchema).max(1000).optional(),
}).strict();
export type DurableSessionImport = z.infer<typeof durableSessionImportSchema>;
export const importPlanSchema = z.object({ requestId: z.string().min(1).max(200), sourceDigest: digestSchema, sessions: z.array(z.object({ key: digestSchema, digest: digestSchema }).strict()).max(100_000) }).strict();
export type DurableImportPlan = z.infer<typeof importPlanSchema>;
export const manifestSchema = z.object({ formatVersion: z.literal(1), status: z.enum(['ready', 'importing']), plan: importPlanSchema.nullable(), completed: z.record(digestSchema, digestSchema) }).strict();

type Identity = z.infer<typeof identitySchema>;
type QueueDocument = JsonRepresentation<z.infer<typeof queueDocumentSchema>>;
type TaskDocument = JsonRepresentation<z.infer<typeof taskDocumentSchema>>;
type PersistenceDocument = JsonRepresentation<z.infer<typeof persistenceDocumentSchema>>;
type ArchiveDocument = JsonRepresentation<z.infer<typeof archiveDocumentSchema>>;
export const StateManifest = defineDoc<z.infer<typeof manifestSchema>>({ kind: 'fate.state.profile', version: 1, scope: 'session', initial: () => ({ formatVersion: 1, status: 'importing', plan: null, completed: {} }), checkpointWhen: () => true });
export const QueueState = defineDocFamily<QueueDocument, Identity & { instanceSlot: number }>({ kind: 'fate.state.queue', version: 1, scope: 'session', family: true, initial: (seed) => ({ ...seed, schemaVersion: 1, messages: [] }), checkpointWhen: () => true });
export const TaskState = defineDocFamily<TaskDocument, Identity>({ kind: 'fate.state.tasks', version: 1, scope: 'session', family: true, initial: (seed) => ({ ...seed, schemaVersion: 1, state: null }), checkpointWhen: () => true });
// Existing Pi Durable profiles address these families by their original
// kind. Renaming a kind would strand saved runs and their archives.
export const RunStateDocument = defineDocFamily<PersistenceDocument, Identity>({
  kind: 'fate.state.goal', version: 1, scope: 'session', family: true,
  initial: (seed) => ({ ...seed, schemaVersion: 1, state: null, briefs: {}, archives: [], events: [] }),
  // Pi Durable stores every delta in the same FULL-synchronous transaction
  // as a base. Bound replay and discard superseded content on clear/import.
  checkpointWhen: (doc, ops, { deltasSinceBase }) => {
    if (!doc.state || doc.state.revision === 1) return true;
    // Ordinary updates reach this point with the actual prepared document
    // before SQLite receives it. Counting bytes on that plain value avoids a
    // second walk through every tracked field on the transaction draft.
    const { bytes } = boundedJson(doc, RUN_DOCUMENT_MAX_BYTES, 'Saved run document');
    // Keep a small document on the usual 32-save cycle. For a large one,
    // another 32 changes smaller than 2 KiB together cost less than one
    // 64 KiB base. Even the longest replay stays below 2 MiB of operations.
    const extended = deltasSinceBase >= 31;
    if (deltasSinceBase >= 63 || (extended && bytes < 64 * 1024)) return true;
    return Buffer.byteLength(JSON.stringify(ops)) >= (extended ? 2 : 64) * 1024;
  },
});

type Run = z.infer<typeof persistenceStateSchema>;

/** Assign only changed fields of the validated, fixed-shape run. Assigning
 * the entire object defeats Pi Durable's change tracking. Large ledgers are
 * append/evict lists with stable ids. Don't re-encode every older tool result
 * when one new observation arrives or a single item goes stale. */
export function updateRunDocument(document: PersistenceDocument, previous: Run | null, next: JsonRepresentation<Run>): void {
  if (!document.state || !previous || previous.id !== next.id) {
    document.state = next;
  } else {
    const target: Record<string, JsonValue> = document.state;
    for (const key of Object.keys(previous)) if (!Object.hasOwn(next, key)) delete target[key];
    for (const key of Object.keys(next) as (keyof Run)[]) {
      const before = previous[key];
      const after = next[key];
      if (isDeepStrictEqual(before, after)) continue;
      if (key === 'progress') {
        // The baseline can hold thousands of file fingerprints. Updating a
        // counter must not copy that inventory into each durable operation.
        const progress: Record<string, JsonValue> = document.state.progress;
        for (const field of Object.keys(previous.progress)) {
          if (!Object.hasOwn(next.progress, field)) delete progress[field];
        }
        for (const field of Object.keys(next.progress) as (keyof Run['progress'])[]) {
          const value = next.progress[field];
          if (isDeepStrictEqual(previous.progress[field], value)) continue;
          if (value === undefined) delete progress[field];
          else progress[field] = jsonValue(value);
        }
      } else if (key === 'evidence' || key === 'timeline' || key === 'steering' || key === 'criteria' || key === 'childAssignments') {
        const rows: JsonValue[] = document.state[key];
        const old = previous[key];
        const fresh = next[key];
        const offset = Math.max(0, old.findIndex((row) => row.id === fresh[0]?.id));
        if (offset > 0) rows.splice(0, offset);
        if (rows.length > fresh.length) rows.splice(fresh.length);
        for (let index = 0; index < fresh.length; index++) {
          if (isDeepStrictEqual(old[index + offset], fresh[index])) continue;
          const value = jsonValue(fresh[index]!);
          if (index === rows.length) rows.push(value);
          else rows[index] = value;
        }
      } else if (after === undefined) delete target[key];
      else target[key] = jsonValue(after);
    }
  }
  if (document.events.length === 1000) document.events.shift();
  document.events.push({ goalId: next.id, revision: next.revision, status: next.status, phase: next.phase, timestamp: next.updatedAt });
}
export const RunArchive = defineDocFamily<ArchiveDocument, ArchiveDocument>({ kind: 'fate.state.goal-archive', version: 1, scope: 'session', family: true, initial: (seed) => seed, checkpointWhen: () => true });

export function canonicalProjectPath(projectPath: string): string {
  const resolved = path.resolve(projectPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}
export function identity(projectPath: string, sessionId: string): Identity {
  return identitySchema.parse({ projectPath: canonicalProjectPath(projectPath), sessionId });
}
export function hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
export function durableSessionKey(projectPath: string, sessionId: string): string {
  const value = identity(projectPath, sessionId);
  return hash(`${value.projectPath}\0${value.sessionId}`);
}
export function queueKey(projectPath: string, sessionId: string, slot: number): string {
  return hash(`${canonicalProjectPath(projectPath).normalize('NFC')}\0${sessionId}\0${slot}`);
}
export function archiveKey(projectPath: string, sessionId: string, goalId: string, revision: number): string {
  return hash(`${durableSessionKey(projectPath, sessionId)}\0${goalId}\0${revision}`);
}
export function assertIdentity(value: Identity, expected: Identity): void {
  if (canonicalProjectPath(value.projectPath) !== expected.projectPath || value.sessionId !== expected.sessionId) throw new Error('Native durable state belongs to another session.');
}
function boundedJson(value: unknown, maximum: number, label: string) {
  const encoded = JSON.stringify(value);
  const bytes = Buffer.byteLength(encoded, 'utf8');
  if (bytes > maximum) throw new Error(`${label} exceeds its size limit; previous committed state is preserved.`);
  return { encoded, bytes };
}
export function assertBytes(value: unknown, maximum: number, label: string): void {
  boundedJson(value, maximum, label);
}
/** Count and detach in one JSON round trip, before a save can queue. */
export function jsonWithinLimit<T>(value: T, maximum: number, label: string): JsonRepresentation<T> {
  return JSON.parse(boundedJson(value, maximum, label).encoded) as JsonRepresentation<T>;
}
/** JSON round-trip intentionally removes undefined optional fields before Chord. */
export function detached<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
/** Narrow Zod's optional `undefined` union to the actual strict-JSON representation. */
export function jsonValue<T>(value: T): JsonRepresentation<T> { return JSON.parse(JSON.stringify(value)) as JsonRepresentation<T>; }
export function validateBriefs(briefs: Record<string, string>): void {
  briefsSchema.parse(briefs);
  for (const [ref, text] of Object.entries(briefs)) {
    if (Buffer.byteLength(text, 'utf8') > BRIEF_MAX_BYTES || !ref.endsWith(`-${hash(text).slice(0, 16)}.txt`)) throw new Error('Native durable run brief exceeds its limit or failed its integrity check.');
  }
}
export function validateRunBrief(state: Pick<Run, 'originalBriefRef' | 'originalBriefHash'> | null, briefs: Record<string, string>): void {
  validateBriefs(briefs);
  if (state?.originalBriefRef) {
    const brief = briefs[state.originalBriefRef];
    if (brief === undefined || hash(brief) !== state.originalBriefHash) throw new Error('Native durable run source brief is missing or failed its integrity check.');
  }
}
function sortedJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedJson);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([key, item]) => [key, sortedJson(item)]));
  return value;
}
export function normalizedImport(snapshot: DurableSessionImport): DurableSessionImport {
  const parsed = detached(durableSessionImportSchema.parse(snapshot));
  const expected = identity(parsed.projectPath, parsed.sessionId);
  parsed.projectPath = expected.projectPath;
  const slots = new Set<number>();
  for (const queue of parsed.queues) {
    if (slots.has(queue.instanceSlot)) throw new Error('Duplicate imported queue instance slot.');
    slots.add(queue.instanceSlot);
    assertBytes({ ...expected, version: 1, messages: queue.messages }, QUEUE_MAX_BYTES, 'Imported message queue');
  }
  if (parsed.tasks) { assertIdentity(parsed.tasks, expected); assertBytes(parsed.tasks, TASK_MAX_BYTES, 'Imported task list'); }
  if (parsed.goal) { assertIdentity(parsed.goal, expected); assertBytes(parsed.goal, RUN_MAX_BYTES, 'Imported run snapshot'); }
  validateRunBrief(parsed.goal, parsed.briefs);
  const archives = new Set<string>();
  for (const archive of parsed.archives) {
    assertIdentity(archive.state, expected);
    assertBytes(archive.state, RUN_MAX_BYTES, 'Imported run archive');
    validateRunBrief(archive.state, archive.briefs);
    const key = archiveKey(expected.projectPath, expected.sessionId, archive.state.id, archive.state.revision);
    if (archives.has(key)) throw new Error('Duplicate imported run archive.');
    archives.add(key);
  }
  assertBytes(parsed, IMPORT_MAX_BYTES, 'Imported session');
  return parsed;
}
export function durableImportDigest(snapshot: DurableSessionImport): string { return hash(JSON.stringify(sortedJson(normalizedImport(snapshot)))); }
