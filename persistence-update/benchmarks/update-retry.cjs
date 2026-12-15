// Run from the checkout with two trusted, unpacked Linux executables.
// xvfb-run -a node persistence-update/benchmarks/update-retry.cjs OLD_BINARY NEW_BINARY
// Exercise the real packaged downloader, IPC, checksum and handoff. Feed
// inert bytes to the app and intercept the file manager, never install them.
'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const path = require('node:path');
const { _electron: electron, expect } = createRequire(path.resolve('package.json'))('@playwright/test');
const [before, after] = process.argv.slice(2);
if (process.platform !== 'linux' || !before || !after || process.getuid() === 0) {
  throw Error('Run as an ordinary Linux user with two trusted Fate UI executable paths.');
}

// Same byte count as the 3.0.1-beta x64 AppImage. Keep the staging volume in RAM.
const bytes = 230_000_667;
const block = 256 * 1024;
const hash = createHash('sha256');
for (let offset = 0; offset < bytes; offset += block) hash.update(Buffer.alloc(Math.min(bytes - offset, block), 65));
const sha = hash.digest('hex');

async function run(executablePath) {
  const root = await fs.mkdtemp('/dev/shm/fate-update-retry-');
  const profile = path.join(root, 'profile');
  const updates = path.join(profile, 'updates');
  const env = {
    HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: path.join(root, 'config'), XDG_CACHE_HOME: path.join(root, 'cache'),
    XDG_DATA_HOME: path.join(root, 'share'), PI_CODING_AGENT_DIR: path.join(root, 'agent'),
    PI_OFFLINE: '1', FATE_GUI_DATA_DIR: path.join(root, 'prefs'), FATE_LOCK_DIR: path.join(root, 'locks'),
    PATH: path.dirname(process.execPath) + ':/usr/bin:/bin', SHELL: '/bin/bash',
    HTTPS_PROXY: 'http://127.0.0.1:1', HTTP_PROXY: 'http://127.0.0.1:1', NODE_USE_ENV_PROXY: '1',
  };
  for (const key of ['LANG', 'DISPLAY', 'XAUTHORITY']) if (process.env[key]) env[key] = process.env[key];
  const boot = async (reopen) => {
    const app = await electron.launch({
      executablePath: path.resolve(executablePath), env, timeout: 60_000,
      args: ['--user-data-dir=' + profile, '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
    });
    try {
      const feed = await app.evaluateHandle(({ app, dialog, shell, session }, { bytes, block, sha, profile }) => {
        if (!app.isPackaged || app.getPath('userData') !== profile || process.env.APPIMAGE) throw Error('Wrong profile or installer');
        session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] }, (_, done) => done({ cancel: true }));
        const metrics = { downloads: 0, bytes: 0, checksums: 0, attemptedHandoffs: 0 };
        const release = '99.0.0';
        const tag = 'v' + release;
        const asset = 'Fate-UI-' + release + '-Linux-' + process.arch + '.AppImage';
        const base = 'https://github.com/Master0fFate/fateUI/releases/download/' + tag + '/';
        const sums = sha + '  ' + asset + '\n';
        globalThis.fetch = async (input) => {
          const url = input.url || String(input);
          if (url === 'https://raw.githubusercontent.com/Master0fFate/fateUI/main/PRODVER') return new Response(release);
          if (url === 'https://api.github.com/repos/Master0fFate/fateUI/releases/tags/' + tag) {
            return Response.json({ tag_name: tag, draft: false, prerelease: false, assets: [
              { name: asset, state: 'uploaded', size: bytes }, { name: 'SHA256SUMS', state: 'uploaded', size: sums.length },
            ] });
          }
          if (url === base + 'SHA256SUMS') { metrics.checksums++; return new Response(sums); }
          if (url !== base + asset) throw Error('Offline');
          metrics.downloads++;
          let remaining = bytes;
          return new Response(new ReadableStream({
            pull(controller) {
              if (!remaining) { controller.close(); return; }
              const size = Math.min(block, remaining);
              controller.enqueue(new Uint8Array(size).fill(65));
              remaining -= size;
              metrics.bytes += size;
            },
          }));
        };
        dialog.showMessageBox = async (_window, options) => {
          if (options?.title !== 'Fate UI update' || !options?.detail.includes('SHA-256')) throw Error('Unexpected dialog');
          return { response: 1, checkboxChecked: false };
        };
        shell.openPath = async () => { throw Error('Unexpected installer dispatch'); };
        shell.openExternal = async () => { throw Error('No external navigation in benchmark'); };
        shell.showItemInFolder = file => {
          if (!file.startsWith(profile + '/updates/') || !file.endsWith('/' + asset)) throw Error('Wrong installer');
          if (++metrics.attemptedHandoffs === 1) throw Error('Simulated desktop refusal');
        };
        return metrics;
      }, { bytes, block, sha, profile });
      const page = await app.firstWindow();
      await expect(page.locator('[data-bridge-status="ready"]')).toBeVisible({ timeout: 60_000 });
      const readState = () => page.evaluate(() => window.piDesktop.getUpdateState());
      const ready = async () => {
        await page.evaluate(() => window.piDesktop.checkForUpdates({}));
        await expect.poll(readState, { timeout: 45_000 }).toMatchObject({ status: 'ready', action: 'show-appimage' });
      };
      const install = () => page.evaluate(() => window.piDesktop.installUpdate());
      await ready();
      let firstStatus;
      if (!reopen) {
        const first = await install();
        firstStatus = first.status;
        assert(['error', 'ready'].includes(firstStatus));
        if (firstStatus === 'error') await ready();
        const second = await install();
        assert.equal(second.status, 'handed-off', JSON.stringify(second));
      }
      const metrics = await feed.jsonValue();
      assert.equal(metrics.attemptedHandoffs, reopen ? 0 : 2);
      assert(metrics.checksums > 0);
      let retained = 0;
      for (const item of await fs.readdir(updates, { recursive: true })) {
        if (item.endsWith('.AppImage')) retained += (await fs.stat(path.join(updates, item))).size;
      }
      return { ...metrics, retainedBytes: retained, firstStatus };
    } finally { await app.close(); }
  };
  try {
    const refusedAndRetried = await boot(false);
    const reopened = await boot(true);
    return { refusedAndRetried, reopened, totalPayloadBytes: refusedAndRetried.bytes + reopened.bytes };
  } finally { await fs.rm(root, { force: true, recursive: true, maxRetries: 3 }); }
}

(async () => {
  const memory = await fs.statfs('/dev/shm');
  assert(memory.bavail * memory.bsize >= 3 * bytes, 'Benchmark needs at least 690 MB of available shared memory.');
  const result = { platform: process.platform, arch: process.arch, installerBytes: bytes,
    before: await run(before), after: await run(after) };
  console.log(JSON.stringify(result, null, 2));
  assert.equal(result.after.totalPayloadBytes, bytes);
  assert.equal(result.after.reopened.retainedBytes, bytes);
})().catch(error => { console.error(error); process.exitCode = 1; });
