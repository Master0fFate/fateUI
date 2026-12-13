import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { InlineExtension } from '@earendil-works/pi-coding-agent';
import { USAGE_TOP_ROWS, usageRecordSchema, type UsageQueryResult, type UsageRecord, type UsageTotals } from '../../../shared/contracts/usage';
import { projectPathHash } from '../provenance/attestationRecord';
import { replaceLedger, retentionTarget } from '../JsonlRetention';
import { formatSpend } from '../../../shared/formatSpend';

const MAX_RECORDS = 20_000;
const MAX_BYTES = 8 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

interface UsageHistory {
  records: UsageRecord[];
  bytes: number;
  missingNewline: boolean;
}

const emptyTotals = (): UsageTotals => ({ turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });

function add(totals: UsageTotals, record: UsageRecord): void {
  totals.turns += 1;
  totals.input += record.input;
  totals.output += record.output;
  totals.cacheRead += record.cacheRead;
  totals.cacheWrite += record.cacheWrite;
  totals.costUsd += record.costUsd;
}

function localDay(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

const ledgers = new Map<string, UsageLedger>();

export function usageLedgerFor(dataRoot: string): UsageLedger {
  const key = process.platform === 'win32' ? dataRoot.toLowerCase() : dataRoot;
  let ledger = ledgers.get(key);
  if (!ledger) {
    ledger = new UsageLedger(dataRoot);
    ledgers.set(key, ledger);
  }
  return ledger;
}

export class UsageLedger {
  private queue: Promise<void> = Promise.resolve();
  private readonly cache = new Map<string, UsageHistory>();

  constructor(private readonly dataRoot: string) {}

  private file(projectRoot: string): string {
    return path.join(this.dataRoot, 'usage', 'v1', `${projectPathHash(projectRoot)}.jsonl`);
  }

  private async load(projectRoot: string): Promise<UsageHistory> {
    const cached = this.cache.get(projectRoot);
    if (cached) return cached;
    let text = '';
    try {
      text = await fs.readFile(this.file(projectRoot), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const records: UsageRecord[] = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const parsed = usageRecordSchema.safeParse(JSON.parse(line));
        if (parsed.success) records.push(parsed.data);
      } catch {
        continue;
      }
    }
    const history = { records, bytes: Buffer.byteLength(text), missingNewline: text.length > 0 && !text.endsWith('\n') };
    this.cache.set(projectRoot, history);
    return history;
  }

  record(projectRoot: string, record: UsageRecord): Promise<void> {
    const work = this.queue.then(async () => {
      const entry = usageRecordSchema.parse(record);
      let history = await this.load(projectRoot);
      const file = this.file(projectRoot);
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const line = `${history.missingNewline ? '\n' : ''}${JSON.stringify(entry)}\n`;
      await fs.appendFile(file, line, { mode: 0o600 });
      history.records.push(entry);
      history.missingNewline = false;
      history.bytes += Buffer.byteLength(line);
      // Another instance may have appended since this cache was populated.
      if ((await fs.stat(file)).size !== history.bytes) {
        this.cache.delete(projectRoot);
        history = await this.load(projectRoot);
      }
      const { records } = history;
      if (records.length <= MAX_RECORDS && history.bytes <= MAX_BYTES) return;
      const maxRows = retentionTarget(MAX_RECORDS, records.length > MAX_RECORDS);
      const maxBytes = retentionTarget(MAX_BYTES, history.bytes > MAX_BYTES);
      const lines: string[] = [];
      let bytes = 0;
      for (let i = records.length - 1; i >= 0 && lines.length < maxRows; i--) {
        const row = `${JSON.stringify(records[i])}\n`;
        const size = Buffer.byteLength(row);
        if (bytes + size > maxBytes) break;
        bytes += size;
        lines.push(row);
      }
      await replaceLedger(file, lines.reverse().join(''));
      history.records = records.slice(records.length - lines.length);
      history.bytes = bytes;
    });
    this.queue = work.catch(() => undefined);
    return work;
  }

  async todayCost(projectRoot: string): Promise<number> {
    const today = localDay(Date.now());
    let total = 0;
    for (const record of (await this.load(projectRoot)).records) if (localDay(record.at) === today) total += record.costUsd;
    return total;
  }

  async query(projectRoot: string, days: number, dailyBudgetUsd: number | null): Promise<UsageQueryResult> {
    const { records } = await this.load(projectRoot);
    const now = Date.now();
    const today = localDay(now);
    const cutoff = now - days * DAY_MS;
    const result: UsageQueryResult = { today: emptyTotals(), window: emptyTotals(), days: [], models: [], sessions: [], dailyBudgetUsd };
    const byDay = new Map<string, { costUsd: number; turns: number }>();
    const byModel = new Map<string, UsageTotals>();
    const bySession = new Map<string, UsageTotals>();
    for (const record of records) {
      if (record.at < cutoff) continue;
      const day = localDay(record.at);
      if (day === today) add(result.today, record);
      add(result.window, record);
      const dayTotals = byDay.get(day) ?? { costUsd: 0, turns: 0 };
      dayTotals.costUsd += record.costUsd;
      dayTotals.turns += 1;
      byDay.set(day, dayTotals);
      const modelKey = `${record.provider}/${record.model}`;
      const modelTotals = byModel.get(modelKey) ?? emptyTotals();
      add(modelTotals, record);
      byModel.set(modelKey, modelTotals);
      const sessionTotals = bySession.get(record.sessionId) ?? emptyTotals();
      add(sessionTotals, record);
      bySession.set(record.sessionId, sessionTotals);
    }
    result.days = [...byDay].sort((left, right) => left[0].localeCompare(right[0])).map(([day, totals]) => ({ day, ...totals }));
    result.models = [...byModel].sort((left, right) => right[1].costUsd - left[1].costUsd).slice(0, USAGE_TOP_ROWS).map(([model, totals]) => ({ model, ...totals }));
    result.sessions = [...bySession].sort((left, right) => right[1].costUsd - left[1].costUsd).slice(0, USAGE_TOP_ROWS).map(([sessionId, totals]) => ({ sessionId, ...totals }));
    return result;
  }
}

export interface UsageExtensionDeps {
  ledger: UsageLedger;
  projectRoot: string;
  dailyBudgetUsd?: () => number | null;
}

export function createFateUsageExtension(deps: UsageExtensionDeps): InlineExtension {
  return {
    name: 'fate-usage',
    hidden: true,
    factory(pi) {
      let warnedDay = '';
      pi.on('turn_end', async (event, ctx) => {
        const message = event.message;
        if (message.role !== 'assistant') return;
        const usage = message.usage;
        const record: UsageRecord = {
          at: Date.now(),
          sessionId: ctx.sessionManager.getSessionId(),
          provider: String(message.provider),
          model: message.model,
          input: usage.input,
          output: usage.output,
          cacheRead: usage.cacheRead,
          cacheWrite: usage.cacheWrite,
          costUsd: usage.cost.total,
        };
        await deps.ledger.record(deps.projectRoot, record).catch(() => undefined);
        const budget = deps.dailyBudgetUsd?.();
        if (budget == null) return;
        const spent = await deps.ledger.todayCost(deps.projectRoot);
        const day = localDay(record.at);
        if (spent <= budget || warnedDay === day) return;
        warnedDay = day;
        const total = formatSpend(spent);
        const threshold = formatSpend(budget);
        ctx.ui.notify(total === threshold
          ? `Project spend passed today's ${threshold} alert.`
          : `Today's project spend is ${total}, above the ${threshold} alert.`, 'warning');
      });
    },
  };
}
