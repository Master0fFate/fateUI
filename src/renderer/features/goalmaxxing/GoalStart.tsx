import { useState } from 'react';
import { LoaderCircle, Play, SlidersHorizontal, Target } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import type { GoalMaxCreateInput } from '../../../shared/contracts/goalmaxxing';
import { permissionLabels } from '../../lib/permissionLabels';
import { getFateApiOptional, getWebApiOptional } from '../../platform/api';
import { captureGoalUpdate, useGoalMaxStore } from '../../stores/goalMaxStore';
import { canMutateNetwork, selectSessionView, useRuntimeStore } from '../../stores/runtimeStore';
import { useSkinComponents } from '../../skins/SkinProvider';
import { GoalOptions, useGoalLimits, type GoalOptionsDraft } from './GoalOptions';
import { draftScopeKey, useScopedDraft } from './scopedDraft';

type NewGoal = GoalOptionsDraft & { objective: string };
const newGoals = new Map<string, NewGoal>();
const initial = (): NewGoal => ({
  objective: '', tokenLimit: '', timeMinutes: '', tokenDirty: false, timeDirty: false, verificationLevel: 'normal', agentStrategy: 'auto',
});

export function GoalStart() {
  const { ActionContent } = useSkinComponents();
  const api = getFateApiOptional();
  const web = getWebApiOptional();
  const session = useRuntimeStore(useShallow(selectSessionView));
  const pending = useRuntimeStore((state) => state.networkBusy || state.pendingReview !== null || state.networkError !== null);
  const switching = useRuntimeStore((state) => state.source === 'network'
    ? state.snapshot?.header.controls.sessionOperation : state.runtime.sessionOperation);
  const trusted = useRuntimeStore((state) => state.runtime.project?.trusted);
  const key = draftScopeKey(web);
  const [draft, setDraft, drop] = useScopedDraft(newGoals, key, initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const validation = useGoalLimits(draft);
  const update = (patch: Partial<NewGoal>) => { setError(null); setDraft((current) => ({ ...current, ...patch })); };
  const supported = web ? web.control !== null && web.supports('goal.control') : trusted && typeof api?.createGoalMax === 'function';
  if (!session.sessionId || !supported || !api) {
    return <section className="inspector-empty goalmax-empty" aria-label={web ? 'Host goal details' : undefined}>
      <Target size={23} aria-hidden="true" /><strong>No active goal</strong>
    </section>;
  }
  const busy = saving || Boolean(switching || session.activeSessionRunning);
  const ready = session.confirmed && !busy && session.status === 'ready'
    && (!web || (!pending && canMutateNetwork(web, 'goal.control')));
  const start = async () => {
    const { objective, verificationLevel, agentStrategy } = draft;
    if (!ready || !objective.trim() || !verificationLevel || !agentStrategy || draftScopeKey(web) !== key || getFateApiOptional() !== api) return;
    if ('error' in validation.limits) { validation.focusError(); return; }
    const input: GoalMaxCreateInput = { objective: objective.trim(), verificationLevel, agentStrategy, ...validation.limits };
    const accepted = () => { if (newGoals.get(key) === draft) drop(); };
    setSaving(true);
    setError(null);
    try {
      if (web) {
        await useRuntimeStore.getState().runNetworkMutation(web, 'goal.control', async (scope) => {
          const receipt = await web.createGoal(scope, input);
          if (receipt.operation === 'goal.create' && receipt.sessionId === session.sessionId) accepted();
          return receipt;
        });
      } else {
        const view = useGoalMaxStore.getState();
        if (view.loading || view.goal || view.sessionId !== session.sessionId || view.projectPath !== useRuntimeStore.getState().runtime.project?.path) {
          setError('The selected session changed. Check the current goal.');
          return;
        }
        const commit = captureGoalUpdate();
        const goal = await api.createGoalMax(input);
        accepted();
        commit(goal);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Couldn’t start the goal.');
    } finally { setSaving(false); }
  };
  const status = busy && !saving ? 'Session busy' : session.status === 'auth-required' ? 'Connect a provider first'
    : !ready && !saving ? 'Session unavailable' : null;
  const agentLabel = draft.agentStrategy === 'off' ? 'No agents' : draft.agentStrategy === 'read-only' ? 'Read-only agents' : 'Auto agents';
  return <section className="goal-start" aria-label={web ? 'Host goal details' : 'New goal'}>
    <div>
      <h2><Target size={16} aria-hidden="true" />New goal</h2>
      <label className="goalmax-field">
        <textarea aria-label="Goal objective" placeholder="What should the agent accomplish?" maxLength={200_000} disabled={saving}
          value={draft.objective} onChange={(event) => update({ objective: event.target.value })} />
      </label>
      <details className="goal-start-options">
        <summary role="button" aria-label="Goal settings"><SlidersHorizontal size={14} aria-hidden="true" />
          <span>{agentLabel} · {draft.verificationLevel === 'strict' ? 'Strict' : 'Normal'}</span>
        </summary>
        <GoalOptions draft={draft} validation={validation} onChange={update} disabled={saving} />
      </details>
      <div className="goal-start-actions">
        <span data-access={session.permissionLevel}>{session.permissionLevel && permissionLabels[session.permissionLevel]}</span>
        <button type="button" className="settings-inline-action" disabled={!draft.objective.trim() || !ready} onClick={() => void start()}
          aria-label="Start goal" aria-busy={saving}>
          {saving ? <LoaderCircle className="tool-spinner" size={14} /> : <Play aria-hidden="true" size={14} />}
          <ActionContent text="start">Start goal</ActionContent>
        </button>
      </div>
      {draft.objective.trim() && (status ? <p role="status">{status}</p> : <p>Runs automatically. Provider charges may apply.{(draft.tokenLimit || draft.timeMinutes) && ' Limits apply between turns.'}</p>)}
      {error && <p role="alert">{error}</p>}
    </div>
  </section>;
}
