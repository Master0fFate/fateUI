import { EditorField, EditorStatus, useEditorValidation } from './EditorFields';
import { EditorSaveAction, type EditorProps } from './EditorSaveAction';
import { IconButton } from '../../components/IconButton';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { SelectControl } from '../../components/SelectControl';
import { getDesktopApi } from '../../platform/api';
import { HOOK_TIMEOUT_DEFAULT_SECONDS, hookEvents, hookListSchema, type HookDefinition, type HookEvent } from '../../../shared/contracts/hooks';
import { ipcErrorMessage } from '../../lib/ipcError';
import { useUiStore } from '../../stores/uiStore';

type Draft = { name: string; enabled: boolean; event: HookEvent; matcher: string; command: string; timeoutSeconds: string };

const draftFor = (hook: HookDefinition): Draft => ({
  name: hook.name, enabled: hook.enabled, event: hook.event, matcher: hook.matcher ?? '', command: hook.command, timeoutSeconds: String(hook.timeoutSeconds),
});

const EVENT_LABEL: Record<HookEvent, string> = {
  PreToolUse: 'Before tool',
  PostToolUse: 'After tool',
  Stop: 'Agent stop',
  SessionStart: 'Session start',
};

const EVENT_HINT: Record<HookEvent, string> = {
  PreToolUse: 'Exit 2 blocks the call.',
  PostToolUse: 'Exit 2 adds stderr to the result.',
  Stop: 'Exit 2 sends stderr back as a follow-up.',
  SessionStart: 'stdout becomes first-turn context.',
};

const EVENT_OPTIONS = hookEvents.map((name) => ({ value: name, label: EVENT_LABEL[name], detail: EVENT_HINT[name] }));

export function HookSettings(props: EditorProps) {
  const compact = useUiStore((state) => state.compactMode);
  const [saved, setSaved] = useState<Draft[]>([]);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [editing, setEditing] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    void getDesktopApi().getHooks().then((hooks) => {
      if (!active) return;
      const stored = hooks.map(draftFor);
      setSaved(stored);
      setDrafts(stored);
      setLoaded(true);
    }).catch((error: unknown) => { if (active) setMessage(ipcErrorMessage(error, 'Hooks could not be loaded.')); });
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
    setDrafts((items) => [...items, { name: '', enabled: true, event: 'PostToolUse', matcher: '', command: '', timeoutSeconds: String(HOOK_TIMEOUT_DEFAULT_SECONDS) }]);
  };
  const remove = (index: number) => {
    setMessage('');
    setEditing(null);
    setDrafts((items) => items.filter((_, position) => position !== index));
  };
  const save = async () => {
    if (!loaded || saving || !dirty) return;
    setMessage('');
    const result = hookListSchema.safeParse(drafts.map((draft) => {
      const matchTools = draft.event === 'PreToolUse' || draft.event === 'PostToolUse';
      const matcher = matchTools && draft.matcher.trim();
      return {
        name: draft.name.trim(), enabled: draft.enabled, event: draft.event, command: draft.command.trim(),
        timeoutSeconds: Number(draft.timeoutSeconds), ...(matcher ? { matcher } : {}),
      };
    }));
    if (!result.success) return showError(result.error.issues, setMessage);
    setSaving(true);
    try {
      const stored = (await getDesktopApi().setHooks(result.data)).map(draftFor);
      setSaved(stored);
      setDrafts(stored);
      setEditing(null);
      setMessage('Saved. Reopen the project to load the new hooks.');
    } catch (error) {
      setMessage(ipcErrorMessage(error, 'Hooks could not be saved.'));
    } finally { setSaving(false); }
  };
  return (
    <div className="settings-panel" role="tabpanel" id="settings-panel-hooks" aria-labelledby="settings-tab-hooks">
      <div className="settings-title">
        <div><h3>Hooks</h3><p>Shell commands run as you for every agent. Events arrive as JSON on stdin.</p></div>
        <button type="button" className="settings-providers-add" disabled={!loaded || saving} onClick={add}><Plus size={13} aria-hidden="true" /> Add hook</button>
      </div>
      {loaded && drafts.length === 0 && <p className="settings-empty">No hooks yet.</p>}
      {drafts.map((draft, index) => (
        <fieldset className="settings-card settings-editor-row" disabled={saving} key={index} aria-label={`Hook ${index + 1}`}>
          <label className="settings-toggle settings-card-head">
            <div><strong>{draft.name || `Hook ${index + 1}`}</strong><small>{EVENT_LABEL[draft.event]} · {EVENT_HINT[draft.event]}</small></div>
            <input type="checkbox" aria-label={`Enable hook ${index + 1}`} checked={draft.enabled} onChange={(event) => update(index, { enabled: event.target.checked })} />
            <span aria-hidden="true" />
          </label>
          {editing === index && <div className="settings-card-grid">
            <EditorField label="Name" issue={errorFor(index, 'name')} autoFocus aria-label={`Hook ${index + 1} name`} value={draft.name} onChange={(event) => update(index, { name: event.target.value })} placeholder="format" />
            <div className="settings-input-row"><span>Event</span><SelectControl compact={compact} label={`Hook ${index + 1} event`} value={draft.event} options={EVENT_OPTIONS} onValueChange={(event) => update(index, { event: event as HookEvent })} /></div>
            {(draft.event === 'PreToolUse' || draft.event === 'PostToolUse') && <EditorField label="Tool matcher (regex)" issue={errorFor(index, 'matcher')} aria-label={`Hook ${index + 1} matcher`} value={draft.matcher} onChange={(event) => update(index, { matcher: event.target.value })} placeholder="^(write|edit)$" />}
            <EditorField label="Timeout (seconds)" issue={errorFor(index, 'timeoutSeconds')} aria-label={`Hook ${index + 1} timeout`} inputMode="numeric" value={draft.timeoutSeconds} onChange={(event) => update(index, { timeoutSeconds: event.target.value })} />
            <EditorField label="Command" issue={errorFor(index, 'command')} wide aria-label={`Hook ${index + 1} command`} value={draft.command} onChange={(event) => update(index, { command: event.target.value })} placeholder="jq -r .toolInput.path | xargs pnpm exec prettier --write" />
          </div>}
          <div className="settings-card-actions settings-editor-actions">
            <IconButton label={`Edit ${draft.name || 'hook'}`} terminalLabel="edit" aria-expanded={editing === index} onClick={() => setEditing(editing === index ? null : index)}><Pencil size={14} aria-hidden="true" /></IconButton>
            <IconButton label={`Remove ${draft.name || 'hook'}`} terminalLabel="remove" onClick={() => remove(index)}><Trash2 size={14} aria-hidden="true" /></IconButton>
          </div>
        </fieldset>
      ))}
      <EditorSaveAction {...props} editor="hooks" dirty={dirty} saving={saving} save={save} />
      {message && <div className="settings-card-actions settings-card-actions--panel">
        <EditorStatus message={message} />
      </div>}
    </div>
  );
}
