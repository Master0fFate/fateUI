import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { LiveControlApi, LiveControlInput, LiveControlState } from '../../../shared/contracts/liveControl';
import { getLiveControlApiOptional, subscribeDesktopConnection } from '../../platform/api';
import { ipcErrorMessage } from '../../lib/ipcError';

export type LivePreview = {
  api: LiveControlApi;
  state: LiveControlState & { source: NonNullable<LiveControlState['source']> };
  error: string | null;
  send: (input: LiveControlInput) => Promise<LiveControlState | undefined>;
};

export type LiveSession = NonNullable<LiveControlState['session']>;

export function useLiveControl(): LivePreview | null {
  const api = useSyncExternalStore(subscribeDesktopConnection, getLiveControlApiOptional);
  const [snapshot, setSnapshot] = useState<{ api: LiveControlApi; state: LiveControlState }>();
  const [error, setError] = useState<string | null>(null);
  const current = useRef<{ api: LiveControlApi; accept: (state: LiveControlState) => void; request: number }>();

  useLayoutEffect(() => {
    setSnapshot(undefined);
    setError(null);
    if (!api) return;
    let revision = -1;
    const accept = (state: LiveControlState) => {
      if (current.current !== connection || state.revision < revision) return;
      if (state.revision === revision) {
        if (state.issue) setError(state.issue);
        return;
      }
      revision = state.revision;
      setSnapshot({ api, state });
      setError(null);
    };
    const connection = { api, accept, request: 0 };
    current.current = connection;
    const unsubscribe = api.onLiveControlState(accept);
    void api.getLiveControlState().then(accept).catch(() => {
      if (current.current === connection && revision < 0) void api.getLiveControlState().then(accept).catch(() => undefined);
    });
    return () => { current.current = undefined; unsubscribe(); };
  }, [api]);

  const send = useCallback<LivePreview['send']>(async (input) => {
    const connection = current.current;
    if (!api || connection?.api !== api || getLiveControlApiOptional() !== api) return;
    const request = ++connection.request;
    setError(null);
    try {
      const state = await api.controlLiveControl(input);
      connection.accept(state);
      return state;
    } catch (reason) {
      if (current.current === connection && request === connection.request) {
        setError(input.action === 'stop' ? 'Stop not confirmed. Try the emergency shortcut.'
          : ipcErrorMessage(reason, 'Live Control did not respond. Try again.').slice(0, 300));
      }
    }
  }, [api]);

  if (!api || snapshot?.api !== api || !snapshot.state.source) return null;
  return { api, state: { ...snapshot.state, source: snapshot.state.source }, error, send };
}
