'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { setTimeout: wait } = require('node:timers/promises');
const { chromium, expect } = createRequire(path.resolve('package.json'))('@playwright/test');
const [cli, backend = 'native-durable', mode = 'observer', span = '120'] = process.argv.slice(2);
const seconds = Number(span);
assert(
  cli && ['legacy-json', 'native-durable'].includes(backend) && ['observer', 'controller', 'chat'].includes(mode),
);
assert(Number.isInteger(seconds) && seconds > 0 && seconds <= 600);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fate-web-write-probe-'));
const project = path.join(root, 'project'),
  bin = path.join(root, 'bin');
for (const d of [project, bin]) fs.mkdirSync(d, { mode: 0o700 });
fs.symlinkSync('/usr/bin/git', path.join(bin, 'git'));
const env = {
  HOME: root,
  USERPROFILE: root,
  TMPDIR: root,
  TEMP: root,
  TMP: root,
  PI_OFFLINE: '1',
  XDG_CONFIG_HOME: path.join(root, 'config'),
  XDG_CACHE_HOME: path.join(root, 'cache'),
  XDG_DATA_HOME: path.join(root, 'share'),
  PATH: path.dirname(process.execPath) + ':' + bin,
  LANG: 'C.UTF-8',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
};
const options = { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] };
const profile = ['--profile', 'smoke'];
const workspace = ['--workspace', project, '--trust-workspace'];
const call = (command, ...args) =>
  execFileSync(process.execPath, [path.resolve(cli), command, ...profile, ...args], { ...options, timeout: 30000 });
const report = (x) => console.log(JSON.stringify({ ms: Date.now(), ...x }));
async function startChatFixture(seconds) {
  const { createServer: httpServer } = require('node:http');
  let ended = false,
    calls = 0;
  let finish;
  const done = new Promise((resolve) => {
    finish = resolve;
  });
  const http = httpServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
      res.writeHead(404);
      res.end();
      return;
    }
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const main = !!data.tools?.length;
    report({ call: ++calls, main, model: data.model });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const send = (delta, finish_reason = null) =>
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'chatcmpl-demo',
            object: 'chat.completion.chunk',
            created: Math.floor(Date.now() / 1000),
            model: 'spring',
            choices: [{ index: 0, delta, finish_reason }],
          }) +
          '\n\n',
      );
    if (main) {
      report({ phase: 'burst', bytes: 200 * 1024 });
      send({ role: 'assistant', content: 'x'.repeat(200 * 1024) });
      for (let i = 1; i <= seconds; i++) {
        await wait(1000);
        if (ended) return;
        report({ phase: 'tick-' + i, bytes: 8 });
        send({ content: 'tick' + String(i).padStart(3, '0') + '\n' });
      }
      await wait(1100);
      report({ phase: 'finish' });
    } else send({ role: 'assistant', content: 'Chat test' });
    send({}, 'stop');
    res.end('data: [DONE]\n\n');
    if (main) finish();
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const data = path.join(root, '.pi', 'fate-server', 'smoke', 'data');
  fs.mkdirSync(data, { mode: 0o700, recursive: true });
  const write = (file, value) => fs.writeFileSync(path.join(data, file), JSON.stringify(value), { mode: 0o600 });
  write('models.json', {
    providers: {
      orchard: {
        baseUrl: 'http://127.0.0.1:' + http.address().port + '/v1',
        api: 'openai-completions',
        apiKey: 'offline-qa-example',
        models: [
          { id: 'spring', name: 'Orchard Spring', reasoning: true, contextWindow: 128000, maxTokens: 64000 },
        ],
      },
    },
  });
  write('settings.json', {
    appearance: 'dark',
    defaultModel: 'orchard/spring',
    thinkingLevel: 'medium',
    terminalShell: null,
    webSearchEnabled: false,
    reduceMotion: false,
    confirmRiskyCommands: true,
  });
  return {
    done,
    close() {
      ended = true;
      http.closeAllConnections();
      http.close();
    },
  };
}
async function run() {
  const local = createServer();
  local.listen(0, '127.0.0.1');
  await once(local, 'listening');
  const port = local.address().port;
  await new Promise((resolve) => local.close(resolve));
  call('init', ...workspace, '--port', String(port), '--state-persistence', backend);
  const fixture = mode === 'chat' ? await startChatFixture(seconds) : null;
  const server = spawn(process.execPath, [path.resolve(cli), 'web', ...profile, ...workspace], options);
  const closed = once(server, 'exit');
  let browser,
    errors = [];
  const mark = (phase) => {
    const io = fs.readFileSync('/proc/' + server.pid + '/io', 'ascii');
    report({
      phase,
      storage: Number(/^write_bytes: (\d+)/m.exec(io)[1]),
      cancelled: Number(/^cancelled_write_bytes: (\d+)/m.exec(io)[1]),
    });
  };
  report({ root, backend, seconds, scenario: 'web-' + mode, pid: server.pid });
  const ready = new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Host startup timeout')), 30000);
    server.stdout.on('data', (chunk) => {
      output += chunk.toString();
      if (output.includes('"ready":true')) {
        clearTimeout(timer);
        resolve();
      }
    });
    server.on('exit', () => {
      clearTimeout(timer);
      reject(new Error('Host exited'));
    });
  });
  server.stderr.resume();
  try {
    await ready;
    const target = path.join(root, 'login.txt');
    call('auth-code', '--out-file', target);
    const code = fs.readFileSync(target, 'utf8').trim();
    fs.unlinkSync(target);
    browser = await chromium.launch({
      executablePath: '/usr/bin/chromium',
      headless: true,
      args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    });
    const p = await browser.newPage({ serviceWorkers: 'block' });
    p.on('pageerror', () => errors.push('browser error'));
    const origin = 'http://127.0.0.1:' + port;
    await p.route('**/*', (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
    await p.goto(origin);
    await p.getByLabel('One-time code').fill(code);
    await p.getByRole('button', { name: 'Sign in', exact: true }).click();
    const release = p.getByRole('button', { name: 'Release control', exact: true });
    const claim = p.getByRole('button', { name: 'Claim control', exact: true });
    await expect(claim).toBeEnabled({ timeout: 20000 });
    if (fixture) {
      await claim.click();
      await expect(release).toBeEnabled({ timeout: 15000 });
      const message = p.getByLabel('Message to selected host session');
      await expect(message).toBeEnabled({ timeout: 10000 });
      await message.fill('Test chat streaming once.');
      mark('start');
      await p.getByRole('button', { name: 'Send prompt', exact: true }).click();
      let timeout;
      try {
        await Promise.race([
          fixture.done,
          new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error('Did not finish chat streaming')), seconds * 1000 + 18000);
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
      await wait(2500);
      mark('end');
      await expect(p.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
      report({ size: 200, ticks: seconds });
    } else {
      await expect(p.getByText('Connect a model provider on the host.', { exact: true })).toBeVisible();
      if (mode === 'controller') {
        await claim.click();
        await expect(release).toBeEnabled({ timeout: 15000 });
      }
      await wait(10000);
      for (let i = 0; i <= seconds; i++) {
        if (i) await wait(1000);
        mark('idle-' + i);
      }
      await expect(p.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
      mark('end');
      if (mode === 'controller' && seconds >= 15) {
        await expect(claim).toBeEnabled();
        await claim.click();
        await expect(release).toBeEnabled();
        await release.click();
        await expect(claim).toBeEnabled();
      }
    }
    report({ errors });
    assert.deepEqual(errors, []);
  } finally {
    fixture?.close();
    if (browser) await browser.close();
    if (server.exitCode === null && !server.signalCode) server.kill('SIGTERM');
    const [exit] = await closed;
    assert.equal(exit, 0);
  }
}
run().catch((e) => {
  console.error(e.message.slice(0, 200));
  process.exitCode = 1;
});
