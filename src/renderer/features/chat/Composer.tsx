import { getFateApi, getFateApiOptional, getDesktopApi, getDesktopApiOptional, getDesktopConnectionState, getWebApiOptional, hasCapability } from '../../platform/api';
import { UnconfirmedCommand } from '../../../client/HttpCommandTransport';
import type { WebWorkspace } from '../../../client/WebFateApi';
import { useWebWorkspaceStore } from '../../stores/webWorkspaceStore';
import { unavailableExplanation } from '../../platform/capabilityPolicy';
import * as Dialog from '@radix-ui/react-dialog';
import { LearningDraftsRail } from '../learning/LearningDraftsRail';
import { LearningIndicator } from '../learning/LearningIndicator';
import { learningDraftKey, useLearningStore } from '../learning/learningStore';
import * as Popover from '@radix-ui/react-popover';
import { ArrowRight, ArrowUp, Check, ChevronDown, ChevronRight, CornerDownRight, CornerUpLeft, FileText, FolderOpen, GitFork, Globe2, Hash, History, ImagePlus, KeyRound, LoaderCircle, MessageSquare, MessageSquarePlus, Mic, Pencil, Plug, Plus, Shield, ShieldCheck, Sparkles, Square, Target, Trash2, X, Zap } from 'lucide-react';
import { type ChangeEvent, type ClipboardEvent, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { sessionMessagingCommand, thinkingLevelSchema, type BrowserAnnotation, type FileEntry, type PromptInput, type QueuedMessage, type QueueMutationInput, type RuntimeState, type SpeechStreamUpdate } from '../../../shared/contracts/ipc';
import { readSessionReference, type SessionReferenceAttachment } from '../../../shared/sessionReferences';
import { permissionLabels } from '../../lib/permissionLabels';
import { thinkingLabel } from '../../lib/thinkingLabel';
import { AppTooltip } from '../../components/AppTooltip';
import { panelDismissal } from '../../components/panelDismissal';
import { MiddleEllipsis } from '../../components/MiddleEllipsis';
import { SkinGlyph, useSkinComponents } from '../../skins/SkinProvider';
import { SelectControl } from '../../components/SelectControl';
import { canMutateNetwork, currentNetworkScope, useRuntimeStore } from '../../stores/runtimeStore';
import { selectGitStatusView, useWorkspaceStore } from '../../stores/workspaceStore';
import { useUiStore } from '../../stores/uiStore';
import { captureRunUpdate, usePersistenceStore } from '../../stores/persistenceStore';
import { useBrowserStore } from '../../stores/browserStore';
import { isPersisting, canContinuePersistence, type PersistenceView } from '../../../shared/contracts/persistence';
import { HostReadStatus } from '../../components/HostReadStatus';
import { loadDesktopPersistence } from '../../stores/desktopSessionRecords';
import { idleRunLabel } from './idleRunLabel';
import { TaskStrip } from '../tasks/TaskStrip';
import { availableEfforts, type Effort } from '../../../shared/effort';
import { BranchChip } from './BranchChip';
import { useComputerUseSwitch } from '../computerUseSwitch';
import { ContextWheel } from './ContextWheel';
import { EffortSlider } from './EffortSlider';
import { ComposerPresentation, useComposerMetrics } from './ComposerInput';
import { NetworkQueue } from './NetworkQueue';
import { QuestionCard } from './QuestionCard';
import { sessionMentionContext, findSessionMentions, type SessionMention } from './agentMentions';
import { fileTagContext, fileTagText, findFileTags } from './fileTags';
import { findSlashCommands, slashCommandContext, slashCommandDescription, slashCommandLabel, type SlashCommand } from './slashCommands';
import { trimSpeechPcm } from '../../../shared/speechGate';
import { supportsLiveSpeech, validateSpeechModelLanguage } from '../../../shared/speech';
import { VoiceDraftRange } from './voiceDraft';
import { VoiceStreamFeedQueue, startVoiceStream, type VoiceStreamController } from './voiceStream';
import { ProviderConnectDialog } from '../../components/ProviderConnectDialog';
import { modelIdentity, visibleModels } from '../../../shared/modelVisibility';
import { hasStoppableChildWork } from '../../../shared/sessionStop';

const retiredSubagentStopNotice = 'Direct subagent stop commands are no longer supported. Ask the main agent to stop delegated work.';

function isRetiredSubagentStop(text: string): boolean {
  // Match only the old standalone forms. Regular prompts can still refer to child handles.
  return /^(?:@stop\s+(?:all|@[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)|@[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\s+stop)$/iu.test(text);
}

interface Attachment {
  name: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/bmp';
  data: string;
  bytes: number;
  pixels: number;
}

interface SessionDraft {
  persistence?: boolean;
  text: string;
  textRevision: number;
  unsentEdits?: QueuedMessage[];
  images: Attachment[];
  imagesRevision: number;
  browserAnnotationIds: string[];
  browserAnnotationsRevision: number;
  sessionReferences: SessionReferenceAttachment[];
  sessionReferencesRevision: number;
  forkNotice: string | null;
  selectionStart: number;
  selectionEnd: number;
  selectionDirection?: HTMLTextAreaElement['selectionDirection'];
  scrollTop: number;
}

const emptySessionDraft = (): SessionDraft => ({
  text: '', textRevision: 0, images: [], imagesRevision: 0,
  browserAnnotationIds: [], browserAnnotationsRevision: 0,
  sessionReferences: [], sessionReferencesRevision: 0, forkNotice: null,
  selectionStart: 0, selectionEnd: 0, scrollTop: 0,
});

type DraftHistorySnapshot = Pick<SessionDraft, 'text' | 'selectionStart' | 'selectionEnd' | 'scrollTop'>;
type DraftHistory = { key: string | null; undo: DraftHistorySnapshot[]; redo: DraftHistorySnapshot[] };
const MAX_DRAFT_HISTORY = 100;

// Keep unfinished identity-keyed drafts when the composer remounts within the renderer.
const MAX_CACHED_SESSION_DRAFTS = 50;
const MAX_CACHED_DRAFT_IMAGE_BYTES = 60_000_000;
const sessionDraftsByIdentity = new Map<string, SessionDraft>();
const sessionDraftListeners = new Set<(key: string, draft: SessionDraft) => void>();
let cachedDraftImageBytes = 0;

function draftImageBytes(draft: SessionDraft): number {
  let bytes = draft.images.reduce((total, image) => total + image.bytes, 0);
  for (const edit of draft.unsentEdits ?? []) {
    for (const image of edit.images ?? []) bytes += Math.floor(image.data.length * 3 / 4);
  }
  return bytes;
}

function cacheSessionDraft(key: string, draft: SessionDraft, notify = true): void {
  const previous = sessionDraftsByIdentity.get(key);
  if (previous) cachedDraftImageBytes -= draftImageBytes(previous);
  sessionDraftsByIdentity.delete(key);
  sessionDraftsByIdentity.set(key, draft);
  cachedDraftImageBytes += draftImageBytes(draft);
  while (sessionDraftsByIdentity.size > MAX_CACHED_SESSION_DRAFTS || cachedDraftImageBytes > MAX_CACHED_DRAFT_IMAGE_BYTES) {
    const oldestKey = sessionDraftsByIdentity.keys().next().value as string | undefined;
    if (!oldestKey) break;
    const evicted = sessionDraftsByIdentity.get(oldestKey);
    sessionDraftsByIdentity.delete(oldestKey);
    if (evicted) cachedDraftImageBytes -= draftImageBytes(evicted);
  }
  if (notify && sessionDraftsByIdentity.has(key)) {
    for (const listener of sessionDraftListeners) listener(key, draft);
  }
}

export function clearComposerSessionDrafts(): void {
  sessionDraftsByIdentity.clear();
  webDrafts.clear();
  cachedDraftImageBytes = 0;
}

const NEW_SESSION_DRAFT_IDENTITY = ['new-session'] as const;
/** Extract annotation ids from main's "no longer available" send error so the
 *  draft can drop them instead of failing every later prompt. */
function staleBrowserAnnotationIds(message: string): string[] | null {
  const match = /no longer available:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\s*,\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})*)/iu.exec(message);
  if (!match) return null;
  return match[1]!.split(',').map((id) => id.trim()).filter(Boolean);
}
const sessionDraftKey = (
  projectPath: string | null,
  sessionId: string | null,
  sessions?: readonly { id: string }[],
): string | null => {
  if (projectPath === null) return null;
  const identity = sessionId !== null && (sessions === undefined || sessions.some((session) => session.id === sessionId))
    ? ['session', sessionId]
    : NEW_SESSION_DRAFT_IDENTITY;
  return JSON.stringify([projectPath, identity]);
};

export function attachBrowserAnnotationToSession(projectPath: string | null, sessionId: string | null, id: string): void {
  const runtime = useRuntimeStore.getState().runtime;
  const currentSessions = runtime.project?.path === projectPath && runtime.sessionId === sessionId ? runtime.sessions : undefined;
  const key = sessionDraftKey(projectPath, sessionId, currentSessions);
  if (!key) return;
  const current = sessionDraftsByIdentity.get(key) ?? emptySessionDraft();
  if (current.browserAnnotationIds.includes(id)) return;
  cacheSessionDraft(key, {
    ...current,
    browserAnnotationIds: [...current.browserAnnotationIds, id].slice(-24),
    browserAnnotationsRevision: current.browserAnnotationsRevision + 1,
  });
}

export function detachBrowserAnnotationFromSession(projectPath: string, sessionId: string, id: string): void {
  const runtime = useRuntimeStore.getState().runtime;
  const currentSessions = runtime.project?.path === projectPath && runtime.sessionId === sessionId ? runtime.sessions : undefined;
  const key = sessionDraftKey(projectPath, sessionId, currentSessions);
  const current = key ? sessionDraftsByIdentity.get(key) : undefined;
  if (!key || !current?.browserAnnotationIds.includes(id)) return;
  cacheSessionDraft(key, {
    ...current,
    browserAnnotationIds: current.browserAnnotationIds.filter((item) => item !== id),
    browserAnnotationsRevision: current.browserAnnotationsRevision + 1,
  });
}

const MAX_ATTACHMENT_BYTES = 10_000_000;
const MAX_TOTAL_ATTACHMENT_BYTES = 15_000_000;
const MAX_ATTACHMENT_DIMENSION = 8_192;
const MAX_TOTAL_ATTACHMENT_PIXELS = 24_000_000;
const supportedImageTypes = new Set<Attachment['mimeType']>(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp']);
const thinkingLevels = thinkingLevelSchema.options;

function sessionRun(run: PersistenceView | null, runtime: Pick<RuntimeState, 'sessionId' | 'project'>) {
  return run && run.sessionId === runtime.sessionId && run.projectPath === runtime.project?.path ? run : null;
}

function sameChat(a: RuntimeState, b: RuntimeState): boolean {
  return a.sessionId === b.sessionId && a.project?.path === b.project?.path;
}

function sameReasoningTarget(a: RuntimeState, b: RuntimeState): boolean {
  const x = a.pendingModel ?? a.model;
  const y = b.pendingModel ?? b.model;
  return sameChat(a, b) && x?.provider === y?.provider && x?.id === y?.id;
}
const MIN_COMPOSER_INPUT_HEIGHT = 30;
const COMPACT_MIN_COMPOSER_INPUT_HEIGHT = 26;
const COMPOSER_RESIZE_STEP = 18;
const MAX_VOICE_DURATION_MS = 180_000;
const FINAL_UPDATE_GRACE_MS = 2_000;
/** Live-stream feed chunk size (300 ms of 16 kHz mono = 4 800 samples). The
 *  backend's buffered-stream window (PARAKEET_BUFFERED_WINDOW_MS) is separate
 *  and model-constrained; this only sizes mic captures. */
const STREAM_CHUNK_SAMPLES = 16_000 * 0.3;
/** When accepted-but-unprocessed live audio reaches this depth, the meter warns
 *  that the machine is falling behind before the hard ten-second limit fails. */
const VOICE_LAG_WARN_SECONDS = 5;
const afterNextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
type VoiceState = 'idle' | 'preparing' | 'downloading' | 'recording' | 'transcribing';
type VoiceAttempt = {
  id: string; live: boolean; hotkey: boolean; draftKey: string | null; sessionId: string | null; projectPath: string | null;
  range: VoiceDraftRange; rendererLag: boolean; backendLag: boolean;
};
type ActiveRecording = { recorder: MediaRecorder; stream: MediaStream; chunks: Blob[]; timeout: number; cancelled: boolean; attempt: VoiceAttempt };
const voiceSendReason = 'Wait for voice input to finish, then review your draft and send it.';
export function clampComposerInputHeight(contentHeight: number, maximum: number, minimum = MIN_COMPOSER_INPUT_HEIGHT): number {
  return Math.min(Math.max(minimum, maximum), Math.max(minimum, Math.ceil(contentHeight)));
}

export function uniqueAttachmentName(name: string, existingNames: readonly string[]): string {
  const fallbackName = name || 'pasted-image.png';
  if (!existingNames.includes(fallbackName)) return fallbackName;
  const extensionIndex = fallbackName.lastIndexOf('.');
  const base = extensionIndex > 0 ? fallbackName.slice(0, extensionIndex) : fallbackName;
  const extension = extensionIndex > 0 ? fallbackName.slice(extensionIndex) : '';
  let suffix = 1;
  let candidate = `${base}-${suffix}${extension}`;
  while (existingNames.includes(candidate)) candidate = `${base}-${++suffix}${extension}`;
  return candidate;
}

export function resampleVoiceAudio(buffer: AudioBuffer, targetRate = 16_000): Float32Array {
  // The IPC hand-off below makes its own ArrayBuffer copy. Reuse already-mono
  // 16 kHz decoded PCM here instead of allocating another full recording.
  if (buffer.sampleRate === targetRate && buffer.numberOfChannels === 1) return buffer.getChannelData(0);
  const sourceLength = buffer.length;
  const mono = new Float32Array(sourceLength);
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const data = buffer.getChannelData(channel);
    for (let index = 0; index < sourceLength; index += 1) mono[index] = (mono[index] ?? 0) + (data[index] ?? 0) / buffer.numberOfChannels;
  }
  if (buffer.sampleRate === targetRate) return mono;
  const output = new Float32Array(Math.max(1, Math.round(sourceLength * targetRate / buffer.sampleRate)));
  const scale = buffer.sampleRate / targetRate;
  for (let index = 0; index < output.length; index += 1) {
    const position = index * scale;
    const left = Math.min(sourceLength - 1, Math.floor(position));
    const right = Math.min(sourceLength - 1, left + 1);
    const mix = position - left;
    output[index] = (mono[left] ?? 0) * (1 - mix) + (mono[right] ?? 0) * mix;
  }
  return output;
}

export async function resampleVoiceAudioOptimized(buffer: AudioBuffer, targetRate = 16_000): Promise<Float32Array> {
  if (buffer.sampleRate === targetRate || typeof OfflineAudioContext === 'undefined') return resampleVoiceAudio(buffer, targetRate);
  try {
    const outputLength = Math.max(1, Math.round(buffer.length * targetRate / buffer.sampleRate));
    const context = new OfflineAudioContext(1, outputLength, targetRate);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start();
    const rendered = await context.startRendering();
    // The renderer-to-main IPC hand-off copies this PCM after resampling, so a
    // second renderer-side copy here only adds latency and peak memory.
    return rendered.getChannelData(0);
  } catch {
    return resampleVoiceAudio(buffer, targetRate);
  }
}

type WebTextAttachment = { name: string; attachmentId: string; byteLength: number; expiresAt: number };
type WebSubmission = {
  scopeKey: string; text: string; textRevision: number;
  attachmentIds: string[]; projectFiles: string[]; requestId?: string;
};
type WebDraft = {
  text: string; textRevision: number; uncertainId: string | null;
  attachments: WebTextAttachment[]; projectFiles: string[];
  submission?: WebSubmission | undefined;
  editingQueue?: boolean;
  persistence?: boolean;
};
const webDrafts = new Map<string, WebDraft>();
const webDraftListeners = new Set<(key: string, draft: WebDraft) => void>();
function cacheWebDraft(key: string, draft: WebDraft): void {
  webDrafts.delete(key);
  webDrafts.set(key, draft);
  while (webDrafts.size > 32) webDrafts.delete(webDrafts.keys().next().value!);
  for (const listener of webDraftListeners) listener(key, draft);
}
const MAX_WEB_TEXT_BYTES = 256 * 1024;
const MAX_WEB_TEXT_COUNT = 8;
const plainTextExtensions = /\.(?:txt|md|markdown|csv|tsv|json|jsonl|yaml|yml|toml|ini|log|ts|tsx|js|jsx|py|rs|go|java|c|h|cpp|css|sql|sh)$/iu;

/** No browser File.path, URL fetch, raster decoding, archive extraction or HTML execution. */
export async function readComposerTextFile(file: File): Promise<{ name: string; text: string }> {
  if (!file.name || /[\\/:\u0000-\u001f\u007f]/u.test(file.name) || !plainTextExtensions.test(file.name)
    || /(?:html|svg|image|audio|video|zip|archive|octet-stream)/iu.test(file.type)) {
    throw new Error('Only supported plain text files can be attached. Media, HTML and archives are unavailable.');
  }
  if (file.size < 1 || file.size > MAX_WEB_TEXT_BYTES) throw new Error('Text files must be between 1 byte and 256 KiB.');
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength !== file.size || bytes.byteLength > MAX_WEB_TEXT_BYTES) throw new Error('Text file size changed.');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (text.includes('\0')) throw new Error('Binary text files are unavailable.');
  return { name: file.name, text };
}

export function isComposerProjectReference(value: string): boolean {
  return value.length > 0 && value.length <= 1024 && !/[\\:\u0000-\u001f\u007f]/u.test(value)
    && !value.startsWith('/') && value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/** The shared conversation keeps one composer slot; browser input is plain text only. */
export function Composer(props: { onOpenProject: () => void; connectRequest?: number; connectionControlsMounted?: boolean; networkModelControls?: ReactNode }) {
  const web = getWebApiOptional();
  const selected = useWebWorkspaceStore((state) => state.selected);
  // Subscribe to the header, not only sessionId: an epoch-only transition must remount the scoped draft.
  const header = useWebWorkspaceStore((state) => state.snapshot?.header);
  // Connection invalidation can change the live API epoch before the replacement snapshot arrives.
  useWebWorkspaceStore((state) => state.phase);
  const sessionId = header?.sessionId;
  if (!web) return <DesktopComposer {...props} />;
  const scopeKey = JSON.stringify([web.authenticatedSessionId, web.origin, web.serverEpoch, selected?.workspaceId,
    selected?.workspaceGeneration, sessionId]);
  return <BoundedComposer key={scopeKey} scopeKey={scopeKey} workspace={selected} sessionId={sessionId ?? null}
    connectionControlsMounted={props.connectionControlsMounted ?? false} networkModelControls={props.networkModelControls} />;
}

function useComposerOverlay(form: RefObject<HTMLFormElement | null>, onNarrowChange?: (narrow: boolean) => void) {
  useLayoutEffect(() => {
    const editor = form.current;
    const wrap = editor?.closest<HTMLElement>('.composer-wrap');
    const workspace = wrap?.closest<HTMLElement>('.welcome');
    if (!editor || !wrap || !workspace) return;
    // The Tools popover is portaled outside the composer container. Use the same
    // measured width for both placements so each action has only one tab stop.
    let wasNarrow = false;
    const update = () => {
      const { width, height } = wrap.getBoundingClientRect();
      const gap = Number.parseFloat(getComputedStyle(wrap).bottom) || 0;
      const bounds = editor.getBoundingClientRect();
      // The editor stays at the bottom. Its transient menus may cover queued
      // rows, but must stop below the workspace title and status controls.
      const available = bounds.top - workspace.getBoundingClientRect().top - 36;
      wrap.style.setProperty('--composer-form-height', `${Math.ceil(bounds.height)}px`);
      wrap.style.setProperty('--composer-menu-height', `${Math.max(0, Math.floor(available))}px`);
      workspace.style.setProperty('--composer-overlay-space', `${Math.ceil(height + gap) + Math.min(gap, 20)}px`);
      const narrow = width <= 430;
      if (width > 0 && narrow !== wasNarrow) {
        wasNarrow = narrow;
        onNarrowChange?.(narrow);
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(wrap);
    observer.observe(editor);
    observer.observe(workspace);
    return () => {
      observer.disconnect();
      workspace.style.removeProperty('--composer-overlay-space');
    };
  }, [form, onNarrowChange]);
}

function BoundedComposer({ scopeKey, workspace, sessionId, connectionControlsMounted, networkModelControls }: {
  scopeKey: string; workspace: WebWorkspace | null; sessionId: string | null; connectionControlsMounted: boolean; networkModelControls?: ReactNode;
}) {
  const web = getWebApiOptional()!;
  const snapshot = useWebWorkspaceStore((state) => state.snapshot);
  const phase = useWebWorkspaceStore((state) => state.phase);
  const refresh = useWebWorkspaceStore((state) => state.refresh);
  const sendMessageWithModifier = useUiStore((state) => state.sendMessageWithModifier);
  const initialPendingReview = workspace ? web.pendingPromptReview(workspace, sessionId ?? '') : { kind: 'none' as const };
  const pendingValue = initialPendingReview.kind === 'match' || initialPendingReview.kind === 'blocked'
    ? initialPendingReview.value : undefined;
  const epoch = web.serverEpoch;
  const pendingScopeChanged = Boolean(pendingValue && (pendingValue.sessionId !== sessionId
    || pendingValue.workspaceGeneration !== workspace?.workspaceGeneration || pendingValue.serverEpoch !== epoch));
  const [persistentDraft, setPersistentDraft] = useState(() => webDrafts.get(scopeKey)?.persistence === true);
  const [draft, setDraft] = useState(() => webDrafts.get(scopeKey)?.text ?? '');
  const [attachments, setAttachments] = useState(() => webDrafts.get(scopeKey)?.attachments ?? []);
  const [projectFiles, setProjectFiles] = useState(() => webDrafts.get(scopeKey)?.projectFiles ?? []);
  const [projectReference, setProjectReference] = useState('');
  const [contextOpen, setContextOpen] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  useComposerOverlay(form);
  const contextFieldset = useRef<HTMLFieldSetElement>(null);
  const contextToggle = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!contextOpen) return;
    const fieldset = contextFieldset.current;
    if (fieldset && !fieldset.disabled) fieldset.querySelector('input')?.focus({ preventScroll: true });
  }, [contextOpen]);
  const networkViews = useRuntimeStore((state) => state.networkViews);
  const networkGit = useWorkspaceStore((state) => selectGitStatusView(state, 'network'));
  // Host pending metadata stays live. Do not cache a non-prompt command here:
  // its shared review can clear a terminal record without leaving Composer stuck.
  const [cachedUncertainId, setUncertainId] = useState(() => webDrafts.get(scopeKey)?.uncertainId ?? null);
  const nonPromptPending = pendingValue !== undefined && pendingValue.method !== 'runtime.prompt';
  const uncertainId = nonPromptPending ? null : pendingValue?.requestId ?? cachedUncertainId;
  const [storedRecoveryBlocked, setRecoveryBlocked] = useState(false);
  const recoveryBlocked = storedRecoveryBlocked || initialPendingReview.kind === 'blocked'
    || Boolean(pendingValue && pendingValue.method !== 'runtime.prompt');
  const [message, setMessage] = useState<string | null>(() => initialPendingReview.kind === 'blocked'
    ? `Pending command recovery is blocked (${initialPendingReview.reason}). Review the original request without replaying it. Do not send another prompt.`
    : initialPendingReview.kind === 'match' ? `Recovered original request ${initialPendingReview.value.requestId}. Review its status before any new prompt.` : null);
  const [operationBusy, setBusy] = useState(false);
  const [editingQueue, setEditingQueue] = useState(() => Boolean(webDrafts.get(scopeKey)?.editingQueue));
  const busy = operationBusy || editingQueue;
  const [admitted, setAdmitted] = useState(false);
  const focusRestored = useRef(false);
  useEffect(() => {
    if (!admitted) return;
    const timer = window.setTimeout(() => setAdmitted(false), 2400);
    return () => window.clearTimeout(timer);
  }, [admitted]);
  useEffect(() => {
    const synchronize = (key: string, next: WebDraft) => {
      if (key !== scopeKey) return;
      setDraft(next.text); setUncertainId(next.uncertainId); setPersistentDraft(next.persistence === true);
      setAttachments(next.attachments); setProjectFiles(next.projectFiles);
      setEditingQueue(Boolean(next.editingQueue));
    };
    webDraftListeners.add(synchronize);
    return () => { webDraftListeners.delete(synchronize); };
  }, [scopeKey]);
  const [, setClock] = useState(0);
  useEffect(() => {
    if (!attachments.length) return;
    const timer = window.setInterval(() => setClock((tick) => tick + 1), 1000);
    return () => window.clearInterval(timer);
  }, [attachments.length]);
  const save = (text: string, requestId: string | null) => {
    setDraft(text); setUncertainId(requestId);
    const current = webDrafts.get(scopeKey);
    cacheWebDraft(scopeKey, { ...current, text,
      textRevision: (current?.textRevision ?? 0) + (text !== (current?.text ?? draft) ? 1 : 0), uncertainId: requestId,
      attachments: current?.attachments ?? attachments, projectFiles: current?.projectFiles ?? projectFiles });
  };
  const sameSession = web.isConnected && workspace !== null && sessionId !== null
    && snapshot?.header.sessionId === sessionId && snapshot.header.selectionRevision !== undefined
    && snapshot.header.serverEpoch === epoch && snapshot.header.workspaceId === workspace.workspaceId
    && snapshot.header.workspaceGeneration === workspace.workspaceGeneration;
  const ready = phase === 'observing' && sameSession;
  // Keep the draft and run controls in place while the same session refreshes.
  // Sending or controlling the run still needs a confirmed selection and lease.
  const showingSession = ready || phase === 'synchronizing' && sameSession;
  // expiresAt bounds snapshot page assembly, not an already acknowledged live view.
  // The adapter rejects incomplete/expired assembly before publishing this snapshot.
  const controlling = ready && web.control !== null;
  const confirmedScope = ready ? currentNetworkScope()?.key : undefined;
  const [branchFact, setBranchFact] = useState<{ key: string; branch: string | null } | null>(null);
  useEffect(() => {
    if (!confirmedScope || !workspace || networkGit || !web.supports('git.read') || typeof web.readGitStatus !== 'function') return;
    let active = true;
    void web.readGitStatus(workspace).then((git) => {
      if (active && getWebApiOptional() === web && currentNetworkScope()?.key === confirmedScope) {
        setBranchFact({ key: confirmedScope, branch: git.repository ? git.branch || 'HEAD' : null });
      }
    }).catch(() => undefined);
    return () => { active = false; };
  }, [confirmedScope, networkGit, web, workspace]);
  const sameSelection = (afterRefresh = false) => {
    const current = useWebWorkspaceStore.getState();
    return current.phase === 'observing' && current.selected?.workspaceId === workspace?.workspaceId
      && current.selected?.workspaceGeneration === workspace?.workspaceGeneration
      && current.snapshot?.header.sessionId === sessionId && (afterRefresh || current.snapshot?.header.snapshotId === snapshot?.header.snapshotId)
      && current.snapshot?.header.serverEpoch === epoch
      && current.snapshot?.header.workspaceId === workspace?.workspaceId
      && current.snapshot?.header.workspaceGeneration === workspace?.workspaceGeneration
      && web.isConnected && web.serverEpoch === epoch && getWebApiOptional() === web;
  };
  const livePromptRecord = (requestId: string) => {
    if (!workspace) return undefined;
    const lookup = web.pendingPromptReview(workspace, sessionId ?? '');
    const value = lookup.kind === 'match' || lookup.kind === 'blocked' && lookup.reason === 'mismatch' ? lookup.value : undefined;
    return value?.method === 'runtime.prompt' && value.requestId === requestId ? value : undefined;
  };
  const clearPromptRecord = (requestId: string) => {
    // Composer owns only prompt records. Shared controls own every other command's settlement.
    if (!livePromptRecord(requestId)) return;
    web.clearPendingPromptReview();
  };
  const updateContext = (nextAttachments: WebTextAttachment[], nextFiles: string[]) => {
    setAttachments(nextAttachments); setProjectFiles(nextFiles);
    const current = webDrafts.get(scopeKey);
    cacheWebDraft(scopeKey, { ...current, text: current?.text ?? draft, textRevision: current?.textRevision ?? 0,
      uncertainId: current ? current.uncertainId : uncertainId, attachments: nextAttachments, projectFiles: nextFiles });
  };
  const captureSubmission = (): WebSubmission => {
    const current = webDrafts.get(scopeKey);
    return { scopeKey, text: current?.text ?? draft, textRevision: current?.textRevision ?? 0,
      attachmentIds: (current?.attachments ?? attachments).map((item) => item.attachmentId),
      projectFiles: [...(current?.projectFiles ?? projectFiles)] };
  };
  const settleAcceptedDraft = (submission: WebSubmission | undefined, requestId: string) => {
    const current = webDrafts.get(scopeKey);
    // A host receipt owns the submitted revision, not whatever the editor now contains.
    // Read the scope cache (also updated by remounts), never an old render's draft.
    if (!current) return;
    const owned = submission?.scopeKey === scopeKey;
    const clearText = owned && current.submission === submission
      && current.textRevision === submission.textRevision && current.text === submission.text;
    cacheWebDraft(scopeKey, { ...current, text: clearText ? '' : current.text, persistence: Boolean(!clearText && current.persistence),
      textRevision: current.textRevision + (clearText && current.text !== '' ? 1 : 0),
      uncertainId: current.uncertainId === requestId ? null : current.uncertainId,
      attachments: owned ? current.attachments.filter((item) => !submission.attachmentIds.includes(item.attachmentId)) : current.attachments,
      projectFiles: owned ? current.projectFiles.filter((file) => !submission.projectFiles.includes(file)) : current.projectFiles,
      submission: current.submission === submission ? undefined : current.submission });
  };
  const preserveCurrentDraft = (requestId: string | null) => {
    const current = webDrafts.get(scopeKey);
    save(current?.text ?? draft, requestId);
  };
  const attachText = async (files: readonly File[]) => {
    if (!files.length || !workspace || !controlling || busy || uncertainId || recoveryBlocked || !sameSelection()) return;
    if (files.length + attachments.length + projectFiles.length > MAX_WEB_TEXT_COUNT) {
      setMessage('At most eight text context items can be attached.'); return;
    }
    setBusy(true); setMessage(null);
    try {
      for (const file of files) {
        const input = await readComposerTextFile(file);
        if (!sameSelection()) throw new Error('Selection changed. Text was not retargeted.');
        const receipt = await web.uploadText(workspace, input);
        // Keep late receipts under their original scope, never attach to a new selection.
        const current = webDrafts.get(scopeKey);
        const previous = current?.attachments ?? attachments;
        updateContext([...previous.filter((item) => item.attachmentId !== receipt.attachmentId), { name: input.name, ...receipt }],
          current?.projectFiles ?? projectFiles);
        if (!sameSelection()) throw new Error('Selection changed. Text remains with its original draft.');
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Text attachment could not be confirmed.'); }
    finally { setBusy(false); }
  };
  const removeText = async (id: string) => {
    if (!workspace || !controlling || busy || uncertainId || recoveryBlocked || !sameSelection()) return;
    setBusy(true);
    try {
      const before = webDrafts.get(scopeKey);
      const attachment = (before?.attachments ?? attachments).find((item) => item.attachmentId === id);
      // An expired ID is already unavailable on the host. Drop its local reference;
      // the host sweeper owns temporary-file expiry cleanup, not project deletion.
      if (attachment && attachment.expiresAt > web.estimatedHostTime) await web.cancelTextAttachment(workspace, id);
      const current = webDrafts.get(scopeKey);
      updateContext((current?.attachments ?? attachments).filter((item) => item.attachmentId !== id), current?.projectFiles ?? projectFiles);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Cancellation was not confirmed. Keep the original draft.'); }
    finally { setBusy(false); }
  };
  const addProjectReference = () => {
    if (!controlling || busy || uncertainId || recoveryBlocked || !sameSelection()) return;
    if (!isComposerProjectReference(projectReference)) { setMessage('Use a registered-workspace relative file path, not an absolute path or URL.'); return; }
    if (attachments.length + projectFiles.length >= MAX_WEB_TEXT_COUNT) { setMessage('At most eight text context items can be attached.'); return; }
    updateContext(attachments, [...new Set([...projectFiles, projectReference])]);
    setProjectReference('');
  };
  const claim = async () => {
    if (!ready || !workspace || busy) return;
    setBusy(true); setMessage(null);
    try {
      await web.claimControl(workspace);
      if (sameSelection()) { setMessage('Control claimed. The host still checks each command.'); }
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not claim control.'); }
    finally { setBusy(false); }
  };
  const release = async () => {
    if (!workspace || busy) return;
    setBusy(true);
    try { await web.releaseControl(workspace); setMessage('Control released.'); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Release was not confirmed. Refresh before claiming again.'); }
    finally { setBusy(false); }
  };
  const send = async () => {
    if (!workspace || !controlling || recoveryBlocked || !draft.trim() || uncertainId || busy || !sameSelection()) return;
    const submission = captureSubmission();
    const text = submission.text.trim();
    if (isRetiredSubagentStop(text)) { setMessage(retiredSubagentStopNotice); return; }
    focusRestored.current = Boolean(form.current?.contains(document.activeElement));
    setBusy(true); setMessage(null); setAdmitted(false);
    const current = webDrafts.get(scopeKey);
    const startPersistence = Boolean(current?.persistence);
    if (startPersistence && !canStartPersistence) {
      setBusy(false); setMessage('Wait for this turn to finish before starting Persistence.'); return;
    }
    cacheWebDraft(scopeKey, { persistence: startPersistence, text: submission.text, textRevision: submission.textRevision, uncertainId,
      attachments: current?.attachments ?? attachments, projectFiles: current?.projectFiles ?? projectFiles, submission });
    try {
      web.assertPendingReviewStorageAvailable();
      if (attachments.some((item) => item.expiresAt <= web.estimatedHostTime)) throw new Error('Attached text expired. Remove it and attach again before sending.');
      const hasFiles = submission.attachmentIds.length || submission.projectFiles.length;
      const receipt = hasFiles || startPersistence
        ? await web.sendPrompt(workspace, text, {
          ...(hasFiles ? { attachments: submission.attachmentIds, projectFiles: submission.projectFiles } : {}),
          ...(startPersistence ? { persistence: true } : {}),
        })
        : await web.sendPrompt(workspace, text);
      if (receipt.outcome === 'accepted') {
        clearPromptRecord(receipt.requestId);
        setRecoveryBlocked(false);
        settleAcceptedDraft(submission, receipt.requestId);
        setAdmitted(true);
      } else { clearPromptRecord(receipt.requestId); setRecoveryBlocked(false); setMessage('The host did not accept this prompt. Your draft remains.'); }
      await refresh(web);
    } catch (error) {
      if (error instanceof UnconfirmedCommand) {
        const latest = webDrafts.get(scopeKey);
        if (latest?.submission === submission) {
          cacheWebDraft(scopeKey, { ...latest, submission: { ...submission, requestId: error.requestId } });
        }
        preserveCurrentDraft(error.requestId);
        try {
          const recorded = web.pendingPromptReview(workspace, sessionId!);
          if (recorded.kind === 'none') {
            // A compatibility adapter may not pre-save. The ID embeds its original epoch.
            web.rememberPendingPromptReview(workspace, sessionId!, error.requestId);
          } else if (recorded.value?.method !== 'runtime.prompt' || recorded.value.requestId !== error.requestId) {
            // Never replace an existing original record with a new host/session identity.
            throw new Error('The saved original request identity could not be verified.');
          }
          setRecoveryBlocked(false);
          setMessage(`Outcome unknown for request ${error.requestId}. Do not resend. Review its original status and refresh the snapshot.`);
        } catch {
          setRecoveryBlocked(true);
          setMessage(`Outcome unknown for request ${error.requestId}, but safe recovery identity could not be saved. Do not resend; sign out only after resolving this with the host.`);
        }
      } else setMessage(error instanceof Error ? error.message : 'The prompt was not confirmed. Keep your draft and review the host state before retrying.');
    } finally { setBusy(false); }
  };
  const review = async () => {
    if (!workspace || !uncertainId || nonPromptPending || busy || !ready || !sameSelection()) return;
    const before = web.pendingPromptReview(workspace, sessionId ?? '');
    const beforeValue = before.kind === 'match' || before.kind === 'blocked' ? before.value : undefined;
    if (beforeValue && (beforeValue.method !== 'runtime.prompt' || beforeValue.requestId !== uncertainId)) return;
    const originalSessionId = pendingValue?.sessionId ?? sessionId;
    const originalGeneration = pendingValue?.workspaceGeneration ?? workspace.workspaceGeneration;
    const originalEpoch = pendingValue?.serverEpoch ?? epoch;
    const capturedPromptOwned = (before.kind === 'match' || before.kind === 'blocked' && before.reason === 'mismatch')
      && beforeValue?.method === 'runtime.prompt' && beforeValue.requestId === uncertainId
      && beforeValue.sessionId === originalSessionId && beforeValue.workspaceGeneration === originalGeneration
      && beforeValue.serverEpoch === originalEpoch
      || before.kind === 'none' && cachedUncertainId === uncertainId;
    const cachedSubmission = webDrafts.get(scopeKey)?.submission;
    const submission = cachedSubmission?.requestId === uncertainId ? cachedSubmission : undefined;
    setBusy(true);
    try {
      const status = await web.reviewPromptStatus(workspace, uncertainId);
      if (!sameSelection()) return;
      const after = web.pendingPromptReview(workspace, sessionId ?? '');
      const live = after.kind === 'match' || after.kind === 'blocked' ? after.value : undefined;
      // Native review settles its owned record before returning the correlated status.
      // None is not corruption: resolve only our captured prompt draft on terminal proof.
      const terminalNativeSettlement = after.kind === 'none' && capturedPromptOwned
        && !pendingScopeChanged && originalSessionId === sessionId
        && originalGeneration === workspace.workspaceGeneration && originalEpoch === epoch
        && originalEpoch !== null && uncertainId.split('.')[0] === originalEpoch
        && (status.state === 'rejected' || status.state === 'settled' && status.receipt?.kind === 'prompt'
          && status.receipt.requestId === uncertainId && status.receipt.sessionId === originalSessionId);
      const matchingLivePrompt = (after.kind === 'match' || after.kind === 'blocked' && after.reason === 'mismatch')
        && live?.method === 'runtime.prompt' && live.requestId === uncertainId
        && live.sessionId === originalSessionId && live.workspaceGeneration === originalGeneration && live.serverEpoch === originalEpoch;
      if (!matchingLivePrompt && !terminalNativeSettlement) {
        if (after.kind === 'none' && capturedPromptOwned) preserveCurrentDraft(uncertainId);
        // An absent/unknown status never becomes terminal merely because lookup is none.
        setMessage('Original prompt review identity changed or is unavailable. No record was cleared. Use the shared Review original command control for any non-prompt command.');
        return;
      }
      if (pendingScopeChanged) {
        setMessage(`Original request ${uncertainId} status: ${status.state}. Its original session/generation/epoch differs; the identity is retained. No replay or retargeting.`);
      } else if (status.state === 'settled' && status.receipt?.kind === 'prompt'
        && status.receipt.requestId === uncertainId && status.receipt.sessionId === originalSessionId) {
        if (status.receipt.outcome === 'accepted') {
          clearPromptRecord(uncertainId); setRecoveryBlocked(false);
          settleAcceptedDraft(submission, uncertainId);
          setMessage(`Original request ${uncertainId} was admitted. The run may still be active.`);
        } else { clearPromptRecord(uncertainId); setRecoveryBlocked(false); preserveCurrentDraft(null); setMessage('Original request was not accepted. Review your draft before a new send.'); }
      } else if (status.state === 'rejected') {
        clearPromptRecord(uncertainId); setRecoveryBlocked(false);
        preserveCurrentDraft(null); setMessage(`Original request was rejected (${status.rejectionCode ?? 'reason unknown'}). Review your draft before a new send.`);
      } else setMessage(`Original request status: ${status.state}. Outcome is not confirmed. Do not resend.`);
      await refresh(web);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Review failed. Do not resend.'); }
    finally { setBusy(false); }
  };
  const hostLabel = web.hostName || new URL(web.origin).host;
  const controls = ready ? snapshot.header.controls : null;
  const model = controls?.model;
  const run = showingSession ? snapshot.header.persistence : null;
  const running = isPersisting(run?.status);
  const hasRun = running || canContinuePersistence(run?.status);
  const canStartPersistence = Boolean(controls && !hasRun && !controls.activeSessionRunning && !controls.streaming
    && !controls.sessionOperation && web.supports('persistence.control'));
  const supported = controls?.nextThinkingLevels ?? thinkingLevels;
  const efforts = availableEfforts(true, supported).filter((level) => level !== 'persistence'
    || canStartPersistence || hasRun || persistentDraft);
  const selected = controls?.pendingThinkingLevel ?? controls?.thinkingLevel ?? 'off';
  const effort = hasRun || persistentDraft ? 'persistence' : efforts.includes(selected) ? selected : efforts[0]!;
  const stoppedLabel = idleRunLabel(run);
  const effortLocked = !controls || !model || busy || !canMutateNetwork(web, 'runtime.configure')
    || (hasRun && (running || controls.activeSessionRunning || controls.streaming || Boolean(controls.sessionOperation)
      || !canMutateNetwork(web, 'persistence.control')));
  const changeEffort = async (level: Effort) => {
    if (!sameSelection() || effortLocked || (level === 'persistence' && !canStartPersistence)) return;
    if (run && hasRun) {
      // The host refreshes the snapshot after cancellation. Recheck the
      // workspace, session and model before applying a second command.
      setBusy(true);
      try {
        const accepted = await useRuntimeStore.getState().runNetworkMutation(web, 'persistence.control',
          (scope) => web.controlPersistenceRun(scope, { runId: run.id, action: 'cancel' }));
        const current = currentNetworkScope()?.header;
        if (!accepted || !current || !sameSelection(true) || current.selectionRevision !== snapshot?.header.selectionRevision
          || (current.persistence && (current.persistence.id !== run.id || current.persistence.status !== 'cancelled'))
          || current.controls?.model?.id !== model.id || current.controls.model.provider !== model.provider
          || current.controls.streaming || current.controls.activeSessionRunning || current.controls.sessionOperation) return;
      } finally { setBusy(false); }
    }
    const current = webDrafts.get(scopeKey);
    cacheWebDraft(scopeKey, { ...current, text: current?.text ?? draft, textRevision: current?.textRevision ?? 0,
      attachments: current?.attachments ?? attachments, projectFiles: current?.projectFiles ?? projectFiles,
      uncertainId, persistence: level === 'persistence' });
    if (level !== 'persistence' && level !== selected && supported.includes(level)) {
      await useRuntimeStore.getState().runNetworkMutation(web, 'runtime.configure', (scope) => web.setThinking(scope, level));
    }
  };
  const scopedViews = Boolean(confirmedScope && networkViews.scopeKey === confirmedScope);
  const modelLabel = model && (scopedViews && networkViews.models.status === 'ready'
    ? networkViews.models.value.models.find(({ id, provider }) => id === model.id && provider === model.provider)?.name || model.id : model.id);
  const effortLabel = stoppedLabel ?? (model && controls ? thinkingLabel(effort) : null);
  const branchLabel = !ready ? null : networkGit ? (networkGit.repository ? networkGit.branch || 'HEAD' : null)
    : branchFact && branchFact.key === confirmedScope ? branchFact.branch : null;
  const contextCount = attachments.length + projectFiles.length;
  const hasExpiredContext = attachments.some((item) => item.expiresAt <= web.estimatedHostTime);
  const draftOccupied = busy || recoveryBlocked || Boolean(uncertainId || draft || projectReference || contextCount);
  const editQueued = async (id: string, text: string) => {
    if (draftOccupied || !sameSelection()) return;
    const current = webDrafts.get(scopeKey);
    if (current?.text || current?.attachments.length || current?.projectFiles.length || current?.editingQueue) return;
    // Reserve only this editor, including across remounts. The host receipt
    // acknowledges removal but does not contain the original queue text.
    const reserved: WebDraft = { text: '', textRevision: current?.textRevision ?? 0, attachments: [], projectFiles: [],
      uncertainId: null, editingQueue: true };
    cacheWebDraft(scopeKey, reserved);
    setMessage(null);
    let restored = false;
    try {
      await useRuntimeStore.getState().runNetworkMutation(web, 'queue.control', async (scope) => {
        const receipt = await web.mutateQueue(scope, { id, action: 'edit' });
        restored = receipt.operation === 'runtime.queue' && receipt.outcome === 'applied' && receipt.sessionId === sessionId;
        return receipt;
      });
    } finally {
      if (webDrafts.get(scopeKey) === reserved) {
        focusRestored.current = restored;
        cacheWebDraft(scopeKey, { ...reserved, editingQueue: false, ...(restored ? { text, textRevision: reserved.textRevision + 1 } : {}) });
      }
    }
  };
  useLayoutEffect(() => {
    if (!focusRestored.current || busy || !ready) return;
    focusRestored.current = false;
    if (document.activeElement === document.body || form.current?.contains(document.activeElement)) {
      form.current?.querySelector('textarea')?.focus({ preventScroll: true });
    }
  }, [busy, ready]);
  return <div className="composer-wrap composer-wrap--network">
    {connectionControlsMounted && <NetworkQueue draftOccupied={draftOccupied} onEdit={(id, text) => void editQueued(id, text)} />}
    <ComposerPresentation source="network" formRef={form}
    formProps={{ 'aria-label': 'Browser prompt composer', onKeyDown: (event) => {
      if (event.key !== 'Escape' || !contextOpen || !(contextFieldset.current?.contains(event.target as Node) || event.target === contextToggle.current)) return;
      event.preventDefault();
      setContextOpen(false);
      contextToggle.current?.focus();
    } }}
    input={{ id: 'web-prompt', 'aria-label': 'Message to selected host session', placeholder: 'Message the selected session…', value: draft, maxLength: 200_000, rows: 1,
      onChange: (event) => { setAdmitted(false); save(event.target.value, uncertainId); },
      disabled: !showingSession || busy || Boolean(uncertainId) || recoveryBlocked }}
    action={{ label: 'Send prompt', content: admitted && !draft
      ? <SkinGlyph text="ok"><Check className="composer-accepted" size={18} aria-hidden="true" /></SkinGlyph>
      : <SkinGlyph text=">"><ArrowUp size={18} aria-hidden="true" /></SkinGlyph>, attributes: { 'data-mode': 'send' },
      disabled: !controlling || recoveryBlocked || busy || !draft.trim() || Boolean(uncertainId) || !web.supports('runtime.prompt') }}
    submitKey={sendMessageWithModifier ? 'modifier-enter' : 'enter'} onAction={() => void send()}>
    {({ input, sendAction }) => <>
    {!connectionControlsMounted && <>
      <p className="composer-network-note">Session: {sessionId ?? 'none'}</p>
      <div className="composer-network-note" role="status">{controlling ? 'Control lease appears active. The host verifies control for every command.' : 'Observer. Claim control explicitly to send.'}</div>
      <div><button type="button" disabled={!ready || busy || controlling || !web.supports('workspace.control')} onClick={() => void claim()}>Claim control</button>
        <button type="button" disabled={!ready || busy || !controlling} onClick={() => void release()}>Release control</button></div>
    </>}
    <fieldset ref={contextFieldset} id="web-prompt-context" className="composer-network-context" hidden={!contextOpen}
      disabled={!controlling || busy || Boolean(uncertainId) || recoveryBlocked}>
      <legend>Text context</legend>
      <p className="composer-network-note">Text context only (256 KiB per file). Media, HTML, archives, URL fetching and native tools are unavailable.
        Context is untrusted text, not a permission grant.</p>
      <label>Attach plain text file<input aria-label="Attach plain text file" type="file" accept=".txt,.md,.csv,.tsv,.json,.jsonl,.yaml,.yml,.toml,.ini,.log,.ts,.tsx,.js,.jsx,.py,.rs,.go,.java,.c,.h,.cpp,.css,.sql,.sh" multiple
        onChange={(event) => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''; void attachText(files); }} /></label>
      <label>Registered project file<input aria-label="Registered project file" placeholder="src/example.ts" value={projectReference}
        onChange={(event) => setProjectReference(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault(); }} /></label>
      <button type="button" onClick={addProjectReference}>Attach project file</button>
      <p className="composer-network-note">Project references resolve only within this host's registered workspace. The host checks paths and text at admission.</p>
      <ul aria-label="Attached text context">
        {attachments.map((item) => <li key={item.attachmentId}>{item.name} · {item.byteLength} bytes {item.expiresAt <= web.estimatedHostTime ? '· expired' : ''}
          <button type="button" onClick={() => void removeText(item.attachmentId)}>Remove {item.name}</button></li>)}
        {projectFiles.map((file) => <li key={file}>{file}<button type="button" onClick={() => updateContext(attachments, projectFiles.filter((item) => item !== file))}>Remove {file}</button></li>)}
      </ul>
    </fieldset>
    <div className="composer-surface">
      <div className="composer-toolbar composer-entry-row">
        <AppTooltip content="Text attachments and project files">
          <button ref={contextToggle} className="composer-tools-toggle" type="button" aria-label="Text context" aria-controls="web-prompt-context" aria-expanded={contextOpen}
            onClick={() => setContextOpen((open) => !open)}><SkinGlyph text="+"><Plus size={18} aria-hidden="true" /></SkinGlyph></button>
        </AppTooltip>
        {input}
        <div className="composer-entry-actions">{sendAction}</div>
      </div>
    </div>
    <div className="composer-session-context" role="group" aria-label="Session context">
      <div className="composer-context-leading">
        {controls && <span className="composer-permission-label" data-level={controls.permissionLevel}>{permissionLabels[controls.permissionLevel]}</span>}
        <div className="composer-location">
          <span title={hostLabel}><MiddleEllipsis value={hostLabel} /></span>
          {workspace && <span title={workspace.label}><ChevronRight className="composer-crumb" size={12} aria-hidden="true" /><MiddleEllipsis value={workspace.label} /></span>}
          {branchLabel && <span title={`Branch: ${branchLabel}`}><ChevronRight className="composer-crumb" size={12} aria-hidden="true" /><MiddleEllipsis value={branchLabel} /></span>}
        </div>
      </div>
      {networkModelControls ? <div className="host-model-controls">
        {networkModelControls}
        <EffortSlider levels={efforts} value={effort} label="Reasoning level" format={thinkingLabel}
          paused={Boolean(stoppedLabel)} status={stoppedLabel} disabled={effortLocked} onChange={(level) => void changeEffort(level)} />
      </div> : (modelLabel && <div className="composer-model-fact" title={`Current host session model: ${modelLabel}${effortLabel ? ` · Reasoning: ${effortLabel}` : ''}`}>
        <MiddleEllipsis value={modelLabel} />{effortLabel && <span className="model-pill-effort">{effortLabel}</span>}
      </div>)}
    </div>
    {contextCount > 0 && <p className="composer-network-note" role="status">Text context: {contextCount} attached{hasExpiredContext ? ' · expired attachment; remove and attach again before sending' : ''}</p>}
    {nonPromptPending && pendingValue && <p className="composer-network-note" role="status">
      Original command: {pendingValue.requestId} · {pendingValue.method}. Use the shared “Review original command” control.
      This Composer cannot review or clear that command. Your draft is preserved; new prompts and context remain disabled.
    </p>}
    {uncertainId && !nonPromptPending && <>
      <p className="composer-network-note">Original request: {uncertainId}{pendingValue ? ` · ${pendingValue.method} · session ${pendingValue.sessionId} · generation ${pendingValue.workspaceGeneration} · epoch ${pendingValue.serverEpoch}` : ''}.
        {pendingScopeChanged ? ' Selection changed. This request is not retargeted.' : ''}</p>
      <button type="button" disabled={!ready || busy} onClick={() => void review()}>Review original request</button>
    </>}
    {message && <p role="status" className="composer-network-note">{message}</p>}
    <span className="visually-hidden" role="status">{admitted && 'Prompt admitted for this session.'}</span>
    </>}
  </ComposerPresentation></div>;
}

function DesktopComposer({ onOpenProject, connectRequest = 0 }: { onOpenProject: () => void; connectRequest?: number }) {
  const { ActionContent, Symbol, PromptHeading, PromptPrefix } = useSkinComponents();
  const [draft, setDraft] = useState('');
  const [images, setImages] = useState<Attachment[]>([]);
  const [browserAnnotationIds, setBrowserAnnotationIds] = useState<string[]>([]);
  const [sessionReferences, setSessionReferences] = useState<SessionReferenceAttachment[]>([]);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [narrowToolbar, setNarrowToolbar] = useState(false);
  const [sessionDropActive, setSessionDropActive] = useState(false);
  const [previewImage, setPreviewImage] = useState<Attachment | null>(null);
  const [providerLoginOpen, setProviderLoginOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [optimizingPrompt, setOptimizingPrompt] = useState(false);
  const [forking, setForking] = useState(false);
  const [forkNotice, setForkNotice] = useState<string | null>(null);
  const modelTrigger = useRef<HTMLButtonElement>(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [permissionMenuOpen, setPermissionMenuOpen] = useState(false);
  const focusEditorAfterAttach = useRef(false);
  const [modelBusy, setModelBusy] = useState(false);
  const [persistentDraft, setPersistentDraft] = useState(false);
  const [thinkingDraft, setThinkingDraft] = useState<typeof thinkingLevels[number] | null>(null);
  const [hyp3rc0d3Busy, setHyp3rc0d3Busy] = useState(false);
  const [permissionBusy, setPermissionBusy] = useState(false);
  const computerUse = useComputerUseSwitch();
  const [queueBusyId, setQueueBusyId] = useState<string | null>(null);
  const [selectedCommandIndex, setSelectedCommandIndex] = useState(0);
  const [selectedAgentIndex, setSelectedAgentIndex] = useState(0);
  const [liveAgentTarget, setLiveAgentTarget] = useState<SessionMention | null>(null);
  const [liveAgentDelivery, setLiveAgentDelivery] = useState<'queue' | 'steer'>('queue');
  const [liveAgentBusy, setLiveAgentBusy] = useState(false);
  const [selectedFileIndex, setSelectedFileIndex] = useState(0);
  const [fileSuggestionResult, setFileSuggestionResult] = useState<{ projectPath: string; query: string; entries: FileEntry[] } | null>(null);
  const [fileTagDismissed, setFileTagDismissed] = useState(false);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [caretPosition, setCaretPosition] = useState(0);
  const [composerError, setComposerError] = useState<string | null>(null);
  // Status errors (voice failures, delivery failures, limits) are transient:
  // auto-dismiss after 8s so they never squat on the composer indefinitely.
  useEffect(() => {
    if (!composerError) return;
    const timer = window.setTimeout(() => setComposerError(null), 8000);
    return () => window.clearTimeout(timer);
  }, [composerError]);
  const [inputHeight, setInputHeight] = useState(MIN_COMPOSER_INPUT_HEIGHT);
  const [inputLimit, setInputLimit] = useState(MIN_COMPOSER_INPUT_HEIGHT);
  const manualInputHeight = useRef<number | null>(null);
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [voiceLag, setVoiceLag] = useState(false);
  const composer = useRef<HTMLFormElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const resizeCleanup = useRef<(() => void) | null>(null);
  const slashList = useRef<HTMLDivElement>(null);
  const agentList = useRef<HTMLDivElement>(null);
  const fileTagList = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const activeRecording = useRef<ActiveRecording | null>(null);
  const draftRef = useRef(draft);
  const imagesRef = useRef(images);
  const browserAnnotationIdsRef = useRef(browserAnnotationIds);
  const sessionReferencesRef = useRef(sessionReferences);
  const draftRevision = useRef(0);
  const imagesRevision = useRef(0);
  const browserAnnotationsRevision = useRef(0);
  const sessionReferencesRevision = useRef(0);
  const sessionDrafts = useRef(sessionDraftsByIdentity);
  const activeDraftKey = useRef<string | null>(null);
  const draftHistory = useRef<DraftHistory>({ key: null, undo: [], redo: [] });
  const historyMutation = useRef(false);
  const promptOptimizationCancelled = useRef(false);
  const promptOptimizationEpoch = useRef(0);
  const pendingDraftSelection = useRef<{ key: string | null; text: string; start: number; end: number; scrollTop: number; focus?: boolean; direction?: 'forward' | 'backward' | 'none' } | null>(null);
  const caretPositionRef = useRef(caretPosition);
  const selectionEndRef = useRef(caretPosition);
  const selectionDirectionRef = useRef<HTMLTextAreaElement['selectionDirection']>('none');
  const draftScrollTopRef = useRef(0);
  const submittingRef = useRef(false);
  const optimizingPromptRef = useRef(false);
  const queueBusyRef = useRef(false);
  const modelBusyRef = useRef(false);
  const thinkingQueue = useRef<{ running: boolean; next: typeof thinkingLevels[number] | null }>({ running: false, next: null });
  const permissionBusyRef = useRef(false);
  const forkingRef = useRef(false);
  const voiceAttempt = useRef<VoiceAttempt | null>(null);
  const voiceStateRef = useRef<VoiceState>('idle');
  const liveRecording = useRef<{ controller: VoiceStreamController; feedQueue: VoiceStreamFeedQueue; attempt: VoiceAttempt; timeout: number; stopping: boolean; stopDone: boolean; finalSeen: boolean } | null>(null);
  const mounted = useRef(true);
  const runtime = useRuntimeStore(useShallow((state) => ({
    status: state.runtime.status,
    project: state.runtime.project,
    sessionId: state.runtime.sessionId,
    sessions: state.runtime.sessions,
    streaming: state.runtime.streaming,
    activeSessionRunning: state.runtime.activeSessionRunning,
    model: state.runtime.model,
    pendingModel: state.runtime.pendingModel,
    models: state.runtime.models,
    thinkingLevel: state.runtime.thinkingLevel,
    pendingThinkingLevel: state.runtime.pendingThinkingLevel,
    nextThinkingLevels: state.runtime.nextThinkingLevels,
    nextThinkingLevel: state.runtime.nextThinkingLevel,
    hyp3rc0d3: state.runtime.hyp3rc0d3,
    permissionLevel: state.runtime.permissionLevel,
    providerLogin: state.runtime.providerLogin,
    questionnaire: state.runtime.questionnaire,
    commands: state.runtime.commands,
    contextUsage: state.runtime.contextUsage,
    forkPoints: state.runtime.forkPoints,
    sessionCapabilities: state.runtime.sessionCapabilities,
    sessionOperation: state.runtime.sessionOperation,
    childWorkActive: hasStoppableChildWork(state.runtime),
  })));
  const activeSessionDraftKey = sessionDraftKey(runtime.project?.path ?? null, runtime.sessionId, runtime.sessions);
  const cachedActiveDraft = activeSessionDraftKey === null ? undefined : sessionDraftsByIdentity.get(activeSessionDraftKey);
  const editorDraft = activeDraftKey.current === activeSessionDraftKey ? draft : cachedActiveDraft?.text ?? '';
  const queue = useRuntimeStore((state) => state.queue);
  const browserAnnotations = useBrowserStore((state) => state.annotations);
  const attachedBrowserAnnotations = useMemo(() => {
    const byId = new Map(browserAnnotations.map((annotation) => [annotation.id, annotation]));
    return browserAnnotationIds.flatMap((id) => {
      const annotation = byId.get(id);
      return annotation ? [annotation] : [];
    });
  }, [browserAnnotationIds, browserAnnotations]);
  const runUnavailable = usePersistenceStore((state) => state.readFailed);
  const activeRunState = usePersistenceStore((state) => sessionRun(state.run, runtime));
  const sessionStarted = useRuntimeStore((state) => state.messageOrder.length > 0);
  const heldQueueItems = queue.held ?? [];
  const recoveredQueueItems = queue.recovered ?? [];
  const recoveredQueueIds = new Set(recoveredQueueItems.map((item) => item.id));
  const [unsentEdits, setUnsentEdits] = useState(cachedActiveDraft?.unsentEdits);
  const queuedItems = [...(unsentEdits ?? []), ...recoveredQueueItems, ...heldQueueItems, ...(queue.items ?? [])];
  const heldQueueIds = new Set(heldQueueItems.map((item) => item.id));
  const compactMode = useUiStore((state) => state.compactMode);
  const disabledModels = useUiStore((state) => state.disabledModels);
  const minComposerInputHeight = compactMode ? COMPACT_MIN_COMPOSER_INPUT_HEIGHT : MIN_COMPOSER_INPUT_HEIGHT;
  const sendMessageWithModifier = useUiStore((state) => state.sendMessageWithModifier);
  const advancedPromptImprovement = useUiStore((state) => state.advancedPromptImprovement);
  const reasoningMenu = useUiStore((state) => state.reasoningMenu);
  const setReasoningMenu = useUiStore((state) => state.setReasoningMenu);
  const composerDraftRequest = useUiStore((state) => state.composerDraftRequest);
  const clearComposerDraftRequest = useUiStore((state) => state.clearComposerDraftRequest);
  const reviewUndo = useRef<{ id: string; before: string; after: string } | null>(null);
  const composerFollowUpRequest = useUiStore((state) => state.composerFollowUpRequest);
  const clearComposerFollowUpRequest = useUiStore((state) => state.clearComposerFollowUpRequest);
  const showToast = useUiStore((state) => state.showToast);
  const speech = useUiStore((state) => state.speech);
  const speechDownload = useUiStore((state) => state.speechDownload);
  const isLiveModel = speech.enabled && speech.liveTranscription && supportsLiveSpeech(speech.modelId);
  const connected = runtime.status === 'ready';
  const canType = connected || runtime.status === 'auth-required';
  useEffect(() => {
    // Native project selection replaces the Home editor. Don't take focus
    // away from a dialog, an inspector, or a terminal that the user chose.
    const ui = useUiStore.getState();
    if (canType && runtime.project?.trusted && document.activeElement === document.body
      && !ui.settingsOpen && !ui.paletteOpen && !ui.terminalOpen && !ui.browserOpen
      && !document.querySelector('[role="dialog"]')) textarea.current?.focus({ preventScroll: true });
  }, [canType, runtime.project?.path, runtime.project?.trusted]);
  const nextModel = runtime.pendingModel ?? runtime.model;
  // Rapid slider changes can be queued behind a slow IPC response. A different
  // model or chat gets its own queue, including its own pending indicator.
  const reasoningTarget = JSON.stringify([runtime.project?.path, runtime.sessionId, nextModel?.provider, nextModel?.id]);
  useLayoutEffect(() => {
    thinkingQueue.current = { running: false, next: null };
    setThinkingDraft(null);
  }, [reasoningTarget]);
  const availableThinking = runtime.nextThinkingLevels ?? thinkingLevels;
  const nextThinkingLevel = thinkingDraft ?? runtime.nextThinkingLevel ?? runtime.pendingThinkingLevel ?? runtime.thinkingLevel;
  const hyp3rc0d3 = runtime.hyp3rc0d3 === true;
  const hyp3rc0d3Available = typeof getDesktopApiOptional()?.setHyp3rc0d3 === 'function';
  const imageCapable = connected && nextModel?.supportsImages === true;
  const reasoningCapable = connected && nextModel?.reasoning === true && availableThinking.length > 0;
  const hyp3rc0d3Reason = !hyp3rc0d3Available ? 'Hyp3rc0d3 needs the desktop app' : 'Adaptive agent workflows · hypercode: or hyp3rc0d3:';
  const permissionLevel = runtime.permissionLevel ?? 'edit';
  const permissionLabel = permissionLabels[permissionLevel];
  const PermissionIcon = permissionLevel === 'read-only' ? Shield : permissionLevel === 'full-access' ? Zap : ShieldCheck;
  const forkPoint = runtime.forkPoints?.at(-1);
  // A run.started event can precede the next runtime snapshot. Keep Stop
  // available during that interval, including immediately after a handoff.
  const activeSessionRunning = runtime.streaming || runtime.activeSessionRunning === true;
  const childWorkActive = runtime.childWorkActive;
  const canStopRun = isPersisting(activeRunState?.status);
  const hasOpenRun = canStopRun || canContinuePersistence(activeRunState?.status);
  const hasPendingPrompt = Boolean(draft.trim() || images.length > 0 || browserAnnotationIds.length > 0 || sessionReferences.length > 0);
  const liveAgentMessageTarget = liveAgentTarget !== null;
  const sendButtonStops = !liveAgentMessageTarget && !hasPendingPrompt && (activeSessionRunning || canStopRun || childWorkActive);
  const canFork = Boolean(runtime.sessionCapabilities?.fork && forkPoint && !activeSessionRunning && !runtime.sessionOperation);
  const branchLocked = sessionStarted || Boolean(forkPoint) || !canType || !runtime.project?.trusted || activeSessionRunning || Boolean(runtime.sessionOperation);
  const forkTooltip = forking
    ? 'Creating the new session…'
    : runtime.sessionOperation
      ? 'Wait for the current session operation to finish'
      : activeSessionRunning
        ? 'Wait for this session to finish before branching'
        : 'Branch into a new session from the latest user message';
  const currentModelName = runtime.model?.name ?? 'No model';
  // An idle session stages a model switch for the next message. Surface that
  // window in the context meter right away; live usage panels keep the old
  // numbers until the switch actually happens.
  const stagedContextWindow = !runtime.streaming && !runtime.activeSessionRunning
    ? runtime.pendingModel?.contextWindow
    : undefined;
  const nextModelName = nextModel?.name ?? 'No model';
  const persistentRun = hasOpenRun;
  const stoppedLabel = idleRunLabel(activeRunState);
  const effortLocked = !connected || !nextModel || modelBusy || canStopRun
    || (persistentRun && (activeSessionRunning || childWorkActive || liveAgentMessageTarget || Boolean(runtime.sessionOperation)));
  const canStartPersistence = !runUnavailable && !hasOpenRun && !activeSessionRunning && !childWorkActive && !liveAgentMessageTarget;
  const efforts = availableEfforts(reasoningCapable, availableThinking)
    .filter((level) => level !== 'persistence' || persistentRun || persistentDraft || canStartPersistence);
  const effort: Effort = persistentRun || persistentDraft ? 'persistence' : reasoningCapable ? nextThinkingLevel : 'off';
  const effortLabel = stoppedLabel ?? (reasoningCapable || effort === 'persistence' ? thinkingLabel(effort) : null);
  const modelDetail = `${nextModelName}${effortLabel ? ` · ${effortLabel}` : ''}`;
  const modelTooltip = runtime.pendingModel && currentModelName !== nextModelName
    ? `${currentModelName} → ${modelDetail}` : modelDetail;
  const modelOptions = useMemo(() => {
    return visibleModels(runtime.models, disabledModels).map((model) => ({ value: modelIdentity(model.provider, model.id), label: model.name, detail: model.provider }));
  }, [runtime.models, disabledModels]);
  const voiceDownloadProgress = speechDownload?.modelId === speech.modelId
    ? speechDownload.state === 'verifying' ? 100 : Math.min(100, Math.round(speechDownload.downloadedBytes / speechDownload.totalBytes * 100))
    : 0;
  const openProviderLogin = useCallback(async () => {
    const desktop = getDesktopApiOptional();
    if (typeof desktop?.initializeProviderLogin !== 'function') {
      setComposerError('Provider sign-in is unavailable in this build. Update Fate UI and try again.');
      return;
    }
    try {
      const state = await desktop.initializeProviderLogin();
      useRuntimeStore.getState().setRuntime(state);
      setProviderLoginOpen(true);
    } catch (error) {
      if (mounted.current) setComposerError(error instanceof Error ? error.message : 'Provider sign-in options could not load. Try again.');
    }
  }, []);
  useEffect(() => {
    if (connectRequest > 0) void openProviderLogin();
  }, [connectRequest, openProviderLogin]);
  useEffect(() => {
    setInputHeight((current) => {
      if (compactMode && current === MIN_COMPOSER_INPUT_HEIGHT) return COMPACT_MIN_COMPOSER_INPUT_HEIGHT;
      if (!compactMode && current === COMPACT_MIN_COMPOSER_INPUT_HEIGHT) return MIN_COMPOSER_INPUT_HEIGHT;
      return Math.max(minComposerInputHeight, current);
    });
  }, [compactMode, minComposerInputHeight]);
  const attachableSessions = useMemo(() => (runtime.sessions ?? [])
    .filter((session) => !session.active && !session.path.startsWith('live:'))
    .slice(0, 50)
    .map((session) => ({ id: session.id, title: session.title, projectPath: runtime.project?.path ?? '' })), [runtime.project?.path, runtime.sessions]);
  caretPositionRef.current = caretPosition;

  const saveSelection = useCallback((key: string) => {
    // Text and attachments are already cached on change. Never resurrect a
    // cleared draft or overwrite a newer revision as an editor unmounts.
    const current = sessionDrafts.current.get(key);
    if (!current || current.textRevision !== draftRevision.current) return;
    cacheSessionDraft(key, {
      ...current,
      selectionStart: caretPositionRef.current,
      selectionEnd: selectionEndRef.current,
      selectionDirection: selectionDirectionRef.current,
      scrollTop: draftScrollTopRef.current,
    }, false);
  }, []);
  // Home unmounts the session editor. A session switch within the workspace
  // saves the selection below, but navigating Home never changes this key.
  useLayoutEffect(() => () => {
    const key = activeDraftKey.current;
    if (key !== null) saveSelection(key);
  }, [saveSelection]);
  const updateDraftForKey = useCallback((key: string | null, next: string) => {
    if (key === null) return;
    const current = sessionDrafts.current.get(key) ?? emptySessionDraft();
    if (current.text === next) return;
    if (draftHistory.current.key !== key) draftHistory.current = { key, undo: [], redo: [] };
    if (!historyMutation.current) {
      const input = key === activeDraftKey.current ? textarea.current : null;
      draftHistory.current.undo.push({
        text: current.text,
        selectionStart: input?.selectionStart ?? current.selectionStart,
        selectionEnd: input?.selectionEnd ?? current.selectionEnd,
        scrollTop: input?.scrollTop ?? current.scrollTop,
      });
      if (draftHistory.current.undo.length > MAX_DRAFT_HISTORY) draftHistory.current.undo.shift();
      draftHistory.current.redo = [];
    }
    cacheSessionDraft(key, { ...current, text: next, textRevision: current.textRevision + 1 });
  }, []);
  const updateDraft = useCallback((next: string) => {
    updateDraftForKey(activeDraftKey.current, next);
  }, [updateDraftForKey]);
  const restoreDraftHistory = useCallback((direction: 'undo' | 'redo'): boolean => {
    const key = activeDraftKey.current;
    if (key === null || draftHistory.current.key !== key) return false;
    const stack = direction === 'undo' ? draftHistory.current.undo : draftHistory.current.redo;
    const target = stack.pop();
    if (!target) return false;
    const current = sessionDrafts.current.get(key) ?? emptySessionDraft();
    const input = textarea.current;
    const currentSnapshot: DraftHistorySnapshot = {
      text: current.text,
      selectionStart: input?.selectionStart ?? current.selectionStart,
      selectionEnd: input?.selectionEnd ?? current.selectionEnd,
      scrollTop: input?.scrollTop ?? current.scrollTop,
    };
    (direction === 'undo' ? draftHistory.current.redo : draftHistory.current.undo).push(currentSnapshot);
    historyMutation.current = true;
    updateDraftForKey(key, target.text);
    historyMutation.current = false;
    pendingDraftSelection.current = { key, text: target.text, start: target.selectionStart, end: target.selectionEnd, scrollTop: target.scrollTop, focus: true };
    setCaretPosition(target.selectionStart);
    return true;
  }, [updateDraftForKey]);
  const updateImagesForKey = useCallback((key: string | null, update: Attachment[] | ((current: Attachment[]) => Attachment[])) => {
    if (key === null) return;
    const stored = sessionDrafts.current.get(key) ?? emptySessionDraft();
    const next = typeof update === 'function' ? update(stored.images) : update;
    if (next === stored.images) return;
    cacheSessionDraft(key, { ...stored, images: next, imagesRevision: stored.imagesRevision + 1 });
  }, []);
  const updateImages = useCallback((update: Attachment[] | ((current: Attachment[]) => Attachment[])) => {
    updateImagesForKey(activeDraftKey.current, update);
  }, [updateImagesForKey]);
  const updateBrowserAnnotationsForKey = useCallback((key: string | null, update: string[] | ((current: string[]) => string[])) => {
    if (key === null) return;
    const stored = sessionDrafts.current.get(key) ?? emptySessionDraft();
    const next = typeof update === 'function' ? update(stored.browserAnnotationIds) : update;
    if (next === stored.browserAnnotationIds) return;
    cacheSessionDraft(key, {
      ...stored,
      browserAnnotationIds: [...new Set(next)].slice(-24),
      browserAnnotationsRevision: stored.browserAnnotationsRevision + 1,
    });
  }, []);
  const updateBrowserAnnotations = useCallback((update: string[] | ((current: string[]) => string[])) => {
    updateBrowserAnnotationsForKey(activeDraftKey.current, update);
  }, [updateBrowserAnnotationsForKey]);
  const updateSessionReferencesForKey = useCallback((key: string | null, update: SessionReferenceAttachment[] | ((current: SessionReferenceAttachment[]) => SessionReferenceAttachment[])) => {
    if (key === null) return;
    const stored = sessionDrafts.current.get(key) ?? emptySessionDraft();
    const current = stored.sessionReferences ?? [];
    const next = typeof update === 'function' ? update(current) : update;
    const unique = next.filter((reference, index) => next.findIndex((candidate) => candidate.id === reference.id && candidate.projectPath === reference.projectPath) === index).slice(-8);
    if (unique.length === current.length && unique.every((reference, index) => reference === current[index])) return;
    cacheSessionDraft(key, { ...stored, sessionReferences: unique, sessionReferencesRevision: (stored.sessionReferencesRevision ?? 0) + 1 });
  }, []);
  const updateSessionReferences = useCallback((update: SessionReferenceAttachment[] | ((current: SessionReferenceAttachment[]) => SessionReferenceAttachment[])) => {
    updateSessionReferencesForKey(activeDraftKey.current, update);
  }, [updateSessionReferencesForKey]);
  const updateForkNoticeForKey = useCallback((key: string | null, next: string | null) => {
    if (key === null) return;
    const current = sessionDrafts.current.get(key) ?? emptySessionDraft();
    cacheSessionDraft(key, { ...current, forkNotice: next });
  }, []);
  const updateForkNotice = useCallback((next: string | null) => {
    updateForkNoticeForKey(activeDraftKey.current, next);
  }, [updateForkNoticeForKey]);
  const updateVoiceState = useCallback((next: VoiceState) => {
    voiceStateRef.current = next;
    useUiStore.getState().setVoiceCapturing(next === 'recording');
    if (mounted.current) setVoiceState(next);
  }, []);
  const isCurrentVoiceAttempt = useCallback((attempt: VoiceAttempt) => mounted.current && voiceAttempt.current === attempt, []);
  const applyVoiceText = useCallback((attempt: VoiceAttempt, committed: string) => {
    const input = textarea.current;
    const runtimeNow = useRuntimeStore.getState().runtime;
    if (!input || !isCurrentVoiceAttempt(attempt) || activeDraftKey.current !== attempt.draftKey
      || runtimeNow.sessionId !== attempt.sessionId || (runtimeNow.project?.path ?? null) !== attempt.projectPath) return;
    const pending = input.value !== draftRef.current && pendingDraftSelection.current?.text === draftRef.current ? pendingDraftSelection.current : null;
    const next = attempt.range.apply(committed, pending?.start ?? input.selectionStart, pending?.end ?? input.selectionEnd);
    if (!next || next.text === draftRef.current) return;
    pendingDraftSelection.current = { ...next, key: attempt.draftKey, scrollTop: pending?.scrollTop ?? input.scrollTop, direction: pending?.direction ?? input.selectionDirection };
    updateDraftForKey(attempt.draftKey, next.text);
    setCaretPosition(next.start);
  }, [isCurrentVoiceAttempt, updateDraftForKey]);

  const endVoiceAttempt = useCallback((attempt: VoiceAttempt, cancel = false) => {
    if (voiceAttempt.current !== attempt) return;
    voiceAttempt.current = null;
    const live = liveRecording.current;
    if (live?.attempt === attempt) {
      liveRecording.current = null;
      window.clearTimeout(live.timeout);
      live.feedQueue.cancel();
      if (!live.stopping) void Promise.resolve(live.controller.stop()).catch(() => undefined);
    }
    const batch = activeRecording.current;
    if (batch?.attempt === attempt) {
      activeRecording.current = null;
      batch.cancelled = true;
      window.clearTimeout(batch.timeout);
      batch.stream.getTracks().forEach((track) => track.stop());
      if (batch.recorder.state !== 'inactive') batch.recorder.stop();
      batch.chunks.length = 0;
    }
    const desktop = getDesktopApiOptional();
    if (cancel) {
      if (attempt.live) void desktop?.cancelSpeechStream?.(attempt.id).catch(() => undefined);
      else void desktop?.cancelSpeechTranscription?.(attempt.id).catch(() => undefined);
    }
    void desktop?.releaseSpeechAttempt?.(attempt.id).catch(() => undefined);
    if (mounted.current) setVoiceLag(false);
    updateVoiceState('idle');
  }, [updateVoiceState]);

  const commandContext = slashCommandContext(editorDraft, caretPosition);
  const commandQuery = commandContext?.query ?? null;
  const commandAtPromptStart = commandContext?.commandPosition ?? false;
  const commandSuggestions = useMemo(
    () => commandQuery === null
      ? []
      : findSlashCommands(runtime.commands ?? [], commandQuery, { includeExtensions: commandAtPromptStart }),
    [commandAtPromptStart, commandQuery, runtime.commands],
  );
  const slashMenuOpen = commandContext !== null && commandSuggestions.length > 0 && !slashDismissed;
  const activeCommandIndex = commandSuggestions.length > 0
    ? Math.min(selectedCommandIndex, commandSuggestions.length - 1)
    : 0;
  const selectedCommand = commandSuggestions[activeCommandIndex];
  const mentionContext = sessionMentionContext(editorDraft, caretPosition);
  const mentionQuery = mentionContext?.query ?? null;
  const agentSuggestions = useMemo(
    () => mentionQuery === null ? [] : findSessionMentions(runtime.sessions ?? [], runtime.sessionId, mentionQuery),
    [mentionQuery, runtime.sessionId, runtime.sessions],
  );
  const mentionMenuOpen = !slashMenuOpen && mentionContext !== null && agentSuggestions.length > 0 && !mentionDismissed;
  const activeAgentIndex = agentSuggestions.length > 0
    ? Math.min(selectedAgentIndex, agentSuggestions.length - 1)
    : 0;
  const selectedAgent = agentSuggestions[activeAgentIndex];
  const resourceTagContext = fileTagContext(editorDraft, caretPosition);
  const resourceSuggestions = fileSuggestionResult
    && fileSuggestionResult.projectPath === runtime.project?.path
    && fileSuggestionResult.query === resourceTagContext?.query
    ? findFileTags(fileSuggestionResult.entries)
    : [];
  const resourceMenuOpen = !slashMenuOpen && !mentionMenuOpen && resourceTagContext !== null && resourceSuggestions.length > 0 && !fileTagDismissed;
  const activeFileIndex = resourceSuggestions.length > 0 ? Math.min(selectedFileIndex, resourceSuggestions.length - 1) : 0;
  const selectedFile = resourceSuggestions[activeFileIndex];

  useLayoutEffect(() => {
    const synchronize = (key: string, next: SessionDraft) => {
      if (activeDraftKey.current !== key) return;
      if (voiceAttempt.current?.draftKey === key) voiceAttempt.current.range.rebase(next.text);
      draftRef.current = next.text;
      draftRevision.current = next.textRevision;
      imagesRef.current = next.images;
      imagesRevision.current = next.imagesRevision;
      browserAnnotationIdsRef.current = next.browserAnnotationIds;
      browserAnnotationsRevision.current = next.browserAnnotationsRevision;
      sessionReferencesRef.current = next.sessionReferences ?? [];
      sessionReferencesRevision.current = next.sessionReferencesRevision ?? 0;
      setDraft(next.text);
      setPersistentDraft(next.persistence === true);
      setUnsentEdits(next.unsentEdits);
      setImages(next.images);
      setBrowserAnnotationIds(next.browserAnnotationIds);
      setSessionReferences(next.sessionReferences ?? []);
      setForkNotice(next.forkNotice);
    };
    sessionDraftListeners.add(synchronize);
    return () => { sessionDraftListeners.delete(synchronize); };
  }, []);

  useEffect(() => {
    if (!resourceTagContext || !runtime.project?.path || !getFateApiOptional()) {
      setFileSuggestionResult(null);
      return;
    }
    const projectPath = runtime.project.path;
    const query = resourceTagContext.query;
    let cancelled = false;
    const load = async () => {
      try {
        const result = query ? await getFateApi().searchFiles(query, 100) : await getFateApi().listFiles('');
        if (!cancelled && useRuntimeStore.getState().runtime.project?.path === projectPath) {
          setFileSuggestionResult({ projectPath, query, entries: result.entries });
        }
      } catch {
        if (!cancelled) setFileSuggestionResult({ projectPath, query, entries: [] });
      }
    };
    const timer = window.setTimeout(() => { void load(); }, query ? 100 : 0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [resourceTagContext?.query, runtime.project?.path]);

  useLayoutEffect(() => {
    const previousKey = activeDraftKey.current;
    if (previousKey === activeSessionDraftKey) return;
    if (previousKey !== null) saveSelection(previousKey);
    activeDraftKey.current = activeSessionDraftKey;
    draftHistory.current = { key: activeSessionDraftKey, undo: [], redo: [] };
    const next = activeSessionDraftKey === null
      ? emptySessionDraft()
      : sessionDrafts.current.get(activeSessionDraftKey) ?? emptySessionDraft();
    if (activeSessionDraftKey !== null && !sessionDrafts.current.has(activeSessionDraftKey)) {
      cacheSessionDraft(activeSessionDraftKey, next, false);
    }
    draftRef.current = next.text;
    draftRevision.current = next.textRevision;
    imagesRef.current = next.images;
    imagesRevision.current = next.imagesRevision;
    browserAnnotationIdsRef.current = next.browserAnnotationIds;
    browserAnnotationsRevision.current = next.browserAnnotationsRevision;
    sessionReferencesRef.current = next.sessionReferences ?? [];
    sessionReferencesRevision.current = next.sessionReferencesRevision ?? 0;
    caretPositionRef.current = next.selectionStart;
    selectionEndRef.current = next.selectionEnd;
    selectionDirectionRef.current = next.selectionDirection ?? 'none';
    draftScrollTopRef.current = next.scrollTop;
    setDraft(next.text);
    setPersistentDraft(next.persistence === true);
    setUnsentEdits(next.unsentEdits);
    setImages(next.images);
    setBrowserAnnotationIds(next.browserAnnotationIds);
    setSessionReferences(next.sessionReferences ?? []);
    setForkNotice(next.forkNotice);
    setCaretPosition(next.selectionStart);
    setPreviewImage(null);
    setComposerError(null);
    setSlashDismissed(false);
    setMentionDismissed(false);
    setLiveAgentTarget(null);
    setFileTagDismissed(false);
    const start = Math.min(next.text.length, next.selectionStart);
    pendingDraftSelection.current = {
      key: activeSessionDraftKey,
      text: next.text,
      start,
      end: Math.min(next.text.length, Math.max(start, next.selectionEnd)),
      direction: next.selectionDirection ?? 'none',
      scrollTop: next.scrollTop,
    };
  }, [activeSessionDraftKey, saveSelection]);

  useLayoutEffect(() => {
    const pending = pendingDraftSelection.current;
    const input = textarea.current;
    if (!pending || !input || pending.key !== activeDraftKey.current || input.value !== pending.text) return;
    if (pending.focus) input.focus({ preventScroll: true });
    input.setSelectionRange(pending.start, pending.end, pending.direction);
    input.scrollTop = pending.scrollTop;
    caretPositionRef.current = pending.start;
    selectionEndRef.current = pending.end;
    selectionDirectionRef.current = input.selectionDirection;
    draftScrollTopRef.current = pending.scrollTop;
    pendingDraftSelection.current = null;
  }, [activeSessionDraftKey, draft]);

  useEffect(() => {
    if (!composerDraftRequest || useUiStore.getState().composerDraftRequest?.id !== composerDraftRequest.id) return;
    const target = composerDraftRequest.target;
    const current = useRuntimeStore.getState().runtime;
    if (target && (target.generation !== getDesktopConnectionState()?.generation || target.path !== current.project?.path || target.sessionId !== current.sessionId)) {
      clearComposerDraftRequest(composerDraftRequest.id);
      return;
    }
    const targetKey = activeDraftKey.current;
    const input = textarea.current;
    const currentDraft = draftRef.current;
    const insertionStart = input && document.activeElement === input ? input.selectionStart : currentDraft.length;
    const insertionEnd = input && document.activeElement === input ? input.selectionEnd : insertionStart;
    const nextDraft = composerDraftRequest.mode === 'insert'
      ? `${currentDraft.slice(0, insertionStart)}${composerDraftRequest.text}${currentDraft.slice(insertionEnd)}`
      : composerDraftRequest.text;
    const nextCaret = composerDraftRequest.mode === 'insert'
      ? insertionStart + composerDraftRequest.text.length
      : composerDraftRequest.selectAll ? 0 : nextDraft.length;

    updateDraft(nextDraft);
    if (composerDraftRequest.mode === 'replace') {
      updateImages([]);
      updateBrowserAnnotations([]);
      updateSessionReferences([]);
      updateForkNotice(composerDraftRequest.notice ?? null);
    } else if (composerDraftRequest.notice) {
      updateForkNotice(composerDraftRequest.notice);
    }
    setCaretPosition(nextCaret);
    clearComposerDraftRequest(composerDraftRequest.id);
    requestAnimationFrame(() => {
      if (!mounted.current || activeDraftKey.current !== targetKey || draftRef.current !== nextDraft) return;
      textarea.current?.focus({ preventScroll: true });
      textarea.current?.setSelectionRange(composerDraftRequest.selectAll ? 0 : nextCaret, composerDraftRequest.selectAll ? nextDraft.length : nextCaret);
    });
  }, [clearComposerDraftRequest, composerDraftRequest, updateBrowserAnnotations, updateDraft, updateForkNotice, updateImages, updateSessionReferences]);

  useEffect(() => {
    if (!composerFollowUpRequest || useUiStore.getState().composerFollowUpRequest?.id !== composerFollowUpRequest.id) return;
    clearComposerFollowUpRequest(composerFollowUpRequest.id);
    const current = useRuntimeStore.getState();
    const source = composerFollowUpRequest.source;
    const review = source.kind === 'review';
    const targetKey = sessionDraftKey(source.projectPath, source.sessionId, current.runtime.sessions);
    if (current.source !== source.source || getWebApiOptional()
      || (getDesktopConnectionState()?.generation ?? null) !== source.connectionGeneration
      || current.runtime.project?.path !== source.projectPath || current.runtime.sessionId !== source.sessionId
      || current.pendingSessionSwitch || targetKey === null || activeDraftKey.current !== targetKey) {
      showToast({ kind: 'error', title: 'Session changed', message: review ? 'The review was not added to this draft.' : 'The answer was not added to the composer.' });
      return;
    }
    if (optimizingPromptRef.current || submittingRef.current || liveAgentBusy || voiceStateRef.current !== 'idle') {
      showToast({ kind: 'warning', title: 'Composer busy', message: review ? 'Review skipped. The composer is busy.' : 'Finish the current composer action, then add the answer again. Your draft was not changed.' });
      return;
    }
    if (!composerFollowUpRequest.text.trim() || (!review && composerFollowUpRequest.text.length > 32_000)) {
      showToast({ kind: 'error', title: 'Follow-up unavailable', message: 'The answer could not be added. Your draft was not changed.' });
      return;
    }
    const currentDraft = draftRef.current;
    const retract = review && source.retract;
    const previous = reviewUndo.current;
    if (retract && (!previous || previous.id !== source.undoId || previous.after !== currentDraft)) return;
    const nextDraft = retract ? previous!.before : currentDraft + (currentDraft ? '\n\n' : '') + composerFollowUpRequest.text;
    reviewUndo.current = review && source.undoId && !retract
      ? { id: source.undoId, before: currentDraft, after: nextDraft } : null;
    pendingDraftSelection.current = {
      key: targetKey, text: nextDraft, start: nextDraft.length, end: nextDraft.length,
      scrollTop: textarea.current?.scrollTop ?? 0, focus: true,
    };
    setLiveAgentTarget(null);
    setLiveAgentDelivery('queue');
    setSlashDismissed(true);
    setMentionDismissed(true);
    updateDraftForKey(targetKey, nextDraft);
    updateForkNoticeForKey(targetKey, null);
    setCaretPosition(nextDraft.length);
    if (!review) showToast({ kind: 'info', title: 'Added to draft', message: 'Review before sending.' });
  }, [clearComposerFollowUpRequest, composerFollowUpRequest, liveAgentBusy, showToast, updateDraftForKey, updateForkNoticeForKey]);

  const onNarrowChange = useCallback((narrow: boolean) => {
    const form = composer.current;
    if (narrow && form?.querySelector('.voice-button:focus:not([aria-busy="true"], [aria-pressed="true"])')) {
      form.querySelector<HTMLButtonElement>('.composer-tools-toggle')?.focus({ preventScroll: true });
    }
    setAttachMenuOpen(false);
    setNarrowToolbar(narrow);
  }, []);
  useComposerOverlay(composer, onNarrowChange);

  const maxInputHeight = useCallback(() => {
    const form = composer.current;
    const input = textarea.current;
    const workspace = form?.closest<HTMLElement>('.welcome');
    if (!form || !input) return minComposerInputHeight;
    const formHeight = form.getBoundingClientRect().height;
    const measuredInputHeight = input.getBoundingClientRect().height || minComposerInputHeight;
    const fixedHeight = Math.max(compactMode ? 52 : 71, formHeight - measuredInputHeight);
    const workspaceHeight = workspace?.getBoundingClientRect().height || window.innerHeight;
    // Keep at least one row of activity reachable when the draft grows in
    // a short window. The user can scroll the other queued items in place.
    const hasActivity = form.parentElement?.querySelector('.composer-rails:not(.composer-questions):not(:empty)');
    const formLimit = hasActivity ? Math.min(workspaceHeight * 0.5, workspaceHeight - 190) : workspaceHeight * 0.5;
    return Math.max(minComposerInputHeight, Math.floor(formLimit - fixedHeight));
  }, [compactMode, minComposerInputHeight]);

  const autoSizeInput = useCallback((contentHeight: number, layoutChanged: boolean) => {
    if (!layoutChanged) manualInputHeight.current = null;
    const maximum = maxInputHeight();
    setInputLimit(maximum);
    setInputHeight(clampComposerInputHeight(manualInputHeight.current ?? contentHeight, maximum, minComposerInputHeight));
  }, [maxInputHeight, minComposerInputHeight]);

  useComposerMetrics(textarea, editorDraft, autoSizeInput);

  useEffect(() => {
    const form = composer.current;
    const workspace = form?.closest<HTMLElement>('.welcome');
    if (!form || !workspace) return;
    // A stream update can render the toolbar without resizing the composer.
    // Keep the separator's range current without forcing layout during render.
    const observer = new ResizeObserver(() => {
      const maximum = maxInputHeight();
      setInputLimit(maximum);
      setInputHeight((current) => Math.min(current, maximum));
    });
    observer.observe(form);
    observer.observe(workspace);
    const activity = form.parentElement?.querySelector('.composer-rails:not(.composer-questions)');
    if (activity) observer.observe(activity);
    return () => observer.disconnect();
  }, [maxInputHeight]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (voiceAttempt.current) endVoiceAttempt(voiceAttempt.current, true);
      resizeCleanup.current?.();
      submittingRef.current = false;
      queueBusyRef.current = false;
      modelBusyRef.current = false;
      permissionBusyRef.current = false;
      forkingRef.current = false;
    };
  }, [endVoiceAttempt]);

  useLayoutEffect(() => {
    const attempt = voiceAttempt.current;
    if (attempt && (attempt.draftKey !== activeSessionDraftKey || attempt.sessionId !== runtime.sessionId || attempt.projectPath !== (runtime.project?.path ?? null))) endVoiceAttempt(attempt, true);
  }, [activeSessionDraftKey, runtime.project?.path, runtime.sessionId, endVoiceAttempt]);


  useEffect(() => {
    setSelectedCommandIndex(0);
  }, [commandContext?.start, commandQuery]);

  useEffect(() => {
    setSelectedAgentIndex(0);
  }, [mentionContext?.start, mentionQuery]);

  useEffect(() => {
    setSelectedFileIndex(0);
  }, [resourceTagContext?.start, resourceTagContext?.query]);

  useEffect(() => {
    if (!slashMenuOpen) return;
    const activeOption = slashList.current?.querySelector<HTMLElement>('[data-active="true"]');
    if (typeof activeOption?.scrollIntoView === 'function') activeOption.scrollIntoView({ block: 'nearest' });
  }, [activeCommandIndex, slashMenuOpen]);

  useEffect(() => {
    if (!mentionMenuOpen) return;
    const activeOption = agentList.current?.querySelector<HTMLElement>('[data-active="true"]');
    if (typeof activeOption?.scrollIntoView === 'function') activeOption.scrollIntoView({ block: 'nearest' });
  }, [activeAgentIndex, mentionMenuOpen]);

  useEffect(() => {
    if (!resourceMenuOpen) return;
    const activeOption = fileTagList.current?.querySelector<HTMLElement>('[data-active="true"]');
    if (typeof activeOption?.scrollIntoView === 'function') activeOption.scrollIntoView({ block: 'nearest' });
  }, [activeFileIndex, resourceMenuOpen]);

  const flushPromptOptimizationForSend = async () => {
    if (!optimizingPromptRef.current) return;
    const alreadyCancelling = promptOptimizationCancelled.current;
    promptOptimizationEpoch.current += 1;
    promptOptimizationCancelled.current = true;
    optimizingPromptRef.current = false;
    if (mounted.current) setOptimizingPrompt(false);
    if (alreadyCancelling) return;
    if (!getFateApiOptional() || typeof getFateApiOptional()?.abort !== 'function') return;
    try {
      await getFateApi().abort({ optimizationOnly: true });
    } catch {
      // Send still proceeds. Main also cancels leftover improvement on prompt().
    }
  };

  const submit = async (behavior: PromptInput['behavior']) => {
    if (voiceStateRef.current !== 'idle' || modelBusyRef.current) return;
    const runtimeNow = useRuntimeStore.getState().runtime;
    const originDraftKey = sessionDraftKey(runtimeNow.project?.path ?? null, runtimeNow.sessionId, runtimeNow.sessions);
    const submittedDraft = draftRef.current;
    const submittedDraftRevision = draftRevision.current;
    const submittedImages = imagesRef.current;
    const submittedImagesRevision = imagesRevision.current;
    const submittedBrowserAnnotationIds = [...browserAnnotationIdsRef.current];
    const submittedBrowserAnnotationsRevision = browserAnnotationsRevision.current;
    const submittedSessionReferences = [...sessionReferencesRef.current];
    const submittedSessionReferencesRevision = sessionReferencesRevision.current;
    const text = submittedDraft.trim()
      || (submittedSessionReferences.length > 0 ? 'Review the attached session reference.' : '')
      || (submittedBrowserAnnotationIds.length > 0 ? 'Address the attached browser annotations.' : '');
    if (isRetiredSubagentStop(text)) {
      setComposerError(retiredSubagentStopNotice);
      return;
    }
    if (/^\/login(?:\s+.*)?$/iu.test(text)) {
      if (optimizingPromptRef.current) await flushPromptOptimizationForSend();
      if (voiceAttempt.current) return;
      void openProviderLogin();
      updateDraft('');
      return;
    }
    const logout = /^\/logout\s+([^\s/]+)\s*$/iu.exec(text);
    if (logout && Boolean(getFateApiOptional())) {
      if (optimizingPromptRef.current) await flushPromptOptimizationForSend();
      if (voiceAttempt.current) return;
      updateDraft('');
      void getDesktopApi().logoutProvider(logout[1]!).then((state) => useRuntimeStore.getState().setRuntime(state)).catch((error: unknown) => {
        if (mounted.current) setComposerError(error instanceof Error ? error.message : 'The provider could not be signed out.');
      });
      return;
    }
    if (/^\/logout\s*$/iu.test(text)) {
      if (optimizingPromptRef.current) await flushPromptOptimizationForSend();
      if (voiceAttempt.current) return;
      setProviderLoginOpen(true);
      updateDraft('');
      return;
    }
    const commandWithoutAuth = runtimeNow.status === 'auth-required' && /^\/reload$/iu.test(text);
    if (runtimeNow.status === 'auth-required' && !commandWithoutAuth && text) {
      // Authentication never authorizes sending a draft. The user submits again once connected.
      void openProviderLogin();
      return;
    }
    if (!text || runtimeNow.status !== 'ready' && !commandWithoutAuth || submittingRef.current || !getFateApiOptional()) return;
    submittingRef.current = true;
    if (mounted.current) {
      setSubmitting(true);
      setComposerError(null);
    }
    const clearSubmittedDraft = () => {
      if (originDraftKey === null) return;
      const originDraft = sessionDrafts.current.get(originDraftKey);
      if (originDraft?.textRevision === submittedDraftRevision) {
        updateDraftForKey(originDraftKey, '');
        updateForkNoticeForKey(originDraftKey, null);
      }
      if (originDraft?.imagesRevision === submittedImagesRevision) {
        updateImagesForKey(originDraftKey, []);
      } else if (submittedImages.length > 0) {
        const submitted = new Set(submittedImages);
        updateImagesForKey(originDraftKey, (current) => {
          const remaining = current.filter((image) => !submitted.has(image));
          return remaining.length === current.length ? current : remaining;
        });
      }
      if (originDraft?.browserAnnotationsRevision === submittedBrowserAnnotationsRevision) {
        updateBrowserAnnotationsForKey(originDraftKey, []);
      } else if (submittedBrowserAnnotationIds.length > 0) {
        const submittedIds = new Set(submittedBrowserAnnotationIds);
        updateBrowserAnnotationsForKey(originDraftKey, (current) => current.filter((id) => !submittedIds.has(id)));
      }
      if ((originDraft?.sessionReferencesRevision ?? 0) === submittedSessionReferencesRevision) {
        updateSessionReferencesForKey(originDraftKey, []);
      } else if (submittedSessionReferences.length > 0) {
        const submitted = new Set(submittedSessionReferences.map((reference) => `${reference.projectPath}\u0000${reference.id}`));
        updateSessionReferencesForKey(originDraftKey, (current) => current.filter((reference) => !submitted.has(`${reference.projectPath}\u0000${reference.id}`)));
      }
    };
    try {
      if (optimizingPromptRef.current) await flushPromptOptimizationForSend();
      if (voiceAttempt.current) return;
      const promptImages = submittedImages.map(({ name, mimeType, data }) => ({ name, mimeType, data }));
      const browserAnnotationRefs = submittedBrowserAnnotationIds.map((id) => ({ id }));
      const promptSessionReferences = submittedSessionReferences.map(({ id, title, projectPath }) => ({ id, title, projectPath }));
      const learningKey = learningDraftKey(runtimeNow.project?.path, runtimeNow.sessionId);
      const learning = useLearningStore.getState().turns[learningKey];
      const messaging = sessionMessagingCommand(text);
      const messagingSource = messaging && runtimeNow.project?.path && runtimeNow.sessionId
        ? { projectPath: runtimeNow.project.path, sessionId: runtimeNow.sessionId } : undefined;
      if (messaging && (!messagingSource || !getDesktopApiOptional() || getDesktopConnectionState()?.kind === 'remote')) {
        throw new Error('Select the sender in the local desktop before changing messaging authorization.');
      }
      const startPersistence = Boolean(originDraftKey && sessionDrafts.current.get(originDraftKey)?.persistence
        && !hasOpenRun && !messaging && !/^\/(?!skill:)/iu.test(text));
      const acceptance = await getFateApi().prompt({
        text,
        behavior,
        ...(startPersistence ? { persistence: true } : {}),
        ...(messagingSource ? { messagingSource } : {}),
        ...(promptImages.length ? { images: promptImages } : {}),
        ...(browserAnnotationRefs.length ? { browserAnnotations: browserAnnotationRefs } : {}),
        ...(promptSessionReferences.length ? { sessionReferences: promptSessionReferences } : {}),
        ...(learning ? { learning } : {}),
      });
      if (!acceptance.accepted) return;
      if (startPersistence && originDraftKey) {
        const saved = sessionDrafts.current.get(originDraftKey);
        if (saved?.persistence) cacheSessionDraft(originDraftKey, { ...saved, persistence: false });
      }
      useLearningStore.getState().clearTurn(learningKey, learning);
      if (submittedBrowserAnnotationIds.length > 0 && typeof getDesktopApiOptional()?.dismissBrowserAnnotations === 'function') {
        try {
          await getDesktopApi().dismissBrowserAnnotations(submittedBrowserAnnotationIds);
        } catch (error) {
          useBrowserStore.getState().setError(error instanceof Error ? error.message : 'Sent browser annotations could not be cleared.');
        }
      }
      clearSubmittedDraft();
    } catch (error) {
      // A stale browser annotation id must never poison every later send.
      // Main reports exactly which ids it can no longer resolve; drop them
      // from the draft so the next attempt goes through, and tell the user.
      const stale = error instanceof Error ? staleBrowserAnnotationIds(error.message) : null;
      if (stale && originDraftKey !== null) {
        const staleIds = new Set(stale);
        updateBrowserAnnotationsForKey(originDraftKey, (current) => current.filter((id) => !staleIds.has(id)));
      }
      if (mounted.current && activeDraftKey.current === originDraftKey) {
        setComposerError(error instanceof Error ? error.message : 'Pi could not accept this message.');
      }
    } finally {
      submittingRef.current = false;
      if (mounted.current) setSubmitting(false);
    }
  };

  const stopActiveRun = async () => {
    const runtimeNow = useRuntimeStore.getState().runtime;
    const runNow = sessionRun(usePersistenceStore.getState().run, runtimeNow);
    if (runtimeNow.sessionId !== runtime.sessionId || runtimeNow.project?.path !== runtime.project?.path
      || runNow?.id !== activeRunState?.id) return;
    const cancellableRun = runNow && isPersisting(runNow.status);
    if (
      runtimeNow.status !== 'ready'
      || (!runtimeNow.streaming && !runtimeNow.activeSessionRunning && !cancellableRun && !hasStoppableChildWork(runtimeNow))
      || !getFateApiOptional()
    ) return;
    try {
      if (cancellableRun && typeof getFateApiOptional()?.controlPersistence === 'function') {
        const setActiveRun = captureRunUpdate();
        const next = await getFateApi().controlPersistence({ runId: runNow.id, action: 'cancel', reason: 'Cancelled from the composer stop button.' });
        if (mounted.current) setActiveRun(next);
      } else {
        await getFateApi().abort();
      }
    } catch (error) {
      if (mounted.current) setComposerError(error instanceof Error ? error.message : 'Pi could not be stopped.');
    }
  };

  const selectSlashCommand = (command: SlashCommand) => {
    if (!commandContext) return;
    const replaceStart = commandContext.commandPosition ? 0 : commandContext.start;
    const before = editorDraft.slice(0, replaceStart);
    const after = editorDraft.slice(commandContext.end);
    const commandText = `/${command.name}`;
    const trailingSpace = after.length === 0 || !/^\s/u.test(after) ? ' ' : '';
    const insertion = `${commandText}${trailingSpace}`;
    const nextDraft = `${before}${insertion}${after}`;
    const nextCaret = before.length + insertion.length;
    pendingDraftSelection.current = {
      key: activeDraftKey.current,
      text: nextDraft,
      start: nextCaret,
      end: nextCaret,
      scrollTop: Math.max(0, textarea.current?.scrollTop ?? 0),
      focus: true,
    };
    updateDraft(nextDraft);
    setCaretPosition(nextCaret);
    setSlashDismissed(true);
  };

  const selectAgentMention = (agent: NonNullable<typeof selectedAgent>) => {
    if (!mentionContext) return;
    const before = editorDraft.slice(0, mentionContext.start);
    const after = editorDraft.slice(mentionContext.end);
    const nextDraft = `${before}${after}`;
    const nextCaret = before.length;
    pendingDraftSelection.current = {
      key: activeDraftKey.current,
      text: nextDraft,
      start: nextCaret,
      end: nextCaret,
      scrollTop: Math.max(0, textarea.current?.scrollTop ?? 0),
      focus: true,
    };
    updateDraft(nextDraft);
    setCaretPosition(nextCaret);
    setLiveAgentTarget(agent);
    setLiveAgentDelivery('queue');
    setMentionDismissed(true);
  };

  const selectFileTag = (entry: NonNullable<typeof selectedFile>) => {
    if (!resourceTagContext) return;
    const before = editorDraft.slice(0, resourceTagContext.start);
    const after = editorDraft.slice(resourceTagContext.end);
    const insertion = `${fileTagText(entry.path)}${after.length === 0 || !/^\s/u.test(after) ? ' ' : ''}`;
    const nextDraft = `${before}${insertion}${after}`;
    const nextCaret = before.length + insertion.length;
    pendingDraftSelection.current = { key: activeDraftKey.current, text: nextDraft, start: nextCaret, end: nextCaret, scrollTop: Math.max(0, textarea.current?.scrollTop ?? 0), focus: true };
    updateDraft(nextDraft);
    setCaretPosition(nextCaret);
    setFileTagDismissed(true);
  };

  const sendLiveAgentMessage = async () => {
    if (voiceStateRef.current !== 'idle') return;
    const target = liveAgentTarget;
    const originDraftKey = activeDraftKey.current;
    const submittedDraftRevision = draftRevision.current;
    const message = draftRef.current.trim();
    if (!target || !message || liveAgentBusy || !getFateApiOptional()) return;
    if (isRetiredSubagentStop(message)) {
      setComposerError(retiredSubagentStopNotice);
      return;
    }
    if (images.length || browserAnnotationIds.length || sessionReferences.length) {
      setComposerError('Saved-session messages are text only. Remove attachments, or clear the saved session target to send them here.');
      return;
    }
    const steerActiveTurn = target.active && liveAgentDelivery === 'steer';
    const maximum = target.active ? 20_000 : 200_000;
    if (new TextEncoder().encode(message).byteLength > maximum) {
      setComposerError(`Messages to ~${target.handle} are limited to ${maximum.toLocaleString()} bytes.`);
      return;
    }
    setLiveAgentBusy(true);
    setComposerError(null);
    const origin = useRuntimeStore.getState().runtime;
    try {
      if (optimizingPromptRef.current) await flushPromptOptimizationForSend();
      if (voiceAttempt.current) return;
      const api = getFateApiOptional();
      const beforeSend = useRuntimeStore.getState().runtime;
      if (activeDraftKey.current !== originDraftKey || beforeSend.project?.path !== origin.project?.path || beforeSend.sessionId !== origin.sessionId) {
        throw new Error('The originating conversation changed. No message was sent.');
      }
      if (!getDesktopApiOptional() || !api || typeof api.sendSessionMessage !== 'function') throw new Error('Direct saved-session messages require the local desktop.');
      const state = await api.sendSessionMessage({ sessionId: target.id, text: message, behavior: steerActiveTurn ? 'steer' : 'followUp' });
      const current = useRuntimeStore.getState().runtime;
      const selectionIsOrigin = current.sessionId === origin.sessionId && current.project?.path === origin.project?.path;
      const resultIsCurrent = current.sessionId === state.sessionId && current.project?.path === state.project?.path;
      if (selectionIsOrigin || resultIsCurrent) useRuntimeStore.getState().setRuntime(state);
      if (originDraftKey !== null && sessionDrafts.current.get(originDraftKey)?.textRevision === submittedDraftRevision) {
        updateDraftForKey(originDraftKey, '');
      }
      if (mounted.current && activeDraftKey.current === originDraftKey) setLiveAgentTarget((current) => current === target ? null : current);
      showToast({ kind: 'success', title: 'Message delivered', message: `Sent to ~${target.handle}${steerActiveTurn ? ' in its active turn.' : '.'}` });
    } catch (error) {
      if (mounted.current && activeDraftKey.current === originDraftKey) setComposerError(error instanceof Error ? error.message : `Could not send to ~${target.handle}.`);
    } finally {
      if (mounted.current) setLiveAgentBusy(false);
    }
  };

  const attachSessionReference = (reference: SessionReferenceAttachment) => {
    if (!connected || !reference.projectPath) return;
    if (reference.id === runtime.sessionId && reference.projectPath === runtime.project?.path) {
      setComposerError('The current session is already in context. Choose a different session.');
      return;
    }
    if (sessionReferencesRef.current.some((current) => current.id === reference.id && current.projectPath === reference.projectPath)) {
      setAttachMenuOpen(false);
      textarea.current?.focus({ preventScroll: true });
      return;
    }
    if (sessionReferencesRef.current.length >= 8) {
      setComposerError('You can attach up to eight sessions to one message.');
      return;
    }
    updateSessionReferences((current) => [...current, reference]);
    setComposerError(null);
    setAttachMenuOpen(false);
    textarea.current?.focus({ preventScroll: true });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    const modifierPressed = event.metaKey || event.ctrlKey;
    if (modifierPressed && !event.altKey) {
      const key = event.key.toLowerCase();
      const direction = key === 'z' ? event.shiftKey ? 'redo' : 'undo' : key === 'y' && !event.shiftKey ? 'redo' : null;
      if (direction && restoreDraftHistory(direction)) {
        event.preventDefault();
        return;
      }
    }
    const shouldSend = sendMessageWithModifier
      ? modifierPressed
      : !event.shiftKey && !event.altKey;
    if (event.key === 'Enter' && shouldSend && voiceStateRef.current !== 'idle') {
      event.preventDefault();
      return;
    }
    if (event.key === 'Enter' && shouldSend && liveAgentTarget) {
      event.preventDefault();
      void sendLiveAgentMessage();
      return;
    }
    if (mentionMenuOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const offset = event.key === 'ArrowDown' ? 1 : -1;
        setSelectedAgentIndex((current) => (current + offset + agentSuggestions.length) % agentSuggestions.length);
        return;
      }
      if ((event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.shiftKey) || event.key === 'Tab') {
        if (selectedAgent) {
          event.preventDefault();
          selectAgentMention(selectedAgent);
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setMentionDismissed(true);
        return;
      }
    }
    if (resourceMenuOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const offset = event.key === 'ArrowDown' ? 1 : -1;
        setSelectedFileIndex((current) => (current + offset + resourceSuggestions.length) % resourceSuggestions.length);
        return;
      }
      if ((event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.shiftKey) || event.key === 'Tab') {
        if (selectedFile) { event.preventDefault(); selectFileTag(selectedFile); }
        return;
      }
      if (event.key === 'Escape') { event.preventDefault(); setFileTagDismissed(true); return; }
    }
    if (slashMenuOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (commandSuggestions.length > 0) {
          const offset = event.key === 'ArrowDown' ? 1 : -1;
          setSelectedCommandIndex((current) => (current + offset + commandSuggestions.length) % commandSuggestions.length);
        }
        return;
      }
      if ((event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.shiftKey) || event.key === 'Tab') {
        if (selectedCommand) {
          event.preventDefault();
          selectSlashCommand(selectedCommand);
        }
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setSlashDismissed(true);
        return;
      }
    }
    // Unhandled Enter is dispatched by the shared ComposerPresentation entry.
  };

  const startComposerResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !textarea.current) return;
    event.preventDefault();
    resizeCleanup.current?.();
    const startY = event.clientY;
    const startHeight = textarea.current.getBoundingClientRect().height || inputHeight;
    const maximum = maxInputHeight();
    const onMove = (moveEvent: globalThis.PointerEvent) => {
      const height = Math.min(maximum, Math.max(minComposerInputHeight, Math.round(startHeight + startY - moveEvent.clientY)));
      manualInputHeight.current = height;
      setInputHeight(height);
    };
    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      document.body.classList.remove('is-resizing-composer');
      resizeCleanup.current = null;
    };
    resizeCleanup.current = finish;
    document.body.classList.add('is-resizing-composer');
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish, { once: true });
    window.addEventListener('pointercancel', finish, { once: true });
  };

  const resizeComposerWithKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    let next: number | null = null;
    if (event.key === 'ArrowUp') next = inputHeight + COMPOSER_RESIZE_STEP;
    else if (event.key === 'ArrowDown') next = inputHeight - COMPOSER_RESIZE_STEP;
    else if (event.key === 'Home') next = minComposerInputHeight;
    else if (event.key === 'End') next = Infinity;
    if (next === null) return;
    event.preventDefault();
    const maximum = maxInputHeight();
    setInputLimit(maximum);
    const height = Math.min(maximum, Math.max(minComposerInputHeight, next));
    manualInputHeight.current = height;
    setInputHeight(height);
  };

  const startResourceTag = () => {
    const input = textarea.current;
    if (!input) return;
    const currentDraft = draftRef.current;
    const start = Math.min(currentDraft.length, input.selectionStart);
    const end = Math.min(currentDraft.length, Math.max(start, input.selectionEnd));
    const leadingSpace = start > 0 && !/\s/u.test(currentDraft[start - 1] ?? '') ? ' ' : '';
    const trailingSpace = end < currentDraft.length && !/\s/u.test(currentDraft[end] ?? '') ? ' ' : '';
    const insertion = `${leadingSpace}#${trailingSpace}`;
    const nextDraft = `${currentDraft.slice(0, start)}${insertion}${currentDraft.slice(end)}`;
    const nextCaret = start + leadingSpace.length + 1;
    pendingDraftSelection.current = { key: activeDraftKey.current, text: nextDraft, start: nextCaret, end: nextCaret, scrollTop: Math.max(0, input.scrollTop), focus: true };
    updateDraft(nextDraft);
    setCaretPosition(nextCaret);
    setFileTagDismissed(false);
  };

  const addImageFiles = useCallback((incoming: readonly File[]) => {
    if (!imageCapable) {
      setComposerError('The model selected for the next message does not support image attachments.');
      return;
    }
    const targetKey = activeDraftKey.current;
    if (targetKey === null) return;
    const currentImages = sessionDrafts.current.get(targetKey)?.images ?? imagesRef.current;
    const targetIsActive = () => mounted.current && activeDraftKey.current === targetKey;
    const files = [...incoming].slice(0, Math.max(0, 4 - currentImages.length));
    let pendingBytes = 0;
    const existingBytes = currentImages.reduce((total, image) => total + image.bytes, 0);
    for (const file of files) {
      if (
        !supportedImageTypes.has(file.type as Attachment['mimeType'])
        || file.size > MAX_ATTACHMENT_BYTES
        || existingBytes + pendingBytes + file.size > MAX_TOTAL_ATTACHMENT_BYTES
      ) {
        setComposerError(`${file.name || 'Image'} exceeds the supported type, 10 MB per-image, or 15 MB combined limit.`);
        continue;
      }
      pendingBytes += file.size;
      const reader = new FileReader();
      reader.onload = () => {
        void (async () => {
          if (!mounted.current) return;
          let pixels = 0;
          if (typeof createImageBitmap === 'function') {
            try {
              const bitmap = await createImageBitmap(file);
              if (!mounted.current) { bitmap.close(); return; }
              pixels = bitmap.width * bitmap.height;
              const invalid = bitmap.width > MAX_ATTACHMENT_DIMENSION
                || bitmap.height > MAX_ATTACHMENT_DIMENSION
                || pixels > MAX_TOTAL_ATTACHMENT_PIXELS;
              bitmap.close();
              if (invalid) {
                if (targetIsActive()) setComposerError(`${file.name || 'Image'} exceeds the 8,192-pixel side or 24-megapixel limit.`);
                return;
              }
            } catch {
              if (targetIsActive()) setComposerError(`${file.name || 'Image'} could not be decoded safely.`);
              return;
            }
          }
          if (!mounted.current) return;
          const result = typeof reader.result === 'string' ? reader.result : '';
          const data = result.slice(result.indexOf(',') + 1);
          const sourceName = file.name || `pasted-image.${file.type.split('/')[1] ?? 'png'}`;
          updateImagesForKey(targetKey, (current) => {
            const totalBytes = current.reduce((total, image) => total + image.bytes, 0);
            const totalPixels = current.reduce((total, image) => total + image.pixels, 0);
            if (current.length >= 4 || totalBytes + file.size > MAX_TOTAL_ATTACHMENT_BYTES || totalPixels + pixels > MAX_TOTAL_ATTACHMENT_PIXELS) {
              queueMicrotask(() => { if (targetIsActive()) setComposerError('Image attachments exceed the combined size or pixel budget.'); });
              return current;
            }
            const name = uniqueAttachmentName(sourceName, current.map((image) => image.name));
            return [...current, { name, mimeType: file.type as Attachment['mimeType'], data, bytes: file.size, pixels }];
          });
        })();
      };
      reader.onerror = () => { if (targetIsActive()) setComposerError(`Could not read ${file.name || 'that image'}.`); };
      reader.readAsDataURL(file);
    }
  }, [imageCapable, updateImagesForKey]);

  const attachImages = (event: ChangeEvent<HTMLInputElement>) => {
    addImageFiles([...(event.target.files ?? [])]);
    event.target.value = '';
  };

  const pasteImages = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files].filter((file) => file.type.startsWith('image/'));
    if (files.length === 0) return;
    event.preventDefault();
    addImageFiles(files);
  };

  useEffect(() => {
    const workspace = document.querySelector<HTMLElement>('.workspace');
    if (!workspace) return;
    let depth = 0;
    const containsImages = (transfer: DataTransfer | null) => Boolean(transfer && [...transfer.items].some((item) => item.kind === 'file' && item.type.startsWith('image/')));
    const showDropTarget = (show: boolean) => workspace.classList.toggle('workspace--image-drag', show);
    const onDragEnter = (event: DragEvent) => {
      if (!containsImages(event.dataTransfer) || !workspace.contains(event.target as Node)) return;
      event.preventDefault();
      depth += 1;
      showDropTarget(true);
    };
    const onDragOver = (event: DragEvent) => {
      if (!containsImages(event.dataTransfer) || !workspace.contains(event.target as Node)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    };
    const onDragLeave = (event: DragEvent) => {
      if (!workspace.contains(event.target as Node)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) showDropTarget(false);
    };
    const onDrop = (event: DragEvent) => {
      if (!workspace.contains(event.target as Node)) return;
      const files = [...(event.dataTransfer?.files ?? [])].filter((file) => file.type.startsWith('image/'));
      if (files.length === 0) return;
      event.preventDefault();
      depth = 0;
      showDropTarget(false);
      addImageFiles(files);
      textarea.current?.focus();
    };
    const onWorkspacePaste = (event: globalThis.ClipboardEvent) => {
      if (!workspace.contains(event.target as Node) || event.target === textarea.current) return;
      const files = [...(event.clipboardData?.files ?? [])].filter((file) => file.type.startsWith('image/'));
      if (files.length === 0) return;
      event.preventDefault();
      addImageFiles(files);
      textarea.current?.focus();
    };
    document.addEventListener('dragenter', onDragEnter);
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('dragleave', onDragLeave);
    document.addEventListener('drop', onDrop);
    document.addEventListener('paste', onWorkspacePaste);
    return () => {
      showDropTarget(false);
      document.removeEventListener('dragenter', onDragEnter);
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('dragleave', onDragLeave);
      document.removeEventListener('drop', onDrop);
      document.removeEventListener('paste', onWorkspacePaste);
    };
  }, [addImageFiles]);

  const startLiveRecording = async (attempt: VoiceAttempt) => {
    let feedQueue: VoiceStreamFeedQueue | null = null;
    try {
      if (typeof getDesktopApiOptional()?.startSpeechStream !== 'function') throw new Error('Restart Fate UI to activate live transcription.');
      await getDesktopApi().startSpeechStream(speech.modelId, speech.language === 'auto' ? undefined : speech.language, speech.finalAccuracyPass, attempt.id);
      if (!isCurrentVoiceAttempt(attempt)) {
        void getDesktopApiOptional()?.cancelSpeechStream?.(attempt.id).catch(() => undefined);
        return;
      }
      feedQueue = new VoiceStreamFeedQueue(
        (audio) => getDesktopApi().feedSpeechStream(audio, attempt.id),
        (error) => {
          if (!isCurrentVoiceAttempt(attempt)) return;
          feedQueue?.cancel();
          setComposerError(error instanceof Error ? error.message : 'Live transcription failed.');
          endVoiceAttempt(attempt, true);
        },
        undefined,
        (seconds: number) => {
          if (!isCurrentVoiceAttempt(attempt)) return;
          attempt.rendererLag = seconds >= VOICE_LAG_WARN_SECONDS;
          setVoiceLag(attempt.rendererLag || attempt.backendLag);
        },
      );
      const controller = await startVoiceStream(speech.inputDeviceId, STREAM_CHUNK_SAMPLES, (pcm) => {
        // stop() flushes the final partial worklet chunk while state is
        // "transcribing". The queue itself rejects data after cancellation.
        if (!isCurrentVoiceAttempt(attempt)) return;
        feedQueue?.push(pcm);
      });
      if (!isCurrentVoiceAttempt(attempt)) {
        feedQueue.cancel();
        void Promise.resolve(controller.stop()).catch(() => undefined);
        return;
      }
      const timeout = window.setTimeout(() => {
        if (isCurrentVoiceAttempt(attempt)) void stopLiveRecording(attempt);
      }, MAX_VOICE_DURATION_MS);
      liveRecording.current = { controller, feedQueue, attempt, timeout, stopping: false, stopDone: false, finalSeen: false };
      updateVoiceState('recording');
    } catch (error) {
      feedQueue?.cancel();
      if (isCurrentVoiceAttempt(attempt)) {
        setComposerError(error instanceof Error ? error.message : 'Could not start live transcription.');
        endVoiceAttempt(attempt, true);
      }
    }
  };

  const stopLiveRecording = useCallback(async (attempt: VoiceAttempt) => {
    const recording = liveRecording.current;
    if (recording?.attempt !== attempt || recording.stopping) return;
    recording.stopping = true;
    window.clearTimeout(recording.timeout);
    updateVoiceState('transcribing');
    try {
      await recording.controller.stop();
      if (!isCurrentVoiceAttempt(attempt)) return;
      await recording.feedQueue.closeAndDrain();
      if (!isCurrentVoiceAttempt(attempt)) return;
      await getDesktopApi().stopSpeechStream(attempt.id);
      if (!isCurrentVoiceAttempt(attempt)) return;
      recording.stopDone = true;
      if (recording.finalSeen) endVoiceAttempt(attempt);
      else {
        const missingFinal = () => {
          if (!isCurrentVoiceAttempt(attempt)) return;
          setComposerError('The final transcript did not arrive. Review the captured words before sending.');
          endVoiceAttempt(attempt);
        };
        if (typeof getDesktopApiOptional()?.onSpeechStreamUpdate === 'function') recording.timeout = window.setTimeout(missingFinal, FINAL_UPDATE_GRACE_MS);
        else missingFinal();
      }
    } catch (error) {
      if (!isCurrentVoiceAttempt(attempt)) return;
      setComposerError(error instanceof Error ? error.message : 'Live transcription could not finish capturing the microphone audio.');
      endVoiceAttempt(attempt, true);
    }
  }, [isCurrentVoiceAttempt, updateVoiceState, endVoiceAttempt]);

  const finishVoiceRecording = async (recording: ActiveRecording) => {
    window.clearTimeout(recording.timeout);
    recording.stream.getTracks().forEach((track) => track.stop());
    if (activeRecording.current === recording) activeRecording.current = null;
    const targetSelectionIsCurrent = () => {
      const current = useRuntimeStore.getState().runtime;
      return current.sessionId === recording.attempt.sessionId
        && (current.project?.path ?? null) === recording.attempt.projectPath;
    };
    if (recording.cancelled || !isCurrentVoiceAttempt(recording.attempt)) {
      recording.chunks.length = 0;
      return;
    }
    if (!targetSelectionIsCurrent()) {
      recording.chunks.length = 0;
      endVoiceAttempt(recording.attempt, true);
      return;
    }
    updateVoiceState('transcribing');
    try {
      const blob = new Blob(recording.chunks, { type: recording.chunks[0]?.type || recording.recorder.mimeType });
      recording.chunks.length = 0;
      if (blob.size === 0) throw new Error('The microphone did not capture any audio.');
      const context = new AudioContext();
      let decoded: AudioBuffer;
      try {
        const encoded = await blob.arrayBuffer();
        if (!isCurrentVoiceAttempt(recording.attempt)) return;
        decoded = await context.decodeAudioData(encoded);
      } finally {
        await context.close();
      }
      if (!isCurrentVoiceAttempt(recording.attempt)) return;
      if (decoded.duration > MAX_VOICE_DURATION_MS / 1_000 + 1) throw new Error('Voice recordings are limited to three minutes.');
      const pcm = await resampleVoiceAudioOptimized(decoded);
      if (!isCurrentVoiceAttempt(recording.attempt) || !targetSelectionIsCurrent()) return;
      const spoken = trimSpeechPcm(pcm);
      if (spoken.length === 0) throw new Error('No speech was detected. Try again closer to the microphone.');
      const audio = spoken.buffer.slice(spoken.byteOffset, spoken.byteOffset + spoken.byteLength) as ArrayBuffer;
      if (!getFateApiOptional() || typeof getDesktopApiOptional()?.transcribeSpeech !== 'function') throw new Error('Voice transcription is unavailable.');
      const result = await getDesktopApi().transcribeSpeech(speech.modelId, audio, speech.language === 'auto' ? undefined : speech.language, recording.attempt.id);
      if (recording.cancelled || !isCurrentVoiceAttempt(recording.attempt) || !targetSelectionIsCurrent()) return;
      if (!result.text.trim()) throw new Error('The voice model returned no text. Try speaking a bit longer, then stop.');
      applyVoiceText(recording.attempt, result.text);
    } catch (error) {
      if (!recording.cancelled && isCurrentVoiceAttempt(recording.attempt)) {
        setComposerError(error instanceof Error ? error.message : 'Voice transcription failed.');
      }
    } finally {
      endVoiceAttempt(recording.attempt);
    }
  };

  const stopVoiceRecording = () => {
    if (liveRecording.current) { void stopLiveRecording(liveRecording.current.attempt); return; }
    const recording = activeRecording.current;
    if (!recording || recording.recorder.state === 'inactive') return;
    updateVoiceState('transcribing');
    recording.recorder.stop();
  };

  const startVoiceRecording = async (hotkey = false) => {
    const runtimeNow = useRuntimeStore.getState().runtime;
    if (!hasCapability('microphone') || !speech.enabled || speechDownload || voiceAttempt.current || runtimeNow.status !== 'ready' || !getFateApiOptional()
      || submittingRef.current || liveAgentBusy || optimizingPromptRef.current) return;
    const input = textarea.current;
    const start = input?.selectionStart ?? draftRef.current.length;
    const attempt: VoiceAttempt = {
      id: crypto.randomUUID(), live: isLiveModel, hotkey, draftKey: activeDraftKey.current,
      sessionId: runtimeNow.sessionId, projectPath: runtimeNow.project?.path ?? null,
      range: new VoiceDraftRange(draftRef.current, start, input?.selectionEnd ?? start), rendererLag: false, backendLag: false,
    };
    voiceAttempt.current = attempt;
    updateVoiceState('preparing');
    setComposerError(null);
    let acquiredStream: MediaStream | null = null;
    try {
      validateSpeechModelLanguage(speech.modelId, speech.language);
      const desktop = getDesktopApi();
      await desktop.claimSpeechAttempt?.(attempt.id);
      if (!isCurrentVoiceAttempt(attempt)) {
        void desktop.releaseSpeechAttempt?.(attempt.id).catch(() => undefined);
        return;
      }
      if (!attempt.live && (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined')) throw new Error('Microphone recording is not supported on this system.');
      if (typeof getDesktopApiOptional()?.ensureSpeechModel !== 'function') throw new Error('Restart Fate UI to activate voice model preparation.');
      // Paint the pressed state before native/filesystem work without delaying by an arbitrary timeout.
      await afterNextPaint();
      if (!isCurrentVoiceAttempt(attempt)) return;
      updateVoiceState('downloading');
      await getDesktopApi().ensureSpeechModel(speech.modelId);
      if (!isCurrentVoiceAttempt(attempt)) return;
      updateVoiceState('preparing');
      if (attempt.live) return await startLiveRecording(attempt);
      // Keep the device's native format so capture does not reconfigure shared audio hardware.
      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        ...(speech.inputDeviceId ? { deviceId: { exact: speech.inputDeviceId } } : {}),
      };
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
      } catch (error) {
        if (!isCurrentVoiceAttempt(attempt)) throw error;
        if (!speech.inputDeviceId || !(error instanceof DOMException) || !['NotFoundError', 'OverconstrainedError'].includes(error.name)) throw error;
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
        if (isCurrentVoiceAttempt(attempt)) {
          showToast({
            kind: 'warning',
            title: 'Using the system microphone',
            message: 'The selected microphone is unavailable, so this recording uses the system default.',
          });
        }
      }
      acquiredStream = stream;
      if (!isCurrentVoiceAttempt(attempt)) {
        stream.getTracks().forEach((track) => track.stop());
        acquiredStream = null;
        return;
      }
      const recorder = new MediaRecorder(stream);
      const recording: ActiveRecording = { recorder, stream, chunks: [], timeout: 0, cancelled: false, attempt };
      recorder.addEventListener('dataavailable', (event) => {
        if (!recording.cancelled && isCurrentVoiceAttempt(attempt) && event.data.size > 0) recording.chunks.push(event.data);
      });
      recorder.addEventListener('stop', () => { void finishVoiceRecording(recording); }, { once: true });
      recorder.addEventListener('error', () => {
        if (recording.cancelled) return;
        recording.cancelled = true;
        window.clearTimeout(recording.timeout);
        recording.chunks.length = 0;
        recording.stream.getTracks().forEach((track) => track.stop());
        if (activeRecording.current === recording) activeRecording.current = null;
        if (isCurrentVoiceAttempt(attempt)) {
          setComposerError('The microphone stopped unexpectedly.');
          endVoiceAttempt(attempt, true);
        }
      }, { once: true });
      recording.timeout = window.setTimeout(() => {
        if (isCurrentVoiceAttempt(attempt) && recorder.state !== 'inactive') recorder.stop();
      }, MAX_VOICE_DURATION_MS);
      activeRecording.current = recording;
      recorder.start(1_000);
      acquiredStream = null;
      updateVoiceState('recording');
    } catch (error) {
      acquiredStream?.getTracks().forEach((track) => track.stop());
      const recording = activeRecording.current;
      if (recording?.attempt === attempt) {
        recording.cancelled = true;
        window.clearTimeout(recording.timeout);
        recording.stream.getTracks().forEach((track) => track.stop());
        recording.chunks.length = 0;
        activeRecording.current = null;
      }
      if (isCurrentVoiceAttempt(attempt)) {
        setComposerError(error instanceof Error ? error.message : 'Could not start voice transcription.');
        endVoiceAttempt(attempt, true);
      }
    }
  };

  useEffect(() => {
    if (!hasCapability('microphone') || typeof getDesktopApiOptional()?.onSpeechStreamUpdate !== 'function') return;
    return getDesktopApi().onSpeechStreamUpdate((update: SpeechStreamUpdate) => {
      const attempt = voiceAttempt.current;
      if (!attempt?.live || update.attemptId !== attempt.id) return;
      if (update.state !== 'cancelled') applyVoiceText(attempt, update.committed);
      if (update.state === 'active') {
        attempt.backendLag = (update.backlogSeconds ?? 0) >= VOICE_LAG_WARN_SECONDS;
        setVoiceLag(attempt.rendererLag || attempt.backendLag);
      } else if (update.state === 'finalizing') {
        void stopLiveRecording(attempt);
      } else if (update.state === 'error') {
        setComposerError(update.error ?? 'Live transcription failed.');
        endVoiceAttempt(attempt, true);
      } else if (update.state === 'cancelled') {
        endVoiceAttempt(attempt);
      } else if (update.state === 'final') {
        const recording = liveRecording.current;
        if (!recording?.stopping || recording.stopDone) endVoiceAttempt(attempt);
        else recording.finalSeen = true;
      }
    });
  }, [applyVoiceText, endVoiceAttempt, stopLiveRecording]);

  const hotkeyActions = useRef({ startVoiceRecording, stopVoiceRecording });
  useLayoutEffect(() => { hotkeyActions.current = { startVoiceRecording, stopVoiceRecording }; });
  useEffect(() => {
    if (!hasCapability('hotkeys') || !hasCapability('microphone') || typeof getDesktopApiOptional()?.onVoiceHotkey !== 'function') return;
    return getDesktopApi().onVoiceHotkey((event) => {
      if (event.source !== 'hotkey') return;
      const attempt = voiceAttempt.current;
      if (!attempt) {
        if (event.action !== 'stop') void hotkeyActions.current.startVoiceRecording(true);
      } else if (event.action === 'toggle' || event.action === 'stop' && attempt.hotkey) {
        if (voiceStateRef.current === 'recording') hotkeyActions.current.stopVoiceRecording();
        else if (voiceStateRef.current === 'preparing' || voiceStateRef.current === 'downloading') endVoiceAttempt(attempt, true);
      }
    });
  }, [endVoiceAttempt]);

  const restoreQueueEdit = (key: string, learningKey: string, edit: QueuedMessage) => {
    const current = sessionDrafts.current.get(key) ?? emptySessionDraft();
    const remaining = (current.unsentEdits ?? []).filter((item) => item.id !== edit.id);
    // The host has removed this message. Keep it separate if the user started
    // another draft while the request was in flight, including after a remount.
    if (current.text.trim() || current.images.length || current.browserAnnotationIds.length || current.sessionReferences.length) {
      cacheSessionDraft(key, { ...current, unsentEdits: [...remaining, edit] });
      return;
    }
    if (edit.learning) useLearningStore.getState().setTurn(learningKey, edit.learning);
    const end = edit.text.length;
    if (mounted.current && activeDraftKey.current === key) {
      const focus = document.activeElement === document.body || document.activeElement === textarea.current
        || document.activeElement?.classList.contains('queued-message-edit');
      pendingDraftSelection.current = { key, text: edit.text, start: end, end, scrollTop: 0, focus: Boolean(focus) };
    }
    cacheSessionDraft(key, {
      ...current, unsentEdits: remaining, text: edit.text, textRevision: current.textRevision + 1,
      selectionStart: end, selectionEnd: end, selectionDirection: 'none', scrollTop: 0,
      images: (edit.images ?? []).map((image) => ({ ...image, bytes: Math.floor(image.data.length * 3 / 4), pixels: 0 })),
      imagesRevision: current.imagesRevision + 1,
      browserAnnotationIds: (edit.browserAnnotations ?? []).map(({ id }) => id),
      browserAnnotationsRevision: current.browserAnnotationsRevision + 1,
      sessionReferences: (edit.sessionReferences ?? []).map((reference) => ({ ...reference })),
      sessionReferencesRevision: current.sessionReferencesRevision + 1,
    });
  };
  const mutateQueuedMessage = async (id: string, action: QueueMutationInput['action']) => {
    if (!getFateApiOptional() || queueBusyRef.current) return;
    if (action === 'edit' && (draftRef.current.trim() || imagesRef.current.length > 0 || browserAnnotationIdsRef.current.length > 0 || sessionReferencesRef.current.length > 0)) {
      setComposerError('Finish or clear the current draft and attachments before editing a queued message.');
      textarea.current?.focus({ preventScroll: true });
      return;
    }
    const originKey = activeDraftKey.current;
    const originRuntime = useRuntimeStore.getState().runtime;
    const originSessionId = originRuntime.sessionId;
    const originProjectPath = originRuntime.project?.path;
    if (originKey === null || originKey !== sessionDraftKey(originProjectPath ?? null, originSessionId, originRuntime.sessions)) return;
    const learningKey = learningDraftKey(originProjectPath, originSessionId);
    const local = sessionDrafts.current.get(originKey);
    const edit = local?.unsentEdits?.find((item) => item.id === id);
    if (local && edit) {
      if (action === 'edit') restoreQueueEdit(originKey, learningKey, edit);
      if (action === 'cancel') cacheSessionDraft(originKey, { ...local, unsentEdits: (local.unsentEdits ?? []).filter((item) => item !== edit) });
      setComposerError(null);
      return;
    }
    if (typeof getFateApiOptional()?.mutateQueuedMessage !== 'function') {
      setComposerError('Restart Fate UI to edit queued messages.');
      return;
    }
    queueBusyRef.current = true;
    setQueueBusyId(id);
    setComposerError(null);
    try {
      const result = await getFateApi().mutateQueuedMessage({ id, action });
      const current = useRuntimeStore.getState().runtime;
      const selectionIsOrigin = current.sessionId === originSessionId && current.project?.path === originProjectPath;
      const resultIsCurrent = current.sessionId === result.state.sessionId && current.project?.path === result.state.project?.path;
      if (selectionIsOrigin && resultIsCurrent) useRuntimeStore.getState().setRuntime(result.state);
      if (result.restored) restoreQueueEdit(originKey, learningKey, {
        id, behavior: 'followUp', createdAt: Date.now(), ...result.restored,
      });
    } catch (error) {
      if (mounted.current && activeDraftKey.current === originKey) setComposerError(error instanceof Error ? error.message : 'The queued message could not be changed.');
    } finally {
      queueBusyRef.current = false;
      if (mounted.current) setQueueBusyId(null);
    }
  };

  const cancelOptimizePrompt = async () => {
    if (!optimizingPromptRef.current || !getFateApiOptional() || typeof getFateApiOptional()?.abort !== 'function') return;
    promptOptimizationCancelled.current = true;
    try {
      await getFateApi().abort({ optimizationOnly: true });
    } catch (error) {
      promptOptimizationCancelled.current = false;
      if (mounted.current) setComposerError(error instanceof Error ? error.message : 'Prompt improvement could not be cancelled.');
    }
  };

  const optimizePrompt = async () => {
    if (!getFateApiOptional() || optimizingPromptRef.current) return;
    const origin = useRuntimeStore.getState().runtime;
    const originalDraft = draftRef.current;
    if (!originalDraft.trim() || origin.status !== 'ready' || origin.streaming || origin.activeSessionRunning || origin.sessionOperation) return;
    if (voiceStateRef.current !== 'idle') return;
    if (typeof getFateApiOptional()?.optimizePrompt !== 'function') {
      setComposerError('Restart Fate UI to activate prompt improvement.');
      return;
    }
    const epoch = ++promptOptimizationEpoch.current;
    optimizingPromptRef.current = true;
    promptOptimizationCancelled.current = false;
    setOptimizingPrompt(true);
    setComposerError(null);
    try {
      const result = await getFateApi().optimizePrompt(originalDraft, { advanced: advancedPromptImprovement });
      if (!mounted.current || promptOptimizationCancelled.current || epoch !== promptOptimizationEpoch.current) return;
      const current = useRuntimeStore.getState().runtime;
      const selectionIsOrigin = current.sessionId === origin.sessionId && current.project?.path === origin.project?.path;
      if (!selectionIsOrigin || draftRef.current !== originalDraft) return;
      updateDraft(result.text);
      requestAnimationFrame(() => {
        if (!mounted.current || epoch !== promptOptimizationEpoch.current) return;
        textarea.current?.focus({ preventScroll: true });
        textarea.current?.setSelectionRange(0, result.text.length);
      });
      showToast({ kind: 'success', title: 'Prompt improved', message: 'Review the selected prompt, then send it when ready.' });
    } catch (error) {
      if (promptOptimizationCancelled.current || epoch !== promptOptimizationEpoch.current) return;
      if (mounted.current && activeDraftKey.current === sessionDraftKey(origin.project?.path ?? null, origin.sessionId, origin.sessions)) {
        setComposerError(error instanceof Error ? error.message : 'Prompt improvement failed. Your draft was not changed.');
      }
    } finally {
      if (epoch !== promptOptimizationEpoch.current) return;
      optimizingPromptRef.current = false;
      promptOptimizationCancelled.current = false;
      if (mounted.current) setOptimizingPrompt(false);
    }
  };

  const forkConversation = async () => {
    if (!getFateApiOptional() || forkingRef.current) return;
    const origin = useRuntimeStore.getState().runtime;
    const point = origin.forkPoints?.at(-1);
    const running = origin.streaming || origin.activeSessionRunning === true;
    if (!point || !origin.sessionCapabilities?.fork || running || origin.sessionOperation) return;
    forkingRef.current = true;
    setForking(true);
    setComposerError(null);
    try {
      const result = await getFateApi().forkSession(point.entryId);
      if (!mounted.current) return;
      const current = useRuntimeStore.getState().runtime;
      const selectionIsOrigin = current.sessionId === origin.sessionId && current.project?.path === origin.project?.path;
      const resultIsCurrent = current.sessionId === result.state.sessionId && current.project?.path === result.state.project?.path;
      if (!selectionIsOrigin && !resultIsCurrent) return;
      useRuntimeStore.getState().setRuntime(result.state);
      useUiStore.getState().requestComposerDraft(
        result.selectedText ?? point.text,
        true,
        'This is a new session branched from the latest user message. Edit the selected prompt, then send it to continue.',
      );
      textarea.current?.focus({ preventScroll: true });
      showToast({ kind: 'success', title: 'Fork ready', message: 'A new session is active. Edit the selected prompt and send when ready.' });
    } catch (error) {
      if (mounted.current) setComposerError(error instanceof Error ? error.message : 'The conversation could not be forked.');
    } finally {
      forkingRef.current = false;
      if (mounted.current) setForking(false);
    }
  };

  const changeModel = async (value: string) => {
    const api = getFateApiOptional();
    const { runtime: origin, sessionSwitchGeneration } = useRuntimeStore.getState();
    if (!api || modelBusyRef.current || useRuntimeStore.getState().pendingSessionSwitch) return;
    const active = () => {
      const current = useRuntimeStore.getState();
      return mounted.current && getFateApiOptional() === api && current.source === 'desktop'
        && sessionSwitchGeneration === current.sessionSwitchGeneration && sameChat(current.runtime, origin);
    };
    const model = origin.models.find((candidate) => `${candidate.provider}/${candidate.id}` === value);
    if (!model) return;
    modelBusyRef.current = true;
    setModelBusy(true);
    setComposerError(null);
    try {
      const state = await api.setModel(model.provider, model.id);
      if (active() && sameChat(state, origin)) useRuntimeStore.getState().setRuntime(state);
    } catch (error) {
      if (active()) setComposerError(error instanceof Error ? error.message : 'The model could not be changed.');
    } finally {
      modelBusyRef.current = false;
      if (mounted.current) setModelBusy(false);
    }
  };

  const changeEffort = async (level: Effort) => {
    const key = activeDraftKey.current;
    if (!key || modelBusyRef.current || useRuntimeStore.getState().pendingSessionSwitch) return;
    if (effortLocked || (level === 'persistence' && !canStartPersistence)) return;
    const api = getFateApiOptional();
    const { runtime: origin, sessionSwitchGeneration } = useRuntimeStore.getState();
    if (!api) return;
    const queue = thinkingQueue.current;
    const active = () => {
      const current = useRuntimeStore.getState();
      return mounted.current && thinkingQueue.current === queue && getFateApiOptional() === api
        && current.source === 'desktop' && sessionSwitchGeneration === current.sessionSwitchGeneration
        && !current.pendingSessionSwitch && sameReasoningTarget(current.runtime, origin);
    };
    if (persistentRun && activeRunState) {
      const run = sessionRun(usePersistenceStore.getState().run, origin);
      if (run?.id !== activeRunState.id || run.revision !== activeRunState.revision || !canContinuePersistence(run.status)
        || origin.streaming || origin.activeSessionRunning || hasStoppableChildWork(origin) || origin.sessionOperation) return;
      const accept = captureRunUpdate();
      modelBusyRef.current = true;
      setModelBusy(true);
      try {
        const next = await api.controlPersistence({ runId: run.id, action: 'cancel' });
        if (!active() || next.status !== 'cancelled' || !accept(next)) return;
      } catch (error) {
        if (active()) setComposerError(error instanceof Error ? error.message : 'Could not leave Persistence.');
        return;
      } finally {
        if (thinkingQueue.current === queue) {
          modelBusyRef.current = false;
          if (mounted.current) setModelBusy(false);
        }
      }
    }
    const current = sessionDrafts.current.get(key) ?? emptySessionDraft();
    cacheSessionDraft(key, { ...current, persistence: level === 'persistence' });
    setComposerError(null);
    if (level === 'persistence') return;
    const selectedModel = origin.pendingModel ?? origin.model;
    if (!selectedModel?.reasoning || (origin.nextThinkingLevels && !origin.nextThinkingLevels.includes(level))) return;
    queue.next = level;
    setThinkingDraft(level);
    setComposerError(null);
    if (queue.running) return;
    queue.running = true;
    try {
      while (queue.next !== null && active()) {
        const target = queue.next;
        queue.next = null;
        const state = await api.setThinkingLevel(target);
        if (!active() || !sameReasoningTarget(state, origin)) return;
        useRuntimeStore.getState().setRuntime(state);
      }
    } catch (error) {
      if (active()) setComposerError(error instanceof Error ? error.message : 'The reasoning level could not be changed.');
    } finally {
      queue.next = null;
      queue.running = false;
      if (mounted.current && thinkingQueue.current === queue) setThinkingDraft(null);
    }
  };

  const changeHyp3rc0d3 = async (enabled: boolean) => {
    if (!hyp3rc0d3Available || hyp3rc0d3Busy) return;
    const origin = useRuntimeStore.getState().runtime;
    setHyp3rc0d3Busy(true);
    setComposerError(null);
    try {
      const state = await getDesktopApi().setHyp3rc0d3(enabled);
      if (!mounted.current) return;
      const current = useRuntimeStore.getState().runtime;
      const selectionIsOrigin = current.sessionId === origin.sessionId && current.project?.path === origin.project?.path;
      const resultIsCurrent = current.sessionId === state.sessionId && current.project?.path === state.project?.path;
      if (selectionIsOrigin || resultIsCurrent) useRuntimeStore.getState().setRuntime(state);
    } catch (error) {
      if (mounted.current) setComposerError(error instanceof Error ? error.message : 'The Hyp3rc0d3 mode could not be changed.');
    } finally {
      if (mounted.current) setHyp3rc0d3Busy(false);
    }
  };

  const changePermissionLevel = async (level: 'read-only' | 'edit' | 'full-access') => {
    if (!getFateApiOptional() || permissionBusyRef.current) return;
    const origin = useRuntimeStore.getState().runtime;
    const originLevel = origin.permissionLevel ?? 'edit';
    if (origin.status !== 'ready' || origin.streaming || origin.sessionOperation) return;
    if (level === originLevel) {
      setPermissionMenuOpen(false);
      return;
    }
    if (typeof getFateApiOptional()?.setPermissionLevel !== 'function') {
      setComposerError('Restart Fate UI to activate permission controls.');
      return;
    }
    permissionBusyRef.current = true;
    setPermissionBusy(true);
    setComposerError(null);
    try {
      const state = await getFateApi().setPermissionLevel(level);
      if (!mounted.current) return;
      const current = useRuntimeStore.getState().runtime;
      const selectionIsOrigin = current.sessionId === origin.sessionId && current.project?.path === origin.project?.path;
      const resultIsCurrent = current.sessionId === state.sessionId && current.project?.path === state.project?.path;
      if (!selectionIsOrigin && !resultIsCurrent) return;
      useRuntimeStore.getState().setRuntime(state);
      setPermissionMenuOpen(false);
    } catch (error) {
      if (mounted.current) setComposerError(error instanceof Error ? error.message : 'The permission level could not be changed.');
    } finally {
      permissionBusyRef.current = false;
      if (mounted.current) setPermissionBusy(false);
    }
  };

  const improveDisabled = !connected || !draft.trim() || runtime.streaming || Boolean(runtime.activeSessionRunning) || Boolean(runtime.sessionOperation) || voiceState !== 'idle';
  const improveTooltip = runtime.streaming || runtime.activeSessionRunning ? 'Wait for Pi to finish before improving the prompt'
    : voiceState !== 'idle' ? 'Wait for voice input to finish before improving the prompt'
      : !draft.trim() ? 'Write a prompt to improve it'
        : advancedPromptImprovement ? 'Advanced: explore the project read-only, then improve the prompt with the findings'
          : 'Improve prompt with the selected model';
  const closeToolsAndFocusEditor = () => {
    focusEditorAfterAttach.current = true;
    setAttachMenuOpen(false);
  };
  // Keep cancellation and recording controls in reach while work is in progress.
  const improveInTools = narrowToolbar && !optimizingPrompt;
  const voiceInTools = narrowToolbar && voiceState === 'idle';
  const improveAction = (
    <AppTooltip content={optimizingPrompt ? 'Cancel prompt improvement' : improveTooltip} wrapTrigger>
      <button className="voice-button prompt-optimize-button" type="button" data-advanced={advancedPromptImprovement || undefined}
        aria-label={optimizingPrompt ? 'Cancel prompt improvement' : 'Improve prompt'} aria-busy={optimizingPrompt}
        disabled={!optimizingPrompt && improveDisabled} onClick={() => {
          if (improveInTools) closeToolsAndFocusEditor();
          void (optimizingPrompt ? cancelOptimizePrompt() : optimizePrompt());
        }}>
        {improveInTools ? <><SkinGlyph text="fix"><Sparkles size={14} aria-hidden="true" /></SkinGlyph><span>Improve prompt</span></> : (
          <ActionContent text={optimizingPrompt ? 'stop' : 'tune'} shortText={optimizingPrompt ? 'x' : 'fx'}>
            {optimizingPrompt ? <X size={16} aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}
          </ActionContent>
        )}
      </button>
    </AppTooltip>
  );
  const voiceAction = speech.enabled && (
    <AppTooltip
      content={!hasCapability('microphone') ? unavailableExplanation.microphone : voiceState === 'recording' ? (voiceLag ? 'Transcription is falling behind — stop soon to keep your text' : 'Stop and transcribe') : voiceState === 'downloading' ? `Downloading local model… ${voiceDownloadProgress}%` : speechDownload ? 'Wait for the voice model download to finish or cancel it in Settings.' : voiceState === 'preparing' ? 'Preparing microphone…' : voiceState === 'transcribing' ? 'Transcribing locally…' : 'Voice input'}
      wrapTrigger
    >
      <button
        className="voice-button" type="button" data-state={voiceState}
        aria-label={voiceState === 'recording' ? 'Stop voice recording' : voiceState === 'downloading' || speechDownload ? 'Voice unavailable while a model downloads' : voiceState === 'transcribing' ? 'Transcribing voice' : 'Start voice recording'}
        aria-pressed={voiceState === 'recording'}
        disabled={!hasCapability('microphone') || !connected || Boolean(speechDownload) || voiceState === 'preparing' || voiceState === 'downloading' || voiceState === 'transcribing'}
        onClick={() => {
          if (voiceInTools) closeToolsAndFocusEditor();
          if (voiceState === 'recording') stopVoiceRecording();
          else void startVoiceRecording();
        }}
        aria-busy={voiceState === 'preparing' || voiceState === 'downloading' || voiceState === 'transcribing'}
      >
        {voiceInTools ? <><SkinGlyph text="mic"><Mic size={14} aria-hidden="true" /></SkinGlyph><span>Start voice recording</span></> : (
          <ActionContent text={voiceState === 'recording' ? 'stop mic' : voiceState === 'idle' ? 'mic' : 'mic...'}><Mic size={17} aria-hidden="true" /></ActionContent>
        )}
      </button>
    </AppTooltip>
  );

  return (
    <div className="composer-wrap">
      {resourceMenuOpen && resourceTagContext && (
        <div className="slash-suggestions file-tag-suggestions" role="listbox" aria-label="Project resources" id="file-tag-suggestions">
          <div className="slash-suggestions-heading"><span>Project resources</span><code>#{resourceTagContext.query}</code></div>
          <div ref={fileTagList} className="slash-suggestions-list">
            {resourceSuggestions.map((entry, index) => {
              const Icon = entry.kind === 'directory' ? FolderOpen : FileText;
              return <button id={`file-tag-option-${index}`} key={`${entry.kind}:${entry.path}`} type="button" role="option" aria-selected={index === activeFileIndex} data-active={index === activeFileIndex} onMouseEnter={() => setSelectedFileIndex(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => selectFileTag(entry)}>
                <Icon size={14} aria-hidden="true" /><span className="slash-suggestion-copy icon-label"><strong>{fileTagText(entry.path)}</strong><small>{entry.kind === 'directory' ? 'Folder · includes descendant files' : 'Project file'}</small></span><em>{entry.kind === 'directory' ? 'folder' : 'file'}</em>
              </button>;
            })}
          </div>
        </div>
      )}
      {mentionMenuOpen && mentionContext && (
        <div className="slash-suggestions agent-suggestions" role="listbox" aria-label="Session mentions" id="agent-suggestions">
          <div className="slash-suggestions-heading">
            <span>Sessions</span>
            <code>~{mentionQuery}</code>
          </div>
          <div ref={agentList} className="slash-suggestions-list">
            {agentSuggestions.map((run, index) => (
              <button
                id={`agent-option-${index}`}
                key={run.id}
                type="button"
                role="option"
                aria-selected={index === activeAgentIndex}
                data-active={index === activeAgentIndex}
                onMouseEnter={() => setSelectedAgentIndex(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => selectAgentMention(run)}
              >
                <History size={14} aria-hidden="true" />
                <span className="slash-suggestion-copy agent-suggestion-copy icon-label">
                  <strong>~{run.handle}</strong>
                  <small>{[run.displayName, run.status, run.task].filter(Boolean).join(' · ')}</small>
                </span>
                <em>{run.active ? 'live' : 'ready'}</em>
              </button>
            ))}
          </div>
        </div>
      )}
      {slashMenuOpen && commandContext && (
        <div className="slash-suggestions" role="listbox" aria-label="Skills and commands" id="slash-suggestions">
          <div className="slash-suggestions-heading">
            <span>{commandContext.commandPosition ? 'Skills & commands' : 'Skills & prompts'}</span>
            <code>/{commandQuery}</code>
          </div>
          <div ref={slashList} className="slash-suggestions-list">
            {commandSuggestions.map((command, index) => {
              const source = command.source ?? 'prompt';
              const Icon = source === 'skill' ? Sparkles : source === 'extension' ? Plug : source === 'builtin' ? Target : FileText;
              return (
                <button
                  id={`slash-option-${index}`}
                  key={`${source}:${command.name}`}
                  type="button"
                  role="option"
                  aria-selected={index === activeCommandIndex}
                  aria-label={`${slashCommandLabel(command)} · ${source}`}
                  aria-describedby={`slash-description-${index}`}
                  data-active={index === activeCommandIndex}
                  onMouseMove={() => { if (index !== activeCommandIndex) setSelectedCommandIndex(index); }}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectSlashCommand(command)}
                >
                  <Icon size={14} aria-hidden="true" />
                  <span className="slash-suggestion-copy icon-label">
                    <strong>{slashCommandLabel(command)}</strong>
                    <small id={`slash-description-${index}`}>{slashCommandDescription(command)}</small>
                  </span>
                  <em>{source}</em>
                </button>
              );
            })}
          </div>
          {selectedCommand && <div className="slash-command-preview" aria-hidden="true">{slashCommandDescription(selectedCommand)}</div>}
        </div>
      )}
      {runtime.questionnaire && runtime.questionnaire.sessionId === runtime.sessionId && (
        <div className="composer-rails composer-questions">
        <QuestionCard questionnaire={runtime.questionnaire} onAnswer={async (input) => {
          if (typeof getDesktopApiOptional()?.answerQuestion !== 'function') throw new Error('Restart Fate UI to answer questions.');
          await getDesktopApi().answerQuestion(input);
        }} onBack={async (input) => {
          if (typeof getDesktopApiOptional()?.previousQuestion !== 'function') throw new Error('Restart Fate UI to change answers.');
          await getDesktopApi().previousQuestion(input);
        }} />
        </div>
      )}
      <div className="composer-rails">
      {runUnavailable && <HostReadStatus label="Persistence" status="error" retry={loadDesktopPersistence} />}
      <LearningDraftsRail />
      {queuedItems.length > 0 && (
        <section className="queued-messages" aria-label="Queued messages" aria-live="polite">
          {queuedItems.map((item) => {
            const busy = queueBusyId === item.id;
            const unsent = unsentEdits?.includes(item);
            const DeliveryIcon = item.behavior === 'steer' ? Zap : CornerDownRight;
            const held = heldQueueIds.has(item.id);
            const recovered = recoveredQueueIds.has(item.id);
            return (
              <div className="queued-message" key={item.id} data-behavior={item.behavior} data-held={held || undefined}>
                <span className="composer-rail-mark"><Symbol text={item.behavior === 'steer' ? '[>]' : '[q]'}><MessageSquare size={13} aria-hidden="true" /></Symbol></span>
                <AppTooltip content={item.text}><span className="queued-message-preview icon-label">{item.text}</span></AppTooltip>
                <div className="queued-message-actions">
                  {item.images?.length ? <span className="queued-message-attachments">{item.images.length} image{item.images.length === 1 ? '' : 's'}</span> : null}
                  {item.browserAnnotations?.length ? <span className="queued-message-attachments">{item.browserAnnotations.length} page note{item.browserAnnotations.length === 1 ? '' : 's'}</span> : null}
                  {item.sessionReferences?.length ? <span className="queued-message-attachments">{item.sessionReferences.length} session{item.sessionReferences.length === 1 ? '' : 's'}</span> : null}
                  {unsent ? <span className="queued-message-status">Draft</span> : recovered ? <AppTooltip content={item.requestedModel ? `Requested ${item.requestedModel.provider}/${item.requestedModel.id}${item.requestedThinkingLevel ? ` · ${item.requestedThinkingLevel}` : ''}. Check settings before resending.` : 'Delivery is uncertain. Restore to the composer to review; this does not send.'}><span className="queued-message-status">Recovered</span></AppTooltip> : <AppTooltip content={item.behavior === 'steer' ? 'Steer mode · switch to follow-up' : 'Follow-up mode · switch to steer'} wrapTrigger>
                    <button
                      className="queued-message-behavior"
                      type="button"
                      role="switch"
                      aria-checked={item.behavior === 'steer'}
                      data-active={item.behavior === 'steer' || undefined}
                      aria-label={`${item.behavior === 'steer' ? 'Steer' : 'Follow-up'} queued message: ${item.text}`}
                      disabled={Boolean(queueBusyId)}
                      onClick={() => void mutateQueuedMessage(item.id, item.behavior === 'steer' ? 'followUp' : 'steer')}
                    >
                      <ActionContent text={item.behavior === 'steer' ? 'steer' : 'next'}><DeliveryIcon size={13} aria-hidden="true" /></ActionContent>
                    </button>
                  </AppTooltip>}
                  <AppTooltip content={unsent ? 'Restore draft' : 'Edit message'} wrapTrigger>
                    <button className="queued-message-edit" type="button" aria-label={`${unsent ? 'Restore draft' : 'Edit queued message'}: ${item.text}`} disabled={Boolean(queueBusyId)} onClick={() => void mutateQueuedMessage(item.id, 'edit')}><ActionContent text="edit"><Pencil size={13} aria-hidden="true" /></ActionContent></button>
                  </AppTooltip>
                  <AppTooltip content={unsent ? 'Discard draft' : 'Cancel queued message'} wrapTrigger>
                    <button className="queued-message-cancel" type="button" aria-label={`${unsent ? 'Discard draft' : 'Cancel queued message'}: ${item.text}`} disabled={Boolean(queueBusyId)} onClick={() => void mutateQueuedMessage(item.id, 'cancel')}>
                      <ActionContent text={busy ? '~' : 'x'}>{busy ? <LoaderCircle className="tool-spinner" size={13} /> : <Trash2 size={13} aria-hidden="true" />}</ActionContent>
                    </button>
                  </AppTooltip>
                </div>
              </div>
            );
          })}
        </section>
      )}
      <TaskStrip />
      </div>
      <ComposerPresentation source="desktop" formRef={composer}
        formProps={{
          className: 'composer',
          'data-session-drop': sessionDropActive || undefined,
          style: { '--composer-input-height': `${inputHeight}px` } as CSSProperties,
          onDragEnter: (event) => {
            if (!readSessionReference(event.dataTransfer)) return;
            event.preventDefault(); setSessionDropActive(true);
          },
          onDragOver: (event) => {
            if (!readSessionReference(event.dataTransfer)) return;
            event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setSessionDropActive(true);
          },
          onDragLeave: (event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSessionDropActive(false);
          },
          onDrop: (event) => {
            const reference = readSessionReference(event.dataTransfer);
            if (!reference) return;
            event.preventDefault(); setSessionDropActive(false); attachSessionReference(reference);
          },
        }}
        inputRef={textarea} inputPrefix={<PromptPrefix />}
        input={{
          id: 'pi-composer', 'aria-label': 'Message Pi', 'aria-describedby': voiceState !== 'idle' ? 'voice-send-instructions' : undefined,
          'aria-controls': resourceMenuOpen ? 'file-tag-suggestions' : mentionMenuOpen ? 'agent-suggestions' : slashMenuOpen ? 'slash-suggestions' : undefined,
          'aria-expanded': resourceMenuOpen || mentionMenuOpen || slashMenuOpen, 'aria-autocomplete': 'list',
          'aria-activedescendant': resourceMenuOpen && resourceSuggestions.length > 0
            ? `file-tag-option-${activeFileIndex}`
            : mentionMenuOpen && agentSuggestions.length > 0
              ? `agent-option-${activeAgentIndex}`
              : slashMenuOpen && commandSuggestions.length > 0 ? `slash-option-${activeCommandIndex}` : undefined,
          value: editorDraft, readOnly: optimizingPrompt,
          onChange: (event) => {
            if (optimizingPromptRef.current) return;
            if (liveAgentTarget && !event.target.value.trim()) setLiveAgentTarget(null);
            updateDraft(event.target.value);
            caretPositionRef.current = event.target.selectionStart;
            selectionEndRef.current = event.target.selectionEnd;
            selectionDirectionRef.current = event.target.selectionDirection;
            draftScrollTopRef.current = Math.max(0, event.target.scrollTop);
            setCaretPosition(event.target.selectionStart);
            setSlashDismissed(false); setMentionDismissed(false); setFileTagDismissed(false);
          },
          onSelect: (event) => {
            caretPositionRef.current = event.currentTarget.selectionStart;
            selectionEndRef.current = event.currentTarget.selectionEnd;
            selectionDirectionRef.current = event.currentTarget.selectionDirection;
            setCaretPosition(event.currentTarget.selectionStart);
          },
          onScroll: (event) => {
            draftScrollTopRef.current = Math.max(0, event.currentTarget.scrollTop);
          },
          onKeyDown,
          onPaste: (event) => {
            if (optimizingPromptRef.current) { event.preventDefault(); return; }
            pasteImages(event);
          },
          placeholder: connected ? runtime.streaming ? 'Ask for follow-up changes…' : 'Message the agent' : runtime.status === 'auth-required' ? 'Draft a message…' : 'Open and trust a project to begin…',
          rows: 1, disabled: !canType,
        }}
        action={{
          label: liveAgentMessageTarget ? 'Send message to saved session' : sendButtonStops ? canStopRun ? 'Stop Persistence' : 'Stop Pi' : runtime.streaming || runtime.activeSessionRunning ? 'Queue follow-up message' : 'Send message',
          disabled: ((voiceState !== 'idle' || modelBusy) && !sendButtonStops) || (!connected && runtime.status !== 'auth-required') || liveAgentBusy || (!runtime.streaming && submitting) || (!liveAgentMessageTarget && !runtime.streaming && !activeSessionRunning && !canStopRun && !childWorkActive && !hasPendingPrompt),
          attributes: { className: 'send-button', 'data-mode': sendButtonStops ? 'stop' : 'send',
            'aria-describedby': sendButtonStops ? 'streaming-send-instructions' : voiceState !== 'idle' ? 'voice-send-instructions' : undefined, 'aria-busy': submitting || liveAgentBusy },
          content: <ActionContent text={submitting && !runtime.streaming ? 'sending' : liveAgentMessageTarget ? 'send' : sendButtonStops ? 'stop' : activeSessionRunning ? 'queue' : 'send'} {...(submitting && !runtime.streaming ? { shortText: '…' } : sendButtonStops ? { shortText: 'x' } : {})}>{submitting && !runtime.streaming ? <LoaderCircle className="tool-spinner" size={16} /> : sendButtonStops ? <Square size={16} strokeWidth={2.5} aria-hidden="true" /> : <ArrowUp size={18} aria-hidden="true" />}</ActionContent>,
        }}
        submitKey={sendMessageWithModifier ? 'modifier-enter' : 'enter'}
        onAction={() => {
          if (liveAgentMessageTarget) void sendLiveAgentMessage();
          else if (sendButtonStops) void stopActiveRun();
          else void submit(runtime.streaming || runtime.activeSessionRunning ? 'followUp' : 'prompt');
        }}
        onKeyboardAction={() => void submit(runtime.streaming || runtime.activeSessionRunning ? 'followUp' : 'prompt')}
      >
        {({ input, sendAction }) => <>
        <div className="composer-surface">
        {optimizingPrompt && <span className="composer-prompt-beam" aria-hidden="true" />}
        <AppTooltip content={'Drag upward to enlarge the message input\nUse ↑ or ↓ while focused'}>
          <div
            className="composer-resize-handle"
            role="separator"
            aria-label="Resize message input"
            aria-orientation="horizontal"
            aria-valuemin={minComposerInputHeight}
            aria-valuemax={Math.max(inputLimit, inputHeight)}
            aria-valuenow={Math.round(inputHeight)}
            tabIndex={0}
            onPointerDown={startComposerResize}
            onKeyDown={resizeComposerWithKeyboard}
          />
        </AppTooltip>
        {liveAgentTarget && (
          <div className="composer-live-agent-target" role="status" aria-label={`Saved session target: ~${liveAgentTarget.handle}`}>
            <MessageSquarePlus size={14} aria-hidden="true" />
            <span><strong>To ~{liveAgentTarget.handle}</strong><small title={liveAgentTarget.displayName}>{liveAgentTarget.displayName}{liveAgentTarget.active ? ' · Running' : ''}</small></span>
            {liveAgentTarget.active ? (
              <button type="button" className="composer-live-agent-delivery" aria-label={`Delivery: ${liveAgentDelivery === 'steer' ? 'Steer active turn' : 'Queue after active turn'}`} onClick={() => setLiveAgentDelivery((current) => current === 'steer' ? 'queue' : 'steer')}>
                {liveAgentDelivery === 'steer' ? 'Steer' : 'Queue'}
              </button>
            ) : null}
            <button type="button" aria-label={`Clear saved session target: ~${liveAgentTarget.handle}`} onClick={() => setLiveAgentTarget(null)}><SkinGlyph text="x"><X size={12} /></SkinGlyph></button>
          </div>
        )}
        {forkNotice && (
          <div className="composer-fork-notice" role="status">
            <GitFork size={14} aria-hidden="true" />
            <span><strong>Fork ready</strong><small>{forkNotice}</small></span>
            <button type="button" aria-label="Dismiss fork instructions" onClick={() => updateForkNotice(null)}><SkinGlyph text="x"><X size={12} /></SkinGlyph></button>
          </div>
        )}
        {attachedBrowserAnnotations.length > 0 && (
          <div className="composer-browser-annotations" aria-label="Attached browser annotations">
            {attachedBrowserAnnotations.map((annotation, index) => (
              <BrowserAnnotationAttachment
                key={annotation.id}
                annotation={annotation}
                index={index + 1}
                onRemove={() => updateBrowserAnnotations((current) => current.filter((id) => id !== annotation.id))}
              />
            ))}
          </div>
        )}
        {sessionReferences.length > 0 && (
          <div className="composer-session-references" aria-label="Attached session references" aria-live="polite">
            {sessionReferences.map((reference) => (
              <span key={`${reference.projectPath}\u0000${reference.id}`}>
                <History size={13} aria-hidden="true" />
                <span><strong>{reference.title}</strong><small>{reference.projectPath === runtime.project?.path ? 'Current project' : 'Trusted project'}</small></span>
                <button type="button" aria-label={`Remove session reference: ${reference.title}`} onClick={() => updateSessionReferences((current) => current.filter((item) => item.id !== reference.id || item.projectPath !== reference.projectPath))}><SkinGlyph text="x"><X size={12} /></SkinGlyph></button>
              </span>
            ))}
          </div>
        )}
        {images.length > 0 && <div className="composer-attachments">{images.map((image, index) => (
          <span key={`${image.name}-${index}`}><button type="button" className="composer-attachment-preview" aria-label={`Expand image: ${image.name}`} onClick={() => setPreviewImage(image)}><img alt="" src={`data:${image.mimeType};base64,${image.data}`} /></button><em>{image.name}</em><button type="button" aria-label={`Remove ${image.name}`} onClick={() => updateImages((current) => current.filter((_item, itemIndex) => itemIndex !== index))}><SkinGlyph text="x"><X size={12} /></SkinGlyph></button></span>
        ))}</div>}
        <PromptHeading target={liveAgentTarget ? `~${liveAgentTarget.handle}` : 'Pi'} hint={sendMessageWithModifier ? 'Ctrl/⌘ Enter to send' : 'Enter to send'} />
        <div className="composer-toolbar composer-entry-row">
          <input ref={fileInput} className="visually-hidden" type="file" tabIndex={-1} accept="image/png,image/jpeg,image/gif,image/webp,image/bmp" multiple onChange={attachImages} />
          <Popover.Root open={attachMenuOpen} onOpenChange={(open) => { setAttachMenuOpen(open); if (open) setPermissionMenuOpen(false); }}>
            <AppTooltip content="Attachments and prompt tools">
              <Popover.Trigger asChild>
                <button className="composer-tools-toggle" type="button" aria-label="Open composer tools">
                  <ActionContent text="tools"><Plus size={18} aria-hidden="true" /></ActionContent>
                </button>
              </Popover.Trigger>
            </AppTooltip>
            <Popover.Portal>
              <Popover.Content className="composer-tools-popover" role="dialog" aria-label="Composer tools" side="top" align="start" sideOffset={9} collisionPadding={12}
                onCloseAutoFocus={(event) => {
                  if (!focusEditorAfterAttach.current) return;
                  focusEditorAfterAttach.current = false;
                  event.preventDefault();
                  textarea.current?.focus({ preventScroll: true });
                }}>
                <div className="composer-tools-list">
                  <button type="button" disabled={!connected} onClick={() => { closeToolsAndFocusEditor(); startResourceTag(); }}>
                    <Hash size={14} aria-hidden="true" /><span>Tag project file or folder</span>
                  </button>
                  <button type="button" disabled={!imageCapable || images.length >= 4} onClick={() => { setAttachMenuOpen(false); fileInput.current?.click(); }}>
                    <ImagePlus size={14} aria-hidden="true" /><span>Attach image</span>
                  </button>
                  <details className="composer-saved-session-menu">
                    <summary title="Attach read-only context. Use /session-messaging once or allow with attachments to authorize the agent, or type ~ to send directly."><MessageSquarePlus size={14} aria-hidden="true" /><span>Reference saved session</span></summary>
                    <div role="group" aria-label="Saved sessions">
                      {attachableSessions.length ? attachableSessions.map((session) => <button key={session.id} type="button" title={session.title} onClick={() => { setAttachMenuOpen(false); attachSessionReference(session); }}>{session.title}</button>) : <p>No other saved sessions are available.</p>}
                    </div>
                  </details>
                  {runtime.sessionCapabilities?.fork && forkPoint && (
                    <button type="button" aria-label="Create new session from latest prompt" title={forkTooltip} disabled={!canFork || forking} onClick={() => { closeToolsAndFocusEditor(); void forkConversation(); }}>
                      {forking ? <SkinGlyph text="..."><LoaderCircle className="tool-spinner" size={14} /></SkinGlyph> : <SkinGlyph text="fork"><GitFork size={14} aria-hidden="true" /></SkinGlyph>}<span>New session from prompt</span>
                    </button>
                  )}
                  {improveInTools && improveAction}
                  {voiceInTools && voiceAction}
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          {input}
          <div className="composer-entry-actions">
            {connected && <ContextWheel usage={runtime.contextUsage}
              {...(runtime.model ? { fallbackWindow: runtime.model.contextWindow } : {})}
              {...(stagedContextWindow ? { windowOverride: stagedContextWindow } : {})} />}
            {!improveInTools && improveAction}
            {!voiceInTools && voiceAction}
            {voiceState !== 'idle' && <span id="voice-send-instructions" role="status" className="visually-hidden">{voiceSendReason}</span>}
            {sendButtonStops && <span id="streaming-send-instructions" className="visually-hidden">Click to {canStopRun ? 'stop Persistence' : 'stop Pi'}.</span>}
            <AppTooltip content={voiceState !== 'idle' && !sendButtonStops ? voiceSendReason : liveAgentMessageTarget ? `Send to ~${liveAgentTarget.handle}` : sendButtonStops ? canStopRun ? 'Stop Persistence' : 'Click to stop Pi' : runtime.streaming || runtime.activeSessionRunning ? 'Click queues the follow-up message' : sendMessageWithModifier ? 'Send · Ctrl/⌘ Enter' : 'Send · Enter'}>
              <span className="send-tooltip-trigger">{sendAction}</span>
            </AppTooltip>
          </div>
        </div>
        </div>
        <div className="composer-session-context" role="group" aria-label="Session context">
          <div className="composer-context-leading">
            <LearningIndicator />
            <Popover.Root
              open={permissionMenuOpen}
              onOpenChange={(nextOpen) => {
                setPermissionMenuOpen(nextOpen);
                if (nextOpen) setAttachMenuOpen(false);
              }}
            >
              <AppTooltip content={`Permission: ${permissionLabel}`}>
                <Popover.Trigger asChild>
                  <button
                    className="permission-toggle"
                    type="button"
                    data-level={permissionLevel}
                    aria-label={`Permission level: ${permissionLabel}`}
                    aria-haspopup="dialog"
                    disabled={!connected || runtime.streaming || Boolean(runtime.sessionOperation) || permissionBusy}
                  >
                    {permissionBusy ? <LoaderCircle className="tool-spinner" size={14} aria-hidden="true" /> : <PermissionIcon size={14} aria-hidden="true" />}
                    <span className="composer-permission-label">{permissionLabel}</span>
                  </button>
                </Popover.Trigger>
              </AppTooltip>
              <Popover.Portal>
                <Popover.Content className="context-picker permission-popover" role="dialog" aria-label="Permission level" side="top" align="start" sideOffset={4} collisionPadding={12}>
                  <div className="permission-options">
                    <button type="button" aria-pressed={permissionLevel === 'read-only'} disabled={permissionBusy} onClick={() => void changePermissionLevel('read-only')}>
                      <Shield size={14} aria-hidden="true" /><strong>{permissionLabels['read-only']}</strong>
                      {permissionLevel === 'read-only' && <Check size={13} className="context-picker-check" aria-hidden="true" />}
                    </button>
                    <button type="button" aria-pressed={permissionLevel === 'edit'} disabled={permissionBusy} onClick={() => void changePermissionLevel('edit')}>
                      <ShieldCheck size={14} aria-hidden="true" /><strong>{permissionLabels.edit}</strong>
                      {permissionLevel === 'edit' && <Check size={13} className="context-picker-check" aria-hidden="true" />}
                    </button>
                    <button type="button" className="permission-option--danger" aria-pressed={permissionLevel === 'full-access'} disabled={permissionBusy} onClick={() => void changePermissionLevel('full-access')}>
                      <Zap size={14} aria-hidden="true" /><strong>{permissionLabels['full-access']}</strong>
                      {permissionLevel === 'full-access' && <Check size={13} className="context-picker-check" aria-hidden="true" />}
                    </button>
                  </div>
                  {computerUse.supported && (
                    <>
                      <div className="permission-cu-divider" />
                      <label className="permission-cu-row">
                        <span><strong>Computer use</strong><small>{computerUse.issue ?? 'Relaunches elevated'}</small></span>
                        <input type="checkbox" checked={computerUse.on} disabled={computerUse.busy || activeSessionRunning} onChange={(event) => {
                          const next = event.target.checked;
                          void computerUse.toggle(next).then(() => { if (next && permissionLevel !== 'full-access') void changePermissionLevel('full-access'); });
                        }} />
                        <span aria-hidden="true" />
                      </label>
                    </>
                  )}
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
            <div className="composer-location" role="group" aria-label="Work in">
              {runtime.project && <span className="composer-device">This PC</span>}
              <AppTooltip content={runtime.project?.name ?? 'Open project'}>
                <button className="composer-project-button" type="button" onClick={onOpenProject}>
                  {runtime.project && <ChevronRight className="composer-crumb" size={12} aria-hidden="true" />}
                  <MiddleEllipsis value={runtime.project?.name ?? 'Open project'} />
                </button>
              </AppTooltip>
              <BranchChip key={activeSessionDraftKey ?? runtime.project?.path} locked={branchLocked} />
            </div>
          </div>
                {runtime.status === 'auth-required' && getDesktopApiOptional()?.initializeProviderLogin ? (
                  <button type="button" className="model-pill model-connect" onClick={() => void openProviderLogin()}>
                    <KeyRound size={14} aria-hidden="true" /><MiddleEllipsis value="Connect provider" />
                  </button>
                ) : <Popover.Root
                  open={modelMenuOpen}
                  onOpenChange={setModelMenuOpen}
                >
                  <AppTooltip content={modelTooltip}>
                    <Popover.Trigger asChild>
                      <button ref={modelTrigger} className="model-pill" type="button" aria-label="Model and reasoning settings" aria-description={modelTooltip} disabled={!connected || modelBusy}>
                        {modelBusy && <LoaderCircle className="tool-spinner" size={14} aria-hidden="true" />}
                        <MiddleEllipsis value={nextModelName} />
                        {effortLabel && <span className="model-pill-effort">{effortLabel}</span>}
                      </button>
                    </Popover.Trigger>
                  </AppTooltip>
                  <Popover.Portal>
                    <Popover.Content className="context-picker model-popover" role="dialog" aria-label="Model settings" side="top" align="end" sideOffset={4} collisionPadding={12}
                      {...panelDismissal(modelTrigger, () => setModelMenuOpen(false))}>
                      {activeSessionRunning && currentModelName !== nextModelName && (
                        <div className="model-transition-copy" aria-label={`Current model: ${currentModelName}. Next model: ${nextModelName}.`}>
                          <span>{currentModelName}</span><ArrowRight size={12} aria-hidden="true" /><span>{nextModelName}</span>
                        </div>
                      )}
                      <div className="model-setting">
                        <div className="model-setting-head"><strong>Model</strong>{modelBusy && <LoaderCircle className="tool-spinner" size={14} aria-label="Applying settings" />}</div>
                        <SelectControl
                          label="Model"
                          disabled={!connected || modelBusy}
                          value={nextModel ? `${nextModel.provider}/${nextModel.id}` : ''}
                          options={modelOptions}
                          contentClassName="context-picker model-select-content"
                          side="top"
                          searchable
                          searchPlaceholder="Filter by name or provider"
                          searchLabel="Filter models by name or provider"
                          onValueChange={(value) => void changeModel(value)}
                        />
                      </div>
                      <div className="model-setting">
                        <div className="model-setting-head">
                          <strong>Reasoning</strong>
                          <AppTooltip content={hyp3rc0d3Reason}>
                            <button
                              type="button"
                              className="hyp3rc0d3-toggle"
                              data-active={hyp3rc0d3 || undefined}
                              aria-pressed={hyp3rc0d3}
                              aria-label={`Hyp3rc0d3 ${hyp3rc0d3 ? 'on' : 'off'}`}
                              disabled={!connected || hyp3rc0d3Busy || !hyp3rc0d3Available}
                              onClick={() => void changeHyp3rc0d3(!hyp3rc0d3)}
                            >
                              Hyp3rc0d3
                            </button>
                          </AppTooltip>
                          <button type="button" className="model-setting-toggle" aria-label={reasoningMenu ? 'Show reasoning slider' : 'Show reasoning menu'} aria-expanded={reasoningMenu} onClick={() => setReasoningMenu(!reasoningMenu)}>
                            <Symbol text={reasoningMenu ? '[-]' : '[+]'}><ChevronRight size={13} aria-hidden="true" /></Symbol>
                          </button>
                        </div>
                        {reasoningMenu ? (
                          <SelectControl
                            label="Reasoning level"
                            disabled={effortLocked}
                            value={effort}
                            options={efforts.map((level) => ({ value: level, label: thinkingLabel(level) }))}
                            contentClassName="context-picker model-select-content"
                            onValueChange={(value) => void changeEffort(value as Effort)}
                          />
                        ) : (
                          <EffortSlider key={reasoningTarget} levels={efforts} value={effort} label="Reasoning level"
                            paused={Boolean(stoppedLabel)} status={stoppedLabel} disabled={effortLocked} format={thinkingLabel} onChange={(level) => void changeEffort(level)} />
                        )}
                      </div>
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>}

        </div>
        </>}
      </ComposerPresentation>
      {voiceLag && voiceState === 'recording' && <p className="bounded-note" role="status">Live transcription is falling behind. Stop recording to let it catch up.</p>}
      {composerError && <p className="composer-error" role="alert">{composerError}</p>}
      <ProviderConnectDialog open={providerLoginOpen} onOpenChange={setProviderLoginOpen} />
      <Dialog.Root open={Boolean(previewImage)} onOpenChange={(open) => { if (!open) setPreviewImage(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="cinematic-image-overlay" />
          {previewImage && <Dialog.Content className="cinematic-image-viewer" aria-modal="true" aria-describedby={undefined} onClick={(event) => { if (event.target === event.currentTarget) setPreviewImage(null); }}>
            <Dialog.Title className="visually-hidden">{previewImage.name}</Dialog.Title>
            <img src={`data:${previewImage.mimeType};base64,${previewImage.data}`} alt={previewImage.name} />
            <footer><span>{previewImage.name}</span><small>Click outside or press Esc to close</small></footer>
            <Dialog.Close className="cinematic-image-close" aria-label="Close image viewer"><SkinGlyph text="x"><X size={18} /></SkinGlyph></Dialog.Close>
          </Dialog.Content>}
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

function BrowserAnnotationAttachment({
  annotation,
  index,
  onRemove,
}: {
  annotation: BrowserAnnotation;
  index: number;
  onRemove: () => void;
}) {
  const [comment, setComment] = useState(annotation.comment);
  const [busy, setBusy] = useState(false);
  const target = annotation.target.accessibleName || annotation.target.role || annotation.target.tagName || 'Page element';
  const element = annotation.target.tagName
    ? `<${annotation.target.tagName}${annotation.target.locatorHints.id ? `#${annotation.target.locatorHints.id}` : ''}>`
    : annotation.kind === 'region' ? 'selected region' : 'page element';
  const excerpt = annotation.domExcerpt?.trim() || `${element} ${target}`;

  useEffect(() => setComment(annotation.comment), [annotation.comment]);

  const saveComment = async () => {
    const next = comment.trim();
    if (next === annotation.comment || !getFateApiOptional()) return;
    setBusy(true);
    try {
      const updated = await getDesktopApi().updateBrowserAnnotation(annotation.id, next);
      useBrowserStore.getState().replaceAnnotation(updated);
    } catch (error) {
      useBrowserStore.getState().setError(error instanceof Error ? error.message : 'The browser note could not be saved.');
      setComment(annotation.comment);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!getFateApiOptional() || busy) return;
    setBusy(true);
    try {
      const removed = await getDesktopApi().removeBrowserAnnotation(annotation.id);
      if (!removed) throw new Error('That browser annotation no longer exists.');
      useBrowserStore.getState().removeAnnotation(annotation.id);
      onRemove();
    } catch (error) {
      useBrowserStore.getState().setError(error instanceof Error ? error.message : 'The browser attachment could not be removed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="composer-browser-annotation" data-testid="browser-annotation-attachment">
      <button
        type="button"
        className="composer-browser-annotation-preview"
        aria-label={`Show browser annotation ${index}: ${target}`}
        onClick={() => { if (Boolean(getFateApiOptional())) void getDesktopApi().highlightBrowserAnnotation(annotation.id); }}
      >
        <span><Globe2 size={12} aria-hidden="true" /><em>{index}</em><strong>{target}</strong><code>{element}</code></span>
        <pre><code>{excerpt}</code></pre>
      </button>
      <div className="composer-browser-annotation-note">
        <input
          value={comment}
          disabled={busy}
          aria-label={`Note for browser annotation ${index}`}
          placeholder="Add a note for Pi…"
          maxLength={8_000}
          onChange={(event) => setComment(event.target.value)}
          onBlur={() => void saveComment()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
            if (event.key === 'Escape') { setComment(annotation.comment); event.currentTarget.blur(); }
          }}
        />
        <button type="button" aria-label={`Remove browser annotation ${index}`} onClick={() => void remove()}><SkinGlyph text="x"><X size={12} /></SkinGlyph></button>
      </div>
    </article>
  );
}
