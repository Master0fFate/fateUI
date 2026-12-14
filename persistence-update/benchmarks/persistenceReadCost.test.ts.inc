// Copy to tests/v2/persistenceReadCost.test.ts, then see the accompanying report.
import { expect, it } from 'vitest';
import { PersistenceCoordinator, type PersistenceCoordinatorHost, type PersistenceRuntimeSnapshot } from '../../src/main/pi/persistence/PersistenceCoordinator';
import { persistenceView, type PersistenceView } from '../../src/shared/contracts/persistence';

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
const median = (samples: number[]) => [...samples].sort((a,b) => a-b)[Math.floor(samples.length/2)]!;
it('compares full snapshots with live Persistence updates on matching run state', async () => {
  const results = [];
  for (const count of [0, 100, 12_000]) {
    const context: PersistenceRuntimeSnapshot = {
      projectPath: '/project', sessionId: 'session-1', projectTrusted: true, permissionLevel: 'edit',
      idle: true, streaming: false, queuedUserMessages: 0, tokensUsed: 100, activeChildren: 0, activeWorkflows: 0, children: [],
    };
    const host: PersistenceCoordinatorHost = {
      runtime: () => ({ ...context }), continueRun: async () => {}, abortRun: async () => {},
      verifyRun: async () => { throw new Error('Unexpected verification during read benchmark'); },
      persistSessionEvent: async () => {}, emit: () => {},
    };
    const paths = Array.from({ length: count }, (_, i) => 'report-' + i + '.md');
    const capture = async () => ({
      repository: true, fingerprint: 'initial', artifactScope: 'git' as const, paths, changedFileCount: paths.length,
      fileFacts: new Map(paths.map((file) => [file, { value: 'unchanged', regular: true }])),
    });
    const engine = new PersistenceCoordinator(host, undefined, { capture } as never);
    await engine.create({ objective: 'Check the reports', verificationLevel: 'normal', agentStrategy: 'auto',
      tokenLimit: null, timeLimitMs: null }, context.sessionId, { assertCurrent() {}, start: async () => true });
    const full = () => engine.get(context.projectPath, context.sessionId)!;
    const live = () => persistenceView(engine.summary(context.projectPath, context.sessionId)!);
    const state = full();
    expect(state.progress.artifactBaseline?.facts).toHaveLength(count);
    expect(live()).toEqual(persistenceView(state));
    // Both paths read the same fields. No serialization, disk I/O, tool execution or model call is timed.
    let checksum = 0;
    const batch = (read: () => PersistenceView, iterations: number) => {
      const cpu = process.cpuUsage();
      const started = performance.now();
      for (let i=0; i<iterations; i++) {
        const entry = read();
        checksum += entry.status.length + entry.revision + entry.id.length + entry.projectPath.length + entry.sessionId.length;
      }
      const wall = (performance.now() - started) * 1000;
      const cost = process.cpuUsage(cpu);
      return { us: wall / iterations, cpuUs: (cost.user + cost.system) / iterations };
    };
    const previousReads = count > 1_000 ? 64 : 3_000, liveReads = 70_000;
    batch(full, Math.min(100, previousReads));
    batch(live, liveReads);
    const before = [], after = [];
    for (let pass=0; pass<11; pass++) {
      if (pass%2===0) before.push(batch(full, previousReads));
      after.push(batch(live, liveReads));
      if (pass%2===1) before.push(batch(full, previousReads));
    }
    expect(full()).toEqual(state);
    expect(checksum).toBeGreaterThan(0);
    results.push({ count, previousReads, liveReads, before, after, beforeBytes: bytes(state), afterBytes: bytes(live()),
      medianBeforeUs: median(before.map(v => v.us)), medianAfterUs: median(after.map(v => v.us)),
      medianBeforeCpuUs: median(before.map(v => v.cpuUs)), medianAfterCpuUs: median(after.map(v => v.cpuUs)) });
  }
  console.log('PERSISTENCE_READS_JSON ' + JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, results }));
}, 90_000);
