import { SkinGlyph } from '../../skins/SkinProvider';
import { Maximize2, Minimize2 } from 'lucide-react';
import { useId, useLayoutEffect, useRef } from 'react';
import { AppTooltip, restoreTriggerFocus } from '../../components/AppTooltip';
import { useUiStore } from '../../stores/uiStore';
import './previewSize.css';

/** Resize the existing preview in place, keeping Monaco, selections and unsaved review notes mounted. */
export function PreviewSizeButton() {
  const id = useId();
  const expanded = useUiStore((state) => state.expandedPreview === id);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = expanded ? 'Restore preview' : 'Expand preview';
  useLayoutEffect(() => {
    if (!expanded) return;
    const restore = () => {
      if (useUiStore.getState().expandedPreview === id) useUiStore.setState({ expandedPreview: null });
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.key !== 'Escape') return;
      const target = event.target;
      // Let the active note, find box or a nested menu handle its own Escape.
      if (!(target instanceof HTMLElement)
        || (target !== document.body && !trigger.current?.closest('.inspector')?.contains(target))
        || target.closest('input, textarea:not(.ime-text-area), [contenteditable="true"], [aria-expanded="true"], .find-widget, .diff-note-form')) return;
      event.preventDefault();
      event.stopPropagation();
      restore();
      restoreTriggerFocus(trigger.current);
    };
    const unsubscribe = useUiStore.subscribe((next, prev) => {
      if (next.paletteOpen || next.terminalOpen !== prev.terminalOpen || next.browserOpen !== prev.browserOpen
        || next.sidebarCollapsed !== prev.sidebarCollapsed || next.inspectorTab !== prev.inspectorTab) restore();
    });
    window.addEventListener('keydown', onKey, true);
    return () => {
      unsubscribe();
      window.removeEventListener('keydown', onKey, true);
      restore();
    };
  }, [expanded, id]);
  const Icon = expanded ? Minimize2 : Maximize2;
  return <AppTooltip content={expanded ? 'Restore preview · Esc' : label}>
    <button className="preview-size" type="button" ref={trigger} aria-label={label} aria-pressed={expanded}
      onClick={() => useUiStore.setState({ expandedPreview: expanded ? null : id })}>
      <SkinGlyph text={expanded ? 'min' : 'max'}><Icon aria-hidden="true" size={14} /></SkinGlyph>
    </button>
  </AppTooltip>;
}
