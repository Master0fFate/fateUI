// Linux, Node 24, two trusted checkouts with the matching frozen dependencies.
// Every profile and worker bundle lives in a new temporary directory.
// The five crash cases terminate only the child that owns each scratch profile.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const file = fileURLToPath(import.meta.url);
const hash = text => createHash('sha256').update(text).digest('hex');

async function bundle(root, repo, name) {
  const dir = join(root, name);
  await mkdir(dir);
  await symlink(join(repo, 'node_modules'), join(dir, 'node_modules'), 'dir');
  const pkg = createRequire(join(repo, 'package.json'));
  const { build } = createRequire(pkg.resolve('vite'))('esbuild');
  // Use identical input documents on both revisions, even when the older
  // checkout predates the standalone workload.
  const source = await readFile(new URL('./storage-profile.ts', import.meta.url), 'utf8');
  const factory = source.match(/function runSnapshot\([\s\S]*?\n\}/u)?.[0];
  assert(factory);
  const outfile = join(dir, 'store.mjs');
  await build({
    platform: 'node', target: 'node24', format: 'esm', bundle: true, packages: 'external', outfile,
    stdin: {
      resolveDir: repo, loader: 'ts',
      contents: [
        "export { openFateDurableStore, durableSessionKey, durableImportDigest } from './src/core/durable/FateDurableStore';",
        "export { OwnerLock, canonicalFuturePath } from './src/core/ownership/OwnerLock';",
        'export ' + factory,
      ].join('\n'),
    },
  });
  return outfile;
}

async function acquire(app, profile) {
  const dataRoot = join(profile, 'data');
  await mkdir(dataRoot, { recursive: true, mode: 0o700 });
  const profileOwner = await app.OwnerLock.acquire(
    join(profile, 'locks'), 'profile', await app.canonicalFuturePath(dataRoot),
  );
  return { dataRoot, profileOwner };
}

const loadModule = path => import(pathToFileURL(path).href);
function sample(app, n) {
  const state = app.runSnapshot(n);
  state.persistence = true;
  state.tokensUsed = 8 * (n - 1);
  state.updatedAt = n + 10;
  state.progress.meaningfulTurnCount = n - 1;
  state.progress.artifactBaseline = {
    scope: 'inventory', facts: Array.from({ length: 12_000 }, (_, i) => String(i).padStart(86, 'w')),
  };
  return state;
}

async function writer(bundlePath, profile, revision, interrupted) {
  // Never open an existing profile as a crash-test writer, even on a direct invocation.
  assert(Number.isSafeInteger(revision) && revision > 0 && revision <= 65);
  await mkdir(profile, { mode: 0o700 });
  const app = await loadModule(bundlePath);
  const options = await acquire(app, profile);
  const store = await app.openFateDurableStore(options);
  assert.equal(store.diagnostics.journalMode, 'wal');
  assert.equal(store.diagnostics.synchronous, 2);
  const storage = store.createRunStorage();
  for (let i = 1; i <= revision; i++) await storage.save(sample(app, i), i === 1 ? null : i - 1);
  // This process owns only the scratch profile. Exit without closing SQLite or releasing the lock.
  const exitAbruptly = () => process.kill(process.pid, 'SIGKILL');
  if (interrupted) {
    await storage.save(sample(app, revision + 1), revision, {
      prepare: async () => { exitAbruptly(); }, validate: () => assert.fail(), published: () => assert.fail(),
    });
  } else {
    exitAbruptly();
  }
  assert.fail('The writer should have stopped');
}

function revisionCounts(filename) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    const rows = db.prepare(`
      SELECT kind, count(*) AS n FROM document_revisions WHERE document_id IN (
        SELECT id FROM documents WHERE kind = 'fate.state.goal'
      ) GROUP BY kind
    `).all();
    assert.equal(rows.find(r => r.kind === 'base')?.n, 1);
    return rows.find(r => r.kind === 'delta')?.n ?? 0;
  } finally { db.close(); }
}

async function recover(root, modules, id, [from, to, revision, interrupted, expected, expectedNext]) {
  const profile = join(root, 'test-' + id);
  const result = spawnSync(process.execPath, [
    file, '--disposable-writer', modules[from], profile, String(revision), interrupted ? 'pending' : 'idle',
  ], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 180_000, encoding: 'utf8' });
  if (result.error) throw result.error;
  assert.equal(result.signal, 'SIGKILL', result.stderr);
  const app = await loadModule(modules[to]);
  const options = await acquire(app, profile);
  const store = await app.openFateDurableStore(options);
  const storage = store.createRunStorage();
  const prior = await storage.load('/project', 'session');
  assert.deepEqual(prior, sample(app, revision));
  const deltas = revisionCounts(store.filename);
  assert.equal(deltas, expected);
  const next = sample(app, revision + 1);
  await storage.save(next, revision);
  const after = revisionCounts(store.filename);
  assert.equal(after, expectedNext);
  await store.close();
  const final = await app.openFateDurableStore(options);
  assert.deepEqual(await final.createRunStorage().load('/project', 'session'), next);
  await final.close();
  await options.profileOwner.release();
  return { from, to, revision, interrupted, deltas, after, quickCheck: 'ok', exact: true };
}

async function oversized(root, path) {
  const app = await loadModule(path);
  const options = await acquire(app, join(root, 'test-limit'));
  const original = app.runSnapshot();
  const brief = 'x'.repeat(200_000);
  const suffix = hash(brief).slice(0, 16);
  const briefs = Object.fromEntries(Array.from({ length: 167 }, (_, i) => [
    'brief-' + i.toString(16).padStart(16, '0') + '-' + suffix + '.txt', brief,
  ]));
  const snapshot = {
    projectPath: '/project', sessionId: 'session', goal: original, queues: [], tasks: null, briefs, archives: [],
  };
  const plan = {
    requestId: 'limit', sourceDigest: 'b'.repeat(64),
    sessions: [{ key: app.durableSessionKey('/project', 'session'), digest: app.durableImportDigest(snapshot) }],
  };
  const imported = await app.openFateDurableStore({ ...options, mode: 'import', importPlan: plan });
  await imported.importSessionSnapshot(plan.requestId, snapshot);
  await imported.finishImport({ requestId: plan.requestId, sourceDigest: plan.sourceDigest, expectedSessions: 1 });
  await imported.close();
  const store = await app.openFateDurableStore(options);
  const runs = store.createRunStorage();
  assert.deepEqual(await runs.load('/project', 'session'), original);
  const large = sample(app, 2);
  await assert.rejects(runs.save(large, 1), /Saved run document exceeds its size limit/u);
  assert.deepEqual(await runs.load('/project', 'session'), original);
  await store.close();
  const reopened = await app.openFateDurableStore(options);
  const recovered = reopened.createRunStorage();
  assert.deepEqual(await recovered.load('/project', 'session'), original);
  await recovered.save(app.runSnapshot(2), 1);
  assert.deepEqual(await recovered.load('/project', 'session'), app.runSnapshot(2));
  await reopened.close();
  await options.profileOwner.release();
  return {
    briefBytes: 167 * brief.length, rejectedStateBytes: Buffer.byteLength(JSON.stringify(large)),
    limitBytes: 32 * 1024 * 1024, previousStatePreserved: true, reopened: true, acceptedSmallerChange: true,
  };
}

async function run(before, after) {
  assert.equal(process.platform, 'linux');
  const root = await mkdtemp(join(tmpdir(), 'fate-checkpoint-recovery-'));
  try {
    const modules = {
      before: await bundle(root, resolve(before), 'before'), after: await bundle(root, resolve(after), 'after'),
    };
    const cases = [
      ['after', 'after', 64, false, 63, 0],
      ['after', 'after', 64, true, 63, 0],
      ['after', 'after', 65, false, 0, 1],
      ['before', 'after', 32, false, 31, 32],
      ['after', 'before', 64, false, 63, 0],
    ];
    const reports = [];
    for (const [id, test] of cases.entries()) {
      const record = await recover(root, modules, id, test);
      reports.push(record);
      console.error('Recovered', JSON.stringify(record));
    }
    const limit = await oversized(root, modules.after);
    console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch, cases: reports, limit }, null, 2));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--disposable-writer') {
  await writer(process.argv[3], process.argv[4], Number(process.argv[5]), process.argv[6] === 'pending');
} else {
  assert.equal(process.argv.length, 4, 'Pass the earlier and updated checkout paths.');
  await run(process.argv[2], process.argv[3]);
}
