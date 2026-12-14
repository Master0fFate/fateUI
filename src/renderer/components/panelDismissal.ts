import type { KeyboardEvent as ReactKeyboardEvent, RefObject } from 'react';
import { suppressReturnTooltip } from './AppTooltip';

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
