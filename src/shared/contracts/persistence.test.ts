import { describe, expect, it } from 'vitest';
import { persistenceBudgetSchema, persistenceCreateInputSchema, persistenceEventSchema } from './persistence';

describe('Persistence contracts', () => {
  it('defaults to no invented budget', () => {
    expect(persistenceCreateInputSchema.parse({ objective: 'Ship the feature' })).toMatchObject({
      verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null,
    });
    expect(persistenceBudgetSchema.parse({ tokenLimit: null, timeLimitMs: null, source: null })).toEqual({ tokenLimit: null, timeLimitMs: null, source: null });
    expect(() => persistenceBudgetSchema.parse({ tokenLimit: 1_000, timeLimitMs: null, source: null })).toThrow();
  });

  it('bounds commands and rejects malformed incremental events', () => {
    expect(() => persistenceCreateInputSchema.parse({ objective: 'x'.repeat(200_001) })).toThrow();
    expect(() => persistenceEventSchema.parse({ type: 'persistence.cleared', projectPath: '/project', sessionId: 's1', id: '', timestamp: 1 })).toThrow();
  });
});
