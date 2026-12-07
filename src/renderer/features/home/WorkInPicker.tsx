import * as Popover from '@radix-ui/react-popover';
import { ArrowLeft, Check, ChevronDown, ChevronRight, Folder, FolderOpen, Laptop, Search, Server } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { MiddleEllipsis } from '../../components/MiddleEllipsis';
import type { HomePickerStep } from '../../platform/desktopHome';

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
  busy: boolean;
  step: HomePickerStep;
  onStepChange(step: HomePickerStep): void;
  devices: readonly WorkInOption[];
  projects: readonly WorkInOption[];
  hint?: string;
  browse?: () => void;
  actions?: ReactNode;
}

export function WorkInPicker({ label, folderLabel, folderTitle, local, disabled, busy, step, onStepChange, devices, projects, hint, browse, actions }: WorkInPickerProps) {
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const opener = useRef<'device' | 'folder'>('device');
  const deviceTrigger = useRef<HTMLButtonElement>(null);
  const folderTrigger = useRef<HTMLButtonElement>(null);
  const open = step !== null;
  const deviceId = step?.deviceId;
  const device = devices.find((row) => row.id === deviceId);
  const selectingFolder = Boolean(device);
  const searchLabel = selectingFolder ? 'Search folders' : 'Search devices';
  const needle = query.trim().toLocaleLowerCase();
  const rows = selectingFolder ? projects : devices;
  const choices = needle ? rows.filter((row) => `${row.label} ${row.detail ?? ''}`.toLocaleLowerCase().includes(needle)) : rows;
  const DeviceIcon = local ? Laptop : Server;
  const goTo = (next: HomePickerStep) => { setQuery(''); onStepChange(next); };
  const close = () => goTo(null);

  useLayoutEffect(() => {
    if (!open) return;
    if (list.current) list.current.scrollTop = 0;
    search.current?.focus();
  }, [open, deviceId]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const nodes = [...(content.current?.querySelectorAll<HTMLButtonElement>('button[data-work-in-option]:not(:disabled)') ?? [])];
    const index = nodes.findIndex((node) => node === event.target);
    if (event.target === search.current && event.key === 'Enter' && needle) {
      event.preventDefault();
      nodes[0]?.click();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (event.target !== search.current && index === -1) return;
      event.preventDefault();
      if (event.key === 'ArrowUp' && index === 0) search.current?.focus();
      else nodes[event.key === 'ArrowDown' ? Math.min(index + 1, nodes.length - 1) : index === -1 ? nodes.length - 1 : index - 1]?.focus();
    }
  };

  return <Popover.Root open={open} onOpenChange={(next) => next ? goTo({ deviceId: null }) : close()}>
    <Popover.Anchor asChild><div className="execution-location">
      <Popover.Trigger asChild><button ref={deviceTrigger} type="button" className="execution-chip execution-device" disabled={disabled} aria-label={`Work in ${label}`} title={`Work in ${label}`}
        onClick={() => { opener.current = 'device'; }}>
        <DeviceIcon size={15} aria-hidden="true" /><span className="execution-device-caption">Work in</span><MiddleEllipsis className="execution-device-label" value={label} /><ChevronDown size={12} aria-hidden="true" />
      </button></Popover.Trigger>
      <button ref={folderTrigger} type="button" className="execution-chip execution-folder" disabled={disabled} title={folderTitle ?? folderLabel}
        aria-haspopup="dialog" aria-expanded={open} onClick={() => { opener.current = 'folder'; if (open) close(); else goTo({ deviceId: null }); }}>
        <Folder size={15} aria-hidden="true" /><MiddleEllipsis value={folderLabel} />
      </button>
    </div></Popover.Anchor>
    <Popover.Portal>
      <Popover.Content ref={content} className="work-in-picker" aria-label="Work in" align="start" side="bottom" sideOffset={8} collisionPadding={12}
        onKeyDown={onKeyDown} onOpenAutoFocus={(event) => { event.preventDefault(); search.current?.focus(); }}
        onInteractOutside={(event) => { if (folderTrigger.current?.contains(event.target as Node)) event.preventDefault(); }}
        onCloseAutoFocus={(event) => {
          if (event.defaultPrevented || document.activeElement !== document.body) return;
          event.preventDefault();
          (opener.current === 'folder' ? folderTrigger : deviceTrigger).current?.focus();
        }}>
        {device && <div className="work-in-location">
          <button type="button" className="work-in-back" aria-label="Back to devices" onClick={() => goTo({ deviceId: null })}>
            <ArrowLeft size={15} aria-hidden="true" /><span>Back</span>
          </button>
          <span className="work-in-location-name" title={device.label}><MiddleEllipsis value={device.label} /></span>
        </div>}
        <label className="work-in-search"><Search size={16} aria-hidden="true" /><input ref={search} value={query} type="search"
          aria-label={searchLabel} placeholder={searchLabel} onChange={(event) => setQuery(event.target.value)} /></label>
        <div ref={list} className="work-in-list" role="group" aria-label={device ? `Folders on ${device.label}` : 'Devices'}>
          {choices.map((row) => {
            const Icon = row.kind === 'local' ? Laptop : row.kind === 'device' ? Server : Folder;
            return <button key={row.id} type="button" className="work-in-option" data-work-in-option disabled={busy}
              aria-current={row.selected || undefined} onClick={() => {
                if (selectingFolder) { row.onSelect(); close(); }
                else { goTo({ deviceId: row.id }); row.onSelect(); }
              }}>
              <Icon size={16} aria-hidden="true" />
              <span className="work-in-option-copy"><strong title={row.label}><MiddleEllipsis value={row.label} /></strong>
                {row.detail && <small title={row.detail}><MiddleEllipsis value={row.detail} /></small>}</span>
              {row.selected && <Check size={15} className="work-in-checked" aria-hidden="true" />}
              {!selectingFolder && <ChevronRight className="work-in-chevron" size={14} aria-hidden="true" />}
            </button>;
          })}
          {device && hint && <p className="work-in-empty" role="status">{hint}</p>}
          {device && actions}
          {device && !needle && browse && <button className="work-in-option" data-work-in-option type="button" disabled={busy} onClick={() => { close(); browse(); }}>
            <FolderOpen size={16} aria-hidden="true" /><span>Choose a folder…</span>
          </button>}
          {!choices.length && !hint && (!device || needle || !browse) && <p className="work-in-empty" role="status">
            {needle ? `No matching ${device ? 'folders' : 'devices'}` : device ? 'No folders available' : 'No devices available'}
          </p>}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
