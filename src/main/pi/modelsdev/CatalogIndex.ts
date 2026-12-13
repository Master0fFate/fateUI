import path from 'node:path';
import { promisify } from 'node:util';
import { isMarkedAsUntransferable, Worker } from 'node:worker_threads';
import { gzip, gunzip } from 'node:zlib';
import workerSource from './catalog-index.mjs?raw';
import { entityTag, readCatalogFile, replaceCatalogFile } from '../CatalogIO';
import { providerHeader, type ParsedModelsDevProvider } from './ModelsDevCatalog';

const zip = promisify(gzip);
const unzip = promisify(gunzip);
const MAX_INDEX = 24 * 1024 * 1024;
const MAX_DISK = 8 * 1024 * 1024;
const cacheFile = (dir: string) => path.join(dir, 'modelsdev-catalog-v1.cache');
export interface CatalogIndex {
  readonly bytes: Buffer;
  readonly etag: string | undefined;
  readonly providers: Map<string, ParsedModelsDevProvider>;
}

/** The worker code is a static local asset. Network data only ever enters it
 * as bytes in workerData. A transient worker avoids retaining the full feed. */
export async function buildCatalogIndex(body: Uint8Array[], etag: string | undefined, signal: AbortSignal): Promise<CatalogIndex> {
  const script = new URL('data:text/javascript;base64,' + Buffer.from(workerSource).toString('base64'));
  const index = await new Promise<Uint8Array>((resolve, reject) => {
    signal.throwIfAborted();
    const data = body.map((chunk) => chunk.buffer instanceof ArrayBuffer && !isMarkedAsUntransferable(chunk.buffer)
      && !chunk.byteOffset && chunk.byteLength === chunk.buffer.byteLength ? chunk : Uint8Array.from(chunk));
    const worker = new Worker(script, {
      workerData: data, transferList: [...new Set(data.map((chunk) => chunk.buffer as ArrayBuffer))], execArgv: [], env: {},
      resourceLimits: { maxOldGenerationSizeMb: 192, stackSizeMb: 4 },
    });
    const abort = () => { void worker.terminate(); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', resolve);
    worker.once('error', () => reject(new Error('Invalid public catalog.')));
    worker.once('exit', () => {
      signal.removeEventListener('abort', abort);
      reject(new Error('Catalog indexer exited without a result.'));
    });
  });
  signal.throwIfAborted();
  return openIndex(Buffer.from(index.buffer, index.byteOffset, index.byteLength), etag);
}

function openIndex(bytes: Buffer, etag: string | undefined): CatalogIndex {
  const boundary = bytes.indexOf(10);
  if (bytes.length > MAX_INDEX || boundary <= 0 || boundary > 1024 * 1024) throw new Error('Invalid catalog index.');
  const rows: unknown = JSON.parse(bytes.toString('utf8', 0, boundary));
  if (!Array.isArray(rows) || rows.length > 1000) throw new Error('Invalid provider count.');
  let offset = boundary + 1;
  const providers = new Map<string, ParsedModelsDevProvider>();
  for (const row of rows) {
    if (!Array.isArray(row)) throw new Error('Invalid provider index.');
    const [id, metadata, count, size] = row;
    if (typeof id !== 'string' || !Number.isSafeInteger(size) || size <= 0 || offset + size > bytes.length
      || !Number.isSafeInteger(count) || count < 1 || count > 100_000) throw new Error('Invalid provider slice.');
    const start = offset;
    offset += size;
    const header = providerHeader(id, metadata);
    if (!header) continue;
    providers.set(id, {
      ...header, modelCount: count,
      get models() {
        const models: unknown = JSON.parse(bytes.toString('utf8', start, start + size));
        if (!Array.isArray(models) || models.length !== count) throw new Error('Invalid model list.');
        return models;
      },
    });
  }
  if (providers.size === 0 || bytes.length !== offset) throw new Error('Invalid catalog index.');
  return { bytes, etag, providers };
}

export async function loadCatalogIndex(dir: string, signal: AbortSignal): Promise<CatalogIndex | undefined> {
  try {
    const file = await readCatalogFile(cacheFile(dir), MAX_DISK, signal);
    if (!file) return;
    const boundary = file.indexOf(10);
    if (boundary < 0 || boundary > 260) return;
    const decoded = await unzip(file.subarray(boundary + 1), { maxOutputLength: MAX_INDEX });
    signal.throwIfAborted();
    return openIndex(decoded, entityTag(file.toString('utf8', 0, boundary)));
  } catch { signal.throwIfAborted(); return; }
}

export async function saveCatalogIndex(dir: string, index: CatalogIndex, signal: AbortSignal) {
  const compressed = await zip(index.bytes, { level: 4 });
  const file = Buffer.concat([Buffer.from((index.etag ?? '') + '\n'), compressed]);
  if (file.length <= MAX_DISK) await replaceCatalogFile(cacheFile(dir), file, signal);
}
