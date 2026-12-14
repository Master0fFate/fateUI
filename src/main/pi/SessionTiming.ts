import type { RuntimeState } from '../../shared/contracts/ipc';

type Timing = NonNullable<RuntimeState['sessionTiming']>;
interface Entry { type?: unknown; timestamp?: unknown; message?: unknown; customType?: unknown; data?: unknown }

// Pi records the end of a compaction but not its start or whether it was
// automatic. Never charge the idle gap before a later manual compaction.
export const ACTIVE_COMPACTION = 'fate-active-compaction';

function valid(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
}

/** One pass over an already loaded active branch. Use Pi's recorded intervals,
 * including tool calls, so opening the inspector never writes or rereads a file.
 * Gaps between separate requests and an unfinished tail aren't active work. */
export function sessionTimingFromBranch(entries: readonly Entry[]): Timing {
  let total = 0;
  let previousEnd = 0;
  let started: number | null = null;
  for (const entry of entries) {
    const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : Number.NaN;
    if (entry.type === 'custom' && entry.customType === ACTIVE_COMPACTION) {
      const from = (entry.data as { startedAt?: unknown } | null)?.startedAt;
      if (valid(from) && valid(at) && from <= at) {
        total += Math.max(0, at - Math.max(previousEnd, from));
        previousEnd = Math.max(previousEnd, at);
      }
      continue;
    }
    if (entry.type === 'custom_message' && (entry.customType === 'fate-persistence-continuation' || entry.customType === 'fate-goalmax-continuation') && valid(at)) started = at;
    if (entry.type !== 'message' || !entry.message || typeof entry.message !== 'object') continue;
    const message = entry.message as { role?: unknown; timestamp?: unknown; durationMs?: unknown; stopReason?: unknown };
    if (message.role === 'user') {
      started = valid(at) ? at : valid(message.timestamp) ? message.timestamp : null;
      continue;
    }
    if (message.role !== 'assistant' && message.role !== 'toolResult') continue;
    const duration = valid(message.durationMs) ? message.durationMs : 0;
    const end = valid(at) ? at : valid(message.timestamp)
      ? message.timestamp + (message.role === 'assistant' ? duration : 0) : NaN;
    if (!valid(end)) continue;
    // A provider timestamp can be the start or end of its request. Prefer
    // Pi's admitted user/continuation entry and its final persisted reply.
    const from = started ?? (duration ? end - duration : message.timestamp);
    if (valid(from) && from <= end) {
      total += Math.max(0, end - Math.max(previousEnd, from));
      previousEnd = Math.max(previousEnd, end);
    }
    started = message.role === 'toolResult' || message.stopReason === 'toolUse' ? end : null;
  }
  return { elapsedMs: total, startedAt: null };
}

interface TurnJournal {
  getLeafId(): string | null;
  getEntry(id: string): (Entry & { parentId: string | null }) | undefined;
}

/** Reconcile just the settled turn with the timestamps used when resuming.
 * Pi keeps the parent links and entries in memory. Never scan older turns,
 * read a transcript or write a timer tick. A branch switch or missing record
 * falls back to the live interval. */
export function recordedTurnMs(journal: TurnJournal, previousLeaf: string | null): number | null {
  let cursor = journal.getLeafId();
  const visited = new Set<string>();
  const entries: Entry[] = [];
  while (cursor !== previousLeaf) {
    if (!cursor || visited.has(cursor)) return null;
    visited.add(cursor);
    const entry = journal.getEntry(cursor);
    if (!entry) return null;
    if (entry.type === 'message' || entry.type === 'custom_message' ||
      (entry.type === 'custom' && entry.customType === ACTIVE_COMPACTION)) entries.push(entry);
    cursor = entry.parentId;
  }
  if (!entries.some((entry) => entry.type === 'message' && (entry.message as { role?: unknown } | null)?.role === 'assistant')) return null;
  return sessionTimingFromBranch(entries.reverse()).elapsedMs;
}

/** Overlapping root and delegated runs count once. No interval writes. */
export function updateSessionTiming(previous: Timing, active: boolean, now = Date.now()): Timing {
  if (active === (previous.startedAt !== null)) return previous;
  if (active) return { ...previous, startedAt: now };
  return {
    elapsedMs: Math.min(Number.MAX_SAFE_INTEGER, previous.elapsedMs + Math.max(0, now - previous.startedAt!)),
    startedAt: null,
  };
}
