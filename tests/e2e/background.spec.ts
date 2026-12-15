import { _electron as electron, expect, test } from '@playwright/test';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('local image backgrounds are really dithered, palette-independent, persistent, and removable', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'fate-background-e2e-'));
  const project = path.join(directory, 'project');
  const profile = path.join(directory, 'profile');
  await mkdir(project);
  const cachedSkins = path.join(profile, 'fateGUI', 'official-skins');
  await mkdir(cachedSkins, { recursive: true });
  await copyFile(path.resolve('skins/angelcore.json'), path.join(cachedSkins, 'angelcore.json'));
  const launch = () => electron.launch({ args: [path.resolve('.test-dist/main/index.js')], env: {
    ...process.env, PI_DESKTOP_E2E_PROJECT: project, PI_DESKTOP_E2E_USER_DATA: profile, FATE_GUI_DATA_DIR: path.join(profile, 'fateGUI'), PI_OFFLINE: '1',
  } });
  let application: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    application = await launch();
    const page = await application.firstWindow();
    await page.getByRole('button', { name: /Open project/ }).first().click();
    const source = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 640;
      const context = canvas.getContext('2d')!;
      const gradient = context.createLinearGradient(0, 0, 1280, 0);
      gradient.addColorStop(0, '#000000');
      gradient.addColorStop(1, '#ffffff');
      context.fillStyle = gradient;
      context.fillRect(0, 0, 1280, 640);
      return canvas.toDataURL('image/png').split(',')[1]!;
    });
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.getByRole('tab', { name: /Skins/ }).click();
    await expect(settings.getByRole('button', { name: 'Choose image', exact: true })).toBeEnabled();
    await settings.getByLabel('Background image file').setInputFiles({ name: 'test-lightmap.png', mimeType: 'image/png', buffer: Buffer.from(source, 'base64') });
    await expect(settings.getByText('test-lightmap.png', { exact: true })).toBeVisible();
    const backdrop = page.locator('.workspace-backdrop');
    const sample = settings.locator('.background-sample');
    const detail = settings.getByRole('button', { name: 'Background detail' });
    await expect(detail).toBeVisible();
    await expect(sample).toHaveAttribute('data-effect', 'color');
    await detail.click();
    await expect(detail).toHaveAttribute('aria-pressed', 'true');
    await expect(sample).toHaveCSS('background-size', 'auto');
    await expect(backdrop).toHaveCSS('background-size', 'cover');
    const modes = new Map<string, string>();
    for (const [effect, label] of [['color', 'Color dither'], ['halftone', 'Halftone'], ['diamond', 'Diamond'],
      ['ascii', 'ASCII'], ['original', 'Original'], ['scanlines', 'Scanlines'], ['mono', 'Mono dither']] as const) {
      if (effect !== 'color') {
        await settings.getByRole('combobox', { name: 'Background effect' }).click();
        await page.getByRole('option', { name: new RegExp('^' + label) }).click();
      }
      await expect(backdrop).toHaveAttribute('data-effect', effect);
      await expect(sample).toHaveAttribute('data-effect', effect);
      await expect(backdrop).toHaveCSS('image-rendering', 'auto');
      if (effect === 'scanlines') await expect(backdrop).toHaveCSS('mask-size', '100% 3px');
      const signature = await backdrop.evaluate(async element => {
        const style = (element as HTMLElement).style;
        const image = new Image();
        image.src = (style.backgroundImage || style.maskImage).split('"')[1]!;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 96;
        const context = canvas.getContext('2d')!;
        context.drawImage(image, 48 - image.naturalWidth / 2, 48 - image.naturalHeight / 2);
        const data = context.getImageData(0, 0, 96, 96).data;
        return data.reduce((hash, value) => Math.imul(hash ^ value, 16777619) >>> 0, 2166136261).toString(16);
      });
      modes.set(effect, signature);
    }
    // Scanlines share the original bitmap and apply their screen in CSS.
    expect(modes.get('original')).toBe(modes.get('scanlines'));
    expect(new Set(modes.values()).size).toBe(6);
    await expect(page.locator('.workspace-backdrop[data-mode="mono"]')).toBeVisible();
    await expect(page.locator('.workspace-backdrop')).toHaveCSS('opacity', '0.1');
    await expect(page.locator('.workspace-backdrop')).toHaveCSS('pointer-events', 'none');
    await expect.poll(() => page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const wallpaper = box('.workspace-backdrop');
      const header = box('.workspace-header');
      const actions = box('.session-controls');
      const sidebar = box('.sidebar');
      const inspector = box('.inspector');
      return {
        flush: Math.abs(wallpaper.left - sidebar.right) < 1 && Math.abs(wallpaper.right - inspector.left) < 1,
        belowHeader: Math.abs(wallpaper.top - header.bottom) < 1,
        centered: Math.abs((header.top + header.bottom - actions.top - actions.bottom) / 2) <= 1,
        cover: getComputedStyle(document.querySelector('.workspace-backdrop')!).maskSize,
      };
    })).toEqual({ flush: true, belowHeader: true, centered: true, cover: 'cover' });
    const cachedMask = await page.locator('.workspace-backdrop').evaluate((element) => (element as HTMLElement).style.maskImage);
    const processed = await page.locator('.workspace-backdrop').evaluate(async (element) => {
      const url = (element as HTMLElement).style.maskImage.match(/url\(["']?(.*?)["']?\)/)![1]!;
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const values = new Set<number>();
      for (let index = 3; index < pixels.length; index += 4) values.add(pixels[index]!);
      let total = 0, repeated = 0, ink = 0;
      for (let y = 0; y < canvas.height; y++) {
        for (let x = (canvas.width >> 1) - 48; x < (canvas.width >> 1) + 48; x++) {
          const i = (y * canvas.width + x) * 4 + 3;
          if (pixels[i] === pixels[i + 8 * 4]) repeated++;
          if (pixels[i]) ink++;
          total++;
        }
      }
      return { width: canvas.width, height: canvas.height, alpha: [...values].sort(), repeat: repeated / total, coverage: ink / total };
    });
    expect(processed.width).toBeGreaterThanOrEqual(1920);
    expect(processed.width * processed.height).toBeLessThanOrEqual(1920 * 1080);
    expect(processed.width / processed.height).toBeCloseTo(2, 2);
    expect(processed.alpha).toEqual([0, 255]);
    expect(processed.coverage).toBeCloseTo(0.5, 1);
    expect(processed.repeat).toBeLessThan(0.6);
    await test.info().attach('wallpaper', { body: JSON.stringify(processed), contentType: 'application/json' });
    await settings.getByRole('combobox', { name: 'Background strength' }).click();
    await page.getByRole('option', { name: /Visible/ }).click();
    await expect(page.locator('.workspace-backdrop')).toHaveCSS('opacity', '0.16');
    await settings.getByRole('combobox', { name: 'Interface skin' }).click();
    await page.getByRole('option', { name: /^Angelcore/ }).click();
    await settings.getByRole('combobox', { name: 'Interface theme' }).click();
    await page.getByRole('option', { name: /Daylight/ }).click();
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('.workspace-backdrop')!).backgroundColor)).toBe('rgb(23, 27, 38)');
    expect(await page.locator('.workspace-backdrop').evaluate((element) => (element as HTMLElement).style.maskImage)).toBe(cachedMask);
    await settings.getByRole('button', { name: 'Save changes' }).click();
    await expect(settings.getByRole('status')).toContainText('Settings saved');
    await application.close();
    application = await launch();
    let restored = await application.firstWindow();
    await expect(restored.locator('.workspace-backdrop')).toHaveCSS('opacity', '0.16');
    await expect(restored.locator('.workspace-backdrop')).toHaveAttribute('data-effect', 'mono');
    await restored.getByRole('button', { name: 'Settings', exact: true }).click();
    let restoredSettings = restored.getByRole('dialog', { name: 'Settings', exact: true });
    await restoredSettings.getByRole('tab', { name: /Skins/ }).click();
    await expect(restoredSettings.getByText('test-lightmap.png', { exact: true })).toBeVisible();
    await expect(restoredSettings.getByRole('combobox', { name: 'Background effect' })).toBeEnabled();
    await restoredSettings.getByRole('combobox', { name: 'Background effect' }).click();
    await restored.getByRole('option', { name: 'Scanlines' }).click();
    await expect(restored.locator('.workspace-backdrop')).toHaveCSS('mask-size', '100% 3px');
    await application.close();
    application = await launch();
    restored = await application.firstWindow();
    await expect(restored.locator('.workspace-backdrop')).toHaveAttribute('data-effect', 'scanlines');
    await expect(restored.locator('.workspace-backdrop')).toHaveCSS('opacity', '0.16');
    await restored.getByRole('button', { name: 'Settings', exact: true }).click();
    restoredSettings = restored.getByRole('dialog', { name: 'Settings', exact: true });
    await restoredSettings.getByRole('tab', { name: /Skins/ }).click();
    await expect(restoredSettings.getByRole('combobox', { name: 'Background effect' })).toBeEnabled();
    await restoredSettings.getByLabel('Background image file').setInputFiles({ name: 'unsafe.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') });
    await expect(restoredSettings.getByRole('alert')).toContainText('PNG, JPEG, or WebP');
    await expect(restored.locator('.workspace-backdrop')).toBeAttached();
    await restoredSettings.getByRole('button', { name: 'Remove background', exact: true }).click();
    await expect(restored.locator('.workspace-backdrop')).toHaveCount(0);
    await application.close();
    application = await launch();
    const cleared = await application.firstWindow();
    await cleared.getByRole('button', { name: 'Settings', exact: true }).click();
    await cleared.getByRole('tab', { name: /Skins/ }).click();
    await expect(cleared.getByRole('button', { name: 'Choose image', exact: true })).toBeEnabled();
    await expect(cleared.getByText('No image selected', { exact: true })).toBeVisible();
    await expect(cleared.locator('.workspace-backdrop')).toHaveCount(0);
  } finally {
    await application?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
});
