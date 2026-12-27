import { test } from '@playwright/test';
import assert from 'node:assert/strict';
import { CoreIpcAdapter } from '../../src/main/ipc/CoreIpcAdapter';
import type { PiRuntimeService } from '../../src/main/pi/PiRuntimeService';
import type { WorkspaceHandle } from '../../src/core/workspaces/WorkspaceHandle';

function windowScope() {
  const root = '/orchard';
  const sessionId = 'session-A';
  const state = {
    project: { trusted: true, path: root } as { trusted: boolean; path: string } | null,
    member: true, local: true, trustedSender: true, current: true, replaced: false,
    generation: 7, snapshots: 0, projectReads: 0, registryReads: 0,
  };
  const runtime = {
    currentProject() { state.projectReads++; return state.project; },
    getState() { state.snapshots++; return { sessionId, project: state.project }; },
  } as unknown as PiRuntimeService;
  const handle = {
    id: 'ws', root, generation: 7, runtime,
    admission: { snapshot: () => ({ selectedSessionId: sessionId, selectionRevision: 3 }) },
  } as WorkspaceHandle;
  const adapter = new CoreIpcAdapter({
    asRouter: () => runtime,
    peekWorkspace: () => state.replaced ? null : runtime,
    workspaceSelectionRevision: () => 3,
    workspaceOrigin: () => ({ workspaceId: handle.id, workspaceGeneration: state.generation }),
  }, {
    registerHostPath: async () => handle,
    resolve(_identity, id, generation) {
      state.registryReads++;
      assert.equal(id, handle.id);
      assert.equal(generation, handle.generation);
      if (!state.member) throw Error('Revoked membership');
      return handle;
    },
  }, () => state.trustedSender, undefined, undefined, () => state.local);
  return { client: adapter.forInvocation(() => state.current), state };
}

test('stream validation observes fresh project and membership on every event without rebuilding history', async () => {
  const { client, state } = windowScope();
  await client.scoped(({ live, authorize }) => {
    const { projectReads, registryReads, snapshots } = state;
    for (let i = 0; i < 6000; ++i) assert.equal(live(), true);
    assert.equal(state.projectReads - projectReads, 6000);
    assert.equal(state.registryReads - registryReads, 6000);
    assert.equal(state.snapshots, snapshots);
    assert.equal(authorize().permission, true);
    assert.equal(state.registryReads - registryReads, 6001);
  });
  assert.equal(state.snapshots, 1);
});

test('stream validation rejects stale focus, trust, sender, generation, membership or window immediately', async () => {
  for (const change of [
    { project: null }, { project: { trusted: true, path: '/other' } },
    { project: { trusted: false, path: '/orchard' } }, { current: false }, { trustedSender: false },
    { local: false }, { replaced: true }, { member: false }, { generation: 8 },
  ]) {
    const { client, state } = windowScope();
    await assert.rejects(client.scoped(({ live, authorize }) => {
      assert.equal(live(), true);
      Object.assign(state, change);
      assert.equal(live(), false);
      const authority = authorize();
      assert.equal(authority.permission, false);
      assert.equal(authority.currentGeneration, -1);
      assert.equal(authority.controlGeneration, null);
    }), /project or session changed/);
  }
});
