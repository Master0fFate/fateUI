import { useCallback, useEffect, useRef, useState } from 'react';
import type { UpdateState } from '../../../shared/contracts/ipc';
import { getDesktopApiOptional, hasCapability } from '../../platform/api';
import type { DesktopOnlyApi } from '../../platform/DesktopFateApi';
import { useUiStore } from '../../stores/uiStore';
import { readyUpdateTitle, updateActions } from './updatePresentation';

const readyNotices = new WeakMap<DesktopOnlyApi, Set<string>>();

export function useAppUpdate() {
  const [state, setState] = useState<UpdateState | null>(null);
  const revision = useRef(-1);
  const source = useRef<DesktopOnlyApi | null>(null);
  const toastId = useRef<number | null>(null);
  const receive = useCallback((next: UpdateState) => {
    const desktop = source.current;
    if (!desktop || next.revision <= revision.current) return;
    revision.current = next.revision;
    setState(next);

    const ui = useUiStore.getState();
    const readyKey = next.status === 'ready' && next.action ? JSON.stringify([next.version, next.action]) : null;
    if (ui.toast?.updateKey && ui.toast.updateKey !== readyKey) ui.dismissToast();
    if (!readyKey || !next.action) return;
    let notified = readyNotices.get(desktop);
    if (!notified) readyNotices.set(desktop, notified = new Set());
    if (!next.message && notified.has(readyKey)) return;
    notified.add(readyKey);
    ui.showToast({
      kind: next.message ? 'warning' : 'info',
      title: next.message ? 'Could not open the update' : readyUpdateTitle(next.version),
      message: next.message ?? updateActions[next.action].ready,
      updateKey: readyKey,
    });
    toastId.current = useUiStore.getState().toast?.id ?? null;
  }, []);

  useEffect(() => {
    const desktop = getDesktopApiOptional();
    if (!hasCapability('updater') || typeof desktop?.getUpdateState !== 'function' || typeof desktop.onUpdateState !== 'function') return;
    source.current = desktop;
    let active = true;
    const listen = (snapshot: UpdateState) => { if (active) receive(snapshot); };
    const unsubscribe = desktop.onUpdateState(listen);
    void desktop.getUpdateState().then(listen).catch(() => undefined);
    return () => {
      active = false;
      source.current = null;
      unsubscribe();
      queueMicrotask(() => {
        const ui = useUiStore.getState();
        if (!source.current && ui.toast?.id === toastId.current) ui.dismissToast();
      });
    };
  }, [receive]);

  return { state, receive };
}
