// From a Fate UI checkout, supply a trusted Linux build, a local image, and
// an output directory. Output consists of unmodified Electron captures and JSON.
'use strict';
const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { createRequire } = require('node:module');
const { setTimeout: wait } = require('node:timers/promises');
const { _electron: electron, expect } = createRequire(path.resolve('package.json'))('@playwright/test');
const [binary, file, out] = process.argv.slice(2);
if (process.platform !== 'linux' || !binary || !file || !out || process.getuid() === 0) {
  throw Error('Run as an ordinary Linux user. Arguments are EXECUTABLE (or "checkout"), IMAGE and OUTPUT.');
}
const effects = ['Color dither', 'Mono dither', 'Halftone', 'Diamond', 'ASCII', 'Scanlines', 'Original'];

async function run() {
  const root = await fs.mkdtemp('/dev/shm/fate-background-');
  const data = path.join(root, 'prefs');
  const env = {
    HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: path.join(root, 'config'), XDG_CACHE_HOME: path.join(root, 'cache'),
    XDG_DATA_HOME: path.join(root, 'share'), PI_CODING_AGENT_DIR: path.join(root, 'agent'),
    PI_OFFLINE: '1', FATE_GUI_DATA_DIR: data, FATE_LOCK_DIR: path.join(root, 'locks'),
    PATH: path.dirname(process.execPath) + ':/usr/bin:/bin', SHELL: '/bin/bash',
    HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1', NODE_USE_ENV_PROXY: '1',
  };
  for (const key of ['LANG', 'DISPLAY', 'XAUTHORITY']) if (process.env[key]) env[key] = process.env[key];
  const args = ['--user-data-dir=' + path.join(root, 'profile'), '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'];
  if (binary === 'checkout') args.push(path.resolve('.'));
  let app;
  try {
    await fs.mkdir(out, { recursive: true });
    await fs.mkdir(data);
    await fs.writeFile(path.join(data, 'settings.json'), JSON.stringify({
      themeId: 'graphite', reduceMotion: true, defaultModel: 'orchard/spring', thinkingLevel: 'medium',
    }));
    await fs.writeFile(path.join(data, 'models.json'), JSON.stringify({
      providers: { orchard: { baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'offline-demo',
        models: [{ id: 'spring', name: 'Orchard Spring', reasoning: true, contextWindow: 128000, maxTokens: 4000 }] } },
    }));
    app = await electron.launch({
      ...(binary === 'checkout' ? {} : { executablePath: path.resolve(binary) }), args, env, timeout: 60_000,
    });
    const page = await app.firstWindow();
    const version = await app.evaluate(({ app, BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1920, 1080);
      return app.getVersion();
    });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(20000);
    const button = name => page.getByRole('button', { name, exact: true }).first();
    const open = async () => {
      await button('Settings').click();
      await page.getByRole('tab', { name: /Skins/ }).click();
    };
    const close = async () => {
      await button('Close settings').click();
      await page.mouse.move(620, 920);
      await page.evaluate(() => document.activeElement?.blur());
      await wait(340);
    };
    const snap = async name => {
      const png = await app.evaluate(async ({ BrowserWindow }) =>
        (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'));
      await fs.writeFile(path.join(out, 'wallpaper-' + name + '.png'), Buffer.from(png, 'base64'));
    };
    await expect(page.locator('[data-bridge-status="ready"]')).toBeVisible({ timeout: 45000 });
    if (await button('Collapse sidebar').isVisible()) await button('Collapse sidebar').click();
    await open();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    const combo = name => settings.getByRole('combobox', { name, exact: true });
    await expect(button('Choose image')).toBeEnabled();

    // Measure the payload submitted to IndexedDB, not physical storage writes.
    const writes = await page.evaluateHandle(() => {
      const entries = [];
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, ...rest) {
        if (this.name === 'background') {
          const blobs = [...new Set([value, value?.source, value?.image])].filter(v => v instanceof Blob);
          entries.push({ field: rest[0], blobBytes: blobs.reduce((sum, blob) => sum + blob.size, 0) });
        }
        return put.call(this, value, ...rest);
      };
      return entries;
    });
    const report = { version, sourceSha256: createHash('sha256').update(await fs.readFile(file)).digest('hex'), operations: [] };
    const save = async operation => {
      await expect(button('Choose image')).toBeEnabled();
      const measurement = await page.locator('.workspace-backdrop').evaluate(async el => {
        const image = new Image();
        image.src = (el.style.backgroundImage || el.style.maskImage).split('"')[1];
        await image.decode();
        const width = image.naturalWidth, height = image.naturalHeight;
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, width, height).data;
        const alpha = new Set();
        let fingerprint = 2166136261;
        for (let i = 0; i < pixels.length; i++) {
          fingerprint = Math.imul(fingerprint ^ pixels[i], 16777619) >>> 0;
          if ((i & 3) === 3) alpha.add(pixels[i]);
        }
        return { width, height, alphaLevels: alpha.size, bitmap: fingerprint.toString(16), sampling: getComputedStyle(el).imageRendering };
      });
      const puts = await writes.evaluate(array => array.splice(0));
      report.operations.push({ operation, ...measurement, puts });
    };
    await settings.getByLabel('Background image file').setInputFiles(file);
    await expect(settings.getByText(path.basename(file), { exact: true })).toBeVisible();
    await save('upload');
    await combo('Background strength').click();
    await page.getByRole('option', { name: /^Visible/ }).click();
    await expect(page.locator('.workspace-backdrop')).toHaveCSS('opacity', '0.16');
    await save('strength');
    for (const label of effects) {
      if (label !== effects[0]) {
        await open();
        await combo('Background effect').click();
        await page.getByRole('option', { name: new RegExp('^' + label) }).click();
        await expect(combo('Background effect')).toContainText(label);
        await save(label);
      }
      if (label === 'Mono dither') {
        await settings.locator('.background-settings').evaluate(el => el.scrollIntoView({ block: 'center' }));
        await page.mouse.move(2, 650);
        await wait(300);
        await snap('settings');
      }
      await close();
      await snap(label.split(' ')[0].toLowerCase());
    }
    if (errors.length) throw Error(errors.join(', '));
    await fs.writeFile(path.join(out, 'effects.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report));
  } finally {
    await app?.close();
    await fs.rm(root, { force: true, recursive: true, maxRetries: 3 });
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
