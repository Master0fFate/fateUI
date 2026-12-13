import * as Dialog from '@radix-ui/react-dialog';
import { Check, Download, RotateCcw, X } from 'lucide-react';
import { useRef, useState, type CSSProperties, type RefObject } from 'react';
import { actionErrorMessage } from '../../../shared/actionErrorMessage';
import { skinDesignId, type SkinDesign } from '../../../shared/skinDesign';
import type { ThemeColors } from '../../../shared/themes';
import { AppTooltip, restoreTriggerFocus } from '../../components/AppTooltip';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { IconButton } from '../../components/IconButton';
import { SelectControl } from '../../components/SelectControl';
import { PersistencePulse } from '../chat/PersistencePulse';
import './skin-designer.css';

const colorNames = {
  accent: 'Accent', accentHover: 'Hover', accentSoft: 'Soft accent', onAccent: 'On accent',
  canvas: 'Canvas', panel: 'Panel', raised: 'Raised', raisedHover: 'Raised hover',
  border: 'Border', borderStrong: 'Strong border', shadow: 'Shadow',
  text: 'Text', textSoft: 'Secondary text', muted: 'Muted', subtle: 'Subtle',
  currentSession: 'Current session', lastActiveSession: 'Last session',
  success: 'Success', warning: 'Warning', danger: 'Danger',
} satisfies Record<keyof ThemeColors, string>;
type ColorKey = keyof ThemeColors;
const colorKeys = Object.keys(colorNames) as ColorKey[];
const hex = (text: string) => /^#?[a-f0-9]{6}$/iu.test(text) ? '#' + text.slice(-6) : null;

/** WCAG relative luminance of an already validated sRGB swatch. */
function luminance(value: string) {
  const component = (offset: number) => {
    const n = parseInt(value.slice(offset, offset + 2), 16) / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * component(1) + 0.7152 * component(3) + 0.0722 * component(5);
}

function ColorField({ label, value, original, fallback, change, disabled, automatic = false }: {
  label: string; value: string; original: string; fallback: string; disabled: boolean; automatic?: boolean; change: (color: string) => void;
}) {
  const valid = hex(value);
  return <div className="skin-color-field">
    <span>{label}</span>
    <input type="color" disabled={disabled} aria-label={label + ' color'} value={valid ?? hex(original) ?? fallback}
      onChange={(event) => change(event.target.value)} />
    <input type="text" disabled={disabled} aria-label={label + ' hex'} spellCheck={false} autoComplete="off" maxLength={32}
      placeholder={automatic ? 'Auto' : '#000000'} onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.select(); }
      }}
      aria-invalid={!valid && (!automatic || Boolean(value))} value={value}
      onChange={(event) => change(event.target.value)} onBlur={() => { if (valid && valid !== value) change(valid); }} />
    <IconButton type="button" label={'Reset ' + label} terminalLabel="reset" disabled={disabled || value === original} onClick={() => change(original)}>
      <RotateCcw size={14} aria-hidden="true" />
    </IconButton>
  </div>;
}

interface Props {
  design: (name: string) => SkinDesign;
  trigger: RefObject<HTMLSpanElement | null>;
  onSave: (draft: SkinDesign, action: 'create' | 'export') => Promise<boolean>;
  onClose: () => void;
}

export function SkinDesigner({ design, trigger, onSave, onClose }: Props) {
  // The selection can change when a catalog refresh finishes. Take one copy
  // on open. In-progress edits never change global colors or installed packs.
  const [base] = useState(() => design('New skin'));
  const [name, setName] = useState('');
  const [key, setKey] = useState<ColorKey>('accent');
  const [colors, setColors] = useState(base.palette.colors);
  const [tone, setTone] = useState(base.palette.tone);
  const original = base.appearance.persistence;
  const [pulse, setPulse] = useState(original?.pulse ?? 'wave');
  const [color, setColor] = useState(original?.color ?? '');
  const [period, setPeriod] = useState(original?.periodMs ?? 2850);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [discard, setDiscard] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const dirty = Boolean(name.trim()) || colorKeys.some((k) => colors[k] !== base.palette.colors[k])
    || tone !== base.palette.tone || pulse !== (original?.pulse ?? 'wave')
    || color !== (original?.color ?? '') || period !== (original?.periodMs ?? 2850);
  const close = () => {
    if (busy) return;
    if (dirty) setDiscard(true); else onClose();
  };
  const invalid = colorKeys.find((k) => !hex(colors[k]));
  const invalidBeam = Boolean(color) && !hex(color);
  const validation = invalid ? 'Use six hex digits for ' + colorNames[invalid] + '.' : invalidBeam ? 'Use six hex digits for the pulse.' : null;
  const validColor = (k: ColorKey) => hex(colors[k]) ?? base.palette.colors[k];
  const foreground = luminance(validColor('text'));
  const lowContrast = (['canvas', 'panel'] as const).map((token) => {
    const background = luminance(validColor(token));
    const ratio = (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
    return { token, ratio };
  }).find(({ token, ratio }) => ratio < 4.5 && (colors.text !== base.palette.colors.text || colors[token] !== base.palette.colors[token]));
  const previewStyle = {
    '--theme-accent': validColor('accent'), '--theme-text': validColor('text'), '--theme-canvas': validColor('canvas'),
    '--skin-pulse-period': period + 'ms', '--skin-pulse-color': hex(color) ?? 'initial',
  } as CSSProperties;
  const save = async (action: 'create' | 'export') => {
    if (busy || validation || name.trim().length < 2) return;
    setBusy(true); setError(null);
    try {
      const palette = { ...colors };
      for (const k of colorKeys) palette[k] = validColor(k);
      const persistence = { pulse, color: hex(color) ?? undefined,
        periodMs: period !== 2850 || original?.periodMs !== undefined ? period : undefined };
      const draft = { ...base, name: name.trim(), palette: { tone, colors: palette }, appearance: { ...base.appearance, persistence } };
      if (await onSave(draft, action)) onClose();
    } catch (reason) {
      setError(actionErrorMessage(reason, 'Could not save this skin.'));
    } finally { setBusy(false); }
  };
  const blocked = busy || Boolean(validation) || name.trim().length < 2;
  return <Dialog.Root open onOpenChange={(open) => { if (!open) close(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="dialog-overlay user-resource-overlay" />
      <Dialog.Content className="user-resource-dialog skin-designer" aria-describedby={undefined}
        onOpenAutoFocus={(event) => { event.preventDefault(); field.current?.focus(); }}
        onCloseAutoFocus={(event) => { event.preventDefault(); restoreTriggerFocus(trigger.current?.querySelector('button')); }}>
        <div className="user-resource-row">
          <Dialog.Title>New skin</Dialog.Title>
          <IconButton type="button" label="Close skin editor" terminalLabel="close" disabled={busy} onClick={close}>
            <X size={15} aria-hidden="true" />
          </IconButton>
        </div>
        <form className="user-resource-form" onSubmit={(event) => { event.preventDefault(); void save('create'); }}>
          <div className="user-resource-scroll">
            <label className="settings-input-row"><span>Name</span>
              <input ref={field} required aria-label="Skin name" value={name} disabled={busy} minLength={2} maxLength={48}
                onChange={(event) => { setError(null); setName(event.target.value); }} />
            </label>
            <div className="settings-theme-row">
              <strong>Palette tone</strong>
              <SelectControl label="Palette tone" value={tone} disabled={busy} options={[
                { value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' },
              ]} onValueChange={(next) => { if (next === 'dark' || next === 'light') setTone(next); }} />
            </div>
            <div className="skin-swatches" role="radiogroup" aria-label="Palette colors">
              {colorKeys.map((k) => <AppTooltip key={k} content={colorNames[k]}>
                <input type="radio" name="palette-color" aria-label={colorNames[k]} value={k}
                  style={{ '--swatch': validColor(k) } as CSSProperties} aria-invalid={!hex(colors[k])}
                  checked={key === k} disabled={busy} onChange={() => setKey(k)} />
              </AppTooltip>)}
            </div>
            <ColorField disabled={busy} label={colorNames[key]} value={colors[key]} original={base.palette.colors[key]} fallback={base.palette.colors.accent}
              change={(text) => setColors({ ...colors, [key]: text })} />
            <div className="settings-theme-row">
              <strong>Persistence</strong>
              <SelectControl label="Skin pulse" value={pulse} disabled={busy}
                options={[{ value: 'wave', label: 'Wave' }, { value: 'dither', label: 'Dither' }, { value: 'static', label: 'Static' }]}
                onValueChange={(next) => { if (next === 'wave' || next === 'dither' || next === 'static') setPulse(next); }} />
            </div>
            <div className="skin-designer-preview" style={previewStyle} aria-hidden="true">
              <PersistencePulse preview={pulse} />
            </div>
            <ColorField automatic disabled={busy} label={pulse === 'static' ? 'Rail' : 'Pulse'} value={color}
              original={original?.color ?? ''} fallback={validColor('accent')} change={setColor} />
            {pulse !== 'static' &&
              <label className="skin-designer-period">Cycle
                <input aria-label="Pulse cycle" type="range" min={1600} max={9000} step={50} value={period}
                  style={{ '--progress': (period - 1600) / 74 + '%' } as CSSProperties}
                  aria-valuetext={period / 1000 + ' seconds'} disabled={busy} onChange={(event) => setPeriod(event.target.valueAsNumber)} />
                <span>{period / 1000} s</span>
              </label>}
          </div>
          <div className="user-resource-row">
            {error || validation ? <span className="settings-error" role="alert">{error ?? validation}</span>
              : lowContrast ? <span className="skin-pack-warning" role="status">Low contrast · Text on {lowContrast.token} · {lowContrast.ratio.toFixed(1)}:1</span>
                : <code className="skin-pack-storage">{name.trim().length >= 2 && skinDesignId(name) + '/skin.json'}</code>}
            <IconButton type="button" label="Export new skin" terminalLabel="export" disabled={blocked}
              onClick={() => void save('export')}><Download size={15} aria-hidden="true" /></IconButton>
            <IconButton type="submit" className="user-resource-create" label="Create and preview skin" terminalLabel="create" disabled={blocked}>
              <Check size={16} aria-hidden="true" />
            </IconButton>
          </div>
        </form>
        {discard && <ConfirmDialog title="Discard new skin?" message={name.trim() || 'New skin'}
          cancelLabel="Keep editing" confirmLabel="Discard" onCancel={() => setDiscard(false)} onConfirm={onClose} />}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
