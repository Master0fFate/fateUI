// Linux, Node 24, frozen dependencies. Run from the repository root.
// Real shell, no credentials, provider, user files or network required.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLocalBashOperations } from '@earendil-works/pi-coding-agent';
import ts from 'typescript';
import { createServer } from 'vite';

const base = '55829930bccae9b03731c38a6fa9a73478b21c04';
const file = 'src/main/pi/PiEventBatcher.ts';
async function load(source) {
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
  } });
  return (await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'))).PiEventBatcher;
}
const before = await load(execFileSync('git', ['show', base + ':' + file], { encoding: 'utf8' }));
const after = await load(await readFile(file, 'utf8'));

const vite = await createServer({ configFile: false, appType: 'custom',
  server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  optimizeDeps: { noDiscovery: true, include: [] } });
const { PiEventNormalizer } = await vite.ssrLoadModule('/src/main/pi/PiEventNormalizer.ts');
const { createCapturedBashTool } = await vite.ssrLoadModule('/src/main/pi/BashOutputCapture.ts');
await vite.close();

// Record a real Pi command once, grouping output by the desktop's 32 ms
// presentation window. Replay the exact same events through both revisions.
async function record() {
  const previous = process.env.TMPDIR;
  const root = await mkdtemp(path.join(tmpdir(), 'fate-transport-'));
  process.env.TMPDIR = root;
  try {
    const tool = createCapturedBashTool(root, createLocalBashOperations({ shellPath: '/bin/bash' }));
    const normalizer = new PiEventNormalizer(() => 'bench');
    const windows = [];
    let deadline = 0;
    let cursor = 0;
    function push(event) {
      const now = performance.now();
      if (!windows.length || now >= deadline) {
        windows.push([]);
        deadline = now + 32;
      }
      const events = normalizer.normalize({ toolName: 'bash', toolCallId: 'shell', ...event });
      for (const item of events) windows.at(-1).push({ ...item, cursor: ++cursor });
    }
    const args = { command: `node -e 'let i=0; const t=setInterval(()=>{process.stdout.write(String(i).padEnd(65535,"x")+"\\n");if(++i===48)clearInterval(t)},25)'` };
    push({ type: 'tool_execution_start', args });
    const result = await tool.execute('shell', args, undefined,
      (partialResult) => push({ type: 'tool_execution_update', partialResult }));
    assert.equal(result.details.truncation.totalBytes, 48 * 65536);
    push({ type: 'tool_execution_end', result, isError: false });
    assert.ok(cursor > 5);
    return windows;
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    await rm(root, { recursive: true, force: true });
  }
}

function fixture(perWindow, count) {
  let cursor = 0;
  const toolCallId = 'extension';
  const windows = Array.from({ length: count }, (_, i) => {
    const items = [];
    const timestamp = 1760000000000 + 32 * i;
    if (!i) items.push({ type: 'tool.started', name: 'progress', input: '{}', toolCallId, timestamp, cursor: ++cursor });
    for (let j = 0; j < perWindow; j++) {
      items.push({ type: 'tool.updated', toolCallId, timestamp, cursor: ++cursor, output: String(cursor).padEnd(64_000, 'x') });
    }
    if (i === count - 1) items.push({ type: 'tool.completed', name: 'progress', output: 'done', error: false, toolCallId, timestamp, cursor: ++cursor });
    return items;
  });
  return windows;
}

function trial(Batcher, windows) {
  let batches = 0, events = 0, jsonBytes = 0, largestBytes = 0, latest, final, first;
  const batcher = new Batcher((batch) => {
    const json = JSON.stringify(batch);
    const bytes = Buffer.byteLength(json);
    batches++;
    jsonBytes += bytes;
    largestBytes = Math.max(bytes, largestBytes);
    for (const event of JSON.parse(json)) {
      events++;
      if (event.type === 'tool.updated') latest = event;
      else if (event.type === 'tool.started') first = event;
      else if (event.type === 'tool.completed') final = event;
      else assert.fail('Unexpected event ' + event.type);
    }
  });
  const start = performance.now();
  const initial = process.cpuUsage();
  for (const window of windows) {
    latest = undefined;
    batcher.enqueueMany(window);
    batcher.flush();
    assert.deepEqual(latest, window.findLast(item => item.type === 'tool.updated'));
  }
  batcher.dispose();
  const cpu = process.cpuUsage(initial);
  const elapsed = performance.now() - start;
  assert.deepEqual(first, windows[0][0]);
  assert.deepEqual(final, windows.at(-1).at(-1));
  assert.ok(largestBytes <= 256_101);
  return { batches, events, jsonBytes, largestBytes, elapsedMs: +elapsed.toFixed(3), cpuMs: (cpu.user + cpu.system) / 1000 };
}

const results = { base, node: process.version, platform: process.platform, arch: process.arch, workloads: {} };
for (const [name, windows] of Object.entries({ shell: await record(), steady: fixture(1, 200), burst: fixture(60, 20) })) {
  const sample = { windows: windows.length, inputs: windows.flat().length, before: [], after: [] };
  trial(before, windows);
  trial(after, windows);
  for (let n = 0; n < 7; n++) {
    const variants = Object.entries({ before, after });
    for (const [id, Batcher] of n % 2 ? variants.reverse() : variants) {
      global.gc?.();
      sample[id].push(trial(Batcher, windows));
    }
  }
  if (name === 'steady') assert.equal(sample.before[0].jsonBytes, sample.after[0].jsonBytes);
  if (name === 'burst') assert.ok(sample.after[0].jsonBytes <= sample.before[0].jsonBytes * 0.04);
  results.workloads[name] = sample;
}
console.log(JSON.stringify(results, null, 2));
