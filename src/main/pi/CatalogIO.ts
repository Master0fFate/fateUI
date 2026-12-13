import { randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';

/** Shared by the two public catalogs. Never buffer an unlimited decoded body
 * just because the compressed Content-Length is small or missing. */
export type CatalogResponse = Pick<Response, 'ok' | 'status' | 'arrayBuffer'> & Partial<Pick<Response, 'headers' | 'body'>>;

export async function readCatalogBytes(response: CatalogResponse, limit: number, signal: AbortSignal): Promise<Buffer> {
  const chunks = await readCatalogChunks(response, limit, signal);
  const first = chunks[0];
  return first && chunks.length === 1
    ? Buffer.from(first.buffer, first.byteOffset, first.byteLength)
    : Buffer.concat(chunks);
}

/** Large bodies can be handed to the index worker as independent buffers,
 * avoiding a multi-megabyte copy on the event loop. */
export async function readCatalogChunks(response: CatalogResponse, limit: number, signal: AbortSignal): Promise<Uint8Array[]> {
  const tooBig = () => new Error('The model catalog exceeded its size limit.');
  signal.throwIfAborted();
  const length = Number(response.headers?.get('content-length'));
  if (length > limit) {
    await response.body?.cancel().catch(() => undefined);
    throw tooBig();
  }
  const reader = response.body?.getReader();
  if (!reader) {
    const data = await response.arrayBuffer();
    signal.throwIfAborted();
    if (data.byteLength > limit) throw tooBig();
    return [new Uint8Array(data)];
  }
  const buffers: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) return buffers;
      bytes += chunk.value.byteLength;
      if (bytes > limit || buffers.length >= 65_536) throw tooBig();
      if (chunk.value.byteLength) buffers.push(chunk.value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally { reader.releaseLock(); }
}

export function entityTag(raw: unknown) {
  return typeof raw === 'string' && /^(?:W\/)?"[!\x23-\x7e]{1,256}"$/u.test(raw) ? raw : undefined;
}

/** Caches are disposable. Reject links, partial reads and growth during a read. */
export async function readCatalogFile(file: string, limit: number, signal: AbortSignal): Promise<Buffer | null> {
  signal.throwIfAborted();
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > limit || !stat.size) return null;
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      const actual = await handle.stat();
      if (!actual.isFile() || actual.dev !== stat.dev || actual.ino !== stat.ino || actual.size !== stat.size) return null;
      const bytes = Buffer.allocUnsafe(stat.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        signal.throwIfAborted();
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      return offset === stat.size ? bytes.subarray(0, offset) : null;
    } finally { await handle.close(); }
  } catch { signal.throwIfAborted(); return null; }
}

export async function replaceCatalogFile(file: string, bytes: Buffer, signal: AbortSignal) {
  signal.throwIfAborted();
  const temp = file + '.tmp-' + randomUUID();
  try {
    await fs.writeFile(temp, bytes, { flag: 'wx', mode: 0o600, signal });
    signal.throwIfAborted();
    await fs.rename(temp, file);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
