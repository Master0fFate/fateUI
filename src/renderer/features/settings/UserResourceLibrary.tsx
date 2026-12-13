import { useState } from 'react';
import { ChevronDown, ChevronRight, FolderOpen, Pencil, Plus } from 'lucide-react';
import type { ResourceKind } from '../../../shared/contracts/userResources';
import { IconButton } from '../../components/IconButton';

const rows = [
  { kind: 'skill', label: 'Skills' },
  { kind: 'agent', label: 'Agent profiles' },
  { kind: 'team', label: 'Teams' },
] as const;

export interface ResourceList { kind: ResourceKind; names: string[]; limited: boolean }

interface Props {
  disabled: boolean;
  list: ResourceList | null;
  toggle(kind: ResourceKind): void;
  open(kind: ResourceKind): void;
  edit(kind: ResourceKind, name: string): void;
  create(kind: ResourceKind): void;
}

function SavedResources({ list, disabled, edit }: Pick<Props, 'disabled' | 'edit'> & { list: ResourceList }) {
  const [query, setQuery] = useState('');
  const visible = list.names.filter((name) => name.includes(query.trim().toLowerCase()));
  return <div className="saved-resources">
    {list.names.length > 8 && <input type="search" aria-label="Filter saved names" placeholder="Filter"
      value={query} onChange={(event) => setQuery(event.target.value)} />}
    {!visible.length && <span role="status">{list.names.length ? 'No matches' : 'No editable files'}</span>}
    {visible.map((name) =>
      <button key={name} type="button" aria-label={'Edit ' + list.kind + ' ' + name} disabled={disabled}
        onClick={() => edit(list.kind, name)}>
        <span>{name}</span><Pencil size={13} aria-hidden="true" />
      </button>)}
    {list.limited && <span role="status">Open the folder for all files.</span>}
  </div>;
}

export function UserResourceLibrary({ disabled, list, toggle, open, edit, create }: Props) {
  return rows.map(({ kind, label }) => {
    const expanded = list?.kind === kind;
    const Arrow = expanded ? ChevronDown : ChevronRight;
    return <div key={kind}>
      <div className="user-resource-row">
        <button className="user-resource-heading" type="button" aria-expanded={expanded}
          aria-label={'Saved ' + label.toLowerCase()} aria-disabled={disabled} onClick={() => { if (!disabled) toggle(kind); }}>
          <Arrow size={14} aria-hidden="true" /><strong>{label}</strong>
        </button>
        <IconButton type="button" terminalLabel="open" label={kind === 'agent' ? 'Open agent profiles folder'
            : kind === 'skill' ? 'Open skills folder' : 'Open teams folder'}
          disabled={disabled} onClick={() => open(kind)}><FolderOpen size={15} aria-hidden="true" /></IconButton>
        <IconButton type="button" terminalLabel="new" label={kind === 'agent' ? 'New agent profile' : 'New ' + kind}
          disabled={disabled} onClick={() => create(kind)}><Plus size={15} aria-hidden="true" /></IconButton>
      </div>
      {expanded && <SavedResources list={list} disabled={disabled} edit={edit} />}
    </div>;
  });
}
