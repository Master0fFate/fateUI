import type { AgentSession, ModelRuntime, ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { ModelInfo, PermissionLevel, ThinkingLevel } from '../../../shared/contracts/ipc';
import type { AgentTeam, AgentTeamEnvelope, AgentTeamEnvelopeDelivery, AgentTeamNode, AgentTeamTask, AgentWorkspacePolicy, AgentWorkspaceRequest } from '../../../shared/contracts/multiAgent';
import type { ToolProvenance } from '../../../shared/contracts/provenance';
import type { ChildToolName } from '../SubagentProtocol';
import type { SelectedSubagentSkill } from '../SubagentSkills';
import type { TurnLease } from './AgentTeamScheduler';
import type { MonitorWatchOwner } from '../../../shared/contracts/monitorWatches';

export interface LiveMessageReply {
  sourceEnvelopeId: string;
  sourceAuthorNodeId: string;
  sourceRecipientNodeId: string;
  sourceContent: string;
  createdAt: number;
}

export interface AgentTaskOutcome {
  status: 'completed' | 'failed' | 'interrupted' | 'cancelled';
  result?: string;
  error?: string;
  executionUnknown?: boolean;
}

export interface AgentNodeRuntime {
  session: AgentSession | null;
  sessionFile?: string;
  sessionDirectory: string;
  unsubscribe?: () => void;
  toolProvenanceByCall: Map<string, ToolProvenance>;
  lease?: TurnLease;
  /** Prevalidated initial task prompt, retained while waiting for a checkout lease. */
  initialPrompt?: string;
  /** Abort signal for the prevalidated initial task. */
  initialSignal?: AbortSignal;
  initialTaskOutcome?: { taskId: string; callback: (outcome: AgentTaskOutcome) => void };
  turn?: Promise<void>;
  /** Identity fence for the executable turn currently owning `turn` and `lease`. */
  turnId?: string;
  turnTaskId?: string;
  turnAssistant?: AgentSession['messages'][number];
  controlQueue: Promise<void>;
  retentionTimer?: ReturnType<typeof setTimeout>;
  modelRuntime: ModelRuntime;
  profileSystemPrompt: string;
  allowDelegation: boolean;
  instructions?: string;
  selectedSkills: SelectedSubagentSkill[];
  skillMode: 'all' | 'selected' | 'none';
  liveMessageReplies: LiveMessageReply[];
}

export interface AgentTeamRuntime {
  state: AgentTeam;
  nodes: Map<string, AgentTeamNode>;
  tasks: Map<string, AgentTeamTask>;
  envelopes: Map<string, AgentTeamEnvelope>;
  nodeRuntime: Map<string, AgentNodeRuntime>;
  pathToNode: Map<string, string>;
  operationReceipts: Map<string, unknown>;
  waitEdges: Map<string, Set<string>>;
  sequence: number;
}

export interface SpawnAgentOptions {
  allowDelegation?: boolean;
  onInitialTaskOutcome?: (outcome: AgentTaskOutcome) => void;
  bypassRunPolicy?: boolean;
  /** Persist the result without notifying the requester when false. Defaults to true. */
  deliverFinalAnswer?: boolean;
  /** Close this reusable node after this much successful idle time. Internal workflow use only. */
  idleReleaseMs?: number;
}

export interface SpawnAgentRequest {
  task: string;
  name?: string;
  agent?: string;
  permission?: PermissionLevel;
  model?: { provider: string; id: string };
  thinkingLevel?: ThinkingLevel;
  tools?: ChildToolName[];
  instructions?: string;
  skills?: string[];
  skillMode?: 'all' | 'selected' | 'none';
  preloadSkills?: boolean;
  contextTurns?: number;
  workspace?: AgentWorkspaceRequest;
}

export interface PreparedAgentRequest extends SpawnAgentRequest {
  agentName: string;
  permission: PermissionLevel;
  modelInfo: ModelInfo;
  modelValue: NonNullable<AgentSession['model']>;
  thinkingLevel: ThinkingLevel;
  tools: ChildToolName[];
  profileSystemPrompt: string;
  selectedSkills: SelectedSubagentSkill[];
  skillMode: 'all' | 'selected' | 'none';
}

export interface AgentTeamCoordinatorHost {
  delegationFence?(rootSessionId: string): import('../SessionPermissionStore').DelegationFence | undefined;
  rootToolAvailable?(session: AgentSession, name: string): boolean;
  createChildOrchestrationTools?(owner: { rootSessionId: string; teamId: string; ownerNodeId: string; cwd: string }, modelRuntime: ModelRuntime, resolveCaller: () => AgentSession | null): ToolDefinition[];
  createChildWatchTool?(owner: { rootSessionId: string; teamId: string; ownerNodeId: string; cwd: string }, resolveCaller: () => AgentSession | null, canUse: () => boolean): ToolDefinition | undefined;
  invalidateChildMonitorTarget?(owner: MonitorWatchOwner): void;
  hasActiveChildWatch?(nodeId: string): boolean;
  hasActiveChildWorkflow?(owner: { rootSessionId: string; teamId: string; ownerNodeId: string }): boolean;
  cancelChildWorkflows?(owner: { rootSessionId: string; teamId: string; ownerNodeId: string }): Promise<void>;
  /** Checked at actual SDK child turn/provider admission, including already queued work. */
  assertExecutionAdmission?: (rootSessionId: string) => void;
  resolveRoot(sessionId: string): { projectPath: string; session: AgentSession; permissionLevel: PermissionLevel; agentStrategy?: 'auto' | 'off' | 'read-only' } | null;
  getDisabledModels?: (sessionId?: string) => readonly string[];
  /** Shared checkout with a single writer unless the live global policy requests isolation. */
  getAgentWorkspacePolicy?: () => AgentWorkspacePolicy;
  /**
   * Routes child-generated messages through the root session's lifecycle gate.
   * A message arriving after `agent_end` must wait for `agent_settled`; queueing
   * it directly would make Pi continue from a terminal assistant message.
   */
  sendRootMessage?(
    rootSessionId: string,
    message: Parameters<AgentSession['sendCustomMessage']>[0],
    delivery: AgentTeamEnvelopeDelivery,
    triggerWhenIdle: false,
  ): Promise<void>;
  emit(rootSessionId: string, team: AgentTeam): void;
  persist(rootSessionId: string, event: AgentTeamLedgerEvent): void;
  prepareNodeDeletion?(rootSessionId: string, teamId: string, nodeIds: ReadonlySet<string>, all: boolean): ReadonlySet<string>;
  purgeNodeHistory?(rootSessionId: string, teamId: string, nodeIds: ReadonlySet<string>): void;
  settled?(rootSessionId: string): void;
}

export type AgentTeamLedgerEvent = {
  kind: 'fate-agent-team-event';
  version: 1;
  teamId: string;
  sequence: number;
  timestamp: number;
  type: string;
  payload: Record<string, unknown>;
};

export type CollaborationToolFactory = (callerNodeId: string, modelRuntime: ModelRuntime) => ToolDefinition[];
