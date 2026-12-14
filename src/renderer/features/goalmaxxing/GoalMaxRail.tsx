import { getFateApi, getFateApiOptional, getWebApiOptional } from '../../platform/api';
import { canMutateNetwork, currentNetworkScope, useRuntimeStore } from '../../stores/runtimeStore';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, CircleAlert, LoaderCircle, Pause, Pencil, Play, Target, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { GoalMaxControlInput, GoalMaxState } from '../../../shared/contracts/goalmaxxing';
import { AppTooltip, restoreTriggerFocus } from '../../components/AppTooltip';
import { GoalOptions, useGoalLimits } from './GoalOptions';
import { beginGoalEdit, editConflicts, goalChanges, type EditableCriterion, type GoalEdit } from './goalEdits';
import { captureGoalUpdate, selectGoalView, useGoalMaxStore, type GoalView } from '../../stores/goalMaxStore';
import { useUiStore } from '../../stores/uiStore';
import { goalMaxStatusLabel } from './goalMaxPresentation';
import { useSkinComponents } from '../../skins/SkinProvider';
import { draftScopeKey, useScopedDraft } from './scopedDraft';

const resumable = new Set<GoalMaxState['status']>(['paused', 'blocked', 'budget-limited', 'usage-limited', 'failed']);
const terminal = new Set<GoalMaxState['status']>(['completed', 'cancelled']);
const editorDrafts = new Map<string, GoalEdit>();
type EditorReturn = { scope: string; selection: number; id: string } & (
  | { action: 'saved' }
  | { action: 'claimed'; generation: number }
);

function RailStatusIcon({ goal }: { goal: GoalView }) {
  if (goal.status === 'completed') return <Check size={13} aria-hidden="true" />;
  if (goal.status === 'blocked' || goal.status === 'failed' || goal.status === 'budget-limited' || goal.status === 'usage-limited') return <CircleAlert size={13} aria-hidden="true" />;
  if (goal.executionState !== 'idle' || goal.status === 'verifying') return <LoaderCircle size={13} className="tool-spinner" aria-hidden="true" />;
  return <Target size={13} aria-hidden="true" />;
}

export function GoalMaxRail() {
  const source = useRuntimeStore((state) => state.source);
  const phase = useRuntimeStore((state) => state.phase);
  const web = getWebApiOptional();
  const goal = useGoalMaxStore((state) => selectGoalView(state, source));
  const [returnTo, setReturnTo] = useState<EditorReturn | null>(null);
  const networkBusy = useRuntimeStore((state) => state.networkBusy);
  const editTrigger = useRef<HTMLButtonElement>(null);
  const scope = draftScopeKey(web);
  useEffect(() => {
    if (!returnTo) return;
    if (!web || returnTo.scope !== scope || phase === 'disconnected') { setReturnTo(null); return; }
    // A replacement snapshot has a new cursor even for the same selection.
    // Wait for that selection's live controls and never steal a new focus.
    if (networkBusy || phase !== 'observing' || !goal) return;
    if (returnTo.id === goal.id && returnTo.selection === currentNetworkScope()?.header.selectionRevision
      && document.activeElement === document.body) {
      if (returnTo.action === 'saved') restoreTriggerFocus(editTrigger.current);
      else if (web.control === returnTo.generation && !terminal.has(goal.status) && canMutateNetwork(web, 'goal.control')) {
        useUiStore.getState().setGoalEditorOpen(true);
      }
    }
    setReturnTo(null);
  }, [goal, networkBusy, phase, returnTo, scope, web]);
  useEffect(() => {
    if (!returnTo) return;
    const expiry = setTimeout(() => setReturnTo(null), 5_000);
    return () => clearTimeout(expiry);
  }, [returnTo]);
  return goal ? <GoalControls key={`${scope}:${goal.id}`} goal={goal} editTrigger={editTrigger} onReturn={setReturnTo} /> : null;
}

function GoalControls({ goal, editTrigger, onReturn }: {
  goal: GoalView;
  editTrigger: React.RefObject<HTMLButtonElement>;
  onReturn: (returnTo: EditorReturn) => void;
}) {
  const { ActionContent, Symbol } = useSkinComponents();
  const networkBusy = useRuntimeStore((state) => state.networkBusy);
  const web = getWebApiOptional();
  const openGoalMax = useUiStore((state) => state.openGoalMax);
  const setEditorOpen = useUiStore((state) => state.setGoalEditorOpen);
  const showToast = useUiStore((state) => state.showToast);
  const [busy, setBusy] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  useLayoutEffect(() => () => setEditorOpen(false), [setEditorOpen]);

  const control = async (input: GoalMaxControlInput) => {
    if (busy) return;
    if (web) { await useRuntimeStore.getState().runNetworkMutation(web, 'goal.control', (scope) => web.controlGoal(scope, input)); return; }
    if (!getFateApiOptional() || typeof getFateApiOptional()?.controlGoalMax !== 'function') return;
    setBusy(true);
    const setGoal = captureGoalUpdate();
    try { setGoal(await getFateApi().controlGoalMax(input)); }
    catch (error) { showToast({ kind: 'error', title: 'Goal control failed', message: error instanceof Error ? error.message : 'The goal could not be changed.' }); }
    finally { setBusy(false); }
  };
  const clear = async () => {
    if (busy) return;
    if (web) {
      if (await useRuntimeStore.getState().runNetworkMutation(web, 'goal.control', (scope) => web.clearGoal(scope))) setConfirmClear(false);
      return;
    }
    if (!getFateApiOptional() || typeof getFateApiOptional()?.clearGoalMax !== 'function') return;
    setBusy(true);
    try {
      const setGoal = captureGoalUpdate();
      await getFateApi().clearGoalMax();
      setGoal(null);
      setConfirmClear(false);
    } catch (error) {
      showToast({ kind: 'error', title: 'Goal could not be cleared', message: error instanceof Error ? error.message : 'Try again after the current operation settles.' });
    } finally { setBusy(false); }
  };
  const required = goal.criteria.filter((criterion) => criterion.required && criterion.status !== 'waived');
  const satisfied = required.filter((criterion) => criterion.status === 'satisfied').length;
  const unavailable = busy || networkBusy || Boolean(web && !canMutateNetwork(web, 'goal.control'));
  const controls = !web || (web.control !== null && web.supports('goal.control'));
  const canPause = goal.status === 'active' || goal.status === 'verifying';
  const canResume = resumable.has(goal.status);
  const turnActive = useRuntimeStore((state) => state.runtime.streaming || state.runtime.activeSessionRunning === true);
  const statusLabel = goal.status === 'paused' && turnActive ? 'Pausing' : goalMaxStatusLabel(goal.status);
  const railObjective = goal.objective.length > 500 ? `${goal.objective.slice(0, 499).trimEnd()}…` : goal.objective;
  const objectiveTooltip = goal.objective.length > 800 ? `${goal.objective.slice(0, 799).trimEnd()}…` : goal.objective;

  return (
    <>
      <section className="goalmax-rail" data-status={goal.status} aria-label="Current goal" aria-live="polite">
        <span className="goalmax-rail-status composer-rail-mark" aria-label={statusLabel}><Symbol text="[g]"><RailStatusIcon goal={goal} /></Symbol></span>
        <AppTooltip content={`${objectiveTooltip}\n${statusLabel} · ${goal.phase} · ${satisfied}/${required.length} required${'blockedReason' in goal && goal.blockedReason ? '\n' + goal.blockedReason : ''}`}>
          <button className="goalmax-rail-objective" type="button" aria-label="Open goal details" onClick={openGoalMax}>
            <strong>{railObjective}</strong>
            <small>{statusLabel}</small>
          </button>
        </AppTooltip>
        {controls && <div className="goalmax-rail-actions">
          {!terminal.has(goal.status) && <AppTooltip content="Edit goal" wrapTrigger><button ref={editTrigger} type="button" aria-label="Edit goal" disabled={unavailable} onClick={() => setEditorOpen(true)}><ActionContent text="edit"><Pencil size={14} /></ActionContent></button></AppTooltip>}
          {canPause ? <AppTooltip content={turnActive ? 'Pause after this turn' : 'Pause goal'} wrapTrigger><button type="button" aria-label="Pause goal" disabled={unavailable} onClick={() => void control({ action: 'pause' })}><ActionContent text="pause"><Pause size={14} /></ActionContent></button></AppTooltip> : null}
          {canResume ? <AppTooltip content="Resume goal" wrapTrigger><button type="button" aria-label="Resume goal" disabled={unavailable} onClick={() => void control({ action: 'resume' })}><ActionContent text="run"><Play size={14} /></ActionContent></button></AppTooltip> : null}
          <AppTooltip content={terminal.has(goal.status) ? 'Clear goal' : 'Cancel work and clear goal'} wrapTrigger>
            <button type="button" aria-label="Clear goal" disabled={unavailable} onClick={() => terminal.has(goal.status) ? void clear() : setConfirmClear(true)}><ActionContent text={busy ? '~' : 'x'}>{busy ? <LoaderCircle className="tool-spinner" size={14} /> : <X size={14} />}</ActionContent></button>
          </AppTooltip>
        </div>}
      </section>
      <GoalMaxEditor goal={goal} onReturn={onReturn} />
      <Dialog.Root open={confirmClear} onOpenChange={(open) => { if (!busy && !networkBusy) setConfirmClear(open); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="goalmax-confirm-dialog" aria-describedby="goalmax-clear-description">
            <Dialog.Title>Clear this goal?</Dialog.Title>
            <Dialog.Description id="goalmax-clear-description">Active root and child work will be cancelled. Audit history stays archived.</Dialog.Description>
            <div className="goalmax-dialog-actions"><Dialog.Close aria-label="Keep goal" disabled={busy || networkBusy}><ActionContent text="keep">Keep goal</ActionContent></Dialog.Close><button className="danger-button" type="button" aria-label="Cancel & clear" disabled={unavailable} onClick={() => void clear()}><ActionContent text="clear">Cancel & clear</ActionContent></button></div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

function GoalMaxEditor({ goal, onReturn }: { goal: GoalView; onReturn: (returnTo: EditorReturn) => void }) {
  const web = getWebApiOptional();
  const networkBusy = useRuntimeStore((state) => state.networkBusy);
  const draftKey = `${draftScopeKey(web)}:${goal.id}`;
  const [draft, setDraft, dropDraft, resetDraft] = useScopedDraft(editorDrafts, draftKey, () => beginGoalEdit(goal));
  const { objective, criteria } = draft;
  const setObjective = (objective: string) => setDraft((current) => ({ ...current, objective }));
  const setCriteria = (update: EditableCriterion[] | ((current: EditableCriterion[]) => EditableCriterion[])) => setDraft((current) => ({ ...current, criteria: typeof update === 'function' ? update(current.criteria) : update }));
  const unavailable = Boolean(web && !canMutateNetwork(web, 'goal.control'));
  const { ActionContent } = useSkinComponents();
  const open = useUiStore((state) => state.goalEditorOpen);
  const setOpen = useUiStore((state) => state.setGoalEditorOpen);
  const showToast = useUiStore((state) => state.showToast);
  const [pending, setPending] = useState<'save' | 'claim' | null>(null);
  const busy = pending !== null;
  const canClaim = web?.control === null && web.isConnected && web.supports('workspace.control') && web.supports('goal.control');
  const [error, setError] = useState<string | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (open) returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, [open]);
  useLayoutEffect(() => {
    if (!open) { setError(null); return; }
    if (!editorDrafts.has(draftKey)) resetDraft();
  }, [goal, open, draftKey]);
  const validation = useGoalLimits(draft);
  const conflict = editConflicts(goal, draft);
  const invalid = 'error' in validation.limits;
  const changes = 'error' in validation.limits ? null : goalChanges(goal, draft, validation.limits);
  const resume = resumable.has(goal.status) && goal.status !== 'paused';
  const saveLabel = resume ? 'Save & resume' : 'Save';
  const saveDisabled = busy || unavailable || conflict || terminal.has(goal.status) || !objective.trim() || (!invalid && !changes);
  const criteriaSection = useRef<HTMLDetailsElement>(null);
  const firstBlank = criteria.findIndex((criterion) => !criterion.title.trim());
  const [checkCriteria, setCheckCriteria] = useState(false);
  const focusNewCriterion = useRef(false);
  useLayoutEffect(() => {
    if (!focusNewCriterion.current) return;
    focusNewCriterion.current = false;
    criteriaSection.current?.querySelectorAll('input')[criteria.length - 1]?.focus();
  }, [criteria.length]);
  const addCriterion = () => {
    focusNewCriterion.current = true;
    setCriteria((current) => [...current, { title: '', description: '', required: true }]);
    setCheckCriteria(false);
  };
  // Control expires independently of the draft. A claim invalidates the
  // snapshot and can unmount this dialog. Only return to the same selection
  // after the fresh goal arrives. Saving remains a separate user action.
  const claim = async () => {
    const selected = currentNetworkScope();
    if (!web || !canClaim || web.control !== null || busy || networkBusy
      || selected?.header.selectionRevision === undefined || draftScopeKey(web) + ':' + goal.id !== draftKey) return;
    const scope = draftScopeKey(web);
    const selection = selected.header.selectionRevision;
    setPending('claim');
    setError(null);
    try {
      const { generation } = await web.claimControl(selected.scope);
      onReturn({ action: 'claimed', scope, selection, id: goal.id, generation });
    } catch {
      setError('Could not claim control. Your draft is kept.');
    } finally { setPending(null); }
  };
  const save = async () => {
    if (saveDisabled || criteria.length === 0) return;
    if (firstBlank !== -1) {
      setCheckCriteria(true);
      if (criteriaSection.current) {
        criteriaSection.current.open = true;
        criteriaSection.current.querySelectorAll('input')[firstBlank]?.focus();
      }
      return;
    }
    if (!changes) { validation.focusError(); return; }
    if (draftScopeKey(web) + ':' + goal.id !== draftKey) return;
    if (web) {
      const selected = currentNetworkScope();
      if (!selected || selected.header.selectionRevision === undefined) return;
      const selection = selected.header.selectionRevision;
      const target = draftScopeKey(web);
      setPending('save'); setError(null);
      let applied = false;
      await useRuntimeStore.getState().runNetworkMutation(web, 'goal.control', async (scope) => {
        const receipt = await web.updateGoal(scope, changes);
        // Fate may lose the following snapshot. The journaled receipt still
        // settles this edit, so retire only its draft before the view reloads.
        if (receipt.operation === 'goal.update' && receipt.sessionId === selected.sessionId) {
          applied = true;
          if (editorDrafts.get(draftKey) === draft) dropDraft();
          if (target === draftScopeKey(web)) {
            onReturn({ action: 'saved', scope: target, selection, id: goal.id });
            if (selectGoalView(useGoalMaxStore.getState(), 'network')?.id === goal.id) setOpen(false);
          }
        }
        return receipt;
      });
      if (!applied) setError('Save unconfirmed. Your draft is kept.');
      setPending(null);
      return;
    }
    if (typeof getFateApiOptional()?.updateGoalMax !== 'function') return;
    setPending('save'); setError(null);
    try {
      const setGoal = captureGoalUpdate();
      const updated = await getFateApi().updateGoalMax(changes);
      if (setGoal(updated)) setOpen(false);
      if (editorDrafts.get(draftKey) === draft) dropDraft();
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : 'The goal could not be saved.';
      setError(message);
      showToast({ kind: 'error', title: 'Goal edit failed', message });
    } finally { setPending(null); }
  };
  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="goalmax-editor-dialog" aria-describedby="goalmax-editor-description"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = returnFocus.current;
            returnFocus.current = null;
            restoreTriggerFocus(target);
          }}>
          <header><div><Dialog.Title>Edit goal</Dialog.Title><Dialog.Description id="goalmax-editor-description" className="visually-hidden">Objective, criteria and limits.</Dialog.Description></div><Dialog.Close aria-label="Close goal editor" disabled={busy}><ActionContent text="x"><X size={15} /></ActionContent></Dialog.Close></header>
          <div className="goalmax-edit-scroll">
            <label className="goalmax-field"><span>Objective</span><textarea value={objective} maxLength={200_000} rows={6} disabled={busy} onChange={(event) => setObjective(event.target.value)} autoFocus /></label>
            <details className="goalmax-criteria-editor" ref={criteriaSection}>
              <summary>Criteria <span>{criteria.length}</span></summary>
              <div>{criteria.map((criterion, index) => (
                <div className="goalmax-criterion-edit" key={criterion.id ?? index}>
                  <input aria-label={`Criterion ${index + 1}`} value={criterion.title} maxLength={240} disabled={busy} aria-invalid={checkCriteria && !criterion.title.trim() || undefined} onChange={(event) => setCriteria((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, title: event.target.value } : item))} />
                  <button type="button" aria-label={`Remove criterion ${index + 1}`} disabled={busy || criteria.length === 1} onClick={() => setCriteria((current) => current.filter((_item, itemIndex) => itemIndex !== index))}><ActionContent text="x"><X size={13} /></ActionContent></button>
                </div>
              ))}<button className="goalmax-add-criterion" type="button" aria-label="Add criterion" disabled={busy || criteria.length >= 32} onClick={addCriterion}><ActionContent text="add">Add criterion</ActionContent></button></div>
            </details>
            {checkCriteria && firstBlank !== -1 && <p className="goalmax-dialog-error" role="alert">Criterion {firstBlank + 1} needs a title.</p>}
            <GoalOptions draft={draft} validation={validation} hostEdit={Boolean(web)} disabled={busy}
              onChange={(changes) => setDraft((current) => ({ ...current, ...changes }))} />
          </div>
          {error ? <p className="goalmax-dialog-error" role="alert">{error}</p> : null}
          {conflict && !busy && <p role="status" className="goalmax-dialog-error">Goal changed. {web ? 'Use host goal' : 'Reset'} to load the latest version.</p>}
          <div className="goalmax-dialog-actions">
            <button type="button" className="settings-inline-action" aria-label={web ? 'Use host goal' : 'Reset'}
              disabled={busy} onClick={() => { resetDraft(); setCheckCriteria(false); setError(null); }}>
              <ActionContent text="reset">{web ? 'Use host goal' : 'Reset'}</ActionContent>
            </button>
            {canClaim && <button type="button" disabled={busy || networkBusy} onClick={() => void claim()}>
              {pending === 'claim' && <LoaderCircle className="tool-spinner" size={14} />}
              <ActionContent text="claim">Claim control</ActionContent>
            </button>}
            <Dialog.Close aria-label="Cancel" disabled={busy} onClick={resetDraft}><ActionContent text="cancel">Cancel</ActionContent></Dialog.Close>
            <button type="button" aria-label={saveLabel} disabled={saveDisabled} onClick={() => void save()}>
              {pending === 'save' && <LoaderCircle className="tool-spinner" size={14} />}
              <ActionContent text={resume ? 'save+run' : 'save'}>{saveLabel}</ActionContent>
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
