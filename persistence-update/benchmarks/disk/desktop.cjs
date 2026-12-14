// From a Fate UI checkout with frozen dependencies. Linux, local trusted packaged build.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { _electron: electron, expect } = createRequire(path.resolve('package.json'))('@playwright/test');
const [executable, backend = 'legacy-json', scenario = 'idle', span = '120'] = process.argv.slice(2);
assert(executable && ['legacy-json', 'native-durable'].includes(backend));
assert(['idle', 'home', 'stream', 'pty', 'check'].includes(scenario));
const seconds = Number(span);
assert(Number.isInteger(seconds) && seconds >= 1 && seconds <= 600);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fate-write-probe-'));
const project = path.join(root, 'project');
const data = path.join(root, 'data');
const env = {
  HOME: root,
  USERPROFILE: root,
  APPDATA: root,
  LOCALAPPDATA: root,
  TMP: root,
  TEMP: root,
  TMPDIR: root,
  XDG_CONFIG_HOME: path.join(root, 'config'),
  XDG_CACHE_HOME: path.join(root, 'cache'),
  XDG_DATA_HOME: path.join(root, 'share'),
  PI_CODING_AGENT_DIR: path.join(root, 'agent'),
  FATE_GUI_DATA_DIR: data,
  FATE_NEW_INSTANCE: '1',
  PI_OFFLINE: '1',
  FATE_STATE_PERSISTENCE: backend,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  PATH: path.dirname(process.execPath) + ':/usr/bin:/bin',
  SHELL: '/bin/bash',
};
for (const k of ['LANG', 'DISPLAY', 'XAUTHORITY', 'LC_ALL']) if (process.env[k]) env[k] = process.env[k];
const report = (data) => console.log(JSON.stringify({ ms: Date.now(), ...data }));
const save = (sub, x) => fs.writeFileSync(path.join(data, sub), JSON.stringify(x), { mode: 0o600 });
function setup() {
  fs.mkdirSync(project);
  fs.mkdirSync(data);
  const git = (...args) => execFileSync('git', args, { cwd: project, env, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(project, 'file.md'), 'Test\n');
  git('add', 'file.md');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Initial file');
  save('settings.json', {
    appearance: 'dark',
    defaultModel: 'orchard/spring',
    thinkingLevel: 'medium',
    terminalShell: null,
    webSearchEnabled: false,
    reduceMotion: false,
    confirmRiskyCommands: true,
  });
  save('models.json', {
    providers: {
      orchard: {
        baseUrl: 'http://127.0.0.1:1/v1',
        api: 'openai-completions',
        apiKey: 'offline-qa-example',
        models: [{ id: 'spring', name: 'Orchard Spring', reasoning: true, contextWindow: 128000, maxTokens: 4000 }],
      },
    },
  });
}
function disk(pid, procs) {
  let storage = 0,
    cancelled = 0,
    alive = 0;
  for (const id of procs) {
    try {
      const io = fs.readFileSync('/proc/' + id + '/io', 'ascii');
      storage += Number(/^write_bytes: (\d+)/m.exec(io)[1]);
      cancelled += Number(/^cancelled_write_bytes: (\d+)/m.exec(io)[1]);
      alive++;
    } catch (e) {
      if (id === pid || e.code !== 'ENOENT') throw e;
    }
  }
  return { storage, cancelled, alive };
}
async function run() {
  setup();
  const app = await electron.launch({
    executablePath: path.resolve(executable),
    env,
    args: [
      '--user-data-dir=' + path.join(root, 'profile'),
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
      '--disable-background-networking',
      '--new-instance',
    ],
    timeout: 45000,
  });
  const errors = [];
  let page;
  try {
    page = await app.firstWindow();
    assert(await app.evaluate(({ app }) => app.isPackaged));
    const pid = app.process().pid;
    report({ root, backend, scenario, pid, seconds });
    const mark = async (phase) => {
      const metrics = await app.evaluate(({ app }) => app.getAppMetrics().map((m) => m.pid));
      report({ phase, ...disk(pid, new Set([pid, ...metrics])) });
    };
    const state = await app.evaluateHandle(({ dialog, session, shell }, folder) => {
      const trace = { calls: [], messages: [], prompts: [] };
      session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) =>
        done({ cancel: true }),
      );
      shell.openExternal = async () => {
        throw Error('Offline');
      };
      globalThis.fetch = async (input, request) => {
        const url = typeof input === 'string' ? input : (input?.url ?? String(input));
        if (!url.startsWith('http://127.0.0.1:1/v1/')) throw Error('Offline');
        const data = JSON.parse(request.body);
        const main = data.tools?.some((x) => x.function?.name === 'bash');
        trace.calls.push({
          model: data.model,
          bash: !!main,
          partial: data.messages.some((m) => m.role === 'tool' && JSON.stringify(m).includes('Fate UI omitted')),
          resultBytes: data.messages.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m).length),
        });
        const chunk = (delta, finish_reason = null) =>
          'data: ' +
          JSON.stringify({
            id: 'chatcmpl-demo',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: data.model,
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          '\n\n';
        const command = main && trace.messages.shift();
        const body = command
          ? chunk({
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: 'call_qa' + trace.calls.length,
                  type: 'function',
                  function: { name: 'bash', arguments: JSON.stringify({ command, timeout: 60 }) },
                },
              ],
            }) + chunk({}, 'tool_calls')
          : chunk({
              role: 'assistant',
              content: main ? 'Probe done ' + trace.calls.filter((x) => x.bash).length + '.' : 'Test title',
            }) + chunk({}, 'stop');
        return new Response(body + 'data: [DONE]\n\n', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      };
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
      dialog.showMessageBox = async (owner, options) => {
        const o = options || owner;
        trace.prompts.push(o.title);
        return { response: /trust/i.test(o.title || '') ? 0 : (o.cancelId ?? 1), checkboxChecked: false };
      };
      return trace;
    }, project);
    page.on('pageerror', (e) => errors.push(e.message));
    const role = (role, name) => page.getByRole(role, { name, exact: typeof name === 'string' }).first();
    const click = (name) => role('button', name).click({ timeout: 17000 });
    const send = async (msg, n) => {
      await page.locator('#pi-composer').fill(msg);
      await click('Send message');
      await expect(page.getByText('Probe done ' + n + '.', { exact: true }).first()).toBeVisible({
        timeout: 65000,
      });
    };
    await expect(page.locator('[data-bridge-status="ready"]')).toBeVisible({ timeout: 45000 });
    await mark('ready');
    if (scenario !== 'home') {
      await click('Open project');
      await role('textbox', 'Message Pi').waitFor({ timeout: 20000 });
      await wait(550);
      await send('Hello', 1);
      await mark('firstChat');
    }
    if (scenario === 'idle' || scenario === 'home') {
      await wait(15000);
      for (let i = 0; i <= seconds; i++) {
        if (i) await wait(1000);
        await mark('idle-' + i);
      }
    }
    if (scenario === 'stream' || scenario === 'pty') {
      assert(seconds <= 30);
      const size = Number(process.argv[6] || 200);
      assert([8, 200, 2048, 8192, 250880].includes(size));
      fs.copyFileSync(path.join(__dirname, 'produce.cjs'), path.join(project, 'probe.cjs'));
      const command = 'node probe.cjs ' + size + ' ' + seconds;
      const tty = scenario === 'pty';
      let term;
      if (tty) {
        await click('Open terminal');
        term = role('region', 'Manual integrated terminal');
        await term.getByRole('button', { name: 'Start manual shell', exact: true }).click();
        await expect(term.locator('.xterm-screen')).toBeVisible({ timeout: 15000 });
        await term.locator('.xterm-helper-textarea').focus();
        await page.keyboard.type(command + ' tty');
      } else {
        await state.evaluate((s, c) => {
          s.messages.push(c);
        }, command);
      }
      await wait(1800);
      await mark('start');
      if (tty) {
        await page.keyboard.press('Enter');
        await expect(term.locator('.xterm-rows')).toContainText('PROBE_OK', { timeout: 61000 });
      } else {
        await send('Run the local check', 3);
        const t = await state.jsonValue();
        assert(t.calls.at(-1).resultBytes.at(-1) > 0);
      }
      await mark('finished');
      await wait(2200);
      const logs = fs
        .readdirSync(root)
        .filter((n) => n.startsWith('pi-bash-'))
        .map((n) => path.join(root, n));
      const files = logs.map((file) => fs.statSync(file).size);
      const partial = !!(await state.jsonValue()).calls.at(-1)?.partial;
      report({ size, ticks: seconds, files, partial });
      if (!tty && size >= 200) {
        assert.equal(logs.length, 1);
        const fd = fs.openSync(logs[0], 'r'),
          tail = Buffer.alloc(65536);
        try {
          assert.equal(fs.readSync(fd, tail, 0, tail.length, files[0] - tail.length), tail.length);
        } finally {
          fs.closeSync(fd);
        }
        assert(tail.toString().endsWith('tick' + String(seconds).padStart(3, '0') + '\n'));
        if (partial) {
          assert(files[0] <= 16 * 1024 * 1024 && size > 16384);
          assert(tail.includes('bytes omitted by Fate UI'));
        } else {
          assert.deepEqual(files, [size * 1024 + seconds * 8]);
        }
      } else assert.deepEqual(files, []);
    }
    report({ trace: await state.jsonValue(), errors });
    assert.deepEqual(errors, []);
    await mark('end');
  } catch (e) {
    if (page)
      console.error(
        await page
          .evaluate(() => [
            document.body.innerText.slice(0, 630),
            [...document.querySelectorAll('button')]
              .map((e) => e.getAttribute('aria-label') || e.title || e.innerText)
              .join('|')
              .slice(0, 910),
          ])
          .catch(() => []),
      );
    throw e;
  } finally {
    await app.close();
  }
}
run().catch((e) => {
  console.error(e.message.slice(0, 650));
  process.exitCode = 1;
});
