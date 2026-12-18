import { app, BrowserWindow, globalShortcut, powerMonitor, screen, webContents } from 'electron';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { emptyInputSchema, type SpeechSettings } from '../../shared/contracts/ipc';
import { liveControlChannels, liveControlFeedSchema, liveControlInputSchema, liveControlStateSchema, type LiveControlState } from '../../shared/contracts/liveControl';
import { COMPUTER_STOP_ACCELERATOR } from '../computer/computerStop';
import { desktopPrivilege } from '../computer/elevation';
import type { DesktopConnectionRouter } from '../connections/DesktopConnectionRouter';
import type { MultiProjectPiRuntime } from '../pi/MultiProjectPiRuntime';
import type { SpeechOwnership } from '../speech/SpeechOwnership';
import type { SpeechService } from '../speech/SpeechService';
import { isTrustedRendererUrl, type TrustedRendererPolicy } from '../security/trustedRenderer';
import { LiveControlCoordinator, LiveControlSetupError, type LiveControlPeer } from './LiveControlCoordinator';
import { LiveControlPreferenceStore } from './LiveControlPreferences';
import type { LiveControlProfile } from './previewProfile';

interface Services {
  readonly register: (channel: string, handler: (event: Electron.IpcMainInvokeEvent, input: unknown) => unknown | Promise<unknown>) => void;
  readonly documentGuard: (event: Electron.IpcMainInvokeEvent) => () => boolean;
  readonly rendererPolicy: TrustedRendererPolicy;
  readonly runtime: MultiProjectPiRuntime | undefined;
  readonly connections: DesktopConnectionRouter | undefined;
  readonly reserve: () => (() => void) | null;
  readonly speechSettings: () => SpeechSettings;
  readonly speech: Pick<SpeechService, 'checkLiveControlModel'> | undefined;
  readonly voice: SpeechOwnership;
  readonly profilePath: string;
  readonly preview: LiveControlProfile | undefined;
  readonly historyError: () => void;
}

export function registerLiveControl(services: Services) {
  const { runtime, connections, voice, rendererPolicy, preview } = services;
  const enabled = !!preview && !app.isPackaged && !rendererPolicy.developmentOrigin && !!runtime && !!connections
    && path.resolve(services.profilePath) === preview.dataRoot;
  const audioCurrent = enabled ? preview.audioCurrent : null;
  const source = enabled ? audioCurrent ? 'microphone' : 'fixture' : null;
  const requireCurrentAudio = () => {
    if (!audioCurrent?.()) throw new LiveControlSetupError('The fake audio fixture changed. Restart the preview.');
  };
  let sleeping = false;
  let locked = false;
  const preferences = new LiveControlPreferenceStore(path.join(services.profilePath, 'live-control-preview.json'));
  const broadcast = (id: number, state: LiveControlState) => {
    const sender = webContents.fromId(id);
    if (sender && !sender.isDestroyed() && !sender.isCrashed()) sender.send(liveControlChannels.state, liveControlStateSchema.parse(state));
  };
  const coordinator = new LiveControlCoordinator({
    source, preferences,
    shellIssue: preview && !enabled ? 'Live Control preview requires an isolated, offline desktop build.' : null,
    localGeneration: () => connections?.localTargetGeneration ?? null,
    authorize: async (scope) => {
      const projectCurrent = preview?.pinProject(scope.projectPath);
      if (!projectCurrent) {
        throw new LiveControlSetupError('Open a synthetic project inside the isolated profile’s workspace folder.');
      }
      const focus = runtime?.getFocused();
      const grant = await focus?.authorizeLiveControl(scope, services.historyError);
      return grant ? {
        current: () => runtime?.getFocused() === focus && grant.current() && projectCurrent(),
        record: (activity) => { if (projectCurrent()) grant.record(activity); },
      } : null;
    },
    reserve: () => {
      if (voice.target() || voice.liveControlActive()) throw new Error('Wait for the current speech recording to finish.');
      if (desktopPrivilege() !== 'standard') throw new Error('Open the preview with standard desktop privileges.');
      return services.reserve();
    },
    emergencyStop: (stop) => {
      try {
        if (globalShortcut.isRegistered(COMPUTER_STOP_ACCELERATOR) || !globalShortcut.register(COMPUTER_STOP_ACCELERATOR, stop)) return null;
        return () => globalShortcut.unregister(COMPUTER_STOP_ACCELERATOR);
      } catch { return null; }
    },
    prepareCapture: async (peer, _id, valid, update) => {
      const selected = services.speechSettings();
      if (!audioCurrent || !services.speech || !selected.enabled) throw new LiveControlSetupError('Enable local voice input in Settings → Voice.');
      const issue = await services.speech.checkLiveControlModel(selected.modelId, selected.language);
      if (issue) throw new LiveControlSetupError(issue);
      requireCurrentAudio();
      const attemptId = randomUUID();
      const sender = webContents.fromId(peer.id);
      const current = () => valid() && sameSpeechSettings(selected, services.speechSettings());
      if (!sender || !current()) throw new LiveControlSetupError('The speech device or model changed. Resume to check again.');
      voice.claimLiveControl(sender, attemptId, current, update);
      return {
        deviceId: selected.inputDeviceId,
        start: async () => {
          await voice.start(sender, attemptId, current, selected.modelId, selected.language);
          requireCurrentAudio();
        },
        feed: (audio) => voice.feed(sender, attemptId, audio),
        close: () => voice.release(sender, attemptId),
      };
    },
    publishPreferences: () => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (window.isDestroyed() || !isTrustedRendererUrl(window.webContents.getURL(), rendererPolicy)) continue;
        broadcast(window.webContents.id, coordinator.snapshot(window.webContents.id));
      }
    },
  });

  const peer = (event: Electron.IpcMainInvokeEvent): LiveControlPeer => {
    const sender = event.sender;
    const window = BrowserWindow.fromWebContents(sender);
    const current = services.documentGuard(event);
    const valid = () => current() && !sender.isCrashed() && window?.webContents === sender;
    return {
      id: sender.id,
      valid,
      focused: () => !locked && !sleeping && valid() && !!window?.isVisible() && window.isFocused() && !window.isMinimized(),
      send: (state) => { if (valid()) broadcast(sender.id, state); },
      watch: (pause, stop) => {
        if (!window) return () => undefined;
        const blur = () => pause('Window changed');
        const hide = () => pause('Preview window is hidden');
        const navigate = (navigation: { isMainFrame: boolean; isSameDocument: boolean }) => {
          if (navigation.isMainFrame && !navigation.isSameDocument) stop();
        };
        window.on('blur', blur);
        window.on('hide', hide);
        window.on('minimize', hide);
        window.on('unresponsive', stop);
        window.once('closed', stop);
        sender.on('did-start-navigation', navigate);
        sender.once('render-process-gone', stop);
        sender.once('destroyed', stop);
        return () => {
          window.off('blur', blur);
          window.off('hide', hide);
          window.off('minimize', hide);
          window.off('unresponsive', stop);
          window.off('closed', stop);
          sender.off('did-start-navigation', navigate);
          sender.off('render-process-gone', stop);
          sender.off('destroyed', stop);
        };
      },
    };
  };

  services.register(liveControlChannels.getState, async (event, input) => {
    emptyInputSchema.parse(input);
    return liveControlStateSchema.parse(await coordinator.read(peer(event)));
  });
  services.register(liveControlChannels.control, async (event, input) => {
    const caller = peer(event);
    const request = liveControlInputSchema.parse(input);
    const state = await coordinator.control(caller, request.action === 'capture-ready' && !audioCurrent?.()
      ? { ...request, action: 'capture-lost' } : request);
    return liveControlStateSchema.parse(state);
  });
  services.register(liveControlChannels.feed, (event, input) => coordinator.feed(peer(event), liveControlFeedSchema.parse(input)));

  const onSleep = () => { sleeping = true; coordinator.suspend('System suspended'); };
  const onWake = () => { sleeping = false; };
  const onLock = () => { locked = true; coordinator.suspend('Screen locked'); };
  const onUnlock = () => { locked = false; };
  const displayChanged = () => coordinator.suspend('Display changed');
  const releaseFocus = enabled ? runtime?.onFocusChanged(() => coordinator.recheck()) : undefined;
  const releaseHost = enabled ? connections?.subscribe(() => coordinator.recheck()) : undefined;
  if (enabled) {
    powerMonitor.on('suspend', onSleep);
    powerMonitor.on('resume', onWake);
    powerMonitor.on('lock-screen', onLock);
    powerMonitor.on('unlock-screen', onUnlock);
    screen.on('display-added', displayChanged);
    screen.on('display-removed', displayChanged);
    screen.on('display-metrics-changed', displayChanged);
  }
  return {
    get hasSession() { return coordinator.hasSession; },
    allowsAudio: (sender: Electron.WebContents) => {
      if (!audioCurrent?.()) return false;
      coordinator.recheck();
      return voice.target() === sender || !!coordinator.snapshot(sender.id).session?.capture;
    },
    admitDictation: (claim: () => void) => coordinator.admitDictation(() => {
      if (preview && !audioCurrent?.()) throw new Error('Dictation requires a fake audio fixture in this preview.');
      claim();
    }),
    recheck: () => coordinator.recheck(),
    endForChatTurn: () => coordinator.endForChatTurn(),
    settingsChanged: (previous: SpeechSettings, saved: SpeechSettings) => {
      if (audioCurrent && !sameSpeechSettings(previous, saved)) coordinator.suspend('Voice input changed');
    },
    dispose: () => {
      coordinator.dispose();
      releaseFocus?.();
      releaseHost?.();
      if (enabled) {
        powerMonitor.off('suspend', onSleep);
        powerMonitor.off('resume', onWake);
        powerMonitor.off('lock-screen', onLock);
        powerMonitor.off('unlock-screen', onUnlock);
        screen.off('display-added', displayChanged);
        screen.off('display-removed', displayChanged);
        screen.off('display-metrics-changed', displayChanged);
      }
      return preferences.flush();
    },
  };
}

function sameSpeechSettings(left: SpeechSettings, right: SpeechSettings): boolean {
  return left.enabled === right.enabled && left.modelId === right.modelId && left.language === right.language && left.inputDeviceId === right.inputDeviceId;
}
