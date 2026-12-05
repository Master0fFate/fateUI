import { app, BrowserWindow, protocol, session } from 'electron';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appCommandSchema, appSettingsSchema, ipcChannels, type AppSettings, type ProjectState, type SpeechModelId, type SpeechStreamUpdate, type TerminalEvent } from '../../src/shared/contracts/ipc';
import { browserEventBatchSchema } from '../../src/shared/contracts/browser';
import { builtInThemes } from '../../src/shared/themes';
import { LegacyAutomations } from '../../src/main/automations/LegacyAutomations';
import { LearningService } from '../../src/main/learning/LearningService';
import { LearningRepository } from '../../src/main/learning/LearningRepository';
import { FilesystemService } from '../../src/main/files/FilesystemService';
import { DesktopFileActions } from '../../src/main/files/DesktopFileActions';
import { GitService } from '../../src/main/git/GitService';
import { BrowserHost } from '../../src/main/browser/BrowserHost';
import { LOCAL_PAGE_SCHEME } from '../../src/main/browser/LocalPageRegistry';
import { registerIpc } from '../../src/main/ipc/registerIpc';
import { ConnectionProfileStore } from '../../src/main/connections/ConnectionProfileStore';
import { DesktopConnectionRouter } from '../../src/main/connections/DesktopConnectionRouter';
import type { AppLogService } from '../../src/main/logging/AppLogService';
import type { MusicService } from '../../src/main/music/MusicService';
import type { PiRuntimeService } from '../../src/main/pi/PiRuntimeService';
import type { ProjectActivation, ProjectService } from '../../src/main/projects/ProjectService';
import { secureWebPreferences } from '../../src/main/security/windowOptions';
import { createTrustedRendererPolicy } from '../../src/main/security/trustedRenderer';
import { SettingsService } from '../../src/main/settings/SettingsService';
import { SkinPackService } from '../../src/main/settings/SkinPackService';
import { preparePackBackground } from '../../src/main/settings/DesktopSkinImage';
import { skinPackThemeId } from '../../src/shared/skins';
import { removePackFontPreferences } from '../../src/shared/skinAppearance';
import { speechModel, speechModels } from '../../src/main/speech/speechModels';
import type { TerminalService } from '../../src/main/terminal/TerminalService';
import { installWindowZoomShortcuts } from '../../src/main/windowZoom';
import { MINIMUM_WINDOW_SIZE } from '../../src/main/windowState';
import { FakePiRuntimeService } from './FakePiRuntimeService';
import { agentHostFixture } from './AgentExecutionFixture';
import { AgentsService } from '../../src/main/agents/AgentsService';
import { AgentRepository } from '../../src/main/agents/AgentRepository';

const profiling = process.env.FATE_PROFILE_OFFLINE === '1' && process.env.FATE_PROFILE_HARDWARE_ACCELERATION === '1';
if (profiling) {
  for (const name of ['disable-background-timer-throttling', 'disable-backgrounding-occluded-windows', 'disable-renderer-backgrounding']) {
    app.commandLine.removeSwitch(name);
  }
} else if (process.platform === 'win32') app.disableHardwareAcceleration();

protocol.registerSchemesAsPrivileged([{
  scheme: LOCAL_PAGE_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);

const directory = path.dirname(fileURLToPath(import.meta.url));
const projectPath = process.env.PI_DESKTOP_E2E_PROJECT;
if (!projectPath) throw new Error('PI_DESKTOP_E2E_PROJECT is required');
if (process.env.PI_DESKTOP_E2E_USER_DATA) app.setPath('userData', process.env.PI_DESKTOP_E2E_USER_DATA);

// Exercise the real named selection bridge, even in local-only desktop fixtures.
// No approved remote profiles or credential references exist in this private harness.
const connections = new DesktopConnectionRouter(new ConnectionProfileStore());
const runtime = new FakePiRuntimeService();
const files = new FilesystemService(undefined, new DesktopFileActions());
const git = new GitService(files);
const project = { path: projectPath, name: path.basename(projectPath), trusted: true };
const secondProjectPath = process.env.PI_DESKTOP_E2E_SECOND_PROJECT;
const secondProject = secondProjectPath ? { path: secondProjectPath, name: path.basename(secondProjectPath), trusted: true } : null;
let projectSelectionCount = 0;
const activation = (candidate: ProjectState): ProjectActivation => ({ project: candidate, commit: async () => candidate, rollback: async () => undefined });
const projects = {
  prepareSelect: async () => {
    const selected = secondProject && projectSelectionCount > 0 ? secondProject : project;
    projectSelectionCount += 1;
    return activation(selected);
  },
  prepareOpenPath: async (selectedPath: string) => activation({ path: selectedPath, name: path.basename(selectedPath), trusted: true }),
  prepareAgentHome: async (home: { path: string; name: string; agentId: string }) => activation({ path: home.path, name: home.name, trusted: true, agentId: home.agentId }),
  prepareSessionListPath: async (selectedPath: string) => selectedPath,
  prepareDerivedWorktree: async (worktreePath: string, sourceProjectPath: string) => activation({ path: worktreePath, name: path.basename(sourceProjectPath), trusted: true }),
  selectFile: async () => 'src/example.ts',
} as unknown as ProjectService;
const profileVisualMode = process.env.FATE_GUI_PROFILE_VISUAL_MODE;
const settingsPath = path.join(process.env.FATE_GUI_DATA_DIR ?? app.getPath('userData'), 'settings.json');
const defaultSettings: AppSettings = { memoryLearning: { enabled: false, global: true, project: true }, appearance: 'dark', defaultModel: 'test/deterministic', disabledModels: [], thinkingLevel: 'medium', defaultSessionPermission: 'full-access', agentTeamMode: 'legacy', agentWorkspace: { preferredMode: 'worktree', strict: false }, confirmRiskyCommands: true, piCodemode: false, dailyBudgetUsd: null, terminalShell: null, reduceMotion: profileVisualMode === 'performance', performanceMode: profileVisualMode === 'performance', holyShitMode: profileVisualMode === 'holy', musicPlayerEnabled: false, sendMessageWithModifier: false, compactMode: false, compactSessions: false, advancedPromptImprovement: false, crashTelemetryEnabled: false, betaUpdates: false, webSearchEnabled: true, skinId: 'default', themeId: 'midnight', interfaceFont: 'noto-sans', codeFont: 'jetbrains-mono', imageGeneration: { provider: 'auto', model: null, customProvider: null }, speech: { enabled: true, modelId: 'canary-flash', language: 'auto', inputDeviceId: null, liveTranscription: true, finalAccuracyPass: false, voiceHotkey: null, voiceHotkeyMode: 'toggle' }, computerUseElevated: false };
let settingsValue = defaultSettings;
try {
  settingsValue = appSettingsSchema.parse(JSON.parse(readFileSync(settingsPath, 'utf8')));
} catch {
  // Each deterministic E2E profile starts from the same validated defaults.
}
const learning = new LearningService(new LearningRepository(path.join(app.getPath('userData'), 'learning-data')), () => settingsValue.memoryLearning);
runtime.setLearningService(learning);
const e2ePiTheme = { ...builtInThemes.find((theme) => theme.id === 'graphite')!, id: 'pi-e2e-theme-0123456789ab', name: 'Pi · E2E Theme' };
const skinPacks = new SkinPackService(path.dirname(settingsPath), preparePackBackground);
const settings = {
  skinPacks,
  removeSkinPack: async (id: string) => {
    const catalog = await skinPacks.remove(id);
    const saved = await settings.set({
      ...removePackFontPreferences(settingsValue, id),
      skinId: settingsValue.skinId === id ? 'default' : settingsValue.skinId,
      themeId: settingsValue.themeId === skinPackThemeId(id) ? 'midnight' : settingsValue.themeId,
    });
    return { catalog, settings: saved };
  },
  getStoragePath: () => settingsPath,
  load: async () => settingsValue,
  get: () => settingsValue,
  set: async (value: AppSettings) => {
    settingsValue = appSettingsSchema.parse(value);
    mkdirSync(path.dirname(settingsPath), { recursive: true });
    writeFileSync(settingsPath, `${JSON.stringify(settingsValue, null, 2)}\n`, 'utf8');
    return settingsValue;
  },
  // Use the production Fate JSON/pack merge and validation. Only Pi discovery is
  // deterministic here; this does not claim an installed external Pi theme.
  loadThemes: async () => new SettingsService(logs, path.dirname(settingsPath), {
    discover: async () => ({ themes: [e2ePiTheme], diagnostics: [] }),
  }).loadThemes(),
} as unknown as SettingsService;
const logs = { list: () => [], write: () => undefined } as unknown as AppLogService;
const legacyAutomations = new LegacyAutomations(logs, path.join(process.env.PI_DESKTOP_E2E_USER_DATA ?? app.getPath('userData'), 'automations'));
const agentSessionsRoot = path.join(app.getPath('userData'), 'agent-sessions');
const agents = new AgentsService(agentHostFixture(runtime, project, agentSessionsRoot), new AgentRepository(path.join(app.getPath('userData'), 'agents')), legacyAutomations);
const music = {
  getStatus: async () => ({ available: false, version: null, message: 'yt-dlp is unavailable in the E2E harness.' }),
  load: async () => { throw new Error('Music loading is disabled in the E2E harness.'); },
  resolveTrack: async () => { throw new Error('Music loading is disabled in the E2E harness.'); },
  clearQueue: () => undefined,
  reset: () => undefined,
  setDurationSink: () => undefined,
} as unknown as MusicService;
const installedSpeechModels = new Set<SpeechModelId>(['canary-flash', 'parakeet-unified']);
let emitSpeechUpdate = (_update: SpeechStreamUpdate): void => {};
let streamDraft: string | null = null;
const speech: Parameters<typeof registerIpc>[0]['speech'] = {
  setEventSink: () => undefined,
  setStreamSink: (sink) => { emitSpeechUpdate = sink; },
  getStatus: async () => ({
    models: speechModels.map(({ id, tier, name, model, description, detail, bytes, streaming }) => ({
      id, tier, name, model, description, detail, bytes, streaming,
      installed: installedSpeechModels.has(id), downloadedBytes: installedSpeechModels.has(id) ? bytes : 0,
    })),
    backend: 'E2E CPU', accelerated: false,
  }),
  download: async (id) => { installedSpeechModels.add(id); },
  cancelDownload: () => false,
  remove: async (id) => { installedSpeechModels.delete(id); },
  transcribe: async (id) => {
    if (!installedSpeechModels.has(id)) throw new Error('Voice model not installed.');
    return { text: 'voice test', language: 'en', backend: 'E2E CPU', accelerated: false };
  },
  cancel: () => false,
  streamStart: async (id) => {
    if (!installedSpeechModels.has(id) || !speechModel(id).streaming) throw new Error('Live model unavailable.');
    if (streamDraft !== null) throw new Error('Live transcription already active.');
    streamDraft = '';
    emitSpeechUpdate({ state: 'active', committed: '', tentative: '' });
  },
  streamFeed: async () => {
    if (streamDraft === null) throw new Error('No live transcription.');
    streamDraft = 'voice test';
    emitSpeechUpdate({ state: 'active', committed: 'voice', tentative: ' test' });
  },
  streamStop: async () => {
    if (streamDraft === null) return;
    emitSpeechUpdate({ state: 'finalizing', committed: streamDraft, tentative: '' });
    emitSpeechUpdate({ state: 'final', committed: streamDraft, tentative: '' });
    streamDraft = null;
  },
  streamCancel: async () => {
    if (streamDraft !== null) emitSpeechUpdate({ state: 'cancelled', committed: '', tentative: '' });
    streamDraft = null;
  },
};
const updates = {
  setChannel: async () => ({ status: 'current' as const, message: 'Fate UI is up to date.' }),
  openDownload: async () => undefined,
  refreshChannel: () => undefined,
  getState: () => ({ revision: 0, status: 'idle' as const }),
  cancel: async () => ({ revision: 0, status: 'idle' as const }),
  install: async () => ({ revision: 0, status: 'idle' as const }),
};
let browser: BrowserHost;
browser = new BrowserHost({
  currentProject: () => runtime.getState().project,
  currentPermissionLevel: () => runtime.getState().permissionLevel ?? 'read-only',
  bridge: {
    currentRoot: () => {
      const state = runtime.getState();
      return state.project && state.sessionId ? { projectPath: state.project.path, sessionId: state.sessionId } : null;
    },
    syncService: () => {
      const service = browser.current();
      const sessionId = runtime.getState().sessionId;
      if (!service || !sessionId) return;
      service.beginTask(sessionId);
      service.lease.acquire(sessionId);
    },
  },
  emit: (owner, event) => {
    if (!owner.isDestroyed()) owner.webContents.send(ipcChannels.browserEvents, browserEventBatchSchema.parse([event]));
  },
  command: (owner, command) => {
    if (!owner.isDestroyed()) owner.webContents.send(ipcChannels.appCommand, appCommandSchema.parse(command));
  },
});
const terminal = {
  setEventSink: (_sink: (ownerId: number, event: TerminalEvent) => void) => undefined,
  create: () => ({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', shell: 'test-shell', cwd: projectPath }),
  write: () => undefined, resize: () => undefined, close: () => undefined, disposeOwner: () => undefined,
  disposeProjectTerminals: () => undefined, dispose: () => undefined,
} as unknown as TerminalService;

let window: BrowserWindow | null = null;
let quitReady = false;
let shutdown: Promise<void> | null = null;
app.whenReady().then(() => {
  if (process.env.FATE_PROFILE_OFFLINE === '1') {
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !details.url.startsWith('file:') && !details.url.startsWith('devtools:') });
    });
  }
  const rendererPath = path.resolve(directory, '../../dist/renderer/index.html');
  registerIpc({
    connections,
    runtime: runtime as unknown as PiRuntimeService,
    projects,
    files,
    git,
    settings,
    learning,
    agents,
    terminal,
    logs,
    music,
    speech,
    hotkey: { getStatus: () => ({ pushToTalkAvailable: true }), applySpeechSettings: async () => ({ pushToTalkAvailable: true }), register: async () => ({ pushToTalkAvailable: true }), unregister() {}, resetActive() {}, dispose() {} } as never,
    updates,
    browser,
    attestations: { query: async () => ({ rows: [], truncated: false }) },
    rendererPolicy: createTrustedRendererPolicy(rendererPath),
  });
  agents.start();
  window = new BrowserWindow({
    width: 1280, height: 720,
    // macOS alone clamps a window to its display. Hosted macOS runners have a
    // 1024-pixel display, so a spec that asks for 1440x900 silently got a narrow
    // layout there. Windows and Linux already allow the requested size.
    enableLargerThanScreen: true,
    minWidth: MINIMUM_WINDOW_SIZE.width, minHeight: MINIMUM_WINDOW_SIZE.height,
    show: false, frame: false, backgroundColor: '#11111b',
    webPreferences: { ...secureWebPreferences, preload: path.resolve(directory, '../../dist/preload/index.cjs') },
  });
  installWindowZoomShortcuts(window);
  window.once('ready-to-show', () => window?.show());
  void window.loadFile(rendererPath);
});
app.on('before-quit', (event) => {
  if (quitReady) return;
  event.preventDefault();
  if (shutdown) return;
  shutdown = Promise.race([
    Promise.all([agents.dispose(), browser.reset()]).then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
  ]).catch(() => undefined).finally(() => {
    connections.close();
    quitReady = true;
    app.exit(0);
  });
});
app.on('window-all-closed', () => app.quit());
