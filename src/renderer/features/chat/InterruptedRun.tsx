import { Play, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { IconButton } from '../../components/IconButton';
import { canContinuePersistence } from '../../../shared/contracts/persistence';

/** Appears only when a run could not continue on its own. */
export function InterruptedRun({ status, disabled, onAction }: {
  status: string; disabled: boolean; onAction: (action: 'resume' | 'cancel') => Promise<void>;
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
  const label = status === 'blocked' ? 'Waiting for input' : status === 'failed' ? 'Interrupted'
    : status === 'budget-limited' || status === 'usage-limited' ? 'Limit reached' : 'Paused';
  return <div className="interrupted-run" role="group" aria-label="Persistence">
    <span role="status">Persistence · {label}</span>
    <IconButton type="button" label="Resume Persistence" terminalLabel="resume" disabled={disabled || busy}
      onClick={() => void act('resume')}><Play size={14} /></IconButton>
    <IconButton type="button" label="Stop Persistence" terminalLabel="stop" disabled={disabled || busy}
      onClick={() => void act('cancel')}><X size={15} /></IconButton>
  </div>;
}
