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
