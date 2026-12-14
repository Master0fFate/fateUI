import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskList } from '../../../shared/contracts/tasks';
import { useTaskStore } from '../../stores/taskStore';
import { currentNetworkScope, useRuntimeStore } from '../../stores/runtimeStore';
import { TaskStrip, TaskControlsPanel } from './TaskStrip';

function buildTaskList(includeManualTask = false): TaskList {
  const now = 1;
  const tasks: TaskList['tasks'] = [
    { id: 'task-plan', title: 'Implement the workflow', detail: 'Build the required behavior.', status: 'todo', required: true, source: 'goalmax', goalId: 'goal-1', goalCriterionId: 'criterion-plan', order: 0, verified: false, verifiedAt: null, createdAt: now, updatedAt: now },
    { id: 'task-verify', title: 'Verify the delivered result', detail: 'Run the completion gate.', status: 'todo', required: true, source: 'goalmax', goalId: 'goal-1', goalCriterionId: 'criterion-verify', order: 1, verified: false, verifiedAt: null, createdAt: now, updatedAt: now },
  ];
  if (includeManualTask) tasks.unshift({ id: 'task-manual', title: 'Review the copy', detail: '', status: 'todo', required: false, source: 'user', goalId: null, goalCriterionId: null, order: 0, verified: false, verifiedAt: null, createdAt: now, updatedAt: now });
  return {
    schemaVersion: 1, projectPath: '/project', sessionId: 's1', revision: includeManualTask ? 2 : 1, goalId: 'goal-1',
    tasks: tasks.map((task, order) => ({ ...task, order })), currentTaskId: tasks[0]!.id, updatedAt: now,
  };
}

beforeEach(() => {
  useTaskStore.setState({ projectPath: '/project', sessionId: 's1', list: null, loading: false, selectionGeneration: 1 });
});
afterEach(() => {
  Reflect.deleteProperty(window, 'piDesktop');
  useTaskStore.setState({ list: null });
});

describe('Task list', () => {
  it('hides internal checks without hiding specific tasks or rewriting stored data', () => {
    const list = buildTaskList();
    list.tasks[0]!.title = 'Deliver the requested outcome';
    list.tasks[0]!.detail = 'Private draft';
    list.tasks[1]!.detail = 'Current observable evidence must satisfy the atomic completion gate.';
    useTaskStore.setState({ list });
    const { container } = render(<TaskStrip />);
    expect(container).toBeEmptyDOMElement();
    expect(list.tasks[0]!.detail).toBe('Private draft');
    act(() => useTaskStore.setState({ list: buildTaskList(true) }));
    expect(screen.getByRole('button', { name: 'Expand task list' })).toHaveTextContent('Review the copy');
  });

  it('renders canonical task controls with no navigation or current network scope', () => {
    useRuntimeStore.getState().reset();
    expect(useRuntimeStore.getState().networkNavigation).toBeNull();
    expect(currentNetworkScope()).toBeNull();

    render(<TaskControlsPanel />);

    expect(screen.getByRole('region', { name: 'Canonical tasks' })).toBeVisible();
    expect(screen.getByText('No tasks')).toBeInTheDocument();
    expect(screen.queryByText('Selected from Monitor')).not.toBeInTheDocument();
  });

  it('leaves one summary for a completed run with no separate tasks', () => {
    const list = buildTaskList();
    for (const task of list.tasks) { task.status = 'done'; task.verified = true; }
    const { container } = render(<TaskStrip />);
    expect(container).toBeEmptyDOMElement();
    act(() => useTaskStore.setState({ list }));
    expect(container).toBeEmptyDOMElement();
    act(() => useTaskStore.setState({ list: buildTaskList(true) }));
    expect(screen.getByRole('button', { name: 'Expand task list' })).toHaveTextContent('Review the copy');
  });

  it('keeps a task list open through the last verification', async () => {
    const user = userEvent.setup();
    const list = buildTaskList();
    useTaskStore.setState({ list });
    render(<TaskStrip />);
    await user.click(screen.getByRole('button', { name: 'Expand task list' }));
    act(() => {
      useTaskStore.setState({ list: { ...list, tasks: list.tasks.map((task) => ({ ...task, status: 'done', verified: true })) } });
    });
    expect(screen.getByRole('button', { name: 'Collapse task list' })).toHaveFocus();
    expect(screen.getByText('Verify the delivered result', { selector: 'li *' })).toBeVisible();
  });

  it('no longer offers a manual add-task form; the agent owns task creation', async () => {
    const user = userEvent.setup();
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: {} });
    useTaskStore.setState({ list: buildTaskList() });
    render(<TaskStrip />);

    const strip = screen.getByRole('region', { name: 'Task list strip' });
    expect(strip).toHaveTextContent('0/2 tasks');
    expect(strip).not.toHaveTextContent('Build the required behavior.');
    await user.click(screen.getByRole('button', { name: 'Expand task list' }));
    expect(strip).toHaveTextContent('0/2 done · 0/2 verified');

    // Task creation is prompted to the agent instead of typed manually.
    expect(screen.queryByRole('textbox', { name: 'Add a task' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add task' })).toBeNull();
  });

  it.each(['todo', 'in-progress', 'blocked', 'done'] as const)('displays %s as agent-owned status, never as a manual toggle', async (status) => {
    const user = userEvent.setup();
    const initial = buildTaskList(true);
    initial.tasks[0]!.status = status;
    const updateTask = vi.fn();
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { updateTask } });
    useTaskStore.setState({ list: initial });
    render(<TaskStrip />);
    await user.click(screen.getByRole('button', { name: 'Expand task list' }));
    const row = within(screen.getByRole('list', { name: 'Task status' })).getByText('Review the copy').closest('li')!;
    const label = within(row).getByTitle('Status is updated by the agent');
    expect(label.tagName).toBe('EM');
    expect(label).not.toHaveAttribute('tabindex');
    expect(screen.queryByRole('button', { name: /Change status/u })).not.toBeInTheDocument();
    await user.click(label);
    expect(updateTask).not.toHaveBeenCalled();
    expect(useTaskStore.getState().list?.tasks[0]?.status).toBe(status);
    act(() => useTaskStore.setState({ list: { ...initial, tasks: initial.tasks.map((task) => ({ ...task, status: 'in-progress' })) } }));
    expect(within(row).getByTitle('Status is updated by the agent')).toHaveTextContent('In progress');
  });

  it('preserves explicit task cancellation and applies the returned list', async () => {
    const user = userEvent.setup();
    const withManualTask = buildTaskList(true);
    const withoutManualTask = { ...buildTaskList(), revision: withManualTask.revision + 1 };
    const deleteTask = vi.fn(async () => withoutManualTask);
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { deleteTask } });
    useTaskStore.setState({ list: withManualTask });
    render(<TaskStrip />);

    await user.click(screen.getByRole('button', { name: 'Expand task list' }));
    const cancel = screen.getByRole('button', { name: 'Cancel task Review the copy' });
    expect(cancel).toHaveAttribute('title', 'Cancel task');
    cancel.focus();
    expect(cancel).toHaveFocus();
    expect(cancel.querySelector('.task-strip-criterion-cancel-icon')).toBeInTheDocument();
    await user.hover(cancel);
    await user.click(cancel);

    expect(deleteTask).toHaveBeenCalledWith({ id: 'task-manual' });
    expect(screen.queryByRole('button', { name: 'Cancel task Review the copy' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Task list strip' })).toHaveTextContent('0/2 done · 0/2 verified');
  });

  it('shows and manages ordinary session tasks without Persistence', async () => {
    const user = userEvent.setup();
    const source = buildTaskList(true);
    const list: TaskList = { ...source, goalId: null, tasks: source.tasks.filter((task) => task.source === 'user'), currentTaskId: 'task-manual' };
    const deleteTask = vi.fn(async () => ({ ...list, revision: list.revision + 1, tasks: [], currentTaskId: null }));
    Object.defineProperty(window, 'piDesktop', { configurable: true, value: { deleteTask } });
    useTaskStore.setState({ list });
    render(<TaskStrip />);

    expect(screen.getByRole('region', { name: 'Task list strip' })).toHaveTextContent('0/1 tasks');
    await user.click(screen.getByRole('button', { name: 'Expand task list' }));
    await user.click(screen.getByRole('button', { name: 'Cancel task Review the copy' }));
    expect(deleteTask).toHaveBeenCalledWith({ id: 'task-manual' });
    expect(screen.queryByRole('region', { name: 'Task list strip' })).toBeNull();
  });

  it('renders nothing when there are no tasks', () => {
    const { container } = render(<TaskStrip />);
    expect(container).toBeEmptyDOMElement();
  });
});
