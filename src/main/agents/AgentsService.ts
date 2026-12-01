import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import {
  agentRunSchema,
  type AgentChange, type AgentDefinition, type AgentLibrary, type AgentPermission, type AgentRun, type AgentSave, type LegacyImportItem, type RoutineDefinition, type RoutineSave, type SavedAgentSession,
  type WatchDefinition, type WatchSave,
} from '../../shared/contracts/agents';
import type { LegacyAutomations } from '../automations/LegacyAutomations';
import type { PiRuntimeService } from '../pi/PiRuntimeService';
import type { MonitorRunsSource } from '../pi/monitor/MonitorDashboard';
import { projectSessionDirectory } from '../pi/PiSessionRepository';
import { AgentRepository } from './AgentRepository';
import type { AgentHomeContext, AgentMessage, AgentRunHandle, AgentRunTarget, ProjectRunRequest } from './AgentRunTool';
import { AgentInbox, runNotice, type AgentNotice, type RunOutcome } from './AgentInbox';
import { previewAutomationCopy } from './AutomationCopy';
import { HomeOwnership } from './HomeOwnership';
import { PageWatches } from './PageWatches';
import { RoutineLedger } from './RoutineLedger';
import { effectivePermission } from './RoutinePolicy';
import { hostPermissionMaximum, permissionRank, type PermissionHostPolicy } from '../../core/security/PermissionPolicy';

export type AgentWorkspace = Pick<PiRuntimeService, 'startAgentRun' | 'deliverAgentMessage' | 'refreshAgentSession' | 'stopAgentSession'>;
export type AgentGooglePolicy = Pick<AgentDefinition, 'id' | 'revision' | 'enabled' | 'google'> & { permission: AgentPermission };
export interface AgentHome { path: string; name: string; agentId: string; sessionId: string; file: string }
export interface AgentPermissionTarget {
  kind: 'definition' | 'home' | 'project'; agentId: string | null; name: string; revision: number | null; digest: string | null; requestDigest: string;
  projectPath: string | null; sessionId: string | null; current: AgentPermission; requested: AgentPermission; maximum: AgentPermission; host: 'local' | 'network';
  projectRun?: { request: string; mode: ProjectRunRequest['mode'] };
}
export type AgentPermissionApproval = (target: AgentPermissionTarget) => Promise<() => void>;
export interface AgentsHost {
  workspace(project: { path: string; name: string; agentId?: string }): Promise<AgentWorkspace>;
  liveWorkspace(projectPath: string): AgentWorkspace | null;
  trustedProjects(): Promise<readonly string[]>;
  assertTrustedProject?: (projectPath: string) => void;
  allowUnlimitedProjectRuns?: () => boolean;
  currentModel(): { provider: string; id: string } | null;
  currentProjectPath(): string | null;
  homePermission?: (projectPath: string, sessionId: string, permission: AgentPermission, beforeSave?: (current: AgentPermission | undefined) => void) => Promise<void>;
  readHomePermission?: (projectPath: string, sessionId: string) => Promise<AgentPermission | undefined>;
  readProjectPermission?: (projectPath: string, sessionId: string) => Promise<AgentPermission | undefined>;
  permissionGeneration?: () => number;
  permissionHost?: PermissionHostPolicy;
  publishGooglePolicy?: (policy: AgentGooglePolicy, revoke: boolean) => void;
  notify?: (change: AgentChange, os: boolean) => void;
  sessionsRoot?: string;
  /** Host storage gate for new saved-agent work; abort and inspection remain available. */
  assertAdmission?: (projectPath: string, sessionId?: string | null) => void;
}
interface ActiveRun {
  agent: AgentDefinition; run: AgentRun; handle: AgentRunHandle | null; cancelled: boolean;
  timer: ReturnType<typeof setTimeout> | null; heartbeat: ReturnType<typeof setInterval> | null; completion: Promise<void> | null;
}
const failure = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 8000);
const RUNS = 'runs';
const WATCHES = 'watches';
const RUN_LIMIT_MS = 30 * 60_000;
const ROUTINE_RETRY_MS = 60_000;
const ROUTINE_MAX_SLEEP_MS = 24 * 60 * 60_000;
const same = (left: string, right: string) => process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;

export class AgentsService {
  private readonly active = new Map<string, ActiveRun>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly opening = new Map<string, Promise<AgentHome>>();
  private readonly policyFences = new Set<string>();
  private projectRunApproval: ((target: AgentPermissionTarget, home: AgentHomeContext) => Promise<() => void>) | null = null;
  private projectRunApprovalGeneration = 0;
  private initialized: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private ticking: Promise<void> | null = null;
  private nextWakeAt = Infinity;
  private stopping = false;
  private monitorCache: { loadedAt: number; library: Promise<AgentLibrary> } | null = null;
  private changed: (change: AgentChange) => void = () => { this.monitorCache = null; };
  private readonly processId = randomUUID();
  private readonly watches: PageWatches;
  readonly inbox: AgentInbox;

  constructor(
    private readonly host: AgentsHost,
    readonly repository = new AgentRepository(),
    private readonly legacy?: Pick<LegacyAutomations, 'list'>,
  ) {
    this.inbox = new AgentInbox(repository.root);
    this.watches = new PageWatches(repository, { hit: (agent, watch, text) => this.deliverWatchHit(agent, watch, text), changed: (agentId, paused) => {
      if (!paused) this.changed({ agentId });
      else void this.announce(agentId, { kind: 'watch', status: 'failed', ...paused, runId: null, source: 'chat' }).catch(() => undefined);
    } });
  }
  setProjectRunApproval(approval: ((target: AgentPermissionTarget, home: AgentHomeContext) => Promise<() => void>) | null): void {
    this.projectRunApproval = approval;
    this.projectRunApprovalGeneration++;
  }
  setChangeSink(sink: (change: AgentChange) => void): void {
    this.changed = (change) => { this.monitorCache = null; sink(change); };
  }
  start(): void {
    if (this.started) return;
    this.started = true;
    this.arm(0);
  }
  wake(): void {
    if (this.started) this.arm(0);
  }
  beginShutdown(): void {
    this.stopping = true;
    this.watches.stop();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  private arm(delay: number): void {
    if (this.stopping) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void (this.ticking ?? Promise.resolve()).catch(() => undefined).then(() => this.tick()).catch(() => { this.nextWakeAt = Date.now() + ROUTINE_RETRY_MS; }).then(() => {
        if (this.nextWakeAt !== Infinity) this.arm(this.nextWakeAt - Date.now());
      });
    }, Math.min(Math.max(0, delay), ROUTINE_MAX_SLEEP_MS));
    this.timer.unref?.();
  }
  async dispose(): Promise<void> {
    this.beginShutdown();
    const active = [...this.active.values()];
    const stops = await Promise.allSettled(active.map(async (run) => { run.cancelled = true; this.stopTimers(run); await run.handle?.abort(); }));
    const settlements = await Promise.allSettled([...this.queues.values(), ...this.opening.values(), ...active.flatMap((run) => run.completion ? [run.completion] : [])]);
    const failures = [...stops, ...settlements].flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
    if (active.some((run) => this.active.has(run.run.id))) failures.push(new Error('Saved Agent execution has not settled.'));
    if (failures.length) throw new AggregateError(failures, 'Saved Agent shutdown was incomplete.');
  }
  private admitWork(): void {
    if (this.stopping) throw new Error('Agents are shutting down.');
  }
  private serialize<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(key) ?? Promise.resolve()).then(operation, operation);
    const settled = result.then(() => undefined, () => undefined);
    this.queues.set(key, settled);
    void settled.then(() => { if (this.queues.get(key) === settled) this.queues.delete(key); });
    return result;
  }
  private ledger(agentId: string): RoutineLedger { return new RoutineLedger(this.repository.ledgerJournal(agentId)); }
  private initialize(): Promise<void> {
    this.initialized ??= (async () => {
      await this.repository.migrateLegacyRoutines();
      for (const agent of (await this.repository.list()).agents) {
        const journal = this.repository.ledgerJournal(agent.id);
        const ids = await journal.ids(501);
        for (const id of ids) await this.serialize(agent.id, () => this.ledger(agent.id).recover(id, Date.now(), true, this.processId));
        if (ids.includes(RUNS)) await this.reconcile(agent.id, true).catch(() => undefined);
      }
    })().catch((error: unknown) => { this.initialized = null; throw error; });
    return this.initialized;
  }
  private async reconcile(agentId: string, recheck: boolean): Promise<void> {
    const { state } = await this.ledger(agentId).read(RUNS);
    if (await this.inbox.reconcile(agentId, state.runs.flatMap((run) => run.payload ? [run.payload] : []))) this.changed({ agentId });
    const leased = Math.max(0, ...state.runs.filter((run) => run.status === 'running' && run.owner !== this.processId).map((run) => run.expiresAt ?? 0));
    if (!recheck || leased <= Date.now()) return;
    setTimeout(() => {
      if (this.stopping) return;
      void this.serialize(agentId, () => this.ledger(agentId).recover(RUNS, Date.now(), true, this.processId)).then(() => this.reconcile(agentId, false)).catch(() => undefined);
    }, leased - Date.now() + 1_000).unref?.();
  }

  async list(): Promise<AgentLibrary> {
    const library = await this.repository.list();
    try { await this.initialize(); }
    catch (error) { library.diagnostics.push(`Run recovery: ${failure(error)}`); }
    for (const agent of library.agents) {
      try {
        for (const id of await this.repository.ledgerJournal(agent.id).ids(501)) {
          const { state } = await this.ledger(agent.id).read(id);
          if (id !== RUNS && id !== WATCHES) library.nextDue[id] = state.nextDue;
          library.runs.push(...state.runs.flatMap((run) => run.payload ? [run.payload] : []));
        }
      } catch (error) { library.diagnostics.push(`Run history ${agent.name}: ${failure(error)}`); }
    }
    library.runs.sort((a, b) => b.scheduledFor - a.scheduledFor);
    library.runs = library.runs.slice(0, 1000);
    library.watchStates = await this.watches.states(library.watches);
    return library;
  }

  /** Trusted runtime callers may inspect their own project without changing desktop focus. */
  async monitorRuns(projectPath: string): Promise<MonitorRunsSource> {
    if (!this.monitorCache || Date.now() - this.monitorCache.loadedAt >= 30_000) {
      const reading = this.list();
      this.monitorCache = { loadedAt: Date.now(), library: reading };
      reading.catch(() => { if (this.monitorCache?.library === reading) this.monitorCache = null; });
    }
    const library = await this.monitorCache.library;
    if (library.diagnostics.length) throw new Error('Run records could not be read completely.');
    const homeAgent = this.homeAgent(projectPath);
    const agents = new Map(library.agents.map((agent) => [agent.id, agent.name]));
    const routines = new Map([...library.routines, ...library.watches].map((item) => [item.id, item.name]));
    const runs = library.runs.filter((run) => homeAgent ? run.agentId === homeAgent : run.routineId === null && same(run.projectPath, projectPath));
    return { runs, checkedAt: Date.now(), partial: false,
      names: Object.fromEntries(runs.map((run) => [run.id, `${agents.get(run.agentId) ?? 'Deleted agent'} · ${run.routineId ? routines.get(run.routineId) ?? 'Routine' : path.basename(run.projectPath)}`])) };
  }

  async saveAgent(input: AgentSave, approve?: AgentPermissionApproval): Promise<AgentDefinition> {
    this.admitWork();
    return this.serialize(`policy:${input.id ?? 'new'}`, async () => {
    const previous = input.id ? await this.repository.getAgent(input.id) : null;
    if (previous && (previous.snapshot.revision !== input.expected?.revision || previous.snapshot.digest !== input.expected?.digest)) throw new Error('Definition conflict. Reload before saving.');
    const maximum = hostPermissionMaximum(this.host.permissionHost);
    const current = previous?.item.enabled ? effectivePermission(previous.item.defaults.permission, maximum) : 'read-only';
    const requested = input.value.enabled ? effectivePermission(input.value.defaults.permission, maximum) : 'read-only';
    let validate: (() => void) | undefined;
    if (permissionRank[requested] > permissionRank[current]) {
      if (!approve) throw new Error('Native approval is required to increase Agent permissions.');
      const validateApproval = await approve({ kind: 'definition', agentId: input.id ?? null, name: input.value.name, revision: previous?.snapshot.revision ?? null, digest: previous?.snapshot.digest ?? null,
        requestDigest: createHash('sha256').update(JSON.stringify(input.value)).digest('hex'), projectPath: null, sessionId: null, current, requested, maximum, host: this.host.permissionHost?.mode ?? 'local' });
      validate = () => {
        if (hostPermissionMaximum(this.host.permissionHost) !== maximum) throw new Error('The host permission limit changed during approval.');
        validateApproval();
      };
      validate();
    }
    let prepared = false;
    let published = false;
    let homeGeneration: number | undefined;
    let agent: AgentDefinition;
    const fence = previous && (!input.value.enabled || permissionRank[input.value.defaults.permission] < permissionRank[previous.item.defaults.permission]);
    if (fence) this.policyFences.add(previous.item.id);
    try {
      agent = await this.repository.saveAgent(input, (saved, prior) => {
        published = true;
        const { id, revision, enabled, google, defaults: { permission } } = saved;
        this.host.publishGooglePolicy?.({ id, revision, enabled, google, permission }, !enabled || !google
          || Boolean(prior && prior.defaults.permission !== permission && permission !== 'full-access'));
      }, () => {
        if (hostPermissionMaximum(this.host.permissionHost) !== maximum) throw new Error('The host permission limit changed during save.');
        if (homeGeneration !== undefined && this.host.permissionGeneration?.() !== homeGeneration) throw new Error('Home permission state changed during save.');
        validate?.();
      }, async (prior, publish) => {
        if (!prior) return publish();
        await this.repository.withStateLock(prior.id, async () => {
          const state = await this.repository.state(prior.id);
          let home = state?.homeProjectPath && state.homeSessionId ? { projectPath: state.homeProjectPath, sessionId: state.homeSessionId } : null;
          if (!home) {
            const homePath = this.repository.homePath(prior.id);
            const existing = await fs.lstat(homePath).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
            if (existing) {
              const projectPath = await fs.realpath(homePath);
              const file = path.join(projectSessionDirectory(projectPath, this.host.sessionsRoot), `${prior.id}.jsonl`);
              const session = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
              if (session) {
                const retained = await new HomeOwnership(path.dirname(file)).open({ agentId: prior.id, revision: prior.revision, instructions: prior.instructions, projectPath }, { enabled: true, deleted: false, requireExisting: true, requirePreset: true });
                home = { projectPath, sessionId: retained.sessionId };
              }
            }
          }
          if (!input.value.enabled) {
            prepared = true;
            await this.cancelMatching((active) => active.agent.id === prior.id);
          }
          if (home) {
            const { projectPath, sessionId } = home;
            const saved = this.host.homePermission ? await this.host.readHomePermission?.(projectPath, sessionId) : undefined;
            if (this.host.homePermission && !this.host.readHomePermission) throw new Error('Home permission state is unavailable.');
            const generation = this.host.permissionGeneration?.();
            const reduce = this.host.homePermission && permissionRank[saved ?? 'read-only'] > permissionRank[requested];
            if (!input.value.enabled || reduce || permissionRank[prior.defaults.permission] > permissionRank[input.value.defaults.permission]) {
              prepared = true;
              let reductionError: unknown;
              if (reduce) {
                try {
                  await this.host.homePermission!(projectPath, sessionId, requested, (actual) => {
                    if (actual !== saved || hostPermissionMaximum(this.host.permissionHost) !== maximum || generation !== undefined && this.host.permissionGeneration?.() !== generation) throw new Error('The home session permission or host limit changed during reduction.');
                  });
                } catch (error) { reductionError = error; }
              }
              try { await this.host.liveWorkspace(projectPath)?.stopAgentSession(sessionId); }
              catch (error) {
                if (reductionError) throw new AggregateError([reductionError, error], 'Home permission reduction and session stop failed.');
                throw error;
              }
              if (reductionError) throw reductionError;
            }
            if (this.host.readHomePermission) {
              const actual = await this.host.readHomePermission(projectPath, sessionId);
              if (permissionRank[actual ?? 'read-only'] > permissionRank[requested]) throw new Error('Home permission changed during save.');
              homeGeneration = this.host.permissionGeneration?.();
            }
          }
          await publish();
        });
      });
    } catch (error) {
      if (prepared || published) {
        if (input.id) this.changed({ agentId: input.id });
        this.wake();
        throw new Error(published ? `The Agent definition was published, but saving did not complete: ${failure(error)}` : `The Agent definition was not saved; its home session may have been stopped or its permission reduced: ${failure(error)}`, { cause: error });
      }
      throw error;
    } finally {
      if (fence) this.policyFences.delete(previous.item.id);
    }
    this.changed({ agentId: agent.id });
    this.wake();
    try {
      const state = await this.repository.state(agent.id);
      if (agent.enabled && state?.homeProjectPath && state.homeSessionId) await this.host.liveWorkspace(state.homeProjectPath)?.refreshAgentSession(state.homeSessionId);
    } catch (error) {
      throw new Error(`The Agent definition was saved, but its home session could not be refreshed: ${failure(error)}`, { cause: error });
    }
    return agent;
    });
  }
  private async applyHomePermission(agent: AgentDefinition, projectPath: string, sessionId: string, approve?: AgentPermissionApproval, allowIncrease = true): Promise<void> {
    if (!this.host.homePermission) return;
    if (!this.host.readHomePermission) throw new Error('Home permission state is unavailable.');
    const generation = this.host.permissionGeneration?.();
    const saved = await this.host.readHomePermission(projectPath, sessionId);
    const maximum = hostPermissionMaximum(this.host.permissionHost);
    const current = effectivePermission(saved ?? 'read-only', maximum);
    const requested = effectivePermission(agent.defaults.permission, maximum);
    const definition = await this.repository.getAgent(agent.id);
    const homeState = await this.repository.homeStateSnapshot(agent.id, projectPath, sessionId);
    if (definition.item.revision !== agent.revision || !definition.item.enabled) throw new Error('The Agent changed before permission approval.');
    let validate: (() => void) | undefined;
    if (permissionRank[requested] > permissionRank[current]) {
      if (!allowIncrease) return;
      if (!approve || generation === undefined) throw new Error('Native approval and permission generation are required to increase home session permissions.');
      validate = await approve({ kind: 'home', agentId: agent.id, name: agent.name, revision: definition.snapshot.revision, digest: definition.snapshot.digest,
        requestDigest: definition.snapshot.digest, projectPath, sessionId, current, requested, maximum, host: this.host.permissionHost?.mode ?? 'local' });
      validate();
    }
    await this.repository.withAgentSnapshot(agent.id, definition.snapshot, () => this.repository.withHomeStateSnapshot(agent.id, projectPath, sessionId, homeState, () => this.host.homePermission!(projectPath, sessionId, requested, (actual) => {
      if (actual !== saved || hostPermissionMaximum(this.host.permissionHost) !== maximum || validate && this.host.permissionGeneration?.() !== generation) throw new Error('The home session permission or host limit changed during approval.');
      validate?.();
    })));
    if (permissionRank[requested] < permissionRank[current]) await this.host.liveWorkspace(projectPath)?.stopAgentSession(sessionId);
  }
  async saveRoutine(input: RoutineSave): Promise<RoutineDefinition> {
    this.admitWork();
    const routine = await this.repository.saveRoutine(input);
    const digest = (await this.repository.getRoutine(routine.id)).snapshot.digest;
    await this.serialize(routine.agentId, () => this.ledger(routine.agentId).configure(routine.id, this.schedule(routine, Date.now()), routine.revision, digest));
    this.changed({ agentId: routine.agentId });
    this.wake();
    return routine;
  }
  async saveWatch(input: WatchSave): Promise<WatchDefinition> {
    this.admitWork();
    const watch = await this.repository.saveWatch(input);
    this.changed({ agentId: watch.agentId });
    this.wake();
    return watch;
  }
  async remove(input: { kind: 'agent' | 'routine' | 'watch'; id: string; expected: { revision: number; digest: string } }): Promise<void> {
    this.admitWork();
    if (input.kind === 'agent') {
      await this.serialize(`policy:${input.id}`, async () => {
      const library = await this.repository.list();
      for (const routine of library.routines.filter((item) => item.agentId === input.id && item.enabled)) {
        const { name, agentId, message, intervalMinutes, timeZone, notify, osNotify } = routine;
        await this.repository.saveRoutine({ id: routine.id, expected: library.revisions[`routine:${routine.id}`]!, value: { name, agentId, message, intervalMinutes, timeZone, notify, osNotify, enabled: false } });
      }
      await this.repository.remove(input.kind, input.id, input.expected, () => this.host.publishGooglePolicy?.({
        id: input.id, revision: input.expected.revision + 1, enabled: false, google: false, permission: 'read-only',
      }, true));
      await this.cancelMatching((active) => active.agent.id === input.id);
      const state = await this.repository.state(input.id);
      if (state?.homeProjectPath && state.homeSessionId) await this.host.liveWorkspace(state.homeProjectPath)?.stopAgentSession(state.homeSessionId).catch(() => undefined);
      });
    } else {
      await this.repository.remove(input.kind, input.id, input.expected);
    }
    this.changed({});
    this.wake();
  }
  private async cancelMatching(predicate: (active: ActiveRun) => boolean): Promise<void> {
    await Promise.all([...this.active.values()].filter(predicate).map(async (active) => { active.cancelled = true; await active.handle?.abort(); }));
  }
  private schedule(routine: RoutineDefinition, anchor: number) {
    return { anchor: anchor + routine.intervalMinutes * 60_000, intervalMs: routine.intervalMinutes * 60_000, timeZone: routine.timeZone };
  }

  async assertHomeChatOpen(agentId: string): Promise<void> {
    if (this.policyFences.has(agentId)) throw new Error('This Agent is changing permissions. Retry after the save completes.');
    const { item } = await this.repository.getAgent(agentId);
    if (this.policyFences.has(agentId)) throw new Error('This Agent is changing permissions. Retry after the save completes.');
    if (!item.enabled) throw new Error('This Agent is turned off. Turn it back on to continue its chat.');
  }

  async currentPreset(preset: SavedAgentSession): Promise<SavedAgentSession> {
    const current = await this.repository.getAgent(preset.agentId).catch(() => null);
    if (!current) return preset;
    const { item } = current;
    return { ...preset, revision: item.revision, name: item.name, instructions: item.instructions, tone: item.tone ?? '', skillRefs: item.skillRefs, google: item.google,
      defaults: { ...item.defaults, model: item.defaults.model ?? preset.defaults.model } };
  }

  open(agentId: string, approve?: AgentPermissionApproval): Promise<AgentHome> {
    this.admitWork();
    const existing = this.opening.get(agentId);
    if (existing) return existing;
    const operation = this.serialize(`policy:${agentId}`, async () => {
      const { item: agent } = await this.repository.getAgent(agentId);
      if (!agent.enabled) throw new Error('Enable this Agent before opening its chat.');
      const home = await this.homeFor(agent);
      await this.repository.updateState(agentId, (current) => ({ ...current, homeSessionId: home.sessionId, homeProjectPath: home.path, appliedRevision: agent.revision, lastOpenedAt: Date.now() }));
      await this.applyHomePermission(agent, home.path, home.sessionId, approve);
      return home;
    });
    this.opening.set(agentId, operation);
    void operation.then(() => undefined, () => undefined).then(() => { if (this.opening.get(agentId) === operation) this.opening.delete(agentId); });
    return operation;
  }
  private homeAgent(projectPath: string): string | null {
    const relative = path.relative(path.join(this.repository.root, 'homes'), projectPath);
    return relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative.split(path.sep)[0]! : null;
  }
  private homeFor(agent: AgentDefinition): Promise<AgentHome> {
    return this.serialize(`home:${agent.id}`, () => this.repository.withHomeLock(agent.id, () => this.home(agent)));
  }
  private async home(agent: AgentDefinition): Promise<AgentHome> {
    await fs.mkdir(this.repository.homePath(agent.id), { recursive: true, mode: 0o700 });
    const homePath = path.normalize(await fs.realpath(this.repository.homePath(agent.id)));
    const model = agent.defaults.model ?? this.host.currentModel();
    if (!model) throw new Error('Choose a model for this Agent before opening its chat.');
    const preset: SavedAgentSession = { schemaVersion: 1, agentId: agent.id, revision: agent.revision, name: agent.name, instructions: agent.instructions,
      skillRefs: agent.skillRefs, defaults: { ...agent.defaults, model }, background: false, runId: null, projectPath: homePath };
    const home = await new HomeOwnership(projectSessionDirectory(homePath, this.host.sessionsRoot)).open({ agentId: agent.id, revision: agent.revision, instructions: agent.instructions, projectPath: homePath, preset },
      { enabled: true, deleted: false, requirePreset: true }, agent.id);
    return { path: homePath, name: agent.name, agentId: agent.id, sessionId: home.sessionId, file: home.file };
  }
  private async deliver(agent: AgentDefinition, message: AgentMessage, googleWorkflow?: AgentRunTarget['googleWorkflow']): Promise<string> {
    return this.serialize(`policy:${agent.id}`, async () => {
      const current = await this.repository.getAgent(agent.id).catch(() => null);
      if (!current?.item.enabled) throw new Error(`Agent ${agent.name} is turned off; its chat did not receive this message.`);
      const home = await this.homeFor(current.item);
      await this.repository.updateState(agent.id, (state) => ({ ...state, homeSessionId: home.sessionId, homeProjectPath: home.path, appliedRevision: current.item.revision }));
      await this.applyHomePermission(current.item, home.path, home.sessionId);
      this.host.assertAdmission?.(home.path, home.sessionId);
      const workspace = await this.host.workspace({ path: home.path, name: home.name, agentId: home.agentId });
      await (googleWorkflow ? workspace.deliverAgentMessage(home.file, home.sessionId, message, googleWorkflow)
        : workspace.deliverAgentMessage(home.file, home.sessionId, message));
      return home.sessionId;
    });
  }

  private async resolveProject(reference: string): Promise<string> {
    const trusted = (await this.host.trustedProjects()).filter((candidate) => !this.homeAgent(candidate));
    const exact = trusted.filter((candidate) => same(path.normalize(candidate), path.normalize(path.resolve(reference))));
    const named = exact.length ? exact : trusted.filter((candidate) => same(path.basename(candidate), reference.trim()));
    if (named.length === 1) return named[0]!;
    const known = trusted.map((candidate) => path.basename(candidate)).sort().join(', ') || 'none';
    throw new Error(named.length ? `More than one trusted project is called ${reference}. Use its full path.` : `No trusted project matches ${reference}. Trusted projects: ${known}.`);
  }

  async startProjectRun(home: AgentHomeContext, input: ProjectRunRequest): Promise<string> {
    this.admitWork();
    await this.initialize();
    const { item: agent, snapshot } = await this.repository.getAgent(home.agentId);
    if (!agent.enabled) throw new Error('Enable this Agent before it starts runs.');
    const projectPath = await this.resolveProject(input.project);
    this.host.assertAdmission?.(projectPath);
    if (this.active.size >= 4) throw new Error('Four Agent runs are already active. Wait for one to finish.');
    const model = agent.defaults.model ?? home.model;
    if (!model) throw new Error('Choose a model for this Agent before it starts runs.');
    const run = agentRunSchema.parse({ schemaVersion: 2, id: `${RUNS}:${randomUUID()}`, agentId: agent.id, agentRevision: agent.revision, routineId: null, projectPath,
      request: input.request, mode: input.mode, scheduledFor: Date.now(), startedAt: null, finishedAt: null, status: 'queued', sessionId: null, resultSummary: '', error: null,
      permission: effectivePermission(effectivePermission(home.permission, agent.defaults.permission), hostPermissionMaximum(this.host.permissionHost)) });
    const workflow = home.googleWorkflow;
    if (workflow && (run.permission !== 'full-access' || agent.id !== workflow.agentId || agent.revision !== workflow.agentRevision || !agent.google || !workflow.isCurrent())) {
      throw new Error('The delegated Google workflow is no longer authorized.');
    }
    await this.admit(agent.id, RUNS, run);
    await this.launch(agent, snapshot, run, model, home, workflow);
    this.changed({ agentId: agent.id, runId: run.id, status: 'running' });
    return `Started a ${input.mode === 'goal' ? 'goal' : 'run'} in ${path.basename(projectPath)} (${run.id}). Its result will be posted in this chat when it finishes.`;
  }

  private admit(agentId: string, ledgerId: string, run: AgentRun): Promise<void> {
    return this.serialize(agentId, async () => {
      const ledger = this.ledger(agentId);
      if (!await this.repository.ledgerJournal(agentId).read(ledgerId)) await ledger.create(ledgerId, { anchor: Date.now(), intervalMs: 60_000, timeZone: 'UTC' });
      await ledger.admit(ledgerId, run);
    });
  }

  private async launch(agent: AgentDefinition, snapshot: { revision: number; digest: string }, run: AgentRun, model: { provider: string; id: string }, home: AgentHomeContext, googleWorkflow?: AgentRunTarget['googleWorkflow']): Promise<void> {
    const timeLimitMs = this.host.allowUnlimitedProjectRuns?.() === true ? null : RUN_LIMIT_MS;
    const active: ActiveRun = { agent, run, handle: null, cancelled: false, timer: null, heartbeat: null, completion: null };
    this.active.set(run.id, active);
    try {
      const current = await this.repository.getAgent(agent.id);
      if (this.policyFences.has(agent.id) || !current.item.enabled || current.snapshot.revision !== snapshot.revision || current.snapshot.digest !== snapshot.digest) throw new Error('The Agent changed before the run could start.');
      await this.serialize(agent.id, () => this.ledger(agent.id).claim(RUNS, run.id, this.processId, Date.now()));
      active.heartbeat = setInterval(() => {
        if (this.active.get(run.id) !== active || active.cancelled) return;
        void this.serialize(agent.id, () => this.ledger(agent.id).heartbeat(RUNS, run.id, this.processId, Date.now())).catch(() => {
          if (this.active.get(run.id) !== active || active.cancelled) return;
          active.cancelled = true;
          void active.handle?.abort();
        });
      }, 20_000);
      active.heartbeat.unref?.();
      const preset: SavedAgentSession = { schemaVersion: 1, agentId: agent.id, revision: agent.revision, name: agent.name, instructions: agent.instructions, skillRefs: agent.skillRefs, ...(googleWorkflow ? { google: agent.google } : {}),
        defaults: { ...agent.defaults, model, permission: run.permission }, background: true, runId: run.id, projectPath: run.projectPath };
      const session = await new HomeOwnership(projectSessionDirectory(run.projectPath, this.host.sessionsRoot)).open({ agentId: agent.id, revision: agent.revision, instructions: agent.instructions, projectPath: run.projectPath, preset },
        { enabled: true, deleted: false, requirePreset: true }, randomUUID());
      if (!this.host.readProjectPermission || !this.host.permissionGeneration || !this.host.assertTrustedProject) throw new Error('Project run permission state is unavailable. Open the Agent chat on the host and retry.');
      const saved = await this.host.readProjectPermission(run.projectPath, session.sessionId);
      const generation = this.host.permissionGeneration();
      const maximum = hostPermissionMaximum(this.host.permissionHost);
      const host = this.host.permissionHost?.mode ?? 'local';
      const definition = await this.repository.getAgent(agent.id);
      if (!definition.item.enabled || definition.snapshot.revision !== snapshot.revision || definition.snapshot.digest !== snapshot.digest) throw new Error('The Agent changed before permission approval.');
      const currentPermission = effectivePermission(saved ?? 'read-only', maximum);
      let validateApproval: (() => void) | undefined;
      if (permissionRank[run.permission] > permissionRank[currentPermission]) {
        const approval = this.projectRunApproval;
        const approvalGeneration = this.projectRunApprovalGeneration;
        if (!approval) throw new Error('Host-human approval is required for this project run. Open the Agent chat on the host and retry; unattended runs cannot grant permissions.');
        const validate = await approval({ kind: 'project', agentId: agent.id, name: agent.name, revision: definition.snapshot.revision, digest: definition.snapshot.digest,
          requestDigest: createHash('sha256').update(JSON.stringify({ runId: run.id, request: run.request, mode: run.mode })).digest('hex'),
          projectPath: run.projectPath, sessionId: session.sessionId, current: currentPermission, requested: run.permission, maximum, host,
          projectRun: { request: run.request, mode: run.mode } }, home);
        validateApproval = () => {
          if (this.projectRunApproval !== approval || this.projectRunApprovalGeneration !== approvalGeneration) throw new Error('Project run approval is no longer available. Open the Agent chat on the host and retry.');
          validate();
        };
        validateApproval();
      }
      const assertCurrent = () => {
        if (active.cancelled || this.stopping || this.policyFences.has(agent.id) || home.isCurrent && !home.isCurrent() || googleWorkflow && !googleWorkflow.isCurrent()) throw new Error('The Agent run is no longer authorized to start.');
        this.host.assertAdmission?.(run.projectPath, session.sessionId);
      };
      const workspace = await this.host.workspace({ path: run.projectPath, name: path.basename(run.projectPath) });
      assertCurrent();
      const handle = await workspace.startAgentRun({ projectPath: run.projectPath, sessionPath: session.file, sessionId: session.sessionId, request: run.request, mode: run.mode, permission: run.permission, timeLimitMs, ...(googleWorkflow ? { googleWorkflow } : {}) }, assertCurrent, async (write) => {
        await this.repository.withAgentSnapshot(agent.id, definition.snapshot, async (validateDefinition) => {
          if (!(await this.host.trustedProjects()).some((project) => same(path.normalize(project), path.normalize(run.projectPath)))) throw new Error('The project is no longer trusted.');
          await write((actual) => {
            validateDefinition();
            this.host.assertTrustedProject!(run.projectPath);
            assertCurrent();
            if (actual !== saved || this.host.permissionGeneration!() !== generation || hostPermissionMaximum(this.host.permissionHost) !== maximum || (this.host.permissionHost?.mode ?? 'local') !== host) throw new Error('Project run permissions or host policy changed during approval. Retry from the Agent chat.');
            validateApproval?.();
          });
        });
      });
      active.handle = handle;
      if (active.cancelled) throw new Error('The run was stopped before it started.');
      await this.changeRun(agent.id, RUNS, run.id, (current) => ({ ...current, status: 'running', sessionId: handle.sessionId }));
      await this.repository.updateState(agent.id, (current) => ({ ...current, lastRunAt: Date.now() }));
      if (timeLimitMs !== null) {
        active.timer = setTimeout(() => { active.cancelled = true; void handle.abort(); }, timeLimitMs);
        active.timer.unref?.();
      }
      active.completion = handle.settled.then((outcome) => this.finish(active, outcome.failed, outcome.summary, outcome.error, googleWorkflow)).catch((error: unknown) => {
        this.changed({ agentId: agent.id, runId: run.id, status: 'needs-attention', message: `Run finalization requires recovery: ${failure(error)}` });
      });
    } catch (error) {
      this.stopTimers(active);
      await active.handle?.abort().catch(() => undefined);
      this.active.delete(run.id);
      const failed = await this.changeRun(agent.id, RUNS, run.id, (current) => ({ ...current, status: 'failed', finishedAt: Date.now(), error: failure(error) })).catch(() => null);
      if (failed) await this.announce(agent.id, runNotice(failed, 'failed')).catch(() => undefined);
      throw error;
    }
  }
  private stopTimers(active: ActiveRun): void {
    if (active.timer) clearTimeout(active.timer);
    if (active.heartbeat) clearInterval(active.heartbeat);
    active.timer = null;
    active.heartbeat = null;
  }

  private async finish(active: ActiveRun, failed: boolean, summary: string, error: string | null, googleWorkflow?: AgentRunTarget['googleWorkflow']): Promise<void> {
    this.stopTimers(active);
    const { agent, run } = active;
    const stopped = active.cancelled;
    const reason = stopped ? 'The run was stopped.' : error ?? 'The run did not finish. Open its conversation to see why.';
    try {
      const saved = await this.changeRun(agent.id, RUNS, run.id, (current) => ({ ...current, status: stopped || failed ? 'failed' : 'succeeded', resultSummary: summary, error: stopped || failed ? reason : null, finishedAt: Date.now() }));
      const project = path.basename(run.projectPath);
      const text = stopped || failed
        ? `The run in ${project} failed: ${reason}\nRequest: ${run.request.slice(0, 1000)}${summary ? `\n\nLast reply:\n${summary}` : ''}`
        : `The run in ${project} finished.\nRequest: ${run.request.slice(0, 1000)}\n\nResult:\n${summary || 'No final reply.'}`;
      if (!this.stopping) await this.deliver(agent, { customType: 'fate-agent-run-result', text, details: { runId: run.id, projectPath: run.projectPath, sessionId: active.handle?.sessionId ?? null, failed: stopped || failed } }, googleWorkflow).catch(() => undefined);
      const outcome: RunOutcome = this.stopping ? 'interrupted' : stopped || failed ? 'failed' : 'succeeded';
      await this.announce(agent.id, runNotice(saved, outcome)).catch(() => undefined);
    } finally { this.active.delete(run.id); }
  }
  async announce(agentId: string, notice: AgentNotice, delivery: { inApp?: boolean; os?: boolean } = {}): Promise<void> {
    const { inApp = true, os = true } = delivery;
    await this.initialize().catch(() => undefined);
    const name = (await this.repository.getAgent(agentId).catch(() => null))?.item.name ?? 'Agent';
    const status = ({ succeeded: 'succeeded', failed: 'failed', interrupted: 'needs-attention', notice: null } as const)[notice.status];
    const target = notice.runId && (notice.source === 'run' || notice.kind === 'routine') ? { runId: notice.runId } : {};
    const change = { agentId, ...target, ...(status ? { status } : {}), message: `${name}: ${notice.title}.` };
    try { if (inApp) await this.inbox.add(agentId, notice); }
    finally {
      this.changed(inApp ? change : { agentId, ...target, ...(status ? { status } : {}) });
      if (os && !this.stopping) this.host.notify?.(change, await this.inbox.notifies(agentId).catch(() => true));
    }
  }
  async setNotifications(agentId: string, notify: boolean): Promise<void> {
    await this.repository.getAgent(agentId);
    await this.inbox.setNotify(agentId, notify);
  }
  private changeRun(agentId: string, ledgerId: string, runId: string, change: (run: AgentRun) => AgentRun): Promise<AgentRun> {
    return this.serialize(agentId, () => this.ledger(agentId).update(ledgerId, runId, change));
  }

  tick(now = Date.now()): Promise<void> {
    this.ticking ??= this.scan(now).finally(() => { this.ticking = null; });
    return this.ticking;
  }

  private async scan(now: number): Promise<void> {
    this.nextWakeAt = Infinity;
    if (this.stopping) return;
    await this.initialize();
    const library = await this.repository.list();
    if (library.diagnostics.length) {
      this.nextWakeAt = Date.now() + ROUTINE_RETRY_MS;
      return;
    }
    let wake = Infinity;
    for (const routine of library.routines.filter((item) => item.enabled)) {
      const agent = library.agents.find((item) => item.id === routine.agentId);
      if (!agent?.enabled) continue;
      const ledger = this.ledger(agent.id);
      await this.serialize(agent.id, () => ledger.configure(routine.id, this.schedule(routine, routine.createdAt), routine.revision, library.revisions[`routine:${routine.id}`]!.digest));
      const homePath = this.repository.homePath(agent.id);
      const admitted = await this.serialize(agent.id, () => ledger.tick(routine.id, now, (id, scheduledFor, status) => agentRunSchema.parse({ schemaVersion: 2, id, agentId: agent.id, agentRevision: agent.revision,
        routineId: routine.id, projectPath: homePath, request: routine.message, mode: 'turn', scheduledFor, startedAt: null, finishedAt: status === 'skipped' ? Date.now() : null, status,
        sessionId: null, resultSummary: '', error: status === 'skipped' ? 'Missed while Fate UI was closed or asleep, or the last message is unresolved; not replayed.' : null, permission: agent.defaults.permission })));
      if (admitted?.payload && admitted.status === 'queued') await this.deliverRoutine(agent, routine, admitted.payload);
      else if (admitted?.payload) this.changed({ agentId: agent.id, runId: admitted.id, status: 'skipped' });
      wake = Math.min(wake, (await ledger.read(routine.id)).state.nextDue);
    }
    wake = Math.min(wake, await this.watches.scan(library, now));
    this.nextWakeAt = wake === Infinity ? Infinity : Math.max(wake, Date.now() + 1_000);
  }
  private async deliverRoutine(agent: AgentDefinition, routine: RoutineDefinition, run: AgentRun): Promise<void> {
    try {
      const sessionId = await this.deliver(agent, { customType: 'fate-agent-routine', text: `Routine "${routine.name}":\n${routine.message}`, details: { routineId: routine.id, runId: run.id } });
      const now = Date.now();
      await this.changeRun(agent.id, routine.id, run.id, (current) => ({ ...current, status: 'succeeded', startedAt: now, finishedAt: now, sessionId }));
      await this.announce(agent.id, { kind: 'routine', status: 'succeeded', title: `${routine.name} started`, summary: routine.message, runId: run.id, source: 'chat' },
        { inApp: routine.notify, os: routine.osNotify }).catch(() => undefined);
    } catch (error) {
      await this.changeRun(agent.id, routine.id, run.id, (current) => ({ ...current, status: 'failed', finishedAt: Date.now(), error: failure(error) })).catch(() => undefined);
      await this.announce(agent.id, { kind: 'routine', status: 'failed', title: `${routine.name} could not start`, summary: failure(error), runId: run.id, source: 'chat' },
        { inApp: routine.notify }).catch(() => undefined);
    }
  }

  private async deliverWatchHit(agent: AgentDefinition, watch: WatchDefinition, text: string): Promise<void> {
    const id = `${WATCHES}:${randomUUID()}`;
    const startedAt = Date.now();
    let sessionId: string | null = null;
    let error: string | null = null;
    try { sessionId = await this.deliver(agent, { customType: 'fate-agent-watch', text, details: { watchId: watch.id, runId: id } }); }
    catch (cause) { error = failure(cause); }
    await this.admit(agent.id, WATCHES, agentRunSchema.parse({ schemaVersion: 2, id, agentId: agent.id, agentRevision: agent.revision, routineId: watch.id, projectPath: this.repository.homePath(agent.id),
      request: text, mode: 'turn', scheduledFor: startedAt, startedAt, finishedAt: Date.now(), status: error ? 'failed' : 'succeeded', sessionId, resultSummary: '', error, permission: agent.defaults.permission }));
    await this.announce(agent.id, { kind: 'watch', status: error ? 'failed' : 'succeeded', title: error ? `${watch.name} hit, but the chat could not be reached` : `${watch.name} hit`, summary: error ?? text, runId: id, source: 'chat' }).catch(() => undefined);
  }

  private async findRun(runId: string): Promise<{ run: AgentRun; ledgerId: string }> {
    const ledgerId = runId.split(':')[0]!;
    for (const agent of (await this.repository.list()).agents) {
      if (!(await this.repository.ledgerJournal(agent.id).ids(501)).includes(ledgerId)) continue;
      const run = (await this.ledger(agent.id).read(ledgerId)).state.runs.find((entry) => entry.id === runId)?.payload;
      if (run) return { run, ledgerId };
    }
    throw new Error('This run is no longer retained.');
  }
  async cancel(runId: string): Promise<void> {
    const active = this.active.get(runId);
    if (active) { active.cancelled = true; await active.handle?.abort(); }
    else {
      const { run, ledgerId } = await this.findRun(runId);
      if (['queued', 'running', 'needs-attention'].includes(run.status)) await this.changeRun(run.agentId, ledgerId, run.id, (current) => ({ ...current, status: 'failed', finishedAt: Date.now(), error: 'Uncertain run dismissed without replaying any action.' }));
    }
    this.changed({ runId });
  }
  async runSession(runId: string): Promise<{ projectPath: string; sessionId: string; agentId: string; routine: boolean }> {
    const { run } = await this.findRun(runId);
    if (!run.sessionId) throw new Error('This run did not create a conversation.');
    return { projectPath: run.projectPath, sessionId: run.sessionId, agentId: run.agentId, routine: run.routineId !== null };
  }

  /** Read-only listing of retired Automation documents for the Legacy Import view. */
  async listLegacy(): Promise<LegacyImportItem[]> {
    const projectPath = this.host.currentProjectPath();
    if (!projectPath || !this.legacy) return [];
    const routines = (await this.repository.list()).routines;
    return (await this.legacy.list(projectPath)).map((source) => {
      try {
        const copy = previewAutomationCopy(JSON.stringify(source));
        return { sourceId: source.id, sourceDigest: copy.sourceDigest, name: source.name, prompt: source.prompt, existingRoutineId: routines.find((routine) => routine.automationSourceId === source.id)?.id ?? null };
      } catch (error) { return { sourceId: source.id, sourceDigest: '', name: source.name, prompt: source.prompt, existingRoutineId: null, error: failure(error) }; }
    });
  }
  async copyAutomation(automationId: string, sourceDigest: string, agentId: string): Promise<RoutineDefinition> {
    this.admitWork();
    return this.serialize(`copy:${automationId}`, async () => {
      const item = (await this.listLegacy()).find((candidate) => candidate.sourceId === automationId);
      if (!item) throw new Error('This old Automation is not in the current project.');
      if (item.sourceDigest !== sourceDigest) throw new Error('The old Automation changed. Review it again before copying.');
      if (item.existingRoutineId) return (await this.repository.getRoutine(item.existingRoutineId)).item;
      const routine = await this.repository.saveRoutine({ expected: null, value: { name: item.name.slice(0, 80), agentId, message: item.prompt, intervalMinutes: 1440,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, enabled: false, notify: true, osNotify: false } }, automationId);
      this.changed({ agentId });
      return routine;
    });
  }
}
