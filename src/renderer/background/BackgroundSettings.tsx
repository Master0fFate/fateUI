import * as Dialog from '@radix-ui/react-dialog';
import { Eye, RotateCcw, Trash2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { backgroundDensity, DEFAULT_BACKGROUND_DENSITY, DEFAULT_BACKGROUND_OPACITY } from '../../shared/dither';
import { IconButton } from '../components/IconButton';
import { SelectControl } from '../components/SelectControl';
import { getAppliedSkin, subscribeSkinChanges } from '../skin';
import { SkinGlyph, useSkinComponents } from '../skins/SkinProvider';
import { useBackground, WorkspaceBackground, type BackgroundTuning } from './BackgroundProvider';
import { isBackgroundEffect, prepareBackground, renderBackgroundEffect, type BackgroundEffect } from './dither';

const patterns: { value: BackgroundEffect; label: string }[] = [
  { value: 'color', label: 'Color dither' },
  { value: 'mono', label: 'Mono dither' },
  { value: 'halftone', label: 'Halftone' },
  { value: 'diamond', label: 'Diamond' },
  { value: 'ascii', label: 'ASCII' },
  { value: 'scanlines', label: 'Scanlines' },
  { value: 'original', label: 'Original' },
];

const effectOptions = patterns.map(option => ({
  ...option,
  swatch: <span className="background-swatch" data-effect={option.value} aria-hidden="true" />,
}));

interface RangeProps {
  name: 'Density' | 'Strength';
  value: number;
  disabled: boolean;
  onPreview: (value: number) => void;
  onCommit: () => void;
}

function BackgroundRange({ name, value, disabled, onPreview, onCommit }: RangeProps) {
  const active = useRef(false);
  const min = name === 'Density' ? 1 : 0;
  const begin = () => { active.current = true; };
  const finish = () => {
    if (!active.current) return;
    active.current = false;
    onCommit();
  };
  return <label className="settings-theme-row background-range">
    <strong>{name}</strong>
    <input type="range" min={min} max={100} step={1} value={value} disabled={disabled}
      style={{ '--progress': (value - min) * 100 / (100 - min) + '%' } as CSSProperties}
      aria-label={'Background ' + name.toLowerCase()} aria-valuetext={value + '%'}
      onPointerDown={begin} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
      onKeyDown={begin} onKeyUp={finish} onBlur={finish} onChange={(event) => {
        onPreview(event.currentTarget.valueAsNumber);
        if (!active.current) onCommit();
      }} />
    <span>{value}%</span>
  </label>;
}

export function BackgroundSettings({ compact }: { readonly compact: boolean }) {
  const { ActionContent } = useSkinComponents();
  const { record, ready, saving, error, save, setLive } = useBackground();
  const skin = useSyncExternalStore(subscribeSkinChanges, getAppliedSkin, getAppliedSkin);
  const [detail, setDetail] = useState(false);
  const [inWorkspace, setInWorkspace] = useState(false);
  const [switchingTo, setSwitchingTo] = useState<BackgroundEffect>();
  const picker = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<BackgroundTuning | null>(null);
  const pending = useRef<BackgroundTuning | null>(null);
  const effect = switchingTo ?? record?.effect ?? 'mono';
  const canAdjust = !!record?.source && effect !== 'original';
  const savedDensity = backgroundDensity(effect, record?.densities);
  const density = draft?.density ?? savedDensity;
  const opacity = draft?.opacity ?? record?.opacity ?? DEFAULT_BACKGROUND_OPACITY;
  const changed = (canAdjust && density !== DEFAULT_BACKGROUND_DENSITY) || opacity !== DEFAULT_BACKGROUND_OPACITY;

  useLayoutEffect(() => {
    if (inWorkspace) setLive(draft);
  }, [inWorkspace, draft, setLive]);
  useLayoutEffect(() => () => setLive(null), [inWorkspace, setLive]);

  const preview = (value: BackgroundTuning) => {
    pending.current = value;
    setDraft(value);
  };
  const commit = () => {
    const value = pending.current;
    if (!value) return;
    pending.current = null;
    void save(async current => {
      if (!current || (current.effect ?? 'mono') !== effect || current.source !== record?.source) return current;
      if (!current.source || effect === 'original' || value.density === backgroundDensity(effect, current.densities)) {
        return value.opacity === current.opacity ? current : { ...current, opacity: value.opacity };
      }
      const image = await renderBackgroundEffect(current.source, effect, value.density);
      return { ...current, image, opacity: value.opacity, densities: { ...current.densities, [effect]: value.density } };
    }).then(() => setDraft(previous => previous === value ? null : previous));
  };
  const upload = (file: File) => save(async current => {
    const mode = current?.effect ?? 'color';
    const densities = current?.densities ?? {};
    const { image, source } = await prepareBackground(file, mode, backgroundDensity(mode, densities));
    setDetail(false);
    return { image, source, effect: mode, densities, name: file.name.slice(0, 160), opacity: current?.opacity ?? DEFAULT_BACKGROUND_OPACITY };
  });
  const switchEffect = (mode: string) => {
    if (!isBackgroundEffect(mode)) return;
    setSwitchingTo(mode);
    void save(async current => {
      if (!current?.source || mode === current.effect) return current;
      const image = await renderBackgroundEffect(current.source, mode, backgroundDensity(mode, current.densities));
      return { ...current, effect: mode, image };
    }).then(() => setSwitchingTo(undefined));
  };
  const reset = record && changed && <IconButton label="Reset background adjustments" terminalLabel="reset" type="button" disabled={!ready || saving}
    onClick={() => {
      preview({ density: DEFAULT_BACKGROUND_DENSITY, opacity: DEFAULT_BACKGROUND_OPACITY });
      commit();
    }}><RotateCcw size={14} aria-hidden="true" /></IconButton>;
  const controls = record && <>
    <div className="settings-theme-row">
      <div><strong>Effect</strong>{!record.source && <small>Choose the image again to enable effects.</small>}</div>
      <SelectControl compact={compact} className="settings-theme-select" contentClassName="background-effect-list"
        label="Background effect" value={effect} disabled={!ready || saving || !record.source}
        options={effectOptions} onValueChange={switchEffect} />
    </div>
    {canAdjust && <BackgroundRange name="Density" value={density} disabled={!ready}
      onPreview={next => preview({ density: next, opacity })} onCommit={commit} />}
    <BackgroundRange name="Strength" value={Math.round(opacity * 100)} disabled={!ready}
      onPreview={next => preview({ density, opacity: next / 100 })} onCommit={commit} />
  </>;
  const alert = error && <p role="alert" className="settings-error">{error}</p>;
  return (
    <section className="background-settings" aria-label="Conversation background" aria-busy={saving || !ready}>
      <div className="settings-title settings-title--spaced">
        <div><h3>Conversation background</h3></div>
        <div className="background-actions">
          {!inWorkspace && reset}
          {record && <Dialog.Root open={inWorkspace} onOpenChange={setInWorkspace}>
            <Dialog.Trigger asChild>
              <button type="button" className="icon-button" aria-label="Preview in workspace" title="Preview in workspace">
                <ActionContent text="view"><Eye size={16} aria-hidden="true" /></ActionContent>
              </button>
            </Dialog.Trigger>
            <Dialog.Portal>
              <Dialog.Overlay className="background-tuner-overlay" />
              <Dialog.Content className="background-settings background-tuner" aria-describedby={undefined}>
                <div className="settings-title">
                  <Dialog.Title>Background</Dialog.Title>
                  <div className="background-actions">
                    {reset}
                    <Dialog.Close className="icon-button" aria-label="Back to settings">
                      <ActionContent text="back"><X size={15} aria-hidden="true" /></ActionContent>
                    </Dialog.Close>
                  </div>
                </div>
                {controls}
                {alert}
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>}
        </div>
      </div>
      <div className="settings-group">
        {(record || skin.background) && (
          <button type="button" className="background-preview" aria-label="Background detail" aria-pressed={detail}
            onClick={() => setDetail(!detail)}>
            <WorkspaceBackground sample preview={inWorkspace ? null : draft} />
            <span className="background-zoom" aria-hidden="true">
              <SkinGlyph text={detail ? '-' : '+'}>{detail ? <ZoomOut size={15} /> : <ZoomIn size={15} />}</SkinGlyph>
            </span>
          </button>
        )}
        <div className="settings-theme-row background-file">
          <div>
            <strong title={record?.name}>{record?.name ?? (skin.background ? skin.name + ' pack background' : 'No image selected')}</strong>
            {!record && <small>PNG, JPEG or WebP · up to 128 MB</small>}
          </div>
          <div className="background-actions">
            <button className="settings-inline-action" type="button" disabled={!ready || saving} onClick={() => picker.current?.click()}>
              Choose image
            </button>
            {record && <IconButton label="Remove background" terminalLabel="x" type="button" disabled={!ready || saving}
              onClick={() => void save(() => null)}><Trash2 size={15} aria-hidden="true" /></IconButton>}
            <input ref={picker} className="visually-hidden" type="file" tabIndex={-1} accept="image/png,image/jpeg,image/webp"
              aria-label="Background image file" disabled={!ready || saving} onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void upload(file);
              }} />
          </div>
        </div>
        {controls}
        {!inWorkspace && alert}
      </div>
    </section>
  );
}
