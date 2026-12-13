import { useState } from 'react';
import { Check, ChevronDown, ChevronUp, Plus } from 'lucide-react';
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
  const ordered = label === 'Members' && summarize && value !== undefined;
  const items = ordered ? [...value, ...available] : [...available, ...(value ?? [])];
  const visible = [...new Set(items)].filter((item) => item.toLowerCase().includes(filter));
  const manual = manualOnly?.includes(filter);
  const add = label === 'Skills' && !manual && !visible.includes(filter) && resourceName.safeParse(filter).success;
  const toggle = (item: string) => {
    onChange(value?.includes(item) ? value.filter((name) => name !== item) : [...(value ?? []), item]);
  };
  const move = (item: string, delta: number) => {
    if (!value) return;
    const index = value.indexOf(item);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= value.length) return;
    const reordered = value.slice();
    reordered.splice(index, 1);
    reordered.splice(target, 0, item);
    onChange(reordered);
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
            {visible.slice(0, 100).map((item) => {
              const index = value?.indexOf(item) ?? -1;
              const selected = index !== -1;
              const controls = ordered && selected && !filter;
              return <div key={item} className="resource-scope-choice">
                <button type="button" role="checkbox" aria-checked={selected}
                  disabled={value?.length === 64 && !selected} onClick={() => toggle(item)}>
                  {item}
                  {label === 'Members' && selected && <span aria-hidden="true">{index + 1}</span>}
                  {label !== 'Members' && selected && <ActionContent text="*"><Check size={14} aria-hidden="true" /></ActionContent>}
                </button>
                {controls && <>
                  <button type="button" aria-label={'Move ' + item + ' up'} aria-disabled={index === 0} onClick={() => move(item, -1)}>
                    <ActionContent text="↑"><ChevronUp size={14} aria-hidden="true" /></ActionContent>
                  </button>
                  <button type="button" aria-label={'Move ' + item + ' down'} aria-disabled={index === value.length - 1} onClick={() => move(item, 1)}>
                    <ActionContent text="↓"><ChevronDown size={14} aria-hidden="true" /></ActionContent>
                  </button>
                </>}
              </div>;
            })}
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
