import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { openProfile, disposeProfiles, runSnapshot } from './storage-profile';

async function main() {
  const io = async () => {
    const raw = await fs.readFile('/proc/self/io', 'utf8');
    return { chars: Number(/^wchar: (\d+)/mu.exec(raw)![1]), disk: Number(/^write_bytes: (\d+)/mu.exec(raw)![1]) };
  };
  const repeats = 3;
  const turns = 120;
  const reports = [];
  for (let trial = 0; trial < repeats; trial++) {
    const { open } = await openProfile();
    const store = await open();
    const runStorage = store.createRunStorage();
    const state = runSnapshot();
    const brief = 'x'.repeat(100 * 1024);
    const saved = await runStorage.saveBrief(state.projectPath, state.sessionId, state.id, brief);
    state.originalBriefRef = saved.ref;
    state.originalBriefHash = saved.hash;
    state.evidence = Array.from({ length: 25 }, (_, i) => ({
      id: 'check-' + i, title: 'Build ' + i, kind: 'test', summary: String(i).padEnd(4096, '.'),
      criterionIds: [], source: 'root-tool', timestamp: 10, current: true, exitCode: 0,
    }));
    await runStorage.save(state, null);
    const before = await io();
    const start = performance.now();
    for (let tick = 1; tick <= turns; tick++) {
      const expected = state.revision++;
      state.tokensUsed += 8;
      state.updatedAt += 1000;
      state.timeline.push({ id: 'step-' + tick, type: 'continuation.settled', summary: tick.toString().padStart(8, '0'), timestamp: state.updatedAt, revision: state.revision });
      await runStorage.save(state, expected);
    }
    const elapsedMs = Math.round(performance.now() - start);
    const after = await io();
    const database = new DatabaseSync(store.filename, { readOnly: true });
    const revisions = database.prepare('SELECT kind, COUNT(*) AS n, sum(length(CAST(content AS BLOB))) AS bytes FROM document_revisions WHERE document_id IN (SELECT id FROM documents WHERE kind = ?) GROUP BY kind').all('fate.state.goal');
    database.close();
    await store.close();
    const reopened = await open();
    assert.deepEqual(await reopened.createRunStorage().load(state.projectPath, state.sessionId), state);
    await reopened.close();
    reports.push({ trial, turns, wchar: after.chars - before.chars, writeBytes: after.disk - before.disk, elapsedMs, revisions });
  }
  console.info('PERSISTENCE_STORAGE=' + JSON.stringify(reports));
}

try { await main(); } finally { await disposeProfiles(); }
