import path from 'node:path';
import { defineConfig } from '@playwright/test';

const root = process.env.FATE_V2_TEST_ROOT;
if (!root) throw new Error('Use pnpm test:network or pnpm test:browser-smoke for an isolated profile.');

// No default browser fixture. The opt-in browser smoke loads the production bundle
// with its own local Chromium. Native ACL enforcement needs an actual Windows host.
export default defineConfig({
  testDir: 'tests/network',
  testMatch: '*.spec.ts',
  testIgnore: [
    ...(!process.env.FATE_BROWSER_CHROMIUM_EXECUTABLE ? ['**/browserBundleSmoke.spec.ts'] : []),
    ...(process.platform !== 'win32' ? ['**/windowsProfileAcl.spec.ts'] : []),
  ],
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 10_000 },
  outputDir: path.join(root, 'network-results'),
  reporter: [['list']],
  use: { screenshot: 'off', trace: 'off', video: 'off' },
});
