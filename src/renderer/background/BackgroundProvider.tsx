import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { getAppliedSkin, subscribeSkinChanges } from '../skin';
import { BACKGROUND_RENDER_VERSION, renderBackgroundEffect } from './dither';
import { loadBackground, saveBackground, type BackgroundImage } from './storage';

interface BackgroundState {
  record: BackgroundImage | null;
  url: string | null;
  ready: boolean;
  error: string | null;
  save: (record: BackgroundImage | null) => Promise<void>;
}
const BackgroundContext = createContext<BackgroundState>({ record: null, url: null, ready: false, error: null, save: async () => { throw new Error('Background storage is unavailable.'); } });

type Artwork = Pick<BackgroundState, 'record' | 'url'>;
const empty: Artwork = { record: null, url: null };

export function BackgroundProvider({ children }: { children: ReactNode }) {
  const [art, setArt] = useState<Artwork>(empty);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(false);

  const display = useCallback((record: BackgroundImage | null) => {
    if (!active.current) return;
    if (!record) { setArt(empty); return; }
    // Swap the URL and effect together so a mono mask never flashes white
    // when the user switches to a color effect.
    const url = URL.createObjectURL(record.image);
    setArt({ record, url });
  }, []);

  useEffect(() => {
    active.current = true;
    let cancelled = false;
    async function restore() {
      const saved = await loadBackground();
      if (cancelled) return;
      display(saved);
      // The old image can be used immediately. Upgrade once from its source,
      // never from the dithered output and never on repeated cold starts.
      if (!saved?.source || saved.renderVersion === BACKGROUND_RENDER_VERSION) return;
      const effect = saved.effect ?? 'mono';
      const image = await renderBackgroundEffect(saved.source, effect);
      if (cancelled) return;
      const next = { ...saved, effect, image, renderVersion: BACKGROUND_RENDER_VERSION };
      await saveBackground(next, saved);
      if (!cancelled) display(next);
    }
    void restore().catch((reason: unknown) => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : 'Background storage is unavailable.');
    }).finally(() => { if (!cancelled) setReady(true); });
    return () => { cancelled = true; active.current = false; };
  }, [display]);

  useEffect(() => {
    const url = art.url;
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [art.url]);

  const save = useCallback(async (value: BackgroundImage | null) => {
    const next = value && { ...value, renderVersion: BACKGROUND_RENDER_VERSION };
    await saveBackground(next, art.record);
    if (next && art.record?.image === next.image) setArt({ ...art, record: next });
    else display(next);
    setError(null);
  }, [art, display]);
  return <BackgroundContext.Provider value={{ ...art, ready, error, save }}>{children}</BackgroundContext.Provider>;
}

export const useBackground = () => useContext(BackgroundContext);

export function WorkspaceBackground({ sample = false }: { sample?: boolean }) {
  const { record, url } = useBackground();
  const skin = useSyncExternalStore(subscribeSkinChanges, getAppliedSkin, getAppliedSkin);
  const className = sample ? 'background-sample' : 'workspace-backdrop';
  if (record && url) {
    const effect = record.effect ?? 'mono';
    const mono = effect === 'mono';
    const style = { [mono ? 'maskImage' : 'backgroundImage']: 'url("' + url + '")', opacity: record.opacity };
    return <span className={className} aria-hidden="true" data-source="personal" data-mode={mono ? 'mono' : 'color'}
      data-effect={record.renderVersion === BACKGROUND_RENDER_VERSION ? effect : undefined} style={style} />;
  }
  return skin.background ? <span className={className} aria-hidden="true" data-source="skin-pack" data-mode="mono"
    style={{ maskImage: 'url("data:image/png;base64,' + skin.background.data + '")', opacity: skin.background.opacity }} /> : null;
}
