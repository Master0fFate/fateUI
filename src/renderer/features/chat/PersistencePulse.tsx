import './effort-pulse.css';

/** Used in both effort sliders and the active skin preview. */
export function PersistencePulse({ preview }: { preview?: 'wave' | 'dither' | 'static' } = {}) {
  return <i className="effort-pulse" data-preview={preview} aria-hidden="true"><i /></i>;
}
