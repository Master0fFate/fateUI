import { persistenceStateSchema, type PersistenceState } from '../../../shared/contracts/persistence';
import { PERSISTENCE_DELIVERY_TITLE, PERSISTENCE_PLAN_PLACEHOLDER_TITLE, PERSISTENCE_TASK_PLAN_TIMELINE_PREFIX, PERSISTENCE_VERIFICATION_TITLE } from './PersistenceStateMachine';

/** Upgrade and validate the authoritative snapshot without replaying conversation history. */
export function migratePersistenceSnapshot(value: unknown): PersistenceState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Persistence snapshot is not an object.');
  const version = (value as { schemaVersion?: unknown }).schemaVersion;
  if (version === 2) return persistenceStateSchema.parse(backfillTaskPlanCaptured(value));
  if (version !== 1) throw new Error(`Unsupported Persistence snapshot version ${String(version)}.`);

  const legacy = structuredClone(value) as Record<string, unknown>;
  const criteria = Array.isArray(legacy.criteria) ? legacy.criteria as Array<Record<string, unknown>> : [];
  const evidence = Array.isArray(legacy.evidence) ? legacy.evidence as Array<Record<string, unknown>> : [];
  const evidenceById = new Map(evidence.flatMap((item) => typeof item.id === 'string' ? [[item.id, item] as const] : []));
  for (const criterion of criteria) {
    if (typeof criterion.id !== 'string' || !Array.isArray(criterion.evidenceIds)) continue;
    for (const evidenceId of criterion.evidenceIds) {
      if (typeof evidenceId !== 'string') continue;
      const item = evidenceById.get(evidenceId);
      if (!item) continue;
      const linked = Array.isArray(item.criterionIds) ? item.criterionIds.filter((id): id is string => typeof id === 'string') : [];
      item.criterionIds = [...new Set([...linked, criterion.id])];
    }
  }
  return persistenceStateSchema.parse(backfillTaskPlanCaptured({ ...legacy, schemaVersion: 2, steering: [] }));
}

/**
 * Version-2 snapshots written before the durable taskPlanCaptured flag rely on
 * the bounded timeline for plan detection. If the plan event was evicted, infer
 * the flag from the durable criteria structure: a captured plan replaces the
 * intake placeholder and adds the control-plane verification criterion.
 */
function backfillTaskPlanCaptured(value: object): object {
  const record = value as Record<string, unknown>;
  if (record.taskPlanCaptured === true) return value;
  const timeline = Array.isArray(record.timeline) ? record.timeline as Array<Record<string, unknown>> : [];
  const hasPlanEvent = timeline.some((event) => typeof event.summary === 'string' && event.summary.startsWith(PERSISTENCE_TASK_PLAN_TIMELINE_PREFIX));
  if (hasPlanEvent) return { ...record, taskPlanCaptured: true };
  // The intake placeholder criterion persists until the model replaces it with
  // the real task plan. If it is absent and a verification criterion exists, the
  // plan was captured but the durable flag and timeline event were lost.
  const criteria = Array.isArray(record.criteria) ? record.criteria as Array<Record<string, unknown>> : [];
  const hasPlaceholder = criteria.some((criterion) => typeof criterion.title === 'string' && criterion.title.trim().toLocaleLowerCase() === PERSISTENCE_PLAN_PLACEHOLDER_TITLE.trim().toLocaleLowerCase());
  if (hasPlaceholder && record.status !== 'completed' && record.status !== 'cancelled') {
    return { ...record, taskPlanCaptured: false, criteria: criteria.map((criterion) => criterion.title === PERSISTENCE_PLAN_PLACEHOLDER_TITLE
      ? { ...criterion, title: PERSISTENCE_DELIVERY_TITLE, description: String(record.objective ?? '').slice(0, 2_000) }
      : criterion) };
  }
  if (record.taskPlanCaptured === false) return value;
  const hasVerificationCriterion = criteria.some((criterion) => typeof criterion.title === 'string' && criterion.title.trim().toLocaleLowerCase() === PERSISTENCE_VERIFICATION_TITLE.trim().toLocaleLowerCase());
  if (!hasPlaceholder && hasVerificationCriterion) return { ...record, taskPlanCaptured: true };
  return value;
}
