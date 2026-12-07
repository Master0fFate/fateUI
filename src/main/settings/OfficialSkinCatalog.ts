import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  officialSkinDefinition, officialSkinIndexSchema, officialSkinManifestSchema, officialSkinSlugSchema,
  type OfficialSkinManifest, type OfficialSkinSlug, type SkinDefinition,
} from '../../shared/skins';
import { boundedFile, directory } from './skinFiles';

const catalogBase = 'https://raw.githubusercontent.com/Master0fFate/fateUI/main/skins/';
const indexLimit = 1024;
const presetLimit = 16 * 1024;
const timeoutMs = 2500;
const utf8 = new TextDecoder('utf-8', { fatal: true });
export type SkinCatalogFetch = (url: string, init: RequestInit) => Promise<Response>;

function parsePreset(bytes: Uint8Array, slug: OfficialSkinSlug): OfficialSkinManifest {
  const preset = officialSkinManifestSchema.parse(JSON.parse(utf8.decode(bytes)));
  if (preset.id !== slug) throw new Error('Unexpected skin preset.');
  return preset;
}

async function readJson(fetcher: SkinCatalogFetch, name: 'index' | OfficialSkinSlug, limit: number, signal: AbortSignal): Promise<Buffer> {
  const url = `${catalogBase}${name}.json`;
  const response = await fetcher(url, { signal, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing skin catalog body.');
  try {
    if (!response.ok || response.redirected || (response.url && response.url !== url) || Number(response.headers.get('content-length')) > limit) throw new Error('Rejected skin catalog response.');
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, total);
      if ((total += value.byteLength) > limit) throw new Error('Skin catalog response is too large.');
      if (value.byteLength > 0) chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

async function discover(fetcher: SkinCatalogFetch, signal: AbortSignal, presets: OfficialSkinManifest[]): Promise<void> {
  const bytes = await readJson(fetcher, 'index', indexLimit, signal);
  const index = officialSkinIndexSchema.parse(JSON.parse(utf8.decode(bytes)));
  signal.throwIfAborted();
  await Promise.allSettled(index.skins.map(async (slug) => {
    const preset = parsePreset(await readJson(fetcher, slug, presetLimit, signal), slug);
    if (!signal.aborted) presets.push(preset);
  }));
}

export class OfficialSkinCatalog {
  private discovery?: Promise<void>;
  private discovered: OfficialSkinManifest[] = [];
  private readonly cachePath: string;

  constructor(dataRoot: string, private readonly fetcher?: SkinCatalogFetch) {
    this.cachePath = path.resolve(dataRoot, 'official-skins');
  }

  discover(): Promise<void> {
    if (!this.fetcher || process.env.PI_OFFLINE !== undefined) return Promise.resolve();
    if (!this.discovery) {
      const controller = new AbortController();
      const presets: OfficialSkinManifest[] = [];
      let timer: ReturnType<typeof setTimeout>;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(() => { controller.abort(); resolve(); }, timeoutMs);
      });
      this.discovery = Promise.race([discover(this.fetcher, controller.signal, presets), timeout])
        .catch(() => undefined)
        .then(() => { this.discovered = presets; })
        .finally(() => clearTimeout(timer));
    }
    return this.discovery;
  }

  private async cached(slug: OfficialSkinSlug): Promise<OfficialSkinManifest | null> {
    try {
      const cache = await directory(this.cachePath);
      return parsePreset(await boundedFile(path.join(cache, `${slug}.json`), presetLimit), slug);
    } catch { return null; }
  }

  async list(includeDiscovered: boolean): Promise<SkinDefinition[]> {
    const cached = await Promise.all(officialSkinSlugSchema.options.map((slug) => this.cached(slug)));
    const available = new Map(includeDiscovered ? this.discovered.map((preset) => [preset.id, preset]) : []);
    for (const preset of cached) if (preset) available.set(preset.id, preset);
    return [...available.values()].map(officialSkinDefinition);
  }

  async remember(skinId: string): Promise<void> {
    const preset = this.discovered.find((entry) => entry.base === skinId);
    if (!preset || await this.cached(preset.id)) return;
    let temporary: string | undefined;
    try {
      await fs.mkdir(this.cachePath, { recursive: true, mode: 0o700 });
      const cache = await directory(this.cachePath);
      temporary = path.join(cache, `.${randomUUID()}.tmp`);
      const payload = JSON.stringify(preset);
      if (Buffer.byteLength(payload) > presetLimit) throw new Error('Skin cache size exceeded.');
      await fs.writeFile(temporary, payload, { flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, path.join(cache, `${preset.id}.json`));
    } catch {
      if (temporary) await fs.rm(temporary, { force: true }).catch(() => undefined);
      throw new Error('The selected official skin could not be saved for offline use.');
    }
  }
}
