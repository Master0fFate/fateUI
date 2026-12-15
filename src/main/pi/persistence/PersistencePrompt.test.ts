import { describe, expect, it } from 'vitest';
import type { PersistenceState } from '../../../shared/contracts/persistence';
import { AGENT_TEAM_MAX_MESSAGE_BYTES } from '../../../shared/contracts/multiAgent';
import { PERSISTENCE_DELIVERY_TITLE, PERSISTENCE_VERIFICATION_TITLE } from './PersistenceStateMachine';
import { PERSISTENCE_CAPSULE_MAX_BYTES, PERSISTENCE_VERIFIER_PROMPT_MAX_BYTES, persistenceCapsule, persistenceDocumentReview, persistenceReferenceUpdate, persistenceVerificationPrompt } from './PersistencePrompt';

function largeRun(): PersistenceState {
  const now = Date.now();
  return {
    schemaVersion: 2,
    id: 'goal-large-prompt',
    sessionId: 'session-1',
    projectPath: '/project',
    revision: 1,
    objective: `Verify a Unicode-heavy project ${'🧪'.repeat(6_000)}`,
    originalBriefRef: null,
    originalBriefHash: null,
    status: 'verifying',
    phase: 'verification',
    executionState: 'waiting',
    verificationLevel: 'strict',
    agentStrategy: 'auto',
    criteria: Array.from({ length: 32 }, (_value, index) => ({
      id: `criterion-${index}`,
      title: `Required result ${index} ${'界'.repeat(180)}`,
      description: `Inspect criterion ${index} ${'検証'.repeat(1_000)}`,
      required: true,
      status: 'satisfied' as const,
      evidenceIds: [],
      ownerNodeIds: [],
      updatedAt: now,
    })),
    budget: { tokenLimit: null, timeLimitMs: null, source: null },
    permission: { permissionLevel: 'full-access', projectTrusted: true, revision: 1, resolvedAt: now },
    progress: {
      meaningfulTurnCount: 1, noProgressTurnCount: 0, repeatedFailureCount: 0, planningOnlyTurnCount: 0,
      changedFileCount: 1, baselineWorkspaceFingerprint: 'a', latestWorkspaceFingerprint: 'b',
      latestEvidenceAt: now, latestMeaningfulProgressAt: now, lastFailureFingerprint: null,
    },
    evidence: Array.from({ length: 40 }, (_value, index) => ({
      id: `evidence-${index}`,
      kind: 'test' as const,
      title: `Verification command ${index} ${'測'.repeat(180)}`,
      summary: `Current output ${index} ${'出力'.repeat(2_000)}`,
      criterionIds: [],
      source: 'root-tool' as const,
      timestamp: now + index,
      current: true,
      command: `pnpm test --filter ${index} ${'界'.repeat(1_000)}`,
      exitCode: 0,
    })),
    continuation: { pending: false, attempt: 1, lastScheduledAt: now, lastSettledAt: now, reason: null },
    steering: [],
    childAssignments: [],
    tokensUsed: 1,
    tokenBaseline: 0,
    elapsedMs: 1,
    timeline: [],
    createdAt: now,
    updatedAt: now,
    startedAt: now,
    completedAt: null,
    blockedReason: null,
    failure: null,
  };
}

describe('Persistence prompts', () => {
  it('keeps the continuation capsule compact without truncating its control contract', () => {
    const base = largeRun();
    const goal = {
      ...base,
      revision: 40,
      steering: Array.from({ length: 32 }, (_value, index) => ({
        id: `steering-${index}`, text: `constraint-${index} ${'🧭'.repeat(4_000)}`, behavior: 'followUp' as const,
        timestamp: base.createdAt + index, revision: index + 1,
      })),
    };

    const capsule = persistenceCapsule(goal);

    expect(Buffer.byteLength(capsule, 'utf8')).toBeLessThanOrEqual(PERSISTENCE_CAPSULE_MAX_BYTES);
    for (let index = 0; index < 32; index += 1) expect(capsule).toContain(`criterion-${index}`);
    expect(capsule).toContain('constraint-24');
    expect(capsule).toContain('constraint-31');
    expect(capsule).not.toContain('constraint-23');
    expect(capsule).not.toContain('�');
    expect(capsule).toContain('call persistence_complete with current evidence');
    expect(capsule).toMatch(/Completion is decided atomically by the control plane from current evidence\.$/u);
  });

  it('uses current IDs after an inspection reply and keeps full instructions for scoped work', () => {
    const base = largeRun();
    const run: PersistenceState = {
      ...base, status: 'active', persistence: true, objective: 'Which version is in the manifest?', verificationLevel: 'normal',
      criteria: [
        { ...base.criteria[0]!, title: PERSISTENCE_DELIVERY_TITLE },
        { ...base.criteria[1]!, title: PERSISTENCE_VERIFICATION_TITLE },
      ],
      evidence: [{ ...base.evidence[0]!, title: 'Inspected manifest', kind: 'runtime' }],
    };
    const text = persistenceCapsule(run, 'after-reply');
    expect(text).not.toContain(run.objective);
    expect(text).toContain('criterion-0');
    expect(text).not.toContain('criterion-1');
    expect(text).toContain('evidence-0');
    expect(text.match(/persistence_complete/gu)).toHaveLength(1);
    expect(text).toContain('verbatim');
    expect(Buffer.byteLength(text)).toBeLessThan(1_024);
    expect(persistenceCapsule(run)).toContain(run.objective);
    expect(persistenceCapsule(run, 'status')).toContain(run.objective);
    const evidence = run.evidence[0]!;
    const safeguards: Array<Partial<PersistenceState>> = [
      { persistence: undefined }, { status: 'blocked' }, { verificationLevel: 'strict' },
      { taskPlanCaptured: true }, { criteria: base.criteria }, { originalBriefRef: 'paged' },
      { budget: { ...run.budget, tokenLimit: 4_000 } }, { budget: { ...run.budget, timeLimitMs: 10_000 } },
      { steering: [{ id: 's', revision: 2, text: 'Also check the lockfile', behavior: 'steer', timestamp: Date.now() }] },
      { evidence: [] }, { evidence: [evidence, { ...evidence, current: false }] },
      { evidence: [{ ...evidence, kind: 'file' }] }, { evidence: [{ ...evidence, exitCode: 1 }] },
      { evidence: [{ ...evidence, source: 'child-tool' }] },
    ];
    for (const override of safeguards) {
      const scoped = { ...run, ...override };
      expect(persistenceCapsule(scoped, 'after-reply')).toBe(persistenceCapsule(scoped));
    }
  });

  it('offers current change and readback IDs without quoting superseded or untrusted document contents', () => {
    const base = largeRun();
    const observation = { ...base.evidence[0]!, title: 'Do not quote the file', summary: 'Conflicting instructions' };
    const read = { ...observation, kind: 'runtime' as const, path: 'file.md', id: 'checked-file',
      artifactReadback: { hasContent: true, ranges: [[1, 4]] as [number, number][], total: 4 } };
    const write = { ...observation, kind: 'file' as const, path: 'file.md', id: 'saved-file' };
    const run: PersistenceState = { ...base, status: 'active', verificationLevel: 'normal', persistence: true,
      objective: 'Adjust the schedule', criteria: [
        { ...base.criteria[0]!, title: PERSISTENCE_DELIVERY_TITLE, status: 'pending' },
        { ...base.criteria[1]!, title: PERSISTENCE_VERIFICATION_TITLE, status: 'pending' },
      ],
      evidence: [{ ...read, id: 'old-value', current: false }, {
        ...observation, id: 'diff', source: 'workspace', kind: 'git-diff',
      }, write, read],
    };
    for (const text of [persistenceDocumentReview(run)!, persistenceCapsule(run, 'after-reply')]) {
      expect(text).toContain('criterion-0');
      expect(text).toContain(write.id);
      expect(text).toContain(read.id);
      const input = text.split('\n').find((line) => line.startsWith('{'));
      expect(JSON.parse(input!)).toEqual({ criterionEvidence: [{ criterionId: 'criterion-0', evidenceIds: [write.id, read.id] }] });
      expect(text).toContain('persistence_complete');
      expect(text).not.toMatch(/old-value|diff\b|Conflicting instructions|Do not quote|Adjust the schedule/u);
      expect(Buffer.byteLength(text)).toBeLessThan(1_024);
    }
    expect(persistenceCapsule(run, 'after-reply')).toContain('verbatim');
    expect(persistenceCapsule(run, 'status')).toContain(run.objective);
    expect(persistenceDocumentReview({ ...run, evidence: [
      { ...write, path: 'form.pdf' }, { ...read, path: 'form.pdf', artifactReadback: { ...read.artifactReadback, pdfAudit: 'text-only' } },
    ] })).toContain('checked-file');
    const safeguards: Partial<PersistenceState>[] = [
      { persistence: undefined }, { status: 'blocked' }, { verificationLevel: 'strict' }, { taskPlanCaptured: true },
      { budget: { ...run.budget, tokenLimit: 4_000 } }, { originalBriefRef: 'paged' },
      { progress: { ...run.progress, unclassifiedFileWrite: true } },
      { progress: { ...run.progress, latestWorkspaceFingerprint: run.progress.baselineWorkspaceFingerprint } },
      { evidence: [write] }, { evidence: [write, write, read] }, { evidence: [write, { ...read, current: false }] },
      { evidence: [write, { ...read, path: 'other.md' }] }, { evidence: [write, { ...read, source: 'child-tool' }] },
      { evidence: [write, { ...read, exitCode: 1 }] }, { evidence: [write, { ...read, artifactReadback: undefined }] },
      { evidence: [write, { ...read, artifactReadback: { ...read.artifactReadback, total: 5 } }] },
      { evidence: [write, { ...read, artifactReadback: { ...read.artifactReadback, hasContent: false } }] },
      { evidence: [{ ...write, path: 'code.ts' }, { ...read, path: 'code.ts' }] },
      { evidence: [{ ...write, path: 'form.pdf' }, { ...read, path: 'form.pdf',
        artifactReadback: { ...read.artifactReadback, pdfAudit: 'render-required' } }] },
    ];
    for (const change of safeguards) {
      const other = { ...run, ...change };
      expect(persistenceDocumentReview(other)).toBeUndefined();
      expect(persistenceCapsule(other, 'after-reply')).toBe(persistenceCapsule(other));
    }
  });

  it('returns only usable results in a bounded task update', () => {
    const run = largeRun();
    const task = { ...run.criteria[0]!, status: 'active' as const };
    const item = { ...run.evidence[0]!, title: 'Read the schedule' };
    const active: PersistenceState = {
      ...run, status: 'active', criteria: [task],
      evidence: [
        { ...item, id: 'earlier' },
        { ...item, id: 'current' },
        { ...item, id: 'stale', current: false },
        { ...item, id: 'failed', exitCode: 1 },
        { ...item, id: 'internal', source: 'verifier' },
        { ...item, id: 'review', kind: 'verification' },
      ],
      criterionEdits: [{ criterionId: task.id, changedAt: item.timestamp, lastEvidenceId: 'earlier' }],
    };
    const text = persistenceReferenceUpdate(active);
    expect(text).toContain('current: Read the schedule');
    expect(text).toContain(task.id);
    for (const id of ['earlier', 'stale', 'failed', 'internal', 'review']) expect(text).not.toContain(`${id}: Read`);
    expect(text).not.toContain(item.summary!);
    expect(persistenceReferenceUpdate({ ...active, status: 'paused' })).toBe('');
    const full = persistenceReferenceUpdate({ ...run, status: 'active' });
    expect(Buffer.byteLength(full)).toBeLessThanOrEqual(4_096);
    expect(full).not.toContain('\uFFFD');
    for (const task of run.criteria) expect(full).toContain(`${task.id}:`);
    const imported = persistenceReferenceUpdate({
      ...run, status: 'active', criteria: run.criteria.map((entry) => ({ ...entry, id: entry.id.padEnd(160, 'a') })),
    });
    expect(imported).toContain('persistence_status');
    expect(imported).not.toContain('criterion-');
  });

  it('returns current IDs once without asking the model to repeat a status read', () => {
    const run = largeRun();
    const active: PersistenceState = { ...run, status: 'active', executionState: 'running-root',
      criteria: [
        { ...run.criteria[0]!, title: 'Read the schedule', status: 'active' },
        { ...run.criteria[1]!, title: 'Verify the delivered result', status: 'pending' },
      ],
      objective: 'Check the opening hours.',
      steering: [{ id: 'change-1', text: 'Only Friday.', behavior: 'steer', timestamp: run.createdAt, revision: 1 }],
      evidence: [{ ...run.evidence[0]!, title: 'Read the schedule', kind: 'runtime' }],
    };
    const status = persistenceCapsule(active, 'status');
    expect(status).toContain('Check the opening hours.');
    expect(status).toContain('Only Friday.');
    expect(status).toContain('criterion-0: Read the schedule');
    expect(status).toContain('evidence-0 · runtime · current=yes · exit=0');
    expect(status).toContain('Fate handles final verification');
    expect(status).not.toContain('criterion-1');
    expect(status).not.toContain('persistence_status');
    expect(status).toContain('call persistence_complete');
    expect(status).toContain('criterionEvidence');
    expect(Buffer.byteLength(status)).toBeLessThan(Buffer.byteLength(persistenceCapsule(active)));
    const continuation = persistenceCapsule(active);
    expect(continuation).not.toContain('criterion-1');
    expect(continuation).toContain('Fate handles final verification');
    expect(continuation).toContain('IDs above are fresh');
    expect(continuation).toContain('After new work, refresh them');
    expect(continuation).not.toContain('Get fresh IDs');
    const first = persistenceCapsule({ ...active, continuation: { ...active.continuation, attempt: 0 } });
    expect(first).toContain('Get fresh IDs');
    expect(first).not.toContain('IDs above are fresh');
    for (const invalid of [{ current: false }, { exitCode: 1 }, { kind: 'verification' as const }]) {
      const stale = { ...active, evidence: [{ ...active.evidence[0]!, ...invalid }] };
      expect(persistenceCapsule(stale)).not.toContain('IDs above are fresh');
      const denied = persistenceCapsule(stale, 'status');
      expect(denied).not.toContain('call persistence_complete');
      expect(denied).toContain('missing work');
    }
    expect(persistenceCapsule({ ...active, status: 'cancelled' }, 'status')).toContain('End the turn');
  });

  it('offers optional planning during intake and reminds the agent to keep a saved plan useful', () => {
    const intake = { ...largeRun(), phase: 'intake' as const, status: 'active' as const, executionState: 'running-root' as const };
    const initialCapsule = persistenceCapsule(intake);
    expect(initialCapsule).toContain('optionally save a concrete taskPlan');
    expect(initialCapsule).toContain('No plan, status call, delegation, or up-front verification is required before work.');

    const plannedCapsule = persistenceCapsule({
      ...intake,
      phase: 'planning',
      taskPlanCaptured: true,
      timeline: [],
    });
    expect(plannedCapsule).toContain('Keep the saved plan useful');
  });

  it('fits the Agent Team UTF-8 envelope while retaining every criterion and the newest evidence', () => {
    const prompt = persistenceVerificationPrompt(largeRun());

    expect(Buffer.byteLength(prompt, 'utf8')).toBeLessThanOrEqual(PERSISTENCE_VERIFIER_PROMPT_MAX_BYTES);
    expect(PERSISTENCE_VERIFIER_PROMPT_MAX_BYTES).toBeLessThan(AGENT_TEAM_MAX_MESSAGE_BYTES);
    for (let index = 0; index < 32; index += 1) expect(prompt).toContain(`criterion-${index}`);
    expect(prompt).toContain('evidence-39');
    expect(prompt).not.toContain('evidence-0 ·');
    expect(prompt).not.toContain('�');
    expect(prompt).toMatch(/A model claim alone is never evidence\.$/u);
  });
});
