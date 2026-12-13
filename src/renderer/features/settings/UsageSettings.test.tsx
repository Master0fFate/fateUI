import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { UsageQueryResult } from '../../../shared/contracts/usage';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { UsageSettings } from './UsageSettings';

const totals = { input: 10, output: 4, cacheRead: 0, cacheWrite: 0, costUsd: 0.00015, turns: 1 };
const usage = (model: string): UsageQueryResult => ({
  window: totals, today: totals, days: [], sessions: [], models: [{ ...totals, model }], dailyBudgetUsd: 0.5,
});
const project = (name: string) => useRuntimeStore.setState(({ runtime }) => ({
  runtime: { ...runtime, project: { name, path: '/' + name, trusted: true } },
}));
afterEach(() => {
  Reflect.deleteProperty(window, 'piDesktop');
  useRuntimeStore.setState(({ runtime }) => ({ runtime: { ...runtime, project: null } }));
});

it('keeps spend scoped to the current project and selected date range even after a failed read', async () => {
  let release!: (result: UsageQueryResult) => void;
  const queryUsage = vi.fn()
    .mockResolvedValueOnce(usage('model-a'))
    .mockImplementationOnce(() => new Promise<UsageQueryResult>((resolve) => { release = resolve; }))
    .mockRejectedValueOnce(new Error('No usage data'))
    .mockResolvedValueOnce(usage('model-b'));
  Object.defineProperty(window, 'piDesktop', { configurable: true, value: { queryUsage } });
  project('alpha');
  const user = userEvent.setup();
  render(<UsageSettings />);
  expect(await screen.findByText('model-a')).toBeInTheDocument();
  await user.click(screen.getByRole('combobox', { name: 'Usage window' }));
  await user.click(await screen.findByRole('option', { name: '7 days' }));
  await waitFor(() => expect(queryUsage).toHaveBeenLastCalledWith({ days: 7 }));
  expect(screen.queryByText('model-a')).not.toBeInTheDocument();
  act(() => project('beta'));
  expect(await screen.findByRole('alert')).toHaveTextContent('No usage data');
  await act(async () => release(usage('old model')));
  expect(screen.queryByText('old model')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('model-b')).toBeInTheDocument();
  expect(screen.getAllByText(/\$0.00015/u).length).toBeGreaterThan(0);
});
