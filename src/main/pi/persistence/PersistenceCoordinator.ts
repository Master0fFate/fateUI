import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { runElapsedMs as elapsed } from '../../../shared/persistenceTime';
import { PERSISTENCE_VERIFICATION_DETAIL } from '../../../shared/persistenceTasks';
import type { AgentSessionEvent, ToolDefinition } from '@earendil-works/pi-coding-agent';
import {
  PERSISTENCE_MAX_ASSIGNMENTS,
  PERSISTENCE_MAX_CRITERIA,
  PERSISTENCE_MAX_EVIDENCE,
  PERSISTENCE_MAX_STEERING,
  PERSISTENCE_STEERING_TEXT_LIMIT,
  persistenceView,
  persistenceIssues,
  persistenceActivity,
  persistenceControlInputSchema,
  persistenceCreateInputSchema,
  persistenceStateSchema,
  type PersistenceChildAssignment,
  type PersistenceControlInput,
  type PersistenceCreateInput,
  type PersistenceEvent,
  type PersistenceEvidence,
  type PersistencePhase,
  type PersistenceState,
} from '../../../shared/contracts/persistence';
import type { ModelInfo, PermissionLevel, ThinkingLevel } from '../../../shared/contracts/ipc';
import { createPersistenceTools, type PersistenceCompletionInput, type PersistenceReportInput } from './PersistenceTools';
import { PersistenceProgressEngine, UNAVAILABLE_WORKSPACE_FINGERPRINT, classifyPersistenceTool, documentChanges, persistenceCommandKind, isReadOnlyWorkspaceCommand, stableWorkspaceCapture, workspaceArtifactBaseline, type ToolObservation, type WorkspaceSnapshot } from './PersistenceProgressEngine';
import { artifactReadAttestation, fullyReadArtifact, mergeArtifactReadback, type ArtifactRead } from './PersistenceArtifactRead';
import { invalidate, invalidationDetail, isPassingCheck, isVerificationEvidence, missingCheckFinding } from './PersistenceChecks';
import { persistenceCapsule, persistenceDocumentReview, persistenceReferenceUpdate, persistenceVerificationPrompt } from './PersistencePrompt';
import { InMemoryPersistenceRepository, type PersistenceStorage, type PersistencePublicationGuard } from './PersistenceRepository';
import { PersistenceScheduler } from './PersistenceScheduler';
import type { TaskService } from '../tasks/TaskService';
import { completionAttemptKey, continuationBlocker, stalledBatch, type BatchStall, persistenceResearchProgress, persistenceScopeOverlap, restartProgress, type ToolBatch } from './PersistenceStallDetector';
import {
  appendPersistenceTimeline,
  createPersistenceCriterion,
  PERSISTENCE_TASK_PLAN_TIMELINE_PREFIX,
  PERSISTENCE_VERIFICATION_TITLE,
  hasPersistenceTaskPlan,
  isPersistenceCriterionEvidence,
  isPersistenceTerminal,
  normalizePersistenceBrief,
  reconcilePersistenceReferences,
  criterionEvidenceFilter,
  transitionPersistence,
} from './PersistenceStateMachine';

export interface PersistenceRuntimeChildObservation {
  key: string;
  kind: PersistenceEvidence['kind'];
  title: string;
  summary: string;
  timestamp: number;
  meaningful: boolean;
  unclassifiedWrite?: boolean;
  path?: string;
  command?: string;
  exitCode?: number;
}

export interface PersistenceRuntimeChild {
  nodeId: string;
  teamId?: string;
  label: string;
  objective: string;
  status: PersistenceChildAssignment['status'];
  permissionLevel: PermissionLevel;
  requestedModel: Pick<ModelInfo, 'provider' | 'id' | 'name'> | null;
  effectiveModel: Pick<ModelInfo, 'provider' | 'id' | 'name'> | null;
  requestedThinking: ThinkingLevel | null;
  effectiveThinking: ThinkingLevel | null;
  startedAt: number | null;
  endedAt: number | null;
  result: string | null;
  error: string | null;
  observations: PersistenceRuntimeChildObservation[];
}

export interface PersistenceRuntimeSnapshot {
  projectPath: string;
  sessionId: string;
  projectTrusted: boolean;
  permissionLevel: PermissionLevel;
  idle: boolean;
  streaming: boolean;
  canRunBash?: boolean;
  queuedUserMessages: number;
  tokensUsed: number;
  activeChildren: number;
  /** Workflow admission owns executable work even before its first child is projected. */
  activeWorkflows?: number;
  children: PersistenceRuntimeChild[];
}

function activeWorkflowCount(runtime: PersistenceRuntimeSnapshot | null | undefined): number {
  return Math.max(0, runtime?.activeWorkflows ?? 0);
}

function runtimeHasDelegatedWork(runtime: PersistenceRuntimeSnapshot | null | undefined): boolean {
  return (runtime?.activeChildren ?? 0) > 0 || activeWorkflowCount(runtime) > 0;
}

/** A policy or workspace decision that another model turn cannot fix. */
export class PersistenceVerificationRequiresInput extends Error {}

export interface PersistenceVerificationResult {
  verdict: 'pass' | 'fail';
  report: string;
  nodeId?: string;
  infrastructureFailure?: 'timeout' | 'unavailable';
  onEvidenceSaved?(): Promise<void>;
}

export interface PersistenceCoordinatorHost {
  beforePersistentTurn?(): Promise<void>;
  allowsAutomaticContinuation?(sessionId: string): boolean;
  explicitIntentAdmitted?(sessionId: string): void;
  runtime(sessionId: string): PersistenceRuntimeSnapshot | null;
  continueRun(sessionId: string, capsule: string, goalId: string, revision: number): Promise<void>;
  abortRun(sessionId: string): Promise<void>;
  verifyRun(sessionId: string, prompt: string): Promise<PersistenceVerificationResult>;
  persistSessionEvent(sessionId: string, state: PersistenceState): void;
  emit(event: PersistenceEvent): void;
}

type BufferedEvidence = { evidence: PersistenceEvidence | null; observation: ToolObservation | null; before: WorkspaceSnapshot | undefined; after: WorkspaceSnapshot | undefined; concurrent: boolean | undefined; readback: ArtifactRead | undefined; unclassifiedWrite?: boolean };
type ObservationBuffer = { items: BufferedEvidence[]; timer: ReturnType<typeof setTimeout> };
type ToolStart = { name: string; input: string; before?: WorkspaceSnapshot; after?: WorkspaceSnapshot; concurrent?: boolean; readback?: ArtifactRead };
type TurnMarker = {
  toolCount: number;
  meaningful: boolean;
  novelInvestigation: boolean;
  latestAssistantText: string;
  answered?: boolean;
  documentRead?: { callId: string; evidenceId: string };
  usedTool?: boolean;
  failedBatch?: BatchStall & { count: number; callId: string };
  stalledIssue?: BatchStall['kind'];
  interruption?: 'aborted' | 'provider' | 'usage' | undefined;
};
interface PersistenceCommitGuard extends PersistencePublicationGuard {
  recover(previous: PersistenceState, rejection: PersistenceCompletionRejected, now: number): PersistenceState;
}
class PersistenceOperationSuperseded extends Error {}
class PersistenceCompletionRejected extends Error {
  constructor(message: string, readonly workspace?: WorkspaceSnapshot) { super(message); }
}

export type PersistenceEvidenceRejectionReason = 'unknown' | 'stale' | 'verification' | 'exit-code' | 'gate';
export interface PersistenceEvidenceRejection {
  evidenceId: string;
  reason: PersistenceEvidenceRejectionReason;
  detail: string;
}
/** Explicit per-criterion rejection returned when a requested update cannot be honored. */
export interface PersistenceUpdateRejection {
  criterionId: string;
  title: string;
  requestedStatus: 'pending' | 'active' | 'satisfied' | 'failed';
  appliedStatus: 'pending' | 'active' | 'satisfied' | 'failed' | null;
  rejections: PersistenceEvidenceRejection[];
  message: string;
}

// Keep the rejected reference in the structured diagnostic. Repeating a
// removed ID beside its replacements invites the model to copy it again.
function rejectedTaskLine(rejection: PersistenceUpdateRejection): string {
  return rejection.appliedStatus === null
    ? `- ${rejection.message}`
    : `- ${rejection.criterionId} (${rejection.title}): ${rejection.message}`;
}

const activeRunStateStatuses = new Set<PersistenceState['status']>(['normalising', 'active', 'verifying']);
const MAX_BUFFERED_OBSERVATIONS = 64;
const MAX_TRACKED_TOOL_STARTS = 128;
const WORKSPACE_TOOLS: ReadonlySet<string> = new Set(['write', 'edit', 'pdf_fill', 'pdf_create', 'bash', 'computer']);
const ARTIFACT_READ_TOOLS = new Set(['read', 'pdf_read']);
const ARTIFACT_EVIDENCE_PREFIX = 'artifact-readback:';
const WORKSPACE_VERIFICATION_BLOCKER = persistenceIssues.snapshot;
const UNBOUND_VERIFICATION = 'No reliable before/after workspace snapshot was available. ';
const SHELL_VERIFICATION_BLOCKER = persistenceIssues.shell;

const INTERRUPTED_TURN = persistenceIssues.interrupted;
const INTERRUPTED_CHILD = persistenceIssues.child;

function hasUnsettledTurn(run: PersistenceState): boolean {
  return run.executionState !== 'idle' || run.continuation.pending || run.status === 'verifying';
}

function hasUnsettledChild(run: PersistenceState): boolean {
  return run.childAssignments.some((item) => item.status === 'pending' || item.status === 'running');
}

export class PersistenceCoordinator {
  private readonly states = new Map<string, PersistenceState>();
  private readonly loadedBindings = new Map<string, {
    key: string;
    savedRevision?: number;
    recoveredRevision?: number;
  }>();
  private readonly sessionKeys = new Map<string, string>();
  private readonly mutationQueues = new Map<string, Promise<void>>();
  private readonly toolStarts = new Map<string, Map<string, ToolStart>>();
  private readonly observationBuffers = new Map<string, ObservationBuffer>();
  private readonly observationFlushes = new Map<string, Promise<void>>();
  private readonly turnMarkers = new Map<string, TurnMarker>();
  private readonly completionAttempts = new Map<string, { key: string; count: number }>();
  private readonly verificationRuns = new Map<string, Promise<void>>();
  private readonly userInputEpochs = new Map<string, number>();
  private readonly failClosedStates = new Map<string, PersistenceState>();
  private readonly controlPersistenceInhibitions = new Set<string>();
  private readonly completionFences = new Set<string>();
  private readonly completionFenceConflicts = new Map<string, string>();
  private readonly artifactChecks = new Map<string, { fingerprint: string; changes: ReturnType<typeof documentChanges> }>();
  private readonly scheduler = new PersistenceScheduler();

  constructor(
    private readonly host: PersistenceCoordinatorHost,
    private readonly repository: PersistenceStorage = new InMemoryPersistenceRepository(),
    private readonly progressEngine = new PersistenceProgressEngine(),
    private readonly taskService: TaskService | null = null,
  ) {}

  static isWorkspaceTool(name: string): boolean {
    return WORKSPACE_TOOLS.has(name) || ARTIFACT_READ_TOOLS.has(name);
  }

  createTools(): ToolDefinition[] {
    return createPersistenceTools(this);
  }

  /** History browsing must never recover a lease, rewrite state or schedule work. */
  async preview(projectPath: string, sessionId: string): Promise<PersistenceState | null> {
    const restored = await this.repository.load(projectPath, sessionId);
    if (!restored) return null;
    const inhibited = this.failClosedStates.get(sessionId);
    const run = inhibited?.id === restored.id && inhibited.projectPath === projectPath ? inhibited : restored;
    const view = this.recoveryView(persistenceStateSchema.parse(normalizeRunReferences(run)));
    if (!view.persistence || (view.status !== 'active' && view.status !== 'verifying')) return view;
    // An unloaded transcript has no live turn, verifier or scheduler.
    // Show an idle state without mutating its saved checkpoint.
    const reason = hasUnsettledTurn(view) ? INTERRUPTED_TURN
      : hasUnsettledChild(view) ? INTERRUPTED_CHILD : persistenceIssues.idle;
    return { ...view, status: 'blocked', executionState: 'idle', blockedReason: reason,
      continuation: { ...view.continuation, pending: false, reason } };
  }

  async bind(projectPath: string, sessionId: string, resumeOnBind = true): Promise<PersistenceState | null> {
    const key = runKey(projectPath, sessionId);
    // Settlement failures retry from disk on rebind. A failed Stop control is
    // different: its process-local inhibition survives navigation until an
    // explicit resume is durably saved.
    if (!this.controlPersistenceInhibitions.has(sessionId)) this.failClosedStates.delete(sessionId);
    const restored = await this.repository.load(projectPath, sessionId);
    if (!restored) {
      this.loadedBindings.set(sessionId, { key });
      this.states.delete(key);
      this.sessionKeys.delete(sessionId);
      this.failClosedStates.delete(sessionId);
      this.controlPersistenceInhibitions.delete(sessionId);
      return null;
    }
    this.sessionKeys.set(sessionId, key);
    const sanitizedOnRestore = normalizeRunReferences(restored);
    const restoredDiagnosticsChanged = JSON.stringify(sanitizedOnRestore) !== JSON.stringify(restored);
    let run = sanitizedOnRestore;
    const runtime = this.host.runtime(sessionId);
    const now = Date.now();
    if (hasUnsettledTurn(run) && !isPersistenceTerminal(run.status)) {
      const expected = run.revision;
      // Reconstruct context, never replay a turn whose external effects may
      // already have happened. An idle settled checkpoint can still continue.
      const needsReview = run.persistence && (run.status === 'active' || run.status === 'verifying');
      const reason = needsReview ? INTERRUPTED_TURN : 'Recovered after runtime rebind.';
      run = {
        ...run,
        revision: expected + 1,
        status: needsReview ? 'blocked' : run.status === 'verifying' ? 'active' : run.status,
        blockedReason: needsReview ? reason : run.blockedReason,
        executionState: 'idle',
        continuation: { ...run.continuation, pending: false, reason },
        permission: runtime ? permissionSnapshot(runtime, run.permission, now) : run.permission,
        elapsedMs: elapsed(run, now),
        updatedAt: now,
      };
      run = appendPersistenceTimeline(run, 'goal.recovered', reason, now);
      await this.repository.save(persistenceStateSchema.parse(normalizeRunReferences(run)), expected);
      this.host.persistSessionEvent(sessionId, run);
    } else if (restoredDiagnosticsChanged) {
      const expected = run.revision;
      run = appendPersistenceTimeline({ ...run, revision: expected + 1, updatedAt: now }, 'goal.recovered', 'Sensitive diagnostic values were redacted during restore.', now);
      run = persistenceStateSchema.parse(normalizeRunReferences(run));
      await this.repository.save(run, expected);
      this.host.persistSessionEvent(sessionId, run);
    }
    if (!isPersistenceTerminal(run.status)) {
      const workspace = await this.progressEngine.capture(projectPath);
      const matchesBaseline = workspaceAvailable(workspace) && (workspace.fingerprint === run.progress.baselineWorkspaceFingerprint
        || workspace.legacyFingerprint === run.progress.baselineWorkspaceFingerprint);
      const restoredBaseline = matchesBaseline && !run.progress.artifactBaseline ? workspaceArtifactBaseline(workspace) : undefined;
      const changed = workspace.fingerprint !== run.progress.latestWorkspaceFingerprint;
      const review = run.persistence && run.status === 'active' ? (
        !runtime?.projectTrusted || !run.permission.projectTrusted || runtime.permissionLevel !== run.permission.permissionLevel
          ? persistenceIssues.access
          : !workspaceAvailable(workspace) || changed ? persistenceIssues.workspace
            : hasUnsettledChild(run) ? INTERRUPTED_CHILD : null
      ) : null;
      if (changed || restoredBaseline || review) {
        const expected = run.revision;
        const timestamp = Date.now();
        const evidence = reconcileWorkspaceEvidence(run, workspace, timestamp);
        run = appendPersistenceTimeline({
          ...run,
          revision: expected + 1,
          ...(review ? { status: 'blocked' as const, blockedReason: review, continuation: { ...run.continuation, pending: false, reason: review } } : {}),
          evidence,
          progress: {
            ...run.progress,
            baselineWorkspaceFingerprint: matchesBaseline ? workspace.fingerprint : run.progress.baselineWorkspaceFingerprint,
            ...(restoredBaseline ? { artifactBaseline: restoredBaseline } : {}),
            changedFileCount: workspace.changedFileCount,
            latestWorkspaceFingerprint: workspace.fingerprint,
            latestEvidenceAt: timestamp,
          },
          elapsedMs: elapsed(run, timestamp),
          updatedAt: timestamp,
        }, 'goal.recovered', review ?? 'Workspace evidence reconciled after runtime rebind.', timestamp);
        run = persistenceStateSchema.parse(normalizeRunReferences(run));
        await this.repository.save(run, expected);
        this.host.persistSessionEvent(sessionId, run);
      }
    }
    this.states.set(key, run);
    this.loadedBindings.set(sessionId, { key, savedRevision: restored.revision, recoveredRevision: run.revision });
    const retainedInhibition = this.failClosedStates.get(sessionId);
    const visibleRun = this.recoveryView(retainedInhibition?.id === run.id && retainedInhibition.projectPath === run.projectPath ? retainedInhibition : run);
    this.emitPersistenceEvent(snapshotEvent(visibleRun));
    // Re-bind the canonical task list after restart, including achieved runs.
    // This repairs a completion projection that could not be written before the
    // prior process exited. Cancelled runs are detached only by explicit clear.
    if (run.status !== 'cancelled') await this.taskService?.syncRun(run.projectPath, run.sessionId, run).catch(() => undefined);
    if (resumeOnBind && run.status === 'active') this.schedule(run, 'runtime-bind');
    return structuredClone(visibleRun);
  }

  unbind(sessionId: string): void {
    this.loadedBindings.delete(sessionId);
    const run = this.stateForSession(sessionId);
    if (!run) return;
    this.scheduler.cancel(run.id);
    this.toolStarts.delete(sessionId);
    this.turnMarkers.delete(sessionId);
    this.completionAttempts.delete(sessionId);
    const buffer = this.observationBuffers.get(run.id);
    if (buffer) clearTimeout(buffer.timer);
    void this.flushObservations(sessionId).catch(() => undefined);
  }

  hasLoaded(projectPath: string, sessionId: string): boolean {
    return this.loadedBindings.get(sessionId)?.key === runKey(projectPath, sessionId);
  }

  /** Only the bind's own reconciliation writes may advance a cold editor's revision. */
  matchesBoundPreview(projectPath: string, sessionId: string, preview: PersistenceState | null): boolean {
    const key = runKey(projectPath, sessionId);
    const binding = this.loadedBindings.get(sessionId);
    const current = this.states.get(key);
    return binding?.key === key && preview?.id === current?.id
      && preview?.revision === binding.savedRevision && current?.revision === binding.recoveredRevision;
  }

  private visibleState(projectPath: string, sessionId: string): PersistenceState | null {
    const state = this.states.get(runKey(projectPath, sessionId));
    if (!state) return null;
    const failClosed = this.failClosedStates.get(sessionId);
    return this.recoveryView(failClosed?.id === state.id && failClosed.projectPath === state.projectPath ? failClosed : state);
  }

  get(projectPath: string, sessionId: string): PersistenceState | null {
    const state = this.visibleState(projectPath, sessionId);
    return state && structuredClone(state);
  }

  /** Frequent state reads must not copy a project's file inventory or evidence. */
  summary(projectPath: string, sessionId: string) {
    const state = this.visibleState(projectPath, sessionId);
    if (!state) return null;
    const { persistence, objective, agentStrategy, executionState } = state;
    return { ...persistenceActivity(state), projectPath: state.projectPath, sessionId: state.sessionId, persistence, objective, agentStrategy, executionState };
  }

  async create(inputValue: PersistenceCreateInput, sessionId: string, launch: {
    assertCurrent(): void;
    start(): Promise<boolean>;
  }): Promise<PersistenceState> {
    const input = persistenceCreateInputSchema.parse(inputValue);
    const runtime = this.requireRuntime(sessionId);
    const key = runKey(runtime.projectPath, runtime.sessionId);
    const existing = this.states.get(key) ?? await this.repository.load(runtime.projectPath, runtime.sessionId);
    if (existing) {
      if (!isPersistenceTerminal(existing.status)) throw new Error('Persistence is already running in this session.');
      launch.assertCurrent();
      await this.archive(existing);
      await this.host.beforePersistentTurn?.();
    }
    const normalized = normalizePersistenceBrief(input.objective);
    const workspace = await this.progressEngine.capture(runtime.projectPath);
    const baseline = workspaceArtifactBaseline(workspace);
    const now = Date.now();
    const id = `run-${randomUUID()}`;
    let originalBriefRef: string | null = null;
    let originalBriefHash: string | null = null;
    if (normalized.preserveBrief) {
      const saved = await this.repository.saveBrief(runtime.projectPath, runtime.sessionId, id, input.objective);
      originalBriefRef = saved.ref;
      originalBriefHash = saved.hash;
    }
    const criteria = normalized.criteria.map((criterion) => createPersistenceCriterion(criterion, now));
    let run: PersistenceState = {
      schemaVersion: 2,
      persistence: true,
      id,
      sessionId: runtime.sessionId,
      projectPath: runtime.projectPath,
      revision: 1,
      objective: normalized.objective,
      originalBriefRef,
      originalBriefHash,
      status: 'active',
      phase: 'intake',
      // The first user turn owns the same exclusive lease as later turns.
      executionState: 'running-root',
      verificationLevel: input.verificationLevel,
      agentStrategy: input.agentStrategy,
      criteria,
      taskPlanCaptured: false,
      budget: {
        tokenLimit: input.tokenLimit,
        timeLimitMs: input.timeLimitMs,
        source: input.tokenLimit !== null || input.timeLimitMs !== null ? 'user-explicit' : null,
      },
      permission: { permissionLevel: runtime.permissionLevel, projectTrusted: runtime.projectTrusted, revision: 1, resolvedAt: now },
      progress: {
        meaningfulTurnCount: 0,
        noProgressTurnCount: 0,
        repeatedFailureCount: 0,
        planningOnlyTurnCount: 0,
        changedFileCount: workspace.changedFileCount,
        baselineWorkspaceFingerprint: workspace.fingerprint,
        ...(baseline ? { artifactBaseline: baseline } : {}),
        latestWorkspaceFingerprint: workspace.fingerprint,
        latestEvidenceAt: null,
        latestMeaningfulProgressAt: null,
        lastFailureFingerprint: null,
      },
      evidence: [],
      continuation: { pending: false, attempt: 0, lastScheduledAt: null, lastSettledAt: null, reason: null },
      steering: [],
      childAssignments: [],
      tokensUsed: 0,
      tokenBaseline: runtime.tokensUsed,
      elapsedMs: 0,
      timeline: [],
      createdAt: now,
      updatedAt: now,
      startedAt: now,
      completedAt: null,
      blockedReason: null,
      failure: null,
    };
    run = appendPersistenceTimeline(run, 'goal.created', 'Run created and persisted before execution.', now);
    run = persistenceStateSchema.parse(run);
    launch.assertCurrent();
    await this.repository.save(run, null);
    this.states.set(key, run);
    this.sessionKeys.set(runtime.sessionId, key);
    this.host.persistSessionEvent(runtime.sessionId, run);
    // Slider submissions use the regular prompt path. Its admission callback
    // records fresh intent only after Pi accepts the user's message.
    this.emitPersistenceEvent(snapshotEvent(run));
    // Bind the canonical task list to this run's required criteria on creation.
    // Let the run and its derived tasks reach the lifecycle journal before
    // Home revalidates the checkout and permission grant for the first turn.
    await this.taskService?.syncRun(runtime.projectPath, runtime.sessionId, run).catch(() => undefined);
    try {
      await this.host.beforePersistentTurn?.();
      launch.assertCurrent();
      const current = this.stateForSession(runtime.sessionId);
      if (current?.id !== run.id || current.status !== 'active') throw new PersistenceOperationSuperseded();
      const accepted = await launch.start();
      if (!accepted) throw new Error('Pi rejected the run before starting.');
    } catch (error) {
      const pending = this.stateForSession(runtime.sessionId);
      if (pending?.id !== run.id || pending.status !== 'active') throw error;
      if (pending.revision === 1) {
        // No SDK turn began. A rejected draft stays editable, never runnable.
        await this.archive(run);
        throw error;
      }
      await this.mutate(runtime.sessionId, (current, timestamp) => appendPersistenceTimeline({
        ...current,
        status: 'failed', executionState: 'idle', failure: { code: 'PERSISTENCE_START_FAILED', message: errorMessage(error), retryable: true },
        revision: current.revision + 1, updatedAt: timestamp,
      }, 'goal.blocked', 'Run start failed before the first turn.', timestamp));
      throw error;
    }
    return structuredClone(this.requireState(runtime.sessionId));
  }

  async control(inputValue: PersistenceControlInput, sessionId = ''): Promise<PersistenceState> {
    const input = persistenceControlInputSchema.parse(inputValue);
    const runtime = this.requireRuntime(sessionId);
    let run = this.requireState(runtime.sessionId);
    if (input.runId !== run.id) throw new Error('Persistence has changed in this chat.');
    if (this.completionFences.has(runtime.sessionId)) {
      this.completionFenceConflicts.set(runtime.sessionId, 'The run changed during verification.');
    }
    if (input.action === 'cancel') {
      const failures: unknown[] = [];
      try { await this.flushObservations(runtime.sessionId); } catch (error) { failures.push(error); }
      run = this.requireState(runtime.sessionId);
      if (run.status !== 'completed') {
        this.scheduler.cancel(run.id);
        if (run.status !== 'cancelled') {
          try {
            await this.mutate(runtime.sessionId, (current, now) => appendPersistenceTimeline({
              ...transitionPersistence(current, 'cancelled', now),
              revision: current.revision + 1,
              tokensUsed: Math.max(0, (this.host.runtime(runtime.sessionId)?.tokensUsed ?? current.tokenBaseline + current.tokensUsed) - current.tokenBaseline),
              elapsedMs: elapsed(current, now),
              blockedReason: input.reason?.trim() || null,
              continuation: { ...current.continuation, pending: false, reason: 'Cancelled by the user.' },
              childAssignments: current.childAssignments.map((assignment) => assignment.status === 'running' || assignment.status === 'pending'
                ? { ...assignment, status: 'cancelled' as const, endedAt: now }
                : assignment),
            }, 'goal.cancelled', input.reason?.trim() || 'Run cancelled by the user.', now));
          } catch (error) {
            failures.push(error);
            this.inhibitAfterControlPersistenceFailure(runtime.sessionId, 'cancellation', error);
          }
        }
        try { await this.host.abortRun(runtime.sessionId); } catch (error) { failures.push(error); }
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, 'Persistence could not stop every operation.');
      return structuredClone(this.requireState(runtime.sessionId));
    }
    if (isPersistenceTerminal(run.status)) throw new Error('This run has ended.');
    if (input.action === 'pause') {
      this.scheduler.cancel(run.id);
      try {
        await this.mutate(runtime.sessionId, (current, now) => appendPersistenceTimeline({
          ...transitionPersistence(current, 'paused', now), revision: current.revision + 1,
          tokensUsed: Math.max(0, (this.host.runtime(runtime.sessionId)?.tokensUsed ?? current.tokenBaseline + current.tokensUsed) - current.tokenBaseline),
          elapsedMs: elapsed(current, now),
          blockedReason: input.reason?.trim() || null,
          continuation: { ...current.continuation, pending: false, reason: input.reason?.trim() || 'Paused by the user.' },
        }, 'goal.paused', input.reason?.trim() || 'Run paused by the user.', now));
      } catch (error) {
        this.inhibitAfterControlPersistenceFailure(runtime.sessionId, 'pause', error);
        throw error;
      }
    } else if (input.action === 'resume') {
      await this.mutate(runtime.sessionId, (current, now) => {
        const live = this.host.runtime(runtime.sessionId);
        const active = transitionPersistence(current, 'active', now);
        // A failed Stop can leave a running lease on disk after Pi has
        // already stopped. Resume a settled root without replaying its turn.
        if (live?.idle && !live.streaming && !runtimeHasDelegatedWork(live)) active.executionState = 'idle';
        return appendPersistenceTimeline({
          ...active, revision: current.revision + 1, blockedReason: null, failure: null,
          progress: restartProgress(current.progress),
          permission: live ? permissionSnapshot(live, current.permission, now) : current.permission,
          continuation: { ...current.continuation, pending: false, reason: 'Resumed by the user.' },
        }, 'goal.resumed', 'Run resumed with current runtime policy.', now);
      });
      this.host.explicitIntentAdmitted?.(runtime.sessionId);
      this.completionAttempts.delete(runtime.sessionId);
      this.clearFailClosedState(runtime.sessionId, true);
      const resumed = this.requireState(runtime.sessionId);
      this.schedule(resumed, 'user-resume');
    }
    return this.get(runtime.projectPath, runtime.sessionId) ?? structuredClone(this.requireState(runtime.sessionId));
  }

  async prepareUserTurn(sessionId: string, options?: { directMessage: boolean }): Promise<PersistenceState | null> {
    const existing = this.stateForSession(sessionId);
    if (!existing || isPersistenceTerminal(existing.status)) return existing ? structuredClone(existing) : null;
    this.invalidateUserInput(sessionId);
    this.scheduler.cancel(existing.id);
    await this.mutate(sessionId, (current, now) => {
      if (current.id !== existing.id || isPersistenceTerminal(current.status)) throw new PersistenceOperationSuperseded();
      // A fresh message is the user's next turn. No separate resume call:
      // it would race the incoming prompt and could replay the previous turn.
      // Saved drafts, commands and queued work must leave an explicit pause intact.
      const resumes = current.status === 'blocked' || current.status === 'failed' || current.status === 'verifying'
        || (current.status === 'paused' && options?.directMessage === true && !this.executionInhibited(sessionId));
      const active = resumes ? transitionPersistence(current, 'active', now) : current;
      return appendPersistenceTimeline({
        ...active,
        revision: current.revision + 1,
        phase: current.phase === 'verification' ? 'implementation' : current.phase,
        progress: restartProgress(current.progress),
        evidence: current.evidence.map((evidence) => evidence.kind === 'verification' ? { ...evidence, current: false } : evidence),
        blockedReason: resumes ? null : current.blockedReason,
        failure: resumes ? null : current.failure,
        continuation: { ...active.continuation, pending: false, reason: 'User message takes priority over automatic continuation.' },
        updatedAt: now,
      }, 'goal.updated', 'User message submitted through the session queue.', now);
    }).catch((error: unknown) => {
      if (!(error instanceof PersistenceOperationSuperseded)) throw error;
    });
    const latest = this.stateForSession(sessionId);
    if (latest?.id === existing.id && !isPersistenceTerminal(latest.status)) this.clearFailClosedState(sessionId);
    return latest ? structuredClone(latest) : null;
  }

  private invalidateUserInput(sessionId: string): void {
    this.completionAttempts.delete(sessionId);
    this.userInputEpochs.set(sessionId, (this.userInputEpochs.get(sessionId) ?? 0) + 1);
    if (this.completionFences.has(sessionId)) this.completionFenceConflicts.set(sessionId, 'New user work arrived during the completion gate.');
  }

  private async archive(run: PersistenceState): Promise<void> {
    this.scheduler.cancel(run.id);
    await this.repository.archiveAndClear(run);
    this.discardTransientState(run);
    // The run is gone; remove its mirrored tasks from the canonical list so the
    // session returns to an ordinary (run-free) task list.
    await this.taskService?.detachRun(run.projectPath, run.sessionId, run.id).catch(() => undefined);
    this.states.delete(runKey(run.projectPath, run.sessionId));
    this.sessionKeys.delete(run.sessionId);
    this.emitPersistenceEvent({ type: 'persistence.cleared', projectPath: run.projectPath, sessionId: run.sessionId, id: run.id, timestamp: Date.now() });
  }

  async deleteSession(projectPath: string, sessionId: string): Promise<void> {
    const run = this.states.get(runKey(projectPath, sessionId));
    if (run) this.discardTransientState(run);
    this.states.delete(runKey(projectPath, sessionId));
    this.sessionKeys.delete(sessionId);
    this.loadedBindings.delete(sessionId);
    this.failClosedStates.delete(sessionId);
    this.controlPersistenceInhibitions.delete(sessionId);
    await this.repository.deleteSession(projectPath, sessionId);
  }

  hasRunnableRun(sessionId: string): boolean {
    const run = this.stateForSession(sessionId);
    return Boolean(run && !this.executionInhibited(sessionId) && activeRunStateStatuses.has(run.status));
  }

  async statusForModel(sessionId: string, briefOffset?: number): Promise<{ text: string; details: PersistenceState }> {
    await this.flushObservations(sessionId);
    const stored = this.requireState(sessionId);
    const failClosed = this.failClosedStates.get(sessionId);
    const run = this.recoveryView(failClosed?.id === stored.id ? failClosed : stored);
    if (briefOffset !== undefined) {
      const brief = run.originalBriefRef ? await this.repository.readBrief(run) : run.objective;
      const live = this.requireState(sessionId);
      if (live.id !== run.id || live.originalBriefHash !== run.originalBriefHash || live.objective !== run.objective) {
        throw new PersistenceOperationSuperseded();
      }
      if (!Number.isSafeInteger(briefOffset) || briefOffset < 0 || briefOffset >= brief.length
        || /[\udc00-\udfff]/u.test(brief.charAt(briefOffset))) throw new Error('Use zero or the next briefOffset from the last page.');
      let end = Math.min(brief.length, briefOffset + 8_192);
      if (end < brief.length && /[\udc00-\udfff]/u.test(brief.charAt(end))) end--;
      const next = end === brief.length ? 'End of brief' : 'Next briefOffset ' + end;
      return { text: `Saved user request · ${next}\n${brief.slice(briefOffset, end)}`, details: structuredClone(run) };
    }
    return { text: persistenceCapsule(run, 'status'), details: structuredClone(run) };
  }

  async requestCompletion(sessionId: string, input: PersistenceCompletionInput): Promise<{ text: string; details: PersistenceState }> {
    await this.flushObservations(sessionId);
    let current = this.requireState(sessionId);
    if (this.executionInhibited(sessionId)) {
      const visible = this.get(current.projectPath, sessionId) ?? structuredClone(current);
      return { text: 'Storage failed while saving Stop. Wait for a new user request after recovery.', details: visible };
    }
    if (current.status === 'completed') {
      return { text: 'Persistence is already completed. End the current turn without calling more tools.', details: structuredClone(current) };
    }
    if (current.status === 'cancelled') {
      return { text: 'The user stopped this run. End the turn without calling more tools.', details: structuredClone(current) };
    }
    const summary = input.summary.trim();
    if (!summary) throw new Error('A completion summary is required.');
    if (current.status !== 'active' && current.status !== 'verifying') {
      return { text: `Completion was not accepted while Persistence is ${current.status}. Wait for the user to continue.`, details: structuredClone(current) };
    }
    let completionRejections: PersistenceUpdateRejection[] = [];
    try {
      await this.checkpoint(sessionId, 'Completion evidence refreshed before the atomic completion gate.');
      current = this.requireState(sessionId);
      if (input.criterionEvidence?.length) {
        const reported = await this.report(sessionId, {
          outcome: 'progress',
          summary: 'Completion evidence linked to the finished work.',
          criterionUpdates: input.criterionEvidence.map((item) => ({
            criterionId: item.criterionId,
            status: 'satisfied' as const,
            evidenceIds: item.evidenceIds,
          })),
        });
        current = reported.details;
        completionRejections = reported.rejections;
      }
    } catch (error) {
      const reason = redactPersistenceDiagnostic(errorMessage(error)).trim().slice(0, 4_000) || 'The evidence checkpoint was unavailable.';
      return { text: `Completion was not accepted because current evidence could not be refreshed: ${reason}`, details: structuredClone(this.requireState(sessionId)) };
    }
    if (this.executionInhibited(sessionId)) {
      const visible = this.get(current.projectPath, sessionId) ?? structuredClone(current);
      return { text: 'Storage failed while saving Stop. Wait for a new user request after recovery.', details: visible };
    }
    const preflight = this.deterministicVerification(current);
    const runtime = this.host.runtime(sessionId);
    const blocker = await this.blockForUnavailableVerification(current);
    if (blocker) {
      return { text: `Completion was not accepted. ${blocker} End this turn and report the blocker.`, details: structuredClone(this.requireState(sessionId)) };
    }
    if (runtime && runtime.activeChildren > 0) preflight.findings.push(`Wait for ${runtime.activeChildren} active child ${runtime.activeChildren === 1 ? 'task' : 'tasks'} to settle.`);
    if (activeWorkflowCount(runtime) > 0) preflight.findings.push(`Wait for ${activeWorkflowCount(runtime)} active agent ${activeWorkflowCount(runtime) === 1 ? 'workflow' : 'workflows'} to settle.`);
    if (runtime && runtime.queuedUserMessages > 0) preflight.findings.push('Process the queued user messages before completing the run.');
    if (preflight.findings.length > 0) {
      const actionable = current.status === 'verifying'
        ? await this.reactivateFromRejectedCompletion(sessionId, current, `Completion was not accepted. Continue the active run and resolve:\n${preflight.findings.map((finding) => `- ${finding}`).join('\n')}`)
        : current;
      const repeated = await this.checkCompletionLoop(actionable, preflight.needsVerificationCommand);
      if (repeated === 'stop') {
        return { text: 'Repeated completion made no progress. ' + preflight.findings[0] + ' End this turn.', details: structuredClone(this.requireState(sessionId)) };
      }
      const references = persistenceReferenceUpdate(actionable);
      const rejectionBlock = completionRejections.length === 0
        ? ''
        : `\nRejected satisfaction updates:\n${completionRejections.map(rejectedTaskLine).join('\n')}`.slice(0, 4_000);
      const findings = preflight.findings.map((finding) => `- ${finding}`).join('\n');
      const retry = repeated === 'warn'
        ? 'Change approach. The same requirements are missing. Do not retry until they are resolved.'
        : 'Continue the active run and resolve:';
      const text = `Completion was not accepted. ${retry}\n${findings}${rejectionBlock}`;
      return {
        text: text.slice(0, 8_000 - references.length) + references,
        details: structuredClone(actionable),
      };
    }
    this.completionAttempts.delete(sessionId);
    if (this.completionFences.has(sessionId)) return { text: 'Completion is already being checked. Wait for the current gate to settle.', details: structuredClone(current) };
    const completionRevision = current.revision;
    this.scheduler.cancel(current.id);
    this.completionFences.add(sessionId);
    this.completionFenceConflicts.delete(sessionId);
    const guard = this.completionGuard(current);
    try { await this.mutate(sessionId, (run, now) => {
      if (this.executionInhibited(sessionId)) throw new PersistenceCompletionRejected('Persistence execution remains inhibited until an explicit resume succeeds.');
      if (run.status !== 'active' && run.status !== 'verifying') throw new PersistenceOperationSuperseded();
      if (run.revision !== completionRevision) throw new Error('The run changed during the completion gate. Inspect the latest steering and task state, then retry completion.');
      const latestPreflight = this.deterministicVerification(run);
      const latestRuntime = this.host.runtime(sessionId);
      if (latestRuntime && latestRuntime.activeChildren > 0) latestPreflight.findings.push(`Wait for ${latestRuntime.activeChildren} active child ${latestRuntime.activeChildren === 1 ? 'task' : 'tasks'} to settle.`);
      if (activeWorkflowCount(latestRuntime) > 0) latestPreflight.findings.push(`Wait for ${activeWorkflowCount(latestRuntime)} active agent ${activeWorkflowCount(latestRuntime) === 1 ? 'workflow' : 'workflows'} to settle.`);
      if (latestRuntime && latestRuntime.queuedUserMessages > 0) latestPreflight.findings.push('Process the queued user messages before completing the run.');
      if (latestPreflight.findings.length > 0) throw new Error(`Completion conditions changed:\n${latestPreflight.findings.map((finding) => `- ${finding}`).join('\n')}`);
      const requiredCriterionIds = run.criteria.filter((criterion) => criterion.required && criterion.status !== 'waived').map((criterion) => criterion.id);
      const supportingIds = run.evidence.filter(isPersistenceCriterionEvidence).map((evidence) => evidence.id);
      const completionEvidence: PersistenceEvidence = {
        id: `evidence-${randomUUID()}`,
        kind: 'verification',
        title: 'Persistence completion evidence accepted',
        summary: summary.slice(0, 8_000),
        // This marks each required task as completion-gate verified. It is not
        // added to user-work criterion evidenceIds, so it cannot manufacture
        // the concrete evidence those criteria need to pass Gate A.
        criterionIds: requiredCriterionIds,
        source: 'runtime',
        timestamp: now,
        current: true,
      };
      const criteria = run.criteria.map((criterion) => isControlPlaneVerificationCriterion(criterion)
        ? {
            ...criterion,
            status: 'satisfied' as const,
            evidenceIds: [...new Set([...criterion.evidenceIds, ...supportingIds.slice(-1), completionEvidence.id])].slice(-64),
            updatedAt: now,
          }
        : criterion);
      const verifying = run.status === 'verifying' ? run : transitionPersistence(run, 'verifying', now);
      const completed = transitionPersistence({
        ...verifying,
        evidence: appendCompletionEvidence(run.evidence, completionEvidence, criteria),
        criteria,
        elapsedMs: elapsed(run, now),
        tokensUsed: runtime ? Math.max(0, runtime.tokensUsed - run.tokenBaseline) : run.tokensUsed,
        progress: { ...run.progress, latestEvidenceAt: now },
      }, 'completed', now);
      const verified = appendPersistenceTimeline({
        ...completed,
        revision: run.revision + 1,
        phase: 'handoff',
        executionState: 'idle',
        blockedReason: null,
        failure: null,
        continuation: { ...run.continuation, pending: false, reason: null },
      }, 'verification.passed', 'Current evidence satisfied the atomic completion gate.', now);
      return appendPersistenceTimeline(verified, 'goal.completed', 'Persistence achieved its persisted objective.', now);
    }, true, guard); } catch (error) {
      const storedLatest = this.requireState(sessionId);
      const latest = this.get(storedLatest.projectPath, sessionId) ?? structuredClone(storedLatest);
      if (latest.status === 'completed') return { text: 'Persistence is already completed. End the current turn without calling more tools.', details: structuredClone(latest) };
      const isRejection = error instanceof PersistenceCompletionRejected;
      const reason = isRejection
        ? (error.message || 'A new child or steering change arrived during the completion gate.')
        : (redactPersistenceDiagnostic(errorMessage(error)).trim().slice(0, 4_000) || 'The run changed before completion could be stored.');
      const text = isRejection && latest.status === 'active'
        ? `Completion was not accepted: ${reason} Resolve the new work and retry completion when it settles.`
        : `Completion was not accepted: ${reason}`;
      return { text, details: structuredClone(latest) };
    } finally {
      this.completionFences.delete(sessionId);
      this.completionFenceConflicts.delete(sessionId);
    }
    const completed = this.requireState(sessionId);
    try {
      await this.taskService?.syncRun(completed.projectPath, completed.sessionId, completed);
    } catch (error) {
      // The achieved run is durably persisted; only its task projection is stale.
      // Rebind reconciles it on the next session bind, so surface the failure as
      // a non-blocking continuation note rather than a warning state.
      await this.mutate(sessionId, (run, now) => appendPersistenceTimeline({
        ...run,
        revision: run.revision + 1,
        continuation: { ...run.continuation, pending: false, reason: `The task projection could not be written: ${errorMessage(error)}` },
        updatedAt: now,
      }, 'goal.updated', 'Completion was accepted but the task projection needs a rebind to repair.', now)).catch(() => undefined);
    }
    return {
      text: 'Persistence completed. The submitted evidence passed the checks. Stop using tools and end the current turn.',
      details: structuredClone(this.requireState(sessionId)),
    };
  }

  async report(sessionId: string, input: PersistenceReportInput): Promise<{ text: string; details: PersistenceState; rejections: PersistenceUpdateRejection[] }> {
    await this.flushObservations(sessionId);
    const run = this.requireState(sessionId);
    if (isPersistenceTerminal(run.status)) throw new Error('The current run is already terminal.');
    // A report may arrive after Pause or a blocker in the same Code Mode batch.
    // Retain its observations without letting it resume work or start a verifier.
    const record = (operation: (current: PersistenceState, now: number) => PersistenceState) => this.mutate(sessionId, (current, now) => {
      if (current.id !== run.id || isPersistenceTerminal(current.status)) throw new PersistenceOperationSuperseded();
      const next = operation(current, now);
      if (current.status !== 'paused' && current.status !== 'blocked') return next;
      return { ...next, status: current.status, executionState: current.executionState, blockedReason: current.blockedReason,
        continuation: current.continuation, failure: current.failure };
    });
    const taskPlanCaptured = hasPersistenceTaskPlan(run);
    if (input.taskPlan) {
      if (taskPlanCaptured) {
        throw new Error('The execution task plan is already captured. Omit taskPlan.' + persistenceReferenceUpdate(run));
      }
      if (input.outcome !== 'progress' || input.blocker || input.pendingTaskChanges || input.criterionUpdates?.length || input.resolvedFailures?.length || input.ownerAssignments?.length) {
        throw new Error('Submit the initial task plan as a progress report without pending changes, blockers, criterion updates, or owner assignments.');
      }
      const taskPlan = normalizeReportedTaskPlan(input.taskPlan, run.objective);
      await record((current, now) => {
        const criteria = taskPlan.map((task, index) => createPersistenceCriterion({
          title: task.title,
          description: task.detail,
          required: task.required,
          status: index === 0 ? 'active' : 'pending',
        }, now));
        criteria.push(createPersistenceCriterion({
          title: PERSISTENCE_VERIFICATION_TITLE,
          description: PERSISTENCE_VERIFICATION_DETAIL,
          required: true,
          status: 'pending',
        }, now));
        return appendPersistenceTimeline({
          ...current,
          revision: current.revision + 1,
          criteria,
          taskPlanCaptured: true,
          phase: 'planning',
          status: current.status === 'paused' ? 'paused' : 'active',
          blockedReason: null,
          completedAt: null,
          evidence: current.evidence.map((evidence) => evidence.kind === 'verification' ? { ...evidence, current: false } : evidence),
          updatedAt: now,
        }, 'goal.updated', `${PERSISTENCE_TASK_PLAN_TIMELINE_PREFIX} ${taskPlan.length} implementation tasks.`, now);
      });
      this.clearFailClosedState(sessionId);
      const updated = this.requireState(sessionId);
      const text = updated.status === 'paused'
        ? 'Task plan recorded. The run remains paused.'
        : 'Execution task plan recorded.' + persistenceReferenceUpdate(updated);
      return { text, details: structuredClone(updated), rejections: [] };
    }
    if (input.pendingTaskChanges) {
      if (input.outcome !== 'progress' || input.blocker || input.criterionUpdates?.length || input.resolvedFailures?.length || input.ownerAssignments?.length) {
        throw new Error('Submit pending task changes as a progress report without blockers, criterion updates, or owner assignments.');
      }
      const addCount = input.pendingTaskChanges.add?.length ?? 0;
      const removeCount = new Set(input.pendingTaskChanges.removeCriterionIds ?? []).size;
      if (addCount === 0 && removeCount === 0) throw new Error('Pending task changes must add or remove at least one task.');
      await record((current, now) => {
        const criteria = reconcilePendingTaskChanges(current, input.pendingTaskChanges!, now);
        const reactivated = current.status === 'blocked' || current.status === 'failed' || current.status === 'verifying'
          || current.status === 'budget-limited' || current.status === 'usage-limited';
        return appendPersistenceTimeline({
          ...current,
          revision: current.revision + 1,
          criteria,
          phase: input.phase ?? current.phase,
          status: current.status === 'paused' ? 'paused' : 'active',
          executionState: reactivated && current.executionState === 'waiting' ? 'running-root' : current.executionState,
          blockedReason: null,
          failure: null,
          evidence: current.evidence.map((evidence) => evidence.kind === 'verification' ? { ...evidence, current: false } : evidence),
          updatedAt: now,
        }, 'goal.updated', `Pending task list updated: ${addCount} added, ${removeCount} removed.`, now);
      });
      this.clearFailClosedState(sessionId);
      const updated = this.requireState(sessionId);
      const text = 'Pending task changes recorded without changing active or completed work.' + persistenceReferenceUpdate(updated);
      return { text, details: structuredClone(updated), rejections: [] };
    }
    if (input.resolvedFailures?.length) {
      if (input.outcome !== 'progress' || input.blocker || input.taskPlan || input.pendingTaskChanges
        || input.criterionUpdates?.length || input.ownerAssignments?.length) {
        throw new Error('Resolve failed verification in a separate progress report.');
      }
      if (input.resolvedFailures.length > 16 || new Set(input.resolvedFailures.map((item) => item.failedEvidenceId)).size !== input.resolvedFailures.length) {
        throw new Error('Resolve at most 16 distinct failed evidence records per report.');
      }
      await record((current, now) => {
        let evidence = current.evidence;
        const summaries: string[] = [];
        for (const resolution of input.resolvedFailures!) {
          const failedIndex = evidence.findIndex((item) => item.id === resolution.failedEvidenceId);
          const passingIndex = evidence.findIndex((item) => item.id === resolution.passingEvidenceId);
          const failed = evidence[failedIndex];
          const passing = evidence[passingIndex];
          if (!failed?.current || !passing?.current || failedIndex < 0 || passingIndex <= failedIndex
            || failed.exitCode === undefined || failed.exitCode === 0 || passing.exitCode !== 0
            || !isVerificationEvidence(failed) || failed.kind !== passing.kind || failed.source !== passing.source
            || (failed.source !== 'root-tool' && failed.source !== 'child-tool')
            || !sameVerificationScope(failed.command, passing.command)) {
            throw new Error(`Cannot resolve ${resolution.failedEvidenceId}: supply a current failed verification and a later current passing check of the same scope and source.`);
          }
          const reason = redactPersistenceDiagnostic(typeof resolution.reason === 'string' ? resolution.reason.trim() : '');
          if (reason.length < 8 || reason.length > 500) throw new Error('A failure resolution needs a brief reason (8-500 characters).');
          summaries.push(`Failed verification ${failed.id} superseded by ${passing.id}: ${reason}`);
          evidence = evidence.map((item) => item.id === failed.id ? invalidate(item, now, 'resolved') : item);
        }
        let next: PersistenceState = {
          ...current,
          revision: current.revision + 1,
          evidence,
          phase: input.phase ?? current.phase,
          // Resolving a check is not permission to resume a paused or blocked run.
          status: current.status,
          blockedReason: current.blockedReason,
          failure: current.failure,
          updatedAt: now,
        };
        for (const summary of summaries) next = appendPersistenceTimeline(next, 'checkpoint.created', summary, now);
        return next;
      });
      this.clearFailClosedState(sessionId);
      return { text: 'Failed verification superseded by the linked passing check. The failed record remains in the ledger as stale.', details: structuredClone(this.requireState(sessionId)), rejections: [] };
    }
    const rejections: PersistenceUpdateRejection[] = [];
    await record((current, now) => {
      const evidenceById = new Map(current.evidence.filter(isPersistenceCriterionEvidence).map((evidence) => [evidence.id, evidence]));
      const eligible = criterionEvidenceFilter(current);
      const criterionIds = new Set(current.criteria.map((criterion) => criterion.id));
      const assignmentNodeIds = new Set(current.childAssignments.map((assignment) => assignment.nodeId));
      const updates = new Map((input.criterionUpdates ?? []).filter((update) => criterionIds.has(update.criterionId)).map((update) => [update.criterionId, update]));
      const owners = new Map<string, string[]>();
      for (const assignment of input.ownerAssignments ?? []) {
        if (!assignmentNodeIds.has(assignment.nodeId) || !criterionIds.has(assignment.criterionId)) continue;
        owners.set(assignment.criterionId, [...(owners.get(assignment.criterionId) ?? []), assignment.nodeId]);
      }
      const childAssignments = current.childAssignments.map((assignment) => {
        const assignedCriteria = [...owners.entries()].flatMap(([criterionId, nodeIds]) => nodeIds.includes(assignment.nodeId) ? [criterionId] : []);
        return assignedCriteria.length ? { ...assignment, criterionIds: [...new Set([...assignment.criterionIds, ...assignedCriteria])].slice(0, PERSISTENCE_MAX_CRITERIA) } : assignment;
      });
      const criteria = current.criteria.map((criterion) => {
        const update = updates.get(criterion.id);
        const assignedEvidenceIds = childAssignments.flatMap((assignment) => assignment.criterionIds.includes(criterion.id) ? assignment.evidenceIds : []);
        const requestedEvidenceIds = update?.evidenceIds ?? criterion.evidenceIds;
        const validEvidenceIds = [...new Set([...requestedEvidenceIds, ...assignedEvidenceIds])]
          .filter((id) => evidenceById.has(id) && eligible(criterion.id, id)).slice(0, 64);
        const proposed = update?.status ?? criterion.status;
        // BUG 3: a dropped "satisfied" update must be reported per criterion and
        // per evidence id, never silently demoted without an explanation.
        if (update && proposed === 'satisfied' && validEvidenceIds.length === 0) {
          const requested = requestedEvidenceIds;
          const evidenceRejections: PersistenceEvidenceRejection[] = requested.map((id) => {
            const item = current.evidence.find((candidate) => candidate.id === id);
            if (!item) return { evidenceId: id, reason: 'unknown' as const, detail: 'No evidence record with this id exists in the current ledger.' };
            if (!item.current) return { evidenceId: id, reason: 'stale' as const, detail: invalidationDetail(item) };
            if (!eligible(criterion.id, id)) return { evidenceId: id, reason: 'stale' as const, detail: `This evidence predates the edited criterion (recordedAt=${item.timestamp}). Check it again.` };
            if (item.kind === 'verification' || item.source === 'verifier') return { evidenceId: id, reason: 'verification' as const, detail: 'Verification evidence cannot satisfy a user-work criterion.' };
            if (item.exitCode !== undefined && item.exitCode !== 0) return { evidenceId: id, reason: 'exit-code' as const, detail: `The evidence exited with code ${item.exitCode}.` };
            return { evidenceId: id, reason: 'gate' as const, detail: 'The evidence did not satisfy the current-evidence gate.' };
          });
          const message = requested.length === 0
            ? 'Satisfaction requires at least one current non-verifier evidence id with exit code 0, but none were provided.'
            : `Use current, successful work evidence. ${evidenceRejections.map(({ reason, detail }) => `(${reason}) ${detail}`).join(' ')}`.slice(0, 1_000);
          rejections.push({ criterionId: criterion.id, title: criterion.title, requestedStatus: update.status, appliedStatus: 'active', rejections: evidenceRejections, message });
        }
        const status = proposed === 'satisfied' && validEvidenceIds.length === 0 ? 'active' : proposed;
        return {
          ...criterion,
          status,
          evidenceIds: validEvidenceIds,
          ownerNodeIds: owners.has(criterion.id) ? [...new Set([...criterion.ownerNodeIds, ...owners.get(criterion.id)!])].slice(0, 64) : criterion.ownerNodeIds,
          updatedAt: update || owners.has(criterion.id) ? now : criterion.updatedAt,
        };
      });
      for (const update of input.criterionUpdates ?? []) {
        if (criterionIds.has(update.criterionId) || rejections.some((rejection) => rejection.criterionId === update.criterionId)) continue;
        rejections.push({
          criterionId: update.criterionId,
          title: '(unknown criterion)',
          requestedStatus: update.status,
          appliedStatus: null,
          rejections: [],
          message: 'The criterion does not exist in the current run; the update was dropped.',
        });
      }
      const evidenceLinks = new Map<string, string[]>();
      for (const criterion of criteria) for (const evidenceId of criterion.evidenceIds) evidenceLinks.set(evidenceId, [...(evidenceLinks.get(evidenceId) ?? []), criterion.id]);
      const evidence = current.evidence.map((item) => evidenceLinks.has(item.id)
        ? { ...item, criterionIds: [...new Set([...item.criterionIds, ...evidenceLinks.get(item.id)!])].slice(0, PERSISTENCE_MAX_CRITERIA) }
        : item);
      const phase = input.phase ?? current.phase;
      let next: PersistenceState = {
        ...current,
        revision: current.revision + 1,
        criteria,
        evidence,
        childAssignments,
        phase,
        blockedReason: input.outcome === 'blocked' ? input.blocker?.trim() || input.summary.trim() : null,
        status: input.outcome === 'blocked' ? 'blocked' : input.outcome === 'completion-candidate' ? 'verifying' : current.status === 'paused' ? 'paused' : 'active',
        executionState: input.outcome === 'completion-candidate' ? 'waiting' : current.executionState,
        updatedAt: now,
      };
      const event = current.status === 'paused' ? 'checkpoint.created'
        : input.outcome === 'blocked' ? 'goal.blocked' : input.outcome === 'completion-candidate' ? 'verification.started' : 'checkpoint.created';
      next = appendPersistenceTimeline(next, event, input.summary, now);
      return next;
    });
    this.clearFailClosedState(sessionId);
    const updated = this.requireState(sessionId);
    const rejectionLines = rejections.map(rejectedTaskLine).join('\n');
    const rejectionBlock = rejections.length === 0
      ? ''
      : `\nSatisfaction was not recorded for ${rejections.length} ${rejections.length === 1 ? 'criterion' : 'criteria'}:\n${rejectionLines}`.slice(0, 6_000);
    const text = updated.status === 'paused'
      ? `Report recorded. The run remains paused until the user resumes it.${rejectionBlock}`
      : input.outcome === 'completion-candidate'
      ? `Completion candidate recorded. Verification will run after the current root turn settles.${rejectionBlock}`
      : input.outcome === 'blocked'
        ? `Run blocked with an explicit reason. The objective remains persisted.${rejectionBlock}`
        : rejections.length === 0
          ? 'Run progress recorded.'
          : `Satisfaction was not recorded for ${rejections.length} ${rejections.length === 1 ? 'criterion' : 'criteria'}:\n${rejectionLines}`.slice(0, 8_000);
    // Read tools return file content, so the model has not yet seen its evidence IDs.
    // Reuse this tool result once after an inspection, without another status call.
    const freshInspection = input.outcome === 'progress' && !input.criterionUpdates?.length && !input.ownerAssignments?.length
      && run.timeline.at(-1)?.revision !== run.revision;
    const references = rejections.length > 0 ? persistenceReferenceUpdate(updated)
      : freshInspection ? persistenceReferenceUpdate(updated, 'progress') : '';
    return { text: text.slice(0, 8_000 - references.length) + references, details: structuredClone(updated), rejections };
  }

  async captureToolWorkspace(sessionId: string, toolCallId: string, toolName: string, stage: 'before' | 'after', result?: unknown): Promise<void> {
    const run = this.stateForSession(sessionId);
    const start = this.toolStarts.get(sessionId)?.get(toolCallId);
    if (!run || !start || isPersistenceTerminal(run.status)) return;
    if (ARTIFACT_READ_TOOLS.has(toolName)) {
      const observation = classifyPersistenceTool(toolName, start.input, '', false);
      if (!artifactReadPath(run.projectPath, toolName, observation?.path)) return;
      if (stage === 'before') start.concurrent = [...(this.toolStarts.get(sessionId)?.values() ?? [])].some((other) => WORKSPACE_TOOLS.has(other.name));
      else {
        const attestation = artifactReadAttestation(result);
        const artifactPath = artifactReadPath(run.projectPath, toolName, attestation?.path);
        if (attestation && artifactPath) start.readback = { ...attestation, path: artifactPath };
      }
    } else if (!WORKSPACE_TOOLS.has(toolName) || (stage === 'before' && toolName !== 'bash')) return;
    start[stage] = await this.progressEngine.capture(run.projectPath);
  }

  private async checkCompletionLoop(run: PersistenceState, missingCheck: boolean): Promise<'warn' | 'stop' | undefined> {
    const { sessionId } = run;
    const pending = () => {
      const runtime = this.host.runtime(sessionId);
      return !runtime || runtime.queuedUserMessages > 0 || runtimeHasDelegatedWork(runtime) || this.executionInhibited(sessionId);
    };
    if (!run.persistence || !this.turnMarkers.has(sessionId) || pending()) {
      this.completionAttempts.delete(sessionId);
      return;
    }
    const key = completionAttemptKey(run, missingCheck);
    const previous = this.completionAttempts.get(sessionId);
    const count = previous?.key === key ? previous.count + 1 : 1;
    this.completionAttempts.set(sessionId, { key, count });
    if (count < 4) return count > 1 ? 'warn' : undefined;
    const reason = missingCheck ? persistenceIssues.check : persistenceIssues.evidence;
    try {
      await this.mutate(sessionId, (current, now) => {
        if (current.id !== run.id || current.revision !== run.revision || current.status !== 'active'
          || pending() || this.completionAttempts.get(sessionId)?.key !== key) throw new PersistenceOperationSuperseded();
        return appendPersistenceTimeline({
          ...transitionPersistence({ ...current, blockedReason: reason }, 'blocked', now),
          revision: current.revision + 1,
          continuation: { ...current.continuation, pending: false, reason },
        }, 'goal.blocked', reason, now);
      });
    } catch (error) {
      if (error instanceof PersistenceOperationSuperseded) return;
      throw error;
    }
    this.scheduler.cancel(run.id);
    return 'stop';
  }

  /** Called after Pi and extensions have observed a tool batch, before the
   * SDK decides to spend another request. End normally so the existing root
   * settlement path commits the blocker and all outstanding evidence. */
  endRepeatingToolLoop(sessionId: string, turn: ToolBatch): boolean {
    const marker = this.turnMarkers.get(sessionId);
    const run = this.stateForSession(sessionId);
    if (!marker || !run?.persistence) return false;
    // A nested tool cannot always terminate its outer Code Mode batch.
    if (run.status === 'blocked' && (run.blockedReason === persistenceIssues.check || run.blockedReason === persistenceIssues.evidence)) return true;
    if (run.status !== 'active' && run.status !== 'verifying') return false;
    const candidate = stalledBatch(turn, run);
    const runtime = this.host.runtime(sessionId);
    if (!candidate || !runtime || runtime.queuedUserMessages || runtimeHasDelegatedWork(runtime)) {
      delete marker.failedBatch;
      return false;
    }
    const previous = marker.failedBatch;
    const count = previous?.hash === candidate.hash && previous.kind === candidate.kind ? previous.count + 1 : 1;
    marker.failedBatch = { ...candidate, count, callId: turn.toolResults.at(-1)!.toolCallId };
    if (count < (candidate.kind === 'poll' ? 4 : 3)) return false;
    marker.stalledIssue = candidate.kind;
    return true;
  }

  /** Only prompt on the matching last tool result. Never put recovery
   * instructions into the stored transcript, or copy a partial tool call. */
  controlRecovery(sessionId: string, callId: string): string | undefined {
    const marker = this.turnMarkers.get(sessionId);
    const batch = marker?.failedBatch;
    if (!batch || batch.callId !== callId || marker?.stalledIssue || batch.kind === 'tool'
      || (batch.kind === 'poll' && batch.count < 2)) return;
    const run = this.stateForSession(sessionId);
    const runtime = this.host.runtime(sessionId);
    if (run?.status !== 'active' || !run.persistence || !runtime || runtime.queuedUserMessages || runtimeHasDelegatedWork(runtime)) return;
    if (batch.kind === 'limit') {
      return 'Output limit. No tools ran in that batch. Send exactly one short tool call, then wait. Do not copy the failed batch.'
        + persistenceReferenceUpdate(run);
    }
    return 'The evidence is unchanged. Stop polling or reporting progress. Do the missing work, finish with current supporting IDs, or explain a concrete blocker.';
  }

  observeSessionEvent(sessionId: string, event: AgentSessionEvent): void {
    const run = this.stateForSession(sessionId);
    if (!run || isPersistenceTerminal(run.status)) return;
    if (event.type === 'agent_start') {
      this.turnMarkers.set(sessionId, { toolCount: 0, meaningful: false, novelInvestigation: false, latestAssistantText: '' });
      // Slider launches have already committed the running lease. Rewriting
      // it here races Home's final storage check before the provider call.
      if (run.persistence && run.executionState === 'running-root' && !run.continuation.pending) return;
      void this.mutate(sessionId, (current, now) => ({ ...current, revision: current.revision + 1, executionState: 'running-root', continuation: { ...current.continuation, pending: false }, updatedAt: now }), false).catch(() => undefined);
      return;
    }
    if (event.type === 'message_start' && event.message.role === 'user') {
      const marker = this.turnMarkers.get(sessionId);
      if (marker) delete marker.failedBatch;
      // Delivery may follow admission much later. Fence in-flight verification
      // synchronously, without persisting the same user update a second time.
      this.invalidateUserInput(sessionId);
      return;
    }
    if (event.type === 'tool_execution_start') {
      const map = this.toolStarts.get(sessionId) ?? new Map<string, ToolStart>();
      const start: ToolStart = { name: event.toolName, input: safeSerialized(event.args) };
      if (WORKSPACE_TOOLS.has(start.name)) {
        if (this.completionFences.has(sessionId)) this.completionFenceConflicts.set(sessionId, 'Workspace work started during the completion gate.');
        for (const other of map.values()) {
          if (WORKSPACE_TOOLS.has(other.name)) start.concurrent = other.concurrent = true;
          else if (ARTIFACT_READ_TOOLS.has(other.name)) other.concurrent = true;
        }
      }
      map.set(event.toolCallId, start);
      while (map.size > MAX_TRACKED_TOOL_STARTS) map.delete(map.keys().next().value!);
      this.toolStarts.set(sessionId, map);
      const marker = this.turnMarkers.get(sessionId);
      if (marker) marker.usedTool = true;
      if (marker && !event.toolName.startsWith('persistence_')) marker.toolCount += 1;
      return;
    }
    if (event.type === 'tool_execution_end') {
      const start = this.toolStarts.get(sessionId)?.get(event.toolCallId);
      this.toolStarts.get(sessionId)?.delete(event.toolCallId);
      const observation = classifyPersistenceTool(event.toolName, start?.input ?? '', resultText(event.result), event.isError);
      const passiveBash = observation?.command && isReadOnlyWorkspaceCommand(observation.command) && !start?.concurrent && stableWorkspaceCapture(start?.before, start?.after);
      const unclassifiedWrite = event.toolName === 'computer' || (event.toolName === 'bash' && !observation?.verification && !passiveBash);
      if (!observation && !start?.after && !unclassifiedWrite) return;
      const evidence = observation ? evidenceFromObservation(run, observation) : null;
      const buffered = this.observationBuffers.get(run.id)?.items ?? [];
      // Re-running the same passing test on an unchanged workspace is not
      // progress, even when its output includes a different wall clock time.
      const repeats = (item: PersistenceEvidence) => item.current && (item.fingerprint === evidence?.fingerprint
        || (observation?.verification && item.command === evidence?.command && item.kind === evidence?.kind && item.exitCode === 0));
      const novel = evidence && !run.evidence.some(repeats) && !buffered.some((item) => item.evidence && repeats(item.evidence));
      const readback = observation?.exitCode === 0 ? start?.readback : undefined;
      const item = { evidence, observation, before: start?.before, after: start?.after, concurrent: start?.concurrent, readback, unclassifiedWrite };
      this.bufferObservation(run, item);
      const marker = this.turnMarkers.get(sessionId);
      if (marker) {
        delete marker.documentRead;
        if (run.persistence && evidence && readback && item.after && !verificationCaptureIssue(item)
          && item.after.fingerprint !== run.progress.baselineWorkspaceFingerprint) {
          const changed = documentChanges(run.progress.artifactBaseline, item.after).documents;
          if (changed?.length === 1 && changed[0] === readback.path) {
            marker.documentRead = { callId: event.toolCallId, evidenceId: evidence.id };
          }
        }
        if ((novel && observation?.meaningful && (!observation.verification || !verificationCaptureIssue(item)))
          || (workspaceAvailable(item.after) && item.after.fingerprint !== run.progress.latestWorkspaceFingerprint)) marker.meaningful = true;
        if (novel && observation?.investigation) marker.novelInvestigation = true;
      }
      if (item.after || observation?.kind === 'file' || observation?.verification || item.unclassifiedWrite) void this.flushObservations(sessionId).catch(() => undefined);
      return;
    }
    if (event.type === 'message_end' && event.message.role === 'assistant') {
      const marker = this.turnMarkers.get(sessionId);
      if (marker) {
        marker.latestAssistantText = resultText(event.message).slice(0, 8_000);
        // Pi may retry inside a turn. Only its final outcome matters, and
        // provider error bodies must never be copied into durable state.
        const { stopReason, errorMessage } = event.message;
        marker.answered = stopReason === 'stop' && Boolean(marker.latestAssistantText.trim());
        marker.interruption = stopReason === 'aborted' ? 'aborted'
          : stopReason !== 'error' ? undefined
          : /quota|rate.?limit|credits?|usage.?limit|\b429\b/iu.test(errorMessage ?? '') ? 'usage' : 'provider';
      }
      return;
    }
    if (event.type === 'agent_settled') {
      void this.onRootSettled(sessionId).catch((error: unknown) => { void this.blockAfterRootSettlementFailure(sessionId, error); });
      return;
    }
    if (event.type === 'compaction_end' && !event.aborted && !event.errorMessage && run.status === 'active') {
      const marker = this.turnMarkers.get(sessionId);
      if (marker) marker.answered = false; // The previous answer may no longer be in context.
      this.schedule(run, 'compaction-complete');
    }
  }

  /** Only the request immediately following this read may use its IDs. Join
   * the existing save. Never start a new check or trust tool output as proof. */
  async documentReview(sessionId: string, callId: string): Promise<string | undefined> {
    const read = this.turnMarkers.get(sessionId)?.documentRead;
    if (!read || read.callId !== callId) return;
    await this.flushObservations(sessionId);
    const run = this.stateForSession(sessionId);
    if (this.turnMarkers.get(sessionId)?.documentRead !== read || run?.evidence.at(-1)?.id !== read.evidenceId) return;
    const runtime = this.host.runtime(sessionId);
    if (!runtime || runtime.queuedUserMessages || runtimeHasDelegatedWork(runtime)) return;
    return persistenceDocumentReview(run);
  }

  observedRunId(sessionId: string): string | undefined {
    const run = this.stateForSession(sessionId);
    return run && !isPersistenceTerminal(run.status) ? run.id : undefined;
  }

  observesChildren(sessionId: string): boolean {
    return this.observedRunId(sessionId) !== undefined;
  }

  syncChildren(sessionId: string, children: PersistenceRuntimeChild[]): void {
    const run = this.stateForSession(sessionId);
    if (!run || isPersistenceTerminal(run.status)) return;
    const assignedNodeIds = new Set(run.childAssignments.map((assignment) => assignment.nodeId));
    const relevantChildren = children.filter((child) => assignedNodeIds.has(child.nodeId)
      || (child.startedAt !== null && child.startedAt >= run.createdAt)
      || ((child.status === 'pending' || child.status === 'running') && child.endedAt === null));
    // Completion fence: a new active child arriving during the atomic completion
    // gate must reject that completion rather than mutate a completed run. We
    // detect it here and record a conflict the completion guard reads after its
    // durable save, then skip this sync entirely.
    if (this.completionFences.has(sessionId)) {
      const knownActive = new Set(run.childAssignments.filter((assignment) => assignment.status === 'running' || assignment.status === 'pending').map((assignment) => assignment.nodeId));
      const newActiveChild = relevantChildren.some((child) => (child.status === 'pending' || child.status === 'running') && !knownActive.has(child.nodeId));
      if (newActiveChild) this.completionFenceConflicts.set(sessionId, 'A new child task started during the completion gate.');
      return;
    }
    const previewAssignments = relevantChildren.slice(0, PERSISTENCE_MAX_ASSIGNMENTS).map((child) => assignmentFromChild(run, child));
    const incomingFingerprints = relevantChildren.flatMap((child) => child.observations.map((observation) => childEvidenceFingerprint(run.id, child.nodeId, observation.key)));
    const retainedFingerprints = new Set(run.evidence.flatMap((item) => item.fingerprint ? [item.fingerprint] : []));
    const previewRuntime = this.host.runtime(sessionId);
    const previewHasDelegatedWork = previewAssignments.some((assignment) => assignment.status === 'running' || assignment.status === 'pending')
      || activeWorkflowCount(previewRuntime) > 0;
    const previewExecutionState: PersistenceState['executionState'] = run.executionState === 'running-root'
      ? 'running-root'
      : previewHasDelegatedWork
        ? 'running-children'
        : run.executionState === 'running-children' || run.executionState === 'waiting'
          ? 'idle'
          : run.executionState;
    if (isDeepStrictEqual(run.childAssignments, previewAssignments)
      && incomingFingerprints.every((fingerprint) => retainedFingerprints.has(fingerprint))
      && run.executionState === previewExecutionState) return;

    void this.mutate(sessionId, (current, now) => {
      if (current.id !== run.id || isPersistenceTerminal(current.status)) throw new PersistenceOperationSuperseded();
      let evidence = current.evidence;
      const evidenceByFingerprint = new Map(evidence.flatMap((item) => item.fingerprint ? [[item.fingerprint, item] as const] : []));
      let addedEvidence = 0;
      let unclassifiedWrite = false;
      const nextAssignments = relevantChildren.slice(0, PERSISTENCE_MAX_ASSIGNMENTS).map((child) => {
        let assignment = assignmentFromChild(current, child);
        const linkedEvidenceIds = [...assignment.evidenceIds];
        for (const observation of child.observations.slice(-32)) {
          const fingerprint = childEvidenceFingerprint(current.id, child.nodeId, observation.key);
          const existing = evidenceByFingerprint.get(fingerprint);
          if (existing) {
            const criterionIds = [...new Set([...existing.criterionIds, ...assignment.criterionIds])].slice(0, PERSISTENCE_MAX_CRITERIA);
            if (criterionIds.length !== existing.criterionIds.length) {
              const updated = { ...existing, criterionIds };
              evidence = evidence.map((item) => item.id === existing.id ? updated : item);
              evidenceByFingerprint.set(fingerprint, updated);
            }
            linkedEvidenceIds.push(existing.id);
            continue;
          }
          const item = evidenceFromChildObservation(current, child, assignment, observation, fingerprint);
          if (observation.unclassifiedWrite || (observation.kind === 'file' && observation.exitCode === 0)) {
            unclassifiedWrite = true;
            evidence = evidence.map((entry) => staleVerification(entry, now, 'child-write'));
          }
          evidence = appendEvidence(evidence, item);
          evidenceByFingerprint.set(fingerprint, item);
          linkedEvidenceIds.push(item.id);
          addedEvidence += 1;
        }
        assignment = { ...assignment, evidenceIds: [...new Set(linkedEvidenceIds)].slice(-64) };
        return assignment;
      });
      const evidenceById = new Map(evidence.filter(isPersistenceCriterionEvidence).map((item) => [item.id, item]));
      const criteria = current.criteria.map((criterion) => {
        const owners = nextAssignments.filter((assignment) => assignment.criterionIds.includes(criterion.id));
        const linkedEvidenceIds = owners.flatMap((assignment) => assignment.evidenceIds).filter((id) => evidenceById.has(id));
        if (!owners.length && !linkedEvidenceIds.length) return criterion;
        return {
          ...criterion,
          ownerNodeIds: [...new Set([...criterion.ownerNodeIds, ...owners.map((assignment) => assignment.nodeId)])].slice(0, 64),
          evidenceIds: [...new Set([...criterion.evidenceIds, ...linkedEvidenceIds])].slice(-64),
          updatedAt: now,
        };
      });
      const criterionLinks = new Map<string, string[]>();
      for (const criterion of criteria) for (const evidenceId of criterion.evidenceIds) criterionLinks.set(evidenceId, [...(criterionLinks.get(evidenceId) ?? []), criterion.id]);
      evidence = evidence.map((item) => criterionLinks.has(item.id)
        ? { ...item, criterionIds: [...new Set([...item.criterionIds, ...criterionLinks.get(item.id)!])].slice(0, PERSISTENCE_MAX_CRITERIA) }
        : item);
      const hasActiveChildren = nextAssignments.some((assignment) => assignment.status === 'running' || assignment.status === 'pending');
      const runtime = this.host.runtime(sessionId);
      const hasDelegatedWork = hasActiveChildren || activeWorkflowCount(runtime) > 0;
      const executionState: PersistenceState['executionState'] = current.executionState === 'running-root'
        ? 'running-root'
        : hasDelegatedWork
          ? 'running-children'
          : current.executionState === 'running-children' || current.executionState === 'waiting'
            ? 'idle'
            : current.executionState;
      let next: PersistenceState = {
        ...current,
        revision: current.revision + 1,
        childAssignments: nextAssignments,
        criteria,
        evidence,
        executionState,
        tokensUsed: runtime ? Math.max(0, runtime.tokensUsed - current.tokenBaseline) : current.tokensUsed,
        elapsedMs: elapsed(current, now),
        progress: addedEvidence > 0 ? {
          ...current.progress,
          ...(unclassifiedWrite ? { unclassifiedFileWrite: true as const } : {}),
          latestEvidenceAt: now,
          latestMeaningfulProgressAt: now,
        } : current.progress,
        updatedAt: now,
      };
      next = appendPersistenceTimeline(next, addedEvidence > 0 ? 'evidence.added' : 'assignment.updated', addedEvidence > 0
        ? `${addedEvidence} child evidence ${addedEvidence === 1 ? 'record' : 'records'} reconciled.`
        : 'Agent assignments reconciled.', now);
      return next;
    }).then(() => {
      const current = this.stateForSession(sessionId);
      const runtime = this.host.runtime(sessionId);
      const hasActiveChildren = current?.childAssignments.some((assignment) => assignment.status === 'running' || assignment.status === 'pending');
      if (current?.id !== run.id || activeWorkflowCount(runtime) > 0) return;
      if (current?.status === 'active' && !hasActiveChildren && current.executionState === 'idle') this.schedule(current, 'children-settled');
      else if (current?.status === 'verifying' && !hasActiveChildren && current.executionState === 'idle' && runtime?.idle) void this.verify(sessionId).catch(() => undefined);
    }).catch(() => undefined);
  }

  async dispose(): Promise<void> {
    for (const buffer of this.observationBuffers.values()) clearTimeout(buffer.timer);
    await Promise.allSettled([...this.sessionKeys.keys()].map((sessionId) => this.flushObservations(sessionId)));
    await Promise.allSettled([...this.verificationRuns.values()]);
    this.observationBuffers.clear();
    this.verificationRuns.clear();
    this.failClosedStates.clear();
    this.controlPersistenceInhibitions.clear();
    this.scheduler.dispose();
    this.loadedBindings.clear();
    this.states.clear();
    this.sessionKeys.clear();
    this.toolStarts.clear();
    this.turnMarkers.clear();
    this.completionAttempts.clear();
    this.artifactChecks.clear();
  }

  private async onRootSettled(sessionId: string): Promise<void> {
    if (this.executionInhibited(sessionId)) {
      this.turnMarkers.delete(sessionId);
      return;
    }
    await this.flushObservations(sessionId);
    const marker: TurnMarker = this.turnMarkers.get(sessionId) ?? { toolCount: 0, meaningful: false, novelInvestigation: false, latestAssistantText: '' };
    this.turnMarkers.delete(sessionId);
    await this.serialize(sessionId, async () => {
      const run = this.requireState(sessionId);
      if (isPersistenceTerminal(run.status)) return;
      const runtime = this.host.runtime(sessionId);
      const workspace = await this.progressEngine.capture(run.projectPath);
      const now = Date.now();
      const workspaceChanged = workspaceAvailable(workspace) && workspace.fingerprint !== run.progress.latestWorkspaceFingerprint;
      const evidence = reconcileWorkspaceEvidence(run, workspace, now);
      const researchProgress = persistenceResearchProgress(run, marker.latestAssistantText, marker.novelInvestigation);
      let meaningful = marker.meaningful || workspaceChanged || researchProgress;
      const overlap = marker.latestAssistantText ? persistenceScopeOverlap(run.objective, marker.latestAssistantText) : 1;
      if (marker.latestAssistantText && overlap < 0.04 && marker.toolCount === 0) meaningful = false;
      const planningOnly = marker.toolCount === 0 && !workspaceChanged;
      const waiting = runtimeHasDelegatedWork(runtime) || !!runtime?.queuedUserMessages;
      const stalled = !waiting && !meaningful && (run.status === 'active' || run.status === 'verifying');
      let next: PersistenceState = {
        ...run,
        revision: run.revision + 1,
        executionState: runtimeHasDelegatedWork(runtime) ? 'running-children' : 'idle',
        evidence,
        tokensUsed: runtime ? Math.max(0, runtime.tokensUsed - run.tokenBaseline) : run.tokensUsed,
        elapsedMs: elapsed(run, now),
        continuation: { ...run.continuation, pending: false, lastSettledAt: now, reason: null },
        progress: {
          ...run.progress,
          meaningfulTurnCount: run.progress.meaningfulTurnCount + (meaningful ? 1 : 0),
          noProgressTurnCount: stalled ? run.progress.noProgressTurnCount + 1 : 0,
          emptyTurnCount: stalled && run.status === 'active' && !marker.usedTool && !marker.latestAssistantText.trim()
            ? (run.progress.emptyTurnCount ?? 0) + 1 : 0,
          planningOnlyTurnCount: planningOnly ? run.progress.planningOnlyTurnCount + 1 : 0,
          changedFileCount: workspace.changedFileCount,
          latestWorkspaceFingerprint: workspace.fingerprint,
          latestEvidenceAt: evidence.at(-1)?.timestamp ?? run.progress.latestEvidenceAt,
          latestMeaningfulProgressAt: meaningful ? now : run.progress.latestMeaningfulProgressAt,
        },
        updatedAt: now,
      };
      next = appendPersistenceTimeline(next, 'continuation.settled', meaningful ? 'Root turn settled with observable progress.' : 'Root turn settled without observable progress.', now);
      if ((marker.interruption || marker.stalledIssue) && (next.status === 'active' || next.status === 'verifying')) {
        const reason = marker.stalledIssue ? persistenceIssues[marker.stalledIssue]
          : marker.interruption === 'aborted' ? persistenceIssues.aborted
          : marker.interruption === 'usage' ? 'Provider usage limit reached. Resume when capacity is available.'
          : persistenceIssues.provider;
        const status = marker.interruption === 'usage' && next.status === 'active' ? 'usage-limited' : 'blocked';
        next = appendPersistenceTimeline({ ...transitionPersistence(next, status, now), blockedReason: reason }, 'goal.blocked', reason, now);
      }
      await this.commit(next, run.revision);
    });
    const current = this.stateForSession(sessionId);
    if (!current || isPersistenceTerminal(current.status) || current.status === 'paused' || current.status === 'blocked') return;
    if (current.status === 'verifying') {
      const runtime = this.host.runtime(sessionId);
      if (runtimeHasDelegatedWork(runtime)) {
        if ((runtime?.activeChildren ?? 0) > 0) this.syncChildren(sessionId, runtime!.children);
        return;
      }
      await this.verify(sessionId);
      return;
    }
    if (activeWorkflowCount(this.host.runtime(sessionId)) > 0) return;
    this.schedule(current, 'root-settled', marker.answered);
  }

  private deterministicVerification(run: PersistenceState): ReturnType<typeof deterministicVerification> {
    const check = this.artifactChecks.get(run.id);
    return deterministicVerification(run, check?.fingerprint === run.progress.latestWorkspaceFingerprint ? check.changes : null);
  }

  private async blockForUnavailableVerification(expected: PersistenceState): Promise<string | null> {
    const blocker = (run: PersistenceState): string | null => {
      if (run.progress.latestWorkspaceFingerprint === UNAVAILABLE_WORKSPACE_FINGERPRINT) return WORKSPACE_VERIFICATION_BLOCKER;
      const verification = this.deterministicVerification(run);
      if (verification.pdfBlocker) return verification.pdfBlocker;
      if (!verification.needsVerificationCommand) return null;
      const runtime = this.host.runtime(run.sessionId);
      if (runtime && !(runtime.canRunBash ?? runtime.permissionLevel === 'full-access')) return SHELL_VERIFICATION_BLOCKER;
      // This checkpoint can be healthy again even if an earlier check
      // lacked a snapshot. Let the model run that check with fresh captures.
      return null;
    };
    const reason = blocker(expected);
    if (!reason) return null;
    try {
      await this.mutate(expected.sessionId, (run, now) => {
        if (run.id !== expected.id || (run.status !== 'active' && run.status !== 'verifying') || blocker(run) !== reason) throw new PersistenceOperationSuperseded();
        return appendPersistenceTimeline({
          ...transitionPersistence({ ...run, blockedReason: reason }, 'blocked', now),
          revision: run.revision + 1,
          continuation: { ...run.continuation, pending: false, reason },
        }, 'goal.blocked', reason, now);
      });
    } catch (error) {
      if (error instanceof PersistenceOperationSuperseded) return null;
      throw error;
    }
    this.scheduler.cancel(expected.id);
    return reason;
  }

  private inhibitAfterControlPersistenceFailure(sessionId: string, action: 'pause' | 'cancellation', error: unknown): void {
    const latest = this.stateForSession(sessionId);
    if (!latest || (latest.status !== 'active' && latest.status !== 'verifying')) return;
    this.scheduler.cancel(latest.id);
    const diagnostic = redactPersistenceDiagnostic(errorMessage(error)).trim() || 'Unknown persistence failure.';
    const reason = `Persistence ${action} could not be persisted: ${diagnostic} Automatic execution is inhibited until an explicit resume succeeds.`.slice(0, 4_000);
    const now = Date.now();
    const blocked = transitionPersistence({ ...latest, blockedReason: reason }, 'blocked', now);
    const failClosed = persistenceStateSchema.parse(normalizeRunReferences(appendPersistenceTimeline({
      ...blocked,
      executionState: 'idle',
      continuation: { ...latest.continuation, pending: false, reason: 'Runtime interruption failed to persist; explicit resume is required.' },
      failure: { code: 'PERSISTENCE_CONTROL_PERSISTENCE_FAILED', message: reason, retryable: true },
    }, 'goal.blocked', reason, now)));
    this.failClosedStates.set(sessionId, failClosed);
    this.controlPersistenceInhibitions.add(sessionId);
    try { this.host.persistSessionEvent(sessionId, failClosed); } catch { /* Best-effort volatile inhibition checkpoint. */ }
    try { this.emitPersistenceEvent(snapshotEvent(failClosed)); } catch { /* Runtime reads still expose the blocked projection. */ }
  }

  private async blockAfterRootSettlementFailure(sessionId: string, error: unknown): Promise<void> {
    const current = this.stateForSession(sessionId);
    if (!current || (current.status !== 'active' && current.status !== 'verifying')) return;
    const diagnostic = redactPersistenceDiagnostic(errorMessage(error)).trim() || 'Unknown settlement failure.';
    const reason = `Persistence stopped safely because the root turn could not be settled: ${diagnostic}`.slice(0, 4_000);
    this.scheduler.cancel(current.id);
    try {
      await this.mutate(sessionId, (run, now) => {
        if (run.status !== 'active' && run.status !== 'verifying') throw new PersistenceOperationSuperseded();
        const blocked = transitionPersistence({ ...run, blockedReason: reason }, 'blocked', now);
        return appendPersistenceTimeline({
          ...blocked,
          revision: run.revision + 1,
          executionState: 'idle',
          continuation: { ...run.continuation, pending: false, reason: 'Root settlement failed; review the blocker before resuming.' },
          failure: { code: 'PERSISTENCE_SETTLEMENT_FAILED', message: reason, retryable: true },
        }, 'goal.blocked', reason, now);
      });
    } catch (recoveryError) {
      // Persistence may itself be the failed dependency. Publish a validated,
      // process-local blocked projection so the UI and lifecycle fail closed
      // even though the durable snapshot must be retried on resume/rebind.
      const latest = this.stateForSession(sessionId);
      if (!latest) return;
      if (latest.status === 'blocked' || isPersistenceTerminal(latest.status)) {
        try { this.emitPersistenceEvent(snapshotEvent(latest)); } catch { /* The authoritative state is already non-runnable. */ }
        return;
      }
      if (latest.status !== 'active' && latest.status !== 'verifying') return;
      const recoveryDiagnostic = redactPersistenceDiagnostic(errorMessage(recoveryError)).trim() || 'Unknown persistence failure.';
      const failClosedReason = `${reason} Recovery could not be persisted: ${recoveryDiagnostic}`.slice(0, 4_000);
      const now = Date.now();
      const blocked = transitionPersistence({ ...latest, blockedReason: failClosedReason }, 'blocked', now);
      const failClosed = persistenceStateSchema.parse(normalizeRunReferences(appendPersistenceTimeline({
        ...blocked,
        executionState: 'idle',
        continuation: { ...latest.continuation, pending: false, reason: 'Root settlement failed; retry by resuming or rebinding the session.' },
        failure: { code: 'PERSISTENCE_SETTLEMENT_FAILED', message: failClosedReason, retryable: true },
      }, 'goal.blocked', failClosedReason, now)));
      this.failClosedStates.set(sessionId, failClosed);
      try { this.host.persistSessionEvent(sessionId, failClosed); } catch { /* Best-effort session checkpoint. */ }
      try { this.emitPersistenceEvent(snapshotEvent(failClosed)); } catch { /* Runtime reads still expose the blocked projection. */ }
    }
  }

  private async checkpoint(sessionId: string, summary: string): Promise<void> {
    await this.flushObservations(sessionId);
    await this.serialize(sessionId, async () => {
      const run = this.requireState(sessionId);
      const workspace = await this.progressEngine.capture(run.projectPath);
      this.artifactChecks.set(run.id, { fingerprint: workspace.fingerprint, changes: documentChanges(run.progress.artifactBaseline, workspace) });
      const runtime = this.host.runtime(sessionId);
      const now = Date.now();
      const evidence = reconcileWorkspaceEvidence(run, workspace, now);
      const next = appendPersistenceTimeline({
        ...run,
        revision: run.revision + 1,
        evidence,
        tokensUsed: runtime ? Math.max(0, runtime.tokensUsed - run.tokenBaseline) : run.tokensUsed,
        elapsedMs: elapsed(run, now),
        progress: {
          ...run.progress,
          changedFileCount: workspace.changedFileCount,
          latestWorkspaceFingerprint: workspace.fingerprint,
          latestEvidenceAt: evidence.at(-1)?.timestamp ?? run.progress.latestEvidenceAt,
        },
        updatedAt: now,
      }, 'checkpoint.created', summary, now);
      await this.commit(next, run.revision);
    });
  }

  private async reactivateFromRejectedCompletion(
    sessionId: string,
    current: PersistenceState,
    reasonText: string,
    workspace?: WorkspaceSnapshot,
  ): Promise<PersistenceState> {
    if (current.status !== 'verifying') return current;
    try {
      await this.mutate(sessionId, (run, now) => {
        if (run.id !== current.id || run.status !== 'verifying') throw new PersistenceOperationSuperseded();
        const evidence = workspace ? reconcileWorkspaceEvidence(run, workspace, now) : run.evidence;
        return appendPersistenceTimeline({
          ...transitionPersistence(run, 'active', now),
          revision: run.revision + 1,
          phase: run.phase === 'verification' ? 'implementation' : run.phase,
          executionState: runtimeHasDelegatedWork(this.host.runtime(sessionId)) ? 'running-children' : 'idle',
          blockedReason: null,
          failure: null,
          evidence: evidence.map((item) => item.kind === 'verification' ? { ...item, current: false } : item),
          progress: workspace ? { ...run.progress, changedFileCount: workspace.changedFileCount, latestWorkspaceFingerprint: workspace.fingerprint, latestEvidenceAt: evidence.at(-1)?.timestamp ?? run.progress.latestEvidenceAt } : run.progress,
          continuation: { ...run.continuation, pending: false, reason: reasonText.slice(0, 1_000) },
          updatedAt: now,
        }, 'verification.failed', 'Completion request left the verifying state and returned to active work.', now);
      });
    } catch { /* a concurrent mutation already moved the run forward */ }
    return this.requireState(sessionId);
  }

  private verify(sessionId: string): Promise<void> {
    if (this.executionInhibited(sessionId)) return Promise.resolve();
    const running = this.verificationRuns.get(sessionId);
    if (running) return running;
    const verification = this.performVerification(sessionId);
    this.verificationRuns.set(sessionId, verification);
    void verification.finally(() => {
      if (this.verificationRuns.get(sessionId) === verification) this.verificationRuns.delete(sessionId);
    }).catch(() => undefined);
    return verification;
  }

  private async performVerification(sessionId: string): Promise<void> {
    const expectedStatus = 'verifying';
    await this.checkpoint(sessionId, 'Completion evidence reconciled before verification.');
    let run = this.requireState(sessionId);
    if (run.status !== expectedStatus) return;
    const admission = this.host.runtime(sessionId);
    if (admission && (!admission.idle || admission.streaming || admission.queuedUserMessages > 0 || runtimeHasDelegatedWork(admission))) return;
    const inputEpoch = this.userInputEpochs.get(sessionId) ?? 0;
    const criterionScope = (state: PersistenceState) => state.criteria.map(({ id, title, description, required, status }) => ({ id, title, description, required, status }));
    const deterministic = this.deterministicVerification(run);
    if (await this.blockForUnavailableVerification(run)) return;
    let verification: PersistenceVerificationResult | null = null;
    let verifierFailure: string | null = null;
    let inputRequired: string | null = null;
    if (deterministic.pass) {
      try { verification = await this.host.verifyRun(sessionId, persistenceVerificationPrompt(run)); }
      catch (error) {
        if (error instanceof PersistenceVerificationRequiresInput) inputRequired = error.message.slice(0, 4_000);
        verifierFailure = inputRequired ?? `Independent verifier unavailable: ${redactPersistenceDiagnostic(errorMessage(error))}`.slice(0, 4_000);
        deterministic.findings.push(verifierFailure);
      }
    }
    if (verification?.infrastructureFailure === 'timeout') verifierFailure = 'Independent verifier timed out. Retry verification.';
    else if (verification?.infrastructureFailure === 'unavailable') verifierFailure = 'Independent verifier unavailable. Retry verification.';
    const reportPass = deterministic.findings.length === 0 && verification?.verdict === 'pass';
    const report = verification?.report ?? deterministic.findings.join('\n');
    const latest = this.stateForSession(sessionId);
    if (this.executionInhibited(sessionId) || !latest || latest.id !== run.id || latest.status !== expectedStatus) return;
    const workspace = await this.progressEngine.capture(run.projectPath);
    const verificationInputsChanged = (current: PersistenceState): boolean => (this.userInputEpochs.get(sessionId) ?? 0) !== inputEpoch
      || current.objective !== run.objective
      || current.verificationLevel !== run.verificationLevel
      || JSON.stringify(criterionScope(current)) !== JSON.stringify(criterionScope(run))
      || JSON.stringify(current.steering) !== JSON.stringify(run.steering)
      || workspace.fingerprint !== run.progress.latestWorkspaceFingerprint
      || (reportPass && !this.deterministicVerification(current).pass);
    const latestRuntime = this.host.runtime(sessionId);
    if (verificationInputsChanged(latest) || (latestRuntime?.queuedUserMessages ?? 0) > 0 || latestRuntime?.streaming || runtimeHasDelegatedWork(latestRuntime)) {
      await this.reactivateFromRejectedCompletion(sessionId, latest, 'User work or completion evidence changed during verification. Recheck the current run.', workspace);
      return;
    }
    if (this.completionFences.has(sessionId)) return;
    const guard = reportPass ? this.completionGuard(run, () => verificationInputsChanged(this.requireState(sessionId)) ? 'Verification inputs changed.' : null) : undefined;
    if (guard) {
      this.completionFences.add(sessionId);
      this.completionFenceConflicts.delete(sessionId);
    }
    try { await this.mutate(sessionId, (current, now) => {
      if (current.id !== run.id || current.status !== expectedStatus) throw new PersistenceOperationSuperseded();
      const commitRuntime = this.host.runtime(sessionId);
      if (verificationInputsChanged(current) || (commitRuntime?.queuedUserMessages ?? 0) > 0 || commitRuntime?.streaming || runtimeHasDelegatedWork(commitRuntime)) throw new PersistenceOperationSuperseded();
      const criterionIds = current.criteria.filter((criterion) => criterion.required && criterion.status !== 'waived').map((criterion) => criterion.id);
      const verifierEvidence: PersistenceEvidence = {
        id: `evidence-${randomUUID()}`,
        kind: 'verification',
        title: reportPass ? 'Independent completion gate passed' : verifierFailure ? 'Independent completion review unavailable' : 'Completion gate returned follow-up work',
        summary: report.slice(0, 8_000),
        criterionIds,
        source: verification ? 'verifier' : 'runtime',
        timestamp: now,
        current: true,
        ...(verification?.nodeId ? { path: verification.nodeId } : {}),
      };
      const runtime = this.host.runtime(sessionId);
      const accounting = {
        elapsedMs: elapsed(current, now),
        tokensUsed: runtime ? Math.max(0, runtime.tokensUsed - current.tokenBaseline) : current.tokensUsed,
        progress: { ...current.progress, latestEvidenceAt: now },
      };
      if (reportPass) {
        const supportingIds = current.evidence.filter(isPersistenceCriterionEvidence).map((evidence) => evidence.id);
        const criteria = current.criteria.map((criterion) => criterion.required && criterion.status !== 'waived'
          ? {
              ...criterion,
              status: 'satisfied' as const,
              evidenceIds: [...new Set([
                ...criterion.evidenceIds,
                ...(isControlPlaneVerificationCriterion(criterion) ? supportingIds.slice(-1) : []),
                verifierEvidence.id,
              ])].slice(-64),
              updatedAt: now,
            }
          : criterion);
        const evidence = appendCompletionEvidence(current.evidence, verifierEvidence, criteria);
        const completed = transitionPersistence({ ...current, status: 'verifying', ...accounting, evidence, criteria }, 'completed', now);
        const verified = appendPersistenceTimeline({ ...completed, revision: current.revision + 1, phase: 'handoff', executionState: 'idle' }, 'verification.passed', 'All required criteria passed the completion gate.', now);
        return appendPersistenceTimeline(verified, 'goal.completed', 'Persistence completed after independent verification.', now);
      }
      const evidence = appendEvidence(current.evidence, verifierEvidence);
      if (inputRequired) {
        const blocked = transitionPersistence({ ...current, ...accounting, evidence }, 'blocked', now);
        return appendPersistenceTimeline({ ...blocked, revision: current.revision + 1, executionState: 'idle',
          blockedReason: inputRequired, continuation: { ...current.continuation, pending: false, reason: null } },
        'goal.blocked', inputRequired, now);
      }
      if (verifierFailure) {
        const active = transitionPersistence({ ...current, ...accounting, evidence }, 'active', now);
        return appendPersistenceTimeline({
          ...active,
          revision: current.revision + 1,
          phase: 'validation',
          executionState: 'idle',
          blockedReason: null,
          failure: null,
          continuation: { ...current.continuation, pending: false, reason: verifierFailure },
        }, 'verification.failed', `${verifierFailure} Persistence remains active and will retry without showing a work blocker.`, now);
      }
      const findings = [...deterministic.findings, ...parseVerificationFindings(report)].filter(Boolean).slice(0, 8);
      // BUG 1 (recursion base case): findings must NEVER become new required
      // criteria. Converting them into follow-up criteria spawned nested
      // "Attach current non-verifier evidence to required criterion: <title>."
      // tasks that could not pass Gate A (they linked only verifier evidence)
      // and made the run unrecoverable. Findings collapse back onto the
      // original criteria: they are carried on the verification evidence
      // (rendered in the next capsule), in the continuation note, and in the
      // timeline event. The criteria list stays untouched and the run returns
      // to an idle, continuable state.
      const active = transitionPersistence({ ...current, ...accounting, evidence }, 'active', now);
      const summary = findings.length === 0
        ? 'Completion gate failed; findings returned to active execution.'
        : `Completion gate failed. Next work: ${findings.join(' | ')}`.slice(0, 1_000);
      return appendPersistenceTimeline({
        ...active,
        revision: current.revision + 1,
        phase: deterministic.needsVerificationCommand ? 'validation' : 'implementation',
        executionState: 'idle',
        continuation: { ...active.continuation, pending: false, reason: summary.slice(0, 1_000) },
      }, 'verification.failed', summary, now);
    }, true, guard); } catch (error) {
      if (error instanceof PersistenceOperationSuperseded) return;
      if (!(error instanceof PersistenceCompletionRejected)) throw error;
    } finally {
      if (guard) {
        this.completionFences.delete(sessionId);
        this.completionFenceConflicts.delete(sessionId);
      }
    }
    const recorded = this.requireState(sessionId);
    if (verification?.nodeId && recorded.id === run.id
      && recorded.evidence.some(item => item.source === 'verifier' && item.path === verification.nodeId)) {
      // Only a published receipt owns this reviewer's handoff. A failed
      // save or a superseded check leaves its work available for review.
      await verification.onEvidenceSaved?.();
    }
    run = this.requireState(sessionId);
    if (run.status === 'active') this.schedule(run, 'verification-failed');
  }

  reconcileRuntime(sessionId: string): void {
    const run = this.stateForSession(sessionId);
    const runtime = this.host.runtime(sessionId);
    if (!this.executionInhibited(sessionId) && run?.status === 'active' && run.executionState === 'idle' && runtime?.idle && !runtime.streaming && runtime.queuedUserMessages === 0 && !runtimeHasDelegatedWork(runtime)) {
      this.schedule(run, 'runtime-ready');
    }
  }

  private schedule(run: PersistenceState, reason: string, afterReply = false): void {
    if (run.status !== 'active' || this.executionInhibited(run.sessionId) || activeWorkflowCount(this.host.runtime(run.sessionId)) > 0) return;
    this.scheduler.schedule({ goalId: run.id, expectedRevision: run.revision, reason }, (request) => this.maybeContinue(run.sessionId, request.expectedRevision, request.reason, afterReply));
  }

  private async maybeContinue(sessionId: string, expectedRevision: number, reason: string, afterReply: boolean): Promise<void> {
    await this.flushObservations(sessionId);
    const initial = this.stateForSession(sessionId);
    if (this.executionInhibited(sessionId) || !initial || initial.status !== 'active' || initial.executionState !== 'idle') return;
    if (initial.revision !== expectedRevision) {
      this.reconcileRuntime(sessionId);
      return;
    }
    const runtime = this.host.runtime(sessionId);
    if (!runtime || !runtime.idle || runtime.streaming || runtime.queuedUserMessages > 0) return;
    if (runtimeHasDelegatedWork(runtime)) {
      await this.mutate(sessionId, (run, now) => ({ ...run, revision: run.revision + 1, executionState: 'running-children', updatedAt: now }), false);
      return;
    }
    const now = Date.now();
    const tokensUsed = Math.max(0, runtime.tokensUsed - initial.tokenBaseline);
    const elapsedMs = elapsed(initial, now);
    if ((initial.budget.tokenLimit !== null && tokensUsed >= initial.budget.tokenLimit) || (initial.budget.timeLimitMs !== null && elapsedMs >= initial.budget.timeLimitMs)) {
      await this.mutate(sessionId, (run, timestamp) => appendPersistenceTimeline({
        ...transitionPersistence(run, 'budget-limited', timestamp), revision: run.revision + 1, tokensUsed, elapsedMs,
        blockedReason: 'The explicit user budget was reached.',
      }, 'budget.reached', 'Explicit user budget reached; continuation paused.', timestamp));
      return;
    }
    let current = initial;
    if (runtime.permissionLevel !== current.permission.permissionLevel || runtime.projectTrusted !== current.permission.projectTrusted) {
      await this.mutate(sessionId, (run, timestamp) => ({
        ...run, revision: run.revision + 1, permission: permissionSnapshot(runtime, run.permission, timestamp), updatedAt: timestamp,
      }));
      current = this.requireState(sessionId);
    }
    let dispatched: PersistenceState | null = null;
    try { await this.mutate(sessionId, (run, timestamp) => {
      const admission = this.host.runtime(sessionId);
      if (this.executionInhibited(sessionId) || run.id !== current.id || run.revision !== current.revision || run.status !== 'active' || run.executionState !== 'idle'
        || !admission?.idle || admission.streaming || admission.queuedUserMessages > 0 || runtimeHasDelegatedWork(admission)) throw new PersistenceOperationSuperseded();
      const blocker = continuationBlocker(run.progress);
      if (blocker) return appendPersistenceTimeline({
        ...transitionPersistence({ ...run, blockedReason: blocker }, 'blocked', timestamp),
        revision: run.revision + 1,
        continuation: { ...run.continuation, pending: false, reason: blocker },
      }, 'goal.blocked', blocker, timestamp);
      const next: PersistenceState = {
        ...run,
        revision: run.revision + 1,
        executionState: 'running-root',
        tokensUsed,
        elapsedMs,
        continuation: {
          pending: false,
          attempt: run.continuation.attempt + 1,
          lastScheduledAt: timestamp,
          lastSettledAt: run.continuation.lastSettledAt,
          reason,
        },
        updatedAt: timestamp,
      };
      dispatched = appendPersistenceTimeline(next, 'continuation.scheduled', reason, timestamp);
      return dispatched;
    }); } catch (error) {
      if (!(error instanceof PersistenceOperationSuperseded)) throw error;
      this.reconcileRuntime(sessionId);
      return;
    }
    const run = dispatched ?? this.requireState(sessionId);
    if (run.status !== 'active') return;
    try {
      await this.host.beforePersistentTurn?.();
      await this.host.continueRun(sessionId, persistenceCapsule(run, afterReply ? 'after-reply' : 'turn'), run.id, run.revision);
    } catch (error) {
      const failure = classifyContinuationFailure(error);
      try { await this.mutate(sessionId, (latest, timestamp) => {
        if (latest.id !== run.id || latest.continuation.attempt !== run.continuation.attempt || latest.status !== 'active') throw new PersistenceOperationSuperseded();
        if (failure.kind === 'defer') return appendPersistenceTimeline({
          ...latest,
          revision: latest.revision + 1,
          executionState: 'idle',
          continuation: { ...latest.continuation, pending: false, reason: failure.message },
          updatedAt: timestamp,
        }, 'continuation.settled', 'Automatic continuation deferred to current user work.', timestamp);
        const transitioned = transitionPersistence(latest, failure.status, timestamp);
        return appendPersistenceTimeline({
          ...transitioned,
          revision: latest.revision + 1,
          executionState: 'idle',
          blockedReason: failure.message,
          failure: failure.status === 'failed' ? { code: failure.code, message: failure.message, retryable: true } : null,
          updatedAt: timestamp,
        }, 'goal.blocked', failure.summary, timestamp);
      }); } catch (mutationError) {
        if (!(mutationError instanceof PersistenceOperationSuperseded)) throw mutationError;
      }
      if (failure.kind === 'defer') this.reconcileRuntime(sessionId);
    }
  }

  private bufferObservation(run: PersistenceState, item: BufferedEvidence): void {
    const existing = this.observationBuffers.get(run.id);
    if (existing) {
      existing.items.push(item);
      if (existing.items.length > MAX_BUFFERED_OBSERVATIONS) existing.items.splice(0, existing.items.length - MAX_BUFFERED_OBSERVATIONS);
      return;
    }
    const timer = setTimeout(() => { void this.flushObservations(run.sessionId).catch(() => undefined); }, 1_000);
    timer.unref?.();
    this.observationBuffers.set(run.id, { items: [item], timer });
  }

  private async flushObservations(sessionId: string): Promise<void> {
    const run = this.stateForSession(sessionId);
    if (!run) return;
    const inFlight = this.observationFlushes.get(run.id);
    if (inFlight) {
      await inFlight;
      if (this.stateForSession(sessionId)?.id !== run.id) return;
      return this.flushObservations(sessionId);
    }
    const buffer = this.observationBuffers.get(run.id);
    if (!buffer) {
      await this.mutationQueues.get(runKey(run.projectPath, sessionId));
      return;
    }
    const flush = this.persistObservations(run, buffer);
    this.observationFlushes.set(run.id, flush);
    try { await flush; }
    finally { this.observationFlushes.delete(run.id); }
  }

  private async persistObservations(run: PersistenceState, buffer: ObservationBuffer): Promise<void> {
    const { sessionId } = run;
    clearTimeout(buffer.timer);
    this.observationBuffers.delete(run.id);
    const items = buffer.items.slice(-MAX_BUFFERED_OBSERVATIONS);
    try { await this.mutate(sessionId, (current, now) => {
      let { evidence, progress } = current;
      for (const buffered of items) {
        const { observation, evidence: item, after, readback } = buffered;
        if (after) {
          evidence = reconcileWorkspaceEvidence({ ...current, evidence, progress }, after, now);
          progress = { ...progress, changedFileCount: after.changedFileCount, latestWorkspaceFingerprint: after.fingerprint };
        }
        if (observation?.kind === 'file') {
          evidence = evidence.map((entry) => staleVerification(entry, now, 'root-write'));
          if (observation.exitCode === 0 && !progress.unclassifiedFileWrite) {
            const target = workspaceRelativePath(current.projectPath, observation.path);
            if (!target || !after?.fileFacts?.has(target)) progress = { ...progress, unclassifiedFileWrite: true };
          }
        }
        if (buffered.unclassifiedWrite) {
          evidence = evidence.map((entry) => staleVerification(entry, now, 'possible-write'));
          progress = { ...progress, unclassifiedFileWrite: true };
        }
        if (!observation || !item) continue;
        if (observation.failureFingerprint) {
          progress = { ...progress, repeatedFailureCount: observation.failureFingerprint === progress.lastFailureFingerprint ? progress.repeatedFailureCount + 1 : 1, lastFailureFingerprint: observation.failureFingerprint };
        } else if (observation.meaningful) {
          progress = { ...progress, repeatedFailureCount: 0, lastFailureFingerprint: null };
        }
        const issue = observation.verification ? verificationCaptureIssue(buffered) : null;
        let recorded: PersistenceEvidence = issue
          ? invalidate({ ...item, kind: 'command', summary: `${issue}${item.summary}`.slice(0, 4_000) }, now, issue === UNBOUND_VERIFICATION ? 'unbound' : 'unstable')
          : item;
        const pdfFact = readback?.pdfAudit ? after?.pdfFacts?.get(readback.path) : undefined;
        if (readback && after && (!readback.pdfAudit || pdfFact?.regular) && !verificationCaptureIssue(buffered)) {
          const fingerprint = artifactReadbackFingerprint(readback.path, after.fingerprint);
          const previous = evidence.findLast((entry) => entry.current && entry.fingerprint === fingerprint && entry.artifactReadback);
          const coverage = mergeArtifactReadback(previous?.artifactReadback, readback);
          recorded = { ...recorded, title: `Read back ${item.path ?? 'document'}`.slice(0, 300), fingerprint, artifactReadback: coverage };
        }
        evidence = appendEvidence(supersedeMatchingEvidence(evidence, recorded), recorded);
      }
      return {
        ...current,
        revision: current.revision + 1,
        evidence,
        progress: { ...progress, latestEvidenceAt: evidence.at(-1)?.timestamp ?? progress.latestEvidenceAt },
        updatedAt: now,
      };
    }, items.some(({ observation, after, unclassifiedWrite }) => !!after || observation?.kind === 'file' || observation?.verification === true || unclassifiedWrite === true)); } catch (error) {
      const pending = this.observationBuffers.get(run.id);
      if (pending) pending.items = [...items, ...pending.items].slice(-MAX_BUFFERED_OBSERVATIONS);
      else this.observationBuffers.set(run.id, { ...buffer, items });
      throw error;
    }
  }

  private discardTransientState(run: PersistenceState): void {
    this.scheduler.cancel(run.id);
    const buffer = this.observationBuffers.get(run.id);
    if (buffer) clearTimeout(buffer.timer);
    this.observationBuffers.delete(run.id);
    this.toolStarts.delete(run.sessionId);
    this.turnMarkers.delete(run.sessionId);
    this.completionAttempts.delete(run.sessionId);
    this.userInputEpochs.delete(run.sessionId);
    this.failClosedStates.delete(run.sessionId);
    this.controlPersistenceInhibitions.delete(run.sessionId);
    this.completionFences.delete(run.sessionId);
    this.completionFenceConflicts.delete(run.sessionId);
    this.artifactChecks.delete(run.id);
  }

  private requireRuntime(sessionId = ''): PersistenceRuntimeSnapshot {
    // UI control calls always target the currently selected runtime. Iterating bound
    // background sessions here can mutate the wrong session after a tab switch.
    const selected = this.host.runtime(sessionId);
    if (!selected) throw new Error('Open and trust a project before using Persistence.');
    return selected;
  }

  private emitPersistenceEvent(event: PersistenceEvent): void {
    if (event.type !== 'persistence.cleared' && this.host.allowsAutomaticContinuation?.(event.sessionId) === false
      && !isPersistenceTerminal(event.status)) {
      this.host.emit({ ...event, status: 'paused' });
      return;
    }
    this.host.emit(event);
  }

  /** A live policy projection only; reviewed UNKNOWN never rewrites a run as completed. */
  private recoveryView(run: PersistenceState): PersistenceState {
    if (isPersistenceTerminal(run.status) || this.host.allowsAutomaticContinuation?.(run.sessionId) !== false) return run;
    const reason = 'Reviewed UNKNOWN history requires an explicit new prompt or Resume before automatic run continuation.';
    return { ...run, status: 'paused', executionState: 'idle', blockedReason: reason,
      continuation: { ...run.continuation, pending: false, reason } };
  }

  private executionInhibited(sessionId: string): boolean {
    return this.host.allowsAutomaticContinuation?.(sessionId) === false || this.controlPersistenceInhibitions.has(sessionId) || this.failClosedStates.has(sessionId);
  }

  private clearFailClosedState(sessionId: string, explicitResume = false): void {
    if (this.controlPersistenceInhibitions.has(sessionId) && !explicitResume) return;
    if (explicitResume) this.controlPersistenceInhibitions.delete(sessionId);
    if (!this.failClosedStates.delete(sessionId)) return;
    const current = this.stateForSession(sessionId);
    if (current) this.emitPersistenceEvent(snapshotEvent(current));
  }

  private stateForSession(sessionId: string): PersistenceState | null {
    const key = this.sessionKeys.get(sessionId);
    return key ? this.states.get(key) ?? null : null;
  }

  private requireState(sessionId: string): PersistenceState {
    const run = this.stateForSession(sessionId);
    if (!run) throw new Error('This session has no Persistence objective.');
    return run;
  }

  private mutate(
    sessionId: string,
    operation: (run: PersistenceState, now: number) => PersistenceState,
    emitSnapshot = true,
    guard?: PersistenceCommitGuard,
  ): Promise<void> {
    return this.serialize(sessionId, async () => {
      const current = this.requireState(sessionId);
      const source = hasPersistenceTaskPlan(current) && current.taskPlanCaptured !== true ? { ...current, taskPlanCaptured: true } : current;
      const now = Date.now();
      const change = operation(structuredClone(source), now);
      const next = persistenceStateSchema.parse(normalizeRunReferences({ ...change, elapsedMs: Math.max(change.elapsedMs, elapsed(source, now)) }));
      if (next.id !== current.id || next.sessionId !== current.sessionId || next.projectPath !== current.projectPath || next.revision !== current.revision + 1) {
        throw new Error('Persistence mutations must preserve identity and increment one revision.');
      }
      await this.commit(next, current.revision, emitSnapshot, guard);
    });
  }

  private completionGuard(expected: PersistenceState, invalidated?: () => string | null): PersistenceCommitGuard {
    const { sessionId, projectPath } = expected;
    return {
      prepare: async () => {
        const workspace = await this.progressEngine.capture(projectPath);
        if (workspace.fingerprint === UNAVAILABLE_WORKSPACE_FINGERPRINT) throw new PersistenceCompletionRejected(WORKSPACE_VERIFICATION_BLOCKER, workspace);
        if (workspace.fingerprint !== expected.progress.latestWorkspaceFingerprint) throw new PersistenceCompletionRejected('The workspace changed during completion; recheck it before retrying.', workspace);
      },
      validate: () => {
        const runtime = this.host.runtime(sessionId);
        const reason = this.completionFenceConflicts.get(sessionId)
          ?? (this.executionInhibited(sessionId) ? 'Persistence execution remains inhibited until an explicit resume succeeds.' : null)
          ?? ((runtime?.queuedUserMessages ?? 0) > 0 ? 'User messages are waiting for delivery.' : null)
          ?? (activeWorkflowCount(runtime) > 0 ? 'An agent workflow still owns executable work.' : null)
          ?? ((runtime?.activeChildren ?? 0) > 0 ? 'A child task still owns executable work.' : null)
          ?? ([...(this.toolStarts.get(sessionId)?.values() ?? [])].some((start) => WORKSPACE_TOOLS.has(start.name)) ? 'A workspace tool is still running.' : null)
          ?? invalidated?.() ?? null;
        if (reason) throw new PersistenceCompletionRejected(reason);
      },
      recover: (previous, { workspace, message }, now) => {
        const blocked = workspace?.fingerprint === UNAVAILABLE_WORKSPACE_FINGERPRINT;
        const evidence = workspace ? reconcileWorkspaceEvidence(previous, workspace, now) : previous.evidence.map((item) => item.kind === 'verification' ? { ...item, current: false } : item);
        return appendPersistenceTimeline({
          ...previous,
          revision: previous.revision + 1,
          status: previous.status === 'paused' ? 'paused' : blocked ? 'blocked' : 'active',
          phase: previous.phase === 'verification' ? 'implementation' : previous.phase,
          executionState: runtimeHasDelegatedWork(this.host.runtime(sessionId)) ? 'running-children' : 'idle',
          blockedReason: previous.status === 'paused' ? previous.blockedReason : blocked ? message : null,
          failure: null,
          evidence,
          progress: workspace ? { ...previous.progress, latestWorkspaceFingerprint: workspace.fingerprint, changedFileCount: workspace.changedFileCount, latestEvidenceAt: evidence.at(-1)?.timestamp ?? previous.progress.latestEvidenceAt } : previous.progress,
          continuation: { ...previous.continuation, pending: false, reason: `Completion was not accepted: ${message}` },
          updatedAt: now,
        }, blocked ? 'goal.blocked' : 'verification.failed', `Completion gate rejected: ${message}`, now);
      },
    };
  }

  private async commit(
    next: PersistenceState,
    expectedRevision: number,
    emitSnapshot = true,
    guard?: PersistenceCommitGuard,
  ): Promise<void> {
    let committed = persistenceStateSchema.parse(normalizeRunReferences(next));
    const storedPrevious = this.states.get(runKey(committed.projectPath, committed.sessionId));
    let failClosed = this.failClosedStates.get(committed.sessionId);
    const previous = failClosed?.id === storedPrevious?.id ? failClosed : storedPrevious;
    if (!storedPrevious) throw new Error('Persistence cannot commit without a bound previous state.');
    let guardFailure: PersistenceCompletionRejected | null = null;
    const key = runKey(committed.projectPath, committed.sessionId);
    const publish = () => {
      this.states.set(key, committed);
      this.sessionKeys.set(committed.sessionId, key);
    };
    try {
      await this.repository.save(committed, expectedRevision, guard && { ...guard, published: publish });
    } catch (error) {
      if (!guard || !(error instanceof PersistenceCompletionRejected)) throw error;
      committed = persistenceStateSchema.parse(normalizeRunReferences(guard.recover(storedPrevious, error, Date.now())));
      await this.repository.save(committed, expectedRevision);
      guardFailure = error;
    }
    // A Stop persistence failure may install its volatile overlay while the
    // completed snapshot is saving. Re-read it before publishing visibility.
    failClosed = this.failClosedStates.get(committed.sessionId);
    // Keep the canonical task list bound to this run. syncRun is idempotent,
    // derives task verification from current completion evidence, and is
    // serialized on its own per-session queue.
    this.taskService?.syncRun(committed.projectPath, committed.sessionId, committed).catch(() => undefined);
    let visible = committed;
    if (failClosed?.id === committed.id && activeRunStateStatuses.has(committed.status)) {
      visible = persistenceStateSchema.parse({
        ...committed,
        status: 'blocked',
        executionState: 'idle',
        blockedReason: failClosed.blockedReason,
        failure: failClosed.failure,
        continuation: { ...committed.continuation, pending: false, reason: failClosed.continuation.reason },
        timeline: failClosed.timeline,
        updatedAt: Math.max(committed.updatedAt, failClosed.updatedAt),
      });
      this.failClosedStates.set(committed.sessionId, visible);
    } else if (!activeRunStateStatuses.has(committed.status)) this.failClosedStates.delete(committed.sessionId);
    if (isPersistenceTerminal(committed.status)) {
      this.artifactChecks.delete(committed.id);
      this.completionAttempts.delete(committed.sessionId);
    }
    publish();
    this.host.persistSessionEvent(committed.sessionId, visible);
    if (failClosed?.id === committed.id || emitSnapshot) this.emitPersistenceEvent(snapshotEvent(visible));
    else {
      if (!previous || previous.status !== visible.status || previous.executionState !== visible.executionState || previous.blockedReason !== visible.blockedReason) this.emitPersistenceEvent(statusEvent(visible));
    }
    if (guardFailure) throw guardFailure;
  }

  private serialize(sessionId: string, operation: () => Promise<void>): Promise<void> {
    const key = this.sessionKeys.get(sessionId) ?? sessionId;
    const previous = this.mutationQueues.get(key) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    const queued = result.then(() => undefined, () => undefined);
    this.mutationQueues.set(key, queued);
    void queued.finally(() => { if (this.mutationQueues.get(key) === queued) this.mutationQueues.delete(key); });
    return result;
  }
}

function runKey(projectPath: string, sessionId: string): string {
  return `${projectPath}\0${sessionId}`;
}

function snapshotEvent(run: PersistenceState): PersistenceEvent {
  return { ...persistenceView(run), type: 'persistence.snapshot', timestamp: Date.now() };
}

function statusEvent(run: PersistenceState): PersistenceEvent {
  return { ...persistenceView(run), type: 'persistence.status', timestamp: run.updatedAt };
}

function permissionSnapshot(runtime: PersistenceRuntimeSnapshot, previous: PersistenceState['permission'], now: number): PersistenceState['permission'] {
  const changed = runtime.permissionLevel !== previous.permissionLevel || runtime.projectTrusted !== previous.projectTrusted;
  return {
    permissionLevel: runtime.permissionLevel,
    projectTrusted: runtime.projectTrusted,
    revision: previous.revision + (changed ? 1 : 0),
    resolvedAt: now,
  };
}

function evidenceFromObservation(run: PersistenceState, observation: ToolObservation): PersistenceEvidence {
  const timestamp = Date.now();
  const title = redactPersistenceDiagnostic(observation.title).slice(-1_000);
  const summary = redactPersistenceDiagnostic(observation.summary).slice(-4_000);
  const evidencePath = observation.path ? redactPersistenceDiagnostic(observation.path).slice(0, 4_096) : undefined;
  const command = observation.command ? redactPersistenceDiagnostic(observation.command).slice(0, 4_000) : undefined;
  return {
    id: `evidence-${randomUUID()}`,
    kind: observation.kind,
    title,
    summary,
    criterionIds: [],
    source: 'root-tool',
    timestamp,
    current: true,
    ...(evidencePath ? { path: evidencePath } : {}),
    ...(command ? { command } : {}),
    ...(observation.exitCode === undefined ? {} : { exitCode: observation.exitCode }),
    fingerprint: createHash('sha256').update(`${run.id}\0${observation.kind}\0${title}\0${summary}\0${evidencePath ?? ''}\0${command ?? ''}`).digest('hex'),
  };
}

function workspaceEvidence(run: PersistenceState, workspace: WorkspaceSnapshot, now: number): PersistenceEvidence {
  return {
    id: `evidence-${randomUUID()}`,
    kind: 'git-diff',
    title: workspace.changedFileCount === 0 ? 'Workspace returned to baseline' : `${workspace.changedFileCount} changed ${workspace.changedFileCount === 1 ? 'file' : 'files'}`,
    summary: redactPersistenceDiagnostic(workspace.paths.slice(0, 80).join('\n')),
    criterionIds: [],
    source: 'workspace',
    timestamp: now,
    current: true,
    fingerprint: workspace.fingerprint,
  };
}

function appendEvidence(evidence: PersistenceEvidence[], item: PersistenceEvidence): PersistenceEvidence[] {
  return [...evidence.filter((candidate) => candidate.id !== item.id), item].slice(-PERSISTENCE_MAX_EVIDENCE);
}

/** Appending the final receipt must not remove the last proof for a task
 * that just passed verification. Regular observations still expire in order. */
function appendCompletionEvidence(
  evidence: PersistenceEvidence[],
  receipt: PersistenceEvidence,
  criteria: PersistenceState['criteria'],
): PersistenceEvidence[] {
  if (evidence.length < PERSISTENCE_MAX_EVIDENCE) return appendEvidence(evidence, receipt);
  const keep = new Set<string>();
  for (const criterion of criteria) {
    if (!criterion.required || criterion.status !== 'satisfied') continue;
    const linked = new Set(criterion.evidenceIds);
    const proof = evidence.findLast((entry) => linked.has(entry.id) && isPersistenceCriterionEvidence(entry));
    if (proof) keep.add(proof.id);
  }
  // At most 32 criteria can reserve one record each in a 256-entry ledger.
  const oldest = evidence.findIndex((entry) => !keep.has(entry.id));
  return [...evidence.slice(0, oldest), ...evidence.slice(oldest + 1), receipt];
}

/** Do not guess equivalence from a shared kind or runner. Only a changed inline
 * Python check with the same surrounding command and referenced files can be
 * explicitly linked to its passing retry. Other commands need an exact rerun. */
function sameVerificationScope(failedCommand: string | undefined, passingCommand: string | undefined): boolean {
  if (!failedCommand || !passingCommand) return false;
  if (failedCommand === passingCommand) return true;
  const plainCheck = (command: string) => /^[A-Za-z0-9_.:/ \t-]+$/u.test(command)
    && persistenceCommandKind(command) !== 'command';
  if (plainCheck(failedCommand) && plainCheck(passingCommand)
    && failedCommand.trim().replace(/[ \t]+/gu, ' ') === passingCommand.trim().replace(/[ \t]+/gu, ' ')) return true;
  const failed = inlinePythonCheckScope(failedCommand);
  const passing = inlinePythonCheckScope(passingCommand);
  return Boolean(failed && passing && failed.surrounding === passing.surrounding
    && failed.targets.length > 0 && JSON.stringify(failed.targets) === JSON.stringify(passing.targets));
}

function inlinePythonCheckScope(command: string): { surrounding: string; targets: string[] } | null {
  const marker = /(?:^|(?:&&|\|\||;)\s*)python(?:3(?:\.\d+)?)?\s+-c\s*(["'])/u.exec(command);
  if (!marker || marker.index === undefined) return null;
  const start = marker.index + marker[0].length;
  let end = start;
  for (; end < command.length; end += 1) {
    if (command[end] === '\\') { end += 1; continue; }
    if (command[end] === marker[1]) break;
  }
  if (end >= command.length) return null;
  const body = command.slice(start, end);
  const targets = [...new Set([...body.matchAll(/\b[A-Za-z0-9_.-]+\.(?:json|py|mjs|cjs|js|ts|tsx)\b/gu)].map((match) => match[0]!.toLowerCase()))].sort();
  const surrounding = `${command.slice(0, start)}<inline>${command.slice(end + 1)}`.replace(/\s+/gu, ' ').trim();
  return { surrounding, targets };
}

function supersedeMatchingEvidence(evidence: PersistenceEvidence[], item: PersistenceEvidence): PersistenceEvidence[] {
  if (item.exitCode === undefined) return evidence;
  const operationKey = evidenceOperationKey(item);
  if (!operationKey) return evidence;
  return evidence.map((candidate) => candidate.current && evidenceOperationKey(candidate) === operationKey
    ? invalidate(candidate, item.timestamp, 'superseded')
    : candidate);
}

function evidenceOperationKey(evidence: PersistenceEvidence): string | null {
  if (evidence.command) return `${evidence.kind}\0command\0${evidence.command}`;
  if (evidence.artifactReadback) return evidence.fingerprint ?? null;
  if (evidence.path) return `${evidence.kind}\0path\0${evidence.path}`;
  return null;
}

type ReportedTaskItem = { title: string; detail: string; required?: boolean };

function normalizeReportedTaskPlan(
  taskPlan: NonNullable<PersistenceReportInput['taskPlan']>,
  objective: string,
): Array<{ title: string; detail: string; required: boolean }> {
  if (taskPlan.length < 2 || taskPlan.length >= PERSISTENCE_MAX_CRITERIA) {
    throw new Error(`The execution task plan must contain 2-${PERSISTENCE_MAX_CRITERIA - 1} implementation tasks.`);
  }
  const normalized = normalizeReportedTaskItems(taskPlan, objective);
  if (!normalized.some((task) => task.required)) throw new Error('The execution task plan must contain at least one required implementation task.');
  return normalized;
}

function normalizeReportedTaskItems(
  taskPlan: readonly ReportedTaskItem[],
  objective: string,
): Array<{ title: string; detail: string; required: boolean }> {
  const objectiveKey = normalizedPlanText(objective);
  const seenTitles = new Set<string>();
  const seenDetails = new Set<string>();
  return taskPlan.map((task) => {
    const title = task.title.replace(/\s+/gu, ' ').trim();
    const detail = task.detail.replace(/\s+/gu, ' ').trim();
    if (title.length < 4 || title.length > 240) throw new Error('Every planned task title must contain 4-240 characters.');
    if (detail.length < 8 || detail.length > 2_000) throw new Error('Every planned task needs a detailed observable completion condition.');
    const titleKey = normalizedPlanText(title);
    const detailKey = normalizedPlanText(detail);
    const copiesObjective = titleKey === objectiveKey
      || detailKey === objectiveKey
      || (objectiveKey.length >= 40 && detailKey.includes(objectiveKey) && detailKey.length <= objectiveKey.length + 60);
    if (copiesObjective) throw new Error('A planned task cannot copy the full objective. Decompose it into distinct work.');
    if (isTaskPlanPlaceholder(title) || isTaskPlanPlaceholder(detail)) {
      throw new Error(`The planned task "${title}" contains placeholder text. Use a specific action and completion condition.`);
    }
    if (isReservedFinalVerification(title, detail)) {
      throw new Error('Do not add a final verification task. Persistence appends and owns that criterion.');
    }
    if (seenTitles.has(titleKey) || seenDetails.has(detailKey)) throw new Error(`The planned task "${title}" duplicates another task.`);
    seenTitles.add(titleKey);
    seenDetails.add(detailKey);
    return { title, detail, required: task.required ?? true };
  });
}

function reconcilePendingTaskChanges(
  run: PersistenceState,
  changes: NonNullable<PersistenceReportInput['pendingTaskChanges']>,
  now: number,
): PersistenceState['criteria'] {
  const removeIds = new Set(changes.removeCriterionIds ?? []);
  for (const id of removeIds) {
    const criterion = run.criteria.find((candidate) => candidate.id === id);
    if (!criterion) throw new Error(`The pending task change references an unknown criterion: ${id}.`);
    if (isControlPlaneVerificationCriterion(criterion)) throw new Error('The control-plane verification task cannot be removed.');
    if (criterion.status !== 'pending' || criterion.evidenceIds.length > 0 || criterion.ownerNodeIds.length > 0) {
      throw new Error(`Only untouched pending tasks may be removed: ${criterion.title}.`);
    }
  }
  const retained = run.criteria.filter((criterion) => !removeIds.has(criterion.id));
  const additions = normalizeReportedTaskItems(changes.add ?? [], run.objective);
  const retainedTitles = new Set(retained.map((criterion) => normalizedPlanText(criterion.title)));
  const retainedDetails = new Set(retained.map((criterion) => normalizedPlanText(criterion.description)).filter(Boolean));
  for (const addition of additions) {
    if (retainedTitles.has(normalizedPlanText(addition.title)) || retainedDetails.has(normalizedPlanText(addition.detail))) {
      throw new Error(`The pending task "${addition.title}" duplicates retained work.`);
    }
  }
  if (retained.length + additions.length > PERSISTENCE_MAX_CRITERIA) throw new Error('The plan would exceed the task limit.');
  const addedCriteria = additions.map((task) => createPersistenceCriterion({
    title: task.title,
    description: task.detail,
    required: task.required,
    status: 'pending',
  }, now));
  const verificationIndex = retained.findIndex(isControlPlaneVerificationCriterion);
  if (verificationIndex < 0) return [...retained, ...addedCriteria];
  return [...retained.slice(0, verificationIndex), ...addedCriteria, ...retained.slice(verificationIndex)];
}

function normalizedPlanText(value: string): string {
  return value.toLocaleLowerCase('en-US').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function isTaskPlanPlaceholder(value: string): boolean {
  return /^(?:deliver|complete|do|handle|execute|finish|implement|fix|address|work on)(?: the)? (?:objective|request|task|work|it)$/iu.test(normalizedPlanText(value));
}

function isControlPlaneVerificationCriterion(criterion: PersistenceState['criteria'][number]): boolean {
  return normalizedPlanText(criterion.title) === normalizedPlanText(PERSISTENCE_VERIFICATION_TITLE);
}

function isReservedFinalVerification(title: string, detail: string): boolean {
  const titleKey = normalizedPlanText(title);
  const detailKey = normalizedPlanText(detail);
  return /^(?:run |perform |conduct |complete )?(?:the )?(?:final |independent |completion )?(?:checks?|verification|verify(?: (?:the )?(?:result|delivered result|work|objective))?)$/iu.test(titleKey)
    || /\bcompletion gate\b|\b(?:final|independent|completion) (?:checks?|verification|review)\b|\bverify (?:the )?(?:delivered )?(?:result|objective|work)\b/iu.test(detailKey);
}

function normalizeRunReferences(run: PersistenceState): PersistenceState {
  return reconcilePersistenceReferences({
    ...run,
    criteria: run.criteria.map((criterion) => ({
      ...criterion,
      title: redactPersistenceDiagnostic(criterion.title).slice(0, 240),
      description: redactPersistenceDiagnostic(criterion.description).slice(0, 2_000),
    })),
    evidence: run.evidence.map((item) => ({
      ...item,
      title: redactPersistenceDiagnostic(item.title).slice(0, 300),
      summary: redactPersistenceDiagnostic(item.summary).slice(-8_000),
      ...(item.path ? { path: redactPersistenceDiagnostic(item.path).slice(0, 4_096) } : {}),
      ...(item.command ? { command: redactPersistenceDiagnostic(item.command).slice(0, 8_000) } : {}),
      ...(item.output ? { output: redactPersistenceDiagnostic(item.output).slice(-8_000) } : {}),
    })),
    steering: run.steering.map((item) => ({ ...item, text: redactPersistenceDiagnostic(item.text).slice(0, PERSISTENCE_STEERING_TEXT_LIMIT) })),
    childAssignments: run.childAssignments.map((assignment) => ({
      ...assignment,
      label: redactPersistenceDiagnostic(assignment.label).slice(0, 160),
      objective: redactPersistenceDiagnostic(assignment.objective).slice(0, 4_000),
    })),
    blockedReason: run.blockedReason ? redactPersistenceDiagnostic(run.blockedReason).slice(0, 4_000) : null,
    failure: run.failure ? { ...run.failure, message: redactPersistenceDiagnostic(run.failure.message).slice(0, 4_000) } : null,
    continuation: {
      ...run.continuation,
      reason: run.continuation.reason ? redactPersistenceDiagnostic(run.continuation.reason).slice(0, 1_000) : null,
    },
    timeline: run.timeline.map((event) => ({ ...event, summary: redactPersistenceDiagnostic(event.summary).slice(0, 1_000) })),
  });
}

function staleVerification(item: PersistenceEvidence, at: number, source: NonNullable<PersistenceEvidence['invalidation']>['source']): PersistenceEvidence {
  return item.current && (item.kind === 'verification' || isVerificationEvidence(item) || item.fingerprint?.startsWith(ARTIFACT_EVIDENCE_PREFIX))
    ? invalidate(item, at, source) : item;
}

function workspaceAvailable(workspace: WorkspaceSnapshot | undefined): workspace is WorkspaceSnapshot {
  return !!workspace && workspace.fingerprint !== UNAVAILABLE_WORKSPACE_FINGERPRINT;
}

function verificationCaptureIssue({ before, after, concurrent }: BufferedEvidence): string | null {
  if (!workspaceAvailable(before) || !workspaceAvailable(after)) return UNBOUND_VERIFICATION;
  if (concurrent || before.fingerprint !== after.fingerprint) return 'The workspace did not stay stable while this check ran. ';
  return null;
}

function reconcileWorkspaceEvidence(run: PersistenceState, workspace: WorkspaceSnapshot, now: number): PersistenceEvidence[] {
  if (workspaceAvailable(workspace) && workspace.fingerprint === run.progress.latestWorkspaceFingerprint) return run.evidence;
  const source = workspaceAvailable(workspace) ? 'workspace' : 'unavailable';
  const evidence = run.evidence.map((item) => item.kind === 'git-diff' ? invalidate(item, now, source) : staleVerification(item, now, source));
  return workspace.repository ? appendEvidence(evidence, workspaceEvidence(run, workspace, now)) : evidence;
}

function assignmentFromChild(run: PersistenceState, child: PersistenceRuntimeChild): PersistenceChildAssignment {
  const previous = run.childAssignments.find((assignment) => assignment.nodeId === child.nodeId);
  return {
    id: previous?.id ?? `assignment-${randomUUID()}`,
    goalId: run.id,
    nodeId: child.nodeId,
    ...(child.teamId ? { teamId: child.teamId } : {}),
    label: redactPersistenceDiagnostic(child.label).slice(0, 160).trim(),
    lane: inferLane(child.objective),
    objective: redactPersistenceDiagnostic(child.objective).slice(0, 4_000).trim(),
    // Infer only once. An empty set may mean the user replaced this child's
    // work. Repeating the heuristic would attach old proof to the new task.
    criterionIds: previous?.criterionIds ?? inferChildCriterionIds(run, child.objective),
    status: child.status,
    requestedModel: child.requestedModel,
    effectiveModel: child.effectiveModel,
    requestedThinking: child.requestedThinking,
    effectiveThinking: child.effectiveThinking,
    permissionLevel: child.permissionLevel,
    evidenceIds: previous?.evidenceIds ?? [],
    startedAt: child.startedAt,
    endedAt: child.endedAt,
  };
}

function inferChildCriterionIds(run: PersistenceState, objective: string): string[] {
  const candidates = run.criteria.filter((criterion) => criterion.required && criterion.status !== 'satisfied' && criterion.status !== 'waived');
  const scored = candidates.map((criterion) => {
    const criterionText = `${criterion.title}\n${criterion.description}`;
    return { id: criterion.id, score: Math.max(persistenceScopeOverlap(criterionText, objective), persistenceScopeOverlap(objective, criterionText)) };
  }).sort((left, right) => right.score - left.score);
  const best = scored[0]?.score ?? 0;
  if (best >= 0.035) return scored.filter((item) => item.score >= Math.max(0.035, best * 0.7)).slice(0, 4).map((item) => item.id);
  return candidates.length === 1 ? [candidates[0]!.id] : [];
}

function childEvidenceFingerprint(goalId: string, nodeId: string, observationKey: string): string {
  return createHash('sha256').update(`${goalId}\0${nodeId}\0${observationKey}`).digest('hex');
}

function evidenceFromChildObservation(
  run: PersistenceState,
  child: PersistenceRuntimeChild,
  assignment: PersistenceChildAssignment,
  observation: PersistenceRuntimeChildObservation,
  fingerprint: string,
): PersistenceEvidence {
  return {
    id: `evidence-${randomUUID()}`,
    kind: observation.kind,
    title: redactPersistenceDiagnostic(observation.title).slice(0, 300),
    summary: redactPersistenceDiagnostic(observation.summary).slice(-8_000),
    criterionIds: [...assignment.criterionIds],
    source: 'child-tool',
    timestamp: observation.timestamp,
    current: true,
    ...(observation.path ? { path: redactPersistenceDiagnostic(observation.path).slice(0, 4_096) } : {}),
    ...(observation.command ? { command: redactPersistenceDiagnostic(observation.command).slice(0, 8_000) } : {}),
    ...(observation.exitCode === undefined ? {} : { exitCode: observation.exitCode }),
    fingerprint,
  };
}

function inferLane(objective: string): PersistenceChildAssignment['lane'] {
  const value = objective.toLocaleLowerCase();
  if (/\btest|verify|validation\b/u.test(value)) return 'tests';
  if (/\breview|audit\b/u.test(value)) return 'review';
  if (/\bresearch|investigat|explor\b/u.test(value)) return 'research';
  if (/\bdoc|readme\b/u.test(value)) return 'documentation';
  if (/\bimplement|build|edit|write\b/u.test(value)) return 'implementation';
  return 'general';
}

function workspaceRelativePath(root: string, target: string | undefined): string | null {
  if (!target) return null;
  const relative = path.relative(root, path.resolve(root, target));
  if (!relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) return null;
  return relative.split(path.sep).join('/');
}

function artifactReadPath(root: string, tool: string, target: string | undefined): string | null {
  if (!target || (tool === 'read' ? !/\.(?:md|markdown)$/iu.test(target) : tool !== 'pdf_read' || !/\.pdf$/iu.test(target))) return null;
  return workspaceRelativePath(root, target);
}

function artifactReadbackFingerprint(file: string, workspace: string): string {
  return ARTIFACT_EVIDENCE_PREFIX + createHash('sha256').update(`${file}\0${workspace}`).digest('hex');
}

function deterministicVerification(run: PersistenceState, changes: ReturnType<typeof documentChanges> | null) {
  const findings: string[] = [];
  const currentEvidence = run.evidence.filter((evidence) => evidence.current);
  const documentPaths = changes?.documents;
  const pdfPaths = new Set(changes?.pdfs);
  for (const evidence of currentEvidence) {
    if (evidence.kind === 'file' && evidence.exitCode === 0 && /\.pdf$/iu.test(evidence.path ?? '')) {
      const target = workspaceRelativePath(run.projectPath, evidence.path);
      if (target) pdfPaths.add(target);
    }
  }
  const readbacks = new Map(currentEvidence.flatMap((item) => item.source === 'root-tool' && item.exitCode === 0 && item.fingerprint && item.artifactReadback
    ? [[item.fingerprint, item.artifactReadback] as const] : []));
  const readbackFor = (file: string) => readbacks.get(artifactReadbackFingerprint(file, run.progress.latestWorkspaceFingerprint));
  const fullyRead = (file: string) => fullyReadArtifact(file, readbackFor(file));
  const visualPdfs = [...pdfPaths].filter((file) => readbackFor(file)?.pdfAudit === 'render-required');
  const pdfBlocker = visualPdfs.length
    ? `Persistence cannot verify the appearance of these PDFs without page-render inspection, which pdf_read does not provide: ${visualPdfs.slice(0, 8).join(', ')}`.slice(0, 4_000)
    : null;
  if (pdfBlocker) findings.push(pdfBlocker);
  else {
    const missingPdfs = [...pdfPaths].filter((file) => !fullyRead(file));
    if (missingPdfs.length) findings.push(`Use pdf_read on every page of each final PDF. Generic shell checks do not verify PDF appearance. Missing PDF page evidence: ${missingPdfs.slice(0, 8).join(', ')}`);
  }
  const unclassifiedWrite = run.progress.unclassifiedFileWrite === true;
  const changed = unclassifiedWrite || run.progress.latestWorkspaceFingerprint !== run.progress.baselineWorkspaceFingerprint
    || currentEvidence.some((evidence) => evidence.kind === 'file' && evidence.exitCode === 0);
  const hasVerificationCommand = currentEvidence.some(isPassingCheck);
  const needsVerificationCommand = changed && !hasVerificationCommand && (unclassifiedWrite || !documentPaths);
  if (needsVerificationCommand) findings.push(missingCheckFinding(run.evidence));
  if (changed && !needsVerificationCommand && !hasVerificationCommand && documentPaths) {
    const missing = documentPaths.filter((file) => !/\.pdf$/iu.test(file) && !fullyRead(file));
    if (missing.length) findings.push(`Read every line of each final Markdown file using read. Continue truncated reads with offset. Missing full readback: ${missing.slice(0, 8).join(', ')}`);
  }
  const currentFailure = run.evidence.findLast((evidence) => evidence.current && evidence.exitCode !== undefined && evidence.exitCode !== 0 && (
    (evidence.kind === 'file' && Boolean(evidence.path))
    || ((evidence.kind === 'test' || evidence.kind === 'build' || evidence.kind === 'lint') && Boolean(evidence.command))
  ));
  if (currentFailure) findings.push(`Resolve the current failed evidence: ${currentFailure.title}. Rerun the same check, or link its failed ID to a later passing same-scope check with persistence_report.resolvedFailures.`);
  const required = run.criteria.filter((criterion) => criterion.required && criterion.status !== 'waived' && !isControlPlaneVerificationCriterion(criterion));
  if (required.length === 0) findings.push('Define at least one required completion criterion.');
  // Required work needs both a completion report and current supporting evidence.
  const supportingIds = new Set(currentEvidence.filter(isPersistenceCriterionEvidence).map((evidence) => evidence.id));
  for (const criterion of required) {
    if (criterion.status !== 'satisfied') findings.push(`Finish required criterion before completion: ${criterion.title}.`);
    if (!criterion.evidenceIds.some((id) => supportingIds.has(id))) findings.push(`Attach current non-verifier evidence to required criterion: ${criterion.title}.`);
  }
  return { pass: findings.length === 0, findings, needsVerificationCommand, pdfBlocker };
}

function parseVerificationFindings(report: string): string[] {
  return report.split('\n').map((line) => line.replace(/^[-*]\s*/u, '').trim())
    .filter((line) => line && !/^(?:VERDICT|FINDINGS|UNCERTAINTY)\s*:/iu.test(line) && !/^VERDICT\b/iu.test(line))
    .slice(0, 8);
}

function redactPersistenceDiagnostic(value: string): string {
  const redacted = '<redacted>';
  return value
    .replace(/\[(?:credential )?redacted\]\]*/giu, redacted)
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/giu, redacted)
    .replace(/(\b(?:authorization|proxy-authorization)\s*:\s*)(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/giu, `$1${redacted}`)
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/giu, `$1 ${redacted}`)
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|github_pat_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{20,})\b/gu, redacted)
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/gu, redacted)
    .replace(/(https?:\/\/[^\s/:@]+:)[^\s/@]+@/giu, `$1${redacted}@`)
    .replace(/^(\s*(?:[A-Z][A-Z0-9]*_)*(?:API_?KEY|ACCESS_?TOKEN|AUTH_?TOKEN|REFRESH_?TOKEN|CLIENT_?SECRET|PASSWORD|PASSWD|SECRET|CREDENTIALS?)\s+).*$/gimu, `$1${redacted}`)
    .replace(/(--(?:api[-_]?key|access[-_]?token|auth[-_]?token|refresh[-_]?token|client[-_]?secret|password|passwd|secret|credential)(?:\s+|=))(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&\r\n]+)/giu, `$1${redacted}`)
    .replace(/(\b(?:api[-_]?key|access[-_]?token|auth[-_]?token|refresh[-_]?token|client[-_]?secret|password|passwd|secret|authorization|cookie|set-cookie|x-api-key|credential)\b\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&}\]\r\n]+)/giu, `$1${redacted}`);
}

function safeSerialized(value: unknown): string {
  try { return JSON.stringify(value).slice(0, 16_000); }
  catch { return String(value).slice(0, 16_000); }
}

function resultText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const candidate = value as { content?: unknown; text?: unknown };
    if (typeof candidate.text === 'string') return candidate.text;
    if (typeof candidate.content === 'string') return candidate.content;
    if (Array.isArray(candidate.content)) return candidate.content.flatMap((part) => part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? [(part as { text: string }).text] : []).join('\n');
  }
  return safeSerialized(value);
}

function classifyContinuationFailure(error: unknown):
  | { kind: 'defer'; message: string }
  | { kind: 'stop'; status: 'blocked' | 'usage-limited' | 'failed'; code: string; message: string; summary: string } {
  const message = errorMessage(error).slice(0, 4_000) || 'The automatic continuation could not start.';
  const rawCode = error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : 'CONTINUATION_FAILED';
  const code = rawCode.replace(/[^A-Za-z0-9_-]/gu, '_').slice(0, 100) || 'CONTINUATION_FAILED';
  const fingerprint = `${code} ${message}`.toLocaleLowerCase();
  if (/\bstale\b|idle runtime lease|\brun[_ -]?active\b|queued user/u.test(fingerprint)) return { kind: 'defer', message };
  if (/usage|quota|rate.?limit|credits?|token.?limit|\b429\b/u.test(fingerprint)) {
    return { kind: 'stop', status: 'usage-limited', code, message, summary: 'Provider usage is unavailable; the run remains persisted.' };
  }
  if (/permission|approval|access.?denied|unauthori[sz]ed|auth.?required|untrusted|sandbox|provider.?unavailable|offline|network|connection/u.test(fingerprint)) {
    return { kind: 'stop', status: 'blocked', code, message, summary: 'Automatic continuation is blocked by the current environment or policy.' };
  }
  return { kind: 'stop', status: 'failed', code, message, summary: 'Automatic continuation could not start.' };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
