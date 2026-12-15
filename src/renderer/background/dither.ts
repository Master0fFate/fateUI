import BackgroundWorker from './dither.worker?worker';
import type { BackgroundEffect } from '../../shared/dither';
export { isBackgroundEffect, type BackgroundEffect } from '../../shared/dither';

export const MAX_BACKGROUND_FILE_BYTES = 128 * 1024 * 1024;
export const BACKGROUND_RENDER_VERSION = 2;

export interface PreparedBackground {
  /** A bounded, locally re-encoded PNG for switching effects. */
  source: Blob;
  image: Blob;
}

// A short-lived worker keeps decode, filtering and PNG compression out of
// typing and scroll frames. No worker, timer or draw loop survives the edit.
async function processImage(blob: Blob, effect: BackgroundEffect, prepare: boolean): Promise<PreparedBackground> {
  const worker = new BackgroundWorker();
  try {
    return await new Promise<PreparedBackground>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<PreparedBackground | { error: string }>) =>
        'error' in data ? reject(new Error(data.error)) : resolve(data);
      worker.onerror = worker.onmessageerror = () => reject(new Error('The background could not be processed.'));
      worker.postMessage({ blob, effect, prepare });
    });
  } finally { worker.terminate(); }
}

export async function prepareBackground(file: File, effect: BackgroundEffect): Promise<PreparedBackground> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size === 0 || file.size > MAX_BACKGROUND_FILE_BYTES) {
    throw new Error('Choose a PNG, JPEG, or WebP image up to 128 MB.');
  }
  return processImage(file, effect, true);
}

export async function renderBackgroundEffect(source: Blob, effect: BackgroundEffect): Promise<Blob> {
  if (effect === 'original' || effect === 'scanlines') return source;
  return (await processImage(source, effect, false)).image;
}
