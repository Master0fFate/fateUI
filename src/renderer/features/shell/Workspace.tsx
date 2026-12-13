import { getDesktopApi, getDesktopApiOptional, getWebApiOptional, hasCapability } from '../../platform/api';
import { useRuntimeStore as useWebWorkspaceStore, selectSessionView, canMutateNetwork, currentNetworkScope, type BoundedSnapshot } from '../../stores/runtimeStore';
import { thinkingLevelSchema } from '../../../shared/contracts/ipc';
import { thinkingLabel } from '../../lib/thinkingLabel';
import { GoalMaxRail } from '../goalmaxxing/GoalMaxRail';
import { NetworkConnectionControls } from '../connections/NetworkConnectionControls';
import { ExecutionHostButton } from '../connections/ExecutionHostButton';
import { GoalMaxTaskStrip } from '../goalmaxxing/GoalMaxTaskStrip';
import { unavailableExplanation } from '../../platform/capabilityPolicy';
import { Download, FolderOpen, FolderSearch, MessageSquarePlus, Square, GitPullRequest, Globe2, KeyRound, PanelRightClose, PanelRightOpen, Search, SearchCode, ShieldCheck, ShieldOff, TerminalSquare } from 'lucide-react';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { ResizeHandle } from '../../components/ResizeHandle';
import { IconButton } from '../../components/IconButton';
import { SelectControl } from '../../components/SelectControl';
import { Composer } from '../chat/Composer';
import { ExtensionStatusRail } from '../chat/ExtensionStatusRail';
import { DetailExpansionToggle, detailSessionKey, type DetailExpansionCommand } from '../chat/detailExpansion';
import { selectHasConversationDetails, useRuntimeStore } from '../../stores/runtimeStore';
import { useBrowserStore } from '../../stores/browserStore';
import { BROWSER_PANE_MAX, BROWSER_PANE_MIN, useUiStore } from '../../stores/uiStore';
import { BrowserWorkspace } from '../browser/BrowserWorkspace';
import { WorkspaceActivityPulse } from './WorkspaceActivityPulse';
import { WorkspaceBackground } from '../../background/BackgroundProvider';
import './network-workspace.css';

const TerminalPanel = lazy(() => import('../terminal/TerminalPanel').then((module) => ({ default: module.TerminalPanel })));
const ConversationTimeline = lazy(() => import('../chat/ConversationTimeline').then((module) => ({ default: module.ConversationTimeline })));

function ConversationTimelineFallback() {
  return <section className="conversation" aria-label="Conversation timeline" aria-busy="true" />;
}

const welcomeIntents = {
  inspect: {
    prompt: 'Inspect this codebase. Map its architecture, key entry points, dependencies, and verification workflow, then summarize the most important findings.',
    notice: 'Codebase inspection prompt ready. Review or refine it before sending.',
  },
  ship: {
    prompt: 'Help me ship a focused change in this project. Start by asking what behavior I want to change, then plan, implement, test, and review it.',
    notice: 'Change workflow prompt ready. Add the behavior you want, then send it to Pi.',
  },
} as const;

type WelcomeIntent = keyof typeof welcomeIntents;

const thinkingLevelOptions = thinkingLevelSchema.options.map((level) => ({ value: level, label: thinkingLabel(level) }));

interface WorkspaceProps {
  inspectorCollapsed: boolean;
  onToggleInspector: () => void;
}

export function Workspace(props: WorkspaceProps) {
  return getWebApiOptional() ? <BoundedWorkspace {...props} /> : <DesktopWorkspace {...props} />;
}

export const MAX_SESSION_EXPORT_BYTES = 1024 * 1024;
/** Export only already authorized snapshot excerpts. Never serialize the header or host configuration. */
export function boundedSessionExport(snapshot: BoundedSnapshot): string {
  const encoder = new TextEncoder();
  const header = 'Partial retained transcript — not a full session export.\nOnly current authorized text excerpts are included; media and omitted history are excluded.\nMaximum download: 1 MiB.\n\n';
  const clippedNotice = '\n[Export limit reached. Further retained excerpts are omitted.]\n';
  const chunks = [header];
  let bytes = encoder.encode(header).byteLength;
  const budget = MAX_SESSION_EXPORT_BYTES - encoder.encode(clippedNotice).byteLength;
  for (const item of snapshot.items) {
    const text = `${item.kind === 'tool' ? 'Tool' : item.role ?? 'Message'}${item.name ? `: ${item.name}` : ''}${item.clipped ? ' (clipped)' : ''}\n${item.text}\n\n`;
    const size = encoder.encode(text).byteLength;
    if (bytes + size > budget) { chunks.push(clippedNotice); break; }
    chunks.push(text); bytes += size;
  }
  return chunks.join('');
}

function BoundedWorkspace({ inspectorCollapsed, onToggleInspector }: WorkspaceProps) {
  const web = getWebApiOptional()!;
  const control = web.control;
  const [, updateLease] = useState(0);
  // Expiry affects Send, the terminal and the rest of the workspace together.
  // Read the adapter's host-calibrated clock without renewing control.
  useEffect(() => {
    if (control === null) return;
    const timer = window.setInterval(() => {
      if (web.control !== control) updateLease((tick) => tick + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [web, control]);
  const selected = useWebWorkspaceStore((state) => state.selected);
  const snapshot = useWebWorkspaceStore((state) => state.snapshot);
  const phase = useWebWorkspaceStore((state) => state.phase);
  const error = useWebWorkspaceStore((state) => state.error);
  const sessionView = useRuntimeStore(useShallow(selectSessionView));
  const views = useRuntimeStore((state) => state.networkViews);
  const busy = useRuntimeStore((state) => state.networkBusy);
  const pending = useRuntimeStore((state) => state.pendingReview);
  const mutationError = useRuntimeStore((state) => state.networkError);
  const selectionNotice = useRuntimeStore((state) => state.networkSelectionNotice);
  const [exportError, setExportError] = useState<string | null>(null);
  const terminalOpen = useUiStore((state) => state.terminalOpen);
  const toggleTerminal = useUiStore((state) => state.toggleTerminal);
  const compactMode = useUiStore((state) => state.compactMode);
  const mutate = useRuntimeStore((state) => state.runNetworkMutation);
  const omissions = snapshot?.header.omissions;
  const sessionOptions = views.sessions.status === 'ready' ? views.sessions.value.sessions.map((session) => ({ value: session.id, label: session.title })) : [];
  const sessionValue = sessionOptions.find((option) => option.value === sessionView.sessionId)?.value ?? '';
  const modelOptions = views.models.status === 'ready' ? views.models.value.models.map((model) => ({
    value: JSON.stringify([model.provider, model.id]), label: model.name, detail: model.provider, model,
  })) : [];
  const currentModel = modelOptions.find(({ model }) => model.provider === sessionView.model?.provider && model.id === sessionView.model?.id);
  const hasOmissions = omissions && Object.values(omissions).some(Boolean);
  const exportText = () => {
    const captured = currentNetworkScope();
    const current = useRuntimeStore.getState().snapshot;
    if (!captured || !current || getWebApiOptional() !== web || !web.isConnected
      || captured.header.serverEpoch !== web.serverEpoch || typeof URL.createObjectURL !== 'function') return;
    try {
      const url = URL.createObjectURL(new Blob([boundedSessionExport(current)], { type: 'text/plain;charset=utf-8' }));
      const link = document.createElement('a'); link.href = url; link.download = 'fate-session-retained.txt';
      document.body.append(link); link.click(); link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setExportError(null);
    } catch { setExportError('Local text export is unavailable. No host files or configuration were requested.'); }
  };
  const modelControls = <div className="host-model-controls">
    <SelectControl compact={compactMode} label="Selected model" side="top" value={currentModel?.value ?? ''}
      options={modelOptions} searchable={modelOptions.length > 6} searchLabel="Filter models" searchPlaceholder="Filter models"
      placeholder={sessionView.model?.id ?? (views.models.status === 'ready' ? 'No host model' : `Models ${views.models.status}`)}
      disabled={!canMutateNetwork(web, 'runtime.configure') || !modelOptions.length} onValueChange={(value) => {
        const model = modelOptions.find((option) => option.value === value)?.model;
        if (model) void mutate(web, 'runtime.configure', (scope) => web.setModel(scope, model.provider, model.id));
      }} />
    <SelectControl compact={compactMode} label="Thinking level" side="top" value={sessionView.thinkingLevel ?? ''} options={thinkingLevelOptions}
      placeholder="Thinking" disabled={!canMutateNetwork(web, 'runtime.configure')} onValueChange={(value) => {
        const level = thinkingLevelSchema.safeParse(value);
        if (level.success) void mutate(web, 'runtime.configure', (scope) => web.setThinking(scope, level.data));
      }} />
  </div>;
  return <main className="workspace network-workspace" aria-label="Fate web workspace">
    <header className="workspace-header session-controls" aria-label="Host session controls">
      <SelectControl compact={compactMode} className="session-select" label="Selected session" value={sessionValue} options={sessionOptions}
        searchable={sessionOptions.length > 6} searchPlaceholder="Filter sessions" searchLabel="Filter sessions"
        placeholder={sessionView.sessionId ? 'Current session' : views.sessions.status === 'ready' ? 'No session selected' : `Sessions ${views.sessions.status}`}
        disabled={!canMutateNetwork(web, 'session.select') || !sessionOptions.length}
        onValueChange={(sessionId) => void mutate(web, 'session.select', (scope) => web.selectSession(scope, sessionId))} />
      <IconButton label="New session" terminalLabel="new" disabled={!canMutateNetwork(web, 'session.select')}
        onClick={() => void mutate(web, 'session.select', (scope) => web.createSession(scope))}><MessageSquarePlus size={16} /></IconButton>
      <IconButton label="Export retained text (up to 1 MiB)" aria-label="Export bounded session text" terminalLabel="save"
        disabled={!currentNetworkScope() || !web.isConnected || snapshot?.header.serverEpoch !== web.serverEpoch || typeof URL.createObjectURL !== 'function'}
        onClick={exportText}><Download size={16} /></IconButton>
      {sessionView.activeSessionRunning && <IconButton label="Stop host run" terminalLabel="stop" disabled={!canMutateNetwork(web, 'runtime.abort')}
        onClick={() => void mutate(web, 'runtime.abort', (scope) => web.abort(scope))}><Square size={14} /></IconButton>}
      <IconButton label={terminalOpen ? 'Close terminal' : 'Open terminal'} terminalLabel="term" aria-pressed={terminalOpen}
        disabled={!selected || !hasCapability('manualTerminal')} title={!hasCapability('manualTerminal') ? unavailableExplanation.manualTerminal : undefined}
        onClick={toggleTerminal}><TerminalSquare size={17} /></IconButton>
      <IconButton className="workspace-inspector-toggle" label={inspectorCollapsed ? 'Open inspector' : 'Collapse inspector'} terminalLabel="panel" onClick={onToggleInspector}>
        {inspectorCollapsed ? <PanelRightOpen size={17} /> : <PanelRightClose size={17} />}
      </IconButton>
    </header>
    <NetworkConnectionControls api={web} />
    {error && <div className="runtime-notice" role="alert">{error} No current snapshot is confirmed.</div>}
    {selectionNotice && <p role="status">{selectionNotice}</p>}
    {exportError && <p role="alert">{exportError}</p>}
    {mutationError && <div role="alert"><p>{mutationError}</p>{pending && <><code>{pending.requestId}</code><p>Original target: {pending.scope.label} · {pending.sessionId}</p>
      <button type="button" disabled={busy || !web.isConnected} onClick={() => void useRuntimeStore.getState().reviewNetworkCommand(web)}>Review original command</button></>}</div>}
    {phase === 'synchronizing' && snapshot ? <p role="status">Refreshing · Showing the last known state</p> : null}
    {snapshot && (hasOmissions || snapshot.header.warnings.length > 0) && <div className="host-notice" role="note">
      {omissions?.history && ' Older history omitted.'}{omissions?.media && ' Media omitted.'}
      {omissions?.clippedItems ? ` ${omissions.clippedItems} clipped items.` : ''}
      {omissions?.queueContents && ' Queue contents omitted.'}
      {omissions?.goalText && ' Goal text omitted.'}{omissions?.taskText && ' Task text omitted.'}
      {omissions?.agentText && ' Agent text omitted.'}{omissions?.taskRows && ' Task rows omitted.'}
      {omissions?.agentRows && ' Agent rows omitted.'}
      {snapshot.header.warnings.map((warning, index) => <span key={index}> {warning}</span>)}
    </div>}
    <div className="browser-thread-layout browser-thread-layout--idle"><div className="browser-thread-conversation">
      <section className="welcome welcome--conversation"><GoalMaxRail /><GoalMaxTaskStrip /><Suspense fallback={<ConversationTimelineFallback />}><ConversationTimeline /></Suspense>
        <Composer onOpenProject={() => undefined} connectionControlsMounted networkModelControls={modelControls} />
      </section>
    </div></div>
    {!snapshot && !error && <p role="status">{selected ? 'Loading workspace…' : 'Select a workspace'}</p>}
    {terminalOpen && <Suspense fallback={<div className="terminal-panel terminal-loading">Loading manual terminal…</div>}>
      <TerminalPanel networkPermission={currentNetworkScope()?.header.controls.permissionLevel ?? null} />
    </Suspense>}
  </main>;
}

function DesktopWorkspace({ inspectorCollapsed, onToggleInspector }: WorkspaceProps) {
  const { projectPath, projectName, projectTrusted, sessions } = useRuntimeStore(useShallow((state) => ({
    projectPath: state.runtime.project?.path ?? null,
    projectName: selectSessionView(state).label,
    projectTrusted: state.runtime.project?.trusted === true,
    sessions: state.runtime.sessions,
  })));
  const setRuntime = useRuntimeStore((state) => state.setRuntime);
  const entryCount = useRuntimeStore((state) => state.timelineOrder.length);
  const sessionId = useRuntimeStore((state) => state.runtime.sessionId);
  const hasConversationDetails = useRuntimeStore(selectHasConversationDetails);
  const currentDetailSession = detailSessionKey(projectPath, sessionId);
  const [detailCommand, setDetailCommand] = useState<DetailExpansionCommand>(() => ({ sessionKey: currentDetailSession, revision: 0, expanded: false }));
  useLayoutEffect(() => {
    setDetailCommand((current) => current.sessionKey === currentDetailSession
      ? current
      : { sessionKey: currentDetailSession, revision: 0, expanded: false });
  }, [currentDetailSession]);
  const expansionCommand = detailCommand.sessionKey === currentDetailSession
    ? detailCommand
    : { sessionKey: currentDetailSession, revision: 0, expanded: false };
  const toggleDetails = () => setDetailCommand((current) => {
    const inSession = current.sessionKey === currentDetailSession
      ? current
      : { sessionKey: currentDetailSession, revision: 0, expanded: false };
    return { sessionKey: currentDetailSession, revision: inSession.revision + 1, expanded: !inSession.expanded };
  });
  const lastError = useRuntimeStore((state) => state.runtime.status === 'auth-required' && state.lastError?.code === 'AUTH_REQUIRED'
    && state.runtime.models.length === 0 && getDesktopApiOptional()?.initializeProviderLogin ? null : state.lastError);
  const activeSessionTitle = useMemo(() => sessions?.find((session) => session.active)?.title, [sessions]);
  const terminalOpen = useUiStore((state) => state.terminalOpen);
  const toggleTerminal = useUiStore((state) => state.toggleTerminal);
  const setSidebarCollapsed = useUiStore((state) => state.setSidebarCollapsed);
  const requestComposerDraft = useUiStore((state) => state.requestComposerDraft);
  const browserOpen = useUiStore((state) => state.browserOpen);
  const previewExpanded = useUiStore((state) => Boolean(state.expandedPreview));
  const setBrowserOpen = useUiStore((state) => state.setBrowserOpen);
  const setPaletteOpen = useUiStore((state) => state.setPaletteOpen);
  const browserPaneWidth = useUiStore((state) => state.browserPaneWidth);
  const setBrowserPaneWidth = useUiStore((state) => state.setBrowserPaneWidth);
  const [revealError, setRevealError] = useState<string | null>(null);
  const [projectPending, setProjectPending] = useState(false);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [connectRequest, setConnectRequest] = useState(0);

  useEffect(() => {
    setRevealError(null);
    setProjectError(null);
  }, [projectPath]);

  const openProject = (intent?: WelcomeIntent) => {
    if (!getDesktopApiOptional() || projectPending) { setProjectError('The native project picker is unavailable. Select a registered workspace on the host.'); return; }
    setProjectPending(true); setProjectError(null);
    void getDesktopApi().selectProject().then((state) => {
      if (!state) return;
      setRuntime(state);
      if (state.project) {
        if (!useUiStore.getState().wideLayout) setSidebarCollapsed(false);
        const starter = intent ? welcomeIntents[intent] : null;
        if (starter && state.project.trusted) requestComposerDraft(starter.prompt, true, starter.notice);
      }
    }).catch((error: unknown) => {
      setProjectError(error instanceof Error ? error.message : 'The project could not be opened.');
    }).finally(() => setProjectPending(false));
  };

  const reviewTrust = async () => {
    const api = getDesktopApiOptional();
    if (!api?.openProject || !projectPath || projectTrusted || projectPending) return;
    setProjectPending(true);
    setProjectError(null);
    try {
      // Reuse the native decision. A cancellation returns the unchanged runtime.
      const state = await api.openProject(projectPath);
      if (state.project?.path === projectPath && useRuntimeStore.getState().runtime.project?.path === projectPath) setRuntime(state);
    } catch {
      if (useRuntimeStore.getState().runtime.project?.path === projectPath) setProjectError('Could not reopen this project. Choose the folder again.');
    } finally { setProjectPending(false); }
  };
  const revealProject = async () => {
    if (!hasCapability('localFileOpen') || typeof getDesktopApiOptional()?.revealProject !== 'function') { setRevealError(unavailableExplanation.localFileOpen); return; }
    const revealProjectPath = projectPath;
    setRevealError(null);
    try {
      await getDesktopApi().revealProject();
    } catch (error) {
      if (useRuntimeStore.getState().runtime.project?.path !== revealProjectPath) return;
      setRevealError(error instanceof Error && error.message
        ? error.message
        : 'The project could not be shown in the file browser. Open it again and retry.');
    }
  };
  const toggleBrowser = () => {
    if (!projectTrusted || !hasCapability('nativeBrowser') || !getDesktopApiOptional()) return;
    const opening = !browserOpen;
    setBrowserOpen(opening);
    if (opening) {
      void getDesktopApi().setBrowserMode('agent').then((state) => useBrowserStore.getState().hydrate(state)).catch((error: unknown) => {
        useBrowserStore.getState().setError(error instanceof Error ? error.message : 'The browser could not change state.');
      });
    }
  };
  const projectPresent = projectPath !== null;
  const withoutPi = projectPresent && !projectTrusted;
  const showWelcome = !projectPresent && entryCount === 0;
  const conversationMode = projectPresent || entryCount > 0;
  const browserAvailable = projectTrusted && hasCapability('nativeBrowser');
  const showBrowser = browserAvailable && browserOpen;
  const conversationSurface = withoutPi ? (
    <section className="project-access-off" aria-labelledby="access-off-title">
      <ShieldOff size={28} strokeWidth={1.5} aria-hidden="true" />
      <h1 id="access-off-title">Pi access is off</h1>
      <div>
        <button type="button" disabled={projectPending} onClick={() => void reviewTrust()}>
          <ShieldCheck size={16} aria-hidden="true" />Review project trust
        </button>
        {hasCapability('localFileOpen') && <button type="button" onClick={() => void revealProject()}>
          <FolderSearch size={16} aria-hidden="true" />Show folder
        </button>}
      </div>
    </section>
  ) : (
    <section className={`welcome ${conversationMode ? 'welcome--conversation' : ''}`} aria-labelledby={showWelcome ? 'welcome-title' : undefined}>
      {lastError && (
        <div className="runtime-notice" role="alert">
          <strong>{lastError.message}</strong>
          {lastError.actionable && <span>{lastError.actionable}</span>}
        </div>
      )}
      {showWelcome ? (
        <>
          <div className="welcome-copy">
            <div className="welcome-symbol" aria-hidden="true">ƒ</div>
            <h1 id="welcome-title">Start with your AI connection</h1>
          </div>
          <div className="action-grid">
            <button className="action-card action-card--primary" type="button" onClick={() => setConnectRequest((request) => request + 1)}>
              <span className="action-icon"><KeyRound size={19} /></span><strong>Connect your AI</strong>
            </button>
            <button className="action-card" type="button" disabled={projectPending} onClick={() => openProject()}>
              <span className="action-icon"><FolderOpen size={19} /></span><strong>{projectPending ? 'Opening project…' : 'Open project'}</strong>
            </button>
            <button className="action-card" type="button" disabled={projectPending} onClick={() => openProject('inspect')}><span className="action-icon"><SearchCode size={19} /></span><strong>Inspect codebase</strong></button>
            <button className="action-card" type="button" disabled={projectPending} onClick={() => openProject('ship')}><span className="action-icon"><GitPullRequest size={19} /></span><strong>Ship a change</strong></button>
          </div>
        </>
      ) : entryCount > 0 ? <Suspense fallback={<ConversationTimelineFallback />}><ConversationTimeline expansionCommand={expansionCommand} /></Suspense> : <div className="conversation conversation--empty" aria-hidden="true" />}
      <Composer onOpenProject={() => openProject()} connectRequest={connectRequest} />
    </section>
  );

  return (
    <main className="workspace">
      <WorkspaceBackground />
      <header className="workspace-header">
        <div className="workspace-header-drag">
          <div className="workspace-header-identity">
            <strong>{activeSessionTitle ?? projectName ?? 'Welcome'}</strong>
            {!withoutPi && <WorkspaceActivityPulse />}
          </div>
          <div className="session-controls">
            <ExecutionHostButton />
            <IconButton
              label="Open command palette"
              terminalLabel="cmd"
              className="workspace-command-palette"
              onClick={() => setPaletteOpen(true)}
            ><Search size={17} /></IconButton>
            {!withoutPi && <><IconButton
              label={showBrowser ? 'Close browser' : 'Open browser'}
              terminalLabel="web"
              className="workspace-browser-toggle"
              aria-pressed={showBrowser}
              disabled={!browserAvailable}
              title={!hasCapability('nativeBrowser') ? unavailableExplanation.nativeBrowser : undefined}
              onClick={toggleBrowser}
            ><Globe2 size={17} /></IconButton>
            <IconButton label="Show project in file browser" terminalLabel="dir" onClick={() => void revealProject()} disabled={!projectPresent || !hasCapability('localFileOpen')} title={!hasCapability('localFileOpen') ? unavailableExplanation.localFileOpen : undefined}><FolderSearch size={17} /></IconButton>
            <IconButton
              label={terminalOpen ? 'Close terminal' : 'Open terminal'}
              terminalLabel="term"
              className="workspace-terminal-toggle"
              aria-pressed={terminalOpen}
              onClick={toggleTerminal}
              disabled={!projectTrusted || !hasCapability('manualTerminal')}
              title={!hasCapability('manualTerminal') ? unavailableExplanation.manualTerminal : undefined}
            ><TerminalSquare size={17} /></IconButton></>}
            <IconButton
              label={inspectorCollapsed ? 'Open inspector' : 'Collapse inspector'}
              terminalLabel="panel"
              className="workspace-inspector-toggle"
              aria-pressed={!inspectorCollapsed}
              onClick={onToggleInspector}
            >{inspectorCollapsed ? <PanelRightOpen size={17} /> : <PanelRightClose size={17} />}</IconButton>
          </div>
        </div>
        <div className="workspace-header-drag-tail" aria-hidden="true" />
      </header>
      {!showBrowser && <div className="workspace-status-row">
        {hasConversationDetails && <DetailExpansionToggle command={expansionCommand} onToggle={toggleDetails} />}
        <ExtensionStatusRail />
      </div>}
      {!hasCapability('nativeBrowser') || !hasCapability('manualTerminal') || !hasCapability('localFileOpen')
        ? <div className="project-reveal-error" role="status">Native features unavailable: {[
          !hasCapability('nativeBrowser') && 'browser', !hasCapability('manualTerminal') && 'terminal',
          !hasCapability('localFileOpen') && 'local file opening',
        ].filter(Boolean).join(', ')}. This host does not support them.</div> : null}
      {revealError && <div className="project-reveal-error" role="alert">{revealError}</div>}
      {projectError && <div className="project-reveal-error" role="alert">{projectError}</div>}

      {/* The thread column keeps a stable mount here: the browser pane is
          added and removed as siblings. Swapping the wrapper instead would
          remount the conversation and reset its scroll position. */}
      <div
        className={`browser-thread-layout${showBrowser ? '' : ' browser-thread-layout--idle'}`}
        data-testid={showBrowser ? 'browser-thread-layout' : undefined}
      >
        <div className="browser-thread-conversation">{conversationSurface}</div>
        {showBrowser && (
          <>
            <ResizeHandle
              label="Resize chat and browser"
              value={browserPaneWidth}
              minimum={BROWSER_PANE_MIN}
              maximum={BROWSER_PANE_MAX}
              direction={-1}
              onChange={setBrowserPaneWidth}
              onReset={() => setBrowserPaneWidth(520)}
            />
            <div className="browser-thread-preview" style={{ flexBasis: `${browserPaneWidth}px` }}><BrowserWorkspace visible={!previewExpanded} /></div>
          </>
        )}
      </div>
      {terminalOpen && projectTrusted && hasCapability('manualTerminal') && <Suspense fallback={<div className="terminal-panel terminal-loading">Starting terminal…</div>}><TerminalPanel /></Suspense>}
    </main>
  );
}
