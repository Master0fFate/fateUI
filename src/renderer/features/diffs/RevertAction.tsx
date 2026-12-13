import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useRef, useState, type ReactNode } from 'react';
import { AppTooltip } from '../../components/AppTooltip';

/** Git can remove an untracked file entirely. Default to keeping the edit. */
export function RevertAction({ label, path, disabled, detail, hunk, onRevert, children }: {
  label: string;
  path: string;
  disabled: boolean;
  detail: string;
  hunk?: boolean;
  onRevert: () => void;
  children: ReactNode;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <AppTooltip content={disabled && hunk ? detail : label} wrapTrigger>
        <button ref={trigger} type="button" className={hunk ? 'hunk-action' : undefined} aria-label={label}
          disabled={disabled} onClick={() => setConfirm(true)}>
          {children}
        </button>
      </AppTooltip>
      {confirm && <ConfirmDialog title={hunk ? 'Revert hunk?' : 'Discard file changes?'}
        message={<><bdi>{path}</bdi><br />{detail}</>} confirmLabel={hunk ? 'Revert hunk' : 'Discard changes'}
        confirmDisabled={disabled} returnFocusTo={trigger.current} onCancel={() => setConfirm(false)}
        onConfirm={() => { setConfirm(false); onRevert(); }} />}
    </>
  );
}
