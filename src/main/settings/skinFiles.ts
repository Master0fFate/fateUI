import { constants, promises as fs } from 'node:fs';
import path from 'node:path';

export async function directory(directoryPath: string): Promise<string> {
  const stat = await fs.lstat(directoryPath);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Choose a regular folder, not a symlink or junction.');
  return fs.realpath(directoryPath);
}

export async function boundedFile(filePath: string, limit: number): Promise<Buffer> {
  const before = await fs.lstat(filePath);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink > 1) throw new Error('Skin files must be regular files, not links.');
  if (before.size > limit) throw new Error(`${path.basename(filePath)} exceeds its ${Math.round(limit / 1024)} KB limit.`);
  const file = await fs.open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await file.stat();
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.size !== before.size) throw new Error('A skin file changed while being opened. Try again.');
    const buffer = Buffer.alloc(before.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const result = await file.read(buffer, length, buffer.length - length, length);
      if (result.bytesRead === 0) break;
      length += result.bytesRead;
    }
    if (length !== before.size) throw new Error('A skin file changed while being read. Try again.');
    return buffer.subarray(0, length);
  } finally { await file.close(); }
}
