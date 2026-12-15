import { getFateApi, getWebApiOptional } from '../../platform/api';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowUpRight, GitBranch, GitPullRequest, RefreshCw, X } from 'lucide-react';
import { useRef, useState } from 'react';
import type { AgentTeam, AgentTeamNode } from '../../../shared/contracts/multiAgent';
import { panelDismissal } from '../../components/panelDismissal';
import { AppTooltip } from '../../components/AppTooltip';
import { SkinGlyph, useSkinComponents } from '../../skins/SkinProvider';
import { canMutateNetwork, useRuntimeStore, type NetworkTeam, type NetworkTeamNode } from '../../stores/runtimeStore';

export function AgentWorkspaceDetails({ team, node, iconOnly = false }: { team: AgentTeam | NetworkTeam; node: AgentTeamNode | NetworkTeamNode; iconOnly?: boolean }) {
  const { ActionContent } = useSkinComponents();
  const web = getWebApiOptional();
  const networkBusy = useRuntimeStore((state) => state.networkBusy);
  const displayName = 'displayName' in node ? node.displayName : node.handle || node.path;
  const workspace = node.workspace;
  const targetPath = 'projectPath' in team && typeof team.projectPath === 'string' ? team.projectPath : 'the project checkout on the host';
  const checkoutLabel = workspace && 'path' in workspace && typeof workspace.path === 'string' ? workspace.path
    : 'projectPath' in team && typeof team.projectPath === 'string' ? team.projectPath : 'Host-scoped checkout; path withheld';
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const savedReview = workspace?.review;
  const review = savedReview && (savedReview.targetNodeId === team.rootNodeId || savedReview.targetNodeId === undefined && node.parentNodeId === team.rootNodeId) ? savedReview : undefined;
  const reviewLabel = review ? 'Refresh review' : 'Review changes';
  const owned = workspace?.mode === 'worktree';
  const removed = workspace?.state === 'removed';
  const active = node.status === 'active' || node.status === 'creating' || node.status === 'closing';
  const unavailable = pending || active || networkBusy || Boolean(web && !canMutateNetwork(web, 'agent.control'));
  const targetNode = team.nodes.find((candidate) => candidate.id === team.rootNodeId);
  const targetLabel = targetNode ? 'displayName' in targetNode && typeof targetNode.displayName === 'string' ? targetNode.displayName : targetNode.handle : 'Main agent';
  const refreshReview = async () => {
    if (pendingRef.current || unavailable) return;
    const input = { teamId: team.id, target: node.id, operation: 'review' as const };
    if (web) {
      await useRuntimeStore.getState().runNetworkMutation(web, 'agent.control', (scope) => web.agentWorkspace(scope, input));
      return;
    }
    const origin = useRuntimeStore.getState().runtime;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    try {
      const state = await getFateApi().controlAgentTeam({ action: 'workspace', ...input, operationId: crypto.randomUUID() });
      const current = useRuntimeStore.getState().runtime;
      if (current.sessionId === origin.sessionId && current.project?.path === origin.project?.path) useRuntimeStore.getState().setRuntime(state);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Workspace review failed.');
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };
  const trigger = (
    <Dialog.Trigger asChild>
      <button ref={opener} type="button" className={`agent-workspace-trigger${iconOnly ? ' agent-workspace-trigger--icon' : ''}`} aria-label={`Workspace for ${displayName}`}>
        <SkinGlyph text={iconOnly ? 'git' : ''}><GitBranch size={13} aria-hidden="true" /></SkinGlyph>
        {!iconOnly ? <>
          <span>{owned ? removed ? 'Removed worktree' : 'Isolated worktree' : 'Shared workspace'}</span>
          {owned && workspace.branch ? <small title={workspace.branch}>{workspace.branch}</small> : null}
          <ArrowUpRight size={11} aria-hidden="true" />
        </> : null}
      </button>
    </Dialog.Trigger>
  );
  const workspaceTooltip = owned ? `${removed ? 'Removed worktree' : 'Worktree'} · ${checkoutLabel}` : 'Shared workspace';
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      {iconOnly ? <AppTooltip content={workspaceTooltip} align="end">{trigger}</AppTooltip> : trigger}
      <Dialog.Portal>
        <Dialog.Overlay className="agent-workspace-overlay" />
        <Dialog.Content className="agent-workspace-dialog" aria-describedby={undefined}
          {...panelDismissal(opener, () => setOpen(false))}>
          <header className="agent-workspace-dialog-header">
            <div><Dialog.Title>{displayName} workspace</Dialog.Title><span>{owned ? removed ? 'Removed worktree' : 'Isolated Git worktree' : 'Shared checkout'} · {node.status}</span></div>
            <Dialog.Close aria-label="Close workspace"><ActionContent text="close"><X size={16} /></ActionContent></Dialog.Close>
          </header>
          <div className="agent-workspace-body" role="region" aria-label={`${displayName} workspace`}>
            <dl className="agent-workspace-facts">
              <dt>Checkout</dt><dd><code>{checkoutLabel}</code></dd>
              {owned ? <><dt>Branch</dt><dd><code>{workspace.branch}</code></dd>
                {'baseCommit' in workspace ? <><dt>Base</dt><dd><code title={workspace.baseCommit}>{workspace.baseRef ?? 'HEAD'} · {workspace.baseCommit?.slice(0, 12)}</code></dd></> : null}
                <dt>Compared with</dt><dd><code>{targetPath}</code> · {targetLabel}</dd></> : null}
            </dl>
            <p>{owned ? 'Separate checkout, not a security sandbox. Full access reaches the host.' : 'Shares files with its parent.'}</p>
            {owned && !removed ? <>
              <div className="agent-workspace-actions">
                <button type="button" disabled={unavailable} aria-label={reviewLabel} onClick={() => void refreshReview()}><RefreshCw size={12} className={pending ? 'tool-spinner' : undefined} /><ActionContent text={reviewLabel.toLowerCase()}>{reviewLabel}</ActionContent></button>
              </div>
              {active ? <p>Review is available after this agent settles.</p> : null}
              {review ? <div className="agent-workspace-review">
                <strong>{review.truncated ? 'Partial preview' : review.dirty ? 'Uncommitted work' : `${review.commits.length} commit${review.commits.length === 1 ? '' : 's'} to review`}</strong>
                <dl className="agent-workspace-facts"><dt>Source HEAD</dt><dd><code>{review.sourceHead.slice(0, 12)}</code></dd><dt>Target HEAD</dt><dd><code>{review.targetBranch ?? 'Detached HEAD'} · {review.targetHead.slice(0, 12)}</code></dd></dl>
                {review.targetDirty ? <p className="agent-workspace-warning">The target checkout has uncommitted changes.</p> : null}
                {review.truncated ? <p className="agent-workspace-warning">Some changes are not shown in this preview.</p> : null}
                <pre aria-label="Workspace diff" tabIndex={0}>{review.diff || 'No text diff.'}</pre>
                {review.commits.length ? <ul className="agent-workspace-commits" aria-label="Workspace commits">{review.commits.map((commit) => <li key={commit.hash}>
                  <GitPullRequest size={12} aria-hidden="true" />
                  <span><code>{commit.hash.slice(0, 8)}</code> {commit.subject}</span>
                </li>)}</ul> : null}
              </div> : null}
            </> : null}
            {error ? <p className="agent-workspace-error" role="alert">{error}</p> : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
