import { describe, expect, it } from 'vitest';
import {
  allocateSubagentIdentity,
  deriveSubagentDisplayName,
  ensureSubagentIdentity,
  normalizeSubagentHandle,
  subagentHandle,
} from './subagentIdentity';

describe('subagent identity', () => {
  it('uses the profile name or a bounded task summary without inferring a role', () => {
    expect(deriveSubagentDisplayName('Review the authentication flow\nReturn evidence.')).toBe('Review the authentication flow');
    expect(deriveSubagentDisplayName('Implement the API migration', 'Repository Guide')).toBe('Repository Guide');
    expect(deriveSubagentDisplayName('x'.repeat(200))).toHaveLength(80);
    expect(deriveSubagentDisplayName(`A${'🎞️'.repeat(40)}`)).toBe(`A${'🎞️'.repeat(26)}`);
    expect(deriveSubagentDisplayName('   ')).toBe('Agent');
  });

  it('allocates canonical numbered handles and skips collisions', () => {
    const first = allocateSubagentIdentity({ agentName: 'direct', task: 'Review auth' }, new Set());
    const second = allocateSubagentIdentity({ task: 'Review auth' }, new Set([first.handle]));

    expect(first).toEqual({ handle: 'review-auth-1', displayName: 'Review auth' });
    expect(second).toEqual({ handle: 'review-auth-2', displayName: 'Review auth' });
  });

  it('preserves a valid durable handle but never reuses a collision', () => {
    const legacy = { handle: 'security-scout-1', displayName: 'Max  Guide', role: 'scout', agentName: 'project/Boundary Guide', task: 'Security review' };
    expect(ensureSubagentIdentity(legacy, new Set())).toEqual({ handle: 'security-scout-1', displayName: 'Max  Guide' });
    expect(ensureSubagentIdentity(legacy, new Set(['security-scout-1']))).toEqual({ handle: 'max-guide-1', displayName: 'Max  Guide' });
    expect(allocateSubagentIdentity({ agentName: legacy.agentName, task: legacy.task }, new Set()))
      .toEqual({ handle: 'boundary-guide-1', displayName: 'Boundary Guide' });
  });

  it('normalizes mention targets and provides a deterministic legacy fallback', () => {
    expect(normalizeSubagentHandle('@Auth-Reviewer-1')).toBe('auth-reviewer-1');
    expect(normalizeSubagentHandle('@bad_handle')).toBeNull();
    const legacy = { id: 'legacy-run', role: 'reviewer', task: 'Review auth' };
    expect(subagentHandle(legacy)).toMatch(/^review-auth-[a-z0-9]{6}$/u);
  });
});
