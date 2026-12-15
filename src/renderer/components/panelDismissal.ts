import { useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { restoreTriggerFocus, suppressReturnTooltip } from './AppTooltip';

/** A nested dialog can take focus a frame before Radix hands over document
 * capture. Handle Escape first, only for this content (or its waiting opener).
 * A separate portal such as a select keeps its own Escape behavior. */
export function useDialogEscape(dismiss: (() => void) | null, opener?: RefObject<HTMLElement>) {
  const content = useRef<HTMLDivElement>(null);
  const latest = useRef(dismiss);
  useLayoutEffect(() => { latest.current = dismiss; }, [dismiss]);

  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !(event.target instanceof Node)) return;
      if (content.current ? !content.current.contains(event.target) : event.target !== opener?.current) return;
      event.stopPropagation();
      if (event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      latest.current?.();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [opener]);
  return content;
}

/** For a dialog mounted on demand, without a Radix trigger. Remember the
 * opener before a pending catalog or the dialog's own autofocus can move it. */
export function useDialogDismissal(dismiss: () => void) {
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, []);
  const ref = useDialogEscape(dismiss, opener);
  return {
    ref,
    onCloseAutoFocus(event: Event) {
      event.preventDefault();
      const target = opener.current;
      opener.current = null;
      restoreTriggerFocus(target);
    },
  };
}

/** Handle Escape as soon as focus enters the panel, including before Radix
 * installs its document listener or while a tooltip is the top layer. */
export function panelDismissal(trigger: RefObject<HTMLButtonElement>, dismiss: () => void) {
  return {
    onKeyDownCapture(event: ReactKeyboardEvent<HTMLDivElement>) {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
      // Select lists use a portal. The first Escape belongs to that list.
      if (!event.currentTarget.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    },
    onEscapeKeyDown(event: KeyboardEvent) {
      if (event.isComposing) event.preventDefault();
    },
    onCloseAutoFocus(event: Event) {
      // Radix restores focus after unmount. Don't take it back from a new control.
      const active = document.activeElement;
      if (active && active !== document.body && active !== trigger.current) event.preventDefault();
      else suppressReturnTooltip(trigger.current);
    },
  };
}
