import { createHash } from 'node:crypto';
import type { AssistantMessage, ToolResultMessage } from '@earendil-works/pi-ai';
import type { GoalMaxState } from '../../../shared/contracts/goalmaxxing';

type Progress = GoalMaxState['progress'];

export interface ToolBatch {
  message: Pick<AssistantMessage, 'content' | 'provider' | 'model'>;
  toolResults: readonly Pick<ToolResultMessage, 'toolCallId' | 'toolName' | 'isError' | 'content'>[];
}

/** Pi may run many provider requests inside a single root prompt. Compare
 * only complete, all-error batches. A partial success or different request
 * can be progress. Neither tool inputs nor diagnostics leave this function. */
export function failedBatchFingerprint({ message, toolResults }: ToolBatch): string | undefined {
  if (!toolResults.length || toolResults.some((result) => !result.isError)) return;
  const calls = message.content.filter((part) => part.type === 'toolCall');
  if (calls.length !== toolResults.length) return;
  const byId = new Map(toolResults.map((item) => [item.toolCallId, item]));
  if (byId.size !== calls.length) return;
  const hash = createHash('sha256').update(JSON.stringify([message.provider, message.model]));
  for (const call of calls) {
    const result = byId.get(call.id);
    if (!result || call.name !== result.toolName) return;
    byId.delete(call.id);
    try { hash.update(JSON.stringify([call.namespace, call.name, call.arguments, call.argumentsError])); }
    catch { return; }
    for (const part of result.content) {
      if (part.type !== 'text' || typeof part.text !== 'string') return;
      hash.update(String(part.text.length)).update(':').update(part.text);
    }
  }
  return hash.digest('hex');
}

export function restartProgress(progress: Progress): Progress {
  return {
    ...progress, noProgressTurnCount: 0, repeatedFailureCount: 0, lastFailureFingerprint: null,
    planningOnlyTurnCount: 0, emptyTurnCount: 0,
  };
}

// Evaluate at dispatch, after verification has had a chance to finish and
// after explicit user input, delegated work and budget checks take priority.
export function continuationBlocker(progress: Progress): string | null {
  if ((progress.emptyTurnCount ?? 0) >= 2) return 'The model returned two empty turns. Check the provider or switch models before resuming.';
  if (progress.noProgressTurnCount >= 2 && progress.repeatedFailureCount >= 3) {
    return 'The same tool failed repeatedly. Resolve the failure or change the approach before resuming.';
  }
  if (progress.noProgressTurnCount >= 4) return 'Four turns without new evidence or changes. Review the last attempt before resuming.';
  return null;
}

export function goalMaxScopeOverlap(objective: string, text: string): number {
  const objectiveTerms = terms(objective);
  if (objectiveTerms.size === 0) return 1;
  const textTerms = terms(text);
  let matched = 0;
  for (const term of objectiveTerms) if (textTerms.has(term)) matched += 1;
  return matched / objectiveTerms.size;
}

export function goalMaxResearchProgress(goal: GoalMaxState, text: string, novelInvestigation: boolean): boolean {
  const compact = text.replace(/\s+/gu, ' ').trim();
  if (!novelInvestigation || compact.length < 80 || terms(compact).size < 6) return false;
  const scope = [
    goal.objective,
    ...goal.criteria.filter((criterion) => criterion.status !== 'satisfied' && criterion.status !== 'waived')
      .flatMap((criterion) => [criterion.title, criterion.description]),
    ...goal.steering.slice(-8).map((item) => item.text),
  ].filter(Boolean).join('\n');
  return goalMaxScopeOverlap(scope, compact) >= 0.035;
}

function terms(value: string): Set<string> {
  return new Set(value.toLocaleLowerCase().match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}_-]{3,}/gu)?.filter((term) => !stopWords.has(term)) ?? []);
}

const stopWords = new Set(['this', 'that', 'with', 'from', 'have', 'will', 'into', 'your', 'then', 'when', 'where', 'which', 'should', 'could', 'would', 'about', 'without', 'implementation']);
