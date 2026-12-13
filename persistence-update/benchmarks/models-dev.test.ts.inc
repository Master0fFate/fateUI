// Run via persistence-update/benchmarks/models-dev.sh. Public, credential-free GET only.
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { ModelsDevStore } from './ModelsDevStore';
import { ModelsDevService, MODELS_DEV_API_URL, type ModelsDevFetch } from './ModelsDevService';
import { parseModelsDevCatalog } from './ModelsDevCatalog';

it('revalidates a real picker catalog from a clean temporary profile', async () => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), 'fate-models-dev-'));
  const requests: { status: number; bytes: number; conditional: boolean; etag: string | null }[] = [];
  let snapshot: Buffer[] = [];
  let phase = 'start';
  const get: ModelsDevFetch = async (url, init) => {
    expect(url).toBe(MODELS_DEV_API_URL);
    expect(init.headers.authorization).toBeUndefined();
    phase = 'first fetch and response headers';
    const response = await fetch(url, init);
    phase = 'receiving body';
    const request = { status: response.status, bytes: 0, conditional: Boolean(init.headers['if-none-match']), etag: response.headers.get('etag') };
    requests.push(request);
    if (!response.body) return response;
    const chunks: Buffer[] = [];
    if (response.status === 200) snapshot = chunks;
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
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
      expect(preview.models.length).toBeGreaterThan(0);
      return {
        longestPhase, readyMs: Math.round(ready - start), pickerMs: Math.round(last - ready), maxTickIntervalMs: Math.round(worst),
        providers: available.providers.length, models: available.providers.reduce((sum, p) => sum + p.summary.modelCount, 0),
        sampleProvider: preview.id, sampleCount: preview.models.length,
      };
    } finally { clearInterval(timer); }
  };
  try {
    expect(process.env.PI_OFFLINE).toBeUndefined();
    const cold = await measure(get);
    const file = path.join(dir, 'modelsdev-catalog-v1.cache');
    const before = await fs.stat(file);
    const next = await measure(get);
    const after = await fs.stat(file);
    expect(requests).toHaveLength(2);
    expect(snapshot.length).toBeGreaterThan(0);
    const raw = Buffer.concat(snapshot);
    const baseline = [];
    const replay = [];
    for (let trial = 0; trial < 5; trial++) {
      const start = performance.now();
      const initial = parseModelsDevCatalog(JSON.parse(raw.toString('utf8')));
      const ms = performance.now() - start;
      expect(initial.size).toBe(next.providers);
      baseline.push(Math.round(ms));
      replay.push(await measure(async () => new Response(null, { status: 304 })));
    }
    expect(await fs.readdir(dir)).toEqual(['modelsdev-catalog-v1.cache']);
    const unchanged = before.ino === after.ino && before.mtimeMs === after.mtimeMs;
    if (requests[1]?.status === 304) expect(unchanged).toBe(true);
    const report = JSON.stringify({
      at: new Date().toISOString(), node: process.version, requests, cold, next,
      cacheBytes: after.size, cacheUnchanged: unchanged, baselineParseMs: baseline,
      local304ms: replay.map((item) => item.readyMs), local304maxTickMs: replay.map((item) => item.maxTickIntervalMs),
    });
    if (process.env.FATE_CATALOG_REPORT) await fs.writeFile(process.env.FATE_CATALOG_REPORT, report + '\n', { flag: 'wx' });
    else process.stdout.write('CATALOG_RESULT ' + report + '\n');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}, 60_000);
