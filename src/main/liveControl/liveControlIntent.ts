import type { LiveControlFixturePhrase } from '../../shared/contracts/liveControl';

export type LocalIntent = 'scroll-down' | 'scroll-up' | 'wait' | 'continue' | 'pause' | 'cancel' | 'stop' | 'unclear';

const intents = new Map<string, LocalIntent>([
  ['scroll down', 'scroll-down'], ['scroll up', 'scroll-up'],
  ['please scroll down', 'scroll-down'], ['please scroll up', 'scroll-up'],
  ['wait', 'wait'], ['continue', 'continue'], ['pause', 'pause'], ['cancel', 'cancel'], ['stop', 'stop'],
]);

export const fixtureSpeech: Readonly<Record<LiveControlFixturePhrase, string>> = {
  'scroll-down': 'scroll down',
  'scroll-up': 'scroll up',
  'repeat-partial': 'scroll down',
  wait: 'wait',
  continue: 'continue',
  cancel: 'cancel',
  stop: 'stop',
  unclear: 'check the other one',
};

export class LiveControlIntentReader {
  private prefix = '';
  private consumed = false;
  private correctionPending = false;

  read(committed: string): LocalIntent | null {
    if (committed.length > 1024) return null;
    const text = committed.toLowerCase().trim().replace(/\s+/gu, ' ');
    if (!text || text === this.prefix || !text.startsWith(this.prefix)) return null;
    const appended = text.slice(this.prefix.length);
    const next = appended.replace(/^[\s.!?;]+/u, '');
    const separates = /^[.!?;]/u.test(appended.trimStart()) || /[.!?;]$/u.test(this.prefix);
    const correction = next.replace(/^,\s*/u, '').match(/^actually(?:,\s*|\s+|$)(.*)$/u);
    if (this.consumed && !separates && !correction && !this.correctionPending) return null;
    const candidate = (correction?.[1] ?? (this.consumed ? next : text))
      .replace(/[.!?;]+$/u, '').trim();
    const intent = intents.get(candidate);
    if (!intent && !correction && !/[.!?;]$/u.test(text)) return null;
    this.prefix = text;
    this.consumed = true;
    this.correctionPending = Boolean(correction && !candidate);
    return intent ?? (this.correctionPending ? 'cancel' : 'unclear');
  }
}
