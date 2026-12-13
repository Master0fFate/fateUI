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
  const cancelButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const fallbackFocus = useRef<ConfirmDialogProps['fallbackFocusTo']>(null);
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
          // A nested dialog can receive focus before Radix has promoted its
          // document listener. Handle keys from our buttons locally, exactly once.
          onEscapeKeyDown={(event) => {
            if (busy || event.isComposing || (event.target instanceof Element && event.target.closest('.confirm-dialog'))) event.preventDefault();
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing || !event.currentTarget.contains(event.target as Node)) return;
            event.preventDefault();
            event.stopPropagation();
            if (!busy) onCancel();
          }}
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
