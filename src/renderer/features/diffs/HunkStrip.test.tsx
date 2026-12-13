import * as Tooltip from '@radix-ui/react-tooltip';
import { render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { hunkRangeFinder } from './diffNoteModel';
import { HunkStrip } from './HunkStrip';

afterEach(() => useWorkspaceStore.setState({ hunks: null }));

it('only offers hunk actions for lines that actually appear in the preview', () => {
  const header = '@@ -1 +1 @@';
  useWorkspaceStore.setState({ hunks: { path: 'hours', tracked: true, hunks: [{
    index: 0, oldStart: 1, newStart: 1, oldLines: 1, newLines: 1, truncated: false, header,
    text: header + '\n-Monday\n+Saturday',
  }] } });
  const strip = (modified: string) => <Tooltip.Provider>
    <HunkStrip path="hours" ranges={hunkRangeFinder('Monday\n', modified)} staged={false} mixed={false} />
  </Tooltip.Provider>;
  const { rerender } = render(strip('Friday\n'));
  expect(screen.getByRole('alert')).toHaveTextContent('Refresh Git status');
  expect(screen.queryByRole('button', { name: /hunk/u })).not.toBeInTheDocument();
  rerender(strip('Saturday\r\n'));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Reject hunk 1' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Keep hunk 1' })).toBeEnabled();
});
