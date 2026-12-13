import { isDeepStrictEqual } from 'node:util';
import type { AnyModel, Api, Model, ModelsStoreEntry, Provider, RefreshModelsContext } from '@earendil-works/pi-ai';
import { z } from 'zod';
import { entityTag, readCatalogBytes } from './CatalogIO';

type Chat = Model<Api>;
type Supplement = { models: Chat[]; etag?: string; lastModified: number };
type CatalogEntry = ModelsStoreEntry & { fateSupplement?: Supplement };

const routes = new Map([
  ['openai', { api: 'openai-responses', baseUrl: 'https://api.openai.com/v1' }],
  ['openai-codex', { api: 'openai-codex-responses', baseUrl: 'https://chatgpt.com/backend-api' }],
]);

// Reviewed Pi gates only: 1.7.1 changed OpenRouter image support. Later
// 1.x gates require an unchanged model shared by all three catalogs below.
const reviewedCatalogs = new Set(['1.2.1', '1.5.3', '1.7.1']);
const limit = z.number().int().positive().max(16_777_216);
const price = z.number().finite().nonnegative().max(1_000_000);
const rates = z.object({ input: price, output: price, cacheRead: price, cacheWrite: price }).strict();
const metadata = z.object({
  id: z.string().regex(/^gpt-[a-z0-9][a-z0-9._-]{0,127}$/u),
  name: z.string().trim().min(1).max(180).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u),
  contextWindow: limit,
  maxTokens: limit,
  cost: rates.extend({ tiers: z.array(rates.extend({ inputTokensAbove: limit })).max(16).optional() }),
});

function capabilities({ id: _id, name: _name, contextWindow: _context, maxTokens: _max, cost: _cost, type = 'chat', ...rest }: Chat) {
  return { ...rest, type };
}

function matches(candidate: ReturnType<typeof capabilities>, trusted: ReturnType<typeof capabilities>): boolean {
  if (isDeepStrictEqual(candidate, trusted)) return true;
  // Older Codex transports can use a fixed effort for a whole conversation.
  // Never enable mid-conversation changes unless the SDK already supports them.
  if (trusted.provider !== 'openai-codex' || !candidate.compat || !('supportsMidConvoEffort' in candidate.compat)
    || candidate.compat.supportsMidConvoEffort !== true) return false;
  const { supportsMidConvoEffort: _ignore, ...compat } = candidate.compat;
  return isDeepStrictEqual({ ...candidate, compat }, trusted);
}

/** An unversioned row can only name and price a chat model whose entire
 * transport, capabilities and limits are already implemented by this SDK.
 * Reconstruct it from a bundled sibling. Never copy a public URL, credential,
 * header, tool, compatibility flag or thinking map into the runtime. */
function additions(rows: readonly unknown[], templates: readonly Chat[], native: readonly AnyModel[],
  anchors?: ReadonlySet<Chat>): Chat[] {
  const known = new Set([...templates, ...native].map((model) => model.id));
  const result: Chat[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || !('id' in row) || typeof row.id !== 'string' || known.has(row.id)) continue;
    const parsed = metadata.safeParse(row);
    if (!parsed.success || parsed.data.maxTokens > parsed.data.contextWindow) continue;
    const shape = capabilities(row as Chat);
    const sibling = templates.find((model) => anchors
      ? anchors.has(model) && model.contextWindow === parsed.data.contextWindow && model.maxTokens === parsed.data.maxTokens
        && isDeepStrictEqual(shape, capabilities(model))
      : model.contextWindow >= parsed.data.contextWindow && model.maxTokens >= parsed.data.maxTokens && matches(shape, capabilities(model)));
    if (!sibling) continue;
    result.push({ ...sibling, ...parsed.data });
    known.add(row.id);
    if (result.length >= 128) break;
  }
  return result;
}

function restore(entry: CatalogEntry | undefined, templates: readonly Chat[]): Supplement | undefined {
  const saved = entry?.fateSupplement;
  if (!entry || !saved || !Array.isArray(saved.models) || !saved.models.length || saved.models.length > 128
    || !Number.isSafeInteger(saved.lastModified) || saved.lastModified <= (entry.lastModified ?? 0)) return;
  const models = additions(saved.models, templates, entry.models);
  if (!models.length) return;
  const etag = models.length === saved.models.length ? entityTag(saved.etag) : undefined;
  return { models, lastModified: saved.lastModified, ...(etag && { etag }) };
}

async function checkPublicCatalog(id: string, templates: readonly Chat[], entry: ModelsStoreEntry,
  previous: Supplement | undefined, outerSignal: AbortSignal): Promise<Supplement | undefined> {
  const signal = AbortSignal.any([outerSignal, AbortSignal.timeout(4_000)]);
  const validator = previous?.etag ?? (entry.models.length ? entityTag(entry.etag) : undefined);
  const url = new URL('/api/models/providers/' + id, 'https://pi.dev');
  url.searchParams.set('types', 'chat,image,classifier');
  const response = await fetch(url, {
    headers: { accept: 'application/json', 'user-agent': 'Fate-UI', ...(validator && { 'if-none-match': validator }) },
    credentials: 'omit', redirect: 'error', signal,
  });
  if (response.status === 304 && validator) return validator === previous?.etag ? previous : undefined;
  const lastModified = Date.parse(response.headers.get('last-modified') ?? '');
  const minimum = response.headers.get('x-pi-model-catalog-minimum-version') ?? '';
  if (response.status !== 200 || !Number.isFinite(lastModified)
    || !/^application\/json(?:\s*;|$)/iu.test(response.headers.get('content-type') ?? '')
    || !/^1\.(?:0|[1-9]\d{0,2})\.(?:0|[1-9]\d{0,2})$/u.test(minimum)
    || !/^sha256-[a-f0-9]{64}$/u.test(response.headers.get('x-pi-model-catalog-revision') ?? '')) {
    await response.body?.cancel();
    return previous;
  }
  if (lastModified <= (entry.lastModified ?? 0) || lastModified < (previous?.lastModified ?? 0)) {
    await response.body?.cancel();
    return previous;
  }
  const rows: unknown = JSON.parse((await readCatalogBytes(response, 1024 * 1024, signal)).toString('utf8'));
  if (!Array.isArray(rows) || !rows.length || rows.length > 2_000) return previous;
  // A new 1.x gate may be unrelated to these chat transports. Require the
  // *entire* same reference model in the SDK, versioned and public lists,
  // then allow only a name/ID/price variant with identical capabilities and
  // limits. No downgrade or inference for unreviewed compatibility changes.
  let anchors: Set<Chat> | undefined;
  if (!reviewedCatalogs.has(minimum)) {
    anchors = new Set(templates.filter((model) => entry.models.some((row) => isDeepStrictEqual(row, model))
      && rows.some((row) => isDeepStrictEqual(row, model))));
    if (!anchors.size) return previous;
  }
  const models = additions(rows, templates, entry.models, anchors);
  const etag = entityTag(response.headers.get('etag'));
  return models.length ? { models, lastModified, ...(etag && { etag }) } : undefined;
}

// The SDK calls publish for both its cache-only phase and the authenticated
// network phase. Use that same generation/abort guard for the supplemental IDs.
// The Pi entry and its own validator are untouched, so ordinary SDK readers
// never mistake a different catalog body for the one they requested.
export function decorateCatalogProvider(provider: Provider): Provider {
  const refresh = provider.refreshModels;
  if (!refresh) return provider;
  const route = routes.get(provider.id);
  const bundled = route ? provider.getModels() : [];
  const templates = bundled.filter((model) => model.provider === provider.id && model.api === route?.api
    && model.baseUrl === route.baseUrl && !model.headers);
  let extra: readonly Chat[] = [];
  function append<T extends AnyModel>(models: readonly T[]): readonly (T | Chat)[] {
    if (!extra.length) return models;
    const ids = new Set(models.map((model) => model.id));
    return [...models, ...extra.filter((model) => !ids.has(model.id))];
  }
  return {
    ...provider,
    getModels: () => append(provider.getModels()),
    getAllModels: () => append(provider.getAllModels?.() ?? provider.getModels()),
    async refreshModels(context: RefreshModelsContext) {
      const enabled = templates.length > 0 && context.baseUrl === route?.baseUrl;
      const saved = enabled ? restore(context.stored, templates) : undefined;
      await refresh.call(provider, {
        ...context,
        async publish({ persist, update }) {
          if (context.signal.aborted) return false;
          let supplement = saved;
          if (persist) {
            const { fateSupplement: _old, ...native } = persist as CatalogEntry;
            if (enabled && native.lastModified) {
              supplement = saved && restore({ ...native, fateSupplement: saved }, templates);
              if (context.allowNetwork && context.force) {
                try {
                  supplement = await checkPublicCatalog(provider.id, templates, native, supplement, context.signal);
                } catch {
                  // The optional public check must never prevent a native refresh.
                }
              }
            } else {
              supplement = undefined;
            }
            if (context.signal.aborted) return false;
            const next: CatalogEntry = supplement ? { ...native, fateSupplement: supplement } : native;
            // Do not rewrite the entire models store to advance a timestamp.
            persist = context.stored && isDeepStrictEqual(
              { ...context.stored, etag: context.stored.etag, checkedAt: next.checkedAt },
              { ...next, etag: next.etag },
            )
              ? undefined : next;
          }
          return context.publish({
            ...(persist !== undefined && { persist }),
            update: () => {
              update?.();
              extra = persist === null ? [] : supplement?.models ?? [];
            },
          });
        },
      });
    },
  };
}
