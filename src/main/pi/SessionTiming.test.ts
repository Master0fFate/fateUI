import { describe, expect, it } from 'vitest';
import { ACTIVE_COMPACTION, recordedTurnMs, sessionTimingFromBranch, updateSessionTiming } from './SessionTiming';

describe('session work time', () => {
  it('counts parent and child work once and excludes idle time', () => {
    const start = updateSessionTiming(sessionTimingFromBranch([]), true, 10);
    expect(updateSessionTiming(start, true, 50)).toBe(start);
    const idle = updateSessionTiming(start, false, 1_010);
    expect(updateSessionTiming(idle, false, 20_000)).toBe(idle);
    const next = updateSessionTiming(idle, true, 50_000);
    expect(updateSessionTiming(next, false, 60_000)).toEqual({ elapsedMs: 11_000, startedAt: null });
    expect(updateSessionTiming(next, false, 10).elapsedMs).toBe(1_000);
  });

  it('settles on the same timestamps as a reopened session without reading old turns', () => {
    const records = new Map([
      ['start', { type: 'custom_message', customType: 'fate-persistence-continuation', parentId: 'old', timestamp: new Date(10_000).toISOString() }],
      ['tool', { type: 'message', parentId: 'start', timestamp: new Date(12_000).toISOString(), message: { role: 'assistant', stopReason: 'toolUse' } }],
      ['result', { type: 'message', parentId: 'tool', timestamp: new Date(14_000).toISOString(), message: { role: 'toolResult' } }],
      ['reply', { type: 'message', parentId: 'result', timestamp: new Date(15_000).toISOString(), message: { role: 'assistant', stopReason: 'stop' } }],
    ]);
    const requested: string[] = [];
    const stored = recordedTurnMs({
      getLeafId: () => 'reply',
      getEntry(id) { requested.push(id); return records.get(id); },
    }, 'old');
    expect(requested).toEqual(['reply', 'result', 'tool', 'start']);
    expect(stored).toBe(5000);
    expect(stored).toBe(sessionTimingFromBranch([...records.values()]).elapsedMs);
  });

  it('keeps automatic summary time once across settlement and reopening without counting manual or idle gaps', () => {
    const at = (ms: number) => new Date(ms).toISOString();
    const records = new Map<string, Parameters<typeof sessionTimingFromBranch>[0][number] & { parentId: string }>([
      ['start', { parentId: 'old', type: 'message', timestamp: at(1_000), message: { role: 'user' } }],
      ['reply', { parentId: 'start', type: 'message', timestamp: at(2_000), message: { role: 'assistant', stopReason: 'stop' } }],
      ['summary', { parentId: 'reply', type: 'compaction', timestamp: at(371_990) }],
      ['elapsed', { parentId: 'summary', type: 'custom', customType: ACTIVE_COMPACTION, timestamp: at(372_000), data: { startedAt: 1_000 } }],
    ]);
    const journal = { getLeafId: () => 'elapsed', getEntry: (id: string) => records.get(id) };
    expect(recordedTurnMs(journal, 'old')).toBe(371_000);
    const tail = records.get('elapsed')!;
    expect(sessionTimingFromBranch([
      ...records.values(), tail,
      { ...tail, data: { startedAt: 'invalid' } },
      { ...tail, data: { startedAt: 400_000 } },
      { ...tail, timestamp: at(400_000), customType: 'unrelated' },
      { type: 'compaction', timestamp: at(9_000_000) },
      { type: 'message', timestamp: at(9_100_000), message: { role: 'user' } },
      { type: 'message', timestamp: at(9_110_000), message: { role: 'assistant' } },
    ])).toEqual({ elapsedMs: 381_000, startedAt: null });
  });

  it('does not count the same work twice when a retry overlaps compaction', () => {
    const events = [
      { type: 'message', timestamp: new Date(100).toISOString(), message: { role: 'user' } },
      { type: 'message', timestamp: new Date(300).toISOString(), message: { role: 'assistant', stopReason: 'toolUse' } },
      { type: 'custom', customType: ACTIVE_COMPACTION, timestamp: new Date(500).toISOString(), data: { startedAt: 290 } },
      { type: 'message', timestamp: new Date(600).toISOString(), message: { role: 'assistant', timestamp: 450, stopReason: 'stop' } },
    ];
    expect(sessionTimingFromBranch(events).elapsedMs).toBe(500);
  });

  it('keeps the live interval when the branch changes or a turn has no reply', () => {
    for (const parentId of [null, 'old', 'new', 'missing']) {
      const journal = { getLeafId: () => 'new', getEntry: (id: string) =>
        id === 'new' ? { parentId, type: 'message', message: { role: 'user' } } : undefined };
      expect(recordedTurnMs(journal, 'old')).toBeNull();
    }
  });

  it('restores recorded turns and hidden continuations without time away or an unfinished tail', () => {
    const entry = (role: string, timestamp: number, stopReason?: string) =>
      ({ type: 'message', timestamp: new Date(timestamp).toISOString(), message: { role, timestamp, stopReason } });
    const branch = [
      entry('user', 1_000), entry('assistant', 4_000, 'toolUse'), entry('toolResult', 10_000), entry('assistant', 12_000, 'stop'),
      { type: 'custom_message', customType: 'fate-persistence-continuation', timestamp: new Date(15_000).toISOString() },
      entry('assistant', 23_000, 'stop'),
      entry('user', 700_000), entry('assistant', 701_000, 'stop'), entry('user', 800_000),
    ];
    expect(sessionTimingFromBranch(branch)).toEqual({ elapsedMs: 20_000, startedAt: null });
    expect(sessionTimingFromBranch([{ type: 'message', message: { role: 'assistant', timestamp: 100, durationMs: 500 } }]).elapsedMs).toBe(500);
    expect(sessionTimingFromBranch([{ type: 'message', message: { role: 'assistant', timestamp: NaN } }]).elapsedMs).toBe(0);
  });
});
