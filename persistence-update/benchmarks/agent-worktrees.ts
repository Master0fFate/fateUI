import assert from 'node:assert/strict';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { readFileSync, statSync } from 'node:fs';
import { persistTeamCheckpoint } from '../../src/main/pi/multi-agent/TeamCheckpoints';

import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentSession, ModelRuntime } from '@earendil-works/pi-coding-agent';
import { AgentTeamCoordinator } from '../../src/main/pi/multi-agent/AgentTeamCoordinator';
import type { SubagentChildSessionFactory } from '../../src/main/pi/SubagentSessionFactory';

const model = { provider: 'offline', id: 'model', name: 'Model', reasoning: true, contextWindow: 128_000, input: ['text'] };
const dataRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'fate-agent-bench-')));
let counter = 0;

// No provider traffic in this disk workload. Keep the tool/answer event stream,
// Git, real session manager, checkpoint serialization and retirement path intact.
const child: SubagentChildSessionFactory = async (input) => {
  const sessionId = 'child-' + (++counter);
  const sessionFile = path.join(input.sessionDirectory ?? dataRoot, sessionId + '.jsonl');
  await fs.mkdir(path.dirname(sessionFile), { recursive: true });
  await fs.writeFile(sessionFile, '', { flag: 'a' });
  const messages: unknown[] = [];
  let activeTools = [...input.toolNames, ...(input.collaborationTools ?? []).map(tool => tool.name)];
  let listener: ((event: unknown) => void) | null = null;
  return {
    sessionId, sessionFile, model: input.model, thinkingLevel: input.thinkingLevel,
    messages, isStreaming: false,
    sessionManager: { getSessionId: () => sessionId },
    resourceLoader: { getSkills: () => ({ skills: [] }) },
    getToolDefinition: (name: string) => input.collaborationTools?.find(tool => tool.name === name),
    getActiveToolNames: () => [...activeTools],
    setActiveToolsByName: (names: string[]) => { activeTools = [...names]; },
    subscribe(next: (event: unknown) => void) { listener = next; return () => { listener = null; }; },
    async prompt(text: string) {
      messages.push({ role: 'user', content: text });
      listener?.({ type: 'tool_execution_start', toolCallId: 'read-1', toolName: 'read', args: { path: 'src/example.ts' } });
      listener?.({ type: 'tool_execution_end', toolCallId: 'read-1', toolName: 'read', result: 'ok', isError: false });
      const message = { role: 'assistant', content: [{ type: 'text', text: 'result:' + input.teamIdentity?.path }], stopReason: 'stop' };
      messages.push(message);
      listener?.({ type: 'message_end', message });
    },
    async sendCustomMessage(content: Parameters<AgentSession['sendCustomMessage']>[0]) {
      const message = { ...content, role: 'custom' };
      messages.push(message);
      listener?.({ type: 'message_end', message });
    },
    abort: async () => {}, dispose() { listener = null; },
  } as unknown as AgentSession;
};

function rootSession() {
  const messages: unknown[] = [];
  return {
    model, thinkingLevel: 'max', messages,
    resourceLoader: { getSkills: () => ({ skills: [] }) },
    sendCustomMessage: async (message: Parameters<AgentSession['sendCustomMessage']>[0]) => { messages.push({ ...message, role: 'custom' }); },
  } as unknown as AgentSession;
}

function runtime() {
  return { getAvailable: async () => [model], getModel: () => model } as unknown as ModelRuntime;
}

async function main() {
  const strict = process.env.FATE_BENCH_MODE === 'strict';
  const skipAnswer = process.env.FATE_BENCH_DELETE === '1';
  const count = Number(process.env.FATE_BENCH_AGENTS ?? 60);
  const files = Number(process.env.FATE_BENCH_FILES ?? 9500);
  if (!Number.isInteger(count) || count < 1 || count > 60 || !Number.isInteger(files) || files < 1 || files > 9500) throw new Error('Bad profile size');
  const statsFS = await fs.statfs(dataRoot);
  if (statsFS.type !== 0x01021994) throw new Error('Use Linux tmpfs for this benchmark');
  console.log('tmpfs verified', statsFS.type);
  const repository = await fs.mkdtemp(path.join(dataRoot, 'project-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repository, encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  const body = 'a'.repeat(511) + '\n';
  const tree = Array.from({ length: files }, (_, i) => 'M 100644 :1 d' + Math.floor(i / 100) + '/file' + i + '.txt\n').join('');
  execFileSync('git', ['fast-import', '--quiet'], { cwd: repository,
    input: 'blob\nmark :1\ndata 512\n' + body + '\ncommit refs/heads/main\ncommitter QA <qa@example.invalid> 1700000000 +0000\ndata 4\nbase\n' + tree + '\ndone\n' });
  git('restore', '--source=HEAD', '--staged', '--worktree', '--', '.');
  const root = rootSession();
  const manager = SessionManager.create(repository, path.join(dataRoot, 'sessions'));
  manager.appendMessage({ role: 'user', content: 'Review the packages', timestamp: Date.now() });
  Object.assign(root, { isStreaming: false, sessionId: manager.getSessionId(), sessionManager: manager });
  const written = () => Number(/^wchar:\s+(\d+)/mu.exec(readFileSync('/proc/self/io', 'utf8'))![1]);
  let persistedWriteBytes = 0;
  let checkpointBytes = 0, checkpoints = 0;
  const coordinator = new AgentTeamCoordinator({
    resolveRoot: () => ({ projectPath: repository, session: root, permissionLevel: 'full-access' }),
    ...(strict ? { getAgentWorkspacePolicy: () => ({ preferredMode: 'worktree' as const, strict: true }) } : {}),
    emit: () => undefined,
    persist: (_id, event) => {
      ++checkpoints;
      checkpointBytes += Buffer.byteLength(JSON.stringify(event));
      const prior = written();
      persistTeamCheckpoint(manager, event);
      persistedWriteBytes += written() - prior;
    },
  }, dataRoot, child);
  const rootId = coordinator.rootNodeId(root.sessionId);
  let receipts = 0;
  const start = performance.now();
  const stats = async () => {
    const dir = path.join(repository, '.fate', 'worktrees');
    const names = await fs.readdir(dir).catch((e) => { if (e.code === 'ENOENT') return []; throw e; });
    const output = !names.length ? '' : execFileSync('find', [dir, '-type', 'f', '-printf', '%s\\n'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    const fileSizes = output.trim() ? output.trim().split('\n').map(Number) : [];
    return {
      directories: names.length,
      registered: git('worktree', 'list', '--porcelain').split('\n').filter(line => line.startsWith('worktree ')).length - 1,
      files: fileSizes.length, logicalBytes: fileSizes.reduce((a,b) => a + b, 0),
      agents: coordinator.getTeams(root.sessionId).reduce((n,t) => n + t.nodes.filter(x => x.depth > 0).length, 0),
      checkpoints, checkpointBytes, persistedWriteBytes, sessionBytes: statSync(manager.getSessionFile()!).size,
    };
  };
  for (let i = 0; i < count; ++i) {
    await coordinator.spawn(rootId, { name: 'QA ' + i, task: 'Check package ' + i, permission: i % 3 ? 'read-only' : 'edit' }, 'check' + i, runtime());
    await delay(10);
    for (const message of root.messages.slice(receipts)) {
      coordinator.observeDeliveredMessage(root.sessionId, root, message);
      ++receipts;
    }
    if ((i+1) % 10 === 0) console.log('Agents', i+1, Math.round(performance.now()-start));
  }
  const deadline = performance.now() + 5000;
  while (coordinator.hasActiveWork(root.sessionId)) {
    if (performance.now() > deadline) throw new Error('Workers did not settle');
    await delay(10);
  }
  const deliveries = coordinator.getTeams(root.sessionId).flatMap(team => team.envelopes).filter(e => e.kind === 'FINAL_ANSWER' && e.state === 'delivered').length;
  assert.deepEqual(deliveries, count);
  const launchMs = Math.round(performance.now()-start);
  const full = await stats();
  // This method is absent in the baseline. Its normal caller is the parent
  // session's successful final response after all reports have been delivered.
  const owner = coordinator as unknown as { retireFinished?: (id: string, current: () => boolean) => Promise<unknown> };
  const settledAt = performance.now();
  if (!skipAnswer) await owner.retireFinished?.(root.sessionId, () => true);
  const retireMs = Math.round(performance.now()-settledAt);
  const afterAnswer = await stats();
  const deletedAt = performance.now();
  await coordinator.deleteRootStorage(root.sessionId);
  const deleteMs = Math.round(performance.now()-deletedAt);
  const afterDeletion = await stats();
  console.log('FATE_TREE_RESULT ' + JSON.stringify({ count, files, strict, skipAnswer, deliveries, launchMs, retireMs, deleteMs, full, afterAnswer, afterDeletion }));
  if (owner.retireFinished) {
    assert.equal(full.registered, strict ? count : 0);
    if (!skipAnswer) assert.partialDeepStrictEqual(afterAnswer, { agents: 0, directories: 0, registered: 0, files: 0 });
    assert.partialDeepStrictEqual(afterDeletion, { agents: 0, directories: 0, registered: 0, files: 0 });
  }
}

try { await main(); } finally { await fs.rm(dataRoot, { recursive: true, force: true }); }
