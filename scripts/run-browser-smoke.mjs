import { spawn } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createIsolatedEnvironment } from './isolated-environment.mjs';
import { selectChromiumForCli } from './run-web-tests.mjs';

const root = path.resolve(import.meta.dirname, '..');
const browser = await selectChromiumForCli();
if (!browser) process.exitCode = 1;
else {
  const isolated = await createIsolatedEnvironment();
  try {
    const guard = pathToFileURL(path.join(root, 'tests/network/loopbackGuard.mjs')).href;
    process.exitCode = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', guard, path.join(root, 'node_modules/@playwright/test/cli.js'),
        'test', '--config', path.join(root, 'playwright.network.config.ts'), 'tests/network/browserBundleSmoke.spec.ts'], {
        cwd: root, env: { ...isolated.env, FATE_BROWSER_CHROMIUM_EXECUTABLE: browser.executable }, stdio: 'inherit', shell: false,
      });
      child.once('error', reject);
      child.once('exit', (code) => resolve(code ?? 1));
    });
  } finally { await isolated.cleanup(); }
}
