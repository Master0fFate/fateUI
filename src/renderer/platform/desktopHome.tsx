import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createStore } from 'zustand/vanilla';
import type { RegisteredWorkspace } from '../stores/runtimeStore';

export interface HomeFolder {
  path: string;
  name: string;
  branch: string | null;
}

export interface HomeAdmission {
  status: 'accepted' | 'not-started' | 'unconfirmed';
  message?: string;
  sessionId?: string;
}

export interface ExecutionHomeDesktopApi {
  inspectHomeFolder?(input: { path?: string }): Promise<HomeFolder | null>;
  startHomeChat?(input: { generation: number; projectPath: string; branch: string | null; text: string }): Promise<HomeAdmission>;
}

export interface HomeRemoteBinding {
  generation: number;
  profileId: string;
  hostId: string;
  serverEpoch: string;
}

interface HomeDraft {
  view: 'home' | 'session';
  navigation: number;
  text: string;
  local: (HomeFolder & { generation: number }) | null;
  remote: (HomeRemoteBinding & { workspace: RegisteredWorkspace }) | null;
  attempt: { target: string; status: 'sending' | 'unconfirmed' } | null;
  openHome(): void;
  openSession(origin?: number): void;
}

const createDesktopHomeStore = () => createStore<HomeDraft>((set) => ({
  view: 'home', navigation: 0, text: '', local: null, remote: null, attempt: null,
  openHome: () => set((state) => ({ view: 'home', navigation: state.navigation + 1 })),
  openSession: (origin) => set((state) => origin === undefined || state.navigation === origin
    ? { view: 'session', navigation: state.navigation + 1 } : state),
}));

const DesktopHomeContext = createContext<ReturnType<typeof createDesktopHomeStore> | null>(null);

export function DesktopHomeProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createDesktopHomeStore);
  return <DesktopHomeContext.Provider value={store}>{children}</DesktopHomeContext.Provider>;
}

export function useDesktopHomeStore() { return useContext(DesktopHomeContext); }

const noSubscription = () => () => undefined;
const sessionView = () => 'session' as const;
export function useDesktopHomeView() {
  const store = useDesktopHomeStore();
  return useSyncExternalStore(store?.subscribe ?? noSubscription,
    store ? () => store.getState().view : sessionView, sessionView);
}
