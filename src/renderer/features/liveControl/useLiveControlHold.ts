import { useCallback, useLayoutEffect, useRef, useState, type ComponentPropsWithRef, type PointerEvent } from 'react';
import type { LivePreview, LiveSession } from './useLiveControl';

export const quickCommands = [
  { key: 'ArrowUp', glyph: '↑', phrase: 'scroll-up', label: 'Scroll up', readyOnly: true },
  { key: 'ArrowDown', glyph: '↓', phrase: 'scroll-down', label: 'Scroll down', readyOnly: true },
  { key: 'w', glyph: 'W', phrase: 'wait', label: 'Wait', readyOnly: true },
  { key: 'c', glyph: 'C', phrase: 'continue', label: 'Continue', readyOnly: false },
  { key: 'x', glyph: 'X', phrase: 'cancel', label: 'Cancel', readyOnly: false },
  { key: 's', glyph: 'S', phrase: 'stop', label: 'Stop', readyOnly: false },
] as const;

const commandKey = (key: string) => key.length === 1 ? key.toLowerCase() : key;

export function useLiveControlHold({ state, send }: LivePreview, { id, generation, held, phase }: LiveSession) {
  const button = useRef<HTMLButtonElement>(null);
  const gesture = useRef<{ input: string | number; generation: number; released: boolean }>();
  const [gestureGeneration, setGestureGeneration] = useState<number>();
  const [highlighted, setHighlighted] = useState<string>();
  const pushToTalk = state.preferences.listening === 'push-to-talk';
  const quickEnabled = pushToTalk && state.source === 'fixture' && state.preferences.pushToTalkQuickCommands;
  const stopped = phase === 'stopped';
  const blocked = stopped || phase === 'paused' || phase === 'takeover' || (phase === 'starting' && !held);
  const quickShown = quickEnabled && held && gestureGeneration === generation
    && (phase === 'listening' || phase === 'thinking' || phase === 'executing' || phase === 'waiting');

  function press(input: string | number, target: HTMLButtonElement) {
    if (gesture.current?.released === false || held || (phase !== 'hold' && phase !== 'waiting')) return;
    target.focus({ preventScroll: true });
    gesture.current = { input, generation, released: false };
    setGestureGeneration(generation);
    setHighlighted(undefined);
    void send({ action: 'press', id, generation });
  }

  const release = useCallback((input?: string | number) => {
    const current = gesture.current;
    if (!current || current.released || (input !== undefined && current.input !== input)) return;
    current.released = true;
    setGestureGeneration(undefined);
    setHighlighted(undefined);
    void send({ action: 'release', id, generation: current.generation }).then((result) => {
      if (!result && gesture.current === current) void send({ action: 'stop', id });
    });
  }, [id, send]);

  useLayoutEffect(() => { gesture.current = undefined; }, [generation]);
  useLayoutEffect(() => {
    if (!pushToTalk || stopped) return;
    const blur = () => release();
    const visibility = () => { if (document.hidden) release(); };
    window.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', visibility);
      const current = gesture.current;
      gesture.current = undefined;
      if (current && !current.released) void send({ action: 'release', id, generation: current.generation });
    };
  }, [pushToTalk, stopped, release, id, send]);

  function keepHoldFocus(event: PointerEvent) {
    if (gesture.current?.released === false && document.activeElement === button.current) event.preventDefault();
  }

  const buttonProps: ComponentPropsWithRef<'button'> = {
    ref: button, disabled: blocked, 'aria-pressed': held,
    onPointerDown: (event) => {
      if (!event.isTrusted || event.button !== 0 || !event.isPrimary) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      press(event.pointerId, event.currentTarget);
    },
    onPointerMove: (event) => { if (!(event.buttons & 1)) release(event.pointerId); },
    onPointerUp: (event) => release(event.pointerId),
    onPointerCancel: (event) => release(event.pointerId),
    onLostPointerCapture: (event) => release(event.pointerId),
    onBlur: () => release(),
    onContextMenu: (event) => event.preventDefault(),
    onKeyDown: (event) => {
      if (!event.isTrusted || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing
        || document.activeElement !== event.currentTarget || !document.hasFocus()) return;
      const { key } = event;
      if (key === ' ' || key === 'Enter') {
        event.preventDefault();
        if (!event.repeat) press(key, event.currentTarget);
      } else if (key === 'Escape') {
        release();
      } else if (quickShown && gesture.current?.released === false && gesture.current.generation === generation) {
        const command = quickCommands.find((item) => item.key === commandKey(key));
        if (!command) return;
        event.preventDefault();
        if (event.repeat || (phase === 'waiting' && command.readyOnly)) return;
        setHighlighted(command.key);
        void send({ action: 'fixture-phrase', id, generation, phrase: command.phrase, quickCommand: true });
      }
    },
    onKeyUp: (event) => {
      if (highlighted && highlighted === commandKey(event.key)) setHighlighted(undefined);
      release(event.key);
    },
  };
  return { pushToTalk, quickEnabled, quickShown, highlighted, keepHoldFocus, buttonProps };
}
