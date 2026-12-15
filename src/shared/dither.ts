export const MAX_BACKGROUND_PIXELS = 1920 * 1080;
export const COLOR_DITHER_LEVELS = 4;
export const BACKGROUND_EFFECTS = ['mono', 'color', 'halftone', 'diamond', 'ascii', 'scanlines', 'original'] as const;
export type BackgroundEffect = typeof BACKGROUND_EFFECTS[number];
export type BackgroundDensities = Partial<Record<BackgroundEffect, number>>;
export const isBackgroundEffect = (value: unknown): value is BackgroundEffect => BACKGROUND_EFFECTS.includes(value as BackgroundEffect);
export const DEFAULT_BACKGROUND_DENSITY = 34;
export const DEFAULT_BACKGROUND_OPACITY = 0.08;

export function backgroundDensity(effect: BackgroundEffect, densities?: BackgroundDensities) {
  const value = densities?.[effect];
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100 ? value : DEFAULT_BACKGROUND_DENSITY;
}

export function screenPitch(effect: BackgroundEffect, density: number) {
  const space = (100 - density) / 99;
  switch (effect) {
    case 'mono':
    case 'color': return 2 ** (3 * space);
    case 'diamond':
    case 'halftone': return 5 * 4.5 ** space;
    case 'ascii': return Math.round(6 * 2 ** (1.5 * space));
    case 'scanlines': return Math.round(3 * 5.2 ** space);
    case 'original': return 1;
  }
}

const bayer = [
   0, 32,  8, 40,  2, 34, 10, 42,
  48, 16, 56, 24, 50, 18, 58, 26,
  12, 44,  4, 36, 14, 46,  6, 38,
  60, 28, 52, 20, 62, 30, 54, 22,
   3, 35, 11, 43,  1, 33,  9, 41,
  51, 19, 59, 27, 49, 17, 57, 25,
  15, 47,  7, 39, 13, 45,  5, 37,
  63, 31, 55, 23, 61, 29, 53, 21,
];

function assertBudget(source: Uint8ClampedArray, width: number, height: number) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > MAX_BACKGROUND_PIXELS || source.length !== width * height * 4) {
    throw new Error('Background dimensions are outside the supported pixel budget.');
  }
}

function luma(source: Uint8ClampedArray, i: number) {
  return (54 * source[i]! + 183 * source[i + 1]! + 19 * source[i + 2]!) * source[i + 3]! / (256 * 255);
}

export function ditherMask(source: Uint8ClampedArray, width: number, height: number) {
  assertBudget(source, width, height);
  const output = new Uint8ClampedArray(source.length);
  const words = new Uint32Array(output.buffer);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const threshold = bayer[(y & 7) * 8 + (x & 7)]! + 0.5;
      if (luma(source, i) * (64 / 255) > threshold) words[i >> 2] = 0xffffffff;
    }
  }
  return output;
}

function ordered(source: Uint8ClampedArray, width: number, height: number, pitch: number, mono: boolean) {
  const output = new Uint8ClampedArray(source.length);
  const step = 255 / (COLOR_DITHER_LEVELS - 1);
  const radius = Math.min(1.65, pitch * 0.31);
  const area = Math.PI * (radius / pitch) ** 2;
  const detail = Math.min(1, (pitch - 1) / 2);
  const distances = new Float32Array(width);
  const columns = new Uint8Array(width);
  for (let x = 0; x < width; x++) {
    const cell = Math.floor((x + 0.5) / pitch);
    columns[x] = cell & 7;
    distances[x] = (x + 0.5 - (cell + 0.5) * pitch) ** 2;
  }
  for (let y = 0, i = 0; y < height; y++) {
    const row = Math.floor((y + 0.5) / pitch);
    const dy = (y + 0.5 - (row + 0.5) * pitch) ** 2;
    const start = (row & 7) * 8;
    for (let x = 0; x < width; x++, i += 4) {
      if (!source[i + 3]) continue;
      const peak = mono ? luma(source, i) : Math.max(source[i]!, source[i + 1]!, source[i + 2]!);
      if (!peak) continue;
      const light = peak / 255;
      const threshold = (bayer[start + columns[x]!]! + 0.5) / 64;
      const lit = light > threshold;
      const coverage = lit ? Math.min(1, Math.max(0, radius + 0.5 - Math.sqrt(distances[x]! + dy))) : 0;
      const tone = light * (1 - 0.74 * area - 0.11 * light) + 0.8 * coverage;
      const ink = Math.min(1, detail * tone + (lit ? 1 - detail : 0));
      if (!ink) continue;
      if (mono) {
        output[i] = output[i + 1] = output[i + 2] = 255;
        output[i + 3] = 255 * ink;
      } else {
        const level = Math.ceil(ink * (COLOR_DITHER_LEVELS - 1));
        const bias = 0.25 + 0.5 * threshold;
        for (let c = i; c < i + 3; c++) output[c] = Math.floor(source[c]! * level / peak + bias) * step;
        output[i + 3] = source[i + 3]! * ink * (COLOR_DITHER_LEVELS - 1) / level;
      }
    }
  }
  return output;
}

const GLYPHS = [
  [0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 4, 0], [0, 4, 0, 0, 4, 0, 0], [0, 0, 0, 14, 0, 0, 0],
  [0, 0, 14, 0, 14, 0, 0], [17, 2, 4, 4, 8, 16, 17], [0, 4, 4, 31, 4, 4, 0],
  [0, 21, 14, 31, 14, 21, 0], [14, 17, 23, 21, 23, 16, 14], [10, 10, 31, 10, 31, 10, 10],
] as const;

function printScreen(source: Uint8ClampedArray, width: number, height: number, pitch: number, effect: 'diamond' | 'halftone' | 'ascii') {
  const output = new Uint8ClampedArray(source.length);
  const ascii = effect === 'ascii';
  const step = ascii ? Math.round(pitch * 4 / 3) : pitch;
  for (let row = 0, y = 0; y < height; row++, y = Math.round(row * step)) {
    const endY = Math.min(height, Math.round((row + 1) * step));
    const cy = (row + 0.5) * step;
    for (let col = 0, x = 0; x < width; col++, x = Math.round(col * pitch)) {
      const endX = Math.min(width, Math.round((col + 1) * pitch));
      const cx = (col + 0.5) * pitch;
      let sum = 0;
      for (let v = y; v < endY; v++) {
        const end = (v * width + endX) * 4;
        for (let i = (v * width + x) * 4; i < end; i += 4) sum += luma(source, i);
      }
      if (!sum) continue;
      const level = Math.sqrt(sum / ((endY - y) * (endX - x) * 255));
      const radius = level * pitch * (effect === 'diamond' ? 0.47 : 0.43);
      const rank = bayer[(row & 7) * 8 + (col & 7)]!;
      const glyph = GLYPHS[Math.floor(level * (GLYPHS.length - 1) + (rank + 0.5) / 64)]!;
      for (let v = y; v < endY; v++) {
        const dy = Math.abs(v + 0.5 - cy);
        const bits = ascii ? glyph[Math.floor((v + 0.5 - cy) * 8 / step + 4)] ?? 0 : 0;
        for (let u = x, i = (v * width + x) * 4; u < endX; u++, i += 4) {
          if (!source[i + 3]) continue;
          const dx = Math.abs(u + 0.5 - cx);
          let coverage: number;
          if (ascii) {
            if (!(bits & (16 >>> Math.floor((u + 0.5 - cx) * 6 / pitch + 3)))) continue;
            coverage = 0.46 + 0.54 * level;
          } else {
            coverage = effect === 'diamond'
              ? 0.5 + (radius - dx - dy) / Math.SQRT2
              : 0.5 + radius - Math.sqrt(dx * dx + dy * dy);
            if (coverage <= 0) continue;
          }
          const gain = 255 / Math.max(50, source[i]!, source[i + 1]!, source[i + 2]!);
          output[i] = source[i]! * gain;
          output[i + 1] = source[i + 1]! * gain;
          output[i + 2] = source[i + 2]! * gain;
          output[i + 3] = source[i + 3]! * Math.min(1, coverage);
        }
      }
    }
  }
  return output;
}

export function applyBackgroundEffect(effect: BackgroundEffect, source: Uint8ClampedArray<ArrayBuffer>, width: number, height: number, density = DEFAULT_BACKGROUND_DENSITY) {
  assertBudget(source, width, height);
  const pitch = screenPitch(effect, backgroundDensity(effect, { [effect]: density }));
  switch (effect) {
    case 'mono':
    case 'color': return ordered(source, width, height, pitch, effect === 'mono');
    case 'halftone':
    case 'diamond':
    case 'ascii': return printScreen(source, width, height, pitch, effect);
    case 'scanlines':
    case 'original': return source;
  }
}
