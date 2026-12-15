import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OwnerLock, canonicalFuturePath } from '../../src/core/ownership/OwnerLock';
import { openFateDurableStore, type FateDurableStore } from '../../src/core/durable/FateDurableStore';
import type { PersistenceState } from '../../src/shared/contracts/persistence';

const cleanup: Array<() => Promise<void>> = [];
export async function disposeProfiles() {
  for (const operation of cleanup.splice(0).reverse()) await operation();
}

export async function openProfile() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fate-benchmark-'));
  cleanup.push(() => fs.rm(root, { recursive: true, force: true }));
  const dataRoot = path.join(root, 'data');
  await fs.mkdir(dataRoot, { mode: 0o700 });
  const profileOwner = await OwnerLock.acquire(path.join(root, 'locks'), 'profile', await canonicalFuturePath(dataRoot));
  cleanup.push(() => profileOwner.release());
  const stores: FateDurableStore[] = [];
  cleanup.push(async () => { for (const store of stores) await store.close(); });
  const open = async (options: Partial<Parameters<typeof openFateDurableStore>[0]> = {}) => {
    const store = await openFateDurableStore({ dataRoot, profileOwner, ...options });
    stores.push(store);
    return store;
  };
  return { root, dataRoot, profileOwner, open };
}

export function runSnapshot(revision = 1): PersistenceState {
  return {
    schemaVersion: 2, id: 'persistence', sessionId: 'session', projectPath: '/project', revision,
    objective: 'Ship the feature', originalBriefRef: null, originalBriefHash: null, status: 'active', phase: 'implementation', executionState: 'idle',
    verificationLevel: 'normal', agentStrategy: 'auto',
    criteria: [{ id: 'criterion', title: 'Ship', description: 'Ship', required: true, status: 'pending', evidenceIds: [], ownerNodeIds: [], updatedAt: 10 }],
    budget: { tokenLimit: null, timeLimitMs: null, source: null }, permission: { permissionLevel: 'edit', projectTrusted: true, revision: 1, resolvedAt: 10 },
    progress: { meaningfulTurnCount: 0, noProgressTurnCount: 0, repeatedFailureCount: 0, planningOnlyTurnCount: 0, changedFileCount: 0, baselineWorkspaceFingerprint: 'a', latestWorkspaceFingerprint: 'a', latestEvidenceAt: null, latestMeaningfulProgressAt: null, lastFailureFingerprint: null },
    evidence: [], continuation: { pending: true, attempt: 1, lastScheduledAt: 10, lastSettledAt: null, reason: 'interrupted' }, steering: [], childAssignments: [],
    tokensUsed: 0, tokenBaseline: 0, elapsedMs: 0, timeline: [], createdAt: 10, updatedAt: 10, startedAt: 10, completedAt: null, blockedReason: null, failure: null,
  };
}
