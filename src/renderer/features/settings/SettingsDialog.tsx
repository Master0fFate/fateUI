import { useComputerUseSwitch } from '../computerUseSwitch';
import { getFateApiOptional, getDesktopApi, getDesktopApiOptional, hasCapability } from '../../platform/api';
import { unavailableExplanation } from '../../platform/capabilityPolicy';
import { permissionOptions } from '../../lib/permissionLabels';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Activity,
  Bot,
  Brain,
  CheckCircle2,
  CircleAlert,
  Cpu,
  Gauge,
  GitBranch,
  Folder,
  LockKeyhole,
  Plus,
  Palette,
  Rows3,
  Save,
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
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement } from 'react';
import type { AppSettings, Diagnostics, LogEntry, ModelInfo, SpeechDownloadProgress, SpeechHotkeyStatus, SpeechModelId, SpeechStatus, SpeechTier, UpdateCheckResult, UpdateState, VoiceHotkeyMode } from '../../../shared/contracts/ipc';
import { defaultSpeechSettings } from '../../../shared/contracts/ipc';
import { defaultAgentWorkspacePolicy } from '../../../shared/contracts/multiAgent';
import { defaultMemoryLearning, type LearningStorage } from '../../../shared/contracts/learning';
import { useLearningStore } from '../learning/learningStore';
import '../learning/learning.css';
import { builtInSkins, builtInSkinName, legacySkinDefinition, skinPackThemeId, type SkinId, type SkinCatalog, type SkinDefinition } from '../../../shared/skins';
import { getSkinDefinitions, persistAppliedSkin, setSkinDefinitions } from '../../skin';
import { SkinPackSettings, type RemovedSkin } from './SkinPackSettings';
import { McpSettings } from './McpSettings';
import { GoogleSettings } from './GoogleSettings';
import { SavedAgentsSettings } from './SavedAgentsSettings';
import { HookSettings } from './HookSettings';
import { LspSettings } from './LspSettings';
import { UsageSettings } from './UsageSettings';
import { HostSettings } from '../connections/HostSettings';
import { useExecutionHost } from '../../platform/executionHost';
import type { ThemeDefinition } from '../../../shared/themes';
import {
  defaultImageGenerationModel,
  imageGenerationPreset,
  imageGenerationProviderPresets,
  isOpenAICompatibleImageApi,
  type ImageGenerationProviderId,
} from '../../../shared/imageGeneration';
import { applyVisualSettings } from '../../appearance';
import { useSkinComponents } from '../../skins/SkinProvider';
import { BackgroundSettings } from '../../background/BackgroundSettings';
import { AppTooltip } from '../../components/AppTooltip';
import { ProviderLogo } from '../../components/ProviderLogo';
import { SelectControl, type SelectOption } from '../../components/SelectControl';
import { ipcErrorMessage } from '../../lib/ipcError';
import { getFontOptions, getFontStatus, subscribeFontStatus } from '../../fonts';
import { overrideSkinAppearance, resetSkinAppearance, resolveSkinAppearance, removePackFontPreferences } from '../../../shared/skinAppearance';
import { fallbackThemes, persistAppliedTheme, resolveTheme } from '../../theme';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { useUiStore, type SettingsSection } from '../../stores/uiStore';
import { enumerateMicrophones, microphoneAccessError, requestMicrophoneDevices, type MicrophoneDevice } from './microphoneDevices';
import { ProviderConnectDialog } from '../../components/ProviderConnectDialog';
import { ProviderModelsDialog } from './ProviderModelsDialog';
import { enabledModelIdentity, modelIdentity, visibleModels } from '../../../shared/modelVisibility';
import { formatReleaseDisplayVersion } from '../../../shared/releaseMetadata';
import { presentUpdateState, updateActions } from './updatePresentation';

const fallback: AppSettings = {
  appearance: 'dark', defaultModel: null, disabledModels: [], thinkingLevel: 'medium', defaultSessionPermission: 'full-access', agentTeamMode: 'v2', agentWorkspace: defaultAgentWorkspacePolicy, confirmRiskyCommands: true, piCodemode: false, dailyBudgetUsd: null,
  terminalShell: null, reduceMotion: false, performanceMode: false, holyShitMode: false, musicPlayerEnabled: false, sendMessageWithModifier: false, compactMode: false, compactSessions: false, advancedPromptImprovement: false, crashTelemetryEnabled: false, betaUpdates: false, webSearchEnabled: true, skinId: 'default', themeId: 'midnight',
  interfaceFont: 'noto-sans', codeFont: 'jetbrains-mono',
  imageGeneration: { provider: 'auto', model: null, customProvider: null },
  speech: defaultSpeechSettings,
  memoryLearning: defaultMemoryLearning,
  computerUseElevated: false,
  autonomousGitHubWatches: true,
};

type SettingsToast = { kind: 'success' | 'error'; title: string; message: string };

const sections = [
  { id: 'general', label: 'General', icon: SlidersHorizontal },
  { id: 'skins', label: 'Skins', icon: Palette },
  { id: 'compaction', label: 'Compaction', icon: Rows3 },
  { id: 'ai', label: 'AI settings', icon: Cpu },
  { id: 'saved-agents', label: 'Saved agents', icon: Bot },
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
  const modelsDevManaged = useRuntimeStore((state) => state.runtime.modelsDevManaged);
  const sessionRunning = useRuntimeStore((state) => state.runtime.streaming || Boolean(state.runtime.activeSessionRunning));
  const managedProviders = useMemo(() => modelsDevManaged ?? [], [modelsDevManaged]);
  const managedById = useMemo(() => new Map(managedProviders.map((provider) => [provider.id, provider])), [managedProviders]);
  // Managed providers keep their models.dev display name instead of the
  // prettified provider id ("CrofAI", not "Crof").
  const providerGroups = useMemo(
    () => groupModelsByProvider(models).map((group) => {
      const managed = managedById.get(group.provider);
      return managed ? { ...group, title: managed.name } : group;
    }),
    [models, managedById],
  );
  const [addProviderOpen, setAddProviderOpen] = useState(false);
  const [modelsProviderId, setModelsProviderId] = useState<string | null>(null);
  const imageCompatibleProviderGroups = useMemo(
    () => providerGroups.filter((group) => group.models.some((model) => isOpenAICompatibleImageApi(model.api))),
    [providerGroups],
  );
  const executionHost = useExecutionHost();
  const sectionRequest = useUiStore((state) => state.settingsSectionRequest);
  const [selectedSection, setActiveSection] = useState<SettingsSection>(() => useUiStore.getState().settingsSectionRequest ?? 'general');
  // Hosts exists only where the desktop can select an execution host.
  const activeSection = selectedSection === 'hosts' && !executionHost ? 'general' : selectedSection;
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
  const [persistedSettings, setPersistedSettings] = useState<AppSettings>(fallback);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [discoveredSkins, setDiscoveredSkins] = useState<SkinDefinition[]>([]);
  const knownSkinIds = new Set(skinCatalog.skins.map((skin) => skin.id));
  const savedLegacySkin = !knownSkinIds.has(persistedSettings.skinId) ? legacySkinDefinition(persistedSettings.skinId) : undefined;
  const optionalSkins = discoveredSkins.filter((skin) => skin.id !== savedLegacySkin?.id && !knownSkinIds.has(skin.id));
  const skinChoices = [...skinCatalog.skins, ...(savedLegacySkin ? [savedLegacySkin] : []), ...optionalSkins];
  const previewSkin = optionalSkins.find((skin) => skin.id === settings.skinId);
  const appearance = useMemo(() => resolveSkinAppearance(settings, previewSkin ? [previewSkin, ...skinCatalog.skins] : skinCatalog.skins), [settings, skinCatalog, previewSkin]);
  const fontStatus = useSyncExternalStore(subscribeFontStatus, getFontStatus, getFontStatus);
  const interfaceFontOptions = useMemo(() => getFontOptions(skinCatalog.skins, 'interface'), [skinCatalog]);
  const codeFontOptions = useMemo(() => getFontOptions(skinCatalog.skins, 'code'), [skinCatalog]);
  const workspacePolicy = settings.agentWorkspace ?? fallback.agentWorkspace;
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
  const downloadingUpdate = updateStatus === 'downloading';
  const updateAction = updateState?.action && updateActions[updateState.action];
  const installLabel = updateStatus === 'ready' ? updateAction?.label : updateStatus === 'handed-off' ? updateAction?.reopenLabel : null;
  const canCancelUpdate = updaterAvailable && Boolean(receiveUpdateState) && typeof desktop?.cancelUpdate === 'function' && (backgroundChecking || downloadingUpdate || updateStatus === 'ready');
  const canInstallUpdate = updaterAvailable && Boolean(installLabel && receiveUpdateState) && typeof desktop?.installUpdate === 'function';
  const showCheckButton = !downloadingUpdate && updateStatus !== 'ready' && updateStatus !== 'installing' && updateStatus !== 'handed-off';
  const updatePresentation = presentUpdateState(updateState);
  const updateProgress = downloadingUpdate && updateState?.progress !== undefined ? Math.round(updateState.progress * 100) : null;
  const showManualRelease = updaterAvailable && typeof desktop?.openUpdateDownload === 'function'
    && (updateStatus === 'error' || updateStatus === 'unavailable' || (updateResult?.status === 'available' && (!updateStatus || updateStatus === 'idle')));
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
    const refresh = (requestAccess: boolean) => {
      if (requestAccess) setInputDevicesLoading(true);
      setInputDevicesError(null);
      const operation = requestAccess
        ? requestMicrophoneDevices(mediaDevices)
        : enumerateMicrophones(mediaDevices);
      void operation.then((devices) => {
        if (!active) return;
        setInputDevices(devices);
      }).catch((error: unknown) => {
        if (!active) return;
        setInputDevices([]);
        setInputDevicesError(microphoneAccessError(error));
      }).finally(() => {
        if (active && requestAccess) setInputDevicesLoading(false);
      });
    };
    const handleDeviceChange = () => refresh(false);
    const handleFocus = () => refresh(true);
    refresh(true);
    mediaDevices.addEventListener?.('devicechange', handleDeviceChange);
    window.addEventListener('focus', handleFocus);
    return () => {
      active = false;
      mediaDevices.removeEventListener?.('devicechange', handleDeviceChange);
      window.removeEventListener('focus', handleFocus);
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
    setSaving(true);
    setStatus('Saving changes…');
    setToast(null);
    try {
      const desktop = getDesktopApi();
      const saved = await desktop.setSettings(settings);
      if (previewSkin && saved.skinId === previewSkin.id) {
        const committed = await desktop.getSkins().catch(() => null);
        if (committed) {
          setSkinCatalog(committed);
          setSkinDefinitions(committed.skins);
        }
      }
      setSettings(saved);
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
      setToast({ kind: 'success', title: 'Settings saved', message: 'Your preferences are active.' });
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

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && settingsLoaded) {
      applyVisualSettings(persistedSettings, themeCatalog);
      setCompactMode(resolveSkinAppearance(persistedSettings, skinCatalog.skins).compactMode);
      setCompactSessions(resolveSkinAppearance(persistedSettings, skinCatalog.skins).compactSessions);
    }
    setOpen(nextOpen);
  };

  const chooseSection = (section: SettingsSection) => {
    setActiveSection(section);
    if (settingsScroll.current) settingsScroll.current.scrollTop = 0;
  };

  const disabledModels = settings.disabledModels ?? [];
  const pickerGroups = groupModelsByProvider(visibleModels(models, disabledModels)).map((group) => {
    const managed = managedById.get(group.provider);
    return managed ? { ...group, title: managed.name } : group;
  });
  const selectedGroup = pickerGroups.find((group) => group.provider === selectedProvider);
  const selectedModel = visibleModels(models, disabledModels).find((model) => modelIdentity(model.provider, model.id) === settings.defaultModel);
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
      .then((result) => setToast({ kind: 'success', title: `${result.providerName} removed`, message: 'The provider and its models were removed from Fate UI provider storage.' }))
      .catch((error: unknown) => setToast({ kind: 'error', title: 'Provider not removed', message: ipcErrorMessage(error, 'The provider could not be removed. Try again.') }));
  };

  const imageSettings = settings.imageGeneration;
  const imagePreset = imageGenerationPreset(imageSettings.provider);
  const imageProviderId = imageSettings.provider === 'custom' ? imageSettings.customProvider : imagePreset?.providerId ?? null;
  const selectedCustomImageProvider = imageCompatibleProviderGroups.find((group) => group.provider === imageSettings.customProvider);
  const unavailableCustomImageProvider = imageSettings.provider === 'custom' && imageSettings.customProvider && !selectedCustomImageProvider
    ? { value: imageSettings.customProvider, label: formatProviderName(imageSettings.customProvider), detail: 'Unavailable or not OpenAI-compatible' }
    : null;
  const customImageModelReady = Boolean(imageSettings.model?.trim());
  const imageProviderReady = imageSettings.provider === 'auto'
    ? imageGenerationProviderPresets.some((preset) => models.some((model) => model.provider === preset.providerId))
    : imageSettings.provider === 'custom'
      ? Boolean(selectedCustomImageProvider && customImageModelReady)
      : Boolean(imageProviderId && models.some((model) => model.provider === imageProviderId));
  const chooseImageProvider = (provider: string) => {
    const nextProvider = provider as ImageGenerationProviderId;
    setSettings({
      ...settings,
      imageGeneration: {
        provider: nextProvider,
        model: defaultImageGenerationModel(nextProvider),
        customProvider: nextProvider === 'custom' ? imageSettings.customProvider : null,
      },
    });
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
    mini: 'Fastest — instant results',
    balanced: 'Balanced — speed and accuracy',
    max: 'Highest accuracy',
  };
  const speechBackendLabel = !speechStatus
    ? (speechStatusError ? 'Hardware status unavailable' : 'Checking local hardware…')
    : speechStatus.accelerated ? 'GPU acceleration available' : 'No hardware acceleration reported';
  const hotkeyIssue = hotkeyStatus?.reason ?? (hotkeyStatus && !hotkeyStatus.pushToTalkAvailable && settings.speech.voiceHotkeyMode === 'push-to-talk'
    ? 'Push-to-talk is unavailable on this platform.' : null);
  const selectedInputUnavailable = Boolean(
    settings.speech.inputDeviceId
    && !inputDevices.some((device) => device.deviceId === settings.speech.inputDeviceId),
  );
  const inputDeviceDetail = inputDevicesError
    ?? (inputDevicesLoading
      ? 'Requesting microphone permission…'
      : inputDevices.length > 0
        ? `${inputDevices.length} ${inputDevices.length === 1 ? 'microphone' : 'microphones'} available.`
        : 'No named microphone inputs were detected.');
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
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="settings-dialog" aria-describedby={undefined}
          onOpenAutoFocus={() => { returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
          onCloseAutoFocus={(event) => {
            // Settings can be opened outside a Radix Trigger (sidebar/hotkey).
            // Restore the actual opener without adding a global focus listener.
            event.preventDefault();
            const target = returnFocus.current;
            returnFocus.current = null;
            if (target?.isConnected) target.focus({ preventScroll: true });
          }}>
          <header className="settings-header">
            <Dialog.Title>Settings</Dialog.Title>
            <Dialog.Close className="settings-close" aria-label="Close settings"><ActionContent text="close"><X size={17} /></ActionContent></Dialog.Close>
          </header>

          {desktopSettingsAvailable ? <>
          <div className="settings-layout">
            <nav className="settings-nav" aria-label="Settings categories" role="tablist" aria-orientation="vertical">
              {sections.filter(({ id }) => id !== 'hosts' || executionHost !== null).map(({ id, label, icon: Icon }) => (
                <button key={id} type="button" role="tab" id={`settings-tab-${id}`} aria-selected={activeSection === id} aria-controls={`settings-panel-${id}`} onClick={() => chooseSection(id)}>
                  <Symbol text={activeSection === id ? '>' : ' '}><Icon size={14} aria-hidden="true" /></Symbol>
                  <span><strong>{label}</strong></span>
                </button>
              ))}
            </nav>

            <div ref={settingsScroll} className="settings-scroll">
              {activeSection === 'general' && (
                <div className="settings-panel" role="tabpanel" id="settings-panel-general" aria-labelledby="settings-tab-general">
                  <div className="settings-title"><div><h3>Performance</h3></div></div>
                  <div className="settings-group">
                    <label className="settings-toggle"><div><strong>Performance mode</strong><small>Turns off motion, gradients, blur, and deep shadows.</small></div><input type="checkbox" checked={appearance.performanceMode || appearance.reduceMotion} onChange={(event) => setSettings(overrideSkinAppearance(settings, { performanceMode: event.target.checked, reduceMotion: event.target.checked }))} /><span aria-hidden="true" /></label>
                    <label className="settings-toggle"><div><strong>Holy sh*t</strong><small>For very weak hardware: no gradients, shadows, blur, animation, or smooth scrolling.</small></div><input type="checkbox" checked={appearance.holyShitMode} onChange={(event) => setSettings(overrideSkinAppearance(settings, { holyShitMode: event.target.checked }))} /><span aria-hidden="true" /></label>
                  </div>
                  <div className="settings-title settings-title--spaced"><div><h3>Ambient audio</h3></div></div>
                  <div className="settings-group">
                    <label className="settings-toggle"><div><strong>Music player</strong><small>Lower-right dock. Plays HTTPS links and playlists through bundled yt-dlp.</small></div><input type="checkbox" checked={settings.musicPlayerEnabled} onChange={(event) => setSettings({ ...settings, musicPlayerEnabled: event.target.checked })} /><span aria-hidden="true" /></label>
                  </div>
                </div>
              )}

              {activeSection === 'skins' && (
                <div className="settings-panel" role="tabpanel" id="settings-panel-skins" aria-labelledby="settings-tab-skins">
                  <div className="settings-title"><div><h3>Interface skin</h3></div></div>
                  <div className="settings-group">
                    <div className="settings-theme-row"><div><strong>Skin</strong></div><SelectControl compact={appearance.compactMode} label="Interface skin" value={settings.skinId} className="settings-theme-select" options={skinChoices.map((skin) => ({ value: skin.id, label: skin.name, detail: skin.origin === 'pack' ? `Installed pack · ${builtInSkinName(skin.base)} · ${skin.version}` : skin.origin === 'official' ? `Official preset · ${skin.description}` : skin.description }))} onValueChange={(skinId) => setSettings({ ...settings, skinId: skinId as SkinId })} /></div>
                  </div>
                  <SkinPackSettings catalog={skinCatalog} selectedId={settings.skinId} disabled={!settingsLoaded || saving} onSelect={(skinId) => setSettings((current) => ({ ...current, skinId }))} onCatalog={updateSkinCatalog} />
                  <div className="settings-title settings-title--spaced"><div><h3>Color theme</h3></div></div>
                  <div className="settings-group">
                    <div className="settings-theme-row"><div><strong>Palette</strong><small>Project Pi themes load after you trust the project.</small></div><SelectControl compact={appearance.compactMode} label="Interface theme" value={settings.themeId} className="settings-theme-select" options={themeCatalog.map((theme) => ({ value: theme.id, label: theme.name, detail: theme.tone === 'light' ? 'Light' : 'Dark' }))} onValueChange={(themeId) => setSettings({ ...settings, themeId })} /></div>
                  </div>
                  <BackgroundSettings compact={appearance.compactMode} />
                  <div className="settings-title settings-title--spaced"><div><h3>Typography</h3></div></div>
                  <button type="button" className="settings-inline-action" onClick={() => setSettings(resetSkinAppearance(settings))}>Use skin defaults</button>
                  <p className="skin-pack-help">The selected skin supplies appearance defaults. Font and density changes override them for this skin only.</p>
                  {fontStatus.pending.length > 0 && <p className="skin-pack-help">Loading bundled skin font...</p>}
                  {Object.values(fontStatus.errors).map((error) => <p className="settings-error" role="alert" key={error}>{error}</p>)}
                  <div className="settings-group settings-font-group">
                    <div className="settings-theme-row"><div><strong>Interface font</strong><small>Applies across navigation, settings, and conversation text.</small></div><SelectControl compact={appearance.compactMode} label="Interface font" value={fontStatus.fallback.interface ?? appearance.interfaceFont} className="settings-font-select" options={interfaceFontOptions} onValueChange={(interfaceFont) => setSettings(overrideSkinAppearance(settings, { interfaceFont }))} /></div>
                    <div className="settings-theme-row"><div><strong>Code & terminal</strong><small>Used for code, tool output, diffs, and the integrated terminal.</small></div><SelectControl compact={appearance.compactMode} label="Code and terminal font" value={fontStatus.fallback.code ?? appearance.codeFont} className="settings-font-select" options={codeFontOptions} onValueChange={(codeFont) => setSettings(overrideSkinAppearance(settings, { codeFont }))} /></div>
                    <div className="settings-font-preview" aria-label="Extended Unicode font preview"><span lang="hr">Čć Đđ Šš Žž</span><span lang="ru">Привет</span><span lang="hi">नमस्ते</span><span lang="he" dir="rtl">שלום</span><span lang="zh-Hans">中文</span></div>
                  </div>
                </div>
              )}

              {activeSection === 'compaction' && (
                <div className="settings-panel" role="tabpanel" id="settings-panel-compaction" aria-labelledby="settings-tab-compaction">
                  <div className="settings-title"><div><h3>Compaction</h3></div></div>
                  <div className="settings-group">
                    <label className="settings-toggle"><div><strong>Compact mode</strong><small>Denser layout everywhere. Also sets every option below.</small></div><input type="checkbox" checked={appearance.compactMode} onChange={(event) => setSettings(overrideSkinAppearance(settings, { compactMode: event.target.checked, compactSessions: event.target.checked }))} /><span aria-hidden="true" /></label>
                    <label className="settings-toggle"><div><strong>Compact sessions</strong><small>One-line rows grouped by folder, actions in a ⋯ menu. Works without Compact mode.</small></div><input type="checkbox" checked={appearance.compactSessions} onChange={(event) => setSettings(overrideSkinAppearance(settings, { compactSessions: event.target.checked }))} /><span aria-hidden="true" /></label>
                  </div>
                </div>
              )}

              {activeSection === 'saved-agents' && (
                <div className="settings-panel" role="tabpanel" id="settings-panel-saved-agents" aria-labelledby="settings-tab-saved-agents">
                  <SavedAgentsSettings compact={appearance.compactMode} />
                  <GoogleSettings />
                </div>
              )}

              {activeSection === 'ai' && (
                <div className="settings-panel" role="tabpanel" id="settings-panel-ai" aria-labelledby="settings-tab-ai">
                  <div className="settings-title"><div><h3>Session defaults</h3><p>Fallbacks for the first Pi session opened in a project. Later sessions inherit the active composer settings.</p></div></div>
                  <div className="settings-model-picker">
                    <div className="settings-model-heading"><div><strong>Default model</strong></div>{selectedProvider && <span>{formatProviderName(selectedProvider)}</span>}</div>
                    <div className="settings-model-controls">
                      <div className="settings-select-field"><span>Provider</span><SelectControl compact={appearance.compactMode} label="Default provider" value={selectedProvider} options={[{ value: '', label: 'Automatic · Pi default' }, ...pickerGroups.map((group) => ({ value: group.provider, label: group.title, detail: `${group.models.length} ${group.models.length === 1 ? 'model' : 'models'}` }))]} onValueChange={chooseProvider} /></div>
                      <div className="settings-select-field"><span>Model</span><SelectControl compact={appearance.compactMode} label="Default model" value={settings.defaultModel ?? ''} disabled={!selectedGroup} options={[{ value: '', label: 'Select a model' }, ...(selectedGroup?.models.map((model) => ({ value: modelIdentity(model.provider, model.id), label: model.name, ...(model.name === model.id ? {} : { detail: model.id }) })) ?? [])]} onValueChange={(value) => setSettings({ ...settings, defaultModel: value || null })} /></div>
                    </div>
                    <div className="settings-model-meta">{selectedModel ? <><span>{selectedModel.reasoning ? 'Reasoning' : 'Standard'}</span><span>{Math.round(selectedModel.contextWindow / 1000)}k context</span>{selectedModel.supportsImages && <span>Images</span>}</> : <span>Pi chooses the active provider and model.</span>}</div>
                  </div>
                  <div className="settings-providers">
                    <div className="settings-providers-head">
                      <div><strong>Providers</strong><small>Click a row to show or hide models. Set the default above. Rows with a key badge are managed by models.dev.</small></div>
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
                      {providerGroups.length === 0 && managedProviders.length === 0 && <div className="settings-provider-empty">No providers yet. Sign in with /login or add one from models.dev.</div>}
                    </div>
                  </div>
                  <div className="settings-group">
                    <div className="settings-select-row"><div><strong>Thinking level</strong><small>Initial reasoning effort when a project starts without an active session.</small></div><SelectControl compact={appearance.compactMode} label="Default thinking level" value={settings.thinkingLevel} className="settings-thinking-select" options={['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((level) => ({ value: level, label: level === 'xhigh' ? 'Extra high' : `${level[0]?.toUpperCase() ?? ''}${level.slice(1)}` }))} onValueChange={(value) => setSettings({ ...settings, thinkingLevel: value as AppSettings['thinkingLevel'] })} /></div>
                  </div>

                  <div className="settings-title settings-title--spaced"><div><h3>Tools and budget</h3></div></div>
                  <label className="settings-toggle">
                    <div><strong>Codemode</strong><small>Lets the model script several tools in one call. Applies to new sessions.</small></div>
                    <input type="checkbox" aria-label="Enable Pi codemode" checked={settings.piCodemode} onChange={(event) => setSettings({ ...settings, piCodemode: event.target.checked })} />
                    <span aria-hidden="true" />
                  </label>
                  <label className="settings-toggle">
                    <div><strong>Web search</strong><small>Sends search queries to Parallel (search.parallel.ai). Turning it on applies to new sessions.</small></div>
                    <input type="checkbox" aria-label="Enable web search" checked={settings.webSearchEnabled} onChange={(event) => setSettings({ ...settings, webSearchEnabled: event.target.checked })} />
                    <span aria-hidden="true" />
                  </label>
                  <label className="settings-toggle">
                    <div><strong>Autonomous GitHub watches</strong><small>On by default. Eligible Full-access agents in trusted local projects can register bounded, read-only watches on their own, set the expiry, and are woken in the owning chat when CI finishes. Turn off to only allow watches started from your own prompt. This does not authorize actions on CI.</small></div>
                    <input type="checkbox" aria-label="Allow autonomous GitHub watches" checked={settings.autonomousGitHubWatches === true} onChange={(event) => setSettings({ ...settings, autonomousGitHubWatches: event.target.checked })} />
                    <span aria-hidden="true" />
                  </label>
                  <label className="settings-input-row"><span>Daily budget (USD)</span><input aria-label="Daily budget in USD" inputMode="decimal" value={settings.dailyBudgetUsd ?? ''} placeholder="No limit" onChange={(event) => { const value = Number(event.target.value); setSettings({ ...settings, dailyBudgetUsd: event.target.value.trim() === '' || !Number.isFinite(value) || value < 0 ? null : value }); }} /></label>
                  <label className="settings-toggle">
                    <div><strong>No time limit for project Agent runs</strong><small>After saving, removes the default 30-minute cutoff for new local project Agent runs only. Other limits still apply.</small></div>
                    <input type="checkbox" checked={settings.unlimitedProjectAgentRuns === true} onChange={(event) => setSettings({ ...settings, unlimitedProjectAgentRuns: event.target.checked })} />
                    <span aria-hidden="true" />
                  </label>
                  <section className="workspace-preference" aria-label="Agent workspace policy">
                    <div className="settings-title settings-title--spaced"><div><h3>Agent workspaces</h3><p>Workspace preference for newly created agents.</p></div><span className="workspace-preference-scope">Global</span></div>
                    <div className="workspace-preference-options" role="radiogroup" aria-label="Preferred workspace">
                      {([
                        { mode: 'shared', title: 'Shared checkout', description: 'Work directly in the parent’s files.', Icon: Folder },
                        { mode: 'worktree', title: 'Isolated worktree', description: 'A separate branch for each agent.', Icon: GitBranch },
                      ] as const).map(({ mode, title, description, Icon }) => (
                        <label className="workspace-preference-option" key={mode} data-selected={workspacePolicy.preferredMode === mode}>
                          <input type="radio" name="agent-workspace-preference" aria-label={title} checked={workspacePolicy.preferredMode === mode} onChange={() => setSettings({ ...settings, agentWorkspace: { ...workspacePolicy, preferredMode: mode } })} />
                          <span className="workspace-preference-option-heading"><Icon size={18} aria-hidden="true" /><span className="workspace-preference-radio" aria-hidden="true" /></span>
                          <strong>{title}</strong><small>{description}</small>
                        </label>
                      ))}
                    </div>
                    <label className="settings-toggle workspace-preference-strict">
                      <div><strong><ShieldCheck size={14} aria-hidden="true" />Strict mode</strong><small>{workspacePolicy.strict ? 'The agent must use your preferred mode.' : 'The agent can choose the other mode when needed.'}</small></div>
                      <input type="checkbox" aria-label="Strict workspace mode" checked={workspacePolicy.strict} onChange={(event) => setSettings({ ...settings, agentWorkspace: { ...workspacePolicy, strict: event.target.checked } })} />
                      <span aria-hidden="true" />
                    </label>
                    <div className="workspace-preference-footer">
                      <span>{workspacePolicy.strict ? 'Required' : 'Preferred'}: {workspacePolicy.preferredMode === 'worktree' ? 'isolated worktree' : 'shared checkout'}</span>
                      <details className="workspace-preference-details"><summary>How it works</summary><p>Applies after saving to all newly created agents. Strict mode also applies to resumed work; running work stays in place.</p><p>No project restart is needed for workspace policy changes. Worktrees start from committed files, not uncommitted changes, and are not security sandboxes.</p></details>
                    </div>
                  </section>

                  <div className="settings-title settings-title--spaced"><div><h3>Image generation</h3><p>Independent from the chat model.</p></div></div>
                  <div className="image-provider-config">
                    <div className="settings-model-controls">
                      <div className="settings-select-field"><span>Provider route</span><SelectControl compact={appearance.compactMode} label="Image generation provider" value={imageSettings.provider} options={[{ value: 'auto', label: 'Automatic', detail: 'Best authenticated Pi provider' }, ...imageGenerationProviderPresets.map((preset) => ({ value: preset.id, label: preset.name, detail: preset.auth })), { value: 'custom', label: 'Custom Pi provider', detail: 'OpenAI-compatible Images API' }]} onValueChange={chooseImageProvider} /></div>
                      {imageSettings.provider === 'custom' ? (
                        <div className="settings-select-field"><span>Pi provider</span><SelectControl compact={appearance.compactMode} label="Custom image provider" value={imageSettings.customProvider ?? ''} options={[{ value: '', label: 'Select an OpenAI-compatible provider' }, ...(unavailableCustomImageProvider ? [unavailableCustomImageProvider] : []), ...imageCompatibleProviderGroups.map((group) => ({ value: group.provider, label: group.title, detail: 'Base URL and auth from Fate UI provider storage' }))]} onValueChange={(customProvider) => setSettings({ ...settings, imageGeneration: { ...imageSettings, customProvider: customProvider || null } })} /></div>
                      ) : (
                        <div className="settings-select-field"><span>Image model</span><SelectControl compact={appearance.compactMode} label="Image generation model" value={imageSettings.model ?? ''} disabled={imageSettings.provider === 'auto'} options={imageSettings.provider === 'auto' ? [{ value: '', label: 'Chosen automatically' }] : (imagePreset?.models.map((model) => ({ value: model.id, label: model.name, detail: model.detail })) ?? [])} onValueChange={(model) => setSettings({ ...settings, imageGeneration: { ...imageSettings, model: model || null } })} /></div>
                      )}
                    </div>
                    {imageSettings.provider === 'custom' && (
                      <label className="image-model-input"><span>Image model ID</span><input value={imageSettings.model ?? ''} placeholder="Your deployed image model" onChange={(event) => setSettings({ ...settings, imageGeneration: { ...imageSettings, model: event.target.value || null } })} /></label>
                    )}
                    <div className="image-provider-status" data-ready={imageProviderReady}>
                      <LockKeyhole size={13} aria-hidden="true" />
                      <div><strong>{imageSettings.provider === 'auto' ? imageProviderReady ? 'Fate UI chooses at generation time' : 'No image provider connected' : imageProviderReady ? 'Ready through Fate UI' : imageSettings.provider === 'custom' && selectedCustomImageProvider && !customImageModelReady ? 'Choose an image model ID' : 'Provider not connected'}</strong><span>{imagePreset?.description ?? (imageSettings.provider === 'custom' ? 'The base URL and credential come from ~/.pi/fateGUI/models.json; only /images/generations is appended.' : 'Priority: ChatGPT OAuth, OpenAI, Gemini, then OpenRouter.')}</span></div>
                    </div>
                    <dl className="image-provider-route">
                      <div><dt>Authentication</dt><dd>{imagePreset?.auth ?? (imageSettings.provider === 'custom' ? 'Fate UI-managed provider credential' : 'Automatic · no credentials exposed')}</dd></div>
                      <div><dt>Endpoint</dt><dd><code>{imagePreset?.endpoint ?? (imageSettings.provider === 'custom' ? 'Fate UI provider base URL + /images/generations' : 'Selected Pi provider endpoint')}</code></dd></div>
                    </dl>
                    {!imageProviderReady && <p className="image-provider-help">{imageSettings.provider === 'custom' && selectedCustomImageProvider && !customImageModelReady ? 'Enter the exact image model ID deployed by this provider.' : <>Connect a supported provider with Fate UI <code>/login</code>, or configure it in <code>~/.pi/fateGUI/models.json</code>. Fate UI never displays the credential.</>}</p>}
                  </div>
                </div>
              )}

              {activeSection === 'learning' && (
                <div className="settings-panel" role="tabpanel" id="settings-panel-learning" aria-labelledby="settings-tab-learning">
                  <div className="settings-title"><div><h3>Memory Learning</h3><p>Local reviewed memory. Off by default.</p></div></div>
                  <div className="settings-group">
                    <label className="settings-toggle"><div><strong>Enable</strong><small>Master switch. Stored data stays.</small></div><input type="checkbox" aria-label="Enable Memory Learning" checked={memoryLearning.enabled} onChange={(event) => setSettings({ ...settings, memoryLearning: { ...memoryLearning, enabled: event.target.checked } })} /><span aria-hidden="true" /></label>
                    <label className="settings-toggle"><div><strong>Profile</strong><small>Your coding profile, all projects.</small></div><input type="checkbox" aria-label="Enable Profile memory" checked={memoryLearning.global} disabled={!memoryLearning.enabled} onChange={(event) => setSettings({ ...settings, memoryLearning: { ...memoryLearning, global: event.target.checked } })} /><span aria-hidden="true" /></label>
                    <label className="settings-toggle"><div><strong>Project</strong><small>This repository’s briefing and notes.</small></div><input type="checkbox" aria-label="Enable Project memory" checked={memoryLearning.project} disabled={!memoryLearning.enabled} onChange={(event) => setSettings({ ...settings, memoryLearning: { ...memoryLearning, project: event.target.checked } })} /><span aria-hidden="true" /></label>
                    <div className="settings-select-row"><div><strong>Review</strong><small>Edit approved memories.</small></div><button type="button" className="settings-inline-action" aria-label="Manage lessons, drafts & recent use" onClick={() => { setOpen(false); useLearningStore.getState().show(); }}>Open</button></div>
                  </div>
                  <section className="learning-storage-settings" aria-label="Memory storage locations">{learningStorage ? <dl><div><dt>Settings</dt><dd><code>{learningStorage.settingsFile}</code></dd></div><div><dt>Profile</dt><dd><code>{learningStorage.globalFile}</code></dd></div><div><dt>Project</dt><dd><code>{learningStorage.projectFile ?? 'Open a project'}</code></dd></div></dl> : <p className="settings-empty">Paths unavailable.</p>}</section>
                </div>
              )}

              {activeSection === 'voice' && (voiceSupported ? (
                <div className="settings-panel" role="tabpanel" id="settings-panel-voice" aria-labelledby="settings-tab-voice">
                  <div className="settings-title"><div><h3>Voice input</h3><p>Private, on-device speech-to-text for the message composer.</p></div></div>
                  <div className="settings-group">
                    <label className="settings-toggle"><div><strong>Microphone button</strong><small>Show voice input beside Send. Audio stays on this device.</small></div><input type="checkbox" checked={settings.speech.enabled} onChange={(event) => setSettings({ ...settings, speech: { ...settings.speech, enabled: event.target.checked } })} /><span aria-hidden="true" /></label>
                  </div>
                  <div className="settings-title settings-title--spaced"><div><h3>Input device</h3></div></div>
                  <div className="settings-group voice-device-group">
                    <div className="settings-theme-row">
                      <div><strong>Microphone</strong><small>{inputDeviceDetail}</small></div>
                      <SelectControl compact={appearance.compactMode} label="Voice input device" value={settings.speech.inputDeviceId ?? ''} className="voice-device-select" disabled={inputDevicesLoading} options={inputDeviceOptions} onValueChange={(inputDeviceId) => setSettings({ ...settings, speech: { ...settings.speech, inputDeviceId: inputDeviceId || null } })} />
                    </div>
                  </div>
                  <div className="voice-backend-status" data-accelerated={speechStatus?.accelerated ?? false}>
                    <Gauge size={13} aria-hidden="true" />
                    <div><strong>{speechBackendLabel}</strong>{speechStatus && <span>Hardware backend: {speechStatus.backend}</span>}</div>
                  </div>
                  <div className="settings-title settings-title--spaced"><div><h3>Model power</h3><p>Pick a model per accuracy tier. Mini downloads automatically on first use. “Live” models show words while you speak.</p></div></div>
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
                          <button className="voice-model-choice" type="button" aria-pressed={selected} onClick={() => setSettings({ ...settings, speech: { ...settings.speech, modelId: model.id } })}>
                            <span className="voice-model-copy"><strong>{model.model}</strong><AppTooltip content={model.detail}><small>{model.description} · {model.detail}</small></AppTooltip></span>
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
                  <p className="voice-license-note">Models download from pinned Hugging Face releases, are SHA-256 verified before installation, and retain their upstream licenses. Supported hardware acceleration is used when stable; otherwise transcription uses CPU safety mode.</p>
                  <div className="settings-title settings-title--spaced"><div><h3>Live transcription &amp; hotkey</h3><p>See voice input as you speak. Trigger it from any application with a global hotkey.</p></div></div>
                  <div className="settings-group">
                    <label className="settings-toggle"><div><strong>Live transcription</strong><small>Shows words while you speak, when the model supports it. Pauses are not sent.</small></div><input type="checkbox" checked={settings.speech.liveTranscription} onChange={(event) => setSettings({ ...settings, speech: { ...settings.speech, liveTranscription: event.target.checked } })} /><span aria-hidden="true" /></label>
                    <label className="settings-toggle"><div><strong>Final accuracy pass</strong><small>Re-runs the full recording once after you stop, for a cleaner transcript. Costs time and CPU.</small></div><input type="checkbox" checked={settings.speech.finalAccuracyPass} onChange={(event) => setSettings({ ...settings, speech: { ...settings.speech, finalAccuracyPass: event.target.checked } })} /><span aria-hidden="true" /></label>
                  </div>
                  <div className="settings-group">
                    <div className="settings-theme-row voice-hotkey-row">
                      <div><strong>Voice hotkey</strong><small>{settings.speech.voiceHotkey ? `Configured to ${settings.speech.voiceHotkeyMode === 'push-to-talk' ? 'hold for recording' : 'toggle recording'} with ${settings.speech.voiceHotkey}.` : 'Off — use the microphone button in the composer instead.'}</small></div>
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
                    <div className="settings-select-row"><div><strong>Default for future sessions</strong><small>New ordinary trusted local sessions only. Host limits and other policies still apply.</small></div><SelectControl compact={appearance.compactMode} label="Default permission for future sessions" value={settings.defaultSessionPermission} options={permissionOptions} onValueChange={(value) => setSettings({ ...settings, defaultSessionPermission: value as AppSettings['defaultSessionPermission'] })} /></div>
                  </div>
                  <div className="settings-notice"><ShieldCheck size={14} /><div><strong>Full access is not sandboxed</strong><p>It can run shell commands and access host files. Change an individual session in the composer; existing sessions are not changed.</p></div></div>
                  {computerUse.supported && <div className="settings-group">
                    <label className="settings-toggle"><div><strong>Computer use</strong><small>{computerUse.issue ?? (sessionRunning ? 'Stop Pi to change this.' : 'Pi sees your screen and controls the mouse and keyboard. Launches elevated for full OS control.')}</small></div><input type="checkbox" checked={computerUse.on} disabled={computerUse.busy || sessionRunning} onChange={(event) => { void computerUse.toggle(event.target.checked); }} /><span aria-hidden="true" /></label>
                  </div>}
                  <div className="settings-title settings-title--spaced"><div><h3>Terminal</h3></div></div>
                  <label className="settings-input-row"><span>Shell executable</span><input value={settings.terminalShell ?? ''} onChange={(event) => setSettings({ ...settings, terminalShell: event.target.value || null })} placeholder="System default" /></label>
                  <div className="settings-title settings-title--spaced"><div><h3>Message composer</h3></div></div>
                  <div className="settings-group">
                    <label className="settings-toggle"><div><strong>Ctrl/⌘ Enter to send</strong><small>When enabled, Enter inserts a new line. When off, Enter sends and Shift+Enter inserts a new line.</small></div><input type="checkbox" checked={settings.sendMessageWithModifier} onChange={(event) => setSettings({ ...settings, sendMessageWithModifier: event.target.checked })} /><span aria-hidden="true" /></label>
                    <label className="settings-toggle"><div><strong>Advanced improve prompt</strong><small>Reads the project before rewriting the prompt. Slower and uses more tokens.</small></div><input type="checkbox" checked={settings.advancedPromptImprovement} onChange={(event) => setSettings({ ...settings, advancedPromptImprovement: event.target.checked })} /><span aria-hidden="true" /></label>
                    <label className="settings-toggle"><div><strong>Opt-in crash reports</strong><small>Writes a local file with stack, app version, and OS. No prompts or code.</small></div><input type="checkbox" checked={settings.crashTelemetryEnabled} onChange={(event) => setSettings({ ...settings, crashTelemetryEnabled: event.target.checked })} /><span aria-hidden="true" /></label>
                  </div>
                  <div className="settings-title settings-title--spaced"><div><h3>Keyboard shortcuts</h3></div></div>
                  <dl className="settings-shortcuts"><div><dt>Command palette</dt><dd>Ctrl/⌘ K</dd></div><div><dt>Terminal</dt><dd>Ctrl/⌘ `</dd></div><div><dt>New session</dt><dd>Ctrl/⌘ N</dd></div><div><dt>Settings</dt><dd>Ctrl/⌘ ,</dd></div><div><dt>Stop generation</dt><dd>Esc</dd></div></dl>
                </div>
              )}

              {activeSection === 'mcp' && <McpSettings />}
              {activeSection === 'hooks' && <HookSettings />}
              {activeSection === 'code' && <LspSettings />}
              {activeSection === 'usage' && <UsageSettings />}
              {activeSection === 'hosts' && <HostSettings />}
              {activeSection === 'system' && (
                <div className="settings-panel" role="tabpanel" id="settings-panel-system" aria-labelledby="settings-tab-system">
                  <div className="settings-title"><div><h3>Updates</h3></div></div>
                  <div className="settings-group">
                    <label className="settings-toggle"><div><strong>Beta branch</strong><small>Check for updates also offers pre-releases.</small></div><input type="checkbox" checked={settings.betaUpdates} onChange={(event) => setSettings({ ...settings, betaUpdates: event.target.checked })} /><span aria-hidden="true" /></label>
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
              <div><strong>{toast.title}</strong><span>{toast.message}</span></div>
              <button type="button" aria-label="Dismiss settings notification" onClick={() => setToast(null)}><X size={13} /></button>
            </div>
          )}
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
              {releaseLabel ? <span className="settings-release-version" aria-label="Application version" title={releaseLabel}>{releaseLabel}</span> : null}
              {status || !settingsLoaded ? <span>{status ?? 'Loading settings…'}</span> : null}
              {(updatePresentation?.title || (updateResult && updateResult.status !== 'available')) && (
                <div className="update-check-result" role="status">
                  <span>{updatePresentation?.title ?? updateResult?.message}</span>
                  {updatePresentation?.detail && <span className="update-check-detail">{updatePresentation.detail}</span>}
                </div>
              )}
              {downloadingUpdate && <div className="update-download-progress">
                <progress aria-label="Update download progress" max={100} value={updateProgress ?? undefined} />
                {updateProgress !== null && <span aria-hidden="true">{updateProgress}%</span>}
              </div>}
              {showManualRelease && <button type="button" className="update-download-link" onClick={() => void openUpdateDownload()}>
                {updateResult?.status === 'available' && updateResult.productionVersion ? `View ${updateResult.productionVersion} release` : 'View GitHub Releases'}
              </button>}
              {(canInstallUpdate || canCancelUpdate) && <div className="update-download-actions">
                {canInstallUpdate && <button type="button" className="update-download-link" disabled={Boolean(updateCommand)} onClick={() => void runUpdateCommand('installUpdate')}>{installLabel}</button>}
                {canCancelUpdate && <button type="button" className="update-check-link" disabled={Boolean(updateCommand)} onClick={() => void runUpdateCommand('cancelUpdate')}>{updateStatus === 'ready' ? 'Discard download' : 'Cancel update'}</button>}
              </div>}
            </div>
            <div className="settings-footer-actions">
              {showCheckButton && <button type="button" className="update-check-link" aria-busy={checkingForUpdates || backgroundChecking} disabled={checkingForUpdates || backgroundChecking || Boolean(updateCommand) || !canCheckForUpdates} title={!updaterAvailable ? unavailableExplanation.updater : undefined} onClick={() => void checkForUpdates()}>{checkingForUpdates || backgroundChecking ? 'Checking for updates…' : 'Check for updates'}</button>}
              <button type="button" className="primary-button" aria-busy={saving} disabled={!settingsLoaded || saving} onClick={() => void save()}><Save size={14} /><span className="icon-label">Save changes</span></button>
            </div>
          </footer>
          </> : <div className="settings-empty" role="status">Settings are unavailable on this client. Use the local desktop for host settings.</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
