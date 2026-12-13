import path from 'node:path';
import type { AgentTeam, AgentTeamNode } from '../../../shared/contracts/multiAgent';
import type { OwnedWorkspace } from '../../git/AgentWorkspaceGitService';
import type { AgentTeamRuntime } from './AgentTeamTypes';

export function generatedAgentBranch(node: AgentTeamNode): string {
  return `fate/agent/${node.handle}-${node.id.slice(-8)}`;
}

export function ownedWorkspace(team: AgentTeam, node: AgentTeamNode): OwnedWorkspace | undefined {
  const checkout = node.workspace;
  if (!node.depth || checkout?.mode !== 'worktree' || checkout.state !== 'ready'
    || !checkout.branch || !checkout.baseCommit || !checkout.commonDirectory) return;
  return {
    path: checkout.path, parentPath: checkout.parentPath, branch: checkout.branch,
    commonDirectory: checkout.commonDirectory, baseCommit: checkout.baseCommit,
    owner: `${team.rootSessionId}/${team.id}/${node.id}`,
    generatedBranch: checkout.branch === generatedAgentBranch(node),
    ...(checkout.integratedHead ? { integratedHead: checkout.integratedHead } : {}),
  };
}

/** A terminal status alone is not a handoff. Require a completed task and
 * acknowledged report for each child. A retained parent keeps its context. */
export function finishedAgents(runtime: AgentTeamRuntime, busy: (node: AgentTeamNode) => boolean, through = Infinity): AgentTeamNode[] {
  const { nodes, tasks, envelopes, state } = runtime;
  if (state.status !== 'active' && state.status !== 'closed' && state.status !== 'restored-interrupted') return [];
  const keep = new Set<string>();
  for (const envelope of envelopes.values()) {
    if (envelope.state !== 'queued' && envelope.state !== 'dispatching'
      && Math.max(envelope.createdAt, envelope.deliveredAt ?? 0) <= through) continue;
    keep.add(envelope.authorNodeId);
    keep.add(envelope.recipientNodeId);
  }
  for (const [waiter, waitingFor] of runtime.waitEdges) {
    if (waitingFor.size) keep.add(waiter);
    for (const target of waitingFor) keep.add(target);
  }
  const eligible = new Set([state.rootNodeId]);
  const order = [...nodes.values()].filter(node => node.depth > 0).sort((a, b) => a.depth - b.depth);
  for (const node of order) {
    if (!node.parentNodeId || !eligible.has(node.parentNodeId) || keep.has(node.id) || busy(node)) continue;
    if (node.status !== 'closed' && (node.status !== 'ready' || node.idleReleaseMs || node.idleReleaseAt || node.lastError)) continue;
    const task = node.currentTaskId ? tasks.get(node.currentTaskId) : undefined;
    if (!task || task.assigneeNodeId !== node.id || task.status !== 'completed' || task.error || task.resultTransportError) continue;
    if (through !== Infinity && (!task.endedAt || task.endedAt > through || node.updatedAt > through)) continue;
    const result = task.resultEnvelopeId ? envelopes.get(task.resultEnvelopeId) : undefined;
    if (!result || result.kind !== 'FINAL_ANSWER' || result.authorNodeId !== node.id || result.taskId !== task.id
      || result.recipientNodeId !== task.requesterNodeId || (result.state !== 'delivered' && result.state !== 'consumed')) continue;
    eligible.add(node.id);
  }
  // An ancestor cannot be removed while a standby, interrupted or otherwise
  // protected descendant still needs it. Return deepest first for nested Git.
  order.reverse();
  for (const node of order) if (!eligible.has(node.id) && node.parentNodeId) eligible.delete(node.parentNodeId);
  return order.filter(node => eligible.has(node.id));
}

/** The session log is a hint, never permission to act on an arbitrary path.
 * Rebuild the parent chain from the selected project, then let Git validate
 * each linked checkout, its owner hash, registration, ref and common directory. */
export function savedWorkspaces(team: AgentTeam, rootSessionId: string, projectPath: string): OwnedWorkspace[] {
  if (team.rootSessionId !== rootSessionId || path.normalize(team.projectPath) !== projectPath) return [];
  if (new Set(team.nodes.map(node => node.id)).size !== team.nodes.length) return [];
  const root = team.nodes.find(node => node.id === team.rootNodeId);
  if (!root || root.depth !== 0 || root.parentNodeId !== null) return [];
  const parents = new Map([[root.id, { path: projectPath, depth: 0 }]]);
  const found: OwnedWorkspace[] = [];
  for (const node of [...team.nodes].sort((a, b) => a.depth - b.depth)) {
    const parent = node.parentNodeId ? parents.get(node.parentNodeId) : undefined;
    if (!parent || parent.depth + 1 !== node.depth) continue;
    const checkout = node.workspace;
    if (checkout && (checkout.state !== 'ready' || checkout.parentPath !== parent.path)) continue;
    if (!checkout || checkout.mode === 'shared') {
      if (!checkout || checkout.path === parent.path) parents.set(node.id, { path: parent.path, depth: node.depth });
      continue;
    }
    const binding = ownedWorkspace(team, node);
    if (!binding) continue;
    found.push(binding);
    parents.set(node.id, { path: binding.path, depth: node.depth });
  }
  return found;
}
