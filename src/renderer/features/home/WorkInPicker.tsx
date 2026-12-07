import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronDown, Folder, FolderOpen, Laptop, Search, Server } from 'lucide-react';
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

export interface WorkInOption {
  id: string;
  label: string;
  detail?: string;
  kind: 'local' | 'device' | 'folder';
  selected?: boolean;
  onSelect(): void;
}

interface WorkInPickerProps {
  label: string;
  folderLabel: string;
  folderTitle?: string;
  local: boolean;
  disabled: boolean;
  devices: readonly WorkInOption[];
  projects: readonly WorkInOption[];
  hint?: string;
  browse?: () => void;
  actions?: ReactNode;
}

export function WorkInPicker({ label, folderLabel, folderTitle, local, disabled, devices, projects, hint, browse, actions }: WorkInPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const folderTrigger = useRef<HTMLButtonElement>(null);
  const filter = (option: WorkInOption) => `${option.label} ${option.detail ?? ''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  const matchingDevices = devices.filter(filter);
  const matchingProjects = projects.filter(filter);
  const DeviceIcon = local ? Laptop : Server;
  const close = () => { setOpen(false); setQuery(''); };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const nodes = [...(content.current?.querySelectorAll<HTMLButtonElement>('button[data-work-in-option]:not(:disabled)') ?? [])];
    const index = nodes.findIndex((node) => node === event.target);
    if (event.target === search.current && event.key === 'Enter' && query.trim()) {
      event.preventDefault();
      nodes[0]?.click();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (event.target !== search.current && index === -1) return;
      event.preventDefault();
      if (event.key === 'ArrowUp' && index === 0) search.current?.focus();
      else nodes[event.key === 'ArrowDown' ? Math.min(index + 1, nodes.length - 1) : index === -1 ? nodes.length - 1 : index - 1]?.focus();
    }
  };
  const choices = (rows: readonly WorkInOption[]) => rows.map((row) => {
    const Icon = row.kind === 'local' ? Laptop : row.kind === 'device' ? Server : Folder;
    return <button key={row.id} type="button" className="work-in-option" data-work-in-option aria-pressed={Boolean(row.selected)}
      onClick={() => { row.onSelect(); close(); }}>
      <Icon size={16} aria-hidden="true" />
      <span className="work-in-option-copy"><strong>{row.label}</strong>{row.detail && <small title={row.detail}>{row.detail}</small>}</span>
      {row.selected && <Check size={15} className="work-in-checked" aria-hidden="true" />}
    </button>;
  });
  return <Popover.Root open={open} onOpenChange={(next) => next ? setOpen(true) : close()}>
    <Popover.Anchor asChild><div className="execution-location">
      <Popover.Trigger asChild><button type="button" className="execution-chip execution-device" disabled={disabled} title={`Work in ${label}`}
        onClick={(event) => { opener.current = event.currentTarget; }}>
        <DeviceIcon size={15} aria-hidden="true" /><span className="execution-device-caption">Work in</span><strong>{label}</strong><ChevronDown size={12} aria-hidden="true" />
      </button></Popover.Trigger>
      <button ref={folderTrigger} type="button" className="execution-chip execution-folder" disabled={disabled} title={folderTitle ?? folderLabel}
        aria-haspopup="dialog" aria-expanded={open} onClick={(event) => { opener.current = event.currentTarget; if (open) close(); else setOpen(true); }}>
        <Folder size={15} aria-hidden="true" /><span>{folderLabel}</span>
      </button>
    </div></Popover.Anchor>
    <Popover.Portal>
      <Popover.Content ref={content} className="work-in-picker" aria-label="Work in" align="start" side="bottom" sideOffset={8} collisionPadding={12}
        onKeyDown={onKeyDown} onOpenAutoFocus={(event) => { event.preventDefault(); search.current?.focus(); }}
        onInteractOutside={(event) => { if (folderTrigger.current?.contains(event.target as Node)) event.preventDefault(); }}
        onCloseAutoFocus={(event) => {
          if (event.defaultPrevented || !opener.current || document.activeElement !== document.body) return;
          event.preventDefault(); opener.current.focus();
        }}>
        <label className="work-in-search"><Search size={16} aria-hidden="true" /><input ref={search} value={query} type="search"
          aria-label="Filter devices and folders" placeholder="Filter devices and folders" onChange={(event) => setQuery(event.target.value)} /></label>
        <div className="work-in-groups">
          {matchingDevices.length > 0 && <section aria-label="Devices"><h2>Devices</h2>{choices(matchingDevices)}</section>}
          {(matchingProjects.length > 0 || !query.trim() && (hint || browse || actions)) && <section aria-label="Folders"><h2>Folders</h2>
            {choices(matchingProjects)}
            {!query.trim() && hint && <p className="work-in-empty" role="status">{hint}</p>}
            {!query.trim() && actions}
            {!query.trim() && browse && <button className="work-in-option" data-work-in-option type="button" onClick={() => { close(); browse(); }}>
              <FolderOpen size={16} aria-hidden="true" /><span>Choose a folder…</span>
            </button>}
          </section>}
          {query.trim() && !matchingDevices.length && !matchingProjects.length && <p className="work-in-empty" role="status">No matching devices or folders</p>}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
