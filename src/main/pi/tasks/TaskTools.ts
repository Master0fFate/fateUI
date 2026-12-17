import { Type } from 'typebox';
import { defineTool, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import {
  TASK_DETAIL_LIMIT,
  TASK_TITLE_LIMIT,
  taskCreateInputSchema,
  taskUpdateInputSchema,
  type Task,
  type TaskList,
} from '../../../shared/contracts/tasks';
import type { TaskService } from './TaskService';

export const TASK_TOOL_NAMES = ['list_tasks', 'create_task', 'update_task', 'delete_task'] as const;

export class AgentTaskTurn {
  readonly plan = new Map<string, Task>();
  private readonly automatic = new Set<string>();
  private delivered: Task | undefined;
  ready: Task | undefined;

  sync(list: TaskList | null): void {
    if (!this.plan.size) return;
    const byId = new Map(list?.tasks.map((task) => [task.id, task]));
    for (const id of this.plan.keys()) {
      const task = byId.get(id);
      if (task?.source === 'system' && !task.required && (task.status === 'todo' || task.status === 'in-progress')) {
        this.plan.set(id, task);
      } else {
        this.plan.delete(id);
        this.automatic.delete(id);
        if (this.delivered?.id === id) this.delivered = this.ready = undefined;
      }
    }
  }

  created(task: Task, automatic: boolean): void {
    if (task.source !== 'system' || task.required || (task.status !== 'in-progress' && task.status !== 'todo')) return;
    this.plan.set(task.id, task);
    if (automatic) this.automatic.add(task.id);
    if (task.status === 'in-progress') this.delivered = this.ready = undefined;
  }

  changed(task: Task): void {
    this.automatic.delete(task.id);
    if (this.delivered?.id === task.id) this.delivered = this.ready = undefined;
    if (task.status === 'in-progress') this.created(task, false);
    else this.plan.delete(task.id);
  }

  observe(results: readonly { toolName: string; isError: boolean }[], checked: () => boolean): void {
    if (!this.automatic.size || !results.length) return;
    if (results.some((result) => result.isError || result.toolName === 'ask_user_question')) {
      this.automatic.clear();
      this.delivered = this.ready = undefined;
    } else if (results.some((result) => result.toolName === 'edit' || result.toolName === 'write')) {
      const changedPlan = results.some((result) => result.toolName === 'update_task' || result.toolName === 'delete_task' || result.toolName === 'create_task');
      const active = [...this.plan.values()].filter((task) => task.status === 'in-progress');
      this.delivered = !changedPlan && active.length === 1 && this.automatic.has(active[0]!.id) ? active[0] : undefined;
      this.ready = undefined;
    } else if (this.delivered && results.some((result) => result.toolName === 'bash')) {
      this.ready = checked() ? this.delivered : undefined;
    }
  }
}

export function taskReminder(ids: string[]): string | undefined {
  if (!ids.length) return;
  return `Review relevant session tasks (${ids.slice(0, 5).join(', ')}${ids.length > 5 ? ', …' : ''}). Use list_tasks for details. Use update_task when starting work and before answering: in-progress for current work, done only for finished work, blocked for an obstacle, todo for deferred work. Find missing tools with tool_search. Leave unrelated tasks alone.`;
}

export interface TaskToolSession {
  projectPath: string;
  sessionId: string;
  turn: AgentTaskTurn;
  isCurrent(): boolean;
}

const createInput = taskCreateInputSchema.omit({ required: true }).partial({ status: true });
const updateInput = taskUpdateInputSchema.innerType().omit({ required: true })
  .refine((input) => Object.keys(input).some((key) => key !== 'id'), 'At least one task field must change.');

function result(list: TaskList | null) {
  return {
    content: [{ type: 'text' as const, text: list ? JSON.stringify(list) : 'This session has no tasks.' }],
    details: { list },
  };
}

export function createTaskTools(
  tasks: TaskService,
  resolveSession: (sessionId: string) => TaskToolSession,
): ToolDefinition[] {
  const loading = new Map<string, Promise<TaskList | null>>();
  const prepare = async (sessionId: string, signal?: AbortSignal): Promise<TaskToolSession> => {
    signal?.throwIfAborted();
    const owner = resolveSession(sessionId);
    if (!owner.isCurrent()) throw new Error('The calling root session is no longer available.');
    const key = `${owner.projectPath}\0${owner.sessionId}`;
    if (!tasks.get(owner.projectPath, owner.sessionId)) {
      let pending = loading.get(key);
      if (!pending) {
        pending = tasks.bind(owner.projectPath, owner.sessionId);
        loading.set(key, pending);
      }
      try {
        await pending;
      } finally {
        if (loading.get(key) === pending) loading.delete(key);
      }
    }
    signal?.throwIfAborted();
    if (!owner.isCurrent()) throw new Error('The calling root session changed while loading its tasks.');
    return owner;
  };
  const assertCurrent = (owner: TaskToolSession) => {
    if (!owner.isCurrent()) throw new Error('The calling root session cannot admit task effects.');
  };
  const title = Type.String({ minLength: 1, maxLength: TASK_TITLE_LIMIT });
  const detail = Type.String({ maxLength: TASK_DETAIL_LIMIT, description: 'Task details and observable completion condition.' });
  const status = Type.Unsafe<'todo' | 'in-progress' | 'done' | 'blocked'>({
    type: 'string', enum: ['todo', 'in-progress', 'done', 'blocked'],
  });
  const id = Type.String({ minLength: 1, maxLength: 160, description: 'Exact task ID returned by list_tasks.' });
  return [
    defineTool({
      name: 'list_tasks',
      label: 'List session tasks',
      promptSnippet: 'Inspect the current session task list, details, and statuses',
      description: 'Read the canonical task list for this root session, including ordinary tasks and read-only Persistence-managed tasks. Available without Persistence. No project files are changed.',
      parameters: Type.Object({}, { additionalProperties: false }),
      executionMode: 'sequential',
      execute: async (_id, _params, signal, _update, context) => {
        const owner = await prepare(context.sessionManager.getSessionId(), signal);
        return result(tasks.get(owner.projectPath, owner.sessionId));
      },
    }),
    defineTool({
      name: 'create_task',
      label: 'Create session task',
      promptSnippet: 'Add an ordinary task to the current session task list',
      description: 'Track work in this session. Omit status to start the first task and queue later steps. Mark each finished step done with update_task to start the next planned step. Set backlog for a reminder outside this plan. No files, Persistence criteria or verification are changed.',
      promptGuidelines: ['Use update_task as each step starts and finishes. Before answering, mark completed work done, unfinished work todo or blocked, and leave unrelated tasks alone. Find update_task with tool_search if needed.'],
      parameters: Type.Object({
        title, detail: Type.Optional(detail), status: Type.Optional(status),
        backlog: Type.Optional(Type.Boolean({ description: 'Keep a future task or reminder in todo, outside the current plan.' })),
      }, { additionalProperties: false }),
      executionMode: 'sequential',
      execute: async (_id, params, signal, _update, context) => {
        const { backlog, ...fields } = params;
        const input = createInput.parse(fields);
        if (backlog && input.status && input.status !== 'todo') throw new Error('Backlog tasks must start in todo.');
        const owner = await prepare(context.sessionManager.getSessionId(), signal);
        const active = [...owner.turn.plan.values()].some((task) => task.status === 'in-progress');
        const status = input.status ?? (backlog || active ? 'todo' : 'in-progress');
        const list = await tasks.create(owner.projectPath, owner.sessionId, { ...input, status }, () => assertCurrent(owner), 'system');
        if (!backlog) owner.turn.created(list.tasks.at(-1)!, input.status === undefined);
        return result(list);
      },
    }),
    defineTool({
      name: 'update_task',
      label: 'Update session task',
      promptSnippet: 'Update an ordinary task title, details, or status',
      description: 'Update an existing ordinary session task by ID. At least one field must change. Persistence-managed tasks, requirement flags, and independent verification cannot be changed with this tool. A done status is a progress report, not verification evidence.',
      parameters: Type.Object({ id, title: Type.Optional(title), detail: Type.Optional(detail), status: Type.Optional(status) }, { additionalProperties: false }),
      executionMode: 'sequential',
      execute: async (_id, params, signal, _update, context) => {
        const input = updateInput.parse(params);
        const owner = await prepare(context.sessionManager.getSessionId(), signal);
        const list = await tasks.update(owner.projectPath, owner.sessionId, input, () => assertCurrent(owner), owner.turn.plan);
        owner.turn.changed(list.tasks.find((task) => task.id === input.id)!);
        return result(list);
      },
    }),
    defineTool({
      name: 'delete_task',
      label: 'Delete session task',
      promptSnippet: 'Remove an ordinary task from the current session task list',
      description: 'Delete an ordinary session task by exact ID. Persistence-managed tasks cannot be deleted. This changes session metadata only, not project files.',
      parameters: Type.Object({ id }, { additionalProperties: false }),
      executionMode: 'sequential',
      execute: async (_id, params, signal, _update, context) => {
        const owner = await prepare(context.sessionManager.getSessionId(), signal);
        return result(await tasks.delete(owner.projectPath, owner.sessionId, params, () => assertCurrent(owner)));
      },
    }),
  ] as ToolDefinition[];
}
