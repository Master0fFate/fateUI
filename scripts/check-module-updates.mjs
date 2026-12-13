import { execFile } from 'node:child_process';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const maxAgeMs = 24 * 60 * 60 * 1_000;

function outdated(cwd) {
  return new Promise((resolve) => {
    execFile('pnpm', ['outdated', '--format', 'json'], {
      cwd, timeout: 20_000, encoding: 'utf8', windowsHide: true, shell: process.platform === 'win32',
    }, (error, stdout) => resolve({ code: error ? error.code : 0, stdout }));
  });
}

function parseUpdates({ code, stdout }) {
  // pnpm can return 1 for an update list. A failed/empty check is never
  // evidence that the project is current.
  const result = JSON.parse(stdout);
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
  const entries = Object.values(result);
  if (code !== 0 && !(code === 1 && entries.length)) return null;
  if (entries.some((info) => !info || typeof info !== 'object'
    || typeof (info.latest ?? info.wanted) !== 'string')) return null;
  return result;
}

export async function checkModuleUpdates({ cwd = process.cwd(), force = false, check = outdated } = {}) {
  const cacheFile = path.join(cwd, 'node_modules/.cache/fate-ui/module-updates.json');
  if (!force) {
    if (process.env.PI_OFFLINE === '1' || process.env.npm_config_offline === 'true') return true;
    try {
      const { checkedAt } = JSON.parse(await readFile(cacheFile, 'utf8'));
      const { mtimeMs } = await stat(path.join(cwd, 'pnpm-lock.yaml'));
      const age = Date.now() - checkedAt;
      if (checkedAt >= mtimeMs && age >= 0 && age < maxAgeMs) return true;
    } catch { /* Missing or stale cache. */ }
  }

  let updates;
  try { updates = parseUpdates(await check(cwd)); } catch { /* Report a failed check below. */ }
  if (!updates) {
    console.warn('[updates] Could not verify dependency versions. Retry with pnpm deps:check.');
    return false;
  }
  try {
    await mkdir(path.dirname(cacheFile), { recursive: true });
    await writeFile(cacheFile, JSON.stringify({ checkedAt: Date.now(), updates }, null, 2));
  } catch { /* A read-only cache must not prevent development. */ }

  const entries = Object.entries(updates);
  if (!entries.length) {
    if (force) console.log('[updates] Direct dependencies are current.');
  } else {
    console.warn(`[updates] ${entries.length} direct ${entries.length === 1 ? 'dependency has' : 'dependencies have'} newer releases.${force ? '' : ' Run pnpm deps:check for details.'}`);
    if (force) for (const [name, info] of entries) {
      console.warn(`  ${name}  ${info.current ?? '?'} → ${info.latest ?? info.wanted}`);
    }
  }
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const force = process.argv.includes('--force');
  if (!await checkModuleUpdates({ force }) && force) process.exitCode = 1;
}
