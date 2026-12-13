import { SessionManager } from '@earendil-works/pi-coding-agent';
import { readFileSync, statSync } from 'node:fs';
import { persistTeamCheckpoint } from './TeamCheckpoints';

// Append to a disposable copy of AgentTeamCoordinator.test.ts to reuse its
// Pi adapter and lifecycle fixtures. All Git operations use a fresh repo.
it('profiles a 60-agent checkout lifecycle', async () => {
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
  }, dataRoot);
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
    await settle();
    for (const message of root.messages.slice(receipts)) {
      coordinator.observeDeliveredMessage(root.sessionId, root, message);
      ++receipts;
    }
    if ((i+1) % 10 === 0) console.log('Agents', i+1, Math.round(performance.now()-start));
  }
  await vi.waitFor(() => expect(coordinator.hasActiveWork(root.sessionId)).toBe(false), { timeout: 5000 });
  const deliveries = coordinator.getTeams(root.sessionId).flatMap(team => team.envelopes).filter(e => e.kind === 'FINAL_ANSWER' && e.state === 'delivered').length;
  expect(deliveries).toEqual(count);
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
    expect(full.registered).toBe(strict ? count : 0);
    if (!skipAnswer) expect(afterAnswer).toMatchObject({ agents: 0, directories: 0, registered: 0, files: 0 });
    expect(afterDeletion).toMatchObject({ agents: 0, directories: 0, registered: 0, files: 0 });
  }
}, 1_200_000);
