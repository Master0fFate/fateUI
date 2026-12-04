import { getFateApi, getFateApiOptional, getWebApiOptional } from '../../platform/api';
import type { InputOf } from '../../../shared/protocol/methods';
import { Archive, CircleStop, LoaderCircle, MessageSquarePlus, Send, Trash2, X } from 'lucide-react';
import { useRef, useState, type KeyboardEvent } from 'react';
import type { AgentTeamNode } from '../../../shared/contracts/multiAgent';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { useSkinComponents } from '../../skins/SkinProvider';
import { draftScopeKey, useScopedDraft } from '../goalmaxxing/scopedDraft';
const nodeDrafts = new Map<string, string>();
import { canMutateNetwork, useRuntimeStore, type NetworkTeamNode } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';

type Mode = 'message' | 'followUp' | null;

type NodeControlInput = Extract<InputOf<'team.control'>, { action: 'message' | 'followUp' | 'interrupt' | 'close' | 'standby' | 'release' | 'resume' }>;
export function AgentTeamControls({ teamId, node, compact = true }: { teamId: string; node: AgentTeamNode | NetworkTeamNode; compact?: boolean }) {
  const web = getWebApiOptional();
  const networkBusy = useRuntimeStore((state) => state.networkBusy);
  const label = node.handle ? `@${node.handle}` : node.path;
  const originScope = draftScopeKey(web);
  const { ActionContent } = useSkinComponents();
  const [mode, setMode] = useState<Mode>(null);
  const [value, setValue] = useScopedDraft(nodeDrafts, `${draftScopeKey(web)}:team:${teamId}:node:${node.id}:${mode ?? 'message'}`, () => '');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [controlError, setControlError] = useState<string | null>(null);
  const [confirmingRelease, setConfirmingRelease] = useState(false);
  const active = node.status === 'active' || node.status === 'creating';
  const canStandby = node.status === 'ready' || node.status === 'interrupted';
  const reusable = canStandby || node.status === 'standby';

  const unavailable = busy || networkBusy || Boolean(web && !canMutateNetwork(web, 'agent.control'));
  const control = async (input: NodeControlInput) => {
    if (busyRef.current || originScope !== draftScopeKey(web)) return false;
    if (!web && typeof getFateApiOptional()?.controlAgentTeam !== 'function') return false;
    const origin = useRuntimeStore.getState().runtime;
    busyRef.current = true;
    setBusy(true);
    setControlError(null);
    try {
      if (web) {
        const { operationId, ...named } = input; void operationId; // Wire operation identity is host-owned.
        const ok = await useRuntimeStore.getState().runNetworkMutation(web, 'agent.control', (scope) => web.controlTeam(scope, named));
        if (!ok) {
          if (input.action === 'release') setControlError(useRuntimeStore.getState().networkError ?? 'Release was not confirmed. Check the current agent state before trying again.');
          return false;
        }
      } else {
        const state = await getFateApi().controlAgentTeam(input);
        const current = useRuntimeStore.getState().runtime;
        if (current.sessionId !== origin.sessionId || current.project?.path !== origin.project?.path) return false;
        useRuntimeStore.getState().setRuntime(state);
      }
      setMode(null);
      setValue('');
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The Agent Team node could not be changed.';
      setControlError(message);
      useUiStore.getState().showToast({ kind: 'error', title: 'Agent Team control failed', message });
      return false;
    } finally { busyRef.current = false; setBusy(false); }
  };
  const submit = () => {
    const message = value.trim();
    if (!message || !mode) return;
    void control({ action: mode, teamId, target: node.id, message, operationId: crypto.randomUUID() });
  };
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); setMode(null); setValue(''); }
    else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); submit(); }
  };

  return (
    <div className={compact ? 'subagent-controls subagent-controls--compact' : 'subagent-controls'}>
      <div className="subagent-control-actions">
        {active ? <button type="button" title="Interrupt work and keep the session" className="subagent-control-danger" disabled={unavailable} aria-label={`Interrupt ${node.path} and preserve its session`} onClick={() => void control({ action: 'interrupt', teamId, target: node.id, reason: 'Interrupted from the Agents inspector.', operationId: crypto.randomUUID() })}><ActionContent text={busy ? '~' : 'stop'}>{busy ? <LoaderCircle className="tool-spinner" size={13} /> : <CircleStop size={13} />}</ActionContent></button> : null}
        <button type="button" title="Queue a message. This does not start a task." disabled={unavailable || node.status === 'released'} aria-label={`Queue message to ${node.path}`} data-active={mode === 'message'} onClick={() => setMode(mode === 'message' ? null : 'message')}><ActionContent text="msg"><MessageSquarePlus size={13} /></ActionContent></button>
        {reusable ? <button type="button" title="Create an executable follow-up task" disabled={unavailable} aria-label={`Create follow-up task for ${node.path}`} data-active={mode === 'followUp'} onClick={() => setMode(mode === 'followUp' ? null : 'followUp')}><ActionContent text="task"><Send size={13} /></ActionContent></button> : null}
        {canStandby ? <button type="button" title="Standby · unload the agent and keep its context" disabled={unavailable} aria-label={`Put ${node.path} on standby and retain its context`} onClick={() => void control({ action: 'standby', teamId, target: node.id, operationId: crypto.randomUUID() })}><ActionContent text="standby" shortText="stby"><Archive size={13} /></ActionContent></button> : null}
        {!active && node.status !== 'closed' && node.status !== 'released' ? <button type="button" title="Close future work and keep history" disabled={unavailable} aria-label={`Close ${node.path} and preserve history`} onClick={() => void control({ action: 'close', teamId, target: node.id, operationId: crypto.randomUUID() })}><ActionContent text="close" shortText="cls"><X size={13} /></ActionContent></button> : null}
        {node.status !== 'released' ? <button type="button" title="Release and delete saved agent context" className="subagent-control-danger" disabled={unavailable} aria-label={`Release ${node.path} and delete its saved context`} onClick={() => {
          setControlError(null);
          setConfirmingRelease(true);
        }}><ActionContent text="release" shortText="del"><Trash2 size={13} /></ActionContent></button> : null}
      </div>
      {confirmingRelease ? <ConfirmDialog
        title={`Release ${label}?`}
        message="This stops any active work and deletes the saved context and output for this agent and its descendants. Existing chat messages and Git worktrees are kept."
        confirmLabel="Release and delete"
        busy={busy}
        confirmDisabled={unavailable}
        error={controlError}
        onCancel={() => setConfirmingRelease(false)}
        onConfirm={() => {
          void control({ action: 'release', teamId, target: node.id, force: true, operationId: crypto.randomUUID() })
            .then((success) => { if (success) setConfirmingRelease(false); });
        }}
      /> : null}
      {mode ? <div className="subagent-control-editor"><textarea autoFocus rows={2} maxLength={32 * 1024} value={value} placeholder={mode === 'message' ? 'Queue information without waking the agent…' : 'Assign a new task using the retained context…'} onChange={(event) => setValue(event.target.value)} onKeyDown={keyDown} /><button type="button" aria-label="Cancel" onClick={() => { setMode(null); setValue(''); }}><ActionContent text="x"><X size={13} /></ActionContent></button><button type="button" aria-label="Send" disabled={unavailable || !value.trim()} onClick={submit}><ActionContent text={busy ? '~' : 'send'}>{busy ? <LoaderCircle className="tool-spinner" size={13} /> : <Send size={13} />}</ActionContent></button></div> : null}
    </div>
  );
}
