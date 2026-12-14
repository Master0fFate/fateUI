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
const history = process.argv.includes('--history');
const sizes = process.argv.slice(2).filter(item => item !== '--history').map(Number);
if (!sizes.length) sizes.push(8192, 12288, 16384, ...(history ? [] : [32768, 65536]));
assert(process.platform === 'linux' && fs.existsSync('dist/main/index.js'));
assert(sizes.every(n => Number.isSafeInteger(n) && n > 0));

async function sample(contextWindow, permission, persistent, usage) {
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
    if (history) {
      const schedule = '# Shop hours\nTamarack · Friday 09:30–19:15 · Saturday 10:00–13:00\nLinden · Friday 08:00–18:40 · Saturday 12:00–21:30\n';
      const note = 'Note: These opening hours are set annually.\n'.repeat(25).slice(0, 730);
      for (let i = 1; i <= 12; i++) fs.writeFileSync(path.join(project, 'schedule-' + i + '.md'), 'Location ' + i + '\n' + schedule + '\n' + note);
    }
    git('add', '.');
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
    const probe = await app.evaluateHandle(({ session }, { endpoint, report }) => {
      const result = { done: false, steps: [] };
      let mainCalls = 0;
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
        if (report) {
          const main = Boolean(payload.tools?.length);
          const index = result.steps.length + 1;
          const bytes = Buffer.byteLength(init.body);
          const kind = main ? 'main' : mainCalls ? 'summary' : 'title';
          result.steps.push({ kind, limit: payload.max_tokens ?? payload.max_completion_tokens, bytes });
          if (main) mainCalls++;
          if (mainCalls <= 13 && index <= 42) {
            const tool = mainCalls === 13 ? 'persistence_status' : 'read';
            const args = tool === 'read' ? { path: 'schedule-' + mainCalls + '.md' } : {};
            const delta = main
              ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_' + index, type: 'function', function: { name: tool, arguments: JSON.stringify(args) } }] }
              : { role: 'assistant', content: mainCalls
                ? 'All schedules checked so far list Tamarack as open until 19:15, which is 35 minutes later than Linden. Check the rest and report a single answer.'
                : 'Compare the opening hours' };
            const chunk = { id: 'chatcmpl-' + index, created: 1780772403, object: 'chat.completion.chunk', model: payload.model,
              choices: [{ index: 0, delta, finish_reason: main ? 'tool_calls' : 'stop' }] };
            if (report === 'reported') {
              const inputTokens = Math.ceil(bytes / 3.7);
              chunk.usage = { prompt_tokens: inputTokens, completion_tokens: 24, total_tokens: inputTokens + 24 };
            }
            return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
          }
        }
        if (result.requestBytes) result.done = true;
        return new Promise((_, reject) => {
          const stop = () => reject(new DOMException('Probe ended', 'AbortError'));
          if (init.signal?.aborted) stop();
          else init.signal?.addEventListener('abort', stop, { once: true });
        });
      };
      return result;
    }, { endpoint: baseUrl, report: usage });
    const page = await app.firstWindow();
    await expect(page.locator('[data-bridge-status="ready"]')).toBeVisible({ timeout: 45000 });
    await page.evaluate(folder => window.piDesktop.openProject(folder), project);
    await page.locator('.folder-open[aria-current="true"]').click();
    await expect.poll(() => page.evaluate(async () => (await window.piDesktop.getRuntimeState()).status), { timeout: 30000 }).toBe('ready');
    const actual = await page.evaluate(async ({ level, persistence, long }) => {
      const state = await window.piDesktop.setPermissionLevel(level);
      await window.piDesktop.prompt({ behavior: 'prompt', ...(persistence ? { persistence: true } : {}),
        text: long ? 'Read schedules 1 to 12 in schedule-N.md. Compare the Friday closing times. Leave the files unchanged.'
          : 'Check the opening hours in file.md. Which shop closes later on Friday, at what time, and by how many minutes? Answer briefly. Leave the files unchanged.' });
      return state.permissionLevel;
    }, { level: permission, persistence: persistent, long: history });
    assert.equal(actual, permission);
    // Electron's inspector can lose the evaluation promise during collection.
    // Retry only the snapshot, never the prompt or the tool call.
    let snapshot;
    await expect.poll(async () => {
      try {
        snapshot = await probe.jsonValue();
        return snapshot.done;
      } catch (error) {
        if (String(error).includes('Resulting promise was garbage collected')) return false;
        throw error;
      }
    }, { timeout: 60000 }).toBe(true);
    const { done, steps, ...row } = snapshot;
    assert(done);
    assert.equal(row.tools.includes('persistence_complete'), persistent);
    if (persistent && contextWindow < 10240 && permission === 'full-access') {
      assert(row.tools.includes('bash') || row.tools.includes('tool_search'));
    } else assert.equal(row.tools.includes('bash'), permission === 'full-access');
    assert(Number.isSafeInteger(row.maxTokens));
    await page.evaluate(() => window.piDesktop.abort());
    if (history) {
      assert.equal(steps.filter(step => step.kind === 'main').length, 14);
      return { contextWindow, permission, usage, steps };
    }
    return { contextWindow, permission, persistent, ...row };
  } finally {
    try { await app?.close(); }
    finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
}

async function run() {
  if (history) {
    for (const permission of ['read-only', 'full-access']) for (const usage of ['missing', 'reported']) {
      for (const size of sizes) process.stdout.write(JSON.stringify(await sample(size, permission, true, usage)) + '\n');
    }
    return;
  }
  for (const persistent of [true, false]) {
    for (const permission of ['read-only', 'full-access']) {
      for (const size of sizes) process.stdout.write(JSON.stringify(await sample(size, permission, persistent)) + '\n');
    }
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
