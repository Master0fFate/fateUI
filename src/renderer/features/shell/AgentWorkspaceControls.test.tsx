import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTeam, AgentTeamNode } from '../../../shared/contracts/multiAgent';
import type { RuntimeState } from '../../../shared/contracts/ipc';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { AgentWorkspaceDetails } from './AgentWorkspaceControls';

const sourceHead = 'a'.repeat(40);
const targetHead = 'b'.repeat(40);
const child: AgentTeamNode = {
  id: 'worker', teamId: 'team', parentNodeId: 'root', path: '/root/worker', handle: 'worker', displayName: 'Worker', depth: 1,
  role: 'implementer', agentName: 'direct', permissionLevel: 'edit', enabledTools: ['read', 'write', 'edit'],
  model: { provider: 'test', id: 'test', name: 'Test', contextWindow: 100_000, reasoning: true }, thinkingLevel: 'medium', status: 'ready',
  childIds: [], unreadMessages: 0, writer: true, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 }, createdAt: 1, updatedAt: 1,
  workspace: {
    mode: 'worktree', path: '/managed/worker', parentPath: '/project', commonDirectory: '/project/.git', branch: 'agents/worker', baseRef: 'HEAD', baseCommit: targetHead, state: 'ready',
    review: { sourceHead, targetHead, targetBranch: 'main', dirty: false, targetDirty: false, commits: [{ hash: sourceHead, subject: 'Implement isolated checkout' }], diff: 'diff --git a/file.ts b/file.ts\n+isolated', truncated: false, reviewedAt: 2 },
  },
};
const team: AgentTeam = {
  id: 'team', rootSessionId: 'session', projectPath: '/project', name: 'Implementation', protocolVersion: 2, status: 'active', selected: true, rootNodeId: 'root',
  limits: { maxDepth: 2, maxNodes: 16, maxActiveTurns: 3, maxMessages: 256, maxMessageBytes: 32_768 }, activeTurns: 0, writerNodeId: null,
  usage: child.usage, nodes: [{ ...child, id: 'root', parentNodeId: null, path: '/root', depth: 0, displayName: 'Parent', workspace: undefined }, child],
  tasks: [], envelopes: [], operationReceipts: [], timeline: [], createdAt: 1, updatedAt: 1,
};
const runtime: RuntimeState = {
  status: 'ready', project: { path: '/project', name: 'Project', trusted: true }, sessionId: 'session', sessionFile: '/sessions/root.jsonl',
  permissionLevel: 'edit', streaming: false, model: child.model, models: [child.model], thinkingLevel: 'medium', messages: [], tools: [], sessions: [], commands: [], agentTeams: [team], error: null,
};

async function openDetails() {
  const user = userEvent.setup();
  render(<AgentWorkspaceDetails team={team} node={child} />);
  await user.click(screen.getByLabelText('Workspace for Worker'));
  return user;
}

beforeEach(() => {
  useRuntimeStore.getState().hydrateRuntime(structuredClone(runtime));
  Object.defineProperty(window, 'piDesktop', { value: { controlAgentTeam: vi.fn().mockResolvedValue(runtime) }, configurable: true });
});
afterEach(() => { Reflect.deleteProperty(window, 'piDesktop'); });

describe('agent workspace review', () => {
  it('returns keyboard focus once without reopening the workspace tooltip and preserves IME Escape', async () => {
    const user = userEvent.setup();
    render(<AgentWorkspaceDetails team={team} node={child} iconOnly />);
    const opener = screen.getByLabelText('Workspace for Worker');
    await user.tab();
    expect(opener).toHaveFocus();
    await user.keyboard('{Enter}');
    const close = screen.getByRole('button', { name: 'Close workspace' });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: 'Escape', isComposing: true });
    expect(close).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(opener).toHaveFocus());
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('shows the source, target, diff and commits without worktree mutation controls', async () => {
    await openDetails();
    const workspace = screen.getByRole('region', { name: 'Worker workspace' });
    expect(workspace).toHaveTextContent('/managed/worker');
    expect(workspace).toHaveTextContent('not a security sandbox');
    expect(within(workspace).getByLabelText('Workspace diff')).toHaveTextContent('+isolated');
    expect(within(workspace).getByRole('list', { name: 'Workspace commits' })).toHaveTextContent('Implement isolated checkout');
    expect(within(workspace).getAllByRole('button')).toEqual([within(workspace).getByRole('button', { name: 'Refresh review' })]);
    expect(window.piDesktop.controlAgentTeam).not.toHaveBeenCalled();
  });

  it.each([
    ['dirty', 'Uncommitted work'], ['targetDirty', 'The target checkout has uncommitted changes.'], ['truncated', 'Partial preview'],
  ] as const)('shows a review notice for %s', async (flag, message) => {
    const user = userEvent.setup();
    render(<AgentWorkspaceDetails team={team} node={{ ...child, workspace: { ...child.workspace!, review: { ...child.workspace!.review!, [flag]: true } } }} />);
    await user.click(screen.getByLabelText('Workspace for Worker'));
    expect(screen.getByText(message)).toBeVisible();
  });

  it('shows backend failures and preserves the review for recovery', async () => {
    vi.mocked(window.piDesktop.controlAgentTeam).mockRejectedValue(new Error('Parent HEAD changed. Review again.'));
    const user = await openDetails();
    await user.click(screen.getByRole('button', { name: 'Refresh review' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Parent HEAD changed');
    expect(screen.getByLabelText('Workspace diff')).toHaveTextContent('+isolated');
  });

  it('does not apply a late response after changing root sessions', async () => {
    let resolve!: (value: RuntimeState) => void;
    vi.mocked(window.piDesktop.controlAgentTeam).mockReturnValue(new Promise((done) => { resolve = done; }));
    const user = await openDetails();
    await user.click(screen.getByRole('button', { name: 'Refresh review' }));
    act(() => useRuntimeStore.getState().hydrateRuntime({ ...runtime, sessionId: 'another-session' }));
    await act(async () => { resolve(runtime); });
    expect(useRuntimeStore.getState().runtime.sessionId).toBe('another-session');
  });

  it('refreshes the review in read-only mode or while the parent is streaming', async () => {
    const user = await openDetails();
    act(() => useRuntimeStore.getState().hydrateRuntime({ ...runtime, permissionLevel: 'read-only', streaming: true }));
    await user.click(screen.getByRole('button', { name: 'Refresh review' }));
    expect(window.piDesktop.controlAgentTeam).toHaveBeenCalledWith(expect.objectContaining({ action: 'workspace', target: child.id, operation: 'review' }));
  });
});
