import { UserResources } from './UserResources';
import { useComputerUseSwitch } from '../computerUseSwitch';
import { getDesktopConnectionState, getFateApiOptional, getDesktopApi, getDesktopApiOptional, hasCapability } from '../../platform/api';
import { unavailableExplanation } from '../../platform/capabilityPolicy';
import { permissionOptions } from '../../lib/permissionLabels';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Activity,
  Brain,
  CheckCircle2,
  CircleAlert,
  Cpu,
  Circle,
  Gauge,
  GitBranch,
  LockKeyhole,
  Plus,
  Palette,
  RefreshCw,
  RotateCcw,
  Save,
  Check,
  ShieldCheck,
  Server,
  SlidersHorizontal,
  Mic2,
  Download,
  Trash2,
  LoaderCircle,
  Webhook,
  Braces,
  Coins,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type InputHTMLAttributes, type ReactElement } from 'react';
import type { EditorId, EditorState } from './EditorSaveAction';
import type { AppSettings, Diagnostics, LogEntry, ModelInfo, SpeechDownloadProgress, SpeechHotkeyStatus, SpeechModelId, SpeechStatus, SpeechTier, UpdateCheckResult, UpdateState, VoiceHotkeyMode } from '../../../shared/contracts/ipc';
import { defaultSpeechSettings, thinkingLevelSchema } from '../../../shared/contracts/ipc';
import { thinkingLabel } from '../../lib/thinkingLabel';
import { defaultPersistence } from '../../../shared/contracts/goalmaxxing';
import { defaultAgentWorkspacePolicy } from '../../../shared/contracts/multiAgent';
import { defaultMemoryLearning, type LearningStorage } from '../../../shared/contracts/learning';
import { useLearningStore } from '../learning/learningStore';
import '../learning/learning.css';
import { builtInSkins, builtInSkinName, legacySkinDefinition, skinPackThemeId, type SkinId, type SkinCatalog, type SkinDefinition } from '../../../shared/skins';
import { getSkinDefinitions, persistAppliedSkin, setSkinDefinitions } from '../../skin';
import { SkinPackSettings, type RemovedSkin } from './SkinPackSettings';
import { McpSettings } from './McpSettings';
import { HookSettings } from './HookSettings';
import { LspSettings } from './LspSettings';
import './settings-editors.css';
import { UsageSettings } from './UsageSettings';
import { HostSettings } from '../connections/HostSettings';
import { useExecutionHost } from '../../platform/executionHost';
import { DEFAULT_THEME_ID, type ThemeDefinition } from '../../../shared/themes';
import { applyVisualSettings } from '../../appearance';
import { useSkinComponents } from '../../skins/SkinProvider';
import { BackgroundSettings } from '../../background/BackgroundSettings';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { AppTooltip, restoreTriggerFocus } from '../../components/AppTooltip';
import { IconButton } from '../../components/IconButton';
import { ProviderLogo } from '../../components/ProviderLogo';
import { SelectControl, type SelectOption } from '../../components/SelectControl';
import { ipcErrorMessage } from '../../lib/ipcError';
import { getFontOptions, getFontStatus, subscribeFontStatus } from '../../fonts';
import { PersistencePulse } from '../chat/PersistencePulse';
import { skinDesign } from '../../../shared/skinDesign';
import { overrideSkinAppearance, resetSkinAppearance, resolveSkinAppearance, removePackFontPreferences } from '../../../shared/skinAppearance';
import { fallbackThemes, persistAppliedTheme, resolveTheme } from '../../theme';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { useUiStore, type SettingsSection } from '../../stores/uiStore';
import { enumerateMicrophones, microphoneAccessError, requestMicrophoneDevices, type MicrophoneDevice } from './microphoneDevices';
import { ProviderConnectDialog } from '../../components/ProviderConnectDialog';
import { ProviderModelsDialog } from './ProviderModelsDialog';
import { enabledModelIdentity, modelIdentity, visibleModels } from '../../../shared/modelVisibility';
import { formatReleaseDisplayVersion } from '../../../shared/releaseMetadata';
import { updateActions } from './updatePresentation';
import { UpdateNotice } from './UpdateNotice';

const fallback: AppSettings = {
  appearance: 'dark', defaultModel: null, disabledModels: [], thinkingLevel: 'medium', defaultSessionPermission: 'full-access', agentTeamMode: 'v2', agentWorkspace: defaultAgentWorkspacePolicy, confirmRiskyCommands: true, piCodemode: false, dailyBudgetUsd: null,
  terminalShell: null, reduceMotion: false, performanceMode: false, holyShitMode: false, musicPlayerEnabled: false, sendMessageWithModifier: false, compactMode: false, compactSessions: false, advancedPromptImprovement: false, crashTelemetryEnabled: false, betaUpdates: false, webSearchEnabled: true, skinId: 'default', themeId: DEFAULT_THEME_ID,
  interfaceFont: 'noto-sans', codeFont: 'jetbrains-mono',
  speech: defaultSpeechSettings,
  memoryLearning: defaultMemoryLearning,
  computerUseElevated: false,
  autonomousGitHubWatches: true,
};

type SettingsToast = { kind: 'success' | 'error'; title: string; message?: string };

function PreferenceToggle({ label, hint, ...input }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint: string }) {
  return <AppTooltip content={hint}>
    <label className="settings-toggle">
      <div><strong>{label}</strong></div>
      <input {...input} type="checkbox" aria-description={hint} />
      <span aria-hidden="true" />
    </label>
  </AppTooltip>;
}

const integrationEditors = [
  { id: 'mcp', Editor: McpSettings }, { id: 'hooks', Editor: HookSettings }, { id: 'code', Editor: LspSettings },
] as const;
const sections = [
  { id: 'general', label: 'General', icon: SlidersHorizontal },
  { id: 'skins', label: 'Skins', icon: Palette },
  { id: 'ai', label: 'AI settings', icon: Cpu },
  { id: 'mcp', label: 'MCP', icon: GitBranch },
  { id: 'hooks', label: 'Hooks', icon: Webhook },
  { id: 'code', label: 'Code Intelligence', icon: Braces },
  { id: 'usage', label: 'Usage', icon: Coins },
  { id: 'hosts', label: 'Hosts', icon: Server },
  { id: 'learning', label: 'Memory Learning', icon: Brain },
  { id: 'voice', label: 'Voice', icon: Mic2 },
  { id: 'workspace', label: 'Workspace', icon: ShieldCheck },
  { id: 'system', label: 'System', icon: Activity },
] as const;

const providerNames: Record<string, string> = {
  anthropic: 'Anthropic', google: 'Google', openai: 'OpenAI', 'openai-codex': 'OpenAI Codex', openrouter: 'OpenRouter',
};

export const formatProviderName = (provider: string) => providerNames[provider.toLowerCase()]
  ?? provider.split(/[-_\s]+/).filter(Boolean).map((part) => `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`).join(' ');

export const groupModelsByProvider = (models: readonly ModelInfo[]) => {
  const grouped = new Map<string, ModelInfo[]>();
  for (const model of models) {
    const providerModels = grouped.get(model.provider);
    if (providerModels) providerModels.push(model);
    else grouped.set(model.provider, [model]);
  }
  return [...grouped.entries()]
    .map(([provider, providerModels]) => ({
      provider,
      title: formatProviderName(provider),
      models: providerModels.sort((left, right) => left.name.localeCompare(right.name)),
    }))
    .sort((left, right) => left.title.localeCompare(right.title));
};

const SPECIAL_KEY_CODES: Record<string, string> = {
  Space: 'Space', Enter: 'Enter', Tab: 'Tab', Escape: 'Escape', Backspace: 'Backspace',
  Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
  ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down',
};

/** Translate a captured keyboard event into an Electron accelerator string
 *  (e.g. "CommandOrControl+Shift+Space"). Returns null for modifier-only presses. */
function acceleratorFromEvent(event: KeyboardEvent): string | null {
  const isMac = navigator.platform.toLowerCase().includes('mac');
  const tokens: string[] = [];
  const primary = isMac ? event.metaKey : event.ctrlKey;
  if (primary) tokens.push('CommandOrControl');
  if (isMac && event.ctrlKey) tokens.push('Control');
  if (!isMac && event.metaKey) tokens.push('Command');
  if (event.altKey) tokens.push('Alt');
  if (event.shiftKey) tokens.push('Shift');
  let key: string | null = null;
  const code = event.code;
  if (/^Key([A-Z])$/.test(code)) key = code.slice('Key'.length);
  else if (/^Digit([0-9])$/.test(code)) key = code.slice('Digit'.length);
  else if (/^F([1-9]|1\d|2[0-4])$/.test(code)) key = code;
  else key = SPECIAL_KEY_CODES[code] ?? null;
  if (!key) return null;
  tokens.push(key);
  return tokens.join('+');
}

export function SettingsDialog({ themeCatalog: initialThemeCatalog = fallbackThemes, updateState = null, receiveUpdateState }: {
  themeCatalog?: ThemeDefinition[];
  updateState?: UpdateState | null;
  receiveUpdateState?: (state: UpdateState) => void;
}) {
  const { ActionContent, Symbol } = useSkinComponents();
  const open = useUiStore((state) => state.settingsOpen);
  const desktopSettingsAvailable = typeof getDesktopApiOptional()?.getSettings === 'function';
  const voiceSupported = hasCapability('microphone');
  const computerUse = useComputerUseSwitch();
  useEffect(() => {
    setSettings((current) => (current.computerUseElevated === computerUse.on ? current : { ...current, computerUseElevated: computerUse.on }));
    setPersistedSettings((current) => (current.computerUseElevated === computerUse.on ? current : { ...current, computerUseElevated: computerUse.on }));
  }, [computerUse.on]);
  const voiceHotkeysSupported = voiceSupported && hasCapability('hotkeys');
  const setOpen = useUiStore((state) => state.setSettingsOpen);
  const setMusicPlayerEnabled = useUiStore((state) => state.setMusicPlayerEnabled);
  const setSendMessageWithModifier = useUiStore((state) => state.setSendMessageWithModifier);
  const setCompactMode = useUiStore((state) => state.setCompactMode);
  const setCompactSessions = useUiStore((state) => state.setCompactSessions);
  const setAdvancedPromptImprovement = useUiStore((state) => state.setAdvancedPromptImprovement);
  const setDisabledModels = useUiStore((state) => state.setDisabledModels);
  const setSpeech = useUiStore((state) => state.setSpeech);
  const models = useRuntimeStore((state) => state.runtime.models);
  const catalogRevision = useRuntimeStore((state) => state.runtime.modelCatalogRevision ?? 0);
  const previousCatalog = useRef(catalogRevision);
  const modelsDevManaged = useRuntimeStore((state) => state.runtime.modelsDevManaged);
  const sessionRunning = useRuntimeStore((state) => state.runtime.streaming || Boolean(state.runtime.activeSessionRunning));
  const managedProviders = useMemo(() => modelsDevManaged ?? [], [modelsDevManaged]);
  const managedById = useMemo(() => new Map(managedProviders.map((provider) => [provider.id, provider])), [managedProviders]);
  // Managed providers keep their models.dev display name instead of the
  // prettified provider id ("CrofAI", not "Crof").
  const [addProviderOpen, setAddProviderOpen] = useState(false);
  const [modelsProviderId, setModelsProviderId] = useState<string | null>(null);
  const [catalogRetry, setCatalogRetry] = useState(0);
  const [catalogModels, setCatalogModels] = useState<ModelInfo[]>([]);
  const [catalogState, setCatalogState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const pickerModels = models.length ? models : catalogModels;
  const providerGroups = useMemo(
    () => groupModelsByProvider(pickerModels).map((group) => {
      const managed = managedById.get(group.provider);
      return managed ? { ...group, title: managed.name } : group;
    }),
    [pickerModels, managedById],
  );
  const executionHost = useExecutionHost();
  const sectionRequest = useUiStore((state) => state.settingsSectionRequest);
  const [selectedSection, setActiveSection] = useState<SettingsSection>(() => useUiStore.getState().settingsSectionRequest ?? 'general');
  // Hosts exists only where the desktop can select an execution host.
  const activeSection = selectedSection === 'hosts' && !executionHost ? 'general' : selectedSection;
  const [editorFooter, setEditorFooter] = useState<HTMLDivElement | null>(null);
  const [editorStates, setEditorStates] = useState<Partial<Record<SettingsSection, EditorState>>>({});
  const closeAfterSave = useRef<'close' | 'learning' | null>(null);
  const [discardTarget, setDiscardTarget] = useState<'close' | 'learning' | null>(null);
  const updateEditor = useCallback((id: EditorId, state: EditorState) => {
    setEditorStates((current) => current[id] === state ? current : { ...current, [id]: state });
  }, []);
  const pendingEditors = sections.filter(({ id }) => editorStates[id]);
  const editingList = integrationEditors.some(({ id }) => activeSection === id);
  const preferencesLabel = pendingEditors.length ? 'Save preferences' : 'Save changes';
  useEffect(() => {
    if (!sectionRequest) return;
    setActiveSection(sectionRequest);
    useUiStore.setState({ settingsSectionRequest: null });
  }, [sectionRequest]);
  const [selectedProvider, setSelectedProvider] = useState('');
  const [themeCatalog, setThemeCatalog] = useState(initialThemeCatalog);
  const [skinCatalog, setSkinCatalog] = useState<SkinCatalog>(() => ({ skins: [...getSkinDefinitions()], storagePath: '', diagnostics: [] }));
  useEffect(() => setThemeCatalog(initialThemeCatalog), [initialThemeCatalog]);
  const [settings, setSettings] = useState<AppSettings>(fallback);
  const [budgetText, setBudgetText] = useState<string | null>(null);
  const budgetInput = useRef<HTMLInputElement>(null);
  const budget = budgetText?.trim();
  const budgetInvalid = Boolean(budget && (!/^(?:\d+\.?\d*|\.\d+)$/u.test(budget) || !Number.isFinite(Number(budget))));
  const [persistedSettings, setPersistedSettings] = useState<AppSettings>(fallback);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [discoveredSkins, setDiscoveredSkins] = useState<SkinDefinition[]>([]);
  const knownSkinIds = new Set(skinCatalog.skins.map((skin) => skin.id));
  const savedLegacySkin = !knownSkinIds.has(persistedSettings.skinId) ? legacySkinDefinition(persistedSettings.skinId) : undefined;
  const optionalSkins = discoveredSkins.filter((skin) => skin.id !== savedLegacySkin?.id && !knownSkinIds.has(skin.id));
  const skinChoices = [...skinCatalog.skins, ...(savedLegacySkin ? [savedLegacySkin] : []), ...optionalSkins];
  const previewSkin = optionalSkins.find((skin) => skin.id === settings.skinId);
  const appearance = useMemo(() => resolveSkinAppearance(settings, previewSkin ? [previewSkin, ...skinCatalog.skins] : skinCatalog.skins), [settings, skinCatalog, previewSkin]);
  const effects = appearance.holyShitMode ? 'minimal' : appearance.performanceMode || appearance.reduceMotion ? 'reduced' : 'full';
  const fontStatus = useSyncExternalStore(subscribeFontStatus, getFontStatus, getFontStatus);
  const interfaceFontOptions = useMemo(() => getFontOptions(skinCatalog.skins, 'interface'), [skinCatalog]);
  const codeFontOptions = useMemo(() => getFontOptions(skinCatalog.skins, 'code'), [skinCatalog]);
  const persistence = settings.persistenceDefaults ?? defaultPersistence;
  const workspacePolicy = settings.agentWorkspace ?? fallback.agentWorkspace;
  const strictHint = workspacePolicy.strict ? 'The agent must use your preferred mode.' : 'The agent can choose the other mode when needed.';
  const memoryLearning = settings.memoryLearning ?? defaultMemoryLearning;
  const [learningStorage, setLearningStorage] = useState<LearningStorage | null>(null);
  const learningProjectPath = useRuntimeStore((state) => state.runtime.project?.path);
  useEffect(() => {
    if (!open || activeSection !== 'learning' || !getDesktopApiOptional()?.getLearningStorage) return;
    let current = true;
    setLearningStorage(null);
    void getDesktopApi().getLearningStorage().then((storage) => { if (current) setLearningStorage(storage); }).catch(() => { if (current) setLearningStorage(null); });
    return () => { current = false; };
  }, [open, activeSection, learningProjectPath]);
  const [releaseLabel, setReleaseLabel] = useState<string | null>(null);
  useEffect(() => {
    const desktop = getDesktopApiOptional();
    if (typeof desktop?.getAppInfo !== 'function') return;
    let current = true;
    void desktop.getAppInfo().then((info) => {
      if (current) {
        setReleaseLabel(info.displayVersion ?? formatReleaseDisplayVersion(info.version, info.releaseName));
      }
    }).catch(() => undefined);
    return () => { current = false; };
  }, []);
  const [diagnostics, setDiagnostics] = useState<Diagnostics | null>(null);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [toast, setToast] = useState<SettingsToast | null>(null);
  const [saving, setSaving] = useState(false);
  const [checkingForUpdates, setCheckingForUpdates] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateCommand, setUpdateCommand] = useState<'installUpdate' | 'cancelUpdate' | null>(null);
  const updateCommandPending = useRef(false);
  const desktop = getDesktopApiOptional();
  const updaterAvailable = hasCapability('updater');
  const canCheckForUpdates = updaterAvailable && typeof desktop?.checkForUpdates === 'function';
  const updateStatus = updateState?.status;
  const backgroundChecking = updateStatus === 'checking';
  const checkBusy = checkingForUpdates || backgroundChecking;
  const downloadingUpdate = updateStatus === 'downloading';
  const updateAction = updateState?.action && updateActions[updateState.action];
  const installLabel = updateStatus === 'ready' ? updateAction?.label : updateStatus === 'handed-off' ? updateAction?.reopenLabel : null;
  const canCancelUpdate = updaterAvailable && Boolean(receiveUpdateState) && typeof desktop?.cancelUpdate === 'function' && (backgroundChecking || downloadingUpdate || updateStatus === 'ready');
  const canInstallUpdate = updaterAvailable && Boolean(installLabel && receiveUpdateState) && typeof desktop?.installUpdate === 'function';
  const showCheckButton = !downloadingUpdate && updateStatus !== 'ready' && updateStatus !== 'installing' && updateStatus !== 'handed-off';
  const updateProgress = downloadingUpdate && updateState?.progress !== undefined ? Math.round(updateState.progress * 100) : null;
  const canOpenRelease = updaterAvailable && typeof desktop?.openUpdateDownload === 'function';
  const [speechStatus, setSpeechStatus] = useState<SpeechStatus | null>(null);
  const [speechBusy, setSpeechBusy] = useState<SpeechModelId | null>(null);
  const [speechProgress, setSpeechProgress] = useState<SpeechDownloadProgress | null>(null);
  const [speechStatusError, setSpeechStatusError] = useState<string | null>(null);
  const [capturingHotkey, setCapturingHotkey] = useState(false);
  const [hotkeyStatus, setHotkeyStatus] = useState<SpeechHotkeyStatus | null>(null);
  const [systemLoading, setSystemLoading] = useState(false);
  const [inputDevices, setInputDevices] = useState<MicrophoneDevice[]>([]);
  const [inputDevicesError, setInputDevicesError] = useState<string | null>(null);
  const [inputDevicesLoading, setInputDevicesLoading] = useState(false);
  const allowMicrophone = useRef<(() => void) | null>(null);
  const settingsScroll = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const systemLoadStarted = useRef(false);
  const updateCheckPending = useRef(false);

  useEffect(() => {
    if (!open || !desktopSettingsAvailable) return;
    let active = true;
    setSettingsLoaded(false);
    setDiscoveredSkins([]);
    setDiagnostics(null); setDiagnosticsError(null);
    setLogs([]); setLogsError(null); setStatus(null); setToast(null);
    setUpdateResult(null);
    systemLoadStarted.current = false;
    setSystemLoading(false);
    setSpeechStatus(null); setSpeechStatusError(null);
    setInputDevices([]); setInputDevicesError(null); setInputDevicesLoading(false);
    const activeDownload = useUiStore.getState().speechDownload;
    setSpeechBusy(activeDownload?.modelId ?? null);
    setSpeechProgress(activeDownload);
    const skinPromise = typeof getDesktopApiOptional()?.getSkins === 'function'
      ? getDesktopApi().getSkins().catch(() => ({ skins: [...builtInSkins], storagePath: '', diagnostics: ['Skin packs could not load. Built-in skins remain available.'] }))
      : Promise.resolve({ skins: [...builtInSkins], storagePath: '', diagnostics: [] });
    void Promise.all([getDesktopApi().getSettings(), skinPromise])
      .then(([nextSettings, catalog]) => {
        if (!active) return;
        setSkinCatalog(catalog);
        setSkinDefinitions(catalog.skins);
        if (nextSettings.skinId.startsWith('pack:') && !catalog.skins.some((skin) => skin.id === nextSettings.skinId)) nextSettings = { ...nextSettings, skinId: 'default' };
        const defaultModel = enabledModelIdentity(nextSettings.disabledModels, nextSettings.defaultModel);
        const loaded = defaultModel === nextSettings.defaultModel ? nextSettings : { ...nextSettings, defaultModel };
        setSettings(loaded);
        setBudgetText(null);
        setPersistedSettings(nextSettings);
        setSelectedProvider(defaultModel?.split('/')[0] ?? '');
        setSettingsLoaded(true);
      })
      .catch((error: unknown) => { if (active) setStatus(error instanceof Error ? error.message : 'Settings could not load.'); });
    const speechAvailable = hasCapability('microphone') && typeof getDesktopApiOptional()?.getSpeechStatus === 'function' && typeof getDesktopApiOptional()?.onSpeechDownload === 'function';
    const removeSpeechListener = speechAvailable ? getDesktopApi().onSpeechDownload((progress) => {
      if (!active) return;
      setSpeechProgress(progress);
      setSpeechBusy((current) => progress.state === 'downloading' || progress.state === 'verifying'
        ? progress.modelId
        : current === progress.modelId ? null : current);
      setSpeechStatus((current) => current ? {
        ...current,
        models: current.models.map((model) => model.id === progress.modelId ? {
          ...model,
          downloadedBytes: progress.downloadedBytes,
          installed: progress.state === 'installed' ? true : model.installed,
        } : model),
      } : current);
    }) : () => undefined;
    return () => { active = false; removeSpeechListener(); };
  }, [open, desktopSettingsAvailable]);

  useEffect(() => {
    if (!open || !settingsLoaded || activeSection !== 'skins' || typeof desktop?.getSkins !== 'function') return;
    let active = true;
    void desktop.getSkins({ discover: true }).then((catalog) => {
      if (active) setDiscoveredSkins(catalog.skins.filter((skin) => skin.origin === 'official'));
    }).catch(() => undefined);
    return () => { active = false; };
  }, [open, settingsLoaded, activeSection, desktop]);

  useEffect(() => {
    if (!open || activeSection !== 'voice' || !voiceSupported || typeof getDesktopApiOptional()?.getSpeechStatus !== 'function') return;
    let active = true;
    setSpeechStatusError(null);
    void getDesktopApi().getSpeechStatus()
      .then((value) => { if (active) setSpeechStatus(value); })
      .catch((error: unknown) => {
        if (!active) return;
        setSpeechStatus(null);
        setSpeechStatusError(error instanceof Error ? error.message : 'Voice model status could not be loaded.');
      });
    return () => { active = false; };
  }, [activeSection, open, voiceSupported]);

  useEffect(() => {
    if (!open || activeSection !== 'voice' || !voiceHotkeysSupported || typeof getDesktopApiOptional()?.getSpeechHotkeyStatus !== 'function') return;
    let active = true;
    setHotkeyStatus(null);
    getDesktopApi().getSpeechHotkeyStatus().then((status) => { if (active) setHotkeyStatus(status); }).catch(() => undefined);
    return () => { active = false; };
  }, [activeSection, open, persistedSettings, voiceHotkeysSupported]);

  useEffect(() => {
    if (!capturingHotkey || !voiceHotkeysSupported) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const accelerator = acceleratorFromEvent(event);
      if (!accelerator) return;
      setSettings((current) => ({ ...current, speech: { ...current.speech, voiceHotkey: accelerator } }));
      setCapturingHotkey(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [capturingHotkey, voiceHotkeysSupported]);

  useEffect(() => {
    if (!open || !desktopSettingsAvailable || activeSection !== 'system' || systemLoadStarted.current) return;
    let active = true;
    let settled = false;
    systemLoadStarted.current = true;
    setSystemLoading(true);
    const diagnosticsRequest = getDesktopApi().getDiagnostics()
      .then((value) => { if (active) setDiagnostics(value); })
      .catch((error: unknown) => { if (active) setDiagnosticsError(error instanceof Error ? error.message : 'Diagnostics could not load.'); });
    const logsRequest = getDesktopApi().getLogs()
      .then((value) => { if (active) setLogs(value); })
      .catch((error: unknown) => { if (active) setLogsError(error instanceof Error ? error.message : 'Application logs could not load.'); });
    void Promise.allSettled([diagnosticsRequest, logsRequest]).then(() => {
      settled = true;
      if (active) setSystemLoading(false);
    });
    return () => {
      active = false;
      if (!settled) systemLoadStarted.current = false;
    };
  }, [activeSection, open, desktopSettingsAvailable]);

  useEffect(() => {
    if (!open || activeSection !== 'voice' || !voiceSupported) return undefined;
    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices?.enumerateDevices || !mediaDevices.getUserMedia) {
      setInputDevices([]);
      setInputDevicesError('Microphone recording is not supported on this system.');
      setInputDevicesLoading(false);
      return undefined;
    }
    let active = true;
    let requestId = 0;
    let requesting = false;
    const refresh = (requestAccess: boolean) => {
      if (requesting) return;
      const current = ++requestId;
      requesting = requestAccess;
      setInputDevicesLoading(requestAccess);
      setInputDevicesError(null);
      const operation = requestAccess
        ? requestMicrophoneDevices(mediaDevices)
        : enumerateMicrophones(mediaDevices);
      void operation.then((devices) => {
        if (!active || current !== requestId) return;
        setInputDevices(devices);
      }).catch((error: unknown) => {
        if (!active || current !== requestId) return;
        setInputDevices([]);
        setInputDevicesError(microphoneAccessError(error));
      }).finally(() => {
        if (active && current === requestId) {
          requesting = false;
          setInputDevicesLoading(false);
        }
      });
    };
    // Enumerating is passive. Only a user gesture may open a temporary stream.
    allowMicrophone.current = () => refresh(true);
    const handleDeviceChange = () => refresh(false);
    refresh(false);
    mediaDevices.addEventListener?.('devicechange', handleDeviceChange);
    window.addEventListener('focus', handleDeviceChange);
    return () => {
      active = false;
      allowMicrophone.current = null;
      mediaDevices.removeEventListener?.('devicechange', handleDeviceChange);
      window.removeEventListener('focus', handleDeviceChange);
    };
  }, [activeSection, open, voiceSupported]);

  useEffect(() => {
    if (!open || !settingsLoaded) return;
    applyVisualSettings(settings, themeCatalog, { persistSkin: false, persistTheme: false, previewSkin });
    setCompactMode(appearance.compactMode);
    setCompactSessions(appearance.compactSessions);
  }, [
    open,
    settings.appearance,
    settings.codeFont,
    settings.interfaceFont,
    settings.performanceMode,
    settings.reduceMotion,
    settings.holyShitMode,
    settings.skinId,
    settings.skinAppearanceOverrides,
    settings.themeId,
    settings.compactMode,
    settings.compactSessions,
    settingsLoaded,
    themeCatalog,
    skinCatalog,
    previewSkin,
  ]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(null), toast.kind === 'success' ? 3_200 : 6_000);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  const save = async () => {
    if (!desktopSettingsAvailable || !settingsLoaded || saving) return;
    if (budgetInvalid) {
      chooseSection('ai');
      requestAnimationFrame(() => budgetInput.current?.focus());
      return;
    }
    setSaving(true);
    setStatus('Saving changes…');
    setToast(null);
    try {
      const desktop = getDesktopApi();
      const saved = await desktop.setSettings(budgetText === null ? settings : { ...settings, dailyBudgetUsd: budget ? Number(budget) : null });
      if (previewSkin && saved.skinId === previewSkin.id) {
        const committed = await desktop.getSkins().catch(() => null);
        if (committed) {
          setSkinCatalog(committed);
          setSkinDefinitions(committed.skins);
        }
      }
      setSettings(saved);
      setBudgetText(null);
      setPersistedSettings(saved);
      applyVisualSettings(saved, themeCatalog);
      setMusicPlayerEnabled(saved.musicPlayerEnabled);
      setSendMessageWithModifier(saved.sendMessageWithModifier);
      const savedAppearance = resolveSkinAppearance(saved, getSkinDefinitions());
      setCompactMode(savedAppearance.compactMode);
      setCompactSessions(savedAppearance.compactSessions);
      setAdvancedPromptImprovement(saved.advancedPromptImprovement);
      setDisabledModels(saved.disabledModels ?? []);
      setSpeech(saved.speech);
      setStatus(null);
      setToast({ kind: 'success', title: 'Settings saved' });
    } catch (error) {
      setStatus(null);
      setToast({
        kind: 'error',
        title: 'Settings error',
        message: error instanceof Error ? error.message : 'Settings could not be saved. Try again.',
      });
    } finally {
      setSaving(false);
    }
  };

  const checkForUpdates = async () => {
    const api = getDesktopApiOptional();
    if (!canCheckForUpdates || backgroundChecking || updateCheckPending.current || updateCommandPending.current || !api) return;
    updateCheckPending.current = true;
    setCheckingForUpdates(true);
    setUpdateResult(null);
    try {
      setUpdateResult(typeof api.getUpdateState === 'function'
        ? await api.checkForUpdates()
        : await api.checkForUpdates({ beta: settings.betaUpdates }));
    } catch {
      setToast({ kind: 'error', title: 'Unable to check for updates', message: 'Check your internet connection and try again.' });
    } finally {
      updateCheckPending.current = false;
      setCheckingForUpdates(false);
    }
  };

  const runUpdateCommand = async (command: 'installUpdate' | 'cancelUpdate') => {
    const api = getDesktopApiOptional();
    if (!(command === 'installUpdate' ? canInstallUpdate : canCancelUpdate) || updateCommandPending.current || !api || !receiveUpdateState) return;
    updateCommandPending.current = true;
    setUpdateCommand(command);
    try {
      receiveUpdateState(await api[command]());
      setUpdateResult(null);
    } catch (error) {
      setToast({
        kind: 'error',
        title: command === 'installUpdate' ? 'Could not open the update' : 'Could not cancel the update',
        message: ipcErrorMessage(error, 'Try again from Settings.'),
      });
    } finally {
      updateCommandPending.current = false;
      setUpdateCommand(null);
    }
  };

  const openUpdateDownload = async () => {
    if (!hasCapability('updater') || typeof getDesktopApiOptional()?.openUpdateDownload !== 'function') return;
    try {
      await getDesktopApi().openUpdateDownload();
    } catch (error) {
      setToast({
        kind: 'error',
        title: 'Could not open releases',
        message: error instanceof Error ? error.message : 'Open the Fate UI releases page in your browser and try again.',
      });
    }
  };

  const closeSettings = (target: 'close' | 'learning', discard = false) => {
    if (pendingEditors.some(({ id }) => editorStates[id] === 'saving')) {
      closeAfterSave.current = target;
      return;
    }
    if (pendingEditors.length && !discard) {
      setDiscardTarget(target);
      return;
    }
    if (settingsLoaded) {
      applyVisualSettings(persistedSettings, themeCatalog);
      setCompactMode(resolveSkinAppearance(persistedSettings, skinCatalog.skins).compactMode);
      setCompactSessions(resolveSkinAppearance(persistedSettings, skinCatalog.skins).compactSessions);
    }
    setEditorStates({});
    closeAfterSave.current = null;
    setDiscardTarget(null);
    setOpen(false);
    if (target === 'learning') useLearningStore.getState().show();
  };

  // A fast Escape can arrive after the write but before its acknowledgement.
  // Never dismiss failed or still-dirty lists, or a tab the user just entered.
  useEffect(() => {
    const target = closeAfterSave.current;
    if (!target || pendingEditors.some(({ id }) => editorStates[id] === 'saving')) return;
    closeAfterSave.current = null;
    if (open && !pendingEditors.length) closeSettings(target);
  }, [editorStates, open]);

  useEffect(() => {
    if (!open || activeSection !== 'ai' || models.length > 0 || addProviderOpen) return;
    const desktop = getDesktopApiOptional();
    const connection = getDesktopConnectionState();
    if (!desktop?.getHomeChatOptions || connection?.kind !== 'local') {
      setCatalogModels([]);
      setCatalogState('error');
      return;
    }
    let active = true;
    const background = previousCatalog.current !== catalogRevision && catalogModels.length > 0;
    previousCatalog.current = catalogRevision;
    if (!background) {
      setCatalogState('loading');
      setCatalogModels([]);
    }
    void desktop.getHomeChatOptions({ generation: connection.generation, includeHidden: true })
      .then((options) => {
        if (!active) return;
        setCatalogModels(options.models.map((model): ModelInfo => ({
          provider: model.provider, id: model.id, name: model.name, reasoning: model.reasoning,
          thinkingLevels: model.thinkingLevels, contextWindow: model.contextWindow ?? 0,
        })));
        setCatalogState('ready');
      })
      .catch(() => { if (active && !background) { setCatalogModels([]); setCatalogState('error'); } });
    return () => { active = false; };
  }, [open, activeSection, models.length, catalogRetry, addProviderOpen, catalogRevision]);

  const chooseSection = (section: SettingsSection) => {
    closeAfterSave.current = null;
    setActiveSection(section);
    if (settingsScroll.current) settingsScroll.current.scrollTop = 0;
  };
  const availableSections = sections.filter(({ id }) => id !== 'hosts' || executionHost !== null);

  const disabledModels = settings.disabledModels ?? [];
  const enabledModels = visibleModels(pickerModels, disabledModels);
  const pickerGroups = groupModelsByProvider(enabledModels).map((group) => {
    const managed = managedById.get(group.provider);
    return managed ? { ...group, title: managed.name } : group;
  });
  const selectedGroup = pickerGroups.find((group) => group.provider === selectedProvider);
  const selectedModel = enabledModels.find((model) => modelIdentity(model.provider, model.id) === settings.defaultModel);
  // Match the SDK's effective level without overwriting a preference when
  // browsing models with a narrower range (or no reasoning at all).
  const allLevels = thinkingLevelSchema.options;
  const levels = selectedModel?.thinkingLevels ?? (selectedModel?.reasoning === false ? ['off'] as const : allLevels);
  const effectiveLevel = levels.find((level) => allLevels.indexOf(level) >= allLevels.indexOf(settings.thinkingLevel))
    ?? levels.at(-1) ?? 'off';
  const modelsProvider = modelsProviderId
    ? providerGroups.find((group) => group.provider === modelsProviderId)
      ?? (managedById.get(modelsProviderId) ? { provider: modelsProviderId, title: managedById.get(modelsProviderId)!.name, models: [] as ModelInfo[] } : null)
    : null;
  const chooseProvider = (provider: string) => {
    setSelectedProvider(provider);
    const firstModel = pickerGroups.find((group) => group.provider === provider)?.models[0];
    setSettings({ ...settings, defaultModel: firstModel ? modelIdentity(firstModel.provider, firstModel.id) : null });
  };
  const applyDisabledModels = (nextDisabled: string[]) => {
    const hideDefault = Boolean(settings.defaultModel && nextDisabled.includes(settings.defaultModel));
    if (hideDefault) setSelectedProvider('');
    setSettings({
      ...settings,
      disabledModels: nextDisabled,
      defaultModel: hideDefault ? null : settings.defaultModel,
    });
  };
  const removeManagedProvider = (providerId: string) => {
    void getDesktopApi().removeModelsDevProvider(providerId)
      .then((result) => {
        setCatalogRetry((value) => value + 1);
        setToast({ kind: 'success', title: `${result.providerName} removed`, message: 'Provider and models removed.' });
      })
      .catch((error: unknown) => setToast({ kind: 'error', title: 'Provider not removed', message: ipcErrorMessage(error, 'The provider could not be removed. Try again.') }));
  };

  const refreshSpeech = async () => {
    if (!voiceSupported || !getDesktopApiOptional()) return;
    setSpeechStatus(await getDesktopApi().getSpeechStatus());
  };

  const downloadSpeechModel = async (modelId: SpeechModelId) => {
    if (!voiceSupported || speechBusy) return;
    setSpeechBusy(modelId);
    setSpeechProgress(null);
    try {
      setSpeechStatus(await getDesktopApi().downloadSpeechModel(modelId));
      setToast({ kind: 'success', title: 'Voice model ready', message: 'The verified model is available for local transcription.' });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The model could not be downloaded.';
      if (!message.toLowerCase().includes('cancel')) setToast({ kind: 'error', title: 'Model download failed', message });
      await refreshSpeech().catch(() => undefined);
    } finally {
      setSpeechBusy(null);
    }
  };

  const cancelSpeechDownload = async (modelId: SpeechModelId) => {
    if (!voiceSupported || !getDesktopApiOptional()) return;
    try {
      await getDesktopApi().cancelSpeechModelDownload(modelId);
    } catch (error) {
      setToast({ kind: 'error', title: 'Could not cancel download', message: error instanceof Error ? error.message : 'The model download could not be cancelled.' });
    }
  };

  const removeSpeechModel = async (modelId: SpeechModelId) => {
    if (!voiceSupported || speechBusy) return;
    setSpeechBusy(modelId);
    try {
      setSpeechStatus(await getDesktopApi().removeSpeechModel(modelId));
    } catch (error) {
      setToast({ kind: 'error', title: 'Could not remove model', message: error instanceof Error ? error.message : 'The model could not be removed.' });
    } finally {
      setSpeechBusy(null);
    }
  };

  const speechTierLabels: Record<SpeechTier, string> = {
    mini: 'Fastest',
    balanced: 'Balanced',
    max: 'Highest accuracy',
  };
  const speechBackendLabel = !speechStatus
    ? (speechStatusError ? 'Hardware status unavailable' : 'Checking local hardware…')
    : speechStatus.accelerated ? 'GPU acceleration' : 'Local transcription';
  const hotkeyIssue = hotkeyStatus?.reason ?? (hotkeyStatus && !hotkeyStatus.pushToTalkAvailable && settings.speech.voiceHotkeyMode === 'push-to-talk'
    ? 'Push-to-talk is unavailable on this platform.' : null);
  const selectedInputUnavailable = Boolean(
    settings.speech.inputDeviceId
    && !inputDevices.some((device) => device.deviceId === settings.speech.inputDeviceId),
  );
  const unnamedMicrophones = inputDevices.length === 0 || inputDevices.some(({ label }) => !label);
  const inputDeviceOptions = [
    { value: '', label: 'System default' },
    ...(selectedInputUnavailable && settings.speech.inputDeviceId
      ? [{ value: settings.speech.inputDeviceId, label: 'Unavailable microphone' }]
      : []),
    ...inputDevices.map((device) => ({
      value: device.deviceId,
      label: device.label || 'Unnamed microphone',
    })),
  ];

  const updateSkinCatalog = async (catalog: SkinCatalog, removed?: RemovedSkin) => {
    setSkinDefinitions(catalog.skins);
    setSkinCatalog(catalog);
    const removedThemeId = removed ? skinPackThemeId(removed.id) : null;
    const fallbackCatalog = [...themeCatalog.filter((theme) => theme.id !== removedThemeId)];
    for (const skin of catalog.skins) { if (skin.palette && !fallbackCatalog.some((theme) => theme.id === skin.palette?.id)) fallbackCatalog.push(skin.palette); }
    const themes = typeof getDesktopApiOptional()?.getThemes === 'function'
      ? await getDesktopApi().getThemes().catch(() => fallbackCatalog) : fallbackCatalog;
    setThemeCatalog(themes);
    const normalize = (current: AppSettings): AppSettings => ({
      ...(removed ? removePackFontPreferences(current, removed.id) : current),
      skinId: !current.skinId.startsWith('pack:') || catalog.skins.some((skin) => skin.id === current.skinId) ? current.skinId : 'default',
      themeId: removed && current.themeId === removedThemeId ? removed.settings.themeId : current.themeId,
    });
    setSettings(normalize);
    setPersistedSettings(normalize);
    if (removed) {
      persistAppliedSkin(removed.settings.skinId);
      persistAppliedTheme(resolveTheme(themes, removed.settings.themeId));
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(next) => next ? setOpen(true) : closeSettings('close')}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="settings-dialog" aria-describedby={undefined}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
            // After a choice Radix can leave focus on the departing option
            // or on this surface for a frame before restoring the trigger.
            const departing = event.target instanceof Element && event.target.closest('.custom-select-content[data-state="closed"]');
            if (!departing && (event.defaultPrevented || event.target !== event.currentTarget)) return;
            if (document.querySelector('[role="listbox"][data-state="open"], [role="alertdialog"]')) return;
            event.preventDefault();
            event.stopPropagation();
            closeSettings('close');
          }}
          onOpenAutoFocus={() => { returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
          onCloseAutoFocus={(event) => {
            // Settings can be opened outside a Radix Trigger (sidebar/hotkey).
            // Restore the actual opener without adding a global focus listener.
            event.preventDefault();
            const target = returnFocus.current;
            returnFocus.current = null;
            // A global Open project or New chat can replace the original
            // composer while Settings is open. Return to the visible editor.
            restoreTriggerFocus(target?.isConnected && target !== document.body && !target.matches(':disabled')
              ? target : document.querySelector<HTMLElement>('#pi-composer:enabled, #web-prompt:enabled'));
          }}>
          <header className="settings-header">
            <Dialog.Title>Settings</Dialog.Title>
            <Dialog.Close className="settings-close" aria-label="Close settings"><ActionContent text="close"><X size={17} /></ActionContent></Dialog.Close>
          </header>

          {desktopSettingsAvailable ? <>
          <div className="settings-layout">
            <nav className="settings-nav" aria-label="Settings categories" role="tablist" aria-orientation="vertical"
              onKeyDown={(event) => {
                if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                const index = availableSections.findIndex(({ id }) => id === activeSection);
                const count = availableSections.length;
                const target = event.key === 'Home' ? 0 : event.key === 'End' ? count - 1
                  : event.key === 'ArrowDown' ? (index + 1) % count : event.key === 'ArrowUp' ? (index + count - 1) % count : -1;
                const next = availableSections[target];
                if (!next) return;
                event.preventDefault();
                chooseSection(next.id);
                event.currentTarget.querySelector<HTMLButtonElement>(`#settings-tab-${next.id}`)?.focus();
              }}>
              {availableSections.map(({ id, label, icon: Icon }) => (
                <button key={id} type="button" role="tab" id={`settings-tab-${id}`} aria-label={label} title={label}
                  data-unsaved={editorStates[id] ? true : undefined} aria-description={editorStates[id] ? 'Unsaved changes' : undefined}
                  tabIndex={activeSection === id ? 0 : -1} aria-selected={activeSection === id} aria-controls={`settings-panel-${id}`} onClick={() => chooseSection(id)}>
                  <Symbol text={activeSection === id ? '>' : ' '}><Icon size={14} aria-hidden="true" /></Symbol>
                  <span><strong>{label}</strong></span>
                  {activeSection === id && <Check className="settings-current" size={16} aria-hidden="true" />}
                </button>
              ))}
            </nav>

            <div ref={settingsScroll} className="settings-scroll">
              {activeSection === 'general' && (
                <div className="settings-panel" role="tabpanel" id="settings-panel-general" aria-labelledby="settings-tab-general">
                  <div className="settings-title"><div><h3 id="effects-title">Visual effects</h3></div></div>
                  <div className="settings-effects" role="radiogroup" aria-labelledby="effects-title">
                    {([
                      { value: 'full', label: 'Full', hint: 'Use all skin effects' },
                      { value: 'reduced', label: 'Reduced', hint: 'Reduce motion, blur and shadows' },
                      { value: 'minimal', label: 'Minimal', hint: 'Remove effects and smooth scrolling' },
                    ] as const).map(({ value, label, hint }) => (
                      <AppTooltip key={value} content={hint}>
                        <label>
                          <input type="radio" name="visual-effects" aria-description={hint} value={value}
                            checked={effects === value} onChange={() => setSettings(overrideSkinAppearance(settings, {
                              performanceMode: value === 'reduced', reduceMotion: value === 'reduced', holyShitMode: value === 'minimal',
                            }))} />
                          {effects === value ? <CheckCircle2 size={16} aria-hidden="true" /> : <Circle size={16} aria-hidden="true" />}{label}
                        </label>
                      </AppTooltip>
                    ))}
                  </div>
                  <div className="settings-title settings-title--spaced"><div><h3>Density</h3></div></div>
                  <div className="settings-group">
                    <PreferenceToggle label="Compact mode" hint="Reduce spacing throughout this skin and set Compact sessions to match."
                      checked={appearance.compactMode} onChange={(event) => setSettings(overrideSkinAppearance(settings, { compactMode: event.target.checked, compactSessions: event.target.checked }))} />
                    <PreferenceToggle label="Compact sessions" hint="Use one line per session and group actions in a menu."
                      checked={appearance.compactSessions} onChange={(event) => setSettings(overrideSkinAppearance(settings, { compactSessions: event.target.checked }))} />
                  </div>
                  <div className="settings-title settings-title--spaced"><div><h3>Ambient audio</h3></div></div>
                  <div className="settings-group">
                    <label className="settings-toggle"><div><strong>Music player</strong></div><input type="checkbox" checked={settings.musicPlayerEnabled} onChange={(event) => setSettings({ ...settings, musicPlayerEnabled: event.target.checked })} /><span aria-hidden="true" /></label>
                  </div>
                </div>
              )}

              {activeSection === 'skins' && (
                <div className="settings-panel" role="tabpanel" id="settings-panel-skins" aria-labelledby="settings-tab-skins">
                  <div className="settings-title">
                    <div><h3>Appearance</h3></div>
                    <IconButton type="button" label="Use skin defaults" terminalLabel="reset"
                      onClick={() => setSettings(resetSkinAppearance(settings))}><RotateCcw size={14} aria-hidden="true" /></IconButton>
                  </div>
                  {fontStatus.pending.length > 0 && <p className="skin-pack-help">Loading bundled skin font...</p>}
                  {Object.values(fontStatus.errors).map((error) => <p className="settings-error" role="alert" key={error}>{error}</p>)}
                  <div className="settings-group settings-font-group">
                    <div className="settings-theme-row"><div><strong>Skin</strong></div><SelectControl compact={appearance.compactMode} label="Interface skin" value={settings.skinId} className="settings-theme-select" options={skinChoices.map((skin) => ({ value: skin.id, label: skin.name, detail: skin.origin === 'pack' ? `Installed pack · ${builtInSkinName(skin.base)} · ${skin.version}` : skin.origin === 'official' ? `Official preset · ${skin.description}` : skin.description }))} onValueChange={(skinId) => setSettings({ ...settings, skinId: skinId as SkinId })} /></div>
                    <div className="settings-theme-row"><div><strong>Palette</strong></div><SelectControl compact={appearance.compactMode} label="Interface theme" value={settings.themeId} className="settings-theme-select" options={themeCatalog.map((theme) => ({ value: theme.id, label: theme.name, detail: theme.tone === 'light' ? 'Light' : 'Dark' }))} onValueChange={(themeId) => setSettings({ ...settings, themeId })} /></div>
                    <div className="settings-theme-row">
                      <div><strong>Persistence</strong></div>
                      <span className="skin-pulse-preview" aria-hidden="true"><PersistencePulse /></span>
                      <SelectControl compact={appearance.compactMode} label="Persistence pulse" value={appearance.persistence?.pulse ?? 'wave'} className="settings-font-select"
                        options={[{ value: 'wave', label: 'Wave' }, { value: 'dither', label: 'Dither' }, { value: 'static', label: 'Static' }]}
                        onValueChange={(pulse) => {
                          if (pulse === 'wave' || pulse === 'dither' || pulse === 'static') setSettings(overrideSkinAppearance(settings, { persistence: { pulse } }));
                        }} />
                    </div>
                    <div className="settings-theme-row"><div><strong>Interface font</strong></div><SelectControl compact={appearance.compactMode} label="Interface font" value={fontStatus.fallback.interface ?? appearance.interfaceFont} className="settings-font-select" options={interfaceFontOptions} onValueChange={(interfaceFont) => setSettings(overrideSkinAppearance(settings, { interfaceFont }))} /></div>
                    <div className="settings-theme-row"><div><strong>Code & terminal</strong></div><SelectControl compact={appearance.compactMode} label="Code and terminal font" value={fontStatus.fallback.code ?? appearance.codeFont} className="settings-font-select" options={codeFontOptions} onValueChange={(codeFont) => setSettings(overrideSkinAppearance(settings, { codeFont }))} /></div>
                    <div className="settings-font-preview" aria-label="Extended Unicode font preview"><span lang="hr">Čć Đđ Šš Žž</span><span lang="ru">Привет</span><span lang="hi">नमस्ते</span><span lang="he" dir="rtl">שלום</span><span lang="zh-Hans">中文</span></div>
                  </div>
                  <SkinPackSettings catalog={skinCatalog} selectedId={settings.skinId}
                    design={(name) => skinDesign(name, skinChoices.find((skin) => skin.id === settings.skinId) ?? builtInSkins[0]!, resolveTheme(themeCatalog, settings.themeId), appearance)} disabled={!settingsLoaded || saving} onSelect={(skinId) => setSettings((current) => ({ ...current, skinId }))} onCatalog={updateSkinCatalog}
                    onNotice={(title, message) => setToast({ kind: 'success', title, ...(message ? { message } : {}) })} />
                  <BackgroundSettings compact={appearance.compactMode} />
                </div>
              )}

              {activeSection === 'ai' && (
                <div className="settings-panel" role="tabpanel" id="settings-panel-ai" aria-labelledby="settings-tab-ai">
                  <div className="settings-providers">
                    <div className="settings-providers-head">
                      <div><strong>Providers</strong></div>
                      <button type="button" className="settings-providers-add" onClick={() => setAddProviderOpen(true)}><Plus size={13} aria-hidden="true" /> Add provider</button>
                    </div>
                    <div className="settings-providers-list">
                      {providerGroups.map((group) => {
                        const managed = managedById.get(group.provider) ?? null;
                        const enabledCount = visibleModels(group.models, disabledModels).length;
                        return (
                          <div className="settings-provider-row" key={group.provider}>
                            <button type="button" className="settings-provider-pick" aria-label={`Show or hide ${group.title} models`} onClick={() => setModelsProviderId(group.provider)} title={managed ? `${managed.baseUrl}${managed.envVar ? ` · ${managed.envVar}` : ''}` : group.provider}>
                              <ProviderLogo providerId={group.provider} size={14} />
                              <span className="settings-provider-name">{group.title}</span>
                              {managed && !managed.credentialConfigured && <em className="settings-provider-flag">key needed</em>}
                              <span className="settings-provider-count">{enabledCount === group.models.length ? group.models.length : `${enabledCount}/${group.models.length}`}</span>
                            </button>
                            {managed && (
                              <button type="button" className="settings-provider-remove" aria-label={`Remove ${group.title} from Fate UI`} title="Remove this managed provider" onClick={() => removeManagedProvider(group.provider)}><X size={12} aria-hidden="true" /></button>
                            )}
                          </div>
                        );
                      })}
                      {managedProviders.filter((managed) => !providerGroups.some((group) => group.provider === managed.id)).map((managed) => (
                        <div className="settings-provider-row settings-provider-row--offline" key={managed.id}>
                          <button type="button" className="settings-provider-pick" aria-label={`Show or hide ${managed.name} models`} onClick={() => setModelsProviderId(managed.id)}>
                            <ProviderLogo providerId={managed.id} size={14} /><span className="settings-provider-name">{managed.name}</span><em className="settings-provider-flag">{managed.credentialConfigured ? 'no models' : 'key needed'}</em>
                          </button>
                          <button type="button" className="settings-provider-remove" aria-label={`Remove ${managed.name} from Fate UI`} title="Remove this managed provider" onClick={() => removeManagedProvider(managed.id)}><X size={12} aria-hidden="true" /></button>
                        </div>
                      ))}
                      {catalogState === 'ready' && providerGroups.length === 0 && managedProviders.length === 0 && <div className="settings-provider-empty">No connected providers</div>}
                    </div>
                  </div>
                  <div className="settings-title settings-title--spaced"><div><h3>First session defaults</h3></div></div>
                  <div className="settings-model-picker">
                    {pickerGroups.length > 0 && <div className="settings-model-controls">
                      <div className="settings-select-field"><span>Provider</span><SelectControl compact={appearance.compactMode} label="Default provider" value={selectedProvider} options={[{ value: '', label: 'Automatic' }, ...pickerGroups.map((group) => ({ value: group.provider, label: group.title, detail: `${group.models.length} ${group.models.length === 1 ? 'model' : 'models'}` }))]} onValueChange={chooseProvider} /></div>
                      <div className="settings-select-field"><span>Model</span><SelectControl compact={appearance.compactMode} label="Default model" value={settings.defaultModel ?? ''} disabled={!selectedGroup} options={[{ value: '', label: 'Automatic' }, ...(selectedGroup?.models.map((model) => ({ value: modelIdentity(model.provider, model.id), label: model.name, ...(model.name === model.id ? {} : { detail: model.id }) })) ?? [])]} onValueChange={(value) => setSettings({ ...settings, defaultModel: value || null })} /></div>
                    </div>}
                    <div className="settings-model-meta" aria-live="polite">
                      {selectedModel ? <>
                        <span>{selectedModel.reasoning ? 'Reasoning' : 'Standard'}</span>
                        {selectedModel.contextWindow > 0 && <span>{Math.round(selectedModel.contextWindow / 1000)}k context</span>}
                        {selectedModel.supportsImages && <span>Images</span>}
                      </> : !models.length && catalogState === 'loading' ? <span>Loading models…</span>
                        : !models.length && catalogState === 'error' ? <>
                          <span>Models could not load here.</span>
                          <button type="button" className="settings-inline-action" onClick={() => setCatalogRetry((value) => value + 1)}>Retry</button>
                        </> : !pickerGroups.length && pickerModels.length > 0 ? <span>All models hidden</span> : null}
                    </div>
                  </div>
                  <div className="settings-group">
                    <div className="settings-select-row"><div><strong>Thinking level</strong></div>
                      <SelectControl compact={appearance.compactMode} label="Default thinking level" value={effectiveLevel}
                        className="settings-thinking-select" disabled={levels.length <= 1}
                        options={levels.map((level) => ({ value: level, label: thinkingLabel(level) }))}
                        onValueChange={(value) => setSettings({ ...settings, thinkingLevel: value as AppSettings['thinkingLevel'] })} />
                    </div>
                  </div>

                  <div className="settings-title settings-title--spaced"><div><h3>Tools and budget</h3></div></div>
                  <PreferenceToggle label="Codemode" hint="Run multiple tools in one call for new sessions."
                    aria-label="Enable Pi codemode" checked={settings.piCodemode} onChange={(event) => setSettings({ ...settings, piCodemode: event.target.checked })} />
                  <PreferenceToggle label="Web search via Parallel" hint="New sessions send search queries to search.parallel.ai."
                    aria-label="Enable web search" checked={settings.webSearchEnabled} onChange={(event) => setSettings({ ...settings, webSearchEnabled: event.target.checked })} />
                  <PreferenceToggle label="Resume chat when GitHub CI finishes" hint="Full-access agents in trusted local projects can start read-only CI watches automatically."
                    aria-label="Allow autonomous GitHub watches" checked={settings.autonomousGitHubWatches === true} onChange={(event) => setSettings({ ...settings, autonomousGitHubWatches: event.target.checked })} />
                  <label className="settings-input-row settings-budget">
                    <span id="budget-label">Daily spend alert per project (USD)</span>
                    <input ref={budgetInput} aria-labelledby="budget-label" inputMode="decimal"
                      aria-invalid={budgetInvalid} aria-describedby={budgetInvalid ? 'budget-error' : undefined}
                      value={budgetText ?? settings.dailyBudgetUsd ?? ''} placeholder="Off"
                      onChange={(event) => setBudgetText(event.target.value)} />
                    {budgetInvalid && <span role="alert" id="budget-error">Enter a nonnegative amount or leave blank.</span>}
                  </label>
                  {desktop?.userResource && getDesktopConnectionState()?.kind !== 'remote' && <UserResources compact={appearance.compactMode} models={enabledModels}
                    notice={(title, message) => setToast({ kind: 'success', title, ...(message ? { message } : {}) })} />}
                  <section aria-label="Persistence defaults">
                    <div className="settings-title settings-title--spaced"><div><h3>Persistence</h3></div></div>
                    <div className="settings-group">
                      <div className="settings-theme-row">
                        <div><strong>Delegation</strong></div>
                        <SelectControl label="Persistence delegation" value={persistence.agentStrategy} compact={appearance.compactMode} className="settings-theme-select"
                          options={[{ value: 'auto', label: 'Auto' }, { value: 'read-only', label: 'Read only' }, { value: 'off', label: 'Off' }]}
                          onValueChange={(agentStrategy) => {
                            if (agentStrategy === 'auto' || agentStrategy === 'read-only' || agentStrategy === 'off') {
                              setSettings({ ...settings, persistenceDefaults: { ...persistence, agentStrategy } });
                            }
                          }} />
                      </div>
                      <div className="settings-theme-row">
                        <div><strong>Verification</strong></div>
                        <SelectControl label="Persistence verification" value={persistence.verificationLevel} compact={appearance.compactMode} className="settings-theme-select"
                          options={[{ value: 'normal', label: 'Normal' }, { value: 'strict', label: 'Strict' }]}
                          onValueChange={(verificationLevel) => {
                            if (verificationLevel === 'normal' || verificationLevel === 'strict') {
                              setSettings({ ...settings, persistenceDefaults: { ...persistence, verificationLevel } });
                            }
                          }} />
                      </div>
                    </div>
                  </section>
                  <section className="workspace-preference" aria-label="Agent workspace policy">
                    <div className="settings-title settings-title--spaced"><div><h3>Agent workspaces</h3></div><span className="settings-value">New agents · Global</span></div>
                    <div className="settings-effects" role="radiogroup" aria-label="Preferred workspace">
                      {([
                        { mode: 'shared', title: 'Shared checkout', description: 'One checkout. Writers take turns.' },
                        { mode: 'worktree', title: 'Isolated worktree', description: 'Separate branches for parallel edits.' },
                      ] as const).map(({ mode, title, description }) => (
                        <AppTooltip key={mode} content={description}>
                          <label>
                            <input type="radio" name="agent-workspace-preference" aria-description={description} checked={workspacePolicy.preferredMode === mode} onChange={() => setSettings({ ...settings, agentWorkspace: { ...workspacePolicy, preferredMode: mode } })} />
                            {workspacePolicy.preferredMode === mode ? <CheckCircle2 size={16} aria-hidden="true" /> : <Circle size={16} aria-hidden="true" />}{title}
                          </label>
                        </AppTooltip>
                      ))}
                    </div>
                    <PreferenceToggle label="Strict mode" hint={strictHint} aria-label="Strict workspace mode" checked={workspacePolicy.strict}
                      onChange={(event) => setSettings({ ...settings, agentWorkspace: { ...workspacePolicy, strict: event.target.checked } })} />
                    <div className="workspace-preference-footer">
                      <span>{workspacePolicy.strict ? 'Required' : 'Preferred'}: {workspacePolicy.preferredMode === 'worktree' ? 'isolated worktree' : 'shared checkout'}</span>
                      <details className="workspace-preference-details"><summary>How it works</summary><p>Applies to new agents. Strict mode also applies to resumed work. Running work stays in place.</p><p>Readers share by default. Worktrees start from committed files and are not security sandboxes. Clean, merged worktrees close automatically. Standby keeps context.</p></details>
                    </div>
                  </section>

                  <div className="settings-title settings-title--spaced"><div><h3>Image generation</h3></div></div>
                  <div className="image-provider-config">
                    <div className="image-provider-status" data-ready={true}>
                      <LockKeyhole size={13} aria-hidden="true" />
                      <div><strong>Automatic provider</strong><span>Uses the chat provider when supported. Otherwise, requests go to another configured image provider.</span></div>
                    </div>
                  </div>
                </div>
              )}

              {activeSection === 'learning' && (
                <div className="settings-panel" role="tabpanel" id="settings-panel-learning" aria-labelledby="settings-tab-learning">
                  <div className="settings-title"><div><h3>Memory Learning</h3></div></div>
                  <div className="settings-group">
                    <PreferenceToggle label="Enable local memory" hint="Turning memory off keeps stored data."
                      aria-label="Enable Memory Learning" checked={memoryLearning.enabled} onChange={(event) => setSettings({ ...settings, memoryLearning: { ...memoryLearning, enabled: event.target.checked } })} />
                    <PreferenceToggle label="Profile across all projects" hint="Use your coding preferences in every project."
                      aria-label="Enable Profile memory" checked={memoryLearning.global} disabled={!memoryLearning.enabled} onChange={(event) => setSettings({ ...settings, memoryLearning: { ...memoryLearning, global: event.target.checked } })} />
                    <PreferenceToggle label="Project notes" hint="Use notes and briefing for this repository."
                      aria-label="Enable Project memory" checked={memoryLearning.project} disabled={!memoryLearning.enabled} onChange={(event) => setSettings({ ...settings, memoryLearning: { ...memoryLearning, project: event.target.checked } })} />
                    <div className="settings-select-row"><div><strong>Review memory</strong></div><button type="button" className="settings-inline-action" aria-label="Manage lessons, drafts & recent use" onClick={() => closeSettings('learning')}>Open</button></div>
                  </div>
                  <section className="learning-storage-settings" aria-label="Memory storage locations">{learningStorage ? <dl><div><dt>Settings</dt><dd><code>{learningStorage.settingsFile}</code></dd></div><div><dt>Profile</dt><dd><code>{learningStorage.globalFile}</code></dd></div><div><dt>Project</dt><dd><code>{learningStorage.projectFile ?? 'Open a project'}</code></dd></div></dl> : <p className="settings-empty">Paths unavailable.</p>}</section>
                </div>
              )}

              {activeSection === 'voice' && (voiceSupported ? (
                <div className="settings-panel" role="tabpanel" id="settings-panel-voice" aria-labelledby="settings-tab-voice">
                  <div className="settings-title"><div><h3>On-device voice input</h3></div></div>
                  <div className="settings-group">
                    <PreferenceToggle label="Microphone in composer" hint="Transcribe on this device. Audio stays local."
                      checked={settings.speech.enabled} onChange={(event) => setSettings({ ...settings, speech: { ...settings.speech, enabled: event.target.checked } })} />
                  </div>
                  <div className="settings-group voice-device-group">
                    <div className="settings-theme-row">
                      <div><strong>Microphone</strong></div>
                      <SelectControl compact={appearance.compactMode} label="Voice input device" value={settings.speech.inputDeviceId ?? ''} className="voice-device-select" disabled={inputDevicesLoading} options={inputDeviceOptions} onValueChange={(inputDeviceId) => setSettings({ ...settings, speech: { ...settings.speech, inputDeviceId: inputDeviceId || null } })} />
                    </div>
                    {unnamedMicrophones && typeof navigator.mediaDevices?.getUserMedia === 'function' && (
                      <button type="button" className="settings-providers-add" disabled={inputDevicesLoading} onClick={() => allowMicrophone.current?.()}>
                        <Mic2 size={14} aria-hidden="true" />{inputDevicesLoading ? 'Requesting access…' : 'Allow microphone access'}
                      </button>
                    )}
                    {inputDevicesError && <p className="settings-error" role="alert">{inputDevicesError}</p>}
                  </div>
                  <div className="voice-backend-status" data-accelerated={speechStatus?.accelerated ?? false}>
                    <Gauge size={13} aria-hidden="true" />
                    <div><strong>{speechBackendLabel}</strong>{speechStatus && <span>{speechStatus.backend}</span>}</div>
                  </div>
                  <div className="settings-title settings-title--spaced"><div><h3>Transcription model</h3><p>Mini downloads on first use.</p></div></div>
                  <div className="voice-model-list" aria-label="Voice transcription models">
                    {speechStatus?.models.reduce<React.ReactElement[]>((rows, model, index, models) => {
                      const previous = models[index - 1];
                      if (!previous || previous.tier !== model.tier) {
                        rows.push(<div className="voice-model-tier-group" key={`tier-${model.tier}`}>{speechTierLabels[model.tier]}</div>);
                      }
                      const selected = settings.speech.modelId === model.id;
                      const activeProgress = speechProgress?.modelId === model.id && (speechProgress.state === 'downloading' || speechProgress.state === 'verifying') ? speechProgress : null;
                      const percent = activeProgress ? Math.min(100, Math.round(activeProgress.downloadedBytes / activeProgress.totalBytes * 100)) : 0;
                      rows.push(
                        <div className="voice-model-row" data-selected={selected} key={model.id}>
                          <button className="voice-model-choice" type="button" aria-description={model.description} aria-pressed={selected} onClick={() => setSettings({ ...settings, speech: { ...settings.speech, modelId: model.id } })}>
                            <span className="voice-model-copy"><strong>{model.model}</strong><AppTooltip content={model.description}><small>{model.detail}</small></AppTooltip></span>
                          </button>
                          <div className="voice-model-meta">
                            {model.streaming && <em className="voice-model-live">live</em>}
                            <span className="voice-model-tier">{model.name}</span>
                            <div className="voice-model-action">
                              {speechBusy === model.id ? <AppTooltip content={activeProgress?.state === 'verifying' ? 'Verifying' : 'Cancel download'} sideOffset={7}><button type="button" className="voice-download-cancel" aria-label={`Cancel ${model.name} voice model download`} onClick={() => void cancelSpeechDownload(model.id)}><LoaderCircle className="voice-download-spinner" size={13} /><X className="voice-download-x" size={13} /><span className="voice-download-pct">{activeProgress?.state === 'verifying' ? '…' : `${percent}%`}</span></button></AppTooltip> : model.installed ? <AppTooltip content="Remove downloaded model"><button type="button" aria-label={`Remove ${model.name} voice model`} onClick={() => void removeSpeechModel(model.id)}><Trash2 size={13} /></button></AppTooltip> : <AppTooltip content="Download"><button type="button" aria-label={`Download ${model.name} voice model`} onClick={() => void downloadSpeechModel(model.id)}><Download size={13} /></button></AppTooltip>}
                            </div>
                          </div>
                          {activeProgress && speechBusy === model.id && <progress aria-label={`${model.name} model download`} max={activeProgress.totalBytes} value={activeProgress.downloadedBytes} />}
                        </div>,
                      );
                      return rows;
                    }, []) ?? (speechStatusError
                      ? <div className="voice-model-error" role="alert"><CircleAlert size={15} /><span className="icon-label">{speechStatusError}</span></div>
                      : <div className="settings-skeleton"><span /><span /><span /></div>)}
                  </div>
                  <details className="workspace-preference-details"><summary>Model downloads</summary><p>Fate UI verifies the SHA-256 checksum of each pinned Hugging Face release. Each model retains its original license.</p></details>
                  <div className="settings-title settings-title--spaced"><div><h3>Recording</h3></div></div>
                  <div className="settings-group">
                    <PreferenceToggle label="Live transcription" hint="Show words as you speak on supported models."
                      checked={settings.speech.liveTranscription} onChange={(event) => setSettings({ ...settings, speech: { ...settings.speech, liveTranscription: event.target.checked } })} />
                    <PreferenceToggle label="Final accuracy pass" hint="Run a second transcription after recording. Uses more time and CPU."
                      checked={settings.speech.finalAccuracyPass} onChange={(event) => setSettings({ ...settings, speech: { ...settings.speech, finalAccuracyPass: event.target.checked } })} />
                  </div>
                  <div className="settings-group">
                    <div className="settings-theme-row voice-hotkey-row">
                      <div><strong>Global voice hotkey</strong></div>
                      <div className="voice-hotkey-controls">
                        <button type="button" className="voice-hotkey-capture" data-active={capturingHotkey || undefined} aria-pressed={capturingHotkey} onClick={() => setCapturingHotkey((value) => !value)}>{capturingHotkey ? 'Press keys…' : (settings.speech.voiceHotkey ?? 'Record')}</button>
                        {settings.speech.voiceHotkey && <button type="button" className="voice-hotkey-clear" aria-label="Clear voice hotkey" onClick={() => setSettings({ ...settings, speech: { ...settings.speech, voiceHotkey: null } })}><X size={14} /></button>}
                        <SelectControl compact={appearance.compactMode} label="Voice hotkey mode" value={settings.speech.voiceHotkeyMode} options={[{ value: 'toggle', label: 'Toggle' }, { value: 'push-to-talk', label: 'Push to talk' }]} onValueChange={(value) => setSettings({ ...settings, speech: { ...settings.speech, voiceHotkeyMode: value as VoiceHotkeyMode } })} />
                      </div>
                    </div>
                  </div>
                  {hotkeyIssue && (
                    <div className="voice-model-error" role="alert"><CircleAlert size={15} /><span className="icon-label">{hotkeyIssue}</span></div>
                  )}
                </div>
              ) : <div className="settings-panel" role="tabpanel" id="settings-panel-voice" aria-labelledby="settings-tab-voice"><p className="settings-empty">{unavailableExplanation.microphone}</p></div>)}

              {activeSection === 'workspace' && (
                <div className="settings-panel" role="tabpanel" id="settings-panel-workspace" aria-labelledby="settings-tab-workspace">
                  <div className="settings-title"><div><h3>Permissions</h3></div></div>
                  <div className="settings-group">
                    <div className="settings-select-row"><div><strong>New local sessions</strong></div><SelectControl compact={appearance.compactMode} label="Default permission for future sessions" value={settings.defaultSessionPermission} options={permissionOptions} onValueChange={(value) => setSettings({ ...settings, defaultSessionPermission: value as AppSettings['defaultSessionPermission'] })} /></div>
                  </div>
                  {settings.defaultSessionPermission === 'full-access' && <div className="settings-access-warning">
                    <CircleAlert size={14} aria-hidden="true" /><span>Full access allows shell commands and files outside the project.</span>
                  </div>}
                  {computerUse.supported && <div className="settings-group">
                    <label className="settings-toggle"><div><strong>Computer use</strong><small>{computerUse.issue ?? (sessionRunning ? 'Stop Pi to change this.' : 'Elevated access to your screen, mouse and keyboard.')}</small></div><input type="checkbox" checked={computerUse.on} disabled={computerUse.busy || sessionRunning} onChange={(event) => { void computerUse.toggle(event.target.checked); }} /><span aria-hidden="true" /></label>
                  </div>}
                  <div className="settings-title settings-title--spaced"><div><h3>Terminal</h3></div></div>
                  <label className="settings-input-row"><span>Shell executable</span><input value={settings.terminalShell ?? ''} onChange={(event) => setSettings({ ...settings, terminalShell: event.target.value || null })} placeholder="System default" /></label>
                  <div className="settings-title settings-title--spaced"><div><h3>Message composer</h3></div></div>
                  <div className="settings-group">
                    <PreferenceToggle label="Ctrl/⌘ Enter to send" hint="Enter inserts a line break when enabled."
                      checked={settings.sendMessageWithModifier} onChange={(event) => setSettings({ ...settings, sendMessageWithModifier: event.target.checked })} />
                    <PreferenceToggle label="Use project context to improve prompts" hint="Read project files before rewriting a prompt. Uses more tokens."
                      checked={settings.advancedPromptImprovement} onChange={(event) => setSettings({ ...settings, advancedPromptImprovement: event.target.checked })} />
                    <PreferenceToggle label="Local crash reports" hint="Store stack traces, app version and OS locally. Prompts and code are excluded."
                      checked={settings.crashTelemetryEnabled} onChange={(event) => setSettings({ ...settings, crashTelemetryEnabled: event.target.checked })} />
                  </div>
                  <div className="settings-title settings-title--spaced"><div><h3>Keyboard shortcuts</h3></div></div>
                  <dl className="settings-shortcuts"><div><dt>Command palette</dt><dd>Ctrl/⌘ K</dd></div><div><dt>Terminal</dt><dd>Ctrl/⌘ `</dd></div><div><dt>Open project</dt><dd>Ctrl/⌘ O</dd></div><div><dt>New chat</dt><dd>Ctrl/⌘ N</dd></div><div><dt>Settings</dt><dd>Ctrl/⌘ ,</dd></div><div><dt>Stop generation</dt><dd>Esc</dd></div></dl>
                </div>
              )}

              {integrationEditors.map(({ id, Editor }) => (activeSection === id || editorStates[id]) && (
                <div key={id} hidden={activeSection !== id}>
                  <Editor footer={activeSection === id ? editorFooter : null} onStateChange={updateEditor} />
                </div>
              ))}
              {activeSection === 'usage' && <UsageSettings />}
              {activeSection === 'hosts' && <HostSettings />}
              {activeSection === 'system' && (
                <div className="settings-panel" role="tabpanel" id="settings-panel-system" aria-labelledby="settings-tab-system">
                  <div className="settings-title"><div><h3>Updates</h3></div></div>
                  <div className="settings-group">
                    <PreferenceToggle label="Include pre-release updates" hint="Offer beta versions when checking for updates."
                      checked={settings.betaUpdates} onChange={(event) => setSettings({ ...settings, betaUpdates: event.target.checked })} />
                  </div>
                  <div className="settings-title settings-title--spaced"><div><h3>Pi diagnostics</h3></div></div>
                  {diagnosticsError
                    ? <p className="settings-error">{diagnosticsError}</p>
                    : diagnostics
                      ? <dl className="settings-diagnostics">{Object.entries(diagnostics).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value === null ? '—' : String(value)}</dd></div>)}</dl>
                      : systemLoading || !systemLoadStarted.current
                        ? <div className="settings-skeleton" aria-label="Loading diagnostics"><span /><span /><span /></div>
                        : <p className="settings-empty">No diagnostics were returned.</p>}
                  <div className="settings-title settings-title--spaced"><div><h3>Application logs</h3></div></div>
                  <div className="settings-logs">{logsError ? <p className="settings-error">{logsError}</p> : logs.length ? logs.slice(-100).reverse().map((entry) => <div key={`${entry.timestamp}-${entry.message}`}><time>{new Date(entry.timestamp).toLocaleTimeString()}</time><strong>{entry.level}</strong><span>{entry.scope}: {entry.message}</span></div>) : <p>{systemLoading ? 'Loading application logs…' : 'No application logs yet.'}</p>}</div>
                </div>
              )}
            </div>
          </div>

          {toast && (
            <div className={`settings-toast settings-toast--${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
              {toast.kind === 'success' ? <CheckCircle2 size={17} aria-hidden="true" /> : <CircleAlert size={17} aria-hidden="true" />}
              <div><strong>{toast.title}</strong>{toast.message && <span>{toast.message}</span>}</div>
              <button type="button" aria-label="Dismiss settings notification" onClick={() => setToast(null)}><X size={13} /></button>
            </div>
          )}
          {discardTarget && <ConfirmDialog title="Discard unsaved changes?"
            message={pendingEditors.map(({ label }) => label).join(' · ')}
            cancelLabel="Keep editing" confirmLabel="Discard"
            onCancel={() => setDiscardTarget(null)} onConfirm={() => closeSettings(discardTarget, true)} />}
          <ProviderConnectDialog
            open={addProviderOpen}
            onOpenChange={setAddProviderOpen}
            onNotice={(kind, title, message) => setToast({ kind, title, message })}
          />
          {modelsProvider && (
            <ProviderModelsDialog
              open
              onOpenChange={(open) => { if (!open) setModelsProviderId(null); }}
              providerId={modelsProvider.provider}
              title={modelsProvider.title}
              models={modelsProvider.models}
              disabledModels={disabledModels}
              onDisabledModelsChange={applyDisabledModels}
            />
          )}

          <footer>
            <div className="settings-footer-status" aria-live="polite">
              {(releaseLabel || showCheckButton) && <div className="settings-release">
                {releaseLabel && <span className="settings-release-version" aria-label="Application version" title={releaseLabel}>{releaseLabel}</span>}
                {showCheckButton && <IconButton type="button" label={checkBusy ? 'Checking for updates…' : 'Check for updates'} terminalLabel="updates"
                  aria-busy={checkBusy} disabled={checkBusy || Boolean(updateCommand) || !canCheckForUpdates}
                  title={!updaterAvailable ? unavailableExplanation.updater : undefined} onClick={() => void checkForUpdates()}>
                  <RefreshCw size={13} className={checkBusy ? 'tool-spinner' : undefined} aria-hidden="true" />
                </IconButton>}
              </div>}
              {status || !settingsLoaded ? <span>{status ?? 'Loading settings…'}</span> : null}
              <UpdateNotice state={updateState} result={updateResult} openRelease={canOpenRelease ? openUpdateDownload : undefined} />
              {downloadingUpdate && <div className="update-download-progress">
                <progress aria-label="Update download progress" max={100} value={updateProgress ?? undefined} />
                {updateProgress !== null && <span aria-hidden="true">{updateProgress}%</span>}
              </div>}
              {(canInstallUpdate || canCancelUpdate) && <div className="update-download-actions">
                {canInstallUpdate && <button type="button" className="update-download-link" disabled={Boolean(updateCommand)} onClick={() => void runUpdateCommand('installUpdate')}>{installLabel}</button>}
                {canCancelUpdate && <button type="button" className="update-check-link" disabled={Boolean(updateCommand)} onClick={() => void runUpdateCommand('cancelUpdate')}>{updateStatus === 'ready' ? 'Discard download' : 'Cancel update'}</button>}
              </div>}
            </div>
            <div className="settings-footer-actions" ref={setEditorFooter}>
              {!editingList && activeSection !== 'hosts' && <button type="button" className="primary-button" aria-label={preferencesLabel} title={preferencesLabel}
                aria-busy={saving} disabled={!settingsLoaded || saving} onClick={() => void save()}>
                <Save size={14} aria-hidden="true" /><span className="icon-label">{preferencesLabel}</span>
              </button>}
            </div>
          </footer>
          </> : <div className="settings-empty" role="status">Settings are unavailable on this client. Use the local desktop for host settings.</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
