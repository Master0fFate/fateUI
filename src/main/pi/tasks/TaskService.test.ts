import { describe, expect, it, vi } from 'vitest';
import type { PersistenceState } from '../../../shared/contracts/persistence';
import type { TaskEvent } from '../../../shared/contracts/tasks';
import { isTaskListGateSatisfied } from '../../../shared/contracts/tasks';
import { TaskService } from './TaskService';
import { InMemoryTaskRepository } from './TaskRepository';

function host() {
  const events: TaskEvent[] = [];
  return { emit: vi.fn((event: TaskEvent) => { events.push(event); }), events };
}

function runFixture(overrides: Partial<PersistenceState> = {}): PersistenceState {
  const now = Date.now();
  return {
    schemaVersion: 2,
    id: 'goal-1',
    sessionId: 'session-1',
    projectPath: '/project',
    revision: 1,
    objective: 'Ship the feature',
    originalBriefRef: null,
    originalBriefHash: null,
    status: 'active',
    phase: 'implementation',
    executionState: 'idle',
    verificationLevel: 'normal',
    agentStrategy: 'auto',
    criteria: [
      { id: 'c1', title: 'Implement A', description: 'do A', required: true, status: 'pending', evidenceIds: [], ownerNodeIds: [], updatedAt: now },
      { id: 'c2', title: 'Verify the delivered result', description: 'verify', required: true, status: 'pending', evidenceIds: [], ownerNodeIds: [], updatedAt: now },
    ],
    budget: { tokenLimit: null, timeLimitMs: null, source: null },
    permission: { permissionLevel: 'edit', projectTrusted: true, revision: 1, resolvedAt: now },
    progress: { meaningfulTurnCount: 0, noProgressTurnCount: 0, repeatedFailureCount: 0, planningOnlyTurnCount: 0, changedFileCount: 0, baselineWorkspaceFingerprint: 'baseline', latestWorkspaceFingerprint: 'baseline', latestEvidenceAt: null, latestMeaningfulProgressAt: null, lastFailureFingerprint: null },
    evidence: [],
    continuation: { pending: false, attempt: 0, lastScheduledAt: null, lastSettledAt: null, reason: null },
    steering: [],
    childAssignments: [],
    tokensUsed: 0,
    tokenBaseline: 0,
    elapsedMs: 0,
    timeline: [],
    createdAt: now,
    updatedAt: now,
    startedAt: now,
    completedAt: null,
    blockedReason: null,
    failure: null,
    ...overrides,
  };
}

describe('TaskService', () => {
  it('creates ordinary tasks and advances revisions race-safely', async () => {
    const svc = new TaskService(host());
    const list = await svc.create('/project', 'session-1', { title: 'Write tests', required: true });
    expect(list.tasks).toHaveLength(1);
    expect(list.revision).toBe(1);
    expect(list.currentTaskId).toBe(list.tasks[0]!.id);
    expect(isTaskListGateSatisfied(list)).toBe(false);
  });

  it('reorders, updates, and deletes user tasks while keeping dense order', async () => {
    const svc = new TaskService(host());
    await svc.create('/project', 'session-1', { title: 'A' });
    await svc.create('/project', 'session-1', { title: 'B' });
    const ids = (await svc.create('/project', 'session-1', { title: 'C' })).tasks.map((task) => task.id);
    const reordered = await svc.reorder('/project', 'session-1', { orderedIds: [ids[2]!, ids[0]!, ids[1]!] });
    expect(reordered.tasks.map((task) => task.title)).toEqual(['C', 'A', 'B']);
    const updated = await svc.update('/project', 'session-1', { id: ids[0]!, status: 'done' });
    expect(updated.tasks.find((task) => task.id === ids[0])?.status).toBe('done');
    const deleted = await svc.delete('/project', 'session-1', { id: ids[0]! });
    expect(deleted.tasks.map((task) => task.title)).toEqual(['C', 'B']);
    expect(deleted.tasks.map((task) => task.order)).toEqual([0, 1]);
  });

  it('keeps unchanged task revisions and timestamps through progress, restarts and hand reordering', async () => {
    const repository = new InMemoryTaskRepository();
    const write = vi.spyOn(repository, 'save');
    const sink = host();
    const svc = new TaskService(sink, repository);
    const goal = runFixture();
    const sync = () => svc.syncRun('/project', 'session-1', goal);
    const first = await sync();
    for (let i = 1; i <= 20; i++) {
      goal.revision++;
      goal.tokensUsed += 50;
      goal.progress.meaningfulTurnCount++;
      goal.updatedAt++;
      expect(await sync()).toEqual(first);
    }
    expect(write).toHaveBeenCalledTimes(1);
    expect(sink.emit).toHaveBeenCalledTimes(1);
    const more = await svc.create('/project', 'session-1', { title: 'My follow-up' });
    const reordered = await svc.reorder('/project', 'session-1', { orderedIds: more.tasks.map((task) => task.id).reverse() });
    await svc.bind('/project', 'session-1');
    expect(await sync()).toEqual(reordered);
    expect(write).toHaveBeenCalledTimes(3);
    goal.criteria[0]!.status = 'active';
    const advanced = await sync();
    expect(advanced.revision).toBe(reordered.revision + 1);
    expect(advanced.tasks.map((task) => task.id)).toEqual(reordered.tasks.map((task) => task.id));
    expect(advanced.tasks.slice(0, 2)).toEqual(reordered.tasks.slice(0, 2));
    expect(advanced.tasks[2]?.status).toBe('in-progress');
    expect(await sync()).toEqual(advanced);
    expect(write).toHaveBeenCalledTimes(4);
  });

  async function startBlockedSave() {
    const repository = new InMemoryTaskRepository();
    const persist = repository.save.bind(repository);
    let notifyStarted!: () => void;
    let allowSave!: () => void;
    const started = new Promise<void>((resolve) => { notifyStarted = resolve; });
    const release = new Promise<void>((resolve) => { allowSave = resolve; });
    const write = vi.spyOn(repository, 'save').mockImplementationOnce(async (...args) => {
      notifyStarted();
      await release;
      return persist(...args);
    });
    const svc = new TaskService(host(), repository);
    const first = svc.syncRun('/project', 'session-1', runFixture());
    await started;
    return { first, repository, svc, write, allowSave };
  }

  it('orders the first goal save and a user task even when binding changes during the save', async () => {
    const { repository, svc, first, write, allowSave } = await startBlockedSave();
    const second = svc.create('/project', 'session-1', { title: 'Added while saving' });
    const completion = Promise.allSettled([first, second]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    allowSave();
    expect((await completion).map((entry) => entry.status)).toEqual(['fulfilled', 'fulfilled']);
    expect(write.mock.calls.map(([, revision]) => revision)).toEqual([null, 1]);
    expect((await repository.load('/project', 'session-1'))?.tasks.map((task) => task.title))
      .toEqual(['Implement A', 'Verify the delivered result', 'Added while saving']);
  });

  it.each(['clear', 'delete'] as const)('lets %s finish after an in-flight goal save', async (action) => {
    const { repository, svc, first, allowSave } = await startBlockedSave();
    const pending = action === 'clear' ? svc.clear('/project', 'session-1') : svc.deleteSession('/project', 'session-1');
    const completion = Promise.all([first, pending]);
    allowSave();
    const [saved] = await completion;
    expect(saved.tasks).toHaveLength(2);
    const final = await repository.load('/project', 'session-1');
    if (action === 'clear') expect(final).toMatchObject({ tasks: [], revision: 2, goalId: null });
    else expect(final).toBeNull();
    expect(svc.get('/project', 'session-1')).toEqual(final);
  });

  it('saves a manual task before a clear requested in the same tick', async () => {
    const svc = new TaskService(host());
    const adding = svc.create('/project', 'session-1', { title: 'Before clear' });
    const clearing = svc.clear('/project', 'session-1');
    const [created, cleared] = await Promise.all([adding, clearing]);
    expect(created.tasks[0]?.title).toBe('Before clear');
    expect(cleared).toMatchObject({ revision: 2, tasks: [] });
    expect(svc.get('/project', 'session-1')).toEqual(cleared);
  });

  it('rejects a staged history snapshot superseded by a commit or deletion', async () => {
    const repository = new InMemoryTaskRepository();
    const svc = new TaskService(host(), repository);
    await svc.syncRun('/project', 'session-1', runFixture());
    const publish = await svc.prepareBinding('/project', 'session-1');
    const next = await svc.create('/project', 'session-1', { title: 'Newer' });
    expect(publish()).toEqual(next);
    expect(svc.get('/project', 'session-1')).toEqual(next);
    const reopened = new TaskService(host(), repository);
    const publishOld = await reopened.prepareBinding('/project', 'session-1');
    await reopened.deleteSession('/project', 'session-1');
    expect(publishOld()).toBeNull();
    expect(reopened.hasLoaded('/project', 'session-1')).toBe(false);
  });

  it('retains stored user work when a goal advances before the first history view', async () => {
    const repository = new InMemoryTaskRepository();
    const writer = new TaskService(host(), repository);
    const first = await writer.create('/project', 'session-1', { title: 'Keep after restart' });
    const reopened = new TaskService(host(), repository);
    const next = await reopened.syncRun('/project', 'session-1', runFixture());
    expect(next.revision).toBe(first.revision + 1);
    expect(next.tasks[0]).toEqual(first.tasks[0]);
    expect(next.tasks).toHaveLength(3);
    expect(await repository.load('/project', 'session-1')).toEqual(next);
  });

  it('does not transfer tasks between goals with the same criterion IDs', async () => {
    const svc = new TaskService(host());
    const first = await svc.syncRun('/project', 'session-1', runFixture());
    const next = await svc.syncRun('/project', 'session-1', runFixture({ id: 'goal-2' }));
    expect(next.tasks).toHaveLength(2);
    for (const task of next.tasks) {
      expect(task.goalId).toBe('goal-2');
      expect(first.tasks.some((old) => old.id === task.id)).toBe(false);
    }
  });

  it('mirrors Persistence criteria into the canonical list and derives verification from evidence', async () => {
    const svc = new TaskService(host());
    const goal = runFixture();
    let synced = await svc.syncRun('/project', 'session-1', goal);
    // Two required criteria -> two goalmax tasks; list bound to the goal.
    expect(synced.goalId).toBe('goal-1');
    expect(synced.tasks.every((task) => task.source === 'goalmax' && task.goalCriterionId)).toBe(true);
    expect(synced.tasks.map((task) => task.status)).toEqual(['todo', 'todo']);
    expect(isTaskListGateSatisfied(synced)).toBe(false);

    // Criterion satisfied with NON-VERIFIER evidence but NOT yet verified: gate still closed.
    const now = Date.now();
    const withEvidence: PersistenceState = {
      ...goal,
      criteria: goal.criteria.map((criterion) => ({ ...criterion, status: 'satisfied', evidenceIds: criterion.id === 'c1' ? ['e1'] : [] })),
      evidence: [{ id: 'e1', kind: 'test', title: 't', summary: 's', criterionIds: ['c1'], source: 'root-tool', timestamp: now, current: true, command: 'pnpm test', exitCode: 0 }],
    };
    synced = await svc.syncRun('/project', 'session-1', withEvidence);
    expect(synced.tasks.find((task) => task.goalCriterionId === 'c1')?.status).toBe('done');
    expect(synced.tasks.find((task) => task.goalCriterionId === 'c1')?.verified).toBe(false);
    expect(isTaskListGateSatisfied(synced)).toBe(false);

    // Verification evidence cannot turn the task green before the completed
    // state has passed validation and committed durably.
    const verificationPending: PersistenceState = {
      ...withEvidence,
      status: 'verifying',
      phase: 'verification',
      evidence: [...withEvidence.evidence, { id: 'v1', kind: 'verification', title: 'passed', summary: 'ok', criterionIds: ['c1', 'c2'], source: 'verifier', timestamp: now, current: true }],
    };
    synced = await svc.syncRun('/project', 'session-1', verificationPending);
    expect(synced.tasks.find((task) => task.goalCriterionId === 'c1')?.verified).toBe(false);
    expect(isTaskListGateSatisfied(synced)).toBe(false);
  });

  it('treats stale verification as unverified (workspace change invalidates verifier evidence)', async () => {
    const svc = new TaskService(host());
    const now = Date.now();
    const verified: PersistenceState = {
      ...runFixture(),
      status: 'completed',
      phase: 'handoff',
      completedAt: now,
      criteria: runFixture().criteria.map((criterion) => ({ ...criterion, status: 'satisfied', evidenceIds: criterion.id === 'c1' ? ['e1'] : ['e2'] })),
      evidence: [
        { id: 'e1', kind: 'test', title: 't', summary: 's', criterionIds: ['c1'], source: 'root-tool', timestamp: now, current: true, command: 'pnpm test', exitCode: 0 },
        { id: 'e2', kind: 'test', title: 't2', summary: 's2', criterionIds: ['c2'], source: 'root-tool', timestamp: now, current: true, command: 'pnpm test', exitCode: 0 },
        { id: 'v1', kind: 'verification', title: 'passed', summary: 'ok', criterionIds: ['c1', 'c2'], source: 'verifier', timestamp: now, current: true },
      ],
    };
    let synced = await svc.syncRun('/project', 'session-1', verified);
    expect(isTaskListGateSatisfied(synced)).toBe(true);

    // Workspace change invalidates the verifier evidence (current: false).
    const stale: PersistenceState = {
      ...verified,
      status: 'active',
      phase: 'implementation',
      completedAt: null,
      evidence: verified.evidence.map((evidence) => evidence.kind === 'verification' ? { ...evidence, current: false } : evidence),
    };
    synced = await svc.syncRun('/project', 'session-1', stale);
    expect(synced.tasks.every((task) => !task.verified)).toBe(true);
    expect(isTaskListGateSatisfied(synced)).toBe(false);
  });

  it('refuses to delete or mutate Persistence-managed tasks through ordinary CRUD', async () => {
    const svc = new TaskService(host());
    await svc.syncRun('/project', 'session-1', runFixture());
    const managedTask = (await svc.get('/project', 'session-1'))!.tasks[0]!;
    await expect(svc.delete('/project', 'session-1', { id: managedTask.id })).rejects.toThrow(/Persistence manages this task/);
    await expect(svc.update('/project', 'session-1', { id: managedTask.id, status: 'done', required: false })).rejects.toThrow(/Persistence manages this task/);
    expect(svc.get('/project', 'session-1')!.tasks[0]).toEqual(managedTask);
  });

  it('rejects unknown task updates without committing a revision', async () => {
    const svc = new TaskService(host());
    const before = await svc.create('/project', 'session-1', { title: 'Known task' });
    await expect(svc.update('/project', 'session-1', { id: 'missing', status: 'done' })).rejects.toThrow(/no longer exists/);
    expect(svc.get('/project', 'session-1')).toEqual(before);
  });

  it('detaches goal tasks on clear, restoring an ordinary goal-free list', async () => {
    const svc = new TaskService(host());
    await svc.syncRun('/project', 'session-1', runFixture());
    await svc.create('/project', 'session-1', { title: 'User task' });
    await svc.detachRun('/project', 'session-1', 'goal-1');
    const cleared = await svc.get('/project', 'session-1');
    expect(cleared!.goalId).toBeNull();
    expect(cleared!.tasks.every((task) => task.source !== 'goalmax')).toBe(true);
  });

  it('emits a snapshot event for every committed revision', async () => {
    const h = host();
    const svc = new TaskService(h);
    await svc.create('/project', 'session-1', { title: 'A' });
    await svc.create('/project', 'session-1', { title: 'B' });
    await svc.create('/project', 'session-1', { title: 'C' });
    const snapshots = h.events.filter((event) => event.type === 'tasklist.snapshot');
    // Three creates each commit and emit exactly one snapshot (revision 1, 2, 3).
    expect(snapshots.length).toBe(3);
    expect(snapshots.at(-1)!.list!.revision).toBe(3);
  });
});
