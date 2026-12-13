import { promises as fs } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { projectPathHash } from '../provenance/attestationRecord';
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

const sample = {
  at: Date.now(), sessionId: 'session', provider: 'offline', model: 'spring',
  input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 1,
};

async function withHistory(run: (root: string, file: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), 'usage-retention-'));
  const file = path.join(root, 'usage', 'v1', `${projectPathHash(root)}.jsonl`);
  try {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await run(root, file);
  } finally {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  }
}

it('leaves room for appends after 20,000 turns and preserves the newest charges across a restart', async () => {
  await withHistory(async (root, file) => {
    await fs.writeFile(file, `${JSON.stringify(sample)}\n`.repeat(20_000));
    const rename = vi.spyOn(fs, 'rename');
    const ledger = new UsageLedger(root);
    for (let i = 1; i <= 32; i++) await ledger.record(root, { ...sample, output: i });
    expect(rename).toHaveBeenCalledTimes(1);
    const rows = (await fs.readFile(file, 'utf8')).trimEnd().split('\n');
    expect(rows.length).toBeLessThanOrEqual(20_000);
    expect(rows.length).toBeGreaterThan(19_600);
    expect(rows.slice(-32).map((line) => JSON.parse(line).output)).toEqual(Array.from({ length: 32 }, (_, i) => i + 1));
    expect((await new UsageLedger(root).query(root, 7, null)).window.turns).toBe(rows.length);
    expect((await ledger.query(root, 7, null)).window.costUsd).toBe(rows.length);
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  });
});

it('limits UTF-8 bytes separately from row count without rewriting on every new row', async () => {
  await withHistory(async (root, file) => {
    const row = { ...sample, model: '界'.repeat(500) };
    const line = `${JSON.stringify(row)}\n`;
    const cap = 8 * 1024 * 1024;
    await fs.writeFile(file, line.repeat(Math.floor(cap / Buffer.byteLength(line))));
    const rename = vi.spyOn(fs, 'rename');
    const ledger = new UsageLedger(root);
    for (let i = 0; i < 10; i++) await ledger.record(root, row);
    expect(rename).toHaveBeenCalledTimes(1);
    const size = (await fs.stat(file)).size;
    expect(size).toBeLessThanOrEqual(cap);
    expect(size).toBeGreaterThan(cap * 0.97);
  });
});

it('keeps the previous file and new append if replacing a full ledger fails', async () => {
  await withHistory(async (root, file) => {
    const seed = `${JSON.stringify(sample)}\n`.repeat(20_000);
    await fs.writeFile(file, seed);
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('replace failed'));
    const ledger = new UsageLedger(root);
    const appended = { ...sample, model: 'recent' };
    await expect(ledger.record(root, appended)).rejects.toThrow('replace failed');
    expect(await fs.readdir(path.dirname(file))).toEqual([path.basename(file)]);
    expect(await fs.readFile(file, 'utf8')).toBe(seed + JSON.stringify(appended) + '\n');
    await ledger.record(root, sample);
    const restored = await new UsageLedger(root).query(root, 7, null);
    expect(restored.models.some((m) => m.model === 'offline/recent')).toBe(true);
    expect(restored.window.turns).toBeLessThanOrEqual(20_000);
  });
});

it('keeps an unterminated row separate and notices other appends before pruning', async () => {
  await withHistory(async (root, file) => {
    await fs.writeFile(file, JSON.stringify(sample));
    const ledger = new UsageLedger(root);
    await ledger.record(root, sample);
    await new UsageLedger(root).record(root, sample);
    await ledger.record(root, sample);
    expect((await ledger.query(root, 7, null)).window.turns).toBe(4);
    expect((await new UsageLedger(root).query(root, 7, null)).window.turns).toBe(4);
  });
});
