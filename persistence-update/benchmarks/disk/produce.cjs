// Produce one finite line (or 64-byte rows in xterm), then eight bytes a second.
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
(async () => {
  const kib = Number(process.argv[2] ?? 200);
  const ticks = Number(process.argv[3] ?? 10);
  if (!Number.isInteger(kib) || kib < 1 || kib > 250880 || !Number.isInteger(ticks) || ticks < 1 || ticks > 30) {
    throw Error('Choose a burst of 1–250880 KiB and 1–30 ticks.');
  }
  const size = kib * 1024;
  const term = process.argv[4] === 'tty';
  const block = term ? Buffer.from(('x'.repeat(63) + '\n').repeat(1024)) : Buffer.alloc(65536, 120);
  for (let i = 0; i < size; i += block.length) {
    if (!process.stdout.write(block.subarray(0, Math.min(block.length, size - i))))
      await once(process.stdout, 'drain');
  }
  for (let i = 1; i <= ticks; i++) {
    await delay(1000);
    process.stdout.write('tick' + String(i).padStart(3, '0') + '\n');
  }
  await delay(1100);
  if (term) process.stdout.write('PROBE_OK\n');
})().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
