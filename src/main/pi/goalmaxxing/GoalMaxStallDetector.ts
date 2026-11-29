import type { GoalMaxState } from '../../../shared/contracts/goalmaxxing';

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
  return new Set(value.toLocaleLowerCase().match(/[a-z0-9][a-z0-9_-]{3,}/gu)?.filter((term) => !stopWords.has(term)) ?? []);
}

const stopWords = new Set(['this', 'that', 'with', 'from', 'have', 'will', 'into', 'your', 'then', 'when', 'where', 'which', 'should', 'could', 'would', 'about', 'without', 'implementation']);
