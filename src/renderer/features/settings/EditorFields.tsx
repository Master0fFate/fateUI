import { useId, useLayoutEffect, useRef, useState, type InputHTMLAttributes } from 'react';
import { HOOK_TIMEOUT_MAX_SECONDS } from '../../../shared/contracts/hooks';

type Issue = { message: string };
type SchemaIssue = { path: readonly PropertyKey[]; code: string };

// Let the shared list schema handle both malformed JSON and the wrong JSON
// type. No parser diagnostics or argument values belong in a UI error.
export function serverArguments(value: string): unknown {
  try { return JSON.parse(value.trim() || '[]'); }
  catch { return null; }
}

const fieldMessages: Record<string, string> = {
  name: 'Start with a lowercase letter. Use a–z, 0–9, _ or - (up to 64 characters).',
  args: 'Enter a JSON array of strings, e.g. ["--stdio"]. Up to 32 arguments of 2,048 characters each.',
  extensions: 'Enter up to 32 extensions with a leading dot, e.g. .ts, .tsx.',
  command: 'Enter a command.',
  url: 'Use HTTPS or local HTTP without credentials or a fragment.',
  matcher: 'Use a valid regular expression up to 200 characters.',
  timeoutSeconds: `Enter a whole number from 1 to ${HOOK_TIMEOUT_MAX_SECONDS} seconds.`,
};

/** Match the first shared contract failure to its input, even in a collapsed row. */
export function useEditorValidation(rows: { name: string }[], expand?: (index: number) => void) {
  const [problem, setProblem] = useState<(Issue & { rows: typeof rows; row: number; field: string }) | null>(null);
  const errorFor = (row: number, field: string) =>
    problem?.rows === rows && problem.row === row && problem.field === field ? problem : null;
  const showError = (issues: readonly SchemaIssue[], setMessage: (message: string) => void) => {
    const first = issues[0];
    if (!first) return;
    const [row, key] = first.path;
    if (typeof row === 'number' && typeof key === 'string') {
      const message = key === 'command' && first.code === 'too_big' ? 'Shorten this command.'
        : fieldMessages[key] ?? 'Check this value.';
      setProblem({ rows, row, field: key, message });
      expand?.(row);
      return;
    }
    const names = rows.map((item) => item.name.trim());
    const duplicate = names.findIndex((name, index) => names.indexOf(name) !== index);
    if (duplicate !== -1) {
      setProblem({ rows, row: duplicate, field: 'name', message: 'This name is already in use.' });
      expand?.(duplicate);
    } else {
      setMessage('Too many entries. Remove an entry before saving.');
    }
  };
  return { errorFor, showError };
}

export function EditorField({ label, issue, wide, ...input }: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  issue: Issue | null;
  wide?: boolean;
}) {
  const id = useId();
  const ref = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (issue && ref.current) {
      ref.current.focus({ preventScroll: true });
      ref.current.parentElement?.scrollIntoView?.({ block: 'center' });
    }
  }, [issue]);
  return (
    <label className={`settings-input-row${wide ? ' settings-card-wide' : ''}`}>
      <span>{label}</span>
      <input {...input} ref={ref} aria-invalid={issue ? true : undefined} aria-describedby={issue ? id : undefined} />
      {issue && <span id={id} role="alert" className="settings-editor-error">{issue.message}</span>}
    </label>
  );
}

export function EditorStatus({ message }: { message: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!message || !ref.current || ref.current.closest('[hidden]')) return;
    ref.current.scrollIntoView?.({ block: 'nearest' });
    if (document.activeElement === document.body) ref.current.focus({ preventScroll: true });
  }, [message]);
  return message ? <span className="settings-card-status" tabIndex={-1} ref={ref} role="status">{message}</span> : null;
}
