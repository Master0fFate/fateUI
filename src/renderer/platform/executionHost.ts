import { createContext, useContext } from 'react';
import type { ConnectionProfile, DesktopConnectionApi, DesktopConnectionState } from '../../shared/contracts/connections';

/** The desktop's choice of execution host. One owner (the platform root) holds it. */
export interface ExecutionHost {
  readonly api: DesktopConnectionApi;
  /** Null until the saved selection is confirmed. Never treat null as local. */
  readonly state: DesktopConnectionState | null;
  readonly profiles: readonly ConnectionProfile[];
  readonly profilesFailed: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  /** 'local' or the ID of a saved profile. */
  select(id: string, connect?: boolean): void;
  connect(): void;
  disconnect(): void;
  /** After an acknowledged removal or replacement, the old ID can no longer be selected. */
  reloadProfiles(retiredId?: string): Promise<void>;
}

export function profileName(profile: ConnectionProfile, profiles: readonly ConnectionProfile[]) {
  const others = profiles.filter((other) => other.label === profile.label && other.id !== profile.id);
  if (!others.length) return profile.label;
  const suffix = profile.id.slice(-8);
  return `${profile.label} · ${others.some((other) => other.id.endsWith(suffix)) ? profile.id : suffix}`;
}

export const ExecutionHostContext = createContext<ExecutionHost | null>(null);

/** Null in the browser client and in a desktop build without host connections. */
export function useExecutionHost(): ExecutionHost | null {
  return useContext(ExecutionHostContext);
}
