import * as Popover from '@radix-ui/react-popover';
import { ChevronUp, CircleAlert, ExternalLink } from 'lucide-react';
import type { UpdateCheckResult, UpdateState } from '../../../shared/contracts/ipc';
import { presentUpdateState } from './updatePresentation';

type Props = {
  state: UpdateState | null;
  result: UpdateCheckResult | null;
  openRelease: (() => void) | undefined;
};

/** Automatic checks run in packaged builds. Keep the footer available for the
 * current editor while retaining the reason and the manual recovery path. */
export function UpdateNotice({ state, result, openRelease }: Props) {
  if ((!state || state.status === 'idle') && !result) return null;
  const notice = presentUpdateState(state);
  if (state?.status === 'error' || state?.status === 'unavailable') {
    const label = state.status === 'unavailable' ? 'Updates unavailable' : state.version ? 'Update failed' : 'Update check failed';
    const reason = notice?.detail ?? notice?.title;
    return <Popover.Root>
      <Popover.Trigger type="button" className="update-issue">
        <CircleAlert size={13} aria-hidden="true" />{label}<ChevronUp size={12} aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="context-picker update-details" aria-label="Update details" side="top" align="start" sideOffset={6} collisionPadding={10}>
          <div>{reason}</div>
          {openRelease && <button type="button" className="update-download-link" onClick={openRelease}>
            View GitHub Releases <ExternalLink size={13} aria-hidden="true" />
          </button>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>;
  }
  const title = notice?.title ?? (result?.status !== 'available' ? result?.message : undefined);
  return <>
    {title && <div className="update-check-result" role="status">
      <span>{title}</span>
      {notice?.detail && <span className="update-check-detail">{notice.detail}</span>}
    </div>}
    {openRelease && result?.status === 'available' && (!state || state.status === 'idle') &&
      <button type="button" className="update-download-link" onClick={openRelease}>
        {result.productionVersion ? `View ${result.productionVersion} release` : 'View GitHub Releases'}
      </button>}
  </>;
}
