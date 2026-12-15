import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { openProfile, disposeProfiles, runSnapshot } from './storage-profile';
import { durableImportDigest, durableSessionKey, type DurableSessionImport } from '../../src/core/durable/FateDurableStore';
import type { PersistenceState } from '../../src/shared/contracts/persistence';
// This exercises the production checkpoint policy unchanged on both revisions.

async function main() {
  const io = async () => {
    const s = await fs.readFile('/proc/self/io', 'utf8');
    return {
      wchar: Number(/^wchar: (\d+)/mu.exec(s)![1]),
      writeBytes: Number(/^write_bytes: (\d+)/mu.exec(s)![1]),
    };
  };
  const event = (id: number): PersistenceState['timeline'][number] => ({
    id: 'tick-' + id, type: 'continuation.settled', summary: String(id).padStart(8, '0'),
    timestamp: id, revision: id,
  });
  const evidence = (id: number): PersistenceState['evidence'][number] => ({
    id: 'fact-' + id, kind: 'file', title: 'Inspect ' + id, summary: String(id).padEnd(160, '.'),
    criterionIds: [], source: 'root-tool', timestamp: id, current: true, exitCode: 0,
  });

  for (const kind of ['short', 'history', 'inventory'] as const) {
    for (const turns of [127, 128]) {
      const { open } = await openProfile();
      const state = runSnapshot(1001);
      state.persistence = true;
      state.updatedAt = 1001;
      if (kind !== 'short') {
        state.timeline = Array.from({ length: 256 }, (_, i) => event(746 + i));
        state.evidence = Array.from({ length: 256 }, (_, i) => evidence(746 + i));
      }
      if (kind === 'inventory') {
        state.progress.artifactBaseline = {
          scope: 'inventory', facts: Array.from({ length: 12_000 }, (_, i) => String(i).padStart(86, 'w')),
        };
      }

      const source: DurableSessionImport = {
        projectPath: state.projectPath, sessionId: state.sessionId,
        tasks: null, queues: [], briefs: {}, archives: [], goal: state,
        goalEvents: Array.from({ length: kind === 'short' ? 1 : 1000 }, (_, i) => ({
          goalId: state.id, revision: state.revision - i, timestamp: state.updatedAt - i,
          status: state.status, phase: state.phase,
        })).reverse(),
      };
      const plan = {
        requestId: 'history', sourceDigest: 'a'.repeat(64),
        sessions: [{ key: durableSessionKey(state.projectPath, state.sessionId), digest: durableImportDigest(source) }],
      };
      const seed = await open({ mode: 'import', importPlan: plan });
      await seed.importSessionSnapshot(plan.requestId, source);
      await seed.finishImport({ requestId: plan.requestId, sourceDigest: plan.sourceDigest, expectedSessions: 1 });
      await seed.close();

      const store = await open();
      const storage = store.createRunStorage();
      assert.deepEqual(await storage.load(state.projectPath, state.sessionId), state);
      const before = await io();
      const timings = [];
      const cpu = process.cpuUsage();
      const start = performance.now();
      for (let step = 0; step < turns; step++) {
        const previous = state.revision++;
        state.updatedAt++;
        state.progress.meaningfulTurnCount++;
        state.tokensUsed += 8;
        if (kind !== 'short') {
          state.timeline.shift();
          state.timeline.push(event(state.revision));
          state.evidence.shift();
          state.evidence.push(evidence(state.revision));
        }
        const t = performance.now();
        await storage.save(state, previous);
        timings.push(performance.now() - t);
      }
      const elapsedMs = performance.now() - start;
      const cost = process.cpuUsage(cpu);
      const after = await io();

      const db = new DatabaseSync(store.filename, { readOnly: true });
      const revisions = (() => {
        try {
          return db.prepare(`
            SELECT kind, count(*) AS n, sum(length(CAST(content AS BLOB))) AS bytes,
                   max(length(CAST(content AS BLOB))) AS peak
            FROM document_revisions WHERE document_id IN (
              SELECT id FROM documents WHERE kind = 'fate.state.goal'
            ) GROUP BY kind
          `).all();
        } finally { db.close(); }
      })();
      assert.equal(revisions.find(row => row.kind === 'base')?.n, 1);
      await store.close();

      const reopen = [];
      for (let attempt = 0; attempt < 3; attempt++) {
        const next = await open();
        const sample = performance.now();
        const readCpu = process.cpuUsage();
        const loaded = await next.createRunStorage().load(state.projectPath, state.sessionId);
        const readCost = process.cpuUsage(readCpu);
        reopen.push({ elapsedMs: performance.now() - sample, cpuUs: readCost.user + readCost.system });
        assert.deepEqual(loaded, state);
        await next.close();
      }
      console.info('ROLLING_SAVES=' + JSON.stringify({
        kind, turns, elapsedMs, cpuUs: cost.user + cost.system,
        wchar: after.wchar - before.wchar, writeBytes: after.writeBytes - before.writeBytes,
        timingsMs: timings.map(ms => Number(ms.toFixed(3))), revisions, reopen,
      }));
    }
  }
}

try { await main(); } finally { await disposeProfiles(); }
