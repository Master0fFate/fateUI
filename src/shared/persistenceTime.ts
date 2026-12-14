import type { PersistenceState } from './contracts/persistence';

/** Continuation limits include time spent paused or away from the session. */
export function runElapsedMs(run: Pick<PersistenceState, 'elapsedMs' | 'startedAt' | 'status'>, now: number): number {
  if (run.startedAt === null || run.status === 'completed' || run.status === 'cancelled') return run.elapsedMs;
  return Math.max(run.elapsedMs, now - run.startedAt);
}

/** Keep limits exact, including sub-minute durations supplied through the API. */
export function formatRunDuration(milliseconds: number): string {
  if (milliseconds > 0 && milliseconds < 1_000) return `${milliseconds}ms`;
  const hours = Math.floor(milliseconds / 3_600_000);
  const minutes = Math.floor(milliseconds / 60_000) % 60;
  const seconds = milliseconds % 60_000 / 1_000;
  const parts: string[] = [];
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (seconds || !parts.length) parts.push(`${seconds}s`);
  return parts.join(' ');
}
