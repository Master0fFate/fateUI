import { useLayoutEffect, useRef } from 'react';
import type { LiveControlFixturePhrase } from '../../../shared/contracts/liveControl';
import { useUiStore } from '../../stores/uiStore';
import type { LivePreview, LiveSession } from './useLiveControl';

const samples = [
  ['scroll-down', 'Scroll down'], ['scroll-up', 'Scroll up'], ['repeat-partial', 'Repeat partial ×5'],
  ['wait', 'Wait'], ['continue', 'Continue'], ['cancel', 'Cancel'], ['unclear', 'Unclear'], ['stop', 'Say stop'],
] as const;
const rows = Array.from({ length: 40 }, (_, index) => `Sample row ${String(index + 1).padStart(2, '0')}`);

interface Props {
  preview: LivePreview;
  session: LiveSession;
}

function HoldToTalk({ preview: { send, state }, session: { id, generation, held, phase } }: Props) {
  const pressed = useRef<string | number>();
  const blocked = phase === 'paused' || phase === 'takeover';
  function press(key: string | number) {
    if (blocked || pressed.current !== undefined || held) return;
    pressed.current = key;
    void send({ action: 'press', id, generation });
  }
  function release(key = pressed.current) {
    if (key === undefined || pressed.current !== key) return;
    pressed.current = undefined;
    void send({ action: 'release', id, generation }).then((result) => {
      if (!result) void send({ action: 'stop', id });
    });
  }
  useLayoutEffect(() => {
    const blur = () => release();
    window.addEventListener('blur', blur);
    return () => { window.removeEventListener('blur', blur); release(); };
  }, [id, generation, send]);
  return <button type="button" className="live-hold" aria-pressed={held} disabled={blocked}
    onPointerDown={(event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      press(event.pointerId);
    }}
    onPointerUp={(event) => release(event.pointerId)} onPointerCancel={(event) => release(event.pointerId)}
    onLostPointerCapture={(event) => release(event.pointerId)} onBlur={() => release()}
    onContextMenu={(event) => event.preventDefault()}
    onKeyDown={(event) => {
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        if (!event.repeat) press(event.key);
      } else if (event.key === 'Escape') release();
      else if (held && state.source === 'fixture' && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault();
        if (!event.repeat) void send({ action: 'fixture-phrase', id, generation, phrase: event.key === 'ArrowDown' ? 'scroll-down' : 'scroll-up' });
      }
    }} onKeyUp={(event) => release(event.key)}>Hold to speak</button>;
}

export function SamplePreview({ preview, session }: Props) {
  const { state, send, error } = preview;
  const { id, generation, phase, fixturePosition, microphone, scrollCount, held, status } = session;
  const fixture = state.source === 'fixture';
  const emergency = navigator.platform.toLowerCase().includes('mac') ? 'Option+Shift+Esc' : 'Alt+Shift+Esc';
  const pushToTalk = state.preferences.listening === 'push-to-talk';
  const suspended = phase === 'paused' || phase === 'takeover';
  const target = useRef<HTMLDivElement>(null);
  const takeoverGeneration = useRef<number>();
  const issue = error || state.issue;

  useLayoutEffect(() => {
    if (suspended) return;
    takeoverGeneration.current = undefined;
    const list = target.current;
    const row = list?.children.item(fixturePosition);
    if (list && row instanceof HTMLElement) list.scrollTop = row.offsetTop;
  }, [fixturePosition, suspended]);

  function takeover(event: React.SyntheticEvent) {
    if (!event.isTrusted || suspended || takeoverGeneration.current === generation) return;
    takeoverGeneration.current = generation;
    void send({ action: 'takeover', id, generation }).then((result) => {
      if (!result && takeoverGeneration.current === generation) takeoverGeneration.current = undefined;
    });
  }

  function phrase(value: LiveControlFixturePhrase) {
    if (fixture) void send({ action: 'fixture-phrase', phrase: value, id, generation });
  }

  return <section className="live-sample" tabIndex={0} aria-label="Live Control preview">
    <div className="live-sample-heading">
      <strong>Live Control preview</strong>
      <span data-microphone={microphone}>Mic {microphone}</span>
    </div>
    <p>{fixture ? 'Simulated speech.' : 'English Live · Test audio.'} Only this sample list moves.</p>
    {issue && <p role="alert">{issue}</p>}
    {status && (status.length > 24 || suspended || phase === 'waiting') && <p role="status">{status}</p>}
    {suspended && !fixture && <button type="button" onClick={() => useUiStore.getState().openSettingsSection('voice')}>Choose microphone</button>}
    {pushToTalk && <div className="live-sample-hold">
      <HoldToTalk preview={preview} session={session} />
      <span>{fixture ? 'Hold Space and press ↑ or ↓, or click a phrase.' : 'Hold this button or press and hold Space here.'}</span>
    </div>}
    <div ref={target} className="live-sample-list" tabIndex={0} role="region" aria-label="Sample scroll target"
      onWheel={takeover} onPointerDown={takeover}
      onKeyDown={(event) => {
        if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageUp', 'PageDown', ' '].includes(event.key)) takeover(event);
      }}>
      {rows.map((row, i) => <div key={row} aria-current={i === fixturePosition ? 'step' : undefined}>{row}</div>)}
    </div>
    {fixture ? <div className="live-phrases" role="group" aria-label="Sample phrases">
      {samples.map(([value, name]) => <button type="button" key={value} onMouseDown={(event) => { if (held) event.preventDefault(); }}
        disabled={suspended || phase === 'starting' || (pushToTalk && !held) || (phase === 'waiting' && !['continue', 'cancel', 'stop'].includes(value))}
        onClick={() => phrase(value)}>{name}</button>)}
    </div> : <p>Say “scroll down”, “scroll up”, “wait”, “continue” or “stop”.</p>}
    <div className="live-sample-footer"><span>{scrollCount} {scrollCount === 1 ? 'step' : 'steps'}</span><span>Stop · {emergency}</span></div>
  </section>;
}
