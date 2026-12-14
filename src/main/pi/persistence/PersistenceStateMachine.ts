import { randomUUID } from 'node:crypto';
import { PERSISTENCE_DELIVERY_TITLE, PERSISTENCE_VERIFICATION_TITLE, PERSISTENCE_VERIFICATION_DETAIL } from '../../../shared/persistenceTasks';
import {
  PERSISTENCE_MAX_ASSIGNMENTS,
  PERSISTENCE_MAX_CRITERIA,
  PERSISTENCE_MAX_EVIDENCE,
  PERSISTENCE_MAX_STEERING,
  PERSISTENCE_MAX_TIMELINE_EVENTS,
  PERSISTENCE_OBJECTIVE_LIMIT,
  persistenceStateSchema,
  type PersistenceCriterion,
  type PersistenceEvidence,
  type PersistenceState,
  type PersistenceStatus,
  type PersistenceTimelineEvent,
} from '../../../shared/contracts/persistence';

export const PERSISTENCE_PLAN_PLACEHOLDER_TITLE = 'Plan the execution';
export { PERSISTENCE_DELIVERY_TITLE, PERSISTENCE_VERIFICATION_TITLE };
export const PERSISTENCE_TASK_PLAN_TIMELINE_PREFIX = 'Execution task plan captured:';

const terminalStatuses = new Set<PersistenceStatus>(['completed', 'cancelled']);
const transitions: Record<PersistenceStatus, ReadonlySet<PersistenceStatus>> = {
  normalising: new Set(['active', 'failed', 'cancelled']),
  active: new Set(['paused', 'blocked', 'verifying', 'cancelled', 'budget-limited', 'usage-limited', 'failed']),
  paused: new Set(['active', 'cancelled']),
  blocked: new Set(['active', 'paused', 'cancelled', 'failed']),
  verifying: new Set(['active', 'paused', 'blocked', 'completed', 'cancelled', 'failed']),
  completed: new Set(),
  cancelled: new Set(),
  'budget-limited': new Set(['active', 'paused', 'cancelled']),
  'usage-limited': new Set(['active', 'paused', 'cancelled']),
  failed: new Set(['active', 'paused', 'cancelled']),
};

export function isPersistenceTerminal(status: PersistenceStatus): boolean {
  return terminalStatuses.has(status);
}

export function hasPersistenceTaskPlan(run: Pick<PersistenceState, 'taskPlanCaptured' | 'timeline'>): boolean {
  return run.taskPlanCaptured === true || run.timeline.some((event) => event.summary.startsWith(PERSISTENCE_TASK_PLAN_TIMELINE_PREFIX));
}

export function canTransitionPersistence(from: PersistenceStatus, to: PersistenceStatus): boolean {
  return from === to || transitions[from].has(to);
}

/** The status prompt, completion check and final transition must agree.
 * Even an accepted review cannot be its own proof of work. */
export function isPersistenceCriterionEvidence(evidence: PersistenceEvidence): boolean {
  return evidence.current && evidence.source !== 'verifier' && evidence.kind !== 'verification'
    && (evidence.exitCode === undefined || evidence.exitCode === 0);
}

/** Ledger order disambiguates edits in the same millisecond. Observed time
 * also excludes an older child result that arrived after the edit. */
export function criterionEvidenceFilter(run: PersistenceState): (criterionId: string, evidenceId: string) => boolean {
  if (!run.criterionEdits?.length) return () => true;
  const edits = new Map(run.criterionEdits.map((edit) => [edit.criterionId, edit]));
  const entries = new Map(run.evidence.map(({ id, timestamp }, index) => [id, { index, timestamp }]));
  return (criterionId, evidenceId) => {
    const edit = edits.get(criterionId);
    if (!edit) return true;
    const item = entries.get(evidenceId);
    const previous = edit.lastEvidenceId ? entries.get(edit.lastEvidenceId) : undefined;
    return !!item && item.timestamp >= edit.changedAt && (!previous || item.index > previous.index);
  };
}

export function reconcilePersistenceReferences(run: PersistenceState): PersistenceState {
  const criteria = run.criteria.slice(0, PERSISTENCE_MAX_CRITERIA);
  const criterionIds = new Set(criteria.map((criterion) => criterion.id));
  const eligible = criterionEvidenceFilter(run);
  const evidence = run.evidence.slice(-PERSISTENCE_MAX_EVIDENCE).map((item) => ({
    ...item,
    criterionIds: item.criterionIds.filter((id) => criterionIds.has(id) && eligible(id, item.id)),
  }));
  const evidenceIds = new Set(evidence.map((item) => item.id));
  const childAssignments = run.childAssignments.slice(0, PERSISTENCE_MAX_ASSIGNMENTS).map((assignment) => ({
    ...assignment,
    criterionIds: assignment.criterionIds.filter((id) => criterionIds.has(id)),
    evidenceIds: assignment.evidenceIds.filter((id) => evidenceIds.has(id)),
  }));
  const ownerNodeIds = new Set(childAssignments.map((assignment) => assignment.nodeId));
  const normalizedCriteria = criteria.map((criterion) => {
    const retainedEvidenceIds = criterion.evidenceIds.filter((id) => evidenceIds.has(id) && eligible(criterion.id, id));
    return {
      ...criterion,
      evidenceIds: retainedEvidenceIds,
      ownerNodeIds: criterion.ownerNodeIds.filter((id) => ownerNodeIds.has(id)),
      status: criterion.status === 'satisfied' && retainedEvidenceIds.length === 0 ? 'active' as const : criterion.status,
    };
  });
  const criterionLinks = new Map<string, string[]>();
  for (const criterion of normalizedCriteria) {
    for (const evidenceId of criterion.evidenceIds) {
      criterionLinks.set(evidenceId, [...(criterionLinks.get(evidenceId) ?? []), criterion.id]);
    }
  }
  const normalizedEvidence = evidence.map((item) => criterionLinks.has(item.id)
    ? { ...item, criterionIds: [...new Set([...item.criterionIds, ...criterionLinks.get(item.id)!])].slice(0, PERSISTENCE_MAX_CRITERIA) }
    : item);
  return {
    ...run,
    criteria: normalizedCriteria,
    ...(run.criterionEdits && { criterionEdits: run.criterionEdits.filter((edit) => criterionIds.has(edit.criterionId)) }),
    evidence: normalizedEvidence,
    childAssignments,
    steering: run.steering.slice(-PERSISTENCE_MAX_STEERING),
    timeline: run.timeline.slice(-PERSISTENCE_MAX_TIMELINE_EVENTS),
  };
}

export function transitionPersistence(run: PersistenceState, status: PersistenceStatus, now = Date.now()): PersistenceState {
  const reconciled = reconcilePersistenceReferences(run);
  if (!canTransitionPersistence(reconciled.status, status)) throw new Error(`Persistence cannot transition from ${reconciled.status} to ${status}.`);
  // Gate A (strict, verification-level-independent): a required criterion may
  // only be satisfied, and a run may only complete, with current NON-VERIFIER
  // evidence. A verifier pass alone can never satisfy a required criterion.
  const currentEvidenceIds = status === 'completed' ? new Set(reconciled.evidence.filter(isPersistenceCriterionEvidence).map((evidence) => evidence.id)) : null;
  if (currentEvidenceIds && reconciled.criteria.some((criterion) => criterion.required && criterion.status !== 'waived' && (
    criterion.status !== 'satisfied' || !criterion.evidenceIds.some((id) => currentEvidenceIds.has(id))
  ))) throw new Error('Persistence cannot complete while a required criterion lacks current non-verifier evidence.');
  return persistenceStateSchema.parse({
    ...reconciled,
    status,
    executionState: status === 'active' ? reconciled.executionState : status === 'verifying' ? 'waiting' : 'idle',
    blockedReason: status === 'blocked' ? reconciled.blockedReason : null,
    completedAt: status === 'completed' ? now : reconciled.completedAt,
    updatedAt: now,
  });
}

export function normalizePersistenceBrief(brief: string): { objective: string; criteria: Array<Pick<PersistenceCriterion, 'title' | 'description' | 'required'>>; preserveBrief: boolean } {
  const normalized = brief.replace(/\r\n?/gu, '\n').trim();
  if (!normalized) throw new Error('A prompt is required.');
  const compact = normalized.replace(/[ \t]+/gu, ' ').replace(/\n{3,}/gu, '\n\n');
  const objective = compact.length <= PERSISTENCE_OBJECTIVE_LIMIT
    ? compact
    : conciseObjective(compact);
  const candidates = compact.split('\n').flatMap((line) => {
    const match = /^\s*(?:[-*+]\s+|\d+[.)]\s+)(.+)$/u.exec(line);
    if (!match) return [];
    const value = match[1]!.replace(/\s+/gu, ' ').trim();
    return value.length >= 4 ? [value] : [];
  });
  const unique = [...new Set(candidates.map((value) => value.slice(0, 2_000)))].slice(0, Math.max(0, PERSISTENCE_MAX_CRITERIA - 1));
  const criteria = unique.length > 0
    ? unique.map((description) => ({ title: criterionTitle(description), description, required: true }))
    : [{
        title: PERSISTENCE_DELIVERY_TITLE,
        description: objective.slice(0, 2_000),
        required: true,
      }];
  criteria.push({
    title: PERSISTENCE_VERIFICATION_TITLE,
    description: PERSISTENCE_VERIFICATION_DETAIL,
    required: true,
  });
  return { objective, criteria: criteria.slice(0, PERSISTENCE_MAX_CRITERIA), preserveBrief: compact !== objective };
}

function conciseObjective(brief: string): string {
  const firstHeading = brief.split('\n').find((line) => /^#{1,3}\s+\S/u.test(line))?.replace(/^#{1,3}\s+/u, '').trim();
  const firstParagraph = brief.split(/\n\s*\n/u).map((part) => part.replace(/^#{1,6}\s+/u, '').trim()).find(Boolean) ?? brief;
  const lead = firstHeading && !firstParagraph.startsWith(firstHeading) ? `${firstHeading}: ${firstParagraph}` : firstParagraph;
  const clipped = lead.slice(0, PERSISTENCE_OBJECTIVE_LIMIT - 1).trimEnd();
  return `${clipped}…`;
}

function criterionTitle(description: string): string {
  const sentence = description.split(/(?<=[.!?])\s/u)[0] ?? description;
  if (sentence.length <= 120) return sentence.replace(/[.:;!?]+$/u, '');
  const clipped = sentence.slice(0, 117);
  const boundary = clipped.lastIndexOf(' ');
  return `${clipped.slice(0, boundary > 70 ? boundary : clipped.length).trimEnd()}…`;
}

export function createPersistenceCriterion(
  input: Pick<PersistenceCriterion, 'title' | 'description' | 'required'> & Partial<Pick<PersistenceCriterion, 'id' | 'status' | 'evidenceIds' | 'ownerNodeIds'>>,
  now = Date.now(),
): PersistenceCriterion {
  return {
    id: input.id ?? `criterion-${randomUUID()}`,
    title: input.title.trim(),
    description: input.description.trim(),
    required: input.required,
    status: input.status ?? 'pending',
    evidenceIds: [...new Set(input.evidenceIds ?? [])].slice(0, 64),
    ownerNodeIds: [...new Set(input.ownerNodeIds ?? [])].slice(0, 64),
    updatedAt: now,
  };
}

export function appendPersistenceTimeline(
  run: PersistenceState,
  type: PersistenceTimelineEvent['type'],
  summary: string,
  now = Date.now(),
): PersistenceState {
  const event: PersistenceTimelineEvent = {
    id: `run-event-${randomUUID()}`,
    type,
    summary: summary.trim().slice(0, 1_000),
    timestamp: now,
    revision: run.revision,
  };
  return { ...run, timeline: [...run.timeline, event].slice(-PERSISTENCE_MAX_TIMELINE_EVENTS), updatedAt: now };
}
