import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentTeam } from '../../../shared/contracts/multiAgent';
import { addUsage, emptyUsage } from '../SubagentSessionFactory';

export type ColdChildHealth = 'ok' | 'missing' | 'unknown';

/** Strict recovery-only health check. Unlike display reconciliation, an unreadable
 * directory or transcript cannot certify a saved Team task. No mutation/replay. */
export async function inspectAgentTeamChildStorage(team: AgentTeam, roots: readonly string[]): Promise<ColdChildHealth> {
  for (const node of hideLegacyReleasedAgents(team).nodes.filter((entry) => entry.depth > 0)) {
    const relative = path.join(safeDirectoryKey(team.rootSessionId), safeDirectoryKey(team.id), safeDirectoryKey(node.id));
    let found = false;
    for (const root of roots) {
      let directory: Awaited<ReturnType<typeof fs.opendir>>;
      try { directory = await fs.opendir(path.join(root, relative)); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        return 'unknown';
      }
      try {
        const candidates: string[] = [];
        let count = 0;
        for await (const entry of directory) {
          if (++count > 256) return 'unknown';
          if (!entry.name.endsWith('.jsonl')) continue;
          if (!entry.isFile()) return 'unknown';
          candidates.push(entry.name);
        }
        // Match ensureNodeSession: sorted last file in the first root that has
        // transcripts. A valid decoy must not hide a corrupt selected file.
        if (!candidates.length) continue;
        const selected = candidates.sort().at(-1)!;
        const file = await fs.open(path.join(root, relative, selected), 'r');
        try {
          const stat = await file.stat();
          if (!stat.isFile() || stat.size < 1 || stat.size > 8 * 1024 * 1024) return 'unknown';
          const bytes = Buffer.alloc(stat.size + 1);
          const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
          if (bytesRead !== stat.size || (await file.stat()).size !== stat.size) return 'unknown';
          const text = bytes.subarray(0, bytesRead).toString('utf8');
          if (!text.endsWith('\n')) return 'unknown';
          const entries = text.trimEnd().split('\n');
          const seen = new Set<string>();
          for (let index = 0; index < entries.length; index++) {
            const value: unknown = JSON.parse(entries[index]!);
            if (!value || typeof value !== 'object' || Array.isArray(value)) return 'unknown';
            if (index === 0) {
              if (!('type' in value) || value.type !== 'session' || !('id' in value) || typeof value.id !== 'string'
                || !value.id || !selected.endsWith(`_${value.id}.jsonl`) || !('cwd' in value) || typeof value.cwd !== 'string'
                || canonical(value.cwd) !== canonical(node.workspace?.path ?? team.projectPath)) return 'unknown';
            } else {
              if (!('id' in value) || typeof value.id !== 'string' || !value.id || seen.has(value.id)
                || !('parentId' in value) || value.parentId !== null && (typeof value.parentId !== 'string' || !seen.has(value.parentId))) return 'unknown';
              seen.add(value.id);
            }
          }
        } finally { await file.close(); }
        found = true;
      } catch { return 'unknown'; }
      finally { await directory.close().catch(() => undefined); }
      if (found) break;
    }
    if (!found) return 'missing';
  }
  return 'ok';
}

function canonical(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function safeDirectoryKey(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

export function agentTeamStorageRoots(dataRoot?: string): string[] {
  const legacy = path.join(os.homedir(), '.pi', 'fateGUI', 'agent-teams');
  const configured = process.env.FATE_GUI_DATA_DIR?.trim();
  const primary = dataRoot ?? (configured ? path.join(path.resolve(configured), 'agent-teams') : legacy);
  return dataRoot === undefined && configured && process.env.FATE_PORTABLE !== '1' ? [...new Set([primary, legacy])] : [primary];
}

/** A missing child transcript is not recoverable from the parent's metadata snapshot.
 * Keep history if storage cannot be inspected (for example, access is denied).
 * Only use this for inactive/cold sessions: live child sessions can own open files.
 */
export async function reconcileAgentTeamHistory(team: AgentTeam, roots: readonly string[]): Promise<AgentTeam | null> {
  team = hideLegacyReleasedAgents(team);
  const children = team.nodes.filter((node) => node.depth > 0);
  if (!children.length) return team;
  const missing = new Set<string>();
  for (const node of children) {
    const relative = path.join(safeDirectoryKey(team.rootSessionId), safeDirectoryKey(team.id), safeDirectoryKey(node.id));
    let found = false;
    let unknown = false;
    for (const root of roots) {
      try {
        if ((await fs.readdir(path.join(root, relative))).some((file) => file.endsWith('.jsonl'))) { found = true; break; }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') unknown = true;
      }
    }
    if (!found && !unknown) missing.add(node.id);
  }
  if (!missing.size) return team;
  const retained = omitAgentSubtrees(team, missing);
  return retained.nodes.length === 1 ? null : retained;
}

export function hideLegacyReleasedAgents(team: AgentTeam): AgentTeam {
  const hidden = new Set(team.nodes.filter((node) => node.depth > 0 && node.status === 'released').map((node) => node.id));
  return omitAgentSubtrees(team, hidden);
}

export function omitAgentSubtrees(team: AgentTeam, ids: ReadonlySet<string>): AgentTeam {
  if (!ids.size) return team;
  const removed = new Set(ids);
  for (const node of team.nodes.filter((item) => item.depth > 0).sort((a, b) => a.depth - b.depth)) {
    if (node.parentNodeId && removed.has(node.parentNodeId)) removed.add(node.id);
  }
  const removedTasks = new Set(team.tasks.filter((task) => removed.has(task.assigneeNodeId) || removed.has(task.requesterNodeId)).map((task) => task.id));
  const droppedEnvelopes = team.envelopes.filter((envelope) => removed.has(envelope.authorNodeId) || removed.has(envelope.recipientNodeId) || (envelope.taskId && removedTasks.has(envelope.taskId)));
  const removedEnvelopes = new Set(droppedEnvelopes.map((envelope) => envelope.id));
  const removedUnread = new Map<string, number>();
  for (const envelope of droppedEnvelopes) {
    if (envelope.state === 'queued' || envelope.state === 'delivered') removedUnread.set(envelope.recipientNodeId, (removedUnread.get(envelope.recipientNodeId) ?? 0) + 1);
  }
  const nodes = team.nodes.filter((node) => !removed.has(node.id)).map((node) => ({
    ...node, childIds: node.childIds.filter((id) => !removed.has(id)),
    unreadMessages: Math.max(0, node.unreadMessages - (removedUnread.get(node.id) ?? 0)),
    ...(node.currentTaskId && removedTasks.has(node.currentTaskId) ? { currentTaskId: undefined } : {}),
  }));
  const keepId = (id: string) => !removed.has(id) && !removedTasks.has(id) && !removedEnvelopes.has(id);
  return {
    ...team, nodes,
    tasks: team.tasks.filter((task) => !removedTasks.has(task.id)),
    envelopes: team.envelopes.filter((envelope) => !removedEnvelopes.has(envelope.id)),
    writerNodeId: team.writerNodeId && removed.has(team.writerNodeId) ? null : team.writerNodeId,
    operationReceipts: team.operationReceipts.filter((receipt) => keepId(receipt.entityId) && !removed.has(receipt.key.split('\0', 1)[0]!)),
    timeline: team.timeline.filter((event) => [event.nodeId, event.taskId, event.envelopeId].every((id) => !id || keepId(id))
      && (event.provenance?.actor.kind !== 'team' || !removed.has(event.provenance.actor.nodeId))),
    usage: nodes.reduce((usage, node) => addUsage(usage, node.usage), emptyUsage()),
  };
}

export async function prepareAgentNodeSessionDeletion(roots: readonly string[], rootSessionId: string, teamId: string, nodeIds: ReadonlySet<string>): Promise<() => Promise<void>> {
  const directories: { directory: string; files: string[] }[] = [];
  for (const root of roots) {
    for (const nodeId of nodeIds) {
      let directory = root;
      try {
        for (const key of ['', rootSessionId, teamId, nodeId]) {
          if (key) directory = path.join(directory, safeDirectoryKey(key));
          const info = await fs.lstat(directory);
          if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Agent Team history directory is not an owned directory.');
        }
        const files = (await fs.readdir(directory, { withFileTypes: true })).filter((entry) => entry.name.endsWith('.jsonl'));
        const ownedFiles: string[] = [];
        for (const entry of files) {
          const file = path.join(directory, entry.name);
          const info = await fs.lstat(file);
          if (!info.isFile() || info.nlink !== 1) throw new Error('Agent Team history contains a linked or unsafe transcript.');
          ownedFiles.push(file);
        }
        directories.push({ directory, files: ownedFiles });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
  return async () => {
    for (const { directory, files } of directories) {
      for (const file of files) await fs.rm(file, { force: true, maxRetries: 2, retryDelay: 50 });
      await fs.rmdir(directory).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') throw error;
      });
    }
  };
}
