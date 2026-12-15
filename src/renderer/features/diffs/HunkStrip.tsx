import { SkinGlyph } from '../../skins/SkinProvider';
import * as Popover from '@radix-ui/react-popover';
import { Check, MessageSquare, Undo2 } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { GitHunk } from '../../../shared/contracts/ipc';
import { AppTooltip } from '../../components/AppTooltip';
import { RevertAction } from './RevertAction';
import { useReviewDraft } from './useReviewDraft';
import { useUiStore } from '../../stores/uiStore';
import { messageOf, useWorkspaceStore } from '../../stores/workspaceStore';
import { describeDiffRange, type DiffLineRange } from './diffNoteModel';

function rejectionFeedback(path: string, hunk: GitHunk): string {
  return `I rejected this change in ${path} and reverted it:\n\n\`\`\`diff\n${hunk.text}\n\`\`\`\n\nDo not reapply it. Explain what you intended and propose a different approach if the change is still needed.`;
}

interface HunkNotes {
  active: DiffLineRange | null;
  ranges: (hunk: GitHunk) => DiffLineRange[];
  open: (range: DiffLineRange) => void;
}

function HunkNoteMenu({ hunk, active, ranges, open }: HunkNotes & { hunk: GitHunk }) {
  const [show, setShow] = useState(false);
  const picked = useRef(false);
  const pick = (range: DiffLineRange) => { picked.current = true; setShow(false); open(range); };
  const editing = active && ranges(hunk).some((range) => range.side === active.side && range.start <= active.start && range.end >= active.end);
  if (active && !editing) return <span />;
  const choices = show ? ranges(hunk) : [];
  return <Popover.Root open={show} onOpenChange={setShow}>
    <AppTooltip content={editing ? 'Edit local note' : 'Add local note'}>
    <Popover.Trigger className="hunk-action diff-hunk-note" type="button" aria-label={`${editing ? 'Edit local note on' : 'Add local note to'} hunk ${hunk.index + 1}`} disabled={hunk.truncated}>
      <SkinGlyph text="add"><MessageSquare size={14} aria-hidden="true" /></SkinGlyph>
    </Popover.Trigger>
    </AppTooltip>
    <Popover.Portal>
      <Popover.Content className="diff-note-ranges" side="bottom" align="end" sideOffset={4} collisionPadding={10} aria-label="Changed ranges"
        onCloseAutoFocus={(event) => { if (picked.current) { picked.current = false; event.preventDefault(); } }}>
        {editing ? <button className="diff-review-button" type="button" onClick={() => pick(active)}>
          Edit · {describeDiffRange(active)}
        </button> : choices.slice(0, 64).map((range) => <button className="diff-review-button" type="button" key={describeDiffRange(range)} onClick={() => pick(range)}>{describeDiffRange(range)}</button>)}
        {!editing && (choices.length === 0 || choices.length > 64) && <span>{choices.length ? 'More ranges are available in the editor.' : 'No matching ranges. Select changed lines in the editor.'}</span>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

export function HunkStrip({ path, ranges, staged, mixed, notes }: {
  path: string;
  ranges: HunkNotes['ranges'];
  staged: boolean;
  mixed: boolean;
  notes?: Omit<HunkNotes, 'ranges'>;
}) {
  const hunks = useWorkspaceStore((state) => state.hunks);
  const revertHunk = useWorkspaceStore((state) => state.revertHunk);
  const appendReview = useReviewDraft();
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  // The text preview and Git hunks are independent asynchronous reads.
  const mismatch = useMemo(() => hunks?.hunks.some((hunk) => !hunk.truncated && ranges(hunk).length === 0), [hunks, ranges]);
  if (!hunks || hunks.path !== path || !hunks.tracked || hunks.hunks.length === 0) return null;
  if (mismatch) return <div role="alert" className="review-notice">Diff changed. Refresh Git status.</div>;
  const toggleKept = (text: string) => setKept((current) => {
    const next = new Set(current);
    if (!next.delete(text)) next.add(text);
    return next;
  });
  const reject = async (hunk: GitHunk) => {
    if (busy) return;
    setBusy(hunk.header);
    try {
      const receipt = await revertHunk(path, hunk.index, hunk.header, hunk.text, staged);
      if (!receipt) return;
      let retract: (() => void) | void;
      useUiStore.getState().showToast({
        kind: 'success', title: 'Hunk reverted', message: path,
        addReviewToChat: () => { retract = appendReview(rejectionFeedback(path, hunk), receipt.id); },
        undo: async () => { await receipt.restore(); retract?.(); },
      });
    } catch (caught) {
      useUiStore.getState().showToast({ kind: 'error', title: 'Revert failed', message: messageOf(caught) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="hunk-strip" role="list" aria-label="Hunks">
      {hunks.hunks.map((hunk) => {
        const keptHunk = kept.has(hunk.text);
        return (
          <div className="hunk-row" role="listitem" key={hunk.header} data-kept={keptHunk || undefined} data-local-notes={notes ? true : undefined}>
            <code className="hunk-header" title={hunk.text.split('\n').slice(0, 12).join('\n')}>{hunk.header}</code>
            <AppTooltip content={keptHunk ? 'Unmark reviewed' : 'Keep hunk'}>
              <button type="button" className="hunk-action" aria-pressed={keptHunk} aria-label={`Keep hunk ${hunk.index + 1}`} onClick={() => toggleKept(hunk.text)}>
                <SkinGlyph text="ok"><Check size={14} aria-hidden="true" /></SkinGlyph>
              </button>
            </AppTooltip>
            <RevertAction hunk path={path} label={`Reject hunk ${hunk.index + 1}`} disabled={busy !== null || hunk.truncated}
              detail={hunk.truncated ? 'Too large to revert alone.'
                : staged ? 'Revert this staged hunk in the file and index, then draft feedback.'
                  : mixed ? 'Revert this hunk in the working file and draft feedback. Staged edits stay in the index.'
                    : `Revert hunk ${hunk.index + 1} and draft feedback for the agent.`}
              onRevert={() => void reject(hunk)}>
              <SkinGlyph text="undo"><Undo2 size={14} aria-hidden="true" /></SkinGlyph>
            </RevertAction>
            {notes && <HunkNoteMenu hunk={hunk} ranges={ranges} {...notes} />}
          </div>
        );
      })}
    </div>
  );
}
