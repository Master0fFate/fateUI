import { _electron as electron, expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { appSettingsSchema } from '../../src/shared/contracts/ipc';
import { evidenceOutputPath } from './evidenceOutputPath';

async function railMetrics(page: Page) {
  return page.evaluate(() => {
    const selectors = ['[aria-label="Queued messages"] .queued-message', '.goalmax-rail', '.goalmax-task-strip', '.goalmax-saved-instructions'];
    return selectors.map((selector) => {
      const element = document.querySelector<HTMLElement>(selector)!;
      const label = element.querySelector<HTMLElement>('.queued-message-preview, .goalmax-rail-objective strong, .goalmax-task-strip-copy strong, .composer-rail-copy')!;
      const mark = element.querySelector<HTMLElement>('.composer-rail-mark .terminal-symbol, .goalmax-task-strip-mark .terminal-symbol');
      return { selector, height: element.getBoundingClientRect().height, font: getComputedStyle(label).fontSize, markFont: mark ? getComputedStyle(mark).fontSize : null, overflow: element.scrollWidth - element.clientWidth };
    });
  });
}

for (const skin of ['default', 'dreamcore'] as const) {
  test(`${skin} keeps confirmations, folder actions and composer rails coherent`, async () => {
    test.setTimeout(90_000);
    const directory = await mkdtemp(path.join(tmpdir(), 'fate-control-cohesion-'));
    const project = path.join(directory, 'project-with-a-long-folder-name');
    const data = path.join(directory, 'data');
    await mkdir(project); await mkdir(data);
    await writeFile(path.join(project, 'README.md'), '# Control cohesion fixture\n');
    await writeFile(path.join(data, 'settings.json'), JSON.stringify(appSettingsSchema.parse({
      appearance: 'dark', defaultModel: 'test/deterministic', thinkingLevel: 'medium', confirmRiskyCommands: true,
      terminalShell: null, reduceMotion: true, skinId: skin, themeId: skin === 'dreamcore' ? 'monochrome' : 'midnight',
    })));
    const app = await electron.launch({ args: [path.resolve('.test-dist/main/index.js')], env: { ...process.env, PI_DESKTOP_E2E_PROJECT: project, PI_DESKTOP_E2E_USER_DATA: path.join(directory, 'profile'), FATE_GUI_DATA_DIR: data, PI_OFFLINE: '1' } });
    try {
      const page = await app.firstWindow();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1280, 800));
      await page.getByRole('button', { name: /Open project/ }).first().click();
      await page.getByLabel('Message Pi').waitFor();
      await page.evaluate(() => window.piDesktop.createGoalMax({ objective: 'Keep every composer control aligned', verificationLevel: 'normal', agentStrategy: 'auto', tokenLimit: null, timeLimitMs: null }));
      await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getRuntimeState()).streaming)).toBe(false);
      await page.evaluate(() => window.piDesktop.prompt({ text: '__FATE_COMPOSER_RAILS__', behavior: 'prompt' }));
      await expect(page.getByRole('region', { name: 'Queued messages', exact: true }).locator('.queued-message')).toHaveCount(2);

      for (const compact of [false, true]) {
        if (compact) {
          await page.getByRole('button', { name: 'Settings', exact: true }).click();
          const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
          await settings.getByRole('tab', { name: /^General$/ }).click();
          await settings.getByRole('checkbox', { name: /^Compact mode/ }).check();
          await settings.getByRole('button', { name: 'Save changes' }).click();
          await settings.getByRole('button', { name: 'Close settings' }).click();
        }
        for (const width of [1280, 900]) {
          await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setSize(width, width === 900 ? 700 : 800), width);
          await expect.poll(async () => (await railMetrics(page)).map(({ height }) => height)).toEqual([compact ? 28 : 32, compact ? 28 : 32, compact ? 28 : 32, compact ? 28 : 32]);
          const metrics = await railMetrics(page);
          expect(new Set(metrics.map(({ font }) => font))).toEqual(new Set(['11px']));
          expect(metrics.every(({ overflow }) => overflow <= 1)).toBe(true);
          if (skin === 'default') {
            const surfaces = page.locator('.composer-rails :is(.queued-message, .goalmax-rail, .goalmax-task-strip, .goalmax-saved-instructions), .composer .send-button[data-mode="stop"]').filter({ visible: true });
            await expect(surfaces).toHaveCount(6);
            expect.soft(await surfaces.evaluateAll((elements) => [...new Set(elements.map((element) => getComputedStyle(element).backgroundColor))]))
              .toEqual(['rgba(0, 0, 0, 0)']);
            expect.soft(await page.getByLabel('Search sessions').evaluate((input) => {
              const style = getComputedStyle(input);
              const context = document.createElement('canvas').getContext('2d')!;
              context.font = style.font;
              return context.measureText(input.getAttribute('placeholder') ?? '').width <= input.clientWidth;
            })).toBe(true);
          } else {
            expect(metrics.every(({ markFont }) => markFont === '11px')).toBe(true);
            await expect(page.locator('.goalmax-task-strip')).toHaveCSS('border-radius', '0px');
          }
          await page.screenshot({ path: await evidenceOutputPath(`controls-${skin}-${compact ? 'compact' : 'normal'}-${width}.png`), animations: 'disabled' });
        }
        if (skin === 'default') {
          const zoom = (amount: number) => app.evaluate(({ BrowserWindow }, factor) => {
            const window = BrowserWindow.getAllWindows()[0]!;
            window.setContentSize(factor === 2 ? 640 : 900, factor === 2 ? 760 : 700);
            window.webContents.setZoomFactor(factor);
          }, amount);
          await zoom(2);
          await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(320);
          const thread = page.locator('.conversation-virtuoso');
          const editor = page.locator('#pi-composer');
          const capture = async (label: string) => {
            await page.evaluate(() => new Promise<void>((ready) => requestAnimationFrame(() => requestAnimationFrame(() => ready()))));
            const image = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.capturePage()).toPNG().toString('base64'));
            await writeFile(await evidenceOutputPath(`controls-${compact ? 'compact' : 'regular'}-${label}.png`), Buffer.from(image, 'base64'));
          };
          await expect.soft.poll(() => thread.evaluate((e) => e.clientHeight), { timeout: 1_000 }).toBeGreaterThan(60);
          await capture('zoom');
          const expand = page.getByRole('button', { name: 'Expand all reasoning and tools' });
          const details = page.getByRole('button', { name: 'Show 3 extension details' });
          await expect.soft(expand).toHaveText('', { timeout: 500 });
          await expect.soft(details).toHaveText('3', { timeout: 500 });
          await expect.soft(details).toBeInViewport({ ratio: 0.99, timeout: 500 });
          const layout = await page.locator('.workspace-status-row').evaluate((row) => {
            const parent = row.getBoundingClientRect();
            return [...row.querySelectorAll('button')].map((control) => {
              const rect = control.getBoundingClientRect();
              return rect.width >= 24 && rect.height >= 24 && rect.left >= parent.left && rect.right <= parent.right + 1;
            });
          });
          expect.soft(layout).toEqual([true, true]);
          const extension = page.locator('.extension-status-primary');
          await expect.soft.poll(() => extension.evaluate((line) => line.scrollWidth - line.clientWidth), { timeout: 500 }).toBeLessThanOrEqual(1);
          await details.focus();
          await details.press('Enter');
          await expect(page.getByRole('dialog', { name: 'Extension details' })).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(details).toBeFocused();
          await expect(page.locator('.composer .send-button[data-mode="stop"]')).toBeInViewport({ ratio: 0.99 });
          await editor.fill('Review the schedule\n'.repeat(12));
          await editor.press('ControlOrMeta+f');
          const search = page.getByRole('searchbox', { name: 'Find in chat' });
          await expect(search).toBeFocused();
          await expect.soft.poll(() => thread.evaluate((e) => e.clientHeight), { timeout: 1_000 }).toBeGreaterThan(60);
          await capture('zoom-search');
          await expect(page.locator('.composer-rails .composer-rail-header')).toBeInViewport({ ratio: 0.9 });
          await expect(page.locator('.composer .send-button')).toBeInViewport({ ratio: 0.99 });
          await search.press('Escape');
          await expect(editor).toBeFocused();
          await editor.fill('/');
          const suggestions = page.locator('.slash-suggestions[role="listbox"]');
          await expect(suggestions).toBeVisible();
          await capture('zoom-commands');
          await expect.soft(suggestions).toBeInViewport({ ratio: 0.99, timeout: 750 });
          await expect.soft(suggestions.getByRole('option').first()).toBeInViewport({ ratio: 0.95, timeout: 750 });
          const firstCommand = suggestions.getByRole('option').first();
          const nextCommand = suggestions.getByRole('option').nth(1);
          await expect.soft(suggestions.getByRole('option').last()).toBeInViewport({ ratio: 0.99, timeout: 500 });
          expect.soft(await suggestions.getByRole('option').evaluateAll((buttons) =>
            Math.min(...buttons.map((button) => button.getBoundingClientRect().height)))).toBeGreaterThanOrEqual(24);
          const startingBounds = await nextCommand.boundingBox();
          await nextCommand.hover();
          await expect(nextCommand).toHaveAttribute('aria-selected', 'true');
          const afterHover = await nextCommand.boundingBox();
          expect.soft(Math.abs(afterHover!.y - startingBounds!.y)).toBeLessThan(2);
          expect.soft(Math.abs(afterHover!.height - startingBounds!.height)).toBeLessThan(2);
          await firstCommand.hover();
          await expect(firstCommand).toHaveAttribute('aria-selected', 'true');
          await page.mouse.move(1, 1);
          const current = suggestions.locator('[aria-selected="true"]');
          const preview = suggestions.locator('.slash-command-preview');
          await expect(suggestions.getByRole('option', { name: /goalmax/iu })).toHaveCount(0);
          await expect(current).toContainText('parallax');
          await expect(preview).toContainText('Parallax engineering');
          await expect(current).toHaveAccessibleDescription(/Parallax engineering/u);
          const legible = () => preview.evaluate((label) =>
            label.clientWidth > 0 && label.scrollWidth <= label.clientWidth + 1 && label.scrollHeight <= label.clientHeight + 1);
          await expect.soft.poll(legible, { timeout: 500 }).toBe(true);
          await editor.press('ArrowDown');
          await expect(current).toContainText('vibesecurity');
          await expect(preview).toContainText('Defensive, evidence-first');
          await expect(current).toHaveAccessibleDescription(/Defensive, evidence-first/u);
          await expect.soft.poll(legible, { timeout: 500 }).toBe(true);
          await editor.press('ArrowDown');
          await expect(current).toContainText('review');
          await expect.soft(current).toBeInViewport({ ratio: 0.99, timeout: 750 });
          await expect(editor).toHaveValue('/');
          await editor.press('Escape');
          await expect(suggestions).toHaveCount(0);
          await editor.fill('');
          await page.getByRole('button', { name: 'Expand task list' }).click({ timeout: 2_500 });
          await expect(page.getByRole('list', { name: 'Task status' })).toBeInViewport();
          await capture('zoom-tasks');
          await page.getByRole('button', { name: 'Collapse task list' }).click();
          await zoom(1);
        }
        await page.getByRole('button', { name: 'Expand task list' }).click();
        await expect(page.getByRole('list', { name: 'Task status' })).toContainText('The detail remains readable');
        await page.getByText('Saved goal instructions · 1').click();
        await expect(page.getByRole('region', { name: 'Saved goal instructions' })).toContainText('Keep the recovery path documented.');
        await expect(page.locator('.composer-rails')).toHaveJSProperty('scrollWidth', await page.locator('.composer-rails').evaluate((element) => element.clientWidth));
        await page.screenshot({ path: await evidenceOutputPath(`controls-${skin}-${compact ? 'compact' : 'normal'}-expanded.png`), animations: 'disabled' });
        await page.getByRole('button', { name: 'Collapse task list' }).click();
        await page.getByText('Saved goal instructions · 1').click();
      }

      const folderTrigger = page.getByRole('button', { name: 'Actions for project-with-a-long-folder-name', exact: true });
      await folderTrigger.click();
      const menu = page.getByRole('menu', { name: 'Actions for project-with-a-long-folder-name', exact: true });
      await expect(menu).toBeVisible();
      await expect(page.getByRole('menuitem', { name: 'Open this folder' })).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(page.getByRole('menuitem', { name: 'Reveal in file manager' })).toBeFocused();
      if (skin === 'dreamcore') {
        await expect(menu).toHaveCSS('border-radius', '0px');
        await expect(menu).toHaveCSS('box-shadow', 'none');
        expect(await menu.evaluate((element) => getComputedStyle(element).fontFamily)).toContain('JetBrains Mono');
        await expect(folderTrigger).toHaveText('[...]');
      }
      await page.screenshot({ path: await evidenceOutputPath(`folder-actions-${skin}.png`), animations: 'disabled' });
      await page.getByRole('menuitem', { name: 'Delete all sessions' }).click();
      const folderConfirm = page.getByRole('alertdialog', { name: 'Delete sessions from project-with-a-long-folder-name?' });
      await expect(folderConfirm).toBeVisible();
      await expect(menu).toHaveCount(0);
      await expect(folderConfirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await folderConfirm.getByRole('button', { name: 'Cancel' }).click();
      await expect(folderTrigger).toBeFocused();

      await page.getByRole('button', { name: /^Run/ }).click();
      await page.getByRole('tab', { name: /^Subagent sessions/ }).click();
      const teams = page.getByText('Teams', { exact: true });
      await teams.click();
      const overview = teams.locator('..');
      await expect(overview.locator('.agent-team-manager-state')).toBeVisible();
      await expect(overview.getByRole('button')).toHaveCount(0);
      expect(await overview.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
  });
}
