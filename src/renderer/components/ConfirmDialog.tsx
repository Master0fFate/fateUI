import * as Dialog from '@radix-ui/react-dialog';
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { restoreTriggerFocus } from './AppTooltip';
import { useSkinComponents } from '../skins/SkinProvider';

interface ConfirmDialogProps {
  title: string;
  message: ReactNode;
  cancelLabel?: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  busy?: boolean;
  confirmDisabled?: boolean;
  error?: string | null;
  returnFocusTo?: HTMLElement | null;
  fallbackFocusTo?: HTMLElement | null | (() => HTMLElement | null);
}

export function ConfirmDialog({ title, message, confirmLabel, cancelLabel = 'Cancel', onConfirm, onCancel, busy = false, confirmDisabled = false, error, returnFocusTo, fallbackFocusTo }: ConfirmDialogProps) {
  const { ActionContent } = useSkinComponents();
  const content = useRef<HTMLDivElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const fallbackFocus = useRef<ConfirmDialogProps['fallbackFocusTo']>(null);
  // The outer Radix dialog can still own document capture when Cancel first
  // receives focus. Consume Escape from this portal before it reaches that layer.
  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !(event.target instanceof Node) || !content.current?.contains(event.target)) return;
      event.stopPropagation();
      if (event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      if (!busy) onCancel();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [busy, onCancel]);

  // A disabled confirm button drops focus during the request. Don't put the
  // next Enter back on the destructive action after a failure.
  useLayoutEffect(() => {
    if (error && !busy) cancelButton.current?.focus();
  }, [busy, error]);

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) onCancel(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay confirm-dialog-overlay" />
        <Dialog.Content
          ref={content}
          className="confirm-dialog"
          role="alertdialog"
          onOpenAutoFocus={(event) => {
            const active = document.activeElement;
            returnFocus.current = returnFocusTo ?? (active instanceof HTMLElement ? active : null);
            fallbackFocus.current = fallbackFocusTo ?? returnFocus.current?.closest<HTMLElement>('[data-dialog-return-focus]') ?? null;
            event.preventDefault();
            cancelButton.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (returnFocus.current?.isConnected && !returnFocus.current.matches(':disabled')) {
              restoreTriggerFocus(returnFocus.current);
              return;
            }
            const fallback = typeof fallbackFocus.current === 'function' ? fallbackFocus.current() : fallbackFocus.current;
            restoreTriggerFocus(fallback);
            fallback?.scrollIntoView?.({ block: 'nearest' });
          }}
          onEscapeKeyDown={(event) => { if (busy || event.isComposing) event.preventDefault(); }}
          onInteractOutside={(event) => { if (busy) event.preventDefault(); }}
        >
          <Dialog.Title className="confirm-dialog-title">{title}</Dialog.Title>
          <Dialog.Description className="confirm-dialog-description">{message}</Dialog.Description>
          {error ? <p className="confirm-dialog-error" role="status">{error}</p> : null}
          <div className="confirm-dialog-actions">
            <button ref={cancelButton} type="button" aria-label={cancelLabel} disabled={busy} onClick={onCancel}>
              <ActionContent text={cancelLabel.toLowerCase()}>{cancelLabel}</ActionContent>
            </button>
            <button className="confirm-dialog-danger" type="button" aria-label={confirmLabel} aria-busy={busy} disabled={busy || confirmDisabled} onClick={onConfirm}>
              <ActionContent text={busy ? 'working...' : confirmLabel.toLowerCase()}>{busy ? 'Working…' : confirmLabel}</ActionContent>
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
