import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useRef, useState, type ReactNode } from 'react';
import { AppTooltip } from '../../components/AppTooltip';

/** Use one click when the change can be restored. Protect irreversible deletes. */
export function RevertAction({ label, path, disabled, detail, reversible, hunk, onRevert, children }: {
  label: string;
  path: string;
  disabled: boolean;
  detail: string;
  hunk?: boolean;
  reversible?: boolean;
  onRevert: () => void;
  children: ReactNode;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      <AppTooltip content={disabled && hunk ? detail : label} wrapTrigger>
        <button ref={trigger} type="button" className={hunk ? 'hunk-action' : undefined} aria-label={label}
          disabled={disabled} onClick={() => reversible || hunk ? onRevert() : setConfirm(true)}>
          {children}
        </button>
      </AppTooltip>
      {confirm && <ConfirmDialog title="Discard file changes?"
        message={<><bdi>{path}</bdi><br />{detail}</>} confirmLabel="Discard changes"
        confirmDisabled={disabled} returnFocusTo={trigger.current} onCancel={() => setConfirm(false)}
        onConfirm={() => { setConfirm(false); onRevert(); }} />}
    </>
  );
}
