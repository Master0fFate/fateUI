import type { GoalMaxState } from './contracts/goalmaxxing';

/** Continuation limits include time spent paused or away from the session. */
export function goalElapsedMs(goal: Pick<GoalMaxState, 'elapsedMs' | 'startedAt' | 'status'>, now: number): number {
  if (goal.startedAt === null || goal.status === 'completed' || goal.status === 'cancelled') return goal.elapsedMs;
  return Math.max(goal.elapsedMs, now - goal.startedAt);
}

/** Keep limits exact, including sub-minute durations supplied through the API. */
export function formatGoalDuration(milliseconds: number): string {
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
