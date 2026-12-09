import { resolveStatePersistenceBackend } from '../shared/v2FeaturePolicy';
import { app, BrowserWindow, dialog, ipcMain, protocol, safeStorage, session, shell, systemPreferences, type IpcMainEvent, type Tray } from 'electron';
import { getAgentDir } from '@earendil-works/pi-coding-agent';
import { createFateCore } from '../core/createFateCore';
import { hostCheckoutOwnership } from '../core/ownership/CheckoutOwnership';
import { createDesktopFatePaths } from '../core/FatePaths';
import type { FateCore } from '../core/FateCore';
import { createReadStream, existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { runProductionSmoke } from './bootstrap/productionSmoke';
import { RecoverySnapshotService } from './bootstrap/RecoverySnapshot';
import { ShutdownCoordinator } from './bootstrap/shutdown';
import { desktopStartupFailure, desktopStartupExitCode } from './bootstrap/startupFailure';
import { BrowserHistoryRepository } from './browser/BrowserHistoryRepository';
import { BrowserHost } from './browser/BrowserHost';
import { LOCAL_PAGE_SCHEME } from './browser/LocalPageRegistry';
import { FilesystemService } from './files/FilesystemService';
import { DesktopFileActions } from './files/DesktopFileActions';
import { GitService } from './git/GitService';
import { registerIpc } from './ipc/registerIpc';
import { CheckpointRestoreService } from './pi/provenance/CheckpointRestore';
import { parseLaunchProjectPath, parseForwardedProjectPath, hasNewInstanceFlag, parseConnectionProfile } from './launchProject';
import { acquireInstanceProfile, isMultiInstanceProbe } from './instanceProfile';
import { isPortableRun, preparePortableRun, type PortableRun } from './portable/portableMode';
import { importPortableFolder } from './portable/portableImport';
import { AppLogService } from './logging/AppLogService';
import { CrashTelemetryService } from './logging/CrashTelemetry';
import { LegacyAutomations } from './automations/LegacyAutomations';
import { notifyAgentRun } from './agents/AgentNotifications';
import { GoogleAccount } from './google/GoogleAccount';
import { MEDIA_SCHEME, MusicService, PublicHttpsProxy } from './music/MusicService';
import { BrowserRuntimeBridge } from './pi/BrowserRuntimeBridge';
import { ComputerUseService } from './computer/ComputerUseService';
import { isElevated, relaunchElevated, takeWindowsElevationParentPid, waitForWindowsElevationParent } from './computer/elevation';
import type { PiRuntimeService } from './pi/PiRuntimeService';
import { DesktopMonitorWatches } from './pi/DesktopMonitorWatches';
import { resolveGitHubWatch } from './pi/monitorSources';
import { McpConfigService } from './pi/McpConfigService';
import { ConnectionProfileStore } from './connections/ConnectionProfileStore';
import { ConnectionProfileEditor } from './connections/ConnectionProfileEditor';
import { ConnectionSelectionStore } from './connections/ConnectionSelectionStore';
import { DesktopConnectionRouter } from './connections/DesktopConnectionRouter';
import { ProjectService } from './projects/ProjectService';
import { RemoteOutcomeStore } from './connections/RemoteOutcomeStore';
import type { PendingRemoteOutcome } from './connections/RemoteCoreClient';
import type { ConnectionSelection } from '../shared/contracts/connections';
import { createTrustedRendererPolicy, isTrustedAudioPermissionRequest, isTrustedRendererUrl } from './security/trustedRenderer';
import { createDesktopSettingsService } from './settings/DesktopSettingsService';

import { SpeechService } from './speech/SpeechService';
import { configurePackagedSpeechLibrary } from './speech/packagedSpeechLibrary';
import { GlobalHotkeyService } from './speech/GlobalHotkeyService';
import { smokeTerminalRuntime, TerminalService } from './terminal/TerminalService';
import { UpdateService } from './updates/UpdateService';
import { createProductionUpdateInstaller } from './updates/installDownloadedUpdate';
import { acknowledgeLinuxUpdate, recoverLinuxAppImage } from './updates/linuxAppImageHandoff';
import { runUpdaterSmoke } from './updates/updaterSmoke';
import { WindowStateService } from './windowState';
import { LaunchDispatcher } from './windows/launchDispatcher';
import { createAppWindowFactory, rememberWindowPlacement } from './windows/appWindows';
import { canParkOnDesktopTray, createDesktopTray } from './windows/desktopTray';
import { appCommandSchema, ipcChannels } from '../shared/contracts/ipc';
import { browserEventBatchSchema } from '../shared/contracts/browser';

if (process.platform === 'win32' && (process.env.FATE_E2E_SOFTWARE_RENDERING === '1' || process.env.PI_DESKTOP_SMOKE === '1')) {
  app.disableHardwareAcceleration();
}

protocol.registerSchemesAsPrivileged([{
  scheme: LOCAL_PAGE_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}, {
  // Streams prefetched music bytes from the main-process cache to the player.
  // It must be privileged so <audio> can stream and range-seek it directly
  // without routing through the network stack or the renderer proxy.
  scheme: MEDIA_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
}]);

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const developmentUrl = process.env.VITE_DEV_SERVER_URL;
// Rollback only on a fresh process, after the prior core owner has stopped.
// This selects one IPC route per command; it never creates a second Pi runtime.
const useCoreIpcAdapter = process.env.FATE_DESKTOP_CORE_ADAPTER !== '0';

const elevationParentPid = takeWindowsElevationParentPid();
if (elevationParentPid !== null && isElevated()) await waitForWindowsElevationParent(elevationParentPid);

let initialProjectPath: string | null = null;
let initialLaunchError: unknown = null;
try {
  initialProjectPath = parseLaunchProjectPath(process.argv, process.cwd());
} catch (error) {
  initialLaunchError = error;
}
// Fate UI is single-instance by default: a later `fate <folder>` launch hands
// its project path to the already-running app and exits. Set FATE_NEW_INSTANCE=1
// (or pass --new-instance) to request another persistent Chromium profile slot.
// This does not isolate canonical Fate/SDK data: the core must still refuse a
// second writable owner. Use New Window for another view of the existing owner.
const newInstanceRequested = process.env.FATE_NEW_INSTANCE === '1' || hasNewInstanceFlag(process.argv);
const portableModeActive = isPortableRun(process.env, app.isPackaged);
const portableRun: PortableRun | null = portableModeActive ? preparePortableRun(process.env) : null;
if (portableRun) app.setPath('userData', portableRun.userDataPath);
const instanceProfile = acquireInstanceProfile(app, portableRun || !newInstanceRequested ? 'single' : 'multi', undefined, initialProjectPath);
// True for the running app (the primary single-instance lock holder, or any
// multi-instance process). A secondary single-instance launch is false and must
// never create a window — its project path was forwarded to the primary.
const instancePrimaryApp = instanceProfile.isPrimary;
if (instanceProfile.mode === 'single' && !instanceProfile.isPrimary) {
  // Another Fate UI already holds the primary lock; this process's --project
  // was forwarded to it through Electron's second-instance event. Exit now.
  app.quit();
}

configurePackagedSpeechLibrary({
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  platform: process.platform,
  ...(process.env.TRANSCRIBE_LIBRARY ? { transcribeLibraryEnv: process.env.TRANSCRIBE_LIBRARY } : {}),
  exists: existsSync,
  readDir: (directoryPath) => readdirSync(directoryPath),
  setEnv: (value) => { process.env.TRANSCRIBE_LIBRARY = value; },
});

const logs = new AppLogService();
let recovery: RecoverySnapshotService | undefined;
const settings = createDesktopSettingsService(logs);
const crashTelemetry = new CrashTelemetryService(
  path.join(process.env.FATE_GUI_DATA_DIR ? path.resolve(process.env.FATE_GUI_DATA_DIR) : path.join(os.homedir(), '.pi', 'fateGUI'), 'crash-reports'),
  () => settings.get().crashTelemetryEnabled === true,
  () => app.getVersion(),
);
process.on('uncaughtException', (error) => {
  crashTelemetry.recordLocalFault(instanceProfile.slot, 'uncaughtException');
  void crashTelemetry.record(error.stack ?? String(error)).catch(() => undefined);
});
process.on('unhandledRejection', (reason) => {
  crashTelemetry.recordLocalFault(instanceProfile.slot, 'unhandledRejection');
  const stack = reason instanceof Error ? (reason.stack ?? reason.message) : String(reason);
  void crashTelemetry.record(stack).catch(() => undefined);
});
app.on('render-process-gone', (_event, _contents, { reason, exitCode }) => {
  if (reason === 'clean-exit') return;
  crashTelemetry.recordLocalFault(instanceProfile.slot, 'render-process-gone', { reason, exitCode });
  void crashTelemetry.record(`render-process-gone ${reason} ${exitCode}`).catch(() => undefined);
});
app.on('child-process-gone', (_event, { reason, exitCode }) => {
  if (reason !== 'clean-exit') crashTelemetry.recordLocalFault(instanceProfile.slot, 'child-process-gone', { reason, exitCode });
});
const legacyAutomations = new LegacyAutomations(logs);
let browserHost: BrowserHost | null = null;
const browserBridge = new BrowserRuntimeBridge(
  () => browserHost?.current() ?? null,
  async () => {
    const owner = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((window) => !window.isDestroyed()) ?? null;
    if (!browserHost || !owner) throw new Error('Open a Fate UI window before using browser tools.');
    const service = await browserHost.ensure(owner);
    service.setMode('agent');
    return service;
  },
  (root) => browserHost?.currentForSession(root.projectPath, root.sessionId) ?? null,
  async (root) => {
    const owner = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((window) => !window.isDestroyed()) ?? null;
    if (!browserHost || !owner) throw new Error('Open a Fate UI window before using browser tools.');
    const service = await browserHost.ensureForSession(owner, root.projectPath, root.sessionId);
    service.setMode('agent');
    return service;
  },
  () => browserHost?.onRootChanged(),
);
// Initialized once after Electron is ready; the factory owns all Pi and saved-Agent lifetimes.
let core: FateCore | null = null;
let coreStartup: Promise<FateCore> | null = null;
let hostStopping = false;
let startupFailed = false;
let desktopTray: Tray | null = null;
let runtime: PiRuntimeService;
let connections: DesktopConnectionRouter | null = null;
let remoteOutcomes: RemoteOutcomeStore | null = null;
let monitorWatches: DesktopMonitorWatches | null = null;
let monitorShutdown: Promise<void> | null = null;
const projects = new ProjectService(undefined, undefined, Boolean(portableRun));
const files = new FilesystemService(undefined, new DesktopFileActions());
const git = new GitService(files, undefined, undefined, hostCheckoutOwnership());
const updateInstaller = createProductionUpdateInstaller({
  openPath: (filePath) => shell.openPath(filePath),
  showItemInFolder: (filePath) => shell.showItemInFolder(filePath),
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  launchArgs: process.argv.slice(1),
  onLinuxHandoff: ({ notePath }) => {
    dialog.showMessageBoxSync({
      type: 'info',
      title: 'Update ready',
      message: 'Fate UI will close to install the update.',
      detail: `If the update fails or is interrupted and Fate UI cannot start, recovery instructions are saved at:\n\n${notePath}`,
      buttons: ['Continue'],
    });
  },
  quit: () => app.quit(),
  warn: (message) => logs.write('warn', 'updates', message),
});
const updates = new UpdateService(path.join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'PRODVER'), {
  openExternal: (url) => shell.openExternal(url),
  downloadDir: path.join(app.getPath('userData'), 'updates'),
  reportState: (state) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed() && isTrustedRendererUrl(window.webContents.getURL(), rendererPolicy)) {
        window.webContents.send(ipcChannels.updatesState, state);
      }
    }
  },
  resolveAction: updateInstaller.resolveAction,
  launchInstaller: updateInstaller.install,
  warn: (error) => logs.write('warn', 'updates', error instanceof Error ? error.message : String(error)),
});
const windowState = new WindowStateService(logs);
const music = new MusicService();
const computerUse = new ComputerUseService(logs);
const rendererNetworkProxy = new PublicHttpsProxy();
const speech = new SpeechService(logs);
let voiceTarget: () => Electron.WebContents | null = () => null;
let heldTarget: Electron.WebContents | null = null;
const eligibleVoiceTarget = (contents: Electron.WebContents | null | undefined): contents is Electron.WebContents =>
  !!contents && !contents.isDestroyed() && !contents.isCrashed() && !contents.isLoadingMainFrame()
  && BrowserWindow.fromWebContents(contents)?.webContents === contents && isTrustedRendererUrl(contents.getURL(), rendererPolicy);
const hotkey = new GlobalHotkeyService(logs, (action) => {
  const owner = voiceTarget();
  if (action === 'start' && owner) return;
  const target = owner ?? [BrowserWindow.getFocusedWindow(), dispatcher.activeHandle(), ...BrowserWindow.getAllWindows()]
    .find((window) => window && !window.isDestroyed() && eligibleVoiceTarget(window.webContents))?.webContents;
  if (!eligibleVoiceTarget(target)) return;
  if (action === 'start') heldTarget = target;
  target.send(ipcChannels.voiceHotkey, { action, source: 'hotkey' });
}, () => {
  const target = heldTarget;
  heldTarget = null;
  if (eligibleVoiceTarget(target)) target.send(ipcChannels.voiceHotkey, { action: 'stop', source: 'hotkey' });
});
let terminal: TerminalService;

const rendererPath = path.join(currentDirectory, '../renderer/index.html');
const rendererPolicy = createTrustedRendererPolicy(rendererPath, developmentUrl);

// Fate UI supports more than one window in the same process. Every window
// shares one Pi runtime, and runtime events are broadcast to all of them, so
// two windows open on the same session stay in sync without a second process.
const dispatcher = new LaunchDispatcher<BrowserWindow>({
  isLive: (window) => !window.isDestroyed(),
  reportLaunchError,
  onLastWindowClosed: () => {
    void browserHost?.reset().catch((error: unknown) => {
      logs.write('warn', 'browser', `Browser shutdown failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  },
});
dispatcher.setPendingProjectPath(initialProjectPath);

function consumeLaunchError(): unknown {
  const error = initialLaunchError;
  initialLaunchError = null;
  return error;
}

function reportLaunchError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  logs.write('error', 'launcher', `Could not open the requested project: ${message}`);
  const owner = dispatcher.activeHandle() ?? undefined;
  const options = {
    type: 'error' as const,
    title: 'Fate UI could not open this project',
    message: 'The requested project could not be opened.',
    detail: message,
    buttons: ['OK'],
  };
  void (owner ? dialog.showMessageBox(owner, options) : dialog.showMessageBox(options));
}

let shutdownExitReady = false;
let updateShutdown: Promise<unknown> | undefined;
const shutdown = new ShutdownCoordinator({
  onBeforeDispose: () => {
    // The desktop coordinator stays the sole exit owner. Fence the core now,
    // before terminal teardown or any asynchronous host cleanup.
    hostStopping = true;
    updateShutdown = updates.close();
    monitorShutdown = monitorWatches?.dispose() ?? null;
    core?.shutdownCore();
    rememberWindowPlacement(dispatcher.activeHandle(), windowState);
    desktopTray?.destroy();
    desktopTray = null;
  },
  disposeSync: () => { terminal?.dispose(); music.dispose(); computerUse.dispose(); rendererNetworkProxy.dispose(); },
  disposeAsync: () => [
    connections?.close() ?? Promise.resolve(),
    monitorShutdown ?? Promise.resolve(),
    updateShutdown ?? Promise.resolve(),
    core?.shutdownCore() ?? coreStartup?.then((created) => created.shutdownCore()) ?? Promise.resolve({ status: 'settled' as const }),
    speech.dispose(),
    hotkey.dispose(),
    windowState.flush(),
    remoteOutcomes?.flush() ?? Promise.resolve(),
    browserHost ? browserHost.reset() : Promise.resolve(),
  ],
  onClean: () => recovery?.markClean(),
  onError: (error) => logs.write('warn', 'app', `Application shutdown failed: ${error instanceof Error ? error.message : String(error)}`),
  onExit: (status) => {
    if (status === 'incomplete') logs.write('error', 'app', 'Shutdown incomplete; recovery status is uncertain.');
    void (connections?.closeForShutdown() ?? Promise.resolve()).then(() => {
      portableRun?.cleanup();
      shutdownExitReady = true;
      app.exit(desktopStartupExitCode(startupFailed, status));
    }, (error: unknown) => {
      logs.write('error', 'app', `SSH shutdown could not be confirmed: ${error instanceof Error ? error.message : String(error)}`);
      portableRun?.cleanup();
      shutdownExitReady = true;
      app.exit(desktopStartupExitCode(startupFailed, status));
    });
  },
});

function wireSmoke(window: BrowserWindow): void {
  window.webContents.once('did-finish-load', () => {
    void (async () => {
      await runProductionSmoke({
        speech,
        music,
        settings,
        smokeTerminalRuntime,
        smokeRenderer: async () => {
          await runUpdaterSmoke(
            () => window.webContents.executeJavaScript('window.piDesktop.getUpdateState()'),
            () => window.webContents.executeJavaScript('window.piDesktop.installUpdate()'),
          );
          if (app.isPackaged && (process.platform !== 'linux' || process.getuid?.() !== 0)) updateInstaller.resolveAction();
          await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
            const deadline = Date.now() + 10000;
            let readySince = null;
            const check = () => {
              const shell = document.querySelector('#root .app-shell');
              const ready = shell && shell.getBoundingClientRect().height > 0
                && document.querySelector('[data-bridge-status="ready"]');
              if (!ready) readySince = null;
              else if (readySince === null) readySince = Date.now();
              if (readySince !== null && Date.now() - readySince >= 500) return resolve();
              if (Date.now() >= deadline) return reject(new Error('Application interface did not render'));
              setTimeout(check, 50);
            };
            check();
          })`);
        },
        cwd: process.cwd(),
        streamSmokeEnabled: process.env.PI_DESKTOP_SPEECH_STREAM_SMOKE === '1',
        now: () => performance.now(),
        log: (line) => console.log(line),
        error: (line) => console.error(line),
        quit: () => app.quit(),
        exit: (code) => app.exit(code),
      });
    })();
  });
}

let windows: ReturnType<typeof createAppWindowFactory>;
let openAppWindow: (() => void) | undefined;
let pendingConnectionProfile = parseConnectionProfile(process.argv);
async function openLaunchConnection(profile: string): Promise<void> {
  if (!connections) { pendingConnectionProfile = profile; return; }
  const matches = connections.listProfiles().filter((item) => item.id === profile || item.label === profile);
  if (matches.length !== 1) throw new Error('Select one approved connection profile.');
  dispatcher.setPendingProjectPath(null);
  const selected = await connections.select({ kind: 'remote', profileId: matches[0]!.id });
  await connections.connect({ generation: selected.generation }, () => true);
}


// Register this before app readiness work begins. A second launch can arrive
// while the proxy, settings, or first window is still starting; the dispatcher
// keeps the latest project pending until the renderer can accept it.
if (instanceProfile.mode === 'single' && instancePrimaryApp) {
  app.on('second-instance', (_event, commandLine, workingDirectory, additionalData) => {
    // A contender probes occupied Chromium slots; this is not a request to
    // focus the owner or forward a project/connection into its live runtime.
    if (isMultiInstanceProbe(commandLine, additionalData) || hostStopping || startupFailed) return;
    openAppWindow?.();
    try {
      const connectionProfile = parseConnectionProfile(commandLine);
      if (connectionProfile) { void openLaunchConnection(connectionProfile).catch(reportLaunchError); return; }
      const forwardedProjectPath = parseForwardedProjectPath(commandLine, workingDirectory, additionalData);
      if (forwardedProjectPath) dispatcher.dispatch(forwardedProjectPath);
    } catch (error) {
      reportLaunchError(error);
    }
  });
}

app.whenReady().then(async () => {
  if (!instancePrimaryApp) return;
  let cancelledWindowsElevation = false;
  if (process.platform === 'win32' && !portableRun && elevationParentPid === null && await settings.readStartupElevationPreference() && !isElevated()) {
    if (hostStopping || await relaunchElevated({
      projectPath: dispatcher.getPendingProjectPath(),
      connectionProfile: pendingConnectionProfile,
      newInstance: newInstanceRequested,
    })) return;
    cancelledWindowsElevation = true;
  }
  if (hostStopping) return;
  let confirmUpdateRecovery: (() => void) | null = null;
  try {
    confirmUpdateRecovery = await recoverLinuxAppImage(process.env.APPIMAGE, process.execPath, process.resourcesPath, app.isPackaged, process.argv.slice(1));
  } catch (error) {
    logs.write('warn', 'updates', `Update recovery needs attention: ${error instanceof Error ? error.message : String(error)}`);
  }
  const nativeConnectionRoot = path.join(process.env.FATE_GUI_DATA_DIR ? path.resolve(process.env.FATE_GUI_DATA_DIR)
    : path.join(os.homedir(), '.pi', 'fateGUI'), 'connections', 'v1');
  const targetStore = new ConnectionSelectionStore(path.join(nativeConnectionRoot, 'target.json'));
  const connectionProfilesFile = process.env.FATE_DESKTOP_CONNECTION_PROFILES
    ? path.resolve(process.env.FATE_DESKTOP_CONNECTION_PROFILES) : path.join(nativeConnectionRoot, 'profiles.json');
  remoteOutcomes = new RemoteOutcomeStore(path.join(nativeConnectionRoot, 'outcomes.json'));
  const outcomeStore = remoteOutcomes;
  const [selectedTarget, profileResult, outcomeResult] = await Promise.all([
    targetStore.load().catch((): ConnectionSelection => {
      // Unreadable/corrupt selection is NOT proof of a local target. Explicit local selection clears this fence.
      logs.write('warn', 'connections', 'Saved desktop target unavailable; explicit target selection is required.');
      return { kind: 'remote', profileId: '00000000-0000-4000-8000-000000000003' };
    }),
    ConnectionProfileStore.fromFile(connectionProfilesFile).then(
      (profiles) => ({ profiles, writable: true }),
      () => {
        logs.write('warn', 'connections', 'Approved desktop connection profiles unavailable.');
        return { profiles: new ConnectionProfileStore(), writable: false };
      },
    ),
    outcomeStore.load().then(
      (outcomes) => ({ outcomes, available: true }),
      () => {
        logs.write('warn', 'connections', 'Remote command recovery state unavailable; remote mutations are disabled.');
        return { outcomes: [] as PendingRemoteOutcome[], available: false };
      },
    ),
  ]);
  if (hostStopping) return;
  const approvedProfiles = profileResult.profiles;
  const profilesWritable = profileResult.writable;
  const initialOutcomes = outcomeResult.outcomes, outcomeStorage = outcomeResult.available;
  const connectionEditor = profilesWritable ? new ConnectionProfileEditor(approvedProfiles, connectionProfilesFile, async (ownerId) => {
    const owner = BrowserWindow.getAllWindows().find((window) => !window.isDestroyed() && window.webContents.id === ownerId);
    if (!owner) throw new Error('The initiating window is unavailable.');
    const result = await dialog.showOpenDialog(owner, { title: 'Choose the private Fate client credential',
      properties: ['openFile'], filters: [{ name: 'Client credential', extensions: ['json'] }] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  }, async (ownerId, { baseUrl, hostId, workspacePins }) => {
    const owner = BrowserWindow.getAllWindows().find((window) => !window.isDestroyed() && window.webContents.id === ownerId);
    if (!owner) throw new Error('The initiating window is unavailable.');
    const workspaces = workspacePins.map((pin) => `${pin.workspaceId} (generation ${pin.workspaceGeneration})`).join('\n');
    const result = await dialog.showMessageBox(owner, { type: 'question', title: 'Approve private HTTPS host',
      message: 'Approve this destination for the selected Fate client credential?',
      detail: `${baseUrl}\nServer ID: ${hostId}\nWorkspace:\n${workspaces}\n\nCompare these values with the execution host through a trusted channel. Saving does not connect.`,
      buttons: ['Cancel', 'Save private HTTPS host'], cancelId: 0, defaultId: 0, noLink: true });
    return result.response === 1;
  }) : undefined;
  connections = new DesktopConnectionRouter(approvedProfiles, { outcomeStorage, saveOutcomes: (outcomes) => outcomeStore.save(outcomes) }, {
    initialSelection: selectedTarget, initialOutcomes, persistSelection: (selection) => targetStore.save(selection),
  });
  if (pendingConnectionProfile) {
    const profile = pendingConnectionProfile; pendingConnectionProfile = null;
    await openLaunchConnection(profile);
  }
  const google = new GoogleAccount({
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (text) => safeStorage.encryptString(text),
    decrypt: (data) => safeStorage.decryptString(data),
  }, (url) => shell.openExternal(url));
  if (portableRun && process.env.PI_DESKTOP_SMOKE !== '1' && process.env.FATE_PORTABLE_NO_PROMPT !== '1') {
    const importFrom = async (folder: string) => {
      const summary = await importPortableFolder(folder, portableRun.dataRoot);
      logs.write('info', 'portable', `Imported from selected folder: auth=${summary.auth} models=${summary.models} mcpServers=${summary.mcpServers}`);
    };
    if (process.env.FATE_PORTABLE_IMPORT_DIR?.trim()) {
      await importFrom(path.resolve(process.env.FATE_PORTABLE_IMPORT_DIR.trim()));
    } else {
      const choice = await dialog.showMessageBox({
        type: 'question',
        title: 'Fate UI Portable',
        message: 'Start fresh, or load credentials and MCP from a folder?',
        detail: 'This run keeps everything in memory-local scratch and starts clean next time. Loading reads auth.json, models.json, mcp-servers.json, or mcp.json from one folder you pick; nothing is written back to that folder.',
        buttons: ['Start fresh', 'Load from a folder…'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (choice.response === 1) {
        const picked = await dialog.showOpenDialog({
          title: 'Choose a folder with credentials or MCP config',
          properties: ['openDirectory'],
        });
        if (!picked.canceled && picked.filePaths[0]) await importFrom(picked.filePaths[0]);
      }
    }
  }
  coreStartup = createFateCore({
    paths: createDesktopFatePaths({ piAgentDir: getAgentDir() }),
    ...(process.env.FATE_STATE_PERSISTENCE === undefined ? {} : { statePersistence: resolveStatePersistenceBackend(process.env.FATE_STATE_PERSISTENCE) }),
    instanceSlot: instanceProfile.slot,
    logs,
    settings,
    // Desktop trust is committed only by ProjectService after the native decision.
    // The registry never accepts a renderer-supplied registration or path authority.
    workspaceRegistration: { isRegistered: (root) => {
      const active = projects.getCurrent();
      return active?.trusted === true && active.path === root;
    } },
    workspaceMembership: (identity) => identity.adapter === 'local-ipc',
    browserIntegration: browserBridge,
    computerUse,
    providerAuthUrlPresenter: { present: (url) => shell.openExternal(url) },
    attention: { sessionSettled: () => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed() && !window.isFocused()) window.flashFrame(true);
      }
    } },
    savedAgents: { scheduleRoutines: false, legacy: legacyAutomations,
      notify: (change, osNotification) => { notifyAgentRun(change, osNotification && !BrowserWindow.getFocusedWindow()); } },
    google,
    googleDesktopTargetGeneration: () => connections?.localTargetGeneration ?? null,
  });
  const [started] = await Promise.all([coreStartup, windowState.load()]);
  core = started;
  if (!hostStopping && started.statePersistence === 'native-durable') {
    recovery = new RecoverySnapshotService(RecoverySnapshotService.defaultFilePath(instanceProfile.slot));
    await recovery.load();
  }
  if (hostStopping) { core.shutdownCore(); return; }
  runtime = core.runtime.asRouter();
  terminal = new TerminalService(files, runtime, settings, logs);
  windows = createAppWindowFactory({
    logs, windowState, terminal, dispatcher, reportLaunchError, consumeLaunchError, rendererPolicy,
    canCloseToTray: () => !hostStopping && !startupFailed && canParkOnDesktopTray(desktopTray),
    preloadPath: path.join(currentDirectory, '../preload/index.cjs'), rendererPath,
    ...(process.env.PI_DESKTOP_SMOKE === '1' ? { installSmoke: wireSmoke } : {}),
    ...(developmentUrl ? { developmentUrl } : {}),
  });
  const proxyUrl = await rendererNetworkProxy.start();
  const browserHistory = new BrowserHistoryRepository();
  browserHost = new BrowserHost({
    isLocal: () => !hostStopping && connections?.isLocal !== false,
    currentProject: () => connections?.isLocal === false ? null : runtime.getState(false).project,
    currentPermissionLevel: () => connections?.isLocal === false ? 'read-only' : runtime.getState(false).permissionLevel ?? 'read-only',
    sessionPermissionLevel: (projectPath, sessionId) => browserBridge.permissionForSession({ projectPath, sessionId }) ?? 'read-only',
    bridge: browserBridge,
    history: browserHistory,
    emit: (owner, event) => {
      if (connections?.isLocal !== false && !owner.isDestroyed()) owner.webContents.send(ipcChannels.browserEvents, browserEventBatchSchema.parse([event]));
    },
    command: (owner, command) => {
      if (connections?.isLocal !== false && !owner.isDestroyed()) owner.webContents.send(ipcChannels.appCommand, appCommandSchema.parse(command));
    },
  });
  const developmentBypass = developmentUrl ? new URL(developmentUrl).host : null;
  session.defaultSession.protocol.handle(MEDIA_SCHEME, (request) => {
    const media = music.openMediaRequest(request.method, request.url, request.headers.get('range'));
    if (!('file' in media)) return new Response('Media unavailable', { status: media.status });
    const headers = new Headers({
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'Content-Length': String(media.end - media.start + 1),
      'Content-Type': media.contentType,
      'X-Content-Type-Options': 'nosniff',
    });
    if (media.status === 206) headers.set('Content-Range', `bytes ${media.start}-${media.end}/${media.totalBytes}`);
    const body = media.headOnly
      ? null
      : Readable.toWeb(createReadStream(media.file, { start: media.start, end: media.end })) as ReadableStream<Uint8Array>;
    return new Response(body, { status: media.status, headers });
  });
  await session.defaultSession.setProxy({
    mode: 'fixed_servers',
    proxyRules: proxyUrl,
    // Chromium bypasses loopback implicitly. Remove that exception in packaged
    // builds so HTTPS redirects and DNS rebinding cannot reach local services;
    // development bypasses only Vite's exact host and port.
    proxyBypassRules: developmentBypass ? `<-loopback>,${developmentBypass}` : '<-loopback>',
  });
  logs.write('info', 'app', `Fate UI ${app.getVersion()} started in instance slot ${instanceProfile.slot}.`);
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const mediaTypes = 'mediaTypes' in details ? details.mediaTypes : undefined;
    const allowed = () => permission === 'media' && details.isMainFrame && !webContents.isDestroyed()
      && (isTrustedRendererUrl(details.requestingUrl, rendererPolicy)
        || (!rendererPolicy.developmentOrigin && ['file://', 'file:///'].includes(details.requestingUrl)))
      && BrowserWindow.fromWebContents(webContents)?.webContents === webContents
      && isTrustedAudioPermissionRequest(rendererPolicy, { documentUrl: webContents.getURL(), mediaTypes });
    if (allowed() && process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('microphone') === 'not-determined') {
      void systemPreferences.askForMediaAccess('microphone').then((granted) => callback(granted && allowed()), () => callback(false));
    } else callback(allowed());
  });
  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => (
    permission === 'media'
    && details.isMainFrame && details.mediaType === 'audio'
    && !!webContents && BrowserWindow.fromWebContents(webContents)?.webContents === webContents
    && isTrustedAudioPermissionRequest(rendererPolicy, {
      // Packaged pages report the broad `file://` origin; the exact WebContents URL is the security boundary.
      documentUrl: webContents?.getURL(),
      requestingOrigin,
      mediaTypes: ['audio'],
    })
  ));
  if (settings.get().computerUseElevated) {
    if (isElevated()) {
      void computerUse.setEnabled(true);
    } else if (process.platform !== 'win32') {
      if (await relaunchElevated()) return;
      await settings.set({ ...settings.get(), computerUseElevated: false });
    } else if (cancelledWindowsElevation) {
      await settings.set({ ...settings.get(), computerUseElevated: false });
    }
  }
  if (hostStopping) return;
  const desktopRuntime = core.runtime;
  const monitorConnectors = new McpConfigService(core.paths.dataRoot);
  const desktopWatches = new DesktopMonitorWatches({
    isLocal: () => !hostStopping && connections?.isLocal === true,
    trustedRoots: () => projects.trustedProjectPaths(),
    connectors: () => monitorConnectors.list(),
    withConnectors: (use) => monitorConnectors.withCurrent(use),
    confirmModelReply: async (source, modelLabel, signal) => {
      const owner = BrowserWindow.getFocusedWindow();
      if (!owner || owner.isDestroyed() || signal.aborted) return false;
      const target = source.kind === 'github-pr' ? `pull request #${source.prNumber}` : `Actions run ${source.runId}`;
      const { response } = await dialog.showMessageBox(owner, {
        type: 'question', title: 'Monitor reply', message: 'Let the chat model reply when CI finishes?',
        detail: `${source.repo} · ${target}\nCommit: ${source.sha}\nModel: ${modelLabel}\n\nOnly this pinned target and its result will be sent in one no-tools request. No chat history or logs are sent.`,
        buttons: ['Status only', 'Allow model reply'], defaultId: 0, cancelId: 0, noLink: true, signal,
      });
      return !signal.aborted && !owner.isDestroyed() && response === 1;
    },
    autonomousTarget: ({ workspaceRoot, sessionId }, owner) => {
      const service = desktopRuntime.peekWorkspace(owner?.rootWorkspaceRoot ?? workspaceRoot);
      if (!service) return null;
      const { project } = service.getState(false);
      if (project?.path !== (owner?.rootWorkspaceRoot ?? workspaceRoot) || !project.trusted) return null;
      if (owner) return owner.workspaceRoot === workspaceRoot && owner.sessionId === sessionId ? service.createChildMonitorWatchTarget(owner) : null;
      if (project.agentId) return null;
      return service.createMonitorWatchTarget(sessionId, () => desktopRuntime.hasQueuedWorkspaceWork(workspaceRoot));
    },
    subagentOwners: ({ workspaceRoot, sessionId }) => desktopRuntime.peekWorkspace(workspaceRoot)?.childMonitorWatchOwners(sessionId, workspaceRoot) ?? [],
    selectedTarget: ({ workspaceRoot, sessionId }) => {
      const service = desktopRuntime.getFocused();
      const { project, sessionId: selected } = service.getState(false);
      if (project?.path !== workspaceRoot || !project.trusted || project.agentId || selected !== sessionId
        || desktopRuntime.peekWorkspace(workspaceRoot) !== service) return null;
      return service.createMonitorWatchTarget(sessionId, () => desktopRuntime.hasQueuedWorkspaceWork(workspaceRoot));
    },
  });
  monitorWatches = desktopWatches;
  const chatWatchStarter: import('./pi/monitor/ChatWatchTool').ChatWatchStarter = (scope, input, current, signal, autonomous, owner) => {
    const resolve = async (pending: AbortSignal) => {
      if (input.target === 'mcp_event') {
        const { connector, eventId, revision } = input;
        return { kind: 'mcp' as const, connector, eventId, revision };
      }
      return resolveGitHubWatch(scope.workspaceRoot, input.target === 'github_url' ? { url: input.url } : {}, pending);
    };
    return autonomous ? desktopWatches.startAutonomous(scope, resolve, current, signal, owner) : desktopWatches.startChat(scope, resolve, current, signal);
  };
  chatWatchStarter.autonomousEnabled = () => settings.get().autonomousGitHubWatches === true;
  desktopRuntime.setChatWatchStarter(chatWatchStarter);
  desktopRuntime.setChildMonitorTargetInvalidation((owner) => desktopWatches.clearOwner(owner));
  desktopRuntime.setMonitorWorkspacePins((root) => desktopWatches.hasActiveWork(root));
  desktopRuntime.subscribeMonitorTargetInvalidation((root, sessionId) => desktopWatches.clear(root, sessionId));
  const mainCommands = registerIpc({ runtime, ...(useCoreIpcAdapter ? { core } : { monitorCore: core }), connections, ...(connectionEditor ? { connectionEditor } : {}), projects, files, git, settings, learning: core.learning, ...(core.savedAgents ? { agents: core.savedAgents } : {}), google, terminal, logs, music, computerUse, speech, hotkey, updates, ...(recovery ? { recovery } : {}), browser: browserHost, attestations: core.attestations, checkpoints: new CheckpointRestoreService(core.attestations, core.checkpoints), newWindow: () => windows.createWindow(), rendererPolicy, monitorWatches: desktopWatches, ...(portableRun ? { portable: true } : {}) });
  // Refresh every models.dev-managed provider's model list once per Fate GUI
  // start. Runs beside startup, never blocking it; offline keeps the cache.
  // A saved remote target never starts local scheduled work or an automatic provider refresh.
  // Returning to local is explicit; there is no failure handler that invokes either startup path.
  if (connections.isLocal) {
    core.savedAgents?.start();
    void runtime.refreshManagedModelsDevProviders().catch((error) => {
      logs.write('warn', 'providers', `models.dev catalog refresh failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
  connections.subscribe((state) => {
    if (state.kind !== 'local') desktopWatches.clear();
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && state.kind === 'remote') browserHost?.setAppOverlay(window, true);
    }
  });
  voiceTarget = mainCommands.voiceTarget;
  dispatcher.setOpener(mainCommands.openProjectPath);
  void hotkey.applySpeechSettings(settings.get().speech).then((status) => {
    if (status.reason) logs.write('warn', 'speech', status.reason);
  });
  if (hostStopping) return;
  windows.installMenu();
  const initialWindow = windows.createWindow({ initial: true });
  if (app.isPackaged && !portableRun && process.env.PI_DESKTOP_SMOKE !== '1') {
    void settings.load().then((saved) => updates.setChannel(saved.betaUpdates)).catch((error: unknown) => {
      logs.write('warn', 'updates', error instanceof Error ? error.message : String(error));
    });
  }
  let initialRendererReady = false;
  let initialWindowShown = false;
  const confirmUpdateStartup = () => {
    if (!initialRendererReady || !initialWindowShown || initialWindow.isDestroyed() || hostStopping || startupFailed) return;
    ipcMain.removeListener(ipcChannels.rendererReady, onRendererReady);
    confirmUpdateRecovery?.();
    confirmUpdateRecovery = null;
    acknowledgeLinuxUpdate(app.isPackaged, instancePrimaryApp);
  };
  const onRendererReady = (event: IpcMainEvent) => {
    if (event.sender !== initialWindow.webContents || event.senderFrame !== initialWindow.webContents.mainFrame
      || !isTrustedRendererUrl(event.senderFrame.url, rendererPolicy)) return;
    initialRendererReady = true;
    confirmUpdateStartup();
  };
  ipcMain.on(ipcChannels.rendererReady, onRendererReady);
  initialWindow.once('closed', () => ipcMain.removeListener(ipcChannels.rendererReady, onRendererReady));
  initialWindow.once('ready-to-show', () => { initialWindowShown = true; confirmUpdateStartup(); });
  openAppWindow = () => {
    if (!hostStopping && !startupFailed) windows.openWindow();
  };
  if (!portableRun) try {
    desktopTray = createDesktopTray({
      openWindow: openAppWindow,
      newWindow: () => { if (!hostStopping && !startupFailed) windows.createWindow(); },
      hideWindows: () => windows.hideWindows(),
    });
  } catch (error) {
    logs.write('warn', 'app', `Desktop tray unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
  app.on('activate', openAppWindow);
}).catch((error: unknown) => {
  startupFailed = true;
  const failure = desktopStartupFailure(error);
  try {
    logs.write('error', 'app', failure.message);
    console.error(`${failure.title}: ${failure.message}`);
    console.error(error);
    // Profile ownership can fail before any renderer/window exists. Never
    // expose SDK error text or owner diagnostics through this native notice.
    dialog.showErrorBox(failure.title, failure.message);
  } finally {
    // Only this failed contender exits, through the existing disposal owner.
    app.quit();
  }
});

app.on('before-quit', (event) => {
  const shuttingDown = shutdown.requestShutdown();
  if (process.platform === 'darwin') portableRun?.cleanup();
  if (shuttingDown || !shutdownExitReady) event.preventDefault();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
