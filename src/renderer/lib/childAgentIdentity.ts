import type { SubagentWorkflow, SubagentWorkflowNode } from '../../shared/contracts/ipc';
import { normalizeSubagentHandle, sanitizeSubagentDisplayName } from '../../shared/subagentIdentity';

interface ChildAgentIdentity {
  displayName?: string | undefined;
  handle?: string | undefined;
}

export function childAgentHandle(agent: ChildAgentIdentity): string | null {
  return agent.handle ? normalizeSubagentHandle(agent.handle) : null;
}

export function childAgentDisplayName(agent: ChildAgentIdentity): string {
  const name = sanitizeSubagentDisplayName(agent.displayName ?? '');
  if (name) return name;
  const handle = childAgentHandle(agent);
  return handle ? `@${handle}` : 'Child agent';
}

// A completed workflow can outlive every child that produced its results.
// Real sessions are listed separately. Preserve the graph during a pause
// and unresolved steps even if no live session has been created for them.
export function showScheduledChild(batch: SubagentWorkflow, node: SubagentWorkflowNode): boolean {
  return !node.released && (node.status !== 'completed' || !node.runId
    || batch.status === 'running' || batch.status === 'paused');
}
