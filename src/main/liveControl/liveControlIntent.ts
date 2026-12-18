import { createHash } from 'node:crypto';
import type { LiveControlFixturePhrase } from '../../shared/contracts/liveControl';

export type LocalIntent = 'scroll-down' | 'scroll-up' | 'wait' | 'continue' | 'pause' | 'cancel' | 'stop' | 'unclear';
export type LiveControlSpeechEnd = 'error' | 'limit' | 'cancelled';
export type LiveControlSpeechUpdate = { state: 'intents'; intents: readonly LocalIntent[] } | { state: LiveControlSpeechEnd };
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

const MAX_INTENTS = 32;
const closingQuote = new Map([['“', '”'], ['‘', '’'], ['«', '»']]);

function fingerprint(text: string): string {
  return createHash('sha256').update(text, 'utf16le').digest('hex');
}

export class LiveControlIntentReader {
  private received = 0;
  private digest = '';
  private cursor = 0;
  private quote: string | null = null;
  private emitted: LocalIntent | undefined;
  private correcting = false;
  private boundary = 0;

  get utteranceEnd(): number { return this.boundary; }

  matches(committed: string): boolean {
    return committed.length === this.received && (!this.received || fingerprint(committed) === this.digest);
  }

  read(committed: string): LocalIntent[] {
    if (committed.length > MAX_LOCAL_COMMITTED_CHARS) return ['pause'];
    if (!this.matches(committed.slice(0, this.received))) throw new Error('Local speech changed a committed prefix.');
    if (committed.length === this.received) return [];
    this.received = committed.length;
    this.digest = fingerprint(committed);
    const actions: LocalIntent[] = [];
    const clauses = /([^.!?;…]*)([.!?;…]+|$)/gu;
    clauses.lastIndex = this.cursor;
    let clause: RegExpExecArray | null;
    while ((clause = clauses.exec(committed)) !== null && clause[0]) {
      const closed = Boolean(clause[2]);
      const text = this.unquoted(clause[1]!.trim().toLowerCase().replace(/\s+/gu, ' '), closed);
      const correction = text.match(/^(?:(.+?)(?:, ?| ))?actually(?:, ?| |$)(.*)$/u);
      let phrase = text;
      if (correction && (!correction[1] || intents.get(correction[1])?.startsWith('scroll-'))) {
        if (!this.correcting) {
          if (actions.length < MAX_INTENTS) actions.push('cancel');
          this.correcting = true;
          this.emitted = undefined;
        }
        phrase = correction[2]!;
      }
      const interrupt = phrase.match(/^(.+), ?(stop|wait|pause|cancel)$/u);
      if (interrupt) {
        const prior = intents.get(interrupt[1]!);
        if (prior && (prior.startsWith('scroll-') || interrupt[2] === 'stop')) phrase = interrupt[2]!;
      }
      const intent = intents.get(phrase);
      if (intent === 'stop' && actions.length >= MAX_INTENTS) return ['stop'];
      if (actions.length < MAX_INTENTS && intent !== this.emitted && intent) {
        actions.push(intent);
        this.emitted = intent;
      } else if (actions.length < MAX_INTENTS && closed && phrase && !this.emitted) actions.push('unclear');
      if (!closed) {
        if (clause[1]!.trim()) this.boundary = 0;
        break;
      }
      this.cursor = clauses.lastIndex;
      this.boundary = !this.quote && phrase && /^[.!?]$/u.test(clause[2]!) ? this.cursor : 0;
      this.emitted = undefined;
      this.correcting = false;
    }
    if (actions.length >= MAX_INTENTS) return actions.includes('stop') ? ['stop'] : ['pause'];
    return actions;
  }

  private unquoted(text: string, closed: boolean): string {
    let quote = this.quote;
    if (quote && text.startsWith(quote)) {
      text = text.slice(1).trimStart();
      quote = null;
    }
    let literal = Boolean(quote);
    for (const [mark] of text.matchAll(/["“”‘`«»]|(?<!\p{L})['’]|['’](?!\p{L})/gu)) {
      literal = true;
      if (!quote) quote = closingQuote.get(mark) ?? mark;
      else if (quote === mark) quote = null;
    }
    if (closed) this.quote = quote;
    return literal ? '' : text;
  }
}
