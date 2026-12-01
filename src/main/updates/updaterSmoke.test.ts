import { expect, it, vi } from 'vitest';
import { runUpdaterSmoke } from './updaterSmoke';

it('requires the real updater bridge to refuse an unstaged install', async () => {
  const idle = { status: 'idle' as const, revision: 0 };
  const install = vi.fn(async () => idle);
  await expect(runUpdaterSmoke(async () => idle, install)).resolves.toBeUndefined();
  expect(install).toHaveBeenCalledOnce();
  await expect(runUpdaterSmoke(async () => idle, async () => ({ status: 'ready', revision: 1 }))).rejects.toThrow();
});
