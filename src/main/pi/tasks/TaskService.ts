import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  TASK_MAX_ITEMS,
  taskCreateInputSchema,
  taskDeleteInputSchema,
  taskListSchema,
  taskReorderInputSchema,
  taskUpdateInputSchema,
  type Task,
  type TaskCreateInput,
  type TaskDeleteInput,
  type TaskEvent,
  type TaskList,
  type TaskReorderInput,
  type TaskUpdateInput,
} from '../../../shared/contracts/tasks';
import type { PersistenceState } from '../../../shared/contracts/persistence';
import { InMemoryTaskRepository, type TaskPersistence } from './TaskRepository';

export interface TaskServiceHost {
  emit(event: TaskEvent): void;
}

function listKey(projectPath: string, sessionId: string): string {
  return `${projectPath}\0${sessionId}`;
}

function criterionTaskStatus(criterion: PersistenceState['criteria'][number]): Task['status'] {
  switch (criterion.status) {
    case 'satisfied': return 'done';
    case 'waived': return 'done';
    case 'failed': return 'blocked';
    case 'active': return 'in-progress';
    case 'pending': return 'todo';
  }
}

function nextOrderId(tasks: readonly Task[]): number {
  return tasks.reduce((max, task) => Math.max(max, task.order + 1), 0);
}

function recomputeCurrent(tasks: Task[]): string | null {
  const candidate = tasks.find((task) => task.status === 'in-progress')
    ?? tasks.find((task) => task.status === 'todo')
    ?? tasks.find((task) => task.status === 'blocked');
  return candidate?.id ?? null;
}

function freshList(projectPath: string, sessionId: string, now: number): TaskList {
  return {
    schemaVersion: 1,
    projectPath,
    sessionId,
    revision: 0,
    goalId: null,
    tasks: [],
    currentTaskId: null,
    updatedAt: now,
  };
}

/**
 * Canonical, revision-checked, race-safe session task list.
 *
 * Ordinary prompts mutate it through CRUD. Persistence binds a run and mirrors its
 * required criteria into the same list (source = 'goalmax'), then reports
 * verification outcomes back so the list is the single source of truth for
 * task identity, status, and the strict completion gate.
 */
export class TaskService {
  private readonly states = new Map<string, TaskList>();
  private readonly loaded = new Set<string>();
  private readonly loadedBindings = new Map<string, string>();
  private readonly sessionKeys = new Map<string, string>();
  private readonly stagedReads = new Map<string, symbol>();
  private readonly mutationQueues = new Map<string, Promise<void>>();

  constructor(
    private readonly host: TaskServiceHost,
    private readonly repository: TaskPersistence = new InMemoryTaskRepository(),
  ) {}

  async bind(projectPath: string, sessionId: string): Promise<TaskList | null> {
    return (await this.prepareBinding(projectPath, sessionId))();
  }

  /** Stage a read alongside history. Only the selected session publishes it. */
  async prepareBinding(projectPath: string, sessionId: string): Promise<() => TaskList | null> {
    const key = listKey(projectPath, sessionId);
    // History can finish opening long after this read. A commit or deletion
    // in the meantime supersedes every outstanding copy of that snapshot.
    const ticket = this.stagedReads.get(key) ?? Symbol();
    this.stagedReads.set(key, ticket);
    try {
      const restored = await this.repository.load(projectPath, sessionId);
      return () => {
        if (this.stagedReads.get(key) !== ticket) return this.get(projectPath, sessionId);
        this.stagedReads.delete(key);
        return this.publishBinding(projectPath, sessionId, restored);
      };
    } catch (error) {
      if (this.stagedReads.get(key) === ticket) this.stagedReads.delete(key);
      throw error;
    }
  }

  private publishBinding(projectPath: string, sessionId: string, restored: TaskList | null): TaskList | null {
    const key = listKey(projectPath, sessionId);
    this.loadedBindings.set(sessionId, key);
    if (!restored) {
      this.states.delete(key);
      this.sessionKeys.delete(sessionId);
      this.loaded.add(key); // Confirmed missing on disk, not an unperformed read.
      return null;
    }
    this.states.set(key, restored);
    this.loaded.add(key);
    this.sessionKeys.set(sessionId, key);
    this.host.emit(snapshotEvent(restored));
    return structuredClone(restored);
  }

  unbind(sessionId: string): void {
    const key = this.loadedBindings.get(sessionId);
    if (key) {
      this.stagedReads.delete(key);
      this.loaded.delete(key);
    }
    this.loadedBindings.delete(sessionId);
    this.sessionKeys.delete(sessionId);
  }

  hasLoaded(projectPath: string, sessionId: string): boolean { return this.loaded.has(listKey(projectPath, sessionId)); }

  get(projectPath: string, sessionId: string): TaskList | null {
    const list = this.states.get(listKey(projectPath, sessionId));
    return list ? structuredClone(list) : null;
  }

  openAgentTasks(projectPath: string, sessionId: string, plan: ReadonlyMap<string, Task>, resuming: boolean): string[] {
    const list = this.states.get(listKey(projectPath, sessionId));
    return list?.tasks.filter((task) => task.source === 'system' && !task.required
      && (task.status === 'in-progress' || task.status === 'todo')
      && (plan.has(task.id) || (resuming && task.status === 'in-progress'))).map((task) => task.id) ?? [];
  }

  /** Mutations may arrive before the history view has bound the list. */
  private async currentList(projectPath: string, sessionId: string): Promise<TaskList> {
    const key = listKey(projectPath, sessionId);
    if (!this.loaded.has(key)) await this.bind(projectPath, sessionId);
    return this.states.get(key) ?? freshList(projectPath, sessionId, Date.now());
  }

  async create(projectPath: string, sessionId: string, input: TaskCreateInput, assertAdmission?: () => void, source: 'user' | 'system' = 'user'): Promise<TaskList> {
    const parsed = taskCreateInputSchema.parse(input);
    const verified = source === 'user' && parsed.status === 'done' && !parsed.required;
    return this.mutate(projectPath, sessionId, (list, now) => {
      if (list.tasks.length >= TASK_MAX_ITEMS) throw new Error('The task list is full.');
      const order = nextOrderId(list.tasks);
      const task: Task = {
        id: `task-${randomUUID()}`,
        title: parsed.title,
        detail: parsed.detail,
        status: parsed.status,
        required: parsed.required,
        source,
        goalId: null,
        goalCriterionId: null,
        order,
        verified,
        verifiedAt: verified ? now : null,
        createdAt: now,
        updatedAt: now,
      };
      const tasks = [...list.tasks, task];
      return { ...list, tasks, currentTaskId: recomputeCurrent(tasks) };
    }, assertAdmission);
  }

  async update(projectPath: string, sessionId: string, input: TaskUpdateInput, assertAdmission?: () => void, plan?: ReadonlyMap<string, Task>): Promise<TaskList> {
    const parsed = taskUpdateInputSchema.parse(input);
    return this.mutate(projectPath, sessionId, (list, now) => {
      const existing = list.tasks.find((task) => task.id === parsed.id);
      if (!existing) throw new Error('That task no longer exists.');
      if (existing.source === 'goalmax') throw new Error('Persistence manages this task.');
      const tasks = list.tasks.map<Task>((task) => {
        if (task.id !== parsed.id) return task;
        const status = parsed.status ?? task.status;
        const required = parsed.required ?? task.required;
        // A required task cannot be self-verified. Only an independent
        // verification outcome sets verified=true.
        const verified = status === 'done' && !required && task.verified;
        return {
          ...task,
          source: plan ? task.source : 'user',
          ...(parsed.title !== undefined ? { title: parsed.title } : {}),
          ...(parsed.detail !== undefined ? { detail: parsed.detail } : {}),
          status,
          required,
          verified,
          verifiedAt: verified ? task.verifiedAt ?? now : null,
          updatedAt: now,
        };
      });
      if (plan && parsed.status === 'done' && existing.source === 'system' && !existing.required
        && isDeepStrictEqual(existing, plan.get(existing.id)) && !tasks.some((task) => plan.has(task.id) && task.status === 'in-progress')) {
        const next = tasks.findIndex((task) => task.source === 'system' && !task.required && task.status === 'todo'
          && task.order > existing.order && isDeepStrictEqual(task, plan.get(task.id)));
        if (next !== -1) tasks[next] = { ...tasks[next]!, status: 'in-progress', updatedAt: now };
      }
      return { ...list, tasks, currentTaskId: recomputeCurrent(tasks) };
    }, assertAdmission);
  }

  async completeTurnTask(projectPath: string, sessionId: string, candidate: Task, current: () => boolean): Promise<void> {
    const key = listKey(projectPath, sessionId);
    return this.serialize(key, async () => {
      const list = this.states.get(key);
      if (!list || !current() || candidate.source !== 'system' || candidate.required || candidate.status !== 'in-progress'
        || !isDeepStrictEqual(candidate, list.tasks.find((task) => task.id === candidate.id))) return;
      const now = Date.now();
      const tasks = list.tasks.map((task) => task.id === candidate.id ? { ...task, status: 'done' as const, updatedAt: now } : task);
      await this.commit({ ...list, tasks, currentTaskId: recomputeCurrent(tasks), revision: list.revision + 1, updatedAt: now }, list.revision);
    });
  }

  async reorder(projectPath: string, sessionId: string, input: TaskReorderInput): Promise<TaskList> {
    const parsed = taskReorderInputSchema.parse(input);
    return this.mutate(projectPath, sessionId, (list, now) => {
      const byId = new Map(list.tasks.map((task) => [task.id, task]));
      const ordered: Task[] = [];
      const seen = new Set<string>();
      for (const id of parsed.orderedIds) {
        const task = byId.get(id);
        if (!task || seen.has(id)) throw new Error('The reorder request references an unknown or duplicate task.');
        seen.add(id);
        ordered.push(task);
      }
      // Any tasks not mentioned keep their relative order after the explicit set.
      for (const task of list.tasks) if (!seen.has(task.id)) ordered.push(task);
      const tasks = ordered.map((task, index) => ({ ...task, order: index, updatedAt: index === task.order ? task.updatedAt : now }));
      return { ...list, tasks, currentTaskId: recomputeCurrent(tasks) };
    });
  }

  async delete(projectPath: string, sessionId: string, input: TaskDeleteInput, assertAdmission?: () => void): Promise<TaskList> {
    const parsed = taskDeleteInputSchema.parse(input);
    return this.mutate(projectPath, sessionId, (list, now) => {
      const existing = list.tasks.find((task) => task.id === parsed.id);
      if (!existing) throw new Error('That task no longer exists.');
      if (existing.source === 'goalmax') throw new Error('Persistence manages this task.');
      const tasks = list.tasks.filter((task) => task.id !== parsed.id).map((task, index) => ({ ...task, order: index }));
      return { ...list, tasks, currentTaskId: recomputeCurrent(tasks), updatedAt: now };
    }, assertAdmission);
  }

  async clear(projectPath: string, sessionId: string): Promise<TaskList> {
    const key = listKey(projectPath, sessionId);
    return this.serialize(key, async () => {
      const current = await this.currentList(projectPath, sessionId);
      const list = freshList(projectPath, sessionId, Date.now());
      return this.commit({ ...list, revision: current.revision + 1 }, current.revision);
    });
  }

  async deleteSession(projectPath: string, sessionId: string): Promise<void> {
    const key = listKey(projectPath, sessionId);
    await this.serialize(key, async () => {
      await this.repository.deleteSession(projectPath, sessionId);
      this.stagedReads.delete(key);
      this.states.delete(key);
      this.loaded.delete(key);
      if (this.loadedBindings.get(sessionId) === key) this.loadedBindings.delete(sessionId);
      if (this.sessionKeys.get(sessionId) === key) this.sessionKeys.delete(sessionId);
    });
  }

  /**
   * Mirror a Persistence run's criteria into the canonical list. Idempotent: it
   * reconciles titles/required/status, removes dropped criteria, and preserves
   * ordinary user tasks. Verification outcome is applied separately so a stale
   * workspace invalidation never self-verifies a task.
   */
  syncRun(projectPath: string, sessionId: string, run: PersistenceState): Promise<TaskList> {
    const key = listKey(projectPath, sessionId);
    return this.serialize(key, async () => {
      const current = await this.currentList(projectPath, sessionId);
      const now = Date.now();
      const managedTasksByCriterion = new Map(
        current.tasks.filter((task) => task.source === 'goalmax' && task.goalId === run.id && task.goalCriterionId).map((task) => [task.goalCriterionId!, task]),
      );
      const userTasks = current.tasks.filter((task) => task.source !== 'goalmax');
      const managedTasks: Task[] = [];
      for (const criterion of run.criteria) {
        const existing = managedTasksByCriterion.get(criterion.id);
        const required = criterion.required && criterion.status !== 'waived';
        const hasCurrentSupportingEvidence = run.evidence.some((evidence) => evidence.kind !== 'verification' && evidence.current && (evidence.exitCode === undefined || evidence.exitCode === 0) && evidence.criterionIds.includes(criterion.id));
        const status = criterion.status === 'satisfied' && !hasCurrentSupportingEvidence ? 'in-progress' : criterionTaskStatus(criterion);
        // Task verification is derived solely from current independent
        // verification evidence. Stale verification (workspace change) or a
        // changed criterion never self-verifies a task.
        const verified = run.status === 'completed'
          && run.evidence.some((evidence) => evidence.kind === 'verification' && evidence.current && evidence.criterionIds.includes(criterion.id));
        const task: Task = {
          id: existing?.id ?? `task-${randomUUID()}`,
          title: criterion.title,
          detail: criterion.description,
          status,
          required,
          source: 'goalmax',
          goalId: run.id,
          goalCriterionId: criterion.id,
          order: existing?.order ?? userTasks.length + managedTasks.length,
          // Derived above from current verification evidence.
          verified,
          verifiedAt: verified ? existing?.verifiedAt ?? now : null,
          createdAt: existing?.createdAt ?? now,
          updatedAt: existing?.updatedAt ?? now,
        };
        managedTasks.push(existing && isDeepStrictEqual(existing, task) ? existing : { ...task, updatedAt: now });
      }

      // Progress counters and tool receipts don't necessarily change a task.
      // Preserve hand ordering until membership changes, then put user tasks first.
      const combined = [...userTasks, ...managedTasks];
      const byId = new Map(combined.map((task) => [task.id, task]));
      const sameMembers = current.goalId === run.id && current.tasks.length === combined.length
        && current.tasks.every((task) => byId.has(task.id));
      const ordered = sameMembers ? current.tasks.map((task) => byId.get(task.id)!) : combined;
      const tasks = ordered.map((task, order) => task.order === order ? task : { ...task, order, updatedAt: now });
      const currentTaskId = recomputeCurrent(tasks);
      if (sameMembers && current.currentTaskId === currentTaskId && tasks.every((task, i) => task === current.tasks[i])) {
        return structuredClone(current);
      }
      return this.commit({
        ...current, revision: current.revision + 1, goalId: run.id, tasks, currentTaskId, updatedAt: now,
      }, current.revision);
    });
  }

  /** Remove only the finished run's tasks on archive. */
  detachRun(projectPath: string, sessionId: string, goalId: string): Promise<void> {
    return this.serialize(listKey(projectPath, sessionId), async () => {
      const current = await this.currentList(projectPath, sessionId);
      if (current.goalId !== goalId && !current.tasks.some((task) => task.goalId === goalId)) return;
      const tasks = current.tasks
        .filter((task) => !(task.source === 'goalmax' && task.goalId === goalId))
        .map((task, index) => ({ ...task, order: index }));
      const now = Date.now();
      await this.commit({ ...current, revision: current.revision + 1, goalId: current.goalId === goalId ? null : current.goalId, tasks, currentTaskId: recomputeCurrent(tasks), updatedAt: now }, current.revision);
    });
  }

  hasList(sessionId: string): boolean {
    return this.sessionKeys.has(sessionId);
  }

  async dispose(): Promise<void> {
    await Promise.all(this.mutationQueues.values());
    this.stagedReads.clear();
    this.loaded.clear();
    this.loadedBindings.clear();
    this.states.clear();
    this.sessionKeys.clear();
    this.mutationQueues.clear();
  }

  private mutate(
    projectPath: string,
    sessionId: string,
    operation: (list: TaskList, now: number) => TaskList,
    assertAdmission?: () => void,
  ): Promise<TaskList> {
    return this.serialize(listKey(projectPath, sessionId), async () => {
      assertAdmission?.();
      const current = await this.currentList(projectPath, sessionId);
      const now = Date.now();
      const next = { ...operation(current, now), revision: current.revision + 1, updatedAt: now };
      if (next.projectPath !== current.projectPath || next.sessionId !== current.sessionId) {
        throw new Error('Task list mutations must preserve identity.');
      }
      return this.commit(next, current.revision, assertAdmission);
    });
  }

  private async commit(next: TaskList, expectedRevision: number, assertAdmission?: () => void): Promise<TaskList> {
    const parsed = taskListSchema.parse(next);
    // revision 0 is an in-memory placeholder; the first durable commit (advancing
    // 0 -> 1) is a repository create, so it must present a null expected revision.
    const repoExpected = expectedRevision === 0 ? null : expectedRevision;
    assertAdmission?.();
    await this.repository.save(parsed, repoExpected);
    const key = listKey(parsed.projectPath, parsed.sessionId);
    this.stagedReads.delete(key);
    this.states.set(key, parsed);
    this.sessionKeys.set(parsed.sessionId, key);
    this.loaded.add(key);
    this.loadedBindings.set(parsed.sessionId, key);
    this.host.emit(snapshotEvent(parsed));
    return structuredClone(parsed);
  }

  // The first save can still be pending when a session binds. Keep the
  // same project/session queue before and after that transition.
  private serialize<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.mutationQueues.get(key) ?? Promise.resolve();
    const result = previous.then(operation, operation);
    const queued = result.then(() => undefined, () => undefined);
    this.mutationQueues.set(key, queued);
    void queued.finally(() => { if (this.mutationQueues.get(key) === queued) this.mutationQueues.delete(key); });
    return result;
  }
}

function snapshotEvent(list: TaskList): TaskEvent {
  return { type: 'tasklist.snapshot', projectPath: list.projectPath, sessionId: list.sessionId, list: structuredClone(list), timestamp: Date.now() };
}
