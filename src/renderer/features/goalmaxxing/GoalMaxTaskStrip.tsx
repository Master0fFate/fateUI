import { getFateApi, getFateApiOptional, getWebApiOptional } from '../../platform/api';
import { canMutateNetwork, currentNetworkScope, useRuntimeStore } from '../../stores/runtimeStore';
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronUp, CircleAlert, Clock3, LoaderCircle, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import './networkFocus.css';
import { draftScopeKey, taskFocusScope, useScopedDraft } from './scopedDraft';
const taskTitles = new Map<string, string>();
type TaskDraft = Pick<Task, 'title' | 'detail' | 'required' | 'status' | 'updatedAt'>;
const taskEdits = new Map<string, TaskDraft>();
import { useSkinComponents } from '../../skins/SkinProvider';

import { GOALMAX_DELIVERY_TITLE, GOALMAX_VERIFICATION_TITLE, GOALMAX_VERIFICATION_DETAIL } from '../../../shared/goalTaskDefaults';
import type { GoalMaxCriterion } from '../../../shared/contracts/goalmaxxing';
import type { Task, TaskStatus } from '../../../shared/contracts/tasks';
import { selectGoalView, useGoalMaxStore, type GoalView } from '../../stores/goalMaxStore';
import { selectTaskView, useTaskStore } from '../../stores/taskStore';
import { SelectControl } from '../../components/SelectControl';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { HostReadStatus } from '../../components/HostReadStatus';
import { loadDesktopTasks } from '../../stores/desktopSessionRecords';
import { IconButton } from '../../components/IconButton';
import { restoreTriggerFocus } from '../../components/AppTooltip';
import { useUiStore } from '../../stores/uiStore';
const taskStatusOptions = (['todo', 'in-progress', 'done', 'blocked'] as const).map((status) => ({ value: status, label: taskStatusLabel(status) }));

function StateMark({ text, children }: { text: string; children: ReactNode }) {
  const { Symbol } = useSkinComponents();
  return <Symbol text={text}>{children}</Symbol>;
}

function criterionStatusIcon(status: GoalMaxCriterion['status']) {
  if (status === 'satisfied' || status === 'waived') return <StateMark text="[x]"><Check size={11} aria-hidden="true" /></StateMark>;
  if (status === 'failed') return <StateMark text="[!]"><CircleAlert size={11} aria-hidden="true" /></StateMark>;
  if (status === 'active') return <StateMark text="[>]"><LoaderCircle className="tool-spinner" size={11} aria-hidden="true" /></StateMark>;
  return <StateMark text="[ ]"><Clock3 size={11} aria-hidden="true" /></StateMark>;
}

function criterionStatusLabel(status: GoalMaxCriterion['status']): string {
  switch (status) {
    case 'satisfied': return 'Satisfied';
    case 'failed': return 'Failed';
    case 'active': return 'Active';
    case 'waived': return 'Waived';
    case 'pending': return 'Pending';
  }
}

function taskStatusIcon(status: TaskStatus) {
  if (status === 'done') return <StateMark text="[x]"><Check size={11} aria-hidden="true" /></StateMark>;
  if (status === 'blocked') return <StateMark text="[!]"><CircleAlert size={11} aria-hidden="true" /></StateMark>;
  if (status === 'in-progress') return <StateMark text="[>]"><LoaderCircle className="tool-spinner" size={11} aria-hidden="true" /></StateMark>;
  return <StateMark text="[ ]"><Clock3 size={11} aria-hidden="true" /></StateMark>;
}

function taskStatusLabel(status: TaskStatus): string {
  switch (status) {
    case 'done': return 'Done';
    case 'blocked': return 'Blocked';
    case 'in-progress': return 'In progress';
    case 'todo': return 'To do';
  }
}

// The objective already has its own row. Keep generated boilerplate out of
// the task list without rewriting criteria in the plan or model context.
function criterionCopy(title: string, detail: string, objective?: string) {
  if (title === GOALMAX_DELIVERY_TITLE && detail === objective) return { title: 'Complete objective', detail: '' };
  if (title === GOALMAX_VERIFICATION_TITLE && detail === GOALMAX_VERIFICATION_DETAIL) return { title: 'Verify result', detail: '' };
  return { title, detail: detail === title ? '' : detail };
}

interface TaskRow {
  id: string;
  title: string;
  detail: string;
  status: TaskStatus;
  required: boolean;
  verified: boolean;
  managed: boolean;
}

export interface TaskControls {
  restore: { id: string } | 'new' | null;
  onSaved: (target: { scopeKey: string; focus: { id: string } | 'new' }) => void;
}

function useStripDisclosure(initiallyOpen = false) {
  // Only an untouched duplicate may disappear at completion. Keep a list
  // being read, or a focused keyboard control, in place through that update.
  const [choice, setExpanded] = useState<boolean | undefined>(initiallyOpen ? true : undefined);
  const expanded = choice === true;
  const onFocus = () => setExpanded((current) => current ?? false);
  const strip = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const rails = strip.current?.closest('.composer-rails');
    if (expanded && rails && rails.scrollHeight > rails.clientHeight) {
      strip.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [expanded]);
  return { strip, expanded, setExpanded, onFocus, untouched: choice === undefined };
}

/** The composer reports progress. Only a host controller gets the task editor in the inspector. */
function TaskListStrip({ tasks, controls, focusTaskId, duplicate, objective }: {
  tasks: readonly Task[];
  objective?: string | undefined;
  controls?: TaskControls;
  focusTaskId?: string;
  duplicate?: boolean;
}) {
  const web = getWebApiOptional();
  useRuntimeStore((state) => state.networkBusy);
  const { ActionContent } = useSkinComponents();
  const { strip, expanded, setExpanded, onFocus, untouched } = useStripDisclosure(Boolean(controls));
  const [editing, setEditing] = useState<string | null>(null);
  const controller = Boolean(web && web.control !== null && web.supports('task.control'));
  const contentId = useId();
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const restoreId = controls?.restore && controls.restore !== 'new' ? controls.restore.id : null;
  useLayoutEffect(() => {
    if (!restoreId) return;
    const button = rowRefs.current.get(restoreId)?.querySelector<HTMLButtonElement>('.host-task-edit');
    const active = document.activeElement;
    if (!button || (active !== document.body && !active?.matches('.pane-drawer, .pane-drawer > .visually-hidden'))) return;
    restoreTriggerFocus(button);
    button.scrollIntoView?.({ block: 'nearest' });
  }, [restoreId]);
  function closeEditor(id: string) {
    setEditing(null);
    restoreTriggerFocus(rowRefs.current.get(id)?.querySelector<HTMLButtonElement>('.host-task-edit'));
  }
  useEffect(() => { if (focusTaskId) setExpanded(true); }, [focusTaskId]);
  useEffect(() => {
    if (!expanded || !focusTaskId) return;
    const row = rowRefs.current.get(focusTaskId); row?.focus({ preventScroll: true });
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [expanded, focusTaskId]);
  const [mutatingId, setMutatingId] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const setList = useTaskStore((state) => state.setList);
  if (duplicate && untouched) return null;
  const rows: TaskRow[] = [...tasks].sort((left, right) => left.order - right.order).map((task) => ({
    id: task.id, status: task.status, required: task.required, verified: task.verified, managed: task.source === 'goalmax',
    ...(task.source === 'goalmax' && !controls ? criterionCopy(task.title, task.detail, objective) : { title: task.title, detail: task.detail }),
  }));
  const done = rows.filter((row) => row.status === 'done').length;
  const requiredTotal = rows.filter((row) => row.required).length;
  const requiredDone = rows.filter((row) => row.required && row.status === 'done').length;
  const requiredVerified = rows.filter((row) => row.required && row.status === 'done' && row.verified).length;
  const current = rows.find((row) => row.status === 'in-progress') ?? rows.find((row) => row.status === 'todo') ?? rows.find((row) => row.status === 'blocked') ?? rows[rows.length - 1]!;
  const taskCount = `${rows.length} ${rows.length === 1 ? 'task' : 'tasks'}`;
  const gateSummary = requiredTotal === 0
    ? 'no required tasks'
    : `${requiredDone}/${requiredTotal} required · ${requiredVerified === requiredTotal ? 'verified' : 'unverified'}`;
  const progress = expanded
    ? `${done}/${rows.length} done${requiredTotal ? ` · ${requiredVerified}/${requiredTotal} verified` : ''}`
    : `${done}/${rows.length} tasks`;
  const canEdit = typeof window !== 'undefined' && Boolean(web || getFateApiOptional());

  const cancelTask = async (row: TaskRow) => {
    if (row.managed || mutatingId || !canEdit) return;
    if (web) { await useRuntimeStore.getState().runNetworkMutation(web, 'task.control', (scope) => web.deleteTask(scope, { id: row.id })); return; }
    if (typeof getFateApiOptional()?.deleteTask !== 'function') return;
    setMutatingId(row.id);
    setMutationError(null);
    try {
      setList(await getFateApi().deleteTask({ id: row.id }));
    } catch {
      setMutationError('Could not cancel the task. Try again.');
    } finally {
      setMutatingId(null);
    }
  };

  return (
    <section ref={strip} className="goalmax-task-strip" data-status="tasks" aria-label="Task list strip">
      <button type="button" className="goalmax-task-strip-toggle" aria-expanded={expanded} aria-controls={contentId} onFocus={onFocus} aria-label={expanded ? 'Collapse task list' : 'Expand task list'}
        aria-description={`${current.title} · ${done}/${rows.length} done · ${gateSummary}`} onClick={() => setExpanded((value) => !value)}>
        <span className="goalmax-task-strip-mark" data-status={current.status}>{taskStatusIcon(current.status)}</span>
        <span className="goalmax-task-strip-copy">
          {controls ? <strong>{done} of {rows.length} done</strong> : <>
            <strong title={expanded ? undefined : current.detail ? `${current.title}\n${current.detail}` : current.title}>{expanded ? 'Tasks' : current.title}</strong>
            <small title={`${taskCount} · ${gateSummary}`}>{progress}</small>
          </>}
        </span>
        {expanded ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
      </button>
      {expanded ? (
        <>
          {controls && requiredTotal > 0 && <p className="goalmax-task-strip-summary">{gateSummary}</p>}
          <ol id={contentId} className="goalmax-task-strip-criteria" aria-label="Task status">
            {rows.map((row) => {
              const busy = mutatingId === row.id;
              const statusText = `${taskStatusLabel(row.status)}${row.required && row.status === 'done' ? (row.verified ? ' · verified' : ' · unverified') : ''}`;
              return (
                <li key={row.id} ref={(element) => { if (element) rowRefs.current.set(row.id, element); else rowRefs.current.delete(row.id); }} tabIndex={-1}
                  className="goalmax-task-strip-criterion" data-task-id={row.id} data-network-task-id={row.id} data-network-focus={focusTaskId === row.id || undefined}
                  aria-current={focusTaskId === row.id || undefined} data-status={row.status} data-required={row.required || undefined}>
                  {row.managed || (web && !controller) ? (
                    <span className="goalmax-task-strip-criterion-mark">{taskStatusIcon(row.status)}</span>
                  ) : (
                    <button type="button" className="goalmax-task-strip-criterion-mark goalmax-task-strip-criterion-cancel" aria-label={`Cancel task ${row.title}`} title="Cancel task" disabled={busy || Boolean(web && !canMutateNetwork(web, 'task.control'))} data-busy={busy || undefined} onClick={() => void cancelTask(row)}>
                      <ActionContent text={busy ? '~' : 'x'}>{busy ? <LoaderCircle className="tool-spinner" size={11} aria-hidden="true" /> : (
                        <><span className="goalmax-task-strip-criterion-status-icon">{taskStatusIcon(row.status)}</span><X className="goalmax-task-strip-criterion-cancel-icon" size={11} aria-hidden="true" /></>
                      )}</ActionContent>
                    </button>
                  )}
                  <span className="goalmax-task-strip-criterion-body">
                    <span className="goalmax-task-strip-criterion-title">{row.title}</span>
                    {focusTaskId === row.id && <small className="network-focus-label">Selected from Monitor</small>}
                    {row.detail ? <small className="goalmax-task-strip-criterion-description">{row.detail}</small> : null}
                  </span>
                  <em className="goalmax-task-strip-criterion-status" title={web ? undefined : 'Status is updated by the agent'}>{statusText}</em>
                  {controls && controller && !row.managed && <>
                    <IconButton type="button" label={editing === row.id ? 'Close task editor' : `Edit task ${row.title}`} terminalLabel="edit"
                      className="host-task-edit" aria-expanded={editing === row.id}
                      data-draft={taskEdits.has(`${draftScopeKey(web)}:task:${row.id}`) || undefined}
                      onClick={() => setEditing(editing === row.id ? null : row.id)}>
                      {editing === row.id ? <X size={15} /> : <Pencil size={14} />}
                    </IconButton>
                    {editing === row.id && <TaskRowEditor task={tasks.find((task) => task.id === row.id)!} tasks={tasks}
                      onSaved={controls.onSaved} onClose={() => closeEditor(row.id)} />}
                  </>}
                </li>
              );
            })}
          </ol>
          {mutationError ? <p className="goalmax-task-strip-error" role="status">{mutationError}</p> : null}
        </>
      ) : null}
    </section>
  );
}

/**
 * Criteria fallback for goal sessions without a bound canonical task list.
 */
function GoalMaxCriteriaStrip({ goal, duplicate }: { goal: GoalView; duplicate: boolean }) {
  const { strip, expanded, setExpanded, onFocus, untouched } = useStripDisclosure();
  if (duplicate && untouched) return null;
  const criteria = goal.criteria.map((item) => {
    const { title, detail } = criterionCopy(item.title, item.description, goal.objective);
    return { ...item, title, description: detail };
  });
  const required = criteria.filter((criterion) => criterion.required && criterion.status !== 'waived');
  const satisfied = required.filter((criterion) => criterion.status === 'satisfied').length;
  const currentCriterion = criteria.find((criterion) => criterion.status === 'active')
    ?? criteria.find((criterion) => criterion.status === 'pending')
    ?? criteria.find((criterion) => criterion.status === 'failed')
    ?? criteria.at(-1)
    ?? null;
  const verificationPending = goal.status === 'verifying';
  const currentStatus: GoalMaxCriterion['status'] = verificationPending ? 'pending' : currentCriterion?.status ?? fallbackStatus(goal);
  const taskLabel = verificationPending ? statusFallback(goal) : currentCriterion ? currentCriterion.title : statusFallback(goal);
  const toggleLabel = expanded ? 'Collapse goal criteria' : 'Expand goal criteria';
  return (
    <section ref={strip} className="goalmax-task-strip" data-status={goal.status} aria-label="Goal tasks">
      <button type="button" className="goalmax-task-strip-toggle" aria-expanded={expanded} aria-controls="goalmax-task-strip-criteria" onFocus={onFocus} aria-label={toggleLabel}
        aria-description={`${taskLabel} · ${satisfied}/${required.length} required`} onClick={() => setExpanded((value) => !value)}>
        <span className="goalmax-task-strip-mark" data-status={currentStatus}>{criterionStatusIcon(currentStatus)}</span>
        <span className="goalmax-task-strip-copy">
          <strong title={expanded ? undefined : currentCriterion?.description ? `${taskLabel}\n${currentCriterion.description}` : taskLabel}>{expanded ? 'Tasks' : taskLabel}</strong>
          <small>{satisfied}/{required.length} required</small>
        </span>
        {expanded ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
      </button>
      {expanded ? (
        <ol id="goalmax-task-strip-criteria" className="goalmax-task-strip-criteria" aria-label="Goal criteria status">
          {criteria.map((criterion) => (
            <li key={criterion.id} className="goalmax-task-strip-criterion" data-status={criterion.status} data-required={criterion.required || undefined}>
              <span className="goalmax-task-strip-criterion-mark">{criterionStatusIcon(criterion.status)}</span>
              <span className="goalmax-task-strip-criterion-body">
                <span className="goalmax-task-strip-criterion-title">{criterion.title}</span>
                {criterion.description ? <small className="goalmax-task-strip-criterion-description">{criterion.description}</small> : null}
              </span>
              <em className="goalmax-task-strip-criterion-status">{criterionStatusLabel(criterion.status)}</em>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}

/**
 * Task strip entry point. It reads the canonical task list first (so ordinary
 * sessions and GoalMax share one source of truth) and falls back to the goal
 * criteria only when no task list has been bound yet.
 */
export function GoalMaxTaskStrip() {
  const source = useRuntimeStore((state) => state.source);
  const readFailed = useTaskStore((state) => state.readFailed);
  useRuntimeStore((state) => state.phase);
  const list = useTaskStore((state) => selectTaskView(state, source));
  const goal = useGoalMaxStore((state) => selectGoalView(state, source));
  if (source === 'desktop' && readFailed) return <HostReadStatus label="tasks" status="error" retry={loadDesktopTasks} />;
  const achieved = source === 'desktop' && goal?.status === 'completed';
  if (list && list.tasks.length > 0) {
    const duplicate = achieved && list.tasks.every((task) => task.source === 'goalmax' && task.goalId === goal.id
      && task.status === 'done' && (!task.required || task.verified));
    return <TaskListStrip key={'projectPath' in list ? `${list.projectPath}\0${list.sessionId}` : source}
      tasks={list.tasks} duplicate={duplicate} objective={goal && goal.id === list.goalId ? goal.objective : undefined} />;
  }
  if (goal) {
    const duplicate = achieved && goal.criteria.every((criterion) => criterion.status === 'satisfied' || criterion.status === 'waived');
    return <GoalMaxCriteriaStrip key={goal.id} goal={goal} duplicate={duplicate} />;
  }
  return null;
}

function fallbackStatus(goal: GoalView): GoalMaxCriterion['status'] {
  if (goal.status === 'completed') return 'satisfied';
  if (goal.status === 'verifying') return 'pending';
  if (goal.status === 'blocked' || goal.status === 'failed') return 'failed';
  return 'pending';
}

function statusFallback(goal: GoalView): string {
  if (goal.status === 'completed') return 'Goal achieved';
  if (goal.status === 'verifying') return 'Checking completion';
  if (goal.status === 'blocked') return 'Goal needs input';
  return 'No active criterion';
}

/** Same canonical task UI, with source-specific receipts versus domain results. */
export function TaskControlsPanel({ restore = null, onSaved = () => undefined }: Partial<TaskControls>) {
  const source = useRuntimeStore((state) => state.source);
  useRuntimeStore((state) => state.phase);
  useRuntimeStore((state) => state.networkBusy);
  const network = useTaskStore((state) => state.network);
  const navigation = useRuntimeStore((state) => state.networkNavigation);
  const list = useTaskStore((state) => selectTaskView(state, source));
  const web = getWebApiOptional();
  const titleKey = draftScopeKey(web);
  const [title, setTitle, , resetTitle] = useScopedDraft(taskTitles, titleKey, () => '');
  const titleField = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState<number | null>(null);
  const create = async () => {
    if (!web || !title.trim() || titleKey !== draftScopeKey(web)) return;
    const sessionId = currentNetworkScope()?.sessionId;
    const scopeKey = taskFocusScope(web);
    if (!sessionId || !scopeKey) return;
    try {
      await useRuntimeStore.getState().runNetworkMutation(web, 'task.control', async (scope) => {
        const receipt = await web.createTask(scope, { title: title.trim(), detail: '', required: false, status: 'todo' });
        // The next snapshot mounts a new input. Drop only the acknowledged
        // draft before that refresh so Enter cannot create it a second time.
        if (receipt.operation === 'task.create' && receipt.sessionId === sessionId && taskTitles.get(titleKey) === title) {
          resetTitle();
          if (scopeKey === taskFocusScope(web)) onSaved({ scopeKey, focus: 'new' });
        }
        return receipt;
      });
    } catch { setError('Couldn’t create the task.'); }
  };
  const clear = async () => {
    try {
      if (web && !await useRuntimeStore.getState().runNetworkMutation(web, 'task.control', (scope) => web.clearTasks(scope))) return;
      if (!web) { await getFateApi().clearTasks(); useTaskStore.getState().setList(null); }
      setConfirmClear(null);
    } catch { setError('Task list was not cleared.'); }
  };
  const disabled = Boolean(web && !canMutateNetwork(web, 'task.control'));
  const target = navigation && navigation.scopeKey === currentNetworkScope()?.key ? navigation.target : null;
  const focusTaskId = target?.kind === 'task' && list?.tasks.some((task) => task.id === target.taskId) ? target.taskId : null;
  const controller = web && web.control !== null && web.supports('task.control');
  useLayoutEffect(() => {
    if (restore !== 'new' || disabled || network.status !== 'ready') return;
    if (document.activeElement === document.body || document.activeElement?.matches('.pane-drawer, .pane-drawer > .visually-hidden')) {
      titleField.current?.focus();
    }
  }, [restore, disabled, network.status]);
  const ordinary = list?.tasks.filter((task) => task.source !== 'goalmax').length ?? 0;
  return <section className="host-tasks" aria-label="Canonical tasks">
    <header>
      <h2>Tasks</h2>
      {list && <small title="Task revision">r{list.revision}</small>}
      {controller && list && ordinary > 0 && <IconButton type="button" label="Clear tasks" terminalLabel="clear"
        disabled={disabled} onClick={() => setConfirmClear(list.revision)}><Trash2 size={14} /></IconButton>}
    </header>
    {controller && network.status === 'ready' && <form onSubmit={(event) => { event.preventDefault(); if (!disabled) void create(); }}>
      <input ref={titleField} aria-label="Task title" placeholder="New task" maxLength={240} disabled={disabled} value={title} onChange={(event) => setTitle(event.target.value)} />
      <IconButton type="submit" label="Create task" terminalLabel="add" disabled={disabled || !title.trim()}><Plus size={16} /></IconButton>
    </form>}
    {source === 'network' && network.status !== 'ready'
      ? <HostReadStatus label="tasks" status={network.status} retry={() => { if (web) void useTaskStore.getState().loadNetwork(web); }} />
      : list?.tasks.length ? <TaskListStrip tasks={list.tasks} controls={{ restore: disabled ? null : restore, onSaved }} {...(focusTaskId ? { focusTaskId } : {})} />
        : <p>No tasks</p>}
    {controller && confirmClear !== null && list?.revision === confirmClear && <ConfirmDialog
      title={`Clear ${ordinary} ${ordinary === 1 ? 'task' : 'tasks'}?`}
      message="This deletes ordinary tasks. Goal tasks stay in the list."
      confirmLabel="Clear tasks" confirmDisabled={disabled} onConfirm={() => void clear()} onCancel={() => setConfirmClear(null)} />}
    {error && <p role="alert">{error}</p>}
  </section>;
}
function TaskRowEditor({ task, tasks, onSaved, onClose }: {
  task: Task; tasks: readonly Task[]; onSaved: TaskControls['onSaved']; onClose: () => void;
}) {
  const web = getWebApiOptional();
  const compactMode = useUiStore((state) => state.compactMode);
  const editKey = `${draftScopeKey(web)}:task:${task.id}`;
  const [draft, setDraft, drop, reset] = useScopedDraft(taskEdits, editKey, () => ({
    title: task.title, detail: task.detail, required: task.required, status: task.status, updatedAt: task.updatedAt,
  }));
  const { title, detail, status, required } = draft;
  const disabled = !web || !canMutateNetwork(web, 'task.control');
  const stale = task.updatedAt !== draft.updatedAt;
  const changes = {
    ...(task.title !== title.trim() ? { title: title.trim() } : {}),
    ...(task.detail !== detail.trim() ? { detail: detail.trim() } : {}),
    ...(task.status !== status ? { status } : {}),
    ...(task.required !== required ? { required } : {}),
  };
  const dirty = Object.keys(changes).length > 0;
  const orderedIds = [...tasks].sort((a, b) => a.order - b.order).map((row) => row.id);
  const index = orderedIds.indexOf(task.id);
  const current = () => !stale && editKey === `${draftScopeKey(web)}:task:${task.id}`;
  const save = async () => {
    const sessionId = currentNetworkScope()?.sessionId;
    const scopeKey = taskFocusScope(web);
    if (!web || !sessionId || !scopeKey || !current() || !title.trim() || !dirty) return;
    await useRuntimeStore.getState().runNetworkMutation(web, 'task.control', async (scope) => {
      const receipt = await web.updateTask(scope, { id: task.id, ...changes });
      // A replacement snapshot can supersede the read after a committed edit.
      // Settle only this exact draft, even if the following read fails.
      if (receipt.operation === 'task.update' && receipt.sessionId === sessionId && taskEdits.get(editKey) === draft) {
        drop();
        if (scopeKey === taskFocusScope(web)) onSaved({ scopeKey, focus: { id: task.id } });
      }
      return receipt;
    });
  };
  const move = async (direction: -1 | 1) => {
    const target = index + direction;
    const sessionId = currentNetworkScope()?.sessionId;
    const scopeKey = taskFocusScope(web);
    if (!web || !sessionId || !scopeKey || !current() || dirty || index < 0 || target < 0 || target >= orderedIds.length) return;
    [orderedIds[index], orderedIds[target]] = [orderedIds[target]!, orderedIds[index]!];
    await useRuntimeStore.getState().runNetworkMutation(web, 'task.control', async (scope) => {
      const receipt = await web.reorderTasks(scope, { orderedIds });
      if (receipt.operation === 'task.reorder' && receipt.sessionId === sessionId && scopeKey === taskFocusScope(web)) {
        onSaved({ scopeKey, focus: { id: task.id } });
      }
      return receipt;
    });
  };
  return <fieldset className="host-task-editor" disabled={disabled} onKeyDown={(event) => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing || !(event.target instanceof HTMLElement)
      || !event.currentTarget.contains(event.target) || event.target.closest('[aria-expanded="true"]')) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  }}>
    <legend className="visually-hidden">Edit task {task.title}</legend>
    <label>Title<input autoFocus maxLength={240} value={title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label>
    <label>Detail<textarea maxLength={2000} rows={2} value={detail} onChange={(event) => setDraft({ ...draft, detail: event.target.value })} /></label>
    <div className="host-task-options">
      <SelectControl compact={compactMode} label="Status" value={status} options={taskStatusOptions} disabled={disabled} onValueChange={(next) => {
        if (next === 'todo' || next === 'in-progress' || next === 'done' || next === 'blocked') setDraft({ ...draft, status: next });
      }} />
      <label><input type="checkbox" checked={required} onChange={(event) => setDraft({ ...draft, required: event.target.checked })} /> Required</label>
    </div>
    {stale && <p role="status">Task changed on host. Your draft is unsaved.</p>}
    <div className="host-task-actions">
      <IconButton type="button" label="Move task up" terminalLabel="up" disabled={dirty || stale || index <= 0} onClick={() => void move(-1)}><ArrowUp size={15} /></IconButton>
      <IconButton type="button" label="Move task down" terminalLabel="down" disabled={dirty || stale || index < 0 || index >= orderedIds.length - 1} onClick={() => void move(1)}><ArrowDown size={15} /></IconButton>
      {(dirty || stale) && <IconButton type="button" label="Use current task row" terminalLabel="reset" onClick={reset}><RotateCcw size={14} /></IconButton>}
      <IconButton type="button" label="Save task" terminalLabel="save" disabled={stale || !dirty || !title.trim()} onClick={() => void save()}><Check size={16} /></IconButton>
    </div>
  </fieldset>;
}
