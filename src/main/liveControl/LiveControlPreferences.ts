import { randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { defaultLiveControlPreferences, liveControlPreferencesSchema, type LiveControlPreferences } from '../../shared/contracts/liveControl';

const storedPreferences = liveControlPreferencesSchema.extend({
  pushToTalkQuickCommands: liveControlPreferencesSchema.shape.pushToTalkQuickCommands.default(defaultLiveControlPreferences.pushToTalkQuickCommands),
});

export class LiveControlPreferenceStore {
  private write: Promise<void> = Promise.resolve();
  private loaded: Promise<void> | undefined;
  private preferences = defaultLiveControlPreferences;
  private failed = false;

  constructor(private readonly file: string) {}

  get value(): LiveControlPreferences { return this.preferences; }
  get issue(): string | null { return this.failed ? 'Live Control preferences are unreadable. Restore the preview settings file and restart.' : null; }

  load(): Promise<void> {
    this.loaded ??= this.read().catch(() => { this.failed = true; });
    return this.loaded;
  }

  private async read(): Promise<void> {
    const stat = await fs.lstat(this.file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (!stat) return;
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096) throw new Error('Invalid Live Control preferences file.');
    const input = await fs.open(this.file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const current = await input.stat();
      if (current.dev !== stat.dev || current.ino !== stat.ino || !current.isFile() || current.nlink !== 1) throw new Error('Live Control preferences changed.');
      const bytes = Buffer.alloc(4097);
      const { bytesRead } = await input.read(bytes);
      if (bytesRead > 4096) throw new Error('Live Control preferences are too large.');
      this.preferences = storedPreferences.parse(JSON.parse(bytes.subarray(0, bytesRead).toString('utf8')));
    } finally { await input.close(); }
  }

  patch(values: { [K in keyof LiveControlPreferences]?: LiveControlPreferences[K] | undefined }, valid: () => boolean): Promise<void> {
    const result = this.write.then(async () => {
      await this.load();
      if (this.issue) throw new Error(this.issue);
      if (!valid()) throw new Error('The Live Control window or host changed.');
      const defined = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
      const next = liveControlPreferencesSchema.parse({ ...this.preferences, ...defined });
      if (!next.rememberPosition) next.position = null;
      if (JSON.stringify(this.preferences) === JSON.stringify(next)) return;
      const temporary = `${this.file}.${randomUUID()}.tmp`;
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      try {
        await fs.writeFile(temporary, `${JSON.stringify(next)}\n`, { flag: 'wx', mode: 0o600 });
        if (!valid()) throw new Error('The Live Control window or host changed.');
        await fs.rename(temporary, this.file);
        this.preferences = next;
      } catch (error) {
        await fs.rm(temporary, { force: true }).catch(() => undefined);
        throw error;
      }
    });
    this.write = result.catch(() => undefined);
    return result;
  }

  flush(): Promise<void> { return this.write; }
}
