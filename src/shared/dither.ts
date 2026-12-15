import { blueNoise, grainAt } from './blueNoise';

// One full HD frame, including portrait and ultrawide crops. Even an
// incompressible RGBA PNG fits the existing 8 MiB per-image storage budget.
export const MAX_BACKGROUND_PIXELS = 1920 * 1080;
export const COLOR_DITHER_LEVELS = 4;
export const BACKGROUND_EFFECTS = ['mono', 'color', 'halftone', 'diamond', 'ascii', 'scanlines', 'original'] as const;
export type BackgroundEffect = typeof BACKGROUND_EFFECTS[number];
export const isBackgroundEffect = (value: unknown): value is BackgroundEffect => BACKGROUND_EFFECTS.includes(value as BackgroundEffect);

function assertBudget(source: Uint8ClampedArray, width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > MAX_BACKGROUND_PIXELS || source.length !== width * height * 4) {
    throw new Error('Background dimensions are outside the supported pixel budget.');
  }
}

/** Perceptual brightness including source transparency, in byte units. */
function luma(source: Uint8ClampedArray, offset: number): number {
  return (54 * source[offset]! + 183 * source[offset + 1]! + 19 * source[offset + 2]!) * source[offset + 3]! / (256 * 255);
}

/** A palette-independent, binary alpha mask. Transparent pixels also have
 * zero color channels, as required by Electron's premultiplied bitmaps. */
export function ditherMask(source: Uint8ClampedArray, width: number, height: number): Uint8ClampedArray {
  assertBudget(source, width, height);
  const output = new Uint8ClampedArray(source.length);
  const pixels = new Uint32Array(output.buffer);
  const screen = blueNoise();
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (luma(source, i * 4) * (256 / 255) > grainAt(screen, x, y) + 0.5) pixels[i] = 0xffffffff;
    }
  }
  return output;
}

/** All channels use one threshold so grays stay neutral. Preserve partial
 * transparency at cutouts rather than tinting their edges black. */
export function ditherColor(source: Uint8ClampedArray, width: number, height: number, levels = COLOR_DITHER_LEVELS): Uint8ClampedArray {
  assertBudget(source, width, height);
  if (!Number.isInteger(levels) || levels < 2 || levels > 256) throw new Error('Color dither levels must be 2-256.');
  const scale = 255 / (levels - 1);
  const screen = blueNoise();
  const output = new Uint8ClampedArray(source.length);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (!source[i + 3]) continue;
      const threshold = (grainAt(screen, x, y) + 0.5) / 256;
      for (let c = i; c < i + 3; c++) output[c] = Math.floor(source[c]! / scale + threshold) * scale;
      if (output[i] || output[i + 1] || output[i + 2]) output[i + 3] = source[i + 3]!;
    }
  }
  return output;
}

// Ink coverage carries brightness. Limit the gain in shadows to keep near-black
// JPEG or sensor noise from becoming saturated flecks.
function ink(out: Uint8ClampedArray, src: Uint8ClampedArray, i: number, coverage: number) {
  const gain = 255 / Math.max(48, src[i]!, src[i + 1]!, src[i + 2]!);
  out[i] = src[i]! * gain;
  out[i + 1] = src[i + 1]! * gain;
  out[i + 2] = src[i + 2]! * gain;
  out[i + 3] = 255 * coverage;
}

/** A staggered print screen for round dots, a continuous rhombus lattice
 * for diamonds. Sample the artwork at every pixel so fine features survive
 * across dot boundaries. The edge ramp is one pixel wide. */
function printScreen(source: Uint8ClampedArray, width: number, height: number, diamond: boolean) {
  assertBudget(source, width, height);
  const output = new Uint8ClampedArray(source.length);
  const pitch = diamond ? 7 : 6;
  const step = diamond ? pitch : pitch * Math.sqrt(3) / 2;
  for (let y = 0, i = 0; y < height; y++) {
    const row = Math.round((y + 0.5) / step);
    const dy = Math.abs(y + 0.5 - row * step);
    const shift = !diamond && (row & 1) ? pitch / 2 : 0;
    for (let x = 0; x < width; x++, i += 4) {
      const t = luma(source, i) / 255;
      if (!t) continue;
      const u = x + 0.5 + shift;
      const dx = Math.abs(u - Math.round(u / pitch) * pitch);
      let coverage: number;
      if (diamond) {
        // At half tone the diamonds touch. Brighter tones fill the gaps.
        const radius = pitch * (t < 0.5 ? Math.sqrt(t / 2) : 1 - Math.sqrt((1 - t) / 2));
        coverage = 0.5 + (radius - dx - dy) / Math.SQRT2;
      } else {
        const adjacentX = pitch / 2 - dx;
        const adjacentY = step - dy;
        const distance = Math.sqrt(Math.min(dx * dx + dy * dy, adjacentX * adjacentX + adjacentY * adjacentY));
        const radius = Math.sqrt(t * pitch * step / Math.PI);
        coverage = 0.5 + radius - distance;
      }
      if (coverage > 0) ink(output, source, i, coverage);
    }
  }
  return output;
}

export const halftone = (source: Uint8ClampedArray, width: number, height: number) => printScreen(source, width, height, false);
export const diamond = (source: Uint8ClampedArray, width: number, height: number) => printScreen(source, width, height, true);

// 5 × 7 glyphs in increasing ink density, adapted from Zeron.
const GLYPHS = [
  [0, 0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 4, 0], [0, 4, 0, 0, 4, 0, 0], [0, 0, 0, 14, 0, 0, 0],
  [0, 0, 14, 0, 14, 0, 0], [17, 2, 4, 4, 8, 16, 17], [0, 4, 4, 31, 4, 4, 0],
  [0, 21, 14, 31, 14, 21, 0], [14, 17, 23, 21, 23, 16, 14], [10, 10, 31, 10, 31, 10, 10],
] as const;

/** Average the whole cell and dither between neighboring glyphs to avoid
 * large bands of identical characters across a gradient. */
export function ascii(source: Uint8ClampedArray, width: number, height: number): Uint8ClampedArray {
  assertBudget(source, width, height);
  const output = new Uint8ClampedArray(source.length);
  const screen = blueNoise();
  for (let y = 0; y < height; y += 8) {
    const h = Math.min(8, height - y);
    for (let x = 0; x < width; x += 6) {
      const w = Math.min(6, width - x);
      let sum = 0;
      for (let dy = 0; dy < h; dy++) {
        const start = ((y + dy) * width + x) * 4;
        for (let i = start; i < start + w * 4; i += 4) sum += luma(source, i);
      }
      const level = Math.sqrt(sum / (w * h * 255));
      const index = Math.floor(level * (GLYPHS.length - 1) + grainAt(screen, x / 6, y / 8) / 256);
      if (!index) continue;
      const glyph = GLYPHS[index]!;
      for (let dy = 0; dy < Math.min(h, 7); dy++) {
        const bits = glyph[dy]!;
        for (let dx = 0; dx < Math.min(w, 5); dx++) {
          if (!(bits & (16 >>> dx))) continue;
          const i = ((y + dy) * width + x + dx) * 4;
          ink(output, source, i, (0.45 + 0.55 * level) * source[i + 3]! / 255);
        }
      }
    }
  }
  return output;
}

export function applyBackgroundEffect(effect: BackgroundEffect, source: Uint8ClampedArray, width: number, height: number): Uint8ClampedArray {
  switch (effect) {
    case 'mono': return ditherMask(source, width, height);
    case 'color': return ditherColor(source, width, height);
    case 'halftone': return halftone(source, width, height);
    case 'diamond': return diamond(source, width, height);
    case 'ascii': return ascii(source, width, height);
    // Scanlines are a display-space mask, independent of the image scale.
    case 'scanlines':
    case 'original': assertBudget(source, width, height); return source;
  }
}
