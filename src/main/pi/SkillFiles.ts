import { constants, promises as fs } from 'node:fs';

const MAX_SKILL_FILE_BYTES = 256 * 1024;
export const MAX_PRELOADED_SKILL_BYTES = 1024 * 1024;

// A file can be replaced after discovery. A pipe must never occupy an I/O
// thread indefinitely, and a growing file must not cause an unbounded read.
export async function readSkill(skill: { name: string; filePath: string }): Promise<string> {
  const file = await fs.open(skill.filePath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_SKILL_FILE_BYTES) throw new Error(`Pi skill ${skill.name} exceeds the bounded preload budget.`);
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error(`Pi skill ${skill.name} changed while loading. Retry after /reload.`);
    return bytes.toString('utf8', 0, offset);
  } finally { await file.close(); }
}
