import type { PersistenceEvidence } from '../../../shared/contracts/persistence';
import { persistenceCheckRan, persistenceCommandKind } from './PersistenceProgressEngine';

type Invalidation = NonNullable<PersistenceEvidence['invalidation']>;

export function invalidate(item: PersistenceEvidence, at: number, source: Invalidation['source']): PersistenceEvidence {
  // Retain the first cause. A later edit must not turn a superseded result
  // into a misleading report that this check preceded a file change.
  return item.current ? { ...item, current: false, invalidation: { at, source } } : item;
}

export function isVerificationEvidence(item: PersistenceEvidence): boolean {
  return item.kind === 'test' || item.kind === 'build' || item.kind === 'lint';
}

// Use exactly the same predicate in the status ledger and the gate. A
// successful ordinary command can support a task without testing a change.
export function isPassingCheck(item: PersistenceEvidence): boolean {
  return item.current && item.source === 'root-tool' && isVerificationEvidence(item) && item.exitCode === 0
    && !!item.command && persistenceCommandKind(item.command) === item.kind && persistenceCheckRan(item.command, item.summary);
}

export function invalidationDetail(item: PersistenceEvidence): string {
  const event = item.invalidation;
  const recorded = 'recordedAt=' + item.timestamp;
  if (!event) return 'No longer current (' + recorded + '). Inspect the latest evidence.';
  const reasons = {
    'superseded': 'A newer result for the same operation replaced this ID. Use the latest successful ID.',
    'resolved': 'A later passing check resolved this failure.',
    'workspace': 'The workspace changed after this check. Rerun it.',
    'root-write': 'A file operation followed this check. Rerun it.',
    'child-write': 'A delegated operation may have changed files. Recheck after it settles.',
    'possible-write': 'A later command could have changed files. Run the check last, by itself.',
    'unstable': 'Another operation overlapped the check or its workspace changed. Rerun the check alone.',
    'unbound': 'The check lacks a reliable workspace snapshot. Rerun it after the workspace is accessible.',
    'unavailable': 'The workspace could no longer be inspected. Recheck when accessible.',
  };
  const time = event.source === 'workspace' ? 'lastChangeAt' : 'invalidatedAt';
  return `${reasons[event.source]} ${recorded} ${time}=${event.at} source=${event.source}`;
}

export function checkDiagnostic(item: PersistenceEvidence): string {
  if (!item.current && item.invalidation) return ' · ' + invalidationDetail(item);
  if (!item.command && !isVerificationEvidence(item)) return '';
  return ` · check=${isPassingCheck(item) ? 'yes' : 'no'} · recordedAt=${item.timestamp}`;
}

export function missingCheckFinding(evidence: readonly PersistenceEvidence[]): string {
  const action = 'Run a successful test, build, lint, or typecheck separately after changes, then call persistence_complete.';
  const latest = evidence.findLast((item) => item.source === 'root-tool' && item.command);
  const check = evidence.findLast((item) => isVerificationEvidence(item) || item.invalidation?.source === 'unstable' || item.invalidation?.source === 'unbound');
  if (check && !check.current) {
    const unavailable = check.invalidation?.source === 'unstable' || check.invalidation?.source === 'unbound';
    return `${unavailable ? 'Unverified' : 'Stale'} check ${check.id}. ${invalidationDetail(check)} ${action}`;
  }
  if (check?.source === 'child-tool') return 'A delegated check cannot verify the final root workspace. ' + action;
  if (check && check.exitCode !== 0) return `Check ${check.id} failed (exit=${check.exitCode ?? 'unknown'}, recordedAt=${check.timestamp}). ${action}`;
  if (!latest?.command) return 'No verification command was recorded. ' + action;
  const recognized = persistenceCommandKind(latest.command) !== 'command';
  const cause = recognized ? 'The output did not confirm an executed check.' : 'This is an ordinary command, not a recognized check.';
  const hint = /\b(?:python[\d.]*|py|pytest)\b/iu.test(latest.command)
    ? ' For Python, run python -m unittest discover or python -m pytest directly with a passing summary.' : '';
  return `${latest.id} (${latest.kind}, exit=${latest.exitCode ?? 'unknown'}, recordedAt=${latest.timestamp}). ${cause}${hint} ${action}`;
}
