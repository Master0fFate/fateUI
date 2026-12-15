import { SkinGlyph } from '../../skins/SkinProvider';
import * as Popover from '@radix-ui/react-popover';
import { ArrowRightLeft, ArrowUp, Check, ChevronDown, CircleDollarSign, FolderOpen, GitBranch, KeyRound, RefreshCw, Shield, ShieldCheck, SlidersHorizontal, Zap } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useStore } from 'zustand';
import type { DesktopConnectionState } from '../../../shared/contracts/connections';
import { UnconfirmedCommand } from '../../../client/HttpCommandTransport';
import type { HomeChatChoices, HomeChatOptions } from '../../../shared/contracts/executionHome';
import { permissionLevelSchema, thinkingLevelSchema } from '../../../shared/contracts/ipc';
import { availableEfforts, providerEffort } from '../../../shared/effort';
import { modelIdentity } from '../../../shared/modelVisibility';
import { WorkspaceBackground } from '../../background/BackgroundProvider';
import { MiddleEllipsis } from '../../components/MiddleEllipsis';
import { ProviderConnectDialog } from '../../components/ProviderConnectDialog';
import { AppTooltip } from '../../components/AppTooltip';
import { panelDismissal } from '../../components/panelDismissal';
import { permissionLabels } from '../../lib/permissionLabels';
import { thinkingLabel } from '../../lib/thinkingLabel';
import { getDesktopApiOptional, getDesktopConnectionState, getFateApiOptional, getWebApiOptional } from '../../platform/api';
import { MAX_HOME_REVIEWS, useDesktopHomeStore, type HomeRemoteBinding } from '../../platform/desktopHome';
import { profileName, useExecutionHost } from '../../platform/executionHost';
import { projectPathKey, useProjectStore } from '../../stores/projectStore';
import { canMutateNetwork, currentNetworkScope, useRuntimeStore, type RegisteredWorkspace } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';
import { selectGitStatusView, useWorkspaceStore } from '../../stores/workspaceStore';
import { WorkInPicker, type WorkInOption } from './WorkInPicker';
import { EffortSlider } from '../chat/EffortSlider';
import './execution-home.css';


function modelDetails(model: HomeChatOptions['models'][number]) {
  const rates = model.pricing;
  return [
    modelIdentity(model.provider, model.id),
    model.contextWindow ? `${model.contextWindow.toLocaleString()} tokens` : null,
    rates ? `List price per 1M tokens · $${rates.input} input · $${rates.output} output` : 'Pricing depends on your provider plan',
  ].filter(Boolean).join('\n');
}

function navigateOptions(event: KeyboardEvent<HTMLDivElement>) {
  if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const search = event.currentTarget.querySelector('input[type="search"]');
  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.work-in-option:enabled')];
  const index = items.findIndex((item) => item === event.target);
  if (event.target !== search && index === -1) return;
  if (event.key === 'Enter' && event.target === search) {
    event.preventDefault();
    items[0]?.click();
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    event.preventDefault();
    if (event.key === 'ArrowUp' && index === 0 && search instanceof HTMLInputElement) search.focus();
    else items[event.key === 'ArrowDown' ? Math.min(items.length - 1, index + 1) : index < 0 ? items.length - 1 : Math.max(0, index - 1)]?.focus();
  }
}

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
  const homeNavigation = useStore(store, (draft) => draft.navigation);
  const providerGeneration = useStore(store, (draft) => draft.providerGeneration);
  const canConnect = localGeneration !== null && !getWebApiOptional() && Boolean(desktop?.initializeProviderLogin);
  const providerOpen = canConnect && providerGeneration === localGeneration;
  const localDraft = useStore(store, (draft) => draft.local);
  const storedChoices = useStore(store, (draft) => draft.localChoices);
  const remoteDraft = useStore(store, (draft) => draft.remote);
  const attempt = useStore(store, (draft) => draft.attempt);
  const reviews = useStore(store, (draft) => draft.reviews);
  const archivedText = Boolean(text.trim() && reviews.some((review) => review.text.trim() === text.trim()));
  const knownFolders = useProjectStore((state) => state.projects);
  const projectPath = useRuntimeStore((state) => state.runtime.project?.path);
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
  const [optionsPending, setOptionsPending] = useState(false);
  const catalogRevision = useRuntimeStore((state) => state.runtime.modelCatalogRevision ?? 0);
  const priorRevision = useRef(catalogRevision);
  const [retryOptions, setRetryOptions] = useState(0);
  const [pick, setPick] = useState<'access' | 'model' | 'branch' | 'pricing' | null>(null);
  // The external store can publish a new folder before React commits the
  // pending-state reset. Enable its next action on the same render.
  const [pendingLocation, setPendingLocation] = useState<{ kind: 'folder' | 'branch'; from: typeof localDraft } | null>(null);
  const locationBusyRef = useRef(false);
  const choosing = pendingLocation?.kind === 'folder' && pendingLocation.from === localDraft;
  const branchBusy = pendingLocation?.kind === 'branch' && pendingLocation.from === localDraft;
  const newChatSeed = useStore(store, (draft) => draft.newChatSeed);
  const [modelQuery, setModelQuery] = useState('');
  const [branchQuery, setBranchQuery] = useState('');
  const [claiming, setClaiming] = useState(false);
  const [error, setError] = useState<string | { message: string; conflictId: string } | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const modelTrigger = useRef<HTMLButtonElement>(null);
  const localFolder = localDraft && localDraft.generation === localGeneration ? localDraft : null;
  const currentProject = Boolean(localFolder && projectPath && projectPathKey(localFolder.path) === projectPathKey(projectPath));
  const canReview = currentProject && error && typeof error === 'object' && error.conflictId === localFolder?.selectionId;
  const remoteFolder = remoteDraft && sameBinding(binding, remoteDraft) ? remoteDraft.workspace : null;
  const remoteHeader = remoteFolder && phase === 'observing' && sameWorkspace(selected, remoteFolder) && snapshot && snapshot.header.serverEpoch === binding?.serverEpoch
    ? snapshot.header : null;

  // The Home editor unmounts while a project is open. Keep the selection with
  // its unsent draft so a returning typist continues at the same character.
  useLayoutEffect(() => {
    const node = editor.current;
    if (!node) return;
    const { selection } = store.getState();
    if (selection && node.value) node.setSelectionRange(selection.start, selection.end, selection.direction);
    return () => {
      store.setState({ selection: node.value && node.value === store.getState().text
        ? { start: node.selectionStart, end: node.selectionEnd, direction: node.selectionDirection } : null });
    };
  }, [store]);
  const lastNavigation = useRef<number | null>(null);
  useEffect(() => {
    if (settingsOpen || providerOpen || choosing || picker || useUiStore.getState().paletteOpen) return;
    if (homeNavigation !== lastNavigation.current || document.activeElement === document.body) {
      editor.current?.focus({ preventScroll: true });
    }
    lastNavigation.current = homeNavigation;
  }, [settingsOpen, providerOpen, choosing, picker, homeNavigation]);
  // Keep the previous label stable, but never submit the old defaults while the
  // refreshed catalog (including the access level) is still in flight.
  useLayoutEffect(() => {
    if (localGeneration === null || !desktop?.getHomeChatOptions) {
      setOptionsPending(false);
      return;
    }
    // A background ID/price update must not disable Send, close an open
    // picker, or clear a valid choice. Session admission rechecks visibility.
    const background = catalogRevision !== priorRevision.current && !optionsPending
      && optionsResult?.generation === localGeneration && Boolean(optionsResult.options);
    priorRevision.current = catalogRevision;
    if (!background || settingsOpen || providerOpen) setOptionsPending(true);
    if (settingsOpen || providerOpen) return;
    setOptions((result) => result?.generation === localGeneration && result.options ? result : null);
    let active = true;
    void desktop.getHomeChatOptions({ generation: localGeneration }).then((options) => {
      if (active) setOptions({ generation: localGeneration, options });
    }).catch(() => { if (active && !background) setOptions({ generation: localGeneration, options: null }); })
      .finally(() => { if (active) setOptionsPending(false); });
    return () => { active = false; };
  }, [desktop, localGeneration, settingsOpen, providerOpen, retryOptions, catalogRevision]);
  useEffect(() => { setPick(null); }, [localGeneration, settingsOpen, providerOpen]);
  useEffect(() => {
    if (providerGeneration !== null && !providerOpen) store.setState({ providerGeneration: null });
  }, [providerGeneration, providerOpen, store]);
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
  const optionsError = !optionsPending && optionsResult?.generation === localGeneration && !options;
  const noModels = options?.models.length === 0;
  const connect = () => {
    if (canConnect && !store.getState().attempt) {
      setError(null);
      setPick(null);
      store.setState({ providerGeneration: localGeneration, picker: null });
    }
  };
  const manageModels = () => {
    setPick(null);
    useUiStore.getState().openSettingsSection('ai');
  };
  // Keep the user's choice while browsing a non-reasoning model. Only offer and
  // send levels the selected model supports. The default comes clamped from Pi.
  const thinkingLevels = selectedModel?.reasoning ? selectedModel.thinkingLevels ?? thinkingLevelSchema.options : ['off'] as const;
  const efforts = availableEfforts(Boolean(selectedModel?.reasoning), thinkingLevels);
  const persistent = draftChoices?.persistence === true;
  const thinkingLevel = providerEffort(persistent ? 'persistence' : draftChoices?.thinkingLevel ?? selectedModel?.thinkingLevel ?? 'off', thinkingLevels);
  const effort = persistent ? 'persistence' : thinkingLevel;
  const effortLabel = selectedModel?.reasoning || persistent ? thinkingLabel(effort) : null;
  const permission = localGeneration !== null ? draftChoices?.level ?? options?.defaultPermission : remoteHeader?.controls.permissionLevel;
  const availableLevels = options ? permissionLevelSchema.options.slice(0, permissionLevelSchema.options.indexOf(options.maximumPermission) + 1) : [];
  const localChoices: HomeChatChoices | null = selectedModel && permission && availableLevels.includes(permission)
    ? { model: { provider: selectedModel.provider, id: selectedModel.id }, thinkingLevel, level: permission, ...(persistent ? { persistence: true } : {}) } : null;
  const stageChoices = (changes: Partial<HomeChatChoices>) => {
    const live = getDesktopConnectionState();
    if (optionsPending || live?.kind !== 'local' || live.generation !== localGeneration || getDesktopApiOptional() !== desktop || store.getState().attempt) return;
    store.setState({ localChoices: { ...draftChoices, ...changes, generation: live.generation } });
    setError(null);
    if (!changes.thinkingLevel && !changes.persistence) setPick(null);
  };
  const modelFilter = modelQuery.trim().toLocaleLowerCase();
  const visibleModels = options?.models.filter((model) => `${model.name} ${model.provider} ${model.id}`.toLocaleLowerCase().includes(modelFilter)) ?? [];
  const branch = localFolder ? localFolder.branch : remoteHeader && remoteGit ? remoteGit.branch || null : null;
  const branchLabel = branch ?? (localFolder?.branches.length ? 'Detached HEAD' : 'No branch');
  const branchFilter = branchQuery.trim().toLocaleLowerCase();
  const visibleBranches = localFolder?.branches.filter((name) => name.toLocaleLowerCase().includes(branchFilter)) ?? [];
  const hostLabel = localGeneration !== null ? 'This PC' : host?.state?.profile ? profileName(host.state.profile, host.profiles) : 'Choose device';
  const folderLabel = localFolder?.name ?? remoteFolder?.label ?? 'Choose folder';
  const executionTarget = {
    hostLabel, folderLabel, folderTitle: localFolder?.path, branchLabel, modelLabel, effortLabel,
    accessLabel: permission ? permissionLabels[permission] : 'Access',
    permission,
    accessTitle: localGeneration !== null ? 'Agent access for the next chat' : 'Access set by the host',
  };
  const [pickerTarget, setPickerTarget] = useState<typeof executionTarget | null>(null);
  const visibleTarget = picker && pickerTarget ? pickerTarget : executionTarget;

  const chooseLocalFolder = async (path?: string) => {
    if (localGeneration === null || !desktop?.inspectHomeFolder || locationBusyRef.current || store.getState().attempt?.status === 'sending') return;
    const generation = localGeneration;
    const navigation = store.getState().navigation;
    const current = () => {
      const state = getDesktopConnectionState();
      return state?.kind === 'local' && state.generation === generation && getDesktopApiOptional() === desktop
        && store.getState().navigation === navigation && store.getState().view === 'home';
    };
    if (!current()) return;
    locationBusyRef.current = true;
    setPendingLocation({ kind: 'folder', from: localDraft });
    setError(null);
    try {
      const folder = await desktop.inspectHomeFolder(path ? { path } : {});
      if (!current() || !folder) return;
      if (path && projectPathKey(path) !== projectPathKey(folder.path)) {
        setError('That folder now resolves to a different location. Choose it again using the folder picker.');
        return;
      }
      store.setState({ local: { ...folder, generation } });
    } catch { if (current()) setError('The folder could not be verified. No session was started.'); }
    finally { locationBusyRef.current = false; setPendingLocation(null); }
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
    if (!localFolder || localGeneration === null || !desktop?.selectHomeBranch || locationBusyRef.current || store.getState().attempt) return;
    const selectionId = localFolder.selectionId;
    const isCurrent = () => {
      const current = store.getState().local;
      const connection = getDesktopConnectionState();
      return current?.selectionId === selectionId && current.generation === localGeneration
        && connection?.kind === 'local' && connection.generation === localGeneration && getDesktopApiOptional() === desktop;
    };
    if (!isCurrent()) return;
    const invalidate = (message: string) => {
      store.setState({ local: null });
      setError(message);
    };
    locationBusyRef.current = true;
    setPendingLocation({ kind: 'branch', from: localDraft });
    setError(null); setPick(null);
    try {
      const folder = await desktop.selectHomeBranch({ selectionId, branch: name });
      if (!isCurrent()) return;
      if ('status' in folder) {
        if (folder.status === 'conflict') setError({
          message: `Local changes${folder.file ? ` in “${folder.file}”` : ''} block this switch. Commit, stash or move them first.`,
          conflictId: selectionId,
        });
        else invalidate(folder.status === 'stale' ? 'The checkout changed. Choose the folder again.' : 'Couldn’t verify the switch. Choose the folder again.');
        return;
      }
      store.setState({ local: { ...folder, generation: localGeneration } });
      if (currentProject && useWorkspaceStore.getState().projectPath === projectPath) void useWorkspaceStore.getState().refreshGit();
    } catch {
      if (isCurrent()) invalidate('Couldn’t verify the switch. Choose the folder again.');
    } finally { locationBusyRef.current = false; setPendingLocation(null); }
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
  const canBrowseLocal = localGeneration !== null && Boolean(desktop?.inspectHomeFolder) && !host?.busy;
  const devices: WorkInOption[] = host ? [
    { id: 'local', kind: 'local', label: 'This PC', selected: localGeneration !== null, onSelect: () => { if (localGeneration === null) host.select('local'); } },
    ...host.profiles.map((profile): WorkInOption => ({ id: profile.id, kind: 'device', label: profileName(profile, host.profiles),
      detail: profile.transport === 'https' ? 'Private HTTPS' : 'SSH',
      selected: hostState?.profile?.id === profile.id, onSelect: () => {
        if (binding?.profileId !== profile.id) host.select(profile.id, true);
      } })),
  ] : [];
  const folders: WorkInOption[] = browsingActiveDevice && canBrowseLocal ? knownFolders.map((folder) => ({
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
  const canStart = !branchBusy && !choosing && !claiming && !host?.busy && Boolean(!optionsPending && localFolder && localChoices && desktop?.startHomeChat || remoteReady);
  const loginCommand = canConnect && /^\/login$/iu.test(text.trim());
  const setupStep = !text.trim() || localGeneration === null || host?.busy || branchBusy || choosing || attempt || picker || canStart ? null
    : !localFolder && canBrowseLocal ? 'Choose folder'
      : optionsPending ? null
      : optionsError ? 'Retry models'
        : noModels && options.hasHiddenModels ? 'Enable models'
          : noModels && canConnect ? 'Connect provider'
            : options && !selectedModel ? 'Choose model'
              : options && !localChoices ? 'Choose access' : null;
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
    if (!draft.text.trim() || draft.attempt || draft.view !== 'home' || locationBusyRef.current
      || draft.reviews.some((review) => review.text.trim() === draft.text.trim())) return;
    if (current?.kind === 'local') {
      if (current.generation !== localGeneration || getDesktopApiOptional() !== desktop || host?.busy || providerOpen || settingsOpen) return;
      if (canConnect && /^\/login$/iu.test(draft.text.trim())) {
        store.setState({ text: '' });
        connect();
        return;
      }
      if (/^(?:\/|(?:hyp3rc0d3|hypercode):)/iu.test(draft.text.trim())) {
        setError('Open a chat to run this command.');
        return;
      }
      if (!canStart) {
        // A setup action is one step only. Never send automatically on return.
        if (setupStep === 'Choose folder') await chooseLocalFolder();
        else if (setupStep === 'Connect provider') connect();
        else if (setupStep === 'Enable models') manageModels();
        else if (setupStep === 'Retry models') setRetryOptions((value) => value + 1);
        else if (setupStep === 'Choose model') { setModelQuery(''); setPick('model'); }
        else if (setupStep === 'Choose access') setPick('access');
        return;
      }
    }
    if (!canStart) return;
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
        store.setState((current) => ({ attempt: null,
          ...(result.reselectFolder && current.local?.selectionId === localFolder.selectionId ? { local: null } : {}) }));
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
      : (typeof error === 'string' ? error : error?.message) ?? host?.error ?? (choosing ? 'Checking folder…'
      : branchBusy ? 'Switching branch…'
      : claiming ? 'Requesting control…'
      : offline ? 'Device is offline. Your draft is still here.'
        : text.trim() && localGeneration !== null && !desktop?.startHomeChat ? 'Starting a chat from home is unavailable in this build.'
          : optionsError ? 'Couldn’t load models.'
            : text.trim() && remoteFolder && !remoteReady ? !remoteScope ? 'The folder is not confirmed yet.'
              : permission === 'read-only' ? 'Host access is read-only. No chat will be started.'
                : remoteControl === null ? 'Claim control before starting a chat.'
                  : !branch ? 'A named branch must be verified before sending.'
                    : 'This folder is not ready to start a chat. Check access and pending commands in the sidebar.' : null);

  const PermissionIcon = permission === 'full-access' ? Zap : permission === 'edit' ? ShieldCheck : Shield;
  const modelBusy = Boolean(optionsPending || attempt || host?.busy || picker || branchBusy);
  const nextAction = loginCommand ? 'Open provider sign-in' : setupStep ? `${setupStep} to continue` : null;
  const sendHint = nextAction ?? (modifier ? 'Send · Ctrl/⌘ Enter' : 'Send · Enter');
  const ActionIcon = loginCommand || setupStep === 'Connect provider' ? KeyRound
    : setupStep === 'Choose folder' ? FolderOpen
      : setupStep === 'Retry models' ? RefreshCw
        : setupStep === 'Choose access' ? Shield : setupStep ? SlidersHorizontal : ArrowUp;
  return <main className="workspace execution-home" aria-labelledby="execution-home-title">
    <WorkspaceBackground />
    <div className="window-drag-region execution-home-drag" />
    <div className="execution-home-scroll"><div className="execution-home-content">
      <header className="execution-home-heading">
        <h1 id="execution-home-title"><label htmlFor="pi-composer">Start a new chat</label></h1>
      </header>
      <form className="execution-compose" aria-busy={optionsPending || undefined} onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <textarea id="pi-composer" ref={editor} aria-label="Message to Pi" placeholder="What would you like to work on?" rows={3}
          value={text} readOnly={Boolean(attempt)} maxLength={200_000} spellCheck={false}
          onChange={(event) => { if (!store.getState().attempt) { store.setState({ text: event.target.value }); setError(null); } }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.shiftKey || event.altKey || Boolean(event.ctrlKey || event.metaKey) !== modifier) return;
            if (text.trim() && !attempt && !archivedText && (canStart || localGeneration !== null)) { event.preventDefault(); void send(); }
          }} />
        <div className="execution-compose-tools">
          <AppTooltip content={sendHint}>
            <button type="submit" className="execution-send send-button" aria-label={nextAction ?? 'Send message'}
              disabled={(!canStart && !nextAction) || !text.trim() || Boolean(attempt || branchBusy || choosing || host?.busy) || archivedText}>
              <SkinGlyph text={nextAction ? 'go' : '[>]'}><ActionIcon size={19} aria-hidden="true" /></SkinGlyph>
            </button>
          </AppTooltip>
        </div>
      </form>
      <div className="execution-rail-container" data-choose-folder={!loginCommand && setupStep === 'Choose folder' || undefined}>
        <div className="execution-rail" role="group" aria-label="Execution target">
        <WorkInPicker label={visibleTarget.hostLabel} activeDeviceId={activeDeviceId} hasRecentFolders={knownFolders.length > 0}
          folderLabel={visibleTarget.folderLabel} {...(visibleTarget.folderTitle ? { folderTitle: visibleTarget.folderTitle } : {})}
          disabled={!host || Boolean(choosing || branchBusy || attempt?.status === 'sending')} busy={Boolean(host?.busy)} devices={devices} projects={folders}
          step={picker} onStepChange={(next) => {
            if (!next) setPickerTarget(null);
            else if (!picker) setPickerTarget(executionTarget);
            store.setState({ picker: next });
          }}
          {...(hint ? { hint } : {})} {...(canBrowseLocal ? { browse: () => void chooseLocalFolder() } : {})}
          actions={browsingActiveDevice && offline ? <button type="button" className="work-in-inline" onClick={() => host?.connect()}>Connect device</button> : null} />
          {localFolder && desktop?.selectHomeBranch && localFolder.branches.length > 0 ? <Popover.Root open={pick === 'branch' && !picker} onOpenChange={(open) => { setPick(open ? 'branch' : null); if (open) setBranchQuery(''); }}>
            <Popover.Trigger asChild><button type="button" className="execution-chip execution-setting execution-branch" title={`Switch branch · ${branchLabel}`} aria-label={`Branch: ${branchLabel}`} disabled={branchBusy || choosing || Boolean(attempt)}>
              <GitBranch size={15} aria-hidden="true" /><MiddleEllipsis value={branchLabel} /><ChevronDown size={11} aria-hidden="true" />
            </button></Popover.Trigger>
            <Popover.Portal><Popover.Content className="context-picker execution-settings-picker" aria-label="Switch branch now" side="top" align="start" sideOffset={4} collisionPadding={12} onKeyDown={navigateOptions}>
              <p className="execution-settings-heading">Switch branch now</p>
              {localFolder.branches.length > 6 && <input type="search" className="execution-model-filter" aria-label="Filter branches" placeholder="Filter branches" value={branchQuery}
                onChange={(event) => setBranchQuery(event.target.value)} />}
              <div className="work-in-list">{visibleBranches.length ? visibleBranches.map((name) => {
                const chosen = name === localFolder.branch;
                return <button type="button" className="work-in-option" key={name} aria-pressed={chosen} disabled={branchBusy || chosen}
                  onClick={() => void chooseBranch(name)}>
                  <GitBranch size={13} aria-hidden="true" /><span className="work-in-option-copy"><strong><MiddleEllipsis value={name} /></strong></span>
                  {chosen ? <SkinGlyph text="ok"><Check size={13} className="work-in-checked" aria-hidden="true" /></SkinGlyph> : <ArrowRightLeft size={13} aria-hidden="true" />}
                </button>;
              }) : <p className="work-in-empty">No matching branches</p>}</div>
            </Popover.Content></Popover.Portal>
          </Popover.Root> : branch && <span className="execution-chip execution-branch" title={`Branch: ${visibleTarget.branchLabel}`}><GitBranch size={15} aria-hidden="true" /><MiddleEllipsis value={visibleTarget.branchLabel} /></span>}
        <div className="execution-context">
          {localGeneration !== null ? <Popover.Root open={pick === 'access' && !picker} onOpenChange={(open) => setPick(open ? 'access' : null)}>
            <Popover.Trigger asChild><button type="button" className="execution-chip execution-access execution-setting" data-level={permission}
              aria-label={`Access: ${executionTarget.accessLabel}`} title={executionTarget.accessTitle} disabled={!options || modelBusy}>
              <PermissionIcon size={15} aria-hidden="true" /><span>{executionTarget.accessLabel}</span><ChevronDown size={11} aria-hidden="true" />
            </button></Popover.Trigger>
            <Popover.Portal><Popover.Content className="context-picker execution-settings-picker" aria-label="Access for the next chat" side="top" align="start" sideOffset={4} collisionPadding={12}>
              <p className="execution-settings-heading">Agent access</p>
              <div className="permission-options">{availableLevels.map((level) => {
                const Icon = level === 'full-access' ? Zap : level === 'edit' ? ShieldCheck : Shield;
                return <button type="button" key={level} aria-pressed={permission === level} className={level === 'full-access' ? 'permission-option--danger' : undefined}
                  onClick={() => stageChoices({ level })}>
                  <Icon size={14} aria-hidden="true" /><strong>{permissionLabels[level]}</strong>
                  {level === 'full-access' && <small>Shell · files outside the project</small>}
                  {permission === level && <SkinGlyph text="ok"><Check size={13} className="context-picker-check" aria-hidden="true" /></SkinGlyph>}
                </button>;
              })}</div>
            </Popover.Content></Popover.Portal>
          </Popover.Root> : <span className="execution-chip execution-access" data-level={visibleTarget.permission} title={visibleTarget.accessTitle}>
            <PermissionIcon size={15} aria-hidden="true" /><span>{visibleTarget.accessLabel}</span>
          </span>}
        {localGeneration !== null ? optionsError ? (
          <button type="button" className="execution-model execution-setting execution-action" disabled={modelBusy} onClick={() => setRetryOptions((value) => value + 1)}>
            <RefreshCw size={15} aria-hidden="true" />Retry models
          </button>
        ) : noModels && options.hasHiddenModels ? (
          <button type="button" className="execution-model execution-setting execution-action" disabled={modelBusy} onClick={manageModels}>
            <SlidersHorizontal size={15} aria-hidden="true" />Enable models
          </button>
        ) : noModels && canConnect ? (
          <button type="button" className="execution-model execution-setting execution-action" disabled={modelBusy} onClick={connect}>
            <KeyRound size={15} aria-hidden="true" />Connect provider
          </button>
        ) : <Popover.Root open={pick === 'model' && !picker} onOpenChange={(open) => { setPick(open ? 'model' : null); if (open) setModelQuery(''); }}>
          <AppTooltip side="bottom" align="end" content={selectedModel ? modelDetails(selectedModel) : modelLabel}>
          <Popover.Trigger asChild><button ref={modelTrigger} type="button" className="execution-model execution-setting" aria-label={`Model: ${modelLabel}`}
            aria-description={selectedModel ? modelDetails(selectedModel) : undefined} disabled={!desktop?.getHomeChatOptions || modelBusy}>
            <MiddleEllipsis value={modelLabel} />{effortLabel && <span className="execution-effort">{effortLabel}</span>}<ChevronDown size={11} aria-hidden="true" />
          </button></Popover.Trigger>
          </AppTooltip>
          <Popover.Portal><Popover.Content className="context-picker execution-settings-picker execution-model-picker" aria-label="Model for the next chat" side="top" align="end" sideOffset={4} collisionPadding={12} onKeyDown={navigateOptions}
            {...panelDismissal(modelTrigger, () => setPick(null))}>
            {options && options.models.length > 0 ? <>
              <input type="search" className="execution-model-filter" aria-label="Filter models by name or provider" placeholder="Filter by name or provider" value={modelQuery}
                onChange={(event) => setModelQuery(event.target.value)} />
              <div className="work-in-list">{visibleModels.length ? visibleModels.map((model) => {
                const chosen = model.provider === selectedModel?.provider && model.id === selectedModel.id;
                return <button type="button" className="work-in-option" key={modelIdentity(model.provider, model.id)} aria-pressed={chosen}
                  title={modelDetails(model)} aria-description={modelDetails(model)}
                  onClick={() => stageChoices({ model: { provider: model.provider, id: model.id } })}>
                  <span className="work-in-option-copy"><strong><MiddleEllipsis value={model.name} /></strong><small><MiddleEllipsis value={model.provider} /></small></span>
                  {chosen && <SkinGlyph text="ok"><Check size={13} className="work-in-checked" aria-hidden="true" /></SkinGlyph>}
                </button>;
              }) : <p className="work-in-empty">No matching models</p>}</div>
            </> : <p className="work-in-empty" role="status">{optionsResult ? 'No models available' : 'Loading models…'}</p>}
            {selectedModel && <div className="execution-effort-row">
              <span className="execution-effort-label">Reasoning level</span>
              <EffortSlider key={modelIdentity(selectedModel.provider, selectedModel.id)} levels={efforts} value={effort} label="Reasoning level"
                disabled={modelBusy} format={thinkingLabel} onChange={(level) => stageChoices(level === 'persistence'
                  ? { persistence: true } : { thinkingLevel: level, persistence: undefined })} />
            </div>}
            <div className="execution-model-actions">
              {canConnect && <button type="button" className="execution-chip execution-setting" onClick={connect}><KeyRound size={14} aria-hidden="true" />Connect provider</button>}
              <AppTooltip content="Manage models"><button type="button" aria-label="Manage models" className="execution-chip execution-setting" onClick={manageModels}><SkinGlyph text="set"><SlidersHorizontal size={14} /></SkinGlyph></button></AppTooltip>
              <AppTooltip content="Refresh models"><button type="button" aria-label="Refresh models" className="execution-chip execution-setting" onClick={() => setRetryOptions((value) => value + 1)}><SkinGlyph text="ref"><RefreshCw size={14} /></SkinGlyph></button></AppTooltip>
            </div>
          </Popover.Content></Popover.Portal>
        </Popover.Root> : <span className="execution-model" title="The remote host chooses the model for new chats">{visibleTarget.modelLabel}</span>}
        {selectedModel && <Popover.Root open={pick === 'pricing' && !picker} onOpenChange={(open) => setPick(open ? 'pricing' : null)}>
          <Popover.Trigger asChild><button type="button" className="execution-chip execution-setting execution-pricing"
            aria-label="Model pricing" title="Model pricing" disabled={modelBusy}>
            <SkinGlyph text="$"><CircleDollarSign size={15} aria-hidden="true" /></SkinGlyph>
          </button></Popover.Trigger>
          <Popover.Portal><Popover.Content className="context-picker execution-settings-picker execution-price-details"
            aria-label="Model pricing" side="bottom" align="end" sideOffset={4} collisionPadding={12}>
            <strong>{selectedModel.name}</strong>
            <span>{modelIdentity(selectedModel.provider, selectedModel.id)}</span>
            {selectedModel.pricing && <>
              <span>List price per million tokens</span>
              <dl><dt>Input</dt><dd>${selectedModel.pricing.input}</dd><dt>Output</dt><dd>${selectedModel.pricing.output}</dd></dl>
            </>}
            <span>Charges depend on your provider plan.</span>
          </Popover.Content></Popover.Portal>
        </Popover.Root>}
        </div>
      </div></div>
      <div className="execution-notice" role={error || optionsError || attempt?.status === 'unconfirmed' ? 'alert' : 'status'}>{status}
        {canReview && <button type="button" onClick={() => {
          if (useRuntimeStore.getState().runtime.project?.path !== projectPath || getDesktopApiOptional() !== desktop) return;
          useUiStore.getState().openInspectorTab('changes');
          store.getState().openSession();
          if (useWorkspaceStore.getState().projectPath === projectPath) void useWorkspaceStore.getState().refreshGit();
        }}>Review changes</button>}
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
    <ProviderConnectDialog open={providerOpen} onOpenChange={(open) => {
      if (!open) store.setState({ providerGeneration: null });
    }} onNotice={(kind, title, message) => useUiStore.getState().showToast({ kind, title, message })} />
  </main>;
}
