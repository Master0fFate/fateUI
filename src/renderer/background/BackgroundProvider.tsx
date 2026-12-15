import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { backgroundDensity, screenPitch } from '../../shared/dither';
import { getAppliedSkin, subscribeSkinChanges } from '../skin';
import { BackgroundPreview } from './BackgroundPreview';
import { BACKGROUND_RENDER_VERSION, renderBackgroundEffect } from './dither';
import { loadBackground, saveBackground, type BackgroundImage } from './storage';

export type BackgroundTuning = { density: number; opacity: number };

type Edit = (record: BackgroundImage | null) => Promise<BackgroundImage | null> | BackgroundImage | null;

interface BackgroundState {
  record: BackgroundImage | null;
  url: string | null;
  ready: boolean;
  error: string | null;
  saving: boolean;
  live: BackgroundTuning | null;
  setLive: (value: BackgroundTuning | null) => void;
  save: (edit: Edit) => Promise<void>;
}
const BackgroundContext = createContext<BackgroundState>({ record: null, url: null, ready: false, saving: false, live: null, setLive: () => {}, error: null, save: async () => { throw new Error('Background storage is unavailable.'); } });

type Artwork = Pick<BackgroundState, 'record' | 'url'>;
const empty: Artwork = { record: null, url: null };

export function BackgroundProvider({ children }: { children: ReactNode }) {
  const [art, setArt] = useState<Artwork>(empty);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(false);
  const [live, setLive] = useState<BackgroundTuning | null>(null);
  const [saving, setSaving] = useState(false);
  const queue = useRef(Promise.resolve());
  const persisted = useRef<BackgroundImage | null>(null);

  const display = useCallback(async (record: BackgroundImage | null) => {
    if (!active.current) return;
    const previous = persisted.current;
    persisted.current = record;
    if (!record) { setArt(empty); return; }
    if (previous?.image === record.image) { setArt(current => ({ ...current, record })); return; }
    const url = URL.createObjectURL(record.image);
    if (previous) {
      const preload = new Image();
      preload.src = url;
      try { await preload.decode(); }
      catch { URL.revokeObjectURL(url); throw new Error('The saved background could not be decoded.'); }
      if (!active.current || persisted.current !== record) { URL.revokeObjectURL(url); return; }
    }
    setArt({ record, url });
  }, []);

  useEffect(() => {
    active.current = true;
    let cancelled = false;
    async function restore() {
      const saved = await loadBackground();
      if (cancelled) return;
      await display(saved);
      if (!saved?.source || saved.renderVersion === BACKGROUND_RENDER_VERSION) return;
      const effect = saved.effect ?? 'mono';
      const image = await renderBackgroundEffect(saved.source, effect, backgroundDensity(effect, saved.densities));
      if (cancelled) return;
      const next = { ...saved, effect, image, renderVersion: BACKGROUND_RENDER_VERSION };
      await saveBackground(next, saved);
      if (!cancelled) await display(next);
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

  const save = useCallback((edit: Edit) => {
    setSaving(true);
    setError(null);
    const task = queue.current.then(async () => {
      const current = persisted.current;
      const value = await edit(current);
      if (value === current) return;
      const next = value && { ...value, renderVersion: BACKGROUND_RENDER_VERSION };
      await saveBackground(next, current);
      await display(next);
      setError(null);
    }).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : 'The background could not be changed.');
    }).finally(() => {
      if (queue.current === task) setSaving(false);
    });
    queue.current = task;
    return task;
  }, [display]);
  return <BackgroundContext.Provider value={{ ...art, ready, saving, live, setLive, error, save }}>{children}</BackgroundContext.Provider>;
}

export const useBackground = () => useContext(BackgroundContext);

export function WorkspaceBackground({ sample = false, preview }: { sample?: boolean; preview?: BackgroundTuning | null }) {
  const { record, url, live } = useBackground();
  const tuning = sample ? preview : live;
  const skin = useSyncExternalStore(subscribeSkinChanges, getAppliedSkin, getAppliedSkin);
  const className = sample ? 'background-sample' : 'workspace-backdrop';
  if (record && url) {
    const effect = record.effect ?? 'mono';
    const mono = effect === 'mono';
    const opacity = tuning?.opacity ?? record.opacity;
    const savedDensity = backgroundDensity(effect, record.densities);
    const spacing = tuning?.density ?? savedDensity;
    const style = {
      [mono ? 'maskImage' : 'backgroundImage']: 'url("' + url + '")',
      ...(effect === 'scanlines' ? { '--scan-pitch': screenPitch(effect, spacing) + 'px' } : {}),
      opacity,
    };
    return <>
      <span className={className} aria-hidden="true" data-source="personal" data-mode={mono ? 'mono' : 'color'}
        data-effect={record.renderVersion === BACKGROUND_RENDER_VERSION ? effect : undefined}
        data-density={effect === 'original' ? undefined : spacing} style={style} />
      {record.source && spacing !== savedDensity && effect !== 'original' && effect !== 'scanlines' &&
        <BackgroundPreview source={record.source} effect={effect} density={spacing} opacity={opacity} />}
      {!sample && opacity > 0.14 && <span className="workspace-veil" aria-hidden="true"
        style={{ opacity: 0.9 * (1 - 0.14 / opacity) }} />}
    </>;
  }
  return skin.background ? <span className={className} aria-hidden="true" data-source="skin-pack" data-mode="mono"
    style={{ maskImage: 'url("data:image/png;base64,' + skin.background.data + '")', opacity: skin.background.opacity }} /> : null;
}
