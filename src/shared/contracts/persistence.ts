import { z } from 'zod';

export const PERSISTENCE_OBJECTIVE_LIMIT = 12_000;
export const PERSISTENCE_BRIEF_LIMIT = 200_000;
export const PERSISTENCE_MAX_CRITERIA = 32;
export const PERSISTENCE_MAX_EVIDENCE = 256;
export const PERSISTENCE_MAX_ASSIGNMENTS = 64;
export const PERSISTENCE_MAX_STEERING = 32;
export const PERSISTENCE_STEERING_TEXT_LIMIT = 12_000;
export const PERSISTENCE_MAX_TIMELINE_EVENTS = 256;

const boundedIdSchema = z.string().min(1).max(160).refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), 'Identifiers cannot contain control characters.');
const boundedTextSchema = z.string().trim().min(1).max(4_000);
const permissionSchema = z.enum(['read-only', 'edit', 'full-access']);
const thinkingSchema = z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const modelSchema = z.object({
  provider: z.string().min(1).max(200),
  id: z.string().min(1).max(500),
  name: z.string().min(1).max(500),
}).strict();

export const persistenceStatusSchema = z.enum([
  'normalising',
  'active',
  'paused',
  'blocked',
  'verifying',
  'completed',
  'cancelled',
  'budget-limited',
  'usage-limited',
  'failed',
]);
export const persistencePhaseSchema = z.enum(['intake', 'planning', 'research', 'implementation', 'validation', 'verification', 'handoff']);
export const persistenceExecutionStateSchema = z.enum(['idle', 'running-root', 'running-children', 'waiting']);
export const persistenceVerificationLevelSchema = z.enum(['normal', 'strict']);
export const persistenceAgentStrategySchema = z.enum(['auto', 'off', 'read-only']);

export const persistenceCriterionSchema = z.object({
  id: boundedIdSchema,
  title: z.string().trim().min(1).max(240),
  description: z.string().trim().max(2_000),
  required: z.boolean(),
  status: z.enum(['pending', 'active', 'satisfied', 'failed', 'waived']),
  evidenceIds: z.array(boundedIdSchema).max(64),
  ownerNodeIds: z.array(boundedIdSchema).max(64),
  updatedAt: z.number().int().nonnegative().safe(),
}).strict();

export const persistenceBudgetSchema = z.object({
  tokenLimit: z.number().int().positive().safe().nullable(),
  timeLimitMs: z.number().int().positive().safe().max(365 * 24 * 60 * 60 * 1_000).nullable(),
  source: z.enum(['user-explicit', 'system-hard-limit']).nullable(),
}).strict().superRefine((budget, context) => {
  const hasLimit = budget.tokenLimit !== null || budget.timeLimitMs !== null;
  if (hasLimit !== (budget.source !== null)) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Budget source must match an explicit limit.' });
});

export const persistencePermissionSnapshotSchema = z.object({
  permissionLevel: permissionSchema,
  projectTrusted: z.boolean(),
  revision: z.number().int().nonnegative().safe(),
  resolvedAt: z.number().int().nonnegative().safe(),
}).strict();

export const PERSISTENCE_MAX_SNAPSHOT_BYTES = 6 * 1024 * 1024;
export const PERSISTENCE_MAX_WORKSPACE_PATHS = 20_000;
export const PERSISTENCE_MAX_READBACK_RANGES = 128;

export const persistenceArtifactBaselineSchema = z.object({
  scope: z.string().max(128),
  facts: z.array(z.string().regex(/^[\w-]{86}$/u)).max(PERSISTENCE_MAX_WORKSPACE_PATHS),
  pdfFacts: z.array(z.string().regex(/^[\w-]{86}$/u)).max(PERSISTENCE_MAX_WORKSPACE_PATHS).optional(),
}).strict();

export const persistenceProgressSchema = z.object({
  meaningfulTurnCount: z.number().int().nonnegative().safe(),
  noProgressTurnCount: z.number().int().nonnegative().safe(),
  emptyTurnCount: z.number().int().nonnegative().safe().optional(),
  repeatedFailureCount: z.number().int().nonnegative().safe(),
  planningOnlyTurnCount: z.number().int().nonnegative().safe(),
  changedFileCount: z.number().int().nonnegative().safe(),
  baselineWorkspaceFingerprint: z.string().max(128),
  artifactBaseline: persistenceArtifactBaselineSchema.optional(),
  unclassifiedFileWrite: z.literal(true).optional(),
  latestWorkspaceFingerprint: z.string().max(128),
  latestEvidenceAt: z.number().int().nonnegative().safe().nullable(),
  latestMeaningfulProgressAt: z.number().int().nonnegative().safe().nullable(),
  lastFailureFingerprint: z.string().max(128).nullable(),
}).strict();

export const persistenceEvidenceKindSchema = z.enum([
  'file',
  'git-diff',
  'command',
  'test',
  'build',
  'lint',
  'screenshot',
  'runtime',
  'subagent',
  'user-approval',
  'verification',
]);
export const persistenceArtifactReadbackSchema = z.object({
  total: z.number().int().positive().safe(),
  ranges: z.array(z.tuple([z.number().int().positive().safe(), z.number().int().positive().safe()])).max(PERSISTENCE_MAX_READBACK_RANGES),
  hasContent: z.boolean(),
  pdfAudit: z.enum(['text-only', 'render-required']).optional(),
}).strict();

export const persistenceEvidenceSchema = z.object({
  id: boundedIdSchema,
  kind: persistenceEvidenceKindSchema,
  title: z.string().trim().min(1).max(300),
  summary: z.string().trim().max(8_000),
  criterionIds: z.array(boundedIdSchema).max(PERSISTENCE_MAX_CRITERIA),
  source: z.enum(['runtime', 'root-tool', 'child-tool', 'verifier', 'user', 'workspace']),
  timestamp: z.number().int().nonnegative().safe(),
  current: z.boolean(),
  // Private ledger metadata. Older checkpoints have only the current flag.
  invalidation: z.object({
    at: z.number().int().nonnegative().safe(),
    source: z.enum(['workspace', 'root-write', 'child-write', 'possible-write', 'superseded', 'resolved', 'unstable', 'unbound', 'unavailable']),
  }).strict().optional(),
  path: z.string().max(4_096).optional(),
  artifactReadback: persistenceArtifactReadbackSchema.optional(),
  command: z.string().max(8_000).optional(),
  exitCode: z.number().int().min(-2_147_483_648).max(2_147_483_647).optional(),
  fingerprint: z.string().max(128).optional(),
  output: z.string().max(8_000).optional(),
}).strict();

export const persistenceContinuationSchema = z.object({
  pending: z.boolean(),
  attempt: z.number().int().nonnegative().safe(),
  lastScheduledAt: z.number().int().nonnegative().safe().nullable(),
  lastSettledAt: z.number().int().nonnegative().safe().nullable(),
  reason: z.string().max(1_000).nullable(),
}).strict();

export const persistenceSteeringSchema = z.object({
  id: boundedIdSchema,
  text: z.string().trim().min(1).max(PERSISTENCE_STEERING_TEXT_LIMIT),
  behavior: z.enum(['prompt', 'steer', 'followUp']),
  timestamp: z.number().int().nonnegative().safe(),
  revision: z.number().int().positive().safe(),
}).strict();

export const persistenceChildAssignmentSchema = z.object({
  id: boundedIdSchema,
  goalId: boundedIdSchema,
  nodeId: boundedIdSchema,
  teamId: boundedIdSchema.optional(),
  label: z.string().trim().min(1).max(160),
  lane: z.enum(['research', 'implementation', 'tests', 'review', 'verification', 'documentation', 'general']),
  objective: z.string().trim().min(1).max(4_000),
  criterionIds: z.array(boundedIdSchema).max(PERSISTENCE_MAX_CRITERIA),
  status: z.enum(['pending', 'running', 'blocked', 'completed', 'failed', 'cancelled']),
  requestedModel: modelSchema.nullable(),
  effectiveModel: modelSchema.nullable(),
  requestedThinking: thinkingSchema.nullable(),
  effectiveThinking: thinkingSchema.nullable(),
  permissionLevel: permissionSchema,
  evidenceIds: z.array(boundedIdSchema).max(64),
  startedAt: z.number().int().nonnegative().safe().nullable(),
  endedAt: z.number().int().nonnegative().safe().nullable(),
}).strict();

export const persistenceTimelineEventSchema = z.object({
  id: boundedIdSchema,
  type: z.enum([
    'goal.created', 'goal.updated', 'goal.paused', 'goal.resumed', 'goal.blocked', 'goal.cancelled', 'goal.completed',
    'goal.recovered', 'goal.cleared', 'phase.changed', 'continuation.scheduled', 'continuation.settled', 'checkpoint.created',
    'steering.recorded', 'steering.updated', 'steering.removed', 'verification.started', 'verification.passed', 'verification.failed', 'evidence.added', 'assignment.updated', 'budget.reached',
  ]),
  summary: z.string().trim().min(1).max(1_000),
  timestamp: z.number().int().nonnegative().safe(),
  revision: z.number().int().nonnegative().safe(),
}).strict();

export const persistenceStateSchema = z.object({
  schemaVersion: z.literal(2),
  /** Opt-in from the effort slider. Old runs keep their original reasoning choice. */
  persistence: z.literal(true).optional(),
  id: boundedIdSchema,
  sessionId: z.string().min(1).max(500),
  projectPath: z.string().min(1).max(32_768),
  revision: z.number().int().positive().safe(),
  objective: z.string().trim().min(1).max(PERSISTENCE_OBJECTIVE_LIMIT),
  originalBriefRef: z.string().max(4_096).nullable(),
  originalBriefHash: z.string().regex(/^[0-9a-f]{64}$/u).nullable(),
  status: persistenceStatusSchema,
  phase: persistencePhaseSchema,
  executionState: persistenceExecutionStateSchema,
  verificationLevel: persistenceVerificationLevelSchema,
  agentStrategy: persistenceAgentStrategySchema,
  criteria: z.array(persistenceCriterionSchema).min(1).max(PERSISTENCE_MAX_CRITERIA),
  // Saved with the run only. Host views still use the public criterion shape.
  criterionEdits: z.array(z.object({
    criterionId: boundedIdSchema,
    changedAt: z.number().int().nonnegative().safe(),
    lastEvidenceId: boundedIdSchema.nullable(),
  }).strict()).max(PERSISTENCE_MAX_CRITERIA).optional(),
  taskPlanCaptured: z.boolean().optional(),
  budget: persistenceBudgetSchema,
  permission: persistencePermissionSnapshotSchema,
  progress: persistenceProgressSchema,
  evidence: z.array(persistenceEvidenceSchema).max(PERSISTENCE_MAX_EVIDENCE),
  continuation: persistenceContinuationSchema,
  steering: z.array(persistenceSteeringSchema).max(PERSISTENCE_MAX_STEERING),
  childAssignments: z.array(persistenceChildAssignmentSchema).max(PERSISTENCE_MAX_ASSIGNMENTS),
  tokensUsed: z.number().int().nonnegative().safe(),
  tokenBaseline: z.number().int().nonnegative().safe(),
  elapsedMs: z.number().int().nonnegative().safe(),
  timeline: z.array(persistenceTimelineEventSchema).max(PERSISTENCE_MAX_TIMELINE_EVENTS),
  createdAt: z.number().int().nonnegative().safe(),
  updatedAt: z.number().int().nonnegative().safe(),
  startedAt: z.number().int().nonnegative().safe().nullable(),
  completedAt: z.number().int().nonnegative().safe().nullable(),
  blockedReason: z.string().max(4_000).nullable(),
  failure: z.object({ code: z.string().min(1).max(100), message: z.string().min(1).max(4_000), retryable: z.boolean() }).strict().nullable(),
}).strict().superRefine((run, context) => {
  const criterionIds = new Set(run.criteria.map((criterion) => criterion.id));
  const evidenceIds = new Set(run.evidence.map((evidence) => evidence.id));
  const assignmentIds = new Set(run.childAssignments.map((assignment) => assignment.id));
  const assignmentNodeIds = new Set(run.childAssignments.map((assignment) => assignment.nodeId));
  const steeringIds = new Set(run.steering.map((item) => item.id));
  const evidenceById = new Map(run.evidence.map((evidence) => [evidence.id, evidence]));
  if ((run.originalBriefRef === null) !== (run.originalBriefHash === null)) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Original brief references and hashes must be stored together.' });
  if (criterionIds.size !== run.criteria.length) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Run criterion IDs must be unique.' });
  if (evidenceIds.size !== run.evidence.length) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Run evidence IDs must be unique.' });
  if (assignmentIds.size !== run.childAssignments.length || assignmentNodeIds.size !== run.childAssignments.length) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Run child assignments must be unique by assignment and node.' });
  if (run.childAssignments.some((assignment) => assignment.goalId !== run.id)) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Child assignments must belong to the current run.' });
  if (steeringIds.size !== run.steering.length) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Run steering IDs must be unique.' });
  if (run.steering.some((item) => item.revision > run.revision)) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Run steering cannot reference a future revision.' });
  if (run.criteria.some((criterion) => criterion.evidenceIds.some((id) => !evidenceIds.has(id)))) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Criteria must reference retained run evidence.' });
  if (run.criteria.some((criterion) => criterion.evidenceIds.some((id) => {
    const evidence = evidenceById.get(id);
    return evidence !== undefined && !evidence.criterionIds.includes(criterion.id);
  }))) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Criterion evidence links must be acknowledged by the evidence record.' });
  if (run.evidence.some((evidence) => evidence.criterionIds.some((id) => !criterionIds.has(id)))) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Evidence must reference retained criteria.' });
  if (run.status === 'completed') {
    const currentEvidenceIds = new Set(run.evidence.filter((evidence) => evidence.current && evidence.source !== 'verifier').map((evidence) => evidence.id));
    if (run.criteria.some((criterion) => criterion.required && criterion.status !== 'waived' && (
      criterion.status !== 'satisfied' || !criterion.evidenceIds.some((id) => currentEvidenceIds.has(id))
    ))) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Completed runs require current non-verifier evidence for every required criterion.' });
  }
});

export const persistenceCreateInputSchema = z.object({
  objective: z.string().trim().min(1).max(PERSISTENCE_BRIEF_LIMIT),
  verificationLevel: persistenceVerificationLevelSchema.default('normal'),
  agentStrategy: persistenceAgentStrategySchema.default('auto'),
  tokenLimit: z.number().int().positive().safe().nullable().default(null),
  timeLimitMs: z.number().int().positive().safe().max(365 * 24 * 60 * 60 * 1_000).nullable().default(null),
}).strict();

/** Defaults for a new slider objective, copied once into its own revision. */
export const persistenceDefaultsSchema = persistenceCreateInputSchema.pick({ agentStrategy: true, verificationLevel: true });
export type PersistenceDefaults = z.infer<typeof persistenceDefaultsSchema>;
export const defaultPersistence: PersistenceDefaults = { agentStrategy: 'auto', verificationLevel: 'normal' };

// Require a run identity at the UI boundary. A late Stop or Resume must
// never affect a newer run in the same chat.
const runTarget = { runId: boundedIdSchema };
export const persistenceControlInputSchema = z.discriminatedUnion('action', [
  z.object({ ...runTarget, action: z.literal('pause'), reason: z.string().trim().min(1).max(500).optional() }).strict(),
  z.object({ ...runTarget, action: z.literal('resume') }).strict(),
  z.object({ ...runTarget, action: z.literal('cancel'), reason: z.string().trim().min(1).max(500).optional() }).strict(),
]);

const runScope = z.object({ projectPath: z.string().min(1).max(32_768), sessionId: z.string().min(1).max(500) }).strict();

export type PersistenceStatus = z.infer<typeof persistenceStatusSchema>;
export type PersistencePhase = z.infer<typeof persistencePhaseSchema>;
export type PersistenceCriterion = z.infer<typeof persistenceCriterionSchema>;
export type PersistenceBudget = z.infer<typeof persistenceBudgetSchema>;
export type PersistenceArtifactBaseline = z.infer<typeof persistenceArtifactBaselineSchema>;
export type PersistenceArtifactReadback = z.infer<typeof persistenceArtifactReadbackSchema>;
export type PersistenceEvidence = z.infer<typeof persistenceEvidenceSchema>;
export type PersistenceSteering = z.infer<typeof persistenceSteeringSchema>;
export type PersistenceChildAssignment = z.infer<typeof persistenceChildAssignmentSchema>;
export type PersistenceTimelineEvent = z.infer<typeof persistenceTimelineEventSchema>;
export type PersistenceState = z.infer<typeof persistenceStateSchema>;
export type PersistenceCreateInput = z.infer<typeof persistenceCreateInputSchema>;
export type PersistenceControlInput = z.infer<typeof persistenceControlInputSchema>;
// Only known, fixed causes can reach the UI. A provider or tool diagnostic may
// contain secrets, paths or instructions and must stay in the private record.
export const persistenceIssues = {
  shell: 'Changes need a current test, build, lint, or typecheck result, but Bash is unavailable at the selected permission. Verification did not run. Review the changes or resume with a user-authorized permission that can run the check.',
  snapshot: 'Persistence could not capture a reliable workspace snapshot. Restore access or reduce the workspace within the capture limits, then resume and rerun any required checks.',
  child: 'Delegated work was interrupted. Review the results before resuming.',
  access: 'Project trust or permissions changed. Review access before resuming.',
  workspace: 'The workspace changed or could not be verified. Review it before resuming.',
  idle: 'Work stopped between turns. Resume to continue.',
  save: 'The last request to stop or pause could not be saved.',
  interrupted: 'The last turn was interrupted. Check its effects before resuming.',
  aborted: 'Turn interrupted. Review the last action before resuming.',
  provider: 'Provider request failed. Check the connection or switch models before resuming.',
  limit: 'The model repeatedly reached its output limit before any Persistence calls could run.',
  poll: 'The model kept polling or reporting the same progress without doing new work.',
  tool: 'The same tool calls failed three times. Review the error or change the approach before resuming.',
  retry: 'The same tool failed repeatedly. Resolve the failure or change the approach before resuming.',
  stalled: 'Four turns without new evidence or changes. Review the last attempt before resuming.',
  check: 'Repeated completion attempts produced no passing check for the current files.',
  evidence: 'Repeated completion attempts were missing the same evidence.',
  empty: 'The model returned two empty turns. Check the provider or switch models before resuming.',
} as const;
export const persistenceIssueSchema = z.enum(Object.keys(persistenceIssues) as [PersistenceIssue, ...PersistenceIssue[]]);
export type PersistenceIssue = keyof typeof persistenceIssues;
const issueByDiagnostic = new Map<string, PersistenceIssue>(
  (Object.keys(persistenceIssues) as PersistenceIssue[]).map((key) => [persistenceIssues[key], key]),
);

/** Only run state belongs on the slider. Evidence, instructions and file
 * inventories stay on the host, including when the renderer reconnects. */
export const persistenceViewSchema = z.object({
  id: boundedIdSchema, revision: z.number().int().positive().safe(),
  sessionId: runScope.shape.sessionId, projectPath: runScope.shape.projectPath,
  status: persistenceStatusSchema, issue: persistenceIssueSchema.optional(),
}).strict();
export type PersistenceView = z.infer<typeof persistenceViewSchema>;
export function persistenceActivity(run: Pick<PersistenceView, 'id' | 'revision' | 'status' | 'issue'> & { blockedReason?: string | null | undefined; failure?: { code: string } | null | undefined }) {
  const { id, revision, status } = run;
  const issue = status === 'blocked' ? run.issue ?? issueByDiagnostic.get(run.blockedReason ?? '')
    ?? (run.failure?.code === 'PERSISTENCE_CONTROL_PERSISTENCE_FAILED' ? 'save' : undefined) : undefined;
  return { id, revision, status, ...(issue && { issue }) };
}
export function persistenceView(run: PersistenceView & { blockedReason?: string | null | undefined; failure?: { code: string } | null | undefined }): PersistenceView {
  return { ...persistenceActivity(run), sessionId: run.sessionId, projectPath: run.projectPath };
}
export const persistenceUpdateSchema = z.union([
  persistenceViewSchema, persistenceViewSchema.pick({ id: true, sessionId: true, projectPath: true }).extend({ removed: z.literal(true) }),
]);
export type PersistenceUpdate = z.infer<typeof persistenceUpdateSchema>;
export const persistenceUpdatesSchema = z.array(persistenceUpdateSchema).min(1).max(50);

// These events also travel through the scoped replay buffer. Never put the
// evidence ledger, prompt, workspace inventory or raw errors in that buffer.
const eventTime = z.number().int().nonnegative().safe();
export const persistenceEventSchema = z.discriminatedUnion('type', [
  persistenceViewSchema.extend({ type: z.literal('persistence.snapshot'), timestamp: eventTime }),
  persistenceViewSchema.extend({ type: z.literal('persistence.status'), timestamp: eventTime }),
  runScope.extend({ type: z.literal('persistence.cleared'), id: boundedIdSchema, timestamp: eventTime }),
]);
export type PersistenceEvent = z.infer<typeof persistenceEventSchema>;
export function persistenceUpdate(event: PersistenceEvent): PersistenceUpdate | undefined {
  if (event.type === 'persistence.snapshot' || event.type === 'persistence.status') return persistenceView(event);
  if (event.type === 'persistence.cleared') {
    const { projectPath, sessionId, id } = event;
    return { projectPath, sessionId, id, removed: true };
  }
  return undefined;
}

export function isPersisting(status: string | undefined) {
  return status === 'active' || status === 'verifying' || status === 'normalising';
}
export function canContinuePersistence(status: string | undefined) {
  return status === 'paused' || status === 'blocked' || status === 'failed' || status === 'usage-limited' || status === 'budget-limited';
}
