import { useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ResourceScopePicker } from './ResourceScopePicker';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { restoreTriggerFocus } from '../../components/AppTooltip';
import { Check, FolderOpen, Plus, X } from 'lucide-react';
import { newResourceSchema, profileToolsForPermission, resourceName, suggestedResourceName, type NewUserResource } from '../../../shared/contracts/userResources';
import { modelIdentity } from '../../../shared/modelVisibility';
import { thinkingLevelSchema, type ModelInfo } from '../../../shared/contracts/ipc';
import { getDesktopApi } from '../../platform/api';
import { IconButton } from '../../components/IconButton';
import { SelectControl } from '../../components/SelectControl';
import { thinkingLabel } from '../../lib/thinkingLabel';
import './user-resources.css';

type Kind = NewUserResource['kind'];
const rows = [{ kind: 'skill', label: 'Skills' }, { kind: 'agent', label: 'Agent profiles' }] as const;
const inherit = { value: 'inherit', label: 'Inherit' };
const permissions = [{ value: 'read-only', label: 'Read only' }, { value: 'edit', label: 'Edit files' }, { value: 'inherit', label: 'Inherit' }];

export function UserResources({ compact, models, notice }: { compact: boolean; models: readonly ModelInfo[]; notice: (title: string, message?: string) => void }) {
  const [kind, setKind] = useState<Kind | null>(null);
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
  const modelOptions = useMemo(() => kind === 'agent' ? [inherit, ...models.map((entry) => ({
    value: modelIdentity(entry.provider, entry.id), label: entry.name, detail: entry.provider,
  }))] : [], [kind, models]);
  const chosen = model === inherit.value ? undefined : models.find((entry) => modelIdentity(entry.provider, entry.id) === model);
  const hasLostModel = model !== inherit.value && !chosen;
  const levels = chosen?.thinkingLevels ?? (chosen?.reasoning === false ? ['off'] as const : thinkingLevelSchema.options);
  const effort = [inherit, ...levels.map((value) => ({ value, label: thinkingLabel(value) }))];
  const permitted = profileToolsForPermission(permission);
  const prohibited = tools?.find((item) => !permitted.some((tool) => tool === item));
  const id = suggestedResourceName(name);
  const label = kind ?? 'skill';
  const selector = kind !== 'agent' ? `/skill:${id}` : `user/${id}`;
  const show = (next: Kind | null) => {
    setError(''); setName(''); setDescription(''); setInstructions('');
    setModel(inherit.value); setManual(false); setPermission('read-only'); setThinking('inherit');
    setSkills(undefined); setTools(undefined); setDiscard(false);
    setMembers([]); setOrder('parallel'); setDelegation('inherit'); setVerification('inherit');
    setKind(next);
  };
  const cancel = () => {
    if (busy) return;
    if (name || description || instructions || model !== inherit.value || permission !== 'read-only' || manual || thinking !== 'inherit' || skills || tools
      || members.length || order !== 'parallel' || delegation !== 'inherit' || verification !== 'inherit') setDiscard(true);
    else show(null);
  };
  const newTeam = async () => {
    setBusy(true); setError('');
    try {
      const current = await getDesktopApi().userResource({ action: 'profiles' });
      if (!Array.isArray(current) || !current.length) return setError('Create an agent profile first.');
      setProfiles(current);
      show('team');
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not load agent profiles.'); }
    finally { setBusy(false); }
  };
  const open = async (target: 'skill' | 'agent') => {
    setBusy(true); setError('');
    try { await getDesktopApi().userResource({ action: 'open', kind: target }); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not open the folder.'); }
    finally { setBusy(false); }
  };
  const create = async () => {
    if (!kind || busy || hasLostModel) return;
    if (kind === 'team' && !members.length) return setError('Choose an agent profile.');
    const checkedName = resourceName.safeParse(id);
    if (!checkedName.success) return setError(checkedName.error.issues[0]?.message === 'Reserved filename.'
      ? 'This name is reserved. Choose another.' : 'Use a name with 1–64 Latin letters, digits or hyphens.');
    if (kind === 'agent' && prohibited) return setError('Remove tools outside the permission limit.');
    const value = newResourceSchema.safeParse({
      name: id, description, instructions,
      ...(kind === 'team' ? { kind, team: { members, order, delegation, verification } }
        : kind === 'skill' ? { kind, manual } : {
        kind, permission,
        ...(chosen ? { model } : {}),
        ...(thinking !== 'inherit' ? { thinkingLevel: thinking } : {}),
        ...(skills ? { skills } : {}),
        ...(tools ? { tools } : {}),
      }),
    });
    if (!value.success) return setError('Check the resource name, description and any skill names.');
    setBusy(true); setError('');
    try {
      const result = await getDesktopApi().userResource({ action: 'create', resource: value.data });
      notice(`Created ${selector}`, result === 'reload' ? 'Use /reload in the chat when idle.'
        : result === 'shadowed' ? 'A skill with this name is already active. Check the skill folders.' : undefined);
      show(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not create the file.');
    } finally { setBusy(false); }
  };

  const form = kind && <form className="user-resource-form" aria-label={`New ${label}`} onInput={() => { if (error) setError(''); }} onSubmit={(event) => {
    event.preventDefault();
    void create();
  }}>
    <div className="user-resource-scroll">
      <label className="settings-input-row"><span>Name</span><input required aria-label="Resource name" maxLength={64}
        placeholder={kind === 'skill' ? 'check-links' : kind === 'team' ? 'release-review' : 'reviewer'} value={name} onChange={(event) => setName(event.target.value)} /></label>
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
      <IconButton type="submit" label={`Create ${label}`} className="user-resource-create" terminalLabel="create"
        disabled={busy || (kind === 'team' && !members.length) || hasLostModel || Boolean(prohibited) || !name.trim() || !description.trim() || !instructions.trim()}>
        <Check size={17} aria-hidden="true" />
      </IconButton>
    </div>
  </form>;

  return <section className="user-resources" aria-label="Personal skills and agents">
    <div className="settings-title settings-title--spaced"><div><h3>Skills &amp; teams</h3></div></div>
    <div className="settings-group">
      {rows.map((entry) => <div key={entry.kind} className="user-resource-row">
        <strong>{entry.label}</strong>
        <IconButton type="button" terminalLabel="open" label={entry.kind === 'skill' ? 'Open skills folder' : 'Open agent profiles folder'}
          disabled={busy} onClick={() => void open(entry.kind)}><FolderOpen size={15} aria-hidden="true" /></IconButton>
        <IconButton type="button" terminalLabel="new" label={entry.kind === 'skill' ? 'New skill' : 'New agent profile'}
          aria-expanded={kind === entry.kind} disabled={busy || kind !== null} onClick={() => show(entry.kind)}>
          <Plus size={15} aria-hidden="true" />
        </IconButton>
      </div>)}
      <div className="user-resource-row">
        <strong>Teams</strong>
        <IconButton type="button" terminalLabel="new" label="New team" aria-expanded={kind === 'team'}
          disabled={busy || kind !== null} onClick={() => void newTeam()}><Plus size={15} aria-hidden="true" /></IconButton>
      </div>
      {!kind && error && <p className="settings-error" role="alert">{error}</p>}
    </div>
    <Dialog.Root open={Boolean(kind)} onOpenChange={(next) => { if (!next) cancel(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay user-resource-overlay" />
        <Dialog.Content className="user-resource-dialog" aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            document.querySelector<HTMLInputElement>('.user-resource-dialog input')?.focus();
          }}
          onCloseAutoFocus={(event) => { event.preventDefault(); restoreTriggerFocus(returnFocus.current); }}>
          <div className="user-resource-row">
            <Dialog.Title>{kind === 'agent' ? 'New agent profile' : kind === 'team' ? 'New team' : 'New skill'}</Dialog.Title>
            <IconButton type="button" label="Discard new resource" terminalLabel="cancel" disabled={busy} onClick={cancel}>
              <X size={15} aria-hidden="true" />
            </IconButton>
          </div>
          {form}
          {discard && <ConfirmDialog title={`Discard new ${label}?`} message={name || ('New ' + label)}
            cancelLabel="Keep editing" confirmLabel="Discard" onCancel={() => setDiscard(false)} onConfirm={() => show(null)} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </section>;
}
