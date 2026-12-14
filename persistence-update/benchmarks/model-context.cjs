// Run from a built Linux checkout, including when comparing an older commit.
// No model, external requests, existing project or personal Pi profile needed.
'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { _electron: electron, expect } = createRequire(path.resolve('package.json'))('@playwright/test');
const sizes = process.argv.slice(2).map(Number);
if (!sizes.length) sizes.push(8192, 12288, 16384, 32768, 65536);
assert(process.platform === 'linux' && fs.existsSync('dist/main/index.js'));
assert(sizes.every(n => Number.isSafeInteger(n) && n > 0));

async function sample(contextWindow, permission, persistent) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fate-write-probe-'));
  const project = path.join(root, 'project');
  const data = path.join(root, 'data');
  const env = {
    HOME: root, TMPDIR: root, PI_CODING_AGENT_DIR: path.join(root, 'agent'), FATE_GUI_DATA_DIR: data,
    FATE_STATE_PERSISTENCE: 'native-durable', FATE_NEW_INSTANCE: '1', PI_OFFLINE: '1',
    GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', PATH: path.dirname(process.execPath) + ':/usr/bin:/bin',
    SHELL: '/bin/bash', LANG: 'C.UTF-8', DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY,
  };
  let app;
  try {
    fs.mkdirSync(project);
    fs.mkdirSync(data);
    const git = (...args) => execFileSync('git', args, { cwd: project, env, stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(project, 'file.md'), 'Tamarack · Friday 09:30–19:15\nLinden · Friday 08:00–18:40\n');
    git('add', 'file.md');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture');
    const save = (file, value) => fs.writeFileSync(path.join(data, file), JSON.stringify(value), { mode: 0o600 });
    save('trusted-projects.json', { version: 1, paths: [fs.realpathSync(project)] });
    save('settings.json', { themeId: 'graphite', appearance: 'dark', thinkingLevel: 'medium', terminalShell: null,
      skinId: 'default', defaultModel: 'local/qwen3-instruct', webSearchEnabled: false, reduceMotion: false, confirmRiskyCommands: true });
    const baseUrl = 'http://127.0.0.1:1/v1';
    save('models.json', { providers: { local: { baseUrl, api: 'openai-completions', apiKey: 'offline-fixture',
      models: [{ id: 'qwen3-instruct', name: 'Qwen3 4B Instruct', reasoning: false, contextWindow, maxTokens: 4000 }] } } });
    app = await electron.launch({ env, args: [process.cwd(), '--new-instance', '--user-data-dir=' + path.join(root, 'profile'),
      '--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking', '--disable-gpu'], timeout: 45000 });
    const probe = await app.evaluateHandle(({ session }, endpoint) => {
      const result = {};
      session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, cb) => cb({ cancel: true }));
      globalThis.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : input?.url ?? String(input);
        if (!url.startsWith(endpoint + '/')) throw Error('Offline fixture');
        const payload = JSON.parse(init.body);
        if (payload.tools?.length && !result.requestBytes) {
          result.maxTokens = payload.max_tokens ?? payload.max_completion_tokens;
          result.requestBytes = Buffer.byteLength(init.body);
          result.toolBytes = Buffer.byteLength(JSON.stringify(payload.tools));
          result.tools = payload.tools.map(tool => tool.function.name);
        }
        return new Promise((_, reject) => {
          const stop = () => reject(new DOMException('Probe ended', 'AbortError'));
          if (init.signal?.aborted) stop();
          else init.signal?.addEventListener('abort', stop, { once: true });
        });
      };
      return result;
    }, baseUrl);
    const page = await app.firstWindow();
    await expect(page.locator('[data-bridge-status="ready"]')).toBeVisible({ timeout: 45000 });
    await page.evaluate(folder => window.piDesktop.openProject(folder), project);
    await page.locator('.folder-open[aria-current="true"]').click();
    await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getRuntimeState()).status), { timeout: 30000 }).toBe('ready');
    const actual = await page.evaluate(async ({ level, persistence }) => {
      const state = await window.piDesktop.setPermissionLevel(level);
      await window.piDesktop.prompt({ behavior: 'prompt', ...(persistence ? { persistence: true } : {}),
        text: 'Check the opening hours in file.md. Which shop closes later on Friday, at what time, and by how many minutes? Answer briefly. Leave the files unchanged.' });
      return state.permissionLevel;
    }, { level: permission, persistence: persistent });
    assert.equal(actual, permission);
    await expect.poll(() => probe.evaluate(data => !!data.requestBytes), { timeout: 30000 }).toBe(true);
    const row = await probe.jsonValue();
    assert.equal(row.tools.includes('persistence_complete'), persistent);
    assert.equal(row.tools.includes('bash'), permission === 'full-access');
    assert(Number.isSafeInteger(row.maxTokens));
    await page.evaluate(() => window.piDesktop.abort());
    return { contextWindow, permission, persistent, ...row };
  } finally {
    try { await app?.close(); }
    finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
}

async function run() {
  for (const persistent of [true, false]) {
    for (const permission of ['read-only', 'full-access']) {
      for (const size of sizes) process.stdout.write(JSON.stringify(await sample(size, permission, persistent)) + '\n');
    }
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
