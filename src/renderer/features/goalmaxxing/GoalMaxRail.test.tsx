import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoalMaxState } from '../../../shared/contracts/goalmaxxing';
import type { PiDesktopApi } from '../../../shared/contracts/ipc';
import { useGoalMaxStore } from '../../stores/goalMaxStore';
import { useUiStore } from '../../stores/uiStore';
import { GoalMaxRail } from './GoalMaxRail';

function goal(status: GoalMaxState['status'] = 'active'): GoalMaxState {
  return {
    schemaVersion: 2, id: 'goal-1', sessionId: 's1', projectPath: '/project', revision: 1, objective: 'Implement the durable goal control plane', originalBriefRef: null, originalBriefHash: null,
    status, phase: 'implementation', executionState: 'idle', verificationLevel: 'normal', agentStrategy: 'auto',
    criteria: [{ id: 'criterion-1', title: 'Implement', description: '', required: true, status: 'active', evidenceIds: [], ownerNodeIds: [], updatedAt: 1 }],
    budget: { tokenLimit: null, timeLimitMs: null, source: null }, permission: { permissionLevel: 'edit', projectTrusted: true, revision: 1, resolvedAt: 1 },
    progress: { meaningfulTurnCount: 1, noProgressTurnCount: 0, repeatedFailureCount: 0, planningOnlyTurnCount: 0, changedFileCount: 2, baselineWorkspaceFingerprint: 'a', latestWorkspaceFingerprint: 'b', latestEvidenceAt: null, latestMeaningfulProgressAt: 1, lastFailureFingerprint: null },
    evidence: [], continuation: { pending: false, attempt: 1, lastScheduledAt: 1, lastSettledAt: 1, reason: null }, steering: [], childAssignments: [],
    tokensUsed: 100, tokenBaseline: 0, elapsedMs: 1_000, timeline: [], createdAt: 1, updatedAt: 1, startedAt: 1, completedAt: null, blockedReason: null, failure: null,
  };
}

beforeEach(() => {
  useGoalMaxStore.setState({ projectPath: '/project', sessionId: 's1', goal: goal(), loading: false, selectionGeneration: 1 });
  useUiStore.setState({ inspectorCollapsed: true, inspectorTab: 'changes', goalEditorOpen: false, toast: null });
});
afterEach(() => Reflect.deleteProperty(window, 'piDesktop'));

describe('GoalMax rail', () => {
  it('only submits changes, so editing a limit cannot replace a preserved brief or restart unchanged work', async () => {
    const user = userEvent.setup();
    const updateGoalMax = vi.fn(async () => goal());
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { updateGoalMax } });
    useGoalMaxStore.setState({ goal: { ...goal('paused'), id: 'preserved-brief', objective: 'Abbreviated objective',
      budget: { tokenLimit: 1200, timeLimitMs: 25_000, source: 'user-explicit' } } });
    render(<GoalMaxRail />);
    await user.click(screen.getByRole('button', { name: 'Edit goal' }));
    const save = screen.getByRole('button', { name: 'Save' });
    const tokens = screen.getByLabelText('Token limit');
    expect(save).toBeDisabled();
    await user.clear(tokens);
    await user.type(tokens, '1200');
    expect(save).toBeDisabled();
    await user.clear(tokens);
    await user.click(save);
    expect(updateGoalMax).toHaveBeenCalledWith({ expectedRevision: 1, tokenLimit: null });
  });

  it('keeps a conflicting draft until the user resets to the latest goal', async () => {
    const user = userEvent.setup();
    const updateGoalMax = vi.fn(async () => goal());
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { updateGoalMax } });
    const initial = { ...goal(), id: 'edit-conflict' };
    useGoalMaxStore.setState({ goal: initial });
    render(<GoalMaxRail />);
    await user.click(screen.getByRole('button', { name: 'Edit goal' }));
    const objective = screen.getByRole('textbox', { name: 'Objective' });
    await user.type(objective, ' by Friday');
    act(() => useGoalMaxStore.getState().setGoal({ ...initial, objective: 'New brief', revision: 3 }));
    expect(objective).toHaveValue(initial.objective + ' by Friday');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Goal changed');
    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(objective).toHaveValue('New brief');
    expect(screen.queryByRole('status')).toBeNull();
    await user.type(objective, ' by Monday');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(updateGoalMax).toHaveBeenCalledWith({ expectedRevision: 3, objective: 'New brief by Monday' });
  });

  it('makes a resume explicit when raising a reached limit and locks the submitted fields while saving', async () => {
    const user = userEvent.setup();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const updateGoalMax = vi.fn(async () => { await pending; return goal(); });
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { updateGoalMax } });
    useGoalMaxStore.setState({ goal: { ...goal('budget-limited'), id: 'raise-limit' } });
    render(<GoalMaxRail />);
    await user.click(screen.getByRole('button', { name: 'Edit goal' }));
    await user.type(screen.getByLabelText('Token limit'), '2000');
    await user.click(screen.getByRole('button', { name: 'Save & resume' }));
    expect(updateGoalMax).toHaveBeenCalledWith({ expectedRevision: 1, tokenLimit: 2000 });
    expect(screen.getByLabelText('Objective')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Close goal editor' })).toBeDisabled();
    await act(async () => { finish(); await pending; });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps negative token text, accepts fractional minutes and refuses an impossible duration', async () => {
    const user = userEvent.setup();
    const updateGoalMax = vi.fn(async () => goal());
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { updateGoalMax } });
    useGoalMaxStore.setState({ goal: { ...goal(), id: 'budget-test' } });
    render(<GoalMaxRail />);
    await user.click(screen.getByRole('button', { name: 'Edit goal' }));
    const tokens = screen.getByLabelText('Token limit');
    const minutes = screen.getByLabelText('Time · minutes');
    const save = screen.getByRole('button', { name: 'Save' });
    await user.type(tokens, '-5');
    await user.click(save);
    expect(updateGoalMax).not.toHaveBeenCalled();
    expect(tokens).toHaveValue('-5');
    expect(tokens).toHaveFocus();
    expect(tokens).toHaveAttribute('aria-invalid', 'true');
    await user.clear(tokens);
    await user.type(tokens, '2000');
    await user.type(minutes, '525601');
    await user.click(save);
    expect(updateGoalMax).not.toHaveBeenCalled();
    expect(minutes).toHaveFocus();
    await user.clear(minutes);
    await user.type(minutes, '1.5');
    await user.click(save);
    await waitFor(() => expect(updateGoalMax).toHaveBeenCalledWith(expect.objectContaining({ tokenLimit: 2000, timeLimitMs: 90_000 })));
  });

  it('does not rewrite an untouched sub-minute limit when editing the objective', async () => {
    const user = userEvent.setup();
    const updateGoalMax = vi.fn<PiDesktopApi['updateGoalMax']>(async () => goal());
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { updateGoalMax } });
    useGoalMaxStore.setState({ goal: { ...goal(), id: 'seconds', budget: { tokenLimit: null, timeLimitMs: 25_000, source: 'user-explicit' } } });
    render(<GoalMaxRail />);
    await user.click(screen.getByRole('button', { name: 'Edit goal' }));
    await user.type(screen.getByLabelText('Objective'), ' by Friday');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(updateGoalMax).toHaveBeenCalledOnce();
    expect(updateGoalMax.mock.calls[0]?.[0]).not.toHaveProperty('timeLimitMs');
  });

  it('reveals a blank criterion when saving with the list closed', async () => {
    const user = userEvent.setup();
    const updateGoalMax = vi.fn(async () => goal());
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { updateGoalMax } });
    useGoalMaxStore.setState({ goal: { ...goal(), id: 'criterion-test' } });
    render(<GoalMaxRail />);
    await user.click(screen.getByRole('button', { name: 'Edit goal' }));
    const summary = screen.getByText('Criteria', { exact: false, selector: 'summary' });
    await user.click(summary);
    await user.click(screen.getByRole('button', { name: 'Add criterion' }));
    const criterion = screen.getByRole('textbox', { name: 'Criterion 2' });
    expect(criterion).toHaveFocus();
    await user.click(summary);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(criterion).toBeVisible();
    expect(criterion).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent('Criterion 2');
    expect(updateGoalMax).not.toHaveBeenCalled();
  });

  it('does not clear another session when the prior clear finishes late', async () => {
    const user = userEvent.setup();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const clearGoalMax = vi.fn(async () => { await pending; return { cleared: true, archivedGoalId: 'goal-1' }; });
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { clearGoalMax } });
    render(<GoalMaxRail />);
    await user.click(screen.getByRole('button', { name: 'Clear goal' }));
    await user.click(screen.getByRole('button', { name: 'Cancel & clear' }));
    expect(clearGoalMax).toHaveBeenCalledOnce();
    const next = { ...goal(), id: 'next', sessionId: 's2', objective: 'Different work' };
    act(() => useGoalMaxStore.setState({ goal: next, sessionId: 's2', selectionGeneration: 2 }));
    await act(async () => { finish(); await pending; });
    expect(useGoalMaxStore.getState().goal).toEqual(next);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('does not carry clear confirmation or an editing draft to a different goal', async () => {
    const user = userEvent.setup();
    const clearGoalMax = vi.fn();
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { clearGoalMax } });
    render(<GoalMaxRail />);
    await user.click(screen.getByRole('button', { name: 'Clear goal' }));
    act(() => useGoalMaxStore.setState({ goal: { ...goal(), id: 'second', objective: 'Another objective' } }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit goal' }));
    await user.type(screen.getByLabelText('Objective'), ' only here');
    act(() => useGoalMaxStore.setState({ goal: { ...goal(), id: 'third' } }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(clearGoalMax).not.toHaveBeenCalled();
  });
  it('opens the Flight Deck and exposes compact edit and pause controls', async () => {
    const user = userEvent.setup();
    const paused = { ...goal(), revision: 2, status: 'paused' as const };
    const controlGoalMax = vi.fn(async () => paused);
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { controlGoalMax } as unknown as PiDesktopApi });
    render(<GoalMaxRail />);
    expect(screen.getByRole('region', { name: 'Current goal' })).toHaveTextContent('Implement the durable goal control plane');
    expect(screen.getByRole('button', { name: 'Open goal details' })).toHaveTextContent('Implement the durable goal control plane');
    expect(screen.getAllByRole('button')).toHaveLength(4);
    await user.click(screen.getByRole('button', { name: 'Open goal details' }));
    expect(useUiStore.getState()).toMatchObject({ inspectorTab: 'goal', inspectorCollapsed: false });
    await user.click(screen.getByRole('button', { name: 'Pause goal' }));
    await waitFor(() => expect(controlGoalMax).toHaveBeenCalledWith({ action: 'pause' }));
    expect(useGoalMaxStore.getState().goal?.status).toBe('paused');
  });

  it('presents a completed goal as achieved with no warning state', () => {
    useGoalMaxStore.setState({ goal: {
      ...goal('completed'),
      phase: 'handoff',
      criteria: [{ ...goal().criteria[0]!, status: 'satisfied' }],
      completedAt: 2,
      blockedReason: null,
      failure: null,
    } });
    const { container } = render(<GoalMaxRail />);

    const rail = screen.getByRole('region', { name: 'Current goal' });
    expect(rail).toHaveTextContent('Achieved');
    expect(screen.queryByRole('button', { name: 'Edit goal' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open goal details' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Clear goal' })).toBeEnabled();
    expect(rail).not.toHaveTextContent('handoff');
    expect(rail).not.toHaveTextContent('1/1');
    expect(container.querySelector('.goalmax-rail[data-status="completed"] .lucide-check')).toBeInTheDocument();
    expect(container.querySelector('.goalmax-rail .lucide-circle-alert')).not.toBeInTheDocument();
  });

  it('preserves in-progress edits when live goal events advance the revision', async () => {
    const user = userEvent.setup();
    const updateGoalMax = vi.fn(async () => ({ ...goal(), revision: 3, objective: 'Edited objective' }));
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { updateGoalMax } as unknown as PiDesktopApi });
    render(<GoalMaxRail />);
    await user.click(screen.getByRole('button', { name: 'Edit goal' }));
    const objective = screen.getByRole('textbox', { name: 'Objective' });
    await user.clear(objective);
    await user.type(objective, 'Edited objective');

    expect(screen.getByRole('combobox', { name: 'Goal agent strategy' })).toHaveTextContent('Auto');
    act(() => useGoalMaxStore.getState().setGoal({ ...goal(), revision: 2, tokensUsed: 200 }));
    expect(objective).toHaveValue('Edited objective');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(updateGoalMax).toHaveBeenCalledWith({ expectedRevision: 2, objective: 'Edited objective' }));
  });

  it('requires confirmation before cancelling and clearing active work', async () => {
    const user = userEvent.setup();
    const clearGoalMax = vi.fn(async () => ({ cleared: true, archivedGoalId: 'goal-1' }));
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { clearGoalMax } as unknown as PiDesktopApi });
    render(<GoalMaxRail />);
    await user.click(screen.getByRole('button', { name: 'Clear goal' }));
    expect(screen.getByRole('dialog', { name: 'Clear this goal?' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Cancel & clear' }));
    await waitFor(() => expect(clearGoalMax).toHaveBeenCalledOnce());
    expect(useGoalMaxStore.getState().goal).toBeNull();
  });
});
