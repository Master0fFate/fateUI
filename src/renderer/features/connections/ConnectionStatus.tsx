import { SkinGlyph } from '../../skins/SkinProvider';
import { useId, type ReactNode } from 'react';
import { Radio, SlidersHorizontal, WifiOff } from 'lucide-react';
import type { PermissionLevel } from '../../../shared/contracts/ipc';
import './connections.css';

export interface ConnectionStatusProps {
  /** Host identity comes from the authenticated workspace, not the browser location. */
  hostName: string;
  connected: boolean;
  /** Host/transport supplied description; never derive task completion from disconnection. */
  statusLabel: string;
  workspaceName: string | null;
  sessionId: string | null;
  permissionLevel: PermissionLevel | null;
  /** Current selected-session fact supplied by the host; null is not fresh evidence. */
  running: boolean | null;
  lastConfirmedAt: number | null;
  /** A factual last-known label from host state, not inferred from connection loss. */
  lastConfirmedStatus: string | null;
  controlLabel: string;
  controlAction?: ReactNode;
  panelId: string;
  panelOpen: boolean;
  onOpenChange: (open: boolean) => void;
}

function confirmedTime(value: number | null): { label: string; dateTime?: string } {
  if (value === null) return { label: 'No confirmed host update yet' };
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { label: 'Last confirmed time unavailable' };
  return { label: `Last confirmed ${date.toLocaleString()}`, dateTime: date.toISOString() };
}

/** Mount once, immediately before the prompt. The panel deliberately has no second status strip. */
export function ConnectionStatus({ hostName, connected, statusLabel, workspaceName, sessionId, permissionLevel, running, lastConfirmedAt, lastConfirmedStatus, controlLabel, controlAction, panelId, panelOpen, onOpenChange }: ConnectionStatusProps) {
  const descriptionId = useId();
  const confirmed = confirmedTime(lastConfirmedAt);
  const action = panelOpen ? 'Hide controls' : 'Review controls';
  const warnAboutHostWork = !connected || running === true;
  return (
    <section className="connection-status" aria-label="Connection status" aria-describedby={warnAboutHostWork ? descriptionId : undefined}>
      <div className="connection-status-copy" role="status" aria-live="polite" aria-atomic="true">
        <strong title={hostName}>{connected ? <Radio size={14} aria-hidden="true" /> : <WifiOff size={14} aria-hidden="true" />}
          <span className="visually-hidden">Host: </span>{hostName}</strong>
        <span className="connection-workspace" title={workspaceName ?? undefined}><span className="visually-hidden">Workspace: </span>{workspaceName ?? 'none selected'}</span>
        <span className="visually-hidden">Session: {sessionId ?? 'none selected'}</span>
        <span className={connected && statusLabel === 'observing' ? 'visually-hidden' : undefined}>{statusLabel}</span>
        <span className="connection-role">{controlLabel}</span>
        <span><span className="visually-hidden">Permission: </span>{permissionLevel ?? 'unknown'}</span>
        {connected && <span className={running === false ? 'visually-hidden' : undefined}>Selected session: {running === true ? 'running' : running === false ? 'not running' : 'unknown'}</span>}
        {!connected && <><span>Last confirmed state: {lastConfirmedStatus ?? 'unknown'}</span><time dateTime={confirmed.dateTime}>{confirmed.label}</time></>}
      </div>
      <div className="connection-actions">
        {controlAction}
        <button id={`${panelId}-trigger`} type="button" aria-label={action} title={action} aria-expanded={panelOpen} aria-controls={panelId} onClick={() => onOpenChange(!panelOpen)}>
          <SkinGlyph text="set"><SlidersHorizontal size={16} aria-hidden="true" /></SkinGlyph>
        </button>
      </div>
      {warnAboutHostWork && <p id={descriptionId} className="connection-warning">{!connected ? 'Host state is unconfirmed. ' : ''}Work, including paid work, may continue on the host. Disconnecting does not mean it stopped or completed.</p>}
    </section>
  );
}
