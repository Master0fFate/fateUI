import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { goalElapsedMs as elapsed } from '../../../shared/goalTime';
import { GOALMAX_VERIFICATION_DETAIL } from '../../../shared/goalTaskDefaults';
import type { AgentSessionEvent, ToolDefinition } from '@earendil-works/pi-coding-agent';
import {
  GOALMAX_MAX_ASSIGNMENTS,
  GOALMAX_MAX_CRITERIA,
  GOALMAX_MAX_EVIDENCE,
  GOALMAX_MAX_STEERING,
  GOALMAX_STEERING_TEXT_LIMIT,
  goalMaxClientView,
  goalMaxControlInputSchema,
  goalMaxCreateInputSchema,
  goalMaxStateSchema,
  goalMaxUpdateInputSchema,
  type GoalMaxChildAssignment,
  type GoalMaxClearResult,
  type GoalMaxControlInput,
  type GoalMaxCreateInput,
  type GoalMaxEvent,
  type GoalMaxEvidence,
  type GoalMaxPhase,
  type GoalMaxState,
  type GoalMaxSteering,
  type GoalMaxUpdateInput,
} from '../../../shared/contracts/goalmaxxing';
import type { ModelInfo, PermissionLevel, ThinkingLevel } from '../../../shared/contracts/ipc';
import { createGoalMaxTools, type GoalMaxCompletionInput, type GoalMaxReportInput } from './GoalMaxTools';
import { GoalMaxProgressEngine, UNAVAILABLE_WORKSPACE_FINGERPRINT, classifyGoalMaxTool, documentChanges, goalMaxCheckRan, goalMaxCommandKind, isReadOnlyWorkspaceCommand, stableWorkspaceCapture, workspaceArtifactBaseline, type ToolObservation, type WorkspaceSnapshot } from './GoalMaxProgressEngine';
import { artifactReadAttestation, mergeArtifactReadback, type ArtifactRead } from './GoalMaxArtifactRead';
import { goalMaxCapsule, goalMaxVerificationPrompt } from './GoalMaxPrompt';
import { InMemoryGoalMaxRepository, type GoalMaxPersistence, type GoalMaxPublicationGuard } from './GoalMaxRepository';
import { GoalMaxScheduler } from './GoalMaxScheduler';
import type { TaskService } from '../tasks/TaskService';
import { continuationBlocker, failedBatchFingerprint, goalMaxResearchProgress, goalMaxScopeOverlap, restartProgress, type ToolBatch } from './GoalMaxStallDetector';
import {
  appendGoalMaxTimeline,
  createGoalMaxCriterion,
  GOALMAX_TASK_PLAN_TIMELINE_PREFIX,
  GOALMAX_VERIFICATION_TITLE,
  hasGoalMaxTaskPlan,
  isGoalMaxTerminal,
  normalizeGoalMaxBrief,
  reconcileGoalMaxReferences,
  criterionEvidenceFilter,
  transitionGoalMax,
} from './GoalMaxStateMachine';

export interface GoalMaxRuntimeChildObservation {
  key: string;
  kind: GoalMaxEvidence['kind'];
  title: string;
  summary: string;
  timestamp: number;
  meaningful: boolean;
  unclassifiedWrite?: boolean;
  path?: string;
  command?: string;
  exitCode?: number;
}

export interface GoalMaxRuntimeChild {
  nodeId: string;
  teamId?: string;
  label: string;
  objective: string;
  status: GoalMaxChildAssignment['status'];
  permissionLevel: PermissionLevel;
  requestedModel: Pick<ModelInfo, 'provider' | 'id' | 'name'> | null;
  effectiveModel: Pick<ModelInfo, 'provider' | 'id' | 'name'> | null;
  requestedThinking: ThinkingLevel | null;
  effectiveThinking: ThinkingLevel | null;
  startedAt: number | null;
  endedAt: number | null;
  result: string | null;
  error: string | null;
  observations: GoalMaxRuntimeChildObservation[];
}

export interface GoalMaxRuntimeSnapshot {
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
  children: GoalMaxRuntimeChild[];
}

function activeWorkflowCount(runtime: GoalMaxRuntimeSnapshot | null | undefined): number {
  return Math.max(0, runtime?.activeWorkflows ?? 0);
}

function runtimeHasDelegatedWork(runtime: GoalMaxRuntimeSnapshot | null | undefined): boolean {
  return (runtime?.activeChildren ?? 0) > 0 || activeWorkflowCount(runtime) > 0;
}

/** A policy or workspace decision that another model turn cannot fix. */
export class GoalVerificationRequiresInput extends Error {}

export interface GoalMaxVerificationResult {
  verdict: 'pass' | 'fail';
  report: string;
  nodeId?: string;
  infrastructureFailure?: 'timeout' | 'unavailable';
  onEvidenceSaved?(): Promise<void>;
}

export interface GoalMaxCoordinatorHost {
  beforePersistentTurn?(): Promise<void>;
  allowsAutomaticContinuation?(sessionId: string): boolean;
  explicitIntentAdmitted?(sessionId: string): void;
  runtime(sessionId: string): GoalMaxRuntimeSnapshot | null;
  startGoal(sessionId: string, objective: string, capsule: string): Promise<boolean>;
  continueGoal(sessionId: string, capsule: string, goalId: string, revision: number): Promise<void>;
  steerGoal(sessionId: string, capsule: string, goalId: string, revision: number): Promise<void>;
  abortGoal(sessionId: string): Promise<void>;
  verifyGoal(sessionId: string, prompt: string): Promise<GoalMaxVerificationResult>;
  persistSessionEvent(sessionId: string, state: GoalMaxState): void;
  emit(event: GoalMaxEvent): void;
}

type BufferedEvidence = { evidence: GoalMaxEvidence | null; observation: ToolObservation | null; before: WorkspaceSnapshot | undefined; after: WorkspaceSnapshot | undefined; concurrent: boolean | undefined; readback: ArtifactRead | undefined; unclassifiedWrite?: boolean };
type ObservationBuffer = { items: BufferedEvidence[]; timer: ReturnType<typeof setTimeout> };
type ToolStart = { name: string; input: string; before?: WorkspaceSnapshot; after?: WorkspaceSnapshot; concurrent?: boolean; readback?: ArtifactRead };
type TurnMarker = {
  toolCount: number;
  meaningful: boolean;
  novelInvestigation: boolean;
  latestAssistantText: string;
  usedTool?: boolean;
  failedBatch?: { hash: string; count: number };
  repeatedToolFailure?: boolean;
  interruption?: 'aborted' | 'provider' | 'usage' | undefined;
};
interface GoalMaxCommitGuard extends GoalMaxPublicationGuard {
  recover(previous: GoalMaxState, rejection: GoalMaxCompletionRejected, now: number): GoalMaxState;
}
class GoalMaxOperationSuperseded extends Error {}
class GoalMaxCompletionRejected extends Error {
  constructor(message: string, readonly workspace?: WorkspaceSnapshot) { super(message); }
}

export type GoalMaxEvidenceRejectionReason = 'unknown' | 'stale' | 'verification' | 'exit-code' | 'gate';
export interface GoalMaxEvidenceRejection {
  evidenceId: string;
  reason: GoalMaxEvidenceRejectionReason;
  detail: string;
}
/** Explicit per-criterion rejection returned when a requested update cannot be honored. */
export interface GoalMaxUpdateRejection {
  criterionId: string;
  title: string;
  requestedStatus: 'pending' | 'active' | 'satisfied' | 'failed';
  appliedStatus: 'pending' | 'active' | 'satisfied' | 'failed' | null;
  rejections: GoalMaxEvidenceRejection[];
  message: string;
}

const activeGoalStatuses = new Set<GoalMaxState['status']>(['normalising', 'active', 'verifying']);
const MAX_BUFFERED_OBSERVATIONS = 64;
const MAX_TRACKED_TOOL_STARTS = 128;
const WORKSPACE_TOOLS: ReadonlySet<string> = new Set(['write', 'edit', 'pdf_fill', 'pdf_create', 'bash', 'computer']);
const ARTIFACT_READ_TOOLS = new Set(['read', 'pdf_read']);
const ARTIFACT_EVIDENCE_PREFIX = 'artifact-readback:';
const WORKSPACE_VERIFICATION_BLOCKER = 'Persistence could not capture a reliable workspace snapshot. Restore access or reduce the workspace within the capture limits, then resume and rerun any required checks.';
const UNBOUND_VERIFICATION = 'No reliable before/after workspace snapshot was available. ';
const SHELL_VERIFICATION_BLOCKER = 'Changes need a current test, build, lint, or typecheck result, but Bash is unavailable at the selected permission. Verification did not run. Review the changes or resume with a user-authorized permission that can run the check.';

const INTERRUPTED_TURN = 'The last turn was interrupted. Check its effects before resuming.';
const INTERRUPTED_CHILD = 'Delegated work was interrupted. Review the results before resuming.';

function hasUnsettledTurn(goal: GoalMaxState): boolean {
  return goal.executionState !== 'idle' || goal.continuation.pending || goal.status === 'verifying';
}

function hasUnsettledChild(goal: GoalMaxState): boolean {
  return goal.childAssignments.some((item) => item.status === 'pending' || item.status === 'running');
}

export class GoalMaxCoordinator {
  private readonly states = new Map<string, GoalMaxState>();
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
  private readonly verificationRuns = new Map<string, Promise<void>>();
  private readonly userInputEpochs = new Map<string, number>();
  private readonly failClosedStates = new Map<string, GoalMaxState>();
  private readonly controlPersistenceInhibitions = new Set<string>();
  private readonly completionFences = new Set<string>();
  private readonly completionFenceConflicts = new Map<string, string>();
  private readonly artifactChecks = new Map<string, { fingerprint: string; changes: ReturnType<typeof documentChanges> }>();
  private readonly scheduler = new GoalMaxScheduler();

  constructor(
    private readonly host: GoalMaxCoordinatorHost,
    private readonly repository: GoalMaxPersistence = new InMemoryGoalMaxRepository(),
    private readonly progressEngine = new GoalMaxProgressEngine(),
    private readonly taskService: TaskService | null = null,
  ) {}

  static isWorkspaceTool(name: string): boolean {
    return WORKSPACE_TOOLS.has(name) || ARTIFACT_READ_TOOLS.has(name);
  }

  createTools(): ToolDefinition[] {
    return createGoalMaxTools(this);
  }

  /** History browsing must never recover a lease, rewrite state or schedule work. */
  async preview(projectPath: string, sessionId: string): Promise<GoalMaxState | null> {
    const restored = await this.repository.load(projectPath, sessionId);
    if (!restored) return null;
    const inhibited = this.failClosedStates.get(sessionId);
    const goal = inhibited?.id === restored.id && inhibited.projectPath === projectPath ? inhibited : restored;
    const view = this.recoveryView(goalMaxStateSchema.parse(normalizeGoalReferences(goal)));
    if (!view.persistence || (view.status !== 'active' && view.status !== 'verifying')) return view;
    // An unloaded transcript has no live turn, verifier or scheduler. Offer
    // Resume without claiming work is happening or touching the checkpoint.
    const reason = hasUnsettledTurn(view) ? INTERRUPTED_TURN
      : hasUnsettledChild(view) ? INTERRUPTED_CHILD : 'Work stopped between turns. Resume to continue.';
    return { ...view, status: 'blocked', executionState: 'idle', blockedReason: reason,
      continuation: { ...view.continuation, pending: false, reason } };
  }

  async bind(projectPath: string, sessionId: string, resumeOnBind = true): Promise<GoalMaxState | null> {
    const key = goalKey(projectPath, sessionId);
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
    const sanitizedOnRestore = normalizeGoalReferences(restored);
    const restoredDiagnosticsChanged = JSON.stringify(sanitizedOnRestore) !== JSON.stringify(restored);
    let goal = sanitizedOnRestore;
    const runtime = this.host.runtime(sessionId);
    const now = Date.now();
    if (hasUnsettledTurn(goal) && !isGoalMaxTerminal(goal.status)) {
      const expected = goal.revision;
      // Reconstruct context, never replay a turn whose external effects may
      // already have happened. An idle settled checkpoint can still continue.
      const needsReview = goal.persistence && (goal.status === 'active' || goal.status === 'verifying');
      const reason = needsReview ? INTERRUPTED_TURN : 'Recovered after runtime rebind.';
      goal = {
        ...goal,
        revision: expected + 1,
        status: needsReview ? 'blocked' : goal.status === 'verifying' ? 'active' : goal.status,
        blockedReason: needsReview ? reason : goal.blockedReason,
        executionState: 'idle',
        continuation: { ...goal.continuation, pending: false, reason },
        permission: runtime ? permissionSnapshot(runtime, goal.permission, now) : goal.permission,
        elapsedMs: elapsed(goal, now),
        updatedAt: now,
      };
      goal = appendGoalMaxTimeline(goal, 'goal.recovered', reason, now);
      await this.repository.save(goalMaxStateSchema.parse(normalizeGoalReferences(goal)), expected);
      this.host.persistSessionEvent(sessionId, goal);
    } else if (restoredDiagnosticsChanged) {
      const expected = goal.revision;
      goal = appendGoalMaxTimeline({ ...goal, revision: expected + 1, updatedAt: now }, 'goal.recovered', 'Sensitive diagnostic values were redacted during restore.', now);
      goal = goalMaxStateSchema.parse(normalizeGoalReferences(goal));
      await this.repository.save(goal, expected);
      this.host.persistSessionEvent(sessionId, goal);
    }
    if (!isGoalMaxTerminal(goal.status)) {
      const workspace = await this.progressEngine.capture(projectPath);
      const matchesBaseline = workspaceAvailable(workspace) && (workspace.fingerprint === goal.progress.baselineWorkspaceFingerprint
        || workspace.legacyFingerprint === goal.progress.baselineWorkspaceFingerprint);
      const restoredBaseline = matchesBaseline && !goal.progress.artifactBaseline ? workspaceArtifactBaseline(workspace) : undefined;
      const changed = workspace.fingerprint !== goal.progress.latestWorkspaceFingerprint;
      const review = goal.persistence && goal.status === 'active' ? (
        !runtime?.projectTrusted || !goal.permission.projectTrusted || runtime.permissionLevel !== goal.permission.permissionLevel
          ? 'Project trust or permissions changed. Review access before resuming.'
          : !workspaceAvailable(workspace) || changed ? 'The workspace changed or could not be verified. Review it before resuming.'
            : hasUnsettledChild(goal) ? INTERRUPTED_CHILD : null
      ) : null;
      if (changed || restoredBaseline || review) {
        const expected = goal.revision;
        const timestamp = Date.now();
        const evidence = reconcileWorkspaceEvidence(goal, workspace, timestamp);
        goal = appendGoalMaxTimeline({
          ...goal,
          revision: expected + 1,
          ...(review ? { status: 'blocked' as const, blockedReason: review, continuation: { ...goal.continuation, pending: false, reason: review } } : {}),
          evidence,
          progress: {
            ...goal.progress,
            baselineWorkspaceFingerprint: matchesBaseline ? workspace.fingerprint : goal.progress.baselineWorkspaceFingerprint,
            ...(restoredBaseline ? { artifactBaseline: restoredBaseline } : {}),
            changedFileCount: workspace.changedFileCount,
            latestWorkspaceFingerprint: workspace.fingerprint,
            latestEvidenceAt: timestamp,
          },
          elapsedMs: elapsed(goal, timestamp),
          updatedAt: timestamp,
        }, 'goal.recovered', review ?? 'Workspace evidence reconciled after runtime rebind.', timestamp);
        goal = goalMaxStateSchema.parse(normalizeGoalReferences(goal));
        await this.repository.save(goal, expected);
        this.host.persistSessionEvent(sessionId, goal);
      }
    }
    this.states.set(key, goal);
    this.loadedBindings.set(sessionId, { key, savedRevision: restored.revision, recoveredRevision: goal.revision });
    const retainedInhibition = this.failClosedStates.get(sessionId);
    const visibleGoal = this.recoveryView(retainedInhibition?.id === goal.id && retainedInhibition.projectPath === goal.projectPath ? retainedInhibition : goal);
    this.emitGoalEvent(snapshotEvent(visibleGoal));
    // Re-bind the canonical task list after restart, including achieved goals.
    // This repairs a completion projection that could not be written before the
    // prior process exited. Cancelled goals are detached only by explicit clear.
    if (goal.status !== 'cancelled') await this.taskService?.syncGoal(goal.projectPath, goal.sessionId, goal).catch(() => undefined);
    if (resumeOnBind && goal.status === 'active') this.schedule(goal, 'runtime-bind');
    return structuredClone(visibleGoal);
  }

  unbind(sessionId: string): void {
    this.loadedBindings.delete(sessionId);
    const goal = this.stateForSession(sessionId);
    if (!goal) return;
    this.scheduler.cancel(goal.id);
    this.toolStarts.delete(sessionId);
    this.turnMarkers.delete(sessionId);
    const buffer = this.observationBuffers.get(goal.id);
    if (buffer) clearTimeout(buffer.timer);
    void this.flushObservations(sessionId).catch(() => undefined);
  }

  hasLoaded(projectPath: string, sessionId: string): boolean {
    return this.loadedBindings.get(sessionId)?.key === goalKey(projectPath, sessionId);
  }

  /** Only the bind's own reconciliation writes may advance a cold editor's revision. */
  matchesBoundPreview(projectPath: string, sessionId: string, preview: GoalMaxState | null): boolean {
    const key = goalKey(projectPath, sessionId);
    const binding = this.loadedBindings.get(sessionId);
    const current = this.states.get(key);
    return binding?.key === key && preview?.id === current?.id
      && preview?.revision === binding.savedRevision && current?.revision === binding.recoveredRevision;
  }

  get(projectPath: string, sessionId: string): GoalMaxState | null {
    const goal = this.states.get(goalKey(projectPath, sessionId));
    if (!goal) return null;
    const failClosed = this.failClosedStates.get(sessionId);
    return structuredClone(this.recoveryView(failClosed?.id === goal.id && failClosed.projectPath === goal.projectPath ? failClosed : goal));
  }

  async create(inputValue: GoalMaxCreateInput, sessionId = '', launch?: {
    assertCurrent(): void;
    start(): Promise<boolean>;
  }): Promise<GoalMaxState> {
    const input = goalMaxCreateInputSchema.parse(inputValue);
    const runtime = this.requireRuntime(sessionId);
    const key = goalKey(runtime.projectPath, runtime.sessionId);
    const existing = this.states.get(key) ?? await this.repository.load(runtime.projectPath, runtime.sessionId);
    if (existing) {
      if (!launch || !isGoalMaxTerminal(existing.status)) throw new Error(isGoalMaxTerminal(existing.status)
        ? 'Clear the finished goal before starting a new one.' : 'This session already has an active goal.');
      launch.assertCurrent();
      await this.archive(existing);
      await this.host.beforePersistentTurn?.();
    }
    const normalized = normalizeGoalMaxBrief(input.objective);
    const workspace = await this.progressEngine.capture(runtime.projectPath);
    const baseline = workspaceArtifactBaseline(workspace);
    const now = Date.now();
    const id = `goal-${randomUUID()}`;
    let originalBriefRef: string | null = null;
    let originalBriefHash: string | null = null;
    if (normalized.preserveBrief) {
      const saved = await this.repository.saveBrief(runtime.projectPath, runtime.sessionId, id, input.objective);
      originalBriefRef = saved.ref;
      originalBriefHash = saved.hash;
    }
    const criteria = normalized.criteria.map((criterion) => createGoalMaxCriterion(criterion, now));
    let goal: GoalMaxState = {
      schemaVersion: 2,
      ...(launch ? { persistence: true } : {}),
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
      executionState: launch ? 'running-root' : 'idle',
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
    goal = appendGoalMaxTimeline(goal, 'goal.created', 'Goal created and persisted before execution.', now);
    goal = goalMaxStateSchema.parse(goal);
    launch?.assertCurrent();
    await this.repository.save(goal, null);
    this.states.set(key, goal);
    this.sessionKeys.set(runtime.sessionId, key);
    this.host.persistSessionEvent(runtime.sessionId, goal);
    // Slider submissions use the regular prompt path. Its admission callback
    // records fresh intent only after Pi accepts the user's message.
    if (!launch) this.host.explicitIntentAdmitted?.(runtime.sessionId);
    this.emitGoalEvent(snapshotEvent(goal));
    // Bind the canonical task list to this goal's required criteria on creation.
    // Let the goal and its derived tasks reach the lifecycle journal before
    // Home revalidates the checkout and permission grant for the first turn.
    await this.taskService?.syncGoal(runtime.projectPath, runtime.sessionId, goal).catch(() => undefined);
    try {
      await this.host.beforePersistentTurn?.();
      launch?.assertCurrent();
      const current = this.stateForSession(runtime.sessionId);
      if (current?.id !== goal.id || current.status !== 'active') throw new GoalMaxOperationSuperseded();
      const accepted = launch ? await launch.start() : await this.host.startGoal(runtime.sessionId, goal.objective, goalMaxCapsule(goal));
      if (!accepted) throw new Error('Pi rejected the goal before starting.');
    } catch (error) {
      const pending = this.stateForSession(runtime.sessionId);
      if (pending?.id !== goal.id || pending.status !== 'active') throw error;
      if (launch && pending.revision === 1) {
        // No SDK turn began. A rejected draft stays editable, never runnable.
        await this.archive(goal);
        throw error;
      }
      await this.mutate(runtime.sessionId, (current, timestamp) => appendGoalMaxTimeline({
        ...current,
        status: 'failed', executionState: 'idle', failure: { code: 'GOAL_START_FAILED', message: errorMessage(error), retryable: true },
        revision: current.revision + 1, updatedAt: timestamp,
      }, 'goal.blocked', 'Goal start failed before the first turn.', timestamp));
      throw error;
    }
    return structuredClone(this.requireState(runtime.sessionId));
  }

  async control(inputValue: GoalMaxControlInput, sessionId = ''): Promise<GoalMaxState> {
    const input = goalMaxControlInputSchema.parse(inputValue);
    const runtime = this.requireRuntime(sessionId);
    let goal = this.requireState(runtime.sessionId);
    if (this.completionFences.has(runtime.sessionId)) {
      this.completionFenceConflicts.set(runtime.sessionId, 'A goal control action arrived during the completion gate.');
    }
    if (input.action === 'cancel') {
      const failures: unknown[] = [];
      try { await this.flushObservations(runtime.sessionId); } catch (error) { failures.push(error); }
      goal = this.requireState(runtime.sessionId);
      if (goal.status !== 'completed') {
        this.scheduler.cancel(goal.id);
        if (goal.status !== 'cancelled') {
          try {
            await this.mutate(runtime.sessionId, (current, now) => appendGoalMaxTimeline({
              ...transitionGoalMax(current, 'cancelled', now),
              revision: current.revision + 1,
              tokensUsed: Math.max(0, (this.host.runtime(runtime.sessionId)?.tokensUsed ?? current.tokenBaseline + current.tokensUsed) - current.tokenBaseline),
              elapsedMs: elapsed(current, now),
              blockedReason: input.reason?.trim() || null,
              continuation: { ...current.continuation, pending: false, reason: 'Cancelled by the user.' },
              childAssignments: current.childAssignments.map((assignment) => assignment.status === 'running' || assignment.status === 'pending'
                ? { ...assignment, status: 'cancelled' as const, endedAt: now }
                : assignment),
            }, 'goal.cancelled', input.reason?.trim() || 'Goal cancelled by the user.', now));
          } catch (error) {
            failures.push(error);
            this.inhibitAfterControlPersistenceFailure(runtime.sessionId, 'cancellation', error);
          }
        }
        try { await this.host.abortGoal(runtime.sessionId); } catch (error) { failures.push(error); }
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, 'Goal cancellation was only partially completed.');
      return structuredClone(this.requireState(runtime.sessionId));
    }
    if (isGoalMaxTerminal(goal.status)) throw new Error('Clear this finished goal before changing it.');
    if (input.action === 'pause') {
      this.scheduler.cancel(goal.id);
      try {
        await this.mutate(runtime.sessionId, (current, now) => appendGoalMaxTimeline({
          ...transitionGoalMax(current, 'paused', now), revision: current.revision + 1,
          tokensUsed: Math.max(0, (this.host.runtime(runtime.sessionId)?.tokensUsed ?? current.tokenBaseline + current.tokensUsed) - current.tokenBaseline),
          elapsedMs: elapsed(current, now),
          blockedReason: input.reason?.trim() || null,
          continuation: { ...current.continuation, pending: false, reason: input.reason?.trim() || 'Paused by the user.' },
        }, 'goal.paused', input.reason?.trim() || 'Goal paused by the user.', now));
      } catch (error) {
        this.inhibitAfterControlPersistenceFailure(runtime.sessionId, 'pause', error);
        throw error;
      }
    } else if (input.action === 'resume') {
      await this.mutate(runtime.sessionId, (current, now) => {
        const live = this.host.runtime(runtime.sessionId);
        const active = transitionGoalMax(current, 'active', now);
        return appendGoalMaxTimeline({
          ...active, revision: current.revision + 1, blockedReason: null, failure: null,
          progress: restartProgress(current.progress),
          permission: live ? permissionSnapshot(live, current.permission, now) : current.permission,
          continuation: { ...current.continuation, pending: false, reason: 'Resumed by the user.' },
        }, 'goal.resumed', 'Goal resumed with current runtime policy.', now);
      });
      this.host.explicitIntentAdmitted?.(runtime.sessionId);
      this.clearFailClosedState(runtime.sessionId, true);
      const resumed = this.requireState(runtime.sessionId);
      this.schedule(resumed, 'user-resume');
    } else if (input.action === 'checkpoint') {
      await this.checkpoint(runtime.sessionId, 'User requested checkpoint.');
    } else {
      await this.requestVerification(goal, 'User requested verification.');
    }
    return this.get(runtime.projectPath, runtime.sessionId) ?? structuredClone(this.requireState(runtime.sessionId));
  }

  async update(inputValue: GoalMaxUpdateInput): Promise<GoalMaxState> {
    const input = goalMaxUpdateInputSchema.parse(inputValue);
    const runtime = this.requireRuntime();
    const current = this.requireState(runtime.sessionId);
    if (isGoalMaxTerminal(current.status)) throw new Error('Clear this finished goal before replacing it.');
    if (current.revision !== input.expectedRevision) throw new Error('The goal changed while it was being edited. Reopen the editor and retry.');
    this.invalidateUserInput(runtime.sessionId);
    const normalized = input.objective ? normalizeGoalMaxBrief(input.objective) : null;
    let briefRef = current.originalBriefRef;
    let briefHash = current.originalBriefHash;
    if (input.objective) {
      if (normalized?.preserveBrief) {
        const saved = await this.repository.saveBrief(current.projectPath, current.sessionId, current.id, input.objective);
        briefRef = saved.ref;
        briefHash = saved.hash;
      } else {
        briefRef = null;
        briefHash = null;
      }
    }
    await this.mutate(runtime.sessionId, (goal, now) => {
      if (goal.revision !== input.expectedRevision) throw new Error('The goal changed while it was being edited. Reopen the editor and retry.');
      const existingById = new Map(goal.criteria.map((criterion) => [criterion.id, criterion]));
      const criteria = input.criteria
        ? input.criteria.map((criterion) => {
            const existing = criterion.id ? existingById.get(criterion.id) : undefined;
            const { title, description, required } = criterion;
            if (existing && existing.title === title && existing.description === description && existing.required === required) return existing;
            // A replacement is new work. A fresh identity also detaches reverse
            // links from old evidence, child assignments and late reports.
            return createGoalMaxCriterion({ title, description, required }, now);
          })
        : goal.criteria;
      const tokenLimit = input.tokenLimit === undefined ? goal.budget.tokenLimit : input.tokenLimit;
      const timeLimitMs = input.timeLimitMs === undefined ? goal.budget.timeLimitMs : input.timeLimitMs;
      const status: GoalMaxState['status'] = goal.status === 'paused' ? 'paused' : 'active';
      const next: GoalMaxState = {
        ...goal,
        revision: goal.revision + 1,
        objective: normalized?.objective ?? goal.objective,
        originalBriefRef: input.objective ? briefRef : goal.originalBriefRef,
        originalBriefHash: input.objective ? briefHash : goal.originalBriefHash,
        criteria,
        ...(input.criteria && { criterionEdits: [
          ...(goal.criterionEdits ?? []),
          ...criteria.filter((item) => !existingById.has(item.id)).map(({ id }) => ({
            criterionId: id, changedAt: now, lastEvidenceId: goal.evidence.at(-1)?.id ?? null,
          })),
        ] }),
        verificationLevel: input.verificationLevel ?? goal.verificationLevel,
        agentStrategy: input.agentStrategy ?? goal.agentStrategy,
        progress: restartProgress(goal.progress),
        budget: { tokenLimit, timeLimitMs, source: tokenLimit !== null || timeLimitMs !== null ? 'user-explicit' as const : null },
        status,
        executionState: goal.status === 'verifying' || goal.executionState === 'waiting' ? 'idle' : goal.executionState,
        blockedReason: null,
        completedAt: null,
        evidence: goal.evidence.map((evidence) => evidence.kind === 'verification' ? { ...evidence, current: false } : evidence),
        updatedAt: now,
      };
      return appendGoalMaxTimeline(next, 'goal.updated', 'Goal objective, criteria, or execution policy changed.', now);
    });
    this.clearFailClosedState(runtime.sessionId);
    const updated = this.requireState(runtime.sessionId);
    if (runtime.streaming) await this.host.steerGoal(runtime.sessionId, goalMaxCapsule(updated), updated.id, updated.revision).catch(() => undefined);
    else if (updated.status === 'active') this.schedule(updated, 'goal-edit');
    return structuredClone(updated);
  }

  async prepareUserTurn(sessionId: string): Promise<GoalMaxState | null> {
    const existing = this.stateForSession(sessionId);
    if (!existing || isGoalMaxTerminal(existing.status)) return existing ? structuredClone(existing) : null;
    this.invalidateUserInput(sessionId);
    this.scheduler.cancel(existing.id);
    await this.mutate(sessionId, (current, now) => {
      if (current.id !== existing.id || isGoalMaxTerminal(current.status)) throw new GoalMaxOperationSuperseded();
      const resumes = current.status === 'blocked' || current.status === 'failed' || current.status === 'verifying';
      const active = resumes ? transitionGoalMax(current, 'active', now) : current;
      return appendGoalMaxTimeline({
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
      if (!(error instanceof GoalMaxOperationSuperseded)) throw error;
    });
    const latest = this.stateForSession(sessionId);
    if (latest?.id === existing.id && !isGoalMaxTerminal(latest.status)) this.clearFailClosedState(sessionId);
    return latest ? structuredClone(latest) : null;
  }

  private invalidateUserInput(sessionId: string): void {
    this.userInputEpochs.set(sessionId, (this.userInputEpochs.get(sessionId) ?? 0) + 1);
    if (this.completionFences.has(sessionId)) this.completionFenceConflicts.set(sessionId, 'New user work arrived during the completion gate.');
  }

  async recordSteering(sessionId: string, textValue: string, behavior: GoalMaxSteering['behavior']): Promise<GoalMaxState | null> {
    const existing = this.stateForSession(sessionId);
    const text = textValue.trim().slice(0, GOALMAX_STEERING_TEXT_LIMIT);
    if (!existing || !text || isGoalMaxTerminal(existing.status)) return existing ? structuredClone(existing) : null;
    // A steering change during the atomic completion gate must reject that
    // completion; record a conflict the guard reads after its durable save.
    if (this.completionFences.has(sessionId)) this.completionFenceConflicts.set(sessionId, 'New user steering arrived during the completion gate.');
    const resumesExecution = existing.status === 'blocked' || existing.status === 'failed' || existing.status === 'verifying'
      || existing.status === 'budget-limited' || existing.status === 'usage-limited';
    if (resumesExecution) this.scheduler.cancel(existing.id);
    await this.mutate(sessionId, (current, now) => {
      const reactivated = current.status === 'blocked' || current.status === 'failed' || current.status === 'verifying'
        || current.status === 'budget-limited' || current.status === 'usage-limited';
      const active = reactivated ? transitionGoalMax(current, 'active', now) : current;
      const runtime = this.host.runtime(sessionId);
      const executionState: GoalMaxState['executionState'] = runtime
        ? runtime.streaming
          ? 'running-root'
          : runtimeHasDelegatedWork(runtime)
            ? 'running-children'
            : 'idle'
        : active.executionState;
      const steering: GoalMaxSteering = {
        id: `steering-${randomUUID()}`,
        text,
        behavior,
        timestamp: now,
        revision: current.revision + 1,
      };
      return appendGoalMaxTimeline({
        ...active,
        revision: current.revision + 1,
        phase: current.phase === 'verification' ? 'implementation' : current.phase,
        executionState,
        steering: [...current.steering, steering].slice(-GOALMAX_MAX_STEERING),
        progress: restartProgress(current.progress),
        evidence: current.evidence.map((evidence) => evidence.kind === 'verification' ? { ...evidence, current: false } : evidence),
        blockedReason: reactivated ? null : current.blockedReason,
        failure: reactivated ? null : current.failure,
        continuation: reactivated ? { ...current.continuation, pending: false, reason: 'User steering resumed the goal.' } : current.continuation,
        updatedAt: now,
      }, 'steering.recorded', 'User update accepted into the active Persistence objective.', now);
    });
    this.clearFailClosedState(sessionId);
    const updated = this.requireState(sessionId);
    await this.redeliverSteering(sessionId, updated);
    return structuredClone(updated);
  }

  async updateSteering(sessionId: string, steeringId: string, textValue: string): Promise<GoalMaxState | null> {
    const existing = this.stateForSession(sessionId);
    const text = textValue.trim().slice(0, GOALMAX_STEERING_TEXT_LIMIT);
    if (!existing || !text || isGoalMaxTerminal(existing.status)) return existing ? structuredClone(existing) : null;
    if (!existing.steering.some((item) => item.id === steeringId)) throw new Error('That goal update is no longer listed.');
    if (this.completionFences.has(sessionId)) this.completionFenceConflicts.set(sessionId, 'A goal update edit arrived during the completion gate.');
    await this.mutate(sessionId, (current, now) => {
      if (!current.steering.some((item) => item.id === steeringId)) throw new GoalMaxOperationSuperseded();
      return appendGoalMaxTimeline({
        ...current,
        revision: current.revision + 1,
        steering: current.steering.map((item) => item.id === steeringId ? { ...item, text, timestamp: now } : item),
        updatedAt: now,
      }, 'steering.updated', 'Goal update edited by the user.', now);
    });
    this.clearFailClosedState(sessionId);
    const updated = this.requireState(sessionId);
    await this.redeliverSteering(sessionId, updated);
    return structuredClone(updated);
  }

  async removeSteering(sessionId: string, steeringId: string): Promise<GoalMaxState | null> {
    const existing = this.stateForSession(sessionId);
    if (!existing) return null;
    if (!existing.steering.some((item) => item.id === steeringId)) return structuredClone(existing);
    if (this.completionFences.has(sessionId)) this.completionFenceConflicts.set(sessionId, 'A goal update was withdrawn during the completion gate.');
    await this.mutate(sessionId, (current, now) => appendGoalMaxTimeline({
      ...current,
      revision: current.revision + 1,
      steering: current.steering.filter((item) => item.id !== steeringId),
      updatedAt: now,
    }, 'steering.removed', 'Goal update withdrawn by the user.', now));
    this.clearFailClosedState(sessionId);
    const updated = this.requireState(sessionId);
    await this.redeliverSteering(sessionId, updated);
    return structuredClone(updated);
  }

  /** Deliver edited/withdrawn steering to the running root or the next idle continuation. */
  private async redeliverSteering(sessionId: string, updated: GoalMaxState): Promise<void> {
    const runtime = this.host.runtime(sessionId);
    if (updated.status !== 'active' || !runtime) return;
    if (runtime.idle && updated.executionState === 'idle') {
      this.schedule(updated, 'user-steering');
      return;
    }
    // Active roots receive the current capsule; idle continuations rebuild it
    // from durable state rather than accumulating hidden SDK next-turn messages.
    await this.host.steerGoal(sessionId, goalMaxCapsule(updated), updated.id, updated.revision).catch(() => undefined);
  }

  async clear(): Promise<GoalMaxClearResult> {
    const runtime = this.requireRuntime();
    let goal = this.requireState(runtime.sessionId);
    if (!isGoalMaxTerminal(goal.status)) {
      await this.control({ action: 'cancel', reason: 'Cleared by the user.' });
      goal = this.requireState(runtime.sessionId);
    } else if (goal.status === 'cancelled') {
      // A previous cancellation may have persisted before process cleanup
      // failed. Retrying clear must retry the idempotent runtime abort.
      await this.host.abortGoal(runtime.sessionId);
    }
    return this.archive(goal);
  }

  private async archive(goal: GoalMaxState): Promise<GoalMaxClearResult> {
    this.scheduler.cancel(goal.id);
    await this.repository.archiveAndClear(goal);
    this.discardTransientState(goal);
    // The goal is gone; remove its mirrored tasks from the canonical list so the
    // session returns to an ordinary (goal-free) task list.
    await this.taskService?.detachGoal(goal.projectPath, goal.sessionId, goal.id).catch(() => undefined);
    this.states.delete(goalKey(goal.projectPath, goal.sessionId));
    this.sessionKeys.delete(goal.sessionId);
    this.emitGoalEvent({ type: 'goalmax.cleared', projectPath: goal.projectPath, sessionId: goal.sessionId, goalId: goal.id, timestamp: Date.now() });
    return { cleared: true, archivedGoalId: goal.id };
  }

  async deleteSession(projectPath: string, sessionId: string): Promise<void> {
    const goal = this.states.get(goalKey(projectPath, sessionId));
    if (goal) this.discardTransientState(goal);
    this.states.delete(goalKey(projectPath, sessionId));
    this.sessionKeys.delete(sessionId);
    this.loadedBindings.delete(sessionId);
    this.failClosedStates.delete(sessionId);
    this.controlPersistenceInhibitions.delete(sessionId);
    await this.repository.deleteSession(projectPath, sessionId);
  }

  hasRunnableGoal(sessionId: string): boolean {
    const goal = this.stateForSession(sessionId);
    return Boolean(goal && !this.executionInhibited(sessionId) && activeGoalStatuses.has(goal.status));
  }

  async statusForModel(sessionId: string, briefOffset?: number): Promise<{ text: string; details: GoalMaxState }> {
    await this.flushObservations(sessionId);
    const stored = this.requireState(sessionId);
    const failClosed = this.failClosedStates.get(sessionId);
    const goal = this.recoveryView(failClosed?.id === stored.id ? failClosed : stored);
    if (briefOffset !== undefined) {
      const brief = goal.originalBriefRef ? await this.repository.readBrief(goal) : goal.objective;
      const live = this.requireState(sessionId);
      if (live.id !== goal.id || live.originalBriefHash !== goal.originalBriefHash || live.objective !== goal.objective) {
        throw new GoalMaxOperationSuperseded();
      }
      if (!Number.isSafeInteger(briefOffset) || briefOffset < 0 || briefOffset >= brief.length
        || /[\udc00-\udfff]/u.test(brief.charAt(briefOffset))) throw new Error('Use zero or the next briefOffset from the last page.');
      let end = Math.min(brief.length, briefOffset + 8_192);
      if (end < brief.length && /[\udc00-\udfff]/u.test(brief.charAt(end))) end--;
      const next = end === brief.length ? 'End of brief' : 'Next briefOffset ' + end;
      return { text: `Saved user request · ${next}\n${brief.slice(briefOffset, end)}`, details: structuredClone(goal) };
    }
    return { text: goalMaxCapsule(goal), details: structuredClone(goal) };
  }

  async requestCompletion(sessionId: string, input: GoalMaxCompletionInput): Promise<{ text: string; details: GoalMaxState }> {
    await this.flushObservations(sessionId);
    let current = this.requireState(sessionId);
    if (this.executionInhibited(sessionId)) {
      const visible = this.get(current.projectPath, sessionId) ?? structuredClone(current);
      return { text: 'Completion was not accepted because Persistence execution is inhibited after a failed Stop persistence write. Explicitly resume the goal after storage recovers.', details: visible };
    }
    if (current.status === 'completed') {
      return { text: 'Persistence is already completed. End the current turn without calling more tools.', details: structuredClone(current) };
    }
    if (current.status === 'cancelled') {
      return { text: 'Completion was not accepted because this goal was cancelled. Clear it before starting another goal.', details: structuredClone(current) };
    }
    const summary = input.summary.trim();
    if (!summary) throw new Error('A completion summary is required.');
    if (current.status !== 'active' && current.status !== 'verifying') {
      return { text: `Completion was not accepted while Persistence is ${current.status}. Resume the goal first.`, details: structuredClone(current) };
    }
    let completionRejections: GoalMaxUpdateRejection[] = [];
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
      const reason = redactGoalMaxDiagnostic(errorMessage(error)).trim().slice(0, 4_000) || 'The evidence checkpoint was unavailable.';
      return { text: `Completion was not accepted because current evidence could not be refreshed: ${reason}`, details: structuredClone(this.requireState(sessionId)) };
    }
    if (this.executionInhibited(sessionId)) {
      const visible = this.get(current.projectPath, sessionId) ?? structuredClone(current);
      return { text: 'Completion was not accepted because Persistence execution is inhibited after a failed Stop persistence write. Explicitly resume the goal after storage recovers.', details: visible };
    }
    const preflight = this.deterministicVerification(current);
    const runtime = this.host.runtime(sessionId);
    const blocker = await this.blockForUnavailableVerification(current);
    if (blocker) {
      return { text: `Completion was not accepted. ${blocker} End this turn and report the blocker.`, details: structuredClone(this.requireState(sessionId)) };
    }
    if (runtime && runtime.activeChildren > 0) preflight.findings.push(`Wait for ${runtime.activeChildren} active child ${runtime.activeChildren === 1 ? 'task' : 'tasks'} to settle.`);
    if (activeWorkflowCount(runtime) > 0) preflight.findings.push(`Wait for ${activeWorkflowCount(runtime)} active agent ${activeWorkflowCount(runtime) === 1 ? 'workflow' : 'workflows'} to settle.`);
    if (runtime && runtime.queuedUserMessages > 0) preflight.findings.push('Process the queued user messages before completing the goal.');
    if (preflight.findings.length > 0) {
      const actionable = current.status === 'verifying'
        ? await this.reactivateFromRejectedCompletion(sessionId, current, `Completion was not accepted. Continue the active goal and resolve:\n${preflight.findings.map((finding) => `- ${finding}`).join('\n')}`)
        : current;
      const rejectionBlock = completionRejections.length === 0
        ? ''
        : `\nRejected satisfaction updates:\n${completionRejections.map((rejection) => `- ${rejection.criterionId}: ${rejection.message}`).join('\n')}`.slice(0, 4_000);
      return {
        text: `Completion was not accepted. Continue the active goal and resolve:\n${preflight.findings.map((finding) => `- ${finding}`).join('\n')}${rejectionBlock}`.slice(0, 8_000),
        details: structuredClone(actionable),
      };
    }
    if (this.completionFences.has(sessionId)) return { text: 'Completion is already being checked. Wait for the current gate to settle.', details: structuredClone(current) };
    const completionRevision = current.revision;
    this.scheduler.cancel(current.id);
    this.completionFences.add(sessionId);
    this.completionFenceConflicts.delete(sessionId);
    const guard = this.completionGuard(current);
    try { await this.mutate(sessionId, (goal, now) => {
      if (this.executionInhibited(sessionId)) throw new GoalMaxCompletionRejected('Persistence execution remains inhibited until an explicit resume succeeds.');
      if (goal.status !== 'active' && goal.status !== 'verifying') throw new GoalMaxOperationSuperseded();
      if (goal.revision !== completionRevision) throw new Error('The goal changed during the completion gate. Inspect the latest steering and task state, then retry completion.');
      const latestPreflight = this.deterministicVerification(goal);
      const latestRuntime = this.host.runtime(sessionId);
      if (latestRuntime && latestRuntime.activeChildren > 0) latestPreflight.findings.push(`Wait for ${latestRuntime.activeChildren} active child ${latestRuntime.activeChildren === 1 ? 'task' : 'tasks'} to settle.`);
      if (activeWorkflowCount(latestRuntime) > 0) latestPreflight.findings.push(`Wait for ${activeWorkflowCount(latestRuntime)} active agent ${activeWorkflowCount(latestRuntime) === 1 ? 'workflow' : 'workflows'} to settle.`);
      if (latestRuntime && latestRuntime.queuedUserMessages > 0) latestPreflight.findings.push('Process the queued user messages before completing the goal.');
      if (latestPreflight.findings.length > 0) throw new Error(`Completion conditions changed:\n${latestPreflight.findings.map((finding) => `- ${finding}`).join('\n')}`);
      const requiredCriterionIds = goal.criteria.filter((criterion) => criterion.required && criterion.status !== 'waived').map((criterion) => criterion.id);
      const supportingIds = goal.evidence.filter(evidenceSupportsCriterion).map((evidence) => evidence.id);
      const completionEvidence: GoalMaxEvidence = {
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
      const evidence = appendEvidence(goal.evidence, completionEvidence);
      const criteria = goal.criteria.map((criterion) => isControlPlaneVerificationCriterion(criterion)
        ? {
            ...criterion,
            status: 'satisfied' as const,
            evidenceIds: [...new Set([...criterion.evidenceIds, ...supportingIds.slice(-1), completionEvidence.id])].slice(-64),
            updatedAt: now,
          }
        : criterion);
      const verifying = goal.status === 'verifying' ? goal : transitionGoalMax(goal, 'verifying', now);
      const completed = transitionGoalMax({
        ...verifying,
        evidence,
        criteria,
        elapsedMs: elapsed(goal, now),
        tokensUsed: runtime ? Math.max(0, runtime.tokensUsed - goal.tokenBaseline) : goal.tokensUsed,
        progress: { ...goal.progress, latestEvidenceAt: now },
      }, 'completed', now);
      const verified = appendGoalMaxTimeline({
        ...completed,
        revision: goal.revision + 1,
        phase: 'handoff',
        executionState: 'idle',
        blockedReason: null,
        failure: null,
        continuation: { ...goal.continuation, pending: false, reason: null },
      }, 'verification.passed', 'Current evidence satisfied the atomic completion gate.', now);
      return appendGoalMaxTimeline(verified, 'goal.completed', 'Persistence achieved its persisted objective.', now);
    }, true, [], guard); } catch (error) {
      const storedLatest = this.requireState(sessionId);
      const latest = this.get(storedLatest.projectPath, sessionId) ?? structuredClone(storedLatest);
      if (latest.status === 'completed') return { text: 'Persistence is already completed. End the current turn without calling more tools.', details: structuredClone(latest) };
      const isRejection = error instanceof GoalMaxCompletionRejected;
      const reason = isRejection
        ? (error.message || 'A new child or steering change arrived during the completion gate.')
        : (redactGoalMaxDiagnostic(errorMessage(error)).trim().slice(0, 4_000) || 'The goal changed before completion could be stored.');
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
      await this.taskService?.syncGoal(completed.projectPath, completed.sessionId, completed);
    } catch (error) {
      // The achieved goal is durably persisted; only its task projection is stale.
      // Rebind reconciles it on the next session bind, so surface the failure as
      // a non-blocking continuation note rather than a warning state.
      await this.mutate(sessionId, (goal, now) => appendGoalMaxTimeline({
        ...goal,
        revision: goal.revision + 1,
        continuation: { ...goal.continuation, pending: false, reason: `The task projection could not be written: ${errorMessage(error)}` },
        updatedAt: now,
      }, 'goal.updated', 'Completion was accepted but the task projection needs a rebind to repair.', now)).catch(() => undefined);
    }
    return {
      text: 'Persistence completed. The persisted objective is achieved. Stop using tools and end the current turn.',
      details: structuredClone(this.requireState(sessionId)),
    };
  }

  async report(sessionId: string, input: GoalMaxReportInput): Promise<{ text: string; details: GoalMaxState; rejections: GoalMaxUpdateRejection[] }> {
    await this.flushObservations(sessionId);
    const goal = this.requireState(sessionId);
    if (isGoalMaxTerminal(goal.status)) throw new Error('The current goal is already terminal.');
    // The admitted turn can still send a report after the user presses Pause.
    // Retain its observations without letting it resume work or start a verifier.
    const record = (operation: (current: GoalMaxState, now: number) => GoalMaxState) => this.mutate(sessionId, (current, now) => {
      if (current.id !== goal.id || isGoalMaxTerminal(current.status)) throw new GoalMaxOperationSuperseded();
      const next = operation(current, now);
      if (current.status !== 'paused') return next;
      return { ...next, status: current.status, executionState: current.executionState, blockedReason: current.blockedReason,
        continuation: current.continuation, failure: current.failure };
    });
    const taskPlanCaptured = hasGoalMaxTaskPlan(goal);
    if (input.taskPlan) {
      if (input.outcome !== 'progress' || input.blocker || input.pendingTaskChanges || input.criterionUpdates?.length || input.resolvedFailures?.length || input.ownerAssignments?.length) {
        throw new Error('Submit the initial task plan as a progress report without pending changes, blockers, criterion updates, or owner assignments.');
      }
      if (taskPlanCaptured) {
        throw new Error('The execution task plan is already captured. Update task progress instead of replacing it.');
      }
      const taskPlan = normalizeReportedTaskPlan(input.taskPlan, goal.objective);
      await record((current, now) => {
        const criteria = taskPlan.map((task, index) => createGoalMaxCriterion({
          title: task.title,
          description: task.detail,
          required: task.required,
          status: index === 0 ? 'active' : 'pending',
        }, now));
        criteria.push(createGoalMaxCriterion({
          title: GOALMAX_VERIFICATION_TITLE,
          description: GOALMAX_VERIFICATION_DETAIL,
          required: true,
          status: 'pending',
        }, now));
        return appendGoalMaxTimeline({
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
        }, 'goal.updated', `${GOALMAX_TASK_PLAN_TIMELINE_PREFIX} ${taskPlan.length} implementation tasks.`, now);
      });
      this.clearFailClosedState(sessionId);
      const updated = this.requireState(sessionId);
      return { text: updated.status === 'paused' ? 'Task plan recorded. The goal remains paused.' : 'Execution task plan recorded. Continue with the first active task.', details: structuredClone(updated), rejections: [] };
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
        return appendGoalMaxTimeline({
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
      return { text: 'Pending task changes recorded without changing active or completed work.', details: structuredClone(updated), rejections: [] };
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
          const reason = redactGoalMaxDiagnostic(typeof resolution.reason === 'string' ? resolution.reason.trim() : '');
          if (reason.length < 8 || reason.length > 500) throw new Error('A failure resolution needs a brief reason (8-500 characters).');
          summaries.push(`Failed verification ${failed.id} superseded by ${passing.id}: ${reason}`);
          evidence = evidence.map((item) => item.id === failed.id ? { ...item, current: false } : item);
        }
        let next: GoalMaxState = {
          ...current,
          revision: current.revision + 1,
          evidence,
          phase: input.phase ?? current.phase,
          // Resolving a check is not permission to resume a paused or blocked goal.
          status: current.status,
          blockedReason: current.blockedReason,
          failure: current.failure,
          updatedAt: now,
        };
        for (const summary of summaries) next = appendGoalMaxTimeline(next, 'checkpoint.created', summary, now);
        return next;
      });
      this.clearFailClosedState(sessionId);
      return { text: 'Failed verification superseded by the linked passing check. The failed record remains in the ledger as stale.', details: structuredClone(this.requireState(sessionId)), rejections: [] };
    }
    const rejections: GoalMaxUpdateRejection[] = [];
    await record((current, now) => {
      const evidenceById = new Map(current.evidence.filter(evidenceSupportsCriterion).map((evidence) => [evidence.id, evidence]));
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
        return assignedCriteria.length ? { ...assignment, criterionIds: [...new Set([...assignment.criterionIds, ...assignedCriteria])].slice(0, GOALMAX_MAX_CRITERIA) } : assignment;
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
          const requested = update.evidenceIds ?? [];
          const evidenceRejections: GoalMaxEvidenceRejection[] = requested.map((id) => {
            const item = current.evidence.find((candidate) => candidate.id === id);
            if (!item) return { evidenceId: id, reason: 'unknown' as const, detail: 'No evidence record with this id exists in the current ledger.' };
            if (!eligible(criterion.id, id)) return { evidenceId: id, reason: 'stale' as const, detail: 'This evidence predates the edited criterion. Check it again.' };
            if (!item.current) return { evidenceId: id, reason: 'stale' as const, detail: 'The evidence is no longer current; a later workspace change or superseding run invalidated it.' };
            if (item.kind === 'verification') return { evidenceId: id, reason: 'verification' as const, detail: 'Verification evidence cannot satisfy a user-work criterion.' };
            if (item.exitCode !== undefined && item.exitCode !== 0) return { evidenceId: id, reason: 'exit-code' as const, detail: `The evidence exited with code ${item.exitCode}.` };
            return { evidenceId: id, reason: 'gate' as const, detail: 'The evidence did not satisfy the current-evidence gate.' };
          });
          const message = requested.length === 0
            ? 'Satisfaction requires at least one current non-verifier evidence id with exit code 0, but none were provided.'
            : `Satisfaction requires current non-verifier evidence with exit code 0; the provided evidence failed: ${evidenceRejections.map((rejection) => `${rejection.evidenceId} (${rejection.reason})`).join(', ')}`.slice(0, 1_000);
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
          message: 'The criterion does not exist in the current goal; the update was dropped.',
        });
      }
      const evidenceLinks = new Map<string, string[]>();
      for (const criterion of criteria) for (const evidenceId of criterion.evidenceIds) evidenceLinks.set(evidenceId, [...(evidenceLinks.get(evidenceId) ?? []), criterion.id]);
      const evidence = current.evidence.map((item) => evidenceLinks.has(item.id)
        ? { ...item, criterionIds: [...new Set([...item.criterionIds, ...evidenceLinks.get(item.id)!])].slice(0, GOALMAX_MAX_CRITERIA) }
        : item);
      const phase = input.phase ?? current.phase;
      let next: GoalMaxState = {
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
      next = appendGoalMaxTimeline(next, event, input.summary, now);
      return next;
    });
    this.clearFailClosedState(sessionId);
    const updated = this.requireState(sessionId);
    const rejectionLines = rejections.map((rejection) => `- ${rejection.criterionId} (${rejection.title}): ${rejection.message}`).join('\n');
    const rejectionBlock = rejections.length === 0
      ? ''
      : `\nSatisfaction was not recorded for ${rejections.length} ${rejections.length === 1 ? 'criterion' : 'criteria'}:\n${rejectionLines}`.slice(0, 6_000);
    const text = updated.status === 'paused'
      ? `Report recorded. The goal remains paused until the user resumes it.${rejectionBlock}`
      : input.outcome === 'completion-candidate'
      ? `Completion candidate recorded. Verification will run after the current root turn settles.${rejectionBlock}`
      : input.outcome === 'blocked'
        ? `Goal blocked with an explicit reason. The objective remains persisted.${rejectionBlock}`
        : rejections.length === 0
          ? 'Goal progress recorded.'
          : `Satisfaction was not recorded for ${rejections.length} ${rejections.length === 1 ? 'criterion' : 'criteria'}:\n${rejectionLines}`.slice(0, 8_000);
    return { text, details: structuredClone(updated), rejections };
  }

  async captureToolWorkspace(sessionId: string, toolCallId: string, toolName: string, stage: 'before' | 'after', result?: unknown): Promise<void> {
    const goal = this.stateForSession(sessionId);
    const start = this.toolStarts.get(sessionId)?.get(toolCallId);
    if (!goal || !start || isGoalMaxTerminal(goal.status)) return;
    if (ARTIFACT_READ_TOOLS.has(toolName)) {
      const observation = classifyGoalMaxTool(toolName, start.input, '', false);
      if (!artifactReadPath(goal.projectPath, toolName, observation?.path)) return;
      if (stage === 'before') start.concurrent = [...(this.toolStarts.get(sessionId)?.values() ?? [])].some((other) => WORKSPACE_TOOLS.has(other.name));
      else {
        const attestation = artifactReadAttestation(result);
        const artifactPath = artifactReadPath(goal.projectPath, toolName, attestation?.path);
        if (attestation && artifactPath) start.readback = { ...attestation, path: artifactPath };
      }
    } else if (!WORKSPACE_TOOLS.has(toolName) || (stage === 'before' && toolName !== 'bash')) return;
    start[stage] = await this.progressEngine.capture(goal.projectPath);
  }

  /** Called after Pi and extensions have observed a tool batch, before the
   * SDK decides to spend another request. End normally so the existing root
   * settlement path commits the blocker and all outstanding evidence. */
  endRepeatingToolLoop(sessionId: string, turn: ToolBatch): boolean {
    const marker = this.turnMarkers.get(sessionId);
    const goal = this.stateForSession(sessionId);
    if (!marker || !goal?.persistence || (goal.status !== 'active' && goal.status !== 'verifying')) return false;
    const hash = failedBatchFingerprint(turn);
    if (!hash) { delete marker.failedBatch; return false; }
    const previous = marker.failedBatch;
    const count = previous?.hash === hash ? previous.count + 1 : 1;
    marker.failedBatch = { hash, count };
    if (count < 3) return false;
    const runtime = this.host.runtime(sessionId);
    if (runtime?.queuedUserMessages || runtimeHasDelegatedWork(runtime)) {
      delete marker.failedBatch;
      return false;
    }
    marker.repeatedToolFailure = true;
    return true;
  }

  observeSessionEvent(sessionId: string, event: AgentSessionEvent): void {
    const goal = this.stateForSession(sessionId);
    if (!goal || isGoalMaxTerminal(goal.status)) return;
    if (event.type === 'agent_start') {
      this.turnMarkers.set(sessionId, { toolCount: 0, meaningful: false, novelInvestigation: false, latestAssistantText: '' });
      // Slider launches have already committed the running lease. Rewriting
      // it here races Home's final storage check before the provider call.
      if (goal.persistence && goal.executionState === 'running-root' && !goal.continuation.pending) return;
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
      if (marker && !event.toolName.startsWith('goalmax_')) marker.toolCount += 1;
      return;
    }
    if (event.type === 'tool_execution_end') {
      const start = this.toolStarts.get(sessionId)?.get(event.toolCallId);
      this.toolStarts.get(sessionId)?.delete(event.toolCallId);
      const observation = classifyGoalMaxTool(event.toolName, start?.input ?? '', resultText(event.result), event.isError);
      const passiveBash = observation?.command && isReadOnlyWorkspaceCommand(observation.command) && !start?.concurrent && stableWorkspaceCapture(start?.before, start?.after);
      const unclassifiedWrite = event.toolName === 'computer' || (event.toolName === 'bash' && !observation?.verification && !passiveBash);
      if (!observation && !start?.after && !unclassifiedWrite) return;
      const evidence = observation ? evidenceFromObservation(goal, observation) : null;
      const buffered = this.observationBuffers.get(goal.id)?.items ?? [];
      // Re-running the same passing test on an unchanged workspace is not
      // progress, even when its output includes a different wall clock time.
      const repeats = (item: GoalMaxEvidence) => item.current && (item.fingerprint === evidence?.fingerprint
        || (observation?.verification && item.command === evidence?.command && item.kind === evidence?.kind && item.exitCode === 0));
      const novel = evidence && !goal.evidence.some(repeats) && !buffered.some((item) => item.evidence && repeats(item.evidence));
      const readback = observation?.exitCode === 0 ? start?.readback : undefined;
      const item = { evidence, observation, before: start?.before, after: start?.after, concurrent: start?.concurrent, readback, unclassifiedWrite };
      this.bufferObservation(goal, item);
      const marker = this.turnMarkers.get(sessionId);
      if (marker) {
        if ((novel && observation?.meaningful && (!observation.verification || !verificationCaptureIssue(item)))
          || (workspaceAvailable(item.after) && item.after.fingerprint !== goal.progress.latestWorkspaceFingerprint)) marker.meaningful = true;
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
    if (event.type === 'compaction_end' && !event.aborted && !event.errorMessage && goal.status === 'active') {
      this.schedule(goal, 'compaction-complete');
    }
  }

  observedGoalId(sessionId: string): string | undefined {
    const goal = this.stateForSession(sessionId);
    return goal && !isGoalMaxTerminal(goal.status) ? goal.id : undefined;
  }

  observesChildren(sessionId: string): boolean {
    return this.observedGoalId(sessionId) !== undefined;
  }

  syncChildren(sessionId: string, children: GoalMaxRuntimeChild[]): void {
    const goal = this.stateForSession(sessionId);
    if (!goal || isGoalMaxTerminal(goal.status)) return;
    const assignedNodeIds = new Set(goal.childAssignments.map((assignment) => assignment.nodeId));
    const relevantChildren = children.filter((child) => assignedNodeIds.has(child.nodeId)
      || (child.startedAt !== null && child.startedAt >= goal.createdAt)
      || ((child.status === 'pending' || child.status === 'running') && child.endedAt === null));
    // Completion fence: a new active child arriving during the atomic completion
    // gate must reject that completion rather than mutate a completed goal. We
    // detect it here and record a conflict the completion guard reads after its
    // durable save, then skip this sync entirely.
    if (this.completionFences.has(sessionId)) {
      const knownActive = new Set(goal.childAssignments.filter((assignment) => assignment.status === 'running' || assignment.status === 'pending').map((assignment) => assignment.nodeId));
      const newActiveChild = relevantChildren.some((child) => (child.status === 'pending' || child.status === 'running') && !knownActive.has(child.nodeId));
      if (newActiveChild) this.completionFenceConflicts.set(sessionId, 'A new child task started during the completion gate.');
      return;
    }
    const previewAssignments = relevantChildren.slice(0, GOALMAX_MAX_ASSIGNMENTS).map((child) => assignmentFromChild(goal, child));
    const incomingFingerprints = relevantChildren.flatMap((child) => child.observations.map((observation) => childEvidenceFingerprint(goal.id, child.nodeId, observation.key)));
    const retainedFingerprints = new Set(goal.evidence.flatMap((item) => item.fingerprint ? [item.fingerprint] : []));
    const previewRuntime = this.host.runtime(sessionId);
    const previewHasDelegatedWork = previewAssignments.some((assignment) => assignment.status === 'running' || assignment.status === 'pending')
      || activeWorkflowCount(previewRuntime) > 0;
    const previewExecutionState: GoalMaxState['executionState'] = goal.executionState === 'running-root'
      ? 'running-root'
      : previewHasDelegatedWork
        ? 'running-children'
        : goal.executionState === 'running-children' || goal.executionState === 'waiting'
          ? 'idle'
          : goal.executionState;
    if (isDeepStrictEqual(goal.childAssignments, previewAssignments)
      && incomingFingerprints.every((fingerprint) => retainedFingerprints.has(fingerprint))
      && goal.executionState === previewExecutionState) return;

    void this.mutate(sessionId, (current, now) => {
      if (current.id !== goal.id || isGoalMaxTerminal(current.status)) throw new GoalMaxOperationSuperseded();
      let evidence = current.evidence;
      const evidenceByFingerprint = new Map(evidence.flatMap((item) => item.fingerprint ? [[item.fingerprint, item] as const] : []));
      let addedEvidence = 0;
      let unclassifiedWrite = false;
      const nextAssignments = relevantChildren.slice(0, GOALMAX_MAX_ASSIGNMENTS).map((child) => {
        let assignment = assignmentFromChild(current, child);
        const linkedEvidenceIds = [...assignment.evidenceIds];
        for (const observation of child.observations.slice(-32)) {
          const fingerprint = childEvidenceFingerprint(current.id, child.nodeId, observation.key);
          const existing = evidenceByFingerprint.get(fingerprint);
          if (existing) {
            const criterionIds = [...new Set([...existing.criterionIds, ...assignment.criterionIds])].slice(0, GOALMAX_MAX_CRITERIA);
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
            evidence = evidence.map(staleVerification);
          }
          evidence = appendEvidence(evidence, item);
          evidenceByFingerprint.set(fingerprint, item);
          linkedEvidenceIds.push(item.id);
          addedEvidence += 1;
        }
        assignment = { ...assignment, evidenceIds: [...new Set(linkedEvidenceIds)].slice(-64) };
        return assignment;
      });
      const evidenceById = new Map(evidence.filter(evidenceSupportsCriterion).map((item) => [item.id, item]));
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
        ? { ...item, criterionIds: [...new Set([...item.criterionIds, ...criterionLinks.get(item.id)!])].slice(0, GOALMAX_MAX_CRITERIA) }
        : item);
      const hasActiveChildren = nextAssignments.some((assignment) => assignment.status === 'running' || assignment.status === 'pending');
      const runtime = this.host.runtime(sessionId);
      const hasDelegatedWork = hasActiveChildren || activeWorkflowCount(runtime) > 0;
      const executionState: GoalMaxState['executionState'] = current.executionState === 'running-root'
        ? 'running-root'
        : hasDelegatedWork
          ? 'running-children'
          : current.executionState === 'running-children' || current.executionState === 'waiting'
            ? 'idle'
            : current.executionState;
      let next: GoalMaxState = {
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
      next = appendGoalMaxTimeline(next, addedEvidence > 0 ? 'evidence.added' : 'assignment.updated', addedEvidence > 0
        ? `${addedEvidence} child evidence ${addedEvidence === 1 ? 'record' : 'records'} reconciled.`
        : 'Goal-linked agent assignments reconciled.', now);
      return next;
    }).then(() => {
      const current = this.stateForSession(sessionId);
      const runtime = this.host.runtime(sessionId);
      const hasActiveChildren = current?.childAssignments.some((assignment) => assignment.status === 'running' || assignment.status === 'pending');
      if (current?.id !== goal.id || activeWorkflowCount(runtime) > 0) return;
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
      const goal = this.requireState(sessionId);
      if (isGoalMaxTerminal(goal.status)) return;
      const runtime = this.host.runtime(sessionId);
      const workspace = await this.progressEngine.capture(goal.projectPath);
      const now = Date.now();
      const workspaceChanged = workspaceAvailable(workspace) && workspace.fingerprint !== goal.progress.latestWorkspaceFingerprint;
      const evidence = reconcileWorkspaceEvidence(goal, workspace, now);
      const researchProgress = goalMaxResearchProgress(goal, marker.latestAssistantText, marker.novelInvestigation);
      let meaningful = marker.meaningful || workspaceChanged || researchProgress;
      const overlap = marker.latestAssistantText ? goalMaxScopeOverlap(goal.objective, marker.latestAssistantText) : 1;
      if (marker.latestAssistantText && overlap < 0.04 && marker.toolCount === 0) meaningful = false;
      const planningOnly = marker.toolCount === 0 && !workspaceChanged;
      const waiting = runtimeHasDelegatedWork(runtime) || !!runtime?.queuedUserMessages;
      const stalled = !waiting && !meaningful && (goal.status === 'active' || goal.status === 'verifying');
      let next: GoalMaxState = {
        ...goal,
        revision: goal.revision + 1,
        executionState: runtimeHasDelegatedWork(runtime) ? 'running-children' : 'idle',
        evidence,
        tokensUsed: runtime ? Math.max(0, runtime.tokensUsed - goal.tokenBaseline) : goal.tokensUsed,
        elapsedMs: elapsed(goal, now),
        continuation: { ...goal.continuation, pending: false, lastSettledAt: now, reason: null },
        progress: {
          ...goal.progress,
          meaningfulTurnCount: goal.progress.meaningfulTurnCount + (meaningful ? 1 : 0),
          noProgressTurnCount: stalled ? goal.progress.noProgressTurnCount + 1 : 0,
          emptyTurnCount: stalled && goal.status === 'active' && !marker.usedTool && !marker.latestAssistantText.trim()
            ? (goal.progress.emptyTurnCount ?? 0) + 1 : 0,
          planningOnlyTurnCount: planningOnly ? goal.progress.planningOnlyTurnCount + 1 : 0,
          changedFileCount: workspace.changedFileCount,
          latestWorkspaceFingerprint: workspace.fingerprint,
          latestEvidenceAt: evidence.at(-1)?.timestamp ?? goal.progress.latestEvidenceAt,
          latestMeaningfulProgressAt: meaningful ? now : goal.progress.latestMeaningfulProgressAt,
        },
        updatedAt: now,
      };
      next = appendGoalMaxTimeline(next, 'continuation.settled', meaningful ? 'Root turn settled with observable progress.' : 'Root turn settled without observable progress.', now);
      if ((marker.interruption || marker.repeatedToolFailure) && (next.status === 'active' || next.status === 'verifying')) {
        const reason = marker.repeatedToolFailure ? 'The same tool calls failed three times. Review the error or change the approach before resuming.'
          : marker.interruption === 'aborted' ? 'Turn interrupted. Review the last action before resuming.'
          : marker.interruption === 'usage' ? 'Provider usage limit reached. Resume when capacity is available.'
          : 'Provider request failed. Check the connection or switch models before resuming.';
        const status = marker.interruption === 'usage' && next.status === 'active' ? 'usage-limited' : 'blocked';
        next = appendGoalMaxTimeline({ ...transitionGoalMax(next, status, now), blockedReason: reason }, 'goal.blocked', reason, now);
      }
      await this.commit(next, goal.revision);
    });
    const current = this.stateForSession(sessionId);
    if (!current || isGoalMaxTerminal(current.status) || current.status === 'paused' || current.status === 'blocked') return;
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
    this.schedule(current, 'root-settled');
  }

  private deterministicVerification(goal: GoalMaxState): ReturnType<typeof deterministicVerification> {
    const check = this.artifactChecks.get(goal.id);
    return deterministicVerification(goal, check?.fingerprint === goal.progress.latestWorkspaceFingerprint ? check.changes : null);
  }

  private async blockForUnavailableVerification(expected: GoalMaxState): Promise<string | null> {
    const blocker = (goal: GoalMaxState): string | null => {
      if (goal.progress.latestWorkspaceFingerprint === UNAVAILABLE_WORKSPACE_FINGERPRINT) return WORKSPACE_VERIFICATION_BLOCKER;
      const verification = this.deterministicVerification(goal);
      if (verification.pdfBlocker) return verification.pdfBlocker;
      if (!verification.needsVerificationCommand) return null;
      const runtime = this.host.runtime(goal.sessionId);
      if (runtime && !(runtime.canRunBash ?? runtime.permissionLevel === 'full-access')) return SHELL_VERIFICATION_BLOCKER;
      const latestCheck = goal.evidence.findLast((item) => item.source === 'root-tool' && (isVerificationEvidence(item) || (item.kind === 'command' && item.command && item.summary.startsWith(UNBOUND_VERIFICATION))));
      return latestCheck?.summary.startsWith(UNBOUND_VERIFICATION) ? WORKSPACE_VERIFICATION_BLOCKER : null;
    };
    const reason = blocker(expected);
    if (!reason) return null;
    try {
      await this.mutate(expected.sessionId, (goal, now) => {
        if (goal.id !== expected.id || (goal.status !== 'active' && goal.status !== 'verifying') || blocker(goal) !== reason) throw new GoalMaxOperationSuperseded();
        return appendGoalMaxTimeline({
          ...transitionGoalMax({ ...goal, blockedReason: reason }, 'blocked', now),
          revision: goal.revision + 1,
          continuation: { ...goal.continuation, pending: false, reason },
        }, 'goal.blocked', reason, now);
      });
    } catch (error) {
      if (error instanceof GoalMaxOperationSuperseded) return null;
      throw error;
    }
    this.scheduler.cancel(expected.id);
    return reason;
  }

  private inhibitAfterControlPersistenceFailure(sessionId: string, action: 'pause' | 'cancellation', error: unknown): void {
    const latest = this.stateForSession(sessionId);
    if (!latest || (latest.status !== 'active' && latest.status !== 'verifying')) return;
    this.scheduler.cancel(latest.id);
    const diagnostic = redactGoalMaxDiagnostic(errorMessage(error)).trim() || 'Unknown persistence failure.';
    const reason = `Persistence ${action} could not be persisted: ${diagnostic} Automatic execution is inhibited until an explicit resume succeeds.`.slice(0, 4_000);
    const now = Date.now();
    const blocked = transitionGoalMax({ ...latest, blockedReason: reason }, 'blocked', now);
    const failClosed = goalMaxStateSchema.parse(normalizeGoalReferences(appendGoalMaxTimeline({
      ...blocked,
      executionState: 'idle',
      continuation: { ...latest.continuation, pending: false, reason: 'Runtime interruption failed to persist; explicit resume is required.' },
      failure: { code: 'GOALMAX_CONTROL_PERSISTENCE_FAILED', message: reason, retryable: true },
    }, 'goal.blocked', reason, now)));
    this.failClosedStates.set(sessionId, failClosed);
    this.controlPersistenceInhibitions.add(sessionId);
    try { this.host.persistSessionEvent(sessionId, failClosed); } catch { /* Best-effort volatile inhibition checkpoint. */ }
    try { this.emitGoalEvent(snapshotEvent(failClosed)); } catch { /* Runtime reads still expose the blocked projection. */ }
  }

  private async blockAfterRootSettlementFailure(sessionId: string, error: unknown): Promise<void> {
    const current = this.stateForSession(sessionId);
    if (!current || (current.status !== 'active' && current.status !== 'verifying')) return;
    const diagnostic = redactGoalMaxDiagnostic(errorMessage(error)).trim() || 'Unknown settlement failure.';
    const reason = `Persistence stopped safely because the root turn could not be settled: ${diagnostic}`.slice(0, 4_000);
    this.scheduler.cancel(current.id);
    try {
      await this.mutate(sessionId, (goal, now) => {
        if (goal.status !== 'active' && goal.status !== 'verifying') throw new GoalMaxOperationSuperseded();
        const blocked = transitionGoalMax({ ...goal, blockedReason: reason }, 'blocked', now);
        return appendGoalMaxTimeline({
          ...blocked,
          revision: goal.revision + 1,
          executionState: 'idle',
          continuation: { ...goal.continuation, pending: false, reason: 'Root settlement failed; review the blocker before resuming.' },
          failure: { code: 'GOALMAX_SETTLEMENT_FAILED', message: reason, retryable: true },
        }, 'goal.blocked', reason, now);
      });
    } catch (recoveryError) {
      // Persistence may itself be the failed dependency. Publish a validated,
      // process-local blocked projection so the UI and lifecycle fail closed
      // even though the durable snapshot must be retried on resume/rebind.
      const latest = this.stateForSession(sessionId);
      if (!latest) return;
      if (latest.status === 'blocked' || isGoalMaxTerminal(latest.status)) {
        try { this.emitGoalEvent(snapshotEvent(latest)); } catch { /* The authoritative state is already non-runnable. */ }
        return;
      }
      if (latest.status !== 'active' && latest.status !== 'verifying') return;
      const recoveryDiagnostic = redactGoalMaxDiagnostic(errorMessage(recoveryError)).trim() || 'Unknown persistence failure.';
      const failClosedReason = `${reason} Recovery could not be persisted: ${recoveryDiagnostic}`.slice(0, 4_000);
      const now = Date.now();
      const blocked = transitionGoalMax({ ...latest, blockedReason: failClosedReason }, 'blocked', now);
      const failClosed = goalMaxStateSchema.parse(normalizeGoalReferences(appendGoalMaxTimeline({
        ...blocked,
        executionState: 'idle',
        continuation: { ...latest.continuation, pending: false, reason: 'Root settlement failed; retry by resuming or rebinding the session.' },
        failure: { code: 'GOALMAX_SETTLEMENT_FAILED', message: failClosedReason, retryable: true },
      }, 'goal.blocked', failClosedReason, now)));
      this.failClosedStates.set(sessionId, failClosed);
      try { this.host.persistSessionEvent(sessionId, failClosed); } catch { /* Best-effort session checkpoint. */ }
      try { this.emitGoalEvent(snapshotEvent(failClosed)); } catch { /* Runtime reads still expose the blocked projection. */ }
    }
  }

  private async checkpoint(sessionId: string, summary: string): Promise<void> {
    await this.flushObservations(sessionId);
    await this.serialize(sessionId, async () => {
      const goal = this.requireState(sessionId);
      const workspace = await this.progressEngine.capture(goal.projectPath);
      this.artifactChecks.set(goal.id, { fingerprint: workspace.fingerprint, changes: documentChanges(goal.progress.artifactBaseline, workspace) });
      const runtime = this.host.runtime(sessionId);
      const now = Date.now();
      const evidence = reconcileWorkspaceEvidence(goal, workspace, now);
      const next = appendGoalMaxTimeline({
        ...goal,
        revision: goal.revision + 1,
        evidence,
        tokensUsed: runtime ? Math.max(0, runtime.tokensUsed - goal.tokenBaseline) : goal.tokensUsed,
        elapsedMs: elapsed(goal, now),
        progress: {
          ...goal.progress,
          changedFileCount: workspace.changedFileCount,
          latestWorkspaceFingerprint: workspace.fingerprint,
          latestEvidenceAt: evidence.at(-1)?.timestamp ?? goal.progress.latestEvidenceAt,
        },
        updatedAt: now,
      }, 'checkpoint.created', summary, now);
      await this.commit(next, goal.revision);
    });
  }

  private async reactivateFromRejectedCompletion(
    sessionId: string,
    current: GoalMaxState,
    reasonText: string,
    workspace?: WorkspaceSnapshot,
  ): Promise<GoalMaxState> {
    if (current.status !== 'verifying') return current;
    try {
      await this.mutate(sessionId, (goal, now) => {
        if (goal.id !== current.id || goal.status !== 'verifying') throw new GoalMaxOperationSuperseded();
        const evidence = workspace ? reconcileWorkspaceEvidence(goal, workspace, now) : goal.evidence;
        return appendGoalMaxTimeline({
          ...transitionGoalMax(goal, 'active', now),
          revision: goal.revision + 1,
          phase: goal.phase === 'verification' ? 'implementation' : goal.phase,
          executionState: runtimeHasDelegatedWork(this.host.runtime(sessionId)) ? 'running-children' : 'idle',
          blockedReason: null,
          failure: null,
          evidence: evidence.map((item) => item.kind === 'verification' ? { ...item, current: false } : item),
          progress: workspace ? { ...goal.progress, changedFileCount: workspace.changedFileCount, latestWorkspaceFingerprint: workspace.fingerprint, latestEvidenceAt: evidence.at(-1)?.timestamp ?? goal.progress.latestEvidenceAt } : goal.progress,
          continuation: { ...goal.continuation, pending: false, reason: reasonText.slice(0, 1_000) },
          updatedAt: now,
        }, 'verification.failed', 'Completion request left the verifying state and returned to active work.', now);
      });
    } catch { /* a concurrent mutation already moved the goal forward */ }
    return this.requireState(sessionId);
  }

  private async requestVerification(requested: GoalMaxState, summary: string): Promise<void> {
    const { sessionId } = requested;
    await this.flushObservations(sessionId);
    if (requested.status === 'paused') {
      const current = this.requireState(sessionId);
      if (current.id !== requested.id || current.status !== 'paused') throw new GoalMaxOperationSuperseded();
      if (this.executionInhibited(sessionId)) throw new Error('Review the session and resume the goal before verifying.');
      const runtime = this.host.runtime(sessionId);
      if (!runtime?.idle || runtime.streaming || runtime.queuedUserMessages || runtimeHasDelegatedWork(runtime)) {
        throw new Error('Wait for the current turn to finish before checking this paused goal.');
      }
      // Keep Pause durable throughout the check, even on a crash or a failed
      // verifier. Only a successful completion may change this status.
      await this.verify(sessionId, requested.id);
      return;
    }
    await this.mutate(sessionId, (goal, now) => {
      if (goal.id !== requested.id || goal.status === 'paused' || isGoalMaxTerminal(goal.status)) throw new GoalMaxOperationSuperseded();
      const base = goal.status === 'active' ? goal : { ...goal, status: 'active' as const };
      const verifying = transitionGoalMax(base, 'verifying', now);
      return appendGoalMaxTimeline({ ...verifying, revision: goal.revision + 1, phase: 'verification', blockedReason: null }, 'verification.started', summary, now);
    });
    this.clearFailClosedState(sessionId);
    const runtime = this.host.runtime(sessionId);
    if (runtime?.idle && !runtimeHasDelegatedWork(runtime)) await this.verify(sessionId);
  }

  private verify(sessionId: string, pausedGoalId?: string): Promise<void> {
    if (this.executionInhibited(sessionId)) return Promise.resolve();
    const running = this.verificationRuns.get(sessionId);
    if (running) return running;
    const verification = this.performVerification(sessionId, pausedGoalId);
    this.verificationRuns.set(sessionId, verification);
    void verification.finally(() => {
      if (this.verificationRuns.get(sessionId) === verification) this.verificationRuns.delete(sessionId);
    }).catch(() => undefined);
    return verification;
  }

  private async performVerification(sessionId: string, pausedGoalId?: string): Promise<void> {
    const expectedStatus = pausedGoalId ? 'paused' : 'verifying';
    await this.checkpoint(sessionId, 'Completion evidence reconciled before verification.');
    let goal = this.requireState(sessionId);
    if (goal.status !== expectedStatus || (pausedGoalId && goal.id !== pausedGoalId)) return;
    const admission = this.host.runtime(sessionId);
    if (admission && (!admission.idle || admission.streaming || admission.queuedUserMessages > 0 || runtimeHasDelegatedWork(admission))) return;
    const inputEpoch = this.userInputEpochs.get(sessionId) ?? 0;
    const criterionScope = (state: GoalMaxState) => state.criteria.map(({ id, title, description, required, status }) => ({ id, title, description, required, status }));
    const deterministic = this.deterministicVerification(goal);
    if (await this.blockForUnavailableVerification(goal)) return;
    let verification: GoalMaxVerificationResult | null = null;
    let verifierFailure: string | null = null;
    let inputRequired: string | null = null;
    if (deterministic.pass) {
      try { verification = await this.host.verifyGoal(sessionId, goalMaxVerificationPrompt(goal)); }
      catch (error) {
        if (error instanceof GoalVerificationRequiresInput) inputRequired = error.message.slice(0, 4_000);
        verifierFailure = inputRequired ?? `Independent verifier unavailable: ${redactGoalMaxDiagnostic(errorMessage(error))}`.slice(0, 4_000);
        deterministic.findings.push(verifierFailure);
      }
    }
    if (verification?.infrastructureFailure === 'timeout') verifierFailure = 'Independent verifier timed out. Retry verification.';
    else if (verification?.infrastructureFailure === 'unavailable') verifierFailure = 'Independent verifier unavailable. Retry verification.';
    const reportPass = deterministic.findings.length === 0 && verification?.verdict === 'pass';
    const report = verification?.report ?? deterministic.findings.join('\n');
    const latest = this.stateForSession(sessionId);
    if (this.executionInhibited(sessionId) || !latest || latest.id !== goal.id || latest.status !== expectedStatus) return;
    const workspace = await this.progressEngine.capture(goal.projectPath);
    const verificationInputsChanged = (current: GoalMaxState): boolean => (this.userInputEpochs.get(sessionId) ?? 0) !== inputEpoch
      || current.objective !== goal.objective
      || current.verificationLevel !== goal.verificationLevel
      || JSON.stringify(criterionScope(current)) !== JSON.stringify(criterionScope(goal))
      || JSON.stringify(current.steering) !== JSON.stringify(goal.steering)
      || workspace.fingerprint !== goal.progress.latestWorkspaceFingerprint
      || (reportPass && !this.deterministicVerification(current).pass);
    const latestRuntime = this.host.runtime(sessionId);
    if (verificationInputsChanged(latest) || (latestRuntime?.queuedUserMessages ?? 0) > 0 || latestRuntime?.streaming || runtimeHasDelegatedWork(latestRuntime)) {
      await this.reactivateFromRejectedCompletion(sessionId, latest, 'User work or completion evidence changed during verification. Recheck the current goal.', workspace);
      return;
    }
    if (this.completionFences.has(sessionId)) return;
    const guard = reportPass ? this.completionGuard(goal, () => verificationInputsChanged(this.requireState(sessionId)) ? 'Verification inputs changed.' : null) : undefined;
    if (guard) {
      this.completionFences.add(sessionId);
      this.completionFenceConflicts.delete(sessionId);
    }
    try { await this.mutate(sessionId, (current, now) => {
      if (current.id !== goal.id || current.status !== expectedStatus) throw new GoalMaxOperationSuperseded();
      const commitRuntime = this.host.runtime(sessionId);
      if (verificationInputsChanged(current) || (commitRuntime?.queuedUserMessages ?? 0) > 0 || commitRuntime?.streaming || runtimeHasDelegatedWork(commitRuntime)) throw new GoalMaxOperationSuperseded();
      const criterionIds = current.criteria.filter((criterion) => criterion.required && criterion.status !== 'waived').map((criterion) => criterion.id);
      const verifierEvidence: GoalMaxEvidence = {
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
      const evidence = appendEvidence(current.evidence, verifierEvidence);
      const runtime = this.host.runtime(sessionId);
      const accounting = {
        elapsedMs: elapsed(current, now),
        tokensUsed: runtime ? Math.max(0, runtime.tokensUsed - current.tokenBaseline) : current.tokensUsed,
        progress: { ...current.progress, latestEvidenceAt: now },
      };
      if (reportPass) {
        const supportingIds = current.evidence.filter(evidenceSupportsCriterion).map((evidence) => evidence.id);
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
        const completed = transitionGoalMax({ ...current, status: 'verifying', ...accounting, evidence, criteria }, 'completed', now);
        const verified = appendGoalMaxTimeline({ ...completed, revision: current.revision + 1, phase: 'handoff', executionState: 'idle' }, 'verification.passed', 'All required criteria passed the completion gate.', now);
        return appendGoalMaxTimeline(verified, 'goal.completed', 'Persistence completed after independent verification.', now);
      }
      if (pausedGoalId) {
        const reason = verifierFailure ?? (report.trim() || 'The checks did not pass.');
        return appendGoalMaxTimeline({ ...current, ...accounting, evidence, revision: current.revision + 1, updatedAt: now,
          executionState: 'idle', continuation: { ...current.continuation, pending: false } },
        'verification.failed', `Goal remains paused. ${reason}`.slice(0, 1_000), now);
      }
      if (inputRequired) {
        const blocked = transitionGoalMax({ ...current, ...accounting, evidence }, 'blocked', now);
        return appendGoalMaxTimeline({ ...blocked, revision: current.revision + 1, executionState: 'idle',
          blockedReason: inputRequired, continuation: { ...current.continuation, pending: false, reason: null } },
        'goal.blocked', inputRequired, now);
      }
      if (verifierFailure) {
        const active = transitionGoalMax({ ...current, ...accounting, evidence }, 'active', now);
        return appendGoalMaxTimeline({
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
      // and made the goal unrecoverable. Findings collapse back onto the
      // original criteria: they are carried on the verification evidence
      // (rendered in the next capsule), in the continuation note, and in the
      // timeline event. The criteria list stays untouched and the goal returns
      // to an idle, continuable state.
      const active = transitionGoalMax({ ...current, ...accounting, evidence }, 'active', now);
      const summary = findings.length === 0
        ? 'Completion gate failed; findings returned to active execution.'
        : `Completion gate failed. Next work: ${findings.join(' | ')}`.slice(0, 1_000);
      return appendGoalMaxTimeline({
        ...active,
        revision: current.revision + 1,
        phase: deterministic.needsVerificationCommand ? 'validation' : 'implementation',
        executionState: 'idle',
        continuation: { ...active.continuation, pending: false, reason: summary.slice(0, 1_000) },
      }, 'verification.failed', summary, now);
    }, true, [], guard); } catch (error) {
      if (error instanceof GoalMaxOperationSuperseded) return;
      if (!(error instanceof GoalMaxCompletionRejected)) throw error;
    } finally {
      if (guard) {
        this.completionFences.delete(sessionId);
        this.completionFenceConflicts.delete(sessionId);
      }
    }
    const recorded = this.requireState(sessionId);
    if (verification?.nodeId && recorded.id === goal.id
      && recorded.evidence.some(item => item.source === 'verifier' && item.path === verification.nodeId)) {
      // Only a published receipt owns this reviewer's handoff. A failed
      // save or a superseded check leaves its work available for review.
      await verification.onEvidenceSaved?.();
    }
    goal = this.requireState(sessionId);
    if (!pausedGoalId && goal.status === 'active') this.schedule(goal, 'verification-failed');
  }

  reconcileRuntime(sessionId: string): void {
    const goal = this.stateForSession(sessionId);
    const runtime = this.host.runtime(sessionId);
    if (!this.executionInhibited(sessionId) && goal?.status === 'active' && goal.executionState === 'idle' && runtime?.idle && !runtime.streaming && runtime.queuedUserMessages === 0 && !runtimeHasDelegatedWork(runtime)) {
      this.schedule(goal, 'runtime-ready');
    }
  }

  private schedule(goal: GoalMaxState, reason: string): void {
    if (goal.status !== 'active' || this.executionInhibited(goal.sessionId) || activeWorkflowCount(this.host.runtime(goal.sessionId)) > 0) return;
    this.scheduler.schedule({ goalId: goal.id, expectedRevision: goal.revision, reason }, (request) => this.maybeContinue(goal.sessionId, request.expectedRevision, request.reason));
  }

  private async maybeContinue(sessionId: string, expectedRevision: number, reason: string): Promise<void> {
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
      await this.mutate(sessionId, (goal, now) => ({ ...goal, revision: goal.revision + 1, executionState: 'running-children', updatedAt: now }), false);
      return;
    }
    const now = Date.now();
    const tokensUsed = Math.max(0, runtime.tokensUsed - initial.tokenBaseline);
    const elapsedMs = elapsed(initial, now);
    if ((initial.budget.tokenLimit !== null && tokensUsed >= initial.budget.tokenLimit) || (initial.budget.timeLimitMs !== null && elapsedMs >= initial.budget.timeLimitMs)) {
      await this.mutate(sessionId, (goal, timestamp) => appendGoalMaxTimeline({
        ...transitionGoalMax(goal, 'budget-limited', timestamp), revision: goal.revision + 1, tokensUsed, elapsedMs,
        blockedReason: 'The explicit user budget was reached.',
      }, 'budget.reached', 'Explicit user budget reached; continuation paused.', timestamp));
      return;
    }
    let current = initial;
    if (runtime.permissionLevel !== current.permission.permissionLevel || runtime.projectTrusted !== current.permission.projectTrusted) {
      await this.mutate(sessionId, (goal, timestamp) => ({
        ...goal, revision: goal.revision + 1, permission: permissionSnapshot(runtime, goal.permission, timestamp), updatedAt: timestamp,
      }));
      current = this.requireState(sessionId);
    }
    let dispatched: GoalMaxState | null = null;
    try { await this.mutate(sessionId, (goal, timestamp) => {
      const admission = this.host.runtime(sessionId);
      if (this.executionInhibited(sessionId) || goal.id !== current.id || goal.revision !== current.revision || goal.status !== 'active' || goal.executionState !== 'idle'
        || !admission?.idle || admission.streaming || admission.queuedUserMessages > 0 || runtimeHasDelegatedWork(admission)) throw new GoalMaxOperationSuperseded();
      const blocker = continuationBlocker(goal.progress);
      if (blocker) return appendGoalMaxTimeline({
        ...transitionGoalMax({ ...goal, blockedReason: blocker }, 'blocked', timestamp),
        revision: goal.revision + 1,
        continuation: { ...goal.continuation, pending: false, reason: blocker },
      }, 'goal.blocked', blocker, timestamp);
      const next: GoalMaxState = {
        ...goal,
        revision: goal.revision + 1,
        executionState: 'running-root',
        tokensUsed,
        elapsedMs,
        continuation: {
          pending: false,
          attempt: goal.continuation.attempt + 1,
          lastScheduledAt: timestamp,
          lastSettledAt: goal.continuation.lastSettledAt,
          reason,
        },
        updatedAt: timestamp,
      };
      dispatched = appendGoalMaxTimeline(next, 'continuation.scheduled', reason, timestamp);
      return dispatched;
    }); } catch (error) {
      if (!(error instanceof GoalMaxOperationSuperseded)) throw error;
      this.reconcileRuntime(sessionId);
      return;
    }
    const goal = dispatched ?? this.requireState(sessionId);
    if (goal.status !== 'active') return;
    try {
      await this.host.beforePersistentTurn?.();
      await this.host.continueGoal(sessionId, goalMaxCapsule(goal), goal.id, goal.revision);
    } catch (error) {
      const failure = classifyContinuationFailure(error);
      try { await this.mutate(sessionId, (latest, timestamp) => {
        if (latest.id !== goal.id || latest.continuation.attempt !== goal.continuation.attempt || latest.status !== 'active') throw new GoalMaxOperationSuperseded();
        if (failure.kind === 'defer') return appendGoalMaxTimeline({
          ...latest,
          revision: latest.revision + 1,
          executionState: 'idle',
          continuation: { ...latest.continuation, pending: false, reason: failure.message },
          updatedAt: timestamp,
        }, 'continuation.settled', 'Automatic continuation deferred to current user work.', timestamp);
        const transitioned = transitionGoalMax(latest, failure.status, timestamp);
        return appendGoalMaxTimeline({
          ...transitioned,
          revision: latest.revision + 1,
          executionState: 'idle',
          blockedReason: failure.message,
          failure: failure.status === 'failed' ? { code: failure.code, message: failure.message, retryable: true } : null,
          updatedAt: timestamp,
        }, 'goal.blocked', failure.summary, timestamp);
      }); } catch (mutationError) {
        if (!(mutationError instanceof GoalMaxOperationSuperseded)) throw mutationError;
      }
      if (failure.kind === 'defer') this.reconcileRuntime(sessionId);
    }
  }

  private bufferObservation(goal: GoalMaxState, item: BufferedEvidence): void {
    const existing = this.observationBuffers.get(goal.id);
    if (existing) {
      existing.items.push(item);
      if (existing.items.length > MAX_BUFFERED_OBSERVATIONS) existing.items.splice(0, existing.items.length - MAX_BUFFERED_OBSERVATIONS);
      return;
    }
    const timer = setTimeout(() => { void this.flushObservations(goal.sessionId).catch(() => undefined); }, 1_000);
    timer.unref?.();
    this.observationBuffers.set(goal.id, { items: [item], timer });
  }

  private async flushObservations(sessionId: string): Promise<void> {
    const goal = this.stateForSession(sessionId);
    if (!goal) return;
    const inFlight = this.observationFlushes.get(goal.id);
    if (inFlight) {
      await inFlight;
      if (this.stateForSession(sessionId)?.id !== goal.id) return;
      return this.flushObservations(sessionId);
    }
    const buffer = this.observationBuffers.get(goal.id);
    if (!buffer) {
      await this.mutationQueues.get(goalKey(goal.projectPath, sessionId));
      return;
    }
    const flush = this.persistObservations(goal, buffer);
    this.observationFlushes.set(goal.id, flush);
    try { await flush; }
    finally { this.observationFlushes.delete(goal.id); }
  }

  private async persistObservations(goal: GoalMaxState, buffer: ObservationBuffer): Promise<void> {
    const { sessionId } = goal;
    clearTimeout(buffer.timer);
    this.observationBuffers.delete(goal.id);
    const items = buffer.items.slice(-MAX_BUFFERED_OBSERVATIONS);
    const events: GoalMaxEvent[] = [];
    try { await this.mutate(sessionId, (current, now) => {
      let { evidence, progress } = current;
      for (const buffered of items) {
        const { observation, evidence: item, after, readback } = buffered;
        if (after) {
          evidence = reconcileWorkspaceEvidence({ ...current, evidence, progress }, after, now);
          progress = { ...progress, changedFileCount: after.changedFileCount, latestWorkspaceFingerprint: after.fingerprint };
        }
        if (observation?.kind === 'file') {
          evidence = evidence.map(staleVerification);
          if (observation.exitCode === 0 && !progress.unclassifiedFileWrite) {
            const target = workspaceRelativePath(current.projectPath, observation.path);
            if (!target || !after?.fileFacts?.has(target)) progress = { ...progress, unclassifiedFileWrite: true };
          }
        }
        if (buffered.unclassifiedWrite) {
          evidence = evidence.map(staleVerification);
          progress = { ...progress, unclassifiedFileWrite: true };
        }
        if (!observation || !item) continue;
        if (observation.failureFingerprint) {
          progress = { ...progress, repeatedFailureCount: observation.failureFingerprint === progress.lastFailureFingerprint ? progress.repeatedFailureCount + 1 : 1, lastFailureFingerprint: observation.failureFingerprint };
        } else if (observation.meaningful) {
          progress = { ...progress, repeatedFailureCount: 0, lastFailureFingerprint: null };
        }
        const issue = observation.verification ? verificationCaptureIssue(buffered) : null;
        let recorded: GoalMaxEvidence = issue
          ? { ...item, kind: 'command', current: false, summary: `${issue}${item.summary}`.slice(0, 4_000) }
          : item;
        const pdfFact = readback?.pdfAudit ? after?.pdfFacts?.get(readback.path) : undefined;
        if (readback && after && (!readback.pdfAudit || pdfFact?.regular) && !verificationCaptureIssue(buffered)) {
          const fingerprint = artifactReadbackFingerprint(readback.path, after.fingerprint);
          const previous = evidence.findLast((entry) => entry.current && entry.fingerprint === fingerprint && entry.artifactReadback);
          const coverage = mergeArtifactReadback(previous?.artifactReadback, readback);
          recorded = { ...recorded, title: `Read back ${item.path ?? 'document'}`.slice(0, 300), fingerprint, artifactReadback: coverage };
        }
        evidence = appendEvidence(supersedeMatchingEvidence(evidence, recorded), recorded);
        events.push(evidenceEvent(current, recorded));
      }
      return {
        ...current,
        revision: current.revision + 1,
        evidence,
        progress: { ...progress, latestEvidenceAt: evidence.at(-1)?.timestamp ?? progress.latestEvidenceAt },
        updatedAt: now,
      };
    }, items.some(({ observation, after, unclassifiedWrite }) => !!after || observation?.kind === 'file' || observation?.verification === true || unclassifiedWrite === true), events); } catch (error) {
      const pending = this.observationBuffers.get(goal.id);
      if (pending) pending.items = [...items, ...pending.items].slice(-MAX_BUFFERED_OBSERVATIONS);
      else this.observationBuffers.set(goal.id, { ...buffer, items });
      throw error;
    }
  }

  private discardTransientState(goal: GoalMaxState): void {
    this.scheduler.cancel(goal.id);
    const buffer = this.observationBuffers.get(goal.id);
    if (buffer) clearTimeout(buffer.timer);
    this.observationBuffers.delete(goal.id);
    this.toolStarts.delete(goal.sessionId);
    this.turnMarkers.delete(goal.sessionId);
    this.userInputEpochs.delete(goal.sessionId);
    this.failClosedStates.delete(goal.sessionId);
    this.controlPersistenceInhibitions.delete(goal.sessionId);
    this.completionFences.delete(goal.sessionId);
    this.completionFenceConflicts.delete(goal.sessionId);
    this.artifactChecks.delete(goal.id);
  }

  private requireRuntime(sessionId = ''): GoalMaxRuntimeSnapshot {
    // UI control calls always target the currently selected runtime. Iterating bound
    // background sessions here can mutate the wrong session after a tab switch.
    const selected = this.host.runtime(sessionId);
    if (!selected) throw new Error('Open and trust a project before using Persistence.');
    return selected;
  }

  private emitGoalEvent(event: GoalMaxEvent): void {
    if (event.type === 'goalmax.snapshot') {
      this.host.emit({ ...event, goal: this.recoveryView(event.goal) }); return;
    }
    if (event.type === 'goalmax.status' && this.host.allowsAutomaticContinuation?.(event.sessionId) === false) {
      const current = this.stateForSession(event.sessionId);
      if (current && current.id === event.goalId) {
        const view = this.recoveryView(current);
        this.host.emit({ ...event, status: view.status, executionState: view.executionState, blockedReason: view.blockedReason }); return;
      }
    }
    this.host.emit(event);
  }

  /** A live policy projection only; reviewed UNKNOWN never rewrites a goal as completed. */
  private recoveryView(goal: GoalMaxState): GoalMaxState {
    if (isGoalMaxTerminal(goal.status) || this.host.allowsAutomaticContinuation?.(goal.sessionId) !== false) return goal;
    const reason = 'Reviewed UNKNOWN history requires an explicit new prompt or Resume before automatic goal continuation.';
    return { ...goal, status: 'paused', executionState: 'idle', blockedReason: reason,
      continuation: { ...goal.continuation, pending: false, reason } };
  }

  private executionInhibited(sessionId: string): boolean {
    return this.host.allowsAutomaticContinuation?.(sessionId) === false || this.controlPersistenceInhibitions.has(sessionId) || this.failClosedStates.has(sessionId);
  }

  private clearFailClosedState(sessionId: string, explicitResume = false): void {
    if (this.controlPersistenceInhibitions.has(sessionId) && !explicitResume) return;
    if (explicitResume) this.controlPersistenceInhibitions.delete(sessionId);
    if (!this.failClosedStates.delete(sessionId)) return;
    const current = this.stateForSession(sessionId);
    if (current) this.emitGoalEvent(snapshotEvent(current));
  }

  private stateForSession(sessionId: string): GoalMaxState | null {
    const key = this.sessionKeys.get(sessionId);
    return key ? this.states.get(key) ?? null : null;
  }

  private requireState(sessionId: string): GoalMaxState {
    const goal = this.stateForSession(sessionId);
    if (!goal) throw new Error('This session has no Persistence objective.');
    return goal;
  }

  private mutate(
    sessionId: string,
    operation: (goal: GoalMaxState, now: number) => GoalMaxState,
    emitSnapshot = true,
    additionalEvents: GoalMaxEvent[] = [],
    guard?: GoalMaxCommitGuard,
  ): Promise<void> {
    return this.serialize(sessionId, async () => {
      const current = this.requireState(sessionId);
      const source = hasGoalMaxTaskPlan(current) && current.taskPlanCaptured !== true ? { ...current, taskPlanCaptured: true } : current;
      const now = Date.now();
      const change = operation(structuredClone(source), now);
      const next = goalMaxStateSchema.parse(normalizeGoalReferences({ ...change, elapsedMs: Math.max(change.elapsedMs, elapsed(source, now)) }));
      if (next.id !== current.id || next.sessionId !== current.sessionId || next.projectPath !== current.projectPath || next.revision !== current.revision + 1) {
        throw new Error('Persistence mutations must preserve identity and increment one revision.');
      }
      await this.commit(next, current.revision, emitSnapshot, additionalEvents, guard);
    });
  }

  private completionGuard(expected: GoalMaxState, invalidated?: () => string | null): GoalMaxCommitGuard {
    const { sessionId, projectPath } = expected;
    return {
      prepare: async () => {
        const workspace = await this.progressEngine.capture(projectPath);
        if (workspace.fingerprint === UNAVAILABLE_WORKSPACE_FINGERPRINT) throw new GoalMaxCompletionRejected(WORKSPACE_VERIFICATION_BLOCKER, workspace);
        if (workspace.fingerprint !== expected.progress.latestWorkspaceFingerprint) throw new GoalMaxCompletionRejected('The workspace changed during completion; recheck it before retrying.', workspace);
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
        if (reason) throw new GoalMaxCompletionRejected(reason);
      },
      recover: (previous, { workspace, message }, now) => {
        const blocked = workspace?.fingerprint === UNAVAILABLE_WORKSPACE_FINGERPRINT;
        const evidence = workspace ? reconcileWorkspaceEvidence(previous, workspace, now) : previous.evidence.map((item) => item.kind === 'verification' ? staleVerification(item) : item);
        return appendGoalMaxTimeline({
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
    next: GoalMaxState,
    expectedRevision: number,
    emitSnapshot = true,
    additionalEvents: GoalMaxEvent[] = [],
    guard?: GoalMaxCommitGuard,
  ): Promise<void> {
    let committed = goalMaxStateSchema.parse(normalizeGoalReferences(next));
    const storedPrevious = this.states.get(goalKey(committed.projectPath, committed.sessionId));
    let failClosed = this.failClosedStates.get(committed.sessionId);
    const previous = failClosed?.id === storedPrevious?.id ? failClosed : storedPrevious;
    if (!storedPrevious) throw new Error('Persistence cannot commit without a bound previous state.');
    let guardFailure: GoalMaxCompletionRejected | null = null;
    const key = goalKey(committed.projectPath, committed.sessionId);
    const publish = () => {
      this.states.set(key, committed);
      this.sessionKeys.set(committed.sessionId, key);
    };
    try {
      await this.repository.save(committed, expectedRevision, guard && { ...guard, published: publish });
    } catch (error) {
      if (!guard || !(error instanceof GoalMaxCompletionRejected)) throw error;
      committed = goalMaxStateSchema.parse(normalizeGoalReferences(guard.recover(storedPrevious, error, Date.now())));
      await this.repository.save(committed, expectedRevision);
      guardFailure = error;
    }
    // A Stop persistence failure may install its volatile overlay while the
    // completed snapshot is saving. Re-read it before publishing visibility.
    failClosed = this.failClosedStates.get(committed.sessionId);
    // Keep the canonical task list bound to this goal. syncGoal is idempotent,
    // derives task verification from current completion evidence, and is
    // serialized on its own per-session queue.
    this.taskService?.syncGoal(committed.projectPath, committed.sessionId, committed).catch(() => undefined);
    let visible = committed;
    if (failClosed?.id === committed.id && activeGoalStatuses.has(committed.status)) {
      visible = goalMaxStateSchema.parse({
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
    } else if (!activeGoalStatuses.has(committed.status)) this.failClosedStates.delete(committed.sessionId);
    if (isGoalMaxTerminal(committed.status)) {
      this.artifactChecks.delete(committed.id);
    }
    publish();
    this.host.persistSessionEvent(committed.sessionId, visible);
    if (failClosed?.id === committed.id || emitSnapshot) this.emitGoalEvent(snapshotEvent(visible));
    else {
      if (!previous || previous.status !== visible.status || previous.executionState !== visible.executionState || previous.blockedReason !== visible.blockedReason) this.emitGoalEvent(statusEvent(visible));
      if (!previous || previous.phase !== visible.phase) this.emitGoalEvent(phaseEvent(visible));
      if (!previous || previous.tokensUsed !== visible.tokensUsed || previous.elapsedMs !== visible.elapsedMs) this.emitGoalEvent(usageEvent(visible));
    }
    for (const event of additionalEvents) this.emitGoalEvent({ ...event, revision: committed.revision } as GoalMaxEvent);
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

function goalKey(projectPath: string, sessionId: string): string {
  return `${projectPath}\0${sessionId}`;
}

function snapshotEvent(goal: GoalMaxState): GoalMaxEvent {
  return { type: 'goalmax.snapshot', projectPath: goal.projectPath, sessionId: goal.sessionId, goal: structuredClone(goalMaxClientView(goal)), timestamp: Date.now() };
}

function statusEvent(goal: GoalMaxState): GoalMaxEvent {
  return {
    type: 'goalmax.status', projectPath: goal.projectPath, sessionId: goal.sessionId, goalId: goal.id,
    revision: goal.revision, status: goal.status, executionState: goal.executionState,
    blockedReason: goal.blockedReason, timestamp: goal.updatedAt,
  };
}

function phaseEvent(goal: GoalMaxState): GoalMaxEvent {
  return {
    type: 'goalmax.phase', projectPath: goal.projectPath, sessionId: goal.sessionId, goalId: goal.id,
    revision: goal.revision, phase: goal.phase, timestamp: goal.updatedAt,
  };
}

function usageEvent(goal: GoalMaxState): GoalMaxEvent {
  return {
    type: 'goalmax.usage', projectPath: goal.projectPath, sessionId: goal.sessionId, goalId: goal.id,
    revision: goal.revision, tokensUsed: goal.tokensUsed, elapsedMs: goal.elapsedMs, timestamp: goal.updatedAt,
  };
}

function evidenceEvent(goal: GoalMaxState, evidence: GoalMaxEvidence): GoalMaxEvent {
  return { type: 'goalmax.evidence', projectPath: goal.projectPath, sessionId: goal.sessionId, goalId: goal.id, revision: goal.revision, evidence, timestamp: evidence.timestamp };
}

function permissionSnapshot(runtime: GoalMaxRuntimeSnapshot, previous: GoalMaxState['permission'], now: number): GoalMaxState['permission'] {
  const changed = runtime.permissionLevel !== previous.permissionLevel || runtime.projectTrusted !== previous.projectTrusted;
  return {
    permissionLevel: runtime.permissionLevel,
    projectTrusted: runtime.projectTrusted,
    revision: previous.revision + (changed ? 1 : 0),
    resolvedAt: now,
  };
}

function evidenceFromObservation(goal: GoalMaxState, observation: ToolObservation): GoalMaxEvidence {
  const timestamp = Date.now();
  const title = redactGoalMaxDiagnostic(observation.title).slice(-1_000);
  const summary = redactGoalMaxDiagnostic(observation.summary).slice(-4_000);
  const evidencePath = observation.path ? redactGoalMaxDiagnostic(observation.path).slice(0, 4_096) : undefined;
  const command = observation.command ? redactGoalMaxDiagnostic(observation.command).slice(0, 4_000) : undefined;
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
    fingerprint: createHash('sha256').update(`${goal.id}\0${observation.kind}\0${title}\0${summary}\0${evidencePath ?? ''}\0${command ?? ''}`).digest('hex'),
  };
}

function workspaceEvidence(goal: GoalMaxState, workspace: WorkspaceSnapshot, now: number): GoalMaxEvidence {
  return {
    id: `evidence-${randomUUID()}`,
    kind: 'git-diff',
    title: workspace.changedFileCount === 0 ? 'Workspace returned to baseline' : `${workspace.changedFileCount} changed ${workspace.changedFileCount === 1 ? 'file' : 'files'}`,
    summary: redactGoalMaxDiagnostic(workspace.paths.slice(0, 80).join('\n')),
    criterionIds: [],
    source: 'workspace',
    timestamp: now,
    current: true,
    fingerprint: workspace.fingerprint,
  };
}

function appendEvidence(evidence: GoalMaxEvidence[], item: GoalMaxEvidence): GoalMaxEvidence[] {
  return [...evidence.filter((candidate) => candidate.id !== item.id), item].slice(-GOALMAX_MAX_EVIDENCE);
}

function isVerificationEvidence(evidence: GoalMaxEvidence): boolean {
  return evidence.kind === 'test' || evidence.kind === 'build' || evidence.kind === 'lint';
}

/** Do not guess equivalence from a shared kind or runner. Only a changed inline
 * Python check with the same surrounding command and referenced files can be
 * explicitly linked to its passing retry. Other commands need an exact rerun. */
function sameVerificationScope(failedCommand: string | undefined, passingCommand: string | undefined): boolean {
  if (!failedCommand || !passingCommand) return false;
  if (failedCommand === passingCommand) return true;
  const plainCheck = (command: string) => /^[A-Za-z0-9_.:/ \t-]+$/u.test(command)
    && goalMaxCommandKind(command) !== 'command';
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

function supersedeMatchingEvidence(evidence: GoalMaxEvidence[], item: GoalMaxEvidence): GoalMaxEvidence[] {
  if (item.exitCode === undefined) return evidence;
  const operationKey = evidenceOperationKey(item);
  if (!operationKey) return evidence;
  return evidence.map((candidate) => candidate.current && evidenceOperationKey(candidate) === operationKey
    ? { ...candidate, current: false }
    : candidate);
}

function evidenceOperationKey(evidence: GoalMaxEvidence): string | null {
  if (evidence.command) return `${evidence.kind}\0command\0${evidence.command}`;
  if (evidence.artifactReadback) return evidence.fingerprint ?? null;
  if (evidence.path) return `${evidence.kind}\0path\0${evidence.path}`;
  return null;
}

type ReportedTaskItem = { title: string; detail: string; required?: boolean };

function normalizeReportedTaskPlan(
  taskPlan: NonNullable<GoalMaxReportInput['taskPlan']>,
  objective: string,
): Array<{ title: string; detail: string; required: boolean }> {
  if (taskPlan.length < 2 || taskPlan.length >= GOALMAX_MAX_CRITERIA) {
    throw new Error(`The execution task plan must contain 2-${GOALMAX_MAX_CRITERIA - 1} implementation tasks.`);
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
  goal: GoalMaxState,
  changes: NonNullable<GoalMaxReportInput['pendingTaskChanges']>,
  now: number,
): GoalMaxState['criteria'] {
  const removeIds = new Set(changes.removeCriterionIds ?? []);
  for (const id of removeIds) {
    const criterion = goal.criteria.find((candidate) => candidate.id === id);
    if (!criterion) throw new Error(`The pending task change references an unknown criterion: ${id}.`);
    if (isControlPlaneVerificationCriterion(criterion)) throw new Error('The control-plane verification task cannot be removed.');
    if (criterion.status !== 'pending' || criterion.evidenceIds.length > 0 || criterion.ownerNodeIds.length > 0) {
      throw new Error(`Only untouched pending tasks may be removed: ${criterion.title}.`);
    }
  }
  const retained = goal.criteria.filter((criterion) => !removeIds.has(criterion.id));
  const additions = normalizeReportedTaskItems(changes.add ?? [], goal.objective);
  const retainedTitles = new Set(retained.map((criterion) => normalizedPlanText(criterion.title)));
  const retainedDetails = new Set(retained.map((criterion) => normalizedPlanText(criterion.description)).filter(Boolean));
  for (const addition of additions) {
    if (retainedTitles.has(normalizedPlanText(addition.title)) || retainedDetails.has(normalizedPlanText(addition.detail))) {
      throw new Error(`The pending task "${addition.title}" duplicates retained work.`);
    }
  }
  if (retained.length + additions.length > GOALMAX_MAX_CRITERIA) throw new Error('The updated goal would exceed the task limit.');
  const addedCriteria = additions.map((task) => createGoalMaxCriterion({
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

function isControlPlaneVerificationCriterion(criterion: GoalMaxState['criteria'][number]): boolean {
  return normalizedPlanText(criterion.title) === normalizedPlanText(GOALMAX_VERIFICATION_TITLE);
}

function isReservedFinalVerification(title: string, detail: string): boolean {
  const titleKey = normalizedPlanText(title);
  const detailKey = normalizedPlanText(detail);
  return /^(?:run |perform |conduct |complete )?(?:the )?(?:final |independent |completion )?(?:checks?|verification|verify(?: (?:the )?(?:result|delivered result|work|objective))?)$/iu.test(titleKey)
    || /\bcompletion gate\b|\b(?:final|independent|completion) (?:checks?|verification|review)\b|\bverify (?:the )?(?:delivered )?(?:result|objective|work)\b/iu.test(detailKey);
}

function normalizeGoalReferences(goal: GoalMaxState): GoalMaxState {
  return reconcileGoalMaxReferences({
    ...goal,
    criteria: goal.criteria.map((criterion) => ({
      ...criterion,
      title: redactGoalMaxDiagnostic(criterion.title).slice(0, 240),
      description: redactGoalMaxDiagnostic(criterion.description).slice(0, 2_000),
    })),
    evidence: goal.evidence.map((item) => ({
      ...item,
      title: redactGoalMaxDiagnostic(item.title).slice(0, 300),
      summary: redactGoalMaxDiagnostic(item.summary).slice(-8_000),
      ...(item.path ? { path: redactGoalMaxDiagnostic(item.path).slice(0, 4_096) } : {}),
      ...(item.command ? { command: redactGoalMaxDiagnostic(item.command).slice(0, 8_000) } : {}),
      ...(item.output ? { output: redactGoalMaxDiagnostic(item.output).slice(-8_000) } : {}),
    })),
    steering: goal.steering.map((item) => ({ ...item, text: redactGoalMaxDiagnostic(item.text).slice(0, GOALMAX_STEERING_TEXT_LIMIT) })),
    childAssignments: goal.childAssignments.map((assignment) => ({
      ...assignment,
      label: redactGoalMaxDiagnostic(assignment.label).slice(0, 160),
      objective: redactGoalMaxDiagnostic(assignment.objective).slice(0, 4_000),
    })),
    blockedReason: goal.blockedReason ? redactGoalMaxDiagnostic(goal.blockedReason).slice(0, 4_000) : null,
    failure: goal.failure ? { ...goal.failure, message: redactGoalMaxDiagnostic(goal.failure.message).slice(0, 4_000) } : null,
    continuation: {
      ...goal.continuation,
      reason: goal.continuation.reason ? redactGoalMaxDiagnostic(goal.continuation.reason).slice(0, 1_000) : null,
    },
    timeline: goal.timeline.map((event) => ({ ...event, summary: redactGoalMaxDiagnostic(event.summary).slice(0, 1_000) })),
  });
}

function staleVerification(item: GoalMaxEvidence): GoalMaxEvidence {
  return item.current && (item.kind === 'verification' || isVerificationEvidence(item) || item.fingerprint?.startsWith(ARTIFACT_EVIDENCE_PREFIX)) ? { ...item, current: false } : item;
}

function workspaceAvailable(workspace: WorkspaceSnapshot | undefined): workspace is WorkspaceSnapshot {
  return !!workspace && workspace.fingerprint !== UNAVAILABLE_WORKSPACE_FINGERPRINT;
}

function verificationCaptureIssue({ before, after, concurrent }: BufferedEvidence): string | null {
  if (!workspaceAvailable(before) || !workspaceAvailable(after)) return UNBOUND_VERIFICATION;
  if (concurrent || before.fingerprint !== after.fingerprint) return 'The workspace did not stay stable while this check ran. ';
  return null;
}

function reconcileWorkspaceEvidence(goal: GoalMaxState, workspace: WorkspaceSnapshot, now: number): GoalMaxEvidence[] {
  if (workspaceAvailable(workspace) && workspace.fingerprint === goal.progress.latestWorkspaceFingerprint) return goal.evidence;
  const evidence = goal.evidence.map((item) => item.kind === 'git-diff' && item.current ? { ...item, current: false } : staleVerification(item));
  return workspace.repository ? appendEvidence(evidence, workspaceEvidence(goal, workspace, now)) : evidence;
}

function assignmentFromChild(goal: GoalMaxState, child: GoalMaxRuntimeChild): GoalMaxChildAssignment {
  const previous = goal.childAssignments.find((assignment) => assignment.nodeId === child.nodeId);
  return {
    id: previous?.id ?? `assignment-${randomUUID()}`,
    goalId: goal.id,
    nodeId: child.nodeId,
    ...(child.teamId ? { teamId: child.teamId } : {}),
    label: redactGoalMaxDiagnostic(child.label).slice(0, 160).trim(),
    lane: inferLane(child.objective),
    objective: redactGoalMaxDiagnostic(child.objective).slice(0, 4_000).trim(),
    // Infer only once. An empty set may mean the user replaced this child's
    // work. Repeating the heuristic would attach old proof to the new task.
    criterionIds: previous?.criterionIds ?? inferChildCriterionIds(goal, child.objective),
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

function inferChildCriterionIds(goal: GoalMaxState, objective: string): string[] {
  const candidates = goal.criteria.filter((criterion) => criterion.required && criterion.status !== 'satisfied' && criterion.status !== 'waived');
  const scored = candidates.map((criterion) => {
    const criterionText = `${criterion.title}\n${criterion.description}`;
    return { id: criterion.id, score: Math.max(goalMaxScopeOverlap(criterionText, objective), goalMaxScopeOverlap(objective, criterionText)) };
  }).sort((left, right) => right.score - left.score);
  const best = scored[0]?.score ?? 0;
  if (best >= 0.035) return scored.filter((item) => item.score >= Math.max(0.035, best * 0.7)).slice(0, 4).map((item) => item.id);
  return candidates.length === 1 ? [candidates[0]!.id] : [];
}

function childEvidenceFingerprint(goalId: string, nodeId: string, observationKey: string): string {
  return createHash('sha256').update(`${goalId}\0${nodeId}\0${observationKey}`).digest('hex');
}

function evidenceFromChildObservation(
  goal: GoalMaxState,
  child: GoalMaxRuntimeChild,
  assignment: GoalMaxChildAssignment,
  observation: GoalMaxRuntimeChildObservation,
  fingerprint: string,
): GoalMaxEvidence {
  return {
    id: `evidence-${randomUUID()}`,
    kind: observation.kind,
    title: redactGoalMaxDiagnostic(observation.title).slice(0, 300),
    summary: redactGoalMaxDiagnostic(observation.summary).slice(-8_000),
    criterionIds: [...assignment.criterionIds],
    source: 'child-tool',
    timestamp: observation.timestamp,
    current: true,
    ...(observation.path ? { path: redactGoalMaxDiagnostic(observation.path).slice(0, 4_096) } : {}),
    ...(observation.command ? { command: redactGoalMaxDiagnostic(observation.command).slice(0, 8_000) } : {}),
    ...(observation.exitCode === undefined ? {} : { exitCode: observation.exitCode }),
    fingerprint,
  };
}

function inferLane(objective: string): GoalMaxChildAssignment['lane'] {
  const value = objective.toLocaleLowerCase();
  if (/\btest|verify|validation\b/u.test(value)) return 'tests';
  if (/\breview|audit\b/u.test(value)) return 'review';
  if (/\bresearch|investigat|explor\b/u.test(value)) return 'research';
  if (/\bdoc|readme\b/u.test(value)) return 'documentation';
  if (/\bimplement|build|edit|write\b/u.test(value)) return 'implementation';
  return 'general';
}

function evidenceSupportsCriterion(evidence: GoalMaxEvidence): boolean {
  return evidence.current && evidence.kind !== 'verification' && (evidence.exitCode === undefined || evidence.exitCode === 0);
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

function deterministicVerification(goal: GoalMaxState, changes: ReturnType<typeof documentChanges> | null) {
  const findings: string[] = [];
  const currentEvidence = goal.evidence.filter((evidence) => evidence.current);
  const verificationCommands = currentEvidence.filter((evidence) => evidence.source === 'root-tool' && isVerificationEvidence(evidence)
    && evidence.command && goalMaxCommandKind(evidence.command) === evidence.kind
    && (evidence.exitCode !== 0 || goalMaxCheckRan(evidence.command, evidence.summary)));
  const documentPaths = changes?.documents;
  const pdfPaths = new Set(changes?.pdfs);
  for (const evidence of currentEvidence) {
    if (evidence.kind === 'file' && evidence.exitCode === 0 && /\.pdf$/iu.test(evidence.path ?? '')) {
      const target = workspaceRelativePath(goal.projectPath, evidence.path);
      if (target) pdfPaths.add(target);
    }
  }
  const readbacks = new Map(currentEvidence.flatMap((item) => item.source === 'root-tool' && item.exitCode === 0 && item.fingerprint && item.artifactReadback
    ? [[item.fingerprint, item.artifactReadback] as const] : []));
  const readbackFor = (file: string) => readbacks.get(artifactReadbackFingerprint(file, goal.progress.latestWorkspaceFingerprint));
  const fullyRead = (file: string) => {
    const readback = readbackFor(file);
    return readback?.hasContent && readback.ranges.length === 1 && readback.ranges[0]?.[0] === 1 && readback.ranges[0]?.[1] === readback.total
      && (/\.pdf$/iu.test(file) ? readback.pdfAudit === 'text-only' : readback.pdfAudit === undefined);
  };
  const visualPdfs = [...pdfPaths].filter((file) => readbackFor(file)?.pdfAudit === 'render-required');
  const pdfBlocker = visualPdfs.length
    ? `Persistence cannot verify the appearance of these PDFs without page-render inspection, which pdf_read does not provide: ${visualPdfs.slice(0, 8).join(', ')}`.slice(0, 4_000)
    : null;
  if (pdfBlocker) findings.push(pdfBlocker);
  else {
    const missingPdfs = [...pdfPaths].filter((file) => !fullyRead(file));
    if (missingPdfs.length) findings.push(`Use pdf_read on every page of each final PDF. Generic shell checks do not verify PDF appearance. Missing PDF page evidence: ${missingPdfs.slice(0, 8).join(', ')}`);
  }
  const unclassifiedWrite = goal.progress.unclassifiedFileWrite === true;
  const changed = unclassifiedWrite || goal.progress.latestWorkspaceFingerprint !== goal.progress.baselineWorkspaceFingerprint
    || currentEvidence.some((evidence) => evidence.kind === 'file' && evidence.exitCode === 0);
  const hasVerificationCommand = verificationCommands.some((evidence) => evidence.exitCode === 0);
  const needsVerificationCommand = changed && !hasVerificationCommand && (unclassifiedWrite || !documentPaths);
  if (needsVerificationCommand) findings.push('Run and record a successful test, build, lint, or typecheck after the latest workspace change, then call goalmax_complete. Evidence recorded before the latest workspace change is no longer current.');
  if (changed && !needsVerificationCommand && !hasVerificationCommand && documentPaths) {
    const missing = documentPaths.filter((file) => !/\.pdf$/iu.test(file) && !fullyRead(file));
    if (missing.length) findings.push(`Read every line of each final Markdown file using read. Continue truncated reads with offset. Missing full readback: ${missing.slice(0, 8).join(', ')}`);
  }
  const currentFailure = goal.evidence.findLast((evidence) => evidence.current && evidence.exitCode !== undefined && evidence.exitCode !== 0 && (
    (evidence.kind === 'file' && Boolean(evidence.path))
    || ((evidence.kind === 'test' || evidence.kind === 'build' || evidence.kind === 'lint') && Boolean(evidence.command))
  ));
  if (currentFailure) findings.push(`Resolve the current failed evidence: ${currentFailure.title}. Rerun the same check, or link its failed ID to a later passing same-scope check with goalmax_report.resolvedFailures.`);
  const required = goal.criteria.filter((criterion) => criterion.required && criterion.status !== 'waived' && !isControlPlaneVerificationCriterion(criterion));
  if (required.length === 0) findings.push('Define at least one required completion criterion.');
  // Required work needs both a completion report and current supporting evidence.
  const supportingIds = new Set(currentEvidence.filter(evidenceSupportsCriterion).map((evidence) => evidence.id));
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

function redactGoalMaxDiagnostic(value: string): string {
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
    return { kind: 'stop', status: 'usage-limited', code, message, summary: 'Provider usage is unavailable; the goal remains persisted.' };
  }
  if (/permission|approval|access.?denied|unauthori[sz]ed|auth.?required|untrusted|sandbox|provider.?unavailable|offline|network|connection/u.test(fingerprint)) {
    return { kind: 'stop', status: 'blocked', code, message, summary: 'Automatic continuation is blocked by the current environment or policy.' };
  }
  return { kind: 'stop', status: 'failed', code, message, summary: 'Automatic continuation could not start.' };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
