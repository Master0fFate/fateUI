import { AudioLines, CirclePause, Ellipsis, GripVertical, Hand, MicOff, Monitor, MousePointerClick, Pause, Play, Square } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { AppTooltip, restoreTriggerFocus } from '../../components/AppTooltip';
import type { LivePreview, LiveSession } from './useLiveControl';
import { quickCommands, useLiveControlHold } from './useLiveControlHold';

type Point = { x: number; y: number };
const topCenter = { x: 0.5, y: 0 };
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const labels = {
  listening: 'Listening…', thinking: 'Thinking…', executing: 'Executing…', paused: 'Paused', takeover: 'User takeover',
  waiting: 'Waiting', hold: 'Hold to speak', starting: 'Starting…', stopped: 'Stopped',
};

function indicator(phase: LiveSession['phase']) {
  switch (phase) {
    case 'listening': return <svg className="live-wave" viewBox="0 0 52 24" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      {[2, 8, 4, 14, 20, 10, 14, 6, 2].map((n, i) => <line key={i} x1={2 + i * 6} x2={2 + i * 6} y1={12 - n / 2} y2={12 + n / 2} />)}
    </svg>;
    case 'thinking': case 'starting': return <Ellipsis className="live-thinking" />;
    case 'executing': return <MousePointerClick color="var(--theme-accent)" />;
    case 'paused': case 'waiting': return <CirclePause color="var(--theme-warning)" />;
    case 'takeover': return <Hand color="var(--theme-warning)" />;
    case 'hold': case 'stopped': return <MicOff />;
  }
}

interface Props {
  preview: LivePreview;
  session: LiveSession;
  trigger: RefObject<HTMLButtonElement>;
}

export function LiveControlBar({ preview, session, trigger }: Props) {
  const { state, send } = preview;
  const { position, rememberPosition, overlayScale } = state.preferences;
  const [point, setPoint] = useState(position ?? topCenter);
  const controller = useRef<HTMLDivElement>(null);
  const pause = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; dx: number; dy: number; width: number; height: number }>();
  const { id, generation, phase, microphone, status, held } = session;
  const { pushToTalk, quickEnabled, quickShown, highlighted, keepHoldFocus, buttonProps } = useLiveControlHold(preview, session);
  const paused = phase === 'paused' || phase === 'takeover' || phase === 'waiting';
  const stopped = phase === 'stopped';
  const waiting = microphone === 'on' ? 'Waiting · Mic on' : pushToTalk && !held ? 'Waiting · Hold to speak' : 'Waiting';
  const label = phase === 'waiting' ? waiting : labels[phase];
  const shortStatus = status && status.length <= 24 && (phase === 'listening' || phase === 'starting') ? status : label;
  const action = paused ? 'Resume Live Control' : 'Pause Live Control';
  const restingInWait = phase === 'waiting' && !held;
  const statusContent = <>{shortStatus}{shortStatus !== label && <span className="visually-hidden"> · {label}</span>}
    {phase !== 'waiting' && <span className="visually-hidden"> · Mic {microphone}</span>}</>;

  useLayoutEffect(() => {
    if (!drag.current) setPoint(position ?? topCenter);
  }, [position?.x, position?.y]);

  useLayoutEffect(() => {
    if (!stopped && document.activeElement === trigger.current) restoreTriggerFocus(pause.current);
  }, [stopped, trigger]);

  function move(next: Point) {
    setPoint(next);
    if (rememberPosition) void send({ action: 'set-preferences', values: { position: next } });
  }

  function offset(x: number, y: number) {
    const area = controller.current!.parentElement!.getBoundingClientRect();
    const bounds = controller.current!.getBoundingClientRect();
    return { dx: x - bounds.left + area.left, dy: y - bounds.top + area.top,
      width: Math.max(1, area.width - bounds.width), height: Math.max(1, area.height - bounds.height) };
  }

  function dragged(event: React.PointerEvent) {
    const start = drag.current;
    if (start?.id !== event.pointerId) return;
    return { x: clamp((event.clientX - start.dx) / start.width), y: clamp((event.clientY - start.dy) / start.height) };
  }

  return <div className="live-bar-area">
    <div ref={controller} className="live-bar-position" data-push-to-talk={pushToTalk || undefined}
      style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%`, transform: `translate(${-point.x * 100}%, ${-point.y * 100}%)`, fontSize: `${overlayScale * 14}px` }}>
      <div className="live-bar" role="group" aria-label="Live Control" data-phase={phase}>
        <AppTooltip content="Drag or use arrow keys to move. Home resets position.">
          <button type="button" className="live-grip" aria-label="Move Live Control bar" disabled={stopped}
            onPointerDown={(event) => {
              if (event.button !== 0 || drag.current) return;
              keepHoldFocus(event);
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = { id: event.pointerId, ...offset(event.clientX, event.clientY) };
            }}
            onPointerMove={(event) => { const next = dragged(event); if (next) setPoint(next); }}
            onPointerUp={(event) => {
              const next = dragged(event);
              if (!next) return;
              drag.current = undefined;
              move(next);
            }}
            onLostPointerCapture={(event) => { if (drag.current?.id === event.pointerId) drag.current = undefined; }}
            onKeyDown={(event) => {
              if (event.key === 'Home') { event.preventDefault(); move(topCenter); return; }
              const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft');
              const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp');
              if (!dx && !dy) return;
              event.preventDefault();
              const { width, height } = offset(0, 0);
              move({ x: clamp(point.x + dx * 16 / width), y: clamp(point.y + dy * 16 / height) });
            }}>
            <GripVertical aria-hidden="true" />
          </button>
        </AppTooltip>
        <Monitor aria-hidden="true" />
        {pushToTalk ? <>
          <button {...buttonProps} type="button" className="live-hold" aria-label="Hold to speak" title="Hold Space, Enter or the pointer here">
            <span className="live-indicator" aria-hidden="true">
              {held && (phase === 'listening' || phase === 'waiting') ? <AudioLines /> : indicator(restingInWait ? 'hold' : phase)}
            </span>
            <span>{labels[restingInWait ? 'hold' : phase]}</span>
          </button>
          <span className="visually-hidden" role="status" aria-atomic="true">{status ?? statusContent}</span>
        </> : <>
          <span className="live-indicator" aria-hidden="true">{indicator(phase)}</span>
          <span className="live-status" role="status" aria-atomic="true" title={status ?? label} data-extended={shortStatus.length > 15 || undefined}>{statusContent}</span>
        </>}
        <span className="live-bar-divider" />
        <AppTooltip content={action}>
          <button type="button" aria-label={action} ref={pause} disabled={stopped} onPointerDown={keepHoldFocus}
            onClick={() => void send({ action: paused ? 'resume' : 'pause', id, generation })}>
            {paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
          </button>
        </AppTooltip>
        <AppTooltip content="Stop Live Control">
          <button type="button" aria-label="Stop Live Control" className="live-stop" disabled={stopped} onPointerDown={keepHoldFocus}
            onClick={() => void send({ action: 'stop', id })}>
            <Square aria-hidden="true" />
          </button>
        </AppTooltip>
      </div>
      {quickEnabled && <div className="live-quick-slot">
        <div className="live-quick-strip" role="group" aria-label="Push-to-talk shortcuts" aria-hidden={!quickShown}
          data-waiting={phase === 'waiting' || undefined}>
          {quickCommands.map(({ key, glyph, phrase, label, readyOnly }) => {
            const arrow = key === 'ArrowUp' || key === 'ArrowDown';
            return <span key={key} data-ready-only={readyOnly || undefined} data-pressed={key === highlighted || undefined} data-command={phrase}>
              <kbd aria-hidden={arrow || undefined}>{glyph}</kbd>
              {arrow ? <span className="visually-hidden">{key === 'ArrowUp' ? 'Up' : 'Down'} Arrow: {label}</span> : label}
            </span>;
          })}
        </div>
      </div>}
    </div>
  </div>;
}
