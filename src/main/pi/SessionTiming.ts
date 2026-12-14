import type { RuntimeState } from '../../shared/contracts/ipc';

type Timing = NonNullable<RuntimeState['sessionTiming']>;
interface Entry { type?: unknown; timestamp?: unknown; message?: unknown; customType?: unknown }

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

/** Overlapping root and delegated runs count once. No interval writes. */
export function updateSessionTiming(previous: Timing, active: boolean, now = Date.now()): Timing {
  if (active === (previous.startedAt !== null)) return previous;
  if (active) return { ...previous, startedAt: now };
  return {
    elapsedMs: Math.min(Number.MAX_SAFE_INTEGER, previous.elapsedMs + Math.max(0, now - previous.startedAt!)),
    startedAt: null,
  };
}
