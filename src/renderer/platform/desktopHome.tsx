import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createStore } from 'zustand/vanilla';
import type { RegisteredWorkspace } from '../stores/runtimeStore';
import { useUiStore } from '../stores/uiStore';

import type { ExecutionHomeApi, HomeChatChoices } from '../../shared/contracts/executionHome';
import type { PermissionLevel, RuntimeState, ThinkingLevel } from '../../shared/contracts/ipc';

export interface HomeNewChatSeed {
  path: string | null;
  model: HomeChatChoices['model'] | null;
  thinkingLevel: ThinkingLevel | null;
  level: PermissionLevel | null;
}

export function homeSeedFromRuntime(runtime: {
  project: RuntimeState['project'];
  model?: RuntimeState['model'];
  pendingModel?: RuntimeState['pendingModel'];
  thinkingLevel?: RuntimeState['thinkingLevel'];
  pendingThinkingLevel?: RuntimeState['pendingThinkingLevel'];
  permissionLevel?: RuntimeState['permissionLevel'];
}): HomeNewChatSeed {
  const model = runtime.pendingModel ?? runtime.model;
  return {
    path: runtime.project?.trusted ? runtime.project.path : null,
    model: model ? { provider: model.provider, id: model.id } : null,
    thinkingLevel: runtime.pendingThinkingLevel ?? runtime.thinkingLevel ?? null,
    level: runtime.permissionLevel ?? null,
  };
}

type HomeFolder = NonNullable<Awaited<ReturnType<NonNullable<ExecutionHomeApi['inspectHomeFolder']>>>>;

export interface HomeRemoteBinding {
  generation: number;
  profileId: string;
  hostId: string;
  serverEpoch: string;
}

export const MAX_HOME_REVIEWS = 8;

interface HomeAttempt {
  target: string;
  status: 'sending' | 'unconfirmed';
  requestId?: string;
}

interface HomeReview extends Omit<HomeAttempt, 'status'> {
  text: string;
}

export type HomePickerStep = { deviceId: string | null } | null;

interface HomeDraft {
  view: 'home' | 'session';
  selection: { start: number; end: number; direction: HTMLTextAreaElement['selectionDirection'] } | null;
  picker: HomePickerStep;
  providerGeneration: number | null;
  navigation: number;
  text: string;
  local: (HomeFolder & { generation: number }) | null;
  remote: (HomeRemoteBinding & { workspace: RegisteredWorkspace }) | null;
  localChoices: ({ generation: number } & Partial<Pick<HomeChatChoices, 'model' | 'level' | 'thinkingLevel'>>) | null;
  newChatSeed: (HomeNewChatSeed & { sequence: number }) | null;
  attempt: HomeAttempt | null;
  reviews: readonly HomeReview[];
  startSeparateDraft(): void;
  openHome(): void;
  openHomeForNewChat(seed: HomeNewChatSeed): void;
  openSession(origin?: number): void;
}

const createDesktopHomeStore = () => createStore<HomeDraft>((set) => ({
  view: 'home', selection: null, picker: null, providerGeneration: null, navigation: 0, text: '', local: null, remote: null, localChoices: null, newChatSeed: null, attempt: null, reviews: [],
  startSeparateDraft: () => set((state) => {
    if (state.attempt?.status !== 'unconfirmed' || state.reviews.length >= MAX_HOME_REVIEWS) return state;
    const { target, requestId } = state.attempt;
    return { attempt: null, text: '', localChoices: null, reviews: [{ target, text: state.text, ...(requestId ? { requestId } : {}) }, ...state.reviews] };
  }),
  openHome: () => set((state) => ({ view: 'home', picker: null, providerGeneration: null, navigation: state.navigation + 1 })),
  openHomeForNewChat: (seed) => set((state) => {
    const navigation = state.navigation + 1;
    // Returning to a draft must not silently retarget it to another project or session grant.
    const keepDraft = Boolean(state.text.trim() || state.attempt || state.view === 'home');
    return { view: 'home', picker: null, providerGeneration: null, navigation,
      ...(keepDraft ? {} : { local: null, localChoices: null, newChatSeed: { ...seed, sequence: navigation } }) };
  }),
  openSession: (origin) => set((state) => origin === undefined || state.navigation === origin
    ? { view: 'session', picker: null, providerGeneration: null, navigation: state.navigation + 1 } : state),
}));

const DesktopHomeContext = createContext<ReturnType<typeof createDesktopHomeStore> | null>(null);

export function DesktopHomeProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createDesktopHomeStore);
  return <DesktopHomeContext.Provider value={store}>{children}</DesktopHomeContext.Provider>;
}

export function useDesktopHomeStore() { return useContext(DesktopHomeContext); }

export function toggleWorkspaceInspector(home: ReturnType<typeof useDesktopHomeStore>) {
  const ui = useUiStore.getState();
  if (home?.getState().view !== 'home') return ui.toggleInspector();
  ui.openInspectorTab(ui.inspectorTab);
  home.getState().openSession();
}

export function toggleWorkspaceTerminal(home: ReturnType<typeof useDesktopHomeStore>) {
  const ui = useUiStore.getState();
  if (home?.getState().view !== 'home') return ui.toggleTerminal();
  ui.setTerminalOpen(true);
  home.getState().openSession();
}

const noSubscription = () => () => undefined;
const sessionView = () => 'session' as const;
export function useDesktopHomeView() {
  const store = useDesktopHomeStore();
  return useSyncExternalStore(store?.subscribe ?? noSubscription,
    store ? () => store.getState().view : sessionView, sessionView);
}
