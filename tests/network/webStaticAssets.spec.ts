import { createHash } from 'node:crypto';
import { createServer as createNetServer } from 'node:net';
import { request as httpRequest } from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import './loopbackGuard.mjs';
import { test, expect } from '@playwright/test';
import type { AuthService } from '../../src/server/auth/AuthService';
import { createHttpServer, type HttpService } from '../../src/server/http/createHttpServer';

const fixtures: string[] = [];
const servers: HttpService[] = [];
async function freePort(): Promise<number> {
  const probe = createNetServer();
  return new Promise<number>((resolve, reject) => probe.listen(0, '127.0.0.1', () => {
    const address = probe.address();
    if (!address || typeof address === 'string') { probe.close(); reject(new Error('No port')); return; }
    probe.close(() => resolve(address.port));
  }).once('error', reject));
}
async function fixture(enabled = true, setup?: (root: string) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'fate-web-static-'));
  fixtures.push(root);
  const built = path.join(root, 'built-web');
  const workspace = path.join(root, 'workspace');
  await fs.mkdir(built); await fs.mkdir(workspace);
  await fs.writeFile(path.join(built, 'index.html'), '<!doctype html><title>Built app</title>');
  await fs.writeFile(path.join(built, 'app.js'), 'console.log("built")');
  await fs.mkdir(path.join(built, 'assets'));
  await fs.writeFile(path.join(built, 'assets', 'web-CuZ0_C5T.css'), 'body{color:white}');
  await fs.writeFile(path.join(workspace, 'private.txt'), 'NEVER_SERVE_WORKSPACE');
  await setup?.(built);
  const port = await freePort();
  const server = await createHttpServer({ auth: {} as AuthService, host: '127.0.0.1', port, profileId: 'test',
    serverEpoch: 'epoch', ready: () => true, ...(enabled ? { staticDirectory: built } : {}) });
  servers.push(server);
  return { url: `http://127.0.0.1:${port}`, built, workspace, root };
}
test.afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  await Promise.all(fixtures.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

test.describe('WEB-01 fixed opt-in static directory', () => {
  test('is disabled by default and never turns an API miss into HTML', async () => {
    const { url } = await fixture(false);
    const page = await fetch(url);
    expect(page.status).toBe(404);
    expect(await page.text()).not.toContain('Built app');
    const api = await fetch(`${url}/api/no-such-command`);
    expect(api.status).toBe(404);
    expect(api.headers.get('content-type')).toContain('application/json');
    expect(await api.text()).not.toContain('Built app');
    expect(api.headers.get('cache-control')).toBe('no-store');
  });

  test('serves only regular files with security headers and keeps auth responses non-cacheable', async () => {
    const { url } = await fixture();
    for (const target of ['/', '/app.js', '/assets/web-CuZ0_C5T.css']) {
      const response = await fetch(`${url}${target}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-security-policy')).toContain("default-src 'self'");
      expect(response.headers.get('content-security-policy')).toContain("script-src 'self'");
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('referrer-policy')).toBe('no-referrer');
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    const page = await fetch(url);
    expect(await page.text()).toContain('Built app');
    expect((await fetch(`${url}/app.js`)).headers.get('content-type')).toContain('javascript');
    const auth = await fetch(`${url}/api/auth/session`);
    expect(auth.status).toBe(401);
    expect(auth.headers.get('cache-control')).toBe('no-store');
    expect(auth.headers.get('x-content-type-options')).toBe('nosniff');
    expect(auth.headers.get('referrer-policy')).toBe('no-referrer');
  });

  test('only caches build-indexed assets and negotiates lossless compression', async () => {
    const file = 'assets/workspace-CuZ0_C5T.js';
    const body = 'const schedule = "Friday · 10:00–18:00";\n'.repeat(1_000);
    const digest = createHash('sha256').update(body).digest('hex');
    const { url, built } = await fixture(true, async (root) => {
      await fs.writeFile(path.join(root, file), body);
      await fs.writeFile(path.join(root, '.fate-assets.json'), JSON.stringify({ [file]: digest, 'app.js': digest }));
    });
    const asset = url + '/' + file;
    // Exercise cold concurrent requests within the HTTP service's eight-connection limit.
    const simultaneous = await Promise.all(Array.from({ length: 6 }, () => fetch(asset, { headers: { 'Accept-Encoding': 'gzip' } })));
    const head = await fetch(asset, { method: 'HEAD', headers: { 'Accept-Encoding': 'gzip' } });
    expect(head.headers.get('content-encoding')).toBe('gzip');
    expect(await head.text()).toBe('');
    for (const response of simultaneous) {
      expect(response.headers.get('content-length')).toBe(head.headers.get('content-length'));
      expect(await response.text()).toBe(body);
    }
    for (const [header, expected] of [['br, gzip', 'br'], ['gzip;q=1, br;q=0.1', 'gzip'], ['br;q=0, *;q=1', 'gzip'],
      ['gzip;q=0, br;q=0', null], ['br; q=0.2, identity;q=1', null], ['identity', null], ['br;q=bad', null]] as const) {
      const response = await fetch(asset, { headers: { 'Accept-Encoding': header } });
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
      expect(response.headers.get('vary')).toBe('Accept-Encoding');
      expect(response.headers.get('content-encoding')).toBe(expected);
      if (expected) expect(Number(response.headers.get('content-length'))).toBeLessThan(Buffer.byteLength(body) / 2);
      expect(await response.text()).toBe(body);
    }
    expect((await fetch(url + '/.fate-assets.json')).status).toBe(404);
    await fs.writeFile(path.join(built, 'app.js'), body);
    for (const target of ['/', '/app.js', '/assets/web-CuZ0_C5T.css', '/api/auth/session']) {
      const response = await fetch(url + target);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('content-encoding')).toBeNull();
      await response.text();
    }
    await fs.writeFile(path.join(built, file), 'replacement');
    const stale = await fetch(asset);
    expect(stale.headers.get('cache-control')).toBe('no-store');
    expect(stale.headers.get('content-encoding')).toBeNull();
    expect(await stale.text()).toBe('replacement');
  });

  test('respects clients that explicitly exclude identity, including small assets and HEAD', async () => {
    const file = 'assets/tiny-CuZ0_C5T.js';
    const body = 'export default 42;';
    const digest = createHash('sha256').update(body).digest('hex');
    const { url } = await fixture(true, async (root) => {
      await fs.writeFile(path.join(root, file), body);
      await fs.writeFile(path.join(root, '.fate-assets.json'), JSON.stringify({ [file]: digest }));
    });
    for (const method of ['GET', 'HEAD']) {
      const asset = url + '/' + file;
      const encoded = await fetch(asset, { method, headers: { 'Accept-Encoding': 'gzip, identity;q=0' } });
      expect(encoded.status).toBe(200);
      expect(encoded.headers.get('content-encoding')).toBe('gzip');
      expect(await encoded.text()).toBe(method === 'GET' ? body : '');
      for (const header of ['*;q=0', 'zstd, identity;q=0', 'gzip;q=0, br;q=0, identity;q=0']) {
        const rejected = await fetch(asset, { method, headers: { 'Accept-Encoding': header } });
        expect(rejected.status).toBe(406);
        expect(rejected.headers.get('cache-control')).toBe('no-store');
        expect(await rejected.text()).toBe('');
      }
      const plain = await fetch(asset, { method, headers: { 'Accept-Encoding': '*;q=0, identity;q=1' } });
      expect(plain.status).toBe(200);
      expect(plain.headers.get('content-encoding')).toBeNull();
      expect(await plain.text()).toBe(method === 'GET' ? body : '');
    }
  });

  test('falls back to uncached files when the optional build index is broken or oversized', async () => {
    for (const data of ['bad-index', '[]', '{}'.padEnd(300_000)]) {
      const { url } = await fixture(true, (root) => fs.writeFile(path.join(root, '.fate-assets.json'), data));
      const response = await fetch(url + '/assets/web-CuZ0_C5T.css');
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.text()).toBe('body{color:white}');
    }
  });

  test('rejects raw or encoded traversal and never serves a workspace path', async () => {
    const { url, workspace } = await fixture();
    for (const target of ['/%2e%2e/workspace/private.txt', '/%252e%252e/workspace/private.txt',
      '/%2fworkspace/private.txt', '/..%5cworkspace/private.txt', '/%ZZ', '/../workspace/private.txt']) {
      const result = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
        const request = httpRequest(url, { path: target }, (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.once('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
        });
        request.once('error', reject);
        request.end();
      });
      expect(result.status).toBe(400);
      expect(result.body).not.toContain('NEVER_SERVE_WORKSPACE');
    }
    for (const target of ['/workspace/private.txt', '/api/nope', '/missing']) {
      const response = await fetch(`${url}${target}`);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain('NEVER_SERVE_WORKSPACE');
    }
    expect(workspace).not.toContain('built-web');
  });

  test('keeps Host and Origin guards before static delivery', async () => {
    const { url } = await fixture();
    const foreignOrigin = await fetch(url, { headers: { Origin: 'http://foreign.example' } });
    expect(foreignOrigin.status).toBe(403);
    const foreignHost = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest(url, { headers: { Host: 'foreign.example' } }, (response) => {
        response.resume(); response.once('end', () => resolve(response.statusCode));
      });
      request.once('error', reject); request.end();
    });
    expect(foreignHost).toBe(403);
  });

  test('refuses a symlink from the built tree to another file, including a workspace file', async () => {
    const { url, built, workspace } = await fixture();
    const link = path.join(built, 'private.txt');
    let target = '/private.txt';
    try {
      await fs.symlink(path.join(workspace, 'private.txt'), link);
    } catch (error) {
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
      // Ordinary Windows accounts can create a directory junction without the
      // privilege required for file symlinks. This tests the same escape path.
      await fs.symlink(workspace, path.join(built, 'outside'), 'junction');
      target = '/outside/private.txt';
    }
    const response = await fetch(`${url}${target}`);
    expect(response.status).not.toBe(200);
    expect(await response.text()).not.toContain('NEVER_SERVE_WORKSPACE');
  });
});
