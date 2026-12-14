import { describe, expect, it } from 'vitest';
import { PERSISTENCE_MAX_EVIDENCE, persistenceStateSchema, type PersistenceEvidence, type PersistenceState } from '../../../shared/contracts/persistence';
import { canTransitionPersistence, isPersistenceCriterionEvidence, normalizePersistenceBrief, reconcilePersistenceReferences, transitionPersistence } from './PersistenceStateMachine';

function baseRun(): PersistenceState {
  const now = 1_700_000_000_000;
  return {
    schemaVersion: 2,
    id: 'goal-1',
    sessionId: 'session-1',
    projectPath: '/project',
    revision: 1,
    objective: 'Ship the feature',
    originalBriefRef: null,
    originalBriefHash: null,
    status: 'verifying',
    phase: 'verification',
    executionState: 'idle',
    verificationLevel: 'normal',
    agentStrategy: 'auto',
    criteria: [
      { id: 'c1', title: 'Implement A', description: 'do A', required: true, status: 'satisfied', evidenceIds: ['e1'], ownerNodeIds: [], updatedAt: now },
    ],
    budget: { tokenLimit: null, timeLimitMs: null, source: null },
    permission: { permissionLevel: 'edit', projectTrusted: true, revision: 1, resolvedAt: now },
    progress: { meaningfulTurnCount: 1, noProgressTurnCount: 0, repeatedFailureCount: 0, planningOnlyTurnCount: 0, changedFileCount: 1, baselineWorkspaceFingerprint: 'base', latestWorkspaceFingerprint: 'base', latestEvidenceAt: now, latestMeaningfulProgressAt: now, lastFailureFingerprint: null },
    evidence: [],
    continuation: { pending: false, attempt: 0, lastScheduledAt: null, lastSettledAt: now, reason: null },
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
  };
}

describe('Persistence Gate A (strict non-verifier evidence)', () => {
  it('classifies only current non-verifier evidence as criterion-supporting', () => {
    expect(isPersistenceCriterionEvidence({ id: 'x', current: true, source: 'verifier' } as never)).toBe(false);
    expect(isPersistenceCriterionEvidence({ id: 'x', current: true, source: 'root-tool' } as never)).toBe(true);
    expect(isPersistenceCriterionEvidence({ id: 'x', current: false, source: 'root-tool' } as never)).toBe(false);
  });

  it.each([
    { kind: 'verification' as const, source: 'runtime' as const },
    { kind: 'test' as const, source: 'root-tool' as const, exitCode: 1 },
    { kind: 'runtime' as const, source: 'verifier' as const },
  ])('rejects a failed check or self-verification even at the final transition ($kind)', (record) => {
    const now = 1_700_000_000_001;
    const run: PersistenceState = {
      ...baseRun(),
      evidence: [{ id: 'e1', title: 'Review', summary: 'Checked', criterionIds: ['c1'], timestamp: now, current: true, ...record }],
    };
    expect(() => transitionPersistence(run, 'completed', now)).toThrow(/non-verifier evidence/);
  });

  it('refuses to complete when a required criterion has only verifier evidence', () => {
    const now = 1_700_000_000_001;
    const goal: PersistenceState = {
      ...baseRun(),
      evidence: [{ id: 'e1', kind: 'verification', title: 'verifier', summary: 'ok', criterionIds: ['c1'], source: 'verifier', timestamp: now, current: true }],
    };
    expect(() => transitionPersistence(goal, 'completed', now)).toThrow(/non-verifier evidence/);
  });

  it('completes when a required criterion has current non-verifier evidence', () => {
    const now = 1_700_000_000_002;
    const goal: PersistenceState = {
      ...baseRun(),
      evidence: [{ id: 'e1', kind: 'test', title: 'tests', summary: 'passed', criterionIds: ['c1'], source: 'root-tool', timestamp: now, current: true, command: 'pnpm test', exitCode: 0 }],
    };
    const completed = transitionPersistence(goal, 'completed', now);
    expect(completed.status).toBe('completed');
  });

  it('repairs evidence links pruned at the retention boundary before completing', () => {
    const now = 1_700_000_000_003;
    const evidence = Array.from({ length: PERSISTENCE_MAX_EVIDENCE - 2 }, (_value, index): PersistenceEvidence => ({
      id: `filler-${index}`, kind: 'runtime', title: `Filler ${index}`, summary: 'Bounded runtime evidence.',
      criterionIds: [], source: 'root-tool', timestamp: now + index, current: true,
    }));
    evidence.unshift({
      id: 'e-old', kind: 'file', title: 'Old linked evidence', summary: 'This record will be evicted.',
      criterionIds: ['c1'], source: 'root-tool', timestamp: now - 1, current: true, path: 'src/old.ts',
    });
    evidence.push(
      { id: 'e1', kind: 'test', title: 'Current tests', summary: 'passed', criterionIds: ['c1'], source: 'root-tool', timestamp: now + PERSISTENCE_MAX_EVIDENCE, current: true, command: 'pnpm test', exitCode: 0 },
      { id: 'e-verifier', kind: 'verification', title: 'Independent pass', summary: 'passed', criterionIds: ['c1'], source: 'verifier', timestamp: now + PERSISTENCE_MAX_EVIDENCE + 1, current: true },
    );
    const goal: PersistenceState = {
      ...baseRun(),
      criteria: baseRun().criteria.map((criterion) => ({ ...criterion, evidenceIds: ['e-old', 'e1', 'e-verifier'] })),
      evidence,
    };

    const prunedWithoutReconciliation = persistenceStateSchema.safeParse({ ...goal, evidence: goal.evidence.slice(-PERSISTENCE_MAX_EVIDENCE) });
    expect(prunedWithoutReconciliation.success).toBe(false);
    if (!prunedWithoutReconciliation.success) {
      expect(prunedWithoutReconciliation.error.issues.map((issue) => issue.message)).toEqual(['Criteria must reference retained run evidence.']);
    }

    const reconciled = reconcilePersistenceReferences(goal);
    expect(reconciled.evidence).toHaveLength(PERSISTENCE_MAX_EVIDENCE);
    expect(reconciled.evidence.some((item) => item.id === 'e-old')).toBe(false);
    expect(reconciled.criteria[0]?.evidenceIds).toEqual(['e1', 'e-verifier']);
    expect(reconciled.evidence.find((item) => item.id === 'e1')?.criterionIds).toContain('c1');
    expect(transitionPersistence(goal, 'completed', now).status).toBe('completed');
  });

  it('refuses to complete while a required criterion is still unverified', () => {
    const now = 1_700_000_000_003;
    const goal: PersistenceState = {
      ...baseRun(),
      criteria: baseRun().criteria.map((criterion) => ({ ...criterion, status: 'active' as const })),
      evidence: [{ id: 'e1', kind: 'test', title: 'tests', summary: 'passed', criterionIds: ['c1'], source: 'root-tool', timestamp: now, current: true, command: 'pnpm test', exitCode: 0 }],
    };
    expect(() => transitionPersistence(goal, 'completed', now)).toThrow(/non-verifier evidence/);
  });
});

describe('Persistence state machine', () => {
  it('allows recovery paths but rejects terminal resurrection', () => {
    expect(canTransitionPersistence('active', 'verifying')).toBe(true);
    expect(canTransitionPersistence('active', 'completed')).toBe(false);
    expect(canTransitionPersistence('verifying', 'active')).toBe(true);
    expect(canTransitionPersistence('verifying', 'paused')).toBe(true);
    expect(canTransitionPersistence('blocked', 'active')).toBe(true);
    expect(canTransitionPersistence('completed', 'active')).toBe(false);
    expect(canTransitionPersistence('cancelled', 'paused')).toBe(false);
  });

  it('keeps an unstructured objective as the provisional delivery criterion', () => {
    const objective = 'Build a polished settings workflow with validation, persistence, tests, and clear recovery states.';
    const result = normalizePersistenceBrief(objective);
    expect(result.criteria.map((criterion) => criterion.title)).toEqual(['Deliver the requested outcome', 'Verify the delivered result']);
    expect(result.criteria[0]?.description).toBe(objective);
  });

  it('derives bounded criteria from long briefs without discarding the source', () => {
    const result = normalizePersistenceBrief(`# Release\n\n${'Long source material. '.repeat(900)}\n\n- Implement the control plane\n- Run the full test suite`);
    expect(result.objective.length).toBeLessThanOrEqual(12_000);
    expect(result.preserveBrief).toBe(true);
    expect(result.criteria.map((criterion) => criterion.title)).toEqual(expect.arrayContaining([
      'Implement the control plane', 'Run the full test suite', 'Verify the delivered result',
    ]));
  });
});
