import { getFateApi, getWebApiOptional } from '../../platform/api';
import type { InputOf } from '../../../shared/protocol/methods';
import { UnconfirmedCommand } from '../../../client/HttpCommandTransport';
import { TaskControlsPanel } from '../goalmaxxing/GoalMaxTaskStrip';
import type { FateApi } from '../../../client/FateApi';
import {
  Bot,
  Brain,
  Check,
  ChevronRight,
  CircleAlert,
  Clock3,
  GitBranch,
  LoaderCircle,
  MessagesSquare,
  OctagonX,
  Pause,
  Play,
  RotateCcw,
  Target,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AgentTeam, AgentTeamEnvelope, AgentTeamNode, AgentTeamTimelineEvent } from '../../../shared/contracts/multiAgent';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import { useShallow } from 'zustand/react/shallow';
import type {
  RuntimeMessage,
  RuntimeTool,
  SubagentRun,
  SubagentStatus,
  SubagentWorkflow,
  SubagentWorkflowNode,
} from '../../../shared/contracts/ipc';
import { subagentDisplayName, subagentHandle } from '../../../shared/subagentIdentity';
import { AssistantMarkdown, MessageImages } from '../chat/RichMessageContent';
import { HorizontalResizeHandle } from '../../components/HorizontalResizeHandle';
import { usePaneResize } from '../../components/usePaneResize';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useSkinComponents } from '../../skins/SkinProvider';
import { canMutateNetwork, currentNetworkScope, useRuntimeStore, type NetworkTeam } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';
import { useGoalMaxStore } from '../../stores/goalMaxStore';
import { GoalMaxAgentMarker, GoalMaxAssignmentScope, type GoalMaxAgentLink } from '../goalmaxxing/GoalMaxAgentMarker';
import { SubagentControls, type SubagentControlTarget } from './SubagentControls';
import { AgentTeamControls } from './AgentTeamControls';
import { AgentWorkspaceDetails } from './AgentWorkspaceControls';
import type { FlightDeckTarget } from './flightDeck';

const activeStatuses = new Set<SubagentStatus>(['queued', 'running']);
const TRANSCRIPT_BOTTOM_THRESHOLD_PX = 4;

function useBottomAnchoredTranscript(selectionKey: string, itemCount: number) {
  const listRef = useRef<VirtuosoHandle>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);
  const anchoredSelectionRef = useRef<string | null>(null);
  const pinnedToBottomRef = useRef(true);
  const updatePinnedState = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    pinnedToBottomRef.current = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= TRANSCRIPT_BOTTOM_THRESHOLD_PX;
  }, []);
  const bindScroller = useCallback((target: HTMLElement | Window | null) => {
    const nextScroller = target instanceof HTMLElement ? target : null;
    if (scrollerRef.current === nextScroller) return;
    scrollerRef.current?.removeEventListener('scroll', updatePinnedState);
    scrollerRef.current = nextScroller;
    nextScroller?.addEventListener('scroll', updatePinnedState, { passive: true });
    updatePinnedState();
  }, [updatePinnedState]);
  useEffect(() => () => scrollerRef.current?.removeEventListener('scroll', updatePinnedState), [updatePinnedState]);
  useLayoutEffect(() => {
    if (itemCount === 0) {
      anchoredSelectionRef.current = null;
      return;
    }
    if (anchoredSelectionRef.current === selectionKey) return;
    anchoredSelectionRef.current = selectionKey;
    pinnedToBottomRef.current = true;
    listRef.current?.scrollToIndex({ index: itemCount - 1, align: 'end', behavior: 'auto' });
  }, [itemCount, selectionKey]);
  const followOutput = useCallback(() => pinnedToBottomRef.current ? 'auto' as const : false, []);
  return { listRef, bindScroller, followOutput };
}

type AgentDisplayStatus = SubagentStatus | 'standby';

function statusLabel(status: AgentDisplayStatus): string {
  switch (status) {
    case 'standby': return 'Standby';
    case 'blocked': return 'Blocked';
    case 'queued': return 'Queued';
    case 'running': return 'Running';
    case 'completed': return 'Completed';
    case 'error': return 'Failed';
    case 'cancelled': return 'Cancelled';
    case 'timed-out': return 'Timed out';
    case 'budget-exceeded': return 'Budget stopped';
    case 'skipped': return 'Skipped';
    case 'interrupted': return 'Interrupted';
  }
}

function thinkingLabel(level: string): string {
  return level === 'xhigh' ? 'Extra high' : level.charAt(0).toUpperCase() + level.slice(1);
}

function StatusIcon({ status, size = 13 }: { status: AgentDisplayStatus; size?: number }) {
  const { Symbol } = useSkinComponents();
  if (status === 'standby') return <Symbol text="[=]"><Pause size={size} aria-hidden="true" /></Symbol>;
  if (status === 'blocked' || status === 'queued') return <Symbol text="[ ]"><Clock3 size={size} aria-hidden="true" /></Symbol>;
  if (status === 'running') return <Symbol text="[>]"><LoaderCircle size={size} className="tool-spinner" aria-hidden="true" /></Symbol>;
  if (status === 'completed') return <Symbol text="[x]"><Check size={size} aria-hidden="true" /></Symbol>;
  if (status === 'error') return <Symbol text="[!]"><CircleAlert size={size} aria-hidden="true" /></Symbol>;
  return <Symbol text="[-]"><OctagonX size={size} aria-hidden="true" /></Symbol>;
}

type Activity =
  | { id: string; kind: 'message'; position: number; message: RuntimeMessage }
  | { id: string; kind: 'tool'; position: number; tool: RuntimeTool };

function activitiesFor(run: SubagentRun): Activity[] {
  return [
    ...run.messages.map((message, index): Activity => ({
      id: `message:${message.id}`,
      kind: 'message',
      position: message.timelinePosition ?? index,
      message,
    })),
    ...run.tools.map((tool, index): Activity => ({
      id: `tool:${tool.id}`,
      kind: 'tool',
      position: tool.timelinePosition ?? run.messages.length + index,
      tool,
    })),
  ].sort((left, right) => left.position - right.position);
}

function ChildTool({ tool }: { tool: RuntimeTool }) {
  const Icon = tool.status === 'running' ? LoaderCircle : tool.status === 'error' ? CircleAlert : Check;
  return (
    <details className={`subagent-tool subagent-tool--${tool.status}`}>
      <summary>
        <Icon size={12} className={tool.status === 'running' ? 'tool-spinner' : undefined} aria-hidden="true" />
        <strong>{tool.name}</strong>
        <span>{tool.status === 'running' ? 'Running' : tool.status === 'error' ? 'Failed' : 'Done'}</span>
      </summary>
      <div>
        <label>Input</label>
        <pre>{tool.input || '—'}</pre>
        <label>{tool.status === 'error' ? 'Error' : 'Output'}{tool.outputTruncated ? ' · bounded' : ''}</label>
        <pre>{tool.output || (tool.status === 'running' ? 'Waiting for output…' : tool.images?.length ? 'Image output' : 'No output')}</pre>
        {tool.images?.length ? <div className="subagent-tool-images"><MessageImages images={tool.images} /></div> : null}
      </div>
    </details>
  );
}

function ChildMessage({ message, stateKey, isStreaming }: { message: RuntimeMessage; stateKey: string; isStreaming: boolean }) {
  if (message.role === 'assistant' && !message.text && !message.reasoning && !message.images?.length) return null;
  const label = message.role === 'user' ? 'Parent task' : message.role === 'assistant' ? 'Child agent' : 'System';
  return (
    <article className={`subagent-message subagent-message--${message.role}${message.error ? ' subagent-message--error' : ''}`}>
      <span className="subagent-activity-label">{label}</span>
      {message.reasoning ? (
        <details className="subagent-reasoning">
          <summary><Brain size={12} aria-hidden="true" /><span className="icon-label">Reasoning</span></summary>
          <pre>{message.reasoning}</pre>
        </details>
      ) : null}
      {message.role === 'assistant' || message.role === 'system' || message.images?.length
        ? <AssistantMarkdown text={message.text} images={message.images} interpretOpenUI={message.role === 'assistant'} stateKey={stateKey} isStreaming={isStreaming} />
        : <p>{message.text}</p>}
    </article>
  );
}

function ActivityRow({ activity, stateKey, isStreaming }: { activity: Activity; stateKey: string; isStreaming: boolean }) {
  return (
    <div className="subagent-activity-row">
      {activity.kind === 'message' ? <ChildMessage message={activity.message} stateKey={stateKey} isStreaming={isStreaming} /> : <ChildTool tool={activity.tool} />}
    </div>
  );
}

type AgentTeamChatActivity =
  | { id: string; kind: 'envelope'; timestamp: number; order: number; envelope: AgentTeamEnvelope }
  | { id: string; kind: 'tool'; timestamp: number; order: number; started?: AgentTeamTimelineEvent; completed?: AgentTeamTimelineEvent };

type AgentTeamSelection = { team: AgentTeam; node: AgentTeamNode };

function agentTeamActivities(team: AgentTeam, node: AgentTeamNode): AgentTeamChatActivity[] {
  const activities: AgentTeamChatActivity[] = team.envelopes
    .filter((envelope) => envelope.authorNodeId === node.id || envelope.recipientNodeId === node.id)
    .map((envelope) => ({
      id: `envelope:${envelope.id}`,
      kind: 'envelope' as const,
      timestamp: envelope.createdAt,
      order: envelope.sequence,
      envelope,
    }));
  const tools = new Map<string, Extract<AgentTeamChatActivity, { kind: 'tool' }>>();
  for (const event of team.timeline) {
    if (event.nodeId !== node.id || (event.type !== 'tool.started' && event.type !== 'tool.completed')) continue;
    const toolCallId = event.toolCallId ?? event.id;
    const current = tools.get(toolCallId) ?? {
      id: `tool:${toolCallId}`,
      kind: 'tool' as const,
      timestamp: event.timestamp,
      order: event.sequence,
    };
    current.timestamp = Math.min(current.timestamp, event.timestamp);
    current.order = Math.min(current.order, event.sequence);
    if (event.type === 'tool.started') current.started = event;
    else current.completed = event;
    tools.set(toolCallId, current);
  }
  activities.push(...tools.values());
  return activities.sort((left, right) => left.timestamp - right.timestamp || left.order - right.order);
}

function AgentTeamEnvelopeRow({ team, node, envelope }: { team: AgentTeam; node: AgentTeamNode; envelope: AgentTeamEnvelope }) {
  const authoredByNode = envelope.authorNodeId === node.id;
  const peerId = authoredByNode ? envelope.recipientNodeId : envelope.authorNodeId;
  const peer = team.nodes.find((candidate) => candidate.id === peerId);
  const peerLabel = peer ? `@${peer.handle}` : 'team';
  const role = envelope.kind === 'CONTROL' ? 'system' : authoredByNode ? 'assistant' : 'user';
  const label = envelope.kind === 'NEW_TASK'
    ? authoredByNode ? `Delegated task to ${peerLabel}` : 'Parent task'
    : envelope.kind === 'FINAL_ANSWER'
      ? authoredByNode ? 'Child agent' : `Result from ${peerLabel}`
      : envelope.kind === 'MESSAGE'
        ? authoredByNode ? `Message to ${peerLabel}` : `Message from ${peerLabel}`
        : 'System';
  return (
    <article className={`subagent-message subagent-message--${role}`}>
      <span className="subagent-activity-label">{label}</span>
      {role === 'assistant' ? <AssistantMarkdown text={envelope.content} interpretOpenUI={envelope.kind === 'FINAL_ANSWER' || envelope.kind === 'MESSAGE'} stateKey={JSON.stringify(['team', team.id, node.id, envelope.id])} /> : <p>{envelope.content}</p>}
    </article>
  );
}

function AgentTeamToolRow({ activity }: { activity: Extract<AgentTeamChatActivity, { kind: 'tool' }> }) {
  const event = activity.completed ?? activity.started;
  if (!event) return null;
  const failed = activity.completed?.summary.toLocaleLowerCase().includes(' failed ') ?? false;
  const status = activity.completed ? failed ? 'error' : 'succeeded' : 'running';
  const Icon = status === 'running' ? LoaderCircle : status === 'error' ? CircleAlert : Check;
  const paths = event.provenance?.affectedPaths.map((path) => `${path.operation} ${path.path}`) ?? [];
  return (
    <details className={`subagent-tool subagent-tool--${status}`}>
      <summary>
        <Icon size={12} className={status === 'running' ? 'tool-spinner' : undefined} aria-hidden="true" />
        <strong>{event.toolName ?? 'tool'}</strong>
        <span>{status === 'running' ? 'Running' : status === 'error' ? 'Failed' : 'Done'}</span>
      </summary>
      <div>
        <label>Retained activity</label>
        <pre>{activity.completed?.summary ?? activity.started?.summary}</pre>
        {paths.length ? <><label>Affected paths</label><pre>{paths.join('\n')}</pre></> : null}
      </div>
    </details>
  );
}

function AgentTeamActivityRow({ team, node, activity }: { team: AgentTeam; node: AgentTeamNode; activity: AgentTeamChatActivity }) {
  return (
    <div className="subagent-activity-row">
      {activity.kind === 'envelope'
        ? <AgentTeamEnvelopeRow team={team} node={node} envelope={activity.envelope} />
        : <AgentTeamToolRow activity={activity} />}
    </div>
  );
}

function AgentTeamChatPreview({ team, node, goalLink, height }: AgentTeamSelection & { goalLink?: GoalMaxAgentLink | undefined; height: number }) {
  const close = useUiStore((state) => state.closeSubagent);
  const activities = useMemo(() => agentTeamActivities(team, node), [node, team]);
  const transcriptScroll = useBottomAnchoredTranscript(`${team.id}:${node.id}`, activities.length);
  const status = teamNodeStatus(node);
  const active = status === 'queued' || status === 'running';
  const task = node.currentTaskId ? team.tasks.find((candidate) => candidate.id === node.currentTaskId) : undefined;
  const error = node.lastError ?? task?.error ?? task?.resultTransportError;
  return (
    <section className="subagent-chat-preview" aria-label={`${node.displayName} chat preview`} style={{ flexBasis: height }}>
      <header className="subagent-chat-preview-header">
        <span className="subagent-chat-preview-status"><StatusIcon status={status} /></span>
        <span className="subagent-chat-preview-copy">
          <strong>{node.displayName}</strong>
          <small>@{node.handle} · {statusLabel(status)}</small>
        </span>
        <span className="subagent-chat-readonly">Read only</span>
        <button type="button" onClick={close} aria-label="Close sub-agent chat preview"><X size={14} /></button>
      </header>
      {goalLink ? <GoalMaxAssignmentScope link={goalLink} /> : null}
      {error ? <div className="subagent-error" role="alert"><CircleAlert size={13} /><span>{error}</span></div> : null}
      {activities.length === 0 ? (
        <div className="subagent-transcript-empty" role="status">
          {active ? <LoaderCircle size={20} className="tool-spinner" /> : <MessagesSquare size={20} />}
          <span>{active ? 'Waiting for retained team activity…' : 'No retained conversation for this agent.'}</span>
        </div>
      ) : (
        <Virtuoso
          ref={transcriptScroll.listRef}
          key={`team:${team.id}:${node.id}`}
          className="subagent-transcript"
          aria-label="Read-only child transcript"
          data={activities}
          alignToBottom
          initialItemCount={Math.min(activities.length, 12)}
          computeItemKey={(_index, activity) => activity.id}
          itemContent={(_index, activity) => <AgentTeamActivityRow team={team} node={node} activity={activity} />}
          scrollerRef={transcriptScroll.bindScroller}
          followOutput={active ? transcriptScroll.followOutput : false}
        />
      )}
    </section>
  );
}

function SubagentChatPreview({ runId, teamSelection, goalLink, height }: { runId: string | null; teamSelection: AgentTeamSelection | null; goalLink?: GoalMaxAgentLink | undefined; height: number }) {
  const run = useRuntimeStore((state) => runId ? state.subagentsById[runId] : undefined);
  const close = useUiStore((state) => state.closeSubagent);
  const jump = useUiStore((state) => state.flightDeckJump);
  const clearFlightDeckJump = useUiStore((state) => state.clearFlightDeckJump);
  const projectPath = useRuntimeStore((state) => state.runtime.project?.path);
  const sessionId = useRuntimeStore((state) => state.runtime.sessionId);
  const focused = Boolean(run && jump && jump.projectPath === projectPath && jump.sessionId === sessionId && jump.target.kind === 'agent' && jump.target.runId === run.id);
  const previewRef = useRef<HTMLElement>(null);
  const activities = useMemo(() => run ? activitiesFor(run) : [], [run]);
  const transcriptScroll = useBottomAnchoredTranscript(run?.id ?? 'empty', activities.length);
  useEffect(() => {
    const preview = previewRef.current;
    if (!focused || !jump || !preview) return;
    preview.focus({ preventScroll: true });
    if (document.activeElement === preview) clearFlightDeckJump(jump.nonce);
  }, [clearFlightDeckJump, focused, jump]);

  if (!run && teamSelection) return <AgentTeamChatPreview {...teamSelection} goalLink={goalLink} height={height} />;
  if (!run) {
    return (
      <section className="subagent-chat-preview subagent-chat-preview--empty" aria-label="Sub-agent chat preview" style={{ flexBasis: height }}>
        <MessagesSquare size={20} aria-hidden="true" />
        <strong>Select a child agent</strong>
        <span>Its read-only conversation will appear here.</span>
      </section>
    );
  }

  const isActive = activeStatuses.has(run.status);
  const handle = subagentHandle(run);
  const displayName = subagentDisplayName(run);
  return (
    <section ref={previewRef} className="subagent-chat-preview" aria-label={`${displayName} chat preview`} tabIndex={-1} data-flight-focus={focused || undefined} style={{ flexBasis: height }}>
      <header className="subagent-chat-preview-header">
        <span className="subagent-chat-preview-status"><StatusIcon status={run.status} /></span>
        <span className="subagent-chat-preview-copy">
          <strong>{displayName}</strong>
          <small>@{handle} · {statusLabel(run.status)}</small>
        </span>
        <span className="subagent-chat-readonly">Read only</span>
        <button type="button" onClick={close} aria-label="Close sub-agent chat preview"><X size={14} /></button>
      </header>
      {goalLink ? <GoalMaxAssignmentScope link={goalLink} /> : null}
      {run.transcriptTruncated || run.omittedActivity > 0 ? (
        <div className="subagent-boundary">Older child activity was bounded{run.omittedActivity ? ` · ${run.omittedActivity} items omitted` : ''}.</div>
      ) : null}
      {run.result && (run.transcriptTruncated || !run.messages.some((message) => message.role === 'assistant' && message.text)) ? (
        <details className="subagent-final-result">
          <summary>Full final result</summary>
          <pre>{run.result}</pre>
        </details>
      ) : null}
      {run.error ? <div className="subagent-error" role="alert"><CircleAlert size={13} /><span>{run.error}</span></div> : null}
      {activities.length === 0 ? (
        <div className="subagent-transcript-empty" role="status">
          {isActive ? <LoaderCircle size={20} className="tool-spinner" /> : <MessagesSquare size={20} />}
          <span>{run.status === 'queued' ? 'Preparing child conversation…' : isActive ? 'Waiting for child activity…' : 'No transcript was preserved.'}</span>
        </div>
      ) : (
        <Virtuoso
          ref={transcriptScroll.listRef}
          key={`subagent:${run.id}`}
          className="subagent-transcript"
          aria-label="Read-only child transcript"
          data={activities}
          alignToBottom
          initialItemCount={Math.min(activities.length, 12)}
          computeItemKey={(_index, activity) => activity.id}
          itemContent={(index, activity) => <ActivityRow activity={activity} stateKey={JSON.stringify(['child', projectPath, sessionId, run.id, activity.id])} isStreaming={isActive && index === activities.length - 1} />}
          scrollerRef={transcriptScroll.bindScroller}
          followOutput={isActive ? transcriptScroll.followOutput : false}
        />
      )}
    </section>
  );
}

type AgentSessionRowView = SubagentControlTarget & Pick<SubagentRun, 'model' | 'thinkingLevel'>;

function AgentRowLabel({ handle, status, goalLink }: { handle: string; status: AgentDisplayStatus; goalLink?: GoalMaxAgentLink | undefined }) {
  return (
    <>
      <span className="subagent-status-mark" aria-hidden="true"><StatusIcon status={status} /></span>
      <code>@{handle}</code>
      {goalLink ? <GoalMaxAgentMarker link={goalLink} /> : null}
    </>
  );
}

function AgentModelLine({ model, thinkingLevel }: Pick<SubagentRun, 'model' | 'thinkingLevel'>) {
  const effort = thinkingLabel(thinkingLevel);
  return <small className="subagent-session-meta" title={`${model.name} · ${effort}`}>
    <span>{model.name}</span><span className="subagent-session-effort"> · {effort}</span>
  </small>;
}

function AgentSessionRowById({ runId, goalLink }: { runId: string; goalLink?: GoalMaxAgentLink | undefined }) {
  const selected = useUiStore((state) => state.selectedAgent?.kind === 'subagent' && state.selectedAgent.runId === runId);
  const run = useRuntimeStore(useShallow((state): AgentSessionRowView | null => {
    const current = state.subagentsById[runId];
    if (!current) return null;
    const { id, role, task, handle, displayName, status, mailbox, model, thinkingLevel } = current;
    return { id, role, task, handle, displayName, status, mailbox, model, thinkingLevel };
  }));
  return run ? <AgentSessionRow run={run} goalLink={goalLink} selected={selected} /> : null;
}

function AgentSessionRow({ run, goalLink, selected }: { run: AgentSessionRowView; goalLink?: GoalMaxAgentLink | undefined; selected: boolean }) {
  const displayName = subagentDisplayName(run);
  const handle = subagentHandle(run);
  return (
    <article className={`subagent-session-row subagent-session-row--${run.status}`} data-selected={selected || undefined}>
      <button
        className="subagent-session-open"
        type="button"
        aria-current={selected || undefined}
        onClick={() => useUiStore.getState().openSubagent(run.id)}
        aria-label={`Open ${displayName} (@${handle}) child session: ${statusLabel(run.status)}`}
        title={`@${handle} · ${statusLabel(run.status)}`}
      >
        <AgentRowLabel handle={handle} status={run.status} goalLink={goalLink} />
      </button>
      <div className="subagent-session-detail">
        <AgentModelLine model={run.model} thinkingLevel={run.thinkingLevel} />
        <SubagentControls run={run} compact />
      </div>
    </article>
  );
}

function workflowNodeStatus(node: SubagentWorkflowNode): SubagentStatus {
  switch (node.status) {
    case 'pending': return 'queued';
    case 'running': return 'running';
    case 'completed': return 'completed';
    case 'error': return 'error';
    case 'skipped': return 'skipped';
    case 'cancelled': return 'cancelled';
    case 'interrupted': return 'interrupted';
  }
}

function WorkflowNodeRow({ node, goalLink }: { node: SubagentWorkflowNode; goalLink?: GoalMaxAgentLink | undefined }) {
  const status = workflowNodeStatus(node);
  const handle = node.handle ?? node.id;
  const label = `@${handle} · ${statusLabel(status)}`;
  return (
    <article className={`subagent-session-row subagent-session-row--placeholder subagent-session-row--${status}`} aria-label={label} title={label}>
      <div className="subagent-session-open"><AgentRowLabel handle={handle} status={status} goalLink={goalLink} /></div>
    </article>
  );
}

function DelegationBranch({
  runs,
  workflow,
  parentError,
  ordinal,
  goalLinks,
  workflowRows = [],
}: {
  runs: SubagentRun[];
  workflow?: SubagentWorkflow;
  parentError: boolean;
  ordinal: number;
  goalLinks: ReadonlyMap<string, GoalMaxAgentLink>;
  workflowRows?: WorkflowAgentRow[];
}) {
  const children = [
    ...workflowRows.map(({ node, run }) => run
      ? <div className="agent-tree-node" key={run.id}><AgentSessionRowById runId={run.id} goalLink={goalLinks.get(run.id)} /></div>
      : <div className="agent-tree-node" key={`node:${node.id}`}><WorkflowNodeRow node={node} goalLink={node.runId ? goalLinks.get(node.runId) : undefined} /></div>),
    ...runs.map((run) => <div className="agent-tree-node" key={run.id}><AgentSessionRowById runId={run.id} goalLink={goalLinks.get(run.id)} /></div>),
  ];
  const active = runs.filter((run) => activeStatuses.has(run.status)).length;
  const completed = workflow?.nodes.filter((node) => node.status === 'completed').length
    ?? runs.filter((run) => run.status === 'completed').length;
  const label = workflow
    ? 'Workflow'
    : runs.some((run) => run.executionMode === 'managed') ? 'Managed delegation' : 'Blocking delegation';
  const branchStatus = workflow?.status ?? (active ? 'running' : parentError || runs.some((run) => run.status === 'error') ? 'error' : 'settled');
  const summary = workflow
    ? `${completed}/${workflow.nodes.length} nodes · up to ${workflow.maxConcurrency} parallel`
    : `${runs.length} ${runs.length === 1 ? 'agent' : 'agents'}${active ? ` · ${active} active` : ''}`;
  const Icon = workflow ? GitBranch : Wrench;
  const latestWorkflowLiveness = workflow?.livenessReports?.[workflow.livenessReports.length - 1];

  return (
    <section className="agent-tree-branch" data-status={branchStatus} aria-label={workflow ? `Workflow ${workflow.id}` : `Delegation ${ordinal}`}>
      <div className="agent-tree-branch-head">
        <header className="agent-tree-branch-heading agent-tree-branch-heading--delegation">
          <span className="agent-tree-branch-mark"><Icon size={12} aria-hidden="true" /></span>
          <span className="agent-tree-branch-copy"><strong>{label}</strong><small>{summary}</small></span>
          <span className="agent-tree-branch-state">{branchStatus}</span>
        </header>
        {latestWorkflowLiveness ? (
          <details className="subagent-boundary" open={workflow?.status === 'running'}>
            <summary>Workflow liveness checkpoint · {latestWorkflowLiveness.trigger}</summary>
            <p>{latestWorkflowLiveness.reason}</p>
            <pre>{latestWorkflowLiveness.checkpointSummary}</pre>
            <small>Workflow continued automatically · Parent options: {latestWorkflowLiveness.recommendedOptions.join(', ')}</small>
          </details>
        ) : null}
      </div>
      {children.length ? <div className="agent-tree-children">{children}</div> : null}
      {parentError ? <span className="subagent-parent-error">Parent delegation reported an error</span> : null}
    </section>
  );
}

function teamJumpNodeId(team: AgentTeam, target: FlightDeckTarget): string | null {
  if (target.kind === 'team-node' && target.teamId === team.id) return target.nodeId;
  if (target.kind !== 'task' || target.teamId !== team.id) return null;
  return target.nodeId ?? team.tasks.find((task) => task.id === target.taskId)?.assigneeNodeId ?? null;
}

function teamNodeStatus(node: AgentTeamNode): AgentDisplayStatus {
  if (node.status === 'standby') return 'standby';
  if (node.status === 'creating') return 'queued';
  if (node.status === 'active') return 'running';
  if (node.status === 'ready') return 'completed';
  if (node.status === 'failed') return 'error';
  if (node.status === 'interrupted') return 'interrupted';
  return 'cancelled';
}

type VisibleTeamNode = { node: AgentTeamNode; children: VisibleTeamNode[] };
type WorkflowAgentRow = { node: SubagentWorkflowNode; run?: SubagentRun };

function visibleTeamTree(team: AgentTeam) {
  const nodesById = new Map(team.nodes.map((node) => [node.id, node]));
  const visibleIds = new Set<string>();
  const childrenFor = (parent: AgentTeamNode): VisibleTeamNode[] => parent.childIds.flatMap((id) => {
    const child = nodesById.get(id);
    return child && child.status !== 'released' ? [child] : [];
  }).sort((left, right) => left.path.localeCompare(right.path)).flatMap((node) => {
    if (visibleIds.has(node.id) || node.id === team.rootNodeId) return [];
    visibleIds.add(node.id);
    return [{ node, children: childrenFor(node) }];
  });
  const root = nodesById.get(team.rootNodeId);
  const children = root ? childrenFor(root) : [];
  return { team, root, children, visibleIds };
}

function AgentTeamNodeRow({ team, entry: { node, children }, goalLinks }: { team: AgentTeam; entry: VisibleTeamNode; goalLinks: ReadonlyMap<string, GoalMaxAgentLink> }) {
  const jump = useUiStore((state) => state.flightDeckJump);
  const selected = useUiStore((state) => state.selectedAgent?.kind === 'team-node' && state.selectedAgent.teamId === team.id && state.selectedAgent.nodeId === node.id);
  const openNode = useUiStore((state) => state.openAgentTeamNode);
  const projectPath = useRuntimeStore((state) => state.runtime.project?.path);
  const sessionId = useRuntimeStore((state) => state.runtime.sessionId);
  const focused = Boolean(jump && jump.projectPath === projectPath && jump.sessionId === sessionId && teamJumpNodeId(team, jump.target) === node.id);
  const rowRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const row = rowRef.current;
    if (!focused || !jump || !row) return;
    openNode(team.id, node.id);
    if (typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' });
    row.focus({ preventScroll: true });
    if (document.activeElement === row) useUiStore.getState().clearFlightDeckJump(jump.nonce);
  }, [focused, jump, node.id, openNode, team.id]);
  const status = teamNodeStatus(node);
  return (
    <div className="agent-tree-node" data-depth={node.depth} role="treeitem" aria-expanded={children.length ? true : undefined}>
      <article ref={rowRef} className={`subagent-session-row subagent-session-row--${status}`} data-flight-focus={focused || undefined} data-selected={selected || undefined} tabIndex={-1}>
        <button
          className="subagent-session-open"
          type="button"
          aria-current={selected || undefined}
          aria-label={`${node.displayName} Agent Team node ${node.status} (@${node.handle})`}
          aria-description={node.unreadMessages ? `${node.unreadMessages} unread` : undefined}
          title={`@${node.handle} · ${node.status}`}
          onClick={() => openNode(team.id, node.id)}
        >
          <AgentRowLabel handle={node.handle} status={status} goalLink={goalLinks.get(node.id)} />
        </button>
        <AgentWorkspaceDetails team={team} node={node} iconOnly />
        <div className="subagent-session-detail">
          <AgentModelLine model={node.model} thinkingLevel={node.thinkingLevel} />
          <AgentTeamControls teamId={team.id} node={node} />
        </div>
      </article>
      {children.length ? <div className="agent-tree-children" role="group">{children.map((child) => <AgentTeamNodeRow key={child.node.id} team={team} entry={child} goalLinks={goalLinks} />)}</div> : null}
    </div>
  );
}

type TeamConfirmation = {
  action: 'closeTeam' | 'resetTeam' | 'deleteTeam';
  title: string;
  message: string;
  confirmLabel: string;
  force?: boolean;
  network?: { scopeKey: string; teamId: string };
};

function AgentTeamLifecycleControls({ team }: { team: AgentTeam | NetworkTeam }) {
  const web = getWebApiOptional();
  const networkBusy = useRuntimeStore((state) => state.networkBusy);
  const teamName = 'name' in team ? team.name : team.id;
  const [pending, setPending] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const [confirmation, setConfirmation] = useState<TeamConfirmation | null>(null);
  const [controlError, setControlError] = useState<string | null>(null);
  const ask = (next: TeamConfirmation) => {
    const captured = web ? currentNetworkScope() : null;
    if (web && !captured) return;
    setControlError(null);
    setConfirmation({ ...next, ...(captured ? { network: { scopeKey: captured.key, teamId: team.id } } : {}) });
  };
  const run = async (input: Extract<InputOf<'team.control'>, { action: 'selectTeam' | 'pauseTeam' | 'resumeTeam' | 'closeTeam' | 'resetTeam' | 'deleteTeam' }>) => {
    if (pendingRef.current) return false;
    if (web) {
      const captured = currentNetworkScope();
      if (!captured || getWebApiOptional() !== web) return false;
      const { operationId, ...named } = input; void operationId;
      const ok = await useRuntimeStore.getState().runNetworkMutation(web, 'agent.control', async (scope) => {
        const receipt = await web.controlTeam(scope, named);
        if (named.action === 'deleteTeam' && (receipt.durability !== 'journaled' || receipt.operation !== 'team.control'
          || receipt.outcome !== 'applied' || receipt.sessionId !== captured.sessionId)) throw new UnconfirmedCommand(receipt.requestId);
        return receipt;
      });
      if (!ok && named.action === 'deleteTeam') setControlError('Deletion was not confirmed. No deleted state is inferred. Review the original command if its outcome is unknown; do not retry.');
      return ok;
    }
    pendingRef.current = true;
    setControlError(null);
    const origin = useRuntimeStore.getState().runtime;
    setPending(input.action);
    try {
      const state = await getFateApi().controlAgentTeam(input);
      const current = useRuntimeStore.getState().runtime;
      if (current.sessionId === origin.sessionId && current.project?.path === origin.project?.path) useRuntimeStore.getState().setRuntime(state);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : `Team ${team.id} could not be changed.`;
      setControlError(message);
      useUiStore.getState().showToast({ kind: 'error', title: `${teamName} control failed`, message });
      return false;
    } finally { pendingRef.current = false; setPending(null); }
  };
  const active = team.activeTurns > 0;
  // A bounded network summary is neither deletion readiness nor a refusal.
  // The explicit request reaches the existing host executor's canonical work gates.
  const deletionBlocked = !web && (active
    || team.nodes.some((node) => node.parentNodeId !== null && (node.status === 'creating' || node.status === 'active'))
    || !('tasks' in team) || team.tasks.some((task) => task.status === 'queued' || task.status === 'running' || task.status === 'waiting-for-children'));
  const unavailable = Boolean(pending) || networkBusy || Boolean(web && !canMutateNetwork(web, 'agent.control'));
  return (
    <div className="agent-team-lifecycle-actions" aria-label={`${teamName} lifecycle controls`}>
      {!team.selected && team.status !== 'released' ? <button type="button" disabled={unavailable} title="Select this team for root agent tools" aria-label={`Select team ${teamName}`} onClick={() => void run({ action: 'selectTeam', teamId: team.id, operationId: crypto.randomUUID() })}><Check size={12} /></button> : null}
      {team.status === 'active' || team.status === 'restored-interrupted' ? <button type="button" disabled={unavailable} title="Pause new work" aria-label={`Pause team ${teamName}`} onClick={() => void run({ action: 'pauseTeam', teamId: team.id, operationId: crypto.randomUUID() })}><Pause size={12} /></button> : null}
      {team.status === 'paused' ? <button type="button" disabled={unavailable} title="Resume new work" aria-label={`Resume team ${teamName}`} onClick={() => void run({ action: 'resumeTeam', teamId: team.id, operationId: crypto.randomUUID() })}><Play size={12} /></button> : null}
      {team.status !== 'closed' && team.status !== 'released' ? <button type="button" disabled={unavailable} title="Close team and preserve history" aria-label={`Close team ${teamName}`} onClick={() => {
        const force = active;
        if (force) {
          ask({ action: 'closeTeam', force, title: `Close ${teamName}?`, message: `${team.activeTurns} active turn(s) will be cancelled. Team history stays available.`, confirmLabel: 'Close team' });
          return;
        }
        void run({ action: 'closeTeam', teamId: team.id, force, operationId: crypto.randomUUID() });
      }}><X size={12} /></button> : null}
      {team.status !== 'released' ? <button type="button" disabled={unavailable} title="Reset team history and runtime" aria-label={`Reset team ${teamName}`} onClick={() => ask({ action: 'resetTeam', force: active, title: `Reset ${teamName}?`, message: 'Team tasks and messages will be cleared.', confirmLabel: 'Reset team' })}><RotateCcw size={12} /></button> : null}
      <button type="button" className="subagent-control-danger" disabled={unavailable || deletionBlocked} title={deletionBlocked ? 'Queued task state must be confirmed before deleting team history' : web ? 'Request host-checked history deletion' : 'Delete team history'} aria-label={`Delete team history for ${teamName}`} onClick={() => {
        const captured = web ? currentNetworkScope() : null;
        ask({ action: 'deleteTeam', title: `Delete ${teamName} history?`, message: `${captured ? `Host: ${web?.hostName ?? web?.origin}. Workspace: ${captured.scope.label}. Session: ${captured.sessionId}. Team: ${team.id}. The host checks active and queued work, waiting tasks and leases before deletion. Missing summary detail is not an empty queue. ` : ''}Saved tasks and conversations will be permanently removed. Idle agents will be released. Repository and worktree files and Git branches are kept.${captured ? ' An unknown outcome must be reviewed by its original ID, never retried.' : ''}`, confirmLabel: 'Delete history' });
      }}><Trash2 size={12} /></button>
      {web && !('tasks' in team) && <small>Task-queue detail is omitted. Only an explicit request and a confirmed host receipt can establish deletion; the host can refuse active or queued work.</small>}
      {web && controlError && !confirmation && <p role="status">{controlError}</p>}
      {pending ? <LoaderCircle className="tool-spinner" size={12} aria-label={`${pending} pending`} /> : null}
      {confirmation ? <ConfirmDialog
        title={confirmation.title}
        message={confirmation.message}
        confirmLabel={confirmation.confirmLabel}
        busy={unavailable}
        error={controlError}
        onCancel={() => setConfirmation(null)}
        onConfirm={() => {
          const current = confirmation;
          if (current.network && (!web || getWebApiOptional() !== web || currentNetworkScope()?.key !== current.network.scopeKey
            || team.id !== current.network.teamId) || web && !current.network) {
            setConfirmation(null); setControlError('Selection changed. No deletion or other Team action was sent. Review the current source before a new confirmation.'); return;
          }
          void run({ action: current.action, teamId: current.network?.teamId ?? team.id, ...(current.force === undefined ? {} : { force: current.force }), operationId: crypto.randomUUID() })
            .then((success) => { if (success || web && current.action === 'deleteTeam') setConfirmation(null); });
        }}
      /> : null}
    </div>
  );
}

function AgentTeamBranch({ projection: { team, root, children, visibleIds }, goalLinks }: { projection: ReturnType<typeof visibleTeamTree>; goalLinks: ReadonlyMap<string, GoalMaxAgentLink> }) {
  const jump = useUiStore((state) => state.flightDeckJump);
  const projectPath = useRuntimeStore((state) => state.runtime.project?.path);
  const sessionId = useRuntimeStore((state) => state.runtime.sessionId);
  const targetNodeId = jump && jump.projectPath === projectPath && jump.sessionId === sessionId ? teamJumpNodeId(team, jump.target) : null;
  const focused = Boolean(root && targetNodeId === root.id);
  const branchRef = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(true);
  useEffect(() => {
    if (targetNodeId) setExpanded(true);
  }, [targetNodeId]);
  useEffect(() => {
    const branch = branchRef.current;
    if (!focused || !jump || !branch) return;
    if (typeof branch.scrollIntoView === 'function') branch.scrollIntoView({ block: 'nearest' });
    branch.focus({ preventScroll: true });
    if (document.activeElement === branch) useUiStore.getState().clearFlightDeckJump(jump.nonce);
  }, [focused, jump]);
  const childrenId = `agent-team-children-${team.id}`;
  const activeWriters = team.nodes.filter((node) => visibleIds.has(node.id) && node.status === 'active' && node.writer).length;
  return (
    <section ref={branchRef} className="agent-tree-branch" data-status={team.status} data-expanded={expanded} aria-label={`${team.name} Agent Team ${team.id}`} tabIndex={-1} data-flight-focus={focused || undefined}>
      <div className="agent-tree-branch-heading">
        <button className="agent-tree-branch-toggle" type="button" disabled={!children.length} aria-expanded={children.length ? expanded : undefined} aria-controls={expanded && children.length ? childrenId : undefined} onClick={() => setExpanded((current) => !current)}>
          <span className="agent-tree-branch-mark"><GitBranch size={12} aria-hidden="true" /></span>
          <span className="agent-tree-branch-copy"><strong>{team.name}{team.selected ? ' · Current' : ''}</strong><small>{visibleIds.size} {visibleIds.size === 1 ? 'agent' : 'agents'} · {team.activeTurns} active{activeWriters > 1 ? ` · ${activeWriters} workspace writers` : team.writerNodeId ? ' · writer leased' : ''}</small></span>
          {children.length ? <ChevronRight className="agent-tree-branch-chevron" size={13} aria-hidden="true" /> : null}
        </button>
        <span className="agent-tree-branch-state">{team.status}</span>
        <AgentTeamLifecycleControls team={team} />
      </div>
      {expanded && children.length ? <div id={childrenId} className="agent-tree-children" role="tree" aria-label={`${team.name} agents`}>{children.map((entry) => <AgentTeamNodeRow key={entry.node.id} team={team} entry={entry} goalLinks={goalLinks} />)}</div> : null}
    </section>
  );
}

export function SubagentSessionsPanel() {
  const source = useRuntimeStore((state) => state.source);
  return source === 'network' ? <NetworkAgentProjection /> : <DesktopSubagentSessionsPanel />;
}
function NetworkAgentProjection() {
  const web = getWebApiOptional();
  const snapshot = useRuntimeStore((state) => state.snapshot);
  const phase = useRuntimeStore((state) => state.phase);
  const views = useRuntimeStore((state) => state.networkViews);
  const navigation = useRuntimeStore((state) => state.networkNavigation);
  const nodeRefs = useRef(new Map<string, HTMLLIElement>());
  const target = navigation && navigation.scopeKey === currentNetworkScope()?.key ? navigation.target : null;
  useEffect(() => {
    if (target?.kind !== 'team-node' || views.teams.status !== 'ready' || views.scopeKey !== currentNetworkScope()?.key) return;
    const row = nodeRefs.current.get(`${target.teamId}:${target.nodeId}`);
    row?.focus({ preventScroll: true }); row?.scrollIntoView?.({ block: 'nearest' });
  }, [target, views.teams, views.scopeKey]);
  useRuntimeStore((state) => state.networkBusy);
  useEffect(() => { if (web && phase === 'observing') void useRuntimeStore.getState().loadNetworkViews(web, 'agents'); }, [web, snapshot, phase]);
  if (!web || !currentNetworkScope() || views.scopeKey !== currentNetworkScope()?.key) return <p role="status">Agents and tasks are not current. Host work may continue.</p>;
  return <section className="subagent-sessions" aria-label="Host agents and tasks"><h2>Teams</h2>
    <button type="button" disabled={!canMutateNetwork(web, 'agent.control')} onClick={() => void useRuntimeStore.getState().runNetworkMutation(web, 'agent.control', (scope) => web.controlTeam(scope, { action: 'createTeam' }))}>Create team</button>
    {views.teams.status === 'ready' ? <>{views.teams.value.truncated && <p>Team list is partial.</p>}{views.teams.value.teams.map((team) => <section key={team.id} className="agent-tree-branch" aria-label={`Team ${team.id}`}>
      <h3>{team.id} · {team.status}{team.selected ? ' · Current' : ''} · {team.activeTurns} active turns</h3><AgentTeamLifecycleControls team={team} />
      {team.nodesTruncated && <p>Node list is partial. Missing rows do not prove work is stopped.</p>}
      <ol aria-label={`Team tree ${team.id}`}>{team.nodes.filter((node) => node.status !== 'released').map((node) => <li key={node.id} className="agent-tree-node" tabIndex={-1}
        ref={(element) => { const key = `${team.id}:${node.id}`; if (element) nodeRefs.current.set(key, element); else nodeRefs.current.delete(key); }}
        data-team-id={team.id} data-node-id={node.id} data-network-focus={target?.kind === 'team-node' && target.teamId === team.id && target.nodeId === node.id || undefined}>
        <strong>{node.path}</strong> · @{node.handle} · {node.status} · {node.permissionLevel}{node.writer && ' · writer'}
        <p>Parent: {node.parentNodeId ?? 'root'} · unread {node.unreadMessages}{node.currentTaskId ? ` · task ${node.currentTaskId}` : ''}</p>
        {target?.kind === 'team-node' && target.teamId === team.id && target.nodeId === node.id && <small className="network-focus-label">Selected from Monitor</small>}
        {node.id !== team.rootNodeId ? <><AgentTeamControls teamId={team.id} node={node} /><AgentWorkspaceDetails team={team} node={node} /></>
          : <p>Root work is controlled through this Team's lifecycle controls.</p>}
      </li>)}</ol>
    </section>)}</> : <p role="status">Team read {views.teams.status}. Unknown is not empty.</p>}
    <h2>Agents</h2>{views.agents.status === 'ready' ? <>{views.agents.value.truncated && <p>Agent list is partial.</p>}<ol>{views.agents.value.agents.map((agent) => <li key={agent.id}>
      <strong>{agent.id}</strong> · {agent.status} · {new Date(agent.updatedAt).toLocaleString()}{agent.workflowId ? ` · workflow ${agent.workflowId}` : ''}<SubagentControls run={agent} compact />
    </li>)}</ol><p>Transcripts and mailbox availability are not included in this bounded read.</p></> : <p role="status">Agent read {views.agents.status}. Unknown is not empty.</p>}
    <TaskControlsPanel />
  </section>;
}
function DesktopSubagentSessionsPanel() {
  const { Symbol } = useSkinComponents();
  const runtime = useRuntimeStore(useShallow((state) => ({
    project: state.runtime.project,
    sessionId: state.runtime.sessionId,
    sessions: state.runtime.sessions,
    objective: state.runtime.objective,
    model: state.runtime.pendingModel ?? state.runtime.model,
    thinkingLevel: state.runtime.pendingThinkingLevel ?? state.runtime.thinkingLevel,
    subagentWorkflows: state.runtime.subagentWorkflows,
    agentTeams: state.runtime.agentTeams,
  })));
  const order = useRuntimeStore((state) => state.subagentOrder);
  const runStructure = useRuntimeStore(useShallow((state) => state.subagentOrder.map((id) => {
    const run = state.subagentsById[id];
    return `${id}\0${run?.status ?? ''}\0${run?.parentToolCallId ?? ''}\0${run?.workflowId ?? ''}\0${state.toolsById[run?.parentToolCallId ?? '']?.status ?? ''}`;
  })));
  const runsById = useRuntimeStore.getState().subagentsById;
  const workflowParentStatus = useRuntimeStore((state) => (state.runtime.subagentWorkflows ?? []).map((workflow) => state.toolsById[workflow.parentToolCallId]?.status ?? '').join('|'));
  const toolsById = useRuntimeStore.getState().toolsById;
  const selectedAgent = useUiStore((state) => state.selectedAgent);
  const { panelRef, height: previewHeight, minimum, maximum, resize: resizePreview } = usePaneResize(140, 180, 260);
  const goalProjection = useGoalMaxStore(useShallow((state) => ({
    hasGoal: Boolean(state.goal),
    criteria: state.goal?.criteria,
    childAssignments: state.goal?.childAssignments,
  })));
  const jump = useUiStore((state) => state.flightDeckJump);
  const clearFlightDeckJump = useUiStore((state) => state.clearFlightDeckJump);
  const showToast = useUiStore((state) => state.showToast);
  void runStructure;
  void workflowParentStatus;
  const agentTeams = useMemo(() => (runtime.agentTeams ?? []).map(visibleTeamTree), [runtime.agentTeams]);
  const teamNodeIds = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { team } of agentTeams) {
      for (const node of team.nodes) counts.set(node.id, (counts.get(node.id) ?? 0) + 1);
    }
    return counts;
  }, [agentTeams]);
  const selectedRunId = selectedAgent?.kind === 'subagent' ? selectedAgent.runId : null;
  const selectedTeamNode = useMemo<AgentTeamSelection | null>(() => {
    if (selectedAgent?.kind !== 'team-node') return null;
    const projection = agentTeams.find(({ team }) => team.id === selectedAgent.teamId);
    const node = projection?.visibleIds.has(selectedAgent.nodeId)
      ? projection.team.nodes.find((candidate) => candidate.id === selectedAgent.nodeId) : undefined;
    return projection && node ? { team: projection.team, node } : null;
  }, [agentTeams, selectedAgent]);
  const goalLinks = useMemo(() => {
    if (!goalProjection.hasGoal) return new Map<string, GoalMaxAgentLink>();
    const criteriaById = new Map((goalProjection.criteria ?? []).map((criterion) => [criterion.id, criterion.title]));
    return new Map((goalProjection.childAssignments ?? []).map((assignment) => [assignment.nodeId, {
      assignment,
      criterionTitles: assignment.criterionIds.flatMap((id) => criteriaById.get(id) ?? []),
    }]));
  }, [goalProjection.childAssignments, goalProjection.criteria, goalProjection.hasGoal]);
  useEffect(() => {
    if (!jump || jump.projectPath !== runtime.project?.path || jump.sessionId !== runtime.sessionId) return;
    let retained = true;
    if (jump.target.kind === 'agent') retained = order.includes(jump.target.runId);
    else if (jump.target.kind === 'team-node' || jump.target.kind === 'task') {
      const target = jump.target;
      const projection = agentTeams.find(({ team }) => team.id === target.teamId);
      const nodeId = projection ? teamJumpNodeId(projection.team, target) : null;
      retained = Boolean(projection && nodeId && (projection.root?.id === nodeId || projection.visibleIds.has(nodeId)));
    } else return;
    if (retained) return;
    showToast({ kind: 'info', title: 'Activity not retained', message: 'That agent activity is no longer kept.' });
    clearFlightDeckJump(jump.nonce);
  }, [agentTeams, clearFlightDeckJump, jump, order, runtime.project?.path, runtime.sessionId, showToast]);
  const workflowRunIds = new Set<string>();
  const workflowEntries = [...(runtime.subagentWorkflows ?? [])].reverse().map((workflow) => {
    const workflowRows = workflow.nodes.flatMap((node): WorkflowAgentRow[] => {
      if (node.released) return [];
      const id = node.runId;
      if (!id) return [{ node }];
      if (workflowRunIds.has(id)) return [];
      workflowRunIds.add(id);
      const run = Object.hasOwn(runsById, id) ? runsById[id] : undefined;
      if (run) return [{ node, run }];
      return teamNodeIds.get(id) === 1 ? [] : [{ node }];
    });
    return { workflow, workflowRows };
  });
  const standaloneRuns = order.flatMap((id) => runsById[id] && !workflowRunIds.has(id) ? [runsById[id]!] : []).reverse();
  const groups = new Map<string, SubagentRun[]>();
  for (const run of standaloneRuns) groups.set(run.parentToolCallId, [...(groups.get(run.parentToolCallId) ?? []), run]);
  const workflowToolIds = new Set(workflowEntries.map(({ workflow }) => workflow.parentToolCallId));
  const workflows = workflowEntries.filter(({ workflow, workflowRows }) => workflowRows.length || groups.has(workflow.parentToolCallId)
    || workflow.livenessReports?.length || toolsById[workflow.parentToolCallId]?.status === 'error');
  const delegations = [...groups.entries()].filter(([toolCallId]) => !workflowToolIds.has(toolCallId));
  const activeSession = runtime.sessions?.find((session) => session.id === runtime.sessionId);
  const workflowRows = workflows.flatMap((entry) => entry.workflowRows);
  const totalAgents = standaloneRuns.length + workflowRows.length + agentTeams.reduce((total, entry) => total + entry.visibleIds.size, 0);
  const activeAgents = agentTeams.reduce((total, { team }) => total + team.activeTurns, 0)
    + standaloneRuns.filter((run) => activeStatuses.has(run.status)).length
    + workflowRows.filter(({ node, run }) => run ? activeStatuses.has(run.status) : node.status === 'running' || node.status === 'pending').length;
  const hasChildren = totalAgents > 0;
  const hasBranches = agentTeams.length > 0 || workflows.length > 0 || delegations.length > 0;

  return (
    <section ref={panelRef} className={`subagent-sessions${hasChildren ? ' subagent-sessions--has-children' : ''}`} aria-label="Agent sessions" tabIndex={-1} data-dialog-return-focus>
      <div className="agent-tree-scroll">
        <div className="agent-tree-root">
          <span className="agent-tree-root-mark"><Symbol text="@"><Bot size={15} aria-hidden="true" /></Symbol></span>
          <span className="agent-tree-root-copy">
            <span className="agent-tree-root-title">
              <strong>Main agent</strong>
              {goalProjection.hasGoal ? <span className="goalmax-root-marker" title="Main agent is linked to the current goal" aria-label="Main agent linked to GoalMax"><Target size={11} /></span> : null}
            </span>
            <small>{activeSession?.title ?? runtime.objective ?? 'Current Pi session'}</small>
            {runtime.model ? (
              <small className="agent-tree-root-meta" title={`${runtime.model.provider}/${runtime.model.id}`}>
                root session · {runtime.model.name} · {thinkingLabel(runtime.thinkingLevel)}
              </small>
            ) : null}
          </span>
          {hasChildren ? <span className="agent-tree-overview">{totalAgents} {totalAgents === 1 ? 'agent' : 'agents'}{activeAgents ? ` · ${activeAgents} active` : ''}</span> : null}
        </div>
        {hasBranches ? (
          <div className="agent-tree-forest agent-tree-children" aria-label={workflows.length ? 'Subagent workflows' : undefined}>
            {agentTeams.map((projection) => <AgentTeamBranch key={projection.team.id} projection={projection} goalLinks={goalLinks} />)}
            {workflows.map(({ workflow, workflowRows }, index) => (
              <DelegationBranch
                key={workflow.id}
                runs={groups.get(workflow.parentToolCallId) ?? []}
                workflow={workflow}
                workflowRows={workflowRows}
                parentError={toolsById[workflow.parentToolCallId]?.status === 'error'}
                ordinal={workflows.length + delegations.length - index}
                goalLinks={goalLinks}
              />
            ))}
            {delegations.map(([toolCallId, group], index) => (
              <DelegationBranch
                key={toolCallId}
                runs={group}
                parentError={toolsById[toolCallId]?.status === 'error'}
                ordinal={delegations.length - index}
                goalLinks={goalLinks}
              />
            ))}
          </div>
        ) : null}
        {!hasChildren ? (
          <div className="inspector-empty subagent-empty"><MessagesSquare size={24} /><strong>No child sessions</strong><p>The AI creates teams and delegates work as needed. Set workspace preferences in Settings → AI settings.</p></div>
        ) : null}
      </div>
      <HorizontalResizeHandle label="Resize sub-agent chat preview" value={previewHeight} minimum={minimum} maximum={maximum} direction={-1} onChange={resizePreview} onReset={() => resizePreview(260)} />
      <SubagentChatPreview
        runId={selectedRunId}
        teamSelection={selectedTeamNode}
        goalLink={selectedRunId ? goalLinks.get(selectedRunId) : selectedTeamNode ? goalLinks.get(selectedTeamNode.node.id) : undefined}
        height={previewHeight}
      />
    </section>
  );
}
