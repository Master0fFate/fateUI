import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PiEvent } from '../../shared/contracts/ipc';
import { PiEventBatcher } from './PiEventBatcher';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('PiEventBatcher', () => {
  it('coalesces stream deltas and flushes on a bounded cadence', () => {
    vi.useFakeTimers();
    const emitted: PiEvent[][] = [];
    const batcher = new PiEventBatcher((batch) => emitted.push(batch), { intervalMs: 20 });
    batcher.enqueue({ type: 'assistant.text', messageId: 'm', delta: 'a', timestamp: 1 });
    batcher.enqueue({ type: 'assistant.text', messageId: 'm', delta: 'b', timestamp: 2 });
    expect(emitted).toEqual([]);
    vi.advanceTimersByTime(20);
    expect(emitted[0]).toEqual([{ type: 'assistant.text', messageId: 'm', delta: 'ab', timestamp: 2 }]);
  });

  it('coalesces namespaced child deltas without mixing child runs', () => {
    const emitted: PiEvent[][] = [];
    const batcher = new PiEventBatcher((batch) => emitted.push(batch));
    batcher.enqueue({ type: 'subagent.event', runId: 'child-a', timestamp: 1, event: { type: 'assistant.text', messageId: 'm', delta: 'one', timestamp: 1 } });
    batcher.enqueue({ type: 'subagent.event', runId: 'child-a', timestamp: 2, event: { type: 'assistant.text', messageId: 'm', delta: ' two', timestamp: 2 } });
    batcher.enqueue({ type: 'subagent.event', runId: 'child-b', timestamp: 3, event: { type: 'assistant.text', messageId: 'm', delta: 'separate', timestamp: 3 } });
    batcher.flush();

    expect(emitted.flat()).toEqual([
      expect.objectContaining({ type: 'subagent.event', runId: 'child-a', event: expect.objectContaining({ delta: 'one two' }) }),
      expect.objectContaining({ type: 'subagent.event', runId: 'child-b', event: expect.objectContaining({ delta: 'separate' }) }),
    ]);
  });

  it('updates merged stream byte counts incrementally instead of reserializing the growing event', () => {
    const emitted: PiEvent[][] = [];
    const stringify = vi.spyOn(JSON, 'stringify');
    const batcher = new PiEventBatcher((batch) => emitted.push(batch), { maxDeltaLength: 10_000 });
    for (let index = 0; index < 2_000; index += 1) {
      batcher.enqueue({ type: 'assistant.text', messageId: 'm', delta: 'x', timestamp: index });
    }
    batcher.flush();

    expect(emitted).toHaveLength(1);
    expect((emitted[0]?.[0] as { delta?: string }).delta).toHaveLength(2_000);
    expect(stringify.mock.calls.length).toBeLessThanOrEqual(2_005);
  });

  it('updates merged child-stream byte counts without reserializing the growing envelope', () => {
    const emitted: PiEvent[][] = [];
    const stringify = vi.spyOn(JSON, 'stringify');
    const batcher = new PiEventBatcher((batch) => emitted.push(batch), { maxDeltaLength: 10_000 });
    for (let index = 0; index < 2_000; index += 1) {
      batcher.enqueue({
        type: 'subagent.event',
        runId: 'child',
        timestamp: index,
        cursor: index,
        event: { type: 'assistant.text', messageId: 'm', delta: 'x', timestamp: index },
      });
    }
    batcher.flush();

    expect(emitted).toHaveLength(1);
    const child = emitted[0]?.[0];
    expect(child?.type).toBe('subagent.event');
    if (child?.type !== 'subagent.event' || child.event.type !== 'assistant.text') throw new Error('Expected a child assistant stream.');
    expect(child.event.delta).toHaveLength(2_000);
    expect(child.cursor).toBe(1_999);
    expect(stringify.mock.calls.length).toBeLessThanOrEqual(2_005);
  });

  describe('provisional tool output', () => {
    const start: PiEvent = { type: 'tool.started', name: 'bash', input: '{}', toolCallId: 'cmd', timestamp: 0, cursor: 0 };
    const update = (cursor: number, output = String(cursor)) => ({
      type: 'tool.updated' as const, toolCallId: 'cmd', output, timestamp: cursor, cursor,
    });

    it('measures only the latest plain snapshot in a burst and keeps the first paint deadline', () => {
      vi.useFakeTimers();
      const emitted: PiEvent[][] = [];
      const batcher = new PiEventBatcher((batch) => emitted.push(batch));
      const stringify = vi.spyOn(JSON, 'stringify');
      const first = Object.freeze(update(1, 'first'));
      batcher.enqueueMany([start, first]);
      vi.advanceTimersByTime(31);
      for (let i = 2; i <= 1_000; i++) batcher.enqueue(update(i, String(i).padEnd(64_000, 'x')));
      const latest = update(1_001, 'final preview');
      batcher.enqueue(latest);
      expect(emitted).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(stringify.mock.calls.filter(([event]) => event?.type === 'tool.updated')).toHaveLength(1);
      expect(emitted).toEqual([[start, latest]]);
      expect(first.output).toBe('first');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('preserves the original start position of unknown tools, completion, and intervening events', () => {
      const emitted: PiEvent[] = [];
      const batcher = new PiEventBatcher((batch) => emitted.push(...batch));
      const other = { ...update(4), toolCallId: 'other' };
      const text: PiEvent = { type: 'assistant.text', messageId: 'm', timestamp: 6, cursor: 6, delta: 'hello' };
      const end: PiEvent = { type: 'tool.completed', toolCallId: 'cmd', name: 'bash', output: 'done', error: false, timestamp: 10, cursor: 10 };
      batcher.enqueueMany([update(1), update(2), update(3), other, update(5), text, update(7), update(8), update(9), end]);
      batcher.dispose();
      expect(emitted).toEqual([update(1), update(3), other, update(5), text, update(7), update(9), end]);
    });

    it('keeps tool ownership, file provenance, child updates and cursor barriers intact', () => {
      const emitted: PiEvent[] = [];
      const batcher = new PiEventBatcher((batch) => emitted.push(...batch));
      const events: PiEvent[] = [
        start, update(1), { ...update(2), subagentRunIds: ['review'] },
        { ...update(3), provenance: { actor: { kind: 'root' }, affectedPaths: [{ operation: 'read', path: 'a.md' }] } },
        update(4), update(6), update(5), { ...update(7), timestamp: 2 }, update(7),
        { type: 'tool.updated', output: 'no cursor', toolCallId: 'cmd', timestamp: 8 }, update(9),
        { type: 'subagent.event', runId: 'child-a', event: update(1), timestamp: 10, cursor: 10 },
        { type: 'subagent.event', runId: 'child-a', event: update(2), timestamp: 11, cursor: 11 },
      ];
      batcher.enqueueMany(events);
      batcher.flush();
      expect(emitted).toEqual(events);
    });

    it('drops deferred output at session boundaries and delivers pending output once on disposal', () => {
      vi.useFakeTimers();
      const emitted: PiEvent[] = [];
      const batcher = new PiEventBatcher((batch) => emitted.push(...batch));
      batcher.enqueueMany([start, update(1), update(2)]);
      batcher.clear();
      batcher.enqueueMany([start, update(3), update(4)]);
      batcher.dispose();
      batcher.enqueue(update(5));
      vi.advanceTimersByTime(100);
      expect(emitted).toEqual([start, update(4)]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('still reports oversized previews and splits the latest UTF-8 payload at byte boundaries', () => {
      const emitted: PiEvent[][] = [];
      const batcher = new PiEventBatcher((batch) => emitted.push(batch), { maxBatchBytes: 64_000, maxEventBytes: 400_000 });
      const begin = { ...start, input: 'x'.repeat(62_000) };
      const latest = update(2, '開'.repeat(1_000));
      batcher.enqueueMany([begin, update(1), latest, update(3, '\u0000'.repeat(70_000)), update(4)]);
      batcher.flush();
      expect(emitted[0]).toEqual([begin]);
      expect(emitted.flat()).toEqual([begin, latest, expect.objectContaining({ type: 'error', cursor: 3 }), update(4)]);
      expect(emitted.every((batch) => Buffer.byteLength(JSON.stringify(batch)) <= 64_000)).toBe(true);
    });
  });

  it('never emits more than 100 events in one IPC batch', () => {
    const emitted: PiEvent[][] = [];
    const batcher = new PiEventBatcher((batch) => emitted.push(batch), { maxBatchSize: 100 });
    for (let index = 0; index < 250; index++) batcher.enqueue({ type: 'run.started', runId: String(index), timestamp: index });
    batcher.flush();
    expect(emitted.flat()).toHaveLength(250);
    expect(Math.max(...emitted.map((batch) => batch.length))).toBeLessThanOrEqual(100);
  });

  it('replaces an event that exceeds the absolute transport ceiling with a bounded error', () => {
    const emitted: PiEvent[][] = [];
    const batcher = new PiEventBatcher((batch) => emitted.push(batch), { maxBatchBytes: 64_000, maxEventBytes: 64_000 });
    batcher.enqueue({ type: 'tool.updated', toolCallId: 'oversized', output: 'x'.repeat(100_000), timestamp: 1 });
    batcher.flush();
    expect(emitted.flat()).toEqual([expect.objectContaining({ type: 'error', error: expect.objectContaining({ code: 'PI_RUNTIME_ERROR' }) })]);
    expect(Buffer.byteLength(JSON.stringify(emitted[0]), 'utf8')).toBeLessThan(64_000);
  });

  it('bounds serialized IPC batches even when tool outputs are individually large', () => {
    const emitted: PiEvent[][] = [];
    const maximum = 130_000;
    const batcher = new PiEventBatcher((batch) => emitted.push(batch), { maxBatchBytes: maximum });
    for (let index = 0; index < 8; index++) {
      batcher.enqueue({ type: 'tool.updated', toolCallId: `tool-${index}`, output: 'x'.repeat(60_000), timestamp: index });
    }
    batcher.flush();
    expect(emitted.flat()).toHaveLength(8);
    expect(emitted.every((batch) => Buffer.byteLength(JSON.stringify(batch), 'utf8') <= maximum + 2)).toBe(true);
  });
});
