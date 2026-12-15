import { _electron as electron, test, expect, type ElectronApplication } from '@playwright/test';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closeOrExplain } from './closeOrExplain';

const version = '3.0.2-beta';
const platform = process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux';
const suffix = { Windows: 'exe', macOS: 'dmg', Linux: 'AppImage' }[platform];
const asset = 'Fate-UI-' + version + '-' + platform + '-' + process.arch + '.' + suffix;
const payload = 'inert release fixture';
const digest = createHash('sha256').update(payload).digest('hex');

async function launch(profile: string, project: string, image?: string) {
  const env: Record<string, string> = {
    PI_DESKTOP_E2E_PROJECT: project, PI_DESKTOP_E2E_USER_DATA: profile, PI_DESKTOP_E2E_UPDATES: '1',
    PI_OFFLINE: '1', FATE_GUI_DATA_DIR: path.join(profile, 'prefs'), PI_CODING_AGENT_DIR: path.join(profile, 'agent'),
  };
  for (const key of ['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'LANG', 'DISPLAY', 'XAUTHORITY', 'FATE_E2E_SOFTWARE_RENDERING']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (image && process.platform === 'linux') env.APPIMAGE = image;
  return electron.launch({
    args: ['--user-data-dir=' + profile, '--host-resolver-rules=MAP * ~NOTFOUND', path.resolve('.test-dist/main/index.js')],
    env,
  });
}

async function mockFeed(app: ElectronApplication, corruptFirst = false) {
  return app.evaluateHandle(({ session }, { version, asset, digest, payload, corruptFirst }) => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => done({ cancel: true }));
    const calls: string[] = [];
    const api = 'https://api.github.com/repos/Master0fFate/fateUI/releases';
    const base = 'https://github.com/Master0fFate/fateUI/releases/download/v' + version + '/';
    const tag = 'v' + version;
    const sums = digest + '  ' + asset + '\n';
    let attempt = corruptFirst ? 0 : 1;
    globalThis.fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push(url);
      if (url === 'https://raw.githubusercontent.com/Master0fFate/fateUI/main/PRODVER') return new Response('2.6.0');
      if (url === api + '?per_page=30') return Response.json([
        { draft: true, tag_name: 'v8.0.0' }, { draft: false, tag_name: 'v2.6.0' }, { draft: false, tag_name: tag, prerelease: true },
      ]);
      if (url === api + '/tags/' + tag) return Response.json({
        draft: false, prerelease: true, tag_name: tag, assets: [
          { name: 'SHA256SUMS', size: sums.length, state: 'uploaded' },
          { name: asset, size: payload.length, state: 'uploaded' },
        ],
      });
      if (url === base + 'SHA256SUMS') return new Response(sums);
      // The first download has the right size and a single corrupted byte.
      if (url === base + asset) return new Response(++attempt === 1 ? 'X' + payload.slice(1) : payload);
      throw new Error('Unexpected URL in offline update journey');
    };
    return calls;
  }, { version, asset, digest, payload, corruptFirst });
}

test('the stable feed ignores betas, an opt-in verifies the patch, and switching back removes it', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fate-update-'));
  const profile = path.join(root, 'profile');
  const project = path.join(root, 'project');
  const downloads = path.join(profile, 'updates');
  let app;
  try {
    await Promise.all([mkdir(profile), mkdir(project)]);
    await writeFile(path.join(profile, 'APPVER'), '3.0.1-beta\n');
    app = await launch(profile, project);
    const feed = await mockFeed(app, true);
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.getByRole('tab', { name: 'System' }).click();
    const beta = settings.getByRole('checkbox', { name: /Include pre-release updates/ });
    const save = settings.getByRole('button', { name: 'Save changes' });
    const check = settings.getByRole('button', { name: 'Check for updates' });
    const state = () => page.evaluate(() => window.piDesktop.getUpdateState());
    await expect(beta).not.toBeChecked();
    await check.click();
    await expect.poll(state).toMatchObject({ status: 'idle', message: expect.stringContaining('3.0.1-beta') });
    await expect(settings.locator('.update-check-result')).toContainText('3.0.1-beta');
    expect(await feed.jsonValue()).toEqual(['https://raw.githubusercontent.com/Master0fFate/fateUI/main/PRODVER']);
    await beta.check();
    await save.click();
    await expect.poll(state).toMatchObject({ status: 'error', version, message: expect.stringContaining('checksum') });
    expect(await readdir(downloads)).toEqual([]);
    await expect(settings.locator('.update-download-link')).toHaveCount(0);
    await check.click();
    await expect.poll(state).toMatchObject({ status: 'ready', version });
    await expect(settings.locator('.update-download-link')).toBeVisible();
    const staged = await readdir(downloads);
    expect(staged).toHaveLength(1);
    expect(await readFile(path.join(downloads, staged[0]!, asset), 'utf8')).toBe(payload);
    expect((await feed.jsonValue()).filter(url => url.endsWith('/' + asset))).toHaveLength(2);
    await beta.uncheck();
    await save.click();
    await expect.poll(state).toMatchObject({ status: 'idle', message: expect.stringContaining('3.0.1-beta') });
    await expect.poll(() => readdir(downloads)).toEqual([]);
    await expect(check).toBeEnabled();
    await expect(settings.getByRole('button', { name: 'View 3.0.2-beta release' })).toHaveCount(0);
    await expect(settings.locator('.update-download-link')).toHaveCount(0);
    expect(await page.evaluate(() => window.piDesktop.getSettings())).toMatchObject({ betaUpdates: false });
    expect((await feed.jsonValue()).some(url => url.includes('v8.0.0'))).toBe(false);
  } finally {
    try { await closeOrExplain(app); }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  }
});

async function openUpdater(app: ElectronApplication) {
  const page = await app.firstWindow();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('tab', { name: 'System' }).click();
  const state = () => page.evaluate(() => window.piDesktop.getUpdateState());
  const check = () => settings.getByRole('button', { name: 'Check for updates' }).click();
  const accept = async (approve = true) => {
    await app.evaluate(({ dialog }, approved) => {
      const original = dialog.showMessageBox;
      dialog.showMessageBox = async (_window: Electron.BaseWindow | Electron.MessageBoxOptions, options?: Electron.MessageBoxOptions) => {
        dialog.showMessageBox = original;
        if (options?.title !== 'Fate UI update' || options.cancelId !== 0 || !options.detail?.includes('SHA-256')) {
          throw new Error('Unexpected installation confirmation');
        }
        return { response: approved ? 1 : 0, checkboxChecked: false };
      };
    }, approve);
    const before = (await state()).revision;
    await settings.locator('.update-download-actions .update-download-link').click();
    await expect.poll(async () => (await state()).revision).toBeGreaterThan(before + 1);
    return state();
  };
  return { settings, state, check, accept };
}

test('rechecks a staged update, retries the local file and cleans up after an offline upgrade', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fate-retry-'));
  const profile = path.join(root, 'profile');
  const project = path.join(root, 'project');
  const downloads = path.join(profile, 'updates');
  const installed = path.join(profile, 'APPVER');
  let app;
  try {
    await Promise.all([mkdir(profile), mkdir(project)]);
    await writeFile(installed, '3.0.1-beta\n');
    app = await launch(profile, project);
    await mockFeed(app);
    let ui = await openUpdater(app);
    await ui.settings.getByRole('checkbox', { name: /Include pre-release updates/ }).check();
    await ui.settings.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(ui.state).toMatchObject({ status: 'ready', version });
    const [stage] = await readdir(downloads);
    const file = path.join(downloads, stage!, asset);
    expect(await ui.accept(false)).toMatchObject({ status: 'ready', version });
    const original = await stat(file);
    await closeOrExplain(app);

    // Reopening an older installation should cost one fresh metadata check,
    // no second download and no rewrite of the verified payload.
    app = await launch(profile, project);
    const freshFeed = await mockFeed(app);
    ui = await openUpdater(app);
    await ui.check();
    await expect.poll(ui.state).toMatchObject({ status: 'ready', version });
    expect((await freshFeed.jsonValue()).some((url) => url.endsWith('/SHA256SUMS'))).toBe(true);
    expect((await freshFeed.jsonValue()).filter((url) => url.endsWith('/' + asset))).toHaveLength(0);
    expect(await stat(file)).toMatchObject({ ino: original.ino, mtimeMs: original.mtimeMs });
    const refusal = await ui.accept();
    expect(refusal.status).toBe('ready');
    await expect(ui.settings.getByRole('button', { name: 'Retry' })).toBeVisible();
    if (process.platform === 'win32' && refusal.message?.includes('administrator rights')) {
      // Elevated hosted Windows runners must not launch even an inert fixture.
      expect((await ui.accept()).message).toContain('administrator rights');
    } else {
      expect(refusal.message).toMatch(/could not (open|show)/iu);
      expect(await ui.accept()).toMatchObject({ status: 'handed-off', version });
      if (process.platform === 'win32') {
        await expect.poll(() => readdir(profile)).toContain('setup-accepted');
      }
      // A file replaced after the first handoff cannot be opened again.
      if (process.platform !== 'win32') {
        await writeFile(file, 'X' + payload.slice(1));
        expect(await ui.accept()).toMatchObject({ status: 'error', message: expect.stringContaining('changed') });
      }
    }
    expect((await freshFeed.jsonValue()).filter((url) => url.endsWith('/' + asset))).toHaveLength(0);
    expect(await readFile(file, 'utf8')).toHaveLength(payload.length);
    await closeOrExplain(app);

    // A real user may have left non-update data beside an installer. A
    // successful startup must never remove it, traverse a link, or need a feed.
    await writeFile(installed, 'V' + version + ' - Persistence\n');
    await writeFile(path.join(downloads, stage!, 'notes.txt'), 'keep');
    const seed = async (name: string, value: string) => {
      const directory = path.join(downloads, 'fate-ui-update-' + name);
      await mkdir(directory, { mode: 0o700 });
      const target = path.join(directory, asset.replace(version, value));
      await writeFile(target, 'fixture', { mode: 0o600 });
      return target;
    };
    const recent = await seed('Future', '3.1.0');
    const abandoned = await seed('Stale1', '3.2.0');
    await utimes(abandoned, new Date(0), new Date(0));
    const older = await seed('Older1', '3.0.0');
    const active = await seed('Active', '3.0.0');
    const linked = await seed('Linked', '3.0.0');
    await link(linked, path.join(root, 'external'));
    const outside = path.join(root, 'unrelated');
    await mkdir(outside, { mode: 0o700 });
    await writeFile(path.join(outside, asset), 'keep', { mode: 0o600 });
    await symlink(outside, path.join(downloads, 'fate-ui-update-Alias1'), process.platform === 'win32' ? 'junction' : 'dir');
    app = await launch(profile, project, active);
    await expect((await app.firstWindow()).getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
    await expect.poll(() => readdir(path.dirname(file))).toEqual(['notes.txt']);
    await expect.poll(() => readdir(downloads)).not.toContain(path.basename(path.dirname(older)));
    await expect.poll(() => readdir(downloads)).not.toContain('fate-ui-update-Stale1');
    expect(await readFile(path.join(outside, asset), 'utf8')).toBe('keep');
    for (const saved of [recent, linked, ...(process.platform === 'linux' ? [active] : [])]) {
      expect(await readFile(saved, 'utf8')).toBe('fixture');
    }
  } finally {
    try { await closeOrExplain(app); }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  }
});
