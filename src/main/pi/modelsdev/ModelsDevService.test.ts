import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModelsDevService, type ModelsDevFetch } from './ModelsDevService';
import { ModelsDevStore } from './ModelsDevStore';

let dataRoot: string;
let savedOffline: string | undefined;

beforeEach(async () => {
  dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fate-modelsdev-svc-'));
  savedOffline = process.env.PI_OFFLINE;
  delete process.env.PI_OFFLINE;
});

afterEach(async () => {
  await fs.rm(dataRoot, { recursive: true, force: true });
  if (savedOffline === undefined) delete process.env.PI_OFFLINE;
  else process.env.PI_OFFLINE = savedOffline;
});

function catalogPayload() {
  return {
    crof: {
      id: 'crof', name: 'CrofAI', api: 'https://crof.ai/v1', env: ['CROF_API_KEY'], npm: '@ai-sdk/openai-compatible',
      models: {
        'kimi-k3': { id: 'kimi-k3', name: 'Kimi K3', reasoning: true, reasoning_options: [{ type: 'effort', values: ['none', 'low', 'high', 'max'] }], tool_call: true, structured_output: true, limit: { context: 1_000_000, output: 262_144 }, cost: { input: 2, output: 8, cache_read: 0.25 } },
        'glm-4.7': { id: 'glm-4.7', name: 'GLM-4.7', reasoning: true, reasoning_options: [], tool_call: true, limit: { context: 202_752, output: 202_752 }, cost: { input: 0.25, output: 1.1 } },
      },
    },
    anthropic: {
      id: 'anthropic', name: 'Anthropic', api: 'https://api.anthropic.com/v1', env: ['ANTHROPIC_API_KEY'], npm: '@ai-sdk/anthropic',
      models: { 'claude-x': { id: 'claude-x', name: 'Claude X', reasoning: true, reasoning_options: [], tool_call: true, limit: { context: 200_000, output: 64_000 }, cost: { input: 3, output: 15 } } },
    },
  };
}

function fetchWith(payload: unknown): ModelsDevFetch {
  const body = JSON.stringify(payload);
  return vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(body).buffer })) as unknown as ModelsDevFetch;
}

function serviceWith(fetchImpl: ModelsDevFetch) {
  return new ModelsDevService({ store: new ModelsDevStore(dataRoot), fetchImpl, now: () => 42_000 });
}

describe('ModelsDevService.listProviders', () => {
  it('marks rows managed, configured, and available', async () => {
    const service = serviceWith(fetchWith(catalogPayload()));
    const store = new ModelsDevStore(dataRoot);
    await store.upsertRegistryEntry({ id: 'crof', name: 'CrofAI', baseUrl: 'https://crof.ai/v1', envVar: 'CROF_API_KEY', api: 'openai-completions', npm: '@ai-sdk/openai-compatible', docUrl: null, addedAt: 1, checkedAt: 1, modelCount: 2 });
    const { providers } = await service.listProviders(new Set(['anthropic']));
    const byId = new Map(providers.map(({ summary }) => [summary.id, summary]));
    expect(byId.get('crof')!.status).toBe('managed');
    expect(byId.get('anthropic')!.status).toBe('configured');
    expect(providers.map(({ summary }) => summary.id)).toEqual(['anthropic', 'crof']); // sorted by name
    expect(byId.get('crof')!.modelCount).toBe(2);
  });

  it('rejects when offline mode is set', async () => {
    process.env.PI_OFFLINE = '1';
    const service = serviceWith(fetchWith(catalogPayload()));
    await expect(service.listProviders(new Set())).rejects.toThrow(/PI_OFFLINE/);
  });
});

describe('ModelsDevService.addProvider', () => {
  it('writes models.json and the registry', async () => {
    const service = serviceWith(fetchWith(catalogPayload()));
    const { config, entry } = await service.addProvider('crof');
    expect(config.apiKey).toBe('$CROF_API_KEY');
    expect(config.models).toHaveLength(2);
    expect(entry.modelCount).toBe(2);
    const store = new ModelsDevStore(dataRoot);
    const models = await store.readModelsJson();
    const written = models.providers.crof as { name?: string; baseUrl?: string; models?: unknown[] };
    expect(written.name).toBe('CrofAI');
    expect(written.baseUrl).toBe('https://crof.ai/v1');
    expect(written.models).toHaveLength(2);
    expect(Object.keys((await store.readRegistry()).providers)).toEqual(['crof']);
  });

  it('fails for unknown providers', async () => {
    const service = serviceWith(fetchWith(catalogPayload()));
    await expect(service.addProvider('ghost')).rejects.toThrow(/not in the models.dev catalog/);
  });
});

describe('ModelsDevService.removeProvider', () => {
  it('removes a managed provider only', async () => {
    const service = serviceWith(fetchWith(catalogPayload()));
    await service.addProvider('crof');
    await service.removeProvider('crof');
    const store = new ModelsDevStore(dataRoot);
    expect(Object.keys((await store.readModelsJson()).providers)).toEqual([]);
    expect(Object.keys((await store.readRegistry()).providers)).toEqual([]);
    await expect(service.removeProvider('crof')).rejects.toThrow(/not a models.dev-managed provider/);
  });
});

describe('ModelsDevService.refreshManagedProviders', () => {
  it('refreshes model lists but keeps frozen identity fields', async () => {
    const service = serviceWith(fetchWith(catalogPayload()));
    await service.addProvider('crof');
    // Upstream changes its base URL and drops a model; the user keeps the old URL.
    const changed = catalogPayload();
    changed.crof.api = 'https://moved.example/v1';
    delete (changed.crof.models as Record<string, unknown>)['glm-4.7'];
    const refreshed = serviceWith(fetchWith(changed));
    const updated = await refreshed.refreshManagedProviders();
    expect(updated).toHaveLength(1);
    const store = new ModelsDevStore(dataRoot);
    const models = await store.readModelsJson();
    const provider = models.providers.crof as { baseUrl?: string; models?: Array<{ id: string }> };
    expect(provider.baseUrl).toBe('https://crof.ai/v1'); // frozen at add time
    expect(provider.models!.map((model) => model.id)).toEqual(['kimi-k3']);
    const registry = await store.readRegistry();
    expect(registry.providers.crof!.checkedAt).toBe(42_000);
    expect(registry.providers.crof!.modelCount).toBe(1);
  });

  it('keeps the cached list when the network fails', async () => {
    const service = serviceWith(fetchWith(catalogPayload()));
    await service.addProvider('crof');
    const offline = new ModelsDevService({
      store: new ModelsDevStore(dataRoot),
      fetchImpl: vi.fn(async () => { throw new Error('network down'); }) as unknown as ModelsDevFetch,
      now: () => 42_000,
    });
    const updated = await offline.refreshManagedProviders();
    expect(updated).toEqual([]);
    const store = new ModelsDevStore(dataRoot);
    const models = await store.readModelsJson();
    expect((models.providers.crof as { models?: unknown[] }).models).toHaveLength(2);
  });

  it('is a no-op without managed providers', async () => {
    const fetchImpl = vi.fn() as unknown as ModelsDevFetch;
    const service = serviceWith(fetchImpl);
    expect(await service.refreshManagedProviders()).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('overlays the provider /v1/models list so live ids missing from models.dev appear', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes('models.dev')) {
        const body = JSON.stringify(catalogPayload());
        return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(body).buffer };
      }
      const body = JSON.stringify({
        data: [
          { id: 'kimi-k3', name: 'Kimi K3', custom_reasoning: true, context_length: 1_000_000 },
          { id: 'glm-5.3-flash', name: 'Z.ai: GLM 5.3 Flash', custom_reasoning: true, reasoning_effort: true, context_length: 1_000_000, max_completion_tokens: 131_072 },
        ],
      });
      return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(body).buffer };
    }) as unknown as ModelsDevFetch;
    const service = new ModelsDevService({ store: new ModelsDevStore(dataRoot), fetchImpl, now: () => 42_000 });
    await service.addProvider('crof');
    await fs.writeFile(path.join(dataRoot, 'auth.json'), JSON.stringify({ crof: { type: 'api_key', key: 'test-key' } }));
    const updated = await service.refreshManagedProviders();
    const ids = updated[0]!.config.models.map((model) => model.id);
    expect(ids).toEqual(['glm-5.3-flash', 'kimi-k3']);
    expect(fetchImpl).toHaveBeenCalledWith('https://crof.ai/v1/models', expect.objectContaining({
      headers: expect.objectContaining({ authorization: 'Bearer test-key', 'user-agent': expect.stringContaining('pi/') }),
    }));
  });
});

describe('startup catalog validation', () => {
  const identity = async (name: string) => {
    const stat = await fs.stat(path.join(dataRoot, name), { bigint: true });
    return [stat.ino, stat.mtimeNs, stat.size];
  };
  const makePublic = (tag: string) => new Response(JSON.stringify(catalogPayload()), { headers: { etag: tag } });
  const cache = 'modelsdev-catalog-v1.cache';

  it('prepares the picker once per startup and sends a validator even on a quick relaunch', async () => {
    const first = vi.fn(async () => makePublic('W/"public-one"'));
    const service = serviceWith(first);
    await service.refreshManagedProviders({ startup: true });
    expect((await service.getProviderDetail('crof')).models).toHaveLength(2);
    expect((await service.listProviders(new Set())).providers).toHaveLength(2);
    expect(first).toHaveBeenCalledOnce();
    expect(await fs.readdir(dataRoot)).toEqual([cache]);
    const before = await identity(cache);
    const second = vi.fn<ModelsDevFetch>(async () => new Response(null, { status: 304 }));
    const relaunched = serviceWith(second);
    await relaunched.refreshManagedProviders({ startup: true });
    expect((await relaunched.getProviderDetail('crof')).models.find((entry) => entry.id === 'kimi-k3')?.effortValues)
      .toEqual(['none', 'low', 'high', 'max']);
    expect(second).toHaveBeenCalledOnce();
    expect(second.mock.calls[0]?.[1]).toMatchObject({ headers: { 'if-none-match': 'W/"public-one"' }, redirect: 'error' });
    expect(second.mock.calls[0]?.[1].headers.authorization).toBeUndefined();
    expect(await identity(cache)).toEqual(before);
  });

  it('does not send a validator for a broken file, or replace a valid cache with an empty response', async () => {
    await fs.writeFile(path.join(dataRoot, cache), '"broken"\ninvalid');
    const fetch = vi.fn<ModelsDevFetch>(async () => makePublic('"rebuilt"'));
    await serviceWith(fetch).fetchCatalog();
    expect(fetch.mock.calls[0]?.[1].headers['if-none-match']).toBeUndefined();
    const before = await identity(cache);
    await expect(serviceWith(fetchWith({})).fetchCatalog()).rejects.toThrow('could not parse');
    expect(await identity(cache)).toEqual(before);
  });

  it('checks a frozen HTTPS endpoint even on a 304 and leaves all files untouched for identical models', async () => {
    const provider = serviceWith(async () => makePublic('"public"'));
    const { config } = await provider.addProvider('crof');
    const auth = JSON.stringify({ crof: { type: 'api_key', key: 'dummy-key' } });
    await fs.writeFile(path.join(dataRoot, 'auth.json'), auth);
    const files = ['models.json', 'modelsdev.json', cache, 'auth.json'];
    const before = await Promise.all(files.map(identity));
    const fetch = vi.fn<ModelsDevFetch>(async (url) => url.includes('models.dev') ? new Response(null, { status: 304 })
      : new Response(JSON.stringify({ data: config.models.map(({ id }) => ({ id })) })));
    expect(await serviceWith(fetch).refreshManagedProviders({ startup: true })).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledWith('https://crof.ai/v1/models', expect.objectContaining({
      redirect: 'error', headers: expect.objectContaining({ authorization: 'Bearer dummy-key' }),
    }));
    expect(await Promise.all(files.map(identity))).toEqual(before);
  });

  it('does not repurpose an existing credential for an endpoint first seen on the public feed', async () => {
    await fs.writeFile(path.join(dataRoot, 'auth.json'), JSON.stringify({ crof: { type: 'api_key', key: 'pre-existing' } }));
    const fetch = vi.fn<ModelsDevFetch>(async () => makePublic('"new-provider"'));
    const service = serviceWith(fetch);
    await service.addProvider('crof');
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.stringify(fetch.mock.calls)).not.toContain('pre-existing');
  });

  it('retains the live-only list on error and refreshes it even when the public feed fails', async () => {
    await fs.writeFile(path.join(dataRoot, 'auth.json'), JSON.stringify({ crof: { type: 'api_key', key: 'dummy' } }));
    const service = serviceWith(async (url) => url.includes('models.dev') ? makePublic('"initial"')
      : new Response(JSON.stringify({ data: [{ id: 'private-model' }] })));
    expect((await service.addProvider('crof', { apiKey: 'dummy' })).config.models.map((model) => model.id)).toEqual(['private-model']);
    const before = await identity('models.json');
    await serviceWith(async (url) => url.includes('models.dev') ? makePublic('"fresh"')
      : new Response(null, { status: 503 })).refreshManagedProviders();
    expect(await identity('models.json')).toEqual(before);
    const recovered = serviceWith(async (url) => url.includes('models.dev') ? new Response(null, { status: 503 })
      : new Response(JSON.stringify({ data: [{ id: 'fresh-private' }] })));
    expect((await recovered.refreshManagedProviders())[0]?.config.models.map((entry) => entry.id)).toEqual(['fresh-private']);
  });

  it('preserves local fields and does not restore a provider removed while its response was pending', async () => {
    const initial = serviceWith(fetchWith(catalogPayload()));
    await initial.addProvider('crof');
    const file = path.join(dataRoot, 'models.json');
    const existing = JSON.parse(await fs.readFile(file, 'utf8'));
    existing.extra = 'my preference';
    existing.providers.crof.headers = { 'X-Example': 'mine' };
    await fs.writeFile(file, JSON.stringify(existing));
    const next = catalogPayload();
    next.crof.api = 'https://other.invalid';
    next.crof.env = ['ANOTHER_KEY'];
    delete (next.crof.models as Record<string, unknown>)['glm-4.7'];
    const changed = await serviceWith(fetchWith(next)).refreshManagedProviders();
    expect(changed[0]?.config.models.map((entry) => entry.id)).toEqual(['kimi-k3']);
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toMatchObject({
      extra: 'my preference', providers: { crof: { baseUrl: 'https://crof.ai/v1', apiKey: '$CROF_API_KEY', headers: { 'X-Example': 'mine' } } },
    });
    let finish!: (response: Response) => void;
    const fetch = vi.fn<ModelsDevFetch>(async () => new Promise<Response>((resolve) => { finish = resolve; }));
    const current = serviceWith(fetch);
    const inflight = current.refreshManagedProviders({ startup: true });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    await current.removeProvider('crof');
    finish(makePublic('"late"'));
    expect(await inflight).toEqual([]);
    expect((await new ModelsDevStore(dataRoot).readModelsJson()).providers.crof).toBeUndefined();
    expect(await current.managedProviders()).toEqual([]);
  });

  it('never sends a shell command as a key and obeys Pi offline semantics for every phase', async () => {
    await serviceWith(fetchWith(catalogPayload())).addProvider('crof');
    await fs.writeFile(path.join(dataRoot, 'auth.json'), JSON.stringify({ crof: { type: 'api_key', key: '!false' } }));
    const fetch = vi.fn<ModelsDevFetch>(async () => makePublic('"network"'));
    const service = serviceWith(fetch);
    await service.refreshManagedProviders({ startup: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe('https://models.dev/api.json');
    for (const flag of ['', '0', 'false', '1']) {
      process.env.PI_OFFLINE = flag;
      expect(await service.refreshManagedProviders({ startup: true })).toEqual([]);
    }
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('cancels an oversized streaming response before reading its body', async () => {
    const cancel = vi.fn();
    const fetch = vi.fn<ModelsDevFetch>(async () => new Response(new ReadableStream({ cancel }), {
      headers: { 'content-length': String(25 * 1024 * 1024) },
    }));
    await expect(serviceWith(fetch).fetchCatalog()).rejects.toThrow('size limit');
    expect(cancel).toHaveBeenCalledOnce();
  });
});
