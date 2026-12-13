import { useState } from 'react';
import { Check, ChevronDown, Plus } from 'lucide-react';
import * as Popover from '@radix-ui/react-popover';
import { resourceName } from '../../../shared/contracts/userResources';
import { useSkinComponents } from '../../skins/SkinProvider';

interface Props {
  label: 'Skills' | 'Tools' | 'Members';
  available: readonly string[];
  manualOnly?: readonly string[];
  summarize?: boolean;
  value: string[] | undefined;
  onChange: (selection: string[] | undefined) => void;
}

/** An omitted field inherits the parent scope. An empty list grants none. */
export function ResourceScopePicker({ label, available, manualOnly, value, onChange, summarize }: Props) {
  const { ActionContent } = useSkinComponents();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const title = value === undefined ? 'Inherit' : !value.length ? label === 'Members' ? 'Choose' : 'None' : value.join(', ');
  const filter = query.trim().toLowerCase();
  const visible = [...new Set([...available, ...(value ?? [])])].filter((item) => item.toLowerCase().includes(filter));
  const manual = manualOnly?.includes(filter);
  const add = label === 'Skills' && !manual && !visible.includes(filter) && resourceName.safeParse(filter).success;
  const toggle = (item: string) => {
    onChange(value?.includes(item) ? value.filter((name) => name !== item) : [...(value ?? []), item]);
  };
  return <div className="settings-theme-row">
    <strong>{label}</strong>
    <Popover.Root modal open={open} onOpenChange={(next) => { setOpen(next); setQuery(''); }}>
      <Popover.Trigger type="button" className="custom-select-trigger resource-scope-trigger" aria-label={label + ': ' + title}>
        <span>{summarize && value?.length ? value.length + ' selected' : title}</span>
        <ActionContent text="v"><ChevronDown size={13} aria-hidden="true" /></ActionContent>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="bottom" align="end" sideOffset={4} collisionPadding={14} className="resource-scope-menu"
          aria-label={'Choose ' + label.toLowerCase()} onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement) {
              event.preventDefault();
              if (add && (value?.length ?? 0) < 64) { toggle(filter); setQuery(''); }
              else if (visible.length === 1 && ((value?.length ?? 0) < 64 || value?.includes(visible[0]!))) {
                toggle(visible[0]!); setQuery('');
              }
            }
          }}>
          <input type="search" value={query} aria-label={'Filter ' + label.toLowerCase()}
            autoComplete="off" placeholder={label === 'Skills' ? 'Find or add by name' : label === 'Members' ? 'Find a profile' : 'Find a tool'}
            onChange={(event) => setQuery(event.target.value)} />
          <div className="resource-scope-items">
            {label !== 'Members' && !filter && ([['Inherit', undefined], ['None', []]] as const).map(([name, next]) =>
              <button type="button" key={name} aria-pressed={value?.length === next?.length}
                onClick={() => { onChange(next && []); setOpen(false); }}>
                {name}
                {value?.length === next?.length && <ActionContent text="*"><Check size={14} aria-hidden="true" /></ActionContent>}
              </button>)}
            {visible.slice(0, 100).map((item) =>
              <button type="button" key={item} role="checkbox" aria-checked={value?.includes(item) ?? false}
                disabled={value?.length === 64 && !value.includes(item)} onClick={() => toggle(item)}>
                {item}
                {label === 'Members' && value?.includes(item) && <span aria-hidden="true">{value.indexOf(item) + 1}</span>}
                {label !== 'Members' && value?.includes(item) && <ActionContent text="*"><Check size={14} aria-hidden="true" /></ActionContent>}
              </button>)}
            {add && <button type="button" disabled={value?.length === 64} onClick={() => { toggle(filter); setQuery(''); }}>
              {filter}<ActionContent text="+"><Plus size={14} aria-hidden="true" /></ActionContent>
            </button>}
            {!visible.length && filter && !add && <span role="status">{manual ? 'Manual invocation only' : 'No matches'}</span>}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  </div>;
}
