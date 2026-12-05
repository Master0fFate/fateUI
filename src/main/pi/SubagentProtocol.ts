import { createHash } from 'node:crypto';
import { clampThinkingLevel as clampSupportedThinkingLevel, getSupportedThinkingLevels } from '@earendil-works/pi-ai';
import type { AgentSession } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import type {
  ModelInfo,
  PermissionLevel,
  SubagentBudget,
  SubagentNotification,
  SubagentRole,
  SubagentSkillMode,
  ThinkingLevel,
} from '../../shared/contracts/ipc';
import { childToolNames, legacyChildToolNames, type AgentWorkspaceRequest, type ChildToolName } from '../../shared/contracts/multiAgent';

export { childToolNames, type ChildToolName };

export const DEFAULT_RUNNING_CONCURRENCY = 256;
export const DEFAULT_TIMEOUT_SECONDS = 0;
export const DEFAULT_MAILBOX_TTL_SECONDS = 5 * 60;

export const permissions = ['read-only', 'edit', 'full-access'] as const;
export const thinkingLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export const skillModes = ['all', 'selected', 'none'] as const;
export const notificationModes = ['never', 'next-turn', 'immediate'] as const;
export const childTerminalStatuses = new Set(['completed', 'error', 'cancelled', 'timed-out', 'budget-exceeded', 'skipped', 'interrupted'] as const);

export type ParentModel = NonNullable<AgentSession['model']>;
export type ModelSelection = { provider: string; id: string };

export interface RoutingPolicy {
  fallbackModels: ModelSelection[];
  maxAttempts: number;
}

interface RequestedTask {
  task: string;
  agent?: string;
  permissionLevel: PermissionLevel;
  model?: ModelSelection;
  thinkingLevel?: ThinkingLevel;
  tools?: ChildToolName[];
  instructions?: string;
  skills: string[];
  skillMode: SubagentSkillMode;
  preloadSkills: boolean;
  timeoutMs: number;
  idleTimeoutMs?: number;
  mailboxTtlMs: number;
  notification: SubagentNotification;
  budget?: SubagentBudget;
  routing: RoutingPolicy;
  workspace?: AgentWorkspaceRequest;
}

export interface ArchivedTaskRequest extends RequestedTask {
  role?: SubagentRole;
}

interface InheritedTaskRequest extends Omit<RequestedTask, 'permissionLevel'> {
  permissionLevel?: PermissionLevel;
}

export interface WorkflowNodeRequest extends InheritedTaskRequest {
  id: string;
  dependsOn: string[];
  includeDependencyResults: boolean;
  dependencyFailure: 'skip' | 'run';
}

export interface WorkflowStartRequest {
  nodes: WorkflowNodeRequest[];
  maxConcurrency: number;
  notification: SubagentNotification;
  budget?: SubagentBudget;
}

function stringEnum<T extends readonly string[]>(values: T, description: string, defaultValue?: T[number]) {
  return Type.Unsafe<T[number]>({
    type: 'string',
    enum: values,
    description,
    ...(defaultValue === undefined ? {} : { default: defaultValue }),
  });
}

export const modelSelectionSchema = Type.Object({
  provider: Type.String({ minLength: 1, maxLength: 200, description: 'Exact authenticated Pi provider ID.' }),
  id: Type.String({ minLength: 1, maxLength: 500, description: 'Exact authenticated Pi model ID.' }),
}, { additionalProperties: false });

const budgetSchema = Type.Object({
  maxCostUsd: Type.Optional(Type.Number({ exclusiveMinimum: 0, description: 'Advisory cost checkpoint. Crossing it records inspector telemetry and execution continues.' })),
  maxInputTokens: Type.Optional(Type.Integer({ minimum: 1, description: 'Advisory input-token checkpoint. Crossing it records inspector telemetry and execution continues.' })),
  maxOutputTokens: Type.Optional(Type.Integer({ minimum: 1, description: 'Advisory output-token checkpoint. Crossing it records inspector telemetry and execution continues.' })),
  maxTotalTokens: Type.Optional(Type.Integer({ minimum: 1, description: 'Advisory aggregate-token checkpoint. Crossing it records inspector telemetry and execution continues.' })),
  maxTurns: Type.Optional(Type.Integer({ minimum: 1, description: 'Advisory adaptive turn checkpoint. Crossing it records inspector telemetry and execution continues.' })),
}, { additionalProperties: false });

const routingSchema = Type.Object({
  fallbackModels: Type.Optional(Type.Array(modelSelectionSchema, {
    description: 'Ordered exact fallback models. They are used only after a failed attempt and never inferred automatically.',
  })),
  maxAttempts: Type.Optional(Type.Integer({ minimum: 1, default: 1 })),
}, { additionalProperties: false });

export const taskOptions = {
  agent: Type.Optional(Type.String({ minLength: 1, maxLength: 100, description: 'Exact reusable agent selector from subagent_catalog. Omit for an unopinionated direct child.' })),
  permission: Type.Optional(stringEnum(permissions, 'Child authority. Omission inherits the caller; explicit authority can only narrow it.')),
  model: Type.Optional(modelSelectionSchema),
  thinkingLevel: Type.Optional(stringEnum(thinkingLevels, 'Independent reasoning effort. Non-reasoning models use off.')),
  tools: Type.Optional(Type.Array(stringEnum(childToolNames, 'Exact Fate-owned child tool to enable.'), {
    maxItems: childToolNames.length,
    description: 'Exact tool allowlist. It can narrow but never widen parent, permission, profile, or skill requirements.',
  })),
  instructions: Type.Optional(Type.String({ minLength: 1, description: 'User-controlled child system instructions, appended verbatim after the selected agent profile. Admission is based on the receiving model context window.' })),
  skills: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 64 }), {
    description: 'Exact Pi skill names. Selected skill bodies can be preloaded and are shown in run metadata.',
  })),
  skillMode: Type.Optional(stringEnum(skillModes, 'all exposes every discovered skill, selected exposes only skills, none disables skills.', 'all')),
  preloadSkills: Type.Optional(Type.Boolean({ default: true, description: 'Preload the complete selected SKILL.md bodies into the child system context.' })),
  timeoutSeconds: Type.Optional(Type.Number({ minimum: 0, description: 'Optional advisory runtime threshold, including retries. Crossing it records inspector telemetry and the child continues.' })),
  idleTimeoutSeconds: Type.Optional(Type.Number({ minimum: 0, description: 'Optional advisory no-observable-activity threshold. Crossing it records inspector telemetry and the child continues.' })),
  mailboxTtlSeconds: Type.Optional(Type.Number({ minimum: 0, description: 'Keep a successful managed child session available for follow-ups. Managed launches default softly to 300 seconds when omitted; workflow nodes are opt-in. Zero disables retention and any positive duration is accepted.' })),
  notifyParent: Type.Optional(stringEnum(notificationModes, 'Completion delivery: never sends nothing per node (results still come back in the workflow notification and through wait_agent or inspect_agent); next-turn queues model-visible context; immediate also triggers or queues a parent turn.', 'never')),
  budget: Type.Optional(budgetSchema),
  routing: Type.Optional(routingSchema),
  workspace: Type.Optional(Type.Object({
    mode: stringEnum(['shared', 'worktree'] as const, 'Agent Team workspace mode.'),
    baseRef: Type.Optional(Type.String({ minLength: 1, maxLength: 500 })),
    branch: Type.Optional(Type.String({ minLength: 1, maxLength: 240, description: 'Worktree branch name. Choose a short kebab-case name that says what the task is; omitted names fall back to fate/agent/<handle>-<id>.' })),
  }, { additionalProperties: false })),
};

const workflowNodeSchema = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 80, pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' }),
  dependsOn: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 80 }))),
  includeDependencyResults: Type.Optional(Type.Boolean({ default: false })),
  dependencyFailure: Type.Optional(stringEnum(['skip', 'run'] as const, 'skip prevents execution after a failed dependency; run executes anyway.', 'skip')),
  task: Type.String({ minLength: 1 }),
  ...taskOptions,
}, { additionalProperties: false });

export const workflowParameters = Type.Object({
  action: stringEnum(['start', 'list', 'status', 'results', 'cancel', 'resume', 'finalize'] as const, 'Workflow operation. finalize checks root-wide readiness; start requires nodes; status/results/cancel/resume require workflowId.'),
  nodes: Type.Optional(Type.Array(workflowNodeSchema, { minItems: 1, description: 'Required when action is start.' })),
  maxConcurrency: Type.Optional(Type.Integer({ minimum: 1, default: DEFAULT_RUNNING_CONCURRENCY })),
  notifyParent: Type.Optional(stringEnum(notificationModes, 'Workflow-level notification after all nodes settle. The message previews nodes whose own notifyParent is never; results retrieves retained output. next-turn queues context and immediate also wakes the parent.', 'never')),
  budget: Type.Optional(budgetSchema),
  workflowId: Type.Optional(Type.String({ minLength: 1, maxLength: 100, description: 'Required when action is status, results, cancel, or resume.' })),
  nodeIds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { description: 'For results, select exact node IDs. Omit for all nodes; unknown IDs are errors.' })),
  textOffset: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: 'For results, UTF-16 character offset into each result and error. Defaults to zero.' })),
  textLength: Type.Optional(Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: 'For results, characters to return from each result and error. Omit for the full remainder.' })),
  reason: Type.Optional(Type.String({ minLength: 1, maxLength: 500, description: 'Optional cancellation reason when action is cancel.' })),
}, { additionalProperties: false });

export const catalogParameters = Type.Object({
  section: Type.Optional(stringEnum(['all', 'models', 'agents', 'skills', 'capabilities'] as const, 'Catalog section.', 'all')),
  query: Type.Optional(Type.String({ maxLength: 200 })),
  provider: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, default: 200 })),
}, { additionalProperties: false });

function normalizePermission(value: unknown): PermissionLevel | undefined {
  return typeof value === 'string' && (permissions as readonly string[]).includes(value) ? value as PermissionLevel : undefined;
}

function normalizeThinkingLevel(value: unknown): ThinkingLevel | undefined {
  return typeof value === 'string' && (thinkingLevels as readonly string[]).includes(value) ? value as ThinkingLevel : undefined;
}

export function normalizeModel(value: unknown): ModelSelection | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const candidate = value as { provider?: unknown; id?: unknown };
  if (typeof candidate.provider !== 'string' || typeof candidate.id !== 'string') return undefined;
  const provider = candidate.provider.trim();
  const id = candidate.id.trim();
  return provider && id && provider.length <= 200 && id.length <= 500 ? { provider, id } : undefined;
}

function normalizeDurationMs(value: unknown, fallbackSeconds: number | undefined): number | undefined | null {
  const seconds = value === undefined ? fallbackSeconds : value;
  if (seconds === undefined) return undefined;
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0 || seconds > Number.MAX_SAFE_INTEGER / 1_000) return null;
  const milliseconds = Math.ceil(seconds * 1_000);
  return Number.isSafeInteger(milliseconds) ? milliseconds : null;
}

function normalizeBudget(value: unknown): SubagentBudget | undefined | null {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  const budget: SubagentBudget = {};
  const numeric = [
    ['maxCostUsd', false],
    ['maxInputTokens', true],
    ['maxOutputTokens', true],
    ['maxTotalTokens', true],
    ['maxTurns', true],
  ] as const;
  for (const [key, integer] of numeric) {
    const item = candidate[key];
    if (item === undefined) continue;
    if (typeof item !== 'number' || !Number.isFinite(item) || item <= 0 || (integer && !Number.isSafeInteger(item))) return null;
    budget[key] = item;
  }
  if (Object.keys(candidate).some((key) => !numeric.some(([known]) => known === key))) return null;
  return Object.keys(budget).length ? budget : undefined;
}

function normalizeTask(candidate: Record<string, unknown>, managed: boolean, toolNames: readonly ChildToolName[]): InheritedTaskRequest | null {
  const task = candidate.task;
  if (typeof task !== 'string' || !task.trim()) return null;
  const timeoutMs = normalizeDurationMs(candidate.timeoutSeconds, DEFAULT_TIMEOUT_SECONDS);
  const idleTimeoutMs = normalizeDurationMs(candidate.idleTimeoutSeconds, undefined);
  const mailboxTtlMs = normalizeDurationMs(candidate.mailboxTtlSeconds, managed ? DEFAULT_MAILBOX_TTL_SECONDS : 0);
  if (timeoutMs === null || timeoutMs === undefined || idleTimeoutMs === null || mailboxTtlMs === null || mailboxTtlMs === undefined) return null;

  const agent = typeof candidate.agent === 'string' && candidate.agent.trim() && candidate.agent.length <= 100 ? candidate.agent.trim() : undefined;
  if (candidate.agent !== undefined && !agent) return null;
  const instructions = typeof candidate.instructions === 'string' && candidate.instructions.trim() ? candidate.instructions.trim() : undefined;
  if (candidate.instructions !== undefined && !instructions) return null;
  const permissionLevel = normalizePermission(candidate.permission);
  if (candidate.permission !== undefined && permissionLevel === undefined) return null;
  const model = normalizeModel(candidate.model);
  if (candidate.model !== undefined && !model) return null;
  const thinkingLevel = normalizeThinkingLevel(candidate.thinkingLevel);
  if (candidate.thinkingLevel !== undefined && !thinkingLevel) return null;

  let tools: ChildToolName[] | undefined;
  if (candidate.tools !== undefined) {
    if (!Array.isArray(candidate.tools)) return null;
    const available = new Set<string>(toolNames);
    tools = [...new Set(candidate.tools.filter((tool): tool is ChildToolName => typeof tool === 'string' && available.has(tool)))];
    if (tools.length !== candidate.tools.length) return null;
  }

  const skills = candidate.skills === undefined
    ? []
    : Array.isArray(candidate.skills)
      ? [...new Set(candidate.skills.flatMap((skill) => typeof skill === 'string' && skill.trim() && skill.trim().length <= 64 ? [skill.trim()] : []))]
      : [];
  if (candidate.skills !== undefined && (!Array.isArray(candidate.skills) || skills.length !== candidate.skills.length)) return null;
  const skillMode = typeof candidate.skillMode === 'string' && (skillModes as readonly string[]).includes(candidate.skillMode)
    ? candidate.skillMode as SubagentSkillMode
    : 'all';
  if (candidate.skillMode !== undefined && !(skillModes as readonly unknown[]).includes(candidate.skillMode)) return null;
  if (skillMode === 'none' && skills.length) return null;
  if (skillMode === 'selected' && !skills.length) return null;
  const preloadSkills = candidate.preloadSkills === undefined ? true : candidate.preloadSkills;
  if (typeof preloadSkills !== 'boolean') return null;

  const notification = typeof candidate.notifyParent === 'string' && (notificationModes as readonly string[]).includes(candidate.notifyParent)
    ? candidate.notifyParent as SubagentNotification
    : 'never';
  if (candidate.notifyParent !== undefined && !(notificationModes as readonly unknown[]).includes(candidate.notifyParent)) return null;
  const budget = normalizeBudget(candidate.budget);
  if (budget === null) return null;

  let routing: RoutingPolicy = { fallbackModels: [], maxAttempts: 1 };
  if (candidate.routing !== undefined) {
    if (!candidate.routing || typeof candidate.routing !== 'object' || Array.isArray(candidate.routing)) return null;
    const raw = candidate.routing as Record<string, unknown>;
    if (Object.keys(raw).some((key) => !['fallbackModels', 'maxAttempts'].includes(key))) return null;
    const fallbackModels = raw.fallbackModels === undefined
      ? []
      : Array.isArray(raw.fallbackModels)
        ? raw.fallbackModels.flatMap((item) => normalizeModel(item) ? [normalizeModel(item)!] : [])
        : [];
    if (raw.fallbackModels !== undefined && (!Array.isArray(raw.fallbackModels) || fallbackModels.length !== raw.fallbackModels.length)) return null;
    const uniqueModels = [...new Map(fallbackModels.map((item) => [`${item.provider}\0${item.id}`, item])).values()];
    if (uniqueModels.length !== fallbackModels.length) return null;
    const maxAttempts = raw.maxAttempts === undefined ? 1 : raw.maxAttempts;
    if (!Number.isSafeInteger(maxAttempts) || (maxAttempts as number) < 1) return null;
    routing = { fallbackModels: uniqueModels, maxAttempts: maxAttempts as number };
  }

  let workspace: AgentWorkspaceRequest | undefined;
  if (candidate.workspace !== undefined) {
    if (!candidate.workspace || typeof candidate.workspace !== 'object' || Array.isArray(candidate.workspace)) return null;
    const raw = candidate.workspace as Record<string, unknown>;
    if (Object.keys(raw).some((key) => !['mode', 'baseRef', 'branch'].includes(key))) return null;
    if (raw.mode !== 'shared' && raw.mode !== 'worktree') return null;
    const baseRef = typeof raw.baseRef === 'string' && raw.baseRef.trim() && raw.baseRef.trim().length <= 500 ? raw.baseRef.trim() : undefined;
    const branch = typeof raw.branch === 'string' && raw.branch.trim() && raw.branch.trim().length <= 240 ? raw.branch.trim() : undefined;
    if ((raw.baseRef !== undefined && !baseRef) || (raw.branch !== undefined && !branch)) return null;
    if (raw.mode === 'shared' && (baseRef || branch)) return null;
    workspace = { mode: raw.mode, ...(baseRef ? { baseRef } : {}), ...(branch ? { branch } : {}) };
  }

  return {
    task: task.trim(),
    ...(agent ? { agent } : {}),
    ...(permissionLevel === undefined ? {} : { permissionLevel }),
    ...(model ? { model } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(tools === undefined ? {} : { tools }),
    ...(instructions ? { instructions } : {}),
    skills,
    skillMode,
    preloadSkills,
    timeoutMs,
    ...(idleTimeoutMs === undefined ? {} : { idleTimeoutMs }),
    mailboxTtlMs,
    notification,
    ...(budget ? { budget } : {}),
    routing,
    ...(workspace ? { workspace } : {}),
  };
}

function normalizeArchivedTask(candidate: Record<string, unknown>, managed: boolean): ArchivedTaskRequest | null {
  const request = normalizeTask(candidate, managed, legacyChildToolNames);
  if (!request) return null;
  const role = typeof candidate.role === 'string' && candidate.role.trim() && candidate.role.length <= 80 && !/[\u0000-\u001f\u007f]/u.test(candidate.role) ? candidate.role.trim() : undefined;
  if (candidate.role !== undefined && !role) return null;
  return { ...request, permissionLevel: request.permissionLevel ?? 'read-only', ...(role ? { role } : {}) };
}

export function normalizeArchivedLaunchRequests(value: unknown, managed: boolean): ArchivedTaskRequest[] | null {
  if (!value || typeof value !== 'object') return null;
  const input = value as Record<string, unknown>;
  const hasSingle = typeof input.task === 'string' && input.task.trim().length > 0;
  const hasParallel = Array.isArray(input.tasks) && input.tasks.length > 0;
  if (hasSingle === hasParallel) return null;
  const raw = hasSingle ? [{ ...input, task: input.task }] : input.tasks as unknown[];
  const requests = raw.map((item) => item && typeof item === 'object' && !Array.isArray(item) ? normalizeArchivedTask(item as Record<string, unknown>, managed) : null);
  return requests.length && requests.every((item): item is ArchivedTaskRequest => item !== null) ? requests : null;
}

export function normalizeWorkflowStart(value: unknown): WorkflowStartRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  if (input.action !== 'start' || !Array.isArray(input.nodes) || !input.nodes.length) return null;
  const nodes: WorkflowNodeRequest[] = [];
  for (const raw of input.nodes) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const candidate = raw as Record<string, unknown>;
    if ('role' in candidate) return null;
    const request = normalizeTask(candidate, false, childToolNames);
    const id = typeof candidate.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(candidate.id) && candidate.id.length <= 80 ? candidate.id : undefined;
    const dependsOn = candidate.dependsOn === undefined
      ? []
      : Array.isArray(candidate.dependsOn)
        ? [...new Set(candidate.dependsOn.flatMap((item) => typeof item === 'string' && item.length <= 80 ? [item] : []))]
        : [];
    if (!request || !id || (candidate.dependsOn !== undefined && (!Array.isArray(candidate.dependsOn) || dependsOn.length !== candidate.dependsOn.length))) return null;
    const includeDependencyResults = candidate.includeDependencyResults ?? false;
    const dependencyFailure = candidate.dependencyFailure ?? 'skip';
    if (typeof includeDependencyResults !== 'boolean' || !['skip', 'run'].includes(String(dependencyFailure))) return null;
    nodes.push({ ...request, id, dependsOn, includeDependencyResults, dependencyFailure: dependencyFailure as 'skip' | 'run' });
  }
  if (new Set(nodes.map((node) => node.id)).size !== nodes.length) return null;
  const ids = new Set(nodes.map((node) => node.id));
  if (nodes.some((node) => node.dependsOn.some((dependency) => !ids.has(dependency) || dependency === node.id))) return null;
  const dependentCounts = new Map(nodes.map((node) => [node.id, 0]));
  const dependents = new Map(nodes.map((node) => [node.id, [] as string[]]));
  for (const node of nodes) {
    dependentCounts.set(node.id, node.dependsOn.length);
    for (const dependency of node.dependsOn) dependents.get(dependency)!.push(node.id);
  }
  const ready = nodes.filter((node) => node.dependsOn.length === 0).map((node) => node.id);
  let visited = 0;
  for (let index = 0; index < ready.length; index += 1) {
    const id = ready[index]!;
    visited += 1;
    for (const dependent of dependents.get(id)!) {
      const remaining = dependentCounts.get(dependent)! - 1;
      dependentCounts.set(dependent, remaining);
      if (remaining === 0) ready.push(dependent);
    }
  }
  if (visited !== nodes.length) return null;

  const maxConcurrency = input.maxConcurrency === undefined ? DEFAULT_RUNNING_CONCURRENCY : input.maxConcurrency;
  if (!Number.isSafeInteger(maxConcurrency) || (maxConcurrency as number) < 1) return null;
  const notification = typeof input.notifyParent === 'string' && (notificationModes as readonly string[]).includes(input.notifyParent)
    ? input.notifyParent as SubagentNotification
    : 'never';
  if (input.notifyParent !== undefined && !(notificationModes as readonly unknown[]).includes(input.notifyParent)) return null;
  const budget = normalizeBudget(input.budget);
  if (budget === null) return null;
  return { nodes, maxConcurrency: maxConcurrency as number, notification, ...(budget ? { budget } : {}) };
}

export function modelInfo(model: ParentModel): ModelInfo {
  return {
    provider: model.provider.slice(0, 200),
    id: model.id.slice(0, 500),
    name: model.name.slice(0, 500),
    reasoning: model.reasoning,
    contextWindow: Math.min(2_147_483_647, Math.max(1, Math.floor(model.contextWindow))),
    supportsImages: model.input?.includes('image') ?? false,
  };
}

export function modelKey(model: Pick<ParentModel, 'provider' | 'id'>): string {
  return `${model.provider}\0${model.id}`;
}

export function clampThinkingLevel(model: ParentModel, level: ThinkingLevel): ThinkingLevel {
  return clampSupportedThinkingLevel(model, level);
}

export function modelThinkingLevels(model: ParentModel): ThinkingLevel[] {
  return getSupportedThinkingLevels(model);
}

export function deterministicRunId(parentSessionId: string, toolCallId: string, index: number): string {
  const digest = createHash('sha256').update(`${parentSessionId}\0${toolCallId}\0${index}`).digest('hex').slice(0, 32);
  return `subagent-${digest}`;
}

export function deterministicWorkflowId(parentSessionId: string, toolCallId: string): string {
  const digest = createHash('sha256').update(`workflow\0${parentSessionId}\0${toolCallId}`).digest('hex').slice(0, 32);
  return `workflow-${digest}`;
}
