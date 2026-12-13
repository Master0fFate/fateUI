// Linux, from the repository root with frozen dependencies. Uses a new disposable
// profile for each trial, no real workspace, provider, credentials or network.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { promises as fs, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createServer } from 'vite';

const vite = await createServer({ configFile: false, appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  optimizeDeps: { noDiscovery: true, include: [] } });
const { LifecycleRepository } = await vite.ssrLoadModule('/src/core/recovery/LifecycleRepository.ts');
await vite.close();
// Count only this journal's file I/O, including transient compaction files.
// Process I/O is reported separately for cross-checking. Reopen validation and
// the synthetic seed are outside the measured interval.
async function measure(root, run) {
  const count = { read: 0, written: 0, replacements: 0 };
  const open = fs.open;
  fs.open = async (...args) => {
    const handle = await open(...args);
    if (path.dirname(String(args[0])) !== root) return handle;
    if (String(args[0]).endsWith('.tmp')) count.replacements++;
    const read = handle.read.bind(handle);
    const writeFile = handle.writeFile.bind(handle);
    handle.read = async (...params) => {
      const result = await read(...params);
      count.read += result.bytesRead;
      return result;
    };
    handle.writeFile = async (data, options) => {
      await writeFile(data, options);
      count.written += Buffer.byteLength(data);
    };
    return handle;
  };
  try { await run(); } finally { fs.open = open; }
  return count;
}

function sample() {
  const io = Object.fromEntries(readFileSync('/proc/self/io', 'utf8').trim().split('\n')
    .map(line => line.split(': ')).map(([key, value]) => [key, Number(value)]));
  const { user, system } = process.cpuUsage();
  return { cpuMs: (user + system) / 1000, rchar: io.rchar, wchar: io.wchar,
    readBytes: io.read_bytes, writeBytes: io.write_bytes, elapsedMs: performance.now() };
}

function ref(index) {
  return { projectPath: '/work/release', sessionId: 'session-' + Math.floor(index / 20),
    workspaceId: 'qa-workspace', runId: 'qa-run-' + String(index).padStart(10, '0') };
}

async function trial(size, restarts, turns) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'fate-journal-'));
  const filename = path.join(root, 'status-v1.jsonl');
  try {
    const data = Array.from({ length: size }, (_, i) => JSON.stringify({
      version: 1, id: randomUUID(), reference: ref(i), status: 'unknown', checkpoint: true, at: 1760000000000 + i,
    }) + '\n').join('');
    await fs.writeFile(filename, data);
    let journal = new LifecycleRepository(root);
    const start = sample();
    const count = await measure(root, async () => {
      for (let i = 0; i < turns; i++) {
        if (restarts) journal = new LifecycleRepository(root);
        const reference = ref(size + i);
        await journal.append(reference, 'running');
        await journal.append(reference, 'unknown', true);
      }
    });
    const finish = sample();
    const { records, health } = await new LifecycleRepository(root).read();
    assert.equal(health, 'ok');
    const latest = new Map(records.map(row => [row.reference.runId, row]));
    assert.equal(latest.size, size + turns);
    for (let i = 0; i < size + turns; i++) assert.equal(latest.get(ref(i).runId).status, 'unknown');
    return { size, initialBytes: Buffer.byteLength(data), restarts, turns, ...count, retained: records.length,
      finalBytes: (await fs.stat(filename)).size,
      ...Object.fromEntries(Object.keys(start).map(key => [key, Math.round((finish[key] - start[key]) * 100) / 100])) };
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}

await trial(32, false, 5);
for (let i = 0; i < 3; i++) {
  for (const [size, restarts, turns] of [[256, false, 60], [4096, false, 60], [4096, true, 6]]) {
    console.log(JSON.stringify({ trial: i + 1, ...await trial(size, restarts, turns) }));
  }
}
