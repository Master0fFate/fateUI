import { memo, useLayoutEffect, useRef, useState } from 'react';
import './promptWheel.css';

export interface PromptStop { id: string; row: number; text: string }
export type WheelDestination = { row: number; lastRow: number } | { top: number } | 'start' | 'end';
interface Props {
  prompts: readonly PromptStop[];
  scroller: HTMLElement | null;
  scrollerId: string;
  seek: (target: WheelDestination, smooth: boolean) => (() => void) | void;
}

const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value));
const reduced = () => document.documentElement.dataset.reduceMotion === 'true'
  || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export const promptInset = 12;
export const promptOverscan = 360;

export function promptAnchor(scroller: HTMLElement, lastRow: number, target?: HTMLElement): number {
  const max = scroller.scrollHeight - scroller.clientHeight;
  const span = Math.min(max, promptOverscan);
  const remaining = max - scroller.scrollTop;
  if (span <= 0 || (!target && remaining >= span)) return promptInset;
  const last = scroller.querySelector<HTMLElement>('[data-index="' + lastRow + '"]');
  if (!last) return promptInset;
  const origin = scroller.getBoundingClientRect().top + promptInset;
  const overflow = last.getBoundingClientRect().top - origin - remaining;
  if (overflow <= 0) return promptInset;
  const progress = target
    ? (span - remaining + target.getBoundingClientRect().top - origin) / (span + overflow)
    : (span - remaining) / span;
  return promptInset + overflow * clamp(progress, 1);
}

function readPosition(scroller: HTMLElement, prompts: readonly PromptStop[], max: number): number {
  if (scroller.scrollTop <= .5) return 0;
  if (scroller.scrollTop >= max - .5) return prompts.length - 1;
  const rows = scroller.querySelector('[data-testid="virtuoso-item-list"]')?.children;
  if (!rows?.length) return 0;
  const top = scroller.getBoundingClientRect().top + promptAnchor(scroller, prompts[prompts.length - 1]!.row);
  let low = 0, high = rows.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (rows[mid]!.getBoundingClientRect().bottom <= top) low = mid + 1;
    else high = mid;
  }
  const first = rows[low]!;
  const row = Number(first.getAttribute('data-index'));
  const box = first.getBoundingClientRect();
  const fraction = clamp((top - box.top) / Math.max(1, box.height), 1);
  const offset = row - low;
  low = 0;
  high = prompts.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (prompts[mid]!.row <= row) low = mid + 1;
    else high = mid;
  }
  if (!low || low === prompts.length) return low ? low - 1 : 0;
  const start = prompts[low - 1]!.row;
  const end = prompts[low]!.row;
  const from = rows[start - offset]?.getBoundingClientRect().top;
  const to = rows[end - offset]?.getBoundingClientRect().top;
  const progress = from !== undefined && to !== undefined && to > from
    ? (top - from) / (to - from) : (row + fraction - start) / (end - start);
  return low - 1 + clamp(progress, 1);
}

function marks(position: number, count: number, height: number, spacing: number) {
  const radius = Math.max(10, height / 2 - 7);
  const range = Math.min(8, Math.max(1.5, radius * 1.4 / spacing));
  const result = [];
  for (let i = Math.max(0, Math.ceil(position - range)); i <= Math.min(count - 1, position + range); ++i) {
    const distance = i - position;
    const t = distance / range;
    const y = radius * (.72 * Math.sin(t * Math.PI / 2) + .28 * t);
    const weight = Math.max(0, 1 - Math.abs(distance));
    const opacity = (.3 + .24 * (1 - Math.abs(t)) + .46 * weight) * Math.min(1, (range - Math.abs(distance)) * 1.5);
    result.push({ i, y, weight, opacity });
  }
  return result;
}

function excerpt(prompt: PromptStop) {
  const text = prompt.text.slice(0, 640).replace(/\s+/gu, ' ').trim();
  if (!text) return 'Attachment';
  const characters = Array.from(text);
  return characters.length > 150 ? characters.slice(0, 149).join('') + '…' : text;
}

const empty = { position: 0, count: 0, height: 0, spacing: 17, preview: -1, dragging: false };
type Grab = {
  id: number; x: number; y: number; start: number; stop: number; moved: boolean;
  time: number; velocity: number;
};

export const PromptWheel = memo(function PromptWheel({ prompts, scroller, scrollerId, seek }: Props) {
  const rail = useRef<HTMLDivElement>(null);
  const [view, setView] = useState(empty);
  const byPrompt = prompts.length >= 2;

  useLayoutEffect(() => {
    const el = rail.current;
    if (!el || !scroller) return;
    let position = 0, count = 0, max = 0, height = 0, spacing = 17;
    let frame = 0, glide = 0, delta = 0, direction = 0, lastWheel = 0, lastTarget = -1;
    let lastKey = -Infinity;
    let grab: Grab | null = null;
    let cancelSeek: (() => void) | void;
    let hover: number | null = null;
    let focus = document.activeElement === el;
    let seeking = false;
    const nearest = (y: number) => {
      let best = -1;
      let gap = Math.max(10, spacing * .65);
      for (const tick of marks(position, count, height, spacing)) {
        const d = Math.abs(tick.y - y);
        if (d < gap && tick.opacity > .05) { best = tick.i; gap = d; }
      }
      return best;
    };
    const paint = () => {
      const dragging = Boolean(grab?.moved || glide);
      const preview = dragging || focus || seeking ? Math.round(position) : hover === null ? -1 : nearest(hover);
      const next = { position, count, height, spacing, preview, dragging };
      setView((old) => old.count === next.count && old.height === next.height && old.preview === next.preview
        && old.spacing === next.spacing && old.dragging === next.dragging && Math.abs(old.position - next.position) < .001 ? old : next);
    };
    const read = () => {
      frame = 0;
      max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const page = Math.max(40, (el.parentElement?.clientHeight ?? scroller.clientHeight) * .85);
      count = max <= 1 ? 0 : byPrompt ? prompts.length : 1 + Math.ceil(max / page);
      if (!count) position = 0;
      else if (!grab?.moved && !glide) position = byPrompt
        ? readPosition(scroller, prompts, max) : clamp(scroller.scrollTop / max, 1) * (count - 1);
      paint();
    };
    const queueRead = () => { if (!frame) frame = requestAnimationFrame(read); };
    const measure = () => {
      height = el.clientHeight;
      spacing = parseFloat(getComputedStyle(el).getPropertyValue('--skin-wheel-spacing')) || 17;
    };
    const jump = (index: number, smooth = true) => {
      if (!count) return;
      lastTarget = clamp(Math.round(index), count - 1);
      const target = byPrompt ? { row: prompts[lastTarget]!.row, lastRow: prompts[count - 1]!.row }
        : { top: max * lastTarget / (count - 1) };
      cancelSeek?.();
      cancelSeek = seek(target, smooth && !reduced());
      queueRead();
    };
    const stopGlide = () => {
      cancelSeek?.();
      cancelSeek = undefined;
      if (glide) cancelAnimationFrame(glide);
      glide = 0;
    };
    const scrub = (next: number) => {
      const before = Math.round(position);
      position = clamp(next, Math.max(0, count - 1));
      if (before !== Math.round(position)) jump(position, false);
      paint();
    };
    const coast = (velocity: number) => {
      let last = performance.now();
      const tick = (now: number) => {
        const elapsed = Math.min(48, Math.max(1, now - last));
        const decay = Math.exp(-elapsed / 64);
        last = now;
        scrub(position + velocity * 64 * (1 - decay));
        velocity *= decay;
        if (position <= 0 || position >= count - 1 || Math.abs(velocity) < .004 || reduced()) {
          glide = 0;
          jump(position);
          queueRead();
        } else glide = requestAnimationFrame(tick);
      };
      glide = requestAnimationFrame(tick);
    };
    const hit = (event: PointerEvent) => {
      const bounds = el.getBoundingClientRect();
      return event.clientY - bounds.top - bounds.height / 2;
    };
    const down = (event: PointerEvent) => {
      if (!event.isPrimary || event.button !== 0 || !count) return;
      event.preventDefault();
      stopGlide();
      el.setPointerCapture(event.pointerId);
      hover = hit(event);
      grab = { id: event.pointerId, x: event.clientX, y: event.clientY, start: position, stop: nearest(hover),
        moved: false, velocity: 0, time: event.timeStamp };
      focus = seeking = false;
      paint();
    };
    const move = (event: PointerEvent) => {
      if (!grab) {
        hover = hit(event);
        focus = seeking = false;
        paint();
        return;
      }
      if (event.pointerId !== grab.id) return;
      const travel = grab.y - event.clientY;
      if (!grab.moved && Math.abs(travel) < 4) return;
      grab.moved = true;
      const next = clamp(grab.start + travel / spacing, Math.max(0, count - 1));
      const elapsed = Math.max(6, event.timeStamp - grab.time);
      const speed = Math.max(-.065, Math.min(.065, (next - position) / elapsed));
      grab.velocity = elapsed > 90 ? 0 : .45 * grab.velocity + .55 * speed;
      grab.time = event.timeStamp;
      scrub(next);
    };
    const release = (event: PointerEvent) => {
      if (event.pointerId !== grab?.id) return;
      const held = grab;
      grab = null;
      if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId);
      hover = null;
      if (event.type === 'pointerup') {
        if (held.moved && Math.abs(held.velocity) > .02 && event.timeStamp - held.time < 60 && !reduced()) coast(held.velocity);
        else if (held.moved) jump(position);
        else if (held.stop >= 0 && Math.hypot(event.clientX - held.x, event.clientY - held.y) < 5) jump(held.stop);
      }
      queueRead();
    };
    const leave = () => { hover = null; seeking = false; paint(); };
    const onFocus = () => { focus = true; paint(); };
    const blur = () => { stopGlide(); focus = false; leave(); };
    const interrupt = () => {
      stopGlide();
      lastTarget = -1;
      lastKey = -Infinity;
      delta = direction = lastWheel = 0;
      seeking = focus = false;
      queueRead();
    };
    const key = (event: KeyboardEvent) => {
      if (event.metaKey || event.altKey || event.ctrlKey || !count) return;
      const current = lastTarget < 0 ? Math.round(position) : lastTarget;
      const steps: Record<string, number> = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1, PageUp: -5, PageDown: 5 };
      const step = steps[event.key];
      if (event.key === 'Escape') { interrupt(); blur(); return; }
      if (step === undefined && event.key !== 'Home' && event.key !== 'End') return;
      event.preventDefault();
      event.stopPropagation();
      stopGlide();
      focus = true;
      const animate = !event.repeat && event.timeStamp - lastKey >= 120;
      lastKey = event.timeStamp;
      if (step !== undefined) jump(current + step, animate);
      else {
        lastTarget = event.key === 'End' ? count - 1 : 0;
        seek(event.key === 'End' ? 'end' : 'start', false);
      }
      queueRead();
    };
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || !count || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      event.preventDefault();
      if (grab) return;
      const now = performance.now();
      if (now - lastWheel > 220 || direction * event.deltaY < 0 || glide) interrupt();
      direction = Math.sign(event.deltaY);
      lastWheel = now;
      const unit = event.deltaMode === 1 ? 3 : event.deltaMode === 2 ? 1 :
        document.documentElement.dataset.platform === 'darwin' ? 45 : 100;
      delta += event.deltaY / unit;
      const steps = Math.round(delta);
      if (!steps) return;
      delta -= steps;
      seeking = true;
      jump((lastTarget < 0 ? Math.round(position) : lastTarget) + Math.max(-8, Math.min(steps, 8)));
    };

    const listeners = new AbortController();
    const { signal } = listeners;
    el.addEventListener('wheel', wheel, { passive: false, signal });
    el.addEventListener('keydown', key, { signal });
    el.addEventListener('focus', onFocus, { signal });
    el.addEventListener('blur', blur, { signal });
    el.addEventListener('pointerdown', down, { signal });
    el.addEventListener('pointermove', move, { signal });
    el.addEventListener('pointerleave', leave, { signal });
    el.addEventListener('pointerup', release, { signal });
    el.addEventListener('pointercancel', release, { signal });
    el.addEventListener('lostpointercapture', release, { signal });
    scroller.addEventListener('scroll', queueRead, { signal, passive: true });
    scroller.addEventListener('wheel', interrupt, { signal, passive: true });
    scroller.addEventListener('touchstart', interrupt, { signal, passive: true });
    scroller.addEventListener('pointerdown', interrupt, { signal, passive: true });
    scroller.addEventListener('keydown', interrupt, { signal });
    const observer = new ResizeObserver(() => { measure(); queueRead(); });
    observer.observe(el);
    observer.observe(scroller);
    const list = scroller.querySelector('[data-testid="virtuoso-item-list"]');
    if (list) observer.observe(list);
    measure();
    read();
    return () => {
      listeners.abort();
      stopGlide();
      observer.disconnect();
      if (grab && el.hasPointerCapture(grab.id)) el.releasePointerCapture(grab.id);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [byPrompt, prompts, scroller, seek]);

  const ticks = marks(view.position, view.count, view.height, view.spacing);
  const current = Math.round(view.position);
  const preview = ticks.find(({ i }) => i === view.preview);
  const title = (index: number) => byPrompt && prompts[index]
    ? excerpt(prompts[index]) : 'Page ' + (index + 1) + ' of ' + view.count;
  return <div className="prompt-wheel-slot">
    <div ref={rail} className="prompt-wheel" role="scrollbar" aria-roledescription="Prompt wheel"
      aria-hidden={!view.count} aria-label="Conversation scroll position" aria-controls={scrollerId} aria-orientation="vertical"
      aria-valuemin={1} aria-valuemax={Math.max(1, view.count)} aria-valuenow={current + 1}
      aria-valuetext={byPrompt ? 'Prompt ' + (current + 1) + ' of ' + view.count + ', ' + title(current) : title(current)}
      tabIndex={view.count ? 0 : -1} data-visible={Boolean(view.count)} data-dragging={view.dragging}>
      {ticks.map(({ i, y, weight, opacity }) => (
        <span key={byPrompt ? prompts[i]?.id ?? i : i} className="prompt-wheel-mark" aria-hidden="true" data-active={current === i || undefined}
          style={{ transform: 'translateY(calc(' + y + 'px - 50%)) scaleX(' + (1 + weight + (preview?.i === i ? .24 : 0)) + ')',
            opacity: preview?.i === i ? 1 : opacity }} />
      ))}
      {preview && <span className="prompt-wheel-preview" aria-hidden="true" dir="auto"
        style={{ top: 'calc(50% + ' + preview.y + 'px)' }}>
        {byPrompt && <b>#{preview.i + 1} </b>}{title(preview.i)}
      </span>}
    </div>
  </div>;
});
