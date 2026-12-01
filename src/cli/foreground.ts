import type { CoreShutdownResult } from '../core/lifecycle/CoreLifecycle';
export interface ForegroundHost {
  stop(): Promise<CoreShutdownResult>;
  /** A network host must include transport-owned writers, not only core cleanup. */
  settled?(): Promise<void> | null;
  readonly core: { readonly lifecycle: { settled(): Promise<void> | null } };
}
export interface HostSignals {
  on(signal: 'SIGINT' | 'SIGTERM' | 'SIGHUP', listener: () => void): unknown;
  off(signal: 'SIGINT' | 'SIGTERM' | 'SIGHUP', listener: () => void): unknown;
}
/** A failed or timed-out stop cannot exit and abandon the retained profile lock. */
export async function runForegroundHost<T extends ForegroundHost>(start: T | (() => Promise<T>), signals: HostSignals = process,
  write: (text: string) => void = (text) => { process.stderr.write(text); }, onReady?: (server: T) => void): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const retention = setInterval(() => undefined, 60_000);
    let server: T | null = typeof start === 'function' ? null : start;
    let requested = false, stopping = false;
    let failure: unknown;
    const settled = () => {
      clearInterval(retention);
      signals.off('SIGINT', requestStop); signals.off('SIGTERM', requestStop); signals.off('SIGHUP', requestStop);
      if (failure !== undefined) reject(failure); else resolve();
    };
    const requestStop = () => {
      requested = true;
      if (stopping || !server) return;
      stopping = true;
      const host = server;
      void host.stop().then(async (result) => {
        if (result.status === 'settled') { settled(); return; }
        write('Host shutdown is incomplete. The process retains ownership. Inspect the host before recovery.\n');
        const actual = host.settled ? host.settled() : host.core.lifecycle.settled();
        if (actual) {
          try { await actual; write('Host shutdown has now settled.\n'); settled(); }
          catch { return; }
        }
      }).catch(() => { write('Host shutdown failed. The process retains ownership. Inspect the host before recovery.\n'); });
    };
    signals.on('SIGINT', requestStop); signals.on('SIGTERM', requestStop); signals.on('SIGHUP', requestStop);
    if (typeof start === 'function') {
      void Promise.resolve().then(start).then((host) => {
        server = host;
        if (requested) { requestStop(); return; }
        try { onReady?.(host); } catch (error) { failure = error; requestStop(); }
      }, (error) => { failure = error; settled(); });
    } else if (onReady) {
      try { onReady(start); } catch (error) { failure = error; requestStop(); }
    }
  });
}
