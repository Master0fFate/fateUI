import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  process.stdout.write('Usage: node scripts/profile-v2-transport.mjs [--runs 1..5]\nMeasures isolated loopback sockets and an owned native shell. Requires node-pty. No provider, desktop or SSH connection.\n');
} else {
  const runs = args.length === 0 ? 3 : args.length === 2 && args[0] === '--runs' && /^[1-5]$/u.test(args[1]) ? Number(args[1]) : null;
  if (runs === null) throw new Error('Expected --runs followed by an integer from 1 through 5.');
  const observations = [];
  const receipts = [];
  for (let run = 1; run <= runs; run++) {
    const command = [path.join(root, 'scripts/run-network-tests.mjs'), 'tests/network/realTransportLoad.spec.ts'];
    const startedAt = new Date().toISOString();
    const child = spawn(process.execPath, command, { cwd: root, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    process.stderr.write(`Transport fixture ${run}/${runs}, owned PID ${child.pid ?? 'not-started'}\n`);
    let stdout = '', stderr = '', overflow = false;
    const capture = (which, chunk) => {
      if (overflow) return;
      const text = chunk.toString('utf8');
      if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) + Buffer.byteLength(text) > 4 * 1024 * 1024) {
        overflow = true; child.kill('SIGTERM'); return;
      }
      if (which === 'stdout') stdout += text; else stderr += text;
    };
    child.stdout.on('data', (chunk) => capture('stdout', chunk));
    child.stderr.on('data', (chunk) => capture('stderr', chunk));
    const forward = (signal) => child.kill(signal);
    const interrupt = () => forward('SIGINT'), terminate = () => forward('SIGTERM');
    process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
    let result;
    try { result = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })); }); }
    finally { process.off('SIGINT', interrupt); process.off('SIGTERM', terminate); }
    receipts.push({ run, command: [process.execPath, ...command], startedAt, finishedAt: new Date().toISOString(), pid: child.pid, ...result });
    if (overflow || result.code !== 0 || result.signal !== null) {
      process.stderr.write(stdout + stderr);
      process.stdout.write(JSON.stringify({ status: 'failed', receipts, completedObservations: observations, overflow }, null, 2) + '\n');
      process.exitCode = 1;
      break;
    }
    const found = [...stdout.matchAll(/FATE_REAL_TRANSPORT_PROFILE (\{[^\n]*\})/gu)].map((match) => JSON.parse(match[1]));
    if (found.length !== 2 || found.map((item) => item.mode).sort().join(',') !== 'disabled,load'
      || found.some((item) => !item.ok || !item.cleanupConfirmed || !Number.isFinite(item.workerProcessElapsedMs) || item.workerProcessElapsedMs <= 0)) {
      throw new Error('Expected both real transport receipts with verified native shutdown.');
    }
    observations.push(...found.map((item) => ({ run, ...item })));
  }
  if (!process.exitCode) {
    const ranges = Object.fromEntries(['disabled', 'load'].map((name) => {
      const samples = observations.filter((item) => item.mode === name).map((item) => item.workerProcessElapsedMs).sort((a, b) => a - b);
      return [name, { samples: samples.length, minimumMs: samples[0], medianMs: samples[Math.floor(samples.length / 2)], maximumMs: samples.at(-1) }];
    }));
    process.stdout.write(JSON.stringify({ status: 'passed', fixtureVersion: 2,
      environment: { node: process.version, platform: process.platform, architecture: process.arch, cpus: os.cpus().length,
        cpuModel: os.cpus()[0]?.model ?? 'unknown', memoryBytes: os.totalmem() }, receipts, observations, ranges,
      limitations: ['Local real socket traffic and native shell only. The worker time includes startup and teardown.',
        'The load window is fixed. Compare native observations and socket metrics as well as end-to-end duration.',
        'Timing samples are descriptive on this machine and are not a cross-product performance comparison.'] }, null, 2) + '\n');
  }
}
