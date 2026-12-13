import { CornerDownRight, Pencil, Trash2, Zap } from 'lucide-react';
import { IconButton } from '../../components/IconButton';
import { getWebApiOptional } from '../../platform/api';
import { canMutateNetwork, currentNetworkScope, useRuntimeStore } from '../../stores/runtimeStore';

export function NetworkQueue({ draftOccupied, onEdit }: {
  draftOccupied: boolean;
  onEdit: (id: string, text: string) => void;
}) {
  const web = getWebApiOptional();
  const views = useRuntimeStore((state) => state.networkViews);
  const phase = useRuntimeStore((state) => state.phase);
  useRuntimeStore((state) => state.networkBusy);
  if (!web) return null;
  const view = views.queue;
  const scope = currentNetworkScope();
  if (phase !== 'observing' || !scope || views.scopeKey !== scope.key || view.status !== 'ready') {
    if (phase === 'synchronizing' || phase === 'observing' && view.status === 'loading') return null;
    return <p className="host-queue" role="status">{phase === 'observing' ? 'Queue unconfirmed' : 'Queue stale · host work may continue'}</p>;
  }
  const rows = [...view.value.items.map((row) => ({ ...row, state: 'Pending' })),
    ...view.value.held.map((row) => ({ ...row, state: 'Held' })),
    ...view.value.recovered.map((row) => ({ ...row, state: 'Recovered' }))];
  if (!rows.length) return null;

  const allowed = canMutateNetwork(web, 'queue.control');
  const act = (id: string, action: 'cancel' | 'steer' | 'followUp') => {
    if (currentNetworkScope()?.key !== scope.key) return;
    void useRuntimeStore.getState().runNetworkMutation(web, 'queue.control', (workspace) => web.mutateQueue(workspace, { id, action }));
  };
  return <section className="host-queue" aria-label="Host queue"><ol>{rows.map((row) => {
    const steer = row.behavior === 'steer';
    const omitted = row.mediaOmitted || row.contextOmitted;
    const blocked = omitted ? 'Attachments or context unavailable' : draftOccupied ? 'Finish or clear your draft first' : null;
    return <li key={row.id}>
      <div className="host-queue-text">
        <strong>{row.state} · {steer ? 'Steering' : 'Follow-up'}</strong>
        <p>{row.text}</p>
        {omitted && <small>Attachments or context omitted</small>}
      </div>
      {row.state !== 'Recovered' && <IconButton type="button" label={steer ? 'Switch to follow-up' : 'Switch to steering'}
        terminalLabel={steer ? 'follow' : 'steer'} disabled={!allowed} onClick={() => act(row.id, steer ? 'followUp' : 'steer')}>
        {steer ? <CornerDownRight size={14} /> : <Zap size={14} />}
      </IconButton>}
      <IconButton type="button" label={blocked ?? 'Edit queued text'} aria-label="Edit queued text" terminalLabel="edit"
        disabled={!allowed || Boolean(blocked)} onClick={() => {
          if (!blocked && currentNetworkScope()?.key === scope.key) onEdit(row.id, row.text);
        }}><Pencil size={14} /></IconButton>
      <IconButton type="button" label="Remove queued item" terminalLabel="remove" disabled={!allowed}
        onClick={() => act(row.id, 'cancel')}><Trash2 size={14} /></IconButton>
    </li>;
  })}</ol></section>;
}
