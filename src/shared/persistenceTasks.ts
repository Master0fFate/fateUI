import type { Task } from './contracts/tasks';

// These strings also identify the default criteria in saved plans and tool receipts.
export const PERSISTENCE_DELIVERY_TITLE = 'Deliver the requested outcome';
export const PERSISTENCE_VERIFICATION_TITLE = 'Verify the delivered result';
export const PERSISTENCE_VERIFICATION_DETAIL = 'Current observable evidence must satisfy the atomic completion gate.';

// The earlier tool name is still present in saved conversations.
export function isPersistenceCompletion(name: string): boolean {
  return name === 'persistence_complete' || name === 'goalmax_complete';
}

// Stored task origins predate Persistence. The two built-in checks describe
// the run itself. Never show those checks as work or echo the user's brief.
export function visibleTask(task: Pick<Task, 'source' | 'title' | 'detail'>): boolean {
  return task.source !== 'goalmax' || (task.title !== PERSISTENCE_DELIVERY_TITLE
    && !(task.title === PERSISTENCE_VERIFICATION_TITLE && task.detail === PERSISTENCE_VERIFICATION_DETAIL));
}
