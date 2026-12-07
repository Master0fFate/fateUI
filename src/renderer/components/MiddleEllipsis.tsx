import { useLayoutEffect, useRef, useState } from 'react';
import './middle-ellipsis.css';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
let canvas: CanvasRenderingContext2D | null = null;

function fitMiddle(value: string, width: number, style: CSSStyleDeclaration): string {
  const context = canvas ??= document.createElement('canvas').getContext('2d');
  if (!context) return value;
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  context.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing;
  context.wordSpacing = style.wordSpacing === 'normal' ? '0px' : style.wordSpacing;
  const offsets = Array.from(segmenter.segment(value), ({ index }) => index);
  let best = '…';
  let low = 2;
  let high = offsets.length - 1;
  while (low <= high) {
    const kept = (low + high) >>> 1;
    const start = offsets[Math.ceil(kept / 2)];
    const end = offsets[offsets.length - Math.floor(kept / 2)] ?? value.length;
    const candidate = `${value.slice(0, start)}…${value.slice(end)}`;
    if (context.measureText(candidate).width <= width) {
      best = candidate;
      low = kept + 1;
    } else high = kept - 1;
  }
  return best;
}

export function MiddleEllipsis({ value, className }: { value: string; className?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const sizer = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(value);
  const clipped = value !== shown;

  useLayoutEffect(() => {
    const element = box.current;
    const natural = sizer.current;
    if (!element || !natural) return;
    const update = () => {
      const available = element.getBoundingClientRect().width;
      const fits = natural.getBoundingClientRect().width <= available;
      setShown(fits || !available ? value : fitMiddle(value, available, getComputedStyle(natural)));
    };
    update();
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    observer.observe(natural);
    return () => observer.disconnect();
  }, [value]);

  return <span ref={box} className={className ? `middle-ellipsis ${className}` : 'middle-ellipsis'}>
    <span ref={sizer} className="middle-ellipsis-sizer" aria-hidden="true" data-value={value} />
    <span className="middle-ellipsis-label" aria-hidden={clipped || undefined}>{shown}</span>
    {clipped && <span className="visually-hidden">{value}</span>}
  </span>;
}
