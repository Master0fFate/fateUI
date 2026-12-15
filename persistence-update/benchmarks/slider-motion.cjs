// Compare trusted production builds on Linux. See the release QA report for instructions.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const { createRequire } = require('node:module');
const fromProject = createRequire(path.resolve('package.json'));
const { _electron: electron, expect } = fromProject('@playwright/test');
const [before, after, output] = process.argv.slice(2);
assert(process.platform === 'linux' && process.env.DISPLAY);
assert(before && after && output, 'Pass the two built checkout roots, then a new output directory.');
for (const project of [before, after]) assert(fs.existsSync(path.resolve(project, 'dist/main/index.js')));
fs.mkdirSync(output, { mode: 0o700 });
const hz = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim());
assert(hz > 0);

// Only count processes alive at both boundaries. Record any churn with the sample.
async function cpuStamp(app) {
  const ids = await app.evaluate(({ app }) => app.getAppMetrics().map(row => row.pid));
  return Object.fromEntries(ids.map(pid => {
    const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return [pid, Number(fields[11]) + Number(fields[12])];
  }));
}

function setup(root, skin) {
  const project = path.join(root, 'project');
  const data = path.join(root, 'data');
  const env = {
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    TMPDIR: root, XDG_CONFIG_HOME: path.join(root, 'config'), XDG_CACHE_HOME: path.join(root, 'cache'),
    XDG_DATA_HOME: path.join(root, 'share'), PI_CODING_AGENT_DIR: path.join(root, 'agent'),
    FATE_GUI_DATA_DIR: data, FATE_NEW_INSTANCE: '1', PI_OFFLINE: '1', FATE_STATE_PERSISTENCE: 'native-durable',
    PATH: path.dirname(process.execPath) + ':/usr/bin:/bin', SHELL: '/bin/bash',
  };
  for (const key of ['LANG', 'DISPLAY', 'XAUTHORITY', 'LC_ALL']) if (process.env[key]) env[key] = process.env[key];
  fs.mkdirSync(data);
  fs.mkdirSync(project);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: project, env });
  const save = (name, info) => fs.writeFileSync(path.join(data, name), JSON.stringify(info), { mode: 0o600 });
  save('settings.json', {
    defaultModel: 'orchard/spring', appearance: 'dark', thinkingLevel: 'medium', terminalShell: null,
    webSearchEnabled: false, reduceMotion: false, confirmRiskyCommands: true,
    ...(skin === 'night' ? { skinId: 'dreamcore', themeId: 'monochrome' } : {}),
  });
  save('models.json', { providers: { orchard: {
    baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'offline-qa-example',
    models: [{ id: 'spring', name: 'Orchard Spring', reasoning: true, contextWindow: 128000, maxTokens: 4000 }],
  } } });
  return { project, env };
}

async function compare(skin, variant, pair) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fate-pulse-'));
  const prefix = path.join(output, [skin, variant, pair].join('-'));
  let app;
  try {
    const { project, env } = setup(root, skin);
    app = await electron.launch({
      executablePath: fromProject('electron'), env,
      args: [path.resolve(variant === 'before' ? before : after), '--user-data-dir=' + path.join(root, 'profile'),
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', '--disable-background-networking', '--new-instance'],
      timeout: 45000,
    });
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const state = await app.evaluateHandle(({ dialog, session, shell }, folder) => {
      const trace = { calls: 0 };
      session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, done) => done({ cancel: true }));
      shell.openExternal = async () => { throw Error('Offline'); };
      const offline = async () => { trace.calls++; throw Error('Offline'); };
      globalThis.fetch = offline;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
      dialog.showMessageBox = async (owner, options) => {
        const o = options || owner;
        return { response: /trust/i.test(o.title || '') ? 0 : (o.cancelId ?? 1), checkboxChecked: false };
      };
      return trace;
    }, project);
    const button = name => page.getByRole('button', { name, exact: true }).first();
    await expect(page.locator('[data-bridge-status="ready"]')).toBeVisible({ timeout: 45000 });
    await button('Open project').click();
    await page.getByRole('textbox', { name: 'Message Pi' }).waitFor({ timeout: 20000 });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await wait(950);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
    const effort = page.getByRole('slider', { name: 'Reasoning level' });
    const pulse = effort.locator('.effort-pulse');
    const gpu = await app.evaluate(({ app }) => app.getGPUFeatureStatus().gpu_compositing);
    const scale = await page.evaluate(() => window.devicePixelRatio);
    const sample = async (label, seconds) => {
      await wait(850);
      const elements = await page.evaluate(() => {
        const el = document.documentElement;
        const mask = document.querySelector('.effort-pulse');
        const running = document.getAnimations().filter(a => a.playState === 'running' && a.animationName?.startsWith('effort-'));
        return {
          skin: el.dataset.skinId, kind: el.dataset.persistencePulse,
          rail: document.querySelector('.effort-slider-rail')?.getBoundingClientRect().width ?? null,
          beam: mask?.getBoundingClientRect().width ?? null, layers: mask?.querySelectorAll(':scope > i > span').length ?? 0,
          active: running.map(a => [a.animationName, a.effect.getTiming().duration]),
        };
      });
      if (label === 'active') {
        assert(elements.beam >= elements.rail && elements.rail > 50);
        assert.equal(elements.active.length, 3);
        assert.equal(elements.skin, skin === 'night' ? 'dreamcore' : 'default');
        assert.equal(elements.kind, skin === 'night' ? 'dither' : 'wave');
        assert.equal(elements.layers, variant === 'before' ? 0 : 2);
      } else assert.equal(elements.active.length, 0);
      const cpu0 = await cpuStamp(app);
      const m = await metrics();
      const intervals = await page.evaluate(ms => new Promise(resolve => {
        const list = [];
        let start, prev;
        function frame(t) {
          if (start === undefined) start = t;
          else list.push(Number((t - prev).toFixed(2)));
          prev = t;
          if (t - start < ms) requestAnimationFrame(frame);
          else resolve(list);
        }
        requestAnimationFrame(frame);
      }), seconds * 1000);
      const n = await metrics();
      const cpu1 = await cpuStamp(app);
      const keys = Object.keys(cpu0).filter(k => k in cpu1);
      const changed = Object.keys(cpu0).length + Object.keys(cpu1).length - 2 * keys.length;
      const cpuMs = keys.reduce((sum, k) => sum + cpu1[k] - cpu0[k], 0) * 1000 / hz;
      assert(Number.isFinite(cpuMs) && cpuMs >= 0);
      const metricsToKeep = ['LayoutCount', 'RecalcStyleCount', 'LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration', 'TaskDuration'];
      const changes = Object.fromEntries(metricsToKeep.map(k => [k, Number((n[k] - m[k]).toFixed(5))]));
      const sorted = intervals.slice().sort((a, b) => a - b);
      const data = {
        variant, pair, skin, gpu, scale, label, seconds, cpuMs, changed, hz, callbacks: intervals.length,
        p50: sorted[Math.floor(sorted.length * .5)], p95: sorted[Math.floor(sorted.length * .95)],
        over50: sorted.filter(t => t > 50).length, changes,
      };
      console.log(JSON.stringify(data));
      fs.writeFileSync(prefix + '-' + label + '.json', JSON.stringify({ data, elements, intervals }));
    };
    await button('Model and reasoning settings').click();
    await effort.press('End');
    await expect(effort).toHaveAttribute('aria-valuetext', 'Persistence');
    await expect(pulse).toBeVisible();
    await sample('active', 9);
    if (pair === 1) {
      // Freeze matching phases outside the measured interval.
      for (const stop of [5, 15, 23, 36, 48, 57, 72, 82, 92]) {
        await pulse.evaluate((el, stop) => {
          for (const a of el.getAnimations({ subtree: true })) {
            a.pause();
            a.currentTime = a.effect.getTiming().duration * (a.animationName === 'effort-ignite' ? 2 : stop / 100);
          }
        }, stop);
        await wait(170);
        await effort.screenshot({ path: prefix + '-' + String(stop).padStart(2, '0') + '.png' });
      }
      await pulse.evaluate(el => { for (const a of el.getAnimations({ subtree: true })) a.play(); });
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(pulse).toBeHidden();
    await expect(effort).toHaveAttribute('aria-valuetext', 'Persistence');
    if (pair === 1) await sample('reduced', 2);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect(pulse).toBeVisible();
    await effort.press('ArrowLeft');
    await expect(pulse).toHaveCount(0);
    if (pair === 1) await sample('ordinary', 2);
    await effort.press('End');
    await expect(pulse).toBeVisible();
    await effort.press('Escape');
    await expect(effort).toBeHidden();
    if (pair === 1) await sample('closed', 2);
    assert.equal((await state.jsonValue()).calls, 0);
    assert.deepEqual(errors, []);
  } finally {
    try { await app?.close(); }
    finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
  }
}

async function run() {
  for (let pair = 1; pair <= 5; pair++) {
    for (const skin of ['night', 'default']) {
      const order = ['before', 'after'];
      if ((skin === 'default') === (pair % 2 === 0)) order.reverse();
      for (const variant of order) await compare(skin, variant, pair);
    }
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
