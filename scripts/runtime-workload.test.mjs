import { performance } from 'node:perf_hooks';
import { expect, it } from 'vitest';
import { RuntimeEventBuffer } from '../src/renderer/lib/RuntimeEventBuffer';
import { useRuntimeStore, selectHasConversationDetails } from '../src/renderer/stores/runtimeStore';

// Compare medians on the same host. CI asserts output and operation counts only.
const profile = process.env.FATE_PROFILE_RUNTIME === '1';
const messages = Array.from({ length: 4_800 }, (_, n) =>
  ({ id: 'm' + n, role: n % 2 ? 'assistant' : 'user', text: 'Opening hours revision ' + n, timestamp: n + 1 }));

function runWorkload(iteration) {
  const { setRuntime, applyEvents } = useRuntimeStore.getState();
  setRuntime({
    status: 'ready', project: { path: '/shop', name: 'shop', trusted: true }, sessionId: 'hours-' + iteration,
    sessionFile: null, streaming: true, model: null, models: [], thinkingLevel: 'medium',
    messages, commands: [], error: null, eventCursor: 0,
  });
  const buffer = new RuntimeEventBuffer(applyEvents, () => 0, (id) => Boolean(useRuntimeStore.getState().toolsById[id]));
  let cursor = 0;
  const next = (event) => ({ ...event, timestamp: 5_000 + ++cursor, cursor });
  const text = (delta) => next({ type: 'assistant.text', messageId: 'summary', delta });
  buffer.enqueue([
    next({ type: 'tool.started', toolCallId: 'check', name: 'test', input: '{}' }),
    text('Reviewing the changes. '),
  ]);
  // Batches of 50 deltas interleaved with 5 replacement log snapshots.
  const log = 'checked\n'.repeat(7_500);
  const batches = Array.from({ length: 320 }, (_, batch) =>
    Array.from({ length: 5 }, (_, i) => [
      ...Array.from({ length: 10 }, (_, j) => text('change-' + (50 * batch + 10 * i + j) + ' ')),
      next({ type: 'tool.updated', toolCallId: 'check', output: log + (batch * 5 + i) }),
    ]).flat());
  const before = useRuntimeStore.getState();
  expect(before.sequence).toBe(2);
  const started = performance.now();
  let visible = 0;
  for (const events of batches) {
    buffer.enqueue(events);
    if (selectHasConversationDetails(useRuntimeStore.getState())) visible++;
  }
  const elapsedMs = performance.now() - started;
  const state = useRuntimeStore.getState();
  const checks = 2_000;
  const selectorStart = performance.now();
  let hits = 0;
  for (let i = 0; i < checks; i++) if (selectHasConversationDetails(state)) hits++;
  const selectorMs = performance.now() - selectorStart;
  expect(hits).toBe(checks);
  expect(visible).toBe(batches.length);
  expect(state.visibleTimelineOrder).toBe(before.visibleTimelineOrder);
  expect(state.visibleTimelineOrder).toHaveLength(messages.length + 2);
  expect(state.sequence).toBe(cursor);
  expect(state.toolsById.check.output).toBe(log + '1599');
  expect(state.messagesById.summary.text).toHaveLength(64_000);
  expect(state.messagesById.summary.text).toMatch(/^Reviewing the changes.*change-0 .*live text truncated.*change-15999 $/su);
  return { elapsedMs, selectorMs, checks };
}

it('retains the transcript and newest live output under mixed, ordered bursts', () => {
  runWorkload(0);
  if (!profile) return;
  const runs = Array.from({ length: 7 }, (_, index) => runWorkload(index + 1));
  const median = (key) => runs.map((r) => r[key]).sort((a, b) => a - b)[Math.floor(runs.length / 2)];
  process.stdout.write('FATE_RUNTIME_PROFILE ' + JSON.stringify({
    messages: messages.length, deltas: 16_000, snapshots: 1_600, checks: runs[0].checks,
    elapsedMs: median('elapsedMs'), selectorMs: median('selectorMs'), runs,
  }) + '\n');
}, 60_000);
