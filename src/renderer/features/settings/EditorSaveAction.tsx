import { Save } from 'lucide-react';
import { useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';

export type EditorId = 'mcp' | 'hooks' | 'code';
export type EditorState = 'dirty' | 'saving' | undefined;
export interface EditorProps {
  footer?: HTMLElement | null;
  onStateChange?: (editor: EditorId, state: EditorState) => void;
}

// Each list has a separate persistence API and, for local MCP, a native
// approval. Saving one list must never apply a hidden editor's changes.
export function EditorSaveAction({ editor, dirty, saving, save, footer, onStateChange }: EditorProps & {
  editor: EditorId;
  dirty: boolean;
  saving: boolean;
  save: () => Promise<void>;
}) {
  useLayoutEffect(() => {
    onStateChange?.(editor, saving ? 'saving' : dirty ? 'dirty' : undefined);
  }, [editor, dirty, saving, onStateChange]);
  if (!dirty || footer === null) return null;
  const label = { mcp: 'Save MCP servers', hooks: 'Save hooks', code: 'Save servers' }[editor];
  const button = <button type="button" className="primary-button" aria-label={label} title={label}
    disabled={saving} aria-busy={saving} onClick={() => void save()}>
    <Save size={14} aria-hidden="true" /><span className="icon-label">{label}</span>
  </button>;
  return footer ? createPortal(button, footer) : button;
}
