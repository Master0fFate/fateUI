import { describe, expect, it, vi } from 'vitest';
import type { PersistenceEvent, PersistenceCreateInput } from '../../../shared/contracts/persistence';
import { isTaskListGateSatisfied, type TaskEvent } from '../../../shared/contracts/tasks';
import { PersistenceCoordinator, type PersistenceCoordinatorHost, type PersistenceRuntimeChild, type PersistenceRuntimeSnapshot } from './PersistenceCoordinator';
import { InMemoryPersistenceRepository } from './PersistenceRepository';
import { attestArtifactRead } from './PersistenceArtifactRead';
import { persistenceCapsule } from './PersistencePrompt';
import { TaskService } from '../tasks/TaskService';
import { InMemoryTaskRepository } from '../tasks/TaskRepository';

function fixture(taskService: TaskService | null = null) {
  const events: PersistenceEvent[] = [];
  const runtime: PersistenceRuntimeSnapshot = {
    projectPath: '/project', sessionId: 'session-1', projectTrusted: true, permissionLevel: 'edit',
    idle: true, streaming: false, queuedUserMessages: 0, tokensUsed: 100, activeChildren: 0, activeWorkflows: 0, children: [],
  };
  const host: PersistenceCoordinatorHost = {
    runtime: vi.fn((sessionId) => !sessionId || sessionId === runtime.sessionId ? { ...runtime } : null),
    continueRun: vi.fn(async () => undefined),
    abortRun: vi.fn(async () => undefined),
    verifyRun: vi.fn(async () => ({ verdict: 'pass' as const, report: 'VERDICT: pass\nFINDINGS:\n- note — all — current repository — none\nUNCERTAINTY: none', nodeId: 'verifier-1' })),
    persistSessionEvent: vi.fn(),
    emit: vi.fn((event) => { events.push(event); }),
  };
  const repository = new InMemoryPersistenceRepository();
  const progress = { capture: vi.fn(async () => ({ fingerprint: 'baseline', changedFileCount: 0, paths: [] as string[], repository: true })) };
  const coordinator = new PersistenceCoordinator(host, repository, progress as never, taskService);
  return { coordinator, host, runtime, repository, events, progress };
}

function startTestRun(coordinator: PersistenceCoordinator, input: PersistenceCreateInput, sessionId = 'session-1',
  launch = { assertCurrent: () => {}, start: async () => true }) {
  return coordinator.create(input, sessionId, launch);
}

// Exercise the model's completion report and the exact settlement hook used
// by Pi. No privileged user command is needed to enter verification.
async function finishTurn(coordinator: PersistenceCoordinator) {
  await coordinator.report('session-1', { outcome: 'completion-candidate', summary: 'Ready for verification' });
  await coordinator['onRootSettled']('session-1');
  return coordinator.get('/project', 'session-1')!;
}

async function checkpoint(coordinator: PersistenceCoordinator) {
  await coordinator['checkpoint']('session-1', 'Saving run progress');
  return coordinator.get('/project', 'session-1')!;
}

async function captureTestPlan(coordinator: PersistenceCoordinator): Promise<void> {
  const current = (await coordinator.statusForModel('session-1')).details;
  if (current.timeline.some((event) => event.summary.startsWith('Execution task plan captured:'))) return;
  await coordinator.report('session-1', {
    outcome: 'progress', phase: 'planning', summary: 'Captured the test execution plan.', taskPlan: [
      { title: 'Implement the requested result', detail: 'Complete the concrete implementation work described by the persisted objective.' },
      { title: 'Exercise the changed behavior', detail: 'Run focused checks that demonstrate the requested behavior and relevant edge cases.' },
    ],
  });
}

async function addCompletionEvidence(coordinator: PersistenceCoordinator, outcome: 'progress' | 'completion-candidate' = 'progress'): Promise<void> {
  await captureTestPlan(coordinator);
  coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'completion-test', toolName: 'bash', args: { command: 'pnpm test' } } as never);
  await coordinator.captureToolWorkspace('session-1', 'completion-test', 'bash', 'before');
  await coordinator.captureToolWorkspace('session-1', 'completion-test', 'bash', 'after');
  coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'completion-test', toolName: 'bash', result: 'passed', isError: false } as never);
  const state = (await coordinator.statusForModel('session-1')).details;
  const evidence = state.evidence.findLast((item) => item.kind === 'test' && item.current && item.exitCode === 0);
  if (!evidence) throw new Error('Expected current test evidence.');
  await coordinator.report('session-1', {
    outcome,
    summary: outcome === 'completion-candidate' ? 'Ready for verification' : 'Current test evidence recorded.',
    criterionUpdates: state.criteria.filter((criterion) => criterion.required).map((criterion) => ({ criterionId: criterion.id, status: 'satisfied', evidenceIds: [evidence.id] })),
  });
}

describe('Persistence coordinator', () => {
  it('can recover the entire saved request after compaction without copying the run into every Pi tool result', async () => {
    const { coordinator, repository } = fixture();
    const objective = 'A'.repeat(8191) + '🪐' + 'B'.repeat(8_191) + '\nLast requirement: keep the original files.';
    const created = await startTestRun(coordinator, { objective, verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    expect(persistenceCapsule(created)).toContain('briefOffset 0');
    let restored = '';
    do {
      const { text } = await coordinator.statusForModel('session-1', restored.length);
      const split = text.indexOf('\n');
      restored += text.slice(split + 1);
      expect(text).not.toContain('�');
      expect(text.slice(0, split)).toContain(restored.length === objective.length ? 'End of brief' : 'Next briefOffset ' + restored.length);
    } while (restored.length < objective.length);
    expect(restored).toEqual(objective);
    const status = coordinator.createTools().find((tool) => tool.name === 'persistence_status')!;
    const response = await status.execute('status', {}, undefined, undefined, { sessionManager: { getSessionId: () => 'session-1' } } as never);
    expect(JSON.stringify(response.details).length).toBeLessThan(200);
    expect(JSON.stringify(response.details)).not.toContain('projectPath');
    repository.briefs.clear();
    await expect(coordinator.statusForModel('session-1', 0)).rejects.toThrow('integrity');
    await coordinator.dispose();
  });

  it('binds the review hint to one tool call without reading the workspace again or claiming completion', async () => {
    const { coordinator, runtime, progress } = fixture();
    const id = runtime.sessionId;
    const clean = { fingerprint: 'a', changedFileCount: 0, paths: [], repository: true, artifactScope: 'doc', fileFacts: new Map() };
    progress.capture.mockResolvedValue(clean);
    await startTestRun(coordinator, { objective: 'Update the schedule', agentStrategy: 'auto',
      verificationLevel: 'normal', tokenLimit: null, timeLimitMs: null });
    runtime.idle = false;
    runtime.streaming = true;
    coordinator.observeSessionEvent(id, { type: 'agent_start' });
    const file = 'schedule.md';
    const edited = { ...clean, fingerprint: 'b', changedFileCount: 1, paths: [file],
      fileFacts: new Map([[file, { value: 'updated', regular: true }]]) };
    const act = async (toolName: string, toolCallId: string, result: object) => {
      coordinator.observeSessionEvent(id, { type: 'tool_execution_start', toolCallId, toolName, args: { path: file } });
      await coordinator.captureToolWorkspace(id, toolCallId, toolName, 'before');
      await coordinator.captureToolWorkspace(id, toolCallId, toolName, 'after', result);
      coordinator.observeSessionEvent(id, { type: 'tool_execution_end', toolCallId, toolName, result, isError: false });
    };
    progress.capture.mockResolvedValue(edited);
    await act('edit', 'save', {});
    await act('read', 'read', attestArtifactRead({}, file, 2, [[1, 2]], true));
    const count = progress.capture.mock.calls.length;
    expect(await coordinator.documentReview(id, 'save')).toBeUndefined();
    const review = await coordinator.documentReview(id, 'read');
    expect(review).toContain('persistence_complete');
    const run = coordinator.get(runtime.projectPath, id)!;
    expect(run.status).toBe('active');
    for (const item of run.evidence.filter((entry) => entry.source === 'root-tool')) expect(review).toContain(item.id);
    runtime.queuedUserMessages = 1;
    expect(await coordinator.documentReview(id, 'read')).toBeUndefined();
    runtime.queuedUserMessages = 0;
    runtime.activeWorkflows = 1;
    expect(await coordinator.documentReview(id, 'read')).toBeUndefined();
    runtime.activeWorkflows = 0;
    expect(progress.capture).toHaveBeenCalledTimes(count);
    await act('read', 'unattested', {});
    expect(await coordinator.documentReview(id, 'read')).toBeUndefined();
    expect(await coordinator.documentReview(id, 'unattested')).toBeUndefined();
    const mixed = { ...edited, fingerprint: 'c', fileFacts: new Map(edited.fileFacts).set('app.ts', { value: 'updated', regular: true }) };
    progress.capture.mockResolvedValue(mixed);
    await act('read', 'mixed', attestArtifactRead({}, file, 2, [[1, 2]], true));
    expect(await coordinator.documentReview(id, 'mixed')).toBeUndefined();
    await coordinator.dispose();
  });

  it('bounds unchanged completion retries inside one Pi turn even with new result IDs and timings', async () => {
    const { coordinator, progress, runtime, host } = fixture();
    runtime.permissionLevel = 'full-access';
    const id = runtime.sessionId;
    const run = await startTestRun(coordinator, { objective: 'Implement and check the app', verificationLevel: 'normal', agentStrategy: 'off', tokenLimit: null, timeLimitMs: null });
    coordinator.observeSessionEvent(id, { type: 'agent_start' });
    progress.capture.mockResolvedValue({ fingerprint: 'after-edit', changedFileCount: 1, paths: ['src/app.ts'], repository: false });
    let count = 0;
    async function attempt() {
      const toolCallId = 'cmd-' + ++count;
      coordinator.observeSessionEvent(id, { type: 'tool_execution_start', toolCallId, toolName: 'bash', args: { command: 'python demo.py' } } as never);
      await coordinator.captureToolWorkspace(id, toolCallId, 'bash', 'before');
      await coordinator.captureToolWorkspace(id, toolCallId, 'bash', 'after');
      coordinator.observeSessionEvent(id, { type: 'tool_execution_end', toolCallId, toolName: 'bash', result: 'done in ' + count + 'ms', isError: false } as never);
      const entry = (await coordinator.statusForModel(id)).details.evidence.at(-1)!;
      return coordinator.requestCompletion(id, { summary: 'Finished ' + count, criterionEvidence: [{ criterionId: run.criteria[0]!.id, evidenceIds: [entry.id] }] });
    }
    const batch = () => coordinator.endRepeatingToolLoop(id, {
      message: { provider: 'openai', model: 'fixture', content: [{ type: 'toolCall', id: 'x', name: 'codemode', arguments: {} }] },
      toolResults: [{ toolName: 'codemode', toolCallId: 'x', content: [], isError: false }],
    });
    expect((await attempt()).details.status).toBe('active');
    expect((await attempt()).text).toContain('Change approach');
    expect((await attempt()).details.status).toBe('active');
    expect(batch()).toBe(false);
    const outcome = await attempt();
    expect(outcome.details).toMatchObject({ status: 'blocked', blockedReason: expect.stringContaining('passing check') });
    const late = await coordinator.report(id, { outcome: 'progress', summary: 'Late progress in the same Code Mode call' });
    expect(late.details).toMatchObject({ status: 'blocked', blockedReason: outcome.details.blockedReason });
    expect(batch()).toBe(true);
    await coordinator['onRootSettled'](id);
    expect(host.continueRun).not.toHaveBeenCalled();
    await coordinator.prepareUserTurn(id);
    coordinator.observeSessionEvent(id, { type: 'agent_start' });
    expect((await attempt()).details.status).toBe('active');
    await addCompletionEvidence(coordinator);
    expect((await coordinator.requestCompletion(id, { summary: 'Verified.' })).details.status).toBe('completed');
    await coordinator.dispose();
  });

  it('gives new work, steering and running children priority over a completion loop', async () => {
    const { coordinator, progress, runtime } = fixture();
    const id = runtime.sessionId;
    runtime.permissionLevel = 'full-access';
    await startTestRun(coordinator, { objective: 'Record and verify the outcome', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    const check = () => coordinator.requestCompletion(id, { summary: 'Finished' });
    coordinator.observeSessionEvent(id, { type: 'agent_start' });
    for (const field of ['queuedUserMessages', 'activeChildren', 'activeWorkflows'] as const) {
      runtime[field] = 1;
      for (let i = 0; i < 4; i++) expect((await check()).details.status).toBe('active');
      runtime[field] = 0;
    }
    for (let i = 0; i < 3; i++) expect((await check()).details.status).toBe('active');
    progress.capture.mockResolvedValue({ fingerprint: 'changed', changedFileCount: 1, paths: ['src/app.ts'], repository: false });
    expect((await check()).text).not.toContain('Change approach');
    expect((await check()).details.status).toBe('active');
    coordinator.observeSessionEvent(id, { type: 'message_start', message: { role: 'user', content: 'New work', timestamp: 0 } });
    expect((await check()).text).not.toContain('Change approach');
    await addCompletionEvidence(coordinator);
    expect((await check()).details.status).toBe('completed');
    await coordinator.dispose();
  });

  it('recovers once per request from clipped Persistence calls and bounds batches with different lengths', async () => {
    const { coordinator, runtime, host } = fixture();
    const id = runtime.sessionId;
    await startTestRun(coordinator, {
      objective: 'Check the file', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null,
    });
    coordinator.observeSessionEvent(id, { type: 'agent_start' });
    let count = 0;
    const clipped = (n: number, name = 'persistence_complete') => {
      const calls = Array.from({ length: n }, () => ({
        type: 'toolCall' as const, id: String(++count), name, arguments: { summary: 'clipped secret ' + count },
      }));
      return coordinator.endRepeatingToolLoop(id, {
        message: { provider: 'openai', model: 'fixture', stopReason: 'length', content: calls },
        toolResults: calls.map((call) => ({ toolName: name, toolCallId: call.id, isError: true, content: [] })),
      });
    };
    expect(clipped(4)).toBe(false);
    expect(coordinator.controlRecovery(id, '4')).toContain('exactly one');
    expect(coordinator.controlRecovery(id, '4')).not.toContain('clipped secret');
    expect(coordinator.controlRecovery(id, '3')).toBeUndefined();
    expect(clipped(2)).toBe(false);
    expect(clipped(1, 'edit')).toBe(false);
    expect(coordinator.controlRecovery(id, '7')).toBeUndefined();
    expect([clipped(5), clipped(2)]).toEqual([false, false]);
    coordinator.observeSessionEvent(id, { type: 'message_start', message: { role: 'user', content: 'Use the new file', timestamp: 0 } });
    expect(coordinator.controlRecovery(id, String(count))).toBeUndefined();
    expect([clipped(3), clipped(1), clipped(4)]).toEqual([false, false, true]);
    await coordinator['onRootSettled'](id);
    expect((await coordinator.statusForModel(id)).details).toMatchObject({
      status: 'blocked', blockedReason: expect.stringContaining('output limit'),
    });
    expect(host.continueRun).not.toHaveBeenCalled();
    await coordinator.dispose();
  });

  it('bounds unchanged status polling and progress-only reports without interrupting paging or pending work', async () => {
    const { coordinator, runtime, host } = fixture();
    const id = runtime.sessionId;
    await startTestRun(coordinator, {
      objective: 'Check the file', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null,
    });
    coordinator.observeSessionEvent(id, { type: 'agent_start' });
    let count = 0;
    const batch = (args: Record<string, number | string> = {}, name = 'persistence_status') => {
      const key = String(++count);
      return coordinator.endRepeatingToolLoop(id, {
        message: { provider: 'openai', model: 'fixture', content: [{ type: 'toolCall', id: key, name, arguments: args }] },
        toolResults: [{ toolName: name, toolCallId: key, isError: false, content: [] }],
      });
    };
    for (let i = 0; i < 6; i++) expect(batch({ briefOffset: i * 8192 })).toBe(false);
    for (const field of ['queuedUserMessages', 'activeChildren', 'activeWorkflows'] as const) {
      runtime[field] = 1;
      for (let i = 0; i < 5; i++) expect(batch()).toBe(false);
      expect(coordinator.controlRecovery(id, String(count))).toBeUndefined();
      runtime[field] = 0;
    }
    expect([batch(), batch()]).toEqual([false, false]);
    expect(coordinator.controlRecovery(id, String(count))).toContain('unchanged');
    expect(batch({ path: 'report.md' }, 'read')).toBe(false);
    expect(coordinator.controlRecovery(id, String(count))).toBeUndefined();
    const progress = () => batch({ outcome: 'progress', summary: 'Still working ' + count }, 'persistence_report');
    expect([progress(), batch(), progress(), batch()]).toEqual([false, false, false, true]);
    await coordinator['onRootSettled'](id);
    expect((await coordinator.statusForModel(id)).details).toMatchObject({
      status: 'blocked', blockedReason: expect.stringContaining('polling'),
    });
    expect(host.continueRun).not.toHaveBeenCalled();
    await coordinator.dispose();
  });

  it('only ends three consecutive identical failures without pending work in Persistence', async () => {
    const { coordinator, runtime, repository, host } = fixture();
    const id = runtime.sessionId;
    await startTestRun(coordinator, {
      objective: 'Check the file', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null,
    }, id, { assertCurrent: () => {}, start: async () => true });
    runtime.idle = false;
    runtime.streaming = true;
    coordinator.observeSessionEvent(id, { type: 'agent_start' });
    let count = 0;
    const batch = (file = 'file', text = 'ENOENT', ok = false) => {
      const key = String(++count);
      return coordinator.endRepeatingToolLoop(id, {
        message: { provider: 'openai', model: 'fixture', content: [
          { type: 'toolCall', id: key, name: 'read', arguments: { path: file } },
          { type: 'toolCall', id: key + 'b', name: 'read', arguments: { path: 'other' } },
        ] },
        // Tool results can arrive in a different order.
        toolResults: [
          { toolName: 'read', toolCallId: key + 'b', content: [{ type: 'text', text: 'not found' }], isError: !ok },
          { toolName: 'read', toolCallId: key, content: [{ type: 'text', text }], isError: true },
        ],
      });
    };
    expect([batch(), batch(), batch('other'), batch(), batch(), batch('file', 'EACCES')]).not.toContain(true);
    expect([batch(), batch(), batch('file', 'ENOENT', true), batch(), batch()]).not.toContain(true);
    coordinator.observeSessionEvent(id, { type: 'message_start', message: { role: 'user', content: 'Please retry', timestamp: 0 } });
    expect([batch(), batch()]).not.toContain(true);
    for (const field of ['queuedUserMessages', 'activeChildren', 'activeWorkflows'] as const) {
      runtime[field] = 1;
      expect(batch()).toBe(false);
      runtime[field] = 0;
      expect([batch(), batch()]).not.toContain(true);
    }
    expect(batch()).toBe(true);
    expect((await repository.load('/project', id))?.revision).toBe(1);
    runtime.streaming = false;
    runtime.idle = true;
    coordinator.observeSessionEvent(id, { type: 'agent_settled' } as never);
    await vi.waitFor(async () => expect(await repository.load('/project', id)).toMatchObject({
      status: 'blocked', blockedReason: expect.stringContaining('failed three times'),
    }));
    expect(host.continueRun).not.toHaveBeenCalled();
    await coordinator.dispose();
  });

  it.each(['running', 'verification', 'pending', 'settled'] as const)(
    'shows Resume for a saved %s Persistence objective without changing it or waking the runtime', async (phase) => {
      const { coordinator, host, progress, repository } = fixture();
      const saved = await startTestRun(coordinator, {
        objective: 'Check the meeting note', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null,
      }, 'session-1', { assertCurrent: () => {}, start: async () => true });
      await coordinator.dispose();
      await repository.save({
        ...saved, revision: 2, executionState: phase === 'running' ? 'running-root' : 'idle',
        status: phase === 'verification' ? 'verifying' : 'active',
        continuation: { ...saved.continuation, pending: phase === 'pending' },
      }, 1);
      const restored = new PersistenceCoordinator(host, repository, progress as never);
      const before = await repository.load('/project', 'session-1');
      vi.clearAllMocks();
      const view = await restored.preview('/project', 'session-1');
      expect(view).toMatchObject({
        id: saved.id, revision: 2, status: 'blocked', executionState: 'idle', continuation: { pending: false },
        blockedReason: expect.stringContaining(phase === 'settled' ? 'between turns' : 'interrupted'),
      });
      expect(restored.hasLoaded('/project', 'session-1')).toBe(false);
      expect(await repository.load('/project', 'session-1')).toEqual(before);
      expect(progress.capture).not.toHaveBeenCalled();
      expect(host.runtime).not.toHaveBeenCalled();
      expect(host.emit).not.toHaveBeenCalled();
      expect(host.persistSessionEvent).not.toHaveBeenCalled();
      expect(host.continueRun).not.toHaveBeenCalled();
      await restored.dispose();
    });

  it.each(['interrupted', 'workspace', 'permission', 'untrusted', 'unchanged'] as const)(
    'restores Persistence from a %s checkpoint without replaying uncertain actions', async (scenario) => {
      const { coordinator, repository, runtime, host, progress } = fixture();
      const saved = await startTestRun(coordinator, {
        objective: 'Deliver the whole change', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null,
      }, 'session-1', { assertCurrent: () => {}, start: async () => true });
      await coordinator.dispose();
      if (scenario !== 'interrupted') await repository.save({ ...saved, revision: 2, executionState: 'idle' }, 1);
      if (scenario === 'workspace') progress.capture.mockResolvedValue({ fingerprint: 'changed', changedFileCount: 1, paths: ['src/file.ts'], repository: true });
      if (scenario === 'permission') runtime.permissionLevel = 'full-access';
      if (scenario === 'untrusted') runtime.projectTrusted = false;
      const restored = new PersistenceCoordinator(host, repository, progress as never);
      const state = await restored.bind('/project', 'session-1');
      expect(state?.id).toBe(saved.id);
      if (scenario !== 'unchanged') {
        expect(state).toMatchObject({ status: 'blocked', executionState: 'idle', blockedReason: expect.stringContaining('before resuming') });
        expect(host.continueRun).not.toHaveBeenCalled();
        if (scenario === 'untrusted') { await restored.dispose(); return; }
        await restored.control({ action: 'resume', runId: saved.id });
      }
      await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledTimes(1));
      await restored.dispose();
    });

  it('persists before starting and schedules exactly one evidence-backed continuation after settle', async () => {
    const { coordinator, host, runtime, repository } = fixture();
    const run = await startTestRun(coordinator, { objective: 'Implement and test the control plane', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    expect(await repository.load('/project', 'session-1')).toMatchObject({ id: run.id, revision: 2 });
    expect(host.persistSessionEvent).toHaveBeenCalledWith('session-1', expect.objectContaining({ id: run.id, executionState: 'running-root' }));
    expect(persistenceCapsule(run)).toContain('PERSISTENCE OBJECTIVE · ACTIVE');

    runtime.idle = false; runtime.streaming = true;
    coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'status-1', toolName: 'persistence_status', args: {} } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'edit-1', toolName: 'edit', args: { path: 'src/app.ts' } } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'edit-1', toolName: 'edit', result: { content: [{ type: 'text', text: 'done' }] }, isError: false } as never);
    runtime.idle = true; runtime.streaming = false; runtime.tokensUsed = 250;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);

    await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledOnce());
    const current = await repository.load('/project', 'session-1');
    expect(current).toMatchObject({ status: 'active', executionState: 'running-root', tokensUsed: 150 });
    expect(current?.evidence.some((evidence) => evidence.kind === 'file' && evidence.path === 'src/app.ts')).toBe(true);
    expect(current?.progress.meaningfulTurnCount).toBe(1);
  });

  it('records implementation work without an execution task plan', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Implement the settings workflow', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    runtime.idle = false; runtime.streaming = true;
    coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'edit-early', toolName: 'edit', args: { path: 'src/settings.ts' } } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'edit-early', toolName: 'edit', result: 'done', isError: false } as never);
    runtime.idle = true; runtime.streaming = false;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);

    await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledOnce());
    expect((await coordinator.statusForModel('session-1')).details).toMatchObject({ status: 'active', taskPlanCaptured: false });
  });

  it('continues after a working turn that never uses the Persistence tools', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Implement and verify the release', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    runtime.idle = false; runtime.streaming = true;
    coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'edit-silent', toolName: 'edit', args: { path: 'src/release.ts' } } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'edit-silent', toolName: 'edit', result: 'done', isError: false } as never);
    runtime.idle = true; runtime.streaming = false;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);

    await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledOnce());
    expect((await coordinator.statusForModel('session-1')).details).toMatchObject({ status: 'active', blockedReason: null });
  });

  it('shows fresh inspection IDs once when a simple progress report follows a read', async () => {
    const { coordinator, runtime } = fixture();
    runtime.permissionLevel = 'read-only';
    const run = await startTestRun(coordinator, {
      objective: 'Compare Friday closing times in the schedule.',
      verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null,
    });
    const progress = () => coordinator.report('session-1', {
      outcome: 'progress', phase: 'research', summary: 'Checking the schedule.',
    });
    const inspect = (path: string) => {
      coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: path, toolName: 'read', args: { path } } as never);
      coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: path, toolName: 'read', result: 'Friday closes at 19:15', isError: false } as never);
    };

    expect((await progress()).text).toBe('Run progress recorded.');
    inspect('schedule.md');
    const first = await progress();
    const proof = first.details.evidence.at(-1)!;
    expect(first.text).toContain(proof.id);
    expect(first.text).toContain(run.criteria[0]!.id);
    expect(first.text).not.toContain(run.criteria[1]!.id);
    expect(first.text).not.toContain('19:15');
    expect(first.details.criteria[0]?.evidenceIds).toEqual([]);
    expect((await progress()).text).toBe('Run progress recorded.');

    inspect('exceptions.md');
    const second = await progress();
    expect(second.text).toContain(second.details.evidence.at(-1)!.id);
    expect(second.details.status).toBe('active');
    const invented = await coordinator.requestCompletion('session-1', {
      summary: 'The file was read.', criterionEvidence: [{ criterionId: run.criteria[0]!.id, evidenceIds: ['read-schedule-md'] }],
    });
    expect(invented.details.status).toBe('active');
    expect(invented.text).toContain('Completion was not accepted');
    await captureTestPlan(coordinator);
    inspect('holidays.md');
    expect((await progress()).text).toBe('Run progress recorded.');
  });

  it('supplies fresh task and evidence IDs after a plan replaces the initial criteria', async () => {
    const { coordinator } = fixture();
    const original = await startTestRun(coordinator, {
      objective: 'Read the project test report and confirm the release checks.',
      verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null,
    });
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'qa', toolName: 'bash', args: { command: 'pnpm test' } } as never);
    await coordinator.captureToolWorkspace('session-1', 'qa', 'bash', 'before');
    await coordinator.captureToolWorkspace('session-1', 'qa', 'bash', 'after');
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'qa', toolName: 'bash', result: 'passed', isError: false } as never);
    const plan = await coordinator.report('session-1', {
      outcome: 'progress', summary: 'Test report available.', taskPlan: [
        { title: 'Identify the passing suites', detail: 'Read the output and collect the names of the suites that ran successfully.' },
        { title: 'Check the release requirements', detail: 'Compare those suites against the required application checks.' },
      ],
    });
    const tasks = plan.details.criteria.filter((item) => item.title !== 'Verify the delivered result');
    const evidence = plan.details.evidence.find((item) => item.current && item.kind === 'test')!;
    expect(tasks).toHaveLength(2);
    expect(plan.text).toContain(evidence.id);
    expect(plan.text).toContain('replaced the original IDs');
    expect(plan.text).toContain('separate {criterionId, evidenceIds}');
    for (const item of tasks) expect(plan.text).toContain(item.id);
    for (const item of original.criteria) expect(plan.text).not.toContain(item.id);
    expect(plan.text).not.toContain(plan.details.criteria.at(-1)!.id);

    // A mixed follow-up must not invite the model to submit another initial plan.
    await expect(coordinator.report('session-1', {
      outcome: 'progress', summary: 'Checked the test report.',
      taskPlan: tasks.map((task) => ({ title: task.title, detail: task.description })),
      criterionUpdates: [{ criterionId: tasks[0]!.id, status: 'satisfied', evidenceIds: [evidence.id] }],
    })).rejects.toThrow(expect.objectContaining({
      message: expect.stringMatching(new RegExp('already captured.*Omit taskPlan[\\s\\S]*' + tasks[0]!.id)),
    }));
    expect((await coordinator.statusForModel('session-1')).details.criteria).toEqual(plan.details.criteria);

    // The earlier IDs must not finish the new plan, even with genuine evidence.
    const retry = await coordinator.requestCompletion('session-1', {
      summary: 'The report passed.', criterionEvidence: [{ criterionId: original.criteria[0]!.id, evidenceIds: [evidence.id] }],
    });
    expect(retry.details.status).toBe('active');
    expect(retry.text).toContain('Completion was not accepted');
    expect(retry.text).toContain(evidence.id);
    expect(retry.text).toContain('does not exist');
    expect(retry.text).not.toContain(original.criteria[0]!.id);
    for (const task of tasks) expect(retry.text).toContain(task.id);
    const completed = await coordinator.requestCompletion('session-1', {
      summary: 'Both suites passed.', criterionEvidence: tasks.map(({ id }) => ({ criterionId: id, evidenceIds: [evidence.id] })),
    });
    expect(completed.details.status).toBe('completed');
  });

  it('accepts reports without a plan and still requires completion evidence', async () => {
    const { coordinator } = fixture();
    await startTestRun(coordinator, { objective: 'Implement and validate the settings workflow', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });

    await expect(coordinator.report('session-1', { outcome: 'progress', phase: 'implementation', summary: 'Started implementation.' })).resolves.toMatchObject({ details: { status: 'active', taskPlanCaptured: false } });
    const unplanned = (await coordinator.statusForModel('session-1')).details;
    await expect(coordinator.requestCompletion('session-1', {
      summary: 'Premature completion.',
      criterionEvidence: [{ criterionId: unplanned.criteria[0]!.id, evidenceIds: ['missing-evidence'] }],
    })).resolves.toMatchObject({ text: expect.stringContaining('Completion was not accepted'), details: { status: 'active' } });
    await expect(coordinator.report('session-1', { outcome: 'blocked', phase: 'implementation', summary: 'Blocked.', blocker: 'A dependency is unavailable.' })).resolves.toMatchObject({ details: { phase: 'implementation', status: 'blocked' } });
  });

  it('rejects copied, placeholder, duplicate, and model-owned verification plan items', async () => {
    const { coordinator } = fixture();
    const objective = 'Build a polished settings workflow with validation, persistence, tests, and recovery states.';
    await startTestRun(coordinator, { objective, verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    const reportPlan = (taskPlan: NonNullable<Parameters<PersistenceCoordinator['report']>[1]['taskPlan']>) => coordinator.report('session-1', {
      outcome: 'progress', phase: 'planning', summary: 'Prepared the work plan.', taskPlan,
    });
    const safeTask = { title: 'Trace the settings data flow', detail: 'Map the renderer, preload, persistence, and validation boundaries.' };

    await expect(reportPlan([safeTask, { title: 'Implement the workflow', detail: objective }])).rejects.toThrow(/cannot copy the full objective/);
    await expect(reportPlan([safeTask, { title: 'Implement the workflow', detail: 'Do the work.' }])).rejects.toThrow(/placeholder text/);
    await expect(reportPlan([safeTask, { title: safeTask.title, detail: 'Record a second set of implementation notes.' }])).rejects.toThrow(/duplicates another task/);
    await expect(reportPlan([safeTask, { title: 'Run final checks', detail: 'Use current evidence to confirm the delivered result.' }])).rejects.toThrow(/final verification task/);
    await expect(coordinator.report('session-1', {
      outcome: 'progress', phase: 'planning', summary: 'Mixed incompatible task changes.',
      taskPlan: [safeTask, { title: 'Implement the workflow', detail: 'Build the concrete workflow behavior and its durable state transitions.' }],
      pendingTaskChanges: { add: [{ title: 'Document the workflow', detail: 'Record the operator-visible behavior and its recovery steps.' }] },
    })).rejects.toThrow(/without pending changes/);
  });

  it('replaces provisional criteria with one detailed model-authored execution plan', async () => {
    const { coordinator } = fixture();
    const created = await startTestRun(coordinator, { objective: 'Build a polished settings workflow with validation, persistence, tests, and recovery states.', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    expect(created.criteria.map((criterion) => criterion.title)).toEqual(['Deliver the requested outcome', 'Verify the delivered result']);

    const planned = (await coordinator.report('session-1', {
      outcome: 'progress',
      phase: 'planning',
      summary: 'Decomposed the objective into ordered implementation work.',
      taskPlan: [
        { title: 'Trace the settings data flow', detail: 'Map the renderer, preload, persistence, and validation boundaries that the change must preserve.' },
        { title: 'Implement the settings workflow', detail: 'Add the required controls, validation, durable save path, and explicit recovery feedback.' },
        { title: 'Cover behavior and edge cases', detail: 'Add focused tests for successful saves, invalid values, storage failures, and regression behavior.' },
      ],
    })).details;

    expect(planned.criteria.map((criterion) => criterion.title)).toEqual([
      'Trace the settings data flow', 'Implement the settings workflow', 'Cover behavior and edge cases', 'Verify the delivered result',
    ]);
    expect(planned.criteria.map((criterion) => criterion.status)).toEqual(['active', 'pending', 'pending', 'pending']);
    expect(planned.taskPlanCaptured).toBe(true);
    expect(planned.timeline.at(-1)?.summary).toBe('Execution task plan captured: 3 implementation tasks.');
    await expect(coordinator.report('session-1', {
      outcome: 'progress', summary: 'Replace the plan again.', taskPlan: [
        { title: 'Inspect the implementation', detail: 'Inspect all current implementation boundaries and record the relevant behavior.' },
        { title: 'Change the implementation', detail: 'Apply the required implementation changes and retain all existing constraints.' },
      ],
    })).rejects.toThrow(/already captured/);
  });

  it('merges new scope by changing untouched pending tasks only', async () => {
    const { coordinator } = fixture();
    await startTestRun(coordinator, { objective: 'Implement and test the workflow', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    const before = (await coordinator.statusForModel('session-1')).details;
    const active = before.criteria.find((criterion) => criterion.status === 'active')!;
    const removable = before.criteria.find((criterion) => criterion.status === 'pending' && criterion.title !== 'Verify the delivered result')!;
    const verification = before.criteria.find((criterion) => criterion.title === 'Verify the delivered result')!;

    const change = await coordinator.report('session-1', {
      outcome: 'progress', summary: 'Reconciled new user scope.', pendingTaskChanges: {
        removeCriterionIds: [removable.id],
        add: [{ title: 'Document the new behavior', detail: 'Record the added workflow behavior and its operator-visible recovery path.' }],
      },
    });
    const updated = change.details;
    expect(change.text).toContain(active.id);
    expect(change.text).toContain(updated.criteria.find((item) => item.title === 'Document the new behavior')!.id);
    expect(change.text).not.toContain(removable.id);
    expect(change.text).not.toContain(verification.id);

    expect(updated.criteria.find((criterion) => criterion.id === active.id)).toEqual(active);
    expect(updated.criteria.some((criterion) => criterion.id === removable.id)).toBe(false);
    expect(updated.criteria.find((criterion) => criterion.title === 'Document the new behavior')).toMatchObject({ status: 'pending', required: true });
    expect(updated.criteria.at(-1)?.id).toBe(verification.id);
    await expect(coordinator.report('session-1', {
      outcome: 'progress', summary: 'Tried to remove active work.', pendingTaskChanges: { removeCriterionIds: [active.id] },
    })).rejects.toThrow(/Only untouched pending tasks/);
  });

  it('keeps an incomplete completion request active without creating warning tasks', async () => {
    const { coordinator, host } = fixture();
    await startTestRun(coordinator, { objective: 'Implement and test the workflow', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);

    const result = await coordinator.requestCompletion('session-1', { summary: 'Claimed completion without evidence.' });

    expect(result.text).toContain('Completion was not accepted');
    expect(result.details.status).toBe('active');
    expect(result.details.criteria.every((criterion) => criterion.status !== 'failed')).toBe(true);
    expect(host.verifyRun).not.toHaveBeenCalled();
  });

  it('does not complete while delegated work is still active', async () => {
    const { coordinator, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Implement and test the workflow', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await addCompletionEvidence(coordinator);
    runtime.activeChildren = 2;

    const result = await coordinator.requestCompletion('session-1', { summary: 'All root work is finished.' });

    expect(result.text).toContain('Wait for 2 active child tasks to settle');
    expect(result.details).toMatchObject({ status: 'active', blockedReason: null, failure: null });
  });

  it('defers continuation, verification, and direct completion while a workflow owns work before its first child exists', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Wait for the complete workflow graph', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await addCompletionEvidence(coordinator);
    vi.mocked(host.continueRun).mockClear();
    runtime.activeWorkflows = 1;
    await coordinator['onRootSettled']('session-1');
    coordinator.syncChildren('session-1', []);
    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.executionState).toBe('running-children'));

    coordinator.reconcileRuntime('session-1');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(host.continueRun).not.toHaveBeenCalled();

    const completion = await coordinator.requestCompletion('session-1', { summary: 'The root has finished its part.' });
    expect(completion.text).toContain('Wait for 1 active agent workflow to settle');
    expect(completion.details.status).toBe('active');

    await finishTurn(coordinator);
    expect(host.verifyRun).not.toHaveBeenCalled();
    expect((await coordinator.statusForModel('session-1')).details.status).toBe('verifying');

    runtime.activeWorkflows = 0;
    coordinator.syncChildren('session-1', []);
    await vi.waitFor(() => expect(host.verifyRun).toHaveBeenCalledOnce());
    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.status).toBe('completed'));
    await coordinator.dispose();
  });

  it('invalidates a delayed verifier result when workflow ownership begins and resumes after settlement', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Do not outrun newly admitted workflow work', verificationLevel: 'strict', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await addCompletionEvidence(coordinator);
    let resolveVerifier!: (result: { verdict: 'pass'; report: string; nodeId: string }) => void;
    vi.mocked(host.verifyRun).mockImplementationOnce(() => new Promise((resolve) => { resolveVerifier = resolve; }));

    const verification = finishTurn(coordinator);
    await vi.waitFor(() => expect(host.verifyRun).toHaveBeenCalledOnce());
    runtime.activeWorkflows = 1;
    coordinator.syncChildren('session-1', []);
    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.executionState).toBe('running-children'));
    resolveVerifier({ verdict: 'pass', report: 'VERDICT: pass', nodeId: 'delayed-verifier' });
    await verification;

    expect((await coordinator.statusForModel('session-1')).details).toMatchObject({ status: 'active', executionState: 'running-children' });
    expect((await coordinator.statusForModel('session-1')).details.timeline.some((event) => event.type === 'goal.completed')).toBe(false);
    vi.mocked(host.continueRun).mockClear();
    runtime.activeWorkflows = 0;
    coordinator.syncChildren('session-1', []);
    await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledOnce());
    await coordinator.dispose();
  });

  it('refuses completion while ordinary user messages are queued', async () => {
    const { coordinator, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Honor follow-up work', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await addCompletionEvidence(coordinator);
    runtime.queuedUserMessages = 1;
    const result = await coordinator.requestCompletion('session-1', { summary: 'Done before reading the follow-up.' });
    expect(result.details.status).toBe('active');
    expect(result.text).toContain('queued user messages');
    await coordinator.dispose();
  });

  it.each(['queue', 'delivery'] as const)('rejects a completion when user input arrives through %s during its durable save', async (boundary) => {
    const { coordinator, repository, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Fence late queue admission', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await addCompletionEvidence(coordinator);
    const save = repository.save.bind(repository);
    vi.spyOn(repository, 'save').mockImplementation(async (state, expected, guard) => {
      if (state.status === 'completed') {
        if (boundary === 'queue') runtime.queuedUserMessages = 1;
        else coordinator.observeSessionEvent('session-1', { type: 'message_start', message: { role: 'user', content: [{ type: 'text', text: 'There is more work.' }], timestamp: Date.now() } } as never);
      }
      await save(state, expected, guard);
    });
    const result = await coordinator.requestCompletion('session-1', { summary: 'Do not skip the arriving message.' });
    expect(result.details.status).toBe('active');
    expect(result.text).toContain(boundary === 'queue' ? 'waiting for delivery' : 'New user work');
    expect((await repository.load('/project', 'session-1'))?.status).toBe('active');
    await coordinator.dispose();
  });

  it('rejects the final completion commit when a workflow starts during its durable save', async () => {
    const { coordinator, repository, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Fence workflow admission at final commit', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await addCompletionEvidence(coordinator);
    const save = repository.save.bind(repository);
    vi.spyOn(repository, 'save').mockImplementation(async (state, expectedRevision, guard) => {
      if (state.status === 'completed') runtime.activeWorkflows = 1;
      await save(state, expectedRevision, guard);
    });

    const result = await coordinator.requestCompletion('session-1', { summary: 'Do not finish ahead of newly admitted work.' });

    expect(result.text).toContain('workflow still owns executable work');
    expect(result.details).toMatchObject({ status: 'active', executionState: 'running-children' });
    expect((await repository.load('/project', 'session-1'))?.status).toBe('active');
    runtime.activeWorkflows = 0;
    coordinator.syncChildren('session-1', []);
    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.executionState).toBe('running-root'));
    await coordinator.dispose();
  });

  it('rejects a completion when Stop inhibition appears during the final durable save', async () => {
    const { coordinator, repository } = fixture();
    await startTestRun(coordinator, { objective: 'Honor a concurrent failed Stop persistence boundary', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await addCompletionEvidence(coordinator);
    const save = repository.save.bind(repository);
    const internals = coordinator as unknown as {
      inhibitAfterControlPersistenceFailure: (sessionId: string, action: 'pause', error: unknown) => void;
    };
    vi.spyOn(repository, 'save').mockImplementation(async (state, expectedRevision, guard) => {
      if (state.status === 'completed') internals.inhibitAfterControlPersistenceFailure('session-1', 'pause', new Error('late Stop persistence failure'));
      await save(state, expectedRevision, guard);
    });

    const result = await coordinator.requestCompletion('session-1', { summary: 'This completion must lose to Stop.' });

    expect(result.text).toContain('execution remains inhibited until an explicit resume succeeds');
    expect(result.details).toMatchObject({ status: 'blocked', failure: { code: 'PERSISTENCE_CONTROL_PERSISTENCE_FAILED' } });
    expect(result.details.timeline.some((event) => event.type === 'goal.completed')).toBe(false);
    expect((await repository.load('/project', 'session-1'))?.status).toBe('active');
    await coordinator.dispose();
  });

  it('requires finished task status even when supporting evidence exists', async () => {
    const { coordinator } = fixture();
    await startTestRun(coordinator, { objective: 'Finish every required task', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await addCompletionEvidence(coordinator);
    const before = (await coordinator.statusForModel('session-1')).details;
    await coordinator.report('session-1', { outcome: 'progress', summary: 'More work remains.', criterionUpdates: [{ criterionId: before.criteria[0]!.id, status: 'active' }] });
    const result = await coordinator.requestCompletion('session-1', { summary: 'Evidence alone is not completion.' });
    expect(result.details.status).toBe('active');
    expect(result.text).toContain('Finish required criterion');
    await coordinator.dispose();
  });

  it('prepares normal user input without hidden steering or an automatic wake', async () => {
    const { coordinator, host } = fixture();
    await startTestRun(coordinator, { objective: 'Handle ordinary conversation', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await coordinator.control({ runId: coordinator.get('/project', 'session-1')!.id, action: 'pause' });
    const prepared = await coordinator.prepareUserTurn('session-1');
    expect(prepared).toMatchObject({ status: 'paused', steering: [] });
    expect(await coordinator.prepareUserTurn('session-1', { directMessage: true })).toMatchObject({
      status: 'active', steering: [], continuation: { pending: false },
    });
    expect(host.continueRun).not.toHaveBeenCalled();
    await coordinator.dispose();
  });

  it('does not silently lift an exhausted user budget on ordinary input', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Respect the token budget', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: 1, timeLimitMs: null });
    runtime.tokensUsed = 102;
    await coordinator['onRootSettled']('session-1');
    coordinator.reconcileRuntime('session-1');
    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.status).toBe('budget-limited'));
    expect(await coordinator.prepareUserTurn('session-1', { directMessage: true })).toMatchObject({ status: 'budget-limited', budget: { tokenLimit: 1 } });
    expect(host.continueRun).not.toHaveBeenCalled();
    await coordinator.dispose();
  });

  it('recovers a stale continuation reservation after an unrelated revision changes', async () => {
    const { coordinator, host } = fixture();
    await startTestRun(coordinator, { objective: 'Recover the dispatch lease', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    vi.mocked(host.continueRun).mockImplementationOnce(async () => {
      await checkpoint(coordinator);
      throw new Error('The scheduled run continuation is stale.');
    });
    await coordinator['onRootSettled']('session-1');
    await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledTimes(2));
    expect((await coordinator.statusForModel('session-1')).details).toMatchObject({ status: 'active', continuation: { attempt: 2 } });
    await coordinator.dispose();
  });

  it('retries buffered evidence after a failed persistence write', async () => {
    const { coordinator, repository } = fixture();
    await startTestRun(coordinator, { objective: 'Keep evidence on disk errors', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'test-retry', toolName: 'bash', args: { command: 'pnpm test' } } as never);
    await coordinator.captureToolWorkspace('session-1', 'test-retry', 'bash', 'before');
    await coordinator.captureToolWorkspace('session-1', 'test-retry', 'bash', 'after');
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'test-retry', toolName: 'bash', result: 'passed', isError: false } as never);
    vi.spyOn(repository, 'save').mockRejectedValueOnce(new Error('disk full'));
    await expect(coordinator.statusForModel('session-1')).rejects.toThrow('disk full');
    const recovered = await coordinator.statusForModel('session-1');
    expect(recovered.details.evidence.filter((item) => item.kind === 'test')).toHaveLength(1);
    await coordinator.dispose();
  });

  it('discards independent verification when the workspace changes during review', async () => {
    const { coordinator, host, progress } = fixture();
    await startTestRun(coordinator, { objective: 'Verify the current workspace', verificationLevel: 'strict', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await addCompletionEvidence(coordinator);
    vi.mocked(host.verifyRun).mockImplementationOnce(async () => {
      progress.capture.mockResolvedValue({ fingerprint: 'changed-during-review', changedFileCount: 1, paths: ['src/new.ts'], repository: true });
      return { verdict: 'pass', report: 'VERDICT: pass', nodeId: 'verifier-1' };
    });
    await finishTurn(coordinator);
    expect((await coordinator.statusForModel('session-1')).details.status).toBe('active');
    await coordinator.dispose();
  });

  it('discards independent verification when ordinary user input arrives', async () => {
    const { coordinator, host } = fixture();
    await startTestRun(coordinator, { objective: 'Respect new user work during review', verificationLevel: 'strict', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await addCompletionEvidence(coordinator);
    vi.mocked(host.verifyRun).mockImplementationOnce(async () => {
      await coordinator.prepareUserTurn('session-1');
      return { verdict: 'pass', report: 'VERDICT: pass', nodeId: 'verifier-1' };
    });
    await finishTurn(coordinator);
    expect((await coordinator.statusForModel('session-1')).details).toMatchObject({ status: 'active', steering: [] });
    await coordinator.dispose();
  });

  it('recovers an interrupted run as idle and reconciles workspace evidence after rebind', async () => {
    const { coordinator, host, repository, progress } = fixture();
    const created = await startTestRun(coordinator, { objective: 'Recover after restart', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
    await vi.waitFor(async () => expect((await repository.load('/project', 'session-1'))?.executionState).toBe('running-root'));
    await coordinator.dispose();
    progress.capture.mockResolvedValue({ fingerprint: 'after-restart', changedFileCount: 1, paths: ['src/recovered.ts'], repository: true });
    const restoredCoordinator = new PersistenceCoordinator(host, repository, progress as never);

    const restored = await restoredCoordinator.bind('/project', 'session-1');

    expect(restored).toMatchObject({ id: created.id, status: 'blocked', executionState: 'idle', progress: { latestWorkspaceFingerprint: 'after-restart' } });
    expect(restored?.evidence.at(-1)).toMatchObject({ kind: 'git-diff', current: true });
    expect(host.continueRun).not.toHaveBeenCalled();
    await restoredCoordinator.control({ runId: created.id, action: 'resume' });
    await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledOnce());
    await restoredCoordinator.dispose();
  });

  it.each(['pause', 'cancel'] as const)('keeps automatic execution fail-closed after a failed %s persistence write until resume succeeds', async (action) => {
    const { coordinator, host, runtime, repository } = fixture();
    await startTestRun(coordinator, { objective: 'Remain stopped when interruption persistence fails', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await addCompletionEvidence(coordinator);
    vi.mocked(host.continueRun).mockClear();
    vi.spyOn(repository, 'save').mockRejectedValueOnce(new Error(`${action} persistence failed`));

    await expect(coordinator.control({ runId: coordinator.get('/project', 'session-1')!.id, action, reason: 'Stop now' })).rejects.toThrow(`${action} persistence failed`);
    expect((await coordinator.statusForModel('session-1')).details).toMatchObject({
      status: 'blocked',
      executionState: 'idle',
      failure: { code: 'PERSISTENCE_CONTROL_PERSISTENCE_FAILED', retryable: true },
    });
    expect(coordinator.hasRunnableRun('session-1')).toBe(false);
    const blockedCompletion = await coordinator.requestCompletion('session-1', { summary: 'A queued completion must not bypass Stop.' });
    expect(blockedCompletion.text).toContain('Storage failed while saving Stop');
    expect(blockedCompletion.details.status).toBe('blocked');
    expect(blockedCompletion.details.timeline.some((event) => event.type === 'goal.completed')).toBe(false);
    runtime.idle = true;
    runtime.streaming = false;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);
    coordinator.reconcileRuntime('session-1');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(host.continueRun).not.toHaveBeenCalled();

    await coordinator.control({ runId: coordinator.get('/project', 'session-1')!.id, action: 'resume' });
    await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledOnce());
    expect((await coordinator.statusForModel('session-1')).details.status).toBe('active');
    expect(coordinator.hasRunnableRun('session-1')).toBe(true);
    await coordinator.dispose();
  });

  it.each(['completion-candidate', 'blocked', 'progress'] as const)('keeps Pause through a late %s report and the end of the admitted turn', async (outcome) => {
    const { coordinator, host, runtime } = fixture();
    try {
      await startTestRun(coordinator, { objective: 'Check the Friday schedule', verificationLevel: 'normal', agentStrategy: 'off', tokenLimit: null, timeLimitMs: null });
      await captureTestPlan(coordinator);
      runtime.streaming = true; runtime.idle = false;
      coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
      await coordinator.control({ runId: coordinator.get('/project', 'session-1')!.id, action: 'pause', reason: 'Waiting for approval' });
      const report = await coordinator.report('session-1', { outcome, summary: 'End of turn', ...(outcome === 'blocked' ? { blocker: 'Needs review' } : {}) });
      runtime.streaming = false; runtime.idle = true;
      coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);
      await vi.waitFor(() => expect(coordinator.get('/project', 'session-1')?.continuation.lastSettledAt).toEqual(expect.any(Number)));
      expect(host.continueRun).not.toHaveBeenCalled();
      expect(host.verifyRun).not.toHaveBeenCalled();
      expect(host.abortRun).not.toHaveBeenCalled();
      expect(report.details.status).toBe('paused');
      expect(report.text).toMatch(/paused/iu);
      expect(coordinator.get('/project', 'session-1')).toMatchObject({
        status: 'paused', executionState: 'idle', blockedReason: 'Waiting for approval', continuation: { pending: false },
      });
      await coordinator.control({ runId: coordinator.get('/project', 'session-1')!.id, action: 'resume' });
      await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledTimes(1));
    } finally { await coordinator.dispose(); }
  });

  it('pauses future continuations without aborting the active root turn', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Keep working', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    runtime.streaming = true; runtime.idle = false;
    await coordinator.control({ runId: coordinator.get('/project', 'session-1')!.id, action: 'pause', reason: 'Reviewing' });
    runtime.streaming = false; runtime.idle = true;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(host.abortRun).not.toHaveBeenCalled();
    expect(host.continueRun).not.toHaveBeenCalled();
    expect((await coordinator.statusForModel('session-1')).details.status).toBe('paused');
  });

  it('completes atomically when current evidence covers the work after the latest edit', async () => {
    const tasks = new TaskService({ emit: vi.fn() }, new InMemoryTaskRepository());
    const { coordinator, host, runtime, progress } = fixture(tasks);
    await startTestRun(coordinator, { objective: 'Edit then test the result', verificationLevel: 'strict', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    progress.capture.mockResolvedValue({ fingerprint: 'changed', changedFileCount: 1, paths: ['src/app.ts'], repository: true });
    runtime.idle = false; runtime.streaming = true;
    coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'edit-1', toolName: 'edit', args: { path: 'src/app.ts' } } as never);
    await coordinator.captureToolWorkspace('session-1', 'edit-1', 'edit', 'after');
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'edit-1', toolName: 'edit', result: 'done', isError: false } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'test-1', toolName: 'bash', args: { command: 'pnpm test' } } as never);
    await coordinator.captureToolWorkspace('session-1', 'test-1', 'bash', 'before');
    await coordinator.captureToolWorkspace('session-1', 'test-1', 'bash', 'after');
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'test-1', toolName: 'bash', result: 'passed', isError: false } as never);
    const evidenceState = (await coordinator.statusForModel('session-1')).details;
    const testEvidence = evidenceState.evidence.find((item) => item.kind === 'test')!;
    const completion = await coordinator.requestCompletion('session-1', {
      summary: 'Implementation and tests are ready',
      criterionEvidence: evidenceState.criteria.filter((criterion) => criterion.required && criterion.title !== 'Verify the delivered result').map((criterion) => ({ criterionId: criterion.id, evidenceIds: [testEvidence.id] })),
    });
    expect(completion).toMatchObject({ details: { status: 'completed', phase: 'handoff', executionState: 'idle', blockedReason: null, failure: null } });
    expect(completion.text).toContain('Persistence completed');
    runtime.idle = true; runtime.streaming = false;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);

    expect(host.verifyRun).not.toHaveBeenCalled();
    const completed = (await coordinator.statusForModel('session-1')).details;
    expect(completed.evidence.find((item) => item.kind === 'test')).toMatchObject({ current: true, exitCode: 0 });
    const verificationCriterion = completed.criteria.find((criterion) => criterion.title === 'Verify the delivered result')!;
    const verifierEvidence = completed.evidence.find((item) => item.kind === 'verification')!;
    expect(verificationCriterion).toMatchObject({ status: 'satisfied' });
    expect(verificationCriterion.evidenceIds).toContain(verifierEvidence.id);
    expect(verifierEvidence.criterionIds).toEqual(completed.criteria.filter((criterion) => criterion.required && criterion.status !== 'waived').map((criterion) => criterion.id));
    expect(completed.criteria.filter((criterion) => criterion.id !== verificationCriterion.id).every((criterion) => !criterion.evidenceIds.includes(verifierEvidence.id))).toBe(true);
    expect(verificationCriterion.evidenceIds.some((id) => completed.evidence.some((item) => item.id === id && item.current && item.kind !== 'verification'))).toBe(true);
    await vi.waitFor(() => expect(isTaskListGateSatisfied(tasks.get('/project', 'session-1'))).toBe(true));
    expect(tasks.get('/project', 'session-1')?.tasks.filter((task) => task.source === 'goalmax').every((task) => task.status === 'done' && task.verified)).toBe(true);
  });

  it('rejects completion when steering changes the run during the atomic gate', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Finish without losing late steering', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await addCompletionEvidence(coordinator);
    runtime.idle = false;
    runtime.streaming = true;
    let injectSteering = true;
    let completionRuntimeCalls = 0;
    vi.mocked(host.runtime).mockImplementation((sessionId) => {
      if (injectSteering) {
        completionRuntimeCalls += 1;
        if (completionRuntimeCalls === 2) {
          injectSteering = false;
          void coordinator.prepareUserTurn('session-1');
        }
      }
      return !sessionId || sessionId === runtime.sessionId ? { ...runtime } : null;
    });

    const completion = await coordinator.requestCompletion('session-1', { summary: 'The original plan is complete.' });

    expect(completion.text).toContain('run changed during the completion gate');
    expect(completion.details).toMatchObject({ status: 'active', blockedReason: null, failure: null });
    expect(completion.details.steering).toEqual([]);
    expect(completion.details.timeline.some((event) => event.type === 'goal.completed')).toBe(false);
  });

  it('requires the verification gate before completion', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Produce the requested result', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await addCompletionEvidence(coordinator, 'completion-candidate');
    runtime.idle = true; runtime.streaming = false;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);
    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.status).toBe('completed'));
    expect(host.verifyRun).toHaveBeenCalledOnce();
    const completed = (await coordinator.statusForModel('session-1')).details;
    expect(completed.criteria.filter((criterion) => criterion.required).every((criterion) => criterion.status === 'satisfied')).toBe(true);
    expect(completed.evidence.at(-1)).toMatchObject({ kind: 'verification', current: true });
    expect(completed.timeline.slice(-2).map((event) => event.type)).toEqual(['verification.passed', 'goal.completed']);
    await expect(coordinator.requestCompletion('session-1', { summary: 'Already done' })).resolves.toMatchObject({
      text: expect.stringContaining('already completed'),
      details: { status: 'completed' },
    });
    expect(host.verifyRun).toHaveBeenCalledOnce();
  });

  it.each([
    { unique: false, review: false },
    { unique: true, review: false },
    { unique: true, review: true },
  ])('keeps the last proof per task at 256 records (sole proof: $unique, review: $review)', async ({ unique, review }) => {
    const { coordinator, runtime, host } = fixture();
    await startTestRun(coordinator, { objective: 'Complete with a saturated evidence ledger', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);

    for (let index = 0; index < 255; index += 1) {
      const toolCallId = `ledger-edit-${index}`;
      coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId, toolName: 'edit', args: { path: `src/ledger-${index}.ts` } } as never);
      coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId, toolName: 'edit', result: 'done', isError: false } as never);
      if ((index + 1) % 64 === 0) await coordinator.statusForModel('session-1');
    }
    let state = (await coordinator.statusForModel('session-1')).details;
    const oldestEvidenceId = state.evidence[0]!.id;

    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'ledger-test', toolName: 'bash', args: { command: 'pnpm test' } } as never);
    await coordinator.captureToolWorkspace('session-1', 'ledger-test', 'bash', 'before');
    await coordinator.captureToolWorkspace('session-1', 'ledger-test', 'bash', 'after');
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'ledger-test', toolName: 'bash', result: 'passed', isError: false } as never);
    state = (await coordinator.statusForModel('session-1')).details;
    const testEvidence = state.evidence.findLast((item) => item.kind === 'test')!;
    expect(state.evidence).toHaveLength(256);

    expect(state.evidence[0]).toMatchObject({ id: oldestEvidenceId, current: true });
    const summary = 'The full ledger still has current completion evidence.';
    const links = state.criteria.filter((criterion) => criterion.required).map((criterion) => ({
      criterionId: criterion.id,
      evidenceIds: unique && criterion.id === state.criteria[0]!.id ? [oldestEvidenceId] : [oldestEvidenceId, testEvidence.id],
    }));
    if (review) {
      await coordinator.report('session-1', {
        outcome: 'completion-candidate', summary,
        criterionUpdates: links.map(link => ({ ...link, status: 'satisfied' })),
      });
    } else {
      const completion = await coordinator.requestCompletion('session-1', { summary, criterionEvidence: links });
      expect(completion.details.status, completion.text).toBe('completed');
    }
    runtime.idle = true; runtime.streaming = false;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);

    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.status).toBe('completed'));
    const completed = (await coordinator.statusForModel('session-1')).details;
    expect(completed).toMatchObject({ status: 'completed', blockedReason: null, failure: null });
    expect(host.verifyRun).toHaveBeenCalledTimes(review ? 1 : 0);
    expect(completed.evidence).toHaveLength(256);
    expect(completed.evidence.at(-1)?.kind).toBe('verification');
    expect(completed.evidence.some((item) => item.id === oldestEvidenceId)).toBe(unique);
    if (unique) expect(completed.criteria[0]!.evidenceIds).toContain(oldestEvidenceId);
    else expect(completed.criteria.every((criterion) => !criterion.evidenceIds.includes(oldestEvidenceId))).toBe(true);
    expect(completed.criteria.slice(unique ? 1 : 0).filter((criterion) => criterion.required).every((criterion) => criterion.evidenceIds.includes(testEvidence.id))).toBe(true);
  });

  it('targets the selected runtime instead of the first bound background run', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Background run', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    const selected = { ...runtime, sessionId: 'session-2' };
    vi.mocked(host.runtime).mockImplementation((sessionId) => !sessionId || sessionId === selected.sessionId
      ? { ...selected }
      : sessionId === runtime.sessionId ? { ...runtime } : null);

    const run = await startTestRun(coordinator, { objective: 'Selected run', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null }, 'session-2');

    expect(run.sessionId).toBe('session-2');
    expect(host.persistSessionEvent).toHaveBeenLastCalledWith('session-2', expect.objectContaining({ id: run.id }));
  });

  it('waits for active children before starting independent verification', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Verify only after delegated work settles', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    const child = {
      nodeId: 'child-verify', label: 'Implementation', objective: 'Finish the delegated work', status: 'running' as const,
      permissionLevel: 'edit' as const, requestedModel: null, effectiveModel: null,
      requestedThinking: null, effectiveThinking: null, startedAt: Date.now(), endedAt: null,
      result: null, error: null, observations: [],
    };
    runtime.activeChildren = 1; runtime.children = [child];
    await coordinator['onRootSettled']('session-1');
    coordinator.syncChildren('session-1', [child]);
    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.executionState).toBe('running-children'));

    await addCompletionEvidence(coordinator);
    await finishTurn(coordinator);
    expect(host.verifyRun).not.toHaveBeenCalled();
    runtime.activeChildren = 0; runtime.children = [];
    coordinator.syncChildren('session-1', [{ ...child, status: 'completed', endedAt: Date.now() }]);

    await vi.waitFor(() => expect(host.verifyRun).toHaveBeenCalledOnce());
    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.status).toBe('completed'));
  });

  it('returns a child-held execution lease to idle and resumes when children settle', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Finish after delegated research', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    runtime.activeChildren = 1;
    coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);
    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.executionState).toBe('running-children'));

    const child = {
      nodeId: 'child-1', label: 'Research', objective: 'Inspect the implementation', status: 'running' as const,
      permissionLevel: 'read-only' as const, requestedModel: null, effectiveModel: null,
      requestedThinking: null, effectiveThinking: null, startedAt: Date.now(), endedAt: null,
      result: null, error: null, observations: [],
    };
    coordinator.syncChildren('session-1', [child]);
    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.childAssignments).toHaveLength(1));
    runtime.activeChildren = 0;
    coordinator.syncChildren('session-1', [{ ...child, status: 'completed', endedAt: Date.now() }]);

    await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledOnce());
  });

  it('keeps failed tool evidence current until the same operation succeeds', async () => {
    const { coordinator } = fixture();
    await startTestRun(coordinator, { objective: 'Run the verification command', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    const observe = async (id: string, isError: boolean) => {
      coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: id, toolName: 'bash', args: { command: 'pnpm test' } } as never);
      await coordinator.captureToolWorkspace('session-1', id, 'bash', 'before');
      await coordinator.captureToolWorkspace('session-1', id, 'bash', 'after');
      coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: id, toolName: 'bash', result: isError ? 'failed' : 'passed', isError } as never);
    };
    await observe('test-1', true);
    let state = (await coordinator.statusForModel('session-1')).details;
    expect(state.evidence.at(-1)).toMatchObject({ kind: 'test', exitCode: 1, current: true });

    await observe('test-2', false);
    state = (await coordinator.statusForModel('session-1')).details;
    expect(state.evidence.filter((item) => item.command === 'pnpm test').map((item) => item.current)).toEqual([false, true]);
  });

  it('keeps exploratory command failures visible without blocking the completion gate', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Debug and verify the runtime', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    runtime.idle = false; runtime.streaming = true;
    coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'probe-1', toolName: 'bash', args: { command: 'rg missing-symbol src' } } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'probe-1', toolName: 'bash', result: 'no matches', isError: true } as never);
    await addCompletionEvidence(coordinator, 'completion-candidate');
    runtime.idle = true; runtime.streaming = false;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);

    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.status).toBe('completed'));
    expect(host.verifyRun).toHaveBeenCalledOnce();
    expect((await coordinator.statusForModel('session-1')).details.evidence)
      .toContainEqual(expect.objectContaining({ kind: 'command', exitCode: 1, current: true }));
  });

  it('scrubs credential-shaped diagnostics restored from an older snapshot', async () => {
    const { coordinator, host, repository, progress } = fixture();
    await startTestRun(coordinator, { objective: 'Restore diagnostics safely', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    const saved = (await repository.load('/project', 'session-1'))!;
    const rawSecret = 'sk-restore-example-123456789012';
    await repository.save({
      ...saved,
      revision: saved.revision + 1, executionState: 'idle',
      evidence: [{
        id: 'evidence-legacy-secret', kind: 'command', title: `Passed command: --api-key ${rawSecret}`,
        summary: `INFERENCE_API_KEY  ${rawSecret}`, criterionIds: [], source: 'root-tool', timestamp: Date.now(),
        current: true, command: `tool --api-key ${rawSecret}`, exitCode: 0,
      }],
      updatedAt: Date.now(),
    }, saved.revision);
    await coordinator.dispose();
    const restored = new PersistenceCoordinator(host, repository, progress as never);

    const rebound = await restored.bind('/project', 'session-1');

    expect(JSON.stringify(rebound)).not.toContain(rawSecret);
    expect(JSON.stringify(await repository.load('/project', 'session-1'))).not.toContain(rawSecret);
    expect(rebound?.timeline.at(-1)?.summary).toContain('redacted during restore');
    await restored.dispose();
  });

  it('redacts credential-shaped diagnostic evidence before persistence and events', async () => {
    const { coordinator, repository, events } = fixture();
    await startTestRun(coordinator, { objective: 'Inspect diagnostics safely', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    const command = 'curl -H "Authorization: Bearer bearer-example-123456" --api-key "sk-example-123456789012" https://example.test';
    const output = [
      'INFERENCE_API_KEY  sk-environment-123456789012',
      'PASSWORD=correct-horse-battery-staple',
      'credential redacted',
    ].join('\n');
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'secret-1', toolName: 'bash', args: { command } } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'secret-1', toolName: 'bash', result: output, isError: false } as never);

    await coordinator.statusForModel('session-1');
    await checkpoint(coordinator);
    const firstPass = (await repository.load('/project', 'session-1'))!.evidence.find((item) => item.command?.includes('curl'))!;
    await checkpoint(coordinator);
    const secondPass = (await repository.load('/project', 'session-1'))!.evidence.find((item) => item.id === firstPass.id)!;

    expect({ title: secondPass.title, summary: secondPass.summary, command: secondPass.command })
      .toEqual({ title: firstPass.title, summary: firstPass.summary, command: firstPass.command });
    const persisted = JSON.stringify(await repository.load('/project', 'session-1'));
    const emitted = JSON.stringify(events);
    for (const secret of ['bearer-example-123456', 'sk-example-123456789012', 'sk-environment-123456789012', 'correct-horse-battery-staple']) {
      expect(persisted).not.toContain(secret);
      expect(emitted).not.toContain(secret);
    }
    expect(persisted).toContain('<redacted>');
    expect(persisted).not.toContain('[credential redacted]');
    expect(persisted).not.toMatch(/\[(?:credential )?redacted\]|<redacted>\]+/u);
  });

  it('preserves provider exhaustion as a resumable usage-limited state', async () => {
    const { coordinator, host, runtime } = fixture();
    const usageError = Object.assign(new Error('Provider quota exhausted'), { code: 'USAGE_LIMITED' });
    vi.mocked(host.continueRun).mockRejectedValueOnce(usageError);
    await startTestRun(coordinator, { objective: 'Continue until provider availability returns', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    runtime.idle = true; runtime.streaming = false;
    coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);

    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.status).toBe('usage-limited'));
    expect((await coordinator.statusForModel('session-1')).details.blockedReason).toContain('quota exhausted');
  });

  it('blocks instead of leaving the run in process when root settlement fails', async () => {
    const { coordinator, host, progress } = fixture();
    await startTestRun(coordinator, { objective: 'Settle the final root turn safely', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    progress.capture.mockRejectedValueOnce(new Error('workspace snapshot unavailable'));
    coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.executionState).toBe('running-root'));
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);

    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.status).toBe('blocked'));
    const state = (await coordinator.statusForModel('session-1')).details;
    expect(state).toMatchObject({
      executionState: 'idle',
      failure: { code: 'PERSISTENCE_SETTLEMENT_FAILED', retryable: true },
    });
    expect(state.blockedReason).toContain('workspace snapshot unavailable');
    expect(host.continueRun).not.toHaveBeenCalled();
  });

  it('fails closed in memory when settlement recovery cannot be persisted', async () => {
    const { coordinator, host, progress, repository } = fixture();
    await startTestRun(coordinator, { objective: 'Stop safely when durable settlement fails', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
    await vi.waitFor(async () => expect((await repository.load('/project', 'session-1'))?.executionState).toBe('running-root'));
    progress.capture.mockRejectedValueOnce(new Error('workspace snapshot unavailable'));
    const save = vi.spyOn(repository, 'save').mockRejectedValue(new Error('run storage is read-only'));

    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);

    await vi.waitFor(() => expect(coordinator.get('/project', 'session-1')?.status).toBe('blocked'));
    const visible = coordinator.get('/project', 'session-1')!;
    expect(visible).toMatchObject({
      status: 'blocked',
      executionState: 'idle',
      failure: { code: 'PERSISTENCE_SETTLEMENT_FAILED', retryable: true },
    });
    expect(visible.blockedReason).toContain('run storage is read-only');
    expect(coordinator.hasRunnableRun('session-1')).toBe(false);
    expect(host.emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'persistence.snapshot', status: 'blocked' }));
    expect(host.continueRun).not.toHaveBeenCalled();

    save.mockRestore();
    await expect(checkpoint(coordinator)).resolves.toMatchObject({ status: 'blocked' });
    expect(coordinator.hasRunnableRun('session-1')).toBe(false);
    await coordinator.control({ runId: coordinator.get('/project', 'session-1')!.id, action: 'resume' });
    expect(coordinator.get('/project', 'session-1')).toMatchObject({ status: 'active', failure: null });
    expect(coordinator.hasRunnableRun('session-1')).toBe(true);
  });

  it.each(['pass', 'fail'] as const)('hands off the %s report only after the reviewer evidence is stored', async (verdict) => {
    const { coordinator, host, repository } = fixture();
    try {
      await startTestRun(coordinator, { objective: 'Check the Friday schedule', verificationLevel: 'normal', agentStrategy: 'off', tokenLimit: null, timeLimitMs: null });
      await addCompletionEvidence(coordinator);
      const report = 'VERDICT: ' + verdict;
      const onEvidenceSaved = vi.fn(async () => {
        const receipt = (await repository.load('/project', 'session-1'))?.evidence.at(-1);
        expect(receipt).toMatchObject({ kind: 'verification', source: 'verifier', path: 'bound-reviewer', summary: report });
      });
      vi.mocked(host.verifyRun).mockResolvedValueOnce({ verdict, report, nodeId: 'bound-reviewer', onEvidenceSaved });
      const checked = await finishTurn(coordinator);
      expect(checked.status).toBe(verdict === 'pass' ? 'completed' : 'active');
      expect(onEvidenceSaved).toHaveBeenCalledOnce();
      expect(host.continueRun).not.toHaveBeenCalled();
    } finally { await coordinator.dispose(); }
  });

  it('retains the independent reviewer if the verdict could not be saved', async () => {
    const { coordinator, host, repository } = fixture();
    try {
      await startTestRun(coordinator, { objective: 'Verify before handoff', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
      await addCompletionEvidence(coordinator);
      const onEvidenceSaved = vi.fn(async () => undefined);
      vi.mocked(host.verifyRun).mockResolvedValueOnce({ verdict: 'pass', report: 'VERDICT: pass', nodeId: 'reviewer', onEvidenceSaved });
      const save = repository.save.bind(repository);
      vi.spyOn(repository, 'save').mockImplementation(async (state, expected, guard) => {
        if (state.status === 'completed') throw new Error('Review storage full');
        await save(state, expected, guard);
      });
      await expect(finishTurn(coordinator)).rejects.toThrow('Review storage full');
      expect(onEvidenceSaved).not.toHaveBeenCalled();
    } finally { await coordinator.dispose(); }
  });

  it('keeps verifier infrastructure failure active without a blocker warning', async () => {
    const { coordinator, host, runtime } = fixture();
    vi.mocked(host.verifyRun).mockRejectedValueOnce(new Error(`verifier unavailable ${'x'.repeat(5_000)}`));
    await startTestRun(coordinator, { objective: 'Require independent evidence', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await addCompletionEvidence(coordinator, 'completion-candidate');
    runtime.idle = true; runtime.streaming = false;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);

    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.status).toBe('active'));
    await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledOnce());
    const state = (await coordinator.statusForModel('session-1')).details;
    expect(state).toMatchObject({ status: 'active', blockedReason: null, failure: null });
    expect(state.continuation.reason).toBeTruthy();
    expect(state.evidence.findLast((item) => item.kind === 'verification')).toMatchObject({ current: true, title: 'Independent completion review unavailable' });
    expect(state.criteria.some((criterion) => criterion.title.includes('Independent verifier unavailable'))).toBe(false);
  });

  it('returns a verifier timeout to active retry without a blocker warning', async () => {
    const { coordinator, host, runtime } = fixture();
    vi.mocked(host.verifyRun).mockResolvedValueOnce({
      verdict: 'fail',
      report: 'VERDICT: fail\nFINDINGS:\n- major — verification — verifier timed out — retry verification',
      nodeId: 'verifier-timeout',
      infrastructureFailure: 'timeout',
    });
    await startTestRun(coordinator, { objective: 'Bound independent verification', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await addCompletionEvidence(coordinator, 'completion-candidate');
    runtime.idle = true; runtime.streaming = false;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);

    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.status).toBe('active'));
    await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledOnce());
    const state = (await coordinator.statusForModel('session-1')).details;
    expect(state).toMatchObject({ status: 'active', blockedReason: null, failure: null });
    expect(state.evidence.findLast((item) => item.kind === 'verification')).toMatchObject({ current: true, title: 'Independent completion review unavailable' });
    expect(state.criteria.some((criterion) => criterion.title.includes('verifier timed out'))).toBe(false);
  });

  it('bounds long-running evidence and removes references to evicted records', async () => {
    const { coordinator } = fixture();
    await startTestRun(coordinator, { objective: 'Sustain a bounded evidence ledger', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    let firstEvidenceId = '';
    let firstCriterionId = '';
    for (let batch = 0; batch < 5; batch += 1) {
      for (let index = 0; index < 64; index += 1) {
        const id = `edit-${batch}-${index}`;
        coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: id, toolName: 'edit', args: { path: `src/file-${batch}-${index}.ts` } } as never);
        coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: id, toolName: 'edit', result: 'done', isError: false } as never);
      }
      const state = (await coordinator.statusForModel('session-1')).details;
      if (batch === 0) {
        firstEvidenceId = state.evidence[0]!.id;
        firstCriterionId = state.criteria[0]!.id;
        await coordinator.report('session-1', {
          outcome: 'progress', summary: 'Linked initial evidence',
          criterionUpdates: [{ criterionId: firstCriterionId, status: 'satisfied', evidenceIds: [firstEvidenceId] }],
        });
      }
    }
    const state = (await coordinator.statusForModel('session-1')).details;
    expect(state.evidence).toHaveLength(256);
    expect(state.evidence.some((item) => item.id === firstEvidenceId)).toBe(false);
    expect(state.criteria.find((criterion) => criterion.id === firstCriterionId)).toMatchObject({ status: 'active', evidenceIds: [] });
    expect(Buffer.byteLength(JSON.stringify(state))).toBeLessThan(4 * 1024 * 1024);
  });

  it('hands a visible inspection reply back for a decision without repeating the user question', async () => {
    const { coordinator, runtime, host } = fixture();
    runtime.permissionLevel = 'read-only';
    const objective = 'Which version does the manifest pin?';
    const run = await startTestRun(coordinator, { objective, verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'read', toolName: 'read', args: { path: 'package.json' } } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'read', toolName: 'read', result: '{"version":"3.4.2"}', isError: false } as never);
    const summary = 'The manifest pins 3.4.2.';
    coordinator.observeSessionEvent('session-1', { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: summary }] } } as never);
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);
    await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledOnce());
    const active = (await coordinator.statusForModel('session-1')).details;
    const capsule = vi.mocked(host.continueRun).mock.calls[0]![1];
    const criterionId = active.criteria[0]!.id;
    const evidenceId = active.evidence[0]!.id;
    expect(active.status).toBe('active');
    expect(capsule).not.toContain(objective);
    expect(capsule).toContain('read-only');
    expect(capsule).toContain(criterionId);
    expect(capsule).toContain(evidenceId);
    expect(capsule).toContain('persistence_complete');

    const complete = coordinator.createTools().find((tool) => tool.name === 'persistence_complete')!;
    const entries = {
      continuation: { type: 'custom_message', parentId: 'snapshot', customType: 'fate-persistence-continuation', display: false, details: { goalId: run.id } },
      snapshot: { type: 'custom', parentId: 'answer', customType: 'fate-persistence-event', data: { status: 'active', goalId: run.id } },
      answer: { type: 'message', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: summary }] } },
    };
    const sessionManager = {
      getSessionId: () => 'session-1',
      getEntry: (key: keyof typeof entries) => entries[key],
      getLeafEntry: () => ({ type: 'message', parentId: 'continuation', message: {
        role: 'assistant', stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'confirm', name: 'persistence_complete' }],
      } }),
    };
    const confirm = (id: string) => complete.execute('confirm', { summary, criterionEvidence: [{ criterionId, evidenceIds: [id] }] },
      undefined, undefined, { sessionManager } as never);
    const rejected = await confirm('missing');
    expect(rejected.details).toMatchObject({ status: 'active' });
    expect(rejected.terminate).not.toBe(true);
    const accepted = await confirm(evidenceId);
    expect(accepted.details).toMatchObject({ status: 'completed' });
    expect(accepted.terminate).toBe(true);
  });

  it('keeps the normal final response on a correction, a different run, intervening work or incomplete history', async () => {
    const { coordinator } = fixture();
    const run = await startTestRun(coordinator, { objective: 'Read the hours', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    const check = vi.spyOn(coordinator, 'requestCompletion').mockResolvedValue({ text: 'Done', details: { ...run, status: 'completed' } });
    const complete = coordinator.createTools().find((tool) => tool.name === 'persistence_complete')!;
    const action = { type: 'toolCall', id: 'c', name: 'persistence_complete' };
    const answer = { type: 'message', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Closed at 17:30.' }] } };
    const control = { type: 'custom_message', parentId: 'reply', customType: 'fate-persistence-continuation', display: false, details: { goalId: run.id } };
    const content = [action];
    for (const override of [
      { summary: 'Closed at 17:31.' }, { callId: 'other' }, { control: { ...control, display: true } },
      { control: { ...control, details: { goalId: 'different' } } }, { answer: { type: 'compaction' } },
      { answer: { ...answer, message: { ...answer.message, role: 'user' } } },
      { content: [action, { type: 'text', text: 'One more thing.' }] },
      { content: [action, action] }, { error: true },
    ]) {
      const sessionManager = {
        getSessionId: () => 'session-1',
        getEntry: (id: string) => id === 'control' ? override.control ?? control : override.answer ?? answer,
        getLeafEntry: () => {
          if (override.error) throw new Error('unavailable');
          return { type: 'message', parentId: 'control', message: { role: 'assistant', stopReason: 'toolUse', content: override.content ?? content } };
        },
      };
      const result = await complete.execute(override.callId ?? 'c', { summary: override.summary ?? 'Closed at 17:30.' },
        undefined, undefined, { sessionManager } as never);
      expect(result.terminate).not.toBe(true);
    }
    expect(check).toHaveBeenCalledTimes(9);
  });

  it('counts a novel relevant read-only investigation as progress without treating repeated reads as mutations', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Investigate the authentication token refresh lifecycle failure', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    runtime.idle = false; runtime.streaming = true;
    coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'read-auth', toolName: 'read', args: { path: 'src/auth.ts' } } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'read-auth', toolName: 'read', result: 'refreshToken returns before the session write settles', isError: false } as never);
    coordinator.observeSessionEvent('session-1', { type: 'message_end', message: { role: 'assistant', content: 'The authentication token refresh lifecycle failure comes from returning before the refreshed session write settles, so the next request observes stale credentials. The next action is to await that write.' } } as never);
    runtime.idle = true; runtime.streaming = false;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);

    await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledOnce());
    const state = (await coordinator.statusForModel('session-1')).details;
    expect(state.progress).toMatchObject({ meaningfulTurnCount: 1, noProgressTurnCount: 0, planningOnlyTurnCount: 0 });
    expect(state.evidence).toContainEqual(expect.objectContaining({ kind: 'runtime', path: 'src/auth.ts', current: true }));
  });

  it('links child tool evidence to inferred criterion ownership', async () => {
    const { coordinator } = fixture();
    const run = await startTestRun(coordinator, { objective: 'Implement authentication refresh\n- Implement the authentication refresh handler', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    const now = Math.max(Date.now(), run.createdAt + 1);
    coordinator.syncChildren('session-1', [{
      nodeId: 'child-auth', label: 'Auth implementer', objective: 'Implement the authentication refresh handler', status: 'completed',
      permissionLevel: 'edit', requestedModel: null, effectiveModel: null, requestedThinking: null, effectiveThinking: null,
      startedAt: now, endedAt: now + 10, result: 'Implemented the refresh handler.', error: null,
      observations: [{ key: 'edit-auth', kind: 'file', title: 'Changed src/auth.ts', summary: 'Updated refresh handling.', timestamp: now + 5, meaningful: true, path: 'src/auth.ts', exitCode: 0 }],
    }]);

    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.childAssignments).toHaveLength(1));
    const state = (await coordinator.statusForModel('session-1')).details;
    const assignment = state.childAssignments[0]!;
    expect(assignment.criterionIds.length).toBeGreaterThan(0);
    expect(assignment.evidenceIds).toHaveLength(1);
    expect(state.evidence.find((item) => item.id === assignment.evidenceIds[0])).toMatchObject({ source: 'child-tool', criterionIds: assignment.criterionIds });
    expect(state.criteria.filter((criterion) => assignment.criterionIds.includes(criterion.id)).every((criterion) => criterion.ownerNodeIds.includes('child-auth') && criterion.evidenceIds.includes(assignment.evidenceIds[0]!))).toBe(true);
  });

  it('does not persist or rerender identical child evidence twice', async () => {
    const { coordinator, host, runtime } = fixture();
    const run = await startTestRun(coordinator, { objective: 'Inspect and preserve the runtime boundary', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    runtime.idle = false; runtime.streaming = true;
    const now = Math.max(Date.now(), run.createdAt + 1);
    const child = {
      nodeId: 'child-stable', label: 'Runtime reviewer', objective: 'Inspect the runtime boundary', status: 'completed' as const,
      permissionLevel: 'read-only' as const, requestedModel: null, effectiveModel: null, requestedThinking: null, effectiveThinking: null,
      startedAt: now, endedAt: now + 5, result: 'Boundary inspected.', error: null,
      observations: [{ key: 'read-runtime-once', kind: 'runtime' as const, title: 'Inspected runtime', summary: 'Confirmed the stable boundary.', timestamp: now + 2, meaningful: true, exitCode: 0 }],
    };

    coordinator.syncChildren('session-1', [child]);
    const first = (await coordinator.statusForModel('session-1')).details;
    expect(first.childAssignments).toHaveLength(1);
    expect(first.evidence).toHaveLength(1);
    const persistenceCalls = vi.mocked(host.persistSessionEvent).mock.calls.length;
    const emitCalls = vi.mocked(host.emit).mock.calls.length;

    coordinator.syncChildren('session-1', [child]);
    const second = (await coordinator.statusForModel('session-1')).details;

    expect(second.revision).toBe(first.revision);
    expect(second.evidence).toEqual(first.evidence);
    expect(host.persistSessionEvent).toHaveBeenCalledTimes(persistenceCalls);
    expect(host.emit).toHaveBeenCalledTimes(emitCalls);
    await coordinator.dispose();
  });

  it('ignores a completed child that started before the current run', async () => {
    const { coordinator } = fixture();
    const run = await startTestRun(coordinator, { objective: 'Do not ingest stale child work', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    coordinator.syncChildren('session-1', [{
      nodeId: 'stale-child', label: 'Old worker', objective: 'Previous run', status: 'completed', permissionLevel: 'read-only',
      requestedModel: null, effectiveModel: null, requestedThinking: null, effectiveThinking: null,
      startedAt: run.createdAt - 1_000, endedAt: run.createdAt + 1_000, result: 'Old result', error: null,
      observations: [{ key: 'old-read', kind: 'runtime', title: 'Old observation', summary: 'Old result', timestamp: run.createdAt + 500, meaningful: true, exitCode: 0 }],
    }]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await coordinator.statusForModel('session-1')).details.childAssignments).toEqual([]);
  });

  it('records zero-progress turns without requiring a diagnostic reviewer', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Escape repeated planning and implement the feature', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    for (let turn = 1; turn <= 3; turn += 1) {
      runtime.idle = false; runtime.streaming = true;
      coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
      coordinator.observeSessionEvent('session-1', { type: 'message_end', message: { role: 'assistant', content: 'I will make another plan before changing anything.' } } as never);
      runtime.idle = true; runtime.streaming = false;
      coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);
      await vi.waitFor(() => expect((host.continueRun as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThanOrEqual(turn));
    }
    const state = (await coordinator.statusForModel('session-1')).details;
    expect(state.status).toBe('active');
    expect(state.progress.noProgressTurnCount).toBe(3);
    expect(state.childAssignments).toEqual([]);
    expect(persistenceCapsule(state)).toContain('Change approach');
    coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
    coordinator.observeSessionEvent('session-1', { type: 'message_end', message: { role: 'assistant', content: 'I will make another plan.' } } as never);
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);
    await vi.waitFor(() => expect(coordinator.get('/project', 'session-1')).toMatchObject({
      status: 'blocked', blockedReason: expect.stringContaining('Four turns'),
    }));
    expect(host.continueRun).toHaveBeenCalledTimes(3);
    await coordinator.control({ runId: coordinator.get('/project', 'session-1')!.id, action: 'resume' });
    await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledTimes(4));
    expect(coordinator.get('/project', 'session-1')?.progress.noProgressTurnCount).toBe(0);
    await coordinator.dispose();
  });

  it.each([
    ['error', 'HTTP 429 secret-provider-details', 'usage-limited'],
    ['error', 'invalid request secret-provider-details', 'blocked'],
    ['aborted', '', 'blocked'],
  ])('stops on final provider outcome %s (%s) without copying error bodies', async (stopReason, errorMessage, status) => {
    const { coordinator, host } = fixture();
    await startTestRun(coordinator, { objective: 'Stop on failure', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
    coordinator.observeSessionEvent('session-1', { type: 'message_end', message: { role: 'assistant', content: [], stopReason, errorMessage } } as never);
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);
    await vi.waitFor(() => expect(coordinator.get('/project', 'session-1')?.status).toBe(status));
    expect(JSON.stringify(coordinator.get('/project', 'session-1'))).not.toContain('secret-provider-details');
    expect(host.continueRun).not.toHaveBeenCalled();
    await coordinator.dispose();
  });

  it('halts empty responses but allows Pi to recover inside a turn', async () => {
    const { coordinator, host } = fixture();
    await startTestRun(coordinator, { objective: 'Keep my changes safe', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    for (let turn = 1; turn <= 2; turn++) {
      coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
      for (const stopReason of ['error', 'stop']) {
        coordinator.observeSessionEvent('session-1', { type: 'message_end', message: { role: 'assistant', content: [], stopReason } } as never);
      }
      coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);
      if (turn === 1) await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledTimes(1));
    }
    await vi.waitFor(() => expect(coordinator.get('/project', 'session-1')?.blockedReason).toContain('two empty turns'));
    expect(host.continueRun).toHaveBeenCalledTimes(1);
    await coordinator.dispose();
  });

  it('keeps progressing across a simulated 40 hours, including a delegated wait', async () => {
    const { coordinator, host, runtime, progress } = fixture();
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      await startTestRun(coordinator, { objective: 'Finish the whole feature', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
      for (let turn = 1; turn <= 8; turn++) {
        clock.mockReturnValue(start + turn * 5 * 3_600_000);
        runtime.activeWorkflows = turn === 3 ? 1 : 0;
        if (!runtime.activeWorkflows) progress.capture.mockResolvedValue({ fingerprint: 'change-' + turn, changedFileCount: turn, paths: ['src/index.ts'], repository: true });
        coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
        coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);
        if (runtime.activeWorkflows) {
          await vi.waitFor(() => expect(coordinator.get('/project', 'session-1')?.executionState).toBe('running-children'));
          expect(coordinator.get('/project', 'session-1')?.progress.noProgressTurnCount).toBe(0);
          expect(host.continueRun).toHaveBeenCalledTimes(turn - 1);
          runtime.activeWorkflows = 0;
          coordinator.syncChildren('session-1', []);
        }
        await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledTimes(turn));
      }
      expect(coordinator.get('/project', 'session-1')).toMatchObject({
        status: 'active', elapsedMs: 40 * 3_600_000, progress: { meaningfulTurnCount: 7, noProgressTurnCount: 0 },
      });
    } finally {
      clock.mockRestore();
      await coordinator.dispose();
    }
  });

  it('enforces strict criterion evidence before invoking the independent verifier', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Strictly verify the release', verificationLevel: 'strict', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    await coordinator.report('session-1', { outcome: 'completion-candidate', summary: 'Claimed ready without evidence' });
    runtime.idle = true; runtime.streaming = false;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);

    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.status).toBe('active'));
    expect(host.verifyRun).not.toHaveBeenCalled();
    // BUG 1 regression: the gate failure must not create follow-up criteria.
    const failed = (await coordinator.statusForModel('session-1')).details;
    expect(failed.criteria.some((criterion) => criterion.title.startsWith('Attach current non-verifier evidence'))).toBe(false);
    // The finding is carried on the verification evidence for the next capsule.
    expect(failed.evidence.findLast((item) => item.kind === 'verification')?.summary).toContain('Attach current non-verifier evidence to required criterion');
  });

  it('re-resolves visible permissions immediately before continuation dispatch', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Continue with current permission policy', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    runtime.idle = false; runtime.streaming = true;
    coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
    runtime.permissionLevel = 'full-access'; runtime.idle = true; runtime.streaming = false;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);

    await vi.waitFor(() => expect(host.continueRun).toHaveBeenCalledOnce());
    const state = (await coordinator.statusForModel('session-1')).details;
    expect(state.permission).toMatchObject({ permissionLevel: 'full-access', revision: 2 });
    expect(host.continueRun).toHaveBeenCalledWith('session-1', expect.stringContaining('permission full-access'), state.id, state.revision);
  });

  it('honors the explicit limit of a previously saved run', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Finish within an explicit budget', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: 50, timeLimitMs: null });
    runtime.idle = false; runtime.streaming = true;
    coordinator.observeSessionEvent('session-1', { type: 'agent_start' } as never);
    runtime.tokensUsed = 151; runtime.idle = true; runtime.streaming = false;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);

    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.status).toBe('budget-limited'));
    const limited = (await coordinator.statusForModel('session-1')).details;
    expect(limited).toMatchObject({ budget: { tokenLimit: 50, source: 'user-explicit' }, blockedReason: 'The explicit user budget was reached.' });
    expect(host.continueRun).not.toHaveBeenCalled();

    await coordinator.dispose();
  });

  it('archives a stopped run automatically on the next prompt and ignores stale Stop', async () => {
    const { coordinator, host, repository } = fixture();
    await startTestRun(coordinator, { objective: 'Cancel safely', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await coordinator.control({ runId: coordinator.get('/project', 'session-1')!.id, action: 'cancel' });
    expect(host.abortRun).toHaveBeenCalledWith('session-1');
    expect((await coordinator.statusForModel('session-1')).details.status).toBe('cancelled');
    await expect(coordinator.requestCompletion('session-1', { summary: 'Late completion call.' })).resolves.toMatchObject({
      text: expect.stringContaining('stopped this run'),
      details: { status: 'cancelled' },
    });
    const previous = coordinator.get('/project', 'session-1')!;
    const next = await startTestRun(coordinator, { objective: 'One more task', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    expect(repository.archives).toHaveLength(1);
    expect(next.id).not.toBe(previous.id);
    await expect(coordinator.control({ action: 'cancel', runId: previous.id })).rejects.toThrow(/changed/iu);
    expect((await repository.load('/project', 'session-1'))?.id).toBe(next.id);
    expect(host.abortRun).toHaveBeenCalledTimes(1);
    await coordinator.dispose();
  });

  it('Gate A: verification at normal level fails closed without current non-verifier evidence per criterion', async () => {
    const { coordinator } = fixture();
    await startTestRun(coordinator, { objective: 'Implement and verify the result', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    const before = (await coordinator.statusForModel('session-1')).details;
    await finishTurn(coordinator);
    const after = await coordinator.statusForModel('session-1');
    // The run must NOT complete: required criteria lack current non-verifier evidence.
    expect(after.details.status).not.toBe('completed');
    // BUG 1 regression: the run returns to active with an untouched criteria
    // list; a gate failure never creates follow-up criteria.
    expect(after.details.status).toBe('active');
    expect(after.details.criteria.some((criterion) => /non-verifier evidence/iu.test(criterion.title))).toBe(false);
    expect(after.details.evidence.findLast((item) => item.kind === 'verification')?.summary).toContain('Attach current non-verifier evidence to required criterion');
    void before;
  });

  it('Gate A: syncs required criteria into the canonical task list and keeps it unverified', async () => {
    const { coordinator } = fixture();
    const taskEvents: TaskEvent[] = [];
    const taskRepository = new InMemoryTaskRepository();
    const tasks = new TaskService({ emit: (event) => { taskEvents.push(event); } }, taskRepository);
    const bound = new PersistenceCoordinator(
      { runtime: vi.fn(() => ({ projectPath: '/project', sessionId: 'session-1', projectTrusted: true, permissionLevel: 'edit' as const, idle: true, streaming: false, queuedUserMessages: 0, tokensUsed: 0, activeChildren: 0, children: [] })),
        continueRun: vi.fn(async () => undefined), abortRun: vi.fn(async () => undefined),
        verifyRun: vi.fn(async () => ({ verdict: 'pass' as const, report: 'VERDICT: pass' })), persistSessionEvent: vi.fn(), emit: vi.fn() },
      new InMemoryPersistenceRepository(),
      { capture: vi.fn(async () => ({ fingerprint: 'base', changedFileCount: 0, paths: [], repository: true })) } as never,
      tasks,
    );
    await startTestRun(bound, { objective: 'Implement and verify the result', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await vi.waitFor(() => expect(tasks.get('/project', 'session-1')).not.toBeNull());
    const list = tasks.get('/project', 'session-1');
    expect(list!.goalId).toBeTruthy();
    expect(list!.tasks.some((task) => task.source === 'goalmax' && task.required)).toBe(true);
    expect(list!.tasks.every((task) => !task.verified)).toBe(true);
    await bound.dispose();
  });

  it('rejects completion when a new child appears during the atomic gate and stays active', async () => {
    const { coordinator, host, runtime, repository } = fixture();
    await startTestRun(coordinator, { objective: 'Complete without losing a late child', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await addCompletionEvidence(coordinator);
    const newChild: PersistenceRuntimeChild = {
      nodeId: 'child-late', label: 'Late worker', objective: 'Handle the edge case',
      status: 'running', permissionLevel: 'edit', requestedModel: null, effectiveModel: null,
      requestedThinking: null, effectiveThinking: null, startedAt: Date.now(), endedAt: null,
      result: null, error: null, observations: [],
    };
    const originalSave = repository.save.bind(repository);
    repository.save = async (state, expected, guard) => {
      if (state.status === 'completed') coordinator.syncChildren('session-1', [newChild]);
      return originalSave(state, expected, guard);
    };
    void host; void runtime;

    const completion = await coordinator.requestCompletion('session-1', { summary: 'The original plan is complete.' });

    expect(completion.text).toContain('child task started during the completion gate');
    expect(completion.details).toMatchObject({ status: 'active', executionState: 'idle', blockedReason: null, failure: null });
    expect(completion.details.timeline.some((event) => event.type === 'goal.completed')).toBe(false);
    // After the fence clears, the late child is reconciled into the still-active run.
    coordinator.syncChildren('session-1', [newChild]);
    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.childAssignments.some((assignment) => assignment.nodeId === 'child-late' && assignment.status === 'running')).toBe(true));
  });

  it('rebinds a completed run and repairs stale Persistence tasks to done and verified', async () => {
    const taskRepository = new InMemoryTaskRepository();
    const tasks = new TaskService({ emit: vi.fn() }, taskRepository);
    const repository = new InMemoryPersistenceRepository();
    const progress = { capture: vi.fn(async () => ({ fingerprint: 'base', changedFileCount: 0, paths: [], repository: true })) };
    const host: PersistenceCoordinatorHost = {
      runtime: vi.fn((): PersistenceRuntimeSnapshot => ({ projectPath: '/project', sessionId: 'session-1', projectTrusted: true, permissionLevel: 'edit', idle: true, streaming: false, queuedUserMessages: 0, tokensUsed: 0, activeChildren: 0, children: [] })),
      continueRun: vi.fn(async () => undefined), abortRun: vi.fn(async () => undefined),
      verifyRun: vi.fn(async () => ({ verdict: 'pass' as const, report: 'ok' })), persistSessionEvent: vi.fn(), emit: vi.fn(),
    };
    const coordinator = new PersistenceCoordinator(host, repository, progress as never, tasks);
    await startTestRun(coordinator, { objective: 'Repair the projection after rebind', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'repair-test', toolName: 'bash', args: { command: 'pnpm test' } } as never);
    await coordinator.captureToolWorkspace('session-1', 'repair-test', 'bash', 'before');
    await coordinator.captureToolWorkspace('session-1', 'repair-test', 'bash', 'after');
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'repair-test', toolName: 'bash', result: 'passed', isError: false } as never);
    const evidenceState = (await coordinator.statusForModel('session-1')).details;
    const testEvidence = evidenceState.evidence.find((item) => item.kind === 'test')!;
    await coordinator.requestCompletion('session-1', {
      summary: 'Work is complete',
      criterionEvidence: evidenceState.criteria.filter((criterion) => criterion.required && criterion.title !== 'Verify the delivered result').map((criterion) => ({ criterionId: criterion.id, evidenceIds: [testEvidence.id] })),
    });
    const completed = (await coordinator.statusForModel('session-1')).details;
    expect(completed.status).toBe('completed');
    // Simulate a stale projection: detach the run tasks as if a prior sync failed.
    await tasks.detachRun('/project', 'session-1', completed.id);
    expect(tasks.get('/project', 'session-1')?.tasks.filter((task) => task.source === 'goalmax')).toHaveLength(0);

    // A fresh coordinator rebinds the completed run from durable storage and
    // repairs the canonical task projection.
    const restored = new PersistenceCoordinator(host, repository, progress as never, tasks);
    await restored.bind('/project', 'session-1');

    const repaired = tasks.get('/project', 'session-1');
    expect(repaired?.tasks.filter((task) => task.source === 'goalmax').every((task) => task.status === 'done' && task.verified)).toBe(true);
    expect(isTaskListGateSatisfied(repaired)).toBe(true);
  });

  it('reactivates a verifying run to active when a rejected completion has no criterion evidence', async () => {
    const { coordinator, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Reactivate after a verifying rejection', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    await coordinator.report('session-1', { outcome: 'completion-candidate', summary: 'Ready', phase: 'verification' });
    let verifying = (await coordinator.statusForModel('session-1')).details;
    expect(verifying.status).toBe('verifying');
    runtime.idle = false; runtime.streaming = true;
    const completion = await coordinator.requestCompletion('session-1', { summary: 'Complete without evidence linkage.' });
    expect(completion.details.status).toBe('active');
    expect(completion.details.executionState).toBe('idle');
    expect(completion.details.blockedReason).toBeNull();
    expect(completion.details.failure).toBeNull();
  });

  it('never converts verification findings into nested follow-up criteria (BUG 1 base case)', async () => {
    const { coordinator, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Implement and verify the release', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    const titles = (await coordinator.statusForModel('session-1')).details.criteria.map((criterion) => criterion.title);
    expect(titles).toHaveLength(3);
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await coordinator.report('session-1', { outcome: 'completion-candidate', summary: `Candidate cycle ${cycle}` });
      runtime.idle = true; runtime.streaming = false;
      coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);
      await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.status).toBe('active'));
      const state = (await coordinator.statusForModel('session-1')).details;
      // Repeated failed cycles must leave the criteria list exactly as planned.
      expect(state.criteria.map((criterion) => criterion.title)).toEqual(titles);
      expect(state.criteria.some((criterion) => criterion.title.startsWith('Attach current non-verifier evidence'))).toBe(false);
    }
  });

  it('recovers through the normal flow after a failed completion candidate (BUG 1)', async () => {
    const { coordinator, host, runtime } = fixture();
    await startTestRun(coordinator, { objective: 'Implement and verify the release', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    await coordinator.report('session-1', { outcome: 'completion-candidate', summary: 'Premature candidate without evidence.' });
    runtime.idle = true; runtime.streaming = false;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);
    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.status).toBe('active'));
    const failed = (await coordinator.statusForModel('session-1')).details;
    expect(failed.criteria.some((criterion) => criterion.title.startsWith('Attach current non-verifier evidence'))).toBe(false);
    expect(failed.evidence.findLast((item) => item.kind === 'verification')?.summary).toContain('Attach current non-verifier evidence to required criterion');
    expect(host.verifyRun).not.toHaveBeenCalled();

    // The agent fixes the original criteria with current evidence and re-candidates: the run completes.
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'recover-test', toolName: 'bash', args: { command: 'pnpm test' } } as never);
    await coordinator.captureToolWorkspace('session-1', 'recover-test', 'bash', 'before');
    await coordinator.captureToolWorkspace('session-1', 'recover-test', 'bash', 'after');
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'recover-test', toolName: 'bash', result: 'passed', isError: false } as never);
    const linked = (await coordinator.statusForModel('session-1')).details;
    const testEvidence = linked.evidence.findLast((item) => item.kind === 'test' && item.current && item.exitCode === 0)!;
    await coordinator.report('session-1', {
      outcome: 'completion-candidate',
      summary: 'Current test evidence linked to the original criteria.',
      criterionUpdates: linked.criteria.filter((criterion) => criterion.required && criterion.title !== 'Verify the delivered result').map((criterion) => ({ criterionId: criterion.id, status: 'satisfied', evidenceIds: [testEvidence.id] })),
    });
    runtime.idle = true; runtime.streaming = false;
    coordinator.observeSessionEvent('session-1', { type: 'agent_settled' } as never);
    await vi.waitFor(async () => expect((await coordinator.statusForModel('session-1')).details.status).toBe('completed'));
    expect(host.verifyRun).toHaveBeenCalledOnce();
  });

  it('retires a failed verification with different spacing only after an explicit same-scope passing retry', async () => {
    const { coordinator, repository, events, host, progress } = fixture();
    await startTestRun(coordinator, { objective: 'Validate the plan and implementation', verificationLevel: 'normal', agentStrategy: 'off', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    const failedCommand = 'pnpm typecheck';
    const passingCommand = 'pnpm  typecheck';
    const observe = async (id: string, command: string, isError: boolean) => {
      coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: id, toolName: 'bash', args: { command } } as never);
      await coordinator.captureToolWorkspace('session-1', id, 'bash', 'before');
      await coordinator.captureToolWorkspace('session-1', id, 'bash', 'after');
      coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: id, toolName: 'bash', result: isError ? 'failed' : 'passed', isError } as never);
    };
    await observe('failed-inline', failedCommand, true);
    await observe('passing-inline', passingCommand, false);
    const state = (await coordinator.statusForModel('session-1')).details;
    const failed = state.evidence.find((item) => item.command === failedCommand)!;
    const passing = state.evidence.find((item) => item.command === passingCommand)!;
    expect(failed.current).toBe(true);
    expect((await coordinator.requestCompletion('session-1', {
      summary: 'Premature',
      criterionEvidence: state.criteria.filter((criterion) => criterion.title !== 'Verify the delivered result').map((criterion) => ({ criterionId: criterion.id, evidenceIds: [passing.id] })),
    })).text).toContain('Resolve the current failed evidence');

    const resolved = await coordinator.report('session-1', { outcome: 'progress', summary: 'Retried the typecheck.', resolvedFailures: [
      { failedEvidenceId: failed.id, passingEvidenceId: passing.id, reason: 'Reran the same typecheck with equivalent spacing.' },
    ] });
    expect(resolved.details.evidence.find((item) => item.id === failed.id)?.current).toBe(false);
    expect(resolved.details.evidence.find((item) => item.id === passing.id)?.current).toBe(true);
    expect(resolved.details.timeline.at(-1)?.summary).toContain('equivalent spacing');
    expect((await repository.load('/project', 'session-1'))?.evidence.find((item) => item.id === failed.id)?.current).toBe(false);
    expect(events.at(-1)).toMatchObject({ type: 'persistence.snapshot', revision: resolved.details.revision });
    expect(events.at(-1)).not.toHaveProperty('evidence');
    const rebound = new PersistenceCoordinator(host, repository, progress as never);
    const reboundRun = await rebound.bind('/project', 'session-1');
    if (reboundRun?.status === 'blocked') await rebound.control({ runId: reboundRun.id, action: 'resume' });
    const completion = await rebound.requestCompletion('session-1', { summary: 'Plan and checks validated.' });
    expect(completion.details.status).toBe('completed');
  });

  it('keeps an independent blocker when a failed check is resolved', async () => {
    const { coordinator } = fixture();
    await startTestRun(coordinator, { objective: 'Preserve explicit pause and blocker state', verificationLevel: 'normal', agentStrategy: 'off', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    // Use two different inline forms to exercise the explicit path.
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'inline-fail', toolName: 'bash', args: { command: 'pnpm typecheck' } } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'inline-fail', toolName: 'bash', result: 'failed', isError: true } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'inline-pass', toolName: 'bash', args: { command: 'pnpm  typecheck' } } as never);
    await coordinator.captureToolWorkspace('session-1', 'inline-pass', 'bash', 'before');
    await coordinator.captureToolWorkspace('session-1', 'inline-pass', 'bash', 'after');
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'inline-pass', toolName: 'bash', result: 'passed', isError: false } as never);
    const state = (await coordinator.statusForModel('session-1')).details;
    const failed = state.evidence.find((item) => item.command === 'pnpm typecheck' && item.exitCode === 1)!;
    const passing = state.evidence.find((item) => item.command === 'pnpm  typecheck' && item.exitCode === 0)!;
    await coordinator.report('session-1', { outcome: 'blocked', summary: 'Waiting for user review.', blocker: 'Review permission before continuing.' });
    const resolved = await coordinator.report('session-1', { outcome: 'progress', summary: 'The check passed on retry.', resolvedFailures: [
      { failedEvidenceId: failed.id, passingEvidenceId: passing.id, reason: 'The separate typecheck passed on retry.' },
    ] });
    expect(resolved.details.status).toBe('blocked');
    expect(resolved.details.blockedReason).toBe('Review permission before continuing.');
  });

  it('refuses unrelated, older, missing, or repeated passing evidence as failure resolution', async () => {
    const { coordinator, repository, runtime } = fixture();
    runtime.permissionLevel = 'full-access';
    await startTestRun(coordinator, { objective: 'Keep unresolved failures visible', verificationLevel: 'normal', agentStrategy: 'off', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    const observe = async (id: string, command: string, isError: boolean) => {
      coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: id, toolName: 'bash', args: { command } } as never);
      await coordinator.captureToolWorkspace('session-1', id, 'bash', 'before');
      await coordinator.captureToolWorkspace('session-1', id, 'bash', 'after');
      coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: id, toolName: 'bash', result: isError ? 'failed' : 'passed', isError } as never);
    };
    await observe('early-pass', 'pnpm   typecheck', false);
    await observe('plan-fail', 'pnpm typecheck', true);
    await observe('unrelated-pass', 'pnpm typecheck:server', false);
    const state = (await coordinator.statusForModel('session-1')).details;
    const failed = state.evidence.find((item) => item.exitCode === 1)!;
    const early = state.evidence.find((item) => item.command === 'pnpm   typecheck')!;
    const unrelated = state.evidence.find((item) => item.command === 'pnpm typecheck:server')!;
    const resolve = (passingEvidenceId: string, failedEvidenceId = failed.id) => coordinator.report('session-1', { outcome: 'progress', summary: 'Try to retire this failure.', resolvedFailures: [
      { failedEvidenceId, passingEvidenceId, reason: 'This is claimed to be an equivalent check.' },
    ] });
    await expect(resolve(early.id)).rejects.toThrow(/same scope/);
    await expect(resolve(unrelated.id)).rejects.toThrow(/same scope/);
    await expect(resolve('evidence-not-present')).rejects.toThrow(/same scope/);
    expect((await repository.load('/project', 'session-1'))?.evidence.find((item) => item.id === failed.id)?.current).toBe(true);
    expect((await coordinator.requestCompletion('session-1', { summary: 'Still failing.' })).text).toContain('Resolve the current failed evidence');
    await observe('proper-pass', 'pnpm  typecheck', false);
    const proper = (await coordinator.statusForModel('session-1')).details.evidence.find((item) => item.command === 'pnpm  typecheck')!;
    await expect(coordinator.report('session-1', { outcome: 'progress', summary: 'Partial resolution must not commit.', resolvedFailures: [
      { failedEvidenceId: failed.id, passingEvidenceId: proper.id, reason: 'Retried the separate typecheck.' },
      { failedEvidenceId: 'evidence-missing', passingEvidenceId: proper.id, reason: 'No matching failed check exists.' },
    ] })).rejects.toThrow(/same scope/);
    expect((await repository.load('/project', 'session-1'))?.evidence.find((item) => item.id === failed.id)?.current).toBe(true);
    await resolve(proper.id);
    await expect(resolve(proper.id)).rejects.toThrow(/same scope/);
    await observe('later-fail', 'pnpm  typecheck', true);
    const later = (await coordinator.statusForModel('session-1')).details.evidence.findLast((item) => item.exitCode === 1)!;
    await expect(resolve(proper.id, later.id)).rejects.toThrow(/same scope/);
    expect((await coordinator.requestCompletion('session-1', { summary: 'New failure still blocks.' })).text).toContain('Resolve the current failed evidence');
  });

  it('returns an explicit per-criterion rejection when a satisfied update cannot be honored (BUG 3)', async () => {
    const { coordinator, runtime } = fixture();
    runtime.permissionLevel = 'full-access';
    await startTestRun(coordinator, { objective: 'Implement and verify the release', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    // A passing test superseded by a failing re-run of the same command leaves
    // one stale record and one current record with exitCode 1.
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'pass-test', toolName: 'bash', args: { command: 'pnpm test' } } as never);
    await coordinator.captureToolWorkspace('session-1', 'pass-test', 'bash', 'before');
    await coordinator.captureToolWorkspace('session-1', 'pass-test', 'bash', 'after');
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'pass-test', toolName: 'bash', result: 'passed', isError: false } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'fail-test', toolName: 'bash', args: { command: 'pnpm test' } } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'fail-test', toolName: 'bash', result: 'failed', isError: true } as never);
    // A failed verification also leaves verification-kind evidence in the ledger.
    await finishTurn(coordinator);
    const state = (await coordinator.statusForModel('session-1')).details;
    const criterion = state.criteria.find((candidate) => candidate.required && candidate.title !== 'Verify the delivered result')!;
    const stale = state.evidence.find((item) => item.kind === 'test' && item.current === false)!;
    const failed = state.evidence.find((item) => item.kind === 'test' && item.current === true)!;
    const verification = state.evidence.findLast((item) => item.kind === 'verification')!;
    expect(stale).toBeTruthy();
    expect(failed.exitCode).toBe(1);
    expect(verification).toBeTruthy();

    const result = await coordinator.report('session-1', {
      outcome: 'progress',
      summary: 'Attempt to satisfy a criterion with invalid evidence.',
      criterionUpdates: [{ criterionId: criterion.id, status: 'satisfied', evidenceIds: [stale.id, failed.id, verification.id, 'evidence-unknown'] }],
    });

    expect(result.text).not.toContain('Goal progress recorded.');
    expect(result.rejections).toHaveLength(1);
    expect(result.rejections[0]).toMatchObject({ criterionId: criterion.id, requestedStatus: 'satisfied', appliedStatus: 'active' });
    expect(result.rejections[0]!.rejections.map((rejection) => rejection.reason)).toEqual(['stale', 'exit-code', 'verification', 'unknown']);
    expect(result.details.criteria.find((candidate) => candidate.id === criterion.id)?.status).toBe('active');
  });

  it('exposes gate inputs in the status capsule: criterion evidence ids and per-evidence current, exitCode, criterionIds (BUG 4)', async () => {
    const { coordinator } = fixture();
    await startTestRun(coordinator, { objective: 'Implement and verify the release', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'capsule-test', toolName: 'bash', args: { command: 'pnpm test' } } as never);
    await coordinator.captureToolWorkspace('session-1', 'capsule-test', 'bash', 'before');
    await coordinator.captureToolWorkspace('session-1', 'capsule-test', 'bash', 'after');
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'capsule-test', toolName: 'bash', result: 'passed', isError: false } as never);
    const state = (await coordinator.statusForModel('session-1')).details;
    const testEvidence = state.evidence.findLast((item) => item.kind === 'test')!;
    const criterion = state.criteria.find((candidate) => candidate.required && candidate.title !== 'Verify the delivered result')!;
    await coordinator.report('session-1', {
      outcome: 'progress',
      summary: 'Linked current test evidence.',
      criterionUpdates: [{ criterionId: criterion.id, status: 'satisfied', evidenceIds: [testEvidence.id] }],
    });
    const status = await coordinator.statusForModel('session-1');
    // Per criterion: the linked evidence ids appear in the capsule.
    expect(status.text).toContain(`(evidence: ${testEvidence.id})`);
    // Per evidence: current, exitCode, and criterionIds appear in the capsule.
    expect(status.text).toContain(`${testEvidence.id} · test · current=yes · exit=0`);
    expect(status.text).toContain(`criteria=${criterion.id}`);
  });

  it('distinguishes missing checks, observation-only commands and incomplete Python output from stale tests', async () => {
    const { coordinator, progress, runtime } = fixture();
    runtime.permissionLevel = 'full-access';
    const id = runtime.sessionId;
    const run = await startTestRun(coordinator, { objective: 'Fix and test the Python application', verificationLevel: 'normal', agentStrategy: 'off', tokenLimit: null, timeLimitMs: null });
    const check = async (command: string, result: string) => {
      coordinator.observeSessionEvent(id, { type: 'tool_execution_start', toolCallId: 'cmd', toolName: 'bash', args: { command } } as never);
      await coordinator.captureToolWorkspace(id, 'cmd', 'bash', 'before');
      await coordinator.captureToolWorkspace(id, 'cmd', 'bash', 'after');
      coordinator.observeSessionEvent(id, { type: 'tool_execution_end', toolCallId: 'cmd', toolName: 'bash', result, isError: false } as never);
      return coordinator.statusForModel(id);
    };
    const finish = (evidenceId?: string) => coordinator.requestCompletion(id, {
      summary: 'Fixed the application.',
      ...(evidenceId ? { criterionEvidence: [{ criterionId: run.criteria[0]!.id, evidenceIds: [evidenceId] }] } : {}),
    });
    progress.capture.mockResolvedValue({ fingerprint: 'after-edit', changedFileCount: 0, paths: [], repository: false });
    expect((await finish()).text).toContain('No verification command was recorded');
    const observed = await check('python script.py', '42 tests passed');
    expect(observed.text).toContain('command · current=yes · exit=0');
    expect(observed.text).toContain('check=no');
    const commandResult = await finish(observed.details.evidence.at(-1)!.id);
    expect(commandResult.text).toContain('ordinary command');
    expect(commandResult.text).not.toContain('Stale');
    const command = 'PYTHONDONTWRITEBYTECODE=1 python -m unittest discover -s tests';
    const skipped = await check(command, 'Ran 42 tests in 0.02s\n\nOK (skipped=42)');
    expect((await finish(skipped.details.evidence.at(-1)!.id)).text).toContain('output did not confirm');
    const ok = 'Ran 42 tests in 0.02s\n\nOK';
    const first = (await check(command, ok)).details.evidence.at(-1)!;
    const retry = await check(command, ok);
    const latest = retry.details.evidence.at(-1)!;
    expect(retry.text).toContain('source=superseded');
    expect(retry.text).toContain('check=yes');
    const superseded = await finish(first.id);
    expect(superseded.text).toContain('same operation replaced this ID');
    expect(superseded.text).toContain(latest.id);
    expect(superseded.text).not.toContain('workspace changed');
    progress.capture.mockResolvedValue({ fingerprint: 'changed-again', changedFileCount: 0, paths: [], repository: false });
    const stale = await finish(latest.id);
    expect(stale.details.status).toBe('active');
    expect(stale.text).toContain('workspace changed after this check');
    expect(stale.text).toContain('recordedAt=' + latest.timestamp);
    expect(stale.text).toMatch(/lastChangeAt=\d+ source=workspace/u);
    const after = await check(command, ok);
    expect((await finish(after.details.evidence.at(-1)!.id)).details.status).toBe('completed');
    await coordinator.dispose();
  });

  it('can retry a missing or overlapping capture as soon as the workspace is accessible', async () => {
    const { coordinator, progress, runtime } = fixture();
    runtime.permissionLevel = 'full-access';
    const id = runtime.sessionId;
    const run = await startTestRun(coordinator, { objective: 'Implement and test the change', verificationLevel: 'normal', agentStrategy: 'off', tokenLimit: null, timeLimitMs: null });
    let count = 0;
    const attempt = async (before: string) => {
      progress.capture.mockResolvedValueOnce({ fingerprint: before, changedFileCount: 1, paths: ['src/app.ts'], repository: false });
      progress.capture.mockResolvedValue({ fingerprint: 'after', changedFileCount: 1, paths: ['src/app.ts'], repository: false });
      const toolCallId = 'verify-' + count++;
      coordinator.observeSessionEvent(id, { type: 'tool_execution_start', toolCallId, toolName: 'bash', args: { command: 'pnpm test' } } as never);
      await coordinator.captureToolWorkspace(id, toolCallId, 'bash', 'before');
      await coordinator.captureToolWorkspace(id, toolCallId, 'bash', 'after');
      coordinator.observeSessionEvent(id, { type: 'tool_execution_end', toolCallId, toolName: 'bash', result: 'passed', isError: false } as never);
      const entry = (await coordinator.statusForModel(id)).details.evidence.at(-1)!;
      return coordinator.requestCompletion(id, { summary: 'Tested.', criterionEvidence: [{ criterionId: run.criteria[0]!.id, evidenceIds: [entry.id] }] });
    };
    expect(await attempt('workspace-unavailable')).toMatchObject({ details: { status: 'active' }, text: expect.stringContaining('source=unbound') });
    expect(await attempt('other')).toMatchObject({ details: { status: 'active' }, text: expect.stringContaining('source=unstable') });
    expect((await attempt('after')).details.status).toBe('completed');
    await coordinator.dispose();
  });

  it('rejects completion after an edit without a current verification command and states the recovery path (BUG 2)', async () => {
    const { coordinator, progress } = fixture();
    await startTestRun(coordinator, { objective: 'Edit then verify the result', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    progress.capture.mockResolvedValue({ fingerprint: 'changed', changedFileCount: 1, paths: ['src/app.ts'], repository: true });
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'edit-late', toolName: 'edit', args: { path: 'src/app.ts' } } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'edit-late', toolName: 'edit', result: 'done', isError: false } as never);

    const rejected = await coordinator.requestCompletion('session-1', { summary: 'Complete without re-running the checks.' });

    expect(rejected.text).toContain('Completion was not accepted');
    expect(rejected.text).toContain('Bash is unavailable at the selected permission');
    expect(rejected.details.status).toBe('blocked');
  });

  it('accepts a successful test recorded in the completing turn after the latest edit, without a turn marker (BUG 2 recovery)', async () => {
    const { coordinator, progress } = fixture();
    await startTestRun(coordinator, { objective: 'Edit then verify the result', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null });
    await captureTestPlan(coordinator);
    progress.capture.mockResolvedValue({ fingerprint: 'changed', changedFileCount: 1, paths: ['src/app.ts'], repository: true });
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'edit-late', toolName: 'edit', args: { path: 'src/app.ts' } } as never);
    await coordinator.captureToolWorkspace('session-1', 'edit-late', 'edit', 'after');
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'edit-late', toolName: 'edit', result: 'done', isError: false } as never);
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_start', toolCallId: 'recover-test', toolName: 'bash', args: { command: 'pnpm test' } } as never);
    await coordinator.captureToolWorkspace('session-1', 'recover-test', 'bash', 'before');
    await coordinator.captureToolWorkspace('session-1', 'recover-test', 'bash', 'after');
    coordinator.observeSessionEvent('session-1', { type: 'tool_execution_end', toolCallId: 'recover-test', toolName: 'bash', result: 'passed', isError: false } as never);
    const state = (await coordinator.statusForModel('session-1')).details;
    const testEvidence = state.evidence.findLast((item) => item.kind === 'test' && item.current && item.exitCode === 0)!;

    const completion = await coordinator.requestCompletion('session-1', {
      summary: 'Re-tested after the latest edit in the completing turn.',
      criterionEvidence: state.criteria
        .filter((criterion) => criterion.required && criterion.title !== 'Verify the delivered result')
        .map((criterion) => ({ criterionId: criterion.id, evidenceIds: [testEvidence.id] })),
    });

    expect(completion.details.status).toBe('completed');
  });
});
