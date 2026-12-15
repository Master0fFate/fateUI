import { getDesktopApiOptional, getDesktopConnectionState, getFateApi, getFateApiOptional, getWebApiOptional } from '../../platform/api';
import { Brain, Check, CircleAlert, Copy, FoldVertical, GitFork, History, Plug, RotateCcw } from 'lucide-react';
import { hasOpenUiFence } from './openUiFence';
import { ChatFind } from './ChatFind';
import { useLearningStore } from '../learning/learningStore';
import { memo, type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type Ref, type SetStateAction, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso';
import { useShallow } from 'zustand/react/shallow';
import { AppTooltip } from '../../components/AppTooltip';
import { writeClipboardText } from '../../lib/clipboard';
import { findHistoryBoundary, type TimelineEntity, type ToolExecution, useRuntimeStore } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';
import { MentionText } from './AgentMention';
import { AssistantMarkdown, ConversationImageViewerProvider, useHistoryImages } from './RichMessageContent';
import { ToolCard } from './ToolCard';
import { type DetailExpansionCommand, detailSessionKey, useDetailExpansion } from './detailExpansion';
import { useSkinComponents } from '../../skins/SkinProvider';

export { AssistantMarkdown } from './RichMessageContent';

const messageTimestampFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const messageTimeFormatter = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });
function formatMessageTimestamp(timestamp: number) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime()) || timestamp <= 0) return { full: 'Time unavailable', short: 'Time unavailable' };
  const full = messageTimestampFormatter.format(date);
  const short = date.toDateString() === new Date().toDateString() ? messageTimeFormatter.format(date) : full;
  return { full, short, iso: date.toISOString() };
}

const MAX_FORK_POINT_TEXT = 2_000;
const EMPTY_MESSAGE_ORDER: readonly string[] = [];
const forkTextMatches = (messageText: string, pointText: string) => messageText.slice(0, MAX_FORK_POINT_TEXT) === pointText;

const messageIndexesByOrder = new WeakMap<readonly string[], Map<string, number>>();

function forkEntryAtIndex(messageIndex: number, messageOrder: readonly string[], messagesById: Record<string, { role: string; text: string }>, forkPoints: readonly { entryId: string; text: string }[] | undefined): string | null {
  if (!forkPoints?.length) return null;
  let userMessageIndex = -1;
  for (let index = messageIndex; index >= 0; index -= 1) {
    if (messagesById[messageOrder[index] ?? '']?.role === 'user') {
      userMessageIndex = index;
      break;
    }
  }
  const userMessage = messagesById[messageOrder[userMessageIndex] ?? ''];
  if (!userMessage) return null;

  // Both collections preserve active-branch order. Resolve from the end so a
  // bounded renderer history still aligns with Pi's bounded fork-point list.
  let userOffsetFromEnd = 0;
  for (let index = userMessageIndex; index < messageOrder.length; index += 1) {
    if (messagesById[messageOrder[index] ?? '']?.role === 'user') userOffsetFromEnd += 1;
  }
  const ordinalPoint = forkPoints.at(-userOffsetFromEnd);
  if (ordinalPoint && forkTextMatches(userMessage.text, ordinalPoint.text)) return ordinalPoint.entryId;

  // Defensive fallback for adapters that omit a subset of user messages. Pi's
  // IPC intentionally bounds fork-point text, so compare the same prefix.
  let occurrenceFromEnd = 0;
  for (let index = userMessageIndex; index < messageOrder.length; index += 1) {
    const candidate = messagesById[messageOrder[index] ?? ''];
    if (candidate?.role === 'user' && candidate.text === userMessage.text) occurrenceFromEnd += 1;
  }
  for (let pointIndex = forkPoints.length - 1; pointIndex >= 0; pointIndex -= 1) {
    const point = forkPoints[pointIndex];
    if (!point || !forkTextMatches(userMessage.text, point.text)) continue;
    occurrenceFromEnd -= 1;
    if (occurrenceFromEnd === 0) return point.entryId;
  }
  return null;
}

export function forkEntryForMessage(messageId: string, messageOrder: readonly string[], messagesById: Record<string, { role: string; text: string }>, forkPoints: readonly { entryId: string; text: string }[] | undefined): string | null {
  return forkEntryAtIndex(messageOrder.indexOf(messageId), messageOrder, messagesById, forkPoints);
}

function forkEntryForRow(messageId: string, messageOrder: readonly string[], messagesById: Record<string, { role: string; text: string }>, forkPoints: readonly { entryId: string; text: string }[] | undefined): string | null {
  if (!forkPoints?.length) return null;
  let indexes = messageIndexesByOrder.get(messageOrder);
  if (!indexes) {
    indexes = new Map();
    messageIndexesByOrder.set(messageOrder, indexes);
  }
  let index = indexes.get(messageId);
  if (index === undefined) {
    index = messageOrder.indexOf(messageId);
    indexes.set(messageId, index);
  }
  return forkEntryAtIndex(index, messageOrder, messagesById, forkPoints);
}

type State = ReturnType<typeof useRuntimeStore.getState>;

// The mounted rows share these controls. Avoid building and comparing a
// separate object for each one every time another token arrives.
function rowControls(runtime: State['runtime']) {
  return {
    sessionId: runtime.sessionId,
    projectPath: runtime.project?.path ?? null,
    streaming: runtime.streaming,
    modelName: runtime.model?.name ?? 'Assistant',
    forkPoints: runtime.forkPoints,
    forkCapable: Boolean(runtime.sessionCapabilities?.fork),
    sessionOperation: Boolean(runtime.sessionOperation),
  };
}
const sharedControls = new WeakMap<State['runtime'], ReturnType<typeof rowControls>>();
function selectRowControls({ runtime }: State) {
  let controls = sharedControls.get(runtime);
  if (!controls) {
    controls = rowControls(runtime);
    sharedControls.set(runtime, controls);
  }
  return controls;
}

export const MessageRow = memo(function MessageRow({ messageId }: { messageId: string }) {
  const { ActionContent, MessageHeading } = useSkinComponents();
  const { sessionId, projectPath, streaming, modelName, forkPoints, forkCapable, sessionOperation } = useRuntimeStore(useShallow(selectRowControls));
  const message = useRuntimeStore((state) => state.messagesById[messageId]);
  const streamingThisMessage = useRuntimeStore((state) => state.runtime.streaming && state.streamingMessageId === messageId);
  const forkMessageOrder = useRuntimeStore((state) => state.runtime.forkPoints?.length ? state.messageOrder : EMPTY_MESSAGE_ORDER);
  const connectionGeneration = getDesktopConnectionState()?.generation ?? null;
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | null>(null);
  const [copying, setCopying] = useState(false);
  const [forking, setForking] = useState(false);
  const images = useHistoryImages(sessionId, 'message', messageId, message?.images, message?.deferredImages);
  useEffect(() => () => {
    if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
  }, []);
  if (!message || (message.role === 'assistant' && !message.text && !message.images?.length && !message.deferredImages)) return null;
  const isMonitorReply = message.origin === 'monitor';
  const richContent = !isMonitorReply && (message.role === 'assistant' || message.role === 'system' || Boolean(message.images?.length || message.deferredImages));
  const forkEntryId = forkEntryForRow(messageId, forkMessageOrder, useRuntimeStore.getState().messagesById, forkPoints);
  const canFork = Boolean(forkEntryId && forkCapable && !streaming && !sessionOperation);
  const label = isMonitorReply ? 'Monitor' : message.role === 'user' ? 'You' : message.role === 'assistant' ? modelName : message.role === 'system' ? 'System' : 'Tool result';
  const forkUnavailable = forking
    ? 'Creating the new session…'
    : streaming
      ? 'Available when Pi finishes the current response'
      : sessionOperation
        ? 'Available when the current session operation finishes'
        : !forkCapable
          ? 'Session branching is unavailable'
          : !forkEntryId
            ? 'The branch point for this message is unavailable'
            : null;

  const copyMessage = async () => {
    if (!message.text || copying) return;
    setCopying(true);
    try {
      await writeClipboardText(message.text);
      setCopied(true);
      useUiStore.getState().showToast({ kind: 'success', title: 'Message copied', message: 'The message is on your clipboard.' });
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => {
        copiedTimer.current = null;
        setCopied(false);
      }, 1_500);
    } catch {
      useUiStore.getState().showToast({ kind: 'error', title: 'Copy failed', message: 'The system clipboard is unavailable.' });
    } finally {
      setCopying(false);
    }
  };

  const forkMessage = async (retry = false) => {
    if (!forkEntryId || !canFork || forking) return;
    if (!getFateApiOptional() || typeof getFateApiOptional()?.forkSession !== 'function') {
      useUiStore.getState().showToast({ kind: 'error', title: retry ? 'Could not try again' : 'Could not fork', message: 'The desktop session bridge is unavailable.' });
      return;
    }
    setForking(true);
    try {
      const result = await getFateApi().forkSession(forkEntryId);
      useRuntimeStore.getState().setRuntime(result.state);
      const promptText = result.selectedText ?? forkPoints?.find((point) => point.entryId === forkEntryId)?.text ?? '';
      if (retry) {
        if (!promptText) throw new Error('The prompt for this response is unavailable.');
        if (typeof getFateApiOptional()?.prompt !== 'function') throw new Error('The desktop prompt bridge is unavailable.');
        await getFateApi().prompt({ text: promptText, behavior: 'prompt' });
        useUiStore.getState().showToast({ kind: 'success', title: 'Trying again', message: 'Pi is generating a fresh response.' });
      } else {
        useUiStore.getState().requestComposerDraft(message.text, true, 'This is a new session branched from this message. Edit the selected message, then send it to continue.');
        useUiStore.getState().showToast({ kind: 'success', title: 'Fork ready', message: 'A new session is ready from this point.' });
      }
    } catch (error) {
      useUiStore.getState().showToast({ kind: 'error', title: retry ? 'Could not try again' : 'Could not fork', message: error instanceof Error ? error.message : 'The conversation action failed.' });
    } finally {
      setForking(false);
    }
  };

  const stageFollowUp = (text: string) => {
    const current = useRuntimeStore.getState();
    if (!sessionId || !projectPath || current.source !== 'desktop' || getWebApiOptional()
      || (getDesktopConnectionState()?.generation ?? null) !== connectionGeneration
      || current.runtime.sessionId !== sessionId || (current.runtime.project?.path ?? null) !== projectPath) {
      useUiStore.getState().showToast({ kind: 'error', title: 'Session changed', message: 'The answer was not added to the composer.' });
      throw new Error('The conversation changed.');
    }
    useUiStore.getState().requestComposerFollowUp({ source: 'desktop', connectionGeneration, projectPath, sessionId }, text);
  };
  const streamingOpenUI = message.role === 'assistant' && streamingThisMessage && hasOpenUiFence(message.text);
  const timestamp = formatMessageTimestamp(message.timestamp);

  return (
    <div className={`chat-message-row chat-message-row--${message.role}`}>
      <article className={`chat-message chat-message--${message.role}${message.error ? ' chat-message--error' : ''}`}>
        <MessageHeading role={message.role} label={label} />
        {richContent && !(message.role === 'assistant' && streamingThisMessage && !images?.length && !streamingOpenUI)
          ? <AssistantMarkdown text={message.text} images={images} interpretOpenUI={message.role === 'assistant'} isStreaming={streamingThisMessage} stateKey={JSON.stringify(['desktop', connectionGeneration, projectPath, sessionId, messageId])} onFollowUp={message.role === 'assistant' ? stageFollowUp : undefined} />
          : <p className="message-plain"><span className="message-prose">{isMonitorReply ? message.text : <MentionText text={message.text} />}</span></p>}
      </article>
      <footer className="message-footer">
        <span className="message-footer-meta" title={`${label} · ${timestamp.full}`}>
          {message.role === 'system' && <Plug size={11} aria-hidden="true" />}
          <span className="message-source">{label}</span>
          <time className="message-time" dateTime={timestamp.iso}>
            <span aria-hidden="true">· {timestamp.short}</span>
            <span className="visually-hidden">{timestamp.full}</span>
          </time>
        </span>
        <span className="message-footer-actions">
          <AppTooltip content={copied ? 'Copied' : message.text ? 'Copy message' : 'This message has no text to copy'} wrapTrigger><button className="message-action" type="button" aria-label={copied ? 'Message copied' : 'Copy message'} disabled={!message.text || copying} onClick={() => { void copyMessage(); }}><ActionContent text={copied ? 'done' : 'copy'}>{copied ? <Check size={14} /> : <Copy size={14} />}</ActionContent></button></AppTooltip>
          {message.role === 'user' && <AppTooltip content="Review a correction as learning; no model request is made yet" wrapTrigger><button className="message-action" type="button" aria-label="Learn from this correction" disabled={!message.text} onClick={() => useLearningStore.getState().show(message.text)}><ActionContent text="learn"><Brain size={14} /></ActionContent></button></AppTooltip>}
          {!isMonitorReply && message.role !== 'system' && <AppTooltip content={forkUnavailable ?? 'Fork from this message'} wrapTrigger><button className="message-action" type="button" aria-label="Fork from this message" disabled={!canFork || forking} onClick={() => { void forkMessage(); }}><ActionContent text="fork"><GitFork size={14} /></ActionContent></button></AppTooltip>}
          {!isMonitorReply && message.role === 'assistant' && <AppTooltip content={forkUnavailable ?? 'Try again from this prompt'} wrapTrigger><button className="message-action" type="button" aria-label="Try again" disabled={!canFork || forking} onClick={() => { void forkMessage(true); }}><ActionContent text="retry"><RotateCcw size={14} /></ActionContent></button></AppTooltip>}
        </span>
      </footer>
    </div>
  );
});

const ReasoningRow = memo(function ReasoningRow({ messageId, expansionCommand }: { messageId: string; expansionCommand: DetailExpansionCommand }) {
  const reasoning = useRuntimeStore((state) => state.reasoningByMessageId[messageId]);
  const { expanded, toggle } = useDetailExpansion(expansionCommand);
  if (!reasoning) return null;
  return (
    <details className="reasoning-row" open={expanded}>
      <summary onClick={(event) => { event.preventDefault(); toggle(); }}><Brain size={13} /><span className="icon-label">Reasoning</span></summary>
      <pre>{reasoning}</pre>
    </details>
  );
});

const BOTTOM_THRESHOLD_PX = 4;
const MIN_SCROLLBAR_THUMB_HEIGHT = 24;

interface ScrollbarMetrics {
  maxScroll: number;
  scrollTop: number;
  thumbHeight: number;
  thumbOffset: number;
}

const clamp = (value: number, minimum: number, maximum: number) => Math.min(Math.max(value, minimum), maximum);

export function getConversationScrollbarMetrics(
  scrollHeight: number,
  clientHeight: number,
  trackHeight: number,
  scrollTop: number,
): ScrollbarMetrics | null {
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  if (maxScroll === 0 || trackHeight <= 0) return null;
  const thumbHeight = Math.min(trackHeight, Math.max(MIN_SCROLLBAR_THUMB_HEIGHT, trackHeight * clientHeight / scrollHeight));
  const maxThumbOffset = trackHeight - thumbHeight;
  const boundedScrollTop = clamp(scrollTop, 0, maxScroll);
  return {
    maxScroll,
    scrollTop: boundedScrollTop,
    thumbHeight,
    thumbOffset: maxThumbOffset * boundedScrollTop / maxScroll,
  };
}

type ScrollbarMetricsSetter = Dispatch<SetStateAction<ScrollbarMetrics | null>>;

interface ConversationScrollbarProps {
  scrollerId: string;
  trackRef: Ref<HTMLDivElement>;
  thumbRef: Ref<HTMLDivElement>;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onDragEnd: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}

const ConversationScrollbar = memo(function ConversationScrollbar({ scrollerId, trackRef, thumbRef, onPointerDown, onPointerMove, onDragEnd, onKeyDown, metricsSetterRef }: ConversationScrollbarProps & { metricsSetterRef: Ref<ScrollbarMetricsSetter> }) {
  const [metrics, setMetrics] = useState<ScrollbarMetrics | null>(null);
  useImperativeHandle(metricsSetterRef, () => setMetrics, []);
  return (
    <div
      ref={trackRef}
      className="conversation-scrollbar"
      role="scrollbar"
      aria-label="Conversation scroll position"
      aria-controls={scrollerId}
      aria-orientation="vertical"
      aria-valuemin={0}
      aria-valuemax={Math.round(metrics?.maxScroll ?? 0)}
      aria-valuenow={Math.round(metrics?.scrollTop ?? 0)}
      tabIndex={metrics ? 0 : -1}
      data-visible={Boolean(metrics)}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onDragEnd}
      onPointerCancel={onDragEnd}
      onKeyDown={onKeyDown}
    >
      <div
        ref={thumbRef}
        className="conversation-scrollbar-thumb"
        style={metrics ? { height: `${metrics.thumbHeight}px`, transform: `translateY(${metrics.thumbOffset}px)` } : undefined}
      />
    </div>
  );
});

const timelineItemKey = (_index: number, id: string) => id;

export function followsMessage(previousEntry: { kind: string } | undefined): boolean {
  return previousEntry?.kind === 'message';
}

interface CoalescedTimeline {
  order: readonly string[];
  waitPollCountById: Record<string, number>;
}

function subagentWaitTarget(tool: ToolExecution | undefined): string | null {
  if (!tool || tool.name !== 'subagent_manage' || tool.status === 'error') return null;
  try {
    const input = JSON.parse(tool.input) as Record<string, unknown>;
    if (input.action !== 'wait') return null;
    const targets = Array.isArray(input.runIds) ? input.runIds : Array.isArray(input.runs) ? input.runs : null;
    if (!targets?.length || targets.some((target) => typeof target !== 'string')) return null;
    return JSON.stringify([...targets].sort());
  } catch {
    return null;
  }
}

export function coalesceSubagentWaitPolls(
  order: readonly string[],
  timelineById: Record<string, TimelineEntity>,
  toolsById: Record<string, ToolExecution>,
): CoalescedTimeline {
  let coalesced: string[] | undefined;
  const waitPollCountById: Record<string, number> = {};
  let activeTarget: string | null = null;
  let activeCount = 0;

  for (let index = 0; index < order.length; index++) {
    const id = order[index]!;
    const entry = timelineById[id];
    const target = entry?.kind === 'tool' ? subagentWaitTarget(toolsById[entry.toolCallId]) : null;
    if (target !== null && target === activeTarget) {
      coalesced ??= order.slice(0, index);
      const previousId = coalesced.at(-1)!;
      coalesced[coalesced.length - 1] = id;
      delete waitPollCountById[previousId];
      activeCount += 1;
      waitPollCountById[id] = activeCount;
      continue;
    }

    coalesced?.push(id);
    activeTarget = target;
    activeCount = target === null ? 0 : 1;
  }

  return { order: coalesced ?? order, waitPollCountById };
}

const scrollerIsAtBottom = (scroller: HTMLElement) =>
  scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= BOTTOM_THRESHOLD_PX;

const FIRST_ITEM_INDEX = 1_000_000_000;

function headShift(previous: readonly string[], next: readonly string[], isHeader: (id: string) => boolean): number {
  const anchorIndex = previous.findIndex((id) => !isHeader(id));
  if (anchorIndex >= 0 && next[anchorIndex] === previous[anchorIndex]) return 0;
  const nextIndexById = new Map(next.map((id, index) => [id, index]));
  for (let index = 0; index < previous.length; index += 1) {
    const nextIndex = nextIndexById.get(previous[index]!);
    if (nextIndex !== undefined && !isHeader(previous[index]!)) return nextIndex - index;
  }
  return 0;
}

const TimelineRow = memo(function TimelineRow({ id, waitPollCount, expansionCommand }: { id: string; waitPollCount?: number | undefined; expansionCommand: DetailExpansionCommand }) {
  const entry = useRuntimeStore((state) => state.timelineById[id]);
  if (!entry) return null;
  if (entry.kind === 'message') return <MessageRow messageId={entry.messageId} />;
  if (entry.kind === 'reasoning') return <ReasoningRow messageId={entry.messageId} expansionCommand={expansionCommand} />;
  if (entry.kind === 'tool') return <ToolCard toolCallId={entry.toolCallId} waitPollCount={waitPollCount} expansionCommand={expansionCommand} />;
  if (entry.kind === 'error') {
    return (
      <div className="timeline-notice timeline-notice--error" role="alert">
        <CircleAlert size={15} /><span><strong>{entry.error.message}</strong>{entry.error.actionable && <small>{entry.error.actionable}</small>}</span>
      </div>
    );
  }
  const Icon = entry.phase === 'failed' ? CircleAlert : FoldVertical;
  const text = entry.phase === 'started'
    ? 'Compacting context…'
    : entry.phase === 'failed'
      ? entry.error?.message ?? 'Conversation context could not be compacted.'
      : entry.aborted ? 'Compaction cancelled' : 'Context compacted';
  return <div className={`timeline-notice${entry.phase === 'failed' ? ' timeline-notice--error' : ''}`} role={entry.phase === 'failed' ? 'alert' : undefined}><Icon size={15} aria-hidden="true" /><span>{text}{entry.error?.actionable && <small>{entry.error.actionable}</small>}</span></div>;
});

/** The same timeline surface accepts reviewed browser excerpts, never fake PiEvents. */
export function ConversationTimeline(props: { expansionCommand?: DetailExpansionCommand } = {}) {
  const source = useRuntimeStore((state) => state.source);
  const snapshot = useRuntimeStore((state) => state.snapshot);
  if (source === 'desktop') return <DesktopConversationTimeline {...props} />;
  const items = snapshot?.items ?? [];
  const web = getWebApiOptional();
  const stateKey = JSON.stringify(['network', web?.origin, web?.hostId, web?.authenticatedSessionId,
    snapshot?.header.serverEpoch, snapshot?.header.workspaceId, snapshot?.header.workspaceGeneration, snapshot?.header.sessionId]);
  return <section className="conversation" aria-label="Conversation timeline" data-entry-count={items.length}>
    {snapshot && items.length === 0 && <span className="visually-hidden">No recent messages in this snapshot.</span>}
    <Virtuoso className="conversation-virtuoso" data={items} computeItemKey={(_index, item) => JSON.stringify([stateKey, item.kind, item.id])}
      itemContent={(_index, item) => <div className="timeline-row" data-entry-kind={item.kind}>
        <article className={`chat-message chat-message--${item.kind === 'message' ? item.role : 'tool'}`} aria-label={item.kind === 'tool' ? 'Tool excerpt' : 'Message excerpt'}>
          <strong>{item.kind === 'message' ? item.role ?? 'message' : item.name ?? 'tool'}{item.status ? ` · ${item.status}` : ''}</strong>
          {item.kind === 'message' && item.role === 'assistant' && !item.clipped
            ? <AssistantMarkdown text={item.text} interpretOpenUI allowMedia={false} isStreaming={Boolean(snapshot?.header.controls.streaming && item.id === items.at(-1)?.id)} stateKey={JSON.stringify([stateKey, item.id])} />
            : <p className="message-plain" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.kind === 'message' ? <span className="message-prose">{item.text}</span> : item.text}</p>}
          <small>{item.clipped && 'Text clipped in this display. '}{item.mediaOmitted && 'Media omitted. '}
            {item.historyOmitted !== undefined && `${item.historyOmitted} earlier items omitted.`}</small>
        </article>
      </div>} />
  </section>;
}

const DesktopConversationTimeline = memo(function DesktopConversationTimeline({ expansionCommand: requestedExpansion }: { expansionCommand?: DetailExpansionCommand } = {}) {
  const order = useRuntimeStore((state) => state.timelineOrder);
  const visibleOrder = useRuntimeStore((state) => state.visibleTimelineOrder);
  const timelineVersion = useRuntimeStore((state) => state.timelineVersion);
  const waitPollVersion = useRuntimeStore((state) => state.waitPollVersion);
  const timelineById = useRuntimeStore.getState().timelineById;
  const { order: displayOrder, waitPollCountById } = useMemo(() => {
    // Tool output updates do not change wait-poll grouping. Recompute only when
    // timeline structure or a wait tool's lifecycle changes.
    const { timelineById, toolsById, toolOrder } = useRuntimeStore.getState();
    if (toolOrder.length < 2) return { order: visibleOrder, waitPollCountById: {} as Record<string, number> };
    return coalesceSubagentWaitPolls(visibleOrder, timelineById, toolsById);
  }, [timelineVersion, visibleOrder, waitPollVersion]);
  const projectPath = useRuntimeStore((state) => state.runtime.project?.path ?? null);
  const sessionId = useRuntimeStore((state) => state.runtime.sessionId);
  const hasHistoricalTimeline = useRuntimeStore((state) => state.runtime.messages.length > 0 || Boolean(state.runtime.tools?.length));
  const timelineSessionKey = detailSessionKey(projectPath, sessionId);
  const expansionCommand = useMemo(() => requestedExpansion?.sessionKey === timelineSessionKey
    ? requestedExpansion
    : { sessionKey: timelineSessionKey, revision: 0, expanded: false }, [requestedExpansion, timelineSessionKey]);
  const headRef = useRef({ sessionKey: timelineSessionKey, order: displayOrder, firstItemIndex: FIRST_ITEM_INDEX });
  if (headRef.current.order !== displayOrder || headRef.current.sessionKey !== timelineSessionKey) {
    const previous = headRef.current;
    const { messagesById } = useRuntimeStore.getState();
    const isHeader = (id: string) => {
      const entry = timelineById[id];
      return entry?.kind === 'message' && (messagesById[entry.messageId]?.timelinePosition ?? 0) < 0;
    };
    headRef.current = {
      sessionKey: timelineSessionKey,
      order: displayOrder,
      firstItemIndex: previous.sessionKey === timelineSessionKey ? previous.firstItemIndex - headShift(previous.order, displayOrder, isHeader) : FIRST_ITEM_INDEX,
    };
  }
  const { firstItemIndex } = headRef.current;
  const historyRequestRef = useRef<symbol | null>(null);
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  const positionedSessionRef = useRef<string | null>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);
  const canShowFind = useCallback(() => Boolean(scrollerRef.current?.getClientRects().length), []);
  const [match, setMatch] = useState<{ id: string; query: string } | null>(null);
  const pendingMatch = useRef<typeof match>(null);
  const matchMeasurement = useRef<MutationObserver | null>(null);
  const searching = useRef(false);
  const scrollerId = useId();
  const scrollbarTrackRef = useRef<HTMLDivElement>(null);
  const scrollbarThumbRef = useRef<HTMLDivElement>(null);
  const draggedPointerIdRef = useRef<number | null>(null);
  const dragOffsetRef = useRef(0);
  const pinnedToBottomRef = useRef(false);
  const flightDeckJump = useUiStore((state) => state.flightDeckJump);
  const clearFlightDeckJump = useUiStore((state) => state.clearFlightDeckJump);
  const showToast = useUiStore((state) => state.showToast);
  const userScrollIntentRef = useRef(false);
  const userScrollIntentFrameRef = useRef<number | null>(null);
  const followFrameRef = useRef<number | null>(null);
  const scrollbarFrameRef = useRef<number | null>(null);
  const [scrollerElement, setScrollerElement] = useState<HTMLElement | null>(null);
  const scrollbarMetricsSetterRef = useRef<ScrollbarMetricsSetter>(null);

  const cancelScheduledFollow = useCallback(() => {
    if (followFrameRef.current !== null) {
      window.cancelAnimationFrame(followFrameRef.current);
      followFrameRef.current = null;
    }
  }, []);

  useLayoutEffect(() => {
    if (!timelineSessionKey) {
      positionedSessionRef.current = null;
      return;
    }
    if (visibleOrder.length === 0 || positionedSessionRef.current === timelineSessionKey) return;
    const virtuoso = virtuosoRef.current;
    if (!virtuoso) return;
    positionedSessionRef.current = timelineSessionKey;
    // A new live conversation is already visible and follows the pinned-scroll
    // path. Historical sessions instead open at their absolute final item.
    pinnedToBottomRef.current = true;
    if (hasHistoricalTimeline) virtuoso.scrollToIndex({ index: 'LAST', align: 'end', behavior: 'auto' });
  }, [hasHistoricalTimeline, timelineSessionKey, visibleOrder.length]);

  useLayoutEffect(() => {
    if (!flightDeckJump || flightDeckJump.projectPath !== projectPath || flightDeckJump.sessionId !== sessionId) return;
    const targetId = flightDeckJump.target.kind === 'message'
      ? flightDeckJump.target.timelineId ?? `message:${flightDeckJump.target.messageId}`
      : flightDeckJump.target.kind === 'tool' ? `tool:${flightDeckJump.target.toolCallId}`
        : flightDeckJump.target.kind === 'error' ? flightDeckJump.target.timelineId : null;
    if (!targetId) return;
    const index = displayOrder.indexOf(targetId);
    if (index >= 0) {
      if (index < displayOrder.length - 1) {
        pinnedToBottomRef.current = false;
        cancelScheduledFollow();
      }
      virtuosoRef.current?.scrollToIndex({ index, align: 'center', behavior: 'auto' });
      if (flightDeckJump.target.kind === 'tool') return;
    } else {
      showToast({ kind: 'info', title: 'Activity not retained', message: flightDeckJump.target.kind === 'tool'
        ? 'That tool execution is not shown in the conversation.' : 'That conversation activity is no longer kept.' });
    }
    clearFlightDeckJump(flightDeckJump.nonce);
  }, [cancelScheduledFollow, clearFlightDeckJump, displayOrder, flightDeckJump, projectPath, sessionId, showToast]);

  const readScrollbarMetrics = useCallback(() => {
    const scroller = scrollerRef.current;
    const track = scrollbarTrackRef.current;
    if (!scroller || !track) return null;
    return getConversationScrollbarMetrics(scroller.scrollHeight, scroller.clientHeight, track.clientHeight, scroller.scrollTop);
  }, []);

  const refreshScrollbar = useCallback(() => {
    const next = readScrollbarMetrics();
    scrollbarMetricsSetterRef.current?.((current) => (
      current?.maxScroll === next?.maxScroll
      && current?.scrollTop === next?.scrollTop
      && current?.thumbHeight === next?.thumbHeight
      && current?.thumbOffset === next?.thumbOffset
        ? current
        : next
    ));
  }, [readScrollbarMetrics]);

  const scheduleScrollbarRefresh = useCallback(() => {
    if (scrollbarFrameRef.current !== null) return;
    scrollbarFrameRef.current = window.requestAnimationFrame(() => {
      refreshScrollbar();
      scrollbarFrameRef.current = null;
    });
  }, [refreshScrollbar]);

  const markUserScrollIntent = useCallback(() => {
    // Cancel our pending frame before the browser applies manual scrolling.
    pendingMatch.current = null;
    matchMeasurement.current?.disconnect();
    matchMeasurement.current = null;
    cancelScheduledFollow();
    userScrollIntentRef.current = true;
    if (userScrollIntentFrameRef.current !== null) window.cancelAnimationFrame(userScrollIntentFrameRef.current);
    userScrollIntentFrameRef.current = window.requestAnimationFrame(() => {
      userScrollIntentRef.current = false;
      userScrollIntentFrameRef.current = null;
    });
  }, [cancelScheduledFollow]);

  const updatePinnedState = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const atBottom = scrollerIsAtBottom(scroller);
    // Virtuoso and browser scroll anchoring both emit native scroll events while
    // a growing row is measured. Only explicit input may unpin the conversation.
    if (atBottom || userScrollIntentRef.current) pinnedToBottomRef.current = atBottom;
  }, []);

  const handleAtBottomChange = useCallback((atBottom: boolean) => {
    updatePinnedState();
    if (atBottom && !searching.current) useRuntimeStore.getState().releaseHistory();
  }, [updatePinnedState]);

  const loadOlderHistory = useCallback(async () => {
    const { runtime, messagesById, sessionSwitchGeneration } = useRuntimeStore.getState();
    const sessionId = runtime.sessionId;
    const before = findHistoryBoundary(messagesById)?.historyOmitted;
    const api = getDesktopApiOptional();
    if (!sessionId || before === undefined || !api || historyRequestRef.current) return;
    const request = Symbol();
    historyRequestRef.current = request;
    const current = () => {
      const state = useRuntimeStore.getState();
      return historyRequestRef.current === request && state.sessionSwitchGeneration === sessionSwitchGeneration
        && state.runtime.sessionId === sessionId && state.runtime.project?.path === runtime.project?.path && getDesktopApiOptional() === api;
    };
    try {
      const page = await api.loadHistoryPage({ sessionId, before });
      if (current()) {
        if (page.start >= before) throw new Error('History unavailable');
        useRuntimeStore.getState().prependHistory(sessionId, before, page);
      }
    } catch {
      if (current()) showToast({ kind: 'error', title: 'Earlier messages unavailable', message: 'Try loading them again.' });
    } finally { if (historyRequestRef.current === request) historyRequestRef.current = null; }
  }, [showToast]);
  useLayoutEffect(() => () => { historyRequestRef.current = null; }, [timelineSessionKey]);

  const bindScroller = useCallback((target: HTMLElement | Window | null) => {
    const nextScroller = target instanceof HTMLElement ? target : null;
    if (scrollerRef.current === nextScroller) return;
    scrollerRef.current?.removeEventListener('scroll', updatePinnedState);
    scrollerRef.current?.removeEventListener('wheel', markUserScrollIntent);
    scrollerRef.current?.removeEventListener('touchmove', markUserScrollIntent);
    scrollerRef.current?.removeEventListener('keydown', markUserScrollIntent);
    scrollerRef.current = nextScroller;
    setScrollerElement(nextScroller);
    nextScroller?.addEventListener('scroll', updatePinnedState, { passive: true });
    nextScroller?.addEventListener('wheel', markUserScrollIntent, { passive: true });
    nextScroller?.addEventListener('touchmove', markUserScrollIntent, { passive: true });
    nextScroller?.addEventListener('keydown', markUserScrollIntent);
  }, [markUserScrollIntent, updatePinnedState]);

  const scheduleFollow = useCallback(() => {
    if (!pinnedToBottomRef.current || followFrameRef.current !== null) return;
    followFrameRef.current = window.requestAnimationFrame(() => {
      followFrameRef.current = null;
      const scroller = scrollerRef.current;
      if (!scroller || !pinnedToBottomRef.current || userScrollIntentRef.current) return;
      const bottom = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      if (Math.abs(scroller.scrollTop - bottom) > 0.5) scroller.scrollTop = bottom;
      refreshScrollbar();
    });
  }, [refreshScrollbar]);

  useLayoutEffect(() => {
    if (!scrollerElement) return;
    const observer = new ResizeObserver(() => { refreshScrollbar(); scheduleFollow(); });
    scrollerElement.addEventListener('scroll', scheduleScrollbarRefresh, { passive: true });
    observer.observe(scrollerElement);
    if (scrollbarTrackRef.current) observer.observe(scrollbarTrackRef.current);
    refreshScrollbar();
    return () => {
      scrollerElement.removeEventListener('scroll', scheduleScrollbarRefresh);
      observer.disconnect();
    };
  }, [refreshScrollbar, scheduleFollow, scheduleScrollbarRefresh, scrollerElement]);

  const handleListHeightChange = useCallback(() => {
    if (pinnedToBottomRef.current) scheduleFollow();
    else scheduleScrollbarRefresh();
  }, [scheduleFollow, scheduleScrollbarRefresh]);

  useEffect(() => {
    const unsubscribe = useRuntimeStore.subscribe((next, previous) => {
      const sessionChanged = next.runtime.sessionId !== previous.runtime.sessionId
        || next.runtime.project?.path !== previous.runtime.project?.path;
      if (sessionChanged) {
        cancelScheduledFollow();
        scheduleScrollbarRefresh();
        return;
      }

      let promptAppended = false;
      if (next.visibleTimelineOrder !== previous.visibleTimelineOrder
        && (next.runtime.streaming || next.runtime.activeSessionRunning || previous.runtime.streaming || previous.runtime.activeSessionRunning)) {
        // A transport batch can append the prompt, response, and first tool together.
        for (let index = next.visibleTimelineOrder.length - 1; index >= 0; index -= 1) {
          const id = next.visibleTimelineOrder[index]!;
          if (previous.visibleTimelineIds.has(id)) break;
          const entry = next.timelineById[id];
          if (entry?.kind === 'message' && next.messagesById[entry.messageId]?.role === 'user') {
            promptAppended = true;
            break;
          }
        }
      }
      if (promptAppended && !userScrollIntentRef.current) {
        // Sending a prompt is an explicit request to see the new prompt and
        // its response. This override expires as soon as the user scrolls.
        pinnedToBottomRef.current = true;
      }

      const outputChanged = next.visibleTimelineOrder !== previous.visibleTimelineOrder
        || next.timelineVersion !== previous.timelineVersion
        || next.messagesVersion !== previous.messagesVersion
        || next.reasoningVersion !== previous.reasoningVersion
        || next.toolsVersion !== previous.toolsVersion
        || (previous.runtime.streaming && !next.runtime.streaming);
      if (outputChanged) scheduleFollow();
    });

    return () => {
      unsubscribe();
      cancelScheduledFollow();
      if (scrollbarFrameRef.current !== null) window.cancelAnimationFrame(scrollbarFrameRef.current);
      if (userScrollIntentFrameRef.current !== null) window.cancelAnimationFrame(userScrollIntentFrameRef.current);
      scrollerRef.current?.removeEventListener('scroll', updatePinnedState);
      scrollerRef.current?.removeEventListener('wheel', markUserScrollIntent);
      scrollerRef.current?.removeEventListener('touchmove', markUserScrollIntent);
      scrollerRef.current?.removeEventListener('keydown', markUserScrollIntent);
    };
  }, [cancelScheduledFollow, markUserScrollIntent, scheduleFollow, scheduleScrollbarRefresh, updatePinnedState]);

  const scrollToThumbOffset = useCallback((offset: number) => {
    const scroller = scrollerRef.current;
    const track = scrollbarTrackRef.current;
    const metrics = readScrollbarMetrics();
    if (!scroller || !track || !metrics) return;
    const maxThumbOffset = track.clientHeight - metrics.thumbHeight;
    const boundedOffset = clamp(offset, 0, maxThumbOffset);
    scroller.scrollTop = maxThumbOffset > 0 ? boundedOffset / maxThumbOffset * metrics.maxScroll : 0;
    pinnedToBottomRef.current = scrollerIsAtBottom(scroller);
    refreshScrollbar();
  }, [readScrollbarMetrics, refreshScrollbar]);

  const handleScrollbarPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    markUserScrollIntent();
    const metrics = readScrollbarMetrics();
    const track = scrollbarTrackRef.current;
    if (!metrics || !track) return;
    event.preventDefault();
    const thumb = scrollbarThumbRef.current;
    const thumbRect = thumb?.getBoundingClientRect();
    dragOffsetRef.current = thumbRect && event.clientY >= thumbRect.top && event.clientY <= thumbRect.bottom
      ? event.clientY - thumbRect.top
      : metrics.thumbHeight / 2;
    draggedPointerIdRef.current = event.pointerId;
    track.setPointerCapture(event.pointerId);
    scrollToThumbOffset(event.clientY - track.getBoundingClientRect().top - dragOffsetRef.current);
  }, [markUserScrollIntent, readScrollbarMetrics, scrollToThumbOffset]);

  const handleScrollbarPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (draggedPointerIdRef.current !== event.pointerId) return;
    event.preventDefault();
    const track = scrollbarTrackRef.current;
    if (track) scrollToThumbOffset(event.clientY - track.getBoundingClientRect().top - dragOffsetRef.current);
  }, [scrollToThumbOffset]);

  const finishScrollbarDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (draggedPointerIdRef.current !== event.pointerId) return;
    draggedPointerIdRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }, []);

  const handleScrollbarKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const lineStep = Math.max(40, Math.round(scroller.clientHeight / 10));
    const pageStep = Math.max(lineStep, Math.round(scroller.clientHeight * 0.9));
    let nextScrollTop: number | null = null;
    if (event.key === 'Home') nextScrollTop = 0;
    else if (event.key === 'End') nextScrollTop = scroller.scrollHeight;
    else if (event.key === 'PageUp') nextScrollTop = scroller.scrollTop - pageStep;
    else if (event.key === 'PageDown') nextScrollTop = scroller.scrollTop + pageStep;
    else if (event.key === 'ArrowUp') nextScrollTop = scroller.scrollTop - lineStep;
    else if (event.key === 'ArrowDown') nextScrollTop = scroller.scrollTop + lineStep;
    if (nextScrollTop === null) return;
    event.preventDefault();
    markUserScrollIntent();
    if (event.key === 'End' && virtuosoRef.current) {
      pinnedToBottomRef.current = true;
      virtuosoRef.current.scrollToIndex({ index: 'LAST', align: 'end', behavior: 'auto' });
    } else {
      // Virtuoso retries an index jump if streaming rows resize. Supersede
      // any in-flight End before setting the exact top, or the next
      // measurement can drag a reader back to the newest answer.
      if (event.key === 'Home') {
        pinnedToBottomRef.current = false;
        virtuosoRef.current?.scrollToIndex({ index: 0, align: 'start', behavior: 'auto' });
      }
      scroller.scrollTop = nextScrollTop;
      pinnedToBottomRef.current = scrollerIsAtBottom(scroller);
    }
    refreshScrollbar();
  }, [markUserScrollIntent, refreshScrollbar]);

  const find = useCallback((index: number, query: string) => {
    searching.current = Boolean(query);
    const id = headRef.current.order[index];
    pendingMatch.current = id ? { id, query } : null;
    setMatch(pendingMatch.current);
    if (!id) return;
    pinnedToBottomRef.current = false;
    cancelScheduledFollow();
    if (index === 0 && scrollerRef.current) {
      virtuosoRef.current?.scrollToIndex({ index: 0, align: 'start', behavior: 'auto' });
      scrollerRef.current.scrollTop = 0;
    } else virtuosoRef.current?.scrollToIndex({ index, align: 'center', behavior: 'auto' });
  }, [cancelScheduledFollow]);
  const highlight = useCallback((row: HTMLDivElement | null) => {
    matchMeasurement.current?.disconnect();
    matchMeasurement.current = null;
    if (!globalThis.CSS?.highlights) return;
    CSS.highlights.delete('fate-chat-match');
    const message = row?.querySelector('.chat-message');
    if (!row || !message || !match?.query) return;
    const nodes = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
    const ranges: Range[] = [];
    for (let node = nodes.nextNode(); node && ranges.length < 200; node = nodes.nextNode()) {
      const text = node.textContent?.toLowerCase() ?? '';
      for (let start = text.indexOf(match.query); start !== -1 && ranges.length < 200; start = text.indexOf(match.query, start + match.query.length)) {
        if (start + match.query.length > (node.textContent?.length ?? 0)) break;
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + match.query.length);
        ranges.push(range);
      }
    }
    CSS.highlights.set('fate-chat-match', new Highlight(...ranges));
    // Virtuoso positions by estimated row sizes. Once measured, the target
    // may be just outside the viewport or deep inside a multi-page answer.
    let remaining = 6;
    const reveal = () => {
      const scroller = scrollerRef.current;
      if (!scroller || !row.isConnected || pendingMatch.current !== match) return;
      const viewport = scroller.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      // Jumping deep into a tall answer while Virtuoso still uses its height
      // estimate can unmount the match. Wait for the list to publish the
      // measured size, even on a slow layout or after changing zoom.
      const item = row.parentElement;
      const known = Number(item?.dataset.knownSize);
      if (item && box.height > viewport.height && known < box.height - 1) {
        const observer = new MutationObserver(() => {
          observer.disconnect();
          if (matchMeasurement.current !== observer) return;
          matchMeasurement.current = null;
          requestAnimationFrame(reveal);
        });
        matchMeasurement.current = observer;
        observer.observe(item, { attributes: true, attributeFilter: ['data-known-size'] });
        return;
      }
      const target = box.height > viewport.height ? ranges[0]?.getBoundingClientRect() ?? box : box;
      const offset = target.top - viewport.top - Math.max(0, (viewport.height - target.height) / 2);
      if (Math.abs(offset) > 1) scroller.scrollTop += offset;
      if (--remaining > 0) requestAnimationFrame(reveal);
      else pendingMatch.current = null;
    };
    requestAnimationFrame(reveal);
  }, [match]);
  const renderTimelineItem = useCallback((index: number, id: string) => {
    const position = index - firstItemIndex;
    const item = timelineById[id];
    const earlier = item?.kind === 'message' ? useRuntimeStore.getState().messagesById[item.messageId]?.historyOmitted : undefined;
    if (earlier !== undefined) return <button type="button" className="chat-history-more" onClick={() => void loadOlderHistory()}>
      <History size={14} />{earlier.toLocaleString()} earlier {earlier === 1 ? 'entry' : 'entries'}
    </button>;
    const previousEntry = position > 0 ? timelineById[displayOrder[position - 1] ?? ''] : undefined;
    return <div className="timeline-row" data-entry-kind={item?.kind} data-follows-message={followsMessage(previousEntry) || undefined}
      ref={match?.id === id ? highlight : undefined} data-find-match={match?.id === id || undefined}>
      <TimelineRow id={id} waitPollCount={waitPollCountById[id]} expansionCommand={expansionCommand} />
    </div>;
  }, [displayOrder, expansionCommand, firstItemIndex, highlight, loadOlderHistory, match, timelineById, waitPollCountById]);

  return (
    <ConversationImageViewerProvider>
      {timelineSessionKey && <ChatFind key={timelineSessionKey} order={displayOrder} find={find} loadEarlier={loadOlderHistory} canShow={canShowFind} />}
      <div className="conversation conversation--desktop" aria-label="Conversation timeline" aria-live="polite" data-entry-count={order.length} data-visible-entry-count={displayOrder.length}>
      <Virtuoso
        key={timelineSessionKey ?? 'no-session'}
        ref={virtuosoRef}
        id={scrollerId}
        className="conversation-virtuoso"
        data={displayOrder}
        firstItemIndex={firstItemIndex}
        computeItemKey={timelineItemKey}
        itemContent={renderTimelineItem}
        scrollerRef={bindScroller}
        atBottomStateChange={handleAtBottomChange}
        startReached={loadOlderHistory}
        totalListHeightChanged={handleListHeightChange}
        atBottomThreshold={BOTTOM_THRESHOLD_PX}
        initialTopMostItemIndex={hasHistoricalTimeline && visibleOrder.length > 0 ? { index: 'LAST', align: 'end', behavior: 'auto' } : undefined}
        followOutput={false}
        increaseViewportBy={{ top: 560, bottom: 400 }}
        defaultItemHeight={120}
      />
      <ConversationScrollbar
        scrollerId={scrollerId}
        trackRef={scrollbarTrackRef}
        thumbRef={scrollbarThumbRef}
        onPointerDown={handleScrollbarPointerDown}
        onPointerMove={handleScrollbarPointerMove}
        onDragEnd={finishScrollbarDrag}
        onKeyDown={handleScrollbarKeyDown}
        metricsSetterRef={scrollbarMetricsSetterRef}
      />
      </div>
    </ConversationImageViewerProvider>
  );
});
