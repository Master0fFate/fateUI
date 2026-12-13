import { EditorField, EditorStatus, serverArguments, useEditorValidation } from './EditorFields';
import { EditorSaveAction, type EditorProps } from './EditorSaveAction';
import { IconButton } from '../../components/IconButton';
import { Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { getDesktopApi } from '../../platform/api';
import { defaultLspServers, lspServerListSchema, type LspServerDefinition } from '../../../shared/contracts/lsp';
import { ipcErrorMessage } from '../../lib/ipcError';

type Draft = { name: string; enabled: boolean; extensions: string; command: string; args: string };

const draftFor = (server: LspServerDefinition): Draft => ({
  name: server.name, enabled: server.enabled, extensions: server.extensions.join(', '), command: server.command, args: JSON.stringify(server.args),
});

export function LspSettings(props: EditorProps) {
  const [saved, setSaved] = useState<Draft[]>([]);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [editing, setEditing] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    void getDesktopApi().getLspServers().then((servers) => {
      if (!active) return;
      setLoaded(true);
      const stored = servers.map(draftFor);
      setSaved(stored);
      setDrafts(stored);
    }).catch((error: unknown) => { if (active) setMessage(ipcErrorMessage(error, 'Language servers could not be loaded.')); });
    return () => { active = false; };
  }, []);
  const { errorFor, showError } = useEditorValidation(drafts, setEditing);
  const dirty = JSON.stringify(drafts) !== JSON.stringify(saved);
  const update = (index: number, patch: Partial<Draft>) => {
    setMessage('');
    setDrafts((current) => current.map((item, position) => position === index ? { ...item, ...patch } : item));
  };
  const add = () => {
    setMessage('');
    setEditing(drafts.length);
    setDrafts((items) => [...items, { name: '', enabled: true, extensions: '', command: '', args: '[]' }]);
  };
  const remove = (index: number) => {
    setMessage('');
    setEditing(null);
    setDrafts((items) => items.filter((_, position) => position !== index));
  };
  const save = async () => {
    if (!loaded || saving || !dirty) return;
    setMessage('');
    const result = lspServerListSchema.safeParse(drafts.map((draft) => ({
      name: draft.name.trim(), enabled: draft.enabled, command: draft.command.trim(), args: serverArguments(draft.args),
      extensions: draft.extensions.split(',').map((item) => item.trim()).filter(Boolean),
    })));
    if (!result.success) return showError(result.error.issues, setMessage);
    setSaving(true);
    try {
      const stored = (await getDesktopApi().setLspServers(result.data)).map(draftFor);
      setSaved(stored);
      setDrafts(stored);
      setEditing(null);
      setMessage('Saved. Reopen the project to use the new server list.');
    } catch (error) {
      setMessage(ipcErrorMessage(error, 'Language servers could not be saved.'));
    } finally { setSaving(false); }
  };
  return (
    <div className="settings-panel" role="tabpanel" id="settings-panel-code" aria-labelledby="settings-tab-code">
      <div className="settings-title">
        <div><h3>Code Intelligence</h3><p>Language servers start on demand from PATH or node_modules/.bin.</p></div>
        <button type="button" className="settings-providers-add" disabled={!loaded || saving} onClick={add}><Plus size={13} aria-hidden="true" /> Add server</button>
      </div>
      {drafts.map((draft, index) => (
        <fieldset className="settings-card settings-editor-row" disabled={saving} key={index} aria-label={`Language server ${index + 1}`}>
          <label className="settings-toggle settings-card-head">
            <div><strong>{draft.name || `Server ${index + 1}`}</strong><small>{draft.extensions || 'No extensions'}</small></div>
            <input type="checkbox" aria-label={`Enable language server ${index + 1}`} checked={draft.enabled} onChange={(event) => update(index, { enabled: event.target.checked })} />
            <span aria-hidden="true" />
          </label>
          {editing === index && <div className="settings-card-grid">
            <EditorField label="Name" issue={errorFor(index, 'name')} autoFocus aria-label={`Language server ${index + 1} name`} value={draft.name} onChange={(event) => update(index, { name: event.target.value })} placeholder="typescript" />
            <EditorField label="File extensions" issue={errorFor(index, 'extensions')} aria-label={`Language server ${index + 1} extensions`} value={draft.extensions} onChange={(event) => update(index, { extensions: event.target.value })} placeholder=".ts, .tsx" />
            <EditorField label="Command" issue={errorFor(index, 'command')} aria-label={`Language server ${index + 1} command`} value={draft.command} onChange={(event) => update(index, { command: event.target.value })} placeholder="typescript-language-server" />
            <EditorField label="Arguments (JSON array)" issue={errorFor(index, 'args')} aria-label={`Language server ${index + 1} arguments`} value={draft.args} onChange={(event) => update(index, { args: event.target.value })} placeholder='["--stdio"]' />
          </div>}
          <div className="settings-card-actions settings-editor-actions">
            <IconButton label={`Edit ${draft.name || 'language server'}`} terminalLabel="edit" aria-expanded={editing === index} onClick={() => setEditing(editing === index ? null : index)}><Pencil size={14} aria-hidden="true" /></IconButton>
            <IconButton label={`Remove ${draft.name || 'language server'}`} terminalLabel="remove" onClick={() => remove(index)}><Trash2 size={14} aria-hidden="true" /></IconButton>
          </div>
        </fieldset>
      ))}
      <EditorSaveAction {...props} editor="code" dirty={dirty} saving={saving} save={save} />
      <div className="settings-card-actions settings-card-actions--panel">
        <button type="button" className="settings-providers-add" disabled={!loaded || saving} onClick={() => { setEditing(null); setDrafts(defaultLspServers.map(draftFor)); }}><RotateCcw size={12} aria-hidden="true" /> Defaults</button>
        <EditorStatus message={message} />
      </div>
    </div>
  );
}
