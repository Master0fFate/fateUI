import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { getDesktopApiOptional } from '../platform/api';

interface ComputerUseSwitchState {
  supported: boolean;
  on: boolean;
  busy: boolean;
  issue: string | null;
}

let state: ComputerUseSwitchState = { supported: false, on: false, busy: false, issue: null };
let loaded = false;
let revision = 0;
const listeners = new Set<() => void>();

function publish(next: Partial<ComputerUseSwitchState>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function load() {
  const desktop = getDesktopApiOptional();
  if (loaded || typeof desktop?.getComputerUseState !== 'function') return;
  loaded = true;
  const initial = revision;
  const unsubscribe = desktop.onComputerUseState((live) => {
    revision++;
    publish({ supported: live.supported, on: live.enabled, issue: live.issue });
  });
  void desktop.getComputerUseState().then((live) => {
    if (initial === revision) publish({ supported: live.supported, on: live.enabled, issue: live.issue });
  }).catch(() => {
    unsubscribe();
    loaded = false;
  });
}

async function change(next: boolean) {
  const desktop = getDesktopApiOptional();
  if (!desktop || state.busy) return;
  const request = ++revision;
  publish({ busy: true, issue: null });
  try {
    const live = await desktop.setComputerUseEnabled(next);
    if (request === revision) publish({ supported: live.supported, on: live.enabled, issue: live.issue });
  } catch (error) {
    if (request === revision) publish({ issue: error instanceof Error ? error.message : 'Computer use could not be changed.' });
  } finally {
    publish({ busy: false });
  }
}

export function useComputerUseSwitch() {
  useEffect(load, []);
  const current = useSyncExternalStore(subscribe, () => state);
  const toggle = useCallback((next: boolean) => change(next), []);
  return { ...current, toggle };
}
