import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

async function openInspectorFromHome(page: Page) {
  await expect(page.locator('[data-bridge-status="ready"]')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Start a new chat' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('option', { name: 'Toggle inspector', exact: true }).click();
  return page.getByRole('complementary', { name: 'Project inspector' });
}

test('real application restarts with the Resources inspector saved before discovery', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fate-startup-e2e-'));
  const launch = () => electron.launch({
    args: [`--user-data-dir=${path.join(root, 'chromium')}`, path.resolve('.'), '--new-instance'],
    env: {
      ...process.env,
      VITE_DEV_SERVER_URL: '',
      FATE_GUI_DATA_DIR: path.join(root, 'data'),
      PI_CODING_AGENT_DIR: path.join(root, 'agent'),
      PI_OFFLINE: '1',
    },
  });
  let application: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    application = await launch();
    const page = await application.firstWindow();
    const inspector = await openInspectorFromHome(page);
    await inspector.getByRole('button', { name: 'System', exact: true }).click();
    await inspector.getByRole('tab', { name: 'Resources', exact: true }).click();
    await expect(inspector.getByText('No Pi resources loaded')).toBeVisible();
    await application.close();
    application = await launch();
    const restored = await application.firstWindow();
    const errors: string[] = [];
    restored.on('pageerror', (error) => errors.push(error.message));
    const revealSavedInspector = async () => {
      const saved = await openInspectorFromHome(restored);
      await expect(saved.getByRole('tab', { name: 'Resources' })).toHaveAttribute('aria-selected', 'true');
      await expect(saved.getByText('No Pi resources loaded')).toBeVisible();
    };
    await revealSavedInspector();
    // Reload exercises the same saved layout with error capture already attached.
    await restored.reload();
    await revealSavedInspector();
    await expect(restored.locator('[data-bridge-status="ready"]')).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await application?.close();
    await rm(root, { recursive: true, force: true });
  }
});
