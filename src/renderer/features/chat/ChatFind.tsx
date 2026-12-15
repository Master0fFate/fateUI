import { SkinGlyph } from '../../skins/SkinProvider';
import { ChevronDown, ChevronUp, History, LoaderCircle, Search, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppTooltip, restoreTriggerFocus } from '../../components/AppTooltip';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';

type Props = {
  order: readonly string[];
  find: (index: number, query: string) => void;
  loadEarlier: () => Promise<void>;
  canShow: () => boolean;
};

/** Search the visible message stream, including virtualized rows. Tool
 * arguments, hidden reasoning and messages in other sessions stay out. */
export function ChatFind(props: Props) {
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  const { canShow, find } = props;
  useEffect(() => {
    const show = () => {
      if (!canShow()) return;
      if (!field.current) {
        previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setOpen(true);
      } else {
        field.current.focus();
        field.current.select();
      }
    };
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.shiftKey || event.altKey || !(event.ctrlKey || event.metaKey)
        || event.key.toLowerCase() !== 'f' || !canShow()) return;
      if (event.target instanceof Element && event.target !== document.body && !event.target.closest('.welcome--conversation')) return;
      if (event.target instanceof Element && event.target.closest('.monaco-editor, .xterm, [role="dialog"], [role="alertdialog"]')) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="listbox"]')) return;
      event.preventDefault();
      show();
    };
    window.addEventListener('keydown', shortcut);
    const stop = useUiStore.subscribe((next, prev) => { if (next.findInChatRequest !== prev.findInChatRequest) show(); });
    return () => { window.removeEventListener('keydown', shortcut); stop(); };
  }, [canShow]);
  useLayoutEffect(() => () => find(-1, ''), [find]);
  if (!open) return null;
  return <SearchBar {...props} field={field} close={() => {
    find(-1, '');
    setOpen(false);
    const target = previous.current;
    restoreTriggerFocus(target?.isConnected && target !== document.body ? target : document.querySelector<HTMLElement>('#pi-composer:enabled'));
  }} />;
}

function SearchBar({ order, find, loadEarlier, field, close }: Props & {
  field: React.RefObject<HTMLInputElement>; close: () => void;
}) {
  const [text, setText] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const query = text.trim().toLowerCase();
  const version = useRuntimeStore((state) => query ? state.messagesVersion : 0);
  // Message objects are replaced on edit. Only case-fold the changed text
  // while a response streams, and release the cache with this search.
  const contains = useMemo(() => {
    const results = new WeakMap<{ text: string }, boolean>();
    return (message: { text: string }) => {
      const known = results.get(message);
      if (known !== undefined) return known;
      const match = message.text.toLowerCase().includes(query);
      results.set(message, match);
      return match;
    };
  }, [query]);
  const { matches, earlier } = useMemo(() => {
    const { timelineById, messagesById } = useRuntimeStore.getState();
    const matches: number[] = [];
    let earlier = 0;
    for (let index = 0; index < order.length; index++) {
      const entry = timelineById[order[index]!];
      if (entry?.kind !== 'message') continue;
      const message = messagesById[entry.messageId];
      if (message?.historyOmitted !== undefined) earlier = message.historyOmitted;
      else if (query && message && contains(message)) matches.push(index);
    }
    return { matches, earlier };
  }, [order, query, version, contains]);
  const cursor = selected ? Math.max(0, matches.findIndex((index) => order[index] === selected)) : 0;
  const index = matches[cursor] ?? -1;
  // Wait for the virtual list to receive prepended rows and its new origin.
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => find(index, query));
    return () => cancelAnimationFrame(frame);
  }, [find, index, query]);
  const step = (direction: number) => {
    if (!matches.length) return;
    const next = matches[(cursor + direction + matches.length) % matches.length]!;
    setSelected(order[next] ?? null);
    field.current?.focus();
    if (next === index) find(index, query);
  };
  const previous = 'Previous matching message';
  const next = 'Next matching message';
  const more = `Search earlier messages · ${earlier.toLocaleString()} earlier ${earlier === 1 ? 'entry' : 'entries'}`;
  return <div className="chat-find" role="search" aria-label="Conversation messages" onKeyDown={(event) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Enter' && event.target === field.current) {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    }
  }}>
    <Search aria-hidden="true" size={14} />
    <input autoFocus ref={field} type="search" aria-label="Find in chat" placeholder="Find in chat" spellCheck={false}
      value={text} onChange={(event) => { setText(event.target.value); setSelected(null); }} />
    <span role="status">{query && <>
      <span aria-hidden="true">{matches.length ? `${cursor + 1}/${matches.length}` : 'No matches'}</span>
      <span className="visually-hidden">{matches.length ? `Message ${cursor + 1} of ${matches.length}` : 'No matches'}{earlier ? ' in loaded messages' : ''}</span>
    </>}</span>
    {earlier > 0 && <AppTooltip content={more}><button type="button" disabled={loading} aria-label={more} onClick={() => {
      field.current?.focus();
      setLoading(true);
      void loadEarlier().finally(() => setLoading(false));
    }}>{loading ? <SkinGlyph text="..."><LoaderCircle size={15} className="tool-spinner" /></SkinGlyph> : <SkinGlyph text="log"><History size={15} /></SkinGlyph>}
      {query && !matches.length && <span>Earlier</span>}
    </button></AppTooltip>}
    <AppTooltip content={previous}><button type="button" aria-label={previous} disabled={!matches.length} onClick={() => step(-1)}><SkinGlyph text="^"><ChevronUp size={16} /></SkinGlyph></button></AppTooltip>
    <AppTooltip content={next}><button type="button" aria-label={next} disabled={!matches.length} onClick={() => step(1)}><SkinGlyph text="v"><ChevronDown size={16} /></SkinGlyph></button></AppTooltip>
    <AppTooltip content="Close find"><button type="button" aria-label="Close find" onClick={close}><SkinGlyph text="x"><X size={15} /></SkinGlyph></button></AppTooltip>
  </div>;
}
