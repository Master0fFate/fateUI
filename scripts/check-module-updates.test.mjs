import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkModuleUpdates } from './check-module-updates.mjs';

describe('dependency checks', () => {
  let cwd, cache, lock, warn, log;
  beforeEach(async () => {
    cwd = await mkdtemp(path.join(tmpdir(), 'fate-deps-'));
    lock = path.join(cwd, 'pnpm-lock.yaml');
    cache = path.join(cwd, 'node_modules/.cache/fate-ui/module-updates.json');
    await writeFile(lock, 'fixture');
    await utimes(lock, 1, 1);
    vi.stubEnv('PI_OFFLINE', '0');
    vi.stubEnv('npm_config_offline', 'false');
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await rm(cwd, { force: true, recursive: true });
  });

  it.each([
    [1, ''], [1, '{}'], ['ETIMEDOUT', '{}'], ['ENOENT', ''], [0, 'not json'],
    [0, 'null'], [0, '[]'], [0, '{"error":{"code":"OFFLINE"}}'],
  ])('does not cache failed or unreadable checks as current (%s, %s)', async (code, stdout) => {
    const check = async () => ({ code, stdout });
    expect(await checkModuleUpdates({ cwd, force: true, check })).toBe(false);
    expect(log).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not verify'));
    await expect(readFile(cache)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('caches a successful result until the lockfile changes and respects explicit checks', async () => {
    const check = vi.fn(async () => ({ code: 0, stdout: '{}' }));
    expect(await checkModuleUpdates({ cwd, check })).toBe(true);
    await checkModuleUpdates({ cwd, check });
    expect(check).toHaveBeenCalledTimes(1);
    await checkModuleUpdates({ cwd, check, force: true });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('are current'));
    expect(check).toHaveBeenCalledTimes(2);
    const future = new Date(Date.now() + 10_000);
    await utimes(lock, future, future);
    await checkModuleUpdates({ cwd, check });
    expect(check).toHaveBeenCalledTimes(3);
  });

  it('reports an actual pnpm update list even when the cache is unwritable', async () => {
    const check = async () => ({ code: 1, stdout: '{"sdk":{"current":"1.0.0","latest":"1.0.1"}}' });
    await mkdir(path.join(cwd, 'node_modules'));
    await writeFile(path.join(cwd, 'node_modules/.cache'), 'file occupies cache path');
    expect(await checkModuleUpdates({ cwd, check, force: true })).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('1.0.0 → 1.0.1'));
  });

  it('skips the background request in an offline development session', async () => {
    vi.stubEnv('PI_OFFLINE', '1');
    const check = vi.fn();
    expect(await checkModuleUpdates({ cwd, check })).toBe(true);
    expect(check).not.toHaveBeenCalled();
  });
});
