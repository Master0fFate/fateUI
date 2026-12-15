import { writeFileSync } from 'node:fs';

// Run node scripts/generate-background-noise.mjs to rebuild this asset.
// A toroidal void-and-cluster screen (Ulichney, 1993). A rank is a pixel's
// turn to appear as ink density increases. Dispersing both dots and gaps
// avoids the repeating diagonals of an ordered Bayer screen, even on grays.
const side = 128;
const mask = side - 1;
const size = side * side;
writeFileSync(new URL('../src/shared/blue-noise.bin', import.meta.url), makeScreen());

function makeScreen() {
  const active = new Uint8Array(size);
  const energy = new Float64Array(size);
  const result = new Uint8Array(size);
  const radius = 5;
  const kernel = Array.from({ length: 1 + radius * 2 }, (_, i) => Math.exp(-((i - radius) ** 2) / 4.5));
  function set(index, value) {
    active[index] = value;
    const x = index & mask, y = Math.floor(index / side);
    for (let j = -radius; j <= radius; j++) {
      const row = (y + j) & mask;
      const weight = kernel[j + radius] * (value ? 1 : -1);
      const base = row * side;
      for (let i = -radius; i <= radius; i++) {
        const at = base + ((x + i) & mask);
        energy[at] = energy[at] + weight * kernel[i + radius];
      }
    }
  }

  function extreme(occupied) {
    let best = -1;
    for (let i = 0; i < size; i++) {
      if (active[i] !== occupied) continue;
      if (best < 0 || (occupied ? energy[i] > energy[best] : energy[i] < energy[best])) best = i;
    }
    return best;
  }

  // Seed the same ten-percent pattern on every host and relax it.
  const initial = Math.floor(size / 10);
  let seed = 0x7d1b32ae;
  for (let count = 0; count < initial;) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const index = Math.floor(seed * size / 2 ** 32);
    if (active[index]) continue;
    set(index, 1);
    count++;
  }
  for (let i = 0; i < initial; i++) {
    const remove = extreme(1);
    set(remove, 0);
    const add = extreme(0);
    set(add, 1);
    if (remove === add) break;
  }
  const startingDots = active.slice();
  for (let rank = initial - 1; rank >= 0; rank--) {
    const i = extreme(1);
    result[i] = Math.floor(rank * 256 / size);
    set(i, 0);
  }
  for (let i = 0; i < size; i++) if (startingDots[i]) set(i, 1);
  for (let rank = initial; rank < size; rank++) {
    const i = extreme(0);
    result[i] = Math.floor(rank * 256 / size);
    set(i, 1);
  }
  return result;
}
