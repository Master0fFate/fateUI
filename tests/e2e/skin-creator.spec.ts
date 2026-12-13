import { expect } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { captureWindow, test } from './homeFixture';

test('a saved skin inherits the current workspace, can change the whole pulse and keeps overrides local', async ({ home }, info) => {
  const { page, app, root } = home;
  await app.evaluate(({ dialog, BrowserWindow }, folders) => {
    BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 800);
    dialog.showOpenDialog = async (parent: Electron.BaseWindow | Electron.OpenDialogOptions, options?: Electron.OpenDialogOptions) => {
      const title = (options ?? parent as Electron.OpenDialogOptions).title;
      if (title === 'Export skin into folder') return { canceled: false, filePaths: [folders.root] };
      if (title === 'Import skin folder') return { canceled: false, filePaths: [folders.pack] };
      throw new Error('Unexpected folder prompt');
    };
  }, { root, pack: path.join(root, 'quiet-orbit') });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const input = page.getByRole('textbox', { name: 'Message to Pi', exact: true });
  const geometry = () => input.evaluate((field) => {
    const box = getComputedStyle(field.closest('.execution-compose')!);
    const text = getComputedStyle(field);
    return [box.backgroundColor, box.borderRadius, text.padding, text.fontSize, text.lineHeight];
  });
  await input.fill('Keep this design');
  const standard = await geometry();
  await button('Settings').click();
  const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
  await dialog.getByRole('tab', { name: 'Skins' }).click();
  const pulse = dialog.getByRole('combobox', { name: 'Persistence pulse' });
  await expect(pulse).toContainText('Wave');
  await pulse.click();
  await page.getByRole('option', { name: 'Dither' }).click();
  const preview = dialog.locator('.skin-pulse-preview .effort-pulse');
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-persistence-pulse', 'dither');
  expect(await preview.evaluate((rail) => getComputedStyle(rail).maskImage)).toContain('repeating-conic-gradient');
  await button('Create skin from current appearance').click();
  const name = dialog.getByRole('textbox', { name: 'Skin name' });
  await name.fill('Quiet Orbit');
  await expect(dialog.getByText('quiet-orbit/skin.json', { exact: true })).toBeVisible();
  await captureWindow(home, info.outputPath('creating.png'));
  await button('Export new skin').click();
  await expect(name).toBeHidden();
  const file = path.join(root, 'quiet-orbit', 'skin.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  expect(manifest).toMatchObject({ schemaVersion: 2, id: 'quiet-orbit', appearance: { persistence: { pulse: 'dither' } } });
  // Edit the portable file as a user would. Confirm it overrides the
  // component base, survives Save, and clears when the pack is deselected.
  manifest.appearance.persistence = { pulse: 'wave', color: '#47c8ba', periodMs: 3700 };
  await writeFile(file, JSON.stringify(manifest));
  await button('Import skin folder').click();
  await button('Preview Quiet Orbit').click();
  await expect(html).toHaveAttribute('data-skin-id', 'pack:quiet-orbit');
  await expect(html).toHaveAttribute('data-persistence-pulse', 'wave');
  expect(await preview.evaluate((rail) => getComputedStyle(rail).getPropertyValue('--beam').trim())).toBe('#47c8ba');
  expect(await preview.locator('i').evaluate((beam) => getComputedStyle(beam).animationDuration)).toBe('3.7s');
  await pulse.click();
  await page.getByRole('option', { name: 'Static' }).click();
  await expect(preview).toBeHidden();
  await button('Use skin defaults').click();
  await expect(preview).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(preview).toBeHidden();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(preview).toBeVisible();
  await button('Save changes').click();
  await expect(dialog.getByRole('status')).toContainText('Settings saved');
  await button('Close settings').click();
  await expect(input).toHaveValue('Keep this design');
  await captureWindow(home, info.outputPath('applied.png'));
  expect(await geometry()).toEqual(standard);

  await page.reload();
  await expect(html).toHaveAttribute('data-skin-id', 'pack:quiet-orbit');
  expect(await html.evaluate((el) => el.style.getPropertyValue('--skin-pulse-period'))).toBe('3700ms');
  await button('Settings').click();
  await dialog.getByRole('tab', { name: 'Skins' }).click();
  await dialog.getByRole('combobox', { name: 'Interface skin' }).click();
  await page.getByRole('option', { name: /^Default/u }).click();
  await expect(html).toHaveAttribute('data-persistence-pulse', 'dither');
  expect(await html.evaluate((el) => el.style.getPropertyValue('--skin-pulse-color'))).toBe('');
});
