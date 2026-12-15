import { SkinGlyph } from '../../skins/SkinProvider';
import * as Popover from '@radix-ui/react-popover';
import { ArrowLeft, Check, ChevronDown, ChevronRight, Folder, FolderOpen, History, Laptop, Search, Server } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { MiddleEllipsis } from '../../components/MiddleEllipsis';
import { AppTooltip } from '../../components/AppTooltip';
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
  activeDeviceId: string | undefined;
  hasRecentFolders: boolean;
  folderLabel: string;
  folderTitle?: string;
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

export function WorkInPicker({ label, activeDeviceId, hasRecentFolders, folderLabel, folderTitle, disabled, busy, step, onStepChange, devices, projects, hint, browse, actions }: WorkInPickerProps) {
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const open = step !== null;
  const deviceId = step?.deviceId;
  const device = devices.find((row) => row.id === deviceId);
  const selectingFolder = Boolean(device);
  const searchLabel = selectingFolder ? 'Search folders' : 'Search devices';
  const needle = query.trim().toLocaleLowerCase();
  const rows = selectingFolder ? projects : devices;
  const choices = needle ? rows.filter((row) => `${row.label} ${row.detail ?? ''}`.toLocaleLowerCase().includes(needle)) : rows;
  const local = activeDeviceId === 'local';
  const direct = local && !folderTitle && Boolean(browse);
  const lastTrigger = useRef<HTMLButtonElement | null>(null);
  const triggers = useRef<HTMLDivElement>(null);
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

  const toggle = (trigger: HTMLButtonElement, id: string | null) => {
    if (open && lastTrigger.current === trigger) { close(); return; }
    lastTrigger.current = trigger;
    goTo({ deviceId: id });
  };
  return <Popover.Root open={open} onOpenChange={(next) => { if (!next) close(); }}>
    <Popover.Anchor asChild>
      <div className="execution-location" ref={triggers}>
        <AppTooltip content={`Device: ${label}`}>
          <button type="button" className="execution-chip execution-setting execution-device" disabled={disabled || busy}
            aria-label={`Device: ${label}`} aria-haspopup="dialog" aria-expanded={open && !selectingFolder}
            onClick={(event) => toggle(event.currentTarget, null)}>
            {local ? <SkinGlyph text="pc"><Laptop size={16} aria-hidden="true" /></SkinGlyph> : <><SkinGlyph text="ssh"><Server size={15} aria-hidden="true" /></SkinGlyph><MiddleEllipsis value={label} /></>}
          </button>
        </AppTooltip>
        <button type="button" className="execution-chip execution-setting execution-folder" disabled={disabled || busy || !activeDeviceId}
          aria-label={folderLabel} title={folderTitle} aria-haspopup="dialog" aria-expanded={direct ? undefined : open && selectingFolder}
          onClick={(event) => {
            if (direct) { close(); browse?.(); }
            else if (activeDeviceId) toggle(event.currentTarget, activeDeviceId);
          }}>
          <FolderOpen size={16} aria-hidden="true" /><MiddleEllipsis value={folderLabel} />
          {!direct && <ChevronDown size={11} aria-hidden="true" />}
        </button>
        {direct && hasRecentFolders && <AppTooltip content="Recent folders">
          <button type="button" className="execution-chip execution-setting" aria-label="Recent folders"
            disabled={disabled || busy} aria-haspopup="dialog" aria-expanded={open && selectingFolder}
            onClick={(event) => toggle(event.currentTarget, 'local')}><SkinGlyph text="log"><History size={15} aria-hidden="true" /></SkinGlyph></button>
        </AppTooltip>}
      </div>
    </Popover.Anchor>
    <Popover.Portal>
      <Popover.Content ref={content} className="context-picker work-in-picker" aria-label="Work in" align="start" side="bottom" sideOffset={4} collisionPadding={12}
        onKeyDown={onKeyDown} onOpenAutoFocus={(event) => { event.preventDefault(); search.current?.focus(); }}
        onInteractOutside={(event) => { if (triggers.current?.contains(event.target as Node)) event.preventDefault(); }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (document.activeElement === document.body) lastTrigger.current?.focus({ preventScroll: true });
        }}>
        {device && <div className="work-in-location">
          <button type="button" className="work-in-back" aria-label="Back to devices" onClick={() => goTo({ deviceId: null })}>
            <SkinGlyph text="<"><ArrowLeft size={14} aria-hidden="true" /></SkinGlyph>
          </button>
          <span className="work-in-location-name" title={device.label}><MiddleEllipsis value={device.label} /></span>
        </div>}
        <label className="context-picker-search"><Search size={14} aria-hidden="true" /><input ref={search} value={query} type="search"
          aria-label={searchLabel} placeholder={searchLabel} onChange={(event) => setQuery(event.target.value)} /></label>
        <div ref={list} className="work-in-list" role="group" aria-label={device ? `Folders on ${device.label}` : 'Devices'}>
          {choices.map((row) => {
            const Icon = row.kind === 'local' ? Laptop : row.kind === 'device' ? Server : Folder;
            return <button key={row.id} type="button" className="work-in-option" data-work-in-option data-kind={row.kind} disabled={busy}
              aria-current={row.selected || undefined} onClick={() => {
                if (selectingFolder) { row.onSelect(); close(); }
                else { goTo({ deviceId: row.id }); row.onSelect(); }
              }}>
              <Icon size={14} aria-hidden="true" />
              <span className="work-in-option-copy"><strong title={row.label}><MiddleEllipsis value={row.label} /></strong>
                {row.detail && <small title={row.detail}><MiddleEllipsis value={row.detail} /></small>}</span>
              {row.selected && <Check size={13} className="work-in-checked" aria-hidden="true" />}
              {!selectingFolder && <ChevronRight className="work-in-chevron" size={12} aria-hidden="true" />}
            </button>;
          })}
          {device && hint && <p className="work-in-empty" role="status">{hint}</p>}
          {device && actions}
          {device?.kind === 'local' && !needle && browse && <button className="work-in-option" data-work-in-option type="button" disabled={busy} onClick={() => { close(); browse(); }}>
            <FolderOpen size={14} aria-hidden="true" /><span>Choose a folder…</span>
          </button>}
          {!choices.length && !hint && (!device || needle || device.kind !== 'local' || !browse) && <p className="work-in-empty" role="status">
            {needle ? `No matching ${device ? 'folders' : 'devices'}` : device ? 'No folders available' : 'No devices available'}
          </p>}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
