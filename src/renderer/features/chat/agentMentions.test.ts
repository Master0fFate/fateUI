import { describe, expect, it } from 'vitest';
import type { SessionSummary } from '../../../shared/contracts/ipc';
import { findSessionMentions, sessionMentionContext } from './agentMentions';

describe('saved session mentions', () => {
  it('locates a saved session mention at the caret without taking over child handles or file references', () => {
    expect(sessionMentionContext('Ask @auth-re about it', 12)).toBeNull();
    expect(sessionMentionContext('Ask ~saved-work about it', 15)).toEqual({ query: 'saved-work', start: 4, end: 15 });
    expect(sessionMentionContext('Open ~/src/file.ts', 18)).toBeNull();
    expect(sessionMentionContext('mail@example.com', 16)).toBeNull();
  });

  it('includes saved main sessions and excludes the active and live-only sessions', () => {
    const date = '2026-01-01T00:00:00.000Z';
    const ordinary = { createdAt: date, modifiedAt: date, messageCount: 2, active: false, attention: null };
    const sessions: SessionSummary[] = [
      { ...ordinary, id: 'live-1', title: 'Clarify MCP adapter', firstMessage: 'Clarify Pi MCP', path: '/p/1.jsonl', attention: 'running' },
      { ...ordinary, id: 'idle-1', title: 'Idle background', firstMessage: 'Idle', path: '/p/2.jsonl' },
      { ...ordinary, id: 'active-me', title: 'Current session', firstMessage: 'Mine', path: '/p/3.jsonl', active: true },
      { ...ordinary, id: 'done-1', title: 'Finished run', firstMessage: 'Done', path: '/p/4.jsonl', attention: 'completed' },
      { ...ordinary, id: 'live-only', title: 'Live MCP', firstMessage: 'Live MCP', path: 'live:live-only' },
    ];
    const mentions = findSessionMentions(sessions, 'active-me', 'mcp');
    expect(mentions.map((mention) => mention.id)).toEqual(['live-1']);
    expect(mentions[0]).toEqual(expect.objectContaining({ handle: 'clarify-mcp-adapter', active: true }));
    expect(findSessionMentions(sessions, 'active-me', 'done')[0]).toEqual(expect.objectContaining({ id: 'done-1', active: false }));
    expect(findSessionMentions(sessions, 'active-me', 'idle')[0]).toEqual(expect.objectContaining({ id: 'idle-1', active: false }));
    expect(findSessionMentions(sessions, 'active-me', 'current')).toEqual([]);
  });
});
