import type { PiEvent } from '../../shared/contracts/ipc';

export interface PiEventBatcherOptions {
  intervalMs?: number;
  maxBatchSize?: number;
  maxBatchBytes?: number;
  maxDeltaLength?: number;
  maxEventBytes?: number;
}

/** Batches high-frequency stream deltas while keeping both memory and IPC payloads bounded. */
export class PiEventBatcher {
  private readonly intervalMs: number;
  private readonly maxBatchSize: number;
  private readonly maxBatchBytes: number;
  private readonly maxDeltaLength: number;
  private readonly maxEventBytes: number;
  private pending: PiEvent[] = [];
  private pendingBytes = 0;
  private preview: Extract<PiEvent, { type: 'tool.updated' }> | undefined;
  private readonly eventBytes = new WeakMap<PiEvent, number>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(private readonly emit: (events: PiEvent[]) => void, options: PiEventBatcherOptions = {}) {
    this.intervalMs = Math.max(1, options.intervalMs ?? 32);
    this.maxBatchSize = Math.min(100, Math.max(1, options.maxBatchSize ?? 100));
    this.maxBatchBytes = Math.max(64_000, options.maxBatchBytes ?? 256_000);
    this.maxDeltaLength = Math.min(32_000, Math.max(256, options.maxDeltaLength ?? 32_000));
    this.maxEventBytes = Math.max(this.maxBatchBytes, options.maxEventBytes ?? 32 * 1024 * 1024);
  }

  enqueue(event: PiEvent): void {
    if (this.disposed) return;
    if (event.type === 'tool.updated' && this.canDeferPreview(event)) {
      // The preceding start/first update already armed the timer. Never move
      // its deadline or mutate the copy delivered to scoped subscribers.
      this.preview = event;
      return;
    }
    this.appendPreview();
    this.append(event);
  }

  private canDeferPreview(event: Extract<PiEvent, { type: 'tool.updated' }>): boolean {
    const previous = this.preview ?? this.pending.at(-1);
    if (!previous || (previous.type !== 'tool.started' && previous.type !== 'tool.updated')
      || previous.toolCallId !== event.toolCallId || event.timestamp < previous.timestamp
      || previous.provenance || previous.subagentRunIds || event.provenance || event.subagentRunIds) return false;
    if (previous.cursor !== undefined || event.cursor !== undefined) {
      if (previous.cursor === undefined || event.cursor === undefined || event.cursor <= previous.cursor) return false;
    }
    // Only defer one plain snapshot. The two strings can expand to at most
    // six JSON bytes per UTF-16 code unit. Leave room for keys and numbers.
    // An update that might exceed the ceiling always takes the measured path.
    return 200 + 6 * (event.toolCallId.length + event.output.length) <= this.maxEventBytes;
  }

  private appendPreview(): void {
    const event = this.preview;
    if (!event) return;
    this.preview = undefined;
    this.append(event);
  }

  private append(event: PiEvent): void {
    if (this.mergeDelta(event)) {
      if (this.pendingBytes >= this.maxBatchBytes) this.drain();
      else this.schedule();
      return;
    }

    let eventBytes = this.measure(event);
    if (eventBytes > this.maxEventBytes) {
      event = {
        type: 'error',
        error: { code: 'PI_RUNTIME_ERROR', message: 'A Pi update exceeded Fate UI’s bounded transport limit. Refresh the session to resynchronize.', retryable: true },
        timestamp: event.timestamp,
        ...(event.cursor === undefined ? {} : { cursor: event.cursor }),
      };
      eventBytes = this.measure(event);
    }
    if (this.pending.length > 0 && this.pendingBytes + eventBytes > this.maxBatchBytes) this.drain();
    this.pending.push(event);
    this.eventBytes.set(event, eventBytes);
    this.pendingBytes += eventBytes;
    if (this.pending.length >= this.maxBatchSize || this.pendingBytes >= this.maxBatchBytes) this.drain();
    else this.schedule();
  }

  enqueueMany(events: readonly PiEvent[]): void {
    for (const event of events) this.enqueue(event);
  }

  flush(): void {
    this.appendPreview();
    this.drain();
  }

  private drain(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    while (this.pending.length > 0) {
      const batch: PiEvent[] = [];
      let batchBytes = 0;
      while (this.pending.length > 0 && batch.length < this.maxBatchSize) {
        const next = this.pending[0]!;
        const nextBytes = this.eventBytes.get(next) ?? this.measure(next);
        if (batch.length > 0 && batchBytes + nextBytes > this.maxBatchBytes) break;
        batch.push(this.pending.shift()!);
        this.eventBytes.delete(next);
        batchBytes += nextBytes;
        this.pendingBytes -= nextBytes;
      }
      this.emit(batch);
    }
    this.pendingBytes = 0;
  }

  /** Drop queued events without emitting them (used at session generation boundaries). */
  clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = [];
    this.preview = undefined;
    this.pendingBytes = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.flush();
    this.disposed = true;
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => this.flush(), this.intervalMs);
  }

  private mergeDelta(event: PiEvent): boolean {
    if (event.type === 'subagent.event' && (event.event.type === 'assistant.text' || event.event.type === 'assistant.reasoning')) {
      const previous = this.pending.at(-1);
      if (
        !previous
        || previous.type !== 'subagent.event'
        || previous.runId !== event.runId
        || previous.event.type !== event.event.type
        || previous.event.messageId !== event.event.messageId
        || previous.event.delta.length + event.event.delta.length > this.maxDeltaLength
      ) return false;
      const before = this.eventBytes.get(previous) ?? this.measure(previous);
      const deltaBytes = Buffer.byteLength(JSON.stringify(event.event.delta), 'utf8') - 2;
      const childTimestampBytes = String(event.event.timestamp).length - String(previous.event.timestamp).length;
      const timestampBytes = String(event.timestamp).length - String(previous.timestamp).length;
      const cursorBytes = event.cursor === undefined
        ? 0
        : previous.cursor === undefined
          ? `,"cursor":${event.cursor}`.length
          : String(event.cursor).length - String(previous.cursor).length;
      previous.event.delta += event.event.delta;
      previous.event.timestamp = event.event.timestamp;
      previous.timestamp = event.timestamp;
      if (event.cursor !== undefined) previous.cursor = event.cursor;
      const after = before + deltaBytes + childTimestampBytes + timestampBytes + cursorBytes;
      this.eventBytes.set(previous, after);
      this.pendingBytes += after - before;
      return true;
    }
    if (event.type !== 'assistant.text' && event.type !== 'assistant.reasoning') return false;
    const previous = this.pending.at(-1);
    if (!previous || previous.type !== event.type || previous.messageId !== event.messageId) return false;
    if (previous.delta.length + event.delta.length > this.maxDeltaLength) return false;
    const before = this.eventBytes.get(previous) ?? this.measure(previous);
    const deltaBytes = Buffer.byteLength(JSON.stringify(event.delta), 'utf8') - 2;
    const timestampBytes = String(event.timestamp).length - String(previous.timestamp).length;
    const cursorBytes = event.cursor === undefined
      ? 0
      : previous.cursor === undefined
        ? `,"cursor":${event.cursor}`.length
        : String(event.cursor).length - String(previous.cursor).length;
    previous.delta += event.delta;
    previous.timestamp = event.timestamp;
    if (event.cursor !== undefined) previous.cursor = event.cursor;
    const after = before + deltaBytes + timestampBytes + cursorBytes;
    this.eventBytes.set(previous, after);
    this.pendingBytes += after - before;
    return true;
  }

  private measure(event: PiEvent): number {
    return Buffer.byteLength(JSON.stringify(event), 'utf8');
  }
}
