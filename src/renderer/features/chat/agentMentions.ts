import type { SessionSummary } from '../../../shared/contracts/ipc';

interface SessionMentionContext {
  query: string;
  start: number;
  end: number;
}

export interface SessionMention {
  id: string;
  handle: string;
  displayName: string;
  status: string;
  task: string;
  active: boolean;
}

/** Handle for a saved session mention, derived from its title. */
function sessionMentionHandle(title: string, sessionId: string): string {
  const slug = title.toLocaleLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 28);
  return slug || `session-${sessionId.slice(0, 8)}`;
}

export function sessionMentionContext(draft: string, caret: number): SessionMentionContext | null {
  const boundedCaret = Math.max(0, Math.min(draft.length, caret));
  const beforeCaret = draft.slice(0, boundedCaret);
  const match = /(^|\s)~([a-z0-9-]*)$/iu.exec(beforeCaret);
  if (!match) return null;
  const before = match[2] ?? '';
  const start = boundedCaret - before.length - 1;
  const after = /^[a-z0-9-]*/iu.exec(draft.slice(boundedCaret))?.[0] ?? '';
  return { query: `${before}${after}`.toLocaleLowerCase(), start, end: boundedCaret + after.length };
}

function mentionScore(query: string, handle: string, name: string, task: string): number {
  if (!query) return 1;
  if (handle === query) return 100;
  if (handle.startsWith(query)) return 90;
  if (name.startsWith(query)) return 80;
  if (handle.includes(query)) return 70;
  if (name.includes(query)) return 60;
  return task.includes(query) ? 30 : -1;
}

export function findSessionMentions(
  sessions: readonly SessionSummary[],
  activeSessionId: string | null,
  query: string,
  limit = 8,
): SessionMention[] {
  const normalized = query.trim().replace(/^~/u, '').toLocaleLowerCase();
  const candidates: Array<SessionMention & { score: number; index: number }> = [];
  // The active session is excluded — the composer already sends to it directly.
  for (const [index, session] of sessions.entries()) {
    if (session.id === activeSessionId || session.path.startsWith('live:')) continue;
    const displayName = session.title || 'Untitled session';
    const handle = sessionMentionHandle(displayName, session.id);
    const active = session.attention === 'running';
    const score = mentionScore(normalized, handle, displayName.toLocaleLowerCase(), (session.firstMessage ?? '').toLocaleLowerCase());
    if (score >= 0) candidates.push({ id: session.id, handle, displayName, status: session.attention ?? 'saved', task: session.firstMessage ?? 'Saved session', active, score, index });
  }
  return candidates
    .sort((left, right) => Number(right.active) - Number(left.active) || right.score - left.score || left.displayName.localeCompare(right.displayName) || left.index - right.index)
    .slice(0, Math.max(0, limit))
    .map(({ score: _score, index: _index, ...mention }) => mention);
}
