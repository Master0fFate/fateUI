import { describe, expect, it } from 'vitest';
import { gitCounts } from './gitCounts';

const unknown = { path: 'report', indexStatus: ' ', workTreeStatus: 'M', additions: null, deletions: null, binary: false };
const empty = { additions: 0, deletions: 0, truncated: false };

describe('Git working tree counts', () => {
  it('distinguishes a missing numstat result from a known binary', () => {
    const partial = gitCounts({ ...empty, changes: [unknown] });
    expect(partial.added).toEqual({ text: '+?', label: 'Lines added unknown' });
    expect(partial.removed.text).toBe('−?');
    const binary = gitCounts({ ...empty, changes: [{ ...unknown, binary: true }] });
    expect(binary.added.text).toBe('+0');
    expect(binary.removed.text).toBe('−0');
  });

  it('can exclude deletions for untracked files even without a preview', () => {
    const result = gitCounts({ ...empty, changes: [{ ...unknown, indexStatus: '?', workTreeStatus: '?' }] });
    expect(result.added.text).toBe('+?');
    expect(result.removed.text).toBe('−0');
  });

  it('does not present a partial file list as a complete summary', () => {
    const result = gitCounts({ changes: [{ ...unknown, additions: 1, deletions: 2 }], additions: 1, deletions: 2, truncated: true });
    expect(result.files).toEqual({ text: '1+', label: 'At least 1 changed file' });
    expect(result.added).toEqual({ text: '+1…', label: 'At least 1 line added' });
    expect(result.removed).toEqual({ text: '−2…', label: 'At least 2 lines removed' });
  });
});
