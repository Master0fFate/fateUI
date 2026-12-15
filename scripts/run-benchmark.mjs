import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';
import { runIsolated } from './isolated-environment.mjs';

// Compile outside the timed interval. Each workload owns a disposable output
// directory, so a failed benchmark cannot overwrite another build or spec.
const workloads = new Set(['agent-worktrees', 'checkpoints', 'models-dev', 'persistence', 'persistence-reads', 'pi-catalog', 'subagents']);
const [name, ...extra] = process.argv.slice(2);
if (!workloads.has(name) || extra.length) throw new Error('Choose a workload from ' + [...workloads].join(', '));
const root = path.resolve(import.meta.dirname, '..');
// The storage script can measure an older trusted checkout with this same
// input. Put the output in that tree so packages resolve from its lockfile.
const selected = ['checkpoints', 'persistence', 'persistence-reads'].includes(name) ? process.cwd() : root;
const base = path.join(selected, '.test-dist');
await mkdir(base, { recursive: true });
const outDir = await mkdtemp(path.join(base, 'benchmark-'));
try {
  await build({
    root: selected, configFile: false, envFile: false, logLevel: 'error',
    resolve: selected === root ? {} : {
      alias: [{ find: /^\.\.\/\.\.\/src\//u, replacement: path.join(selected, 'src') + path.sep }],
    },
    build: {
      target: 'node24', minify: false, outDir,
      lib: {
        entry: path.join(root, 'persistence-update/benchmarks', name + '.ts'),
        formats: ['es'], fileName: () => 'workload.mjs',
      },
      rolldownOptions: { external: (id) => !id.startsWith('.') && !path.isAbsolute(id) && !id.startsWith('\0') },
    },
  });
  const entry = path.join(outDir, 'workload.mjs');
  if (name === 'models-dev' || name === 'pi-catalog' || name === 'agent-worktrees') {
    // Public catalog probes use their own disposable profiles. The worktree
    // launcher supplies a private RAM-backed Git checkout and file budgets.
    await import(pathToFileURL(entry).href);
  } else {
    process.exitCode = await runIsolated([entry]);
  }
} finally {
  await rm(outDir, { recursive: true, force: true, maxRetries: 3 });
}
