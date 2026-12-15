// The precomputed 128 × 128 void-and-cluster pattern lives only in the
// wallpaper worker and desktop pack importer. No noise generation per frame.
import url from './blue-noise.bin?url&inline';

let ranks: Uint8Array | undefined;
export function blueNoise() {
  return ranks ??= Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), char => char.charCodeAt(0));
}

export function grainAt(screen: Uint8Array, x: number, y: number) {
  return screen[(y & 127) * 128 + (x & 127)]!;
}
