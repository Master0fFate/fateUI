import { getDesktopApi, getDesktopApiOptional } from '../../platform/api';
import { useState } from 'react';
import type { AppSettings } from '../../../shared/contracts/ipc';
import { builtInSkinName, type SkinCatalog } from '../../../shared/skins';
import { InlineConfirm } from '../../components/InlineConfirm';
import { IconButton } from '../../components/IconButton';
import { Download, FolderOpen, RefreshCw, Trash2 } from 'lucide-react';

export interface RemovedSkin { id: string; settings: AppSettings }
interface Props {
  catalog: SkinCatalog;
  selectedId: string;
  disabled: boolean;
  onSelect: (id: string) => void;
  onNotice: (title: string, message?: string) => void;
  onCatalog: (catalog: SkinCatalog, removed?: RemovedSkin) => Promise<void>;
}

export function SkinPackSettings({ catalog, selectedId, disabled, onSelect, onCatalog, onNotice }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const available = typeof getDesktopApiOptional()?.importSkinPack === 'function';
  const perform = async (operation: () => Promise<void>) => {
    if (busy || disabled) return;
    setBusy(true); setError(null);
    try { await operation(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'The skin pack operation failed.'); }
    finally { setBusy(false); }
  };
  const packs = catalog.skins.filter((skin) => skin.origin === 'pack');
  return <section aria-label="Installed skin packs">
    <div className="skin-pack-actions">
      <button className="settings-inline-action" type="button" disabled={!available || disabled || busy} onClick={() => void perform(async () => {
        const result = await getDesktopApi().importSkinPack();
        if (!result) return;
        await onCatalog(result.catalog);
        onNotice('Skin imported');
      })}>Import skin folder</button>
      <IconButton label="Open skins folder" type="button" disabled={!available || disabled || busy} onClick={() => void perform(async () => { await getDesktopApi().openSkinsFolder(); })}><FolderOpen size={15} aria-hidden="true" /></IconButton>
      <IconButton label="Refresh packs" type="button" disabled={!available || disabled || busy} onClick={() => void perform(async () => { await onCatalog(await getDesktopApi().getSkins()); })}><RefreshCw size={14} aria-hidden="true" /></IconButton>
    </div>
    <details className="workspace-preference-details">
      <summary>Skin sources</summary>
      {catalog.storagePath && <code className="skin-pack-storage">{catalog.storagePath}</code>}
      <p>Imports and removals take effect immediately. Project Pi themes load after you trust the project.</p>
    </details>
    {packs.map((skin) => <div className="skin-pack-row" key={skin.id}>
      <strong>{skin.name}</strong><small>{skin.version} · {builtInSkinName(skin.base)}</small>
      <p>{skin.description}</p>
      <div className="skin-pack-actions">
        <button className="settings-inline-action" type="button" disabled={disabled || busy || selectedId === skin.id} onClick={() => { setError(null); onSelect(skin.id); }}>Preview {skin.name}</button>
        <IconButton label={`Export ${skin.name}`} terminalLabel="export" type="button" disabled={disabled || busy} onClick={() => void perform(async () => {
          const result = await getDesktopApi().exportSkinPack(skin.id);
          if (result) onNotice('Skin exported', `Exported to ${result.path}`);
        })}><Download size={15} aria-hidden="true" /></IconButton>
        <IconButton label={`Remove ${skin.name}`} terminalLabel="remove" type="button" disabled={disabled || busy} onClick={() => setRemoveId(skin.id)}><Trash2 size={15} aria-hidden="true" /></IconButton>
      </div>
      {removeId === skin.id && <InlineConfirm title={`Remove ${skin.name}?`} message="Deletes this installed pack folder. Active users of this pack return to Default; its palette returns to the default palette if selected." confirmLabel="Remove skin pack" busy={busy} onCancel={() => setRemoveId(null)} onConfirm={() => void perform(async () => {
        const result = await getDesktopApi().removeSkinPack(skin.id);
        await onCatalog(result.catalog, { id: skin.id, settings: result.settings });
        setRemoveId(null); onNotice('Skin pack removed');
      })} />}
    </div>)}
    {catalog.diagnostics.map((diagnostic) => <p className="skin-pack-warning" key={diagnostic}>{diagnostic}</p>)}
    {error && <p className="settings-error" role="alert">{error}</p>}
  </section>;
}
