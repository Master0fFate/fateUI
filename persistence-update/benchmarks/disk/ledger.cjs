// From a Fate UI checkout with frozen dependencies. Uses only synthetic data.
'use strict';
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');

async function probe(vite) {
  const { UsageLedger } = await vite.ssrLoadModule('/src/main/pi/usage/UsageLedger.ts');
  const { MutationAttestationLedger } = await vite.ssrLoadModule(
    '/src/main/pi/provenance/MutationAttestationLedger.ts',
  );
  const { projectPathHash, buildAttestation } = await vite.ssrLoadModule(
    '/src/main/pi/provenance/attestationRecord.ts',
  );
  const root = await fs.mkdtemp(path.join(tmpdir(), 'fate-ledger-probe-'));
  const project = path.join(root, 'test');
  const hash = projectPathHash(project);
  const logs = {
    write: () => {
      throw new Error('Ledger warning');
    },
  };
  const line = (row) => JSON.stringify(row) + '\n';
  const at = Date.now();
  const cases = [
    {
      name: 'usage',
      file: path.join(root, 'usage', 'v1', hash + '.jsonl'),
      limit: 20000,
      make: (i) => ({
        at: at + i,
        sessionId: 'b45d45cf-b2c5-4486-ae89-7d7289b220fb',
        provider: 'orchard',
        model: 'spring',
        input: 800,
        output: 25,
        cacheRead: 100,
        cacheWrite: 0,
        costUsd: 0.01,
      }),
      open: () => {
        const ledger = new UsageLedger(root);
        return (x) => ledger.record(project, x);
      },
    },
    {
      name: 'attestations',
      file: path.join(root, 'attestations', hash + '.jsonl'),
      limit: 4096,
      make: (i) =>
        buildAttestation(
          {
            operation: 'write',
            projectRoot: project,
            targetPath: path.join(project, 'file.ts'),
            content: 'change ' + i,
            preHash: null,
            preState: 'missing',
            actor: { kind: 'root' },
            sessionId: 'sess-1',
            permissionLevel: 'edit',
          },
          at + i,
        ),
      open: () => {
        const ledger = new MutationAttestationLedger(logs, root);
        return (x) => ledger.record(x);
      },
    },
  ];
  try {
    for (const { file, limit, make, open, name } of cases) {
      const row = make(0);
      assert(row);
      const initial = Array.from({ length: limit }, (_, i) => line(make(i))).join('');
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      await fs.writeFile(file, initial, { mode: 0o600 });
      const record = open();
      let bytes = 0,
        writes = 0,
        replacements = 0;
      const orig = { writeFile: fs.writeFile, appendFile: fs.appendFile };
      try {
        for (const [method, write] of Object.entries(orig)) {
          fs[method] = async function (p, data, ...args) {
            await write(p, data, ...args);
            if (String(p).startsWith(file)) {
              bytes += Buffer.byteLength(data);
              writes++;
              if (method === 'writeFile') replacements++;
            }
          };
        }
        let incoming = 0;
        const measurements = [];
        for (let i = 0; i < 32; i++) {
          const next = make(limit + i);
          incoming += Buffer.byteLength(line(next));
          const start = performance.now(),
            before = bytes;
          await record(next);
          measurements.push({ bytes: bytes - before, ms: +(performance.now() - start).toFixed(2) });
        }
        const stored = (await fs.readFile(file, 'utf8'))
          .trimEnd()
          .split('\n')
          .map((s) => JSON.parse(s));
        assert(stored.length <= limit);
        assert.equal(stored.length >= 32, true);
        const key = name === 'usage' ? 'at' : 'recordedAt';
        assert.deepEqual(
          stored.slice(-32).map((r) => r[key]),
          Array.from({ length: 32 }, (_, i) => at + limit + i),
        );
        console.log(
          JSON.stringify({
            name,
            limit,
            initialBytes: Buffer.byteLength(initial),
            incoming,
            writes,
            replacements,
            bytes,
            rows: stored.length,
            measurements,
          }),
        );
      } finally {
        Object.assign(fs, orig);
      }
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}
(async () => {
  const vite = await import(
    require('node:url').pathToFileURL(createRequire(path.resolve('package.json')).resolve('vite')).href
  );
  const server = await vite.createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    await probe(server);
  } finally {
    await server.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
