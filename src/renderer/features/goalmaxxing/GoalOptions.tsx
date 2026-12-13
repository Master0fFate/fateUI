import { Undo2, X } from 'lucide-react';
import { useId, useRef } from 'react';
import type { GoalMaxCreateInput } from '../../../shared/contracts/goalmaxxing';
import { AppTooltip } from '../../components/AppTooltip';
import { SelectControl } from '../../components/SelectControl';
import './goal-fields.css';

export type GoalOptionsDraft = {
  tokenLimit: string;
  timeMinutes: string;
  tokenDirty: boolean;
  timeDirty: boolean;
  verificationLevel: GoalMaxCreateInput['verificationLevel'] | '';
  agentStrategy: GoalMaxCreateInput['agentStrategy'] | '';
};

const yearInMs = 365 * 24 * 60 * 60_000;

export function parseGoalLimits({ tokenLimit: tokens, timeMinutes: minutes }: Pick<GoalOptionsDraft, 'tokenLimit' | 'timeMinutes'>) {
  const count = tokens.trim();
  const time = minutes.trim();
  const tokenLimit = count ? Number(count) : null;
  if (tokenLimit !== null && (!/^\d+$/u.test(count) || !Number.isSafeInteger(tokenLimit) || tokenLimit < 1)) {
    return { field: 'tokens', error: 'Enter a positive whole number of tokens.' } as const;
  }
  const exact = Number(time) * 60_000;
  const timeLimitMs = time ? Math.round(exact) : null;
  if (timeLimitMs !== null && (!/^(?:\d+(?:\.\d+)?|\.\d+)$/u.test(time)
    || !Number.isSafeInteger(timeLimitMs) || timeLimitMs < 1 || timeLimitMs > yearInMs
    || Math.abs(exact - timeLimitMs) > Number.EPSILON * timeLimitMs)) {
    return { field: 'minutes', error: 'Use a duration from 1 ms to 365 days, in minutes.' } as const;
  }
  return { tokenLimit, timeLimitMs } as const;
}

export function useGoalLimits(draft: GoalOptionsDraft) {
  const fields = useRef<HTMLDivElement>(null);
  const limits = parseGoalLimits(draft);
  function focusError() {
    const field = fields.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]');
    const details = field?.closest('details');
    if (details) details.open = true;
    field?.focus();
  }
  return { fields, limits, focusError };
}

export function GoalOptions({ draft, onChange, validation, hostEdit = false, disabled = false }: {
  draft: GoalOptionsDraft;
  onChange: (patch: Partial<GoalOptionsDraft>) => void;
  validation: ReturnType<typeof useGoalLimits>;
  hostEdit?: boolean;
  disabled?: boolean;
}) {
  const { fields, limits } = validation;
  const errorId = useId();
  const keep = hostEdit ? [{ value: 'keep', label: 'Unchanged' }] : [];
  const invalid = 'error' in limits ? limits.field : null;
  const limitField = (field: 'tokens' | 'minutes') => {
    const token = field === 'tokens';
    const label = token ? 'Token limit' : 'Time · minutes';
    const value = token ? draft.tokenLimit : draft.timeMinutes;
    const dirty = token ? draft.tokenDirty : draft.timeDirty;
    const id = errorId + '-' + field;
    const action = (dirty ? 'Keep ' : 'Remove ') + (token ? 'token' : 'time') + ' limit';
    const change = (text: string, changed: boolean) => onChange(token
      ? { tokenDirty: changed, tokenLimit: text }
      : { timeDirty: changed, timeMinutes: text });
    // The host omits the old value. Deleting a tentative edit must not lift
    // the original limit. Removing one is a separate, reversible choice.
    return <div className="goalmax-field">
      <label htmlFor={id}>{label}</label>
      <div className="goalmax-limit">
        <input id={id} inputMode={token ? 'numeric' : 'decimal'} placeholder={hostEdit && !dirty ? 'Unchanged' : 'None'}
          value={value} disabled={disabled}
          aria-invalid={invalid === field || undefined} aria-describedby={invalid === field ? errorId : undefined}
          onChange={(event) => change(event.target.value, !hostEdit || Boolean(event.target.value.trim()))} />
        {hostEdit && <AppTooltip content={action}><button type="button" aria-label={action} disabled={disabled}
          onClick={() => change('', !dirty)}>
          {dirty ? <Undo2 size={14} /> : <X size={14} />}
        </button></AppTooltip>}
      </div>
    </div>;
  };
  return <div className="goalmax-budget-fields" ref={fields}>
    {limitField('tokens')}
    {limitField('minutes')}
    {'error' in limits && <p id={errorId} role="alert" className="goalmax-dialog-error">{limits.error}</p>}
    <div className="goalmax-field"><span>Verification</span>
      <SelectControl label="Verification level" value={draft.verificationLevel || 'keep'} disabled={disabled} className="goalmax-verification-select"
        options={[...keep, { value: 'normal', label: 'Normal' }, { value: 'strict', label: 'Strict' }]}
        onValueChange={(value) => { if (value === 'normal' || value === 'strict') onChange({ verificationLevel: value }); else if (hostEdit && value === 'keep') onChange({ verificationLevel: '' }); }} />
    </div>
    <div className="goalmax-field"><span>Agents</span>
      <SelectControl label="Goal agent strategy" value={draft.agentStrategy || 'keep'} disabled={disabled} className="goalmax-verification-select"
        options={[...keep, { value: 'auto', label: 'Auto' }, { value: 'read-only', label: 'Read only' }, { value: 'off', label: 'Off' }]}
        onValueChange={(value) => { if (value === 'auto' || value === 'read-only' || value === 'off') onChange({ agentStrategy: value }); else if (hostEdit && value === 'keep') onChange({ agentStrategy: '' }); }} />
    </div>
  </div>;
}
