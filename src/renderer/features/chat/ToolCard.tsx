import { ArrowUpRight, Check, ChevronDown, ChevronRight, CircleAlert, CircleDashed, CircleStop, LoaderCircle, RotateCcw } from 'lucide-react';
import { memo, useEffect, useMemo, useRef } from 'react';
import type { RuntimeTool, SubagentRun, SubagentWorkflow } from '../../../shared/contracts/ipc';
import { useShallow } from 'zustand/react/shallow';
import { isPersistenceCompletion } from '../../../shared/persistenceTasks';
import { showScheduledChild } from '../../lib/childAgentIdentity';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';
import { useSkinComponents } from '../../skins/SkinProvider';
import { MessageImages, useHistoryImages } from './RichMessageContent';
import { previewHotPathText, shouldAutoShowRunningOutput } from './hotPathBudgets';
import { toolHeading } from './toolHeading';
import { type DetailExpansionCommand, useDetailExpansion } from './detailExpansion';

function elapsed(tool: RuntimeTool): string {
  const milliseconds = tool.durationMs ?? Math.max(0, (tool.endedAt ?? tool.updatedAt) - tool.startedAt);
  return milliseconds < 1_000 ? `${milliseconds} ms` : `${(milliseconds / 1_000).toFixed(1)} s`;
}

const activeChildStatuses = new Set<SubagentRun['status']>(['blocked', 'queued', 'running']);
const failedChildStatuses = new Set<SubagentRun['status']>(['error', 'timed-out', 'budget-exceeded', 'interrupted']);

type PresentedToolStatus = RuntimeTool['status'] | 'stopped' | 'incomplete' | 'unknown';

const toolIcons = {
  running: [LoaderCircle, '[run]'],
  error: [CircleAlert, '[err]'],
  stopped: [CircleStop, '[stop]'],
  incomplete: [RotateCcw, '[~]'],
  unknown: [CircleDashed, '[?]'],
  succeeded: [Check, '[ok]'],
} as const;

function completionCheck(status: RuntimeTool['persistenceStatus']): { title: string; status: PresentedToolStatus } {
  switch (status) {
    case 'completed': return { title: 'Check passed', status: 'succeeded' };
    case 'active': return { title: 'Check incomplete', status: 'incomplete' };
    case 'blocked': return { title: 'Check blocked', status: 'stopped' };
    case 'failed': return { title: 'Check failed', status: 'error' };
    case 'cancelled': return { title: 'Check stopped', status: 'stopped' };
    case 'paused': case 'budget-limited': case 'usage-limited': return { title: 'Check paused', status: 'stopped' };
    case 'normalising': case 'verifying': return { title: 'Check pending', status: 'incomplete' };
    // Older transcripts may lack the result. Never infer success from model text.
    default: return { title: 'Check completion', status: 'unknown' };
  }
}

export function presentedSubagentToolStatus(toolStatus: RuntimeTool['status'], childStatuses: readonly SubagentRun['status'][]): PresentedToolStatus {
  if (toolStatus === 'error') return 'error';
  if (toolStatus === 'running' || childStatuses.some((status) => activeChildStatuses.has(status))) return 'running';
  if (childStatuses.some((status) => failedChildStatuses.has(status))) return 'error';
  if (childStatuses.some((status) => status === 'cancelled')) return 'stopped';
  return 'succeeded';
}

function presentedWorkflowToolStatus(toolStatus: RuntimeTool['status'], workflowStatus: SubagentWorkflow['status'] | undefined): PresentedToolStatus {
  if (toolStatus === 'error') return 'error';
  if (toolStatus === 'running' || workflowStatus === 'running') return 'running';
  if (workflowStatus === 'error') return 'error';
  if (workflowStatus === 'cancelled' || workflowStatus === 'paused') return 'stopped';
  return toolStatus;
}

export const ToolCard = memo(function ToolCard({ toolCallId, waitPollCount = 1, expansionCommand }: { toolCallId: string; waitPollCount?: number | undefined; expansionCommand?: DetailExpansionCommand }) {
  const { Symbol } = useSkinComponents();
  const tool = useRuntimeStore((state) => state.toolsById[toolCallId]);
  const childStatusKey = useRuntimeStore((state) => state.toolsById[toolCallId]?.subagentRunIds
    ?.flatMap((runId) => state.subagentsById[runId]?.status ?? [])
    .join('|') ?? '');
  const workflow = useRuntimeStore((state) => state.toolsById[toolCallId]?.name === 'agent_workflow'
    ? state.runtime.subagentWorkflows?.find((workflow) => workflow.parentToolCallId === toolCallId)
    : undefined);
  const workflowStatus = workflow?.status;
  // A stale tool receipt still has output, even after its child sessions
  // have been retired. Offer only links that have a destination.
  const childLinks = useRuntimeStore(useShallow((state) => {
    const ids = tool?.subagentRunIds?.length ? tool.subagentRunIds
      : workflow?.nodes.flatMap(node => !node.released && node.runId ? [node.runId] : []) ?? [];
    if (!ids.length && tool?.name !== 'agent_workflow') return null;
    const available = ids.filter((id) => {
      if (Object.hasOwn(state.subagentsById, id)) return true;
      const node = Object.hasOwn(state.agentNodesById, id) ? state.agentNodesById[id] : undefined;
      return node && node.depth > 0 && node.status !== 'released';
    });
    if (available.length && (available.length === ids.length || workflowStatus === 'completed')) return [...new Set(available)];
    // Partial or ambiguous startup references can only target the full list.
    if (tool?.name !== 'agent_workflow' || workflowStatus === 'completed') return available.length ? [] : null;
    const hasRoster = state.subagentOrder.length || state.runtime.agentTeams?.some(team =>
      team.nodes.some(node => node.depth > 0 && node.status !== 'released'))
      || state.runtime.subagentWorkflows?.some(batch => batch.nodes.some(node => showScheduledChild(batch, node)));
    return hasRoster ? [] : null;
  }));
  const jump = useUiStore((state) => state.flightDeckJump);
  const clearFlightDeckJump = useUiStore((state) => state.clearFlightDeckJump);
  const projectPath = useRuntimeStore((state) => state.runtime.project?.path);
  const sessionId = useRuntimeStore((state) => state.runtime.sessionId);
  const focused = Boolean(jump && jump.projectPath === projectPath && jump.sessionId === sessionId && jump.target.kind === 'tool' && jump.target.toolCallId === toolCallId);
  const cardRef = useRef<HTMLElement>(null);
  const { expanded, toggle } = useDetailExpansion(expansionCommand);
  useEffect(() => {
    const card = cardRef.current;
    if (!focused || !jump || !card) return;
    if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'nearest' });
    card.focus({ preventScroll: true });
    if (document.activeElement === card) clearFlightDeckJump(jump.nonce);
  }, [clearFlightDeckJump, focused, jump]);
  const showImages = expanded || tool?.name === 'generate_image';
  const loadedImages = useHistoryImages(sessionId, 'tool', toolCallId, tool?.images, tool?.deferredImages, showImages);
  const { title: heading, summary } = useMemo(() => toolHeading(tool?.name ?? '', tool?.input ?? ''), [tool?.name, tool?.input]);
  if (!tool) return null;
  const isSubagentTool = /^subagent(?:_|$)/u.test(tool.name);
  const tracksChildWork = isSubagentTool || workflowStatus !== undefined;
  const completion = isPersistenceCompletion(tool.name);
  const check = completion && tool.status === 'succeeded' ? completionCheck(tool.persistenceStatus) : null;
  const title = check?.title ?? heading;
  const presentedStatus = check?.status ?? (isSubagentTool
    ? presentedSubagentToolStatus(tool.status, childStatusKey ? childStatusKey.split('|') as SubagentRun['status'][] : [])
    : presentedWorkflowToolStatus(tool.status, workflowStatus));
  const [Icon, symbol] = toolIcons[presentedStatus];
  const statusLabel = workflowStatus === 'paused' ? 'Paused' : presentedStatus === 'running' ? 'Running' : presentedStatus === 'error' ? 'Error' : presentedStatus === 'stopped' ? 'Stopped' : 'Completed';
  const presentedStatusLabel = waitPollCount > 1 ? `${waitPollCount} wait polls · ${statusLabel}` : statusLabel;
  const ariaStatus = workflowStatus === 'paused' ? 'paused' : tracksChildWork && presentedStatus === 'succeeded' ? 'completed' : presentedStatus;
  const childIds = childLinks ?? [];
  const images = showImages && loadedImages?.length ? loadedImages : null;

  return (
    <article ref={cardRef} tabIndex={-1} data-flight-focus={focused || undefined} className={`tool-card tool-card--${presentedStatus}${images ? ' tool-card--with-images' : ''}`} aria-label={completion ? check?.title ?? `Completion check ${ariaStatus}` : `${tool.name} tool ${ariaStatus}`}>
      <button className="tool-card-header" type="button" aria-expanded={expanded} onClick={toggle}>
        <Symbol text={symbol}><Icon size={13} className={`tool-status-icon${presentedStatus === 'running' ? ' tool-spinner' : ''}`} aria-hidden="true" /></Symbol>
        <span className="tool-heading icon-label"><strong>{title}</strong>{summary && <small>{summary}</small>}</span>
        <span className="tool-meta icon-label">{tracksChildWork ? presentedStatusLabel : tool.status === 'running' ? 'Running' : elapsed(tool)}</span>
        <Symbol text={expanded ? '-' : '+'}>{expanded ? <ChevronDown className="tool-disclosure-icon" size={13} /> : <ChevronRight className="tool-disclosure-icon" size={13} />}</Symbol>
      </button>
      {childLinks ? (
        <button
          className="tool-subagent-link"
          type="button"
          aria-label={childIds.length === 1 ? 'View subagent session' : childIds.length > 1 ? `View ${childIds.length} subagent sessions` : 'View agent sessions'}
          onClick={() => {
            const ui = useUiStore.getState();
            const referenceId = childIds.length === 1 ? childIds[0] : undefined;
            if (!referenceId || referenceId.length > 100 || referenceId.trim() !== referenceId || /[\u0000-\u001f\u007f]/u.test(referenceId)) {
              ui.openSubagentList();
              return;
            }
            const runtime = useRuntimeStore.getState();
            const matchingTeams = Object.values(runtime.agentTeamsById)
              .filter((team) => team.nodes.some((node) => node.id === referenceId));
            const historical = Object.hasOwn(runtime.subagentsById, referenceId)
              && runtime.subagentsById[referenceId]?.id === referenceId;
            if (matchingTeams.length === 1 && !historical) {
              ui.openAgentTeamNode(matchingTeams[0]!.id, referenceId);
            } else if (historical && matchingTeams.length === 0) {
              ui.openSubagent(referenceId);
            } else {
              ui.openSubagentList();
            }
          }}
        >
          <ArrowUpRight size={12} aria-hidden="true" />
          <span className="icon-label">{childIds.length === 1 ? 'View child session' : childIds.length > 1 ? `View ${childIds.length} child sessions` : 'View agent sessions'}</span>
        </button>
      ) : null}
      {images ? <div className="tool-images"><MessageImages images={images} /></div> : null}
      {(expanded || (tool.status === 'running' && shouldAutoShowRunningOutput(tool.output))) && (
        <div className="tool-details">
          {expanded && <section><span>Input{title !== tool.name && <code>{tool.name}</code>}</span><pre>{tool.input || '—'}</pre></section>}
          <section><span>{tool.status === 'error' ? 'Error' : 'Output'}{(tool.outputTruncated || (!expanded && previewHotPathText(tool.output).clipped)) && <em>bounded preview</em>}</span><pre>{expanded ? (tool.output || (tool.status === 'running' ? 'Waiting for output…' : 'No output')) : previewHotPathText(tool.output || (tool.status === 'running' ? 'Waiting for output…' : 'No output')).text}</pre></section>
        </div>
      )}
    </article>
  );
});
