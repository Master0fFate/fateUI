import { applyBackgroundEffect, MAX_BACKGROUND_PIXELS, type BackgroundEffect } from '../../shared/dither';

type Request = { blob: Blob; effect: BackgroundEffect; prepare: boolean };

function draw(bitmap: ImageBitmap, enlarge: boolean) {
  // Resample the source *before* adding the screen. A small or previously
  // saved image still gets crisp grain instead of magnified dither pixels.
  const scale = Math.min(enlarge ? 4 : 1, 2560 / Math.max(bitmap.width, bitmap.height),
    Math.sqrt(MAX_BACKGROUND_PIXELS / (bitmap.width * bitmap.height)));
  const width = Math.max(1, Math.floor(bitmap.width * scale));
  const height = Math.max(1, Math.floor(bitmap.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Image processing is unavailable in this environment.');
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, width, height);
  return { canvas, context, width, height };
}

async function processImage({ blob, effect, prepare }: Request) {
  const bitmap = await createImageBitmap(blob).catch(() => {
    throw new Error('This image could not be decoded. Try a PNG, JPEG, or WebP file.');
  });
  const plain = effect === 'original' || effect === 'scanlines';
  let frame: ReturnType<typeof draw>;
  let source: Promise<Blob>;
  try {
    frame = draw(bitmap, !prepare);
    // convertToBlob snapshots the pixels synchronously. Release the full
    // upload before filtering or waiting for the encoder.
    source = prepare ? frame.canvas.convertToBlob() : Promise.resolve(blob);
    if (!plain && prepare && frame.width === bitmap.width && frame.height === bitmap.height) frame = draw(bitmap, true);
  } finally { bitmap.close(); }
  const original = await source;
  if (plain) return { source: original, image: original };
  const { canvas, context, width, height } = frame;
  const pixels = context.getImageData(0, 0, width, height);
  pixels.data.set(applyBackgroundEffect(effect, pixels.data, width, height));
  context.putImageData(pixels, 0, 0);
  return { source: original, image: await canvas.convertToBlob() };
}

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try { self.postMessage(await processImage(data)); }
  catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : 'The background could not be prepared.' });
  }
};
