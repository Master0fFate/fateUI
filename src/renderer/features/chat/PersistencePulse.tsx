import './effort-pulse.css';

/** Used in both effort sliders and the active skin preview. */
export function PersistencePulse({ preview }: { preview?: 'wave' | 'dither' | 'static' } = {}) {
  // Separate moving layers keep Chromium from restyling both pseudo-elements on each frame.
  return (
    <i className="effort-pulse" data-preview={preview} aria-hidden="true">
      <i><span /><span /></i>
    </i>
  );
}
