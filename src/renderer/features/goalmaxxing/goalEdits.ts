import type { GoalMaxUpdateInput } from '../../../shared/contracts/goalmaxxing';
import type { GoalView } from '../../stores/goalMaxStore';
import type { GoalOptionsDraft } from './GoalOptions';

export type EditableCriterion = { id?: string; title: string; description: string; required: boolean };
type GoalFields = GoalOptionsDraft & { objective: string; criteria: EditableCriterion[] };

function fields(goal: GoalView): GoalFields {
  const local = 'budget' in goal ? goal : null;
  return {
    objective: goal.objective,
    criteria: goal.criteria.map(({ id, title, description, required }) => ({ id, title, description, required })),
    tokenLimit: local?.budget.tokenLimit?.toString() ?? '',
    timeMinutes: local?.budget.timeLimitMs ? String(local.budget.timeLimitMs / 60_000) : '',
    verificationLevel: local?.verificationLevel ?? '',
    agentStrategy: local?.agentStrategy ?? '',
    tokenDirty: false, timeDirty: false,
  };
}

export function beginGoalEdit(goal: GoalView) {
  const initial = fields(goal);
  return {
    ...initial,
    initial,
    revision: goal.revision,
    status: goal.status,
    briefHash: 'originalBriefHash' in goal ? goal.originalBriefHash : null,
    permissionRevision: 'permission' in goal ? goal.permission.revision : null,
  };
}

export type GoalEdit = ReturnType<typeof beginGoalEdit>;

function sameCriteria(left: EditableCriterion[], right: EditableCriterion[]) {
  return left.length === right.length && left.every((item, index) => {
    const other = right[index];
    return other && item.id === other.id && item.title === other.title && item.description === other.description && item.required === other.required;
  });
}

// Desktop progress can advance while typing. Only accept that revision if the
// work, permissions and all editable values still match. A host omits limits
// and policy, so a newer host revision always requires another review.
export function editConflicts(goal: GoalView, draft: GoalEdit): boolean {
  if (goal.revision === draft.revision) return false;
  if (!('budget' in goal) || goal.revision < draft.revision || goal.status !== draft.status
    || goal.originalBriefHash !== draft.briefHash || goal.permission.revision !== draft.permissionRevision) return true;
  const current = fields(goal);
  const { initial } = draft;
  return current.objective !== initial.objective || !sameCriteria(current.criteria, initial.criteria)
    || current.tokenLimit !== initial.tokenLimit || current.timeMinutes !== initial.timeMinutes
    || current.verificationLevel !== initial.verificationLevel || current.agentStrategy !== initial.agentStrategy;
}

export function goalChanges(goal: GoalView, draft: GoalEdit, limits: { tokenLimit: number | null; timeLimitMs: number | null }): GoalMaxUpdateInput | null {
  const { initial } = draft;
  const changes: Omit<GoalMaxUpdateInput, 'expectedRevision'> = {};
  // The displayed objective may be an abbreviation of a much longer brief.
  // Sending it on an unrelated edit would discard the original.
  if (draft.objective.trim() !== initial.objective) changes.objective = draft.objective.trim();
  if (!sameCriteria(draft.criteria, initial.criteria)) {
    changes.criteria = draft.criteria.map((item) => ({ ...item, title: item.title.trim(), description: item.description.trim() }));
  }
  if (draft.verificationLevel && draft.verificationLevel !== initial.verificationLevel) changes.verificationLevel = draft.verificationLevel;
  if (draft.agentStrategy && draft.agentStrategy !== initial.agentStrategy) changes.agentStrategy = draft.agentStrategy;
  const budget = 'budget' in goal ? goal.budget : null;
  if (draft.tokenDirty && limits.tokenLimit !== budget?.tokenLimit) changes.tokenLimit = limits.tokenLimit;
  if (draft.timeDirty && limits.timeLimitMs !== budget?.timeLimitMs) changes.timeLimitMs = limits.timeLimitMs;
  return Object.keys(changes).length ? { expectedRevision: goal.revision, ...changes } : null;
}
