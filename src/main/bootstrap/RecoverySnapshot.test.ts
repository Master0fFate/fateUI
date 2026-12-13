import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RecoverySnapshotService,
  recoveryFilePath,
  snapshotFromRuntime,
  type RecoverySnapshot,
  type RecoverySnapshotStore,
} from './RecoverySnapshot';

function snapshot(overrides: Partial<RecoverySnapshot> = {}): RecoverySnapshot {
  return {
    version: 1,
    dirty: true,
    projectPath: '/proj',
    sessionId: 'sess-1',
    permissionLevel: 'edit',
    streaming: true,
    activeSessionRunning: true,
    queueSteering: 1,
    queueFollowUp: 2,
    eventCursor: 9,
    lastToolName: 'edit',
    writtenAt: 100,
    ...overrides,
  };
}

function memoryStore(initial?: string): RecoverySnapshotStore & { files: Map<string, string> } {
  const files = new Map<string, string>();
  if (initial) files.set('/recovery.json', initial);
  return {
    files,
    async read(filePath) {
      const value = files.get(filePath);
      if (value === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return value;
    },
    async write(filePath, contents) {
      files.set(filePath, contents);
    },
    async remove(filePath) {
      files.delete(filePath);
    },
  };
}

describe('RecoverySnapshot', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('captures the live session and running tool from runtime state', () => {
    const captured = snapshotFromRuntime({
      project: { path: '/proj', name: 'proj', trusted: true },
      sessionId: 'sess-1',
      permissionLevel: 'edit',
      streaming: true,
      activeSessionRunning: true,
      queue: { steering: 1, followUp: 0 },
      eventCursor: 4,
      tools: [
        { id: 't1', name: 'read', input: '', output: '', outputTruncated: false, status: 'succeeded', startedAt: 1, updatedAt: 2 },
        { id: 't2', name: 'edit', input: '', output: '', outputTruncated: false, status: 'running', startedAt: 3, updatedAt: 4 },
      ],
    }, 50);
    expect(captured).toMatchObject({
      dirty: true,
      projectPath: '/proj',
      sessionId: 'sess-1',
      lastToolName: 'edit',
      eventCursor: 4,
      writtenAt: 50,
    });
  });

  it('loads a dirty snapshot and ignores clean, corrupt, or incomplete files', async () => {
    const ok = memoryStore(`${JSON.stringify(snapshot())}\n`);
    expect((await new RecoverySnapshotService('/recovery.json', ok).load())?.sessionId).toBe('sess-1');

    const clean = memoryStore(`${JSON.stringify(snapshot({ dirty: false }))}\n`);
    expect(await new RecoverySnapshotService('/recovery.json', clean).load()).toBeNull();

    const incomplete = memoryStore(`${JSON.stringify(snapshot({ sessionId: null }))}\n`);
    expect(await new RecoverySnapshotService('/recovery.json', incomplete).load()).toBeNull();

    const corrupt = memoryStore('{not-json');
    expect(await new RecoverySnapshotService('/recovery.json', corrupt).load()).toBeNull();
  });

  it('writes a dirty snapshot and clears it on a clean shutdown', async () => {
    vi.useFakeTimers();
    const store = memoryStore();
    const service = new RecoverySnapshotService('/recovery.json', store, () => 10);
    service.remember(() => ({
      project: { path: '/proj', name: 'proj', trusted: true },
      sessionId: 'sess-1',
      streaming: false,
      tools: [],
    }));
    await vi.runAllTimersAsync();
    expect(store.files.get('/recovery.json')).toContain('"sessionId":"sess-1"');
    await service.markClean();
    expect(store.files.has('/recovery.json')).toBe(false);
  });

  it('keeps progress in memory without writing the same recovery state every second', async () => {
    vi.useFakeTimers();
    const store = memoryStore();
    const write = vi.spyOn(store, 'write');
    const service = new RecoverySnapshotService('/recovery.json', store);
    const runtime = {
      project: { path: '/proj', name: 'proj', trusted: true },
      sessionId: 'sess-1',
      permissionLevel: 'edit' as const,
      streaming: true,
      queue: { steering: 0, followUp: 0 },
      eventCursor: 0,
      tools: [{ id: 't1', name: 'bash', input: '', output: '', outputTruncated: false, status: 'running' as const, startedAt: 1, updatedAt: 1 }],
    };
    const sample = async (change: Partial<Parameters<typeof snapshotFromRuntime>[0]> = {}) => {
      service.remember(() => ({ ...runtime, ...change }));
      await vi.advanceTimersByTimeAsync(1_000);
    };
    await sample();
    for (let i = 1; i <= 120; i++) {
      runtime.eventCursor = i;
      runtime.tools[0]!.output += 'tick000\n';
      await sample();
    }
    expect(write).toHaveBeenCalledTimes(1);
    expect(service.peek()?.eventCursor).toBe(120);
    const restored = await new RecoverySnapshotService('/recovery.json', store).load();
    expect(restored).toMatchObject({ sessionId: 'sess-1', lastToolName: 'bash', streaming: true, eventCursor: 0 });
    expect(store.files.get('/recovery.json')).not.toContain('tick000');

    runtime.queue.followUp = 1;
    await sample();
    expect(JSON.parse(store.files.get('/recovery.json')!)).toMatchObject({ eventCursor: 120, queueFollowUp: 1 });
    await sample({ permissionLevel: 'read-only' });
    await sample({ permissionLevel: 'read-only', tools: [] });
    await sample({ permissionLevel: 'read-only', tools: [], streaming: false });
    await sample({ sessionId: 'sess-2' });
    expect(write).toHaveBeenCalledTimes(6);
    await service.markClean();
    await sample({ sessionId: 'sess-2' });
    expect(write).toHaveBeenCalledTimes(7);
    expect((await new RecoverySnapshotService('/recovery.json', store).load())?.sessionId).toBe('sess-2');
  });

  it('retries an unchanged snapshot on the next event after a failed write', async () => {
    vi.useFakeTimers();
    const store = memoryStore();
    const write = vi.spyOn(store, 'write').mockRejectedValueOnce(new Error('disk full'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const service = new RecoverySnapshotService('/recovery.json', store);
    const read = () => ({ project: { path: '/proj', name: 'proj', trusted: true }, sessionId: 'sess-1', streaming: true, tools: [] });
    service.remember(read);
    await vi.runAllTimersAsync();
    expect(warn).toHaveBeenCalledOnce();
    expect(store.files.size).toBe(0);
    service.remember(read);
    await vi.runAllTimersAsync();
    expect(write).toHaveBeenCalledTimes(2);
    expect(store.files.get('/recovery.json')).toContain('"sessionId":"sess-1"');
  });

  it('keeps a loaded dirty snapshot until a clean shutdown', async () => {
    const store = memoryStore(`${JSON.stringify(snapshot())}\n`);
    const service = new RecoverySnapshotService('/recovery.json', store);
    await service.load();
    expect(service.peek()?.sessionId).toBe('sess-1');
    expect(store.files.has('/recovery.json')).toBe(true);
    await service.markClean();
    expect(service.peek()).toBeNull();
    expect(store.files.has('/recovery.json')).toBe(false);
  });

  it('scopes the snapshot file to the instance slot', () => {
    expect(recoveryFilePath('/data', 2)).toMatch(/recovery-slot-2\.json$/);
  });

});
