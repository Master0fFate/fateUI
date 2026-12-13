import { _electron as electron, expect, test as base, type ElectronApplication, type JSHandle, type Page } from '@playwright/test';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closeOrExplain } from './closeOrExplain';

export type Home = {
  app: ElectronApplication;
  page: Page;
  root: string;
  project: string;
  env: Record<string, string>;
  prompts: JSHandle<{ directories: boolean[]; trust: number; cancelNext: boolean; trustResponse: number }>;
};

// Playwright crops Electron screenshots to the CSS viewport at non-default zoom.
export async function captureWindow({ app, page }: Pick<Home, 'app' | 'page'>, file: string) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const image = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.capturePage()).toPNG().toString('base64'));
  await writeFile(file, Buffer.from(image, 'base64'));
}

export const test = base.extend<{ home: Home; startupCatalog: boolean }>({
  startupCatalog: [false, { option: true }],
  home: async ({ startupCatalog }, use) => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'fate-home-e2e-')));
    const project = path.join(root, 'Shop Site');
    let app: ElectronApplication | undefined;
    try {
      await mkdir(project);
      // Inherit only desktop essentials. Even an AWS profile selector can enable models.
      const env: Record<string, string> = {
        HOME: root, USERPROFILE: root, APPDATA: root, LOCALAPPDATA: root,
        TMP: root, TEMP: root, TMPDIR: root, VITE_DEV_SERVER_URL: '',
        FATE_GUI_DATA_DIR: path.join(root, 'data'), PI_CODING_AGENT_DIR: path.join(root, 'agent'),
        PI_OFFLINE: '1', GIT_CONFIG_NOSYSTEM: '1',
      };
      for (const key of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'SHELL', 'LANG', 'DISPLAY', 'XAUTHORITY', 'FATE_E2E_SOFTWARE_RENDERING']) {
        if (process.env[key]) env[key] = process.env[key];
      }
      if (startupCatalog) {
        delete env.PI_OFFLINE;
        await mkdir(env.FATE_GUI_DATA_DIR!);
        await writeFile(path.join(env.FATE_GUI_DATA_DIR!, 'auth.json'), JSON.stringify({
          'openai-codex': { type: 'oauth', access: 'local-test', refresh: 'unused', expires: Date.now() + 3600000, accountId: 'fixture' },
        }));
      }
      app = await electron.launch({
        args: [`--user-data-dir=${path.join(root, 'chromium')}`, '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', path.resolve(startupCatalog ? 'tests/e2e/fixtures/startup-catalog.cjs' : '.'), '--new-instance'],
        env,
      });
      const prompts = await app.evaluateHandle(({ dialog, session }, { folder, startupCatalog }) => {
        const calls = { directories: [] as boolean[], trust: 0, cancelNext: false, trustResponse: 0 };
        session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => done({ cancel: true }));
        if (!startupCatalog) globalThis.fetch = async () => { throw new Error('Offline Home workflow'); };
        dialog.showOpenDialog = async (owner: Electron.BaseWindow | Electron.OpenDialogOptions, options?: Electron.OpenDialogOptions) => {
          const request = options ?? owner as Electron.OpenDialogOptions;
          calls.directories.push(request.properties?.includes('openDirectory') === true);
          const canceled = calls.cancelNext;
          calls.cancelNext = false;
          return { canceled, filePaths: canceled ? [] : [folder] };
        };
        dialog.showMessageBox = async (_owner: Electron.BaseWindow | Electron.MessageBoxOptions, options?: Electron.MessageBoxOptions) => {
          if (options?.title !== 'Trust this project?' || !options.message.includes('Shop Site')) throw new Error('Unexpected native prompt');
          calls.trust++;
          return { response: calls.trustResponse, checkboxChecked: false };
        };
        return calls;
      }, { folder: project, startupCatalog });
      const page = await app.firstWindow();
      await expect(page.locator('[data-bridge-status="ready"]')).toBeVisible({ timeout: 45_000 });
      await expect(page.getByRole('heading', { name: 'Start a new chat' })).toBeVisible();
      await use({ app, page, root, project, env, prompts });
    } finally {
      try { await closeOrExplain(app); }
      finally { await rm(root, { recursive: true, force: true }); }
    }
  },
});
