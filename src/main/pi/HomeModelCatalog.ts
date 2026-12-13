import { promises as fs } from 'node:fs';
import { InMemoryCredentialStore, InMemoryModelsStore, type Credential, type ModelsStoreEntry } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { decorateCatalogProvider } from './FateModelCatalog';
import { fateProviderStoragePaths } from './FateProviderStorage';

const commandValue = (value: unknown) => typeof value === 'string' && value.trimStart().startsWith('!');
const commandHeader = (headers: Record<string, string> | undefined) => Object.values(headers ?? {}).some(commandValue);

async function readProfileFile(file: string, limit: number, signal: AbortSignal): Promise<Buffer | null> {
  signal.throwIfAborted();
  const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > limit) throw new Error('Model catalog profile file is not a bounded regular file.');
  const handle = await fs.open(file, 'r');
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size > limit) throw new Error('Model catalog profile file changed.');
    const bytes = Buffer.alloc(opened.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    signal.throwIfAborted();
    if (bytesRead !== opened.size) throw new Error('Model catalog profile file changed.');
    return bytes.subarray(0, bytesRead);
  } finally { await handle.close(); }
}

function entries(value: Buffer | null): Array<[string, unknown]> {
  const parsed: unknown = value === null ? {} : JSON.parse(value.toString('utf8').replace(/^\uFEFF/u, ''));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  return Object.entries(parsed);
}

async function createSnapshot(dataRoot: string | undefined, signal: AbortSignal, mode: 'read' | 'refresh') {
  const { authPath, modelsPath, modelsStorePath } = fateProviderStoragePaths(dataRoot);
  const [auth, config, cache] = await Promise.all([
    readProfileFile(authPath, 2 * 1024 * 1024, signal), readProfileFile(modelsPath, 4 * 1024 * 1024, signal),
    readProfileFile(modelsStorePath, 16 * 1024 * 1024, signal),
  ]);
  const credentials = new InMemoryCredentialStore(), modelsStore = new InMemoryModelsStore();
  const excluded = new Set<string>();
  for (const [provider, value] of entries(auth)) {
    if (!value || typeof value !== 'object' || !('type' in value)) continue;
    if (value.type !== 'api_key' && value.type !== 'oauth') continue;
    if (value.type === 'api_key' && 'key' in value && commandValue(value.key)) { excluded.add(provider); continue; }
    await credentials.modify(provider, async () => value as Credential, { signal });
  }
  let cachedModelCount = 0;
  for (const [provider, value] of entries(cache)) {
    if (!value || typeof value !== 'object' || !('models' in value) || !Array.isArray(value.models)) continue;
    cachedModelCount += value.models.length;
    if (cachedModelCount > 16_000) throw new Error('Model catalog cache has too many models.');
    if (mode === 'read') await modelsStore.write(provider, value as ModelsStoreEntry, { signal });
  }
  let providerCount = 0, configuredModelCount = 0;
  const catalog = await ModelRuntime.create({
    decorateCatalogProvider,
    credentials, ...(mode === 'read' ? { modelsStore } : { modelsStorePath }), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false, signal,
    modelsJson: {
      content: config?.toString('utf8') ?? '{"providers":{}}',
      includeProvider(provider, entry) {
        signal.throwIfAborted();
        const overrides = Object.values(entry.modelOverrides ?? {});
        if (++providerCount > 64) throw new Error('Model catalog has too many configured providers.');
        configuredModelCount += (entry.models?.length ?? 0) + overrides.length;
        if (configuredModelCount > 2_000) throw new Error('Model catalog has too many configured models.');
        if (entry.oauth || commandValue(entry.apiKey) || commandHeader(entry.headers)
          || entry.models?.some((model) => commandHeader(model.headers))
          || overrides.some((model) => commandHeader(model.headers))) excluded.add(provider);
        return !excluded.has(provider);
      },
    },
  });
  return { catalog, credentials, excluded };
}

/** A read-only local catalog. No Pi credential command, token renewal, disk
 * write or network request is permitted on the Home picker path. */
export async function createHomeCatalogRuntime(dataRoot: string | undefined, signal: AbortSignal): Promise<ModelRuntime> {
  const { catalog, excluded } = await createSnapshot(dataRoot, signal, 'read');
  await catalog.refresh({ allowNetwork: false, signal });
  signal.throwIfAborted();
  const available = catalog.getAvailable.bind(catalog);
  catalog.getAvailable = async (provider, options) => {
    if (provider && excluded.has(provider)) return [];
    return (await available(provider, options)).filter((model) => !excluded.has(model.provider));
  };
  return catalog;
}

/** Check only configured Pi providers. This isolated runtime has a filtered
 * credential/config snapshot and can write only Pi's catalog cache. Never use
 * the normal credential store here: even read() can execute a command. */
export async function refreshStartupPiCatalog(dataRoot: string, signal: AbortSignal) {
  const deferred = new Set<string>();
  if (process.env.PI_OFFLINE !== undefined || signal.aborted) return { deferred, checked: false };
  const { catalog, credentials, excluded } = await createSnapshot(dataRoot, signal, 'refresh');
  const providers: string[] = [];
  await Promise.all(catalog.getProviders().map(async (provider) => {
    if (!provider.refreshModels) return;
    const id = provider.id;
    if (excluded.has(id)) { deferred.add(id); return; }
    if (!await catalog.checkAuth(id, { signal }).catch(() => undefined)) return;
    // Pi metadata feeds check configuration without resolving a secret. The
    // two personalized feeds are different. Leave OAuth rotation and custom
    // gateways to the actual profile after an authorized project is opened.
    if (provider.refreshModelsAuth !== 'configured') {
      const credential = await credentials.read(id, { signal });
      if (credential?.type === 'oauth' || !(id === 'radius'
        || id === 'openrouter' && provider.baseUrl === 'https://openrouter.ai/api/v1')) {
        deferred.add(id);
        return;
      }
    }
    providers.push(id);
  }));
  signal.throwIfAborted();
  if (providers.length) await catalog.refresh({ providers, allowNetwork: true, force: true, signal });
  return { deferred, checked: providers.length > 0 };
}
