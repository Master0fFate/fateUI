import { SkinGlyph } from '../../skins/SkinProvider';
import { RefreshCw, Trash2 } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { restoreTriggerFocus } from '../../components/AppTooltip';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { SelectControl } from '../../components/SelectControl';
import { profileName, useExecutionHost } from '../../platform/executionHost';
import { useUiStore } from '../../stores/uiStore';
import { ConnectionFeedback } from './ConnectionFeedback';
import { ConnectionProfileEditor } from './ConnectionProfileEditor';
import { HostCommand } from './HostCommand';
import { PrivateHttpsProfileEditor } from './PrivateHttpsProfileEditor';

/** Keep focus on the next non-destructive action when the previous row disappears. */
function afterRemoval(panel: HTMLElement | null, index: number) {
  const rows = panel?.querySelectorAll<HTMLButtonElement>('.saved-host-row button:first-child');
  return panel?.querySelector<HTMLButtonElement>('.settings-host-retry') ?? rows?.[index] ?? rows?.[index - 1]
    ?? panel?.querySelector<HTMLButtonElement>('.settings-host-add') ?? null;
}

export function HostSettings() {
  const [deleting, setDeleting] = useState<{ id: string; name: string; index: number; button: HTMLButtonElement } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const retried = useRef(false);
  const host = useExecutionHost();
  const compact = useUiStore((state) => state.compactMode);
  const openSettingsSection = useUiStore((state) => state.openSettingsSection);
  useLayoutEffect(() => {
    if (!retried.current || refreshing) return;
    retried.current = false;
    const target = panelRef.current?.querySelector<HTMLButtonElement>('.settings-host-retry, [role="combobox"], .settings-host-add');
    restoreTriggerFocus(target);
    target?.scrollIntoView?.({ block: 'nearest' });
  }, [refreshing]);
  const panel = { className: 'settings-panel', role: 'tabpanel', id: 'settings-panel-hosts', 'aria-labelledby': 'settings-tab-hosts' } as const;
  if (!host) {
    return <div {...panel}><div className="settings-title"><div><h3>Execution host</h3><p>This client cannot select another execution host.</p></div></div></div>;
  }
  const { state, profiles, profilesFailed, busy, error } = host;
  const named = profiles.map((profile) => ({ profile, name: profileName(profile, profiles) }));
  const retry = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try { await host.reloadProfiles(); }
    catch { /* The list error stays visible. Never repeat the original mutation. */ }
    finally { retried.current = true; setRefreshing(false); }
  };
  const remove = async () => {
    if (!deleting || deletePending || busy || !host.api.deleteSshConnectionProfile) return;
    setDeletePending(true);
    setDeleteError(null);
    try {
      await host.api.deleteSshConnectionProfile(deleting.id);
      try { await host.reloadProfiles(deleting.id); }
      catch { /* Removal succeeded. Only the list needs a retry. */ }
      setDeleting(null);
    } catch { setDeleteError('Could not remove the saved host.'); }
    finally { setDeletePending(false); }
  };
  const listed = state?.kind === 'local' ? 'local' : profiles.find((profile) => profile.id === state?.profile?.id)?.id ?? '';
  return (
    <div {...panel} ref={panelRef}>
      <div className="settings-title"><div><h3>Execution host</h3></div></div>
      {error && <p className="settings-host-error" role="alert">{error}</p>}
      <div className="settings-group">
        <div className="settings-select-row">
          <div><strong>Active host</strong>
            {state?.kind === 'remote' && <small><ConnectionFeedback state={state} /></small>}
            {!state && <small>No local execution until a host is selected.</small>}
          </div>
          {profiles.length > 0 || state?.kind !== 'local'
            ? <SelectControl compact={compact} label="Execution host" className="settings-host-select" disabled={busy} value={listed}
              placeholder={`${state?.profile?.label ?? 'Selection unconfirmed'} — unavailable`}
              options={[{ value: 'local', label: 'This computer', detail: 'Local execution' },
                ...named.map(({ profile, name }) => ({ value: profile.id, label: name, detail: profile.transport === 'https' ? 'Private HTTPS' : 'SSH' }))]}
              // A change of host reloads the workbench. Ask Settings to open on this page again.
              onValueChange={(id) => { if (id && id !== listed) { openSettingsSection('hosts'); host.select(id); } }} />
            : <span className="settings-host-value">This computer</span>}
        </div>
        {state?.kind === 'remote' && <div className="settings-select-row">
          <div><strong>Connection</strong><small>Remote work may continue after disconnecting.</small></div>
          <div className="settings-host-actions">
            <button type="button" className="settings-inline-action" disabled={busy} onClick={host.connect}>Connect selected host</button>
            <button type="button" className="settings-inline-action" disabled={busy} onClick={host.disconnect}>Disconnect selected host</button>
          </div>
        </div>}
      </div>
      <div className="settings-title settings-title--spaced"><div><h3>Saved hosts</h3></div></div>
      {profilesFailed && <div className="settings-host-error" role="alert">
        Couldn’t refresh saved hosts
        <button type="button" className="icon-button settings-host-retry" aria-label="Retry saved hosts" title="Retry saved hosts"
          disabled={refreshing} aria-busy={refreshing} onClick={() => void retry()}>
          <SkinGlyph text="ref"><RefreshCw size={14} aria-hidden="true" /></SkinGlyph>
        </button>
      </div>}
      <div className="settings-group">
        {named.map(({ profile, name }, index) => <div className="settings-select-row saved-host-row" key={profile.id}>
          <div><strong>{name}</strong><small>{profile.transport === 'https' ? 'Private HTTPS' : 'SSH'}</small></div>
          <div className="settings-host-actions">
            <HostCommand profile={profile} name={name} />
            {state?.kind === 'remote' && state.profile?.id === profile.id ? <span className="settings-host-value" data-active="true">Active</span> : <>
              {profile.transport === 'https' ? <PrivateHttpsProfileEditor api={host.api} onSaved={() => host.reloadProfiles(profile.id)} replace={profile} displayName={name} />
                : <ConnectionProfileEditor api={host.api} onSaved={() => host.reloadProfiles(profile.id)} replace={profile} displayName={name} />}
              {host.api.deleteSshConnectionProfile && <button type="button" className="icon-button remove-host"
                aria-label={`Remove ${name}`} title={`Remove ${name}`} disabled={busy || deletePending}
                onClick={(event) => { setDeleteError(null); setDeleting({ id: profile.id, name, index, button: event.currentTarget }); }}>
                <SkinGlyph text="del"><Trash2 size={14} aria-hidden="true" /></SkinGlyph>
              </button>}
            </>}
          </div>
        </div>)}
        <div className="settings-select-row">
          <div><strong>{profiles.length > 0 ? 'Add another host' : profilesFailed ? 'Add host' : 'No saved hosts'}</strong></div>
          <div className="settings-host-actions">
            <ConnectionProfileEditor api={host.api} onSaved={host.reloadProfiles} triggerClassName="settings-inline-action settings-host-add" />
            <PrivateHttpsProfileEditor api={host.api} onSaved={host.reloadProfiles} />
          </div>
        </div>
      </div>
      {deleting && <ConfirmDialog title="Remove saved host?" message={`Remove ${deleting.name} from this computer?`}
        confirmLabel="Remove" returnFocusTo={deleting.button} fallbackFocusTo={() => afterRemoval(panelRef.current, deleting.index)}
        busy={deletePending} confirmDisabled={busy || state?.profile?.id === deleting.id} error={deleteError}
        onCancel={() => { setDeleting(null); setDeleteError(null); }} onConfirm={() => void remove()} />}
    </div>
  );
}
