import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSnapshot } from '../../client/WebFateApi';
import { UnconfirmedCommand } from '../../client/HttpCommandTransport';
import { installWebFateApi, resetFateApi } from '../platform/api';
import { useWebWorkspaceStore } from '../stores/webWorkspaceStore';
import { useUiStore } from '../stores/uiStore';
import { useRuntimeStore } from '../stores/runtimeStore';
import { App } from './App';
import { clearComposerSessionDrafts } from '../features/chat/Composer';
import { boundedSessionExport, MAX_SESSION_EXPORT_BYTES } from '../features/shell/Workspace';
import { networkFixture, alpha, beta, hostSession, originalRequestId, monitorRowId } from './networkFixture.testSupport';
import type { WireResultOf } from '../../shared/protocol/methods';

// Only layout is replaced. Every shared row, selector, control and typed API remains real.
vi.mock('react-virtuoso', async () => {
  const React = await import('react');
  type Props = { data?: readonly unknown[]; itemContent: (index: number, item: unknown) => ReactNode };
  const Virtuoso = React.forwardRef<{ scrollToIndex: () => void }, Props>(({ data = [], itemContent }, ref) => {
    React.useImperativeHandle(ref, () => ({ scrollToIndex: () => undefined }), []);
    return <div>{data.map((item, index) => <div key={index}>{itemContent(index, item)}</div>)}</div>;
  });
  return { Virtuoso };
});
beforeEach(() => {
  useWebWorkspaceStore.getState().reset();
  useUiStore.setState({ sidebarCollapsed: false, inspectorCollapsed: false, inspectorTab: 'monitor',
    inspectorLastViews: { work: 'files', run: 'monitor', system: 'context' }, selectedAgent: null, toast: null });
});
afterEach(() => { cleanup(); resetFateApi(); useWebWorkspaceStore.getState().reset(); Reflect.deleteProperty(window, 'piDesktop'); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function expectRetainedAlpha() {
  await act(() => vi.dynamicImportSettled());
  const excerpt = await screen.findByRole('article', { name: 'Message excerpt' });
  expect(within(excerpt).getByText('Retained Alpha')).toBeInTheDocument();
}

function canonicalWork(f: ReturnType<typeof networkFixture>) {
  f.host.tasks = { schemaVersion: 1, revision: 2, goalId: null, currentTaskId: 'task-other', updatedAt: 1000,
    tasks: ['task-other', 'task-target'].map((id, order) => ({ id, title: id, detail: '', status: 'todo' as const, required: false,
      source: 'user' as const, goalId: null, goalCriterionId: null, order, verified: false, verifiedAt: null, createdAt: 1000, updatedAt: 1000 })) };
  f.host.teams = [{ id: 'team-target', rootNodeId: 'node-root', status: 'active', selected: true, activeTurns: 0, writerNodeId: null,
    nodesTruncated: false, nodes: [{ id: 'node-root', parentNodeId: null, path: '/root', handle: 'root', status: 'ready',
      permissionLevel: 'edit', writer: false, unreadMessages: 0 }, { id: 'node-target', parentNodeId: 'node-root', path: '/root/child', handle: 'child',
      status: 'ready', permissionLevel: 'edit', writer: false, unreadMessages: 0 }] }];
}
const canonicalTargets = [
  { kind: 'task', taskId: 'task-target' },
  { kind: 'team-node', teamId: 'team-target', nodeId: 'node-target' },
] as const satisfies readonly NonNullable<WireResultOf<'workspace.monitorDetail'>['target']>[];

describe('shared AppShell browser projection', () => {
  const queueItem = { id: '60caa7d8-e3cc-4bc8-97c4-8a1891663238', behavior: 'followUp', text: 'Review Friday’s hours',
    createdAt: 1200, mediaOmitted: false, contextOmitted: false } as const;
  async function queueFixture() {
    clearComposerSessionDrafts();
    useUiStore.setState({ composerDraftRequest: null });
    const f = networkFixture('723894e9-fb1b-4172-abbf-2eedf49773d1', true);
    f.host.queue.items.push(queueItem);
    installWebFateApi(f.api);
    render(<App />);
    await expectRetainedAlpha();
    const edit = await screen.findByRole('button', { name: 'Edit queued text' });
    await waitFor(() => expect(edit).toBeEnabled());
    const editor = () => screen.getByRole('textbox', { name: 'Message to selected host session' });
    return { f, edit, editor };
  }
  it('restores a queued prompt only into the originating browser draft, without sending or forwarding it to desktop', async () => {
    const { f, edit, editor } = await queueFixture();
    f.host.queue.items = [];
    fireEvent.click(edit);
    await waitFor(() => expect(f.api.mutateQueue).toHaveBeenCalledWith(alpha, { id: queueItem.id, action: 'edit' }));
    await waitFor(() => expect(editor()).toHaveValue(queueItem.text));
    await waitFor(() => expect(editor()).toHaveFocus());
    expect(useUiStore.getState().composerDraftRequest).toBeNull();
    expect(f.api.sendPrompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Beta' }));
    await screen.findByText('Retained Beta');
    expect(editor()).toHaveValue('');
    fireEvent.click(screen.getByRole('button', { name: 'Alpha' }));
    await expectRetainedAlpha();
    expect(editor()).toHaveValue(queueItem.text);
  });
  it('keeps the queued item on the host while the composer has other work', async () => {
    const { f, edit, editor } = await queueFixture();
    fireEvent.change(editor(), { target: { value: 'Unsent changes' } });
    expect(edit).toBeDisabled();
    fireEvent.click(edit);
    expect(f.api.mutateQueue).not.toHaveBeenCalled();
    expect(editor()).toHaveValue('Unsent changes');
    fireEvent.change(editor(), { target: { value: '' } });
    expect(edit).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Text context' }));
    fireEvent.change(screen.getByLabelText('Registered project file'), { target: { value: 'hours.md' } });
    fireEvent.click(screen.getByRole('button', { name: 'Attach project file' }));
    expect(edit).toBeDisabled();
  });
  it('never restores a refused queue edit', async () => {
    const { f, edit, editor } = await queueFixture();
    f.api.mutateQueue.mockRejectedValueOnce(new Error('Queue changed'));
    fireEvent.click(edit);
    await waitFor(() => expect(f.api.mutateQueue).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(editor()).toBeEnabled());
    expect(editor()).toHaveValue('');
    expect(useUiStore.getState().composerDraftRequest).toBeNull();
  });
  it('keeps a late queue edit in its originating workspace when the user has already moved on', async () => {
    const { f, edit, editor } = await queueFixture();
    let apply!: () => void;
    f.api.mutateQueue.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { apply = resolve; });
      return f.receipt('runtime.queue');
    });
    fireEvent.click(edit);
    await waitFor(() => expect(f.api.mutateQueue).toHaveBeenCalledTimes(1));
    expect(editor()).toBeDisabled();
    f.host.queue.items = [];
    fireEvent.click(screen.getByRole('button', { name: 'Beta' }));
    await screen.findByText('Retained Beta');
    fireEvent.change(editor(), { target: { value: 'Notes for Beta' } });
    await act(async () => { apply(); });
    expect(editor()).toHaveValue('Notes for Beta');
    fireEvent.click(screen.getByRole('button', { name: 'Alpha' }));
    await expectRetainedAlpha();
    expect(editor()).toHaveValue(queueItem.text);
    expect(f.api.sendPrompt).not.toHaveBeenCalled();
    expect(useUiStore.getState().composerDraftRequest).toBeNull();
  });
  it('exports at most 1 MiB of UTF-8 authorized excerpts and labels the result partial', () => {
    const f = networkFixture();
    const snapshot = f.makeSnapshot(alpha);
    const text = boundedSessionExport({ ...snapshot,
      header: { ...snapshot.header, warnings: ['HOST_CONFIG_PRIVATE_PATH_SENTINEL'] },
      items: Array.from({ length: 90 }, (_, index) => ({ kind: 'message' as const, role: 'assistant' as const,
        id: String(index), timestamp: 1000, text: '🙂'.repeat(4096), clipped: true, mediaOmitted: true })) });
    expect(new TextEncoder().encode(text).byteLength).toBeLessThanOrEqual(MAX_SESSION_EXPORT_BYTES);
    expect(text).toContain('Partial retained transcript');
    expect(text).toContain('Export limit reached');
    expect(text).toContain('assistant (clipped)');
    expect(text).not.toContain('HOST_CONFIG_PRIVATE_PATH_SENTINEL');
    expect(text).not.toContain(alpha.workspaceId);
    expect(f.api.readSnapshot).not.toHaveBeenCalled();
  });
  it('downloads only on explicit action from the confirmed current snapshot, and refuses after loss', async () => {
    const BaseURL = URL;
    const createObjectURL = vi.fn((_object: Blob | MediaSource) => 'blob:authorized-session');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', class extends BaseURL { static override createObjectURL = createObjectURL; static override revokeObjectURL = revokeObjectURL; });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const f = networkFixture(); installWebFateApi(f.api); render(<App />);
    const download = await screen.findByRole('button', { name: 'Export bounded session text' });
    await waitFor(() => expect(download).toBeEnabled());
    expect(createObjectURL).not.toHaveBeenCalled();
    fireEvent.click(download);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0]?.[0];
    expect(blob).toBeInstanceOf(Blob);
    if (!(blob instanceof Blob)) throw new Error('Export did not produce a text Blob.');
    expect(blob.size).toBeLessThanOrEqual(MAX_SESSION_EXPORT_BYTES);
    expect(click).toHaveBeenCalledTimes(1);
    expect(f.api.previewText).not.toHaveBeenCalled();
    act(() => f.disconnect());
    expect(download).toBeDisabled(); fireEvent.click(download);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:authorized-session'));
  });
  it('mounts shared shell without preload, reads bounded snapshot and Monitor through a complete structural API', async () => {
    const f = networkFixture();
    const originalRuntime = useRuntimeStore.getState().runtime;
    installWebFateApi(f.api); render(<App />);
    await expectRetainedAlpha();
    expect(f.api.readSnapshot).toHaveBeenCalledWith(alpha);
    expect(screen.getByRole('navigation', { name: 'Registered workspaces' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Inspector destinations' })).toBeInTheDocument();
    expect(screen.getByRole('main', { name: 'Fate web workspace' })).toBeInTheDocument();
    expect(screen.getByText(/Older history omitted/)).toBeInTheDocument();
    expect(screen.getAllByText(/Media omitted/).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('region', { name: 'Connection status' })).toHaveLength(1);
    expect('piDesktop' in window).toBe(false);
    await waitFor(() => expect(f.api.readMonitor).toHaveBeenCalledWith({ ...alpha, sessionId: hostSession, selectionRevision: 4 }, expect.objectContaining({ section: 'overview', offset: 0, limit: 25 })));
    const dashboard = screen.getByRole('region', { name: 'Monitoring dashboard' });
    fireEvent.click(within(dashboard).getByRole('button', { name: /Tasks/ }));
    await waitFor(() => expect(f.api.readMonitor).toHaveBeenCalledWith({ ...alpha, sessionId: hostSession, selectionRevision: 4 }, expect.objectContaining({ section: 'tasks', offset: 0, limit: 25 })));
    fireEvent.click(await within(dashboard).findByRole('button', { name: 'Next' }));
    await waitFor(() => expect(f.api.readMonitor).toHaveBeenCalledWith({ ...alpha, sessionId: hostSession, selectionRevision: 4 }, expect.objectContaining({ section: 'tasks', offset: 25, limit: 25 })));
    expect(useRuntimeStore.getState().runtime).toBe(originalRuntime);
  });
  it.each(canonicalTargets)('revalidates and focuses the real canonical $kind target, not the first row', async (target) => {
    const f = networkFixture(); canonicalWork(f); f.host.detail.target = target;
    installWebFateApi(f.api); render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: `Open Monitor row ${monitorRowId}` }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open corresponding work' }));
    await waitFor(() => expect(f.api.readMonitorDetail).toHaveBeenCalledTimes(2));
    // The target lives in the lazy Agents panel. Wait for that module on a
    // cold load, then require focus as soon as the selected row appears.
    await act(() => vi.dynamicImportSettled());
    const selector = target.kind === 'task' ? '[data-network-task-id="task-target"]'
      : '[data-team-id="team-target"][data-node-id="node-target"]';
    await waitFor(() => expect(document.querySelector(selector)).toHaveAttribute('data-network-focus', 'true'));
    expect(document.querySelector(selector)).toHaveFocus();
    expect(useRuntimeStore.getState().networkNavigation?.target).toEqual(target);
    expect(document.querySelectorAll('[data-network-focus="true"]')).toHaveLength(1);
    expect(f.api.readMonitorDetail).toHaveBeenLastCalledWith(alpha, monitorRowId);
    expect(f.api.sendPrompt).not.toHaveBeenCalled(); expect(f.api.controlTeam).not.toHaveBeenCalled();
  });
  it.each(['row', 'page', 'section'] as const)('cancels a pending Monitor navigation on a new %s action without stranding or stealing its busy latch', async (action) => {
    const f = networkFixture(); canonicalWork(f);
    const nextRowId = '00000000000000000000000000000002';
    f.host.monitorRows = [...f.host.monitorRows, { ...f.host.monitorRows[0]!, id: nextRowId, title: 'Second Task' }];
    const detailFor = (id: string): WireResultOf<'workspace.monitorDetail'> => ({ ...f.host.detail, id,
      sessionId: hostSession, selectionRevision: 4,
      target: { kind: 'task', taskId: id === monitorRowId ? 'task-other' : 'task-target' } });
    f.api.readMonitorDetail.mockImplementation(async (_scope, id) => detailFor(id));
    installWebFateApi(f.api); render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: `Open Monitor row ${monitorRowId}` }));
    const firstNavigation = await screen.findByRole('button', { name: 'Open corresponding work' });
    let finishOld!: (value: WireResultOf<'workspace.monitorDetail'>) => void;
    f.api.readMonitorDetail.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }));
    fireEvent.click(firstNavigation);
    await waitFor(() => expect(f.api.readMonitorDetail).toHaveBeenCalledTimes(2));
    expect(firstNavigation).toBeDisabled();

    const dashboard = screen.getByRole('region', { name: 'Monitoring dashboard' });
    if (action === 'page') {
      fireEvent.click(within(dashboard).getByRole('button', { name: 'Next' }));
      expect(screen.queryByRole('region', { name: 'Monitor row details' })).not.toBeInTheDocument();
      await waitFor(() => expect(f.api.readMonitor).toHaveBeenCalledWith({ ...alpha, sessionId: hostSession, selectionRevision: 4 },
        expect.objectContaining({ section: 'overview', offset: 25 })));
    } else if (action === 'section') {
      fireEvent.click(within(dashboard).getByRole('button', { name: /Tasks/ }));
      expect(screen.queryByRole('region', { name: 'Monitor row details' })).not.toBeInTheDocument();
      await waitFor(() => expect(f.api.readMonitor).toHaveBeenCalledWith({ ...alpha, sessionId: hostSession, selectionRevision: 4 },
        expect.objectContaining({ section: 'tasks', offset: 0 })));
    }
    fireEvent.click(await screen.findByRole('button', { name: `Open Monitor row ${nextRowId}` }));
    const nextNavigation = await screen.findByRole('button', { name: 'Open corresponding work' });
    await waitFor(() => expect(nextNavigation).toBeEnabled());
    expect(useRuntimeStore.getState().networkNavigation).toBeNull();
    expect(document.querySelector('[data-network-focus="true"]')).not.toBeInTheDocument();

    let finishNew!: (value: WireResultOf<'workspace.monitorDetail'>) => void;
    f.api.readMonitorDetail.mockImplementationOnce(() => new Promise((resolve) => { finishNew = resolve; }));
    fireEvent.click(nextNavigation);
    await waitFor(() => expect(f.api.readMonitorDetail).toHaveBeenCalledTimes(4));
    expect(f.api.readMonitorDetail.mock.calls.map(([, id]) => id)).toEqual([monitorRowId, monitorRowId, nextRowId, nextRowId]);
    expect(f.api.readMonitorDetail).toHaveBeenLastCalledWith(alpha, nextRowId);
    await act(async () => { finishOld(detailFor(monitorRowId)); });
    expect(nextNavigation).toBeDisabled(); // The old finally cannot release the new recheck.
    expect(useRuntimeStore.getState().networkNavigation).toBeNull();
    expect(document.querySelector('[data-network-focus="true"]')).not.toBeInTheDocument();
    expect(useUiStore.getState().inspectorTab).toBe('monitor');

    await act(async () => { finishNew(detailFor(nextRowId)); });
    await waitFor(() => expect(document.querySelector('[data-network-task-id="task-target"]')).toHaveAttribute('data-network-focus', 'true'));
    expect(document.querySelector('[data-network-task-id="task-target"]')).toHaveFocus();
    expect(useRuntimeStore.getState().networkNavigation?.target).toEqual({ kind: 'task', taskId: 'task-target' });
    expect(document.querySelector('[data-network-task-id="task-other"][data-network-focus="true"]')).not.toBeInTheDocument();
    expect(document.querySelectorAll('[data-network-focus="true"]')).toHaveLength(1);
    expect(f.api.sendPrompt).not.toHaveBeenCalled(); expect(f.api.controlTeam).not.toHaveBeenCalled();
  });
  it.each(['changed', 'removed'] as const)('refuses a %s canonical source on navigation without selecting a replacement row', async (mode) => {
    const f = networkFixture(); canonicalWork(f); f.host.detail.target = canonicalTargets[0];
    installWebFateApi(f.api); render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: `Open Monitor row ${monitorRowId}` }));
    const navigate = await screen.findByRole('button', { name: 'Open corresponding work' });
    if (mode === 'changed') f.host.detail.target = { kind: 'task', taskId: 'task-other' };
    else if (f.host.tasks) f.host.tasks.tasks = f.host.tasks.tasks.filter((task) => task.id !== 'task-target');
    fireEvent.click(navigate);
    expect(await screen.findByText(/Source target cannot be confirmed/)).toBeInTheDocument();
    expect(useRuntimeStore.getState().networkNavigation).toBeNull();
    expect(document.querySelector('[data-network-focus="true"]')).not.toBeInTheDocument();
    expect(useUiStore.getState().inspectorTab).toBe('monitor');
    expect(f.api.sendPrompt).not.toHaveBeenCalled();
  });
  it('separates loading, failed, and partial Git status and lets an observer retry the read', async () => {
    const f = networkFixture();
    Object.assign(f.host.git, { repository: true, branch: 'main', truncated: true });
    let reject!: (error: Error) => void;
    installWebFateApi(f.api); render(<App />);
    await expectRetainedAlpha();
    // The composer has already requested the branch name.
    vi.mocked(f.api.readGitStatus).mockClear().mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
    act(() => useUiStore.getState().setInspectorTab('changes'));
    const git = within(await screen.findByRole('region', { name: 'Host Git details' }));
    await waitFor(() => expect(f.api.readGitStatus).toHaveBeenCalledTimes(1));
    expect(git.getByText('Loading changes…')).toBeInTheDocument();
    expect(git.queryByText(/retry|clean/i)).toBeNull();
    await act(async () => reject(new Error('transient connection error')));
    expect(git.getByRole('alert')).toHaveTextContent('Couldn’t load changes');
    fireEvent.click(git.getByRole('button', { name: 'Retry changes' }));
    expect(await git.findByText('Partial status')).toBeInTheDocument();
    expect(git.queryByText(/clean/i)).toBeNull();
    expect(f.api.readGitStatus).toHaveBeenCalledTimes(2);
    expect(f.api.claimControl).not.toHaveBeenCalled();
  });
  it('identifies unavailable host features once, without offering a pointless refresh', async () => {
    const f = networkFixture();
    vi.mocked(f.api.supports).mockImplementation((cap) => cap !== 'git.read');
    useUiStore.setState({ inspectorTab: 'changes' });
    installWebFateApi(f.api); render(<App />);
    const git = within(await screen.findByRole('region', { name: 'Host Git details' }));
    expect(await git.findByText('Git unavailable on this host')).toBeInTheDocument();
    expect(git.queryByText(/refresh|retry|clean|no repository/i)).toBeNull();
    expect(f.api.readGitStatus).not.toHaveBeenCalled();
  });
  it('shows the difference between no teams and an agent list that failed to load', async () => {
    const f = networkFixture();
    vi.mocked(f.api.readAgents).mockRejectedValueOnce(new Error('timeout'));
    installWebFateApi(f.api); render(<App />);
    await expectRetainedAlpha();
    act(() => useUiStore.getState().setInspectorTab('sessions'));
    const panel = within(await screen.findByRole('region', { name: 'Host agents and tasks' }));
    expect(await panel.findByText('No teams')).toBeVisible();
    expect(panel.getByRole('alert')).toHaveTextContent('Couldn’t load agents');
    expect(panel.queryByText('No agents')).toBeNull();
    fireEvent.click(panel.getByRole('button', { name: 'Retry agents' }));
    expect(await panel.findByText('No agents')).toBeVisible();
    expect(panel.getByText('No tasks')).toBeVisible();
    expect(f.api.readAgents).toHaveBeenCalledTimes(2);
    expect(f.api.claimControl).not.toHaveBeenCalled();
  });
  it('preserves the task title after a failed create without replaying it on remount', async () => {
    const f = networkFixture('723894e9-fb1b-4172-abbf-2eedf49773d3', true);
    f.api.createTask.mockRejectedValueOnce(new Error('Host did not accept the task.'));
    useUiStore.setState({ inspectorTab: 'sessions' });
    installWebFateApi(f.api); render(<App />);
    const title = await screen.findByRole('textbox', { name: 'Task title' });
    fireEvent.change(title, { target: { value: 'Check Saturday' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create task' }));
    await waitFor(() => expect(useRuntimeStore.getState().networkError).toBeTruthy());
    expect(title).toHaveValue('Check Saturday');
    act(() => useUiStore.getState().setInspectorTab('monitor'));
    expect(title).not.toBeInTheDocument();
    act(() => useUiStore.getState().setInspectorTab('sessions'));
    expect(await screen.findByRole('textbox', { name: 'Task title' })).toHaveValue('Check Saturday');
    expect(f.api.createTask).toHaveBeenCalledTimes(1);
  });
  it('edits one task at a time and sends the changed fields together, only on explicit save', async () => {
    const f = networkFixture('723894e9-fb1b-4172-abbf-2eedf49773d2', true);
    canonicalWork(f);
    useUiStore.setState({ inspectorTab: 'sessions' });
    installWebFateApi(f.api); render(<App />);
    const panel = within(await screen.findByRole('region', { name: 'Host agents and tasks' }));
    fireEvent.click(await panel.findByRole('button', { name: 'Edit task task-other' }));
    const task = within(panel.getByRole('group', { name: 'Edit task task-other' }));
    expect(task.getByLabelText('Title')).toHaveFocus();
    fireEvent.change(task.getByLabelText('Title'), { target: { value: 'Plan' } });
    fireEvent.click(task.getByLabelText('Required'));
    expect(task.getByRole('button', { name: 'Move task down' })).toBeDisabled();
    fireEvent.click(panel.getByRole('button', { name: 'Edit task task-target' }));
    expect(panel.getAllByRole('group', { name: /^Edit task / })).toHaveLength(1);
    expect(panel.getByLabelText('Title')).toHaveValue('task-target');
    expect(panel.getByLabelText('Required')).not.toBeChecked();
    fireEvent.click(panel.getByRole('button', { name: 'Edit task task-other' }));
    expect(panel.getByLabelText('Title')).toHaveValue('Plan');
    expect(panel.getByLabelText('Required')).toBeChecked();
    expect(f.api.updateTask).not.toHaveBeenCalled();
    expect(f.api.reorderTasks).not.toHaveBeenCalled();
    fireEvent.click(panel.getByRole('button', { name: 'Save task' }));
    await waitFor(() => expect(f.api.updateTask).toHaveBeenCalledWith(alpha, { id: 'task-other', title: 'Plan', required: true }));
    expect(f.api.updateTask).toHaveBeenCalledTimes(1);
  });
  it('shows bounded Team status without user lifecycle actions even on a control link', async () => {
    const f = networkFixture(undefined, true); canonicalWork(f);
    useUiStore.setState({ inspectorTab: 'sessions' }); installWebFateApi(f.api); render(<App />);
    const team = await screen.findByRole('region', { name: 'Team team-target' });
    expect(within(team).getByRole('heading')).toHaveTextContent('team-target · active');
    expect(within(team).queryByRole('button', { name: /pause|reset|delete|interrupt|queue/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create team' })).not.toBeInTheDocument();
    expect(f.api.controlTeam).not.toHaveBeenCalled();
    expect(f.api.controlAgent).not.toHaveBeenCalled();
  });
  it('leaves runtime.prompt mutation and original-ID review exclusively with Composer', async () => {
    const f = networkFixture(undefined, true); installWebFateApi(f.api); render(<App />);
    await expectRetainedAlpha();
    const operation = vi.fn(async () => f.promptReceipt);
    await act(async () => { expect(await useRuntimeStore.getState().runNetworkMutation(f.api, 'runtime.prompt', operation)).toBe(false); });
    expect(operation).not.toHaveBeenCalled();
    f.api.rememberPendingPromptReview(alpha, hostSession, originalRequestId);
    act(() => useRuntimeStore.getState().recoverPendingReview(f.api));
    expect(useRuntimeStore.getState().pendingReview).toBeNull();
    expect(screen.queryByRole('button', { name: 'Review original command' })).not.toBeInTheDocument();
    expect(f.api.clearPendingPromptReview).not.toHaveBeenCalled();
    expect(f.api.reviewPromptStatus).not.toHaveBeenCalled();
  });
  it('selects Persistence on the host slider and admits it with one prompt and no extra command', async () => {
    const f = networkFixture(undefined, true);
    f.host.running = false;
    installWebFateApi(f.api); render(<App />);
    await expectRetainedAlpha();
    const slider = await screen.findByRole('slider', { name: 'Reasoning level' });
    await waitFor(() => expect(slider).not.toHaveAttribute('aria-disabled', 'true'));
    fireEvent.keyDown(slider, { key: 'End' });
    expect(slider).toHaveAttribute('aria-valuetext', 'Persistence');
    expect(f.api.setThinking).not.toHaveBeenCalled();
    expect(f.api.controlPersistenceRun).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Message to selected host session'), { target: { value: 'Check Saturday' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send prompt' }));
    await waitFor(() => expect(f.api.sendPrompt).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'Check Saturday', { persistence: true }));
    expect(f.api.readPersistence).not.toHaveBeenCalled();
    expect(screen.queryByRole('tab', { name: /goal/iu })).toBeNull();
    expect(screen.queryByRole('button', { name: /edit (goal|persistence)/iu })).toBeNull();
  });

  it('keeps the paused run in place while a same-session refresh temporarily disables its actions', async () => {
    const f = networkFixture(undefined, true);
    f.host.running = false;
    f.host.run = { id: 'first', revision: 1, status: 'paused' };
    installWebFateApi(f.api); render(<App />);
    await expectRetainedAlpha();
    const slider = await screen.findByRole('slider', { name: 'Reasoning level' });
    await waitFor(() => expect(slider).not.toHaveAttribute('aria-disabled', 'true'));
    expect(slider).toHaveAttribute('aria-description', 'Paused');
    expect(slider.querySelector('.effort-pulse')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Persistence' })).toBeNull();
    act(() => useRuntimeStore.getState().invalidate());
    expect(slider).toBeInTheDocument();
    expect(slider).toHaveAttribute('aria-disabled', 'true');
    fireEvent.keyDown(slider, { key: 'Home' });
    expect(f.api.controlPersistenceRun).not.toHaveBeenCalled();
    await act(async () => { await useRuntimeStore.getState().refresh(f.api); });
    expect(screen.getByRole('slider', { name: 'Reasoning level' })).toBe(slider);
    expect(slider).not.toHaveAttribute('aria-disabled', 'true');
    expect(slider).toHaveAttribute('aria-description', 'Paused');
    act(() => f.disconnect());
    expect(slider).toHaveAttribute('aria-disabled', 'true');
    expect(slider).not.toHaveAttribute('aria-description');
    expect(slider).not.toHaveAttribute('aria-valuetext', 'Persistence');
    fireEvent.keyDown(slider, { key: 'End' });
    expect(f.api.controlPersistenceRun).not.toHaveBeenCalled();
  });

  it.each([false, true])('leaves idle Persistence before changing host effort (selection changed %s)', async (switchSession) => {
    const f = networkFixture(undefined, true);
    f.host.running = false;
    f.host.run = { id: 'first', revision: 1, status: 'blocked' };
    const accepted = vi.mocked(f.api.controlPersistenceRun).getMockImplementation()!;
    vi.mocked(f.api.controlPersistenceRun).mockImplementationOnce(async (scope, action) => {
      f.host.run = { id: 'first', revision: 2, status: 'cancelled' };
      if (switchSession) f.host.selectionRevision++;
      return accepted(scope, action);
    });
    installWebFateApi(f.api); render(<App />);
    await expectRetainedAlpha();
    const slider = await screen.findByRole('slider', { name: 'Reasoning level' });
    await waitFor(() => expect(slider).not.toHaveAttribute('aria-disabled', 'true'));
    fireEvent.keyDown(slider, { key: 'Home' });
    await waitFor(() => expect(f.api.controlPersistenceRun).toHaveBeenCalledExactlyOnceWith(
      expect.anything(), { runId: 'first', action: 'cancel' },
    ));
    await waitFor(() => expect(useRuntimeStore.getState().snapshot?.header.persistence?.status).toBe('cancelled'));
    await waitFor(() => expect(useRuntimeStore.getState().networkBusy).toBe(false));
    if (switchSession) expect(f.api.setThinking).not.toHaveBeenCalled();
    else expect(f.api.setThinking).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'off');
    expect(f.api.sendPrompt).not.toHaveBeenCalled();
  });

  it('does not strand an acknowledged stop when a live snapshot beats the command response', async () => {
    const f = networkFixture(undefined, true); installWebFateApi(f.api); render(<App />);
    await expectRetainedAlpha();
    const store = useRuntimeStore.getState;
    const start = vi.fn(async (scope: typeof alpha) => {
      f.api.rememberPendingPromptReview(scope, hostSession, originalRequestId, 'persistence.control');
      // The WebSocket may invalidate the workspace while the HTTP response
      // is in flight. Snapshot recovery must leave the live request alone.
      await store().refresh(f.api);
      store().recoverPendingReview(f.api);
      f.api.clearPendingPromptReview();
      return { requestId: originalRequestId };
    });
    await act(async () => { await store().runNetworkMutation(f.api, 'persistence.control', start); });
    expect(start).toHaveBeenCalledOnce();
    expect(store().pendingReview).toBeNull();
    expect(store().networkError).toBeNull();
    expect(f.api.reviewPromptStatus).not.toHaveBeenCalled();
    const edit = vi.fn(async () => ({ requestId: 'next' }));
    await act(async () => { await store().runNetworkMutation(f.api, 'persistence.control', edit); });
    expect(edit).toHaveBeenCalledOnce();
  });
  it('reviews a generic action only by its original ID and never replays absent or unknown outcomes', async () => {
    const f = networkFixture(); installWebFateApi(f.api); render(<App />);
    const claim = await screen.findByRole('button', { name: 'Claim control' });
    await waitFor(() => expect(claim).toBeEnabled()); fireEvent.click(claim);
    const thinking = screen.getByRole('slider', { name: 'Reasoning level' });
    await waitFor(() => expect(thinking).not.toHaveAttribute('aria-disabled', 'true'));
    f.api.setThinking.mockImplementationOnce(async (scope) => {
      f.api.rememberPendingPromptReview(scope, hostSession, originalRequestId, 'runtime.setThinking');
      throw new UnconfirmedCommand(originalRequestId);
    });
    fireEvent.keyDown(thinking, { key: 'ArrowRight' });
    const review = await screen.findByRole('button', { name: 'Review original command' });
    expect(thinking).toHaveAttribute('aria-disabled', 'true');
    f.api.reviewPromptStatus.mockResolvedValueOnce({ state: 'absent', receipt: null, rejectionCode: null });
    fireEvent.click(review);
    await waitFor(() => expect(screen.getByText(/Original command absent/)).toBeInTheDocument());
    f.api.reviewPromptStatus.mockResolvedValueOnce({ state: 'outcome_unknown', receipt: null, rejectionCode: null });
    fireEvent.click(review);
    await waitFor(() => expect(screen.getByText(/Original command outcome_unknown/)).toBeInTheDocument());
    expect(f.api.clearPendingPromptReview).not.toHaveBeenCalled();
    expect(f.api.setThinking).toHaveBeenCalledTimes(1);
    f.api.reviewPromptStatus.mockResolvedValueOnce({ state: 'settled', receipt: { ...f.receipt('runtime.setThinking'), requestId: originalRequestId, durability: 'journaled' }, rejectionCode: null });
    fireEvent.click(review);
    await waitFor(() => expect(useRuntimeStore.getState().pendingReview).toBeNull());
    expect(f.api.reviewPromptStatus).toHaveBeenLastCalledWith(alpha, originalRequestId);
    expect(f.api.clearPendingPromptReview).toHaveBeenCalledTimes(1);
    expect(f.api.setThinking).toHaveBeenCalledTimes(1);
  });
  it('claims control explicitly, keeps Composer original-request review visible, and never treats absent as not executed', async () => {
    const f = networkFixture(); installWebFateApi(f.api); render(<App />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Claim control' })).toBeEnabled());
    const send = screen.getByRole('button', { name: 'Send prompt' });
    const input = screen.getByRole('textbox', { name: 'Message to selected host session' });
    fireEvent.change(input, { target: { value: '@stop all' } });
    expect(send).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Claim control' }));
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    expect(await screen.findByText(/Direct subagent stop commands are no longer supported/)).toBeVisible();
    expect(f.api.sendPrompt).not.toHaveBeenCalled();
    expect(input).toHaveValue('@stop all');
    fireEvent.change(input, { target: { value: 'Inspect the work' } });
    f.api.sendPrompt.mockRejectedValueOnce(new UnconfirmedCommand(originalRequestId));
    fireEvent.click(send);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review original request' })).toBeEnabled());
    expect(useRuntimeStore.getState().pendingReview).toBeNull();
    expect(screen.queryByRole('button', { name: 'Review original command' })).not.toBeInTheDocument();
    expect(send).toBeDisabled();
    expect(f.api.sendPrompt).toHaveBeenCalledTimes(1);
    expect(f.api.sendPrompt).toHaveBeenCalledWith(alpha, 'Inspect the work');
    f.api.reviewPromptStatus.mockResolvedValueOnce({ state: 'absent', receipt: null, rejectionCode: null });
    fireEvent.click(screen.getByRole('button', { name: 'Review original request' }));
    await waitFor(() => expect(f.api.reviewPromptStatus).toHaveBeenCalledWith(alpha, originalRequestId));
    expect(await screen.findByText(/Outcome is not confirmed/)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message to selected host session' })).toHaveValue('Inspect the work');
    expect(send).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Review original request' }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message to selected host session' })).toHaveValue(''));
    expect(f.api.sendPrompt).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Release control' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Release control' }));
    await waitFor(() => expect(f.api.releaseControl).toHaveBeenCalledWith(alpha));
    expect(send).toBeDisabled();
  });
  it('does not show a prior browser login draft to another authenticated session', async () => {
    const first = networkFixture('80000000-0000-4000-8000-000000000008');
    installWebFateApi(first.api); const view = render(<App />);
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message to selected host session' })).toBeEnabled());
    fireEvent.change(screen.getByRole('textbox', { name: 'Message to selected host session' }), { target: { value: 'Private draft from login one' } });
    expect(screen.getByRole('textbox', { name: 'Message to selected host session' })).toHaveValue('Private draft from login one');
    view.unmount(); resetFateApi(); useWebWorkspaceStore.getState().reset();
    const second = networkFixture('90000000-0000-4000-8000-000000000009'); installWebFateApi(second.api); render(<App />);
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message to selected host session' })).toBeEnabled());
    expect(screen.getByRole('textbox', { name: 'Message to selected host session' })).toHaveValue('');
    expect(screen.queryByDisplayValue('Private draft from login one')).not.toBeInTheDocument();
  });
  it('uses resource IDs for named host file reads, never a host path or generic desktop proxy', async () => {
    const f = networkFixture(); installWebFateApi(f.api); useUiStore.setState({ inspectorTab: 'files' }); render(<App />);
    expect(await screen.findByRole('button', { name: 'readme.txt' })).toBeInTheDocument();
    expect(f.api.listFiles).toHaveBeenCalledWith(alpha, null);
    fireEvent.click(screen.getByRole('button', { name: 'readme.txt' }));
    expect(await screen.findByText('Contents for Alpha')).toBeInTheDocument();
    expect(f.api.previewText).toHaveBeenCalledWith(alpha, '70000000-0000-4000-8000-000000000007');
  });
  it('drops a late A→B→A snapshot and shows last-confirmed running as stale in the one host strip', async () => {
    const f = networkFixture(); installWebFateApi(f.api); render(<App />);
    await expectRetainedAlpha();
    let release!: (result: WebSnapshot) => void;
    f.api.readSnapshot.mockImplementationOnce(() => new Promise<WebSnapshot>((resolve) => { release = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Beta' }));
    await waitFor(() => expect(f.api.readSnapshot).toHaveBeenCalledWith(beta));
    fireEvent.click(screen.getByRole('button', { name: 'Alpha' }));
    await expectRetainedAlpha();
    await act(async () => { release(f.makeSnapshot(beta, 'Leaked Beta result')); });
    expect(screen.queryByText('Leaked Beta result')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Review controls' }));
    act(() => f.disconnect());
    const status = screen.getByRole('region', { name: 'Connection status' });
    expect(status).toHaveTextContent('Last confirmed state: running');
    expect(status).toHaveTextContent(/Work, including paid work, may continue/);
    expect(status).toHaveTextContent(/does not mean it stopped or completed/);
    expect(within(screen.getByRole('main', { name: 'Fate web workspace' })).getByRole('button', { name: 'Refresh host state' })).toBeDisabled();
  });
});
