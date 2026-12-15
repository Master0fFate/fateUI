import { _electron as electron, test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closeOrExplain } from './closeOrExplain';

test('the stable feed ignores betas, an opt-in verifies the patch, and switching back removes it', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fate-update-'));
  const profile = path.join(root, 'profile');
  const project = path.join(root, 'project');
  const downloads = path.join(profile, 'updates');
  let app;
  try {
    await Promise.all([mkdir(profile), mkdir(project)]);
    await writeFile(path.join(profile, 'APPVER'), '3.0.0-beta\n');
    const env: Record<string, string> = {
      PI_DESKTOP_E2E_PROJECT: project, PI_DESKTOP_E2E_USER_DATA: profile, PI_DESKTOP_E2E_UPDATES: '1',
      PI_OFFLINE: '1', FATE_GUI_DATA_DIR: path.join(profile, 'prefs'), PI_CODING_AGENT_DIR: path.join(profile, 'agent'),
    };
    for (const key of ['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'LANG', 'DISPLAY', 'XAUTHORITY', 'FATE_E2E_SOFTWARE_RENDERING']) {
      if (process.env[key]) env[key] = process.env[key];
    }
    app = await electron.launch({
      args: ['--user-data-dir=' + profile, '--host-resolver-rules=MAP * ~NOTFOUND', path.resolve('.test-dist/main/index.js')],
      env,
    });
    const version = '3.0.1-beta';
    const platform = process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux';
    const suffix = { Windows: 'exe', macOS: 'dmg', Linux: 'AppImage' }[platform];
    const asset = 'Fate-UI-' + version + '-' + platform + '-' + process.arch + '.' + suffix;
    const payload = 'inert release fixture';
    const digest = createHash('sha256').update(payload).digest('hex');
    const feed = await app.evaluateHandle(({ session }, { version, asset, digest, payload }) => {
      session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => done({ cancel: true }));
      const calls: string[] = [];
      const api = 'https://api.github.com/repos/Master0fFate/fateUI/releases';
      const base = 'https://github.com/Master0fFate/fateUI/releases/download/v' + version + '/';
      const tag = 'v' + version;
      const sums = digest + '  ' + asset + '\n';
      let attempt = 0;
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
    }, { version, asset, digest, payload });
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
    await expect.poll(state).toMatchObject({ status: 'idle', message: expect.stringContaining('3.0.0-beta') });
    await expect(settings.locator('.update-check-result')).toContainText('3.0.0-beta');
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
    await expect.poll(state).toMatchObject({ status: 'idle', message: expect.stringContaining('3.0.0-beta') });
    await expect.poll(() => readdir(downloads)).toEqual([]);
    await expect(check).toBeEnabled();
    await expect(settings.getByRole('button', { name: 'View 3.0.1-beta release' })).toHaveCount(0);
    await expect(settings.locator('.update-download-link')).toHaveCount(0);
    expect(await page.evaluate(() => window.piDesktop.getSettings())).toMatchObject({ betaUpdates: false });
    expect((await feed.jsonValue()).some(url => url.includes('v8.0.0'))).toBe(false);
  } finally {
    try { await closeOrExplain(app); }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  }
});
