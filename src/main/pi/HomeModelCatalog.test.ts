import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDesktopFatePaths } from '../../core/FatePaths';
import { InMemoryPersistenceRepository } from './persistence/PersistenceRepository';
import { MultiProjectPiRuntime } from './MultiProjectPiRuntime';
import { createPiSdkAdapter } from './PiRuntimeService';
import { InMemorySessionPermissionStore } from './SessionPermissionStore';
import { createHomeCatalogRuntime, refreshStartupPiCatalog } from './HomeModelCatalog';

describe('isolated startup catalog', () => {
  let root: string;
  const signal = () => AbortSignal.timeout(10_000);
  const request = vi.fn<typeof fetch>();
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(tmpdir(), 'fate-home-catalog-'));
    vi.stubEnv('PI_OFFLINE', undefined);
    vi.stubGlobal('fetch', request.mockReset().mockRejectedValue(new Error('unexpected network')));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await fs.rm(root, { force: true, recursive: true });
  });

  it('saves a managed key through Pi, restores it offline on Home, and removes only that login', async () => {
    const paths = createDesktopFatePaths({ home: root, dataRoot: root, piAgentDir: path.join(root, 'pi'), temporaryDirectory: root });
    const create = () => new MultiProjectPiRuntime({
      paths, adapter: createPiSdkAdapter(paths),
      sessionPermissions: new InMemorySessionPermissionStore(),
      createPersistenceStorage: () => new InMemoryPersistenceRepository(), browserIntegration: null,
      defaults: async () => ({ thinkingLevel: 'medium', defaultModel: null }),
    });
    const other = { type: 'api_key', key: 'unrelated-key' };
    const authPath = path.join(root, 'auth.json');
    await fs.writeFile(authPath, JSON.stringify({ other }), { mode: 0o600 });
    const auth = async () => JSON.parse(await fs.readFile(authPath, 'utf8'));
    const key = 'managed-fixture-key';
    const baseUrl = 'https://orchard.invalid/v1';
    const providerId = 'orchard';
    request.mockImplementation(async (input, init) => {
      if (String(input) === 'https://models.dev/api.json') {
        return Response.json({ orchard: { id: providerId, name: 'Orchard', api: baseUrl, npm: '@ai-sdk/openai-compatible',
          models: { spring: { id: 'spring', name: 'Orchard Spring' } } } });
      }
      if (String(input) === baseUrl + '/models' && new Headers(init?.headers).get('authorization') === 'Bearer ' + key) {
        return Response.json({ data: [{ id: 'spring' }, { id: 'autumn' }] });
      }
      throw new Error('Unexpected public request');
    });
    let host = create();
    try {
      const expected = { baseUrl, api: 'openai-completions', envVar: null };
      const service = host.asRouter();
      await expect(service.addModelsDevProvider({ providerId, apiKey: key, expected: { ...expected, baseUrl: 'https://changed.invalid' } }))
        .rejects.toThrow('details changed');
      expect(request).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(request.mock.calls[0])).not.toContain(key);
      await expect(service.addModelsDevProvider({ providerId, apiKey: '!unexpected', expected })).rejects.toThrow('literal');
      const added = await service.addModelsDevProvider({ providerId, apiKey: key, expected });
      expect(added.modelCount).toBe(2);
      expect(JSON.stringify(added)).not.toContain(key);
      expect(await auth()).toEqual({ other, orchard: { type: 'api_key', key } });
      for (const file of ['models.json', 'modelsdev.json']) {
        expect(await fs.readFile(path.join(root, file), 'utf8')).not.toContain(key);
      }
      if (process.platform !== 'win32') expect((await fs.stat(authPath)).mode & 0o077).toBe(0);
      await expect(service.addModelsDevProvider({ providerId, apiKey: 'replacement' })).rejects.toThrow('already exists');
      expect((await auth()).orchard.key).toBe(key);
      await host.dispose();
      vi.stubEnv('PI_OFFLINE', '1');
      request.mockClear();
      host = create();
      const reopened = host.asRouter();
      const models = await reopened.readHomeChatModels('medium');
      expect(models.filter((m) => m.provider === providerId).map((m) => m.id).sort()).toEqual(['autumn', 'spring']);
      await reopened.removeModelsDevProvider(providerId);
      expect((await reopened.readHomeChatModels('medium')).some((m) => m.provider === providerId)).toBe(false);
      expect(await auth()).toEqual({ other });
      expect(request).not.toHaveBeenCalled();
    } finally { await host.dispose(); }
  });

  it('does not execute commands, rotate OAuth, or personalize a custom gateway at startup', async () => {
    const marker = path.join(root, 'command-was-run');
    const command = '!echo unexpected > "' + marker + '"';
    const auth = JSON.stringify({
      anthropic: { type: 'api_key', key: command },
      radius: { type: 'oauth', access: 'expired', refresh: 'keep-this', expires: 0 },
      openrouter: { type: 'api_key', key: 'secret' },
    });
    await fs.writeFile(path.join(root, 'auth.json'), auth);
    await fs.writeFile(path.join(root, 'models.json'), JSON.stringify({ providers: {
      openrouter: { baseUrl: 'https://other.invalid' }, openai: { apiKey: command },
      'openai-codex': { headers: { 'X-Auth': command } },
    } }));
    const { deferred } = await refreshStartupPiCatalog(root, signal());
    for (const id of ['anthropic', 'openai', 'openai-codex', 'openrouter', 'radius']) expect(deferred).toContain(id);
    const home = await createHomeCatalogRuntime(root, signal());
    expect(await home.getAvailable('anthropic')).toHaveLength(0);
    expect(await home.getAvailable('openai')).toHaveLength(0);
    expect(await fs.readFile(path.join(root, 'auth.json'), 'utf8')).toBe(auth);
    await expect(fs.stat(marker)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(request).not.toHaveBeenCalled();
  });

  it.each(['', '0', '1'])('respects the presence of PI_OFFLINE (%j), with no writes', async (value) => {
    vi.stubEnv('PI_OFFLINE', value);
    await fs.writeFile(path.join(root, 'auth.json'), JSON.stringify({ openai: { type: 'api_key', key: 'fixture' } }));
    expect((await refreshStartupPiCatalog(root, signal())).checked).toBe(false);
    const local = await createHomeCatalogRuntime(root, signal());
    expect((await local.getAvailable('openai')).length).toBeGreaterThan(0);
    expect(request).not.toHaveBeenCalled();
    expect(await fs.readdir(root)).toEqual(['auth.json']);
  });

  it('refuses a non-file profile cache and never contacts the network for an aborted startup', async () => {
    const controller = new AbortController();
    controller.abort();
    expect((await refreshStartupPiCatalog(root, controller.signal)).checked).toBe(false);
    await fs.mkdir(path.join(root, 'models-store.json'));
    await expect(refreshStartupPiCatalog(root, signal())).rejects.toThrow('bounded regular file');
    expect(request).not.toHaveBeenCalled();
  });
});
