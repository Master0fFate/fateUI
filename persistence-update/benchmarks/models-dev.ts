import assert from 'node:assert/strict';
// Run via persistence-update/benchmarks/models-dev.sh. Public, credential-free GET only.
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ModelsDevStore } from '../../src/main/pi/modelsdev/ModelsDevStore';
import { ModelsDevService, MODELS_DEV_API_URL, type ModelsDevFetch } from '../../src/main/pi/modelsdev/ModelsDevService';
import { parseModelsDevCatalog } from '../../src/main/pi/modelsdev/ModelsDevCatalog';

async function main() {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'fate-models-dev-'));
  const requests: { status: number; bytes: number; conditional: boolean; etag: string | null }[] = [];
  let snapshot: Buffer[] = [];
  let phase = 'start';
  const get: ModelsDevFetch = async (url, init) => {
    assert.equal(url, MODELS_DEV_API_URL);
    assert.equal(init.headers.authorization, undefined);
    phase = 'first fetch and response headers';
    const response = await fetch(url, init);
    phase = 'receiving body';
    const request = { status: response.status, bytes: 0, conditional: Boolean(init.headers['if-none-match']), etag: response.headers.get('etag') };
    requests.push(request);
    if (!response.body) return response;
    const chunks: Buffer[] = [];
    if (response.status === 200) snapshot = chunks;
    const body = response.body.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, controller) {
        request.bytes += chunk.byteLength;
        if (request.bytes > 24 * 1024 * 1024) throw new Error('Public feed exceeded its limit');
        chunks.push(Buffer.from(chunk)); // Only for the matched legacy parse below.
        controller.enqueue(chunk);
      },
      flush() { phase = 'building cache'; },
    }));
    return { ok: response.ok, status: response.status, headers: response.headers, body, arrayBuffer: () => response.arrayBuffer() };
  };
  const measure = async (fetchImpl: ModelsDevFetch) => {
    const service = new ModelsDevService({ store: new ModelsDevStore(dir), fetchImpl });
    let worst = 0;
    phase = 'cache lookup';
    let longestPhase = phase;
    const start = performance.now();
    let last = start;
    const tick = () => { const now = performance.now(); if (now - last > worst) { worst = now - last; longestPhase = phase; } last = now; };
    const timer = setInterval(tick, 4);
    try {
      await service.refreshManagedProviders({ startup: true });
      tick();
      phase = 'opening picker';
      const ready = performance.now();
      const available = await service.listProviders(new Set());
      const shown = available.providers.find(({ summary }) => summary.id === 'openrouter') ?? available.providers[0]!;
      const preview = await service.getProviderDetail(shown.summary.id);
      tick();
      assert.ok(preview.models.length > 0);
      return {
        longestPhase, readyMs: Math.round(ready - start), pickerMs: Math.round(last - ready), maxTickIntervalMs: Math.round(worst),
        providers: available.providers.length, models: available.providers.reduce((sum, p) => sum + p.summary.modelCount, 0),
        sampleProvider: preview.id, sampleCount: preview.models.length,
      };
    } finally { clearInterval(timer); }
  };
  try {
    assert.equal(process.env.PI_OFFLINE, undefined);
    const cold = await measure(get);
    const file = path.join(dir, 'modelsdev-catalog-v1.cache');
    const before = await fs.stat(file);
    const next = await measure(get);
    const after = await fs.stat(file);
    assert.equal(requests?.length, 2);
    assert.ok(snapshot.length > 0);
    const raw = Buffer.concat(snapshot);
    const baseline = [];
    const replay = [];
    for (let trial = 0; trial < 5; trial++) {
      const start = performance.now();
      const initial = parseModelsDevCatalog(JSON.parse(raw.toString('utf8')));
      const ms = performance.now() - start;
      assert.equal(initial.size, next.providers);
      baseline.push(Math.round(ms));
      replay.push(await measure(async () => new Response(null, { status: 304 })));
    }
    assert.deepEqual(await fs.readdir(dir), ['modelsdev-catalog-v1.cache']);
    const unchanged = before.ino === after.ino && before.mtimeMs === after.mtimeMs;
    if (requests[1]?.status === 304) assert.equal(unchanged, true);
    const report = JSON.stringify({
      at: new Date().toISOString(), node: process.version, requests, cold, next,
      cacheBytes: after.size, cacheUnchanged: unchanged, baselineParseMs: baseline,
      local304ms: replay.map((item) => item.readyMs), local304maxTickMs: replay.map((item) => item.maxTickIntervalMs),
    });
    if (process.env.FATE_CATALOG_REPORT) await fs.writeFile(process.env.FATE_CATALOG_REPORT, report + '\n', { flag: 'wx' });
    else process.stdout.write('CATALOG_RESULT ' + report + '\n');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

await main();
