import { Play, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { IconButton } from '../../components/IconButton';
import { canContinuePersistence, type PersistenceIssue } from '../../../shared/contracts/persistence';

const issueText: Record<PersistenceIssue, string> = {
  interrupted: 'Interrupted', aborted: 'Interrupted', provider: 'Provider error', tool: 'Tool failed',
  check: 'Check incomplete', evidence: 'Evidence missing', retry: 'Tool failed', stalled: 'No progress', empty: 'Empty reply',
};

/** Appears only when a run could not continue on its own. */
export function InterruptedRun({ status, issue, disabled, onAction }: {
  status: string; issue?: PersistenceIssue | undefined; disabled: boolean; onAction: (action: 'resume' | 'cancel') => Promise<void>;
}) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  if (!canContinuePersistence(status)) return null;
  const act = async (action: 'resume' | 'cancel') => {
    if (pending.current || disabled) return;
    pending.current = true;
    setBusy(true);
    try { await onAction(action); }
    finally { pending.current = false; setBusy(false); }
  };
  const label = status === 'blocked' ? (issue ? issueText[issue] : 'Waiting for input') : status === 'failed' ? 'Interrupted'
    : status === 'budget-limited' || status === 'usage-limited' ? 'Limit reached' : 'Paused';
  return <div className="interrupted-run" role="group" aria-label="Persistence">
    <span role="status">Persistence · {label}</span>
    <IconButton type="button" label="Resume Persistence" terminalLabel="resume" disabled={disabled || busy}
      onClick={() => void act('resume')}><Play size={14} /></IconButton>
    <IconButton type="button" label="Stop Persistence" terminalLabel="stop" disabled={disabled || busy}
      onClick={() => void act('cancel')}><X size={15} /></IconButton>
  </div>;
}
