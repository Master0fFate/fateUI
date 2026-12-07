import { randomUUID } from 'node:crypto';
import type { McpServerDefinition } from '../../shared/contracts/ipc';
import { monitorWatchRequestSchema, monitorWatchScopeSchema, type MonitorWatchOwner, type MonitorWatchRequest, type MonitorWatchResult, type MonitorWatchesSnapshot, type MonitorWatchStatus } from '../../shared/contracts/monitorWatches';
import { MonitorConnectorExitError, pollGitHub, waitForMcp } from './monitorSources';

const TTL_MS = 60 * 60_000;
const CHECK_MS = 5_000;
const POLL_MS = 20_000;
const MAX_WATCHES = 8;
const MAX_HISTORY = 24;
const MAX_COMPLETIONS = 256;
const FIRST_SAVE_GRACE_MS = 30_000;
const MAX_DELIVERY_RETRIES = 3;
const RETRYABLE_NOTICE_ERRORS = new Set(['EAGAIN', 'EBUSY', 'EMFILE', 'ENFILE']);

type Connector = Extract<McpServerDefinition, { transport: 'stdio' }>;
export interface MonitorWakeInput {
  id: string;
  source: MonitorWatchRequest['source'];
  result: MonitorWatchResult;
  followUp: string;
  verifyResult: boolean;
}

export interface MonitorWakeFence {
  signal: AbortSignal;
  current(): boolean;
  revalidate(): Promise<void>;
}

export interface MonitorWatchTarget {
  isSaved(): Promise<boolean>;
  answer?(input: MonitorWakeInput, fence: MonitorWakeFence, onStart: () => void): Promise<string | null | undefined>;
  modelLabel?: string;
  report?(id: string, text: string, fence: MonitorWakeFence, onCommit: () => void): Promise<void>;
}
interface MonitorDependencies {
  isLocal(): boolean;
  trustedRoots(): Promise<readonly string[]>;
  connectors(): Promise<readonly McpServerDefinition[]>;
  withConnectors?<T>(use: (servers: readonly McpServerDefinition[]) => T): Promise<T>;
  selectedTarget(scope: Pick<MonitorWatchRequest, 'workspaceRoot' | 'sessionId'>): MonitorWatchTarget | null;
  autonomousTarget?(scope: Pick<MonitorWatchRequest, 'workspaceRoot' | 'sessionId'>, owner?: MonitorWatchOwner): MonitorWatchTarget | null;
  subagentOwners?(scope: Pick<MonitorWatchRequest, 'workspaceRoot' | 'sessionId'>): readonly MonitorWatchOwner[];
  confirmModelReply?(source: Exclude<MonitorWatchRequest['source'], { kind: 'mcp' }>, modelLabel: string, signal: AbortSignal): Promise<boolean>;
}
type WatchOrigin = 'monitor' | 'watch_ci' | 'autonomous';
type WatchScope = Pick<MonitorWatchRequest, 'workspaceRoot' | 'sessionId'>;
interface Watch {
  request: MonitorWatchRequest;
  origin: WatchOrigin;
  key: string;
  status: MonitorWatchStatus;
  controller: AbortController;
  target: MonitorWatchTarget;
  owner?: MonitorWatchOwner;
  modelReplyAllowed: boolean;
  reply?: { text: string; wakeStatus: 'reported' | 'fallback' };
  connector?: Connector;
  nextCheck: number;
  saveDeadline?: number;
  failures: number;
  deliveryFailures: number;
}

function statusNotice(source: MonitorWatchRequest['source'], result?: MonitorWatchResult): string {
  if (source.kind === 'mcp') return result === undefined
    ? `The watch for event ${source.eventId} at revision ${source.revision} ended without a verified result from MCP connector ${source.connector}. The event outcome is unknown.`
    : `MCP connector ${source.connector} reported ${result} for event ${source.eventId} at revision ${source.revision}.`;
  const [label, path] = source.kind === 'github-pr' ? [`PR #${source.prNumber}`, `commit/${source.sha}/checks`]
    : [`run ${source.runId}`, `actions/runs/${source.runId}`];
  const outcome = result === undefined ? 'watch ended without a verified CI result from GitHub' : result === 'failure' ? 'at least one check failed' : `CI result: ${result}`;
  return `${source.repo} ${label} at ${source.sha.slice(0, 7)}: ${outcome}.\nhttps://github.com/${source.repo}/${path}`;
}

function sameConnector(left: Connector, right: Connector): boolean {
  return left.name === right.name && left.command === right.command
    && left.args.length === right.args.length && left.args.every((arg, i) => arg === right.args[i]);
}

export class DesktopMonitorWatches {
  private readonly watches = new Map<string, Watch>();
  private readonly history: { workspaceRoot: string; sessionId: string; status: MonitorWatchStatus; owner?: MonitorWatchOwner }[] = [];
  private readonly starting = new Set<WatchScope & { controller: AbortController }>();
  private readonly consumed = new Set<string>();
  private readonly working = new Set<Watch>();
  private readonly answering = new Set<string>();
  private readonly settling = new Set<Promise<void>>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ticking = false;

  private disposed = false;
  private cleanupUnconfirmed = false;

  constructor(private readonly deps: MonitorDependencies) {}

  private async connectors(): Promise<Connector[]> {
    const servers: readonly McpServerDefinition[] = await this.deps.connectors().catch((): readonly McpServerDefinition[] => []);
    return servers.filter((connector): connector is Connector => connector.enabled && connector.transport === 'stdio');
  }

  async snapshot(workspaceRoot: string, sessionId: string): Promise<MonitorWatchesSnapshot> {
    const connectors = await this.connectors();
    if (!this.deps.isLocal() || this.disposed) throw new Error('Monitor watches require the local desktop.');
    const matches = (scope: { workspaceRoot: string; sessionId: string }) => scope.workspaceRoot === workspaceRoot && scope.sessionId === sessionId;
    const target = this.deps.selectedTarget({ workspaceRoot, sessionId });
    const current = [...this.watches.values()].filter(({ request, owner }) => !owner && matches(request));
    const rootWatches = [...current, ...this.history.filter((entry) => !entry.owner && matches(entry))].map(({ status }) => ({ ...status }));
    const owners = this.deps.subagentOwners?.({ workspaceRoot, sessionId }) ?? [];
    const subagents = owners.map((owner) => ({
      handle: owner.handle,
      teamId: owner.teamId,
      nodeId: owner.nodeId,
      watches: [...this.watches.values(), ...this.history].filter((entry) => entry.owner?.rootSessionId === owner.rootSessionId
        && entry.owner.teamId === owner.teamId && entry.owner.nodeId === owner.nodeId && entry.owner.sessionId === owner.sessionId && entry.owner.workspaceRoot === owner.workspaceRoot)
        .map(({ status }) => ({ ...status })),
    })).filter(({ watches }) => watches.length > 0);
    return { connectors: connectors.map(({ name }) => name), wakeAvailable: Boolean(target?.answer && target.report), watches: rootWatches, subagents };
  }

  hasActiveWork(workspaceRoot: string): boolean {
    return [...this.watches.values()].some(({ request }) => request.workspaceRoot === workspaceRoot)
      || [...this.starting].some((scope) => scope.workspaceRoot === workspaceRoot && !scope.controller.signal.aborted);
  }

  async start(input: unknown, scopeIsCurrent?: () => boolean): Promise<void> {
    const request = monitorWatchRequestSchema.parse(input);
    await this.register({ workspaceRoot: request.workspaceRoot, sessionId: request.sessionId }, request.wake, 'monitor', () => request, scopeIsCurrent);
  }

  startChat(scope: WatchScope, resolve: (signal: AbortSignal) => Promise<MonitorWatchRequest['source']>,
    scopeIsCurrent: () => boolean, signal: AbortSignal): Promise<MonitorWatchStatus> {
    return this.register(monitorWatchScopeSchema.parse(scope), true, 'watch_ci', async (pending) =>
      monitorWatchRequestSchema.parse({ ...scope, source: await resolve(pending), wake: true,
        followUp: 'Tell me how the watched work finished.' }), scopeIsCurrent, signal);
  }

  startAutonomous(scope: WatchScope, resolve: (signal: AbortSignal) => Promise<MonitorWatchRequest['source']>,
    scopeIsCurrent: () => boolean, signal: AbortSignal, owner?: MonitorWatchOwner): Promise<MonitorWatchStatus> {
    return this.register(monitorWatchScopeSchema.parse(scope), true, 'autonomous', async (pending) => {
      const source = await resolve(pending);
      if (source.kind === 'mcp') throw new Error('Autonomous watches only support GitHub.');
      return monitorWatchRequestSchema.parse({ ...scope, source, wake: true, followUp: 'Tell me how the watched work finished.' });
    }, scopeIsCurrent, signal, owner);
  }

  private async register(scope: WatchScope, wake: boolean, origin: WatchOrigin,
    prepare: (signal: AbortSignal) => MonitorWatchRequest | Promise<MonitorWatchRequest>, scopeIsCurrent?: () => boolean, callerSignal?: AbortSignal, owner?: MonitorWatchOwner): Promise<MonitorWatchStatus> {
    if (!this.deps.isLocal() || this.disposed) throw new Error('Monitor watches require the local desktop.');
    if (this.watches.size + this.starting.size >= MAX_WATCHES || this.working.size + this.starting.size >= MAX_WATCHES) throw new Error('Stop a watch before adding another.');
    if (this.consumed.size + this.watches.size + this.starting.size >= MAX_COMPLETIONS) throw new Error('The desktop watch limit for this process has been reached.');
    const target = origin === 'autonomous' ? this.deps.autonomousTarget?.(scope, owner) : this.deps.selectedTarget(scope);
    if (!target) throw new Error('Open the original trusted saved chat before starting a watch.');
    if (wake && !target.report) throw new Error('The original chat is unavailable for Monitor updates.');
    if (wake && origin === 'monitor' && !target.answer) throw new Error('A configured chat model is required for an automatic Monitor reply.');
    const admission = { ...scope, controller: new AbortController() };
    const signal = callerSignal ? AbortSignal.any([callerSignal, admission.controller.signal]) : admission.controller.signal;
    const assertCurrent = () => {
      if (signal.aborted || this.disposed || !this.deps.isLocal() || scopeIsCurrent?.() === false) {
        throw new Error('Monitor scope changed before the watch could start.');
      }
    };
    assertCurrent();
    this.starting.add(admission);
    try {
      const roots = await this.deps.trustedRoots();
      if (!roots.includes(owner?.rootWorkspaceRoot ?? scope.workspaceRoot)) throw new Error('The original trusted chat is unavailable.');
      const saved = await target.isSaved();
      if (!saved && origin === 'monitor') throw new Error('The original trusted saved chat is unavailable.');
      assertCurrent();
      const request = await prepare(signal);
      assertCurrent();
      const { source } = request;
      if (source.kind !== 'mcp') { source.repo = source.repo.toLowerCase(); source.sha = source.sha.toLowerCase(); }
      const connector = source.kind === 'mcp' ? (await this.connectors()).find(({ name }) => name === source.connector) : undefined;
      if (source.kind === 'mcp' && !connector) throw new Error('Enable the local stdio connector in Settings > MCP before starting a watch.');
      assertCurrent();
      const key = JSON.stringify([request.workspaceRoot, request.sessionId, source.kind === 'mcp'
        ? [source.kind, source.connector, source.eventId, source.revision]
        : [source.kind, source.repo, source.kind === 'github-pr' ? source.prNumber : source.runId, source.sha]]);
      const assertUnique = () => {
        if (this.consumed.has(key) || [...this.watches.values()].some((watch) => watch.key === key)) throw new Error('This completion is already watched or was already recorded for this chat.');
      };
      assertUnique();
      const modelReplyAllowed = origin === 'watch_ci' && source.kind !== 'mcp' && target.answer && target.modelLabel && this.deps.confirmModelReply
        ? await this.deps.confirmModelReply({ ...source }, target.modelLabel, signal).catch(() => false) : false;
      assertCurrent();
      assertUnique();
      const id = randomUUID();
      const watch: Watch = { request, origin, key, target, modelReplyAllowed, controller: new AbortController(), ...(owner ? { owner } : {}), ...(connector ? { connector } : {}),
        status: { id, source, state: 'waiting', wake: request.wake, expiresAt: Date.now() + TTL_MS },
        nextCheck: 0, ...(!saved ? { saveDeadline: Date.now() + FIRST_SAVE_GRACE_MS } : {}), failures: 0, deliveryFailures: 0 };
      this.watches.set(id, watch);
      this.schedule(0);
      return { ...watch.status };
    } finally { this.starting.delete(admission); }
  }

  stop(workspaceRoot: string, sessionId: string, id: string): void {
    const watch = this.watches.get(id);
    if (watch?.request.workspaceRoot === workspaceRoot && watch.request.sessionId === sessionId) this.finish(watch, 'stopped');
  }

  clear(workspaceRoot?: string, sessionId?: string): void {
    const matches = (scope: { workspaceRoot: string; sessionId: string; owner?: MonitorWatchOwner }) => (workspaceRoot === undefined
      || scope.workspaceRoot === workspaceRoot || scope.owner?.rootWorkspaceRoot === workspaceRoot)
      && (sessionId === undefined || scope.sessionId === sessionId);
    for (const admission of this.starting) if (matches(admission)) admission.controller.abort();
    for (const watch of this.watches.values()) if (matches({ ...watch.request, ...(watch.owner ? { owner: watch.owner } : {}) })) this.finish(watch, 'stopped');
    for (let i = this.history.length - 1; i >= 0; i--) if (matches(this.history[i]!)) this.history.splice(i, 1);
  }

  clearOwner(owner: Pick<MonitorWatchOwner, 'rootSessionId' | 'teamId' | 'nodeId' | 'sessionId' | 'workspaceRoot'>): void {
    const matches = (watch: Watch | { owner?: MonitorWatchOwner }) => watch.owner?.rootSessionId === owner.rootSessionId
      && watch.owner.teamId === owner.teamId && watch.owner.nodeId === owner.nodeId && watch.owner.sessionId === owner.sessionId && watch.owner.workspaceRoot === owner.workspaceRoot;
    for (const watch of this.watches.values()) if (matches(watch)) this.finish(watch, 'stopped');
    for (let i = this.history.length - 1; i >= 0; i--) if (matches(this.history[i]!)) this.history.splice(i, 1);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.clear();
    await Promise.allSettled(this.settling);
    if (this.cleanupUnconfirmed) throw new MonitorConnectorExitError();
  }

  recheckConnectors(servers: readonly McpServerDefinition[]): void {
    for (const watch of this.watches.values()) {
      const pinned = watch.connector;
      if (pinned && !servers.some((item) => item.transport === 'stdio' && item.enabled && sameConnector(pinned, item))) {
        this.finish(watch, 'stopped');
      }
    }
  }

  private live(watch: Watch): boolean {
    if (this.disposed || watch.controller.signal.aborted || this.watches.get(watch.status.id) !== watch) return false;
    if (Date.now() >= watch.status.expiresAt) { this.finish(watch, 'expired'); return false; }
    if (!this.deps.isLocal()) { this.finish(watch, 'stopped'); return false; }
    return true;
  }

  private finish(watch: Watch, state: MonitorWatchStatus['state']): void {
    if (!this.watches.delete(watch.status.id)) return;
    watch.status.state = state;
    if (watch.status.wakeStatus === 'queued' || watch.status.wakeStatus === 'answering') watch.status.wakeStatus = 'failed';
    delete watch.reply;
    watch.controller.abort();
    const { workspaceRoot, sessionId } = watch.request;
    this.history.unshift({ workspaceRoot, sessionId, status: { ...watch.status }, ...(watch.owner ? { owner: watch.owner } : {}) });
    this.history.length = Math.min(this.history.length, MAX_HISTORY);
    if (!this.watches.size && this.timer) { clearTimeout(this.timer); this.timer = undefined; }
  }

  private schedule(ms = CHECK_MS): void {
    if (this.timer || this.ticking || !this.watches.size || this.disposed) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.ticking = true;
      void this.tick().catch(() => this.clear()).finally(() => { this.ticking = false; this.schedule(); });
    }, ms);
    this.timer.unref();
  }

  private async tick(): Promise<void> {
    const pending = [...this.watches.values()];
    const [roots, configs] = await Promise.all([this.deps.trustedRoots().catch((): string[] => []), this.connectors()]);
    for (const watch of pending) {
      if (!this.live(watch)) continue;
      if (!roots.includes(watch.owner?.rootWorkspaceRoot ?? watch.request.workspaceRoot)) { this.clear(watch.owner?.rootWorkspaceRoot ?? watch.request.workspaceRoot); continue; }
      const pinned = watch.connector;
      if (pinned && !configs.some((item) => sameConnector(pinned, item))) { this.finish(watch, 'stopped'); continue; }
      const saved = await watch.target.isSaved();
      if (!this.live(watch)) continue;
      if (!saved) {
        if (watch.saveDeadline !== undefined) {
          if (Date.now() >= watch.saveDeadline) this.finish(watch, 'failed');
        } else this.clear(watch.request.workspaceRoot, watch.request.sessionId);
        continue;
      }
      delete watch.saveDeadline;
      if (this.working.size >= MAX_WATCHES || this.working.has(watch) || Date.now() < watch.nextCheck) continue;
      this.working.add(watch);
      const delivering = watch.status.state === 'completed' || watch.status.state === 'failed';
      const operation = (delivering ? this.wake(watch) : this.step(watch).catch(() => {
        if (this.live(watch)) return this.settleObservation(watch);
      })).finally(() => { this.working.delete(watch); this.settling.delete(operation); });
      this.settling.add(operation);
    }
  }

  private async step(watch: Watch): Promise<void> {
    const { source } = watch.request;
    const signal = AbortSignal.any([watch.controller.signal, AbortSignal.timeout(Math.max(1, watch.status.expiresAt - Date.now()))]);
    let result: MonitorWatchResult | undefined;
    await this.revalidate(watch);
    try {
      if (source.kind !== 'mcp') result = await pollGitHub(source, signal, watch.request.workspaceRoot);
      else {
        const launch = (servers: readonly McpServerDefinition[]) => {
          const approved = servers.find((server): server is Connector => server.transport === 'stdio' && server.enabled && sameConnector(server, watch.connector!));
          if (!approved || !this.live(watch)) throw new Error('The MCP watch connector is no longer enabled.');
          return { outcome: waitForMcp(source, approved, signal) };
        };
        const pending = this.deps.withConnectors ? await this.deps.withConnectors(launch) : launch(await this.connectors());
        result = await pending.outcome;
      }
    } catch (error) {
      if (error instanceof MonitorConnectorExitError) {
        this.cleanupUnconfirmed = true;
        const retained = this.history.find((entry) => entry.status.id === watch.status.id);
        if (retained) retained.status.state = 'failed';
      }
      if (!this.live(watch)) return;
      if (source.kind === 'mcp' || ++watch.failures >= 5) return this.settleObservation(watch);
      watch.status.state = 'backoff';
      watch.nextCheck = Date.now() + Math.min(120_000, POLL_MS * 2 ** watch.failures);
      return;
    }
    if (!this.live(watch)) return;
    watch.failures = 0;
    if (result === undefined) {
      watch.status.state = 'waiting';
      watch.nextCheck = Date.now() + POLL_MS;
      return;
    }
    await this.revalidate(watch);
    return this.settleObservation(watch, result);
  }

  private async settleObservation(watch: Watch, result?: MonitorWatchResult): Promise<void> {
    const state = result === undefined ? 'failed' : 'completed';
    if (result !== undefined) {
      watch.status.result = result;
      if (watch.origin === 'monitor' || !watch.request.wake) this.consumed.add(watch.key);
    }
    if (!watch.request.wake || (result === undefined && watch.origin === 'monitor')) {
      this.finish(watch, state);
      return;
    }
    watch.status.state = state;
    watch.status.wakeStatus = 'queued';
    watch.nextCheck = 0;
    await this.wake(watch);
  }

  private async revalidate(watch: Watch): Promise<void> {
    const { workspaceRoot, sessionId } = watch.request;
    const [roots, configs, saved] = await Promise.all([
      this.deps.trustedRoots(), watch.connector ? this.connectors() : Promise.resolve([]), watch.target.isSaved(),
    ]);
    if (this.live(watch)) {
      if (!roots.includes(watch.owner?.rootWorkspaceRoot ?? workspaceRoot)) this.clear(watch.owner?.rootWorkspaceRoot ?? workspaceRoot);
      else if (!saved) this.clear(workspaceRoot, sessionId);
      else if (watch.connector && !configs.some((item) => sameConnector(watch.connector!, item))) this.finish(watch, 'stopped');
    }
    if (!this.live(watch)) throw new Error('The Monitor watch is no longer eligible.');
  }

  private async wake(watch: Watch): Promise<void> {
    const { request } = watch;
    const { id, result, expiresAt } = watch.status;
    const state = result === undefined ? 'failed' : 'completed';
    if (!request.wake || !watch.target.report) { this.finish(watch, state); return; }
    const { workspaceRoot, sessionId, source, followUp } = request;
    const key = JSON.stringify([workspaceRoot, sessionId]);
    if (this.answering.has(key)) return;
    this.answering.add(key);
    const signal = AbortSignal.any([watch.controller.signal, AbortSignal.timeout(Math.max(1, expiresAt - Date.now()))]);
    const fence: MonitorWakeFence = {
      signal, current: () => this.live(watch) && !signal.aborted,
      revalidate: () => this.revalidate(watch),
    };
    try {
      if (!watch.reply) {
        const noticeOnly = watch.origin === 'autonomous' || watch.origin === 'watch_ci' && source.kind === 'mcp';
        const verifyResult = watch.origin === 'watch_ci' && !noticeOnly;
        const text = result === undefined || noticeOnly || (verifyResult && !watch.modelReplyAllowed) ? undefined
          : await watch.target.answer?.({ id, source, result, followUp, verifyResult }, fence, () => {
            if (verifyResult) this.consumed.add(watch.key);
            watch.status.wakeStatus = 'answering';
          });
        if (text === null || !fence.current()) return;
        if (text !== undefined) watch.reply = { text: verifyResult ? `${statusNotice(source, result)}\n\nModel reply (not independently verified): ${text}` : text, wakeStatus: 'reported' };
        else if (watch.origin === 'watch_ci' || watch.origin === 'autonomous') watch.reply = { text: statusNotice(source, result), wakeStatus: noticeOnly ? 'reported' : 'fallback' };
        else { this.finish(watch, state); return; }
        watch.status.wakeStatus = 'queued';
      }
      const { text, wakeStatus } = watch.reply;
      await watch.target.report(id, text, fence, () => {
        if (result !== undefined) this.consumed.add(watch.key);
        watch.status.wakeStatus = wakeStatus;
        this.finish(watch, state);
      });
    } catch (error) {
      if (!this.live(watch)) return;
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (watch.reply && code && RETRYABLE_NOTICE_ERRORS.has(code) && watch.deliveryFailures < MAX_DELIVERY_RETRIES) {
        watch.nextCheck = Date.now() + CHECK_MS * 2 ** watch.deliveryFailures++;
      } else this.finish(watch, state);
    } finally {
      this.answering.delete(key);
    }
  }
}
