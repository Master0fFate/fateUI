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
