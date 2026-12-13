import { InMemoryCredentialStore, InMemoryModelsStore, type Api, type Model } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decorateCatalogProvider } from './FateModelCatalog';

const provider = 'openai-codex';
const modelId = 'gpt-test-new';
const refresh = { providers: [provider], allowNetwork: true, force: true };
const t = Date.now() + 10_000;
const catalog = (rows: unknown[], etag: string, offset = 0, headers = {}) => new Response(JSON.stringify(rows), {
  headers: {
    'content-type': 'application/json', 'last-modified': new Date(t + offset * 1000).toUTCString(),
    'x-pi-model-catalog-minimum-version': '1.7.1', 'x-pi-model-catalog-revision': 'sha256-' + 'e'.repeat(64),
    etag, ...headers,
  },
});

async function create(modelsStore = new InMemoryModelsStore(), config?: object) {
  vi.stubEnv('PI_OFFLINE', undefined);
  const credentials = new InMemoryCredentialStore();
  await credentials.modify(provider, async () => ({ type: 'oauth', access: 'private-test-token',
    refresh: 'private-refresh', expires: Date.now() + 3600000, accountId: 'private-account' }));
  const runtime = await ModelRuntime.create({
    credentials, modelsStore, modelsPath: null, refreshOnCreate: false, decorateCatalogProvider,
    ...(config && { modelsJson: { content: JSON.stringify({ providers: { [provider]: config } }) } }),
  });
  const base = runtime.getModels(provider).find((model) => model.id === 'gpt-6.2-astra')!;
  expect(base).toBeDefined();
  const candidate: Model<Api> = { ...base, id: modelId, name: 'New model' };
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', request);
  return { runtime, modelsStore, request, base, candidate, credentials };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Pi catalog discovery', () => {
  it('hydrates a compatible new chat ID through the real SDK, revalidates both bodies and restores offline', async () => {
    const { runtime, modelsStore, request, base, candidate, credentials } = await create();
    const write = vi.spyOn(modelsStore, 'write');
    const before = await credentials.read(provider);
    request.mockResolvedValueOnce(catalog([base], '"pi"')).mockResolvedValueOnce(catalog([candidate], '"public"', 1));
    expect((await runtime.refresh(refresh)).errors.size).toBe(0);
    expect(request).toHaveBeenCalledTimes(2);
    const [url, options] = request.mock.calls[1]!;
    expect(String(url)).toBe('https://pi.dev/api/models/providers/openai-codex?types=chat%2Cimage%2Cclassifier');
    expect(options).toMatchObject({ credentials: 'omit', redirect: 'error' });
    expect(Object.fromEntries(new Headers(options?.headers))).toEqual({
      'user-agent': 'Fate-UI', accept: 'application/json', 'if-none-match': '"pi"',
    });
    expect((await runtime.getAvailable(provider)).find((model) => model.id === modelId)).toEqual(candidate);
    expect(await credentials.read(provider)).toEqual(before);
    expect(write).toHaveBeenCalledTimes(1);
    expect(await modelsStore.read(provider)).toMatchObject({ models: [base], etag: '"pi"', fateSupplement: { etag: '"public"', models: [candidate] } });
    request.mockResolvedValueOnce(new Response(null, { status: 304 })).mockResolvedValueOnce(new Response(null, { status: 304 }));
    await runtime.refresh(refresh);
    expect(new Headers(request.mock.calls[3]![1]?.headers).get('if-none-match')).toBe('"public"');
    expect(write).toHaveBeenCalledTimes(1);
    const { runtime: offline, request: noNetwork } = await create(modelsStore, { modelOverrides: { [modelId]: { name: 'Mine' } } });
    await offline.refresh({ providers: [provider], allowNetwork: false });
    expect(offline.getModel(provider, modelId)?.name).toBe('Mine');
    expect(noNetwork).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('only adds exact variants of a three-way unchanged model across a future 1.x version gate', async () => {
    const { runtime, request, base, candidate } = await create();
    const headers = { 'x-pi-model-catalog-minimum-version': '1.11.0' };
    request.mockResolvedValueOnce(catalog([base], '"pi"')).mockResolvedValueOnce(catalog([candidate], '"no-anchor"', 1, headers));
    await runtime.refresh(refresh);
    expect(runtime.getModel(provider, modelId)).toBeUndefined();
    const narrower = { ...candidate, id: 'gpt-different', contextWindow: candidate.contextWindow - 1 };
    const newFlag = { ...candidate, id: 'gpt-other', compat: { ...candidate.compat, nextCapability: true } };
    request.mockResolvedValueOnce(catalog([base], '"pi"'))
      .mockResolvedValueOnce(catalog([base, candidate, narrower, newFlag], '"supported"', 2, headers));
    await runtime.refresh(refresh);
    expect(runtime.getModel(provider, modelId)).toEqual(candidate);
    expect(runtime.getModel(provider, narrower.id)).toBeUndefined();
    expect(runtime.getModel(provider, newFlag.id)).toBeUndefined();
  });

  it('lets Pi win when it catches up, even if the secondary network request fails', async () => {
    const { runtime, request, base, candidate, modelsStore } = await create();
    request.mockResolvedValueOnce(catalog([base], '"pi"')).mockResolvedValueOnce(catalog([candidate], '"public"', 1));
    await runtime.refresh(refresh);
    request.mockResolvedValueOnce(catalog([{ ...candidate, name: 'From Pi' }], '"new"', 2)).mockRejectedValueOnce(new Error('offline'));
    expect((await runtime.refresh(refresh)).errors.size).toBe(0);
    expect(runtime.getModels(provider).filter((model) => model.id === modelId).map((model) => model.name)).toEqual(['From Pi']);
    expect(await modelsStore.read(provider)).not.toHaveProperty('fateSupplement');
  });

  it('accepts no new routes, model types, input capabilities, untrusted headers or malformed pricing', async () => {
    const { runtime, request, base, candidate, modelsStore } = await create();
    const rows = [
      { api: 'unknown-transport' }, { baseUrl: 'https://other.invalid' }, { provider: 'openai' }, { type: 'image' },
      { input: ['text', 'image', 'audio'] }, { headers: { authorization: 'injected' } }, { unexpected: true },
      { compat: { ...base.compat, newTool: true } }, { thinkingLevelMap: { high: 'max' } }, { contextWindow: 2 ** 25 },
      { name: 'invisible\u202etext' }, { cost: { ...candidate.cost, input: -99 } },
      { cost: { ...candidate.cost, tiers: [{ ...candidate.cost, inputTokensAbove: -1 }] } },
    ].map((override, index) => ({ ...candidate, id: modelId + index, ...override }));
    request.mockResolvedValueOnce(catalog([base], '"pi"'))
      .mockResolvedValueOnce(catalog([...rows, { ...candidate, id: 'vendor/path' }, { ...base, name: 'hijacked' }], '"public"', 1));
    await runtime.refresh(refresh);
    expect(runtime.getModels(provider).some((m) => m.id.startsWith(modelId))).toBe(false);
    expect(runtime.getModel(provider, base.id)?.name).toBe(base.name);
    expect(await modelsStore.read(provider)).not.toHaveProperty('fateSupplement');
  });

  it('ignores a new minimum version, older or oversized bodies and malformed cache data', async () => {
    const { runtime, request, base, candidate, modelsStore } = await create();
    const entry = { models: [base], lastModified: t, fateSupplement: {
      lastModified: t + 3000, models: [{ ...candidate, headers: { authorization: 'forged' } }],
    } };
    await modelsStore.write(provider, entry);
    await runtime.refresh({ allowNetwork: false, providers: [provider] });
    expect(runtime.getModel(provider, modelId)).toBeUndefined();
    for (const response of [
      catalog([candidate], '"future"', 1, { 'x-pi-model-catalog-minimum-version': '99.0.0' }),
      catalog([candidate], '"old"', -1), catalog([candidate], '"oversize"', 1, { 'content-length': '9000000' }),
    ]) {
      request.mockResolvedValueOnce(catalog([base], '"pi"')).mockResolvedValueOnce(response);
      expect((await runtime.refresh(refresh)).errors.size).toBe(0);
      expect(runtime.getModel(provider, modelId)).toBeUndefined();
    }
  });

  it('does not expose the supplement after a route override', async () => {
    const { runtime, request, base, modelsStore } = await create(new InMemoryModelsStore(), { baseUrl: 'https://custom.invalid' });
    request.mockResolvedValueOnce(catalog([base], '"pi"'));
    await runtime.refresh(refresh);
    expect(request).toHaveBeenCalledTimes(1);
    expect(await modelsStore.read(provider)).not.toHaveProperty('fateSupplement');
    expect(runtime.getModel(provider, base.id)?.baseUrl).toBe('https://custom.invalid');
  });

  it('does not publish a late response from a superseded generation', async () => {
    const { runtime, request, base, candidate, modelsStore } = await create();
    const started = Promise.withResolvers<void>(), finish = Promise.withResolvers<Response>();
    request.mockResolvedValueOnce(catalog([base], '"pi"')).mockImplementationOnce(() => { started.resolve(); return finish.promise; });
    const slow = runtime.refresh(refresh);
    await started.promise;
    await runtime.refresh({ providers: [provider], allowNetwork: false });
    finish.resolve(catalog([candidate], '"public"', 1));
    await slow;
    expect(runtime.getModel(provider, modelId)).toBeUndefined();
    expect(await modelsStore.read(provider)).toBeUndefined();
  });
});
