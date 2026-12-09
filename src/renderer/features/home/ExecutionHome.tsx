import * as Popover from '@radix-ui/react-popover';
import { ArrowUp, Check, ChevronDown, GitBranch, Shield, ShieldCheck, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import type { DesktopConnectionState } from '../../../shared/contracts/connections';
import { UnconfirmedCommand } from '../../../client/HttpCommandTransport';
import type { HomeChatChoices, HomeChatOptions } from '../../../shared/contracts/executionHome';
import { permissionLevelSchema } from '../../../shared/contracts/ipc';
import { modelIdentity } from '../../../shared/modelVisibility';
import { WorkspaceBackground } from '../../background/BackgroundProvider';
import { MiddleEllipsis } from '../../components/MiddleEllipsis';
import { permissionLabels } from '../../lib/permissionLabels';
import { thinkingLabel } from '../../lib/thinkingLabel';
import { getDesktopApiOptional, getDesktopConnectionState, getFateApiOptional, getWebApiOptional } from '../../platform/api';
import { MAX_HOME_REVIEWS, useDesktopHomeStore, type HomeRemoteBinding } from '../../platform/desktopHome';
import { useExecutionHost } from '../../platform/executionHost';
import { projectPathKey, useProjectStore } from '../../stores/projectStore';
import { canMutateNetwork, currentNetworkScope, useRuntimeStore, type RegisteredWorkspace } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';
import { selectGitStatusView, useWorkspaceStore } from '../../stores/workspaceStore';
import { WorkInPicker, type WorkInOption } from './WorkInPicker';
import { EffortSlider } from '../chat/EffortSlider';

const homeThinkingLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
import './execution-home.css';

function bindingOf(host: DesktopConnectionState | null | undefined): HomeRemoteBinding | null {
  return host?.kind === 'remote' && host.profile && host.serverEpoch && ['observing', 'controlling', 'synchronizing'].includes(host.status)
    ? { generation: host.generation, profileId: host.profile.id, hostId: host.profile.hostId, serverEpoch: host.serverEpoch }
    : null;
}

function sameBinding(a: HomeRemoteBinding | null, b: HomeRemoteBinding | null): boolean {
  return Boolean(a && b && a.generation === b.generation && a.profileId === b.profileId && a.hostId === b.hostId && a.serverEpoch === b.serverEpoch);
}

function sameWorkspace(a: RegisteredWorkspace | null | undefined, b: RegisteredWorkspace | null | undefined): boolean {
  return Boolean(a && b && a.workspaceId === b.workspaceId && a.workspaceGeneration === b.workspaceGeneration);
}

export function ExecutionHome() {
  const store = useDesktopHomeStore()!;
  const host = useExecutionHost();
  const hostState = host?.state;
  const localGeneration = hostState?.kind === 'local' ? hostState.generation : null;
  const binding = bindingOf(hostState);
  const api = getFateApiOptional();
  const desktop = api?.desktop;
  const remote = api?.remote;
  const text = useStore(store, (draft) => draft.text);
  const picker = useStore(store, (draft) => draft.picker);
  const localDraft = useStore(store, (draft) => draft.local);
  const storedChoices = useStore(store, (draft) => draft.localChoices);
  const remoteDraft = useStore(store, (draft) => draft.remote);
  const attempt = useStore(store, (draft) => draft.attempt);
  const reviews = useStore(store, (draft) => draft.reviews);
  const archivedText = Boolean(text.trim() && reviews.some((review) => review.text.trim() === text.trim()));
  const knownFolders = useProjectStore((state) => state.projects);
  const remoteFolders = useRuntimeStore((state) => state.workspaces);
  const selected = useRuntimeStore((state) => state.selected);
  const phase = useRuntimeStore((state) => state.phase);
  const snapshot = useRuntimeStore((state) => state.snapshot);
  const networkError = useRuntimeStore((state) => state.error);
  const networkBusy = useRuntimeStore((state) => state.networkBusy);
  const remoteGit = useWorkspaceStore((state) => selectGitStatusView(state, 'network'));
  const modifier = useUiStore((state) => state.sendMessageWithModifier);
  const settingsOpen = useUiStore((state) => state.settingsOpen);
  const [optionsResult, setOptions] = useState<{ generation: number; options: HomeChatOptions | null } | null>(null);
  const [retryOptions, setRetryOptions] = useState(0);
  const [pick, setPick] = useState<'access' | 'model' | 'branch' | null>(null);
  const [branchBusy, setBranchBusy] = useState(false);
  const branchBusyRef = useRef(false);
  const newChatSeed = useStore(store, (draft) => draft.newChatSeed);
  const [modelQuery, setModelQuery] = useState('');
  const [choosing, setChoosing] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const choosingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const localFolder = localDraft && localDraft.generation === localGeneration ? localDraft : null;
  const remoteFolder = remoteDraft && sameBinding(binding, remoteDraft) ? remoteDraft.workspace : null;
  const remoteHeader = remoteFolder && phase === 'observing' && sameWorkspace(selected, remoteFolder) && snapshot && snapshot.header.serverEpoch === binding?.serverEpoch
    ? snapshot.header : null;

  useEffect(() => { if (!settingsOpen && document.activeElement === document.body) editor.current?.focus(); }, [settingsOpen]);
  useEffect(() => {
    if (localGeneration === null || !desktop?.getHomeChatOptions || settingsOpen) return;
    setOptions(null);
    let active = true;
    void desktop.getHomeChatOptions({ generation: localGeneration }).then((options) => {
      if (active) setOptions({ generation: localGeneration, options });
    }).catch(() => { if (active) setOptions({ generation: localGeneration, options: null }); });
    return () => { active = false; };
  }, [desktop, localGeneration, settingsOpen, retryOptions]);
  useEffect(() => { setPick(null); }, [localGeneration, settingsOpen]);
  useEffect(() => {
    if (remote && remoteHeader) void useWorkspaceStore.getState().loadNetworkGit(remote);
  }, [remote, remoteHeader]);


  const options = optionsResult?.generation === localGeneration ? optionsResult.options : null;
  const draftChoices = storedChoices?.generation === localGeneration ? storedChoices : null;
  const requestedModel = draftChoices?.model;
  const selectedModel = requestedModel
    ? options?.models.find((model) => model.provider === requestedModel.provider && model.id === requestedModel.id)
    : options?.defaultModel ? options.models.find((model) => modelIdentity(model.provider, model.id) === options.defaultModel) : options?.models[0];
  const modelLabel = localGeneration !== null ? selectedModel?.name ?? (requestedModel || options?.defaultModel ? 'Model unavailable' : 'Choose model') : 'Model set by host';
  const stagedThinking = draftChoices?.thinkingLevel;
  const effortLabel = selectedModel?.reasoning ? thinkingLabel(stagedThinking ?? selectedModel.thinkingLevel) : null;
  const permission = localGeneration !== null ? draftChoices?.level ?? options?.defaultPermission : remoteHeader?.controls.permissionLevel;
  const availableLevels = options ? permissionLevelSchema.options.slice(0, permissionLevelSchema.options.indexOf(options.maximumPermission) + 1) : [];
  const localChoices: HomeChatChoices | null = selectedModel && permission && availableLevels.includes(permission)
    ? { model: { provider: selectedModel.provider, id: selectedModel.id }, thinkingLevel: selectedModel.reasoning ? stagedThinking ?? selectedModel.thinkingLevel : 'off', level: permission } : null;
  const stageChoices = (changes: Partial<Pick<HomeChatChoices, 'model' | 'level' | 'thinkingLevel'>>) => {
    const live = getDesktopConnectionState();
    if (live?.kind !== 'local' || live.generation !== localGeneration || getDesktopApiOptional() !== desktop || store.getState().attempt) return;
    store.setState({ localChoices: { ...draftChoices, ...changes, generation: live.generation } });
    setError(null);
    setPick(null);
  };
  const modelFilter = modelQuery.trim().toLocaleLowerCase();
  const visibleModels = options?.models.filter((model) => `${model.name} ${model.provider} ${model.id}`.toLocaleLowerCase().includes(modelFilter)) ?? [];
  const branch = localFolder ? localFolder.branch : remoteHeader && remoteGit ? remoteGit.branch || null : null;
  const branchLabel = branch ?? (localFolder || remoteHeader && remoteGit ? 'No branch' : 'Branch unknown');
  const hostLabel = localGeneration !== null ? 'This PC' : hostState?.profile?.label ?? 'Choose device';
  const folderLabel = localFolder?.name ?? remoteFolder?.label ?? 'Choose folder';
  const executionTarget = {
    hostLabel, folderLabel, folderTitle: localFolder?.path, branchLabel, modelLabel, effortLabel,
    accessLabel: permission ? permissionLabels[permission] : 'Access unknown',
    permission,
    accessTitle: localGeneration !== null ? 'Access for the next local chat' : 'Current access reported by the host; not editable here',
  };
  const [pickerTarget, setPickerTarget] = useState<typeof executionTarget | null>(null);
  const visibleTarget = picker && pickerTarget ? pickerTarget : executionTarget;

  const chooseLocalFolder = async (path?: string) => {
    if (localGeneration === null || !desktop?.inspectHomeFolder || choosingRef.current || store.getState().attempt) return;
    const generation = localGeneration;
    const navigation = store.getState().navigation;
    const current = () => {
      const state = getDesktopConnectionState();
      return state?.kind === 'local' && state.generation === generation && getDesktopApiOptional() === desktop
        && store.getState().navigation === navigation && store.getState().view === 'home';
    };
    if (!current()) return;
    choosingRef.current = true; setChoosing(true); setError(null);
    try {
      const folder = await desktop.inspectHomeFolder(path ? { path } : {});
      if (!current() || !folder) return;
      if (path && projectPathKey(path) !== projectPathKey(folder.path)) {
        setError('That folder now resolves to a different location. Choose it again using the folder picker.');
        return;
      }
      store.setState({ local: { ...folder, generation } });
    } catch { if (current()) setError('The folder could not be verified. No session was started.'); }
    finally { choosingRef.current = false; setChoosing(false); }
  };

  useEffect(() => {
    if (!newChatSeed || localGeneration === null) return;
    const seed = newChatSeed;
    store.setState({ newChatSeed: null });
    if (seed.model || seed.level || seed.thinkingLevel) {
      store.setState({ localChoices: { generation: localGeneration,
        ...(seed.model ? { model: seed.model } : {}),
        ...(seed.thinkingLevel ? { thinkingLevel: seed.thinkingLevel } : {}),
        ...(seed.level ? { level: seed.level } : {}) } });
    }
    if (seed.path && desktop?.inspectHomeFolder) void chooseLocalFolder(seed.path);
  }, [newChatSeed, localGeneration, desktop]);

  const chooseBranch = async (name: string) => {
    if (!localFolder || localGeneration === null || !desktop?.selectHomeBranch || branchBusyRef.current || store.getState().attempt) return;
    const selectionId = localFolder.selectionId;
    branchBusyRef.current = true;
    setBranchBusy(true); setError(null);
    try {
      const folder = await desktop.selectHomeBranch({ selectionId, branch: name });
      const current = store.getState().local;
      const connection = getDesktopConnectionState();
      if (current?.selectionId !== selectionId || current?.generation !== localGeneration || connection?.kind !== 'local' || connection.generation !== localGeneration) return;
      store.setState({ local: { ...folder, generation: localGeneration } });
      setPick(null);
    } catch {
      setError('That branch could not be selected. Your draft is still here.');
    } finally { branchBusyRef.current = false; setBranchBusy(false); }
  };

  const chooseRemoteFolder = (workspace: RegisteredWorkspace) => {
    if (!binding || !remote?.isConnected || getWebApiOptional() !== remote || !sameBinding(binding, bindingOf(getDesktopConnectionState())) || store.getState().attempt) return;
    const network = useRuntimeStore.getState();
    if (!network.workspaces.some((row) => sameWorkspace(row, workspace))) return;
    store.setState({ remote: { ...binding, workspace } });
    setError(null);
    if (!sameWorkspace(network.selected, workspace) || network.phase === 'error') {
      if (sameWorkspace(network.selected, workspace)) void network.refresh(remote);
      else network.select(workspace);
    }
  };

  const activeDeviceId = localGeneration !== null ? 'local' : hostState?.profile?.id;
  const browsingActiveDevice = Boolean(picker?.deviceId && picker.deviceId === activeDeviceId && !host?.busy);
  const canBrowseLocal = browsingActiveDevice && localGeneration !== null && Boolean(desktop?.inspectHomeFolder);
  const devices: WorkInOption[] = host ? [
    { id: 'local', kind: 'local', label: 'This PC', selected: localGeneration !== null, onSelect: () => { if (localGeneration === null) host.select('local'); } },
    ...host.profiles.map((profile): WorkInOption => ({ id: profile.id, kind: 'device', label: profile.label,
      detail: profile.transport === 'https' ? 'Private HTTPS' : 'SSH',
      selected: hostState?.profile?.id === profile.id, onSelect: () => {
        if (binding?.profileId !== profile.id) host.select(profile.id, true);
      } })),
  ] : [];
  const folders: WorkInOption[] = canBrowseLocal ? knownFolders.map((folder) => ({
    id: `local:${folder.path}`, label: folder.name, detail: folder.path, kind: 'folder',
    selected: Boolean(localFolder && projectPathKey(localFolder.path) === projectPathKey(folder.path)), onSelect: () => void chooseLocalFolder(folder.path),
  })) : browsingActiveDevice && binding ? remoteFolders.map((folder) => ({
    id: `remote:${folder.workspaceId}:${folder.workspaceGeneration}`, label: folder.label,
    ...(remoteFolders.some((row) => row.workspaceId !== folder.workspaceId && row.label === folder.label) ? { detail: folder.workspaceId } : {}), kind: 'folder',
    selected: sameWorkspace(remoteFolder, folder), onSelect: () => chooseRemoteFolder(folder),
  })) : [];
  const offline = hostState?.kind === 'remote' && ['disconnected', 'error', 'incompatible'].includes(hostState.status);
  const remoteScope = remoteHeader ? currentNetworkScope() : null;
  const remoteControl = remoteScope && remote ? remote.control : null;
  const remoteReady = Boolean(remote && remoteScope && remoteGit && branch && permission !== 'read-only' && !networkBusy
    && canMutateNetwork(remote, 'session.select') && canMutateNetwork(remote, 'runtime.prompt'));
  const canStart = !choosing && !claiming && !host?.busy && Boolean(localFolder && localChoices && desktop?.startHomeChat || remoteReady);
  const claimControl = async () => {
    if (!remote || !remoteScope || !binding || remoteControl !== null || !sameBinding(binding, bindingOf(getDesktopConnectionState()))) return;
    setClaiming(true); setError(null);
    try { await remote.claimControl(remoteScope.scope); }
    catch { if (sameBinding(binding, bindingOf(getDesktopConnectionState()))) setError('Control could not be claimed. Your draft is still here.'); }
    finally { setClaiming(false); }
  };
  const startRemote = async (prompt: string, navigation: number) => {
    if (!binding || !remote || !remoteFolder || !remoteScope || remoteControl === null || !branch) return;
    const sameRoute = () => {
      const draft = store.getState();
      return sameBinding(binding, draft.remote) && sameWorkspace(draft.remote?.workspace, remoteFolder) && draft.navigation === navigation
        && sameBinding(binding, bindingOf(getDesktopConnectionState())) && getWebApiOptional() === remote && remote.isConnected;
    };
    if (!sameRoute() || remote.control !== remoteControl || currentNetworkScope()?.key !== remoteScope.key
      || !canMutateNetwork(remote, 'session.select') || !canMutateNetwork(remote, 'runtime.prompt')) return;
    const pending = { target: `${hostLabel} · ${remoteFolder.label}`, status: 'sending' as const };
    const notStarted = (message: string) => { store.setState({ attempt: null }); if (sameRoute()) setError(message); };
    store.setState({ attempt: pending }); setError(null);
    try {
      const created = await remote.createSession(remoteFolder, branch);
      if (!sameRoute() || !sameWorkspace(useRuntimeStore.getState().selected, remoteFolder)) {
        notStarted('The target changed before sending. Your draft is still here.');
        return;
      }
      await useRuntimeStore.getState().refresh(remote);
      const next = currentNetworkScope();
      if (!sameRoute() || !next || !sameWorkspace(next.scope, remoteFolder) || next.header.serverEpoch !== binding.serverEpoch
        || next.sessionId !== created.sessionId || next.sessionId === remoteScope.sessionId
        || next.header.selectionRevision! <= remoteScope.header.selectionRevision! || remote.control !== remoteControl
        || !canMutateNetwork(remote, 'runtime.prompt')) {
        notStarted('The new remote session or control could not be verified. Your message was not sent.');
        return;
      }
      const receipt = await remote.sendPrompt(remoteFolder, prompt, { expectedBranch: branch });
      if (receipt.sessionId !== created.sessionId) throw new UnconfirmedCommand(receipt.requestId);
      if (receipt.outcome !== 'accepted') { notStarted('The host did not accept the message. Your draft is still here.'); return; }
      store.setState({ attempt: null, text: '' });
      if (!sameRoute() || !sameWorkspace(useRuntimeStore.getState().selected, remoteFolder)) return;
      await useRuntimeStore.getState().refresh(remote).catch(() => undefined);
      const refreshed = currentNetworkScope();
      if (sameRoute() && sameWorkspace(refreshed?.scope, remoteFolder) && refreshed?.sessionId === created.sessionId
        && !store.getState().text) store.getState().openSession(navigation);
    } catch (failure) {
      if (failure instanceof Error && /^Command [^ ]+ was not started\. Keep your draft\.$/u.test(failure.message)) {
        notStarted('The host did not start the chat or accept the message. Reselect the folder and check your access.');
      } else {
        store.setState({ attempt: { ...pending, status: 'unconfirmed', ...(failure instanceof UnconfirmedCommand ? { requestId: failure.requestId } : {}) } });
      }
    }
  };
  const send = async () => {
    const draft = store.getState();
    const current = getDesktopConnectionState();
    if (!draft.text.trim() || draft.attempt || draft.view !== 'home' || !canStart
      || draft.reviews.some((review) => review.text.trim() === draft.text.trim())) return;
    if (remoteReady) return startRemote(draft.text.trim(), draft.navigation);
    if (!localFolder || !localChoices || draft.local !== localFolder || current?.kind !== 'local' || current.generation !== localFolder.generation || getDesktopApiOptional() !== desktop || !desktop?.startHomeChat) return;
    const pending = { target: localFolder.path, status: 'sending' as const };
    store.setState({ attempt: pending }); setError(null);
    try {
      const result = await desktop.startHomeChat({ generation: localFolder.generation, projectPath: localFolder.path,
        selectionId: localFolder.selectionId, branch: localFolder.branch, text: draft.text.trim(), choices: localChoices });
      if (result.status === 'accepted' && result.sessionId) {
        store.setState({ text: '', attempt: null, localChoices: null });
        const live = getDesktopConnectionState();
        if (live?.kind === 'local' && live.generation === localFolder.generation) {
          const runtime = await api!.getRuntimeState().catch(() => null);
          const latest = getDesktopConnectionState();
          if (runtime?.sessionId === result.sessionId && runtime.project?.trusted && projectPathKey(runtime.project.path) === projectPathKey(localFolder.path)
            && latest?.kind === 'local' && latest.generation === localFolder.generation && getDesktopApiOptional() === desktop
            && store.getState().navigation === draft.navigation) {
            useRuntimeStore.getState().setRuntime(runtime);
            store.getState().openSession(draft.navigation);
          }
        }
        return;
      }
      if (result.status === 'not-started') {
        store.setState({ attempt: null });
        setRetryOptions((value) => value + 1);
        setError(result.message || 'The chat was not started. Your draft is still here.');
      } else store.setState({ attempt: { ...pending, status: 'unconfirmed' } });
    } catch { store.setState({ attempt: { ...pending, status: 'unconfirmed' } }); }
  };

  const hint = !picker?.deviceId ? undefined
    : host?.busy ? 'Waiting for the device…'
      : !browsingActiveDevice ? host?.error ?? 'This device is unavailable'
        : hostState?.kind === 'remote' && !binding ? offline ? 'This device is offline' : 'Waiting for the device…'
          : binding && !folders.length ? networkError ? 'Folders could not be loaded' : phase === 'observing' ? 'No registered folders' : 'Loading folders…'
            : undefined;
  const status = attempt?.status === 'unconfirmed' ? `Couldn’t confirm the send to ${attempt.target}. Check the original session. This draft won’t be sent again.`
    : attempt ? 'Starting chat…' : archivedText ? 'This message matches an unconfirmed draft. It will not be sent again.'
      : error ?? host?.error ?? (choosing ? 'Checking folder…'
      : claiming ? 'Requesting control…'
      : offline ? 'Device is offline. Your draft is still here.'
        : text.trim() && localGeneration !== null && !desktop?.startHomeChat ? 'Starting a chat from home is unavailable in this build.'
          : text.trim() && !localFolder && !remoteFolder ? 'Choose a folder to send this draft.'
            : text.trim() && localFolder && !localChoices ? 'Choose an available model and access level before sending.'
            : text.trim() && remoteFolder && !remoteReady ? !remoteScope ? 'The folder is not confirmed yet.'
              : permission === 'read-only' ? 'Host access is read-only. No chat will be started.'
                : remoteControl === null ? 'Claim control before starting a chat.'
                  : !branch ? 'A named branch must be verified before sending.'
                    : 'This folder is not ready to start a chat. Check access and pending commands in the sidebar.' : null);

  return <main className="workspace execution-home" aria-labelledby="execution-home-title">
    <WorkspaceBackground />
    <div className="window-drag-region execution-home-drag" />
    <div className="execution-home-scroll"><div className="execution-home-content">
      <header className="execution-home-heading">
        <div className="execution-home-mark" aria-hidden="true">ƒ</div>
        <h1 id="execution-home-title">Start a new chat</h1>
      </header>
      <form className="execution-compose" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <textarea id="pi-composer" ref={editor} aria-label="Message to Pi" placeholder="What would you like to work on?" rows={3}
          value={text} readOnly={Boolean(attempt)} maxLength={200_000} spellCheck={false}
          onChange={(event) => { if (!store.getState().attempt) { store.setState({ text: event.target.value }); setError(null); } }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.shiftKey || event.altKey || Boolean(event.ctrlKey || event.metaKey) !== modifier) return;
            if (canStart && text.trim() && !attempt && !archivedText) { event.preventDefault(); void send(); }
          }} />
        <div className="execution-compose-tools">
          <button type="submit" className="execution-send send-button" aria-label="Send message" disabled={!canStart || !text.trim() || Boolean(attempt) || archivedText}
            title={modifier ? 'Send · Ctrl/⌘ Enter' : 'Send · Enter'}><ArrowUp size={19} aria-hidden="true" /></button>
        </div>
      </form>
      <div className="execution-rail-container"><div className="execution-rail" aria-label="Execution target">
        <WorkInPicker label={visibleTarget.hostLabel} folderLabel={visibleTarget.folderLabel} {...(visibleTarget.folderTitle ? { folderTitle: visibleTarget.folderTitle } : {})}
          disabled={!host || Boolean(choosing || attempt?.status === 'sending')} busy={Boolean(host?.busy)} devices={devices} projects={folders}
          step={picker} onStepChange={(next) => {
            if (!next) setPickerTarget(null);
            else if (!picker) setPickerTarget(executionTarget);
            store.setState({ picker: next });
          }}
          {...(hint ? { hint } : {})} {...(canBrowseLocal ? { browse: () => void chooseLocalFolder() } : {})}
          actions={browsingActiveDevice && offline ? <button type="button" className="work-in-inline" onClick={() => host?.connect()}>Connect device</button> : null} />
        <div className="execution-context">
          {localFolder && desktop?.selectHomeBranch && localFolder.branches.length > 0 ? <Popover.Root open={pick === 'branch' && !picker} onOpenChange={(open) => setPick(open ? 'branch' : null)}>
            <Popover.Trigger asChild><button type="button" className="execution-chip execution-setting" title={`Branch: ${branchLabel}. Select a branch`} aria-label={`Branch: ${branchLabel}`} disabled={branchBusy || choosing || Boolean(attempt)}>
              <GitBranch size={15} aria-hidden="true" /><MiddleEllipsis value={branchLabel} /><ChevronDown size={11} aria-hidden="true" />
            </button></Popover.Trigger>
            <Popover.Portal><Popover.Content className="context-picker execution-settings-picker" aria-label="Branch for the next chat" side="top" align="start" sideOffset={4} collisionPadding={12}>
              <p className="execution-settings-heading">Branch</p>
              <div className="work-in-list">{localFolder.branches.map((name) => {
                const chosen = name === localFolder.branch;
                return <button type="button" className="work-in-option" key={name} aria-pressed={chosen} disabled={branchBusy || chosen}
                  onClick={() => void chooseBranch(name)}>
                  <GitBranch size={13} aria-hidden="true" /><span className="work-in-option-copy"><strong><MiddleEllipsis value={name} /></strong></span>
                  {chosen && <Check size={13} className="work-in-checked" aria-hidden="true" />}
                </button>;
              })}</div>
            </Popover.Content></Popover.Portal>
          </Popover.Root> : <span className="execution-chip" title={`Branch: ${visibleTarget.branchLabel}`}><GitBranch size={15} aria-hidden="true" /><MiddleEllipsis value={visibleTarget.branchLabel} /></span>}
          {localGeneration !== null ? <Popover.Root open={pick === 'access' && !picker} onOpenChange={(open) => setPick(open ? 'access' : null)}>
            <Popover.Trigger asChild><button type="button" className="execution-chip execution-access execution-setting" data-level={permission}
              aria-label={`Access: ${executionTarget.accessLabel}`} title={executionTarget.accessTitle} disabled={!options || Boolean(attempt || host?.busy || picker)}>
              <Shield size={15} aria-hidden="true" /><span>{executionTarget.accessLabel}</span><ChevronDown size={11} aria-hidden="true" />
            </button></Popover.Trigger>
            <Popover.Portal><Popover.Content className="context-picker execution-settings-picker" aria-label="Access for the next chat" side="top" align="start" sideOffset={4} collisionPadding={12}>
              <p className="execution-settings-heading">Access for the next chat</p>
              <div className="permission-options">{availableLevels.map((level) => {
                const Icon = level === 'full-access' ? Zap : level === 'edit' ? ShieldCheck : Shield;
                return <button type="button" key={level} aria-pressed={permission === level} className={level === 'full-access' ? 'permission-option--danger' : undefined}
                  onClick={() => stageChoices({ level })}>
                  <Icon size={14} aria-hidden="true" /><strong>{permissionLabels[level]}</strong>
                  {permission === level && <Check size={13} className="context-picker-check" aria-hidden="true" />}
                </button>;
              })}</div>
            </Popover.Content></Popover.Portal>
          </Popover.Root> : <span className="execution-chip execution-access" data-level={visibleTarget.permission} title={visibleTarget.accessTitle}>
            <Shield size={15} aria-hidden="true" /><span>{visibleTarget.accessLabel}</span>
          </span>}
        </div>
        {localGeneration !== null ? <Popover.Root open={pick === 'model' && !picker} onOpenChange={(open) => { setPick(open ? 'model' : null); if (open) setModelQuery(''); }}>
          <Popover.Trigger asChild><button type="button" className="execution-model execution-setting" aria-label={`Model: ${modelLabel}`}
            title={`Model for the next chat: ${modelLabel}${effortLabel ? ` · ${effortLabel}` : ''}`} disabled={!desktop?.getHomeChatOptions || Boolean(attempt || host?.busy || picker)}>
            <MiddleEllipsis value={modelLabel} />{effortLabel && <span className="execution-effort">{effortLabel}</span>}<ChevronDown size={11} aria-hidden="true" />
          </button></Popover.Trigger>
          <Popover.Portal><Popover.Content className="context-picker execution-settings-picker execution-model-picker" aria-label="Model for the next chat" side="top" align="end" sideOffset={4} collisionPadding={12}>
            <p className="execution-settings-heading">Model for the next chat</p>
            {options && options.models.length > 0 ? <>
              <input className="execution-model-filter" aria-label="Filter models by name or provider" placeholder="Filter by name or provider" value={modelQuery}
                onChange={(event) => setModelQuery(event.target.value)} />
              <div className="work-in-list">{visibleModels.length ? visibleModels.map((model) => {
                const chosen = model.provider === selectedModel?.provider && model.id === selectedModel.id;
                return <button type="button" className="work-in-option" key={modelIdentity(model.provider, model.id)} aria-pressed={chosen}
                  onClick={() => stageChoices({ model: { provider: model.provider, id: model.id }, thinkingLevel: model.reasoning ? draftChoices?.thinkingLevel ?? model.thinkingLevel : 'off' })}>
                  <span className="work-in-option-copy"><strong><MiddleEllipsis value={model.name} /></strong><small><MiddleEllipsis value={model.provider} /></small></span>
                  {chosen && <Check size={13} className="work-in-checked" aria-hidden="true" />}
                </button>;
              }) : <p className="work-in-empty">No matching models</p>}</div>
            </> : <p className="work-in-empty" role="status">{optionsResult ? 'No models available. Check your providers in Settings.' : 'Checking available models…'}</p>}
            {selectedModel?.reasoning && <div className="execution-effort-row">
              <span className="execution-effort-label">Reasoning level</span>
              <EffortSlider levels={homeThinkingLevels} value={stagedThinking ?? selectedModel.thinkingLevel} label="Reasoning level" disabled={false} format={(level) => thinkingLabel(level)} onChange={(level) => stageChoices({ thinkingLevel: level })} />
            </div>}
            {optionsResult && !options?.models.length && <button type="button" className="work-in-inline" onClick={() => setRetryOptions((value) => value + 1)}>Refresh models</button>}
          </Popover.Content></Popover.Portal>
        </Popover.Root> : <span className="execution-model" title="The remote host chooses the model for new chats">{visibleTarget.modelLabel}</span>}
      </div></div>
      <div className="execution-notice" role={error || attempt?.status === 'unconfirmed' ? 'alert' : 'status'}>{status}
        {attempt?.requestId && <span className="execution-request-id" title={attempt.requestId}>Request {attempt.requestId}</span>}
        {attempt?.status === 'unconfirmed' && (reviews.length < MAX_HOME_REVIEWS
          ? <button type="button" className="execution-separate" onClick={() => { store.getState().startSeparateDraft(); editor.current?.focus(); }}>Start a separate draft</button>
          : <p>The review list is full. Check the original session before starting more work.</p>)}
        {text.trim() && !attempt && offline && <button type="button" disabled={host?.busy} onClick={() => host?.connect()}>Connect device</button>}
        {text.trim() && !attempt && !claiming && remoteScope && remoteControl === null && permission !== 'read-only' && remote?.supports('workspace.control')
          && <button type="button" onClick={() => void claimControl()}>Claim control</button>}
      </div>
      {reviews.length > 0 && <details className="execution-reviews">
        <summary>Unconfirmed drafts ({reviews.length})</summary>
        <ul>{reviews.map((review, index) => <li key={`${review.requestId ?? review.target}:${reviews.length - index}`}>
          <details><summary>{review.target}</summary>
            {review.requestId && <span className="execution-request-id">Request {review.requestId}</span>}
            <pre tabIndex={0} aria-label="Original draft">{review.text}</pre>
          </details>
        </li>)}</ul>
      </details>}
    </div></div>
  </main>;
}
