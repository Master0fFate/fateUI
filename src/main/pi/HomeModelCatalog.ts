import { promises as fs } from 'node:fs';
import { InMemoryCredentialStore, InMemoryModelsStore, type Credential, type ModelsStoreEntry } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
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

export async function createHomeCatalogRuntime(dataRoot: string | undefined, signal: AbortSignal): Promise<ModelRuntime> {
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
    await modelsStore.write(provider, value as ModelsStoreEntry, { signal });
  }
  let providerCount = 0, configuredModelCount = 0;
  const catalog = await ModelRuntime.create({
    credentials, modelsStore, modelsPath: null, allowModelNetwork: false, refreshOnCreate: false, signal,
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
  await catalog.refresh({ allowNetwork: false, signal });
  signal.throwIfAborted();
  const available = catalog.getAvailable.bind(catalog);
  catalog.getAvailable = async (provider, options) => {
    if (provider && excluded.has(provider)) return [];
    return (await available(provider, options)).filter((model) => !excluded.has(model.provider));
  };
  return catalog;
}
