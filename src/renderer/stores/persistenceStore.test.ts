import { beforeEach, describe, expect, it } from 'vitest';
import { persistenceIssues, persistenceView, persistenceUpdate, type PersistenceView } from '../../shared/contracts/persistence';
import { captureRunUpdate, usePersistenceStore } from './persistenceStore';

const store = usePersistenceStore.getState;
const run: PersistenceView = { id: 'run-1', projectPath: '/project', sessionId: 's1', status: 'active', revision: 1 };
beforeEach(() => { store().selectSession(run.projectPath, run.sessionId); });

describe('Persistence status', () => {
  it('keeps prompts, file state, usage and internal evidence off the slider channel', () => {
    const full = { ...run, objective: 'Private message', evidence: [{ command: 'private command' }] };
    expect(persistenceView(full)).toEqual(run);
    expect(persistenceUpdate({ ...full, type: 'persistence.snapshot', timestamp: 0 })).toEqual(run);
    expect(persistenceUpdate({ ...run, type: 'persistence.evidence' } as never)).toBeUndefined();
    expect(persistenceUpdate({ ...run, type: 'persistence.usage' } as never)).toBeUndefined();
  });
  it('explains an interruption without exposing arbitrary provider diagnostics or carrying the error into another turn', () => {
    const blocked = { ...run, status: 'blocked' as const };
    expect(persistenceView({ ...blocked, blockedReason: 'private credentials' })).toEqual(blocked);
    const interrupted = persistenceView({ ...blocked, blockedReason: persistenceIssues.interrupted });
    expect(interrupted).toEqual({ ...blocked, issue: 'interrupted' });
    expect(persistenceUpdate({ ...interrupted, type: 'persistence.status', timestamp: 1 })).toEqual(interrupted);
    expect(persistenceView({ ...interrupted, status: 'active' })).toEqual(run);
  });
  it('skips stale reads, deleted runs and events from a different project or session', () => {
    const generation = store().selectionGeneration;
    store().applyEvents([run, { ...run, status: 'verifying', revision: 3 }, { ...run, revision: 2 },
      { ...run, sessionId: 's2' }, { ...run, projectPath: '/another' }]);
    store().hydrate(generation, null);
    store().hydrate(generation, { ...run, id: 'older', revision: 99 });
    expect(store().run).toEqual({ ...run, status: 'verifying', revision: 3 });
    const update = captureRunUpdate();
    store().applyEvents([{ id: run.id, projectPath: run.projectPath, sessionId: run.sessionId, removed: true }]);
    expect(store().run).toBeNull();
    expect(store().hydrate(generation, run)).toBe(false);
    store().applyEvents([{ ...run, revision: 4 }]);
    expect(store().run).toBeNull();
    expect(update({ ...run, status: 'paused', revision: 4 })).toBe(false);
    expect(store().run).toBeNull();
  });
  it('accepts a new first revision and rejects late controls even after returning to the original session', () => {
    store().applyEvents([{ ...run, revision: 72, status: 'completed' }]);
    const update = captureRunUpdate();
    const next = { ...run, id: 'run-2' };
    store().applyEvents([next, { projectPath: run.projectPath, sessionId: run.sessionId, id: run.id, removed: true }]);
    expect(update({ ...run, revision: 73 })).toBe(false);
    expect(store().run).toEqual(next);
    const accept = captureRunUpdate();
    const generation = store().selectSession(run.projectPath, 'other');
    store().selectSession(run.projectPath, run.sessionId);
    store().applyEvents([next]);
    expect(store().hydrate(generation, run)).toBe(false);
    expect(accept({ ...next, status: 'cancelled', revision: 2 })).toBe(false);
    expect(store().run).toEqual(next);
  });
});
