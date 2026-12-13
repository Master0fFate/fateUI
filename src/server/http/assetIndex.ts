// Shared by Vite and the host. A matching filename alone never enables caching.
export const ASSET_INDEX = '.fate-assets.json';
export const MAX_INDEX_BYTES = 256 * 1024;
export const hashedAsset = /^assets\/[A-Za-z0-9_-][A-Za-z0-9_.-]*-[A-Za-z0-9_-]{8,}\.(?:js|css|wasm|woff2|ttf)$/u;

export function readAssetIndex(bytes: Buffer | undefined): Map<string, string> {
  const assets = new Map<string, string>();
  if (!bytes) return assets;
  let data: unknown;
  try { data = JSON.parse(bytes.toString('utf8')); } catch { return assets; }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return assets;
  for (const [file, digest] of Object.entries(data)) {
    if (hashedAsset.test(file) && typeof digest === 'string' && /^[a-f0-9]{64}$/u.test(digest)) assets.set(file, digest);
  }
  return assets;
}
