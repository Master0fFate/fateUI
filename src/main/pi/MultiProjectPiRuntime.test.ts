import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CheckoutOwnership } from '../../core/ownership/CheckoutOwnership';
import { createDesktopFatePaths } from '../../core/FatePaths';
import type { AgentSessionRuntime, ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { PiEvent, ProjectState } from '../../shared/contracts/ipc';
import { InMemorySessionPermissionStore } from './SessionPermissionStore';
import { InMemoryPersistenceRepository } from './persistence/PersistenceRepository';
import { MultiProjectPiRuntime, backgroundAttentionUpdate } from './MultiProjectPiRuntime';
import { createPiSdkAdapter, type PiRuntimeService, type PiSdkAdapter } from './PiRuntimeService';
import type { PermissionHostPolicy } from '../../core/security/PermissionPolicy';

const started = { type: 'run.started', runId: 'run-1', timestamp: 1 } satisfies PiEvent;
const completed = { type: 'run.completed', runId: 'run-1', aborted: false, timestamp: 2 } satisfies PiEvent;
const aborted = { type: 'run.completed', runId: 'run-1', aborted: true, timestamp: 2 } satisfies PiEvent;
const failed = {
  type: 'error',
  timestamp: 2,
  error: { code: 'PI_RUNTIME_ERROR', message: 'failed', retryable: true },
} satisfies PiEvent;

describe('backgroundAttentionUpdate', () => {
  it('tracks running and successful completion for a globally background selected session', () => {
    expect(backgroundAttentionUpdate([started])).toBe('running');
    expect(backgroundAttentionUpdate([completed])).toBe('completed');
  });

  it('uses chronological event order and clears attention for an aborted run', () => {
    expect(backgroundAttentionUpdate([completed, failed])).toBe('error');
    expect(backgroundAttentionUpdate([completed, started])).toBe('running');
    expect(backgroundAttentionUpdate([failed, started, completed])).toBe('completed');
    expect(backgroundAttentionUpdate([aborted])).toBeNull();
    expect(backgroundAttentionUpdate([])).toBeUndefined();
  });
});

const model = { provider: 'test', id: 'model', name: 'Test Model', reasoning: true, contextWindow: 1000, input: ['text', 'image'] as const };

// A complete-enough fake AgentSessionRuntime so PiRuntimeService.openProject
// reaches the 'ready' status (mirrors the working fixture in
// PiRuntimeService.test.ts). One runtime is created per project.
function makeFakeRuntime(): AgentSessionRuntime {
  const session = {
    sessionId: 'session-1', sessionFile: undefined as string | undefined, model, thinkingLevel: 'medium', messages: [] as unknown[],
    agent: { state: { model, thinkingLevel: 'medium', messages: [], tools: [] }, subscribe: vi.fn(() => () => undefined), streamFunction: vi.fn() },
    sessionManager: { getLeafId: vi.fn(() => 'leaf-1'), getBranch: vi.fn(() => []), getEntries: vi.fn(() => []), getSessionName: vi.fn(() => undefined), appendSessionInfo: vi.fn(), appendCustomEntry: vi.fn() },
    resourceLoader: { getSkills: () => ({ skills: [], diagnostics: [] }) },
    get isStreaming() { return false; },
    bindExtensions: vi.fn(async () => undefined),
    subscribe: vi.fn(() => () => undefined),
    prompt: vi.fn(async () => undefined), steer: vi.fn(async () => undefined), followUp: vi.fn(async () => undefined), sendCustomMessage: vi.fn(async () => undefined),
    clearQueue: vi.fn(() => ({ steering: [], followUp: [] })), getSteeringMessages: vi.fn(() => []), getFollowUpMessages: vi.fn(() => []),
    getSessionStats: vi.fn(() => ({ sessionFile: undefined, sessionId: 'session-1', userMessages: 0, assistantMessages: 0, toolCalls: 0, toolResults: 0, totalMessages: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0 })),
    abort: vi.fn(async () => undefined), setModel: vi.fn(async () => undefined), setThinkingLevel: vi.fn(() => undefined),
    getActiveToolNames: vi.fn(() => []), setActiveToolsByName: vi.fn(() => undefined), setSessionName: vi.fn(() => undefined),
    getUserMessagesForForking: vi.fn(() => []), navigateTree: vi.fn(async () => ({ cancelled: false })), compact: vi.fn(async () => undefined),
  };
  return {
    session, diagnostics: [], setRebindSession: vi.fn(), setBeforeSessionInvalidate: vi.fn(),
    newSession: vi.fn(async () => ({ cancelled: false })),
    switchSession: vi.fn(async () => ({ cancelled: false })),
    fork: vi.fn(async () => ({ cancelled: false })),
    importFromJsonl: vi.fn(async () => ({ cancelled: false })),
    dispose: vi.fn(async () => undefined),
  } as unknown as AgentSessionRuntime;
}

function makeMulti(getAgentWorkspacePolicy: () => { preferredMode: 'shared' | 'worktree'; strict: boolean } = () => ({ preferredMode: 'worktree', strict: false }), permissionHost: PermissionHostPolicy = {}) {
  const created = vi.fn();
  const modelRuntime = {
    getAvailable: vi.fn(async () => [model]), getModel: vi.fn(() => model),
    getProvider: vi.fn(() => ({ id: 'test' })),
    removeRuntimeApiKey: vi.fn(async () => undefined),
    logout: vi.fn(async () => { modelRuntime.getAvailable.mockResolvedValue([]); }),
  };
  const adapter: PiSdkAdapter = {
    supportsClone: true,
    createModelRuntime: vi.fn(async () => modelRuntime as unknown as ModelRuntime),
    createRuntime: vi.fn(async () => { created(); return makeFakeRuntime(); }),
  };
  const sessionPermissions = new InMemorySessionPermissionStore();
  const multi = new MultiProjectPiRuntime({
    adapter,
    sessionPermissions,
    permissionHost,
    getAgentWorkspacePolicy,
    createPersistenceStorage: () => new InMemoryPersistenceRepository(),
    browserIntegration: null,
    defaults: async () => ({ thinkingLevel: 'medium', defaultModel: null }),
  });
  return { multi, created, modelRuntime, sessionPermissions };
}

describe('MultiProjectPiRuntime multi-folder', () => {
  it('opens a trusted project from cache during both stalled startup checks and keeps the selected chat on refresh', async () => {
    const home = await fs.mkdtemp(path.join(tmpdir(), 'fate-startup-'));
    const paths = createDesktopFatePaths({ home, dataRoot: home, piAgentDir: path.join(home, 'pi'), temporaryDirectory: home });
    const project = { path: path.join(home, 'project'), name: 'Checkout', trusted: true };
    const catalogGate = Promise.withResolvers<void>();
    const managedGate = Promise.withResolvers<void>();
    const arrivals: string[] = [];
    vi.stubEnv('PI_OFFLINE', undefined);
    vi.stubGlobal('fetch', vi.fn(async (input: URL | Request | string, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname === 'models.dev') {
        arrivals.push('managed');
        await managedGate.promise;
        return new Response(null, { status: 503 });
      }
      if (url.hostname !== 'pi.dev' || !url.pathname.endsWith('/openai')) throw new Error('Offline fixture');
      if (new Headers(init?.headers).get('user-agent') === 'Fate-UI') {
        arrivals.push('public');
        return new Response(null, { status: 304 });
      }
      arrivals.push('native');
      await catalogGate.promise;
      return Response.json([{ ...model, id: 'gpt-new-entry', name: 'Added', api: 'openai-responses', provider: 'openai',
        baseUrl: 'https://api.openai.com/v1', cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, maxTokens: 400,
      }], { headers: { etag: '"fresh"', 'last-modified': new Date(Date.now() + 86400000).toUTCString() } });
    }));
    const adapter = createPiSdkAdapter(paths);
    adapter.createRuntime = vi.fn(async () => makeFakeRuntime());
    const multi = new MultiProjectPiRuntime({
      paths, adapter, sessionPermissions: new InMemorySessionPermissionStore(),
      checkoutOwnership: new CheckoutOwnership(path.join(home, 'checkouts')),
      createPersistenceStorage: () => new InMemoryPersistenceRepository(), browserIntegration: null,
      defaults: async () => ({ thinkingLevel: 'medium', defaultModel: null }),
    });
    try {
      await fs.mkdir(project.path);
      await fs.writeFile(path.join(home, 'auth.json'), JSON.stringify({ openai: { type: 'api_key', key: 'dummy' } }));
      const startup = multi.refreshModelCatalogsOnStartup();
      expect(multi.refreshModelCatalogsOnStartup()).toBe(startup);
      await vi.waitFor(() => expect(arrivals).toEqual(expect.arrayContaining(['native', 'managed'])));
      const state = await multi.openProject(project);
      expect(state.status).toBe('ready');
      expect(state.models.some((m) => m.id === 'gpt-new-entry')).toBe(false);
      const events: PiEvent[] = [];
      multi.setEventSink((batch) => events.push(...batch));
      catalogGate.resolve();
      const focused = multi.getFocused();
      await vi.waitFor(() => expect(focused.getState(false).models.some((m) => m.id === 'gpt-new-entry')).toBe(true));
      await vi.waitFor(() => expect(events.some((e) => e.type === 'state.changed' && e.state.models.some((m) => m.id === 'gpt-new-entry'))).toBe(true));
      expect(events.filter((e) => e.type === 'state.changed').every((e) => e.state.project?.path === project.path)).toBe(true);
      expect(focused.getState(false).sessionId).toBe(state.sessionId);
      managedGate.resolve();
      await startup;
      await multi.refreshModelCatalogsOnStartup();
      expect(arrivals.sort()).toEqual(['managed', 'native', 'public']);
    } finally {
      catalogGate.resolve();
      managedGate.resolve();
      await multi.dispose();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      await fs.rm(home, { recursive: true, force: true });
    }
  }, 13_000);

  it('only reuses a live folder while its trust choice matches', async () => {
    const { multi, created } = makeMulti();
    const folder = { path: '/proj-A', name: 'A', trusted: false };
    const trusted = { ...folder, trusted: true };
    try {
      expect(await multi.openProject(folder)).toMatchObject({ status: 'disconnected', project: folder });
      expect(created).not.toHaveBeenCalled();
      expect(await multi.openProject(trusted)).toMatchObject({ status: 'ready', project: trusted });
      expect(await multi.openProject(trusted)).toMatchObject({ status: 'ready', project: trusted });
      expect(created).toHaveBeenCalledOnce();
      expect(await multi.focusProject(folder)).toMatchObject({ status: 'disconnected', project: folder, sessionId: null });
      expect(await multi.openProject(folder)).toMatchObject({ status: 'disconnected', project: folder });
      expect(await multi.focusProject(trusted)).toMatchObject({ status: 'disconnected', project: trusted });
      expect(created).toHaveBeenCalledOnce();
      expect(await multi.openProject(trusted)).toMatchObject({ status: 'ready', project: trusted });
      expect(created).toHaveBeenCalledTimes(2);
    } finally { await multi.dispose(); }
  });

  it('keeps the active row marked running after switching folders before the next provider event', async () => {
    const { multi } = makeMulti();
    const a = { path: '/proj-A', name: 'A', trusted: true };
    const b = { path: '/proj-B', name: 'B', trusted: true };
    try {
      await multi.openProject(a);
      const live = multi.getFocused();
      const sessionId = live.selectedSessionId!;
      expect(sessionId).toBeTruthy();
      await multi.openProject(b);
      const state = live.getState(false);
      const snapshot = vi.spyOn(live, 'getState').mockReturnValue({ ...state, streaming: true, activeSessionRunning: true });
      const row = { id: sessionId, title: 'In progress', active: true, path: '/session.jsonl', firstMessage: 'Inspect the build', messageCount: 1,
        createdAt: new Date().toISOString(), modifiedAt: new Date().toISOString(), attention: null };
      vi.spyOn(live, 'listSessions').mockResolvedValue([row]);
      expect(await multi.listSessionsForPath(a.path)).toMatchObject([{ id: sessionId, attention: 'running' }]);
      snapshot.mockReturnValue(state);
      expect(await multi.listSessionsForPath(a.path)).toMatchObject([{ id: sessionId, attention: null }]);
      multi.focus(a.path);
      snapshot.mockReturnValue({ ...state, streaming: true, activeSessionRunning: true });
      expect(await multi.listSessionsForPath(a.path)).toMatchObject([{ id: sessionId, attention: null }]);
    } finally { await multi.dispose(); }
  });

  it('threads the immutable host cap into boot, focused and background runtime owners', async () => {
    const { multi, sessionPermissions } = makeMulti(undefined, { maximumLevel: 'read-only' });
    try {
      expect(multi.getFocused().getState(false).permissionLevel).toBe('read-only');
      await sessionPermissions.set('/proj-A', 'session-1', 'full-access');
      await sessionPermissions.set('/proj-B', 'session-1', 'full-access');
      expect((await multi.openProject({ path: '/proj-A', name: 'A', trusted: true })).permissionLevel).toBe('read-only');
      expect((await multi.openProject({ path: '/proj-B', name: 'B', trusted: true })).permissionLevel).toBe('read-only');
      multi.focus('/proj-A');
      await expect(multi.getFocused().setPermissionLevel('edit')).rejects.toThrow(/host permission ceiling/);
      expect(multi.getFocused().getState(false).permissionLevel).toBe('read-only');
    } finally { await multi.dispose(); }
  });

  it('broadcasts logout to background pickers and clears staged models without rebuilding agents', async () => {
    const { multi, created, modelRuntime } = makeMulti();
    try {
      await multi.openProject({ path: '/proj-A', name: 'A', trusted: true });
      await multi.getFocused().setModel('test', 'model');
      await multi.openProject({ path: '/proj-B', name: 'B', trusted: true });
      const calls = modelRuntime.getAvailable.mock.calls.length;
      await multi.asRouter().logoutProvider('test');
      expect(multi.getFocused().getState(false).models).toEqual([]);
      multi.focus('/proj-A');
      expect(multi.getFocused().getState(false).models).toEqual([]);
      expect(multi.getFocused().getState(false).pendingModel).toBeNull();
      expect(modelRuntime.removeRuntimeApiKey).toHaveBeenCalledWith('test');
      expect(modelRuntime.getAvailable).toHaveBeenCalledTimes(calls + 1);
      expect(created).toHaveBeenCalledTimes(2);
    } finally {
      await multi.dispose();
    }
  });

  it('keeps folder A alive after opening folder B and re-focuses A as live', async () => {
    const { multi } = makeMulti();
    const a: ProjectState = { path: '/proj-A', name: 'A', trusted: true };
    const b: ProjectState = { path: '/proj-B', name: 'B', trusted: true };

    await multi.openProject(a);
    await multi.openProject(b);

    // A must still be live in the background after B opened.
    expect(multi.focusedProjectPath).toBe('/proj-B');

    // Re-focusing A reuses its live runtime and returns a ready (not
    // disconnected) state.
    const refocused = await multi.focusProject(a);
    expect(refocused.status).not.toBe('disconnected');
    expect(multi.focusedProjectPath).toBe('/proj-A');
    await multi.dispose();
  });

  it('re-opens a folder with a live runtime via the fast path (no re-spawn, no preview flash)', async () => {
    const { multi, created } = makeMulti();
    const a: ProjectState = { path: '/proj-A', name: 'A', trusted: true };
    const b: ProjectState = { path: '/proj-B', name: 'B', trusted: true };

    await multi.openProject(a);
    await multi.openProject(b);
    expect(created).toHaveBeenCalledTimes(2);

    // Re-open A: its runtime is already live, so this must re-focus it without
    // spawning again and without returning a disconnected/empty preview.
    const reopened = await multi.openProject(a);
    expect(created).toHaveBeenCalledTimes(2);
    expect(reopened.status).not.toBe('disconnected');
    expect(multi.focusedProjectPath).toBe('/proj-A');
    await multi.dispose();
  });

  it('threads a live global workspace policy into focused and background PiRuntimeService coordinators', async () => {
    let policy: { preferredMode: 'shared' | 'worktree'; strict: boolean } = { preferredMode: 'shared', strict: false };
    const { multi } = makeMulti(() => policy);
    await multi.openProject({ path: '/proj-A', name: 'A', trusted: true });
    await multi.openProject({ path: '/proj-B', name: 'B', trusted: true });
    const internals = multi as unknown as { manager: { get(path: string): PiRuntimeService | undefined } };
    const coordinatorFor = (projectPath: string) => (internals.manager.get(projectPath)! as unknown as { agentTeams: { getWorkspacePolicy(): { preferredMode: string; strict: boolean } } }).agentTeams;
    expect(coordinatorFor('/proj-A').getWorkspacePolicy()).toMatchObject({ preferredMode: 'shared', strict: false });
    policy = { preferredMode: 'worktree', strict: true };
    // A remains background after B is focused; both read the same current Settings getter without reopening.
    expect(coordinatorFor('/proj-A').getWorkspacePolicy()).toMatchObject({ preferredMode: 'worktree', strict: true });
    expect(coordinatorFor('/proj-B').getWorkspacePolicy()).toMatchObject({ preferredMode: 'worktree', strict: true });
    await multi.dispose();
  });

  it('focuses a folder with no live runtime as a cheap preview without spawning an agent (lazy, titles-only)', async () => {
    const { multi, created } = makeMulti();
    const a: ProjectState = { path: '/proj-A', name: 'A', trusted: true };
    const c: ProjectState = { path: '/proj-C', name: 'C', trusted: true };

    // Open A so a runtime exists and is focused.
    await multi.openProject(a);
    expect(created).toHaveBeenCalledTimes(1);

    // C has never been opened (no live runtime). Focusing it must NOT spawn an
    // agent — it shows a lightweight preview so the user can browse session
    // titles. The agent spawns lazily only when a session is opened.
    const focused = await multi.focusProject(c);
    expect(created).toHaveBeenCalledTimes(1);
    expect(focused.project?.path).toBe('/proj-C');
    expect(focused.status).toBe('disconnected');
    expect(multi.focusedProjectPath).toBe('/proj-C');
    await multi.dispose();
  });
});
