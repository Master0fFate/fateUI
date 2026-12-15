import { SkinGlyph } from '../../skins/SkinProvider';
import { getFateApi, getFateApiOptional, getDesktopApi, getDesktopApiOptional } from '../../platform/api';
import * as Dialog from '@radix-ui/react-dialog';
import { homeSeedFromRuntime, toggleWorkspaceInspector, toggleWorkspaceTerminal, useDesktopHomeStore, useDesktopHomeView } from '../../platform/desktopHome';
import {
  Bot,
  Brain,
  FileCode2,
  FileDown,
  FolderOpen,
  GitBranch,
  Globe2,
  Library,
  PanelLeft,
  PanelRight,
  Search,
  MessageSquareText,
  Settings,
  Square,
  TerminalSquare,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { thinkingLevelSchema, type RuntimeState } from '../../../shared/contracts/ipc';
import { restoreTriggerFocus } from '../../components/AppTooltip';
import { useOpenResource, useResourceSearch, type ResourceSearchItem } from '../resources/resourceSearch';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';
import { modelIdentity, visibleModels } from '../../../shared/modelVisibility';

interface Command {
  id: string;
  label: string;
  hint?: string;
  icon: LucideIcon;
  disabled?: boolean;
  disabledReason?: string;
  run: () => void;
}

type PaletteEntry =
  | { id: string; kind: 'command'; command: Command }
  | { id: string; kind: 'resource'; resource: ResourceSearchItem };

export function CommandPalette() {
  const open = useUiStore((state) => state.paletteOpen);
  const home = useDesktopHomeStore();
  const atHome = useDesktopHomeView() === 'home';
  const setOpen = useUiStore((state) => state.setPaletteOpen);
  const disabledModels = useUiStore((state) => state.disabledModels);
  const actions = useUiStore(useShallow((ui) => ({
    toggleSidebar: ui.toggleSidebar,
    setSettingsOpen: ui.setSettingsOpen,
    setSidebarCollapsed: ui.setSidebarCollapsed,
    setSidebarTab: ui.setSidebarTab,
    showToast: ui.showToast,
  })));
  const runtime = useRuntimeStore(useShallow((state) => ({
    status: state.runtime.status,
    project: state.runtime.project,
    sessionId: state.runtime.sessionId,
    streaming: state.runtime.streaming,
    sessionOperation: state.runtime.sessionOperation,
    model: state.runtime.model,
    pendingModel: state.runtime.pendingModel,
    nextThinkingLevels: state.runtime.nextThinkingLevels,
    canFind: state.source === 'desktop' && state.visibleTimelineOrder.length > 0,
    models: state.runtime.models,
  })));
  const setRuntime = useRuntimeStore((state) => state.setRuntime);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const operationBusy = useRef(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  const focusComposer = useRef(false);
  // Restore focus before opening a second focus scope. The next dialog can
  // then capture the real opener, and the palette cannot steal its first key.
  const afterClose = useRef<(() => void) | null>(null);
  const resources = useResourceSearch(query, open);
  const openResource = useOpenResource((show) => { afterClose.current = show; });

  const commands = useMemo<Command[]>(() => {
    const invoke = (label: string, operation: () => Promise<RuntimeState | null>, revealSessions = false) => {
      if (operationBusy.current) return;
      operationBusy.current = true;
      const origin = useRuntimeStore.getState().runtime;
      const navigation = home?.getState().navigation;
      let pending: Promise<RuntimeState | null>;
      try {
        pending = operation();
      } catch (error) {
        pending = Promise.reject(error);
      }
      void pending.then((state) => {
        if (!state) return;
        const current = useRuntimeStore.getState().runtime;
        const selectionMoved = current.sessionId !== origin.sessionId || current.project?.path !== origin.project?.path;
        const resultIsCurrent = current.sessionId === state.sessionId && current.project?.path === state.project?.path;
        if (!selectionMoved || resultIsCurrent) {
          setRuntime(state);
          if (revealSessions && state.project) {
            home?.getState().openSession(navigation);
            if (!useUiStore.getState().wideLayout) actions.setSidebarCollapsed(false);
            actions.setSidebarTab('sessions');
          }
        }
      }).catch((error: unknown) => {
        actions.showToast({ kind: 'error', title: `${label} failed`, message: commandErrorMessage(error) });
      }).finally(() => { operationBusy.current = false; });
    };
    const connected = runtime.status === 'ready';
    const effectiveModel = runtime.pendingModel ?? runtime.model;
    const newSessionReason = home ? undefined : !runtime.project
      ? 'Open a project before creating a session.'
      : runtime.sessionOperation
        ? 'Wait for the current session change to finish.'
        : undefined;
    const focusReason = connected || atHome || runtime.status === 'auth-required' ? undefined : 'Open and trust a project before focusing the composer.';
    const modelReason = !connected || !runtime.sessionId ? 'Start a session before changing its model.' : undefined;
    const thinkingReason = modelReason ?? (!effectiveModel?.reasoning ? 'The model selected for the next message does not support reasoning.' : undefined);
    const needsProject = runtime.project?.trusted ? {}
      : { disabled: true, disabledReason: runtime.project ? 'Git requires project trust.' : 'Open a project first.' };
    const terminalReason = runtime.project?.trusted ? undefined : 'Open and trust a project before opening the terminal.';
    const inProject = (label: string) => atHome && runtime.project ? `${label} · ${runtime.project.name}` : label;
    const showInspector = (tab: 'changes' | 'sessions') => {
      useUiStore.getState().openInspectorTab(tab);
      if (atHome) home?.getState().openSession();
    };
    const base: Command[] = [
      { id: 'open-project', label: 'Open project', hint: 'Ctrl/⌘ O', icon: FolderOpen, run: () => { if (Boolean(getFateApiOptional())) invoke('Open project', () => getDesktopApi().selectProject(), true); } },
      { id: 'new-session', label: home ? 'New chat' : 'New session', hint: 'Ctrl/⌘ N', icon: Bot, disabled: Boolean(newSessionReason), ...(newSessionReason ? { disabledReason: newSessionReason } : {}), run: () => {
        if (home) home.getState().openHomeForNewChat(homeSeedFromRuntime(useRuntimeStore.getState().runtime));
        else if (getFateApiOptional()) invoke('New session', () => getFateApi().newSession(), true);
      } },
      { id: 'resources', label: 'Open resources', icon: Library, run: () => { actions.setSidebarCollapsed(false); actions.setSidebarTab('resources'); } },
      ...(!atHome && runtime.canFind && runtime.sessionId ? [{
        id: 'find-in-chat', label: 'Find in chat', hint: 'Ctrl/⌘ F', icon: MessageSquareText,
        run: () => { afterClose.current = useUiStore.getState().requestFindInChat; },
      }] : []),
      { id: 'focus-composer', label: 'Focus composer', icon: Search, disabled: Boolean(focusReason), ...(focusReason ? { disabledReason: focusReason } : {}), run: () => { focusComposer.current = true; } },
      { id: 'stop', label: 'Stop generation', hint: 'Esc', icon: Square, disabled: !runtime.streaming, ...(!runtime.streaming ? { disabledReason: 'Nothing is currently generating.' } : {}), run: () => { if (Boolean(getFateApiOptional())) void getFateApi().abort().catch((error: unknown) => actions.showToast({ kind: 'error', title: 'Stop generation failed', message: commandErrorMessage(error) })); } },
      { id: 'sidebar', label: 'Toggle sidebar', hint: 'Ctrl/⌘ B', icon: PanelLeft, run: actions.toggleSidebar },
      { id: 'inspector', label: inProject(atHome ? 'Open inspector' : 'Toggle inspector'), icon: PanelRight, run: () => toggleWorkspaceInspector(home) },
      { id: 'terminal', label: inProject(atHome ? 'Open manual terminal' : 'Toggle manual terminal'), hint: 'Ctrl/⌘ `', icon: TerminalSquare, disabled: Boolean(terminalReason), ...(terminalReason ? { disabledReason: terminalReason } : {}), run: () => toggleWorkspaceTerminal(home) },
      { id: 'settings', label: 'Open settings', hint: 'Ctrl/⌘ ,', icon: Settings,
        run: () => { afterClose.current = () => actions.setSettingsOpen(true); } },
      {
        id: 'export-session',
        label: 'Export session',
        icon: FileDown,
        disabled: !runtime.sessionId,
        ...(!runtime.sessionId ? { disabledReason: 'Open a session before exporting it.' } : {}),
        run: () => {
          if (!getFateApiOptional() || typeof getDesktopApiOptional()?.exportSession !== 'function') return;
          void getDesktopApi().exportSession().then((result) => {
            if (result.saved) actions.showToast({ kind: 'success', title: 'Session exported', message: result.path ?? 'Saved locally.' });
          }).catch((error: unknown) => actions.showToast({ kind: 'error', title: 'Export failed', message: commandErrorMessage(error) }));
        },
      },
      {
        id: 'git-fetch', label: 'Git fetch', icon: GitBranch,
        ...needsProject,
        run: () => { if (Boolean(getFateApiOptional())) void getFateApi().runGitOperation('fetch').catch((error: unknown) => actions.showToast({ kind: 'error', title: 'Git fetch failed', message: commandErrorMessage(error) })); },
      },
      {
        id: 'git-pull', label: 'Git pull', icon: GitBranch,
        ...needsProject,
        run: () => { if (Boolean(getFateApiOptional())) void getFateApi().runGitOperation('pull').catch((error: unknown) => actions.showToast({ kind: 'error', title: 'Git pull failed', message: commandErrorMessage(error) })); },
      },
      {
        id: 'review-runway', label: inProject('Open Review Runway'), icon: FileCode2,
        ...needsProject,
        run: () => showInspector('changes'),
      },
      {
        id: 'worktrees', label: inProject('Review worktrees'), icon: GitBranch,
        ...needsProject,
        run: () => showInspector('changes'),
      },
      {
        id: 'agents', label: inProject('Open agent sessions'), icon: Bot,
        run: () => showInspector('sessions'),
      },
      {
        id: 'git-push', label: 'Git push', icon: GitBranch,
        ...needsProject,
        run: () => { if (Boolean(getFateApiOptional())) void getFateApi().runGitOperation('push').catch((error: unknown) => actions.showToast({ kind: 'error', title: 'Git push failed', message: commandErrorMessage(error) })); },
      },
    ];
    // Home can point at a different checkout. Only expose navigation there.
    if (atHome) return base.filter(({ id }) => !['stop', 'export-session', 'git-fetch', 'git-pull', 'git-push'].includes(id));
    for (const model of visibleModels(runtime.models, disabledModels)) base.push({
      id: `model:${modelIdentity(model.provider, model.id)}`,
      label: `Use model: ${model.name}`,
      icon: Bot,
      disabled: Boolean(modelReason),
      ...(modelReason ? { disabledReason: modelReason } : {}),
      run: () => { if (Boolean(getFateApiOptional())) invoke('Model change', () => getFateApi().setModel(model.provider, model.id)); },
    });
    for (const level of runtime.nextThinkingLevels ?? effectiveModel?.thinkingLevels ?? thinkingLevelSchema.options) base.push({
      id: `thinking:${level}`,
      label: `Thinking level: ${level}`,
      icon: Brain,
      disabled: Boolean(thinkingReason),
      ...(thinkingReason ? { disabledReason: thinkingReason } : {}),
      run: () => { if (Boolean(getFateApiOptional())) invoke('Thinking level change', () => getFateApi().setThinkingLevel(level)); },
    });
    return base;
  }, [actions, atHome, disabledModels, home, runtime, setRuntime]);

  const filteredCommands = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    if (needle) {
      return commands.filter((command) => command.label.toLocaleLowerCase().includes(needle)).slice(0, 40);
    }
    const actions = commands.filter((command) => !command.id.startsWith('thinking:') && !command.id.startsWith('model:')).slice(0, 16);
    const models = commands.filter((command) => command.id.startsWith('model:'));
    return [...actions, ...models];
  }, [commands, query]);
  const entries = useMemo<PaletteEntry[]>(() => [
    ...filteredCommands.map((command) => ({ id: `command:${command.id}`, kind: 'command' as const, command })),
    ...resources.items.map((resource) => ({ id: resource.id, kind: 'resource' as const, resource })),
  ], [filteredCommands, resources.items]);
  const activeIndex = entries.length === 0 ? 0 : Math.min(selectedIndex, entries.length - 1);
  const activeEntry = entries[activeIndex];

  useLayoutEffect(() => {
    if (open) returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, [open]);

  useEffect(() => {
    if (!open || entries.length === 0) return;
    document.getElementById(`palette-option-${activeIndex}`)?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, entries.length, open]);

  useEffect(() => {
    if (!open) return;
    // A previously opened Radix image dialog can own Escape even when the
    // command center opens later. The last-opened palette owns this key first.
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setQuery('');
      setSelectedIndex(0);
      setOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape, true);
    return () => window.removeEventListener('keydown', closeOnEscape, true);
  }, [open, setOpen]);

  const runEntry = (entry: PaletteEntry | undefined) => {
    if (!entry || (entry.kind === 'command' && entry.command.disabled)) return;
    if (entry.kind === 'command') entry.command.run();
    else {
      focusComposer.current = entry.resource.kind === 'session';
      void openResource(entry.resource);
    }
    setQuery('');
    setSelectedIndex(0);
    setOpen(false);
  };

  const renderEntry = (entry: PaletteEntry, index: number) => {
    const command = entry.kind === 'command' ? entry.command : null;
    const resource = entry.kind === 'resource' ? entry.resource : null;
    const Icon = command?.icon ?? resourceIcon(resource!);
    const disabled = command?.disabled === true;
    return (
      <button
        id={`palette-option-${index}`}
        key={entry.id}
        type="button"
        role="option"
        aria-selected={index === activeIndex}
        data-active={index === activeIndex}
        data-kind={entry.kind}
        disabled={disabled}
        title={command?.disabledReason}
        aria-label={command?.label}
        aria-description={command?.disabledReason}
        onMouseEnter={() => setSelectedIndex(index)}
        onClick={() => runEntry(entry)}
      >
        <Icon size={15} />
        {command ? (
          <span className="icon-label">{command.label}</span>
        ) : (
          <span className="palette-item-copy"><strong>{resource!.title}</strong><small>{resource!.subtitle}</small></span>
        )}
        {command?.hint && <kbd className="icon-label">{command.hint}</kbd>}
        {resource && <em>{resourceKind(resource)}</em>}
      </button>
    );
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => {
      setOpen(next);
      if (!next) { setQuery(''); setSelectedIndex(0); }
    }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay command-palette-overlay" />
        <Dialog.Content className="command-palette" aria-describedby="command-description"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const next = afterClose.current;
            afterClose.current = null;
            if (useUiStore.getState().paletteOpen) return;
            // Session navigation can replace the editor that opened the palette.
            const target = focusComposer.current
              ? document.querySelector<HTMLElement>('#pi-composer:enabled, #web-prompt:enabled')
              : returnFocus.current;
            focusComposer.current = false;
            returnFocus.current = null;
            restoreTriggerFocus(target);
            next?.();
          }}>
          <Dialog.Title className="visually-hidden">Command center</Dialog.Title>
          <Dialog.Description id="command-description" className="visually-hidden">Search commands and resources across Fate UI</Dialog.Description>
          <div className="palette-search">
            <Search size={16} />
            <input
              autoFocus
              value={query}
              className="icon-label"
              aria-label="Search commands and resources"
              aria-controls="command-palette-results"
              aria-activedescendant={activeEntry ? `palette-option-${activeIndex}` : undefined}
              placeholder="Search commands and resources…"
              onChange={(event) => { setQuery(event.target.value); setSelectedIndex(0); }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  event.preventDefault();
                  if (entries.length > 0) {
                    const offset = event.key === 'ArrowDown' ? 1 : -1;
                    setSelectedIndex((activeIndex + offset + entries.length) % entries.length);
                  }
                } else if (event.key === 'Enter') {
                  event.preventDefault();
                  runEntry(activeEntry);
                }
              }}
            />
            <Dialog.Close aria-label="Close command center"><SkinGlyph text="x"><X size={15} /></SkinGlyph></Dialog.Close>
          </div>
          <div id="command-palette-results" className="palette-list" role="listbox" aria-label="Commands and resources">
            {filteredCommands.length > 0 && <div className="palette-group-label">Commands</div>}
            {filteredCommands.map((command, index) => renderEntry({ id: `command:${command.id}`, kind: 'command', command }, index))}
            {resources.items.length > 0 && <div className="palette-group-label">Resources</div>}
            {resources.items.map((resource, index) => renderEntry({ id: resource.id, kind: 'resource', resource }, filteredCommands.length + index))}
            {resources.searching && <div className="palette-searching"><span className="preview-spinner" /> Searching project files…</div>}
            {entries.length === 0 && !resources.searching && <p>No commands or resources match “{query.trim()}”</p>}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function resourceIcon(resource: ResourceSearchItem): LucideIcon {
  if (resource.kind === 'file') return FileCode2;
  if (resource.kind === 'browser-tab') return Globe2;
  if (resource.kind === 'pi') return Library;
  if (resource.kind === 'session') return Bot;
  if (resource.surface === 'files') return FileCode2;
  if (resource.surface === 'browser') return Globe2;
  if (resource.surface === 'terminal') return TerminalSquare;
  return Library;
}

function commandErrorMessage(error: unknown): string {
  if (!(error instanceof Error)) return 'The command could not be completed.';
  try {
    const parsed = JSON.parse(error.message) as { message?: unknown };
    return typeof parsed.message === 'string' ? parsed.message : error.message;
  } catch {
    return error.message;
  }
}

function resourceKind(resource: ResourceSearchItem): string {
  if (resource.kind === 'browser-tab') return 'tab';
  if (resource.kind === 'pi') return resource.source === 'skill' ? 'skill' : 'Pi';
  if (resource.kind === 'session') return 'session';
  if (resource.kind === 'file') return 'file';
  return 'resource';
}
