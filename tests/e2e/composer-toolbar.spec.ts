import { _electron as electron, expect, test } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { appSettingsSchema } from '../../src/shared/contracts/ipc';
import { evidenceOutputPath } from './evidenceOutputPath';

for (const skinId of ['default', 'dreamcore', 'm3-expressive'] as const) {
  test(`${skinId} keeps the composer actions reachable as the editor grows and panes narrow`, async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'fate-composer-toolbar-'));
    const project = path.join(root, 'project');
    const data = path.join(root, 'data');
    const compactMode = skinId === 'm3-expressive';
    await mkdir(project);
    await mkdir(data);
    await writeFile(path.join(data, 'settings.json'), JSON.stringify(appSettingsSchema.parse({
      appearance: 'dark', defaultModel: null, thinkingLevel: 'medium', confirmRiskyCommands: true,
      terminalShell: null, reduceMotion: true, skinId, compactMode, skinAppearanceOverrides: { [skinId]: { compactMode } },
      memoryLearning: { enabled: skinId === 'dreamcore', global: true, project: true },
    })));
    // The question fixture keeps a turn open throughout the resize, without racing a timed response.
    const app = await electron.launch({ args: [path.resolve('.test-dist/main/index.js')], env: {
      ...process.env, PI_DESKTOP_E2E_PROJECT: project, PI_DESKTOP_E2E_USER_DATA: path.join(root, 'profile'),
      PI_DESKTOP_E2E_QUESTIONNAIRE: '1', FATE_GUI_DATA_DIR: data, PI_OFFLINE: '1',
    } });
    try {
      const page = await app.firstWindow();
      const resize = async (width: number) => {
        await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0]!.setSize(w, 900), width);
        await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
      };
      await resize(1280);
      await page.getByRole('button', { name: /Open project/ }).first().click();
      await expect(page.locator('html')).toHaveAttribute('data-skin', skinId);
      await expect(page.locator('html')).toHaveAttribute('data-compact-mode', String(compactMode));
      const editor = page.getByLabel('Message Pi');
      const toolbar = page.locator('.composer-toolbar');
      const tools = toolbar.getByRole('button', { name: 'Open composer tools' });
      const voice = toolbar.getByRole('button', { name: 'Start voice recording' });
      const stop = toolbar.getByRole('button', { name: 'Stop Pi' });
      await expect(voice).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await voice.focus();
      await resize(980);
      await expect(tools).toBeFocused();
      await expect(voice).toHaveCount(0);
      await expect(toolbar.getByRole('button', { name: 'Improve prompt' })).toHaveCount(0);
      await tools.press('Enter');
      const menu = page.getByRole('dialog', { name: 'Composer tools' });
      await expect(menu.getByRole('button', { name: 'Start voice recording' })).toBeVisible();
      await expect(menu.getByRole('button', { name: 'Improve prompt' })).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(tools).toBeFocused();
      await expect(stop).toBeEnabled();
      const stopBox = await stop.boundingBox();
      if (skinId === 'm3-expressive') {
        await expect(stop).toHaveCSS('border-radius', '50%');
        expect(stopBox?.width).toBe(stopBox?.height);
      }
      const draft = 'Keep this draft\nwhile inspecting\nthe composer.';
      await editor.fill(draft);
      const queue = toolbar.getByRole('button', { name: 'Queue follow-up message' });
      await expect(queue).toBeEnabled();
      await expect.poll(() => queue.boundingBox()).toEqual(stopBox);
      if (skinId === 'm3-expressive') await expect(queue).toHaveCSS('border-radius', '50%');
      await expect.poll(() => toolbar.evaluate((bar) => {
        const centers = [...bar.querySelectorAll('button')].map((button) => {
          const box = button.getBoundingClientRect();
          return box.top + box.height / 2;
        });
        return { aligned: Math.max(...centers) - Math.min(...centers) < 3, overflow: bar.scrollWidth - bar.clientWidth > 1 };
      })).toEqual({ aligned: true, overflow: false });
      await page.locator('.composer').screenshot({ path: await evidenceOutputPath(`composer-${skinId}-narrow.png`) });
      await resize(600);
      await expect(editor).toBeFocused();
      await expect(editor).toHaveValue(draft);
      await expect.poll(() => editor.evaluate((input) => input.clientWidth / input.closest('.composer-toolbar')!.clientWidth)).toBeGreaterThan(0.9);
      await editor.fill('');
      await expect(stop).toBeEnabled();
      await expect(stop).toBeInViewport();
      await stop.focus();
      await resize(1680);
      await expect(stop).toBeFocused();
      await expect(stop).toBeInViewport();
      await expect(voice).toBeVisible();
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
  });
}
