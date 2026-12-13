import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';

/**
 * Trimming to exactly the ceiling forces a full rewrite on the very next row.
 * Leave 1/64 of the exhausted budget free. Small row limits stay exact.
 */
export function retentionTarget(limit: number, exhausted: boolean): number {
  return exhausted ? limit - Math.floor(limit / 64) : limit;
}

/** Replace a full ledger only after the new private file has closed successfully. */
export async function replaceLedger(file: string, text: string): Promise<void> {
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, text, { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, file);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
