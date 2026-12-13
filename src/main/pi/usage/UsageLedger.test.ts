import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createFateUsageExtension, UsageLedger } from './UsageLedger';
import { formatSpend } from '../../../shared/formatSpend';

it('keeps small per-token charges distinct from zero', () => {
  expect(formatSpend(0)).toBe('$0.00');
  expect(formatSpend(0.00000004)).toBe('<$0.000001');
  expect(formatSpend(0.000127)).toBe('$0.000127');
  expect(formatSpend(0.009)).toBe('$0.009');
  expect(formatSpend(0.1 + 0.2)).toBe('$0.30');
});

it('distinguishes a zero spend alert from an unset one, and warns only once per day', async () => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), 'daily-alert-'));
  try {
    const ledger = new UsageLedger(projectRoot);
    let budget: number | null = null;
    const extension = createFateUsageExtension({ ledger, projectRoot, dailyBudgetUsd: () => budget });
    if (typeof extension === 'function') throw new Error('Expected the named usage extension');
    const on = vi.fn();
    await extension.factory({ on } as unknown as Parameters<typeof extension.factory>[0]);
    const turn = on.mock.calls.find(([name]) => name === 'turn_end')?.[1];
    const notify = vi.fn();
    const charge = (total: number) => turn({ message: {
      role: 'assistant', provider: 'local', model: 'sample',
      usage: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total } },
    } }, { sessionManager: { getSessionId: () => 'test' }, ui: { notify } });

    await charge(0.25);
    budget = 0.5;
    await charge(0.25);
    expect(notify).not.toHaveBeenCalled();
    budget = 0;
    await charge(0.25);
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('$0.75, above the $0.00'), 'warning');
    await charge(0.25);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(await ledger.todayCost(projectRoot)).toBe(1);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});
