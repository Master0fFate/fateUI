import { applyBackgroundEffect, MAX_BACKGROUND_PIXELS, type BackgroundEffect } from '../../shared/dither';

type Request = { blob: Blob; effect: BackgroundEffect; density: number; prepare: boolean };

function draw(bitmap: ImageBitmap, enlarge: boolean) {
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

async function processImage({ blob, effect, density, prepare }: Request) {
  const bitmap = await createImageBitmap(blob).catch(() => {
    throw new Error('This image could not be decoded. Try a PNG, JPEG, or WebP file.');
  });
  const plain = effect === 'original' || effect === 'scanlines';
  let frame: ReturnType<typeof draw>;
  let source: Promise<Blob>;
  try {
    frame = draw(bitmap, !prepare);
    source = prepare ? frame.canvas.convertToBlob() : Promise.resolve(blob);
    if (!plain && prepare && frame.width === bitmap.width && frame.height === bitmap.height) frame = draw(bitmap, true);
  } finally { bitmap.close(); }
  const original = await source;
  if (plain) return { source: original, image: original };
  const { canvas, context, width, height } = frame;
  const pixels = context.getImageData(0, 0, width, height);
  pixels.data.set(applyBackgroundEffect(effect, pixels.data, width, height, density));
  context.putImageData(pixels, 0, 0);
  return { source: original, image: await canvas.convertToBlob() };
}

type Preview = { preview: true; blob: Blob; effect: BackgroundEffect; density: number; ink: string };

let cached: (ReturnType<typeof draw> & { pixels: ImageData }) | undefined;

async function preview({ blob, effect, density, ink }: Preview) {
  if (!cached) {
    const bitmap = await createImageBitmap(blob);
    try {
      const frame = draw(bitmap, true);
      cached = { ...frame, pixels: frame.context.getImageData(0, 0, frame.width, frame.height) };
    } finally { bitmap.close(); }
  }
  const { pixels, canvas, context, width, height } = cached;
  const output = applyBackgroundEffect(effect, pixels.data, width, height, density);
  context.putImageData(new ImageData(output, width, height), 0, 0);
  if (effect === 'mono') {
    context.globalCompositeOperation = 'source-in';
    context.fillStyle = ink;
    context.fillRect(0, 0, width, height);
  }
  const image = canvas.transferToImageBitmap();
  self.postMessage(image, { transfer: [image] });
}

self.onmessage = async ({ data }: MessageEvent<Request | Preview>) => {
  try {
    if ('preview' in data) await preview(data);
    else self.postMessage(await processImage(data));
  }
  catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : 'The background could not be prepared.' });
  }
};
