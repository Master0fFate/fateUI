import type { PiEvent } from '../../shared/contracts/ipc';

export const MAX_BUFFERED_STREAM_EVENTS = 256;
export const MAX_BUFFERED_STREAM_CHARACTERS = 512_000;

export function streamPresentationDelay(root: HTMLElement = document.documentElement): number {
  if (root.dataset.holyShitMode === 'true') return 200;
  return root.dataset.performanceMode === 'true' || root.dataset.reduceMotion === 'true' ? 64 : 0;
}

function streamCharacters(event: PiEvent): number | null {
  if (event.type === 'assistant.text' || event.type === 'assistant.reasoning') return event.delta.length;
  if (event.type === 'tool.updated' && !event.provenance && !event.subagentRunIds) return event.output.length;
  if (event.type === 'subagent.event') {
    const child = event.event;
    if (child.type === 'assistant.text' || child.type === 'assistant.reasoning') return child.delta.length;
  }
  return null;
}

/** Only provisional presentation waits; lifecycle and control events drain it in order. */
export class RuntimeEventBuffer {
  private pending: Array<PiEvent | null> = [];
  private readonly pendingTools = new Map<string, number>();
  private characters = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private nextPresentation = 0;

  constructor(
    private readonly apply: (events: PiEvent[]) => void,
    private readonly delay = streamPresentationDelay,
    private readonly isKnownTool: (id: string) => boolean = () => false,
    private readonly minimumIntervalMs = 0,
  ) {}

  enqueue(events: PiEvent[]): void {
    if (!events.length) return;
    // A first token is immediate. Only a burst that arrives sooner than the
    // previous display interval needs a timer. Control events bypass it.
    const delay = this.delay() || (this.nextPresentation ? Math.max(0, this.nextPresentation - performance.now()) : 0);
    // Within a single immediate batch only the newest output snapshot of a
    // known tool can be presented. Reuse the ordered, bounded replacement path
    // without delaying the batch or dropping lifecycle events.
    if ((delay === 0 && (this.pending.length || events.length < 2 || !events.some((event) => event.type === 'tool.updated')))
      || events.some((event) => streamCharacters(event) === null)) {
      this.flush(events);
      return;
    }
    for (const event of events) {
      const last = this.pending.at(-1);
      if (last && (last.cursor !== undefined || event.cursor !== undefined)
        && (last.cursor === undefined || event.cursor === undefined || event.cursor <= last.cursor)) this.flush();
      const size = streamCharacters(event)!;
      if (event.type === 'tool.updated' && this.isKnownTool(event.toolCallId)) {
        const index = this.pendingTools.get(event.toolCallId);
        const previous = index === undefined ? null : this.pending[index];
        if (previous?.type === 'tool.updated'
          && ((previous.cursor === undefined && event.cursor === undefined)
            || (previous.cursor !== undefined && event.cursor !== undefined && event.cursor > previous.cursor))) {
          // Output is a replacement snapshot. Keep its newest position so cursors stay ordered.
          // Reusing the tail also prevents a single hot tool filling the queue
          // with empty slots and resetting the display deadline on every flush.
          if (index === this.pending.length - 1) this.pending.pop();
          else this.pending[index!] = null;
          this.characters -= previous.output.length;
        }
      }
      if (this.pending.length >= MAX_BUFFERED_STREAM_EVENTS || this.characters + size > MAX_BUFFERED_STREAM_CHARACTERS) this.flush();
      if (size >= MAX_BUFFERED_STREAM_CHARACTERS) {
        this.flush([event]);
        continue;
      }
      if (event.type === 'tool.updated' && this.isKnownTool(event.toolCallId)) this.pendingTools.set(event.toolCallId, this.pending.length);
      this.pending.push(event);
      this.characters += size;
    }
    if (delay === 0) this.flush();
    else if (this.pending.length) this.timer ??= setTimeout(() => this.flush(), delay);
  }

  clear(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = [];
    this.pendingTools.clear();
    this.characters = 0;
    this.nextPresentation = 0;
  }

  private flush(tail: PiEvent[] = []): void {
    const events = this.pending.length ? this.pending.filter((event): event is PiEvent => event !== null).concat(tail) : tail;
    this.clear();
    if (!events.length) return;
    if (this.minimumIntervalMs && streamCharacters(events.at(-1)!) !== null) {
      this.nextPresentation = performance.now() + this.minimumIntervalMs;
    }
    this.apply(events);
  }
}
