import { expect, it, vi } from 'vitest';
import { runUpdaterSmoke } from './updaterSmoke';

it('refuses the unauthenticated installer smoke', async () => {
  const error = vi.fn();
  const exit = vi.fn();

  await runUpdaterSmoke({ error, exit });

  expect(error).toHaveBeenCalledWith('PI_DESKTOP_UPDATER_SMOKE_FAILED Installer smoke is disabled because its DMG is not authenticated.');
  expect(exit).toHaveBeenCalledWith(1);
});
