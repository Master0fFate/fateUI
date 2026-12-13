import type { GitStatus } from '../../../shared/contracts/ipc';

type StatusCounts = Pick<GitStatus, 'changes' | 'additions' | 'deletions' | 'truncated'>;

/** Git only previews a bounded number of untracked files. Missing stats on
 * text files are unknown, while binary files do not contribute text lines. */
export function gitCounts(status: StatusCounts | null) {
  const { changes = [], additions = 0, deletions = 0, truncated = false } = status ?? {};
  const missingAdded = truncated || changes.some((change) => !change.binary && change.additions == null);
  const missingRemoved = truncated || changes.some((change) => !change.binary && change.deletions == null
    && !(change.indexStatus === '?' && change.workTreeStatus === '?'));
  const lines = (count: number, partial: boolean, direction: 'added' | 'removed') => {
    const sign = direction === 'added' ? '+' : '−';
    const value = partial && !count ? '?' : `${count}${partial ? '…' : ''}`;
    const label = partial && !count ? `Lines ${direction} unknown`
      : `${partial ? 'At least ' : ''}${count} line${count === 1 ? '' : 's'} ${direction}`;
    return { text: sign + value, label };
  };
  const files = {
    text: `${changes.length}${truncated ? '+' : ''}`,
    label: `${truncated ? 'At least ' : ''}${changes.length} changed file${changes.length === 1 ? '' : 's'}`,
  };
  return { files, added: lines(additions, missingAdded, 'added'), removed: lines(deletions, missingRemoved, 'removed') };
}
