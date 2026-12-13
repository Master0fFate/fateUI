import type { Page } from '@playwright/test';
import { expect, test } from './fixture';

async function measure(page: Page) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page.evaluate(() => {
    const assets = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
      .filter(({ name }) => new URL(name).pathname.startsWith('/assets/'));
    return {
      requests: assets.length,
      transfer: assets.reduce((sum, item) => sum + item.transferSize, 0),
      decoded: assets.reduce((sum, item) => sum + item.decodedBodySize, 0),
      cached: assets.filter((item) => item.transferSize === 0 && item.decodedBodySize > 0).length,
    };
  });
}

// Use Resource Timing in a real browser. Playwright routing turns off the HTTP
// cache, so keep the fixture's loopback proxy and make an ordinary navigation.
test('a returning browser reuses the built client and still rechecks its session', async ({ host }, info) => {
  const { page, context } = await host.login();
  const first = await measure(page);
  const reopened = await context.newPage();
  const session = reopened.waitForResponse((response) => new URL(response.url()).pathname === '/api/auth/session');
  const document = await reopened.goto(host.origin);
  await expect(reopened.getByRole('button', { name: 'Claim control', exact: true })).toBeEnabled();
  expect(document?.headers()['cache-control']).toBe('no-store');
  const auth = await session;
  expect(auth.status()).toBe(200);
  expect(auth.headers()['cache-control']).toBe('no-store');
  const returning = await measure(reopened);
  console.log('FATE_WEB_TRANSFER', JSON.stringify({ backend: info.project.name, first, returning }));
  await reopened.close();
  expect(first.requests).toBeGreaterThan(0);
  expect(first.transfer).toBeGreaterThan(0);
  expect(first.transfer).toBeLessThan(first.decoded);
  expect(returning.cached).toBeGreaterThan(0);
  expect(returning.transfer).toBeLessThan(first.transfer / 10);
});
