import { getFateApi, getFateApiOptional, getWebApiOptional } from '../../platform/api';
import { Check, CircleStop, Copy, LoaderCircle, Mailbox, MessageSquarePlus, Pencil, Send, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { RuntimeState, SubagentControlInput, SubagentRun } from '../../../shared/contracts/ipc';
import { childAgentDisplayName, childAgentHandle } from '../../lib/childAgentIdentity';
import { AppTooltip } from '../../components/AppTooltip';
import { useSkinComponents } from '../../skins/SkinProvider';
import { draftScopeKey, useScopedDraft } from '../goalmaxxing/scopedDraft';
const agentDrafts = new Map<string, string>();
import { writeClipboardText } from '../../lib/clipboard';
import { canMutateNetwork, useRuntimeStore, type NetworkAgent } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';

type EditorMode = 'message' | 'rename' | null;
type SubagentControlTarget = Pick<SubagentRun, 'id' | 'handle' | 'displayName' | 'status' | 'mailbox'>;

function applyControlState(origin: RuntimeState, state: RuntimeState): void {
  const current = useRuntimeStore.getState().runtime;
  const selectionIsOrigin = current.sessionId === origin.sessionId && current.project?.path === origin.project?.path;
  const resultIsCurrent = current.sessionId === state.sessionId && current.project?.path === state.project?.path;
  if (selectionIsOrigin || resultIsCurrent) useRuntimeStore.getState().setRuntime(state);
}

export function SubagentControls({ run, compact = false }: { run: SubagentControlTarget | NetworkAgent; compact?: boolean }) {
  const { ActionContent } = useSkinComponents();
  const web = getWebApiOptional();
  const networkBusy = useRuntimeStore((state) => state.networkBusy);
  const originScope = draftScopeKey(web);
  const [mode, setMode] = useState<EditorMode>(null);
  const [value, setValue] = useScopedDraft(agentDrafts, `${draftScopeKey(web)}:agent:${run.id}:${mode ?? 'message'}`,
    () => mode === 'rename' && 'mailbox' in run ? run.displayName ?? '' : '');
  const [busy, setBusy] = useState<SubagentControlInput['action'] | 'copy' | null>(null);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | null>(null);
  const handle = 'mailbox' in run ? childAgentHandle(run) : run.id;
  const mention = handle ? `@${handle}` : null;
  const target = mention ?? run.id;
  const label = mention ?? childAgentDisplayName('mailbox' in run ? run : {});
  const active = run.status === 'running' || run.status === 'queued';
  const canSteer = run.status === 'running';
  const canFollowUp = 'mailbox' in run && run.mailbox.state === 'available';
  const canMessage = canSteer || canFollowUp;
  const messageAction = canSteer ? 'steer' as const : 'followUp' as const;
  const messageLabel = canSteer ? 'Send instruction' : 'Follow up';

  useEffect(() => () => {
    if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
  }, []);

  const control = async (input: SubagentControlInput) => {
    if (busy) return false;
    if (web) {
      if (originScope !== draftScopeKey(web)) return false;
      return useRuntimeStore.getState().runNetworkMutation(web, 'agent.control', (scope) => web.controlAgent(scope, input));
    }
    if (!getFateApiOptional() || typeof getFateApiOptional()?.controlSubagent !== 'function') return false;
    const origin = useRuntimeStore.getState().runtime;
    setBusy(input.action);
    try {
      const state = await getFateApi().controlSubagent(input);
      applyControlState(origin, state);
      return true;
    } catch (error) {
      useUiStore.getState().showToast({
        kind: 'error',
        title: 'Agent control failed',
        message: error instanceof Error ? error.message : 'The child session could not be changed.',
      });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const copyMention = async () => {
    if (busy || !mention) return;
    setBusy('copy');
    try {
      await writeClipboardText(mention);
      setCopied(true);
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => {
        copiedTimer.current = null;
        setCopied(false);
      }, 1_200);
    } catch {
      useUiStore.getState().showToast({ kind: 'error', title: 'Copy failed', message: 'The system clipboard is unavailable.' });
    } finally {
      setBusy(null);
    }
  };

  const openEditor = (nextMode: Exclude<EditorMode, null>) => {
    // The scoped mode-specific draft survives read refreshes and uncertainty.
    setMode(nextMode);
  };

  const submitEditor = async () => {
    const clean = value.trim();
    if (!clean || !mode) return;
    const succeeded = mode === 'rename'
      ? await control({ action: 'rename', target, displayName: clean })
      : await control({ action: messageAction, target, message: clean });
    if (succeeded) {
      setMode(null);
      setValue('');
    }
  };

  const editorKeyDown = (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      setMode(null);
      setValue('');
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submitEditor();
    }
  };

  const unavailable = Boolean(busy) || networkBusy || Boolean(web && !canMutateNetwork(web, 'agent.control'));
  return (
    <div className={`subagent-controls${compact ? ' subagent-controls--compact' : ''}`}>
      {!('mailbox' in run) && <small>Mailbox availability and display name are omitted from this bounded view. No idle follow-up grant is inferred.</small>}
      <div className="subagent-control-actions">
        {active ? (
          <AppTooltip content={`Stop ${label}`}>
            <button
              className="subagent-control-danger"
              type="button"
              aria-label={`Stop ${label}`}
              disabled={unavailable}
              onClick={() => void control({ action: 'cancel', target, reason: 'Stopped from the Agents inspector.' })}
            >
              <ActionContent text={busy === 'cancel' ? '~' : 'stop'}>{busy === 'cancel' ? <LoaderCircle className="tool-spinner" size={13} /> : <CircleStop size={13} />}
              {!compact && <span className="icon-label">Stop</span>}</ActionContent>
            </button>
          </AppTooltip>
        ) : null}
        {canFollowUp ? (
          <AppTooltip content={`Close ${label} mailbox`}>
            <button
              type="button"
              aria-label={`Close ${label} mailbox`}
              disabled={unavailable}
              onClick={() => void control({ action: 'close', target })}
            >
              <ActionContent text={busy === 'close' ? '~' : 'close'} shortText={busy === 'close' ? '~' : 'cls'}>{busy === 'close' ? <LoaderCircle className="tool-spinner" size={13} /> : <Mailbox size={13} />}
              {!compact && <span className="icon-label">Close mailbox</span>}</ActionContent>
            </button>
          </AppTooltip>
        ) : null}
        {canMessage ? (
          <AppTooltip content={`${messageLabel} ${label}`}>
            <button type="button" aria-label={`${messageLabel} ${label}`} disabled={unavailable} data-active={mode === 'message'} onClick={() => openEditor('message')}>
              <ActionContent text="msg"><MessageSquarePlus size={13} />{!compact && <span className="icon-label">{messageLabel}</span>}</ActionContent>
            </button>
          </AppTooltip>
        ) : null}
        {mention ? <AppTooltip content={`Copy ${mention}`}>
          <button type="button" aria-label={`Copy ${mention}`} disabled={Boolean(busy)} onClick={() => void copyMention()}>
            <ActionContent text={copied ? 'ok' : 'copy'}>{busy === 'copy' || copied ? <Check size={13} /> : <Copy size={13} />}{!compact && <span className="icon-label">Copy mention</span>}</ActionContent>
          </button>
        </AppTooltip> : null}
        <AppTooltip content={`Rename ${label}`}>
          <button type="button" aria-label={`Rename ${label}`} disabled={unavailable} data-active={mode === 'rename'} onClick={() => openEditor('rename')}>
            <ActionContent text="name"><Pencil size={13} />{!compact && <span className="icon-label">Rename</span>}</ActionContent>
          </button>
        </AppTooltip>
      </div>
      {mode ? (
        <div className="subagent-control-editor">
          {mode === 'rename' ? (
            <input
              autoFocus
              aria-label={`Display name for ${label}`}
              value={value}
              maxLength={80}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={editorKeyDown}
            />
          ) : (
            <textarea
              autoFocus
              aria-label={`${messageLabel} ${label}`}
              placeholder={canSteer ? 'Adjust the active turn…' : 'Continue this child session…'}
              value={value}
              maxLength={canSteer ? 20_000 : 200_000}
              rows={compact ? 2 : 3}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={editorKeyDown}
            />
          )}
          <button type="button" aria-label={`Cancel ${mode}`} onClick={() => { setMode(null); setValue(''); }}><ActionContent text="x"><X size={13} /></ActionContent></button>
          <button type="button" aria-label={mode === 'rename' ? 'Save display name' : messageLabel} disabled={!value.trim() || unavailable} onClick={() => void submitEditor()}>
            <ActionContent text={busy ? '~' : mode === 'rename' ? 'save' : 'send'}>{busy ? <LoaderCircle className="tool-spinner" size={13} /> : mode === 'rename' ? <Check size={13} /> : <Send size={13} />}</ActionContent>
          </button>
        </div>
      ) : null}
    </div>
  );
}
