import { canContinuePersistence, type PersistenceIssue, type PersistenceView } from '../../../shared/contracts/persistence';

// Only fixed labels belong in the model control. Raw tool and provider
// errors can contain private paths, credentials or instructions.
const labels: Record<PersistenceIssue, string> = {
  interrupted: 'Interrupted', aborted: 'Interrupted', provider: 'Provider error', tool: 'Tool failed',
  limit: 'Output limit', poll: 'No progress',
  check: 'Check incomplete', evidence: 'Evidence missing', retry: 'Tool failed', stalled: 'No progress',
  empty: 'Empty reply', shell: 'Shell unavailable', snapshot: 'Files unavailable', access: 'Access changed',
  workspace: 'Files changed', child: 'Agent interrupted', idle: 'Interrupted', save: 'Save failed',
};

export function idleRunLabel(run: { status: string; issue?: PersistenceView['issue'] } | null | undefined) {
  if (!run || !canContinuePersistence(run.status)) return undefined;
  if (run.issue) return labels[run.issue];
  switch (run.status) {
    case 'paused': return 'Paused';
    case 'failed': return 'Interrupted';
    case 'usage-limited': return 'Usage limit';
    case 'budget-limited': return 'Budget limit';
    default: return 'Blocked';
  }
}
