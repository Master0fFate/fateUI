// Run via persistence-update/benchmarks/pi-catalog.sh. No saved user profile.
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { VERSION } from '@earendil-works/pi-coding-agent';
import type { Api, Model, ModelsStoreEntry, Provider } from '@earendil-works/pi-ai';
import { createDesktopFatePaths } from '../../core/FatePaths';
import { createPiSdkAdapter, PiRuntimeService } from './PiRuntimeService';
import { decorateCatalogProvider } from './FateModelCatalog';
import { refreshStartupPiCatalog } from './HomeModelCatalog';
import { fateProviderStoragePaths } from './FateProviderStorage';

it('checks current releases, the real gated feed, and cold Home picker hydration', async () => {
  const home = await fs.mkdtemp(path.join(tmpdir(), 'fate-pi-catalog-'));
  const paths = createDesktopFatePaths({ home, dataRoot: home, piAgentDir: path.join(home, '.pi') });
  const storage = fateProviderStoragePaths(home);
  const auth = JSON.stringify({
    openai: { type: 'api_key', key: 'dummy-catalog-only' },
    'openai-codex': { type: 'oauth', access: 'dummy-catalog-only', refresh: 'unused', expires: Date.now() + 3600000, accountId: 'test' },
  });
  const providers = ['openai', 'openai-codex'];
  const focus = 'gpt-6.3-astra';
  const network = globalThis.fetch;
  const requests: Record<string, unknown>[] = [];
  const service = new PiRuntimeService(createPiSdkAdapter(paths));
  const result: Record<string, unknown> = { date: new Date().toISOString(), node: process.version, sdk: VERSION, requests };
  let phase = 'current';
  try {
    await fs.writeFile(storage.authPath, auth, { mode: 0o600 });
    vi.stubEnv('PI_OFFLINE', undefined);
    vi.stubGlobal('fetch', async (input: URL | string | Request, options: RequestInit = {}) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const headers = new Headers(input instanceof Request ? input.headers : options.headers);
      if (url.origin !== 'https://pi.dev' || !/^\/api\/models\/providers\/openai(-codex)?$/u.test(url.pathname)
        || headers.has('authorization') || headers.has('cookie') || headers.has('x-api-key')
        || (options.method && options.method !== 'GET')) throw new Error('Unexpected non-catalog request');
      const response = await network(input, { ...options, redirect: 'error' });
      requests.push({ phase, provider: path.basename(url.pathname), ua: headers.get('user-agent')?.split(' ')[0],
        version: url.searchParams.get('pi-version'), conditional: headers.has('if-none-match'), status: response.status,
        minimum: response.headers.get('x-pi-model-catalog-minimum-version'), revision: response.headers.get('x-pi-model-catalog-revision'),
        modified: response.headers.get('last-modified'), etag: response.headers.get('etag') });
      return response;
    });
    const snapshot = async () => new Map((await service.readHomeChatModels('max')).filter((m) =>
      providers.includes(m.provider)).map((m) => [m.provider + '/' + m.id, m]));
    const before = await snapshot();
    const start = performance.now();
    const first = await refreshStartupPiCatalog(home, AbortSignal.timeout(20_000));
    expect(first.checked).toBe(true);
    const coldRefreshMs = Math.round(performance.now() - start);
    const after = await snapshot();
    const added = [...after.keys()].filter((id) => !before.has(id));
    for (const id of providers) expect(after.has(id + '/' + focus)).toBe(true);
    expect(requests.length).toBe(4);
    const initial = await fs.stat(storage.modelsStorePath);
    phase = 'relaunch';
    const restart = performance.now();
    expect((await refreshStartupPiCatalog(home, AbortSignal.timeout(20_000))).checked).toBe(true);
    const warmRefreshMs = Math.round(performance.now() - restart);
    const final = await fs.stat(storage.modelsStorePath);
    const unchanged = initial.ino === final.ino && initial.mtimeMs === final.mtimeMs;
    if (requests.slice(4).every((r) => r.status === 304)) expect(unchanged).toBe(true);
    const count = requests.length;
    phase = 'offline';
    vi.stubEnv('PI_OFFLINE', '1');
    const offline = await snapshot();
    for (const id of added) expect(offline.get(id)).toEqual(after.get(id));
    expect(requests.length).toBe(count);
    expect(await fs.readFile(storage.authPath, 'utf8')).toBe(auth);
    result.picker = { before: before.size, after: after.size, added, sample: after.get('openai-codex/' + focus),
      coldRefreshMs, warmRefreshMs, cacheBytes: initial.size, relaunchUnchanged: unchanged,
      authBytesUnchanged: true, offlineVerified: true };
    vi.stubEnv('PI_OFFLINE', undefined);
    phase = 'gated';
    const gated = [];
    for (const id of providers) {
      // Query Pi's real legacy projection explicitly. Only this test replays it
      // as the native list. The public check runs through production code.
      const res = await fetch('https://pi.dev/api/models/providers/' + id + '?pi-version=1.5.0', {
        headers: { accept: 'application/json', 'user-agent': 'Fate-UI' }, signal: AbortSignal.timeout(8000),
      });
      expect(res.ok).toBe(true);
      const raw = await res.json();
      const old = (Array.isArray(raw) ? raw : raw.models ?? Object.values(raw)) as Model<Api>[];
      const base = old.find((row) => row.id === 'gpt-6.2-astra')!;
      expect(base).toBeDefined();
      const entry = { models: old, etag: res.headers.get('etag')!, lastModified: Date.parse(res.headers.get('last-modified')!) };
      let saved: ModelsStoreEntry | undefined;
      const provider = decorateCatalogProvider({
        id, baseUrl: base.baseUrl, getModels: () => old,
        refreshModels: async ({ publish }) => { await publish({ persist: entry }); },
      } as Provider);
      await provider.refreshModels!({
        baseUrl: base.baseUrl, allowNetwork: true, force: true, signal: AbortSignal.timeout(8000),
        publish: async ({ persist, update }) => { saved = persist ?? undefined; update?.(); return true; },
      });
      const seen = provider.getModels().find((model) => model.id === focus);
      expect(seen).toBeDefined();
      expect(seen!.api).toBe(base.api);
      expect(seen!.baseUrl).toBe(base.baseUrl);
      expect(seen!.compat).toEqual(base.compat);
      expect(saved?.models.length).toBe(old.length);
      gated.push({ provider: id, before: old.length, after: provider.getModels().length, focus, includedBefore: old.some((row) => row.id === focus),
        includedAfter: Boolean(seen), matchesBundledSibling: true, api: seen!.api, effort: seen!.thinkingLevelMap });
    }
    result.legacyFeedReplay = gated;
    const json = JSON.stringify(result, null, 2) + '\n';
    if (process.env.FATE_CATALOG_REPORT) await fs.writeFile(process.env.FATE_CATALOG_REPORT, json, { flag: 'wx' });
    else process.stdout.write(json);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await service.dispose();
    await fs.rm(home, { recursive: true, force: true });
  }
}, 60_000);
