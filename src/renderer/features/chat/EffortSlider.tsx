import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { PersistencePulse } from './PersistencePulse';

const KEY_STEPS: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 2, PageDown: -2 };
// A little hysteresis keeps the label steady at the midpoint between stops.
const DRAG_THRESHOLD = 0.55;
const SETTLE_TIMEOUT_MS = 1_500;

export function EffortSlider<T extends string>({ levels, value, label, disabled, paused, status, format, onChange }: {
  levels: readonly T[];
  value: T;
  label: string;
  disabled: boolean;
  paused?: boolean;
  status?: string | undefined;
  format: (level: T) => string;
  onChange: (level: T) => void;
}) {
  const rail = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ pointer: number; level: number } | null>(null);
  const [settling, setSettling] = useState<number | null>(null);
  const last = Math.max(0, levels.length - 1);
  const locked = disabled || last === 0;
  const index = Math.max(0, levels.indexOf(value));
  const level = Math.min(last, drag?.level ?? settling ?? index);
  const persistent = levels[level] === 'persistence';
  const fraction = last > 0 ? level / last : 0;
  const levelText = format(levels[level]!);
  // Catalog and run-state updates can change the stops under the pointer.
  // Cancel a stale gesture instead of applying its index to another effort.
  const stops = levels.join('\0');
  useEffect(() => {
    setDrag(null);
    setSettling(null);
  }, [locked, stops]);
  useEffect(() => {
    if (settling === null) return;
    if (settling === index) {
      setSettling(null);
      return;
    }
    const timer = setTimeout(() => setSettling(null), SETTLE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [index, settling]);
  const positionAt = (event: PointerEvent<HTMLDivElement>) => {
    const rect = rail.current?.getBoundingClientRect();
    return rect?.width ? Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * last : index;
  };
  const commit = (next: number) => {
    const clamped = Math.min(last, Math.max(0, next));
    setSettling(clamped === index ? null : clamped);
    if (levels[clamped] !== value) onChange(levels[clamped]!);
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (locked || drag || event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    setDrag({ pointer: event.pointerId, level: Math.round(positionAt(event)) });
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (locked || drag?.pointer !== event.pointerId) return;
    const position = positionAt(event);
    if (Math.abs(position - drag.level) >= DRAG_THRESHOLD) {
      setDrag({ pointer: event.pointerId, level: Math.round(position) });
    }
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (locked || drag?.pointer !== event.pointerId) return;
    setDrag(null);
    // A coalesced move may never have reached the preview.
    const position = positionAt(event);
    commit(Math.abs(position - drag.level) >= DRAG_THRESHOLD ? Math.round(position) : drag.level);
  };
  const cancelPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (drag?.pointer === event.pointerId) setDrag(null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (locked) return;
    if (drag) {
      if (event.key === 'Escape') setDrag(null);
      return;
    }
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? last : KEY_STEPS[event.key] === undefined ? null : level + KEY_STEPS[event.key]!;
    if (next === null) return;
    event.preventDefault();
    commit(next);
  };
  return (
    <div
      className="effort-slider"
      role="slider"
      tabIndex={locked ? -1 : 0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={level}
      aria-valuetext={levelText}
      aria-description={persistent ? status : undefined}
      aria-disabled={locked || undefined}
      data-dragging={drag !== null || undefined}
      data-level={level}
      data-max={level === last && !persistent || undefined}
      data-persistence={persistent || undefined}
      style={{ '--effort': `${fraction * 100}%`, '--heat': fraction } as CSSProperties}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={cancelPointer}
      onLostPointerCapture={cancelPointer}
      onBlur={() => setDrag(null)}
      onKeyDown={onKeyDown}
    >
      <div ref={rail} className="effort-slider-rail">
        <i className="effort-slider-track" />
        <i className="effort-slider-fill" />
        {persistent && !paused && <PersistencePulse />}
        <i className="effort-slider-thumb" />
        <span className="effort-slider-value">{persistent && status ? status : levelText}</span>
      </div>
    </div>
  );
}
