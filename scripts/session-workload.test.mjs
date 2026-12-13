import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { expect, it, vi } from 'vitest';
import { PiSessionRepository, projectSessionDirectory } from '../src/main/pi/PiSessionRepository';

const profile = process.env.FATE_PROFILE_SESSIONS === '1';
const count = profile ? 640 : 16;
const start = Date.parse('2026-01-01T00:00:00Z');
const revision = 'The shop closes at 18:00 on Fridays. Update the calendar and check opening hours.\n';

function createTranscript(cwd, id, index) {
  const timestamp = new Date(start + index * 1000).toISOString();
  const lines = [
    { type: 'session', version: 3, id, cwd, timestamp },
    { type: 'session_info', id: 'title', name: 'Calendar review ' + id, parentId: null, timestamp },
  ];
  for (let n = 0; n < 32; n++) {
    const role = n % 2 === 0 ? 'user' : 'assistant';
    const text = n % 2 === 0 ? 'Check schedule ' + n + ' for ' + id : revision.repeat(51);
    lines.push({ type: 'message', id: 'm' + n, parentId: n ? 'm' + (n - 1) : 'title', timestamp,
      message: { role, content: [{ type: 'text', text }], timestamp: start + index * 1000 + n } });
  }
  return lines.map(line => JSON.stringify(line)).join('\n') + '\n';
}

function readBytes() {
  if (profile && process.platform === 'linux') return Number(/rchar: (\d+)/.exec(readFileSync('/proc/self/io', 'utf8'))?.[1]);
  return 0;
}

it('refreshes a project catalog after one new turn without losing older sessions', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'fate-catalog-'));
  const cwd = path.join(root, 'shop');
  const directory = projectSessionDirectory(cwd, root);
  const file = (id) => path.join(directory, id + '.jsonl');
  const sessions = new PiSessionRepository(undefined, root);
  let now = start;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  const timings = [];
  async function measure(stage, query = '') {
    const bytes = readBytes();
    const cpu = process.cpuUsage();
    const begin = performance.now();
    const rows = await sessions.list(cwd, 's3', query);
    const elapsed = performance.now() - begin;
    const usage = process.cpuUsage(cpu);
    const read = readBytes() - bytes;
    timings.push({ stage, elapsed: Number(elapsed.toFixed(2)), cpu: (usage.user + usage.system) / 1000, read });
    return rows;
  }
  try {
    mkdirSync(directory, { recursive: true });
    for (let i = 0; i < count; i++) writeFileSync(file('s' + i), createTranscript(cwd, 's' + i, i));
    const first = await measure('initial');
    expect(first).toHaveLength(count);
    expect(first[0].id).toBe('s' + (count - 1));
    for (let i = 0; i < (profile ? 7 : 2); i++) {
      const timestamp = start + (count + i) * 1000;
      appendFileSync(file('s3'), JSON.stringify({
        type: 'message', id: 'edit' + i, parentId: i ? 'edit' + (i - 1) : 'm31',
        timestamp: new Date(timestamp).toISOString(), message: { role: 'user', content: 'Final revision ' + i, timestamp },
      }) + '\n');
      now += 3_000; // expire the short project cache
      const rows = await measure('refresh');
      expect(rows).toHaveLength(count);
      expect(rows[0]).toMatchObject({ id: 's3', active: true, messageCount: 33 + i });
      const warm = await measure('warm');
      expect(warm[0]).toEqual(rows[0]);
    }
    const results = await measure('find', 'calendar review s3');
    expect(results[0]?.id).toBe('s3');
    for (let i = 0; i < (profile ? 5 : 1); i++) {
      now += 3_000;
      const matched = await measure('repeat-find', 'closes at 18:00');
      expect(matched[0]?.id).toBe('s3');
    }
    for (let i = 0; i < (profile ? 5 : 1); i++) {
      const id = 's' + (i + 4);
      const timestamp = start + (count + 10 + i) * 1000;
      appendFileSync(file(id), JSON.stringify({
        type: 'message', id: 'change', parentId: 'm31', timestamp: new Date(timestamp).toISOString(),
        message: { role: 'user', content: 'Check the changes', timestamp },
      }) + '\n');
      now += 3_000;
      // The old session now has the most recent activity and must re-enter the text budget.
      const updated = await measure('changed-find', 'closes at 18:00');
      expect(updated[0]?.id).toBe(id);
      expect(updated[0]?.messageCount).toBe(33);
    }
    if (profile) process.stdout.write('FATE_CATALOG_TIMING ' + JSON.stringify({ count, timings }) + '\n');
  } finally {
    clock.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

const profilePreviews = process.env.FATE_PROFILE_PREVIEWS === '1';

it('keeps clipped log previews small and preserves search past the Unicode boundary', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'fate-previews-'));
  const project = path.join(root, 'logs');
  const directory = projectSessionDirectory(project, root);
  const repository = new PiSessionRepository(undefined, root);
  const total = profilePreviews ? 320 : 3;
  const prefix = 'Revisión del registro '.padEnd(1_999, 'x');
  const log = 'Status OK. '.repeat(11_171).slice(0, 120 * 1024);
  const inspector = profilePreviews ? new Session() : null;
  const heap = async () => {
    if (!inspector) return 0;
    await new Promise((resolve) => setImmediate(resolve));
    await inspector.post('HeapProfiler.collectGarbage');
    return process.memoryUsage().heapUsed;
  };
  try {
    inspector?.connect();
    mkdirSync(directory, { recursive: true });
    for (let n = 0; n < total; n++) {
      const id = 'log-' + n;
      const content = (n === 0 ? prefix + '🧭 beyond-preview ' : 'Review output ' + n + ' ') + log;
      const header = { type: 'session', id, cwd: project, timestamp: new Date(start).toISOString(), version: 3 };
      // Keep the Unicode case inside the most recent 20M indexed characters.
      const entry = { type: 'message', message: { role: 'user', timestamp: start - n, content: [{ type: 'text', text: content }] } };
      writeFileSync(path.join(directory, id + '.jsonl'), JSON.stringify(header) + '\n' + JSON.stringify(entry) + '\n');
    }
    const before = await heap();
    const rows = await repository.list(project, null);
    const retained = await heap() - before;
    expect(rows).toHaveLength(total);
    if (profilePreviews) {
      process.stdout.write('FATE_PREVIEW_HEAP ' + JSON.stringify({ count: total, logBytes: log.length, retained }) + '\n');
      // An accidental substring reference retains about 39 MB in this fixture.
      expect(retained).toBeLessThan(12 * 1024 * 1024);
    }
    expect(rows.at(-1).firstMessage).toHaveLength(2_000);
    expect(rows[0].firstMessage).toBe(prefix);
    const matches = await repository.list(project, null, '🧭 beyond-preview');
    expect(matches.map(row => row.id)).toEqual(['log-0']);
    expect(matches[0].firstMessage).toBe(prefix);
    const oldest = await repository.list(project, null, 'Review output ' + (total - 1) + ' ');
    expect(oldest.map(row => row.id)).toEqual(['log-' + (total - 1)]);
  } finally {
    inspector?.disconnect();
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
