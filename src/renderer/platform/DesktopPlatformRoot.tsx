import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { App } from '../app/App';
import './desktop-connections.css';
import { getDesktopConnectionsOptional, getDesktopConnectionRevision, getDesktopConnectionState,
  getFateApiOptional, initializeDesktopConnections, subscribeDesktopConnection } from './api';
import type { ConnectionProfile } from '../../shared/contracts/connections';
import { ExecutionHostContext, type ExecutionHost } from './executionHost';
import { DesktopHomeProvider } from './desktopHome';

/**
 * Native selection is resolved before local hydration. An unavailable remote remains remote.
 * This root draws nothing above the workbench: the host controls live in Settings → Hosts and
 * in one button of the workspace header, so the first row of the window stays the title bar.
 */
export function DesktopPlatformRoot() {
  useSyncExternalStore(subscribeDesktopConnection, getDesktopConnectionRevision, getDesktopConnectionRevision);
  const connections = getDesktopConnectionsOptional();
  const state = getDesktopConnectionState();
  const [profiles, setProfiles] = useState<readonly ConnectionProfile[]>([]);
  const [profilesFailed, setProfilesFailed] = useState(false);
  const profileRequest = useRef(0);
  const [initialized, setInitialized] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  useEffect(() => {
    let active = true;
    if (!connections) { setInitialized(true); return; }
    const request = ++profileRequest.current;
    void Promise.allSettled([initializeDesktopConnections(), connections.listConnectionProfiles()]).then(([selection, list]) => {
      if (!active) return;
      if (selection.status === 'rejected') setError('The saved execution host is unavailable. Select a host to continue.');
      if (request === profileRequest.current) {
        setProfiles(list.status === 'fulfilled' ? list.value : []);
        setProfilesFailed(list.status === 'rejected');
      }
      setInitialized(true);
    });
    return () => { active = false; };
  }, [connections]);
  const host = useMemo<ExecutionHost | null>(() => {
    if (!connections) return null;
    const run = async (action: () => Promise<unknown>) => {
      if (busyRef.current) return;
      busyRef.current = true; setBusy(true); setError(null);
      try { await action(); await initializeDesktopConnections(); }
      catch { setError('Host selection or connection was not confirmed. No local fallback was made.'); }
      finally { busyRef.current = false; setBusy(false); }
    };
    return {
      api: connections, state, profiles, profilesFailed, busy, error,
      select: (id, connect = false) => void run(async () => {
        const current = getDesktopConnectionState();
        const selection = id === 'local' ? { kind: 'local' as const } : { kind: 'remote' as const, profileId: id };
        const selected = connect && current?.kind === 'remote' && current.profile?.id === id
          ? current : await connections.selectConnectionProfile(selection);
        if (connect && selected.kind === 'remote' && selected.profile?.id === id
          && ['disconnected', 'error', 'incompatible'].includes(selected.status)) await connections.connectConnection(selected.generation);
      }),
      connect: () => void run(() => getFateApiOptional()!.remote!.connect()),
      disconnect: () => void run(() => getFateApiOptional()!.remote!.disconnect()),
      reloadProfiles: async (retiredId) => {
        const request = ++profileRequest.current;
        try {
          const rows = await connections.listConnectionProfiles();
          if (request !== profileRequest.current) return;
          setProfiles(rows);
          setProfilesFailed(false);
        } catch (reason) {
          if (request === profileRequest.current) {
            if (retiredId) setProfiles((rows) => rows.filter(({ id }) => id !== retiredId));
            setProfilesFailed(true);
          }
          throw reason;
        }
      },
    };
  }, [connections, state, profiles, profilesFailed, busy, error]);
  const ready = state?.kind === 'remote' && ['observing', 'controlling', 'synchronizing'].includes(state.status);
  const key = state ? `${state.kind}:${state.generation}:${state.profile?.id ?? ''}:${state.serverEpoch ?? ''}:${ready}` : 'selection-unconfirmed';
  return <ExecutionHostContext.Provider value={host}>
    <div className="desktop-platform-root">
      <DesktopHomeProvider>
        {initialized ? <App key={key} /> : <p className="desktop-platform-status" role="status">Checking the saved execution host. Local execution has not started.</p>}
      </DesktopHomeProvider>
    </div>
  </ExecutionHostContext.Provider>;
}
