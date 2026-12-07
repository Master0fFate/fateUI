import { useLayoutEffect } from 'react';
import type {
  ButtonHTMLAttributes, ChangeEventHandler, FormHTMLAttributes, KeyboardEvent, ReactNode, Ref, RefObject, TextareaHTMLAttributes,
} from 'react';

function measureDraft(input: HTMLTextAreaElement): number {
  if (!input.value) {
    input.removeAttribute('data-composer-multiline');
    return 0;
  }
  const computed = getComputedStyle(input);
  const singleLineHeight = parseFloat(computed.lineHeight) + parseFloat(computed.paddingTop) + parseFloat(computed.paddingBottom);
  const { scrollTop, scrollLeft, style } = input;
  const { height, minHeight, overflowY } = style;
  style.height = '0px';
  style.minHeight = '0px';
  style.overflowY = 'hidden';
  const contentHeight = input.scrollHeight;
  style.height = height;
  style.minHeight = minHeight;
  style.overflowY = overflowY;
  if (scrollTop) input.scrollTop = scrollTop;
  if (scrollLeft) input.scrollLeft = scrollLeft;
  input.toggleAttribute('data-composer-multiline', contentHeight > Math.ceil(singleLineHeight));
  return contentHeight;
}

export function useComposerMetrics(inputRef: RefObject<HTMLTextAreaElement>, value: string,
  onMeasure?: (contentHeight: number, layoutChanged: boolean) => void): void {
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const height = measureDraft(input);
    onMeasure?.(height, false);
  }, [inputRef, value, onMeasure]);

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const measure = () => {
      const height = measureDraft(input);
      onMeasure?.(height, true);
    };
    let width: number | undefined;
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(([entry]) => {
      if (!entry || entry.contentRect.width === width) return;
      width = entry.contentRect.width;
      measure();
    }) : null;
    resize?.observe(input);
    const appearance = new MutationObserver(measure);
    appearance.observe(document.documentElement, { attributeFilter: ['data-skin-id', 'data-compact-mode', 'data-interface-font', 'data-code-font'] });
    document.fonts?.addEventListener('loadingdone', measure);
    return () => {
      resize?.disconnect();
      appearance.disconnect();
      document.fonts?.removeEventListener('loadingdone', measure);
    };
  }, [inputRef, onMeasure]);
}

export type ComposerSubmitKey = 'enter' | 'modifier-enter' | 'button-only';
export interface ComposerPresentationProps {
  source: 'desktop' | 'network';
  formRef?: Ref<HTMLFormElement>;
  formProps?: Omit<FormHTMLAttributes<HTMLFormElement>, 'children' | 'onSubmit'> & {
    'data-compact-toolbar'?: string;
    'data-session-drop'?: boolean | undefined;
  };
  inputRef?: Ref<HTMLTextAreaElement>;
  inputShellRef?: Ref<HTMLDivElement>;
  inputPrefix?: ReactNode;
  input: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> & {
    value: string;
    onChange: ChangeEventHandler<HTMLTextAreaElement>;
  };
  action: {
    label: string;
    disabled: boolean;
    content: ReactNode;
    attributes?: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'children' | 'aria-label' | 'disabled' | 'onClick'> & {
      'data-mode'?: 'stop' | 'send';
    };
  };
  submitKey: ComposerSubmitKey;
  onAction: () => void;
  /** Desktop Enter queues/submits; clicking the same action can instead stop a running turn. */
  onKeyboardAction?: () => void;
  /** Capability-specific attachments, headings, native tools, recovery and tooltip placement are slots.
   * Input, submit action and event dispatch themselves are rendered only here for both sources. */
  children: (controls: { input: ReactNode; sendAction: ReactNode }) => ReactNode;
}

/** The actual shared input/action presentation, independent of desktop RuntimeState or wire DTOs.
 * Source controllers supply captured, authorized actions; this component never resolves a target. */
export function ComposerPresentation({ source, formRef, formProps, inputRef, inputShellRef, inputPrefix,
  input, action, submitKey, onAction, onKeyboardAction, children }: ComposerPresentationProps) {
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    input.onKeyDown?.(event); // source-specific mention/slash navigation and draft undo take priority
    if (event.defaultPrevented || event.key !== 'Enter' || submitKey === 'button-only') return;
    const shouldSend = submitKey === 'modifier-enter' ? event.ctrlKey || event.metaKey : !event.shiftKey && !event.altKey;
    if (!shouldSend) return;
    event.preventDefault();
    if (!action.disabled && !input.disabled && !input.readOnly) (onKeyboardAction ?? onAction)();
  };
  const entry = <div ref={inputShellRef} className="composer-input-shell" data-overflow-top="false" data-overflow-bottom="false">
    {inputPrefix}
    <textarea {...input} ref={inputRef} data-composer-entry={source} onKeyDown={onKeyDown} />
  </div>;
  const sendAction = <button {...action.attributes} className={action.attributes?.className ?? 'send-button'}
    type="submit" aria-label={action.label} disabled={action.disabled} data-composer-action={source}>
    {action.content}
  </button>;
  return <form {...formProps} ref={formRef} className={formProps?.className ?? 'composer'} data-composer-source={source}
    onSubmit={(event) => { event.preventDefault(); if (!action.disabled) onAction(); }}>
    {children({ input: entry, sendAction })}
  </form>;
}
