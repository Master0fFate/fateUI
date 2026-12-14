import { createHash } from 'node:crypto';
import path from 'node:path';
import { isAdapterCreatedContext, type RequestContext } from '../dispatch/RequestContext';
import type { PersistenceStorage } from '../../main/pi/persistence/PersistenceRepository';
import type { SessionQueuePersistence } from '../../main/pi/SessionQueueRepository';
import type { ColdTeamRead } from '../../main/pi/PiSessionRepository';
import type { TaskList } from '../../shared/contracts/tasks';
import type { CommandStatus } from '../../shared/protocol/commandOutcomes';
import type { AgentTeam } from '../../shared/contracts/multiAgent';
import type { ScopedDomainEvent } from '../events/ScopedDomainEvents';
import type { AdmissionAuthority, SessionAdmission } from '../workspaces/WorkspaceAdmissionQueue';
import { inspectAgentTeamChildStorage } from '../../main/pi/multi-agent/AgentTeamHistory';
import { LifecycleRepository, LifecycleStorageError, type LifecycleRecord, type LifecycleRead } from './LifecycleRepository';

export interface RecoveryReviewControl {
  readonly command: SessionAdmission;
  readonly authorize: () => AdmissionAuthority;
}
export interface RecoverySources {
  readonly readSession: (projectPath: string, sessionId: string) => Promise<boolean>;
  readonly readTeams: (projectPath: string, sessionId: string) => Promise<ColdTeamRead>;
  readonly runStorage: Pick<PersistenceStorage, 'load'>;
  readonly queue: Pick<SessionQueuePersistence, 'load'>;
  readonly readTasks: (projectPath: string, sessionId: string) => Promise<{ state: 'ok'; list: TaskList } | { state: 'absent' | 'invalid' }>;
  readonly commandStatus: (requestId: string, workspaceId: string, principalId: string) => Promise<CommandStatus>;
  readonly validateWorktree: (worktree: NonNullable<LifecycleRecord['reference']['worktree']>, owner: string) => Promise<void>;
  readonly teamStorageRoots: readonly string[];
  /** Host-only resolver: current membership, selected session, trust, idle writer. */
  readonly resolveReview?: (identity: RequestContext, workspaceId: string, generation: number, sessionId: string,
    control?: RecoveryReviewControl) => { projectPath: string; principalId: string };
}
export interface RecoveredLifecycle {
  readonly record: LifecycleRecord;
  readonly status: 'completed' | 'interrupted' | 'unknown' | 'review' | 'failed';
  readonly reason: string;
}
export interface RecoveryResult {
  readonly records: readonly RecoveredLifecycle[];
  readonly storageHealth: LifecycleRead['health'];
  /** A recovery projection never grants automatic execution. Storage faults also
   * block new admissions until an operator checks/repairs the original file. */
  readonly admissionsAllowed: boolean;
  readonly notice: string | null;
}

/** Read-only startup reconciliation. The index cannot authorize a completed run,
 * writer release, or replay. No source is mutated, including Team tombstones. */
export class RecoveryCoordinator {
  private readonly observed = new Map<string, string>();
  private readonly pending = new Set<Promise<void>>();
  private unhealthy: string | null = null;
  private startupAllowed = true;
  private readonly blockers = new Map<string, { id: string; reason: string }[]>();
  private readonly reviewsInFlight = new Set<string>();
  private blockedCheckpoint: { key: string; reference: LifecycleRecord['reference']; status: LifecycleRecord['status']; checkpoint: boolean } | null = null;
  private healing: Promise<void> | null = null;
  constructor(readonly repository: LifecycleRepository, private readonly sources: RecoverySources) {}

  get admissionsAllowed(): boolean { return this.startupAllowed && this.unhealthy === null && this.pending.size === 0; }
  get storageNotice(): string | null { return this.unhealthy; }
  waitForPendingAdmissions(): Promise<void> | undefined {
    if (!this.startupAllowed || this.unhealthy || this.pending.size === 0) return undefined;
    return Promise.all([...this.pending]).then(() => this.waitForPendingAdmissions());
  }
  assertAdmission(): void {
    if (this.unhealthy) this.heal();
    if (!this.admissionsAllowed) throw new Error(`STORAGE_UNAVAILABLE: ${this.unhealthy ?? 'A required lifecycle checkpoint is pending.'}`);
  }
  reviewFor(projectPath: string, sessionId: string) {
    const blockers = this.blockers.get(JSON.stringify([projectPath, sessionId]));
    if (!blockers?.length) return { reasons: [], noticeId: null };
    const ids = blockers.map(({ id }) => id).sort();
    return {
      reasons: [...new Set(blockers.map(({ reason }) => reason))],
      noticeId: createHash('sha256').update(JSON.stringify([projectPath, sessionId, ids])).digest('hex'),
    };
  }
  async acknowledgeSession(identity: RequestContext, workspaceId: string, generation: number, sessionId: string,
    control: RecoveryReviewControl): Promise<void> {
    const scope = this.scope(identity, workspaceId, generation, sessionId, control);
    const key = JSON.stringify([scope.projectPath, sessionId]);
    const blockers = this.blockers.get(key);
    if (!blockers?.length) return;
    if (this.reviewsInFlight.has(key)) throw new Error('RECOVERY_REVIEW_REQUIRED: a review is already in progress.');
    this.reviewsInFlight.add(key);
    try {
      const previous = await this.repository.readSessionReview(scope.projectPath, sessionId).catch(() => null);
      const recordIds = [...new Set([...(previous?.recordIds ?? []), ...blockers.map((blocker) => blocker.id)])].slice(-512);
      this.scope(identity, workspaceId, generation, sessionId, control);
      await this.repository.saveSessionReview({ projectPath: scope.projectPath, sessionId, recordIds, principalId: scope.principalId });
      this.blockers.delete(key);
    } finally { this.reviewsInFlight.delete(key); }
  }
  private scope(identity: RequestContext, workspaceId: string, generation: number, sessionId: string,
    control?: RecoveryReviewControl) {
    if (!isAdapterCreatedContext(identity) || identity.adapter !== 'local-ipc' || identity.expiresAt <= Date.now() || !this.sources.resolveReview)
      throw new Error('FORBIDDEN: host-local recovery review requires current authority.');
    const scope = this.sources.resolveReview(identity, workspaceId, generation, sessionId, control);
    if (scope.principalId !== identity.principalId) throw new Error('FORBIDDEN: review principal changed.');
    if (control) this.assertAdmission(); // Storage/pending writes fence ACK; preview remains readable.
    return scope;
  }
  /** Only semantic status edges, never text deltas. Async failures are retained in
   * memory and block new admissions even when the disk itself cannot log them. */
  observe(event: ScopedDomainEvent, hostRoot: string): void {
    const { origin } = event;
    if (!origin.sessionId || !path.isAbsolute(hostRoot)) return;
    const base = { projectPath: hostRoot, sessionId: origin.sessionId, workspaceId: origin.workspaceId };
    if (event.kind === 'pi') {
      const pi = event.event;
      if (pi.type === 'run.started') void this.record({ ...base, runId: pi.runId }, 'running');
      // A run.completed transport event does not prove the external effects or
      // saved transcript settled. Never write a completed verdict from it.
      if (pi.type === 'run.completed') void this.record({ ...base, runId: pi.runId }, pi.aborted ? 'interrupted' : 'unknown', true);
      if (pi.type === 'agent-team.updated') {
        for (const task of pi.team.tasks) void this.record({ ...base, teamId: pi.team.id, taskId: task.id },
          task.status === 'completed' ? 'completed' : task.status === 'running' || task.status === 'queued' ? 'running'
            : task.status === 'interrupted' ? 'interrupted' : 'failed');
        if (pi.team.status === 'paused') void this.record({ ...base, teamId: pi.team.id }, 'paused');
      }
    } else if (event.kind === 'persistence' && event.event.type === 'persistence.status') {
      const run = event.event;
      void this.record({ ...base, goalId: run.id }, run.status === 'completed' ? 'completed'
        : run.status === 'active' || run.status === 'verifying' || run.status === 'normalising' ? 'running' : run.status === 'failed' ? 'failed' : 'paused');
    } else if (event.kind === 'task' && event.event.type === 'tasklist.snapshot' && event.event.list) {
      for (const task of event.event.list.tasks) void this.record({ ...base, taskId: task.id },
        task.status === 'done' ? 'completed' : task.status === 'in-progress' ? 'running' : 'paused');
    }
  }
  record(reference: LifecycleRecord['reference'], status: LifecycleRecord['status'], checkpoint = false): Promise<void> {
    const key = checkpointKey(reference);
    if (!checkpoint && this.observed.get(key) === status) return Promise.resolve();
    this.observed.set(key, status);
    const task = this.save(key, reference, status, checkpoint, !this.unhealthy);
    this.pending.add(task);
    void task.finally(() => this.pending.delete(task));
    return task;
  }
  /** A rejected observation is never fatal by itself. Storage faults are retried,
   * and the last rejected checkpoint is retried on the next admission attempt, so
   * one transient write error never needs a restart. A later durable checkpoint
   * clears the block; a health fault keeps it until the file is repaired. */
  private async save(key: string, reference: LifecycleRecord['reference'], status: LifecycleRecord['status'],
    checkpoint: boolean, retry: boolean): Promise<void> {
    let fault: unknown = null;
    for (const delay of retry ? [0, 100, 400] : [0]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      try {
        await this.repository.append(reference, status, checkpoint);
        this.unhealthy = null;
        this.blockedCheckpoint = null;
        return;
      } catch (error) {
        if (!(error instanceof LifecycleStorageError)) return;
        fault = error;
      }
    }
    this.observed.delete(key);
    this.blockedCheckpoint = { key, reference, status, checkpoint };
    const health = await this.repository.read().then((read) => read.health, () => 'unavailable' as const);
    this.unhealthy = `Lifecycle checkpoint could not be saved (${health}: ${(fault as Error).message}). New admissions blocked until a checkpoint is saved.`;
  }
  private heal(): void {
    const blocked = this.blockedCheckpoint;
    if (!blocked || this.healing) return;
    this.healing = this.save(blocked.key, blocked.reference, blocked.status, blocked.checkpoint, true)
      .catch(() => undefined).finally(() => { this.healing = null; });
  }
  async flush(): Promise<void> {
    await Promise.all([...this.pending, ...(this.healing ? [this.healing] : [])]);
    if (this.unhealthy) throw new Error(`STORAGE_UNAVAILABLE: ${this.unhealthy}`);
  }

  async recover({ verifySavedTeams = true }: { verifySavedTeams?: boolean } = {}): Promise<RecoveryResult> {
    const saved = await this.repository.read();
    const records: RecoveredLifecycle[] = [];
    // Older transitions are kept for history; only the latest per execution
    // identity is presented. A checkpoint never creates a new execution.
    const latest = new Map<string, LifecycleRecord>();
    for (const record of saved.records) {
      const ref = record.reference;
      latest.set(JSON.stringify([ref.projectPath, ref.sessionId, ref.runId, ref.teamId, ref.nodeId, ref.goalId, ref.taskId, ref.requestId]), record);
    }
    this.blockers.clear();
    const memo = <T>(read: (project: string, session: string) => Promise<T>): ((project: string, session: string) => Promise<T>) => {
      const cache = new Map<string, Promise<T>>();
      return (project, session) => {
        const key = JSON.stringify([project, session]);
        let result = cache.get(key);
        if (!result) { result = read(project, session); cache.set(key, result); }
        return result;
      };
    };
    const sources: RecoverySources = {
      ...this.sources,
      readSession: memo(this.sources.readSession),
      readTeams: memo(this.sources.readTeams),
      readTasks: memo(this.sources.readTasks),
      queue: { load: memo((project, session) => this.sources.queue.load(project, session)) },
      runStorage: { load: memo((project, session) => this.sources.runStorage.load(project, session)) },
    };
    const sessionReview = memo((project, session) => this.repository.readSessionReview(project, session)
      .then((ack) => new Set(ack?.recordIds ?? []), () => new Set<string>()));
    const childHealthCache = new Map<string, Promise<Awaited<ReturnType<typeof inspectAgentTeamChildStorage>>>>();
    const latestRecords = [...latest.values()];
    const reconciled = new Array<RecoveredLifecycle>(latestRecords.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(8, latestRecords.length) }, async () => {
      while (next < latestRecords.length) {
        const index = next++;
        const record = latestRecords[index]!;
        reconciled[index] = !verifySavedTeams && (record.reference.teamId || record.reference.worktree)
          ? { record, status: 'unknown', reason: 'Saved Team work is retained as history and was not verified at startup.' }
          : await this.reconcile(record, sources, childHealthCache);
      }
    }));
    for (const [index, record] of latestRecords.entries()) {
      const result = reconciled[index]!;
      records.push(result);
      if (result.status === 'unknown' && (record.reference.teamId || record.reference.taskId
        || record.reference.worktree || record.reference.requestId)) {
        const ref = record.reference;
        const key = JSON.stringify([ref.projectPath, ref.sessionId]);
        if (!(await sessionReview(ref.projectPath, ref.sessionId)).has(record.id)) {
          this.blockers.set(key, [...(this.blockers.get(key) ?? []), { id: record.id, reason: result.reason }]);
        }
      }
    }
    // Ordinary Pi run.completed is uncertain, not permission to replay it,
    // but it cannot lock every unrelated or later explicit run globally.
    this.startupAllowed = saved.health === 'ok';
    return {
      records,
      storageHealth: saved.health,
      admissionsAllowed: this.admissionsAllowed,
      notice: saved.health === 'ok' ? null : `Lifecycle storage ${saved.health}; new admissions blocked. Preserve the file for operator review.`,
    };
  }

  private async reconcile(record: LifecycleRecord, sources: RecoverySources,
    childHealthCache: Map<string, Promise<Awaited<ReturnType<typeof inspectAgentTeamChildStorage>>>>): Promise<RecoveredLifecycle> {
    const ref = record.reference;
    const unknown = (reason: string): RecoveredLifecycle => ({ record, status: 'unknown', reason });
    const review = (reason: string): RecoveredLifecycle => ({ record, status: 'review', reason });
    try {
      if (!await sources.readSession(ref.projectPath, ref.sessionId)) return unknown('Pi session is missing or unreadable.');
      // Paused workflows and drafts always need explicit review, even if their
      // other records appear settled. A queued message is never replayed here.
      if (record.status === 'paused' || record.status === 'draft') return review('Saved workflow or draft needs explicit review.');
      const queue = await sources.queue.load(ref.projectPath, ref.sessionId);
      if (queue.length) return review('Saved outbox has pending messages; review delivery before new work.');
      const task = await sources.readTasks(ref.projectPath, ref.sessionId);
      if (task.state === 'invalid') return unknown('Task storage is invalid or unavailable.');
      const run = await sources.runStorage.load(ref.projectPath, ref.sessionId);
      if (ref.goalId && (!run || run.id !== ref.goalId)) return unknown('Run authority is missing or changed.');
      if (ref.taskId && !ref.teamId && (task.state !== 'ok' || !task.list.tasks.some((item) => item.id === ref.taskId))) return review('Checklist task was removed after it was saved.');
      let team: AgentTeam | null = null;
      if (ref.teamId || ref.worktree) {
        const teams = await sources.readTeams(ref.projectPath, ref.sessionId);
        if (teams.state !== 'ok') return unknown(teams.reason === 'oversized'
          ? 'Team history was too large to verify during startup.' : `Selected Pi Team branch is ${teams.reason}.`);
        team = ref.teamId ? teams.teams.get(ref.teamId) ?? null : null;
        if (!team) return unknown('Team is missing, deleted, or on a different selected branch.');
        const childKey = JSON.stringify([ref.projectPath, ref.sessionId, team.id]);
        let childHealth = childHealthCache.get(childKey);
        if (!childHealth) {
          childHealth = inspectAgentTeamChildStorage(team, sources.teamStorageRoots);
          childHealthCache.set(childKey, childHealth);
        }
        const childState = await childHealth;
        if (childState !== 'ok') return unknown(`Team child transcript storage is ${childState}.`);
        if (team.status === 'paused') return review('Authoritative Team workflow is paused; resume only after explicit review.');
      }
      if (ref.worktree) {
        const node = team?.nodes.find((candidate) => candidate.id === ref.nodeId);
        const actual = node?.workspace;
        const expected = ref.worktree;
        if (!actual || actual.mode !== 'worktree' || actual.state !== 'ready'
          || !same(actual.path, expected.path) || !same(actual.parentPath, expected.parentPath)
          || !same(actual.commonDirectory ?? '', expected.commonDirectory)
          || actual.branch !== expected.branch || actual.baseCommit !== expected.baseCommit || !ref.teamId || !ref.nodeId) return unknown('Retained worktree identity changed.');
        await sources.validateWorktree(expected, `${ref.sessionId}/${ref.teamId}/${ref.nodeId}`);
      }
      let command: CommandStatus | null = null;
      if (ref.requestId) {
        if (!ref.workspaceId || !ref.principalId) return unknown('Command identity is incomplete.');
        command = await sources.commandStatus(ref.requestId, ref.workspaceId, ref.principalId);
        if (command.state !== 'settled' || !command.receipt || (ref.runId && (command.receipt.kind !== 'prompt' || command.receipt.runId !== ref.runId)))
          return unknown('Command outcome is not authoritatively settled; do not replay.');
      }
      if (record.status === 'running' || record.status === 'interrupted') return { record, status: 'interrupted', reason: 'The previous process stopped.' };
      const teamTask = ref.teamId && ref.taskId ? team?.tasks.find((item) => item.id === ref.taskId) : null;
      if (ref.teamId && ref.taskId && !teamTask) return unknown('Team task is missing from authoritative selected branch.');
      if (teamTask?.status === 'failed' || teamTask?.status === 'cancelled') return { record, status: 'failed', reason: `Team task ${teamTask.status}; no execution resumed.` };
      if (teamTask && teamTask.status !== 'completed') return teamTask.status === 'interrupted'
        ? { record, status: 'interrupted', reason: 'Team task was interrupted.' } : unknown('Team task is not authoritatively completed.');
      if (ref.goalId && run?.status !== 'completed') return unknown('Run is not authoritatively completed with current evidence.');
      // Saved Persistence current flags are not a live checkout fingerprint. No
      // read-only validator is available at this boundary; never certify it.
      if (ref.goalId && record.status === 'completed') return unknown('Past run retained without rechecking the workspace.');
      if (ref.taskId && !ref.teamId && task.state === 'ok' && task.list.tasks.find((item) => item.id === ref.taskId)?.status !== 'done')
        return review('Checklist task was reopened after it was saved.');
      if (record.status === 'completed' && (teamTask?.status === 'completed' || ref.goalId && run?.status === 'completed'
        || ref.taskId && task.state === 'ok' && task.list.tasks.some((item) => item.id === ref.taskId && item.status === 'done')))
        return { record, status: 'completed', reason: 'Completion confirmed against current authoritative state; no execution resumed.' };
      if (record.status === 'failed') return { record, status: 'failed', reason: 'Saved failure; no execution resumed.' };
      return unknown('No authoritative final execution evidence.');
    } catch { return unknown('An authoritative source or worktree check failed; no replay is safe.'); }
  }
}
function checkpointKey(reference: LifecycleRecord['reference']): string {
  return JSON.stringify([reference.projectPath, reference.sessionId, reference.runId, reference.teamId, reference.taskId, reference.goalId]);
}
function same(left: string, right: string): boolean {
  const a = path.resolve(left), b = path.resolve(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
