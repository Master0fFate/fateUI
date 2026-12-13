import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings, PiDesktopApi, SpeechDownloadProgress, SpeechStatus, UpdateCheckResult, UpdateState } from '../../../shared/contracts/ipc';
import { builtInThemes, type ThemeDefinition } from '../../../shared/themes';
import { builtInSkins, skinBaseDefaults } from '../../../shared/skins';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';
import { SettingsDialog } from './SettingsDialog';
import { useAppUpdate } from './useAppUpdate';
import { installFateApi, resetFateApi, type RendererFateApi } from '../../platform/api';
import { desktopHostCapabilities } from '../../../shared/protocol/capabilities';

const settings: AppSettings = {
  appearance: 'dark',
  defaultModel: null,
  disabledModels: [],
  thinkingLevel: 'medium',
  defaultSessionPermission: 'full-access',
  agentTeamMode: 'legacy',
  agentWorkspace: { preferredMode: 'worktree', strict: false },
  memoryLearning: { enabled: false, global: true, project: true },
  confirmRiskyCommands: true, piCodemode: false, dailyBudgetUsd: null,
  terminalShell: null,
  reduceMotion: false,
  performanceMode: false,
  holyShitMode: false,
  musicPlayerEnabled: false,
  sendMessageWithModifier: false,
  compactMode: false,
  compactSessions: false,
  advancedPromptImprovement: false,
  crashTelemetryEnabled: false, betaUpdates: false,
  webSearchEnabled: true,
  skinId: 'default',
  themeId: 'catppuccin-mocha',
  interfaceFont: 'noto-sans',
  codeFont: 'jetbrains-mono',
  speech: { enabled: true, modelId: 'canary-flash', language: 'auto', inputDeviceId: null, liveTranscription: true, finalAccuracyPass: false, voiceHotkey: null, voiceHotkeyMode: 'toggle' },
  computerUseElevated: false,
  autonomousGitHubWatches: true,
};

let speechListener: ((progress: SpeechDownloadProgress) => void) | null = null;

const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

const speechStatus: SpeechStatus = {
  backend: 'Test Vulkan GPU', accelerated: true,
  models: [
    { id: 'canary-flash', tier: 'mini', name: 'Mini', model: 'Canary 180M', description: 'Light', detail: '101 MB', bytes: 101, installed: true, downloadedBytes: 101, streaming: false },
    { id: 'parakeet-unified', tier: 'balanced', name: 'English Live', model: 'Parakeet Unified', description: 'Balanced', detail: '475 MB', bytes: 475, installed: false, downloadedBytes: 0, streaming: true },
    { id: 'cohere-transcribe-2', tier: 'max', name: 'Max Accuracy', model: 'Cohere Transcribe 2', description: 'Maximum', detail: '1.40 GB', bytes: 1_404_711_296, installed: false, downloadedBytes: 0, streaming: false },
  ],
};

function installBridge(
  setSettings: (value: AppSettings) => Promise<AppSettings>,
  loadedSettings: AppSettings = settings,
  loadedThemes: ThemeDefinition[] = [...builtInThemes],
) {
  const bridge = {
    getSettings: vi.fn(async () => loadedSettings),
    getLearningStorage: vi.fn(async () => ({ settingsFile: '/user-data/settings.json', globalFile: '/user-data/learning/v1/global/current.json', projectFile: '/user-data/learning/v1/projects/root-key/current.json' })),
    getThemes: vi.fn(async () => loadedThemes),
    setSettings,
    getDiagnostics: vi.fn(async () => null),
    getLogs: vi.fn(async () => []),
    getSpeechStatus: vi.fn(async () => speechStatus),
    downloadSpeechModel: vi.fn(async () => speechStatus),
    cancelSpeechModelDownload: vi.fn(async () => true),
    removeSpeechModel: vi.fn(async () => speechStatus),
    onSpeechDownload: vi.fn((listener: (progress: SpeechDownloadProgress) => void) => { speechListener = listener; return () => { speechListener = null; }; }),
    checkForUpdates: vi.fn<() => Promise<UpdateCheckResult>>(async () => ({
      status: 'current',
      message: 'FateGUI is up to date. Installed version: 1.4.0',
      installedVersion: '1.4.0',
      productionVersion: '1.4.0',
    })),
    openUpdateDownload: vi.fn(async () => undefined),
    installUpdate: vi.fn(async (): Promise<UpdateState> => ({ revision: 1, status: 'idle' })),
    cancelUpdate: vi.fn(async (): Promise<UpdateState> => ({ revision: 1, status: 'cancelled' })),
    onUpdateState: vi.fn(() => () => {}),
  };
  Object.defineProperty(window, 'piDesktop', {
    configurable: true,
    value: bridge as unknown as PiDesktopApi,
  });
  return bridge;
}

beforeEach(() => {
  speechListener = null;
  useRuntimeStore.getState().setRuntime({
    status: 'disconnected', project: null, sessionId: null, sessionFile: null, streaming: false,
    model: null, models: [], thinkingLevel: 'medium', messages: [], commands: [], error: null,
  });
  useUiStore.setState({ settingsOpen: true, sendMessageWithModifier: false, speechDownload: null });
  document.documentElement.dataset.performanceMode = 'false';
  document.documentElement.dataset.reduceMotion = 'false';
  document.documentElement.dataset.holyShitMode = 'false';
  document.documentElement.dataset.skin = 'default';
  localStorage.clear();
});

afterEach(() => {
  resetFateApi();
  if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
  else Reflect.deleteProperty(navigator, 'mediaDevices');
  Reflect.deleteProperty(window, 'piDesktop');
  useUiStore.setState({ settingsOpen: false, toast: null });
  document.documentElement.dataset.performanceMode = 'false';
  document.documentElement.dataset.reduceMotion = 'false';
  document.documentElement.dataset.holyShitMode = 'false';
  document.documentElement.dataset.compactMode = 'false';
  document.documentElement.dataset.skin = 'default';
  useUiStore.setState({ compactMode: false, compactSessions: false });
  delete document.documentElement.dataset.interfaceFont;
  delete document.documentElement.dataset.codeFont;
  document.documentElement.style.removeProperty('--font-interface');
  document.documentElement.style.removeProperty('--font-code');
});

describe('SettingsDialog feedback', () => {
  it.each([true, false])('honors Escape during server save only after a successful write (%s)', async (success) => {
    const bridge = installBridge(async (value) => value);
    const server = { name: 'outline', enabled: false, extensions: ['.out'], command: 'outline', args: [] };
    let finish!: () => void;
    const setLspServers = vi.fn(() => new Promise<typeof server[]>((resolve, reject) => {
      finish = () => success ? resolve([{ ...server, enabled: true }]) : reject(new Error('Could not write servers.'));
    }));
    Object.assign(bridge, { getLspServers: async () => [server], setLspServers });
    const user = userEvent.setup();
    render(<SettingsDialog />);
    await user.click(await screen.findByRole('tab', { name: 'Code Intelligence' }));
    await user.click(await screen.findByRole('checkbox', { name: 'Enable language server 1' }));
    await user.click(screen.getByRole('button', { name: 'Save servers' }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await act(async () => finish());
    if (success) {
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull());
    } else {
      expect(screen.getByText('Could not write servers.')).toBeVisible();
      expect(screen.getByRole('checkbox', { name: 'Enable language server 1' })).toBeChecked();
      expect(screen.getByRole('button', { name: 'Save servers' })).toBeEnabled();
    }
    expect(setLspServers).toHaveBeenCalledOnce();
  });

  it('opens without a desktop adapter and explains that native settings are unavailable', async () => {
    const dispose = installFateApi({} as RendererFateApi);
    render(<SettingsDialog />);
    expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByText('Settings are unavailable on this client. Use the local desktop for host settings.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
    dispose();
  });
  it('still loads native desktop settings', async () => {
    const bridge = installBridge(vi.fn(async (value) => value));
    render(<SettingsDialog />);
    await waitFor(() => expect(bridge.getSettings).toHaveBeenCalledOnce());
    expect(await screen.findByRole('button', { name: 'Save changes' })).toBeEnabled();
  });
  it('does not enumerate, capture, or call native speech on a false microphone Voice tab', async () => {
    const bridge = installBridge(vi.fn(async (value) => value));
    const enumerateDevices = vi.fn(async () => []);
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [] }));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices, getUserMedia, addEventListener: vi.fn(), removeEventListener: vi.fn() } });
    const dispose = installFateApi({ desktop: bridge } as unknown as RendererFateApi, {
      ...desktopHostCapabilities, supported: { ...desktopHostCapabilities.supported, microphone: false, hotkeys: false },
    });
    render(<SettingsDialog />);
    await userEvent.click(screen.getByRole('tab', { name: /Voice/ }));
    expect(screen.getByText('Voice capture is unavailable on this client or host.')).toBeInTheDocument();
    expect(enumerateDevices).not.toHaveBeenCalled();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(bridge.getSpeechStatus).not.toHaveBeenCalled();
    expect(bridge.onSpeechDownload).not.toHaveBeenCalled();
    dispose();
  });
  it('checks for microphones on focus but only requests access after an explicit click', async () => {
    installBridge(vi.fn(async (value) => value));
    const enumerateDevices = vi.fn(async () => [{ kind: 'audioinput', deviceId: 'desk', label: '' }]);
    const stop = vi.fn();
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop }], getAudioTracks: () => [] }));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices, getUserMedia } });
    const user = userEvent.setup();
    render(<SettingsDialog />);
    await user.click(await screen.findByRole('tab', { name: 'Voice' }));
    await waitFor(() => expect(enumerateDevices).toHaveBeenCalled());
    window.dispatchEvent(new Event('focus'));
    await waitFor(() => expect(enumerateDevices.mock.calls.length).toBeGreaterThan(1));
    expect(getUserMedia).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Allow microphone access' }));
    await waitFor(() => expect(stop).toHaveBeenCalledOnce());
    expect(getUserMedia).toHaveBeenCalledOnce();
  });
  it('still enumerates devices and reads native speech on supported desktop Voice tab', async () => {
    const bridge = installBridge(vi.fn(async (value) => value));
    const enumerateDevices = vi.fn(async () => [{ kind: 'audioinput', deviceId: 'device-one', label: 'Desk microphone' }]);
    const getUserMedia = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices, getUserMedia, addEventListener: vi.fn(), removeEventListener: vi.fn() } });
    render(<SettingsDialog />);
    await userEvent.click(screen.getByRole('tab', { name: /Voice/ }));
    await waitFor(() => expect(enumerateDevices).toHaveBeenCalled());
    await waitFor(() => expect(bridge.getSpeechStatus).toHaveBeenCalled());
    expect(bridge.onSpeechDownload).toHaveBeenCalled();
    expect(getUserMedia).not.toHaveBeenCalled();
  });
  it('does not subscribe to or call the updater when the host disables it', async () => {
    const bridge = installBridge(vi.fn(async (value) => value));
    const dispose = installFateApi({ desktop: bridge } as unknown as RendererFateApi, {
      ...desktopHostCapabilities, supported: { ...desktopHostCapabilities.supported, updater: false },
    });
    render(<SettingsDialog />);
    const button = await screen.findByRole('button', { name: 'Check for updates' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'Application updates are managed on the local desktop.');
    expect(bridge.onUpdateState).not.toHaveBeenCalled();
    expect(bridge.checkForUpdates).not.toHaveBeenCalled();
    dispose();
  });
  it('shows the named release without changing its numeric update identity', async () => {
    const bridge = installBridge(vi.fn(async (value) => value));
    Object.assign(bridge, { getAppInfo: vi.fn(async () => ({ name: 'Fate UI', version: '1.0.0', releaseName: 'Modulo', displayVersion: 'V1.0.0 - Modulo', platform: 'win32' })) });
    render(<SettingsDialog />);
    expect(await screen.findByLabelText('Application version')).toHaveTextContent('V1.0.0 - Modulo');
    expect(bridge.checkForUpdates).not.toHaveBeenCalled();
  });

  it('displays numeric-only release metadata from an older host', async () => {
    const bridge = installBridge(vi.fn(async (value) => value));
    Object.assign(bridge, { getAppInfo: vi.fn(async () => ({ name: 'Fate UI', version: '1.0.1', platform: 'win32' })) });
    render(<SettingsDialog />);
    expect(await screen.findByLabelText('Application version')).toHaveTextContent('V1.0.1');
  });
  it('defaults Memory Learning off and saves independent GLOBAL and PROJECT layers', async () => {
    const bridge = installBridge(vi.fn(async (value: AppSettings) => value));
    const user = userEvent.setup();
    render(<SettingsDialog />);
    await user.click(await screen.findByRole('tab', { name: /Memory Learning/u }));
    expect(await screen.findByText('/user-data/settings.json')).toBeInTheDocument();
    const master = screen.getByRole('checkbox', { name: 'Enable Memory Learning' });
    const global = screen.getByRole('checkbox', { name: 'Enable Profile memory' });
    const project = screen.getByRole('checkbox', { name: 'Enable Project memory' });
    expect(master).not.toBeChecked();
    expect(global).toBeDisabled();
    expect(project).toBeDisabled();
    await user.click(master);
    expect(global).toBeEnabled();
    expect(project).toBeChecked();
    await user.click(global);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(bridge.setSettings).toHaveBeenCalledWith(expect.objectContaining({ memoryLearning: { enabled: true, global: false, project: true } })));
  });
  it('moves between named settings tabs with the keyboard and leaves one tab stop', async () => {
    installBridge(vi.fn(async (value: AppSettings) => value));
    const user = userEvent.setup();
    render(<SettingsDialog />);
    const general = await screen.findByRole('tab', { name: 'General' });
    general.focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('tab', { name: 'Skins', selected: true })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'System', selected: true })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(general).toHaveFocus();
    expect(screen.getAllByRole('tab').filter((tab) => tab.tabIndex === 0)).toEqual([general]);
    await user.keyboard('{ArrowUp}{Home}');
    expect(general).toHaveFocus();
  });

  it('preserves fractional spend alerts and never silently clears an invalid amount', async () => {
    const bridge = installBridge(vi.fn(async (value: AppSettings) => value), { ...settings, dailyBudgetUsd: 4 });
    const user = userEvent.setup();
    render(<SettingsDialog />);
    const ai = await screen.findByRole('tab', { name: 'AI settings' });
    await user.click(ai);
    const budget = () => screen.getByRole('textbox', { name: 'Daily spend alert per project (USD)' });
    const save = screen.getByRole('button', { name: 'Save changes' });
    await user.clear(budget());
    await user.type(budget(), '-5');
    await user.click(save);
    expect(bridge.setSettings).not.toHaveBeenCalled();
    expect(budget()).toHaveAttribute('aria-invalid', 'true');
    await user.clear(budget());
    await user.type(budget(), '0.25');
    await user.click(screen.getByRole('tab', { name: 'General' }));
    await user.click(ai);
    expect(budget()).toHaveValue('0.25');
    await user.click(save);
    await waitFor(() => expect(bridge.setSettings).toHaveBeenCalledWith(expect.objectContaining({ dailyBudgetUsd: 0.25 })));
  });

  it('keeps Save changes geometrically stable and confirms success in a themed toast', async () => {
    let finishSave: ((value: AppSettings) => void) | undefined;
    const setSettings = vi.fn(() => new Promise<AppSettings>((resolve) => { finishSave = resolve; }));
    installBridge(setSettings);
    const user = userEvent.setup();
    render(<SettingsDialog />);

    const save = await screen.findByRole('button', { name: 'Save changes' });
    await user.click(save);
    expect(save).toHaveTextContent('Save changes');
    expect(save).not.toHaveTextContent('Saving');
    expect(save).toHaveAttribute('aria-busy', 'true');

    finishSave?.(settings);
    expect(await screen.findByRole('status')).toHaveTextContent('Settings saved');
    expect(save).toHaveAttribute('aria-busy', 'false');
  });

  it('previews and saves a discovered Pi theme through the existing theme picker', async () => {
    const piTheme = { ...builtInThemes[2]!, id: 'pi-terminal-0123456789ab', name: 'Pi · Terminal' };
    const selected = { ...settings, themeId: piTheme.id };
    const setSettings = vi.fn(async (value: AppSettings) => value);
    installBridge(setSettings, selected, [...builtInThemes, piTheme]);
    const user = userEvent.setup();
    render(<SettingsDialog themeCatalog={[...builtInThemes, piTheme]} />);

    await user.click(await screen.findByRole('tab', { name: /Skins/u }));
    expect(await screen.findByRole('combobox', { name: 'Interface theme' })).toHaveTextContent('Pi · Terminal');
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe(piTheme.id));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(setSettings).toHaveBeenCalledWith(expect.objectContaining({ themeId: piTheme.id }));
    await user.click(screen.getByText('Skin sources'));
    expect(screen.getByText(/Pi themes.*trust the project/iu)).toBeVisible();
  });

  it('previews, cancels, and saves skins without changing palette or font preferences', async () => {
    const setSettings = vi.fn(async (value: AppSettings) => value);
    const bridge = installBridge(setSettings);
    Object.assign(bridge, { getSkins: vi.fn(async () => ({ skins: [...builtInSkins, { id: 'dreamcore', base: 'dreamcore', origin: 'official', name: 'Angelcore', description: 'Angelcore', ...skinBaseDefaults.dreamcore }], storagePath: '', diagnostics: [] })) });
    const user = userEvent.setup();
    render(<SettingsDialog />);

    await user.click(await screen.findByRole('tab', { name: /Skins/u }));
    const skin = screen.getByRole('combobox', { name: 'Interface skin' });
    await user.click(skin);
    await user.click(await screen.findByRole('option', { name: /Angelcore/u }));
    await waitFor(() => expect(document.documentElement.dataset.skin).toBe('dreamcore'));
    expect(document.documentElement.dataset.theme).toBe('catppuccin-mocha');
    expect(document.documentElement.dataset.interfaceFont).toBe('jetbrains-mono');
    expect(screen.getByRole('combobox', { name: 'Interface font' })).toHaveTextContent('JetBrains Mono');
    expect(localStorage.getItem('fate:skin:last-applied')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    await waitFor(() => expect(document.documentElement.dataset.skin).toBe('default'));
    expect(setSettings).not.toHaveBeenCalled();

    useUiStore.getState().setSettingsOpen(true);
    await user.click(await screen.findByRole('tab', { name: /Skins/u }));
    await user.click(screen.getByRole('combobox', { name: 'Interface skin' }));
    await user.click(screen.getByRole('option', { name: /Angelcore/u }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(setSettings).toHaveBeenCalledWith(expect.objectContaining({
      skinId: 'dreamcore',
      themeId: 'catppuccin-mocha',
      interfaceFont: 'noto-sans',
    }));
    expect(localStorage.getItem('fate:skin:last-applied')).toBe('dreamcore');
  });

  it('loads bundled font preferences and exposes the extended Unicode preview', async () => {
    installBridge(vi.fn(async (value) => value), { ...settings, interfaceFont: 'poppins', codeFont: 'noto-sans-mono' });
    render(<SettingsDialog />);

    await userEvent.setup().click(await screen.findByRole('tab', { name: /Skins/u }));
    const interfaceFont = await screen.findByRole('combobox', { name: 'Interface font' });
    expect(interfaceFont).toHaveTextContent('Poppins');
    expect(screen.getByRole('combobox', { name: 'Code and terminal font' })).toHaveTextContent('Noto Sans Mono');
    await waitFor(() => expect(document.documentElement.dataset.interfaceFont).toBe('poppins'));
    expect(document.documentElement.style.getPropertyValue('--font-interface')).toContain('Poppins');
    expect(document.documentElement.dataset.codeFont).toBe('noto-sans-mono');
    expect(screen.getByLabelText('Extended Unicode font preview')).toHaveTextContent('Čć Đđ Šš Žž');
    expect(screen.getByLabelText('Extended Unicode font preview')).toHaveTextContent('中文');
  });

  it('runs Compact sessions standalone in General while Compact mode stays a master switch', async () => {
    const setSettings = vi.fn(async (value: AppSettings) => value);
    installBridge(setSettings);
    const user = userEvent.setup();
    render(<SettingsDialog />);

    await user.click(await screen.findByRole('tab', { name: /^General$/ }));
    const compactMode = screen.getByRole('checkbox', { name: /^Compact mode/ });
    const compactSessions = screen.getByRole('checkbox', { name: /^Compact sessions/ });

    // Sessions are usable on their own: enabled, and saving keeps Compact mode off.
    expect(compactSessions).toBeEnabled();
    await user.click(compactSessions);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(setSettings).toHaveBeenCalledWith(expect.objectContaining({ skinAppearanceOverrides: { default: { compactSessions: true } } }));
    await waitFor(() => {
      expect(useUiStore.getState().compactMode).toBe(false);
      expect(useUiStore.getState().compactSessions).toBe(true);
    });

    // Turning the master switch on flips every entry below it on.
    await user.click(compactMode);
    expect(compactMode).toBeChecked();
    expect(compactSessions).toBeChecked();
    await waitFor(() => expect(document.documentElement.dataset.compactMode).toBe('true'));
    expect(useUiStore.getState().compactSessions).toBe(true);

    // Turning the master switch off flips every entry below it off again.
    await user.click(compactMode);
    expect(compactMode).not.toBeChecked();
    expect(compactSessions).not.toBeChecked();
  });

  it('offers a global workspace preference before any agent exists', async () => {
    installBridge(vi.fn(async (value) => value));
    const user = userEvent.setup();
    render(<SettingsDialog />);
    await user.click(await screen.findByRole('tab', { name: 'AI settings' }));
    expect(screen.getByRole('heading', { name: 'Agent workspaces' })).toBeVisible();
    expect(screen.getByText('New agents · Global')).toBeVisible();
    expect(screen.queryByRole('combobox', { name: 'Agent orchestration mode' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Legacy subagents|Agent Teams V2/u)).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Isolated worktree' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Shared checkout' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Strict workspace mode' })).not.toBeChecked();
    expect(screen.getByText('Preferred: isolated worktree')).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Strict workspace mode' })).toHaveAccessibleDescription(/agent can choose the other mode/u);
    await user.click(screen.getByText('How it works'));
    expect(screen.getByText(/Applies after saving to all newly created agents/u)).toBeVisible();
    expect(screen.getByText(/Strict mode also applies to resumed work/u)).toBeVisible();
    expect(screen.getByText(/No project restart is needed/u)).toBeVisible();
    expect(useRuntimeStore.getState().runtime.agentTeams ?? []).toHaveLength(0);
  });

  it('saves strict shared policy while the root is working without touching teams', async () => {
    const save = vi.fn(async (value: AppSettings) => value);
    const bridge = installBridge(save, settings);
    const controlTeam = vi.fn();
    Object.assign(bridge, { controlAgentTeam: controlTeam });
    useRuntimeStore.setState((state) => ({ runtime: { ...state.runtime, streaming: true } }));
    const user = userEvent.setup();
    render(<SettingsDialog />);
    await user.click(await screen.findByRole('tab', { name: 'AI settings' }));
    await user.click(screen.getByRole('radio', { name: 'Shared checkout' }));
    await user.click(screen.getByRole('checkbox', { name: 'Strict workspace mode' }));
    expect(screen.getByText('Required: shared checkout')).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Strict workspace mode' })).toHaveAccessibleDescription(/agent must use your preferred mode/u);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ agentWorkspace: { preferredMode: 'shared', strict: true } })));
    expect(controlTeam).not.toHaveBeenCalled();
    await user.click(screen.getByText('How it works'));
    expect(screen.getByText(/Applies after saving to all newly created agents/u)).toBeVisible();
    expect(screen.getByText(/Strict mode also applies to resumed work/u)).toBeVisible();
    expect(screen.getByText(/No project restart is needed/u)).toBeVisible();
  });

  it('loads saved strict policy and can relax enforcement independently of the preferred mode', async () => {
    const save = vi.fn(async (value: AppSettings) => value);
    installBridge(save, { ...settings, agentWorkspace: { preferredMode: 'worktree', strict: true } });
    const user = userEvent.setup();
    render(<SettingsDialog />);
    await user.click(await screen.findByRole('tab', { name: 'AI settings' }));
    expect(screen.getByRole('checkbox', { name: 'Strict workspace mode' })).toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: 'Strict workspace mode' }));
    expect(screen.getByRole('radio', { name: 'Isolated worktree' })).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ agentWorkspace: { preferredMode: 'worktree', strict: false } })));
  });

  it('describes agent settings as initial project fallbacks rather than new-session defaults', async () => {
    installBridge(vi.fn(async (value) => value));
    const user = userEvent.setup();
    render(<SettingsDialog />);

    await user.click(await screen.findByRole('tab', { name: 'AI settings' }));
    expect(screen.getByRole('heading', { name: 'First session defaults' })).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Default thinking level' })).toBeVisible();
    expect(screen.queryByText('Sets the default reasoning effort for new sessions.')).not.toBeInTheDocument();
  });

  it('shows automatic image detection and explains an empty default model catalog', async () => {
    installBridge(vi.fn(async (value) => value));
    const user = userEvent.setup();
    render(<SettingsDialog />);

    await user.click(await screen.findByRole('tab', { name: 'AI settings' }));

    expect(screen.getByText(/requests go to another configured image provider/)).toBeInTheDocument();
    expect(screen.getByText('Automatic provider')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Image generation provider' })).not.toBeInTheDocument();
    expect(await screen.findByText(/Models could not load here/iu)).toBeInTheDocument();
  });

  it('keeps an automatic success quiet and an automatic failure inspectable across settings tabs', async () => {
    const bridge = installBridge(vi.fn(async (value) => value));
    Object.assign(bridge, { getHooks: vi.fn(async () => []) });
    const user = userEvent.setup();
    const message = 'Fate UI is up to date. Installed version: 2.6.0';
    const view = render(<SettingsDialog updateState={{ status: 'idle', revision: 1, message }} />);
    await screen.findByRole('radio', { name: 'Reduced' });
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    const reason = 'Unable to check for updates.';
    view.rerender(<SettingsDialog updateState={{ status: 'error', revision: 2, message: reason }} />);
    await user.click(screen.getByRole('tab', { name: 'Hooks' }));
    await screen.findByRole('button', { name: 'Add hook' });
    expect(screen.queryByText(reason)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Update check failed/ }));
    expect(await screen.findByText(reason)).toBeVisible();
    expect(screen.getByRole('button', { name: 'View GitHub Releases' })).toBeEnabled();
    expect(bridge.openUpdateDownload).not.toHaveBeenCalled();
    expect(bridge.checkForUpdates).not.toHaveBeenCalled();
  });

  it('checks for updates only on click and reports the installed version', async () => {
    const bridge = installBridge(vi.fn(async (value) => value));
    const user = userEvent.setup();
    render(<SettingsDialog />);

    await screen.findByRole('radio', { name: 'Reduced' });
    expect(bridge.checkForUpdates).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Check for updates' }));

    expect(bridge.checkForUpdates).toHaveBeenCalledOnce();
    expect(await screen.findByRole('status')).toHaveTextContent('FateGUI is up to date. Installed version: 1.4.0');
  });

  it('prevents duplicate checks and offers the releases page for Linux', async () => {
    const bridge = installBridge(vi.fn(async (value) => value));
    Object.assign(bridge, { getAppInfo: vi.fn(async () => ({ name: 'Fate UI', version: '0.4.1-beta1', platform: 'linux' })) });
    let finishCheck: ((result: Awaited<ReturnType<PiDesktopApi['checkForUpdates']>>) => void) | undefined;
    bridge.checkForUpdates.mockImplementationOnce(() => new Promise((resolve) => { finishCheck = resolve; }));
    const user = userEvent.setup();
    render(<SettingsDialog />);

    const check = await screen.findByRole('button', { name: 'Check for updates' });
    await user.click(check);
    expect(check).toBeDisabled();
    await user.click(check);
    expect(bridge.checkForUpdates).toHaveBeenCalledOnce();

    finishCheck?.({
      status: 'available',
      message: 'Update available.',
      installedVersion: '0.4.1-beta1',
      productionVersion: '0.4.1-beta2',
    });
    const download = await screen.findByRole('button', { name: 'View 0.4.1-beta2 release' });
    await user.click(download);
    expect(bridge.openUpdateDownload).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Install update' })).not.toBeInTheDocument();
    expect(bridge.installUpdate).not.toHaveBeenCalled();
  });

  it('keeps progress and AppImage handoff instructions in Settings without installing automatically', async () => {
    const bridge = installBridge(vi.fn(async (value) => value));
    let publish: (state: UpdateState) => void = () => {};
    Object.assign(bridge, {
      getUpdateState: vi.fn(async (): Promise<UpdateState> => ({ revision: 1, status: 'downloading', version: '2.6.0', progress: 0.42 })),
      onUpdateState: vi.fn((listener: typeof publish) => { publish = listener; return () => {}; }),
    });
    bridge.installUpdate.mockResolvedValueOnce({ revision: 3, status: 'handed-off', version: '2.6.0', action: 'show-appimage', message: 'Move the AppImage to a folder you own.' });
    function SettingsWithUpdates() {
      const update = useAppUpdate();
      return <SettingsDialog updateState={update.state} receiveUpdateState={update.receive} />;
    }
    const user = userEvent.setup();
    render(<SettingsWithUpdates />);

    expect(await screen.findByRole('progressbar', { name: 'Update download progress' })).toHaveAttribute('value', '42');
    expect(screen.getByRole('button', { name: 'Cancel update' })).toBeEnabled();
    act(() => publish({ revision: 2, status: 'ready', version: '2.6.0', action: 'show-appimage' }));
    expect(screen.getByRole('status')).toHaveTextContent('Fate UI 2.6.0 download is ready');
    const show = screen.getByRole('button', { name: 'Show downloaded AppImage' });
    expect(bridge.installUpdate).not.toHaveBeenCalled();
    await user.click(show);
    expect(bridge.installUpdate).toHaveBeenCalledOnce();
    expect(await screen.findByText('Move the AppImage to a folder you own.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Update handed off');
    expect(screen.queryByRole('button', { name: 'Show downloaded AppImage' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show AppImage again' })).toBeEnabled();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    act(() => useUiStore.getState().setSettingsOpen(true));
    expect(await screen.findByText('Move the AppImage to a folder you own.')).toBeInTheDocument();
  });

  it('discards a staged update only on click and offers the releases page when unavailable', async () => {
    const bridge = installBridge(vi.fn(async (value) => value));
    bridge.cancelUpdate.mockResolvedValueOnce({ revision: 2, status: 'cancelled' });
    const receive = vi.fn<(state: UpdateState) => void>();
    const user = userEvent.setup();
    const view = render(<SettingsDialog receiveUpdateState={receive} updateState={{ revision: 1, status: 'ready', version: '2.6.0', action: 'open-dmg' }} />);
    expect(screen.getByRole('button', { name: 'Open disk image' })).toBeEnabled();
    expect(bridge.cancelUpdate).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Discard download' }));
    expect(bridge.cancelUpdate).toHaveBeenCalledOnce();
    expect(receive).toHaveBeenCalledWith({ revision: 2, status: 'cancelled' });
    view.rerender(<SettingsDialog updateState={{ revision: 3, status: 'unavailable' }} />);
    await user.click(screen.getByRole('button', { name: 'Updates unavailable' }));
    await user.click(screen.getByRole('button', { name: 'View GitHub Releases' }));
    expect(bridge.openUpdateDownload).toHaveBeenCalledOnce();
    expect(bridge.installUpdate).not.toHaveBeenCalled();
  });

  it('defers diagnostics and logs until the System section is opened', async () => {
    installBridge(vi.fn(async (value) => value));
    const user = userEvent.setup();
    render(<SettingsDialog />);

    await screen.findByRole('radio', { name: 'Reduced' });
    expect(window.piDesktop.getDiagnostics).not.toHaveBeenCalled();
    expect(window.piDesktop.getLogs).not.toHaveBeenCalled();

    await user.click(screen.getByRole('tab', { name: /System/ }));
    await waitFor(() => expect(window.piDesktop.getDiagnostics).toHaveBeenCalledOnce());
    expect(window.piDesktop.getLogs).toHaveBeenCalledOnce();
  });

  it('persists the future session permission and modifier-only sending from workspace settings', async () => {
    const setSettings = vi.fn(async (value: AppSettings) => value);
    installBridge(setSettings);
    const user = userEvent.setup();
    render(<SettingsDialog />);

    await user.click(await screen.findByRole('tab', { name: /Workspace/ }));
    expect(screen.getByText(/Full access allows shell commands/)).toBeVisible();
    const permission = screen.getByRole('combobox', { name: 'Default permission for future sessions' });
    expect(permission).toHaveTextContent('Full access');
    await user.click(permission);
    await user.click(await screen.findByRole('option', { name: 'Read-only' }));
    expect(screen.queryByText(/Full access allows shell commands/)).not.toBeInTheDocument();
    const modifierSending = screen.getByRole('checkbox', { name: /Ctrl\/⌘ Enter to send/ });
    await user.click(modifierSending);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(setSettings).toHaveBeenCalledWith(expect.objectContaining({ defaultSessionPermission: 'read-only', sendMessageWithModifier: true }));
    await waitFor(() => expect(useUiStore.getState().sendMessageWithModifier).toBe(true));
  });

  it('persists advanced improve-prompt mode from the workspace settings', async () => {
    const setSettings = vi.fn(async (value: AppSettings) => value);
    installBridge(setSettings);
    const user = userEvent.setup();
    render(<SettingsDialog />);

    await user.click(await screen.findByRole('tab', { name: /Workspace/ }));
    await user.click(screen.getByRole('checkbox', { name: 'Use project context to improve prompts' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(setSettings).toHaveBeenCalledWith(expect.objectContaining({ advancedPromptImprovement: true }));
    await waitFor(() => expect(useUiStore.getState().advancedPromptImprovement).toBe(true));
    useUiStore.setState({ advancedPromptImprovement: false });
  });

  it('selects and downloads one of the three local voice power tiers', async () => {
    const setSettings = vi.fn(async (value: AppSettings) => value);
    installBridge(setSettings);
    const user = userEvent.setup();
    render(<SettingsDialog />);

    await user.click(await screen.findByRole('tab', { name: /Voice/ }));
    expect(await screen.findByText('GPU acceleration')).toBeInTheDocument();
    expect(screen.getByText('Test Vulkan GPU')).toBeVisible();
    expect(screen.getByLabelText('Voice transcription models').querySelectorAll('.voice-model-row')).toHaveLength(3);
    await user.click(screen.getByRole('button', { name: 'Download English Live voice model' }));
    expect(window.piDesktop.downloadSpeechModel).toHaveBeenCalledWith('parakeet-unified');
    speechListener?.({ modelId: 'parakeet-unified', state: 'downloading', downloadedBytes: 238, totalBytes: 475 });
    expect(await screen.findByText('50%')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel English Live voice model download' }));
    expect(window.piDesktop.cancelSpeechModelDownload).toHaveBeenCalledWith('parakeet-unified');
    speechListener?.({ modelId: 'parakeet-unified', state: 'cancelled', downloadedBytes: 238, totalBytes: 475 });
    await user.click(screen.getByRole('button', { name: /Parakeet Unified/ }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(setSettings).toHaveBeenCalledWith(expect.objectContaining({ speech: expect.objectContaining({ modelId: 'parakeet-unified' }) }));
  });

  it('previews three mutually exclusive effect levels and saves the per-skin override', async () => {
    const setSettings = vi.fn(async (value: AppSettings) => value);
    installBridge(setSettings);
    const user = userEvent.setup();
    render(<SettingsDialog />);

    const performanceMode = await screen.findByRole('radio', { name: 'Reduced' });
    const minimalEffects = screen.getByRole('radio', { name: 'Minimal' });
    const fullEffects = screen.getByRole('radio', { name: 'Full' });
    expect(fullEffects).toBeChecked();
    expect(screen.getByRole('radiogroup', { name: 'Visual effects' })).toBeVisible();
    expect(screen.queryByRole('checkbox', { name: /^Reduce motion/iu })).not.toBeInTheDocument();

    await user.click(performanceMode);
    await waitFor(() => {
      expect(document.documentElement.dataset.performanceMode).toBe('true');
      expect(document.documentElement.dataset.reduceMotion).toBe('true');
    });

    await user.click(minimalEffects);
    await waitFor(() => expect(document.documentElement.dataset.holyShitMode).toBe('true'));
    await user.click(performanceMode);
    expect(document.documentElement.dataset.performanceMode).toBe('true');
    expect(minimalEffects).not.toBeChecked();
    expect(performanceMode).toBeChecked();
    expect(document.documentElement.dataset.holyShitMode).toBe('false');
    await user.click(fullEffects);
    await waitFor(() => {
      expect(document.documentElement.dataset.holyShitMode).toBe('false');
      expect(document.documentElement.dataset.performanceMode).toBe('false');
      expect(document.documentElement.dataset.reduceMotion).toBe('false');
    });

    await user.click(performanceMode);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(setSettings).toHaveBeenCalledWith(expect.objectContaining({
      skinAppearanceOverrides: { default: { performanceMode: true, reduceMotion: true, holyShitMode: false } },
    }));
  });

  it('shows the effective legacy choice, accepts arrow keys and restores the original mode on Escape', async () => {
    const save = vi.fn(async (value: AppSettings) => value);
    installBridge(save, { ...settings, holyShitMode: true, performanceMode: true });
    const user = userEvent.setup();
    render(<SettingsDialog />);
    const minimal = await screen.findByRole('radio', { name: 'Minimal' });
    await waitFor(() => expect(minimal).toBeChecked());
    expect(screen.getByRole('radio', { name: 'Reduced' })).not.toBeChecked();
    minimal.focus();
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByRole('radio', { name: 'Reduced' })).toBeChecked();
    await waitFor(() => expect(document.documentElement.dataset.holyShitMode).toBe('false'));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.documentElement.dataset.holyShitMode).toBe('true'));
    expect(save).not.toHaveBeenCalled();
  });

  it('shows a recoverable error toast and applies performance settings live', async () => {
    installBridge(vi.fn(async () => { throw new Error('Disk is read-only.'); }));
    const user = userEvent.setup();
    render(<SettingsDialog />);

    const performanceMode = await screen.findByRole('radio', { name: 'Reduced' });
    await user.click(performanceMode);
    await waitFor(() => expect(document.documentElement.dataset.performanceMode).toBe('true'));
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Settings error');
    expect(alert).toHaveTextContent('Disk is read-only.');

    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    await waitFor(() => expect(document.documentElement.dataset.performanceMode).toBe('false'));
  });
});

describe('SettingsDialog providers card (models.dev)', () => {
  it('shows provider rows with logos and a key-needed badge for managed providers without credentials', async () => {
    installBridge(vi.fn(async () => settings));
    useRuntimeStore.getState().setRuntime({
      status: 'ready', project: null, sessionId: null, sessionFile: null, streaming: false,
      model: null,
      models: [
        { provider: 'crof', id: 'kimi-k3', name: 'CrofAI: Kimi K3', reasoning: true, contextWindow: 1_000_000 },
        { provider: 'anthropic', id: 'claude-x', name: 'Claude X', reasoning: true, contextWindow: 200_000 },
      ],
      thinkingLevel: 'medium', messages: [], commands: [], error: null,
      modelsDevManaged: [{ id: 'crof', name: 'CrofAI', baseUrl: 'https://crof.ai/v1', envVar: 'CROF_API_KEY', api: 'openai-completions', modelCount: 1, addedAt: 1, checkedAt: 1, credentialConfigured: false }],
    });
    const user = userEvent.setup();
    render(<SettingsDialog />);
    await user.click(screen.getByRole('tab', { name: 'AI settings' }));

    const addProvider = await screen.findByRole('button', { name: /add provider/i });
    expect(addProvider).toBeInTheDocument();
    expect(screen.getByText('CrofAI')).toBeInTheDocument();
    expect(screen.getByText('Anthropic')).toBeInTheDocument();
    expect(screen.getByText('key needed')).toBeInTheDocument();
    // Only the managed provider gets a remove control.
    expect(screen.getByRole('button', { name: 'Remove CrofAI from Fate UI' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove Anthropic from Fate UI' })).not.toBeInTheDocument();
    // Logos paint as currentColor masks from models.dev; no <img> elements.
    const crofRow = screen.getByText('CrofAI').closest('.settings-provider-row')!;
    const logo = crofRow.querySelector<HTMLElement>('.settings-provider-pick .provider-logo');
    expect(logo).not.toBeNull();
    expect(logo!.querySelector('img')).toBeNull();
  });

  it('opens a model window from a provider row so the user can hide autoloaded models', async () => {
    installBridge(vi.fn(async () => settings));
    useRuntimeStore.getState().setRuntime({
      status: 'ready', project: null, sessionId: null, sessionFile: null, streaming: false,
      model: null,
      models: [
        { provider: 'crof', id: 'kimi-k3', name: 'CrofAI: Kimi K3', reasoning: true, contextWindow: 1_000_000 },
        { provider: 'crof', id: 'glm-5', name: 'CrofAI: GLM-5', reasoning: false, contextWindow: 200_000 },
      ],
      thinkingLevel: 'medium', messages: [], commands: [], error: null,
      modelsDevManaged: [{ id: 'crof', name: 'CrofAI', baseUrl: 'https://crof.ai/v1', envVar: 'CROF_API_KEY', api: 'openai-completions', modelCount: 2, addedAt: 1, checkedAt: 1, credentialConfigured: true }],
    });
    const user = userEvent.setup();
    render(<SettingsDialog />);
    await user.click(screen.getByRole('tab', { name: 'AI settings' }));
    await user.click(await screen.findByRole('button', { name: 'Show or hide CrofAI models' }));

    const modelsDialog = await screen.findByRole('dialog', { name: 'CrofAI models' });
    expect(modelsDialog).toHaveTextContent('2 of 2 enabled');
    await user.click(screen.getByRole('checkbox', { name: 'Show CrofAI: GLM-5 in the model picker' }));
    expect(screen.getByRole('dialog', { name: 'CrofAI models' })).toHaveTextContent('1 of 2 enabled');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(await screen.findByRole('button', { name: 'Show or hide CrofAI models' })).toHaveTextContent('1/2');
  });

  it('removes a managed provider through the row control and toasts the result', async () => {
    const bridge = installBridge(vi.fn(async () => settings));
    (bridge as unknown as Record<string, unknown>).removeModelsDevProvider = vi.fn(async () => ({
      providerId: 'crof', providerName: 'CrofAI', modelCount: 1,
      state: { status: 'ready', project: null, sessionId: null, sessionFile: null, streaming: false, model: null, models: [], thinkingLevel: 'medium', messages: [], commands: [], error: null },
    }));
    useRuntimeStore.getState().setRuntime({
      status: 'ready', project: null, sessionId: null, sessionFile: null, streaming: false,
      model: null,
      models: [{ provider: 'crof', id: 'kimi-k3', name: 'CrofAI: Kimi K3', reasoning: true, contextWindow: 1_000_000 }],
      thinkingLevel: 'medium', messages: [], commands: [], error: null,
      modelsDevManaged: [{ id: 'crof', name: 'CrofAI', baseUrl: 'https://crof.ai/v1', envVar: 'CROF_API_KEY', api: 'openai-completions', modelCount: 1, addedAt: 1, checkedAt: 1, credentialConfigured: true }],
    });
    const user = userEvent.setup();
    render(<SettingsDialog />);
    await user.click(screen.getByRole('tab', { name: 'AI settings' }));
    await user.click(await screen.findByRole('button', { name: 'Remove CrofAI from Fate UI' }));
    expect(await screen.findByRole('status')).toHaveTextContent('CrofAI removed');
  });
});
