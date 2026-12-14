import { WriteStream } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BashOperations } from '@earendil-works/pi-coding-agent';
import { describe, expect, it, vi } from 'vitest';
import { BashOutputCapture, createCapturedBashTool, MAX_BASH_CAPTURE_BYTES } from './BashOutputCapture';

describe('automatic shell capture', () => {
  it('passes a 200 KiB burst and subsequent 8-byte chunks through exactly once', () => {
    const sizes: number[] = [];
    const capture = new BashOutputCapture((data) => sizes.push(data.length));
    capture.append(Buffer.alloc(200 * 1024));
    for (let i = 0; i < 10; i++) capture.append(Buffer.from('tick000\n'));
    capture.finish();
    expect(sizes).toEqual([204800, ...Array(10).fill(8)]);
    expect(capture.omitted).toBe(0);
  });

  it('keeps every byte through the exact ceiling, including split UTF-8 and binary data', () => {
    const bytes = Buffer.alloc(MAX_BASH_CAPTURE_BYTES, '開🙂');
    const parts: Buffer[] = [];
    const capture = new BashOutputCapture((data) => parts.push(data));
    capture.append(bytes.subarray(0, -7));
    capture.append(bytes.subarray(-7));
    capture.finish();
    capture.finish();
    capture.append(Buffer.alloc(2));
    expect(capture.omitted).toBe(0);
    expect(Buffer.concat(parts).equals(bytes)).toBe(true);
  });

  it('retains the head and a rolling tail across oversized chunks and individual bytes', () => {
    const parts: Buffer[] = [];
    const capture = new BashOutputCapture((data) => parts.push(data));
    const burst = Buffer.alloc(MAX_BASH_CAPTURE_BYTES + 50, 0x61);
    capture.append(burst);
    const final = Buffer.alloc(100_000, '0123456789');
    capture.append(final);
    for (const byte of Buffer.from('final line')) capture.append(Buffer.from([byte]));
    expect(capture.preview().endsWith('final line')).toBe(true);
    capture.finish();
    const saved = Buffer.concat(parts);
    expect(saved.length).toBeLessThanOrEqual(MAX_BASH_CAPTURE_BYTES);
    const marker = `\n[... ${capture.omitted} bytes omitted by Fate UI ...]\n`;
    const split = saved.indexOf(marker);
    expect(split).toBeGreaterThan(0);
    expect(burst.length + final.length + 10 - capture.omitted).toBe(saved.length - marker.length);
    expect(saved.subarray(0, split).equals(burst.subarray(0, split))).toBe(true);
    const suffix = saved.subarray(split + marker.length);
    expect(suffix.equals(Buffer.concat([final, Buffer.from('final line')]).subarray(-suffix.length))).toBe(true);
  });
});

async function withShellLog(run: (take: (message: string) => string) => Promise<void>): Promise<void> {
  const files = new Set<string>();
  try {
    await run((message) => {
      const file = /(?:Partial log|Full output): (.+pi-bash-[a-f0-9]+\.log)/u.exec(message)?.[1];
      if (!file || path.dirname(file) !== path.resolve(tmpdir()) || !/^pi-bash-[a-f0-9]+\.log$/u.test(path.basename(file))) {
        throw new Error('Missing shell log in temporary directory');
      }
      files.add(file);
      return file;
    });
  } finally {
    await Promise.all([...files].map((file) => rm(file, { force: true })));
  }
}

function overflow(onData: (data: Buffer) => void): void {
  const block = Buffer.alloc(65536, 0x78);
  for (let i = 0; i * block.length <= MAX_BASH_CAPTURE_BYTES; i++) onData(block);
  onData(Buffer.from('\nfinal line\n'));
}

describe('Pi shell log writes', () => {
  it('writes just the new bytes after a 200 KiB burst through the installed SDK', async () => {
    await withShellLog(async (take) => {
      const burst = Buffer.alloc(200 * 1024, 0x78);
      const ticks = Array.from({ length: 10 }, (_, i) => Buffer.from(`tick00${i}\n`));
      const tool = createCapturedBashTool(tmpdir(), {
        async exec(_command, _cwd, { onData }) {
          onData(burst);
          for (const tick of ticks) onData(tick);
          return { exitCode: 0 };
        },
      });
      // A size check alone would also pass if each update replaced the log.
      // Observe the real file stream and count its completed writes.
      const writes = vi.spyOn(WriteStream.prototype, 'write');
      try {
        const result = await tool.execute('a', { command: 'ticks' }, undefined, undefined, undefined as never);
        const file = take(`Full output: ${result.details?.fullOutputPath}`);
        const streams = new Set(writes.mock.contexts.filter(
          (stream): stream is WriteStream => stream instanceof WriteStream && stream.path === file,
        ));
        expect([...streams].map((stream) => stream.bytesWritten)).toEqual([burst.length + 80]);
        expect((await readFile(file)).equals(Buffer.concat([burst, ...ticks]))).toBe(true);
      } finally {
        writes.mockRestore();
      }
    });
  });
});

describe('Pi shell results after the capture limit', () => {
  it('preserves the exit code, labels the partial log, and isolates simultaneous commands', async () => {
    await withShellLog(async (take) => {
      let late: Parameters<BashOperations['exec']>[2]['onData'] | undefined;
      const tool = createCapturedBashTool(tmpdir(), {
        async exec(command, _cwd, { onData }) {
          if (command === 'quiet') { onData(Buffer.from('ok')); return { exitCode: 0 }; }
          late = onData;
          overflow(onData);
          return { exitCode: 7 };
        },
      });
      const update = vi.fn();
      const [loud, quiet] = await Promise.all([
        tool.execute('a', { command: 'loud' }, undefined, update, undefined as never),
        tool.execute('b', { command: 'quiet' }, undefined, undefined, undefined as never),
      ]);
      const file = take(loud.details?.fullOutputError ?? '');
      expect(loud.isError).toBe(true);
      expect(loud.details?.fullOutputPath).toBeUndefined();
      expect(loud.structuredContent).toMatchObject({ truncated: true, exit_code: 7, full_output_error: expect.stringContaining(file) });
      expect(loud.structuredContent).not.toHaveProperty('full_output_path');
      expect(loud.content[0]).toMatchObject({ text: expect.stringContaining('final line') });
      expect(loud.content[0]).toMatchObject({ text: expect.stringContaining('Command exited with code 7') });
      expect(JSON.stringify(loud.content)).not.toContain('Full output:');
      expect((await stat(file)).size).toBeLessThanOrEqual(MAX_BASH_CAPTURE_BYTES);
      const log = await readFile(file);
      expect(log.includes('bytes omitted by Fate UI')).toBe(true);
      expect(log.subarray(-11).toString()).toBe('final line\n');
      expect(quiet.structuredContent).toMatchObject({ output: 'ok', truncated: false, exit_code: 0 });
      const updates = update.mock.calls.length;
      late?.(Buffer.from('after exit'));
      expect(update).toHaveBeenCalledTimes(updates);
    });
  }, 20_000);

  it('previews the buffered tail without claiming loss at the exact limit', async () => {
    await withShellLog(async (take) => {
      const update = vi.fn();
      const tool = createCapturedBashTool(tmpdir(), {
        async exec(_command, _cwd, { onData }) {
          const last = Buffer.from('final line');
          onData(Buffer.alloc(MAX_BASH_CAPTURE_BYTES - 64 * 1024, 0x78));
          const tail = Buffer.alloc(64 * 1024, 0x79);
          last.copy(tail, tail.length - last.length);
          onData(tail);
          expect(update.mock.lastCall?.[0]).toMatchObject({
            content: [{ text: expect.stringMatching(/final line$/u) }],
            details: undefined,
          });
          return { exitCode: 0 };
        },
      });
      const result = await tool.execute('a', { command: 'loud' }, undefined, update, undefined as never);
      const file = take(`Full output: ${result.details?.fullOutputPath}`);
      expect((await stat(file)).size).toBe(MAX_BASH_CAPTURE_BYTES);
      expect(result.details?.fullOutputError).toBeUndefined();
      expect(result.structuredContent).toMatchObject({ full_output_path: file, exit_code: 0 });
    });
  }, 20_000);

  it('keeps the timeout message and labels the saved prefix and tail', async () => {
    await withShellLog(async (take) => {
      const tool = createCapturedBashTool(tmpdir(), {
        async exec(_command, _cwd, { onData }) {
          overflow(onData);
          throw new Error('timeout:5');
        },
      });
      const error: unknown = await tool.execute('a', { command: 'loud' }, undefined, undefined, undefined as never).catch((e: unknown) => e);
      if (!(error instanceof Error)) throw new Error('Expected timeout');
      take(error.message);
      expect(error.message).toMatch(/Command timed out after 5 seconds$/u);
      expect(error.message).not.toContain('Full output:');
      expect(error.message).toContain('final line');
    });
  }, 20_000);
});
