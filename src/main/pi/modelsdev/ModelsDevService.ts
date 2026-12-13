import { readCatalogFile, readCatalogBytes, readCatalogChunks, entityTag, type CatalogResponse } from '../CatalogIO';
import { buildCatalogIndex, loadCatalogIndex, saveCatalogIndex, type CatalogIndex } from './CatalogIndex';
import path from 'node:path';
import { VERSION as PI_VERSION } from '@earendil-works/pi-coding-agent';
import type { ModelsDevAddInput, ModelsDevProviderDetail, ModelsDevProviderSummary } from '../../../shared/contracts/ipc';
import { ModelsDevStore, type ModelsDevRegistryEntry } from './ModelsDevStore';
import {
  buildProviderConfig,
  effortValuesOf,
  mapApiKind,
  mergeLiveOpenAiModels,
  parseLiveOpenAiModels,
  type GeneratedPiProviderConfig,
  type ParsedModelsDevProvider,
} from './ModelsDevCatalog';

/**
 * Network-facing service over the models.dev catalog (https://models.dev).
 *
 * - Startup revalidates the public catalog. The picker shares a recent
 *   response. The on-disk validator always has a bounded, checked body.
 * - Adding a provider writes its model list into models.json; that file is
 *   the local cache. OpenAI-compatible providers then overlay GET /v1/models
 *   so the live provider list wins over a stale models.dev snapshot.
 * - `refreshManagedProviders` runs once per Fate GUI start (main bootstrap,
 *   not per agent runtime). Offline or failed refreshes keep the cached list.
 * - PI_OFFLINE disables every network call.
 */

export const MODELS_DEV_API_URL = 'https://models.dev/api.json';
const PICKER_WINDOW_MS = 60_000;
const FETCH_TIMEOUT_MS = 12_000;
const LIVE_MODELS_TIMEOUT_MS = 8_000;
const LIVE_OVERLAY_CONCURRENCY = 4;
const MAX_PAYLOAD_BYTES = 24 * 1024 * 1024;
const LIVE_MODELS_MAX_BYTES = 2 * 1024 * 1024;
/** Crof (and similar WAFs) reject /v1/models with HTTP 403 when User-Agent is missing. */
const LIVE_MODELS_USER_AGENT = `pi/${PI_VERSION} (Fate UI)`;

export type ModelsDevFetch = (url: string, init: { signal: AbortSignal; headers: Record<string, string>; redirect: 'error' }) => Promise<CatalogResponse>;

export interface ModelsDevServiceOptions {
  readonly store?: ModelsDevStore;
  readonly fetchImpl?: ModelsDevFetch;
  readonly now?: () => number;
  readonly log?: (message: string) => void;
}

export class ModelsDevError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelsDevError';
  }
}

function isOffline(): boolean {
  return process.env.PI_OFFLINE !== undefined;
}

export class ModelsDevService {
  private readonly store: ModelsDevStore;
  private readonly fetchImpl: ModelsDevFetch;
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private cached: CatalogIndex | undefined;
  private validatedAt = Number.NEGATIVE_INFINITY;
  private inflight: Promise<Map<string, ParsedModelsDevProvider>> | null = null;

  constructor(options: ModelsDevServiceOptions = {}) {
    this.store = options.store ?? new ModelsDevStore();
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => undefined);
  }

  /** Fetch and parse api.json. Concurrent calls share one request. */
  fetchCatalog(signal?: AbortSignal, force = false): Promise<Map<string, ParsedModelsDevProvider>> {
    if (isOffline()) return Promise.reject(new ModelsDevError('models.dev is disabled because PI_OFFLINE is set.'));
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (!force && this.cached && this.now() - this.validatedAt < PICKER_WINDOW_MS) {
      return Promise.resolve(this.cached.providers);
    }
    if (!this.inflight) {
      this.inflight = this.fetchCatalogOnce(signal)
        .catch((error: unknown) => {
          this.inflight = null;
          throw error;
        })
        .then((catalog) => {
          this.inflight = null;
          return catalog;
        });
    }
    return this.inflight;
  }

  private async fetchCatalogOnce(signal?: AbortSignal): Promise<Map<string, ParsedModelsDevProvider>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('models.dev request timed out')), FETCH_TIMEOUT_MS);
    const abortWithParent = () => controller.abort(signal?.reason);
    if (signal?.aborted) abortWithParent();
    else signal?.addEventListener('abort', abortWithParent, { once: true });
    try {
      const pending = controller.signal;
      const dir = this.store.storePaths.dataRoot;
      const previous = this.cached ?? await loadCatalogIndex(dir, pending);
      pending.throwIfAborted();
      const response = await this.fetchImpl(MODELS_DEV_API_URL, {
        signal: pending, redirect: 'error',
        headers: { accept: 'application/json', ...(previous?.etag ? { 'if-none-match': previous.etag } : {}) },
      });
      pending.throwIfAborted();
      if (response.status === 304 && previous?.etag) {
        this.cached = previous;
      } else {
        if (!response.ok) throw new ModelsDevError(`models.dev responded with HTTP ${response.status}.`);
        const etag = entityTag(response.headers?.get('etag'));
        const body = await readCatalogChunks(response, MAX_PAYLOAD_BYTES, pending);
        let fresh: CatalogIndex;
        try { fresh = await buildCatalogIndex(body, etag, pending); }
        catch {
          pending.throwIfAborted();
          throw new ModelsDevError('models.dev returned data that Fate UI could not parse.');
        }
        if ((!previous || previous.etag !== etag || !previous.bytes.equals(fresh.bytes))
          && !/no-store/iu.test(response.headers?.get('cache-control') ?? '')) {
          try { await saveCatalogIndex(dir, fresh, pending); }
          catch { pending.throwIfAborted(); this.log('The public catalog cache could not be saved.'); }
        }
        pending.throwIfAborted();
        this.cached = fresh;
      }
      this.validatedAt = this.now();
      return this.cached.providers;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abortWithParent);
    }
  }

  private requireProvider(catalog: Map<string, ParsedModelsDevProvider>, providerId: string): ParsedModelsDevProvider {
    const provider = catalog.get(providerId);
    if (!provider) throw new ModelsDevError(`"${providerId}" is not in the models.dev catalog anymore.`);
    return provider;
  }

  /**
   * Live picker list. `existingProviderIds` (native pi providers plus anything
   * already in models.json) and managed registry ids decide the row status.
   */
  async listProviders(existingProviderIds: ReadonlySet<string>): Promise<{ providers: Array<{ summary: ModelsDevProviderSummary; provider: ParsedModelsDevProvider }>; fetchedAt: number }> {
    const catalog = await this.fetchCatalog();
    const registry = await this.store.readRegistry();
    const rows: Array<{ summary: import('../../../shared/contracts/ipc').ModelsDevProviderSummary; provider: ParsedModelsDevProvider }> = [];
    for (const provider of catalog.values()) {
      const status = provider.id in registry.providers ? 'managed' : existingProviderIds.has(provider.id) ? 'configured' : 'available';
      rows.push({
        provider,
        summary: {
          id: provider.id,
          name: provider.name,
          modelCount: provider.modelCount ?? provider.models.length,
          envVar: provider.envVar,
          baseUrl: provider.baseUrl,
          api: mapApiKind(provider.npm ?? undefined),
          docUrl: provider.docUrl,
          status,
        },
      });
    }
    rows.sort((left, right) => left.summary.name.localeCompare(right.summary.name));
    return { providers: rows, fetchedAt: this.now() };
  }

  /** Full provider detail for the confirm step. */
  async getProviderDetail(providerId: string): Promise<ModelsDevProviderDetail & { provider: ParsedModelsDevProvider }> {
    const catalog = await this.fetchCatalog();
    const provider = this.requireProvider(catalog, providerId);
    const api = mapApiKind(provider.npm ?? undefined);
    const models = provider.models
      .filter((model): model is typeof model & { id: string } => typeof model.id === 'string' && model.id.trim() !== '')
      .sort((left, right) => left.id.toLowerCase().localeCompare(right.id.toLowerCase()))
      .slice(0, 500)
      .map((model) => {
        const reasoning = model.reasoning === true;
        const modalities = typeof model.modalities === 'object' && model.modalities !== null && Array.isArray((model.modalities as { input?: unknown }).input)
          ? (model.modalities as { input: unknown[] }).input
          : [];
        const limit = typeof model.limit === 'object' && model.limit !== null ? model.limit as Record<string, unknown> : {};
        const cost = typeof model.cost === 'object' && model.cost !== null ? model.cost as Record<string, unknown> : {};
        return {
          id: model.id,
          name: typeof model.name === 'string' && model.name.trim() ? model.name : model.id,
          reasoning,
          toolCall: model.tool_call === true,
          structuredOutput: model.structured_output === true,
          imageInput: model.attachment === true || modalities.includes('image'),
          contextWindow: typeof limit.context === 'number' && limit.context >= 1 ? Math.floor(limit.context) : 128_000,
          maxTokens: typeof limit.output === 'number' && limit.output >= 1 ? Math.floor(limit.output) : 16_384,
          effortValues: reasoning ? effortValuesOf(model) : [],
          costInput: typeof cost.input === 'number' && cost.input >= 0 ? cost.input : 0,
          costOutput: typeof cost.output === 'number' && cost.output >= 0 ? cost.output : 0,
        };
      });
    return { id: provider.id, name: provider.name, baseUrl: provider.baseUrl, envVar: provider.envVar, api, docUrl: provider.docUrl, models, provider };
  }

  private async storedKeys(signal: AbortSignal) {
    const keys = new Map<string, string>();
    try {
      const body = await readCatalogFile(path.join(this.store.storePaths.dataRoot, 'auth.json'), 2 * 1024 * 1024, signal);
      if (!body) return keys;
      const parsed = JSON.parse(body.toString('utf8').replace(/^\uFEFF/u, ''));
      for (const [provider, entry] of Object.entries(parsed)) {
        if (!entry || typeof entry !== 'object' || !('type' in entry) || entry.type !== 'api_key'
          || !('key' in entry) || typeof entry.key !== 'string') continue;
        keys.set(provider, entry.key.trim());
      }
    } catch { signal.throwIfAborted(); }
    return keys;
  }

  private async liveModels(config: Pick<GeneratedPiProviderConfig, 'api' | 'id' | 'baseUrl' | 'apiKey'>,
    keys: ReadonlyMap<string, string>, signal: AbortSignal, provided?: string) {
    if (config.api !== 'openai-completions' || isOffline()) return undefined;
    const env = config.apiKey?.match(/^\$([A-Z][A-Z0-9_]{0,199})$/u)?.[1];
    const apiKey = provided?.trim() || keys.get(config.id) || (env ? process.env[env]?.trim() : '');
    if (!apiKey) return undefined;
    // Do not execute or forward a configured command, expand arbitrary
    // references, follow redirects or send credentials to a catalog change.
    if (/^[!$]|[\r\n]/u.test(apiKey)) return [];
    try {
      const url = new URL(config.baseUrl);
      if (url.username || url.password || url.search || url.hash
        || url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) return [];
      url.pathname = url.pathname.replace(/\/+$/u, '') + '/models';
      const pending = AbortSignal.any([signal, AbortSignal.timeout(LIVE_MODELS_TIMEOUT_MS)]);
      pending.throwIfAborted();
      const response = await this.fetchImpl(url.href, {
        signal: pending, redirect: 'error',
        headers: {
          accept: 'application/json',
          authorization: 'Bearer ' + apiKey,
          'user-agent': LIVE_MODELS_USER_AGENT,
        },
      });
      if (!response.ok) return [];
      const body = await readCatalogBytes(response, LIVE_MODELS_MAX_BYTES, pending);
      return parseLiveOpenAiModels(JSON.parse(body.toString('utf8')));
    } catch { return []; }
  }

  private writes: Promise<void> = Promise.resolve();

  private commit<T>(update: () => Promise<T>): Promise<T> {
    const operation = this.writes.then(update);
    this.writes = operation.then(() => undefined, () => undefined);
    return operation;
  }

  /** Add a provider: fetch live data, write models.json + registry. */
  async addProvider(providerId: string, options: Omit<ModelsDevAddInput, 'providerId'> = {},
    activate?: (config: GeneratedPiProviderConfig) => Promise<void>): Promise<{ config: GeneratedPiProviderConfig; entry: ModelsDevRegistryEntry }> {
    const catalog = await this.fetchCatalog();
    const provider = this.requireProvider(catalog, providerId);
    const draft = buildProviderConfig(provider);
    const signal = new AbortController().signal;
    if (options.expected && (options.expected.baseUrl !== draft.baseUrl
      || options.expected.api !== draft.api || options.expected.envVar !== provider.envVar)) {
      throw new ModelsDevError('Provider details changed. Reopen this provider before adding it.');
    }
    const key = options.apiKey?.trim();
    if (key && (/^[!$]|\p{Cc}/u.test(key) || key.length > 2000)) throw new ModelsDevError('Enter a literal API key.');
    // Never send previously saved credentials to a newly discovered endpoint.
    const live = await this.liveModels(draft, new Map(), signal, key);
    const config = live?.length ? mergeLiveOpenAiModels(draft, live) : draft;
    if (config.models.length === 0) throw new ModelsDevError(`"${providerId}" exposes no usable models on models.dev.`);
    const timestamp = this.now();
    const entry: ModelsDevRegistryEntry = {
      id: provider.id,
      name: provider.name,
      baseUrl: provider.baseUrl,
      envVar: provider.envVar,
      api: config.api,
      npm: provider.npm,
      docUrl: provider.docUrl,
      addedAt: timestamp,
      ...(key && { ownsApiKey: true }),
      checkedAt: timestamp,
      modelCount: config.models.length,
    };
    await this.commit(async () => {
      const file = await this.store.readModelsJson();
      if (Object.hasOwn(file.providers, providerId)) throw new ModelsDevError('Provider already configured.');
      await this.store.upsertProviderConfig(config);
      try {
        await this.store.upsertRegistryEntry(entry);
        await activate?.(config);
      } catch (error) {
        await this.store.removeRegistryEntry(providerId);
        await this.store.removeProviderConfig(providerId);
        throw error;
      }
    });
    this.log(`Added models.dev provider "${provider.id}" with ${config.models.length} models.`);
    return { config, entry };
  }

  /** Remove a managed provider from models.json + registry. */
  async removeProvider(providerId: string, deactivate?: (entry: ModelsDevRegistryEntry) => Promise<void>): Promise<void> {
    await this.commit(async () => {
      const entry = (await this.store.readRegistry(true)).providers[providerId];
      if (entry) await deactivate?.(entry);
      const removed = await this.store.removeRegistryEntry(providerId);
      if (!removed) throw new ModelsDevError(`"${providerId}" is not a models.dev-managed provider.`);
      await this.store.removeProviderConfig(providerId);
    });
    this.log(`Removed models.dev provider "${providerId}".`);
  }

  /** All managed providers from the registry, sorted by name. No network. */
  async managedProviders(): Promise<ModelsDevRegistryEntry[]> {
    const registry = await this.store.readRegistry();
    return Object.values(registry.providers).sort((left, right) => left.name.localeCompare(right.name));
  }

  /** One startup check per host. A managed /models check can complete even
   * if the public feed is unavailable, and an unavailable account endpoint
   * never replaces a previously usable live list with the public subset. */
  async refreshManagedProviders(options: { startup?: boolean; signal?: AbortSignal; providerId?: string } = {}):
    Promise<Array<{ id: string; config: GeneratedPiProviderConfig }>> {
    if (isOffline() || options.signal?.aborted) return [];
    const signal = options.signal ?? new AbortController().signal;
    const registry = await this.store.readRegistry();
    const entries = Object.values(registry.providers).filter((entry) => !options.providerId || entry.id === options.providerId);
    if (!entries.length && !options.startup) return [];
    const catalog = this.fetchCatalog(signal, true).catch(() => {
      if (!signal.aborted) this.log('Public catalog refresh failed. Retaining local provider metadata.');
      return undefined;
    });
    if (!entries.length) { await catalog; return []; }
    const [existing, keys] = await Promise.all([this.store.readModelsJson(), this.storedKeys(signal)]);
    const candidates: Parameters<ModelsDevStore['applyCatalogChanges']>[0][number][] = [];
    let cursor = 0;
    const refreshNext = async () => {
      while (cursor < entries.length && !signal.aborted) {
        const entry = entries[cursor++]!;
        try {
          const previous = existing.providers[entry.id] as Partial<GeneratedPiProviderConfig> | undefined;
          const apiKey = entry.envVar ? '$' + entry.envVar : undefined;
          if (!previous || previous.api !== entry.api || previous.baseUrl !== entry.baseUrl
            || previous.apiKey !== apiKey || !Array.isArray(previous.models)) continue;
          const local: GeneratedPiProviderConfig = {
            id: entry.id, name: entry.name, api: previous.api, baseUrl: entry.baseUrl,
            ...(apiKey ? { apiKey } : {}), models: previous.models,
          };
          const live = await this.liveModels(local, keys, signal);
          if (live && !live.length) continue;
          const upstream = (await catalog)?.get(entry.id);
          if (!upstream && !live) continue;
          const draft = upstream ? buildProviderConfig(upstream, {
            name: entry.name, baseUrl: entry.baseUrl, envVar: entry.envVar, api: local.api,
          }) : local;
          const config = live ? mergeLiveOpenAiModels(draft, live) : draft;
          if (config.models.length && !signal.aborted) candidates.push({ entry, previous, config });
        } catch { this.log('One managed provider could not be refreshed. Keeping its cached models.'); }
      }
    };
    await Promise.all([catalog, ...Array.from({ length: Math.min(entries.length, LIVE_OVERLAY_CONCURRENCY) }, refreshNext)]);
    if (!candidates.length || signal.aborted) return [];
    return this.commit(() => this.store.applyCatalogChanges(candidates, this.now(), signal));
  }
}
