import { PreviewSizeButton } from '../files/PreviewSizeButton';
import * as Tabs from '@radix-ui/react-tabs';
import { Activity, ArrowDown, ArrowUp, BriefcaseBusiness, Check, Files, GitBranch, GitCommitHorizontal, GitCompareArrows, Info, LayoutDashboard, MessagesSquare, Play, Settings2, Sparkles, Target } from 'lucide-react';
import { lazy, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { AppTooltip } from '../../components/AppTooltip';
import { IconButton } from '../../components/IconButton';
import { HostReadStatus } from '../../components/HostReadStatus';
import { DeferredPanel } from '../../components/DeferredPanel';
import { ChangesPanel } from '../diffs/ChangesPanel';
import { gitCounts } from '../diffs/gitCounts';
import { FilesPanel } from '../files/FilesPanel';
import { LazyDiffViewer } from '../files/LazyMonaco';
import { ResourcesPanel } from '../resources/ResourcesPanel';
import { ContextPanel } from './ContextPanel';
import { ActivityPanel } from './ActivityPanel';
import { MonitorDashboardPanel } from './MonitorDashboardPanel';
import { taskFocusScope } from '../goalmaxxing/scopedDraft';
import { currentNetworkScope, useRuntimeStore, type ReadView } from '../../stores/runtimeStore';
import { selectGitStatusView, useWorkspaceStore } from '../../stores/workspaceStore';
import { getWebApiOptional } from '../../platform/api';
import { inspectorDestinationForTab, useUiStore } from '../../stores/uiStore';
import { GoalMaxInspector } from '../goalmaxxing/GoalMaxInspector';
import { useSkinComponents } from '../../skins/SkinProvider';

const SubagentSessionsPanel = lazy(() => import('./SubagentSessionsPanel').then((module) => ({ default: module.SubagentSessionsPanel })));

interface InspectorProps { onCollapse?: () => void }
const changes = { value: 'changes', label: 'Changes', shortLabel: 'Diff', icon: GitCompareArrows } as const;
const files = { value: 'files', label: 'Files', shortLabel: 'Files', icon: Files } as const;
const agents = { value: 'sessions', label: 'Agents', shortLabel: 'Agt', icon: MessagesSquare } as const;
const goal = { value: 'goal', label: 'Goal', shortLabel: 'Goal', icon: Target } as const;
const monitor = { value: 'monitor', label: 'Monitor', shortLabel: 'Mon', icon: LayoutDashboard } as const;
const work = { value: 'work', label: 'Work', shortLabel: 'Work', icon: BriefcaseBusiness } as const;
const run = { value: 'run', label: 'Run', shortLabel: 'Run', icon: Play } as const;
const destinations = [
  { ...work, tabs: [changes, files] },
  { ...run, tabs: [agents, goal, monitor, { value: 'activity', label: 'Activity', shortLabel: 'Act', icon: Activity }] },
  { value: 'system', label: 'System', shortLabel: 'Sys', icon: Settings2, tabs: [
    { value: 'context', label: 'Context', shortLabel: 'Ctx', icon: Info },
    { value: 'resources', label: 'Resources', shortLabel: 'Res', icon: Sparkles },
  ] },
] as const;
const webDestinations = [
  { ...work, tabs: [files, changes] },
  { ...run, tabs: [{ ...agents, label: 'Agents / Tasks', shortLabel: 'Tasks' }, goal, monitor] },
] as const;
function RichRead<T>({ label, state, retry, children }: {
  label: string; state: ReadView<T>; retry?: () => void; children: (value: T) => React.ReactNode;
}) {
  if (state.status !== 'ready') return <HostReadStatus label={label} status={state.status} {...(retry ? { retry } : {})} />;
  return <>{children(state.value)}</>;
}
function HostGitDetails() {
  const web = getWebApiOptional();
  const snapshot = useRuntimeStore((state) => state.snapshot);
  const phase = useRuntimeStore((state) => state.phase);
  const source = useRuntimeStore((state) => state.source);
  const views = useWorkspaceStore((state) => state.hostGit);
  const load = useWorkspaceStore((state) => state.loadNetworkGit);
  const status = selectGitStatusView(useWorkspaceStore.getState(), source);
  const counts = gitCounts(status);
  useEffect(() => { if (web && phase === 'observing') void load(web); }, [web, snapshot, phase, load]);
  const scope = currentNetworkScope();
  if (!web || !scope || views.scopeKey !== scope.key) return <p className="inspector-empty" role="status">
    {scope || phase === 'synchronizing' ? 'Loading changes…' : 'Git status unavailable'}
  </p>;
  const reload = () => { void load(web); };
  if (!web.supports('git.read')) return <section className="host-git" aria-label="Host Git details">
    <p role="status">Git unavailable on this host</p>
  </section>;
  return <section className="host-git" aria-label="Host Git details">
    <RichRead label="changes" state={views.status} retry={reload}>{() => status?.repository ? <>
      <header className="host-git-branch">
        <GitBranch size={15} aria-hidden="true" />
        <strong>{status.branch || 'Detached HEAD'}</strong>
        <span aria-label={`${status.ahead} ahead, ${status.behind} behind`}>
          <ArrowUp size={12} aria-hidden="true" />{status.ahead}<ArrowDown size={12} aria-hidden="true" />{status.behind}
        </span>
      </header>
      <div className="host-git-stat">
        <span>{status.changes.length ? `${status.changes.length} changed${status.truncated ? ' (partial)' : ''}`
          : status.truncated ? 'Partial status' : 'Clean'}</span>
        {status.changes.length > 0 && <>
          <AppTooltip content={`${counts.added.label} · ${counts.removed.label}`}>
            <span role="img" aria-label={`${counts.added.label}, ${counts.removed.label}`}>{counts.added.text} {counts.removed.text}</span>
          </AppTooltip>
          <IconButton label="Review combined diff" terminalLabel="diff" onClick={() => void useWorkspaceStore.getState().readNetworkDiff(web, null)}>
            <GitCompareArrows size={16} />
          </IconButton>
        </>}
      </div>
      <ul>{status.changes.map((change) => <li key={change.path}>
        <button type="button" className="host-git-entry" aria-label={`Review diff ${change.path}`}
          onClick={() => void useWorkspaceStore.getState().readNetworkDiff(web, change.path)}>
          <code>{change.indexStatus}{change.workTreeStatus}</code>
          <span>{change.oldPath && `${change.oldPath} → `}{change.path}</span>
          {views.reviewedPaths.has(change.path) && <Check size={14} aria-label="Reviewed in this view" />}
        </button>
      </li>)}</ul>
    </> : <p>No repository in this workspace.</p>}</RichRead>
    {(views.diff.status !== 'unavailable' || views.combined.status !== 'unavailable') && <section className="host-git-preview" aria-label="Host Git diff">
      {views.diff.status !== 'unavailable' && <RichRead label="diff" state={views.diff}>{(diff) => <><div className="preview-heading"><span>{diff.path}</span>{diff.state === 'text' && <PreviewSizeButton />}</div>{diff.state === 'text'
        ? <><div className="host-diff-viewer"><LazyDiffViewer original={diff.original ?? ''} modified={diff.modified ?? ''} language={diff.language} path={diff.path} /></div>
          <details><summary>Plain text</summary>
            <h4>Original</h4><pre aria-label="Original text">{diff.original ?? ''}</pre>
            <h4>Modified</h4><pre aria-label="Modified text">{diff.modified ?? ''}</pre>
          </details>
          <button type="button" className="host-mark-reviewed" aria-pressed={views.reviewedPaths.has(diff.path)}
            onClick={() => useWorkspaceStore.getState().markNetworkReviewed(diff.path)}>
            <Check size={14} aria-hidden="true" /> Reviewed in this view
          </button></>
        : <p>Diff {diff.state} · Text unavailable</p>}{diff.mediaOmitted && <p>Media omitted.</p>}</>}</RichRead>}
      {views.combined.status !== 'unavailable' && <RichRead label="combined diff" state={views.combined} retry={() => void useWorkspaceStore.getState().readNetworkDiff(web, null)}>{(diff) => <><div className="preview-heading"><span>Combined diff</span><PreviewSizeButton /></div><pre>{diff.patch}</pre>{diff.truncated && <p>Combined diff is partial.</p>}</>}</RichRead>}
    </section>}
    <RichRead label="history" state={views.history} retry={reload}>{(history) => <>
      <h2>History{history.truncated && ' (partial)'}</h2>
      {history.head && <p className="host-git-head" title={history.head}>HEAD · {history.head.slice(0, 10)}</p>}
      <ol>{history.commits.map((commit) => <li key={commit.hash}>
        <button type="button" className="host-git-entry" aria-label={`Inspect commit ${commit.hash}`}
          aria-expanded={views.commit.status === 'ready' && views.commit.value.hash === commit.hash}
          onClick={() => void useWorkspaceStore.getState().readNetworkCommit(web, commit.hash)}>
          <GitCommitHorizontal size={15} aria-hidden="true" />
          <span>{commit.subject}<small title={new Date(commit.authoredAt).toLocaleString()}>
            {commit.hash.slice(0, 8)} · {commit.authorName} · {new Date(commit.authoredAt).toLocaleDateString()}
          </small></span>
        </button>
        {views.commit.status === 'ready' && views.commit.value.hash === commit.hash && <section aria-label="Host commit details">
          <code>{commit.hash}</code>
          <p>{views.commit.value.filesChanged} {views.commit.value.filesChanged === 1 ? 'file' : 'files'} · +{views.commit.value.additions} −{views.commit.value.deletions}</p>
          <ul>{views.commit.value.files.map((file) => <li key={file.path}>{file.status} {file.path}</li>)}</ul>
          {views.commit.value.filesTruncated && <p>Commit file list is partial.</p>}
        </section>}
      </li>)}</ol>
    </>}</RichRead>
    {views.commit.status === 'loading' && <p role="status">Loading commit…</p>}
    {views.commit.status === 'error' && <p role="alert">Couldn’t load the commit.</p>}
  </section>;
}
function RuntimeContextPanel() {
  const runtime = useRuntimeStore(useShallow((state) => ({ contextUsage: state.runtime.contextUsage, tokenTelemetry: state.runtime.tokenTelemetry,
    streaming: state.runtime.streaming, model: state.runtime.model, thinkingLevel: state.runtime.thinkingLevel, project: state.runtime.project, objective: state.runtime.objective })));
  return <ContextPanel runtime={runtime} />;
}
export function Inspector(_props: InspectorProps = {}) {
  const { TabContent } = useSkinComponents();
  const web = getWebApiOptional();
  const withoutPi = useRuntimeStore((state) => state.runtime.project?.trusted === false) && !web;
  const snapshot = useRuntimeStore((state) => state.snapshot);
  const selected = useRuntimeStore((state) => state.selected);
  const webPhase = useRuntimeStore((state) => state.phase);
  const confirmed = webPhase === 'observing' && web?.isConnected && selected && snapshot
    && snapshot.header.workspaceId === selected.workspaceId && snapshot.header.workspaceGeneration === selected.workspaceGeneration ? snapshot : null;
  const webScope = confirmed && selected && confirmed.header.sessionId && confirmed.header.selectionRevision !== undefined
    ? { ...selected, sessionId: confirmed.header.sessionId, selectionRevision: confirmed.header.selectionRevision } : undefined;
  const desktopActiveChildren = useRuntimeStore((state) => state.subagentOrder.reduce((count, id) => {
    const status = state.subagentsById[id]?.status; return count + (status === 'queued' || status === 'running' ? 1 : 0);
  }, 0) + (state.runtime.subagentWorkflows ?? []).filter((workflow) => workflow.status === 'running').length
    + (state.runtime.agentTeams ?? []).reduce((count, team) => count + team.activeTurns, 0));
  const activeChildren = web ? 0 : desktopActiveChildren; // Bounded rows are not lifecycle counts.
  const selectedTab = useUiStore((state) => state.inspectorTab);
  // Each refreshed snapshot remounts the agent list. Carry only the focus
  // target across that boundary, restricted to the newly confirmed scope.
  const [savedTask, setSavedTask] = useState<{ scopeKey: string; focus: { id: string } | 'new' } | null>(null);
  const taskScope = savedTask && taskFocusScope(web);
  useEffect(() => {
    if (!savedTask) return;
    if (selectedTab !== 'sessions' || taskScope !== savedTask.scopeKey || webPhase === 'disconnected' || !web?.control) setSavedTask(null);
  }, [selectedTab, savedTask, taskScope, webPhase, web]);
  useEffect(() => {
    if (!savedTask) return;
    // A second snapshot may replace the first. Stop restoring as soon as the user moves on.
    const clear = () => setSavedTask(null);
    const expiry = setTimeout(clear, 5_000);
    document.addEventListener('keydown', clear, true);
    document.addEventListener('pointerdown', clear, true);
    return () => {
      clearTimeout(expiry);
      document.removeEventListener('keydown', clear, true);
      document.removeEventListener('pointerdown', clear, true);
    };
  }, [savedTask]);
  const setActiveTab = useUiStore((state) => state.setInspectorTab);
  const openDestination = useUiStore((state) => state.openInspectorDestination);
  const availableDestinations = web ? webDestinations : destinations;
  const activeDestination = availableDestinations.find(({ value }) => value === inspectorDestinationForTab(selectedTab)) ?? availableDestinations[0];
  const activeTab = activeDestination.tabs.find(({ value }) => value === selectedTab)?.value ?? activeDestination.tabs[0].value;
  return <aside className="inspector" aria-label="Project inspector">
    <nav className="inspector-primary-nav" aria-label="Inspector destinations">{availableDestinations.map(({ value, label, shortLabel, icon: Icon }) => {
      const isActive = value === activeDestination.value;
      return <AppTooltip key={value} content={label} side="bottom" sideOffset={6}>
        <button type="button" className="inspector-primary-trigger" aria-current={isActive ? 'page' : undefined} aria-label={label}
          onClick={() => { if (!isActive) openDestination(value); }}>
          <TabContent label={label} shortLabel={shortLabel} active={isActive} labelClassName="inspector-primary-label" icon={<Icon size={16} aria-hidden="true" />} />
        </button>
      </AppTooltip>;
    })}</nav>
    <Tabs.Root value={activeTab} onValueChange={(value) => setActiveTab(value as typeof activeTab)} className="inspector-tabs">
      <Tabs.List aria-label={`${activeDestination.label} views`} className="inspector-secondary-tabs"
        data-show-icons={activeDestination.tabs.length <= 2 || undefined} data-host-tabs={web ? true : undefined}>{activeDestination.tabs.map(({ value, label, shortLabel, icon: Icon }) => <AppTooltip content={label} side="bottom" sideOffset={6} wrapTrigger triggerClassName="inspector-secondary-tooltip" key={value}>
        <Tabs.Trigger value={value} className="inspector-secondary-trigger" aria-label={value === 'sessions' ? web ? 'Agents / Tasks' : `Subagent sessions${activeChildren > 0 ? `, ${activeChildren} active` : ''}` : label}>
          <TabContent label={label} shortLabel={shortLabel} active={activeTab === value} labelClassName="inspector-secondary-label" icon={<Icon size={13} strokeWidth={1.75} aria-hidden="true" />} /></Tabs.Trigger></AppTooltip>)}</Tabs.List>
      <Tabs.Content value="changes" className="tab-content">{web ? <HostGitDetails /> : withoutPi
        ? <div className="inspector-empty"><GitBranch size={21} /><strong>Git requires project trust</strong></div>
        : <ChangesPanel />}</Tabs.Content>
      <Tabs.Content value="files" className="tab-content">{withoutPi
        ? <div className="inspector-empty"><Files size={21} /><strong>Files require project trust</strong></div>
        : <FilesPanel />}</Tabs.Content>
      <Tabs.Content value="sessions" className="tab-content">
        <DeferredPanel label="agent sessions" className="inspector-empty">
          <SubagentSessionsPanel key={web ? confirmed?.header.snapshotId : undefined}
            restore={savedTask && confirmed && savedTask.scopeKey === taskScope ? savedTask.focus : null} onSaved={setSavedTask} />
        </DeferredPanel>
      </Tabs.Content>
      <Tabs.Content value="monitor" className="tab-content">{web && !confirmed ? <p className="inspector-empty" role="status">Monitor is not current. Last confirmed {snapshot ? new Date(snapshot.header.capturedAt).toLocaleString() : 'unknown'}; host work may continue. Reconnect or refresh before review.</p>
        : web && !webScope ? <p className="inspector-empty">Monitor requires a confirmed selected session. Unknown does not mean no active work.</p>
          : <MonitorDashboardPanel key={web ? confirmed?.header.snapshotId : undefined} {...(webScope ? { webScope } : {})} />}</Tabs.Content>
      <Tabs.Content value="goal" className="tab-content"><GoalMaxInspector /></Tabs.Content>
      {!web && <><Tabs.Content value="activity" className="tab-content"><ActivityPanel /></Tabs.Content>
        <Tabs.Content value="resources" className="tab-content"><ResourcesPanel /></Tabs.Content><Tabs.Content value="context" className="tab-content"><RuntimeContextPanel /></Tabs.Content></>}
    </Tabs.Root>
  </aside>;
}
