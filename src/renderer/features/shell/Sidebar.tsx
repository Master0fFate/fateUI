import { getFateApi, getFateApiOptional, getDesktopApi, getDesktopApiOptional, getWebApiOptional, hasCapability } from '../../platform/api';
import { useRuntimeStore as useWebWorkspaceStore } from '../../stores/runtimeStore';
import * as Popover from '@radix-ui/react-popover';
import * as Tabs from '@radix-ui/react-tabs';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileDown,
  FileText,
  Folder,
  FolderOpen,
  GripVertical,
  GitBranchPlus,
  GitFork,
  Library,
  MessageCircle,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Settings,
  Shrink,
  Trash2,
  X,
} from 'lucide-react';
import { type DragEvent as ReactDragEvent, type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Virtuoso } from 'react-virtuoso';
import { useShallow } from 'zustand/react/shallow';
import { shallow } from 'zustand/vanilla/shallow';
import type { RuntimeState, SessionBranch, SessionSummary } from '../../../shared/contracts/ipc';
import { serializeSessionReference, SESSION_REFERENCE_TRANSFER_TYPE } from '../../../shared/sessionReferences';
import { AppTooltip } from '../../components/AppTooltip';
import { IconButton } from '../../components/IconButton';
import { MiddleEllipsis } from '../../components/MiddleEllipsis';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useMinuteNow } from '../../components/useMinuteNow';
import { SkinGlyph, useSkinComponents } from '../../skins/SkinProvider';
import { SelectControl } from '../../components/SelectControl';
import { formatRelativeTime } from '../../lib/relativeTime';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';
import { projectPathKey, useProjectStore, type KnownProject } from '../../stores/projectStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { homeSeedFromRuntime, useDesktopHomeStore, useDesktopHomeView } from '../../platform/desktopHome';
import { SidebarResources } from '../resources/SidebarResources';
import { ConversationPaths, conversationPathViews, type ForkAction } from './ConversationPaths';

interface SidebarProps {
  collapsed: boolean;
  onToggle: () => void;
}

const MAX_CACHED_PROJECT_SESSIONS = 250;

interface FolderPreview {
  items: SessionSummary[];
  total: number;
}

// The count and rows must change together, including when the last chat goes away.
function updatePreview(
  previews: Record<string, FolderPreview | null>,
  key: string,
  sessions: SessionSummary[],
): Record<string, FolderPreview | null> {
  let items = sessions;
  if (sessions.length > MAX_CACHED_PROJECT_SESSIONS) {
    const priority = sessions.filter((session) => session.active || session.attention);
    const rest = MAX_CACHED_PROJECT_SESSIONS - priority.length;
    items = rest <= 0 ? priority : priority.concat(sessions.filter((session) => !session.active && !session.attention).slice(0, rest));
  }
  const previous = previews[key];
  if (previous?.total === sessions.length && previous.items.length === items.length
    && items.every((item, index) => shallow(item, previous.items[index]))) return previews;
  return { ...previews, [key]: { items, total: sessions.length } };
}

function navigateFolderMenu(event: KeyboardEvent<HTMLDivElement>): void {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
  if (!items.length) return;
  event.preventDefault();
  const current = items.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
    : current < 0 ? event.key === 'ArrowUp' ? items.length - 1 : 0
      : (current + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
  items[next]?.focus();
}

const attentionLabels = {
  running: 'Session running',
  completed: 'Session completed — new activity',
  error: 'Session error — needs attention',
} as const;

const attentionShortLabels = { running: 'Running', completed: 'New', error: 'Error' } as const;

function sidebarErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return sidebarErrorMessage(error.message, fallback);
  if (typeof error === 'string') {
    const value = error.trim();
    if (!value) return fallback;
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed && typeof parsed === 'object') {
        const record = parsed as Record<string, unknown>;
        for (const key of ['message', 'error', 'reason', 'detail']) {
          if (typeof record[key] === 'string' && record[key].trim()) return sidebarErrorMessage(record[key], fallback);
        }
      }
    } catch { /* Plain bridge errors are already human-readable. */ }
    return value;
  }
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    for (const key of ['message', 'error', 'reason', 'detail']) {
      if (typeof record[key] === 'string' && record[key].trim()) return sidebarErrorMessage(record[key], fallback);
    }
  }
  return fallback;
}

export function Sidebar(props: SidebarProps) {
  return getWebApiOptional() ? <WebSidebar {...props} /> : <DesktopSidebar {...props} />;
}

function WebSidebar({ collapsed, onToggle }: SidebarProps) {
  const home = useDesktopHomeStore();
  const view = useDesktopHomeView();
  const openSettings = useUiStore((state) => state.openSettingsSection);
  const workspaces = useWebWorkspaceStore((state) => state.workspaces);
  const selected = useWebWorkspaceStore((state) => state.selected);
  const select = useWebWorkspaceStore((state) => state.select);
  const phase = useWebWorkspaceStore((state) => state.phase);
  return <aside className={`sidebar host-sidebar ${collapsed ? 'sidebar--collapsed' : ''}`} aria-label="Primary navigation">
    <div className="brand-row"><strong aria-label="Fate UI">ƒ {collapsed ? '' : 'Fate UI'}</strong>
      <IconButton label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} terminalLabel={collapsed ? '>' : '<'} onClick={onToggle}>
        {collapsed ? <ChevronRight size={17} /> : <ChevronLeft size={17} />}
      </IconButton>
    </div>
    {home && <nav className="nav-list" aria-label="Desktop actions">
      <IconButton label="New chat" terminalLabel="new" onClick={() => home.getState().openHome()}><MessageSquarePlus size={17} /></IconButton>
      <IconButton label="Host settings" terminalLabel="cfg" onClick={() => openSettings('hosts')}><Settings size={17} /></IconButton>
    </nav>}
    {!collapsed && <div className="sidebar-expanded-sections">
      <strong>Workspaces</strong>
      {workspaces.length === 0 ? <p>{phase === 'observing' ? 'No registered workspaces returned.' : 'Workspace list is not confirmed. Reconnect or refresh.'}</p> : <nav aria-label="Registered workspaces">
        {workspaces.map((workspace) => <button type="button" className="folder-open" key={`${workspace.workspaceId}:${workspace.workspaceGeneration}`}
          aria-current={view === 'session' && selected?.workspaceId === workspace.workspaceId ? 'page' : undefined}
          title={workspace.label} onClick={() => {
            select(workspace);
            home?.getState().openSession();
            if (useUiStore.getState().wideLayout) useUiStore.getState().setSidebarCollapsed(true);
          }}><Folder size={15} aria-hidden="true" /><MiddleEllipsis value={workspace.label} /></button>)}
      </nav>}
    </div>}
  </aside>;
}

// Format the absolute date only when the user opens the tooltip.
function SessionDetails({ session, context, reason }: { session: SessionSummary; context: string; reason: string | null }) {
  return [session.title, context, new Date(session.modifiedAt).toLocaleString(), reason].filter(Boolean).join('\n');
}

// Build the normalized set once per immutable store update. A chevron click
// only re-renders the affected folder, even when other folders have many chats.
const expandedKeys = new WeakMap<Record<string, boolean>, Set<string>>();
function expandedFolderPaths(paths: Record<string, boolean>): Set<string> {
  let keys = expandedKeys.get(paths);
  if (!keys) {
    keys = new Set(Object.keys(paths).filter((path) => paths[path]).map(projectPathKey));
    expandedKeys.set(paths, keys);
  }
  return keys;
}

interface SessionFolderProps {
  project: KnownProject;
  active: boolean;
  renderHeader: (project: KnownProject, active: boolean, expanded: boolean) => ReactNode;
  renderChildren: (project: KnownProject, active: boolean) => ReactNode;
}

function SessionFolder({ project, active, renderHeader, renderChildren }: SessionFolderProps) {
  const key = projectPathKey(project.path);
  const expanded = useProjectStore((state) => expandedFolderPaths(state.expandedByPath).has(key));
  return (
    <section className={`folder-group${active ? ' folder-group--active' : ''}${expanded ? ' folder-group--expanded' : ''}`}>
      {renderHeader(project, active, expanded)}
      {expanded && renderChildren(project, active)}
    </section>
  );
}

function DesktopSidebar({ collapsed, onToggle }: SidebarProps) {
  const home = useDesktopHomeStore();
  const atHome = useDesktopHomeView() === 'home';
  const { ActionContent, Symbol, TabContent } = useSkinComponents();
  const runtime = useRuntimeStore(useShallow((state) => ({
    project: state.runtime.project,
    sessionId: state.runtime.sessionId,
    status: state.runtime.status,
    streaming: state.runtime.streaming,
    activeSessionRunning: state.runtime.activeSessionRunning,
    runningSessionCount: state.runtime.runningSessionCount,
    sessionOperation: state.runtime.sessionOperation,
    sessionCapabilities: state.runtime.sessionCapabilities,
    sessions: state.runtime.sessions,
    branches: state.runtime.branches,
  })));
  const setRuntime = useRuntimeStore((state) => state.setRuntime);
  const openSettings = useUiStore((state) => state.setSettingsOpen);
  const sidebarTab = useUiStore((state) => state.sidebarTab);
  const setSidebarTab = useUiStore((state) => state.setSidebarTab);
  const setSidebarCollapsed = useUiStore((state) => state.setSidebarCollapsed);
  const showToast = useUiStore((state) => state.showToast);
  const requestComposerDraft = useUiStore((state) => state.requestComposerDraft);
  const musicPlaying = useUiStore((state) => state.musicPlaying);
  const gitBranch = useWorkspaceStore((state) => {
    if (!state.git?.repository || !state.projectPath || !runtime.project) return null;
    return projectPathKey(state.projectPath) === projectPathKey(runtime.project.path) ? state.git.branch : null;
  });
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<'manual' | 'recent' | 'oldest' | 'alphabetical'>('recent');
  const [manualOrder, setManualOrder] = useState<string[]>([]);
  const [draggingSessionId, setDraggingSessionId] = useState<string | null>(null);
  const [dragOverSessionId, setDragOverSessionId] = useState<string | null>(null);
  const [navigationBusy, setNavigationBusy] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [confirmingForkDeleteId, setConfirmingForkDeleteId] = useState<string | null>(null);
  const [forkActionBranchId, setForkActionBranchId] = useState<string | null>(null);
  const [confirmingDeleteAll, setConfirmingDeleteAll] = useState<KnownProject | null>(null);
  const [deleteAllError, setDeleteAllError] = useState<string | null>(null);
  const [openFolderMenuPath, setOpenFolderMenuPath] = useState<string | null>(null);
  const folderMenuTrigger = useRef<HTMLButtonElement | null>(null);
  const folderDialogOpening = useRef(false);
  const [navigatingBranchId, setNavigatingBranchId] = useState<string | null>(null);
  const [sessionName, setSessionName] = useState('');
  const [sessions, setSessions] = useState<SessionSummary[]>(runtime.sessions ?? []);
  const [renderExpanded, setRenderExpanded] = useState(!collapsed);
  const [expandedVisible, setExpandedVisible] = useState(!collapsed);
  const expandedSectionsRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const navigationBusyRef = useRef(false);
  const actionBusyRef = useRef(false);
  const sessionsProjectPath = useRef(runtime.project?.path ?? null);
  const projectNavigationGeneration = useRef(0);
  const navigationIntent = useRef(0);
  const previewsHidden = useRef(collapsed || sidebarTab !== 'sessions');
  const capabilities = runtime.sessionCapabilities;
  const activeSessionRunning = runtime.streaming || runtime.activeSessionRunning === true;
  const anySessionRunning = activeSessionRunning || (runtime.runningSessionCount ?? 0) > 0;
  const replacementBusy = runtime.sessionOperation === true || navigationBusy || actionBusy;
  const operationUnavailableReason = replacementBusy ? 'Wait for the current session operation to finish' : null;
  const worktreeUnavailableReason = operationUnavailableReason
    ?? (anySessionRunning ? 'Stop all active Pi sessions before creating an isolated worktree' : null);
  const sessionIsRunning = (session: SessionSummary) => session.active ? activeSessionRunning : session.attention === 'running';
  const sessionActionDisabled = (session: SessionSummary) => replacementBusy || sessionIsRunning(session);
  const sessionActionTooltip = (session: SessionSummary, action: string) => operationUnavailableReason
    ?? (sessionIsRunning(session) ? `Wait for “${session.title}” to finish` : action);
  const beginSessionDrag = (event: ReactDragEvent<Element>, session: SessionSummary, projectPath: string | null | undefined) => {
    if (!projectPath) { event.preventDefault(); return; }
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('.session-row-actions, .session-rename, .session-delete-confirm, .session-menu-trigger')) { event.preventDefault(); return; }
    setDraggingSessionId(session.id);
    event.dataTransfer.effectAllowed = 'copyMove';
    event.dataTransfer.setData('text/plain', session.id);
    event.dataTransfer.setData(SESSION_REFERENCE_TRANSFER_TYPE, serializeSessionReference({ id: session.id, title: session.title, projectPath }));
  };
  const orderStorageKey = runtime.project ? `fate-ui:session-order:${runtime.project.path}` : null;
  const manualRanks = useMemo(() => new Map(manualOrder.map((id, index) => [id, index])), [manualOrder]);
  const sessionTitleByPath = useMemo(() => new Map(sessions.map((session) => [session.path, session.title])), [sessions]);
  // Shared comparator so background/preview folders render in the SAME order
  // as the active folder — the list stays 1:1 whether a folder is focused or not.
  const compareSessions = (left: SessionSummary, right: SessionSummary): number => {
    if (sort === 'manual') {
      return (manualRanks.get(left.id) ?? Number.MAX_SAFE_INTEGER) - (manualRanks.get(right.id) ?? Number.MAX_SAFE_INTEGER);
    }
    if (sort === 'alphabetical') return left.title.localeCompare(right.title, undefined, { sensitivity: 'base' }) || left.id.localeCompare(right.id);
    const difference = new Date(left.modifiedAt).getTime() - new Date(right.modifiedAt).getTime();
    return (sort === 'oldest' ? difference : -difference) || left.id.localeCompare(right.id);
  };
  const sortedSessions = useMemo(() => [...sessions].sort(compareSessions), [manualRanks, sessions, sort]);

  useEffect(() => {
    const projectPath = runtime.project?.path ?? null;
    const latest = runtime.sessions ?? [];
    if (sessionsProjectPath.current !== projectPath) {
      sessionsProjectPath.current = projectPath;
      setSessions(query.trim() ? [] : latest);
      return;
    }
    if (!query.trim()) {
      setSessions(latest);
      return;
    }
    const latestById = new Map(latest.map((session) => [session.id, session]));
    setSessions((current) => current.flatMap((session) => {
      const refreshed = latestById.get(session.id);
      return refreshed ? [refreshed] : [];
    }));
  }, [query, runtime.project?.path, runtime.sessions]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      navigationBusyRef.current = false;
      actionBusyRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (!orderStorageKey) { setManualOrder([]); return; }
    try {
      const stored = JSON.parse(localStorage.getItem(orderStorageKey) ?? '[]');
      const order = Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [];
      setManualOrder(order);
      setSort(order.length > 0 ? 'manual' : 'recent');
    } catch { setManualOrder([]); setSort('recent'); }
  }, [orderStorageKey]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const root = document.documentElement;
    const skipMotion = root.dataset.reduceMotion === 'true'
      || root.dataset.performanceMode === 'true'
      || (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (skipMotion) {
      setRenderExpanded(!collapsed);
      setExpandedVisible(!collapsed);
      return;
    }
    if (collapsed) {
      setExpandedVisible(false);
      timer = setTimeout(() => setRenderExpanded(false), 100);
    } else {
      timer = setTimeout(() => {
        setRenderExpanded(true);
        requestAnimationFrame(() => setExpandedVisible(true));
      }, 150);
    }
    return () => { if (timer) clearTimeout(timer); };
  }, [collapsed]);
  useEffect(() => {
    const projectPath = runtime.project?.path;
    const canSearchRuntime = Boolean(getFateApiOptional()) && typeof getFateApiOptional()?.listSessions === 'function';
    const canSearchPreview = Boolean(getFateApiOptional()) && typeof getFateApiOptional()?.listProjectSessions === 'function';
    if (collapsed || !query.trim() || !projectPath || (!canSearchRuntime && !canSearchPreview)) return;
    let active = true;
    const timer = setTimeout(() => {
      const search = (runtime.status === 'disconnected' || !canSearchRuntime) && canSearchPreview
        ? getFateApi().listProjectSessions(projectPath, query)
        : getFateApi().listSessions(query);
      void search
        .then((items) => {
          if (!active || !mounted.current) return;
          const latestRuntime = useRuntimeStore.getState().runtime;
          if (latestRuntime.project?.path !== projectPath) return;
          const latest = latestRuntime.sessions;
          if (!latest) {
            setSessions(items);
            return;
          }
          const latestById = new Map(latest.map((session) => [session.id, session]));
          setSessions(items.map((session) => latestById.get(session.id) ?? session));
        })
        .catch(() => {
          if (active && mounted.current) showToast({ kind: 'error', title: 'Session search failed', message: 'Session search could not be refreshed.' });
        });
    }, 150);
    return () => { active = false; clearTimeout(timer); };
  }, [collapsed, query, runtime.project?.path, runtime.sessions, runtime.status, showToast]);

  const acceptNavigationResult = (state: RuntimeState, generation: number | null): boolean => {
    if (generation !== null && generation !== projectNavigationGeneration.current) {
      const current = useRuntimeStore.getState().runtime;
      if (!current.project || !state.project || projectPathKey(current.project.path) !== projectPathKey(state.project.path)) return false;
      if (current.sessionId === state.sessionId) return true;
      if (current.sessionId !== null || (current.status !== 'disconnected' && current.status !== 'initializing')) return false;
    }
    setRuntime(state);
    return true;
  };
  const invokeState = (
    label: string,
    operation: () => Promise<ReturnType<typeof useRuntimeStore.getState>['runtime'] | null>,
    kind: 'navigation' | 'action' = 'action',
  ): boolean => {
    const busyRef = kind === 'navigation' ? navigationBusyRef : actionBusyRef;
    if (navigationBusyRef.current || actionBusyRef.current) return false;
    const origin = useRuntimeStore.getState().runtime;
    const homeNavigation = home?.getState().navigation;
    const navigationGeneration = kind === 'navigation' ? projectNavigationGeneration.current : null;
    const intent = kind === 'navigation' ? ++navigationIntent.current : null;
    if (kind === 'action' && origin.sessionOperation) return false;
    busyRef.current = true;
    const setBusy = kind === 'navigation' ? setNavigationBusy : setActionBusy;
    setBusy(true);
    let pending: ReturnType<typeof operation>;
    try {
      pending = operation();
    } catch (error) {
      pending = Promise.reject(error);
    }
    void pending
      .then((state) => {
        if (!state || !mounted.current || (intent !== null && intent !== navigationIntent.current)) return;
        if (!acceptNavigationResult(state, navigationGeneration)) return;
        if (kind === 'navigation' && state.project) home?.getState().openSession(homeNavigation);
      })
      .catch((error: unknown) => {
        if (mounted.current) showToast({
          kind: 'error',
          title: `${label} failed`,
          message: sidebarErrorMessage(error, 'The session action could not be completed.'),
        });
      })
      .finally(() => {
        busyRef.current = false;
        if (mounted.current) setBusy(false);
      });
    return true;
  };
  // Folder-level focus/open runs WITHOUT the global navigation-busy gate.
  // Folders are isolated Pi agents, so switching to (or opening a session in)
  // another folder must work even while the focused folder is still starting
  // or streaming. The project-navigation generation discards superseded
  // results, and the activation queue serializes the actual opens safely.
  const pendingFolderFocusRef = useRef<{ path: string; destination: string; generation: number } | null>(null);
  const runFolderFocus = (targetPath: string, operation: () => Promise<ReturnType<typeof useRuntimeStore.getState>['runtime'] | null>, destination = 'folder'): void => {
    const navigationGeneration = projectNavigationGeneration.current;
    const homeNavigation = home?.getState().navigation;
    const current = pendingFolderFocusRef.current;
    if (current?.path === targetPath && current.destination === destination && current.generation === navigationGeneration) return;
    const intent = ++navigationIntent.current;
    const request = { path: targetPath, destination, generation: navigationGeneration };
    pendingFolderFocusRef.current = request;
    let pending: ReturnType<typeof operation>;
    try { pending = operation(); }
    catch (error) { pending = Promise.reject(error); }
    void pending
      .then((state) => {
        if (pendingFolderFocusRef.current !== request) return;
        pendingFolderFocusRef.current = null;
        if (!state || !mounted.current || intent !== navigationIntent.current) return;
        if (!acceptNavigationResult(state, navigationGeneration)) return;
        if (state.project && projectPathKey(state.project.path) === projectPathKey(targetPath)) home?.getState().openSession(homeNavigation);
      })
      .catch((error: unknown) => {
        if (pendingFolderFocusRef.current !== request) return;
        pendingFolderFocusRef.current = null;
        if (!mounted.current) return;
        if (navigationGeneration === projectNavigationGeneration.current) showToast({ kind: 'error', title: 'Switching folder failed', message: sidebarErrorMessage(error, 'The project could not be opened.') });
      });
  };
  const switchSession = (session: SessionSummary) => {
    if (!getFateApiOptional() || navigationBusyRef.current || actionBusyRef.current) return;
    const store = useRuntimeStore.getState();
    const origin = store.runtime;
    const homeNavigation = home?.getState().navigation;
    if (session.active && session.id === origin.sessionId && !pendingFolderFocusRef.current) {
      home?.getState().openSession(homeNavigation);
      return;
    }
    if (pendingFolderFocusRef.current && origin.project) {
      const projectPath = origin.project.path;
      runFolderFocus(projectPath, () => getDesktopApi().openProject(projectPath, { sessionId: session.id }), `session:${session.id}`);
      return;
    }
    const generation = store.beginSessionSwitch(session.id);
    if (generation === null) return;
    const intent = ++navigationIntent.current;
    navigationBusyRef.current = true;
    setNavigationBusy(true);
    let pending: Promise<typeof origin>;
    try {
      pending = getFateApi().switchSession(session.id);
    } catch (error) {
      pending = Promise.reject(error);
    }
    void pending
      .then((state) => {
        const latest = useRuntimeStore.getState();
        if (latest.completeSessionSwitch(generation, state, origin, session.id)) {
          if (mounted.current && intent === navigationIntent.current) home?.getState().openSession(homeNavigation);
        } else latest.cancelSessionSwitch(generation, state);
      })
      .catch(async (error: unknown) => {
        if (!mounted.current) return;
        let rollback = origin;
        if (typeof getFateApiOptional()?.getRuntimeState === 'function') {
          try { rollback = await getFateApi().getRuntimeState(); } catch { /* The click-time state is still a safe rollback. */ }
        }
        useRuntimeStore.getState().cancelSessionSwitch(generation, rollback);
        showToast({
          kind: 'error',
          title: 'Switching session failed',
          message: sidebarErrorMessage(error, 'The session action could not be completed.'),
        });
      })
      .finally(() => {
        navigationBusyRef.current = false;
        if (mounted.current) setNavigationBusy(false);
      });
  };
  const selectProject = () => {
    if (!getFateApiOptional() || typeof getDesktopApiOptional()?.selectProject !== 'function') return;
    invokeState('Project selection', async () => {
      const state = await getDesktopApi().selectProject();
      if (state?.project) {
        if (!useUiStore.getState().wideLayout) setSidebarCollapsed(false);
        useProjectStore.getState().setExpanded(state.project.path, true);
      }
      return state;
    }, 'navigation');
  };
  const createSession = () => {
    if (!getFateApiOptional()) return;
    if (pendingFolderFocusRef.current && runtime.project) {
      createSessionInFolder(runtime.project);
      return;
    }
    if (invokeState('Creating session', () => getFateApi().newSession(), 'navigation') && runtime.project) {
      useProjectStore.getState().setExpanded(runtime.project.path, true);
    }
  };
  const beginRename = (session: SessionSummary) => {
    setEditingSessionId(session.id);
    // Pi-generated titles can exceed the user-facing rename contract. Native
    // maxLength does not truncate a value assigned programmatically.
    setSessionName(session.title.slice(0, 120));
  };
  const saveRename = () => {
    const name = sessionName.trim().slice(0, 120);
    if (!editingSessionId || !name || !getFateApiOptional()) return;
    const id = editingSessionId;
    if (invokeState('Renaming session', () => getFateApi().renameSession(id, name))) setEditingSessionId(null);
  };
  // Deletion is non-blocking. A reply can describe the session that was
  // focused at request time even after the user has moved to a different one.
  const reconcileDeletion = (state: RuntimeState) => {
    const current = useRuntimeStore.getState().runtime;
    if (current.project?.path === state.project?.path && current.sessionId === state.sessionId) setRuntime(state);
  };
  const deleteSession = (sessionId: string, projectPath?: string) => {
    if (!getFateApiOptional()) return;
    // Non-blocking: a delete only removes one saved session. Locking the whole
    // list (via invokeState/actionBusy) made every other session unclickable
    // until the disk refresh finished. Run it in the background and update the
    // list when it lands; the activation queue still serializes it safely.
    setConfirmingDeleteId(null);
    void getFateApi().deleteSession(sessionId, projectPath)
      .then((state) => {
        if (!mounted.current) return;
        reconcileDeletion(state);
        const target = projectPath ?? runtime.project?.path;
        if (target && target !== useRuntimeStore.getState().runtime.project?.path) loadPreview(target, 'refresh');
      })
      .catch((error: unknown) => {
        if (mounted.current) showToast({ kind: 'error', title: 'Deleting session failed', message: sidebarErrorMessage(error, 'The session could not be deleted.') });
      });
  };
  const deleteAllSessions = (project: KnownProject) => {
    if (!getFateApiOptional() || typeof getFateApiOptional()?.deleteProjectSessions !== 'function' || replacementBusy || actionBusyRef.current) return;
    actionBusyRef.current = true;
    setActionBusy(true);
    setDeleteAllError(null);
    void getFateApi().deleteProjectSessions(project.path)
      .then(async (result) => {
        if (!mounted.current) return;
        setConfirmingDeleteAll(null);
        loadPreview(project.path, 'refresh');
        if (isActiveProject(project.path)) {
          // The IPC result only carries counts; pull the authoritative state
          // (which the main process refreshed before replying) so the active
          // list never waits on the state.changed event to catch up.
          try {
            const state = await getFateApi().getRuntimeState();
            if (mounted.current) reconcileDeletion(state);
          } catch {
            // The main-process state.changed event reconciles the list instead.
          }
        }
        const skippedMessage = result.skipped > 0 ? ` ${result.skipped} active session${result.skipped === 1 ? '' : 's'} stayed open.` : '';
        showToast({ kind: 'success', title: 'Sessions deleted', message: `Deleted ${result.deleted} session${result.deleted === 1 ? '' : 's'} from ${project.name}.${skippedMessage}` });
      })
      .catch((error: unknown) => {
        if (mounted.current) {
          const message = sidebarErrorMessage(error, 'The folder sessions could not be deleted.');
          setDeleteAllError(message);
          showToast({ kind: 'error', title: 'Could not delete sessions', message });
        }
      })
      .finally(() => {
        actionBusyRef.current = false;
        if (mounted.current) setActionBusy(false);
      });
  };
  const runSessionAction = async (session: SessionSummary, action: 'fork' | 'worktree' | 'clone' | 'compact') => {
    if (!getFateApiOptional() || actionBusyRef.current || navigationBusyRef.current) return;
    const live = useRuntimeStore.getState().runtime;
    const selectedRunning = live.streaming || live.activeSessionRunning === true;
    const targetRunning = session.id === live.sessionId
      ? selectedRunning
      : live.sessions?.find((candidate) => candidate.id === session.id)?.attention === 'running';
    const anyRunning = selectedRunning || (live.runningSessionCount ?? 0) > 0;
    if (targetRunning || live.sessionOperation || (action === 'worktree' && anyRunning)) return;
    actionBusyRef.current = true;
    setActionBusy(true);
    let expectedProjectPath = live.project?.path;
    let expectedSessionId = live.sessionId;
    const applyState = (state: typeof live) => {
      if (!mounted.current) return false;
      const current = useRuntimeStore.getState().runtime;
      const selectionIsExpected = current.project?.path === expectedProjectPath && current.sessionId === expectedSessionId;
      const resultIsCurrent = current.project?.path === state.project?.path && current.sessionId === state.sessionId;
      if (!selectionIsExpected && !resultIsCurrent) return false;
      setRuntime(state);
      expectedProjectPath = state.project?.path;
      expectedSessionId = state.sessionId;
      return true;
    };
    try {
      let state = live;
      if (state.sessionId !== session.id) {
        state = await getFateApi().switchSession(session.id);
        if (!applyState(state)) return;
      }
      if (action === 'clone') {
        applyState(await getFateApi().cloneSession());
      } else if (action === 'compact') {
        applyState(await getFateApi().compact());
      } else {
        const forkPoint = state.forkPoints?.at(-1);
        if (!forkPoint) throw new Error('This session has no user message to fork from.');
        if (action === 'worktree') {
          const result = await getFateApi().createWorktreeSession(forkPoint.entryId);
          if (!applyState(result.state)) return;
          requestComposerDraft(
            result.selectedText,
            true,
            `Isolated worktree ready on ${result.worktree.branch}. Uncommitted source-worktree changes stay behind. Edit the selected prompt, then send it to begin.`,
          );
          showToast({
            kind: 'success',
            title: 'Isolated session ready',
            message: `${result.worktree.branch} is isolated at committed HEAD; uncommitted source changes stay behind. Its first push publishes this exact branch.`,
          });
        } else {
          const result = await getFateApi().forkSession(forkPoint.entryId);
          if (!applyState(result.state)) return;
          requestComposerDraft(
            result.selectedText ?? forkPoint.text,
            true,
            `This new session branches from “${session.title}”. Edit the selected prompt, then send it to continue.`,
          );
          showToast({ kind: 'success', title: 'Fork ready', message: `A new session from “${session.title}” is active. Edit the selected prompt and send when ready.` });
        }
      }
    } catch (error) {
      if (!mounted.current) return;
      showToast({
        kind: 'error',
        title: `${action === 'fork' ? 'Forking' : action === 'worktree' ? 'Creating isolated' : action === 'clone' ? 'Cloning' : 'Compacting'} session failed`,
        message: sidebarErrorMessage(error, 'The session action could not be completed.'),
      });
    } finally {
      actionBusyRef.current = false;
      if (mounted.current) setActionBusy(false);
    }
  };
  const navigateConversationPath = (branch: SessionBranch) => {
    if (branch.active || replacementBusy || capabilities?.navigate !== true) return;
    if (!getFateApiOptional() || typeof getFateApiOptional()?.navigateSessionBranch !== 'function') {
      showToast({ kind: 'error', title: 'Path switching unavailable', message: 'The desktop session bridge cannot navigate conversation paths.' });
      return;
    }
    const origin = useRuntimeStore.getState().runtime;
    actionBusyRef.current = true;
    setActionBusy(true);
    setNavigatingBranchId(branch.id);
    void getFateApi().navigateSessionBranch(branch.id)
      .then((result) => {
        if (!mounted.current) return;
        const current = useRuntimeStore.getState().runtime;
        const selectionMoved = current.project?.path !== origin.project?.path || current.sessionId !== origin.sessionId;
        const resultIsCurrent = current.project?.path === result.state.project?.path && current.sessionId === result.state.sessionId;
        if (selectionMoved && !resultIsCurrent) return;
        useRuntimeStore.getState().hydrateRuntime(result.state);
        if (result.selectedText) {
          requestComposerDraft(result.selectedText, true, 'This path ends at an editable prompt. Edit it, then send to continue from here.');
        }
        showToast({ kind: 'success', title: 'Conversation path switched', message: 'The previous path remains saved and can be restored here.' });
      })
      .catch((error: unknown) => {
        if (mounted.current) showToast({
          kind: 'error',
          title: 'Could not switch conversation path',
          message: sidebarErrorMessage(error, 'That saved path could not be opened.'),
        });
      })
      .finally(() => {
        actionBusyRef.current = false;
        if (mounted.current) {
          setActionBusy(false);
          setNavigatingBranchId(null);
        }
      });
  };
  const runForkAction = (branch: SessionBranch, action: ForkAction) => {
    if (!getFateApiOptional() || replacementBusy || actionBusyRef.current) return;
    if (action === 'delete') {
      if (confirmingForkDeleteId !== branch.id) {
        setConfirmingForkDeleteId(branch.id);
        return;
      }
      if (typeof getFateApiOptional()?.deleteSessionBranch !== 'function') {
        showToast({ kind: 'error', title: 'Deleting fork unavailable', message: 'Restart Fate UI to delete saved conversation forks.' });
        return;
      }
      actionBusyRef.current = true;
      setActionBusy(true);
      setForkActionBranchId(branch.id);
      void getFateApi().deleteSessionBranch(branch.id)
        .then((result) => {
          if (mounted.current) {
            setRuntime(result.state);
            setConfirmingForkDeleteId(null);
            showToast({ kind: 'success', title: 'Fork deleted', message: 'The saved conversation path was removed.' });
          }
        })
        .catch((error: unknown) => {
          if (mounted.current) showToast({ kind: 'error', title: 'Deleting fork failed', message: sidebarErrorMessage(error, 'That fork could not be deleted.') });
        })
        .finally(() => {
          actionBusyRef.current = false;
          if (mounted.current) { setActionBusy(false); setForkActionBranchId(null); }
        });
      return;
    }
    if (typeof getFateApiOptional()?.navigateSessionBranch !== 'function') return;
    actionBusyRef.current = true;
    setActionBusy(true);
    setForkActionBranchId(branch.id);
    void getFateApi().navigateSessionBranch(branch.id)
      .then(async (result) => {
        if (!mounted.current) return;
        useRuntimeStore.getState().hydrateRuntime(result.state);
        const active = result.state.sessions?.find((session) => session.id === result.state.sessionId);
        if (!active) return;
        if (action === 'rename') {
          const label = conversationPathViews(result.state.branches ?? []).find((item) => item.branch.id === branch.id)?.label;
          beginRename({ ...active, ...(label ? { title: label } : {}) });
        }
        else if (action === 'compact') {
          const state = await getFateApi().compact();
          if (mounted.current) setRuntime(state);
        } else if (action === 'fork') {
          const forkPoint = result.state.forkPoints?.at(-1);
          if (!forkPoint) throw new Error('This fork has no user message to branch from.');
          const forked = await getFateApi().forkSession(forkPoint.entryId);
          if (mounted.current) {
            setRuntime(forked.state);
            requestComposerDraft(forked.selectedText ?? forkPoint.text, true, `This new session branches from this fork. Edit the selected prompt, then send to continue.`);
          }
        } else if (action === 'worktree') {
          const forkPoint = result.state.forkPoints?.at(-1);
          if (!forkPoint) throw new Error('This fork has no user message to branch from.');
          const isolated = await getFateApi().createWorktreeSession(forkPoint.entryId);
          if (mounted.current) {
            setRuntime(isolated.state);
            requestComposerDraft(isolated.selectedText, true, `Isolated worktree ready on ${isolated.worktree.branch}. Edit the selected prompt, then send to begin.`);
          }
        } else if (action === 'clone') {
          const cloned = await getFateApi().cloneSession();
          if (mounted.current) setRuntime(cloned);
        }
      })
      .catch((error: unknown) => {
        if (mounted.current) showToast({ kind: 'error', title: 'Fork action failed', message: sidebarErrorMessage(error, 'That fork action could not run.') });
      })
      .finally(() => {
        actionBusyRef.current = false;
        if (mounted.current) { setActionBusy(false); setForkActionBranchId(null); }
      });
  };
  const reorderSession = (targetId: string) => {
    if (!draggingSessionId || draggingSessionId === targetId || query) return;
    const order = sortedSessions.map((session) => session.id).filter((id) => id !== draggingSessionId);
    order.splice(order.indexOf(targetId), 0, draggingSessionId);
    setManualOrder(order);
    setSort('manual');
    if (orderStorageKey) localStorage.setItem(orderStorageKey, JSON.stringify(order));
    setDraggingSessionId(null);
  };

  const compactMode = useUiStore((state) => state.compactMode);
  const compactSessions = useUiStore((state) => state.compactSessions);
  const projects = useProjectStore((state) => state.projects);
  const relativeNow = useMinuteNow(!collapsed && sidebarTab === 'sessions' && (sessions.length > 0 || projects.length > 1));
  const forgetProject = useProjectStore((state) => state.forgetProject);
  const reorderProjects = useProjectStore((state) => state.reorderProjects);
  const toggleFolderExpanded = useProjectStore((state) => state.toggleExpanded);

  const activeProjectPath = runtime.project?.path ?? null;
  const activeProjectKey = projectPathKey(activeProjectPath ?? '');
  useEffect(() => useRuntimeStore.subscribe((next, prev) => {
    const path = next.runtime.project?.path;
    const previous = prev.runtime.project?.path;
    if (path !== previous && projectPathKey(path ?? '') !== projectPathKey(previous ?? '')) {
      const pending = pendingFolderFocusRef.current;
      if (!pending || !path || projectPathKey(path) !== projectPathKey(pending.path)) projectNavigationGeneration.current += 1;
    }
  }), []);
  const previousSessionRef = useRef({ projectKey: activeProjectKey, sessionId: runtime.sessionId });
  useEffect(() => {
    const previous = previousSessionRef.current;
    previousSessionRef.current = { projectKey: activeProjectKey, sessionId: runtime.sessionId };
    if (activeProjectPath && runtime.sessionId && (previous.projectKey !== activeProjectKey || previous.sessionId !== runtime.sessionId)) {
      useProjectStore.getState().setExpanded(activeProjectPath, true);
    }
  }, [activeProjectKey, activeProjectPath, runtime.sessionId]);
  const isActiveProject = (path: string) => projectPathKey(path) === activeProjectKey;
  // Match request tokens and cached rows by the same key. Desktop paths
  // can use backslashes while saved project paths use forward slashes.
  // Missing means loading, null means a failed initial load.
  const [previewsByKey, setPreviewsByKey] = useState<Record<string, FolderPreview | null>>({});
  const [draggingFolderPath, setDraggingFolderPath] = useState<string | null>(null);
  const [dragOverFolderPath, setDragOverFolderPath] = useState<string | null>(null);
  const [folderScrollParent, setFolderScrollParent] = useState<HTMLDivElement | null>(null);
  // Each listing owns a unique token. A forced refresh supersedes that
  // token. An ordinary timer never cancels a slow read that's still useful.
  const previewRequests = useRef(new Map<string, symbol | 'loaded'>());
  const loadPreview = (path: string, mode: 'initial' | 'periodic' | 'refresh') => {
    const key = projectPathKey(path);
    const pending = previewRequests.current.get(key);
    if (mode === 'initial' && pending) return;
    if (mode === 'periodic' && typeof pending === 'symbol') return;
    const api = getFateApiOptional();
    if (typeof api?.listProjectSessions !== 'function') return;
    const token = globalThis.Symbol();
    previewRequests.current.set(key, token);
    const current = () => mounted.current && previewRequests.current.get(key) === token;
    void api.listProjectSessions(path)
      .then((items) => {
        if (!current()) return;
        previewRequests.current.set(key, 'loaded');
        setPreviewsByKey((state) => updatePreview(state, key, items));
      })
      .catch(() => {
        if (!current()) return;
        previewRequests.current.delete(key);
        setPreviewsByKey((state) => state[key] !== undefined ? state : { ...state, [key]: null });
      });
  };
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const folderMatchesQuery = (project: KnownProject) => Boolean(normalizedQuery) && project.name.toLocaleLowerCase().includes(normalizedQuery);
  const visibleProjects = normalizedQuery ? projects.filter((project) => isActiveProject(project.path) || folderMatchesQuery(project)) : projects;
  const previewFor = (path: string) => previewsByKey[projectPathKey(path)];
  const folderSessionCount = (path: string): number | undefined => {
    if (isActiveProject(path)) {
      if (!normalizedQuery && !sessions.length && (runtime.status === 'disconnected' || runtime.status === 'initializing')) {
        return previewFor(path)?.total ?? 0;
      }
      return sessions.length;
    }
    return previewFor(path)?.total;
  };

  useEffect(() => {
    const project = runtime.project;
    if (!project) return;
    const store = useProjectStore.getState();
    store.addProject({ path: project.path, name: project.name });
    const key = projectPathKey(project.path);
    const hasExpansionState = Object.keys(store.expandedByPath).some((path) => projectPathKey(path) === key);
    if (!hasExpansionState) store.setExpanded(project.path, true);
  }, [runtime.project?.path, runtime.project?.name]);

  // Keep one live snapshot, then seed the outgoing preview with the same
  // bounded history used for disk reads. A late listing must not replace it.
  const liveFolder = useRef<{ key: string; items: SessionSummary[]; running: boolean } | null>(null);
  useLayoutEffect(() => {
    const previous = liveFolder.current;
    if (previous && previous.key !== activeProjectKey) {
      liveFolder.current = null;
      const { key } = previous;
      if (useProjectStore.getState().projects.some((project) => projectPathKey(project.path) === key)) {
        const rows = previous.running ? previous.items.map((session) =>
          session.active ? { ...session, attention: 'running' as const } : session) : previous.items;
        previewRequests.current.set(key, 'loaded');
        setPreviewsByKey((state) => updatePreview(state, key, rows));
      }
    }
    if (activeProjectKey && runtime.sessions && (runtime.sessions.length > 0 || runtime.status === 'ready' || runtime.status === 'auth-required')) {
      liveFolder.current = { key: activeProjectKey, items: runtime.sessions, running: activeSessionRunning };
    }
  }, [activeProjectKey, activeSessionRunning, runtime.sessions, runtime.status]);

  useEffect(() => {
    const hidden = collapsed || sidebarTab !== 'sessions';
    const reopened = previewsHidden.current && !hidden;
    previewsHidden.current = hidden;
    if (hidden) return;
    for (const project of projects) {
      if (isActiveProject(project.path) || (normalizedQuery && !folderMatchesQuery(project))) continue;
      // Collapsed folders also display their total number of sessions.
      loadPreview(project.path, reopened && !normalizedQuery ? 'refresh' : 'initial');
    }
  }, [projects, activeProjectPath, query, collapsed, sidebarTab]);

  useEffect(() => {
    const knownKeys = new Set(projects.map((project) => projectPathKey(project.path)));
    setPreviewsByKey((state) => {
      const entries = Object.entries(state).filter(([key]) => knownKeys.has(key));
      return entries.length === Object.keys(state).length ? state : Object.fromEntries(entries);
    });
    for (const key of previewRequests.current.keys()) {
      if (!knownKeys.has(key)) previewRequests.current.delete(key);
    }
  }, [projects]);

  useEffect(() => {
    if (collapsed || sidebarTab !== 'sessions' || query.trim()) return undefined;
    const targets = projects.filter((project) => !isActiveProject(project.path));
    if (!targets.length) return undefined;
    const tick = () => {
      if (document.hidden) return;
      for (const project of targets) loadPreview(project.path, 'periodic');
    };
    const timer = window.setInterval(tick, 15_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [collapsed, query, projects, sidebarTab, activeProjectKey]);

  const switchToProject = (path: string) => {
    if (isActiveProject(path)) return;
    if (!getFateApiOptional()) return;
    const focus = typeof getDesktopApiOptional()?.focusProject === 'function'
      ? getDesktopApi().focusProject
      : getDesktopApi().openProject;
    if (typeof focus !== 'function') return;
    // Folder switch bypasses the global navigation-busy gate (folders are
    // isolated Pi agents). The outgoing folder is seeded from its live
    // sessions; the incoming folder becomes active.
    runFolderFocus(path, () => focus(path));
  };
  const toggleFolder = (project: KnownProject, expanded: boolean) => {
    toggleFolderExpanded(project.path);
    if (!expanded && previewFor(project.path) === null) loadPreview(project.path, 'refresh');
  };
  const openFolder = (project: KnownProject, expanded: boolean) => {
    if (!expanded) toggleFolder(project, expanded);
    if (!isActiveProject(project.path)) switchToProject(project.path);
    else home?.getState().openSession();
  };
  const createSessionInFolder = (project: KnownProject) => {
    if (isActiveProject(project.path) && runtime.status !== 'disconnected' && !pendingFolderFocusRef.current) {
      createSession();
      return;
    }
    if (!getFateApiOptional() || typeof getDesktopApiOptional()?.openProject !== 'function' || replacementBusy) return;
    if (navigationBusyRef.current || actionBusyRef.current) return;
    useProjectStore.getState().setExpanded(project.path, true);
    runFolderFocus(project.path, () => getDesktopApi().openProject(project.path, { newSession: true }), 'new-session');
  };
  const focusForeignSession = (project: KnownProject, session: SessionSummary) => {
    if (!getFateApiOptional() || typeof getDesktopApiOptional()?.openProject !== 'function' || actionBusyRef.current) return;
    // Folder sessions are isolated Pi agents: clicking a session in another
    // folder must work even while the focused folder is starting/streaming.
    // Uses the non-blocking folder-focus helper (generation-guarded, queued).
    runFolderFocus(project.path, () => getDesktopApi().openProject(project.path, { sessionId: session.id }), `session:${session.id}`);
  };
  const forgetFolder = (project: KnownProject) => {
    if (!getFateApiOptional() || typeof getFateApiOptional()?.closeProjectRuntime !== 'function' || isActiveProject(project.path) || navigationBusyRef.current || actionBusyRef.current) return;
    actionBusyRef.current = true;
    setActionBusy(true);
    void getFateApi().closeProjectRuntime(project.path)
      .then(() => {
        if (mounted.current) forgetProject(project.path);
      })
      .catch((error: unknown) => {
        if (mounted.current) showToast({ kind: 'error', title: 'Could not forget folder', message: sidebarErrorMessage(error, 'The project runtime could not be closed.') });
      })
      .finally(() => {
        actionBusyRef.current = false;
        if (mounted.current) setActionBusy(false);
      });
  };
  const revealFolder = (projectPath: string) => {
    if (!hasCapability('localFileOpen') || typeof getDesktopApiOptional()?.revealProjectPath !== 'function') {
      showToast({ kind: 'info', title: 'Reveal unavailable', message: 'This project is on the host. Open it in the host file view.' });
      return;
    }
    void getDesktopApi().revealProjectPath(projectPath).catch((error: unknown) => {
      showToast({ kind: 'error', title: 'Reveal failed', message: sidebarErrorMessage(error, 'The folder could not be revealed.') });
    });
  };
  const reorderFolder = (targetPath: string) => {
    if (!draggingFolderPath || draggingFolderPath === targetPath) return;
    const order = projects.map((project) => project.path).filter((path) => path !== draggingFolderPath);
    order.splice(order.indexOf(targetPath), 0, draggingFolderPath);
    reorderProjects(order);
    setDraggingFolderPath(null);
  };
  const reorderFolderByKeyboard = (path: string, direction: -1 | 1) => {
    const index = projects.findIndex((project) => project.path === path);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= projects.length) return;
    const order = projects.map((project) => project.path);
    [order[index], order[target]] = [order[target]!, order[index]!];
    reorderProjects(order);
  };

  const renderSessionActions = (session: SessionSummary, inMenu = false) => {
    type SessionAction = { key: string; label: string; ariaLabel: string; icon: typeof GitFork; disabled: boolean; onClick: () => void; danger?: boolean; className?: string };
    const exportSession = () => {
      if (!getFateApiOptional() || typeof getDesktopApiOptional()?.exportSession !== 'function') {
        showToast({ kind: 'error', title: 'Export unavailable', message: 'Restart Fate UI to enable session export.' });
        return;
      }
      void getDesktopApi().exportSession().then((result) => {
        if (result.saved) showToast({ kind: 'success', title: 'Session exported', message: result.path ?? 'Saved locally.' });
      }).catch((error: unknown) => {
        showToast({ kind: 'error', title: 'Export failed', message: sidebarErrorMessage(error, 'The session could not be exported.') });
      });
    };
    const actions: SessionAction[] = [
      {
        key: 'export',
        label: session.active ? 'Export session' : 'Open this session to export it',
        ariaLabel: session.active ? `Export ${session.title}` : `Open ${session.title} before exporting it`,
        icon: FileDown,
        disabled: !session.active,
        onClick: exportSession,
      },
      capabilities?.fork ? { key: 'fork', label: sessionActionTooltip(session, 'Branch from latest prompt'), ariaLabel: `Create new session from latest prompt in ${session.title}`, icon: GitFork, disabled: sessionActionDisabled(session), onClick: () => void runSessionAction(session, 'fork') } : null,
      capabilities?.fork ? { key: 'worktree', label: worktreeUnavailableReason ?? 'Create isolated Git worktree', ariaLabel: `Create an isolated Git worktree session from ${session.title}`, icon: GitBranchPlus, disabled: replacementBusy || anySessionRunning, onClick: () => void runSessionAction(session, 'worktree'), className: 'session-worktree-button' } : null,
      capabilities?.clone ? { key: 'clone', label: sessionActionTooltip(session, 'Clone session'), ariaLabel: `Clone ${session.title}`, icon: Copy, disabled: sessionActionDisabled(session), onClick: () => void runSessionAction(session, 'clone') } : null,
      capabilities?.compact ? { key: 'compact', label: sessionActionTooltip(session, 'Compact session context'), ariaLabel: `Compact ${session.title}`, icon: Shrink, disabled: sessionActionDisabled(session), onClick: () => void runSessionAction(session, 'compact') } : null,
      { key: 'rename', label: operationUnavailableReason ?? 'Rename session', ariaLabel: `Rename ${session.title}`, icon: Pencil, disabled: replacementBusy, onClick: () => beginRename(session) },
      { key: 'delete', label: operationUnavailableReason ?? (session.active ? 'Switch to another session before deleting this one' : 'Delete session'), ariaLabel: `Delete ${session.title}`, icon: Trash2, disabled: session.active || replacementBusy, onClick: () => setConfirmingDeleteId(session.id), className: 'session-delete-button', danger: true },
    ].filter((action): action is SessionAction => action !== null);
    return (
      <div className={`session-row-actions${inMenu ? ' session-row-actions--menu' : ''}`} role={inMenu ? 'menu' : undefined}>
        {actions.map((action) => {
          const Icon = action.icon;
          return (
            <AppTooltip key={action.key} content={action.label} wrapTrigger>
              <button type="button" role={inMenu ? 'menuitem' : undefined} className={action.className} aria-label={action.ariaLabel} disabled={action.disabled} onClick={action.onClick}>
                <SkinGlyph text={action.key.slice(0, 3)}><Icon size={13} aria-hidden="true" /></SkinGlyph>
              </button>
            </AppTooltip>
          );
        })}
      </div>
    );
  };
  const renderForeignSessionActions = (session: SessionSummary) => (
    <div className="session-row-actions session-row-actions--menu" role="menu">
      <AppTooltip content="Delete session" wrapTrigger>
        <button type="button" role="menuitem" className="session-delete-button" aria-label={`Delete ${session.title}`} onClick={() => setConfirmingDeleteId(session.id)}>
          <SkinGlyph text="del"><Trash2 size={13} aria-hidden="true" /></SkinGlyph>
        </button>
      </AppTooltip>
    </div>
  );
  const renderSessionRow = (session: SessionSummary) => {
    if (confirmingDeleteId === session.id) {
      return (
        <div className="session-delete-confirm" key={session.id}>
          <span>Delete this session?</span>
          <AppTooltip content="Delete session" wrapTrigger triggerClassName="session-delete-confirm-button session-delete-confirm-button--danger"><button type="button" onClick={() => deleteSession(session.id)}>Delete</button></AppTooltip>
          <AppTooltip content="Cancel deletion" wrapTrigger triggerClassName="session-delete-confirm-button"><button type="button" onClick={() => setConfirmingDeleteId(null)}>Cancel</button></AppTooltip>
        </div>
      );
    }
    if (editingSessionId === session.id) {
      return (
        <form className="session-rename" key={session.id} onSubmit={(event) => { event.preventDefault(); saveRename(); }}>
          <input autoFocus aria-label={`Rename ${session.title}`} value={sessionName} maxLength={120} onChange={(event) => setSessionName(event.target.value)} />
          <AppTooltip content="Save session name" wrapTrigger triggerClassName="session-inline-action"><button type="submit" aria-label="Save session name" disabled={!sessionName.trim()}><SkinGlyph text="ok"><Check size={13} /></SkinGlyph></button></AppTooltip>
          <AppTooltip content="Cancel rename" wrapTrigger triggerClassName="session-inline-action"><button type="button" aria-label="Cancel rename" onClick={() => setEditingSessionId(null)}><SkinGlyph text="x"><X size={13} /></SkinGlyph></button></AppTooltip>
        </form>
      );
    }
    const branch = session.active && !atHome && session.id === runtime.sessionId ? gitBranch : null;
    const fork = session.parentSessionPath ? `Fork of ${sessionTitleByPath.get(session.parentSessionPath) ?? 'another session'}` : null;
    const context = [branch, fork].filter(Boolean).join(' · ');
    return (
      <div
        key={session.id}
        className={`session-row${session.active && !atHome ? ' session-row--current' : ''}${draggingSessionId === session.id ? ' dragging' : ''}${dragOverSessionId === session.id ? ' drag-over' : ''}`} aria-current={session.active && !atHome ? 'page' : undefined}
        draggable={!query}
        onDragStart={(event) => beginSessionDrag(event, session, runtime.project?.path)}
        onDragEnter={() => { if (draggingSessionId !== session.id) setDragOverSessionId(session.id); }}
        onDragOver={(event) => { if (!query) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOverSessionId(null); }}
        onDragEnd={() => { setDraggingSessionId(null); setDragOverSessionId(null); }}
        onDrop={(event) => { event.preventDefault(); reorderSession(session.id); setDragOverSessionId(null); }}
      >
        <AppTooltip
          content={<SessionDetails session={session} context={context} reason={session.active ? null : operationUnavailableReason} />}
          side="right"
          sideOffset={8}
          wrapTrigger
          triggerClassName="session-open-tooltip"
        >
          <button className="session-open" type="button" aria-current={session.active && !atHome || undefined} disabled={session.active && !atHome || replacementBusy} onClick={() => switchSession(session)}>
            <span>{session.parentSessionPath && <GitFork size={11} aria-label="Forked session" />}{session.parentSessionPath ? <span className="session-title-label icon-label">{session.title}</span> : session.title}</span>
            <small className="session-metadata">
              {context && <bdi>{context}</bdi>}
              <MessageCircle size={12} aria-hidden="true" />
              {session.messageCount}
              <span className="visually-hidden"> {session.messageCount === 1 ? 'message' : 'messages'} · updated </span>
              <time dateTime={session.modifiedAt}>{formatRelativeTime(session.modifiedAt, relativeNow)}</time>
            </small>
          </button>
        </AppTooltip>
        {session.active && !atHome && <span className="session-current-label"><Check size={16} aria-hidden="true" /><span>Current</span></span>}
        {!session.active && session.attention && (
          <AppTooltip content={attentionLabels[session.attention]} side="right" sideOffset={6}>
            <span className="session-attention-dot session-status-label" data-attention={session.attention} role="img" aria-label={attentionLabels[session.attention]}>{attentionShortLabels[session.attention]}</span>
          </AppTooltip>
        )}
        {renderSessionActions(session, false)}
      </div>
    );
  };
  // Unified compact session row, shared by the active folder (compact mode)
  // and inactive/preview folders so the design never visibly changes when a
  // folder gains or loses focus. Active-folder rows additionally carry drag
  // reordering and a hover-only actions menu.
  const renderCompactSessionRow = (session: SessionSummary, project: KnownProject, asActiveFolder: boolean) => {
    if (confirmingDeleteId === session.id) {
      return (
        <div className="session-delete-confirm session-delete-confirm--compact" key={session.id}>
          <span>Delete this session?</span>
          <AppTooltip content="Delete session" wrapTrigger triggerClassName="session-delete-confirm-button session-delete-confirm-button--danger"><button type="button" onClick={() => deleteSession(session.id, asActiveFolder ? undefined : project.path)}>Delete</button></AppTooltip>
          <AppTooltip content="Cancel deletion" wrapTrigger triggerClassName="session-delete-confirm-button"><button type="button" onClick={() => setConfirmingDeleteId(null)}>Cancel</button></AppTooltip>
        </div>
      );
    }
    if (asActiveFolder && editingSessionId === session.id) {
      return (
        <form className="session-rename" key={session.id} onSubmit={(event) => { event.preventDefault(); saveRename(); }}>
          <input autoFocus aria-label={`Rename ${session.title}`} value={sessionName} maxLength={120} onChange={(event) => setSessionName(event.target.value)} />
          <AppTooltip content="Save session name" wrapTrigger triggerClassName="session-inline-action"><button type="submit" aria-label="Save session name" disabled={!sessionName.trim()}><SkinGlyph text="ok"><Check size={13} /></SkinGlyph></button></AppTooltip>
          <AppTooltip content="Cancel rename" wrapTrigger triggerClassName="session-inline-action"><button type="button" aria-label="Cancel rename" onClick={() => setEditingSessionId(null)}><SkinGlyph text="x"><X size={13} /></SkinGlyph></button></AppTooltip>
        </form>
      );
    }
    const localRuntimeReady = asActiveFolder && runtime.status !== 'disconnected' && runtime.status !== 'error' && runtime.status !== 'initializing';
    // Other folders are isolated Pi agents, so their sessions stay clickable
    // even while the focused folder is starting/switching. Only the focused
    // folder's own sessions lock during a replacement to avoid conflicts in
    // the same runtime.
    const disabled = (asActiveFolder && replacementBusy) || (localRuntimeReady && session.active && !atHome);
    const openTitle = `${session.active && asActiveFolder ? 'Current: ' : 'Open '}“${session.title}” in ${project.name}`;
    return (
      <div
        key={session.id}
        className={`session-row session-row--preview${session.active && !atHome ? (asActiveFolder ? ' session-row--current' : ' session-row--last-active') : ''}${asActiveFolder && draggingSessionId === session.id ? ' dragging' : ''}${asActiveFolder && dragOverSessionId === session.id ? ' drag-over' : ''}`} aria-current={asActiveFolder && session.active && !atHome ? 'page' : undefined}
        draggable={!query}
        onDragStart={(event) => beginSessionDrag(event, session, project.path)}
        onDragEnd={() => { setDraggingSessionId(null); setDragOverSessionId(null); }}
        {...(asActiveFolder ? {
          onDragEnter: () => { if (draggingSessionId !== session.id) setDragOverSessionId(session.id); },
          onDragOver: (event: React.DragEvent) => { if (!query) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } },
          onDragLeave: (event: React.DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOverSessionId(null); },
          onDrop: (event: React.DragEvent) => { event.preventDefault(); reorderSession(session.id); setDragOverSessionId(null); },
        } : {})}
      >
        <AppTooltip content={`${session.title}${asActiveFolder && !session.active && operationUnavailableReason ? `\n${operationUnavailableReason}` : ''}`} side="right" sideOffset={8} wrapTrigger triggerClassName="session-open-tooltip">
          <button className="session-preview-open" type="button" aria-current={asActiveFolder && session.active && !atHome || undefined} disabled={disabled} onClick={() => localRuntimeReady ? switchSession(session) : focusForeignSession(project, session)} title={openTitle}>
            <span className="session-preview-title">{session.parentSessionPath && <GitFork size={10} aria-label="Forked session" />}{session.title}</span>
            <small>{session.messageCount} {session.messageCount === 1 ? 'message' : 'messages'} · {formatRelativeTime(session.modifiedAt, relativeNow)}</small>
          </button>
        </AppTooltip>
        {asActiveFolder && session.active && !atHome && <span className="session-current-label"><Check size={12} aria-hidden="true" /><span>Current</span></span>}
        {!(asActiveFolder && session.active) && session.attention && (
          <AppTooltip content={attentionLabels[session.attention]} side="right" sideOffset={6}>
            <span className="session-attention-dot session-attention-dot--preview session-status-label" data-attention={session.attention} role="img" aria-label={attentionLabels[session.attention]}>{attentionShortLabels[session.attention]}</span>
          </AppTooltip>
        )}
        <Popover.Root>
          <AppTooltip content="Session actions">
            <Popover.Trigger asChild>
              <button className="session-menu-trigger" type="button" aria-label={`Actions for ${session.title}`}><SkinGlyph text="..."><MoreHorizontal size={14} /></SkinGlyph></button>
            </Popover.Trigger>
          </AppTooltip>
          <Popover.Portal>
            <Popover.Content className="session-action-menu" side="top" align="end" sideOffset={6} onOpenAutoFocus={(event) => event.preventDefault()}>
              {asActiveFolder ? renderSessionActions(session, true) : renderForeignSessionActions(session)}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>
    );
  };
  const renderSessionListItem = (session: SessionSummary, project: KnownProject) => {
    const row = compactSessions ? renderCompactSessionRow(session, project, true) : renderSessionRow(session);
    const branches = runtime.branches;
    if (session.id !== runtime.sessionId || editingSessionId === session.id || confirmingDeleteId === session.id || capabilities?.navigate !== true || !branches || branches.length <= 1) return row;
    return (
      <div className="session-row-with-paths" key={`session-with-paths-${session.id}`}>
        {row}
        <ConversationPaths
          branches={branches}
          busy={replacementBusy}
          pendingId={forkActionBranchId ?? navigatingBranchId}
          onSelect={navigateConversationPath}
          onAction={runForkAction}
          confirmingDeleteId={confirmingForkDeleteId}
          onCancelDelete={() => setConfirmingForkDeleteId(null)}
          compact={compactSessions}
        />
      </div>
    );
  };
  const renderPreviewRows = (project: KnownProject, suppliedItems?: SessionSummary[]) => {
    const preview = previewFor(project.path);
    const items = suppliedItems ?? preview?.items;
    if (!items && preview === null) return <div key="state" className="folder-preview-state folder-preview-state--error">Couldn’t read sessions for this folder.</div>;
    if (!items) return <div key="state" className="folder-preview-state">Scanning sessions…</div>;
    if (!items.length) return <div key="state" className="folder-preview-state">No sessions yet</div>;
    // Apply the same sort as the active folder so the list is 1:1 regardless of focus.
    const sortedItems = [...items].sort(compareSessions);
    const renderPreview = (session: SessionSummary) => renderCompactSessionRow(session, project, isActiveProject(project.path));
    const total = preview?.items === items ? preview.total : items.length;
    const list = sortedItems.length > 100
      ? folderScrollParent
        ? <Virtuoso customScrollParent={folderScrollParent} data={sortedItems} defaultItemHeight={27} itemContent={(_index, session) => renderPreview(session)} />
        : <div className="folder-preview-state">Preparing session list…</div>
      : sortedItems.map(renderPreview);
    return <>{list}{total > sortedItems.length && <div className="folder-preview-state">{sortedItems.length} of {total} sessions</div>}</>;
  };
  const renderFolderHeader = (project: KnownProject, isActive: boolean, expanded: boolean) => {
    const count = isActive && folderMatchesQuery(project) ? (runtime.sessions?.length ?? folderSessionCount(project.path)) : folderSessionCount(project.path);
    const matchIndex = normalizedQuery ? project.name.toLocaleLowerCase().indexOf(normalizedQuery) : -1;
    return (
      <div
        className={`folder-header${isActive ? ' folder-header--active' : ''}${draggingFolderPath === project.path ? ' dragging' : ''}${dragOverFolderPath === project.path ? ' drag-over' : ''}`}
        draggable
        onDragStart={(event) => {
          const target = event.target instanceof Element ? event.target : null;
          if (target?.closest('.folder-chevron, .folder-reorder, .folder-header-actions')) { event.preventDefault(); return; }
          setDraggingFolderPath(project.path);
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', project.path);
        }}
        onDragEnter={() => { if (draggingFolderPath && draggingFolderPath !== project.path) setDragOverFolderPath(project.path); }}
        onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; }}
        onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragOverFolderPath(null); }}
        onDragEnd={() => { setDraggingFolderPath(null); setDragOverFolderPath(null); }}
        onDrop={(event) => { event.preventDefault(); reorderFolder(project.path); setDragOverFolderPath(null); }}
      >
        <button className="folder-chevron" type="button" aria-label={expanded ? `Collapse ${project.name}` : `Expand ${project.name}`} onClick={() => toggleFolder(project, expanded)}>
          <Symbol text={expanded ? '-' : '+'}>{expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</Symbol>
        </button>
        {projects.length > 1 && <AppTooltip content={`Move ${project.name} folder up (ArrowUp/ArrowDown)`} wrapTrigger>
          <button className="folder-reorder" type="button" aria-label={`Move ${project.name} folder up`} onClick={() => reorderFolderByKeyboard(project.path, -1)} onKeyDown={(event) => {
            if (event.key === 'ArrowUp') { event.preventDefault(); reorderFolderByKeyboard(project.path, -1); }
            if (event.key === 'ArrowDown') { event.preventDefault(); reorderFolderByKeyboard(project.path, 1); }
          }}><Symbol text=":"><GripVertical size={12} aria-hidden="true" /></Symbol></button>
        </AppTooltip>}
        <button className="folder-open" type="button" disabled={replacementBusy} onClick={() => openFolder(project, expanded)} title={project.path} aria-current={isActive ? 'true' : undefined}>
          <Symbol text="/"><Folder size={14} aria-hidden="true" /></Symbol>
          {matchIndex < 0 ? <MiddleEllipsis className="folder-name" value={project.name} />
             : <span className="folder-name">{project.name.slice(0, matchIndex)}<mark>{project.name.slice(matchIndex, matchIndex + normalizedQuery.length)}</mark>{project.name.slice(matchIndex + normalizedQuery.length)}</span>}
          {count !== undefined && <span className="folder-count">{count}</span>}
        </button>
        <div className="folder-header-actions">
          <AppTooltip content={home ? 'New chat' : 'New session'} wrapTrigger>
            <button className="folder-new-session" type="button" aria-label={`New session in ${project.name}`} disabled={replacementBusy} onClick={() => createSessionInFolder(project)}><Symbol text="+"><Plus size={13} /></Symbol></button>
          </AppTooltip>
          <Popover.Root open={openFolderMenuPath === project.path} onOpenChange={(open) => setOpenFolderMenuPath(open ? project.path : null)}>
            <AppTooltip content="Folder actions">
              <Popover.Trigger asChild>
                <button className="folder-menu-trigger" type="button" aria-label={`Actions for ${project.name}`} onClick={(event) => { folderMenuTrigger.current = event.currentTarget; }}><ActionContent text="..."><MoreHorizontal size={14} /></ActionContent></button>
              </Popover.Trigger>
            </AppTooltip>
            <Popover.Portal>
              <Popover.Content className="folder-action-menu" role="menu" aria-label={`Actions for ${project.name}`} align="end" sideOffset={6} collisionPadding={8} onKeyDown={navigateFolderMenu} onCloseAutoFocus={(event) => {
                if (folderDialogOpening.current) { event.preventDefault(); folderDialogOpening.current = false; }
              }}>
                <Popover.Close asChild><button type="button" role="menuitem" aria-label="Open this folder" className="folder-action-item" disabled={replacementBusy} onClick={() => openFolder(project, expanded)}><ActionContent text="open folder">Open this folder</ActionContent></button></Popover.Close>
                <Popover.Close asChild><button type="button" role="menuitem" aria-label="Reveal in file manager" className="folder-action-item" disabled={replacementBusy} onClick={() => revealFolder(project.path)}><ActionContent text="reveal folder">Reveal in file manager</ActionContent></button></Popover.Close>
                <Popover.Close asChild><button type="button" role="menuitem" aria-label="Delete all sessions" className="folder-action-item folder-action-item--danger" disabled={replacementBusy} onClick={() => {
                  folderDialogOpening.current = true;
                  setDeleteAllError(null);
                  setConfirmingDeleteAll(project);
                }}><ActionContent text="delete sessions">Delete all sessions</ActionContent></button></Popover.Close>
                <Popover.Close asChild><button type="button" role="menuitem" aria-label="Forget folder" className="folder-action-item folder-action-item--danger" disabled={isActive || replacementBusy} onClick={() => forgetFolder(project)}><ActionContent text="forget folder">Forget folder</ActionContent></button></Popover.Close>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
      </div>
    );
  };

  // Only build rows for the expanded folder that owns them. A hidden list can
  // contain every chat in the workspace and a full set of actions per chat.
  const renderFolderChildren = (project: KnownProject, isActive: boolean) => {
    if (!isActive) return <div className="folder-children folder-preview-list">{renderPreviewRows(project)}</div>;
    const matchingFolder = folderMatchesQuery(project);
    const items = matchingFolder ? [...(runtime.sessions ?? sessions)].sort(compareSessions) : sortedSessions;
    if (runtime.status === 'disconnected' || runtime.status === 'initializing') {
      // Keep the last preview while the focused folder's agent starts again.
      const cached = previewFor(project.path)?.items;
      const preview = (matchingFolder || !normalizedQuery) && !items.length && cached?.length ? cached : items;
      return <div className="folder-children folder-preview-list">{renderPreviewRows(project, preview)}</div>;
    }

    const emptyTitle = normalizedQuery && !matchingFolder ? 'No matching sessions' : 'No sessions yet';
    const renderItem = (session: SessionSummary) => renderSessionListItem(session, project);
    const content = items.length === 0
      ? compactSessions
        ? <div className="folder-preview-state">{emptyTitle}</div>
        : <div className="empty-sessions empty-sessions--inline"><FileText size={19} /><p>{emptyTitle}</p></div>
      : items.length <= 100
        ? items.map(renderItem)
        : folderScrollParent
          ? <Virtuoso customScrollParent={folderScrollParent} data={items} defaultItemHeight={compactSessions ? 27 : 69} itemContent={(_index, session) => renderItem(session)} />
          : <div className="folder-preview-state">Preparing session list…</div>;
    return compactSessions
      ? <div className="folder-children folder-preview-list">{content}</div>
      : <div className="session-list folder-children" aria-label="Sessions">{content}</div>;
  };

  const openNewChat = home ? () => home.getState().openHomeForNewChat(homeSeedFromRuntime(runtime)) : createSession;
  const newChatDisabled = !home && (!runtime.project || replacementBusy);
  return (
    <aside className={`sidebar ${collapsed ? 'sidebar--collapsed' : ''} ${expandedVisible ? 'sidebar--expanded-visible' : ''}`} aria-label="Primary navigation" tabIndex={-1} data-dialog-return-focus>
      {confirmingDeleteAll ? <ConfirmDialog
        title={`Delete sessions from ${confirmingDeleteAll.name}?`}
        message="Saved conversations in this folder will be removed. Active sessions and repository files are kept."
        confirmLabel="Delete sessions"
        busy={actionBusy}
        error={deleteAllError}
        returnFocusTo={folderMenuTrigger.current}
        onCancel={() => setConfirmingDeleteAll(null)}
        onConfirm={() => deleteAllSessions(confirmingDeleteAll)}
      /> : null}
      <div className="window-drag-region" />
      <div className={`brand-row ${collapsed || !renderExpanded ? 'brand-row--compact' : ''}`}>
        {renderExpanded && <div className="brand-mark sidebar-expanded-only" aria-hidden="true">ƒ</div>}
        {renderExpanded && (
          <div className="brand-copy sidebar-expanded-only">
            <div className="brand-title-line">
              <strong>Fate UI</strong>
              {import.meta.env.DEV && (
                <span className="brand-dev-tag" title="Development build — running from the Vite dev server">dev</span>
              )}
              {musicPlaying && (
                <div className="music-equalizer" aria-hidden="true">
                  <i /><i /><i /><i />
                </div>
              )}
            </div>
            {!atHome && runtime.project && <span title={runtime.project.path}>{runtime.project.name}</span>}
          </div>
        )}
        {!collapsed && renderExpanded && <AppTooltip content="Settings" wrapTrigger triggerClassName="sidebar-settings-tooltip">
          <button className="sidebar-settings-button icon-button" type="button" aria-label="Settings" onClick={() => openSettings(true)}>
            <ActionContent text="cfg"><Settings size={16} strokeWidth={2} /></ActionContent>
          </button>
        </AppTooltip>}
        <IconButton label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} terminalLabel={collapsed ? '>' : '<'} onClick={onToggle}>
          {collapsed ? <ChevronRight size={17} /> : <ChevronLeft size={17} />}
        </IconButton>
      </div>

      {renderExpanded && (
        <div ref={expandedSectionsRef} className="sidebar-expanded-sections sidebar-expanded-only">
          <Tabs.Root value={sidebarTab} onValueChange={(value) => setSidebarTab(value as typeof sidebarTab)} className="sidebar-tabs">
            <Tabs.Content value="sessions" className="sidebar-tab-content sidebar-session-panel">
          <div className="sidebar-tab-toolbar session-toolbar">
            {projects.length > 0 ? <label className="session-search sidebar-search">
              <Symbol text="/"><Search size={15} aria-hidden="true" /></Symbol>
              <input className="icon-label" type="search" aria-label="Search sessions" placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)} disabled={!runtime.project} />
            </label> : <span className="session-list-heading">No sessions yet</span>}
            <AppTooltip content={home ? 'New chat' : 'New session'} wrapTrigger triggerClassName="sidebar-toolbar-action sidebar-toolbar-action--primary session-toolbar-action--new">
              <button type="button" aria-label={home ? 'New chat' : 'New session'} disabled={newChatDisabled} onClick={openNewChat}><ActionContent text="new"><Plus size={15} /></ActionContent></button>
            </AppTooltip>
            <AppTooltip content="Open project" wrapTrigger triggerClassName="sidebar-toolbar-action session-toolbar-action--open">
              <button type="button" aria-label="Open project" disabled={replacementBusy} onClick={selectProject}><ActionContent text="open"><FolderOpen size={15} /></ActionContent></button>
            </AppTooltip>
          </div>
          {projects.length > 0 && <div className="session-sort-row">
            <SelectControl
              compact={compactMode}
              label="Sort sessions"
              value={sort}
              className="session-sort-select"
              contentClassName="session-sort-content"
              options={[
                { value: 'manual', label: 'Manual order' },
                { value: 'recent', label: 'Recently modified' },
                { value: 'oldest', label: 'Oldest modified' },
                { value: 'alphabetical', label: 'Alphabetical' },
              ]}
              onValueChange={(value) => setSort(value as typeof sort)}
            />
          </div>}

          <div ref={setFolderScrollParent} className="folder-list" aria-label="Projects">
            {sidebarTab === 'sessions' && visibleProjects.map((project) => (
              <SessionFolder key={project.path} project={project} active={isActiveProject(project.path)}
                renderHeader={renderFolderHeader} renderChildren={renderFolderChildren} />
            ))}
          </div>
            </Tabs.Content>
            <Tabs.Content value="resources" className="sidebar-tab-content"><SidebarResources onOpenProject={selectProject} projectSelectionBusy={replacementBusy} /></Tabs.Content>
            <Tabs.List className="sidebar-primary-nav" aria-label="Sidebar destinations">
              <Tabs.Trigger value="sessions" className="sidebar-primary-trigger" aria-label="Sessions"><TabContent icon={<MessageCircle size={16} aria-hidden="true" />} label="Sessions" active={sidebarTab === 'sessions'} /></Tabs.Trigger>
              <Tabs.Trigger value="resources" className="sidebar-primary-trigger" aria-label="Resources"><TabContent icon={<Library size={16} aria-hidden="true" />} label="Resources" active={sidebarTab === 'resources'} /></Tabs.Trigger>
            </Tabs.List>
          </Tabs.Root>
        </div>
      )}

      {collapsed && !renderExpanded && <nav className="nav-list">
        <AppTooltip content="Settings" wrapTrigger triggerClassName="sidebar-settings-tooltip">
          <button className="sidebar-settings-button sidebar-settings-rail-button" type="button" aria-label="Settings" onClick={() => openSettings(true)}><ActionContent text="cfg"><Settings size={18} /></ActionContent></button>
        </AppTooltip>
        <AppTooltip content={home ? 'New chat' : 'New session'} wrapTrigger>
          <button className="new-session icon-only" type="button" aria-label={home ? 'New chat' : 'New session'} disabled={newChatDisabled} onClick={openNewChat}><ActionContent text="new"><MessageSquarePlus size={17} /></ActionContent></button>
        </AppTooltip>
        <AppTooltip content="Open project" wrapTrigger><button type="button" aria-label="Open project" disabled={replacementBusy} onClick={selectProject}><ActionContent text="dir"><FolderOpen size={18} /></ActionContent></button></AppTooltip>
      </nav>}

    </aside>
  );
}
