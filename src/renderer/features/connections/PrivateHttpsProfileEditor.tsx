import { SkinGlyph } from '../../skins/SkinProvider';
import * as Dialog from '@radix-ui/react-dialog';
import { Plus, Replace } from 'lucide-react';
import { useRef, useState } from 'react';
import { savePrivateHttpsProfileSchema } from '../../../shared/contracts/connectionEditor';
import type { ConnectionProfile, DesktopConnectionApi } from '../../../shared/contracts/connections';

type EditorApi = Pick<DesktopConnectionApi, 'pickConnectionCredential' | 'savePrivateHttpsConnectionProfile'>;
export function PrivateHttpsProfileEditor({ api, onSaved, replace, displayName }: {
  api: EditorApi; onSaved: () => Promise<void>; replace?: ConnectionProfile; displayName?: string;
}) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false), [selectionId, setSelectionId] = useState<string | null>(null);
  const [label, setLabel] = useState(replace?.label ?? ''), [baseUrl, setBaseUrl] = useState('');
  const [hostId, setHostId] = useState(replace?.hostId ?? ''), [workspaceId, setWorkspaceId] = useState('');
  const [generation, setGeneration] = useState('');
  const pending = useRef(false), savedRef = useRef(false);
  if (!api.pickConnectionCredential || !api.savePrivateHttpsConnectionProfile) return null;
  const locked = busy || saved;
  const parsed = savePrivateHttpsProfileSchema.safeParse({ label: label.trim(), hostId, baseUrl,
    workspacePins: [{ workspaceId, workspaceGeneration: /^\d+$/u.test(generation) ? Number(generation) : Number.NaN }],
    selectionId, ...(replace ? { replaceProfileId: replace.id } : {}) });
  const changeOpen = (next: boolean) => {
    if (pending.current) return;
    setOpen(next); setError(null); setSelectionId(null); setSaved(false); savedRef.current = false;
  };
  const act = async (action: () => Promise<void>, failure: string) => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(null);
    try { await action(); }
    catch { setError(savedRef.current ? 'Host profile saved, but the list could not be refreshed. Retry refresh.' : failure); }
    finally { pending.current = false; setBusy(false); }
  };
  const refresh = async () => { await onSaved(); setOpen(false); };
  return <Dialog.Root open={open} onOpenChange={changeOpen}>
    <Dialog.Trigger asChild><button type="button" className={replace ? 'icon-button' : 'settings-inline-action'}
      title={replace ? `Replace ${displayName ?? replace.label}` : undefined}
      aria-label={replace ? `Replace ${displayName ?? replace.label}` : 'Add private HTTPS host'}>
      {replace ? <SkinGlyph text="set"><Replace size={15} aria-hidden="true" /></SkinGlyph> : <><SkinGlyph text="+"><Plus size={13} aria-hidden="true" /></SkinGlyph>Add private HTTPS host</>}
    </button></Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="dialog-overlay ssh-profile-overlay" />
      <Dialog.Content className="agent-workspace-dialog ssh-profile-dialog" aria-busy={busy}
        onEscapeKeyDown={(event) => { if (pending.current) event.preventDefault(); }}
        onInteractOutside={(event) => { if (pending.current) event.preventDefault(); }}>
        <header className="agent-workspace-dialog-header ssh-profile-header">
          <div><Dialog.Title>{replace ? 'Replace private HTTPS host' : 'Add private HTTPS host'}</Dialog.Title>
            <Dialog.Description>Connect to a Fate server already shared through private Tailscale Serve.</Dialog.Description></div>
        </header>
        <form className="ssh-profile-form" noValidate onSubmit={(event) => {
          event.preventDefault();
          if (!parsed.success || savedRef.current || pending.current) return;
          void act(async () => {
            setSelectionId(null);
            if (!await api.savePrivateHttpsConnectionProfile!(parsed.data)) return;
            savedRef.current = true; setSaved(true); await refresh();
          }, 'Profile was not saved. Check the destination and choose the client file again.');
        }}>
          <div className="ssh-profile-cards">
            <section className="ssh-profile-card ssh-profile-card--wide">
              <label className="ssh-profile-field">Host label
                <input value={label} maxLength={128} disabled={locked} onChange={(event) => setLabel(event.target.value)} />
              </label>
              <label className="ssh-profile-field">Private HTTPS address
                <input value={baseUrl} maxLength={142} disabled={locked} spellCheck={false} autoComplete="off"
                  placeholder="https://node.tailnet.ts.net" onChange={(event) => setBaseUrl(event.target.value)} />
                <small>Use the exact lowercase HTTPS address, without a port, path, or trailing slash.</small>
              </label>
              <label className="ssh-profile-field">Verified server ID
                <input className="ssh-profile-id" value={hostId} maxLength={36} disabled={locked} spellCheck={false}
                  placeholder="Server UUID" onChange={(event) => setHostId(event.target.value)} />
              </label>
              <div className="ssh-profile-endpoint-fields">
                <label className="ssh-profile-field">Workspace ID
                  <input className="ssh-profile-id" value={workspaceId} maxLength={36} disabled={locked} spellCheck={false}
                    placeholder="Workspace UUID" onChange={(event) => setWorkspaceId(event.target.value)} />
                </label>
                <label className="ssh-profile-field">Workspace generation
                  <input inputMode="numeric" value={generation} maxLength={16} disabled={locked} onChange={(event) => setGeneration(event.target.value)} />
                </label>
              </div>
            </section>
            <section className="ssh-profile-card ssh-profile-card--wide">
              <p className="ssh-profile-note">Choose a private Fate client file issued for this workspace. The file stays in place. Review the destination in the native confirmation before saving.</p>
              <button className="ssh-profile-secondary" type="button" disabled={locked} onClick={() => void act(async () => {
                setSelectionId(null);
                setSelectionId((await api.pickConnectionCredential!())?.selectionId ?? null);
              }, 'Choose a private Fate client file issued by the execution host.')}>Choose private client credential</button>
              {selectionId && <small role="status">Private client file selected</small>}
            </section>
          </div>
          <footer className="ssh-profile-footer">
            <div className="ssh-profile-feedback" aria-live="polite">{error ? <p className="ssh-profile-error" role="alert">{error}</p>
              : <p>{busy ? 'Waiting for the current action…' : 'Saving does not connect or start work.'}</p>}</div>
            <div className="agent-workspace-actions">
              <button type="button" disabled={busy} onClick={() => changeOpen(false)}>{saved ? 'Close' : 'Cancel'}</button>
              {saved ? <button className="agent-workspace-primary" type="button" disabled={busy}
                onClick={() => void act(refresh, '')}>Retry refresh</button>
                : <button className="agent-workspace-primary" type="submit" disabled={busy || !parsed.success}>Review and save</button>}
            </div>
          </footer>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
