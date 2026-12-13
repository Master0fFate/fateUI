import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { defaultSpeechSettings, type SpeechDownloadProgress, type SpeechSettings, type SpeechStatus } from '../../shared/contracts/ipc';
import type { FlightDeckTarget } from '../features/shell/flightDeck';

export type AppToastKind = 'info' | 'success' | 'warning' | 'error';
export interface AppToastMessage {
  id: number;
  kind: AppToastKind;
  title: string;
  message: string;
  updateKey?: string;
}

let nextToastId = 0;
let nextComposerDraftRequestId = 0;
let nextFlightDeckJumpNonce = 0;

export type ComposerFollowUpSource = {
  source: 'desktop';
  connectionGeneration: number | null;
  projectPath: string;
} & ({ kind?: 'answer'; sessionId: string } | { kind: 'review'; sessionId: string | null });

interface ComposerInsertionTarget {
  generation: number | undefined;
  path: string | undefined;
  sessionId: string | null;
}

export interface FlightDeckJump {
  nonce: number;
  projectPath: string;
  sessionId: string;
  target: FlightDeckTarget;
}

export const LEFT_MIN = 220;
export const LEFT_MAX = 460;
export const RIGHT_MIN = 280;
export const RIGHT_MAX = 560;
export const BROWSER_PANE_MIN = 360;
// Generous upper bound so the browser pane can expand far enough left to reach a
// ~16:9 viewport aspect ratio on large windows. The flex layout naturally clamps
// to the available width, so a high cap is harmless and just removes the cap.
export const BROWSER_PANE_MAX = 2400;

export type SidebarTab = 'sessions' | 'resources';
export type SettingsSection = 'general' | 'skins' | 'ai' | 'mcp' | 'hooks' | 'code' | 'usage' | 'hosts' | 'learning' | 'voice' | 'workspace' | 'system';
export type InspectorTab = 'changes' | 'files' | 'sessions' | 'resources' | 'context' | 'goal' | 'activity' | 'monitor';
export type InspectorDestination = 'work' | 'run' | 'system';
export type InspectorLastViews = Record<InspectorDestination, InspectorTab>;
export type SelectedAgent =
  | { kind: 'subagent'; runId: string }
  | { kind: 'team-node'; teamId: string; nodeId: string }
  | { kind: 'scheduled-agent'; batchId: string; nodeId: string };

export const INSPECTOR_DEFAULT_VIEWS: Record<InspectorDestination, InspectorTab> = {
  work: 'changes',
  run: 'sessions',
  system: 'context',
};

export function inspectorDestinationForTab(tab: InspectorTab): InspectorDestination {
  if (tab === 'changes' || tab === 'files') return 'work';
  if (tab === 'goal' || tab === 'sessions' || tab === 'activity' || tab === 'monitor') return 'run';
  return 'system';
}

interface UiState {
  leftWidth: number;
  rightWidth: number;
  sidebarCollapsed: boolean;
  /** Save desktop preferences while one or both side panels use a drawer. */
  wideLayout: { sidebarCollapsed: boolean; inspectorCollapsed: boolean; mode: 'rail' | 'single' } | null;
  setPaneLayout: (mode: 'wide' | 'rail' | 'single') => void;
  sidebarTab: SidebarTab;
  inspectorCollapsed: boolean;
  expandedPreview: string | null;
  paletteOpen: boolean;
  findInChatRequest: number;
  settingsOpen: boolean;
  /** A one-time request to show a section. The dialog owns the section it shows. */
  settingsSectionRequest: SettingsSection | null;
  terminalOpen: boolean;
  browserOpen: boolean;
  browserPaneWidth: number;
  musicPlayerEnabled: boolean;
  musicPlaying: boolean;
  voiceCapturing: boolean;
  sendMessageWithModifier: boolean;
  compactMode: boolean;
  compactSessions: boolean;
  advancedPromptImprovement: boolean;
  reasoningMenu: boolean;
  disabledModels: string[];
  speech: SpeechSettings;
  speechDownload: SpeechDownloadProgress | null;
  speechStatus: SpeechStatus | null;
  toast: AppToastMessage | null;
  composerDraftRequest: { id: number; text: string; selectAll: boolean; mode: 'replace' | 'insert'; notice?: string; target?: ComposerInsertionTarget } | null;
  composerFollowUpRequest: { id: number; text: string; source: ComposerFollowUpSource } | null;
  inspectorTab: InspectorTab;
  inspectorLastViews: InspectorLastViews;
  selectedAgent: SelectedAgent | null;
  goalEditorOpen: boolean;
  flightDeckJump: FlightDeckJump | null;
  setLeftWidth: (width: number) => void;
  setRightWidth: (width: number) => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  setSidebarTab: (tab: SidebarTab) => void;
  toggleSidebar: () => void;
  toggleInspector: () => void;
  setPaletteOpen: (open: boolean) => void;
  requestFindInChat: () => void;
  setSettingsOpen: (open: boolean) => void;
  openSettingsSection: (section: SettingsSection) => void;
  setTerminalOpen: (open: boolean) => void;
  toggleTerminal: () => void;
  setBrowserOpen: (open: boolean) => void;
  toggleBrowser: () => void;
  setBrowserPaneWidth: (width: number) => void;
  setMusicPlayerEnabled: (enabled: boolean) => void;
  setMusicPlaying: (playing: boolean) => void;
  setVoiceCapturing: (capturing: boolean) => void;
  setSendMessageWithModifier: (enabled: boolean) => void;
  setCompactMode: (enabled: boolean) => void;
  setCompactSessions: (enabled: boolean) => void;
  setAdvancedPromptImprovement: (enabled: boolean) => void;
  setReasoningMenu: (enabled: boolean) => void;
  setDisabledModels: (disabledModels: string[]) => void;
  setSpeech: (speech: SpeechSettings) => void;
  setSpeechDownload: (speechDownload: SpeechDownloadProgress | null) => void;
  setSpeechStatus: (speechStatus: SpeechStatus | null) => void;
  showToast: (toast: Omit<AppToastMessage, 'id'>) => void;
  dismissToast: () => void;
  requestComposerDraft: (text: string, selectAll?: boolean, notice?: string) => void;
  requestComposerInsertion: (text: string, target?: ComposerInsertionTarget) => void;
  clearComposerDraftRequest: (id: number) => void;
  requestComposerFollowUp: (source: ComposerFollowUpSource, text: string) => void;
  clearComposerFollowUpRequest: (id: number) => void;
  setInspectorTab: (tab: InspectorTab | 'tools') => void;
  openInspectorTab: (tab: InspectorTab | 'tools') => void;
  openInspectorDestination: (destination: InspectorDestination) => void;
  openGoalMax: () => void;
  setGoalEditorOpen: (open: boolean) => void;
  openSubagent: (runId: string) => void;
  openScheduledAgent: (batchId: string, nodeId: string) => void;
  openAgentTeamNode: (teamId: string, nodeId: string) => void;
  openSubagentList: () => void;
  closeSubagent: () => void;
  requestFlightDeckJump: (projectPath: string, sessionId: string, target: FlightDeckTarget) => void;
  clearFlightDeckJump: (nonce?: number) => void;
}

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.min(maximum, Math.max(minimum, value));

function selectInspectorTab(state: Pick<UiState, 'inspectorLastViews' | 'wideLayout'>, tab: InspectorTab | 'tools') {
  const inspectorTab = normalizeInspectorTab(tab);
  const destination = inspectorDestinationForTab(inspectorTab);
  return {
    inspectorTab,
    ...(state.wideLayout ? { sidebarCollapsed: true } : {}),
    inspectorLastViews: { ...state.inspectorLastViews, [destination]: inspectorTab },
  };
}

const INSPECTOR_TABS: readonly InspectorTab[] = ['changes', 'files', 'sessions', 'resources', 'context', 'goal', 'activity', 'monitor'];

/** Legacy tabs merged into the single Activity tab (v1 storage had 'recorder' and 'attestations'). */
function normalizeInspectorTab(tab: unknown): InspectorTab {
  if (tab === 'tools' || tab === 'recorder' || tab === 'attestations') return 'activity';
  return INSPECTOR_TABS.includes(tab as InspectorTab) ? (tab as InspectorTab) : 'changes';
}

function normalizeSidebarTab(tab: unknown): SidebarTab {
  return tab === 'resources' ? 'resources' : 'sessions';
}

function normalizeInspectorLastViews(views: unknown): InspectorLastViews {
  const record = (views ?? {}) as Partial<Record<InspectorDestination, unknown>>;
  return {
    work: normalizeInspectorTab(record.work ?? INSPECTOR_DEFAULT_VIEWS.work),
    run: normalizeInspectorTab(record.run ?? INSPECTOR_DEFAULT_VIEWS.run),
    system: normalizeInspectorTab(record.system ?? INSPECTOR_DEFAULT_VIEWS.system),
  };
}

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      leftWidth: 264,
      rightWidth: 332,
      wideLayout: null,
      setPaneLayout: (mode) => set((state) => {
        if (mode === (state.wideLayout?.mode ?? 'wide')) return state;
        const { sidebarCollapsed, inspectorCollapsed } = state.wideLayout ?? state;
        if (mode === 'wide') return { sidebarCollapsed, inspectorCollapsed, wideLayout: null };
        return {
          wideLayout: { sidebarCollapsed, inspectorCollapsed, mode },
          sidebarCollapsed: true,
          inspectorCollapsed: mode === 'single' || inspectorCollapsed,
        };
      }),
      sidebarCollapsed: false,
      sidebarTab: 'sessions',
      inspectorCollapsed: false,
      expandedPreview: null,
      paletteOpen: false,
      findInChatRequest: 0,
      settingsOpen: false,
      settingsSectionRequest: null,
      terminalOpen: false,
      browserOpen: false,
      browserPaneWidth: 520,
      musicPlayerEnabled: false,
      musicPlaying: false,
      voiceCapturing: false,
      sendMessageWithModifier: false,
      compactMode: false,
      compactSessions: false,
      advancedPromptImprovement: false,
      reasoningMenu: false,
      disabledModels: [],
      speech: defaultSpeechSettings,
      speechDownload: null,
      speechStatus: null,
      toast: null,
      composerDraftRequest: null,
      composerFollowUpRequest: null,
      inspectorTab: 'changes',
      inspectorLastViews: { ...INSPECTOR_DEFAULT_VIEWS },
      selectedAgent: null,
      goalEditorOpen: false,
      flightDeckJump: null,
      setLeftWidth: (leftWidth) => set({ leftWidth: clamp(leftWidth, LEFT_MIN, LEFT_MAX) }),
      setRightWidth: (rightWidth) => set({ rightWidth: clamp(rightWidth, RIGHT_MIN, RIGHT_MAX) }),
      setSidebarCollapsed: (sidebarCollapsed) => set((state) => ({
        sidebarCollapsed, ...(state.wideLayout?.mode === 'single' && !sidebarCollapsed ? { inspectorCollapsed: true } : {}),
      })),
      setSidebarTab: (sidebarTab) => set({ sidebarTab }),
      toggleSidebar: () => set((state) => ({
        sidebarCollapsed: !state.sidebarCollapsed, ...(state.wideLayout?.mode === 'single' ? { inspectorCollapsed: true } : {}),
      })),
      toggleInspector: () => set((state) => ({
        inspectorCollapsed: !state.inspectorCollapsed, ...(state.wideLayout ? { sidebarCollapsed: true } : {}),
      })),
      setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
      requestFindInChat: () => set((state) => ({ findInChatRequest: state.findInChatRequest + 1 })),
      setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
      openSettingsSection: (settingsSectionRequest) => set({ settingsSectionRequest, settingsOpen: true }),
      setTerminalOpen: (terminalOpen) => set({ terminalOpen }),
      toggleTerminal: () => set((state) => ({ terminalOpen: !state.terminalOpen })),
      setBrowserOpen: (browserOpen) => set((state) => ({ browserOpen, inspectorCollapsed: browserOpen ? true : state.inspectorCollapsed })),
      toggleBrowser: () => set((state) => ({ browserOpen: !state.browserOpen, inspectorCollapsed: !state.browserOpen ? true : state.inspectorCollapsed })),
      setBrowserPaneWidth: (browserPaneWidth) => set({ browserPaneWidth: clamp(browserPaneWidth, BROWSER_PANE_MIN, BROWSER_PANE_MAX) }),
      setMusicPlayerEnabled: (musicPlayerEnabled) => set({ musicPlayerEnabled }),
      setMusicPlaying: (musicPlaying) => set({ musicPlaying }),
      setVoiceCapturing: (voiceCapturing) => set({ voiceCapturing }),
      setSendMessageWithModifier: (sendMessageWithModifier) => set({ sendMessageWithModifier }),
      setCompactMode: (compactMode) => set({ compactMode }),
      setCompactSessions: (compactSessions) => set({ compactSessions }),
      setAdvancedPromptImprovement: (advancedPromptImprovement) => set({ advancedPromptImprovement }),
      setReasoningMenu: (reasoningMenu) => set({ reasoningMenu }),
      setDisabledModels: (disabledModels) => set({ disabledModels }),
      setSpeech: (speech) => set({ speech }),
      setSpeechDownload: (speechDownload) => set({ speechDownload }),
      setSpeechStatus: (speechStatus) => set({ speechStatus }),
      showToast: (toast) => set({ toast: { ...toast, id: ++nextToastId } }),
      dismissToast: () => set({ toast: null }),
      requestComposerDraft: (text, selectAll = false, notice) => set({ composerDraftRequest: { id: ++nextComposerDraftRequestId, text, selectAll, mode: 'replace', ...(notice ? { notice } : {}) } }),
      requestComposerInsertion: (text, target) => set({ composerDraftRequest: { id: ++nextComposerDraftRequestId, text, selectAll: false, mode: 'insert', ...(target ? { target } : {}) } }),
      clearComposerDraftRequest: (id) => set((state) => state.composerDraftRequest?.id === id ? { composerDraftRequest: null } : state),
      requestComposerFollowUp: (source, text) => set({ composerFollowUpRequest: { id: ++nextComposerDraftRequestId, source, text } }),
      clearComposerFollowUpRequest: (id) => set((state) => state.composerFollowUpRequest?.id === id ? { composerFollowUpRequest: null } : state),
      setInspectorTab: (inspectorTab) => set((state) => selectInspectorTab(state, inspectorTab)),
      openInspectorTab: (inspectorTab) => set((state) => ({ ...selectInspectorTab(state, inspectorTab), inspectorCollapsed: false })),
      openInspectorDestination: (destination) => set((state) => ({
        ...selectInspectorTab(state, state.inspectorLastViews[destination] ?? INSPECTOR_DEFAULT_VIEWS[destination]),
        inspectorCollapsed: false,
      })),
      openGoalMax: () => set((state) => ({ ...selectInspectorTab(state, 'goal'), inspectorCollapsed: false })),
      setGoalEditorOpen: (goalEditorOpen) => set({ goalEditorOpen }),
      openSubagent: (runId) => set((state) => ({ ...selectInspectorTab(state, 'sessions'), selectedAgent: { kind: 'subagent', runId }, inspectorCollapsed: false })),
      openScheduledAgent: (batchId, nodeId) => set((state) => ({ ...selectInspectorTab(state, 'sessions'), selectedAgent: { kind: 'scheduled-agent', batchId, nodeId }, inspectorCollapsed: false })),
      openAgentTeamNode: (teamId, nodeId) => set((state) => ({ ...selectInspectorTab(state, 'sessions'), selectedAgent: { kind: 'team-node', teamId, nodeId }, inspectorCollapsed: false })),
      openSubagentList: () => set((state) => ({ ...selectInspectorTab(state, 'sessions'), selectedAgent: null, inspectorCollapsed: false })),
      closeSubagent: () => set({ selectedAgent: null }),
      requestFlightDeckJump: (projectPath, sessionId, target) => set((state) => {
        const inspectorTab: InspectorTab | null = target.kind === 'file' ? 'changes'
          : target.kind === 'tool' ? 'activity'
            : target.kind === 'agent' || target.kind === 'team-node' || target.kind === 'task' ? 'sessions'
              : null;
        return {
          flightDeckJump: { nonce: ++nextFlightDeckJumpNonce, projectPath, sessionId, target },
          ...(inspectorTab ? { ...selectInspectorTab(state, inspectorTab), inspectorCollapsed: false } : {}),
          ...(target.kind === 'agent' ? { selectedAgent: { kind: 'subagent' as const, runId: target.runId } }
            : target.kind === 'team-node' ? { selectedAgent: { kind: 'team-node' as const, teamId: target.teamId, nodeId: target.nodeId } }
              : target.kind === 'task' ? { selectedAgent: target.nodeId ? { kind: 'team-node' as const, teamId: target.teamId, nodeId: target.nodeId } : null }
                : { selectedAgent: state.selectedAgent }),
        };
      }),
      clearFlightDeckJump: (nonce) => set((state) => !state.flightDeckJump || (nonce !== undefined && state.flightDeckJump.nonce !== nonce) ? state : { flightDeckJump: null }),
    }),
    {
      name: 'pi-desktop-ui-v1',
      version: 4,
      migrate: (persisted) => {
        const state = (persisted ?? {}) as Partial<Pick<UiState, 'sidebarTab' | 'inspectorTab' | 'inspectorLastViews'>>;
        return {
          ...state,
          sidebarTab: normalizeSidebarTab(state.sidebarTab),
          inspectorTab: normalizeInspectorTab(state.inspectorTab),
          inspectorLastViews: normalizeInspectorLastViews(state.inspectorLastViews),
        };
      },
      partialize: ({
        leftWidth,
        rightWidth,
        wideLayout,
        sidebarCollapsed,
        sidebarTab,
        inspectorCollapsed,
        inspectorTab,
        inspectorLastViews,
        browserOpen,
        browserPaneWidth,
        reasoningMenu,
      }) => ({
        leftWidth,
        rightWidth,
        sidebarCollapsed: wideLayout?.sidebarCollapsed ?? sidebarCollapsed,
        sidebarTab,
        inspectorCollapsed: wideLayout?.inspectorCollapsed ?? inspectorCollapsed,
        inspectorTab,
        inspectorLastViews,
        browserOpen,
        browserPaneWidth,
        reasoningMenu,
      }),
    },
  ),
);
