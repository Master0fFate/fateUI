import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell, webContents } from 'electron';
import { isElevated, relaunchElevated } from '../computer/elevation';
import { registerLearningIpc } from '../learning/registerLearningIpc';
import { createRuntimeHandlers, createScopedRuntimeHandlers } from '../../core/handlers/runtimeHandlers';
import { effectivePermission, permissionRank } from '../../core/security/PermissionPolicy';
import { createSessionHandlers, createScopedSessionHandlers } from '../../core/handlers/sessionHandlers';
import { createGoalHandlers, createScopedGoalHandlers } from '../../core/handlers/goalHandlers';
import { createTaskHandlers, createScopedTaskHandlers } from '../../core/handlers/taskHandlers';
import { createAgentHandlers, createScopedAgentHandlers } from '../../core/handlers/agentHandlers';
import { createFileHandlers, createScopedFileHandlers } from '../../core/handlers/fileHandlers';
import { createGitHandlers, createScopedGitHandlers } from '../../core/handlers/gitHandlers';
import type { FateCore } from '../../core/FateCore';
import { CoreIpcAdapter } from './CoreIpcAdapter';
import type { DesktopConnectionRouter } from '../connections/DesktopConnectionRouter';
import { registerConnectionIpc } from '../connections/registerConnectionIpc';
import type { ConnectionProfileEditor } from '../connections/ConnectionProfileEditor';
import { registerAgentsIpc } from '../agents/registerAgentsIpc';
import type { AgentHome, AgentsService } from '../agents/AgentsService';
import { appReleaseDisplayVersion, releaseMetadata } from '../releaseMetadata';
import type { LearningService } from '../learning/LearningService';
import { getAgentDir } from '@earendil-works/pi-coding-agent';
import type { GoogleAccount } from '../google/GoogleAccount';
import { GOOGLE_WORKFLOW_HOURS } from '../google/GoogleWorkflow';
import { googleClientInputSchema, googleConnectInputSchema, googleStatusSchema, googleWriteControlInputSchema, googleWriteControlResultSchema } from '../../shared/contracts/google';
import { McpConfigService } from '../pi/McpConfigService';
import { McpService } from '../pi/McpService';
import { PiMigrationService } from '../pi/PiMigrationService';
import type { DesktopMonitorWatches } from '../pi/DesktopMonitorWatches';
import { monitorWatchRequestSchema, monitorWatchScopeSchema, monitorWatchStopSchema } from '../../shared/contracts/monitorWatches';
import packageManifest from '../../../package.json';
import { lstatSync, promises as fs, realpathSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  abortResultSchema,
  appInfoSchema,
  appCommandSchema,
  appSettingsSchema,
  desktopAbortInputSchema,
  compactInputSchema,
  clipboardTextInputSchema,
  clipboardWriteResultSchema,
  emptyInputSchema,
  promptInputSchema,
  sessionMessagingCommand,
  filePathInputSchema,
  getAppInfoInputSchema,
  sessionExportResultSchema,
  gitBranchNameInputSchema,
  gitStatusSchema,
  gitWorktreeInputSchema,
  gitWorktreeSessionResultSchema,
  historyImagesInputSchema,
  historyImagesSchema,
  historyPageInputSchema,
  historyPageSchema,
  ipcChannels,
  imageSaveInputSchema,
  imageSaveResultSchema,
  localImageInputSchema,
  diagnosticsSchema,
  modelsDevAddInputSchema,
  modelsDevListResultSchema,
  modelsDevMutationResultSchema,
  modelsDevProviderDetailSchema,
  modelsDevRemoveInputSchema,
  logListSchema,
  mcpServerListSchema,
  mcpProbeInputSchema,
  mcpProbeResultSchema,
  monitorWatchesSnapshotSchema,
  piMigrationReportSchema,
  piMigrationResultSchema,
  musicClearResultSchema,
  musicDurationsEventSchema,
  computerUseSetEnabledInputSchema,
  computerUseStateSchema,
  musicLoadInputSchema,
  musicQueueResultSchema,
  musicQueueSchema,
  musicStatusSchema,
  musicStreamResultSchema,
  musicStreamSchema,
  musicTrackInputSchema,
  openUpdateDownloadResultSchema,
  piEventBatchSchema,
  openFileResultSchema,
  projectFileReferenceSchema,
  revealProjectResultSchema,
  promptOptimizationInputSchema,
  promptOptimizationResultSchema,
  runtimeImageSchema,
  runtimeStateSchema,
  sessionEntryInputSchema,
  sessionDeleteInputSchema,
  sessionRenameInputSchema,
  forkSessionResultSchema,
  navigateSessionBranchResultSchema,
  deleteSessionBranchResultSchema,
  sessionListSchema,
  projectPathInputSchema,
  projectOpenInputSchema,
  type ProjectSessionTarget,
  projectSessionListInputSchema,
  projectDeleteSessionsResultSchema,
  speechAttemptInputSchema,
  speechCancelResultSchema,
  speechDownloadProgressSchema,
  speechHotkeyStatusSchema,
  speechModelInputSchema,
  speechStatusSchema,
  speechStreamFeedInputSchema,
  speechStreamStartInputSchema,
  speechTranscribeInputSchema,
  speechTranscriptionSchema,
  setPermissionInputSchema,
  recoveryReviewSchema,
  recoveryScopeSchema,
  type RecoveryScope,
  providerLoginStartInputSchema,
  providerLoginRespondInputSchema,
  questionnaireAnswerInputSchema,
  questionnaireBackInputSchema,
  providerLogoutInputSchema,
  terminalAckInputSchema,
  terminalCloseInputSchema,
  terminalCreateInputSchema,
  terminalCreateResultSchema,
  terminalEventSchema,
  terminalResizeInputSchema,
  terminalWriteInputSchema,
  themeCatalogSchema,
  updateCheckResultSchema,
  updateCheckInputSchema,
  updateStateSchema,
  windowControlInputSchema,
  windowStateSchema,
  type AppInfo,
  type ProjectState,
  type AppSettings,
  type RuntimeImage,
  type RuntimeState,
} from '../../shared/contracts/ipc';
import {
  goalMaxEventBatchSchema,
  type GoalMaxEvent,
} from '../../shared/contracts/goalmaxxing';
import {
  taskEventBatchSchema,
  type TaskEvent,
} from '../../shared/contracts/tasks';
import { normalizeError, PiDesktopError } from '../pi/errors';
import { BrowserError } from '../browser/BrowserErrors';
import { browserActionMessage } from '../../shared/browserActionError';
import { enabledModelIdentity } from '../../shared/modelVisibility';
import { encodedImageSize, MAX_PROMPT_IMAGE_BYTES, MAX_PROMPT_IMAGE_DIMENSION, MAX_PROMPT_IMAGE_TOTAL_PIXELS } from '../pi/PiPromptImages';
import type { FilesystemService } from '../files/FilesystemService';
import { readHomeCheckout, switchHomeBranch, type GitService } from '../git/GitService';
import { executionHomeChannels, homeChatOptionsInputSchema, homeChatOptionsSchema, homeFolderSchema, inspectHomeFolderInputSchema, inspectHomeFolderResultSchema,
  selectHomeBranchInputSchema, startHomeChatInputSchema, startHomeChatResultSchema } from '../../shared/contracts/executionHome';
import { canonicalizeProjectPath } from '../projects/ProjectService';
import { readPullRequestReview } from '../git/PullRequestReview';
import { pullRequestReviewChannels, pullRequestReviewInputSchema, pullRequestReviewStatusSchema } from '../../shared/contracts/pullRequestReview';
import type { PiRuntimeService } from '../pi/PiRuntimeService';
import type { ProjectActivation, ProjectService } from '../projects/ProjectService';
import type { SettingsService } from '../settings/SettingsService';
import { registerSkinIpc } from '../settings/registerSkinIpc';
import { registerWordReviewIpc } from './wordReviewIpc';
import type { TerminalService } from '../terminal/TerminalService';
import type { AppLogService } from '../logging/AppLogService';
import type { MusicService } from '../music/MusicService';
import type { ComputerUseService } from '../computer/ComputerUseService';
import type { SpeechService } from '../speech/SpeechService';
import type { GlobalHotkeyService } from '../speech/GlobalHotkeyService';
import { SpeechOwnership } from '../speech/SpeechOwnership';
import type { UpdateService } from '../updates/UpdateService';
import type { RecoverySnapshotService } from '../bootstrap/RecoverySnapshot';
import { buildSessionExport } from '../pi/SessionExport';
import { isTrustedRendererUrl, type TrustedRendererPolicy } from '../security/trustedRenderer';
import type { BrowserHost } from '../browser/BrowserHost';
import type { MutationAttestationLedger } from '../pi/provenance/MutationAttestationLedger';
import type { CheckpointRestoreService } from '../pi/provenance/CheckpointRestore';
import { hooksConfigFile, lspConfigFile } from '../pi/FateSessionExtensions';
import { hookListSchema } from '../../shared/contracts/hooks';
import { usageQueryInputSchema, usageQueryResultSchema } from '../../shared/contracts/usage';
import { usageLedgerFor } from '../pi/usage/UsageLedger';
import { fateDataRoot } from '../pi/FateProviderStorage';
import { lspServerListSchema } from '../../shared/contracts/lsp';
import {
  attestationQueryRequestSchema,
  attestationQueryResultSchema,
  checkpointRestoreRequestSchema,
  checkpointRestoreResultSchema,
  type AttestationQueryRequest,
  type AttestationQueryResult,
} from '../../shared/contracts/mutationAttestation';
import {
  browserAnnotationCreateInputSchema,
  browserAnnotationDismissInputSchema,
  browserAnnotationListSchema,
  browserAnnotationRemoveInputSchema,
  browserAnnotationSchema,
  browserAnnotationUpdateInputSchema,
  browserBoundsSchema,
  browserConfirmationResponseSchema,
  browserControlLevelInputSchema,
  browserHistoryInputSchema,
  browserLinkContextMenuInputSchema,
  browserLinkContextMenuResultSchema,
  browserNavigateInputSchema,
  browserNewTabInputSchema,
  browserOperationResultSchema,
  browserOriginGrantSchema,
  browserOriginInputSchema,
  browserOverlayInputSchema,
  browserSetDeviceEmulationInputSchema,
  browserSnapshotInputSchema,
  browserStateSchema,
  browserTabIdInputSchema,
  browserUiModeInputSchema,
  browserVisibilityInputSchema,
  semanticPageSnapshotSchema,
} from '../../shared/contracts/browser';

const imageSaveFormats: Record<RuntimeImage['mimeType'], { extension: string; name: string }> = {
  'image/png': { extension: 'png', name: 'PNG image' },
  'image/jpeg': { extension: 'jpg', name: 'JPEG image' },
  'image/gif': { extension: 'gif', name: 'GIF image' },
  'image/webp': { extension: 'webp', name: 'WebP image' },
  'image/bmp': { extension: 'bmp', name: 'Bitmap image' },
};

function suggestedImageFileName(label: string, extension: string): string {
  const stem = label.normalize('NFKC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/[. ]+$/gu, '')
    .slice(0, 120)
    .trim();
  return `${stem || 'generated-image'}.${extension}`;
}

export interface IpcServices {
  runtime: PiRuntimeService;
  /** The sole factory-owned Pi runtime. Tests may keep the legacy injected runtime. */
  core?: FateCore;
  monitorCore?: FateCore;
  /** Sole process-wide command target. Remote failure never selects the legacy host. */
  connections?: DesktopConnectionRouter;
  connectionEditor?: ConnectionProfileEditor;
  projects: ProjectService;
  files: FilesystemService;
  git: GitService;
  settings: SettingsService;
  learning?: LearningService;
  agents?: AgentsService;
  google?: GoogleAccount;
  monitorWatches?: DesktopMonitorWatches;
  terminal: TerminalService;
  logs: AppLogService;
  music: Pick<MusicService, 'getStatus' | 'load' | 'resolveTrack' | 'clearQueue' | 'reset' | 'setDurationSink'>;
  computerUse?: Pick<ComputerUseService, 'getState' | 'setEnabled' | 'onState'>;
  speech: Pick<SpeechService, 'setEventSink' | 'setStreamSink' | 'getStatus' | 'download' | 'cancelDownload' | 'remove' | 'transcribe' | 'cancel' | 'streamStart' | 'streamFeed' | 'streamStop' | 'streamCancel'>;
  hotkey: GlobalHotkeyService;
  updates: Pick<UpdateService, 'setChannel' | 'refreshChannel' | 'getState' | 'openDownload' | 'cancel' | 'install'>;
  recovery?: Pick<RecoverySnapshotService, 'remember' | 'peek' | 'markClean'>;
  browser: Pick<BrowserHost, 'ensure' | 'current' | 'setAppOverlay' | 'respondToConfirmation' | 'reset' | 'onRootChanged'>;
  /** Read-only per-project attestation ledger; resolves only the current trusted project. */
  attestations: Pick<MutationAttestationLedger, 'query'>;
  checkpoints?: Pick<CheckpointRestoreService, 'restore'>;
  /** Open another Fate UI window in this same process so it shares the live runtime. */
  newWindow?: () => void;
  rendererPolicy: TrustedRendererPolicy;
}

interface ProjectActivationServices {
  runtime: Pick<PiRuntimeService, 'getState' | 'openProject' | 'closeProject'> & {
    focusProject?: (project: ProjectState) => Promise<RuntimeState>;
  };
  files: Pick<FilesystemService, 'getRootOrNull' | 'setRoot' | 'clearRoot'>;
  settings: { load: () => Promise<Pick<Awaited<ReturnType<SettingsService['load']>>, 'thinkingLevel' | 'defaultModel'> & Partial<Pick<Awaited<ReturnType<SettingsService['load']>>, 'agentTeamMode' | 'disabledModels'>>> };
  terminal: Pick<TerminalService, 'disposeProjectTerminals'>;
  logs: Pick<AppLogService, 'write'>;
  browser?: Pick<BrowserHost, 'onRootChanged'>;
  activationGate?: Pick<ProjectActivationGate, 'hold'>;
}

export type ProjectActivationGate = ReturnType<typeof createProjectActivationGate>;

/**
 * The runtime shows a project as focused before its activation is committed.
 * A scoped read that arrives in that time waits for the result here: it must
 * not be answered against a project the host has not registered yet.
 */
export function createProjectActivationGate() {
  let active: Promise<void> | null = null;
  return {
    async hold<T>(work: () => Promise<T>): Promise<T> {
      let release!: () => void;
      const mine = new Promise<void>((resolve) => { release = resolve; });
      active = mine;
      try { return await work(); } finally {
        if (active === mine) active = null;
        release();
      }
    },
    async settled(): Promise<void> {
      while (active) await active;
    },
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof AggregateError) return [error.message, ...error.errors.map(errorMessage)].filter(Boolean).join(' ');
  return error instanceof Error ? error.message : String(error);
}

function activationError(primary: unknown, rollbackFailures: readonly { label: string; error: unknown }[]): PiDesktopError {
  const normalized = primary instanceof PiDesktopError ? primary.normalized : normalizeError(primary);
  if (rollbackFailures.length === 0) return new PiDesktopError(normalized);
  return new PiDesktopError({
    ...normalized,
    message: `${normalized.message} Rollback also failed: ${rollbackFailures.map(({ label, error }) => `${label}: ${errorMessage(error)}`).join('; ')}`,
  });
}

export function assertProjectActivationIdle(runtime: Pick<PiRuntimeService, 'getState'>, action: string): void {
  const state = runtime.getState(false);
  if ((state.runningSessionCount ?? (state.streaming ? 1 : 0)) > 0 || state.sessionOperation) {
    throw new PiDesktopError({ code: 'RUN_ACTIVE', message: `Stop all active Pi operations before ${action}.`, retryable: true });
  }
}

export async function discardCreatedWorktreeAfterFailure(primary: unknown, discard: () => Promise<void>): Promise<never> {
  try {
    await discard();
  } catch (cleanupError) {
    throw activationError(primary, [{ label: 'created worktree cleanup', error: cleanupError }]);
  }
  throw primary;
}

export function createProjectActivationQueue() {
  let queue: Promise<void> = Promise.resolve();
  let pendingActivations = 0;
  const enqueue = <T>(operation: () => Promise<T>, activation: boolean): Promise<T> => {
    if (activation) pendingActivations += 1;
    const execute = async () => {
      try { return await operation(); } finally {
        if (activation) pendingActivations -= 1;
      }
    };
    const result = queue.then(execute, execute);
    queue = result.then(() => undefined, () => undefined);
    return result;
  };
  return {
    run<T>(operation: () => Promise<T>): Promise<T> {
      return enqueue(operation, true);
    },
    runSerializedMutation<T>(operation: () => T | Promise<T>): Promise<T> {
      return enqueue(async (): Promise<T> => operation(), false);
    },
    runRuntimeMutation<T>(action: string, operation: () => T | Promise<T>): Promise<T> {
      if (pendingActivations > 0) {
        return Promise.reject(new PiDesktopError({ code: 'RUN_ACTIVE', message: `Wait for the project change to finish before ${action}.`, retryable: true }));
      }
      return enqueue(async (): Promise<T> => operation(), false);
    },
  };
}

export function createProjectPathOpener(
  projects: Pick<ProjectService, 'prepareOpenPath'>,
  activationServices: ProjectActivationServices & { runtime: Pick<PiRuntimeService, 'switchSession' | 'newSession'> },
  queueProjectActivation = createProjectActivationQueue(),
) {
  return (projectPath: string, owner?: BrowserWindow, target?: ProjectSessionTarget) => queueProjectActivation.run(async () => {
    // Keep project activation and its destination session in the same queue turn.
    const activation = await projects.prepareOpenPath(projectPath, owner);
    if (!activation) return runtimeStateSchema.parse(activationServices.runtime.getState());
    const state = await activatePreparedProject(activation, activationServices, 'changing projects');
    if (target && state.status !== 'error' && state.project) {
      if ('newSession' in target) return runtimeStateSchema.parse(await activationServices.runtime.newSession());
      if (state.sessionId !== target.sessionId) return runtimeStateSchema.parse(await activationServices.runtime.switchSession(target.sessionId));
    }
    return runtimeStateSchema.parse(state);
  });
}

export function createProjectPathFocuser(
  projects: Pick<ProjectService, 'prepareOpenPath'>,
  activationServices: ProjectActivationServices,
  queueProjectActivation = createProjectActivationQueue(),
) {
  return (projectPath: string, owner?: BrowserWindow) => queueProjectActivation.run(async () => {
    const activation = await projects.prepareOpenPath(projectPath, owner);
    if (!activation) return runtimeStateSchema.parse(activationServices.runtime.getState());
    return runtimeStateSchema.parse(await activatePreparedProject(activation, activationServices, 'changing projects', 'focus'));
  });
}

export function activatePreparedProject(
  activation: ProjectActivation,
  services: ProjectActivationServices,
  action: string,
  runtimeAction: 'open' | 'focus' = 'open',
  assertHomeStartup?: () => void,
) {
  const activate = () => activateWithoutGate(activation, services, action, runtimeAction, assertHomeStartup);
  return services.activationGate ? services.activationGate.hold(activate) : activate();
}

async function activateWithoutGate(
  activation: ProjectActivation,
  { runtime, files, settings, terminal, logs, browser }: ProjectActivationServices,
  action: string,
  runtimeAction: 'open' | 'focus',
  assertHomeStartup?: () => void,
) {
  // Project switches keep background Pi runs alive. Worktree/session creation
  // remains guarded because it mutates the active project's execution context.
  if (action !== 'changing projects') assertProjectActivationIdle(runtime, action);
  const previousProject = runtime.getState(false).project;
  const previousRoot = files.getRootOrNull();
  const defaults = await settings.load();
  if (action !== 'changing projects') assertProjectActivationIdle(runtime, action);
  const activateRuntime = (project: ProjectState, restoring = false) => (runtimeAction === 'focus' || restoring && assertHomeStartup) && runtime.focusProject
    ? runtime.focusProject(project)
    : runtime.openProject(project, { thinkingLevel: defaults.thinkingLevel, defaultModel: enabledModelIdentity(defaults.disabledModels, defaults.defaultModel), ...(defaults.agentTeamMode ? { agentTeamMode: defaults.agentTeamMode } : {}) },
      ...(!restoring && assertHomeStartup ? [assertHomeStartup] as const : []));
  let rootAttempted = false;
  let runtimeAttempted = false;
  let activatedState: Awaited<ReturnType<PiRuntimeService['openProject']>>;
  try {
    assertHomeStartup?.();
    rootAttempted = true;
    await files.setRoot(activation.project.path);
    assertHomeStartup?.();
    runtimeAttempted = true;
    activatedState = await activateRuntime(activation.project);
    if (activatedState.status === 'error') throw new PiDesktopError(activatedState.error ?? { code: 'PI_RUNTIME_ERROR', message: 'Pi failed to activate the project.', retryable: true });
    assertHomeStartup?.();
    await activation.commit();
  } catch (error) {
    const rollbackFailures: { label: string; error: unknown }[] = [];
    if (runtimeAttempted) {
      const closeProjectPath = (runtime as unknown as { closeProjectPath?: (projectPath: string) => Promise<void> }).closeProjectPath;
      if (runtimeAction !== 'focus' && closeProjectPath && previousProject && activation.project.path !== previousProject.path) {
        try { await closeProjectPath(activation.project.path); }
        catch (closeError) { rollbackFailures.push({ label: 'new runtime cleanup', error: closeError }); }
      }
      try {
        const restored = previousProject
          ? await activateRuntime(previousProject, true)
          : await runtime.closeProject();
        if (restored.status === 'error') throw new PiDesktopError(restored.error ?? { code: 'PI_RUNTIME_ERROR', message: 'Pi failed to restore the previous project.', retryable: true });
      } catch (rollbackError) {
        rollbackFailures.push({ label: 'runtime', error: rollbackError });
      }
    }
    if (rootAttempted) {
      try {
        if (previousRoot) await files.setRoot(previousRoot);
        else await files.clearRoot();
      } catch (rollbackError) {
        rollbackFailures.push({ label: 'filesystem', error: rollbackError });
      }
    }
    try {
      await activation.rollback();
    } catch (rollbackError) {
      rollbackFailures.push({ label: 'project persistence', error: rollbackError });
    }
    throw activationError(error, rollbackFailures);
  }
  // A background project can still have an active Pi run. Hide its native
  // browser view, but keep that project's session-scoped service alive.
  browser?.onRootChanged();
  try {
    terminal.disposeProjectTerminals();
  } catch (error) {
    logs.write('error', 'terminal', `Old project terminals could not be fully disposed after project activation: ${errorMessage(error)}`);
  }
  return activatedState;
}

/**
 * Resolve a renderer attestation query against the current TRUSTED project. The
 * project path is owned main-side; the renderer request never carries one. With
 * no trusted project the result is empty (truthful: nothing to report) so the
 * renderer has a single success path and an untrusted project never exposes its
 * ledger through this surface.
 */
export async function resolveAttestationQuery(
  runtime: Pick<PiRuntimeService, 'getState'>,
  ledger: Pick<MutationAttestationLedger, 'query'>,
  request: AttestationQueryRequest,
): Promise<AttestationQueryResult> {
  const project = runtime.getState(false).project;
  if (!project?.trusted) return { rows: [], truncated: false };
  return ledger.query({ projectPath: project.path, limit: request.limit, ...(request.pathPrefix ? { pathPrefix: request.pathPrefix } : {}) });
}

// A WebFrameMain identity can be reused for a new document. Observe the first
// navigation, not only the URL after an awaited project registration or queue.
const documentVersions = new WeakMap<Electron.WebContents, { revision: number }>();
const invocationGuards = new WeakMap<Electron.IpcMainInvokeEvent, () => boolean>();

function register(channel: string, rendererPolicy: TrustedRendererPolicy, handler: (event: Electron.IpcMainInvokeEvent, input: unknown) => unknown | Promise<unknown>): void {
  ipcMain.handle(channel, async (event, input: unknown) => {
    try {
      const sender = event.sender;
      const frame = event.senderFrame;
      const owner = BrowserWindow.fromWebContents(sender);
      if (frame !== sender.mainFrame || !owner || owner.isDestroyed() || !isTrustedRendererUrl(frame.url, rendererPolicy)) {
        throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'IPC is restricted to the application main frame.', retryable: false });
      }
      let version = documentVersions.get(sender);
      if (!version) {
        version = { revision: 0 };
        documentVersions.set(sender, version);
        const tracked = version;
        sender.on('did-start-navigation', (navigation) => {
          if (navigation.isMainFrame && !navigation.isSameDocument) tracked.revision += 1;
        });
      }
      const initialRevision = version.revision;
      invocationGuards.set(event, () => version.revision === initialRevision
        && !sender.isDestroyed() && !owner.isDestroyed() && BrowserWindow.fromWebContents(sender) === owner
        && frame === sender.mainFrame && !frame.isDestroyed() && isTrustedRendererUrl(frame.url, rendererPolicy));
      try { return await handler(event, input); }
      finally { invocationGuards.delete(event); }
    } catch (error) {
      if (channel.startsWith('browser:')) {
        const detail = error instanceof BrowserError ? error : error instanceof PiDesktopError ? error.normalized : null;
        throw new Error(JSON.stringify({
          code: detail?.code ?? 'UNKNOWN',
          message: browserActionMessage(detail?.message, channel === ipcChannels.browserNavigate ? 'Could not open the page. Check the address and your connection, then try again.' : undefined),
          retryable: detail?.retryable ?? true,
        }));
      }
      const normalized = error instanceof PiDesktopError ? error.normalized : normalizeError(error);
      throw new Error(JSON.stringify(normalized));
    }
  });
}

async function applyPendingRecovery(
  runtime: Pick<PiRuntimeService, 'getState' | 'switchSession'>,
  recovery: Pick<RecoverySnapshotService, 'peek' | 'markClean'> | undefined,
): Promise<void> {
  const pending = recovery?.peek();
  if (!pending?.sessionId || !pending.projectPath) return;
  const state = runtime.getState(false);
  if (state.project?.path !== pending.projectPath) return;
  if (state.sessionId !== pending.sessionId) {
    try {
      await runtime.switchSession(pending.sessionId);
    } catch {
      // Keep the dirty snapshot so a later successful open can retry the session restore.
      return;
    }
  }
  await recovery?.markClean();
}

export function registerIpc({ runtime, core, monitorCore, connections, connectionEditor, projects, files, git, settings, learning, agents, google, monitorWatches, terminal, logs, music, computerUse, speech, hotkey, updates, recovery, browser, attestations, checkpoints, newWindow, rendererPolicy }: IpcServices) {
  const sessionHandlers = createSessionHandlers(runtime);
  const runtimeHandlers = createRuntimeHandlers(runtime, (projectPath) => projects.prepareSessionListPath(projectPath));
  const goalHandlers = createGoalHandlers(runtime);
  const taskHandlers = createTaskHandlers(runtime);
  const agentHandlers = createAgentHandlers(runtime);
  const mcpConfig = new McpConfigService();
  const hooksConfig = hooksConfigFile();
  const emptyUsage = { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
  const lspConfig = lspConfigFile();
  const piMigration = new PiMigrationService();
  runtime.setEventSink((events) => {
    if (connections && !connections.isLocal) return;
    recovery?.remember(() => runtime.getState(false));
    let batch: unknown;
    try {
      batch = piEventBatchSchema.parse(events);
    } catch (error) {
      // A batch that fails transport validation must never crash the main
      // process. Tell the renderer to resynchronize and keep running.
      logs.write('error', 'ipc', `A runtime event batch failed transport validation and was dropped: ${error instanceof Error ? error.message : String(error)}`);
      try {
        batch = piEventBatchSchema.parse([{
          type: 'error',
          error: { code: 'PI_RUNTIME_ERROR', message: 'A runtime update failed internal validation and was dropped. Refresh the session to resynchronize.', retryable: true },
          timestamp: Date.now(),
        }]);
      } catch {
        return;
      }
    }
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send(ipcChannels.runtimeEvents, batch);
  });
  let pendingGoalEvents: GoalMaxEvent[] = [];
  let goalEventTimer: ReturnType<typeof setTimeout> | null = null;
  const flushGoalEvents = () => {
    if (goalEventTimer) clearTimeout(goalEventTimer);
    goalEventTimer = null;
    if (connections && !connections.isLocal) { pendingGoalEvents = []; return; }
    if (pendingGoalEvents.length === 0) return;
    let batch: unknown;
    try {
      batch = goalMaxEventBatchSchema.parse(pendingGoalEvents.splice(0, 50));
    } catch (error) {
      logs.write('error', 'ipc', `A goal event batch failed transport validation and was dropped: ${error instanceof Error ? error.message : String(error)}`);
      batch = null;
    }
    if (batch !== null) {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send(ipcChannels.runtimeGoalMaxEvents, batch);
    }
    if (pendingGoalEvents.length > 0) {
      goalEventTimer = setTimeout(flushGoalEvents, 0);
      goalEventTimer.unref?.();
    }
  };
  runtime.setGoalEventSink((event) => {
    if (connections && !connections.isLocal) return;
    pendingGoalEvents.push(event);
    if (pendingGoalEvents.length >= 50) flushGoalEvents();
    else if (!goalEventTimer) {
      goalEventTimer = setTimeout(flushGoalEvents, 16);
      goalEventTimer.unref?.();
    }
  });
  let pendingTaskEvents: TaskEvent[] = [];
  let taskEventTimer: ReturnType<typeof setTimeout> | null = null;
  const flushTaskEvents = () => {
    if (taskEventTimer) clearTimeout(taskEventTimer);
    taskEventTimer = null;
    if (connections && !connections.isLocal) { pendingTaskEvents = []; return; }
    if (pendingTaskEvents.length === 0) return;
    let taskBatch: unknown;
    try {
      taskBatch = taskEventBatchSchema.parse(pendingTaskEvents.splice(0, 50));
    } catch (error) {
      logs.write('error', 'ipc', `A task event batch failed transport validation and was dropped: ${error instanceof Error ? error.message : String(error)}`);
      taskBatch = null;
    }
    if (taskBatch !== null) {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send(ipcChannels.runtimeTaskEvents, taskBatch);
    }
    if (pendingTaskEvents.length > 0) {
      taskEventTimer = setTimeout(flushTaskEvents, 0);
      taskEventTimer.unref?.();
    }
  };
  runtime.setTaskEventSink((event) => {
    if (connections && !connections.isLocal) return;
    pendingTaskEvents.push(event);
    if (pendingTaskEvents.length >= 50) flushTaskEvents();
    else if (!taskEventTimer) {
      taskEventTimer = setTimeout(flushTaskEvents, 16);
      taskEventTimer.unref?.();
    }
  });
  terminal.setEventSink((ownerId, event) => {
    if (connections && !connections.isLocal) return;
    const owner = webContents.fromId(ownerId);
    if (owner && !owner.isDestroyed()) owner.send(ipcChannels.terminalEvents, terminalEventSchema.parse(event));
  });
  speech.setEventSink((progress) => {
    const payload = speechDownloadProgressSchema.parse(progress);
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send(ipcChannels.speechEvents, payload);
  });
  const voice = new SpeechOwnership(speech, (error) => logs.write('warn', 'speech', `Voice cleanup failed: ${error instanceof Error ? error.message : String(error)}`));
  speech.setStreamSink((update) => voice.update(update));
  music.setDurationSink((updates) => {
    const payload = musicDurationsEventSchema.parse({ updates });
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send(ipcChannels.musicDurations, payload);
  });
  computerUse?.onState((state) => {
    const payload = computerUseStateSchema.parse(state);
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(ipcChannels.computerUseState, payload);
    }
  });

  const handle = (channel: string, handler: (event: Electron.IpcMainInvokeEvent, input: unknown) => unknown | Promise<unknown>) => register(channel, rendererPolicy,
    (event, input) => connections && !channel.startsWith('connections:')
      ? connections.routeLegacy(channel, () => handler(event, input)) : handler(event, input));
  if (connections) {
    registerConnectionIpc(handle, connections, (event) => invocationGuards.get(event) ?? (() => false), connectionEditor);
    connections.subscribe((state) => {
      pendingGoalEvents = []; pendingTaskEvents = [];
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed() && isTrustedRendererUrl(window.webContents.getURL(), rendererPolicy)) {
          window.webContents.send(ipcChannels.connectionChanged, state);
        }
      }
    });
  }
  const activationGate = createProjectActivationGate();
  const coreAdapters = new WeakMap<Electron.WebContents, CoreIpcAdapter>();
  const coreAdapter = (event: Electron.IpcMainInvokeEvent, target = core): ReturnType<CoreIpcAdapter['forInvocation']> => {
    if (!target?.workspaces) throw new PiDesktopError({ code: 'RUNTIME_NOT_READY', message: 'The desktop workspace registry is unavailable.', retryable: true });
    const sender = event.sender;
    let adapter = coreAdapters.get(sender);
    if (!adapter) {
      adapter = new CoreIpcAdapter(target.runtime, target.workspaces, () => {
        const owner = BrowserWindow.fromWebContents(sender);
        return !sender.isDestroyed() && !!owner && !owner.isDestroyed() && !!sender.mainFrame
          && isTrustedRendererUrl(sender.mainFrame.url, rendererPolicy);
      }, (root) => projects.prepareSessionListPath(root), undefined, () => connections?.isLocal !== false,
      () => activationGate.settled());
      coreAdapters.set(sender, adapter);
    }
    const invocation = invocationGuards.get(event);
    if (!invocation) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The initiating renderer document is unavailable.', retryable: false });
    return adapter.forInvocation(invocation);
  };
  registerLearningIpc(handle, runtime, learning, () => settings.getStoragePath());
  const activationServices = { runtime, files, settings, terminal, logs, browser, activationGate };
  const queueProjectActivation = createProjectActivationQueue();
  const localOpenProjectPath = createProjectPathOpener(projects, activationServices, queueProjectActivation);
  const localFocusProjectPath = createProjectPathFocuser(projects, activationServices, queueProjectActivation);
  const openProjectPath = (projectPath: string, owner?: BrowserWindow, target?: ProjectSessionTarget) => connections
    ? connections.local(() => localOpenProjectPath(projectPath, owner, target)) : localOpenProjectPath(projectPath, owner, target);
  const focusProjectPath = (projectPath: string, owner?: BrowserWindow) => connections
    ? connections.local(() => localFocusProjectPath(projectPath, owner)) : localFocusProjectPath(projectPath, owner);
  const localOpenAgentHome = (home: AgentHome) => queueProjectActivation.run(async () => {
    const state = await activatePreparedProject(await projects.prepareAgentHome(home), activationServices, 'changing projects');
    if (state.status === 'error' || !state.project || state.sessionId === home.sessionId) return runtimeStateSchema.parse(state);
    return runtimeStateSchema.parse(await runtime.switchSession(home.sessionId));
  });
  const display = (value: string, limit = 500) => {
    const characters = Array.from(value.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, ' ').trim());
    return characters.length > limit ? `${characters.slice(0, limit).join('')}… (truncated)` : characters.join('');
  };
  const agentApproval = (event: Electron.IpcMainInvokeEvent) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    const documentIsCurrent = invocationGuards.get(event) ?? (() => false);
    return async (target: import('../agents/AgentsService').AgentPermissionTarget) => {
    const connectionGeneration = connections?.state.generation;
    const before = runtime.getState(false);
    const permissionGeneration = runtime.getPermissionGeneration();
    const selectionGeneration = runtime.getSelectionGeneration();
    const foreground = (core ?? monitorCore)?.runtime;
    const foregroundRevision = foreground?.foregroundRevision;
    const validate = () => {
      const state = runtime.getState(false);
      if (!owner || owner.isDestroyed() || BrowserWindow.fromWebContents(event.sender) !== owner || !documentIsCurrent()
        || connections && (!connections.isLocal || connections.state.generation !== connectionGeneration)
        || state.project?.path !== before.project?.path || state.project?.trusted !== before.project?.trusted
        || state.sessionId !== before.sessionId || state.permissionLevel !== before.permissionLevel
        || runtime.getPermissionGeneration() !== permissionGeneration || runtime.getSelectionGeneration() !== selectionGeneration
        || foreground?.foregroundRevision !== foregroundRevision) {
        throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The application window or active session changed during permission approval.', retryable: true });
      }
    };
    validate();
    if (target.kind === 'project' && (!target.projectRun || !['turn', 'goal'].includes(target.projectRun.mode))) {
      throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'Project run approval context is unavailable.', retryable: true });
    }
    const projectRunDetail = target.kind === 'project' && target.projectRun
      ? `\nMode: ${target.projectRun.mode === 'goal' ? 'Goal' : 'Turn'}\nTask preview (sanitized): ${display(target.projectRun.request) || '(empty)'}` : '';
    const result = await dialog.showMessageBox(owner!, {
      type: 'warning', title: 'Increase Agent permissions',
      message: `Allow ${target.requested === 'full-access' ? 'Full access' : 'Edit files'} for this Agent?`,
      detail: `${target.requested === 'full-access' ? 'Full access can run commands and access files outside the project. It is not sandboxed.' : 'Edit files can change files in the project.'}\n\nOperation: ${target.kind === 'home' ? 'Home session' : target.kind === 'project' ? 'Project run' : 'Agent definition'}\nAgent: ${display(target.name)} (${display(target.agentId ?? 'new')})\nRevision: ${target.revision ?? 'new'}\nCurrent digest: ${target.digest ?? 'new'}\nRequested digest: ${target.requestDigest}${projectRunDetail}\nProject: ${display(target.projectPath ?? '(Agent runs)')}\nSession: ${display(target.sessionId ?? '(future sessions)')}\nCurrent: ${target.current}\nRequested: ${target.requested}\nHost: ${target.host}\nHost limit: ${target.maximum}`,
      buttons: ['Cancel', 'Allow'], defaultId: 0, cancelId: 0, noLink: true,
    });
    validate();
    if (result.response !== 1) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'Agent permission approval was canceled.', retryable: true });
    return validate;
    };
  };
  agents?.setProjectRunApproval((target, home) => {
    if (!home.approveProjectRun) throw new Error('Host-human approval is required for this project run. Open the Agent chat on the host and retry; unattended runs cannot grant permissions.');
    return home.approveProjectRun(target);
  });
  registerAgentsIpc(handle, agents, {
    home: (home) => connections ? connections.local(() => localOpenAgentHome(home)) : localOpenAgentHome(home),
    session: (projectPath, sessionId, owner) => openProjectPath(projectPath, owner, { sessionId }),
  }, agentApproval);
  const runRuntimeMutation = <T>(action: string, operation: () => T | Promise<T>) => queueProjectActivation.runRuntimeMutation(action, operation);
  const scoped = <T>(event: Electron.IpcMainInvokeEvent, legacy: () => T | Promise<T>,
    work: (captured: Parameters<Parameters<CoreIpcAdapter['scoped']>[0]>[0]) => T | Promise<T>) =>
    core && runtime.getState(false).project?.trusted ? coreAdapter(event).scoped(work) : legacy();

  handle(ipcChannels.systemGetInfo, (_event, input): AppInfo => {
    getAppInfoInputSchema.parse(input);
    const version = app.getVersion();
    return appInfoSchema.parse({
      name: 'Fate UI',
      version,
      releaseName: releaseMetadata.releaseName,
      displayVersion: appReleaseDisplayVersion(version),
      platform: process.platform,
      packaged: app.isPackaged,
    });
  });
  const windowState = (owner: BrowserWindow) => windowStateSchema.parse({
    maximized: !owner.isDestroyed() && owner.isMaximized(),
    minimized: !owner.isDestroyed() && owner.isMinimized(),
    fullScreen: !owner.isDestroyed() && owner.isFullScreen(),
  });
  const ownerWindow = (event: Electron.IpcMainInvokeEvent) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || owner.isDestroyed()) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The application window is unavailable.', retryable: false });
    return owner;
  };
  registerSkinIpc(handle, settings, ownerWindow);
  handle(ipcChannels.windowGetState, (event, input) => {
    emptyInputSchema.parse(input);
    return windowState(ownerWindow(event));
  });
  handle(ipcChannels.windowControl, (event, input) => {
    const { action } = windowControlInputSchema.parse(input);
    const owner = ownerWindow(event);
    if (action === 'minimize') owner.minimize();
    else if (action === 'toggle-maximize') {
      if (owner.isMaximized()) owner.unmaximize();
      else owner.maximize();
    }
    else if (action === 'toggle-fullscreen') owner.setFullScreen(!owner.isFullScreen());
    else owner.close();
    return windowState(owner);
  });
  handle(ipcChannels.windowNew, () => {
    newWindow?.();
    return null;
  });
  const activeBrowser = async (event: Electron.IpcMainInvokeEvent) => browser.ensure(ownerWindow(event));
  const activeBrowserTab = async (event: Electron.IpcMainInvokeEvent) => {
    const service = await activeBrowser(event);
    let tabId = service.getState().activeTabId;
    if (!tabId) {
      // The toolbar goes live before the first tab finishes creating, and a
      // fast first address can land inside that window. Wait for the tab
      // instead of rejecting the user's navigation as a silent non-event.
      await service.ensureTab();
      tabId = service.getState().activeTabId;
    }
    if (!tabId) throw new PiDesktopError({ code: 'RUNTIME_NOT_READY', message: 'The built-in browser has no active tab.', retryable: true });
    return { service, tabId };
  };
  handle(ipcChannels.browserInitialize, async (event, input) => {
    emptyInputSchema.parse(input);
    return browserStateSchema.parse((await activeBrowser(event)).getState());
  });
  handle(ipcChannels.browserGetState, async (event, input) => {
    emptyInputSchema.parse(input);
    return browserStateSchema.parse((await activeBrowser(event)).getState());
  });
  handle(ipcChannels.browserSetBounds, async (event, input) => {
    const bounds = browserBoundsSchema.parse(input);
    const service = await activeBrowser(event);
    service.setBounds(bounds);
    return browserStateSchema.parse(service.getState());
  });
  handle(ipcChannels.browserSetVisible, async (event, input) => {
    const { visible } = browserVisibilityInputSchema.parse(input);
    const service = await activeBrowser(event);
    service.setVisible(visible);
    return browserStateSchema.parse(service.getState());
  });
  handle(ipcChannels.browserSetOverlay, async (event, input) => {
    const { blocked } = browserOverlayInputSchema.parse(input);
    const owner = ownerWindow(event);
    const service = browser.current(owner);
    if (!service) {
      return browserStateSchema.parse({
        activeTabId: null, visible: false, viewBlocked: false, sessionFullAccess: false,
        controlLevel: 'off', mode: 'agent', deviceEmulation: null, tabs: [], grants: [],
      });
    }
    browser.setAppOverlay(owner, blocked);
    return browserStateSchema.parse(service.getState());
  });
  handle(ipcChannels.browserNavigate, async (event, input) => {
    const { url } = browserNavigateInputSchema.parse(input);
    const { service, tabId } = await activeBrowserTab(event);
    await service.navigate(tabId, url, 'user');
    return browserStateSchema.parse(service.getState());
  });
  handle(ipcChannels.browserShowLinkContextMenu, (event, input) => {
    const { url } = browserLinkContextMenuInputSchema.parse(input);
    const owner = ownerWindow(event), documentIsCurrent = invocationGuards.get(event) ?? (() => false);
    const generation = connections?.state.generation;
    const current = () => documentIsCurrent() && (!connections || connections.isLocal && connections.state.generation === generation);
    Menu.buildFromTemplate([
      {
        label: 'Open in Browser workspace',
        click: () => {
          if (current()) owner.webContents.send(ipcChannels.browserOpenLink, url);
        },
      },
      {
        label: 'Open in external browser',
        click: () => { if (current()) void shell.openExternal(url).catch(() => undefined); },
      },
      { type: 'separator' },
      { label: 'Copy link', click: () => { if (current()) clipboard.writeText(url); } },
    ]).popup({ window: owner });
    return browserLinkContextMenuResultSchema.parse({ shown: true });
  });
  handle(ipcChannels.browserOpenLocalFile, async (event, input) => {
    emptyInputSchema.parse(input);
    const owner = ownerWindow(event);
    const { service, tabId } = await activeBrowserTab(event);
    const projectPath = runtime.getState(false).project?.path;
    const result = await dialog.showOpenDialog(owner, {
      title: 'Open local page',
      ...(projectPath ? { defaultPath: projectPath } : {}),
      properties: ['openFile'],
      filters: [
        { name: 'Web pages', extensions: ['html', 'htm', 'xhtml', 'svg'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths[0]) return browserStateSchema.nullable().parse(null);
    await service.navigate(tabId, result.filePaths[0], 'user');
    return browserStateSchema.nullable().parse(service.getState());
  });
  handle(ipcChannels.browserNewTab, async (event, input) => {
    const { initialUrl } = browserNewTabInputSchema.parse(input);
    const service = await activeBrowser(event);
    await service.createUserTab(initialUrl ?? 'about:blank');
    return browserStateSchema.parse(service.getState());
  });
  handle(ipcChannels.browserActivateTab, async (event, input) => {
    const { tabId } = browserTabIdInputSchema.parse(input);
    const service = await activeBrowser(event);
    service.activateTab(tabId);
    return browserStateSchema.parse(service.getState());
  });
  handle(ipcChannels.browserCloseTab, async (event, input) => {
    const { tabId } = browserTabIdInputSchema.parse(input);
    const service = await activeBrowser(event);
    await service.closeTab(tabId);
    return browserStateSchema.parse(service.getState());
  });
  handle(ipcChannels.browserHistory, async (event, input) => {
    const { action } = browserHistoryInputSchema.parse(input);
    const { service, tabId } = await activeBrowserTab(event);
    if (action === 'back') service.back(tabId);
    else if (action === 'forward') service.forward(tabId);
    else if (action === 'reload') service.reload(tabId);
    else service.stop(tabId);
    return browserStateSchema.parse(service.getState());
  });
  handle(ipcChannels.browserSetMode, async (event, input) => {
    const { mode } = browserUiModeInputSchema.parse(input);
    const service = await activeBrowser(event);
    service.setMode(mode);
    return browserStateSchema.parse(service.getState());
  });
  handle(ipcChannels.browserSetDeviceEmulation, async (event, input) => {
    const { emulation } = browserSetDeviceEmulationInputSchema.parse(input);
    const service = await activeBrowser(event);
    await service.setDeviceEmulation(emulation);
    return browserStateSchema.parse(service.getState());
  });
  handle(ipcChannels.browserSetControlLevel, async (event, input) => {
    const { level } = browserControlLevelInputSchema.parse(input);
    const service = await activeBrowser(event);
    service.setControlLevel(level);
    return browserStateSchema.parse(service.getState());
  });
  handle(ipcChannels.browserSetGrant, async (event, input) => {
    const grant = browserOriginGrantSchema.parse(input);
    const service = await activeBrowser(event);
    service.setOriginGrant(grant);
    return browserStateSchema.parse(service.getState());
  });
  handle(ipcChannels.browserRevokeGrant, async (event, input) => {
    const { origin } = browserOriginInputSchema.parse(input);
    const service = await activeBrowser(event);
    service.revokeOriginGrant(origin);
    return browserStateSchema.parse(service.getState());
  });
  handle(ipcChannels.browserSnapshot, async (event, input) => {
    const snapshotInput = browserSnapshotInputSchema.parse(input);
    const { service, tabId } = await activeBrowserTab(event);
    return semanticPageSnapshotSchema.parse(await service.snapshot(tabId, {
      mode: snapshotInput.mode,
      ...(snapshotInput.scopeRef ? { scopeRef: snapshotInput.scopeRef } : {}),
      ...(snapshotInput.query ? { query: snapshotInput.query } : {}),
    }));
  });
  handle(ipcChannels.browserSelectAnnotation, async (event, input) => {
    const annotation = browserAnnotationCreateInputSchema.parse(input);
    const { service, tabId } = await activeBrowserTab(event);
    return browserAnnotationSchema.parse(annotation.kind === 'element'
      ? await service.selectElementAnnotation(tabId, annotation.comment)
      : await service.selectRegionAnnotation(tabId, annotation.comment));
  });
  handle(ipcChannels.browserListAnnotations, async (event, input) => {
    emptyInputSchema.parse(input);
    const { service } = await activeBrowserTab(event);
    // Repo-wide: composer drafts can reference annotations from any tab, and
    // the chips must render even after tabs close or the service is recreated.
    return browserAnnotationListSchema.parse(service.listAnnotations());
  });
  handle(ipcChannels.browserUpdateAnnotation, async (event, input) => {
    const update = browserAnnotationUpdateInputSchema.parse(input);
    const service = await activeBrowser(event);
    const annotation = service.updateAnnotationComment(update.id, update.comment);
    if (!annotation) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'That browser annotation no longer exists.', retryable: true });
    return browserAnnotationSchema.parse(annotation);
  });
  handle(ipcChannels.browserRemoveAnnotation, async (event, input) => {
    const { id } = browserAnnotationRemoveInputSchema.parse(input);
    const service = await activeBrowser(event);
    return browserOperationResultSchema.parse({ ok: service.removeAnnotation(id) });
  });
  handle(ipcChannels.browserDismissAnnotations, async (event, input) => {
    const { ids } = browserAnnotationDismissInputSchema.parse(input);
    const service = await activeBrowser(event);
    await service.dismissAnnotationOverlays(ids);
    return browserOperationResultSchema.parse({ ok: true });
  });
  handle(ipcChannels.browserHighlightAnnotation, async (event, input) => {
    const { id } = browserAnnotationRemoveInputSchema.parse(input);
    const service = await activeBrowser(event);
    return browserOperationResultSchema.parse({ ok: await service.highlightAnnotation(id) });
  });
  handle(ipcChannels.browserRespondConfirmation, (event, input) => {
    const response = browserConfirmationResponseSchema.parse(input);
    const ok = browser.respondToConfirmation(ownerWindow(event), response.id, response.approved);
    return browserOperationResultSchema.parse({ ok });
  });
  const homeSelections = new Map<string, { root: string; checkout: ReturnType<typeof readHomeCheckout>; generation: number; ownerId: number;
    dev: bigint; ino: bigint; current: () => boolean }>();
  const readHomeFolderIdentity = (root: string) => {
    const stat = lstatSync(root, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.ino <= 0n || path.normalize(realpathSync(root)) !== root) throw new Error('Folder identity is unavailable.');
    return stat;
  };
  handle(executionHomeChannels.inspectFolder, async (event, input) => {
    const request = inspectHomeFolderInputSchema.parse(input);
    const current = invocationGuards.get(event);
    const generation = connections ? connections.localTargetGeneration : 0;
    const root = request.path ? await projects.prepareSessionListPath(request.path)
      : await projects.pickHomeFolder(ownerWindow(event));
    if (!current?.() || generation === null) throw new Error('The initiating window is unavailable.');
    if (!root) return null;
    const before = readHomeFolderIdentity(root);
    const checkout = readHomeCheckout(root);
    const after = readHomeFolderIdentity(root);
    if (!current() || before.ino !== after.ino || before.dev !== after.dev) throw new Error('The initiating window or folder changed.');
    while (homeSelections.size >= 64) homeSelections.delete(homeSelections.keys().next().value!);
    const selectionId = randomUUID();
    homeSelections.set(selectionId, { root, checkout, generation, ownerId: event.sender.id, dev: after.dev, ino: after.ino, current });
    return inspectHomeFolderResultSchema.parse({ path: root, name: path.basename(root) || root, branch: checkout.branch, branches: checkout.branches, selectionId });
  });
  handle(executionHomeChannels.selectBranch, (event, input) => queueProjectActivation.run(async () => {
    const request = selectHomeBranchInputSchema.parse(input);
    const current = invocationGuards.get(event);
    const selection = homeSelections.get(request.selectionId);
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!selection || !current?.() || !selection.current() || !owner || owner.isDestroyed()
      || BrowserWindow.fromWebContents(event.sender) !== owner || selection.ownerId !== event.sender.id
      || selection.generation !== (connections ? connections.localTargetGeneration : 0)) {
      throw new Error('Choose the folder again before selecting a branch.');
    }
    const before = readHomeFolderIdentity(selection.root);
    if (before.ino !== selection.ino || before.dev !== selection.dev) throw new Error('The selected folder changed. Choose it again.');
    if (readHomeCheckout(selection.root).identity !== selection.checkout.identity) throw new Error('The selected checkout changed. Choose the folder again.');
    const checkout = switchHomeBranch(selection.root, request.branch);
    const after = readHomeFolderIdentity(selection.root);
    if (!current() || before.ino !== after.ino || before.dev !== after.dev) throw new Error('The selected folder changed. Choose it again.');
    homeSelections.delete(request.selectionId);
    while (homeSelections.size >= 64) homeSelections.delete(homeSelections.keys().next().value!);
    const selectionId = randomUUID();
    homeSelections.set(selectionId, { root: selection.root, checkout, generation: selection.generation, ownerId: event.sender.id, dev: after.dev, ino: after.ino, current });
    return homeFolderSchema.parse({ path: selection.root, name: path.basename(selection.root) || selection.root, branch: checkout.branch, branches: checkout.branches, selectionId });
  }));
  const homeOptionsError = (message: string) => new PiDesktopError({ code: 'INVALID_REQUEST', message, retryable: true });
  let pendingHomeModels: { thinking: AppSettings['thinkingLevel']; promise: ReturnType<PiRuntimeService['readHomeChatModels']> } | undefined;
  const readHomeModels = (thinking: AppSettings['thinkingLevel']): ReturnType<PiRuntimeService['readHomeChatModels']> => {
    if (pendingHomeModels?.thinking === thinking) return pendingHomeModels.promise;
    if (pendingHomeModels) return pendingHomeModels.promise.catch(() => undefined).then(() => readHomeModels(thinking));
    const promise: ReturnType<PiRuntimeService['readHomeChatModels']> = runtime.readHomeChatModels(thinking).finally(() => { pendingHomeModels = undefined; });
    pendingHomeModels = { thinking, promise };
    return promise;
  };
  handle(executionHomeChannels.chatOptions, async (event, input) => {
    const request = homeChatOptionsInputSchema.parse(input);
    const current = invocationGuards.get(event);
    const isCurrent = () => current?.() === true && (connections ? connections.localTargetGeneration === request.generation : request.generation === 0);
    if (!isCurrent()) throw homeOptionsError('The local device is no longer selected.');
    const defaults = settings.get();
    const models = await readHomeModels(defaults.thinkingLevel).catch(() => []);
    const latest = settings.get();
    if (!isCurrent() || latest.thinkingLevel !== defaults.thinkingLevel) throw homeOptionsError('The device or defaults changed. Reopen the model picker.');
    const maximumPermission = runtime.homePermissionMaximum();
    return homeChatOptionsSchema.parse({ models: models.filter((model) => enabledModelIdentity(latest.disabledModels, `${model.provider}/${model.id}`)),
      defaultModel: latest.defaultModel, defaultPermission: effectivePermission(latest.defaultSessionPermission, maximumPermission), maximumPermission });
  });
  handle(executionHomeChannels.startChat, (event, input) => {
    const request = startHomeChatInputSchema.parse(input);
    const current = invocationGuards.get(event);
    const result = (status: 'accepted' | 'not-started' | 'unconfirmed', message?: string, sessionId?: string) =>
      startHomeChatResultSchema.parse({ status, message, sessionId });
    return queueProjectActivation.run(async () => {
      let sessionId: string | undefined;
      const selection = homeSelections.get(request.selectionId);
      const owner = BrowserWindow.fromWebContents(event.sender);
      const { choices } = request;
      const defaults = settings.get();
      const increasing = permissionRank[choices.level] > permissionRank[defaults.defaultSessionPermission];
      const assertChoicesCurrent = () => {
        const latest = settings.get();
        if (latest.defaultSessionPermission !== defaults.defaultSessionPermission
          || !enabledModelIdentity(latest.disabledModels, `${choices.model.provider}/${choices.model.id}`)) {
          throw homeOptionsError('Local access or model settings changed. Review the draft settings before sending.');
        }
      };
      const targetIsCurrent = () => current?.() === true && selection?.current() === true && Boolean(owner && !owner.isDestroyed())
        && BrowserWindow.fromWebContents(event.sender) === owner
        && (connections ? connections.localTargetGeneration === request.generation : request.generation === 0);
      const assertCheckout = () => {
        if (!selection || !targetIsCurrent()) throw homeOptionsError('The initiating device or window changed. The draft was kept.');
        const before = readHomeFolderIdentity(selection.root);
        const checkout = readHomeCheckout(selection.root);
        const after = readHomeFolderIdentity(selection.root);
        if ([before, after].some((identity) => identity.ino !== selection.ino || identity.dev !== selection.dev)
          || checkout.identity !== selection.checkout.identity || !targetIsCurrent()) {
          throw homeOptionsError('The selected folder or checkout changed. Choose it again. The draft was kept.');
        }
      };
      try {
        if (!owner || !selection || selection.root !== request.projectPath || selection.checkout.branch !== request.branch
          || selection.ownerId !== event.sender.id || selection.generation !== request.generation || !targetIsCurrent()) {
          return result('not-started', 'Choose the folder again before sending. The draft was kept.');
        }
        if (/^\s*(?:\/|(?:hyp3rc0d3|hypercode):)/iu.test(request.text)) return result('not-started', 'Start the chat with a message. Run commands from the chat composer.');
        assertCheckout();
        if (permissionRank[choices.level] > permissionRank[runtime.homePermissionMaximum()]) return result('not-started', 'That access level exceeds the local host limit.');
        const models = await readHomeModels(defaults.thinkingLevel).catch(() => []);
        if (!models.some((model) => model.provider === choices.model.provider && model.id === choices.model.id)) {
          return result('not-started', 'That model is unavailable on this PC. Choose an available model.');
        }
        const assertTarget = () => { assertCheckout(); assertChoicesCurrent(); };
        assertTarget();
        const activation = await projects.prepareHomeOpenPath(request.projectPath, owner, assertTarget);
        if (!activation?.project.trusted) return result('not-started', 'The folder must be trusted before starting a chat.');
        if (activation.project.path !== request.projectPath) return result('not-started', 'The folder changed. Choose it again.');
        activation.assertStartup();
        const previous = runtime.getState(false);
        const state = !activation.freshTrust && previous.project?.path === request.projectPath && previous.project.trusted && !previous.project.agentId
          ? previous : await activatePreparedProject(activation, activationServices, 'changing projects', 'open', activation.assertStartup);
        if (state.project?.path !== request.projectPath || !state.project.trusted || state.project.agentId) {
          return result('not-started', 'The selected folder is no longer available for a new chat.');
        }
        assertCheckout();
        projects.assertTrustedProject(request.projectPath);
        const adapter = coreAdapter(event, core ?? monitorCore);
        const accepted = await adapter.scoped(({ handle: workspace, authorize, command }) => {
          if (workspace.root !== request.projectPath || !targetIsCurrent()) throw new Error('Project selection changed.');
          return workspace.admission.run(command, authorize, async () => {
            let admittedCommand = command;
            const assertCurrent = () => {
              workspace.admission.assertCurrent(admittedCommand, authorize);
              projects.assertTrustedProject(request.projectPath);
              assertChoicesCurrent();
              assertCheckout();
            };
            const verify = async () => {
              await workspace.files.assertBoundRootIdentity();
              assertCurrent();
            };
            const permissionGeneration = workspace.runtime.getPermissionGeneration();
            let approved = false;
            await verify();
            return workspace.runtime.startLocalHomePrompt(request.text, {
              choices, verify, assertCurrent,
              onForward: (id) => { sessionId = id; },
              onSelected: (id) => {
                const next = workspace.admission.snapshot();
                if (next.selectedSessionId !== id) throw homeOptionsError('The new chat selection could not be confirmed.');
                admittedCommand = { ...command, expectedSessionId: id, selectionRevision: next.selectionRevision };
              },
              approve: async (newSessionId) => {
                if (!increasing) return;
                const response = await dialog.showMessageBox(owner, {
                  type: 'warning', title: 'Allow access for the new chat?',
                  message: `Allow ${choices.level === 'full-access' ? 'Full access' : 'Edit files'} for this new chat?`,
                  detail: `${choices.level === 'full-access'
                    ? 'Full access can run commands and access files outside the project. It is not sandboxed.'
                    : 'Edit files can change files in the project.'}\n\nProject: ${display(selection.root)}\nBranch: ${display(selection.checkout.branch ?? '(none)')}\nHEAD: ${selection.checkout.head ?? '(no commit)'}\nNew chat: ${display(newSessionId)}\nModel: ${display(`${choices.model.provider}/${choices.model.id}`)}\nSaved default: ${defaults.defaultSessionPermission}\nRequested: ${choices.level}`,
                  buttons: ['Cancel', 'Allow'], defaultId: 0, cancelId: 0, noLink: true,
                });
                if (response.response !== 1) throw homeOptionsError('Access was not approved. The draft was kept.');
                approved = true;
              },
              assertApproval: () => {
                if (increasing && (!approved || workspace.runtime.getPermissionGeneration() !== permissionGeneration)) {
                  throw homeOptionsError('The access approval is no longer current. The draft was kept.');
                }
                approved = false;
              },
            });
          }, true);
        });
        return accepted ? result('accepted', undefined, accepted)
          : sessionId ? result('unconfirmed', 'Delivery could not be confirmed. Review the chat before sending again.', sessionId)
            : result('not-started', 'The host did not accept the prompt. The draft was kept.');
      } catch (error) {
        return sessionId ? result('unconfirmed', 'Delivery could not be confirmed. Review the chat before sending again.', sessionId)
          : result('not-started', error instanceof PiDesktopError ? error.normalized.message
            : 'Could not verify or open the selected folder and checkout. The draft was kept.');
      }
    });
  });
  handle(ipcChannels.projectSelect, async (event, input) => {
    emptyInputSchema.parse(input);
    return queueProjectActivation.run(async () => {
      const activation = await projects.prepareSelect(BrowserWindow.fromWebContents(event.sender) ?? undefined);
      if (!activation) return runtimeStateSchema.parse(runtime.getState());
      await activatePreparedProject(activation, activationServices, 'changing projects');
      await applyPendingRecovery(runtime, recovery);
      return runtimeStateSchema.parse(runtime.getState());
    });
  });
  handle(ipcChannels.projectSelectFile, async (event, input) => {
    emptyInputSchema.parse(input);
    const relativePath = await projects.selectFile(BrowserWindow.fromWebContents(event.sender) ?? undefined);
    return projectFileReferenceSchema.parse(relativePath);
  });
  handle(ipcChannels.projectReveal, async (_event, input) => {
    emptyInputSchema.parse(input);
    return revealProjectResultSchema.parse(await projects.revealCurrent());
  });
  handle(ipcChannels.projectRevealPath, async (_event, input) => {
    const parsed = projectPathInputSchema.parse(input);
    return revealProjectResultSchema.parse(await projects.revealPath(parsed.projectPath));
  });
  handle(ipcChannels.projectOpenPath, async (event, input) => {
    const parsed = projectOpenInputSchema.parse(input);
    const state = await openProjectPath(parsed.projectPath, BrowserWindow.fromWebContents(event.sender) ?? undefined, parsed.target);
    if (parsed.target) return state;
    await applyPendingRecovery(runtime, recovery);
    return runtimeStateSchema.parse(runtime.getState());
  });
  handle(ipcChannels.projectFocusPath, async (event, input) => {
    const parsed = projectPathInputSchema.parse(input);
    return runtimeStateSchema.parse(await focusProjectPath(parsed.projectPath, BrowserWindow.fromWebContents(event.sender) ?? undefined));
  });
  handle(ipcChannels.projectCloseRuntime, async (_event, input) => {
    const parsed = projectPathInputSchema.parse(input);
    const canonicalPath = await projects.prepareKnownProjectCleanupPath(parsed.projectPath);
    if (runtime.getState(false).project?.path === canonicalPath) {
      throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The active project cannot be forgotten.', retryable: false });
    }
    const closeProjectPath = (runtime as unknown as { closeProjectPath?: (projectPath: string) => Promise<void> }).closeProjectPath;
    if (!closeProjectPath) throw new PiDesktopError({ code: 'RUNTIME_NOT_READY', message: 'Project runtime cleanup is unavailable.', retryable: true });
    await runRuntimeMutation('forgetting this project', () => closeProjectPath(canonicalPath));
  });
  handle(ipcChannels.projectListSessions, async (_event, input) => {
    const parsed = projectSessionListInputSchema.parse(input);
    const canonicalPath = await projects.prepareSessionListPath(parsed.projectPath);
    return sessionListSchema.parse(await runtime.listSessionsForPath(canonicalPath, parsed.query));
  });
  handle(ipcChannels.projectDeleteSessions, async (_event, input) => {
    const parsed = projectPathInputSchema.parse(input);
    const canonicalPath = await projects.prepareKnownProjectCleanupPath(parsed.projectPath);
    return projectDeleteSessionsResultSchema.parse(await runtime.deleteSessionsForPath(canonicalPath));
  });
  handle(ipcChannels.imageReadLocal, async (_event, input) => {
    const parsed = localImageInputSchema.parse(input);
    return runtimeImageSchema.parse(await files.readLocalImage(parsed.path));
  });
  handle(ipcChannels.imageSaveAs, async (event, input) => {
    const parsed = imageSaveInputSchema.parse(input);
    const image = Buffer.from(parsed.data, 'base64');
    const dimensions = encodedImageSize(image, parsed.mimeType);
    if (
      image.toString('base64') !== parsed.data
      || !dimensions
      || image.length === 0
      || image.length > MAX_PROMPT_IMAGE_BYTES
      || dimensions.width <= 0
      || dimensions.height <= 0
      || dimensions.width > MAX_PROMPT_IMAGE_DIMENSION
      || dimensions.height > MAX_PROMPT_IMAGE_DIMENSION
      || dimensions.width * dimensions.height > MAX_PROMPT_IMAGE_TOTAL_PIXELS
    ) {
      throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The image cannot be saved because its raster data is malformed or oversized.', retryable: false });
    }
    const format = imageSaveFormats[parsed.mimeType];
    const result = await dialog.showSaveDialog(ownerWindow(event), {
      title: 'Save image as',
      defaultPath: path.join(app.getPath('pictures'), suggestedImageFileName(parsed.suggestedName, format.extension)),
      filters: [{ name: format.name, extensions: [format.extension] }],
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    });
    if (result.canceled || !result.filePath) return imageSaveResultSchema.parse({ saved: false });
    await fs.writeFile(result.filePath, image);
    return imageSaveResultSchema.parse({ saved: true, path: result.filePath });
  });
  handle(ipcChannels.clipboardWriteText, (_event, input) => {
    const { text } = clipboardTextInputSchema.parse(input);
    clipboard.writeText(text);
    return clipboardWriteResultSchema.parse({ written: true });
  });
  handle(ipcChannels.runtimeGetState, (_event, input) => {
    emptyInputSchema.parse(input);
    return runtimeStateSchema.parse(runtime.getHydrationState());
  });
  handle(ipcChannels.runtimeHistoryImages, (_event, input) =>
    historyImagesSchema.parse(runtime.loadHistoryImages(historyImagesInputSchema.parse(input))));
  handle(ipcChannels.runtimeHistoryPage, (_event, input) =>
    historyPageSchema.parse(runtime.loadHistoryPage(historyPageInputSchema.parse(input))));
  handle(ipcChannels.runtimeMonitorDashboard, (event, input) => core
    ? coreAdapter(event).monitor(input) : agentHandlers.desktopMonitor(input));
  const watchService = () => {
    if (!monitorWatches) throw new PiDesktopError({ code: 'RUNTIME_NOT_READY', message: 'Monitor watches are unavailable.', retryable: false });
    return monitorWatches;
  };
  handle(ipcChannels.runtimeMonitorWatches, (event, input) => coreAdapter(event, core ?? monitorCore).monitorSession(monitorWatchScopeSchema.parse(input),
    async (root, sessionId) => monitorWatchesSnapshotSchema.parse(await watchService().snapshot(root, sessionId))));
  handle(ipcChannels.runtimeMonitorWatchStart, (event, input) => {
    const request = monitorWatchRequestSchema.parse(input);
    return coreAdapter(event, core ?? monitorCore).monitorSession(request, (workspaceRoot, sessionId, current) =>
      watchService().start({ ...request, workspaceRoot, sessionId }, current));
  });
  handle(ipcChannels.runtimeMonitorWatchStop, (event, input) => {
    const request = monitorWatchStopSchema.parse(input);
    return coreAdapter(event, core ?? monitorCore).monitorSession(request, (root, sessionId) => watchService().stop(root, sessionId, request.id));
  });
  handle(ipcChannels.runtimePrompt, (event, input) => {
    const parsed = promptInputSchema.parse(input);
    if (sessionMessagingCommand(parsed.text)) {
      if (!parsed.messagingSource) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'Select the sender in the local desktop before changing messaging authorization.', retryable: true });
      return coreAdapter(event, core ?? monitorCore).prompt(parsed, (work) => runRuntimeMutation('changing messaging authorization', work));
    }
    const intent = () => Boolean(google && (!connections || connections.isLocal) && invocationGuards.get(event)?.());
    const documentIsCurrent = invocationGuards.get(event);
    return runRuntimeMutation('sending a prompt', () => {
      const owner = (core ?? monitorCore)?.runtime;
      const foreground = owner?.foregroundRevision;
      const target = connections?.localTargetGeneration;
      const localChatWatch = owner && documentIsCurrent && typeof target === 'number' ? Object.assign(() =>
        documentIsCurrent() && owner.foregroundRevision === foreground && connections?.localTargetGeneration === target,
      { approveProjectRun: agentApproval(event) }) : undefined;
      return core ? coreAdapter(event).prompt(parsed, undefined, intent, localChatWatch)
        : createRuntimeHandlers(runtime, (projectPath) => projects.prepareSessionListPath(projectPath), false, intent, localChatWatch).prompt(parsed);
    });
  });
  handle(ipcChannels.runtimeOptimizePrompt, async (_event, input) => runRuntimeMutation('improving a prompt', async () => {
    const parsed = promptOptimizationInputSchema.parse(input);
    return promptOptimizationResultSchema.parse(await runtime.optimizePrompt(parsed.text, parsed.advanced));
  }));
  handle(ipcChannels.runtimeAbort, (event, input) => {
    if (desktopAbortInputSchema.parse(input).optimizationOnly) {
      connections?.assertLocal();
      if (!invocationGuards.get(event)?.()) throw new Error('The initiating renderer document is unavailable.');
      return abortResultSchema.parse({ aborted: runtime.cancelPromptOptimization() });
    }
    return core ? coreAdapter(event).abort(input) : runtimeHandlers.abort(input);
  });
  handle(ipcChannels.runtimeAnswerQuestion, (_event, input) => runRuntimeMutation('answering a question', () => (
    runtimeStateSchema.parse(runtime.answerQuestion(questionnaireAnswerInputSchema.parse(input)))
  )));
  handle(ipcChannels.runtimePreviousQuestion, (_event, input) => runRuntimeMutation('going back a question', () => (
    runtimeStateSchema.parse(runtime.previousQuestion(questionnaireBackInputSchema.parse(input)))
  )));
  handle(ipcChannels.runtimeControlSubagent, async (event, input) => runRuntimeMutation('controlling a child agent', () => scoped(event,
    () => agentHandlers.controlSubagent(input), ({ handle: workspace, authorize, command }) => {
      if (!command.expectedSessionId) throw new PiDesktopError({ code: 'RUNTIME_NOT_READY', message: 'Open a session first.', retryable: true });
      return createScopedAgentHandlers(workspace, authorize, command.expectedSessionId).controlSubagent(command, input);
    })));
  handle(ipcChannels.runtimeControlAgentTeam, async (event, input) => runRuntimeMutation('controlling an Agent Team node', () => scoped(event,
    () => agentHandlers.controlTeam(input), ({ handle: workspace, authorize, command }) => {
      if (!command.expectedSessionId) throw new PiDesktopError({ code: 'RUNTIME_NOT_READY', message: 'Open a session first.', retryable: true });
      return createScopedAgentHandlers(workspace, authorize, command.expectedSessionId).controlTeam(command, input);
    })));
  handle(ipcChannels.runtimeSetModel, async (event, input) => runRuntimeMutation('changing the model', () => scoped(event,
    () => runtimeHandlers.setModel(input), ({ handle: workspace, authorize, command }) => createScopedRuntimeHandlers(workspace, authorize).setModel(command, input))));
  handle(ipcChannels.runtimeSetThinking, (event, input) => runRuntimeMutation('changing the reasoning level', () => scoped(event,
    () => runtimeHandlers.setThinking(input), ({ handle: workspace, authorize, command }) => createScopedRuntimeHandlers(workspace, authorize).setThinking(command, input))));
  handle(ipcChannels.runtimeSetHyp3rc0d3, (event, input) => runRuntimeMutation('changing the Hyp3rc0d3 mode', () => scoped(event,
    () => runtimeHandlers.setHyp3rc0d3(input), ({ handle: workspace, authorize, command }) => createScopedRuntimeHandlers(workspace, authorize).setHyp3rc0d3(command, input))));
  const recoveryFor = (scope: RecoveryScope, root: string, sessionId: string | null) => {
    if (!core || root !== scope.projectPath || sessionId !== scope.sessionId) {
      throw new PiDesktopError({ code: 'RUNTIME_NOT_READY', message: 'Reopen recovery for the current session.', retryable: true });
    }
    return core.recovery;
  };
  handle(ipcChannels.runtimeRecoveryReview, (event, input) => {
    const scope = recoveryScopeSchema.parse(input);
    return scoped(event, () => recoveryReviewSchema.parse({ reasons: [], noticeId: null }), ({ handle: workspace, command }) => {
      const recovery = recoveryFor(scope, workspace.root, command.expectedSessionId);
      return recoveryReviewSchema.parse(recovery.reviewFor(workspace.root, scope.sessionId));
    });
  });
  handle(ipcChannels.runtimeRecoveryAcknowledge, (event, input) => {
    const scope = recoveryScopeSchema.parse(input);
    return runRuntimeMutation('continuing after recovery review', () => coreAdapter(event).scoped(
      async ({ identity, handle: workspace, command, authorize }) => {
        const recovery = recoveryFor(scope, workspace.root, command.expectedSessionId);
        await recovery.acknowledgeSession(identity, workspace.id, workspace.generation, scope.sessionId, { command, authorize });
        return recoveryReviewSchema.parse(recovery.reviewFor(workspace.root, scope.sessionId));
      }));
  });
  handle(ipcChannels.runtimeSetPermission, async (event, input) => {
    const parsed = setPermissionInputSchema.parse(input);
    return runRuntimeMutation('changing permissions', async () => {
      const change = async (assertCurrent: () => void) => {
        const before = runtime.getState(false);
        const permissionGeneration = runtime.getPermissionGeneration();
        if (!before.permissionLevel) throw new PiDesktopError({ code: 'RUNTIME_NOT_READY', message: 'The session permission is unavailable.', retryable: true });
        const documentIsCurrent = invocationGuards.get(event) ?? (() => false);
        const connectionGeneration = connections?.state.generation;
        const current = () => {
          const state = runtime.getState(false);
          return documentIsCurrent() && (!connections || connections.isLocal && connections.state.generation === connectionGeneration)
            && state.project?.trusted === true && state.project.path === before.project?.path
            && state.sessionId === before.sessionId && state.permissionLevel === before.permissionLevel
            && runtime.getPermissionGeneration() === permissionGeneration;
        };
        const increasing = permissionRank[parsed.level] > permissionRank[before.permissionLevel]
          || before.error !== null && parsed.level !== 'read-only' && parsed.level === before.permissionLevel;
        let approved = false;
        if (increasing) {
          if (!current() || !before.sessionId) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'A current trusted session is required to increase permissions.', retryable: true });
          const result = await dialog.showMessageBox(ownerWindow(event), {
            type: 'warning',
            title: 'Increase session permissions',
            message: `Allow ${parsed.level === 'full-access' ? 'Full access' : 'Edit files'} for this session?`,
            detail: `${parsed.level === 'full-access'
              ? 'Full access can run commands and access files outside the project. It is not sandboxed.'
              : 'Edit files can change files in the project.'}\n\nProject: ${before.project?.path}\nSession: ${before.sessionId}\nCurrent: ${before.permissionLevel}\nRequested: ${parsed.level}`,
            buttons: ['Cancel', 'Allow'],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
          });
          if (!current()) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The session or application window changed during confirmation.', retryable: true });
          assertCurrent();
          if (result.response !== 1) return runtimeStateSchema.parse(runtime.getState(false));
          approved = true;
        }
        assertCurrent();
        const state = await runtime.setPermissionLevel(parsed.level, (storedLevel) => {
          assertCurrent();
          const storedIncrease = permissionRank[parsed.level] > permissionRank[storedLevel];
          if (increasing) {
            if (!approved || !current() || storedLevel !== before.permissionLevel) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The permission approval is no longer valid. Refresh the session and try again.', retryable: true });
            approved = false;
          } else if (storedIncrease) {
            throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The stored session permission changed. Refresh the session and try again.', retryable: true });
          }
        });
        browser.current();
        return runtimeStateSchema.parse(state);
      };
      return core && runtime.getState(false).project?.trusted
        ? coreAdapter(event).scoped(({ handle: workspace, command, authorize }) =>
          workspace.admission.run(command, authorize, () => change(() => { workspace.admission.assertCurrent(command, authorize); })))
        : change(() => {
          if (!(invocationGuards.get(event) ?? (() => false))()) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The application window changed.', retryable: true });
        });
    });
  });
  handle(ipcChannels.runtimeProviderLoginInitialize, async (_event, input) => {
    emptyInputSchema.parse(input);
    return runRuntimeMutation('loading provider sign-in options', async () => runtimeStateSchema.parse(await runtime.initializeProviderLogin()));
  });
  handle(ipcChannels.runtimeProviderLoginStart, async (_event, input) => runRuntimeMutation('starting provider sign-in', async () => (
    runtimeStateSchema.parse(await runtime.startProviderLogin(providerLoginStartInputSchema.parse(input)))
  )));
  handle(ipcChannels.runtimeProviderLoginRespond, async (_event, input) => runRuntimeMutation('continuing provider sign-in', () => (
    runtimeStateSchema.parse(runtime.respondProviderLogin(providerLoginRespondInputSchema.parse(input)))
  )));
  handle(ipcChannels.runtimeProviderLoginCancel, async (_event, input) => {
    emptyInputSchema.parse(input);
    return runRuntimeMutation('cancelling provider sign-in', () => runtimeStateSchema.parse(runtime.cancelProviderLogin()));
  });
  handle(ipcChannels.runtimeProviderLogout, async (_event, input) => runRuntimeMutation('signing out of a provider', async () => (
    runtimeStateSchema.parse(await runtime.logoutProvider(providerLogoutInputSchema.parse(input).providerId))
  )));
  handle(ipcChannels.modelsDevList, async (_event, input) => {
    emptyInputSchema.parse(input);
    return runRuntimeMutation('loading the models.dev provider catalog', async () => (
      modelsDevListResultSchema.parse(await runtime.listModelsDevProviders())
    ));
  });
  handle(ipcChannels.modelsDevDetail, async (_event, input) => runRuntimeMutation('loading a models.dev provider', async () => (
    modelsDevProviderDetailSchema.parse(await runtime.getModelsDevProvider(modelsDevRemoveInputSchema.parse(input).providerId))
  )));
  handle(ipcChannels.modelsDevAdd, async (_event, input) => runRuntimeMutation('adding a provider', async () => (
    modelsDevMutationResultSchema.parse(await runtime.addModelsDevProvider(modelsDevAddInputSchema.parse(input)))
  )));
  handle(ipcChannels.modelsDevRemove, async (_event, input) => runRuntimeMutation('removing a provider', async () => (
    modelsDevMutationResultSchema.parse(await runtime.removeModelsDevProvider(modelsDevRemoveInputSchema.parse(input).providerId))
  )));
  handle(ipcChannels.runtimeMutateQueue, async (event, input) => runRuntimeMutation('editing queued messages', () => scoped(event,
    () => runtimeHandlers.mutateQueue(input), ({ handle: workspace, authorize, command }) => createScopedRuntimeHandlers(workspace, authorize).mutateQueue(command, input))));
  handle(ipcChannels.runtimeGoalMaxGet, (event, input) => scoped(event, () => goalHandlers.get(input),
    ({ handle: workspace, authorize }) => createScopedGoalHandlers(workspace, authorize).get(input)));
  const goalMutation = (event: Electron.IpcMainInvokeEvent, input: unknown, action: string,
    method: 'create' | 'control' | 'update' | 'clear' | 'editSteering' | 'removeSteering') => {
    const intent = () => (!connections || connections.isLocal) && invocationGuards.get(event)?.() === true;
    return runRuntimeMutation(action, () => scoped<unknown>(event,
      () => createGoalHandlers(runtime, intent)[method](input),
      ({ handle: workspace, authorize, command }) => createScopedGoalHandlers(workspace, authorize, intent)[method](command, input)));
  };
  handle(ipcChannels.runtimeGoalMaxCreate, (event, input) => goalMutation(event, input, 'creating a goal', 'create'));
  handle(ipcChannels.runtimeGoalMaxControl, (event, input) => goalMutation(event, input, 'controlling a goal', 'control'));
  handle(ipcChannels.runtimeGoalMaxUpdate, (event, input) => goalMutation(event, input, 'editing a goal', 'update'));
  handle(ipcChannels.runtimeGoalMaxClear, (event, input) => goalMutation(event, input, 'clearing a goal', 'clear'));
  handle(ipcChannels.runtimeGoalMaxSteeringEdit, (event, input) => goalMutation(event, input, 'editing a goal update', 'editSteering'));
  handle(ipcChannels.runtimeGoalMaxSteeringRemove, (event, input) => goalMutation(event, input, 'removing a goal update', 'removeSteering'));
  handle(ipcChannels.runtimeTaskGet, (event, input) => scoped(event, () => taskHandlers.get(input),
    ({ handle: workspace, authorize }) => createScopedTaskHandlers(workspace, authorize).get(input)));
  const taskMutation = (event: Electron.IpcMainInvokeEvent, input: unknown, action: string,
    method: 'create' | 'update' | 'reorder' | 'delete' | 'clear') => runRuntimeMutation(action, () => scoped(event,
      () => taskHandlers[method](input), ({ handle: workspace, authorize, command }) => createScopedTaskHandlers(workspace, authorize)[method](command, input)));
  handle(ipcChannels.runtimeTaskCreate, (event, input) => taskMutation(event, input, 'creating a task', 'create'));
  handle(ipcChannels.runtimeTaskUpdate, (event, input) => taskMutation(event, input, 'updating a task', 'update'));
  handle(ipcChannels.runtimeTaskReorder, (event, input) => taskMutation(event, input, 'reordering tasks', 'reorder'));
  handle(ipcChannels.runtimeTaskDelete, (event, input) => taskMutation(event, input, 'deleting a task', 'delete'));
  handle(ipcChannels.runtimeTaskClear, (event, input) => taskMutation(event, input, 'clearing tasks', 'clear'));
  handle(ipcChannels.runtimeNewSession, async (event, input) => runRuntimeMutation('creating a session', () => scoped(event,
    () => sessionHandlers.newSession(input), ({ handle: workspace, authorize, command }) => createScopedSessionHandlers(workspace, authorize).newSession(command, input))));
  handle(ipcChannels.runtimeListSessions, (event, input) => scoped(event, () => sessionHandlers.listSessions(input),
    ({ handle: workspace, authorize }) => createScopedSessionHandlers(workspace, authorize).listSessions(input)));
  handle(ipcChannels.runtimeSwitchSession, async (event, input) => runRuntimeMutation('switching sessions', () => core
    ? coreAdapter(event).select(input) : sessionHandlers.selectSession(input)));
  handle(ipcChannels.runtimeSendSessionMessage, (event, input) => coreAdapter(event, core ?? monitorCore)
    .sendDirectMessage(input, (work) => runRuntimeMutation('sending a direct session message', work)));
  handle(ipcChannels.runtimeRenameSession, async (_event, input) => {
    const parsed = sessionRenameInputSchema.parse(input);
    return runRuntimeMutation('renaming a session', async () => runtimeStateSchema.parse(await runtime.renameSession(parsed.sessionId, parsed.name)));
  });
  handle(ipcChannels.runtimeDeleteSession, async (_event, input) => {
    const parsed = sessionDeleteInputSchema.parse(input);
    const canonicalPath = parsed.projectPath === undefined ? undefined : await projects.prepareKnownProjectCleanupPath(parsed.projectPath);
    return runRuntimeMutation('deleting a session', async () => runtimeStateSchema.parse(await runtime.deleteSession(parsed.sessionId, canonicalPath)));
  });
  handle(ipcChannels.runtimeForkSession, async (_event, input) => {
    const parsed = sessionEntryInputSchema.parse(input);
    return runRuntimeMutation('forking a session', async () => forkSessionResultSchema.parse(await runtime.forkSession(parsed.entryId)));
  });
  handle(ipcChannels.runtimeNavigateSessionBranch, async (_event, input) => {
    const parsed = sessionEntryInputSchema.parse(input);
    return runRuntimeMutation('switching conversation paths', async () => navigateSessionBranchResultSchema.parse(await runtime.navigateSessionBranch(parsed.entryId)));
  });
  handle(ipcChannels.runtimeDeleteSessionBranch, async (_event, input) => {
    const parsed = sessionEntryInputSchema.parse(input);
    return runRuntimeMutation('deleting a conversation path', async () => deleteSessionBranchResultSchema.parse(await runtime.deleteSessionBranch(parsed.entryId)));
  });
  handle(ipcChannels.runtimeCloneSession, async (_event, input) => {
    emptyInputSchema.parse(input);
    return runRuntimeMutation('cloning a session', async () => runtimeStateSchema.parse(await runtime.cloneSession()));
  });
  handle(ipcChannels.runtimeImportSession, async (event, input) => {
    emptyInputSchema.parse(input);
    const owner = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const options: Electron.OpenDialogOptions = {
      title: 'Import Pi session',
      properties: ['openFile'],
      filters: [{ name: 'Pi session', extensions: ['jsonl'] }],
    };
    const selected = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
    if (selected.canceled || !selected.filePaths[0]) return null;
    return runRuntimeMutation('importing a session', async () => runtimeStateSchema.parse(await runtime.importSession(selected.filePaths[0]!)));
  });
  handle(ipcChannels.runtimeCompact, async (_event, input) => {
    const parsed = compactInputSchema.parse(input);
    return runRuntimeMutation('compacting context', async () => runtimeStateSchema.parse(await runtime.compact(parsed.instructions)));
  });
  const desktopFiles = createFileHandlers(files);
  const desktopGit = createGitHandlers(git);
  registerWordReviewIpc(handle, () => settings.getStoragePath(), async (event, run) => {
    const documentIsCurrent = invocationGuards.get(event) ?? (() => false);
    const generation = connections?.state.generation;
    const current = () => documentIsCurrent() && (!connections || connections.isLocal && connections.state.generation === generation);
    if (!current()) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'Word review is only available for the local desktop project.', retryable: false });
    return core
      ? coreAdapter(event).scoped(({ handle: workspace, authorize }) => run(workspace.files, current, { workspace, authorize }))
      : run(files, current);
  });
  handle(ipcChannels.filesList, (event, input) => core
    ? coreAdapter(event).scoped(({ handle: workspace, authorize }) => createScopedFileHandlers(workspace, authorize).list(input)) : desktopFiles.list(input));
  handle(ipcChannels.filesSearch, (event, input) => core
    ? coreAdapter(event).scoped(({ handle: workspace, authorize }) => createScopedFileHandlers(workspace, authorize).search(input)) : desktopFiles.search(input));
  handle(ipcChannels.filesRead, (event, input) => core
    ? coreAdapter(event).scoped(({ handle: workspace, authorize }) => createScopedFileHandlers(workspace, authorize).readDesktop(input)) : desktopFiles.read(input));
  handle(ipcChannels.filesRevealLink, async (event, input) => {
    const parsed = filePathInputSchema.parse(input);
    const owner = ownerWindow(event), documentIsCurrent = invocationGuards.get(event) ?? (() => false);
    const generation = connections?.state.generation;
    const current = () => documentIsCurrent() && (!connections || connections.isLocal && connections.state.generation === generation);
    return openFileResultSchema.parse(await files.revealLink(parsed.path, 'local', async (absolute) => {
      if (!current()) return false;
      const result = await dialog.showMessageBox(owner, {
        type: 'question',
        title: 'Show outside file',
        message: 'Show this file outside the active project?',
        detail: absolute,
        buttons: ['Cancel', 'Show in folder'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return result.response === 1 && current();
    }));
  });
  handle(ipcChannels.filesShowLinkContextMenu, async (event, input) => {
    const { path: reference } = filePathInputSchema.parse(input);
    const owner = ownerWindow(event), documentIsCurrent = invocationGuards.get(event) ?? (() => false);
    const generation = connections?.state.generation, root = files.getRootOrNull();
    const current = () => documentIsCurrent() && files.getRootOrNull() === root
      && (!connections || connections.isLocal && connections.state.generation === generation);
    let selected = false;
    await new Promise<void>((resolve) => {
      Menu.buildFromTemplate([
        { label: 'Show in folder', click: () => { selected = true; } },
        { label: 'Copy link', click: () => { if (current()) clipboard.writeText(reference); } },
      ]).popup({ window: owner, callback: resolve });
    });
    return openFileResultSchema.parse({ opened: selected && current() });
  });
  handle(ipcChannels.filesOpen, async (_event, input) => {
    const parsed = filePathInputSchema.parse(input);
    return openFileResultSchema.parse(await files.open(parsed.path));
  });
  handle(ipcChannels.gitStatus, (event, input) => core
    ? coreAdapter(event).scoped(({ handle: workspace, authorize }) => createScopedGitHandlers(workspace, authorize).status(input)) : desktopGit.status(input));
  handle(ipcChannels.gitDiff, (event, input) => core
    ? coreAdapter(event).scoped(({ handle: workspace, authorize }) => createScopedGitHandlers(workspace, authorize).diff(input)) : desktopGit.diff(input));
  handle(pullRequestReviewChannels.status, async (event, input) => {
    const { projectPath, head, branch } = pullRequestReviewInputSchema.parse(input);
    const documentIsCurrent = invocationGuards.get(event) ?? (() => false);
    const generation = connections?.state.generation;
    const targetIsCurrent = () => {
      const project = runtime.getState(false).project;
      return documentIsCurrent() && (connections === undefined || connections.isLocal && connections.state.generation === generation)
        && project?.trusted === true && project.path === projectPath;
    };
    const review = async (root: string | null, current: () => boolean) => pullRequestReviewStatusSchema.parse(
      root === projectPath && current() ? await readPullRequestReview(root, head, branch, current) : { kind: 'unavailable', head, reason: 'head-changed' });
    if (!targetIsCurrent()) return review(null, targetIsCurrent);
    if (core?.workspaces) {
      return coreAdapter(event).scoped(async ({ handle: workspace, live }) => {
        await workspace.files.assertBoundRootIdentity();
        const status = await review(workspace.root, () => live() && targetIsCurrent());
        await workspace.files.assertBoundRootIdentity();
        return status;
      });
    }
    return review(files.getRootOrNull(), () => targetIsCurrent() && files.getRootOrNull() === projectPath);
  });
  handle(ipcChannels.gitCombinedDiff, (event, input) => core
    ? coreAdapter(event).scoped(({ handle: workspace, authorize }) => createScopedGitHandlers(workspace, authorize).desktopCombinedDiff(input)) : desktopGit.combinedDiff(input));
  handle(ipcChannels.gitWorktrees, (event, input) => core
    ? coreAdapter(event).scoped(({ handle: workspace, authorize }) => createScopedGitHandlers(workspace, authorize).desktopWorktrees(input)) : desktopGit.worktrees(input));
  handle(ipcChannels.gitBranches, (event, input) => core
    ? coreAdapter(event).scoped(({ handle: workspace, authorize }) => createScopedGitHandlers(workspace, authorize).desktopBranches(input)) : desktopGit.branches(input));
  handle(ipcChannels.gitSwitchBranch, (event, input) => queueProjectActivation.runSerializedMutation(async () => {
    assertProjectActivationIdle(runtime, 'switching branches');
    const status = core
      ? await coreAdapter(event).scoped(async ({ handle: workspace, authorize }) => {
        if (authorize().currentGeneration !== workspace.generation) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The project changed.', retryable: true });
        await workspace.files.assertBoundRootIdentity();
        if (authorize().currentGeneration !== workspace.generation) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The project changed.', retryable: true });
        return createGitHandlers(workspace.git).switchBranch(input);
      })
      : await desktopGit.switchBranch(input);
    assertProjectActivationIdle(runtime, 'switching branches');
    return gitStatusSchema.parse(status);
  }));
  handle(ipcChannels.gitSwitchWorktree, async (event, input) => queueProjectActivation.run(async () => {
    assertProjectActivationIdle(runtime, 'changing worktrees');
    const current = runtime.getState(false);
    const selectedPath = await git.resolveWorktree(gitWorktreeInputSchema.parse(input).path);
    assertProjectActivationIdle(runtime, 'changing worktrees');
    if (current.project?.path === selectedPath) return runtimeStateSchema.parse(current);
    const activation = await projects.prepareOpenPath(selectedPath, BrowserWindow.fromWebContents(event.sender) ?? undefined);
    if (!activation) return runtimeStateSchema.parse(current);
    return runtimeStateSchema.parse(await activatePreparedProject(activation, activationServices, 'changing worktrees'));
  }));
  handle(ipcChannels.gitCreateWorktreeSession, async (_event, input) => queueProjectActivation.run(async () => {
    assertProjectActivationIdle(runtime, 'creating an isolated worktree session');
    const current = runtime.getState(false);
    if (!current.project?.trusted) {
      throw new PiDesktopError({ code: 'PROJECT_NOT_TRUSTED', message: 'Trust the active project before creating an isolated worktree session.', retryable: false });
    }
    const { entryId } = sessionEntryInputSchema.parse(input);
    const selectedText = runtime.forkPrompt(entryId);
    const sourceProjectPath = current.project.path;
    const worktree = await git.createWorktree(selectedText);
    try {
      const activation = await projects.prepareDerivedWorktree(worktree.path, sourceProjectPath);
      const state = await activatePreparedProject(activation, activationServices, 'creating an isolated worktree session');
      return gitWorktreeSessionResultSchema.parse({ state, selectedText, worktree: { ...worktree, current: true } });
    } catch (error) {
      return discardCreatedWorktreeAfterFailure(error, () => git.discardCreatedWorktree(worktree));
    }
  }));
  handle(ipcChannels.gitOpenBranchWorktree, async (_event, input) => queueProjectActivation.run(async () => {
    assertProjectActivationIdle(runtime, 'opening a branch worktree');
    const current = runtime.getState(false);
    if (!current.project?.trusted) {
      throw new PiDesktopError({ code: 'PROJECT_NOT_TRUSTED', message: 'Trust the active project before opening a branch in its own worktree.', retryable: false });
    }
    const { name } = gitBranchNameInputSchema.parse(input);
    const sourceProjectPath = current.project.path;
    const worktreePath = await git.openBranchWorktree(name);
    try {
      const activation = await projects.prepareDerivedWorktree(worktreePath, sourceProjectPath);
      return runtimeStateSchema.parse(await activatePreparedProject(activation, activationServices, 'opening a branch worktree'));
    } catch (error) {
      return discardCreatedWorktreeAfterFailure(error, () => git.discardCreatedWorktree({ path: worktreePath, branch: null }));
    }
  }));
  handle(ipcChannels.gitDeleteBranch, async (event, input) => queueProjectActivation.run(async () => {
    const { name } = gitBranchNameInputSchema.parse(input);
    const current = runtime.getState(false);
    if (!current.project?.trusted) {
      throw new PiDesktopError({ code: 'PROJECT_NOT_TRUSTED', message: 'Trust the active project before deleting branches.', retryable: false });
    }
    const worktrees = await git.worktrees();
    const held = worktrees.find((worktree) => worktree.branch === name);
    if (held && held.path === worktrees[0]?.path) {
      throw new PiDesktopError({ code: 'INVALID_REQUEST', message: `${name} is checked out in the primary worktree. Switch that worktree to another branch first.`, retryable: false });
    }
    const running = held ? runtime.runningSessionsForPath(held.path) : [];
    if (running.length > 0) {
      const titles = running.map((session) => `“${session.title}”`).join(', ');
      throw new PiDesktopError({ code: 'RUN_ACTIVE', message: `${name} is in use by ${running.length === 1 ? 'running session' : 'running sessions'} ${titles}. Stop ${running.length === 1 ? 'it' : 'them'} before deleting the branch.`, retryable: true });
    }
    let state = current;
    if (held?.current) {
      assertProjectActivationIdle(runtime, 'deleting the active branch');
      const activation = await projects.prepareOpenPath(worktrees[0]!.path, BrowserWindow.fromWebContents(event.sender) ?? undefined);
      if (!activation) return runtimeStateSchema.parse(current);
      state = await activatePreparedProject(activation, activationServices, 'deleting the active branch');
    }
    if (held) {
      const closeProjectPath = (runtime as unknown as { closeProjectPath?: (projectPath: string) => Promise<void> }).closeProjectPath;
      await closeProjectPath?.(held.path);
    }
    await git.deleteBranch(name);
    return runtimeStateSchema.parse(state);
  }));
  handle(ipcChannels.gitHistory, (event, input) => core
    ? coreAdapter(event).scoped(({ handle: workspace, authorize }) => createScopedGitHandlers(workspace, authorize).history(input)) : desktopGit.history(input));
  handle(ipcChannels.gitCommitDetails, (event, input) => core
    ? coreAdapter(event).scoped(({ handle: workspace, authorize }) => createScopedGitHandlers(workspace, authorize).commitDetails(input)) : desktopGit.commitDetails(input));
  handle(ipcChannels.gitOperation, (event, input) => queueProjectActivation.runSerializedMutation(() => core
    ? coreAdapter(event).scoped(async ({ handle: workspace, authorize }) => {
      if (authorize().currentGeneration !== workspace.generation) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The project changed.', retryable: true });
      await workspace.files.assertBoundRootIdentity();
      if (authorize().currentGeneration !== workspace.generation) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The project changed.', retryable: true });
      return createGitHandlers(workspace.git).runOperation(input);
    }) : desktopGit.runOperation(input)));
  handle(ipcChannels.gitRevertPath, (event, input) => queueProjectActivation.runSerializedMutation(() => core
    ? coreAdapter(event).scoped(async ({ handle: workspace, authorize }) => {
      if (authorize().currentGeneration !== workspace.generation) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The project changed.', retryable: true });
      await workspace.files.assertBoundRootIdentity();
      if (authorize().currentGeneration !== workspace.generation) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The project changed.', retryable: true });
      return createGitHandlers(workspace.git).revertPath(input);
    }) : desktopGit.revertPath(input)));
  handle(ipcChannels.sessionExport, async (event, input) => {
    emptyInputSchema.parse(input);
    const state = runtime.getState();
    if (!state.sessionId) {
      throw new PiDesktopError({ code: 'RUNTIME_NOT_READY', message: 'Open a session before exporting it.', retryable: true });
    }
    const title = state.sessions?.find((session) => session.id === state.sessionId)?.title ?? state.sessionId;
    const artifact = buildSessionExport({
      sessionId: state.sessionId,
      title,
      projectPath: state.project?.path ?? null,
      model: state.model ? `${state.model.provider}/${state.model.id}` : null,
      permissionLevel: state.permissionLevel ?? null,
      messages: state.messages.map((message) => ({ role: message.role, text: message.text })),
      tools: (state.tools ?? []).map((tool) => ({ name: tool.name, status: tool.status, output: tool.output })),
      error: state.error?.message ?? null,
    });
    const result = await dialog.showSaveDialog(ownerWindow(event), {
      title: 'Export session',
      defaultPath: `session-${state.sessionId}.md`,
      filters: [
        { name: 'Markdown', extensions: ['md'] },
        { name: 'JSON', extensions: ['json'] },
      ],
    });
    if (result.canceled || !result.filePath) return sessionExportResultSchema.parse({ saved: false });
    const markdown = result.filePath.toLocaleLowerCase().endsWith('.json') ? false : true;
    await fs.writeFile(result.filePath, markdown ? artifact.markdown : artifact.json, 'utf8');
    return sessionExportResultSchema.parse({ saved: true, path: result.filePath });
  });
  handle(ipcChannels.terminalCreate, (event, input) => {
    const parsed = terminalCreateInputSchema.parse(input);
    return terminalCreateResultSchema.parse(terminal.create(event.sender.id, parsed.cols, parsed.rows));
  });
  handle(ipcChannels.terminalWrite, (event, input) => {
    const parsed = terminalWriteInputSchema.parse(input);
    terminal.write(event.sender.id, parsed.id, parsed.data);
  });
  handle(ipcChannels.terminalAck, (event, input) => {
    const parsed = terminalAckInputSchema.parse(input);
    terminal.acknowledge(event.sender.id, parsed.id, parsed.characters);
  });
  handle(ipcChannels.terminalResize, (event, input) => {
    const parsed = terminalResizeInputSchema.parse(input);
    terminal.resize(event.sender.id, parsed.id, parsed.cols, parsed.rows);
  });
  handle(ipcChannels.terminalClose, (event, input) => {
    const parsed = terminalCloseInputSchema.parse(input);
    terminal.close(event.sender.id, parsed.id);
  });
  handle(ipcChannels.mcpGet, async (_event, input) => {
    emptyInputSchema.parse(input);
    return mcpServerListSchema.parse(await mcpConfig.list());
  });
  const mcpInvocation = (event: Electron.IpcMainInvokeEvent) => {
    const documentIsCurrent = invocationGuards.get(event);
    const generation = connections?.state.generation;
    const isCurrent = () => documentIsCurrent?.() === true
      && (!connections || connections.isLocal && connections.state.generation === generation);
    const assertCurrent = () => {
      if (!isCurrent()) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The initiating window or local connection changed. Try again from Settings.', retryable: true });
    };
    assertCurrent();
    return { isCurrent, assertCurrent };
  };
  let mcpSaveInProgress = false;
  handle(ipcChannels.mcpSet, async (event, input) => {
    const servers = mcpServerListSchema.parse(input);
    const { assertCurrent } = mcpInvocation(event);
    if (mcpSaveInProgress) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'An MCP settings save is already in progress.', retryable: true });
    mcpSaveInProgress = true;
    try {
      const existing = await mcpConfig.list();
      assertCurrent();
      const approvals = servers.flatMap((server) => {
        if (server.transport !== 'stdio' || !server.enabled) return [];
        const previous = existing.find((item) => item.name === server.name);
        if (previous?.transport === 'stdio' && previous.enabled && previous.command === server.command
          && JSON.stringify(previous.args) === JSON.stringify(server.args)) return [];
        const exact = JSON.stringify([server.command, ...server.args]).replace(/[^\x20-\x7e]|[&<>']/g,
          (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);
        if (exact.length > 960) {
          throw new PiDesktopError({ code: 'INVALID_REQUEST', message: `Local MCP server ${server.name} has a command or arguments too long for native approval. Shorten them or save the server disabled.`, retryable: false });
        }
        return [{ name: server.name, exact: exact.match(/.{1,64}/g)!.join('\n') }];
      });
      for (const { name, exact } of approvals) {
        assertCurrent();
        const result = await dialog.showMessageBox(ownerWindow(event), {
          type: 'warning',
          title: 'Enable local MCP server',
          message: `Allow ${name} to run a local command?`,
          detail: `Fate may run this command as you, without asking again. Enable it only if you trust the command and its arguments.\n\nJSON list (command first, then arguments; line breaks are display wrapping):\n${exact}`,
          buttons: ['Cancel', 'Enable local server'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        assertCurrent();
        if (result.response !== 1) {
          throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'Local MCP approval was canceled. No MCP settings were saved.', retryable: false });
        }
      }
      const saved = await mcpConfig.update((current) => {
        assertCurrent();
        if (JSON.stringify(current) !== JSON.stringify(existing)) {
          throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The saved MCP settings changed. Reopen Settings and review the current list before saving again.', retryable: true });
        }
        return servers;
      }, assertCurrent);
      monitorWatches?.recheckConnectors(saved);
      return saved;
    } finally {
      mcpSaveInProgress = false;
    }
  });
  handle(ipcChannels.mcpProbe, async (event, input) => {
    const { name } = mcpProbeInputSchema.parse(input);
    const { isCurrent, assertCurrent } = mcpInvocation(event);
    const probe = await mcpConfig.withCurrent((servers) => {
      assertCurrent();
      const server = servers.find((item) => item.name === name && item.enabled);
      if (!server) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: `MCP server ${name} is not enabled. Check Settings > MCP.`, retryable: false });
      return { tools: new McpService([server], isCurrent).probe(name) };
    });
    const tools = await probe.tools;
    assertCurrent();
    return mcpProbeResultSchema.parse({ tools });
  });
  const googleAccount = () => {
    if (!google) throw new Error('Google is unavailable in this window.');
    return google;
  };
  handle(ipcChannels.googleGet, async (_event, input) => {
    emptyInputSchema.parse(input);
    return googleStatusSchema.parse(await googleAccount().status());
  });
  handle(ipcChannels.googleSetClient, async (_event, input) => googleStatusSchema.parse(await googleAccount().setClient(googleClientInputSchema.parse(input))));
  handle(ipcChannels.googleConnect, async (_event, input) => googleStatusSchema.parse(await googleAccount().connect(googleConnectInputSchema.parse(input).access)));
  handle(ipcChannels.googleDisconnect, async (_event, input) => {
    emptyInputSchema.parse(input);
    return googleStatusSchema.parse(await googleAccount().disconnect());
  });
  handle(ipcChannels.googleWriteControl, async (event, input) => {
    const request = googleWriteControlInputSchema.parse(input);
    const assertWindow = () => {
      connections?.assertLocal();
      if (!invocationGuards.get(event)?.()) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The initiating renderer document is unavailable.', retryable: false });
    };
    assertWindow();
    if (request.action !== 'allow-workflow') return googleWriteControlResultSchema.parse(runtime.controlGoogleWrites(request));
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || window.isDestroyed()) throw new Error('Google workflow authorization requires an active desktop window.');
    return googleWriteControlResultSchema.parse(await runtime.allowGoogleWorkflow(request, async (agent, account) => {
      const { response } = await dialog.showMessageBox(window, {
        type: 'warning', message: `Allow Google workflow writes for ${agent}?`,
        detail: `Google account: ${account}\n\nDirect prompts in this foreground chat, and new or explicitly resumed GoalMax goals and their automatic continuations, can send Gmail and create, update or delete events on your primary Calendar without asking again. The grant also covers Full-access runs by this Agent in trusted projects started by those prompts or goals. It does not cover routines, watches, queued prompts, or other Agents.\n\nChoose ${GOOGLE_WORKFLOW_HOURS} hours or no time limit. Either choice ends on Stop, /google-writes revoke, loss of account or chat authority (including a permission downgrade), or app restart. Revoking here also ends access for project runs started under this grant.`,
        buttons: ['Cancel', `Allow for ${GOOGLE_WORKFLOW_HOURS} hours`, 'Allow with no time limit'], defaultId: 0, cancelId: 0, noLink: true,
      });
      return response === 1 ? 'timed' : response === 2 ? 'no-timeout' : null;
    }, assertWindow));
  });
  handle(ipcChannels.piMigrationInspect, async (_event, input) => {
    emptyInputSchema.parse(input);
    const project = runtime.getState(false).project;
    return piMigrationReportSchema.parse(await piMigration.inspect(project?.trusted ? project.path : undefined));
  });
  handle(ipcChannels.piMigrationImport, async (_event, input) => {
    emptyInputSchema.parse(input);
    return piMigrationResultSchema.parse(await piMigration.importMissing());
  });
  handle(ipcChannels.settingsGet, async (_event, input) => {
    emptyInputSchema.parse(input);
    return appSettingsSchema.parse(await settings.load());
  });
  handle(ipcChannels.settingsSet, async (_event, input) => {
    const previous = settings.get();
    let saved = appSettingsSchema.parse(await settings.set(appSettingsSchema.parse(input)));
    updates.refreshChannel(settings.get().betaUpdates);
    if (JSON.stringify(previous.memoryLearning) !== JSON.stringify(saved.memoryLearning)) learning?.settingsChanged();
    if (!saved.musicPlayerEnabled) music.reset();
    await hotkey.applySpeechSettings(saved.speech);
    if (saved.computerUseElevated && !previous.computerUseElevated) {
      if (!isElevated()) {
        if (!await relaunchElevated()) saved = appSettingsSchema.parse(await settings.set({ ...saved, computerUseElevated: false }));
      } else {
        void computerUse?.setEnabled(true);
      }
    } else if (!saved.computerUseElevated && previous.computerUseElevated) {
      void computerUse?.setEnabled(false);
    }
    return saved;
  });
  handle(ipcChannels.updatesCheck, async (_event, input) => {
    updateCheckInputSchema.parse(input);
    return updateCheckResultSchema.parse(await updates.setChannel((await settings.load()).betaUpdates));
  });
  handle(ipcChannels.updatesOpenDownload, async (_event, input) => {
    emptyInputSchema.parse(input);
    await updates.openDownload();
    return openUpdateDownloadResultSchema.parse({ opened: true });
  });
  handle(ipcChannels.updatesGetState, (_event, input) => {
    emptyInputSchema.parse(input);
    return updateStateSchema.parse(updates.getState());
  });
  handle(ipcChannels.updatesCancel, async (_event, input) => {
    emptyInputSchema.parse(input);
    return updateStateSchema.parse(await updates.cancel());
  });
  handle(ipcChannels.updatesInstall, async (event, input) => {
    emptyInputSchema.parse(input);
    const owner = ownerWindow(event);
    const authorized = invocationGuards.get(event) ?? (() => false);
    return updateStateSchema.parse(await updates.install(async (version, action) => {
      if (!owner || !authorized()) return false;
      const label = { 'open-installer': 'Open setup', 'open-dmg': 'Open disk image', 'restart-appimage': 'Restart and update', 'show-appimage': 'Show AppImage' }[action];
      const { response } = await dialog.showMessageBox(owner, {
        type: 'question',
        title: 'Fate UI update',
        message: `Continue with Fate UI ${version}?`,
        detail: 'The download matches the SHA-256 checksum published with it. This detects corruption but does not authenticate the publisher.',
        buttons: ['Cancel', label],
        defaultId: 0,
        cancelId: 0,
      });
      return response === 1;
    }, authorized));
  });
  handle(ipcChannels.themesGet, async (_event, input) => {
    emptyInputSchema.parse(input);
    return themeCatalogSchema.parse(await settings.loadThemes(runtime.getState(false).project));
  });
  handle(ipcChannels.speechGetStatus, async (_event, input) => {
    emptyInputSchema.parse(input);
    return speechStatusSchema.parse(await speech.getStatus());
  });
  handle(ipcChannels.speechEnsureModel, async (_event, input) => {
    const { modelId } = speechModelInputSchema.parse(input);
    await speech.download(modelId);
  });
  handle(ipcChannels.speechDownloadModel, async (_event, input) => {
    const { modelId } = speechModelInputSchema.parse(input);
    await speech.download(modelId);
    return speechStatusSchema.parse(await speech.getStatus());
  });
  handle(ipcChannels.speechCancelDownload, (_event, input) => {
    const { modelId } = speechModelInputSchema.parse(input);
    return speechCancelResultSchema.parse({ cancelled: speech.cancelDownload(modelId) });
  });
  handle(ipcChannels.speechRemoveModel, async (_event, input) => {
    const { modelId } = speechModelInputSchema.parse(input);
    await speech.remove(modelId);
    return speechStatusSchema.parse(await speech.getStatus());
  });
  const voiceGuard = (event: Electron.IpcMainInvokeEvent) => {
    const valid = invocationGuards.get(event);
    const sender = event.sender;
    return () => valid?.() === true && BrowserWindow.fromWebContents(sender)?.webContents === sender;
  };
  handle(ipcChannels.speechClaimAttempt, (event, input) => {
    const { attemptId } = speechAttemptInputSchema.parse(input);
    voice.claim(event.sender, attemptId, voiceGuard(event));
  });
  handle(ipcChannels.speechReleaseAttempt, (event, input) => {
    const { attemptId } = speechAttemptInputSchema.parse(input);
    return voice.release(event.sender, attemptId);
  });
  handle(ipcChannels.speechTranscribe, async (event, input) => {
    const { modelId, audio, language, attemptId } = speechTranscribeInputSchema.parse(input);
    return speechTranscriptionSchema.parse(await voice.transcribe(event.sender, attemptId, voiceGuard(event), modelId, audio, language));
  });
  handle(ipcChannels.speechCancel, async (event, input) => {
    const { attemptId } = speechAttemptInputSchema.parse(input);
    return speechCancelResultSchema.parse({ cancelled: await voice.cancelBatch(event.sender, attemptId) });
  });
  handle(ipcChannels.speechStreamStart, (event, input) => {
    const { modelId, language, refine, attemptId } = speechStreamStartInputSchema.parse(input);
    return voice.start(event.sender, attemptId, voiceGuard(event), modelId, language, refine);
  });
  handle(ipcChannels.speechStreamFeed, (event, input) => {
    const { audio, attemptId } = speechStreamFeedInputSchema.parse(input);
    return voice.feed(event.sender, attemptId, audio);
  });
  handle(ipcChannels.speechStreamStop, (event, input) => {
    const { attemptId } = speechAttemptInputSchema.parse(input);
    return voice.stop(event.sender, attemptId);
  });
  handle(ipcChannels.speechStreamCancel, (event, input) => {
    const { attemptId } = speechAttemptInputSchema.parse(input);
    return voice.cancelStream(event.sender, attemptId);
  });
  handle(ipcChannels.speechHotkeyStatus, (_event, input) => {
    emptyInputSchema.parse(input);
    return speechHotkeyStatusSchema.parse(hotkey.getStatus());
  });
  const requireMusicEnabled = async () => {
    if (!(await settings.load()).musicPlayerEnabled) {
      throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'Enable the music player in Settings before loading media.', retryable: false });
    }
  };
  handle(ipcChannels.musicGetStatus, async (_event, input) => {
    emptyInputSchema.parse(input);
    await requireMusicEnabled();
    return musicStatusSchema.parse(await music.getStatus());
  });
  handle(ipcChannels.musicLoad, async (_event, input) => {
    const { url } = musicLoadInputSchema.parse(input);
    try {
      await requireMusicEnabled();
      return musicQueueResultSchema.parse({ ok: true, value: musicQueueSchema.parse(await music.load(url)) });
    } catch (error) {
      const normalized = error instanceof PiDesktopError ? error.normalized : normalizeError(error);
      return musicQueueResultSchema.parse({ ok: false, error: normalized });
    }
  });
  handle(ipcChannels.musicResolveTrack, async (_event, input) => {
    const { trackId } = musicTrackInputSchema.parse(input);
    try {
      await requireMusicEnabled();
      return musicStreamResultSchema.parse({ ok: true, value: musicStreamSchema.parse(await music.resolveTrack(trackId)) });
    } catch (error) {
      const normalized = error instanceof PiDesktopError ? error.normalized : normalizeError(error);
      return musicStreamResultSchema.parse({ ok: false, error: normalized });
    }
  });
  handle(ipcChannels.musicClearQueue, async (_event, input) => {
    emptyInputSchema.parse(input);
    try {
      await requireMusicEnabled();
      music.clearQueue();
      return musicClearResultSchema.parse({ ok: true });
    } catch (error) {
      const normalized = error instanceof PiDesktopError ? error.normalized : normalizeError(error);
      return musicClearResultSchema.parse({ ok: false, error: normalized });
    }
  });
  if (computerUse) {
    handle(ipcChannels.computerUseGetState, (_event, input) => {
      emptyInputSchema.parse(input);
      return computerUseStateSchema.parse(computerUse.getState());
    });
    handle(ipcChannels.computerUseSetEnabled, async (_event, input) => {
      const { enabled } = computerUseSetEnabledInputSchema.parse(input);
      return computerUseStateSchema.parse(await computerUse.setEnabled(enabled));
    });
  }
  handle(ipcChannels.diagnosticsGet, (_event, input) => {
    emptyInputSchema.parse(input);
    const state = runtime.getState(false);
    return diagnosticsSchema.parse({
      appVersion: app.getVersion(), electronVersion: process.versions.electron ?? '', nodeVersion: process.versions.node,
      chromeVersion: process.versions.chrome ?? '', piVersion: packageManifest.dependencies['@earendil-works/pi-coding-agent'],
      platform: process.platform, arch: process.arch, agentDirectory: getAgentDir(), projectPath: state.project?.path ?? null,
      runtimeStatus: state.status, sessionId: state.sessionId, packaged: app.isPackaged,
    });
  });
  handle(ipcChannels.logsGet, (_event, input) => {
    emptyInputSchema.parse(input);
    return logListSchema.parse(logs.list());
  });
  handle(ipcChannels.attestationsQuery, async (_event, input) => {
    const request = attestationQueryRequestSchema.parse(input);
    return attestationQueryResultSchema.parse(await resolveAttestationQuery(runtime, attestations, request));
  });
  handle(ipcChannels.checkpointsRestore, (_event, input) => queueProjectActivation.runSerializedMutation(async () => {
    const { attestationId } = checkpointRestoreRequestSchema.parse(input);
    if (!checkpoints) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'Checkpoint restore is unavailable on this host.', retryable: false });
    const state = runtime.getState(false);
    if (!state.project?.trusted) throw new PiDesktopError({ code: 'INVALID_PROJECT', message: 'Open a trusted project before restoring a checkpoint.', retryable: false });
    if (state.streaming) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'Stop the running session before restoring a checkpoint.', retryable: true });
    return checkpointRestoreResultSchema.parse(await checkpoints.restore(state.project.path, attestationId, state.sessionId));
  }));
  handle(ipcChannels.usageQuery, async (_event, input) => {
    const { days } = usageQueryInputSchema.parse(input);
    const project = runtime.getState(false).project;
    if (!project) return usageQueryResultSchema.parse({ today: emptyUsage, window: emptyUsage, days: [], models: [], sessions: [], dailyBudgetUsd: null });
    return usageQueryResultSchema.parse(await usageLedgerFor(core?.paths.dataRoot ?? fateDataRoot()).query(project.path, days, settings.get().dailyBudgetUsd));
  });
  handle(ipcChannels.gitHunks, (event, input) => core
    ? coreAdapter(event).scoped(({ handle: workspace }) => createGitHandlers(workspace.git).hunks(input)) : desktopGit.hunks(input));
  handle(ipcChannels.gitRevertHunk, (event, input) => queueProjectActivation.runSerializedMutation(() => core
    ? coreAdapter(event).scoped(async ({ handle: workspace, authorize }) => {
      if (authorize().currentGeneration !== workspace.generation) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The project changed.', retryable: true });
      await workspace.files.assertBoundRootIdentity();
      if (authorize().currentGeneration !== workspace.generation) throw new PiDesktopError({ code: 'INVALID_REQUEST', message: 'The project changed.', retryable: true });
      return createGitHandlers(workspace.git).revertHunk(input);
    }) : desktopGit.revertHunk(input)));
  handle(ipcChannels.hooksGet, async (_event, input) => {
    emptyInputSchema.parse(input);
    return hookListSchema.parse(await hooksConfig.list());
  });
  handle(ipcChannels.hooksSet, async (_event, input) => hookListSchema.parse(await hooksConfig.save(hookListSchema.parse(input))));
  handle(ipcChannels.lspGet, async (_event, input) => {
    emptyInputSchema.parse(input);
    return lspServerListSchema.parse(await lspConfig.list());
  });
  handle(ipcChannels.lspSet, async (_event, input) => lspServerListSchema.parse(await lspConfig.save(lspServerListSchema.parse(input))));

  const openRecoveredProjectPath = (projectPath: string, owner?: BrowserWindow) => {
    const open = async () => {
      const opened = await openProjectPath(projectPath, owner);
      await applyPendingRecovery(runtime, recovery);
      const current = runtime.getState();
      const target = await canonicalizeProjectPath(projectPath).catch(() => null);
      if (target && opened.project?.path === target && current.project?.path === target && owner && !owner.isDestroyed()
        && isTrustedRendererUrl(owner.webContents.getURL(), rendererPolicy)) {
        owner.webContents.send(ipcChannels.appCommand, appCommandSchema.parse('project-opened-from-launch'));
      }
      return current;
    };
    return connections ? connections.local(open) : open();
  };
  return { openProjectPath: openRecoveredProjectPath, focusProjectPath, voiceTarget: () => voice.target() };
}
