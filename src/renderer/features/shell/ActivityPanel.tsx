import { SkinGlyph } from '../../skins/SkinProvider';
import { getDesktopApiOptional, getFateApi } from '../../platform/api';
import { ipcErrorMessage } from '../../lib/ipcError';
import { permissionLabels } from '../../lib/permissionLabels';
import {
  Bot,
  Check,
  CircleAlert,
  Cpu,
  FileText,
  Info,
  Timer,
  ListChecks,
  Loader2,
  MessagesSquare,
  RefreshCw,
  Send,
  TriangleAlert,
  Undo2,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Virtuoso } from 'react-virtuoso';
import { useShallow } from 'zustand/react/shallow';
import type { PermissionLevel } from '../../../shared/contracts/ipc';
import type { AttestationQueryResult, MutationAttestation } from '../../../shared/contracts/mutationAttestation';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';
import {
  FLIGHT_RECORDER_LIMIT,
  selectFlightRecorder,
  type FlightDeckTarget,
  type FlightRecorderRow,
  type RecorderSources,
} from './flightDeck';

const LEDGER_QUERY_LIMIT = 1000;

const DISCLOSURE = 'Live events stay in memory. The local ledger holds unsigned hashes for direct file writes only. It excludes shell commands, formatters, external edits, diffs and commits.';

/** Generic recovery copy; raw ledger errors are never surfaced (they may name local storage paths). */
const RECOVERY = 'The direct-write ledger could not be read for this project.';

type SourceFilter = 'all' | FlightRecorderRow['source'];

const SOURCE_FILTERS: readonly { value: Exclude<SourceFilter, 'all'>; label: string; title: string }[] = [
  { value: 'root', label: 'Root', title: 'Show only main-agent activity' },
  { value: 'legacy', label: 'Historical', title: 'Show only historical standalone agent activity' },
  { value: 'team', label: 'Team', title: 'Show only Agent Team activity' },
];

const SOURCE_LABEL: Record<FlightRecorderRow['source'], string> = {
  root: 'Root',
  legacy: 'Historical',
  team: 'Team',
};

const KIND_LABEL: Record<FlightRecorderRow['kind'], string> = {
  tool: 'tool',
  message: 'message',
  error: 'error',
  run: 'agent run',
  task: 'task',
  envelope: 'envelope',
  lifecycle: 'lifecycle event',
};

function permissionLabel(level: PermissionLevel | null): string {
  return level ? permissionLabels[level] : 'Unknown permission';
}

function shortHash(hash: string): string {
  return hash.slice(0, 8);
}

/** Honest hash summary: a real transition only when a prior hash was captured. */
function hashSummary(attestation: MutationAttestation): string {
  const post = attestation.postHash ? shortHash(attestation.postHash) : 'removed';
  if (attestation.preState === 'hashed' && attestation.preHash) return `${shortHash(attestation.preHash)} → ${post}`;
  if (attestation.preState === 'oversize') return `oversize prior · ${post}`;
  return `new file · ${post}`;
}

/** Visible actor identity; never only in a tooltip. */
function actorDetail(actor: MutationAttestation['actor']): string {
  switch (actor.kind) {
    case 'root': return 'Main agent';
    case 'legacy': return `Subagent ${actor.runId.slice(0, 8)}`;
    case 'team': {
      const base = `Node ${actor.nodeId.slice(0, 8)}`;
      return actor.taskId ? `${base} · task ${actor.taskId.slice(0, 8)}` : base;
    }
  }
}

function formatClock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(undefined, { hour12: false });
}

function fullDateTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString();
}

function activityKindIcon(kind: FlightRecorderRow['kind'] | 'write'): LucideIcon {
  switch (kind) {
    case 'write': return FileText;
    case 'tool': return Wrench;
    case 'message': return MessagesSquare;
    case 'error': return CircleAlert;
    case 'run': return Bot;
    case 'task': return ListChecks;
    case 'envelope': return Send;
    default: return Cpu;
  }
}

function isWriteRow(row: ActivityRow): boolean {
  // Writes include retained write/edit tool rows without a ledger match (for
  // example in an untrusted project) alongside merged and ledger-only rows.
  return row.kind === 'write' || (row.kind === 'tool' && (row.title === 'write' || row.title === 'edit'));
}

// ---------------------------------------------------------------------------
// Ledger query (trusted-project gated, cross-project safe, manually refreshed).
// ---------------------------------------------------------------------------

type LedgerStatus = 'loading' | 'ready' | 'error';

interface LedgerState {
  status: LedgerStatus;
  result: AttestationQueryResult | null;
  /** The trusted project path the current result belongs to (null until a query settles). */
  projectPath: string | null;
}

const LEDGER_INITIAL: LedgerState = { status: 'loading', result: null, projectPath: null };

function useAttestationLedger(projectPath: string | null, trusted: boolean) {
  const [state, setState] = useState<LedgerState>(LEDGER_INITIAL);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const refresh = useCallback(() => setRefreshNonce((value) => value + 1), []);

  useEffect(() => {
    // The ledger is queried only for a TRUSTED project. A same-path trust
    // downgrade re-runs this effect (trusted is a dependency) and clears any
    // rows loaded while trusted. A different trusted project must never briefly
    // show the previous project's rows: it clears to a loading state keyed to
    // the new path. A same-project refresh keeps the previous rows visible.
    if (!projectPath || !trusted) {
      setState({ status: 'ready', result: { rows: [], truncated: false }, projectPath });
      return;
    }
    let cancelled = false;
    setState((previous) => ({
      status: 'loading',
      result: previous.projectPath === projectPath ? previous.result : null,
      projectPath,
    }));
    void (async () => {
      try {
        const result = await getFateApi().queryAttestations({ limit: LEDGER_QUERY_LIMIT });
        if (!cancelled) setState({ status: 'ready', result, projectPath });
      } catch {
        if (!cancelled) setState({ status: 'error', result: null, projectPath });
      }
    })();
    return () => { cancelled = true; };
  }, [projectPath, trusted, refreshNonce]);

  // State carries its own projectPath so stale rows are never rendered for a
  // different project, even before the effect clears them.
  const current = state.projectPath === projectPath;
  // The effect above clears rows only after a render. A trust downgrade must
  // hide them in the same render that shows the "not trusted" notice.
  const usable = current && trusted ? state.result : null;
  return {
    status: current ? state.status : ('loading' as LedgerStatus),
    rows: usable?.rows ?? [],
    truncated: usable?.truncated ?? false,
    refresh,
  };
}

// ---------------------------------------------------------------------------
// Merge: retained write/edit tool rows are joined with their ledger record into
// one row. The join is a bounded heuristic (actor + path + operation + time
// window), never a claimed causal identity.
// ---------------------------------------------------------------------------

const MATCH_WINDOW_MS = 10 * 60_000;

interface LedgerInfo {
  id: string;
  operation: MutationAttestation['operation'];
  path: string;
  detail: string;
}

export interface ActivityRow {
  id: string;
  timestamp: number;
  source: FlightRecorderRow['source'];
  /** Ledger-only rows sort after retained rows at the same timestamp. */
  rank: number;
  kind: FlightRecorderRow['kind'] | 'write';
  title: string;
  detail: string;
  target?: FlightDeckTarget;
  ledger?: LedgerInfo;
}

function retainedActorKey(source: FlightRecorderRow['source'], target: FlightDeckTarget | undefined): string | null {
  if (source === 'root') return 'root';
  if (!target) return null;
  if (source === 'legacy' && target.kind === 'agent') return `legacy:${target.runId}`;
  if (source === 'team' && target.kind === 'team-node') return `team:${target.nodeId}`;
  return null;
}

function attestationActorKey(actor: MutationAttestation['actor']): string {
  if (actor.kind === 'root') return 'root';
  if (actor.kind === 'legacy') return `legacy:${actor.runId}`;
  return `team:${actor.nodeId}`;
}

export interface ActivityMerge {
  rows: ActivityRow[];
  matchedLedgerIds: Set<string>;
}

export function mergeActivity(retained: readonly FlightRecorderRow[], attestations: readonly MutationAttestation[]): ActivityMerge {
  // Greedy one-to-one join: for each attestation, the closest unused retained
  // write/edit tool row with the same actor, path, and operation inside the
  // time window. Buckets retain input order, so equal-distance ties still pick
  // the first retained row. A candidate object is shared by every path bucket
  // it touches so a multi-path tool row can be consumed only once.
  type Candidate = { row: FlightRecorderRow; used: boolean };
  type PathIndex = Map<string, Candidate[]>;
  type OperationIndex = Map<MutationAttestation['operation'], PathIndex>;
  // Streaming renders commonly have no loaded ledger rows. Avoid all candidate
  // indexing work until there is an attestation that could consume the index.
  const candidateIndex = attestations.length === 0 ? null : new Map<string, OperationIndex>();
  if (candidateIndex) {
    for (const row of retained) {
      if (row.kind !== 'tool' || (row.title !== 'write' && row.title !== 'edit')) continue;
      const actorKey = retainedActorKey(row.source, row.target);
      if (!actorKey) continue;
      const candidate: Candidate = { row, used: false };
      let operationIndex = candidateIndex.get(actorKey);
      if (!operationIndex) {
        operationIndex = new Map();
        candidateIndex.set(actorKey, operationIndex);
      }
      let pathIndex = operationIndex.get(row.title);
      if (!pathIndex) {
        pathIndex = new Map();
        operationIndex.set(row.title, pathIndex);
      }
      // Repeated provenance references did not make the old scan consider a row
      // more than once, so index each matching path only once per candidate.
      const indexedPaths = new Set<string>();
      for (const reference of row.provenance?.affectedPaths ?? []) {
        if (reference.operation !== row.title || indexedPaths.has(reference.path)) continue;
        indexedPaths.add(reference.path);
        const bucket = pathIndex.get(reference.path);
        if (bucket) bucket.push(candidate);
        else pathIndex.set(reference.path, [candidate]);
      }
    }
  }

  const ledgerIdByRowId = new Map<string, string>();
  const matchedLedgerIds = new Set<string>();
  for (const attestation of attestations) {
    const candidates = candidateIndex
      ?.get(attestationActorKey(attestation.actor))
      ?.get(attestation.operation)
      ?.get(attestation.path) ?? [];
    let best: Candidate | null = null;
    let bestDelta = Number.POSITIVE_INFINITY;
    for (const candidate of candidates) {
      if (candidate.used) continue;
      const delta = Math.abs(candidate.row.timestamp - attestation.recordedAt);
      if (delta <= MATCH_WINDOW_MS && delta < bestDelta) {
        best = candidate;
        bestDelta = delta;
      }
    }
    if (best) {
      best.used = true;
      matchedLedgerIds.add(attestation.id);
      ledgerIdByRowId.set(best.row.id, attestation.id);
    }
  }

  const attestationById = new Map(attestations.map((attestation) => [attestation.id, attestation]));
  const rows: ActivityRow[] = retained.flatMap((row): ActivityRow[] => {
    const attestationId = ledgerIdByRowId.get(row.id);
    const attestation = attestationId ? attestationById.get(attestationId) : undefined;
    if (attestation) {
      const detail = `${actorDetail(attestation.actor)} · ${permissionLabel(attestation.permissionLevel)} · ${hashSummary(attestation)}`;
      return [{
        id: row.id,
        timestamp: row.timestamp,
        source: row.source,
        rank: 0,
        kind: 'write',
        title: `${attestation.operation} ${attestation.path}`,
        detail,
        ...(row.target ? { target: row.target } : {}),
        ledger: { id: attestation.id, operation: attestation.operation, path: attestation.path, detail },
      }];
    }
    return [{
      id: row.id,
      timestamp: row.timestamp,
      source: row.source,
      rank: 0,
      kind: row.kind,
      title: row.title,
      detail: row.detail,
      ...(row.target ? { target: row.target } : {}),
    }];
  });
  for (const attestation of attestations) {
    if (matchedLedgerIds.has(attestation.id)) continue;
    rows.push({
      id: `ledger:${attestation.id}`,
      timestamp: attestation.recordedAt,
      source: attestation.actor.kind,
      rank: 1,
      kind: 'write',
      title: `${attestation.operation} ${attestation.path}`,
      detail: `${actorDetail(attestation.actor)} · ${permissionLabel(attestation.permissionLevel)} · ${hashSummary(attestation)}`,
      ledger: { id: attestation.id, operation: attestation.operation, path: attestation.path, detail: '' },
    });
  }
  rows.sort((left, right) => left.timestamp - right.timestamp || left.rank - right.rank || left.id.localeCompare(right.id));
  return { rows, matchedLedgerIds };
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

function ActivityRowView({ row, onOpen, onRewind }: { row: ActivityRow; onOpen: (target: FlightDeckTarget) => void; onRewind?: ((attestationId: string) => void) | undefined }) {
  const Icon = activityKindIcon(row.kind);
  const ledgerInfo = row.ledger;
  const rewind = ledgerInfo && onRewind ? (
    <button
      type="button"
      className="activity-rewind"
      title={`Restore ${ledgerInfo.path} to its state before this ${ledgerInfo.operation}`}
      aria-label={`Rewind to before ${ledgerInfo.operation} ${ledgerInfo.path}`}
      onClick={() => onRewind(ledgerInfo.id)}
    >
      <SkinGlyph text="undo"><Undo2 size={14} aria-hidden="true" /></SkinGlyph>
    </button>
  ) : null;
  const sourceLabel = SOURCE_LABEL[row.source];
  const ledger = row.ledger ? <span className="activity-tag">ledger</span> : null;
  const body = (
    <>
      <span className={`activity-source activity-source--${row.source}`}>{sourceLabel}</span>
      <span className="activity-kind"><Icon size={14} aria-hidden="true" /></span>
      <span className="activity-text">
        <strong>{row.title}</strong>
        {ledger || row.detail ? <small>{ledger}{ledger && row.detail ? ` · ` : ''}{row.detail}</small> : null}
      </span>
      <time className="activity-time" dateTime={new Date(row.timestamp).toISOString()} title={fullDateTime(row.timestamp)}>{formatClock(row.timestamp)}</time>
    </>
  );
  const summary = `${sourceLabel} ${row.kind === 'write' ? `${row.ledger?.operation ?? 'write'} (ledger-backed)` : KIND_LABEL[row.kind]} · ${row.title}${row.detail ? ` · ${row.detail}` : ''}`;
  const kindLabel = row.kind === 'write' ? `${row.ledger?.operation ?? 'write'}` : KIND_LABEL[row.kind];
  const main = row.target ? (
    <button
      type="button"
      className="activity-row"
      data-clickable="true"
      data-source={row.source}
      data-kind={row.kind}
      title={summary}
      aria-label={`Open ${sourceLabel} ${kindLabel}: ${row.title}`}
      onClick={() => onOpen(row.target!)}
    >
      {body}
    </button>
  ) : (
    <div className="activity-row" data-clickable="false" data-source={row.source} data-kind={row.kind} title={summary} role="listitem">
      {body}
    </div>
  );
  return rewind ? <div className="activity-row-group">{main}{rewind}</div> : main;
}

function FilterBar({ source, writesOnly, onSource, onWrites }: {
  source: SourceFilter;
  writesOnly: boolean;
  onSource: (value: SourceFilter) => void;
  onWrites: (value: boolean) => void;
}) {
  // One row, four toggles, no "All" chips: nothing pressed shows everything;
  // pressing a pressed toggle releases it. Kind (Writes) and source combine.
  return (
    <div className="activity-filters" role="group" aria-label="Filter activity" title="No toggle selected shows everything">
      <button
        type="button"
        className="activity-chip"
        aria-pressed={writesOnly}
        title="Show only write/edit rows"
        onClick={() => onWrites(!writesOnly)}
      >
        <Check size={12} aria-hidden="true" />Writes
      </button>
      <span className="activity-filter-sep" aria-hidden="true" />
      {SOURCE_FILTERS.map((option) => (
        <button
          key={option.value}
          type="button"
          className="activity-chip"
          aria-pressed={source === option.value}
          title={option.title}
          onClick={() => onSource(source === option.value ? 'all' : option.value)}
        >
          <Check size={12} aria-hidden="true" />{option.label}
        </button>
      ))}
    </div>
  );
}

function ledgerStatusLine(status: LedgerStatus, projectPath: string | null, trusted: boolean, refresh: () => void): ReactNode {
  if (!projectPath) {
    return (
      <div className="activity-status" role="status">
        <span>No project open — direct-write ledger unavailable.</span>
      </div>
    );
  }
  if (!trusted) {
    return (
      <div className="activity-status" role="status">
        <span>Project not trusted — direct-write ledger hidden.</span>
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div className="activity-status activity-status--error" role="alert">
        <CircleAlert size={11} aria-hidden="true" />
        <span>{RECOVERY}</span>
        <button type="button" className="activity-refresh" onClick={refresh} aria-label="Retry loading the direct-write ledger">
          <RefreshCw size={11} aria-hidden="true" /> Retry
        </button>
      </div>
    );
  }
  return null;
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

export function ActivityPanel() {
  const project = useRuntimeStore((state) => state.runtime.project);
  const projectPath = project?.path ?? null;
  const trusted = project?.trusted ?? false;
  const sessionId = useRuntimeStore((state) => state.runtime.sessionId);
  const timelineOrder = useRuntimeStore((state) => state.timelineOrder);
  const reactive = useRuntimeStore(useShallow((state) => ({
    messagesVersion: state.messagesVersion,
    reasoningVersion: state.reasoningVersion,
    timelineVersion: state.timelineVersion,
    toolsVersion: state.toolsVersion,
    subagentOrder: state.subagentOrder,
    subagentRecorderVersion: state.subagentRecorderVersion,
    agentTeamOrder: state.agentTeamOrder,
    agentTeamsById: state.agentTeamsById,
  })));
  const requestFlightDeckJump = useUiStore((state) => state.requestFlightDeckJump);

  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [writesOnly, setWritesOnly] = useState(false);
  const [rewindNotice, setRewindNotice] = useState<string | null>(null);
  const [rewinding, setRewinding] = useState(false);

  const sources = useMemo((): RecorderSources => {
    const { timelineById, messagesById, reasoningByMessageId, toolsById, visibleTimelineIds, subagentsById } = useRuntimeStore.getState();
    const subagents = reactive.subagentOrder.flatMap((id) => subagentsById[id] ? [subagentsById[id]!] : []);
    const teams = reactive.agentTeamOrder.flatMap((id) => reactive.agentTeamsById[id] ? [reactive.agentTeamsById[id]!] : []);
    return { timelineOrder, timelineById, messagesById, toolsById, subagents, teams, reasoningByMessageId, visibleTimelineIds };
  }, [reactive, timelineOrder]);

  const projection = useMemo(() => selectFlightRecorder(sources), [sources]);
  const ledger = useAttestationLedger(projectPath, trusted);

  const merged = useMemo(() => mergeActivity(projection.rows, ledger.rows), [projection.rows, ledger.rows]);
  const filtered = useMemo(() => {
    if (sourceFilter === 'all' && !writesOnly) return merged.rows;
    return merged.rows.filter((row) => (sourceFilter === 'all' || row.source === sourceFilter)
      && (!writesOnly || isWriteRow(row)));
  }, [merged.rows, sourceFilter, writesOnly]);
  // Use the whole result, not just the virtualized window. Source labels must stay
  // visible while scrolling through interleaved main and child events.
  const rootOnly = useMemo(() => filtered.every((row) => row.source === 'root'), [filtered]);

  const openTarget = (target: FlightDeckTarget) => {
    if (!projectPath || !sessionId) return;
    requestFlightDeckJump(projectPath, sessionId, target);
  };

  const liveCount = projection.rows.length;
  const ledgerCount = ledger.rows.length;
  const ledgerAvailable = Boolean(projectPath && trusted);
  const status = ledgerStatusLine(ledger.status, projectPath, trusted, ledger.refresh);
  const restoreCheckpoint = getDesktopApiOptional()?.restoreCheckpoint;
  const rewindTo = restoreCheckpoint && ledgerAvailable ? (attestationId: string) => {
    if (rewinding) return;
    setRewinding(true);
    void restoreCheckpoint(attestationId).then((result) => {
      const skipped = result.skipped.map((item) => `${item.path} (${item.reason})`);
      setRewindNotice(`Rewound ${result.restored.length} file${result.restored.length === 1 ? '' : 's'}${skipped.length ? ` · skipped ${skipped.join(', ')}` : ''}.`);
      ledger.refresh();
    }).catch((error: unknown) => {
      setRewindNotice(ipcErrorMessage(error, 'The checkpoint could not be restored.'));
    }).finally(() => setRewinding(false));
  } : undefined;

  // Loading above the list would move an Activity target under the pointer.
  // Keep the progress indicator in the refresh slot, including on session restore.
  const loading = ledgerAvailable && ledger.status === 'loading';
  const header = (
    <ActivityHead live={liveCount} ledger={ledgerCount} ledgerAvailable={ledgerAvailable}
      loading={loading} onRefresh={ledgerAvailable ? ledger.refresh : undefined} />
  );
  if (merged.rows.length === 0) {
    return (
      <section className="activity-panel" aria-label="Activity">
        {header}
        {status}
        {!loading && (
          <div className="inspector-empty activity-status" role="status">
            <ListChecks size={24} aria-hidden="true" />
            <strong>No activity yet</strong>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="activity-panel" aria-label="Activity">
      {header}
      <FilterBar source={sourceFilter} writesOnly={writesOnly} onSource={setSourceFilter} onWrites={setWritesOnly} />
      {status}
      {rewindNotice ? (
        <div className="activity-status" role="status" aria-live="polite">
          <Undo2 size={11} aria-hidden="true" />
          <span>{rewindNotice}</span>
        </div>
      ) : null}
      {projection.omitted ? (
        <div className="activity-bounded" role="status">
          <TriangleAlert size={12} aria-hidden="true" />
          <span>Older live activity was omitted — only the most recent {FLIGHT_RECORDER_LIMIT} events are kept.</span>
        </div>
      ) : null}
      {ledger.truncated ? (
        <div className="activity-bounded" role="status">
          <TriangleAlert size={12} aria-hidden="true" />
          <span>More than {LEDGER_QUERY_LIMIT} direct writes are retained; only the most recent {LEDGER_QUERY_LIMIT} are shown.</span>
        </div>
      ) : null}
      {filtered.length === 0 ? (
        <div className="activity-status" role="status">
          <span>No rows match these filters.</span>
        </div>
      ) : (
        <Virtuoso
          className={rootOnly ? 'activity-list activity-list--root' : 'activity-list'}
          data={filtered}
          role="list"
          initialTopMostItemIndex={Math.max(0, filtered.length - 1)}
          followOutput="auto"
          computeItemKey={(_index, row) => row.id}
          itemContent={(_index, row) => <ActivityRowView row={row} onOpen={openTarget} onRewind={rewindTo} />}
        />
      )}
    </section>
  );
}

function ActivityHead({ live, ledger, ledgerAvailable, loading, onRefresh }: {
  live: number;
  loading: boolean;
  ledger: number;
  ledgerAvailable: boolean;
  onRefresh?: (() => void) | undefined;
}) {
  const [showSources, setShowSources] = useState(false);
  const scopeId = useId();
  return (
    <>
      <div className="activity-head">
        <strong>Activity</strong>
        <SessionClock />
        <div className="activity-actions">
          <button type="button" className="activity-refresh" onClick={() => setShowSources((open) => !open)}
            title="Activity sources" aria-label="Activity sources" aria-expanded={showSources} aria-controls={scopeId}>
            <SkinGlyph text="i"><Info size={14} aria-hidden="true" /></SkinGlyph>
          </button>
          {onRefresh ? (
            <button type="button" className="activity-refresh" onClick={loading ? undefined : onRefresh}
              aria-busy={loading} aria-disabled={loading} title={loading ? 'Loading ledger' : 'Refresh ledger'}
              aria-label={loading ? 'Loading direct-write ledger' : 'Refresh the direct-write ledger'}>
              {loading ? <SkinGlyph text="..."><Loader2 size={13} className="activity-spinner" aria-hidden="true" /></SkinGlyph> : <SkinGlyph text="ref"><RefreshCw size={13} aria-hidden="true" /></SkinGlyph>}
            </button>
          ) : null}
        </div>
      </div>
      <div hidden={!showSources} className="activity-disclosure" id={scopeId}>
        <span className="activity-counts">live {live} · ledger {ledgerAvailable ? ledger : '—'}</span>
        <span>{DISCLOSURE}</span>
      </div>
    </>
  );
}

function clockText(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${hours ? pad(hours) + ':' : ''}${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
}

/** Keep the one-second clock local. Never wake the activity list, IPC or disk. */
function SessionClock() {
  const timing = useRuntimeStore((state) => state.runtime.sessionTiming);
  const { startedAt = null, elapsedMs = 0 } = timing ?? {};
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (startedAt === null) return;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      if (document.hidden) return;
      const current = Date.now();
      setNow(current);
      timer = setTimeout(refresh, 1000 - (elapsedMs + Math.max(0, current - startedAt)) % 1000);
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [startedAt, elapsedMs]);
  if (!timing) return null;
  const total = elapsedMs + (startedAt === null ? 0 : Math.max(0, now - startedAt));
  return (
    <time role="timer" aria-label="Active session time" dateTime={`PT${Math.floor(total / 1000)}S`}
      title="Active session time" className="activity-clock" data-running={startedAt !== null || undefined}>
      <Timer size={13} aria-hidden="true" />{clockText(total)}
    </time>
  );
}
