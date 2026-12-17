import type { LiveControlFixturePhrase } from '../../shared/contracts/liveControl';

export type LocalIntent = 'scroll-down' | 'scroll-up' | 'wait' | 'continue' | 'pause' | 'cancel' | 'stop' | 'unclear';
export const MAX_LOCAL_COMMITTED_CHARS = 12_000;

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

const correctionPattern = /^actually(?:,\s*|\s+|$)(.*)$/u;

export class LiveControlIntentReader {
  private prefix = '';
  private openClause = false;
  private awaitingCorrection = false;
  private quoted = false;

  read(committed: string): LocalIntent[] {
    if (committed.length > MAX_LOCAL_COMMITTED_CHARS) return ['pause'];
    const text = committed.toLowerCase().trim().replace(/\s+/gu, ' ');
    if (!text || text === this.prefix || !text.startsWith(this.prefix)) return [];
    let cursor = this.prefix.length;
    if (this.openClause && !this.awaitingCorrection && !/^\s*,?\s*actually\b/u.test(text.slice(cursor))) {
      const boundary = /[.!?;]+/gu;
      boundary.lastIndex = cursor;
      const end = boundary.exec(text);
      if (!end) return [];
      cursor = boundary.lastIndex;
    }
    const actions: LocalIntent[] = [];
    const clauses = /([^.!?;]*)([.!?;]+|$)/gu;
    clauses.lastIndex = cursor;
    let clause: RegExpExecArray | null;
    while ((clause = clauses.exec(text)) !== null && clause[0]) {
      const raw = clause[1]!.trim();
      const closed = Boolean(clause[2]);
      const correction = raw.replace(/^,\s*/u, '').match(correctionPattern);
      const intent = intents.get(correction?.[1] ?? raw);
      if (!closed && !intent && !correction) break;
      const quoteCount = raw.match(/["“”]/gu)?.length ?? 0;
      const literal = this.quoted || quoteCount > 0;
      this.quoted = Boolean((Number(this.quoted) + quoteCount) % 2);
      if (!literal && correction && !this.awaitingCorrection) actions.push('cancel');
      if (!literal && intent) actions.push(intent);
      else if (raw && !correction) actions.push('unclear');
      this.awaitingCorrection = !literal && Boolean(correction && !correction[1]);
      this.openClause = !closed;
      this.prefix = text.slice(0, clauses.lastIndex);
      if (actions.length >= 32) return ['pause'];
    }
    return actions;
  }
}
