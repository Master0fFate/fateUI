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
  const designer = page.getByRole('dialog', { name: 'New skin' });
  const name = designer.getByRole('textbox', { name: 'Skin name' });
  await name.fill('Quiet Orbit');
  await expect(designer.getByText('quiet-orbit/skin.json', { exact: true })).toBeVisible();
  await captureWindow(home, info.outputPath('creating.png'));
  await button('Export new skin').click();
  await expect(name).toBeHidden();
  const file = path.join(root, 'quiet-orbit', 'skin.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  expect(manifest).toMatchObject({ schemaVersion: 2, id: 'quiet-orbit', appearance: { persistence: { pulse: 'dither' } } });
  // Edit the portable file as a user would. Confirm it overrides the
  // component base, survives Save, and clears when the pack is deselected.
  manifest.appearance.persistence = { pulse: 'wave', color: '#47c8ba', periodMs: 3700 };
  manifest.appearance.promptWheel = { color: '#b5c5c6', spacing: 20, thickness: 1 };
  manifest.appearance.transcriptFade = 0.18;
  const wheelStyles = () => html.evaluate((el) =>
    ['--skin-wheel-color', '--skin-wheel-spacing', '--skin-wheel-thickness', '--skin-thread-fade']
      .map((key) => el.style.getPropertyValue(key)));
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
  expect(await wheelStyles()).toEqual(['#b5c5c6', '20px', '1px', '0.18']);
  await button('Settings').click();
  await dialog.getByRole('tab', { name: 'Skins' }).click();
  await dialog.getByRole('combobox', { name: 'Interface skin' }).click();
  await page.getByRole('option', { name: /^Default/u }).click();
  await expect(html).toHaveAttribute('data-persistence-pulse', 'dither');
  expect(await html.evaluate((el) => el.style.getPropertyValue('--skin-pulse-color'))).toBe('');
  expect(await wheelStyles()).toEqual(['', '', '', '']);
});

test('create, preview, and save a personal palette and pulse without opening a folder picker', async ({ home }, info) => {
  const { page, app, root, prompts } = home;
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 800));
  const html = page.locator('html');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const draft = page.getByRole('textbox', { name: 'Message to Pi', exact: true });
  await draft.fill('Monday notes');
  const original = await html.getAttribute('data-theme');
  await button('Settings').click();
  await page.getByRole('tab', { name: 'Skins' }).click();
  const open = button('Create skin from current appearance');
  const designer = page.getByRole('dialog', { name: 'New skin', exact: true });
  const name = designer.getByRole('textbox', { name: 'Skin name' });
  const create = button('Create and preview skin');
  await open.click();
  await expect(name).toBeFocused();
  await name.fill('Field Notes');
  const swatches = designer.getByRole('radiogroup', { name: 'Palette colors' });
  await expect(swatches.getByRole('radio')).toHaveCount(20);
  const accent = swatches.getByRole('radio', { name: 'Accent', exact: true });
  await expect(accent).toBeChecked();
  const hex = designer.getByLabel('Accent hex', { exact: true });
  await hex.fill('#oops');
  await expect(create).toBeDisabled();
  await expect(designer.getByRole('alert')).toContainText('six hex digits');
  await hex.fill('e7b276');
  await hex.press('Enter');
  await expect(name).toBeVisible();
  const canvas = swatches.getByRole('radio', { name: 'Canvas' });
  await canvas.click();
  const surface = await designer.getByLabel('Canvas hex').inputValue();
  await swatches.getByRole('radio', { name: 'Text', exact: true }).click();
  await designer.getByLabel('Text hex', { exact: true }).fill(surface);
  await expect(designer.getByText('Low contrast · Text on canvas · 1.0:1')).toBeVisible();
  await button('Reset Text').click();
  await expect(designer.getByText(/Low contrast/)).toHaveCount(0);
  await accent.click();
  await accent.focus();
  await page.keyboard.press('ArrowRight');
  await expect(swatches.getByRole('radio', { name: 'Hover', exact: true })).toBeChecked();
  await designer.getByLabel('Hover hex', { exact: true }).fill('#fcce98');
  await button('Reset Hover').click();
  await accent.click();
  await expect(hex).toHaveValue('#e7b276');
  const mode = designer.getByRole('combobox', { name: 'Skin pulse' });
  await mode.click();
  await page.getByRole('option', { name: 'Dither' }).click();
  const beam = designer.locator('.effort-pulse');
  const color = designer.getByLabel('Pulse hex', { exact: true });
  await color.fill('#47c8ba');
  const period = designer.getByRole('slider', { name: 'Pulse cycle' });
  await period.press('Home');
  await period.press('ArrowRight');
  await expect(period).toHaveAttribute('aria-valuetext', '1.65 seconds');
  expect(await beam.evaluate((node) => getComputedStyle(node).maskImage)).toContain('repeating-conic-gradient');
  await expect(beam.locator('i')).toHaveCSS('animation-duration', '1.65s');
  const crests = beam.locator('i > span');
  await expect(crests).toHaveCount(2);
  for (const crest of await crests.all()) {
    await expect(crest).toHaveCSS('animation-name', 'effort-converge');
    await expect(crest).toHaveCSS('animation-duration', '1.65s');
    await expect(crest).toHaveCSS('animation-timing-function', 'steps(48)');
    const light = await crest.evaluate((node) => getComputedStyle(node).backgroundImage);
    expect(light).toContain('radial-gradient');
    expect(light).not.toContain('255, 255, 255');
  }
  await expect(html).toHaveAttribute('data-theme', original!);
  await expect(html).toHaveAttribute('data-persistence-pulse', 'wave');
  expect(await html.evaluate((el) => el.style.getPropertyValue('--theme-accent'))).not.toBe('#e7b276');
  await page.keyboard.press('Escape');
  await button('Keep editing').click();
  await expect(name).toHaveValue('Field Notes');
  await designer.locator('.skin-color-field').getByText('Accent', { exact: true }).click();
  await captureWindow(home, info.outputPath('custom-colors.png'));

  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.setContentSize(640, 760);
    win.webContents.setZoomFactor(2);
  });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(320);
  await expect(create).toBeInViewport({ ratio: 0.99 });
  const scroll = designer.locator('.user-resource-scroll');
  expect(await scroll.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
  await expect.poll(() => designer.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
  await period.scrollIntoViewIfNeeded();
  await expect(period).toBeInViewport({ ratio: 0.99 });
  await captureWindow(home, info.outputPath('custom-compact.png'));
  await create.click();
  await expect(designer).toBeHidden();
  await expect(html).toHaveAttribute('data-skin-id', 'pack:field-notes');
  await expect(html).toHaveAttribute('data-theme', 'pack-field-notes');
  await expect(html).toHaveAttribute('data-persistence-pulse', 'dither');
  expect((await prompts.jsonValue()).directories).toEqual([]);
  const file = path.join(root, 'data', 'skins', 'field-notes', 'skin.json');
  const bytes = await readFile(file, 'utf8');
  expect(JSON.parse(bytes)).toMatchObject({
    name: 'Field Notes', palette: { colors: { accent: '#e7b276' } },
    appearance: { persistence: { color: '#47c8ba', pulse: 'dither', periodMs: 1650 } },
  });
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.webContents.setZoomFactor(1);
    win.setContentSize(1280, 800);
  });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1280);
  await expect(open).toBeFocused();
  await open.click();
  await name.fill('Field Notes');
  await hex.fill('#ff00dd');
  await create.click();
  await expect(designer.getByRole('alert')).toContainText('already exists');
  await expect(designer.getByRole('alert')).not.toContainText('remote method');
  await expect(hex).toHaveValue('#ff00dd');
  expect(await readFile(file, 'utf8')).toBe(bytes);
  await button('Close skin editor').click();
  await button('Discard').click();
  await expect(open).toBeFocused();
  await button('Save changes').click();
  await expect(page.getByText('Settings saved', { exact: true })).toBeVisible();
  await button('Close settings').click();
  await expect(draft).toHaveValue('Monday notes');
  // Check the actual rail, including what remains when animation is disabled.
  // An isolated provider config opens the model picker without any requests.
  await writeFile(path.join(root, 'data', 'models.json'), JSON.stringify({ providers: { orchard: {
    baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'offline-qa-example',
    models: [{ id: 'spring', name: 'Orchard Spring', reasoning: true, contextWindow: 128000, maxTokens: 4000 }],
  } } }));
  await page.reload();
  await button('Model: Orchard Spring').click();
  const effort = page.getByRole('slider', { name: 'Reasoning level' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await effort.press('End');
  await expect(effort).toHaveAttribute('aria-valuetext', 'Persistence');
  await expect.poll(() => effort.evaluate((node) => getComputedStyle(node).getPropertyValue('--effort').trim())).toBe('100%');
  await expect(effort.locator('.effort-pulse')).toBeHidden();
  await expect(effort.locator('.effort-slider-fill')).toHaveCSS('background-color', 'rgb(71, 200, 186)');
  await expect(effort.locator('.effort-slider-thumb')).toHaveCSS('background-color', 'rgb(71, 200, 186)');
  await expect(effort.locator('.effort-slider-value')).toHaveText('Persistence');
  await captureWindow(home, info.outputPath('custom-static.png'));
  await effort.press('ArrowLeft');
  await expect(effort.locator('.effort-slider-fill')).toHaveCSS('background-color', 'rgb(231, 178, 118)');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.keyboard.press('Escape');
  await expect(html).toHaveAttribute('data-theme', 'pack-field-notes');
  await expect(html).toHaveAttribute('data-skin-id', 'pack:field-notes');
  expect(await html.evaluate((el) => el.style.getPropertyValue('--theme-accent'))).toBe('#e7b276');
  await expect(html).toHaveAttribute('data-persistence-pulse', 'dither');

  // A copy must reflect this skin's custom state. Try another motion style
  // without changing the saved pack, then cancel Settings after installation.
  await button('Settings').click();
  await page.getByRole('tab', { name: 'Skins' }).click();
  await open.click();
  await name.fill('Field Study');
  await expect(mode).toContainText('Dither');
  await expect(hex).toHaveValue('#e7b276');
  await expect(color).toHaveValue('#47c8ba');
  await expect(period).toHaveValue('1650');
  await mode.click();
  await page.getByRole('option', { name: 'Static' }).click();
  await expect(beam).toBeHidden();
  await expect(period).toHaveCount(0);
  await expect(designer.getByLabel('Rail hex')).toHaveValue('#47c8ba');
  await mode.click();
  await page.getByRole('option', { name: 'Wave' }).click();
  await expect(beam).toHaveCSS('mask-image', /^linear-gradient/);
  await color.fill('');
  await expect(color).toHaveAttribute('placeholder', 'Auto');
  await hex.fill('#dfc96f');
  await expect.poll(() => beam.evaluate((node) => getComputedStyle(node).getPropertyValue('--beam').trim())).toContain('#dfc96f');
  await create.click();
  await expect(html).toHaveAttribute('data-persistence-pulse', 'wave');
  await expect(html).toHaveAttribute('data-theme', 'pack-field-study');
  await expect(html).toHaveAttribute('data-skin-id', 'pack:field-study');
  await button('Close settings').click();
  await expect(html).toHaveAttribute('data-theme', 'pack-field-notes');
  await expect(html).toHaveAttribute('data-skin-id', 'pack:field-notes');
  await expect(html).toHaveAttribute('data-persistence-pulse', 'dither');
  expect(await readFile(file, 'utf8')).toBe(bytes);
  await page.reload();
  await expect(html).toHaveAttribute('data-skin-id', 'pack:field-notes');
  await button('Settings').click();
  await page.getByRole('tab', { name: 'Skins' }).click();
  await expect(button('Preview Field Study')).toBeEnabled();
});
