import { actionErrorMessage } from '../../../shared/actionErrorMessage';
import { useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ResourceScopePicker } from './ResourceScopePicker';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { restoreTriggerFocus } from '../../components/AppTooltip';
import { Check, Copy, X } from 'lucide-react';
import { UserResourceLibrary, type ResourceList } from './UserResourceLibrary';
import { newResourceSchema, profileToolsForPermission, resourceName, suggestedResourceName, type ResourceKind as Kind, type UserResourceDocument } from '../../../shared/contracts/userResources';
import { modelIdentity } from '../../../shared/modelVisibility';
import { thinkingLevelSchema, type ModelInfo } from '../../../shared/contracts/ipc';
import { getDesktopApi } from '../../platform/api';
import { IconButton } from '../../components/IconButton';
import { SelectControl } from '../../components/SelectControl';
import { thinkingLabel } from '../../lib/thinkingLabel';
import './user-resources.css';

const inherit = { value: 'inherit', label: 'Inherit' };
const permissions = [{ value: 'read-only', label: 'Read only' }, { value: 'edit', label: 'Edit files' }, { value: 'inherit', label: 'Inherit' }];

export function UserResources({ compact, models, notice }: { compact: boolean; models: readonly ModelInfo[]; notice: (title: string, message?: string) => void }) {
  const [list, setList] = useState<ResourceList | null>(null);
  const [editing, setEditing] = useState<UserResourceDocument | null>(null);
  const [kind, setKind] = useState<Kind | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [manual, setManual] = useState(false);
  const [permission, setPermission] = useState('read-only');
  const [model, setModel] = useState(inherit.value);
  const [thinking, setThinking] = useState('inherit');
  const [skills, setSkills] = useState<string[]>();
  const [tools, setTools] = useState<string[]>();
  const [profiles, setProfiles] = useState<string[]>([]);
  const [members, setMembers] = useState<string[]>([]);
  const [order, setOrder] = useState('parallel');
  const [delegation, setDelegation] = useState('inherit');
  const [verification, setVerification] = useState('inherit');
  const [discard, setDiscard] = useState(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  const activeSkills = useRuntimeStore((state) => state.runtime.skills);
  const catalog = useMemo(() => {
    const available: string[] = [];
    const manualOnly: string[] = [];
    if (kind === 'agent') {
      for (const skill of activeSkills ?? []) {
        if (skill.disableModelInvocation) manualOnly.push(skill.name);
        else if (resourceName.safeParse(skill.name).success) available.push(skill.name);
      }
    }
    return { available, manualOnly };
  }, [activeSkills, kind]);
  const chosen = model === inherit.value ? undefined : models.find((entry) => modelIdentity(entry.provider, entry.id) === model);
  const originalModel = editing?.resource.kind === 'agent' ? editing.resource.model : undefined;
  const hasLostModel = model !== inherit.value && !chosen && model !== originalModel;
  const modelOptions = useMemo(() => {
    if (kind !== 'agent') return [];
    const choices = models.map((entry) => ({
      value: modelIdentity(entry.provider, entry.id), label: entry.name, detail: entry.provider,
    }));
    if (originalModel && !choices.some((item) => item.value === originalModel)) {
      choices.unshift({ value: originalModel, label: originalModel, detail: 'Unavailable' });
    }
    return [inherit, ...choices];
  }, [kind, models, originalModel]);
  const levels = chosen?.thinkingLevels ?? (chosen?.reasoning === false ? ['off'] as const : thinkingLevelSchema.options);
  const effort = [inherit, ...levels.map((value) => ({ value, label: thinkingLabel(value) }))];
  const permitted = profileToolsForPermission(permission);
  const prohibited = tools?.find((item) => !permitted.some((tool) => tool === item));
  const id = suggestedResourceName(name);
  const label = kind ?? 'skill';
  const selector = kind !== 'agent' ? `/skill:${id}` : `user/${id}`;
  const show = (next: Kind | null, saved: UserResourceDocument | null = null) => {
    const resource = saved?.resource;
    const profile = resource?.kind === 'agent' ? resource : undefined;
    const recipe = resource?.kind === 'team' ? resource.team : undefined;
    setError(''); setName(resource?.name ?? ''); setDescription(resource?.description ?? ''); setInstructions(resource?.instructions ?? '');
    setModel(profile?.model ?? inherit.value); setManual(resource?.kind === 'skill' && resource.manual);
    setPermission(profile?.permission ?? 'read-only'); setThinking(profile?.thinkingLevel ?? 'inherit');
    setSkills(profile?.skills); setTools(profile?.tools); setDiscard(false);
    setMembers(recipe?.members ?? []); setOrder(recipe?.order ?? 'parallel');
    setDelegation(recipe?.delegation ?? 'inherit'); setVerification(recipe?.verification ?? 'inherit');
    setKind(next);
    setEditing(saved);
  };
  const draft = () => newResourceSchema.safeParse({
    name: id, description, instructions,
    ...(kind === 'team' ? { kind, team: { members, order, delegation, verification } }
      : kind === 'skill' ? { kind, manual } : {
      kind, permission,
      ...(model !== inherit.value ? { model } : {}),
      ...(thinking !== 'inherit' ? { thinkingLevel: thinking } : {}),
      ...(skills ? { skills } : {}),
      ...(tools ? { tools } : {}),
    }),
  });
  const dirty = () => {
    if (editing) return JSON.stringify(draft().data) !== JSON.stringify(editing.resource);
    return name || description || instructions || model !== inherit.value || permission !== 'read-only' || manual || thinking !== 'inherit' || skills || tools
      || members.length || order !== 'parallel' || delegation !== 'inherit' || verification !== 'inherit';
  };
  const cancel = () => {
    if (busy) return;
    if (dirty()) setDiscard(true);
    else show(null);
  };
  const toggle = async (target: Kind) => {
    setError('');
    if (list?.kind === target) { setList(null); return; }
    setBusy(true);
    try {
      const result = await getDesktopApi().userResource({ action: 'list', kind: target });
      if (typeof result === 'object' && 'names' in result) setList({ kind: target, ...result });
    } catch { setError('Could not list saved files.'); }
    finally { setBusy(false); }
  };
  const choose = async (target: Kind, savedName?: string) => {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setBusy(true); setError('');
    try {
      const api = getDesktopApi();
      if (target === 'team') {
        const current = await api.userResource({ action: 'profiles' });
        if (!Array.isArray(current) || !current.length) return setError('Create an agent profile first.');
        setProfiles(current);
      }
      if (!savedName) return show(target);
      const result = await api.userResource({ action: 'read', kind: target, name: savedName });
      if (typeof result === 'object' && 'resource' in result) show(target, result);
    } catch (failure) { setError(actionErrorMessage(failure, 'Could not open the saved file.')); }
    finally { setBusy(false); }
  };
  const open = async (target: 'skill' | 'agent') => {
    setBusy(true); setError('');
    try { await getDesktopApi().userResource({ action: 'open', kind: target }); }
    catch (failure) { setError(actionErrorMessage(failure, 'Could not open the folder.')); }
    finally { setBusy(false); }
  };
  const save = async () => {
    if (!kind || busy || hasLostModel) return;
    if (kind === 'team' && !members.length) return setError('Choose an agent profile.');
    const checkedName = resourceName.safeParse(id);
    if (!checkedName.success) return setError(checkedName.error.issues[0]?.message === 'Reserved filename.'
      ? 'This name is reserved. Choose another.' : 'Use a name with 1–64 Latin letters, digits or hyphens.');
    if (kind === 'agent' && prohibited) return setError('Remove tools outside the permission limit.');
    const value = draft();
    if (!value.success) return setError('Check the resource name, description and any skill names.');
    setBusy(true); setError('');
    try {
      const result = await getDesktopApi().userResource(editing
        ? { action: 'update', resource: value.data, revision: editing.revision }
        : { action: 'create', resource: value.data });
      if (list?.kind === kind && !list.names.includes(id)) setList({ ...list, names: [...list.names, id].sort() });
      notice((editing ? 'Saved ' : 'Created ') + selector, result === 'reload' ? 'Use /reload in the chat when idle.'
        : result === 'shadowed' ? 'A skill with this name is already active. Check the skill folders.' : undefined);
      show(null);
    } catch (failure) {
      setError(actionErrorMessage(failure, 'Could not save the file.'));
    } finally { setBusy(false); }
  };

  const form = kind && <form className="user-resource-form" aria-label={`${editing ? 'Edit' : 'New'} ${label}`} onInput={() => { if (error) setError(''); }} onSubmit={(event) => {
    event.preventDefault();
    void save();
  }}>
    <div className="user-resource-scroll">
      {!editing && <label className="settings-input-row"><span>Name</span><input ref={nameField} required aria-label="Resource name" maxLength={64}
        placeholder={kind === 'skill' ? 'check-links' : kind === 'team' ? 'release-review' : 'reviewer'} value={name} onChange={(event) => setName(event.target.value)} /></label>}
      <label className="settings-input-row"><span>Description</span><input required maxLength={500}
        value={description} onChange={(event) => setDescription(event.target.value)} /></label>
      <label className="user-resource-body"><span>Instructions</span><textarea rows={4} required maxLength={32_768}
        value={instructions} onChange={(event) => setInstructions(event.target.value)} /></label>
      {kind === 'team' ? <>
        <ResourceScopePicker label="Members" available={profiles} summarize={members.length > 1 && order === 'sequential'} value={members} onChange={(value) => setMembers(value ?? [])} />
        {members.length > 1 && <div className="settings-theme-row"><div><strong>Workflow</strong></div>
          <SelectControl compact={compact} label="Team workflow" value={order}
            options={[{ value: 'parallel', label: 'Parallel' }, { value: 'sequential', label: 'In order' }]} onValueChange={setOrder} /></div>}
        {members.length > 1 && order === 'sequential' && <code className="team-order">{members.join(' → ')}</code>}
        <div className="settings-theme-row"><div><strong>Persistence delegation</strong></div>
          <SelectControl compact={compact} label="Team delegation" value={delegation}
            options={[inherit, { value: 'read-only', label: 'Read only' }]} onValueChange={setDelegation} /></div>
        <div className="settings-theme-row"><div><strong>Persistence verification</strong></div>
          <SelectControl compact={compact} label="Team verification" value={verification}
            options={[inherit, { value: 'strict', label: 'Strict' }]} onValueChange={setVerification} /></div>
      </> : kind === 'skill' ? <label className="settings-toggle"><div><strong>Manual invocation only</strong></div>
        <input type="checkbox" checked={manual} onChange={(event) => setManual(event.target.checked)} /><span aria-hidden="true" />
      </label> : <>
        <div className="settings-theme-row"><div><strong>Permission limit</strong></div>
          <SelectControl compact={compact} label="Agent permission limit" value={permission} options={permissions} onValueChange={setPermission} /></div>
        {(modelOptions.length > 1 || hasLostModel) && <div className="settings-theme-row"><div><strong>Model</strong></div>
          <SelectControl compact={compact} label="Agent model" searchable={modelOptions.length > 8} value={model}
            options={modelOptions} placeholder="Unavailable" onValueChange={(next) => {
              setModel(next);
              const target = models.find((entry) => modelIdentity(entry.provider, entry.id) === next);
              const supported = target?.thinkingLevels ?? (target?.reasoning === false ? ['off'] as const : thinkingLevelSchema.options);
              if (!supported.some((value) => value === thinking)) setThinking(inherit.value);
            }} /></div>}
        <div className="settings-theme-row"><div><strong>Reasoning</strong></div>
          <SelectControl compact={compact} label="Agent reasoning" value={thinking} options={effort} onValueChange={setThinking} /></div>
        <ResourceScopePicker label="Skills" {...catalog} value={skills} onChange={setSkills} />
        <ResourceScopePicker label="Tools" available={permitted} value={tools} onChange={setTools} />
      </>}
    </div>
    {hasLostModel ? <p className="settings-error" role="alert">Choose an available model.</p>
      : prohibited ? <p className="settings-error" role="alert">Remove “{prohibited}” or change the permission limit.</p>
      : error && <p className="settings-error" role="alert">{error}</p>}
    <div className="user-resource-row">
      <code>{id ? selector : ''}</code>
      {editing && <IconButton type="button" label={'Copy as new ' + label} terminalLabel="copy" disabled={busy}
        onClick={() => { setEditing(null); setName(''); setError(''); requestAnimationFrame(() => nameField.current?.focus()); }}>
        <Copy size={15} aria-hidden="true" />
      </IconButton>}
      <IconButton type="submit" label={(editing ? 'Save ' : 'Create ') + label} className="user-resource-create" terminalLabel={editing ? 'save' : 'create'}
        disabled={busy || (editing !== null && !dirty()) || (kind === 'team' && !members.length) || hasLostModel || Boolean(prohibited) || !name.trim() || !description.trim() || !instructions.trim()}>
        <Check size={17} aria-hidden="true" />
      </IconButton>
    </div>
  </form>;

  return <section className="user-resources" aria-label="Personal skills and agents">
    <div className="settings-title settings-title--spaced"><div><h3>Skills &amp; teams</h3></div></div>
    <div className="settings-group">
      <UserResourceLibrary list={list} disabled={busy || Boolean(kind)} toggle={(target) => void toggle(target)}
        open={(target) => void open(target === 'agent' ? 'agent' : 'skill')} edit={(target, name) => void choose(target, name)}
        create={(target) => void choose(target)} />
      {!kind && error && <p className="settings-error" role="alert">{error}</p>}
    </div>
    <Dialog.Root open={Boolean(kind)} onOpenChange={(next) => { if (!next) cancel(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay user-resource-overlay" />
        <Dialog.Content className="user-resource-dialog" aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            document.querySelector<HTMLInputElement>('.user-resource-dialog input')?.focus();
          }}
          onCloseAutoFocus={(event) => { event.preventDefault(); restoreTriggerFocus(returnFocus.current); }}>
          <div className="user-resource-row">
            <Dialog.Title>{editing ? 'Edit' : 'New'} {kind === 'agent' ? 'agent profile' : label}</Dialog.Title>
            <IconButton type="button" label={editing ? "Close editor" : "Discard new resource"} terminalLabel="cancel" disabled={busy} onClick={cancel}>
              <X size={15} aria-hidden="true" />
            </IconButton>
          </div>
          {form}
          {discard && <ConfirmDialog title={editing ? 'Discard changes?' : `Discard new ${label}?`} message={name || ('New ' + label)}
            cancelLabel="Keep editing" confirmLabel="Discard" onCancel={() => setDiscard(false)} onConfirm={() => show(null)} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </section>;
}
