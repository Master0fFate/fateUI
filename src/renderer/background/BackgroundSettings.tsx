import { Trash2 } from 'lucide-react';
import { useRef, useState, useSyncExternalStore } from 'react';
import { IconButton } from '../components/IconButton';
import { SelectControl } from '../components/SelectControl';
import { getAppliedSkin, subscribeSkinChanges } from '../skin';
import { useBackground, WorkspaceBackground } from './BackgroundProvider';
import { isBackgroundEffect, prepareBackground, renderBackgroundEffect, type BackgroundEffect } from './dither';

const effectOptions: { value: BackgroundEffect; label: string }[] = [
  { value: 'color', label: 'Color dither · 64 colors' },
  { value: 'mono', label: 'Mono dither · theme ink' },
  { value: 'halftone', label: 'Halftone' },
  { value: 'diamond', label: 'Diamond' },
  { value: 'ascii', label: 'ASCII' },
  { value: 'scanlines', label: 'Scanlines' },
  { value: 'original', label: 'Original' },
];
const strengths = [
  { value: '0.06', label: 'Subtle · 6%' },
  { value: '0.1', label: 'Balanced · 10%' },
  { value: '0.16', label: 'Visible · 16%' },
];

export function BackgroundSettings({ compact }: { readonly compact: boolean }) {
  const { record, ready, error: storageError, save } = useBackground();
  const skin = useSyncExternalStore(subscribeSkinChanges, getAppliedSkin, getAppliedSkin);
  const [detail, setDetail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const change = async (operation: () => Promise<void>) => {
    if (busy || !ready) return;
    setBusy(true);
    setError(null);
    try { await operation(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'The background could not be changed.'); }
    finally { setBusy(false); }
  };
  const upload = (file: File) => change(async () => {
    const effect = record?.effect ?? 'color';
    const { image, source } = await prepareBackground(file, effect);
    await save({ image, source, effect, name: file.name.slice(0, 160), opacity: record?.opacity ?? 0.1 });
    setDetail(false);
  });
  const switchEffect = (effect: string) => {
    const source = record?.source;
    if (source && effect !== record.effect && isBackgroundEffect(effect)) {
      void change(async () => save({ ...record, effect, image: await renderBackgroundEffect(source, effect) }));
    }
  };
  return (
    <section className="background-settings" aria-label="Conversation background" aria-busy={busy || !ready}>
      <div className="settings-title settings-title--spaced"><div><h3>Conversation background</h3></div></div>
      <div className="settings-group">
        {(record || skin.background) && (
          <button type="button" className="background-preview" aria-label="Background detail" aria-pressed={detail}
            onClick={() => setDetail(!detail)}>
            <WorkspaceBackground sample />
          </button>
        )}
        <div className="settings-theme-row">
          <div>
            <strong>{record?.name ?? (skin.background ? skin.name + ' pack background' : 'No image selected')}</strong>
            <small>{record ? 'Saved on this device' : 'PNG, JPEG or WebP · up to 128 MB'}</small>
          </div>
          <div className="background-actions">
            <button className="settings-inline-action" type="button" disabled={!ready || busy} onClick={() => picker.current?.click()}>
              {busy ? 'Processing…' : 'Choose image'}
            </button>
            {record && <IconButton label="Remove background" terminalLabel="x" type="button" disabled={!ready || busy}
              onClick={() => void change(() => save(null))}><Trash2 size={15} aria-hidden="true" /></IconButton>}
            <input ref={picker} className="visually-hidden" type="file" tabIndex={-1} accept="image/png,image/jpeg,image/webp"
              aria-label="Background image file" disabled={!ready || busy} onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void upload(file);
              }} />
          </div>
        </div>
        {record && <>
          <div className="settings-theme-row">
            <div><strong>Effect</strong>{!record.source && <small>Choose the image again to enable effects.</small>}</div>
            <SelectControl compact={compact} className="settings-theme-select" label="Background effect" value={record.effect ?? 'mono'}
              disabled={!ready || busy || !record.source} options={effectOptions} onValueChange={switchEffect} />
          </div>
          <div className="settings-theme-row">
            <div><strong>Image strength</strong></div>
            <SelectControl compact={compact} className="settings-theme-select" label="Background strength" value={String(record.opacity)}
              disabled={!ready || busy} options={strengths} onValueChange={(value) => void change(() => save({ ...record, opacity: Number(value) }))} />
          </div>
        </>}
        {skin.background && record && <p className="background-help">Removing your image restores the skin background.</p>}
        {(error ?? storageError) && <p role="alert" className="settings-error">{error ?? storageError}</p>}
      </div>
    </section>
  );
}
