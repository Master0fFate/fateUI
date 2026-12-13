import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const brotli = promisify(brotliCompress);
const deflate = promisify(gzip);
const CACHE_BYTES = 4 * 1024 * 1024;
const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const MAX_PENDING_BYTES = 16 * 1024 * 1024;
type Encoding = 'br' | 'gzip';

export function assetEncoding(header?: string): { encoding: Encoding | undefined; identityAllowed: boolean } {
  if (!header) return { encoding: undefined, identityAllowed: true };
  const weights = new Map<string, number>();
  for (const entry of header.toLowerCase().split(',')) {
    const [name, ...parameters] = entry.split(';').map((part) => part.trim());
    if (!name || !['br', 'gzip', 'identity', '*'].includes(name)) continue;
    const quality = parameters.length === 0 ? 1
      : Number(/^q=(0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?)$/u.exec(parameters.join(';'))?.[1] ?? 0);
    weights.set(name, quality);
  }
  const wildcard = weights.get('*') ?? 0;
  const br = weights.get('br') ?? wildcard;
  const gz = weights.get('gzip') ?? wildcard;
  // RFC 9110 §12.5.3 permits identity by default, except when explicitly
  // excluded by identity;q=0 or by *;q=0 without an identity override.
  const identityAllowed = (weights.get('identity') ?? weights.get('*')) !== 0;
  const best = Math.max(br, gz);
  const preferPlain = !best || (weights.get('identity') ?? 0) > best;
  return { encoding: preferPlain ? undefined : br >= gz ? 'br' : 'gzip', identityAllowed };
}

/** Per built app, never shared with API data or workspace files. Simultaneous
 * requests for one representation share the same asynchronous compression. */
export function createAssetEncoder() {
  const cache = new Map<string, Buffer>();
  const pending = new Map<string, Promise<Buffer>>();
  let retainedBytes = 0;
  let pendingBytes = 0;

  async function compress(key: string, encoding: Encoding, bytes: Buffer): Promise<Buffer> {
    pendingBytes += bytes.length;
    try {
      const result = await (encoding === 'br'
        ? brotli(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })
        : deflate(bytes, { level: 6 }));
      if (result.length <= CACHE_BYTES && result.length < bytes.length) {
        while (retainedBytes + result.length > CACHE_BYTES) {
          const oldest = cache.keys().next().value!;
          retainedBytes -= cache.get(oldest)!.length;
          cache.delete(oldest);
        }
        cache.set(key, result);
        retainedBytes += result.length;
      }
      return result;
    } finally {
      pendingBytes -= bytes.length;
      pending.delete(key);
    }
  }

  return async (digest: string, bytes: Buffer, encoding: Encoding, identityAllowed: boolean) => {
    if ((identityAllowed && bytes.length < 1024) || bytes.length > MAX_INPUT_BYTES) return;
    const key = encoding + ':' + digest;
    const cached = cache.get(key);
    if (cached) {
      cache.delete(key);
      cache.set(key, cached);
      return { encoding, bytes: cached };
    }
    let job = pending.get(key);
    if (!job) {
      if (pending.size >= 8 || pendingBytes + bytes.length > MAX_PENDING_BYTES) return;
      job = compress(key, encoding, bytes);
      pending.set(key, job);
    }
    const result = await job;
    if (!identityAllowed || result.length < bytes.length) return { encoding, bytes: result };
  };
}
