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
  LockKeyhole,
  MessagesSquare,
  OctagonX,
  Pause,
  Play,
  RotateCcw,
  Target,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import type { AgentTeam, AgentTeamEnvelope, AgentTeamNode, AgentTeamTimelineEvent } from '../../../shared/contracts/multiAgent';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import { useShallow } from 'zustand/react/shallow';
import type {
  PermissionLevel,
  RuntimeMessage,
  RuntimeTool,
  SubagentRun,
  SubagentStatus,
  SubagentWorkflow,
  SubagentWorkflowNode,
} from '../../../shared/contracts/ipc';
import { childAgentDisplayName, childAgentHandle } from '../../lib/childAgentIdentity';
import { permissionLabels } from '../../lib/permissionLabels';
import { AssistantMarkdown, MessageImages } from '../chat/RichMessageContent';
import { HorizontalResizeHandle } from '../../components/HorizontalResizeHandle';
import { usePaneResize } from '../../components/usePaneResize';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useSkinComponents } from '../../skins/SkinProvider';
import { canMutateNetwork, currentNetworkScope, useRuntimeStore, type NetworkTeam } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';
import { useGoalMaxStore } from '../../stores/goalMaxStore';
import { GoalMaxAgentMarker, GoalMaxAssignmentScope, type GoalMaxAgentLink } from '../goalmaxxing/GoalMaxAgentMarker';
import { SubagentControls } from './SubagentControls';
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

type AgentDisplayStatus = SubagentStatus | 'standby' | 'closed';

function statusLabel(status: AgentDisplayStatus): string {
  switch (status) {
    case 'standby': return 'Standby';
    case 'closed': return 'Closed';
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
  if (status === 'running') return (
    <svg className="subagent-running-dots" width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <rect x="1" y="6" width="4" height="4" />
      <rect x="6" y="6" width="4" height="4" />
      <rect x="11" y="6" width="4" height="4" />
    </svg>
  );
  if (status === 'completed') return <Symbol text="[x]"><Check size={size} aria-hidden="true" /></Symbol>;
  if (status === 'error') return <Symbol text="[!]"><CircleAlert size={size} aria-hidden="true" /></Symbol>;
  if (status === 'interrupted') return <Symbol text="[=]"><Pause size={size} aria-hidden="true" /></Symbol>;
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

function ReadOnlyIndicator() {
  const { Symbol } = useSkinComponents();
  return <span className="subagent-chat-readonly" title="Read-only preview">
    <span className="subagent-chat-readonly-label">Read-only preview</span>
    <span className="subagent-chat-readonly-mark" role="img" aria-label="Read-only preview"><Symbol text="[ro]"><LockKeyhole size={13} aria-hidden="true" /></Symbol></span>
  </span>;
}

function SubagentPreviewHeader({ name, detail, status }: { name: string; detail: string; status: AgentDisplayStatus }) {
  const close = useUiStore((state) => state.closeSubagent);
  return (
    <header className="subagent-chat-preview-header">
      <span className="subagent-chat-preview-status"><StatusIcon status={status} /></span>
      <span className="subagent-chat-preview-copy">
        <strong>{name}</strong>
        <small title={detail}>{detail}</small>
      </span>
      <ReadOnlyIndicator />
      <button type="button" title="Close sub-agent chat preview" aria-label="Close sub-agent chat preview" onClick={(event) => {
        const panel = event.currentTarget.closest('.subagent-sessions');
        panel?.querySelector<HTMLButtonElement>('.subagent-session-open[aria-current="true"]')?.focus();
        close();
      }}><X size={14} aria-hidden="true" /></button>
    </header>
  );
}

function AgentTeamChatPreview({ team, node, goalLink, height }: AgentTeamSelection & { goalLink?: GoalMaxAgentLink | undefined; height: number }) {
  const activities = useMemo(() => agentTeamActivities(team, node), [node, team]);
  const transcriptScroll = useBottomAnchoredTranscript(`${team.id}:${node.id}`, activities.length);
  const status = teamNodeStatus(node);
  const active = status === 'queued' || status === 'running';
  const task = node.currentTaskId ? team.tasks.find((candidate) => candidate.id === node.currentTaskId) : undefined;
  const error = node.lastError ?? task?.error ?? task?.resultTransportError;
  return (
    <section className="subagent-chat-preview" aria-label={`${node.displayName} chat preview`} style={{ flexBasis: height }}>
      <SubagentPreviewHeader name={node.displayName} detail={`${permissionLabels[node.permissionLevel]} · @${node.handle} · ${statusLabel(status)}`} status={status} />
      <AgentTeamControls key={node.id} teamId={team.id} node={node} compact={false} />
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

function SubagentChatPreview({ runId, teamSelection, scheduled, goalLink, height }: { runId: string | null; teamSelection: AgentTeamSelection | null; scheduled: ScheduledAgent | null; goalLink?: GoalMaxAgentLink | undefined; height: number }) {
  const run = useRuntimeStore((state) => runId ? state.subagentsById[runId] : undefined);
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

  if (teamSelection) return <AgentTeamChatPreview {...teamSelection} goalLink={goalLink} height={height} />;
  if (scheduled) return <ScheduledAgentPreview {...scheduled} height={height} />;
  if (!run) return null;

  const isActive = activeStatuses.has(run.status);
  const handle = childAgentHandle(run);
  const displayName = childAgentDisplayName(run);
  const detail = [permissionLabels[run.permissionLevel], handle && `@${handle}`, statusLabel(run.status)].filter(Boolean).join(' · ');
  return (
    <section ref={previewRef} className="subagent-chat-preview" aria-label={`${displayName} chat preview`} tabIndex={-1} data-flight-focus={focused || undefined} style={{ flexBasis: height }}>
      <SubagentPreviewHeader name={displayName} detail={detail} status={run.status} />
      <SubagentControls key={run.id} run={run} />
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

type AgentSessionRowView = Pick<SubagentRun, 'id' | 'handle' | 'displayName' | 'status' | 'model' | 'thinkingLevel' | 'permissionLevel'>;
type ScheduledAgent = { batch: SubagentWorkflow; node: SubagentWorkflowNode };

function AgentRow({ name, status, model, effort, permissionLevel, goalLink, label, selected, focused, onOpen, description, rowRef, workspace }: {
  name: string;
  status: AgentDisplayStatus;
  model?: string | undefined;
  effort?: string | undefined;
  permissionLevel?: PermissionLevel;
  goalLink?: GoalMaxAgentLink | undefined;
  label: string;
  selected: boolean;
  focused?: boolean;
  onOpen: () => void;
  description?: string | undefined;
  rowRef?: Ref<HTMLElement>;
  workspace?: ReactNode;
}) {
  const permission = permissionLevel && permissionLabels[permissionLevel];
  const meta = [permission, model, effort].filter(Boolean).join(' · ');
  const title = [name, statusLabel(status), meta].filter(Boolean).join(' · ');
  const accessibleDescription = [permission, description].filter(Boolean).join(' · ');
  return (
    <article ref={rowRef} className={`subagent-session-row subagent-session-row--${status}`} data-flight-focus={focused || undefined} data-selected={selected || undefined} tabIndex={rowRef ? -1 : undefined}>
      <button className="subagent-session-open" type="button" aria-current={selected || undefined} aria-label={label} aria-description={accessibleDescription || undefined} title={title} onClick={onOpen}>
        <span className="subagent-status-mark" aria-hidden="true"><StatusIcon status={status} /></span>
        <span className="subagent-session-name"><code>{name}</code>{goalLink ? <GoalMaxAgentMarker link={goalLink} /> : null}</span>
        {meta ? <small className="subagent-session-meta">{meta}</small> : null}
      </button>
      {workspace}
    </article>
  );
}

function AgentSessionRowById({ runId, goalLink }: { runId: string; goalLink?: GoalMaxAgentLink | undefined }) {
  const selected = useUiStore((state) => state.selectedAgent?.kind === 'subagent' && state.selectedAgent.runId === runId);
  const run = useRuntimeStore(useShallow((state): AgentSessionRowView | null => {
    const current = state.subagentsById[runId];
    if (!current) return null;
    const { id, handle, displayName, status, model, thinkingLevel, permissionLevel } = current;
    return { id, handle, displayName, status, model, thinkingLevel, permissionLevel };
  }));
  if (!run) return null;
  const handle = childAgentHandle(run);
  const displayName = childAgentDisplayName(run);
  const mention = handle ? `@${handle}` : null;
  const identity = mention && displayName !== mention ? `${displayName} (${mention})` : displayName;
  return <AgentRow name={mention ?? displayName} status={run.status} model={run.model.name} effort={thinkingLabel(run.thinkingLevel)} permissionLevel={run.permissionLevel} goalLink={goalLink}
    selected={selected} label={`Open ${identity} child session: ${statusLabel(run.status)}`}
    onOpen={() => useUiStore.getState().openSubagent(run.id)} />;
}

function scheduledAgentStatus(node: SubagentWorkflowNode, batch: SubagentWorkflow): SubagentStatus {
  switch (node.status) {
    case 'pending': return batch.status === 'paused' ? 'interrupted' : 'queued';
    case 'running': return 'running';
    case 'completed': return 'completed';
    case 'error': return 'error';
    case 'skipped': return 'skipped';
    case 'cancelled': return 'cancelled';
    case 'interrupted': return 'interrupted';
  }
}

function ScheduledAgentRow({ batch, node, goalLink }: ScheduledAgent & { goalLink?: GoalMaxAgentLink | undefined }) {
  const selected = useUiStore((state) => state.selectedAgent?.kind === 'scheduled-agent' && state.selectedAgent.batchId === batch.id && state.selectedAgent.nodeId === node.id);
  const requested = node.requestedModel;
  const model = useRuntimeStore((state) => requested && state.runtime.models.find((candidate) => (
    candidate.id === requested.id && candidate.provider === requested.provider
  ))?.name);
  const status = scheduledAgentStatus(node, batch);
  const handle = node.handle ?? node.id;
  return <AgentRow name={`@${handle}`} status={status} model={model ?? node.requestedModel?.id}
    effort={node.requestedThinkingLevel ? thinkingLabel(node.requestedThinkingLevel) : undefined}
    selected={selected} goalLink={goalLink} label={`Open @${handle}: ${statusLabel(status)}`}
    onOpen={() => useUiStore.getState().openScheduledAgent(batch.id, node.id)} />;
}

function ScheduledAgentPreview({ batch, node, height }: ScheduledAgent & { height: number }) {
  const status = scheduledAgentStatus(node, batch);
  const handle = node.handle ?? node.id;
  const error = node.error ?? batch.error;
  return (
    <section className="subagent-chat-preview" aria-label={`@${handle} chat preview`} style={{ flexBasis: height }}>
      <SubagentPreviewHeader name={`@${handle}`} detail={statusLabel(status)} status={status} />
      <div className="subagent-scheduled-preview">
        {error ? <div className="subagent-error" role="alert"><CircleAlert size={13} /><span>{error}</span></div> : null}
        <details className="subagent-final-result"><summary>Task</summary><pre>{node.task}</pre></details>
        {node.result ? <details className="subagent-final-result" open><summary>Final result</summary><pre>{node.result}</pre></details>
          : <p>{activeStatuses.has(status) ? 'No conversation available yet.' : 'No conversation retained for this agent.'}</p>}
      </div>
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
  if (node.status === 'closed') return 'closed';
  return 'cancelled';
}

type VisibleTeamNode = { node: AgentTeamNode; children: VisibleTeamNode[] };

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
    <li className="agent-tree-node" data-depth={node.depth}>
      <AgentRow rowRef={rowRef} focused={focused} selected={selected} name={`@${node.handle}`} status={status}
        model={node.model.name} effort={thinkingLabel(node.thinkingLevel)} permissionLevel={node.permissionLevel} goalLink={goalLinks.get(node.id)}
        label={`${node.displayName} Agent Team node ${node.status} (@${node.handle})`}
        description={node.unreadMessages ? `${node.unreadMessages} unread` : undefined}
        onOpen={() => openNode(team.id, node.id)} workspace={<AgentWorkspaceDetails team={team} node={node} iconOnly />} />
      {children.length ? <ul className="agent-tree-children" aria-label={`Subagents of @${node.handle}`}>{children.map((child) => <AgentTeamNodeRow key={child.node.id} team={team} entry={child} goalLinks={goalLinks} />)}</ul> : null}
    </li>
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

function AgentTeamManager({ teams, jump }: { teams: ReturnType<typeof visibleTeamTree>[]; jump: ReturnType<typeof useUiStore.getState>['flightDeckJump'] }) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  const targetRow = useRef<HTMLDivElement>(null);
  const rootTarget = jump ? teams.find(({ team, root }) => root && teamJumpNodeId(team, jump.target) === root.id)?.team.id : undefined;
  useLayoutEffect(() => {
    if (!jump || !rootTarget || !disclosure.current || !targetRow.current) return;
    disclosure.current.open = true;
    const row = targetRow.current;
    row.scrollIntoView?.({ block: 'nearest' });
    row.focus({ preventScroll: true });
    if (document.activeElement === row) useUiStore.getState().clearFlightDeckJump(jump.nonce);
  }, [jump, rootTarget]);

  if (!teams.length) return null;
  return (
    <details className="agent-team-manager" ref={disclosure}>
      <summary><GitBranch size={13} aria-hidden="true" />Manage teams<ChevronRight size={12} aria-hidden="true" /></summary>
      <div className="agent-team-manager-list">
        {teams.map(({ team, visibleIds }) => (
          <div className="agent-team-manager-row" key={team.id} ref={rootTarget === team.id ? targetRow : undefined} tabIndex={-1}>
            <span className="agent-team-manager-copy"><strong>{team.name}{team.selected ? ' · Current' : ''}</strong>
              <small>{visibleIds.size} {visibleIds.size === 1 ? 'agent' : 'agents'}{team.activeTurns ? ` · ${team.activeTurns} active` : ''}</small>
            </span>
            <span className="agent-team-manager-state">{team.status}</span>
            <AgentTeamLifecycleControls team={team} />
          </div>
        ))}
      </div>
    </details>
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
        <strong>{node.path}</strong> · @{node.handle} · {node.status} · {permissionLabels[node.permissionLevel]}
        {team.activeTurns > 0 && team.writerNodeId === node.id ? ' · Write lease active' : null}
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
  const runStatuses = useRuntimeStore(useShallow((state) => state.subagentOrder.map((id) => state.subagentsById[id]?.status)));
  const failedLaunches = useRuntimeStore(useShallow((state) => [...new Set(state.subagentOrder.flatMap((id) => {
    const parent = state.subagentsById[id]?.parentToolCallId;
    return parent && state.toolsById[parent]?.status === 'error' ? [parent] : [];
  }))]));
  const failedBatches = useRuntimeStore(useShallow((state) => (state.runtime.subagentWorkflows ?? [])
    .filter((batch) => state.toolsById[batch.parentToolCallId]?.status === 'error').map((batch) => batch.id)));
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
  const agentTeams = useMemo(() => (runtime.agentTeams ?? []).map(visibleTeamTree), [runtime.agentTeams]);
  const teamNodeIds = useMemo(() => new Set(agentTeams.flatMap(({ team }) => team.nodes.map((node) => node.id))), [agentTeams]);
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
  const batches = runtime.subagentWorkflows;
  const scheduledAgents = useMemo(() => {
    const represented = new Set([...order, ...teamNodeIds]);
    return (batches ?? []).flatMap((batch) => batch.nodes.flatMap((node): ScheduledAgent[] => {
      if (node.released || (node.runId && represented.has(node.runId))) return [];
      if (node.runId) represented.add(node.runId);
      return [{ batch, node }];
    }));
  }, [batches, order, teamNodeIds]);
  const selectedBatchNode = selectedAgent?.kind === 'scheduled-agent'
    ? batches?.find((batch) => batch.id === selectedAgent.batchId)?.nodes.find((node) => !node.released && node.id === selectedAgent.nodeId)
    : undefined;
  const selectedScheduled = selectedBatchNode ? scheduledAgents.find(({ node }) => node === selectedBatchNode) ?? null : null;
  const promotedRunId = selectedScheduled ? undefined : selectedBatchNode?.runId;
  const runId = selectedAgent?.kind === 'subagent' ? selectedAgent.runId : promotedRunId;
  const selectedRunId = useRuntimeStore((state) => runId && state.subagentsById[runId] ? runId : null);
  const selectedTeamNode = useMemo<AgentTeamSelection | null>(() => {
    const nodeId = selectedAgent?.kind === 'team-node' ? selectedAgent.nodeId : promotedRunId;
    if (!nodeId || selectedRunId) return null;
    const projection = agentTeams.find(({ team, visibleIds }) => visibleIds.has(nodeId) && (
      selectedAgent?.kind !== 'team-node' || team.id === selectedAgent.teamId
    ));
    const node = projection?.team.nodes.find((candidate) => candidate.id === nodeId);
    return projection && node ? { team: projection.team, node } : null;
  }, [agentTeams, promotedRunId, selectedAgent, selectedRunId]);
  useEffect(() => {
    if (!promotedRunId || useUiStore.getState().selectedAgent !== selectedAgent) return;
    if (selectedRunId) useUiStore.getState().openSubagent(selectedRunId);
    else if (selectedTeamNode) useUiStore.getState().openAgentTeamNode(selectedTeamNode.team.id, selectedTeamNode.node.id);
  }, [promotedRunId, selectedAgent, selectedRunId, selectedTeamNode]);
  const activeSession = runtime.sessions?.find((session) => session.id === runtime.sessionId);
  const runsById = useRuntimeStore.getState().subagentsById;
  const rows = [
    ...agentTeams.flatMap(({ team, children }) => children.map((entry) => ({
      timestamp: entry.node.createdAt, element: <AgentTeamNodeRow key={`${team.id}:${entry.node.id}`} team={team} entry={entry} goalLinks={goalLinks} />,
    }))),
    ...order.flatMap((id) => {
      const run = runsById[id];
      return run ? [{ timestamp: run.startedAt ?? run.createdAt, element: <li className="agent-tree-node" key={`run:${id}`}><AgentSessionRowById runId={id} goalLink={goalLinks.get(id)} /></li> }] : [];
    }),
    ...scheduledAgents.map(({ batch, node }) => ({
      timestamp: node.startedAt ?? batch.createdAt, element: <li className="agent-tree-node" key={`${batch.id}:${node.id}`}><ScheduledAgentRow batch={batch} node={node} goalLink={node.runId ? goalLinks.get(node.runId) : undefined} /></li>,
    })),
  ].sort((a, b) => b.timestamp - a.timestamp);
  const totalAgents = order.length + scheduledAgents.length + agentTeams.reduce((total, entry) => total + entry.visibleIds.size, 0);
  const activeAgents = agentTeams.reduce((total, { team }) => total + team.activeTurns, 0)
    + runStatuses.filter((status) => status && activeStatuses.has(status)).length
    + scheduledAgents.filter(({ batch, node }) => activeStatuses.has(scheduledAgentStatus(node, batch))).length;
  const hasChildren = totalAgents > 0;
  const notices = (batches ?? []).filter((batch) => batch.status === 'paused' || batch.status === 'error' || batch.livenessReports?.length || failedBatches.includes(batch.id));
  const failedLaunchCount = new Set([...failedLaunches, ...notices.filter((batch) => failedBatches.includes(batch.id)).map((batch) => batch.parentToolCallId)]).size;
  const scopedJump = jump?.projectPath === runtime.project?.path && jump?.sessionId === runtime.sessionId ? jump : null;
  const hasPreview = selectedRunId || selectedTeamNode || selectedScheduled;
  const rootContext = activeSession?.title ?? runtime.objective ?? 'Current Pi session';

  return (
    <section ref={panelRef} className={`subagent-sessions${hasChildren ? ' subagent-sessions--has-children' : ''}`} aria-label="Agent sessions" tabIndex={-1} data-dialog-return-focus>
      <div className="agent-tree-scroll">
        <div className="agent-list-heading">
          <h2>Subagents</h2>
          {hasChildren ? <span className="agent-tree-overview">{totalAgents} {totalAgents === 1 ? 'agent' : 'agents'}{activeAgents ? ` · ${activeAgents} active` : ''}</span> : null}
        </div>
        {notices.length || failedLaunchCount ? (
          <details className="agent-run-notices">
            <summary><CircleAlert size={13} aria-hidden="true" /> Run notices</summary>
            {failedLaunchCount ? <p>{failedLaunchCount === 1 ? 'A launch reported an error.' : `${failedLaunchCount} launches reported errors.`}</p> : null}
            {notices.map((batch) => {
              const report = batch.livenessReports?.at(-1);
              return <div key={batch.id} className="agent-run-notice">
                {batch.status === 'paused' || batch.status === 'error' ? <strong>{batch.status === 'paused' ? 'Subagent run paused' : 'Subagent run failed'}</strong> : null}
                {batch.error ? <p>{batch.error}</p> : null}
                {report ? <details className="subagent-boundary">
                  <summary>Progress checkpoint</summary>
                  <p>{report.reason}</p>
                  <pre>{report.checkpointSummary}</pre>
                  <small>Parent options: {report.recommendedOptions.join(', ')}</small>
                </details> : null}
              </div>;
            })}
          </details>
        ) : null}
        <ul className="agent-tree-forest" aria-label="Agent hierarchy">
          <li className="agent-tree-node">
            <div className="agent-tree-root">
              <span className="agent-tree-root-mark" aria-hidden="true"><Symbol text="@"><Bot size={15} /></Symbol></span>
              <span className="agent-tree-root-copy">
                <span className="agent-tree-root-title">
                  <strong>Main agent</strong>
                  {goalProjection.hasGoal ? <span className="goalmax-root-marker" title="Main agent is linked to the current goal" aria-label="Main agent linked to GoalMax"><Target size={11} /></span> : null}
                </span>
                <small className="agent-tree-root-context" title={rootContext}>{rootContext}</small>
                {runtime.model ? (
                  <small className="agent-tree-root-meta" title={`${runtime.model.provider}/${runtime.model.id}`}>
                    {runtime.model.name}{runtime.model.reasoning ? ` · ${thinkingLabel(runtime.thinkingLevel)}` : ''}
                  </small>
                ) : null}
              </span>
            </div>
            {hasChildren ? <ul className="agent-tree-children" aria-label="Subagents">{rows.map(({ element }) => element)}</ul> : (
              <p className="subagent-empty">No child sessions</p>
            )}
          </li>
        </ul>
        <AgentTeamManager teams={agentTeams} jump={scopedJump} />
      </div>
      {hasPreview ? <>
        <HorizontalResizeHandle label="Resize sub-agent chat preview" value={previewHeight} minimum={minimum} maximum={maximum} direction={-1} onChange={resizePreview} onReset={() => resizePreview(260)} />
        <SubagentChatPreview
          runId={selectedRunId}
          teamSelection={selectedTeamNode}
          scheduled={selectedScheduled}
          goalLink={selectedRunId ? goalLinks.get(selectedRunId) : selectedTeamNode ? goalLinks.get(selectedTeamNode.node.id) : undefined}
          height={previewHeight}
        />
      </> : null}
    </section>
  );
}
