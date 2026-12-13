import { RefreshCw } from 'lucide-react';
import type { ReadView } from '../stores/runtimeStore';
import { IconButton } from './IconButton';

/** Present a missing host result without implying the list is empty. */
export function HostReadStatus({ label, status, retry }: {
  label: string;
  status: Exclude<ReadView<unknown>['status'], 'ready'>;
  retry?: () => void;
}) {
  if (status === 'loading') return <p className="host-read-status" role="status">Loading {label}…</p>;
  if (status === 'unavailable') return <p className="host-read-status" role="status">{label[0]?.toUpperCase()}{label.slice(1)} unavailable</p>;
  return <div className="host-read-status" role="alert">
    Couldn’t load {label}
    {retry && <IconButton type="button" label={`Retry ${label}`} terminalLabel="retry" onClick={retry}><RefreshCw size={14} /></IconButton>}
  </div>;
}
