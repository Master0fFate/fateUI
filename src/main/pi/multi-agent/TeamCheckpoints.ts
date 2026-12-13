import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { SessionEntry, SessionManager } from '@earendil-works/pi-coding-agent';
import type { AgentTeamLedgerEvent } from './AgentTeamTypes';
import { agentTeamSchema, TEAM_CHECKPOINT_PRUNED } from '../../../shared/contracts/multiAgent';
import type { SubagentWorkflow, SubagentWorkflowSnapshot } from '../SubagentWorkflow';
import { packCheckpoint, unpackTeam } from './TeamCheckpointCodec';
import { omitAgentSubtrees } from './AgentTeamHistory';

const TEAM_EVENT = 'fate-agent-team-event';
const REWRITE_INTERVAL_BYTES = 24 * 1024 * 1024;
const CHECKPOINT_INTERVAL = 8;
const MIN_RECLAIM_BYTES = 512 * 1024;
export const MAX_LIVE_SESSION_BYTES = 128 * 1024 * 1024;
const checks = new WeakMap<SessionManager, { file: string; count: number; nextSize: number; packedBytes: number }>();

export function assertSessionFitsInMemory(file: string): void {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && stat.size > MAX_LIVE_SESSION_BYTES) {
    throw new Error('This saved chat exceeds the 128 MiB live session limit. Its history is unchanged. Start a new chat to continue.');
  }
}

function checkpointReplacements(entries: SessionEntry[]) {
  const children = new Map<string, number>();
  const newest = new Map<string, Map<string, number>>();
  const replacements = new Map<string, { entry: Extract<SessionEntry, { type: 'custom' }>; data: AgentTeamLedgerEvent }>();
  for (const { parentId } of entries) if (parentId) children.set(parentId, (children.get(parentId) ?? 0) + 1);
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    let claims = newest.get(entry.id);
    newest.delete(entry.id);
    if (entry.type === 'custom' && entry.customType === TEAM_EVENT) {
      const event = entry.data as AgentTeamLedgerEvent | undefined;
      if (event?.kind === TEAM_EVENT && event.version === 1 && typeof event.teamId === 'string' && Number.isSafeInteger(event.sequence)) {
        claims ??= new Map();
        const later = claims.get(event.teamId);
        if (event.payload?.team && later !== undefined && later >= event.sequence) {
          replacements.set(entry.id, { entry, data: { ...event, type: TEAM_CHECKPOINT_PRUNED, payload: {} } });
        }
        claims.set(event.teamId, Math.max(later ?? event.sequence, event.sequence));
      }
    }
    if (claims && entry.parentId && children.get(entry.parentId) === 1) {
      newest.set(entry.parentId, claims);
    }
  }
  return replacements;
}

export function agentCheckpointNodeIds(manager: SessionManager, rootSessionId: string, teamId: string, liveIds: ReadonlySet<string>, all: boolean): ReadonlySet<string> {
  const childrenByParent = new Map<string, Set<string>>();
  const ids = new Set(liveIds);
  for (const entry of manager.getEntries?.() ?? []) {
    if (entry.type !== 'custom' || entry.customType !== TEAM_EVENT) continue;
    const event = entry.data as AgentTeamLedgerEvent | undefined;
    if (event?.kind !== TEAM_EVENT || event.version !== 1 || event.teamId !== teamId || !event.payload?.team) continue;
    const parsed = agentTeamSchema.safeParse(unpackTeam(event.payload.team));
    if (!parsed.success) throw new Error('Cannot safely clean an unreadable saved Agent Team checkpoint.');
    const team = parsed.data;
    if (team.rootSessionId !== rootSessionId || team.id !== teamId) continue;
    for (const node of team.nodes) {
      if (!node.depth || !node.parentNodeId) continue;
      if (all) ids.add(node.id);
      else {
        const children = childrenByParent.get(node.parentNodeId) ?? new Set<string>();
        children.add(node.id);
        childrenByParent.set(node.parentNodeId, children);
      }
    }
  }
  for (const id of ids) for (const child of childrenByParent.get(id) ?? []) ids.add(child);
  return ids;
}

export type ReleasedWorkflowNodes = ReadonlyMap<string, ReadonlySet<string>>;

export function scrubReleasedWorkflow(workflow: SubagentWorkflow, released: ReleasedWorkflowNodes): SubagentWorkflow {
  const ids = released.get(workflow.id);
  if (!ids?.size) return workflow;
  return {
    ...workflow,
    nodes: workflow.nodes.map((node) => {
      if (!ids.has(node.id)) return node;
      const { runId: _runId, result: _result, error: _error, displayName: _displayName, ...retained } = node;
      const { instructions: _instructions, ...request } = node.request;
      return { ...retained, released: true, displayName: node.id, request: { ...request, task: '[Agent history deleted.]' } };
    }),
    ...(workflow.notificationDeliveryErrors ? { notificationDeliveryErrors: workflow.notificationDeliveryErrors.filter((item) => item.nodeId && !ids.has(item.nodeId)) } : {}),
    ...(workflow.livenessReports ? { livenessReports: workflow.livenessReports.filter((item) => item.node && !ids.has(item.node.id)) } : {}),
    ...(workflow.error ? { error: 'Workflow ended with an error; released agent details are no longer available.' } : {}),
  };
}

export function purgeTeamNodeCheckpoints(manager: SessionManager, rootSessionId: string, teamId: string, nodeIds: ReadonlySet<string>, checkOnly = false): ReleasedWorkflowNodes {
  const entries = manager.getEntries?.() ?? [];
  type Custom = Extract<SessionEntry, { type: 'custom' }>;
  const replacements = new Map<string, { entry: Custom; data: unknown }>();
  const released = new Map<string, Set<string>>();
  const workflowEntries: { entry: Custom; snapshot: SubagentWorkflowSnapshot }[] = [];
  const record = (workflowId: string, workflowNodeId: string) => {
    const nodes = released.get(workflowId) ?? new Set<string>();
    nodes.add(workflowNodeId);
    released.set(workflowId, nodes);
  };
  for (const entry of entries) {
    if (entry.type !== 'custom') continue;
    if (entry.customType === 'fate-subagent-workflow') {
      const snapshot = entry.data as SubagentWorkflowSnapshot | undefined;
      const workflow = snapshot?.workflow;
      if (snapshot?.kind !== 'fate-subagent-workflow-snapshot' || snapshot.version !== 1 || workflow?.parentSessionId !== rootSessionId || workflow.execution?.teamId !== teamId || !Array.isArray(workflow.nodes)) continue;
      for (const node of workflow.nodes) if (node.runId && nodeIds.has(node.runId)) record(workflow.id, node.id);
      workflowEntries.push({ entry, snapshot });
    } else if (entry.customType === TEAM_EVENT) {
      const event = entry.data as AgentTeamLedgerEvent | undefined;
      if (event?.kind !== TEAM_EVENT || event.version !== 1 || event.teamId !== teamId) continue;
      if (event.type === 'node.delete-pending' && event.payload?.rootSessionId === rootSessionId && Array.isArray(event.payload.nodeIds)
        && event.payload.nodeIds.every((id) => typeof id === 'string' && nodeIds.has(id))) {
        replacements.set(entry.id, { entry, data: { ...event, type: 'node.delete-applied', payload: {} } });
        continue;
      }
      if (!event.payload?.team) continue;
      const parsed = agentTeamSchema.safeParse(unpackTeam(event.payload.team));
      if (!parsed.success) throw new Error('Cannot safely clean an unreadable saved Agent Team checkpoint.');
      const team = parsed.data;
      if (team.rootSessionId !== rootSessionId || team.id !== teamId) continue;
      for (const receipt of team.operationReceipts) {
        if (receipt.operation !== 'spawn' || !nodeIds.has(receipt.entityId)) continue;
        const match = receipt.key.match(/\0agent-workflow:(workflow-[^:]+):([^:]+):\d+:[^:]+$/u);
        if (match) record(match[1]!, match[2]!);
      }
      const retained = omitAgentSubtrees(team, nodeIds);
      if (retained.nodes.length !== team.nodes.length || retained.tasks.length !== team.tasks.length || retained.envelopes.length !== team.envelopes.length) {
        replacements.set(entry.id, { entry, data: packCheckpoint({ ...event, type: 'team.checkpoint', payload: { team: retained } }) });
      }
    }
  }
  for (const { entry, snapshot } of workflowEntries) {
    const workflow = scrubReleasedWorkflow(snapshot.workflow, released);
    if (workflow !== snapshot.workflow) replacements.set(entry.id, { entry, data: { ...snapshot, workflow } });
  }
  if (!replacements.size) return released;
  const file = manager.getSessionFile?.();
  if (file && manager.isPersisted?.()) {
    const before = lstatSync(file, { throwIfNoEntry: false });
    if (before) {
      if (!before.isFile() || before.nlink !== 1) throw new Error('Cannot safely clean Agent Team history in a linked session file.');
      const matched = new Set<string>();
      const raw = readFileSync(file, 'utf8');
      const rewritten = raw.split(/(?<=\n)/u).map((line) => {
        if (!line.includes(TEAM_EVENT) && !line.includes('fate-subagent-workflow')) return line;
        const entry = JSON.parse(line) as Partial<Custom>;
        if (entry.type !== 'custom' || typeof entry.id !== 'string') return line;
        const replacement = replacements.get(entry.id);
        if (!replacement || entry.customType !== replacement.entry.customType) return line;
        matched.add(entry.id);
        return `${JSON.stringify({ ...entry, data: replacement.data })}${line.endsWith('\r\n') ? '\r\n' : line.endsWith('\n') ? '\n' : ''}`;
      });
      if (matched.size !== replacements.size || (!checkOnly && rewriteSessionFile(file, before, (fd) => {
        for (const line of rewritten) writeFileSync(fd, line);
      }) === undefined)) throw new Error('Saved session changed during Agent Team history cleanup; retry deletion.');
    }
  }
  if (!checkOnly) for (const { entry, data } of replacements.values()) entry.data = data;
  return released;
}

export function persistTeamCheckpoint(manager: SessionManager, event: AgentTeamLedgerEvent): void {
  const saved = packCheckpoint(event);
  manager.appendCustomEntry(TEAM_EVENT, saved);
  if (!manager.isPersisted?.()) return;
  const file = manager.getSessionFile();
  if (!file) return;
  let check = checks.get(manager);
  if (check?.file !== file) {
    check = { file, count: 0, nextSize: REWRITE_INTERVAL_BYTES, packedBytes: 0 };
    checks.set(manager, check);
  }
  if (saved !== event) check.packedBytes += (saved.payload.team as { data: string }).data.length;
  // A large retirement can reclaim superseded history in one pass. Never
  // rewrite a long conversation for a small batch of agent updates.
  const retired = event.type === 'node.released' && check.packedBytes >= MIN_RECLAIM_BYTES;
  if (++check.count < CHECKPOINT_INTERVAL && !retired) return;
  check.count = 0;
  try {
    const before = lstatSync(file, { throwIfNoEntry: false });
    if (!before?.isFile() || before.nlink !== 1 || (before.size < check.nextSize && (!retired || check.packedBytes * 2 < before.size))) return;
    check.nextSize = before.size + REWRITE_INTERVAL_BYTES;
    const compactedSize = compactTeamCheckpoints(manager, file, before);
    check.packedBytes = 0;
    if (compactedSize !== undefined) check.nextSize = compactedSize + REWRITE_INTERVAL_BYTES;
  } catch (error) {
    console.warn('Team checkpoint cleanup failed; the last checkpoint was saved.', error);
  }
}

function compactTeamCheckpoints(manager: SessionManager, file: string, before: ReturnType<typeof lstatSync>): number | undefined {
  const header = manager.getHeader();
  if (!header || !before) return;
  const entries = manager.getEntries();
  const replacements = checkpointReplacements(entries);
  if (replacements.size < CHECKPOINT_INTERVAL) return;
  // Crossing 24 MiB can be caused entirely by other chat messages. Keep
  // compaction proportional to the data actually freed, including on reopen.
  const minimum = Math.max(MIN_RECLAIM_BYTES, Math.min(REWRITE_INTERVAL_BYTES, Number(before.size) / 3));
  let reclaimable = 0;
  for (const { entry } of replacements.values()) {
    const team = (entry.data as AgentTeamLedgerEvent).payload.team;
    reclaimable += Buffer.byteLength(JSON.stringify(team));
    if (reclaimable >= minimum) break;
  }
  if (reclaimable < minimum) return;
  const compactedSize = rewriteSessionFile(file, before, (fd) => {
    writeFileSync(fd, `${JSON.stringify(header)}\n`);
    for (const entry of entries) {
      const replacement = replacements.get(entry.id);
      writeFileSync(fd, `${JSON.stringify(replacement ? { ...entry, data: replacement.data } : entry)}\n`);
    }
  });
  if (compactedSize !== undefined) for (const { entry, data } of replacements.values()) entry.data = data;
  return compactedSize;
}

function rewriteSessionFile(file: string, before: NonNullable<ReturnType<typeof lstatSync>>, write: (fd: number) => void): number | undefined {
  const temporary = `${file}.${randomUUID()}.tmp`;
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    try {
      write(fd);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    const now = lstatSync(file);
    if (now.ino !== before.ino || now.dev !== before.dev || now.size !== before.size || now.mtimeMs !== before.mtimeMs || now.ctimeMs !== before.ctimeMs || now.nlink !== before.nlink) return;
    const size = lstatSync(temporary).size;
    renameSync(temporary, file);
    return size;
  } finally { rmSync(temporary, { force: true }); }
}
