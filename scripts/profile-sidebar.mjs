// Exercise the production desktop with a private profile, local transcripts and no provider.
// Run in the root of a built checkout. For comparisons, use the same script for both versions.
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const usage = 'Usage: node scripts/profile-sidebar.mjs [folders=24] [sessions=64] [rounds=8]';
if (process.argv.includes('--help')) {
  console.log(usage);
  process.exit(0);
}

const [folders = 24, sessions = 64, rounds = 8] = process.argv.slice(2).map(Number);
if (process.platform !== 'linux') throw new Error('The sidebar profile requires Linux and a display.');
if (process.argv.length > 5 || ![folders, sessions, rounds].every(Number.isSafeInteger)
  || folders < 2 || folders > 200 || sessions < 1 || sessions > 200 || rounds < 2 || rounds > 40) {
  throw new Error(usage + '\nExpected 2–200 folders, 1–200 chats and 2–40 repetitions.');
}

const require = createRequire(path.resolve('package.json'));
const { _electron: electron, expect } = require('@playwright/test');
const root = await realpath(await mkdtemp(path.join(tmpdir(), 'fate-sidebar-perf-')));
const dir = (name) => path.join(root, name);
const projects = Array.from({ length: folders }, (_, index) => ({ name: 'team-' + index, path: dir('team-' + index) }));
const project = projects[0].path;

function transcript(cwd, index) {
  const id = path.basename(cwd) + '-thread-' + index;
  const start = Date.parse('2026-02-01T16:00:00Z') + index * 1000;
  const timestamp = new Date(start).toISOString();
  const entries = [
    { type: 'session', version: 3, id, cwd, timestamp },
    { type: 'session_info', id: 'title', parentId: null, name: 'Release check ' + index, timestamp },
    {
      type: 'message', id: 'question', parentId: 'title', timestamp,
      message: { role: 'user', content: [{ type: 'text', text: 'Review release notes ' + index }], timestamp: start },
    },
  ];
  return entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n';
}

async function seed() {
  await mkdir(dir('data'));
  await mkdir(dir('home'));
  for (const { path: cwd } of projects) {
    await mkdir(cwd);
    const key = '--' + cwd.replace(/^[/\\]/u, '').replace(/[/\\:]/gu, '-') + '--';
    const folder = path.join(dir('agent'), 'sessions', key);
    await mkdir(folder, { recursive: true });
    await Promise.all(Array.from({ length: cwd === project ? sessions : 1 }, (_, index) =>
      writeFile(path.join(folder, index + '.jsonl'), transcript(cwd, index))));
  }
  await writeFile(dir('data/trusted-projects.json'), JSON.stringify({ version: 1, paths: projects.map((item) => item.path) }));
  await writeFile(dir('data/recent-project.json'), JSON.stringify({ path: project }));
}

async function ready(page) {
  await expect(page.locator('[data-bridge-status="ready"]')).toBeVisible({ timeout: 45_000 });
  await expect.poll(() => page.evaluate(async () => {
    const state = await window.piDesktop.getRuntimeState();
    return [state.project?.path, state.status, state.sessions?.length];
  }), { timeout: 30_000 }).toEqual([project, expect.stringMatching(/^(ready|auth-required)$/u), sessions]);
}

async function measure(page, cdp, expanded) {
  const active = page.locator('.folder-group--active');
  if ((await active.getAttribute('class')).includes('folder-group--expanded') !== expanded) {
    await active.locator('.folder-chevron').click();
  }
  if (expanded) await expect(active.locator('.session-row').first()).toBeAttached({ timeout: 12_000 });
  else await expect(active.locator('.session-row')).toHaveCount(0);

  const metrics = async () => {
    const result = await cdp.send('Performance.getMetrics');
    return Object.fromEntries(result.metrics.map((metric) => [metric.name, metric.value]));
  };
  // One round opens and closes the same background folder. Frame timing
  // includes a refresh cycle and is distinct from processor time.
  const toggle = (count) => page.evaluate(async (iterations) => {
    const times = [];
    const folder = document.querySelector('.folder-group:not(.folder-group--active)');
    const button = folder.querySelector('.folder-chevron');
    for (let index = 0; index < iterations * 2; index++) {
      const start = performance.now();
      button.click();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      times.push(performance.now() - start);
      if (Boolean(folder.querySelector('.session-row')) !== (index % 2 === 0)) throw new Error('Unexpected folder expansion');
    }
    return times;
  }, count);

  await toggle(1);
  await cdp.send('HeapProfiler.collectGarbage');
  const before = await metrics();
  const times = await toggle(rounds);
  const after = await metrics();
  return {
    expanded, times, operations: times.length,
    scriptMs: (after.ScriptDuration - before.ScriptDuration) * 1000,
    taskMs: (after.TaskDuration - before.TaskDuration) * 1000,
    layoutMs: (after.LayoutDuration - before.LayoutDuration) * 1000,
    heapAtStart: before.JSHeapUsedSize, heapAtEnd: after.JSHeapUsedSize,
  };
}

let app;
try {
  await seed();
  const env = {
    HOME: dir('home'), USERPROFILE: dir('home'), XDG_CONFIG_HOME: dir('config'),
    XDG_DATA_HOME: dir('share'), XDG_CACHE_HOME: dir('cache'), FATE_GUI_DATA_DIR: dir('data'),
    FATE_LOCK_DIR: dir('locks'), PI_CODING_AGENT_DIR: dir('agent'), PI_AGENT_DIR: dir('agent'), PI_CONFIG_DIR: dir('pi'),
    PI_OFFLINE: '1', TMPDIR: root, VITE_DEV_SERVER_URL: '', GIT_CONFIG_NOSYSTEM: '1',
  };
  for (const key of ['PATH', 'SHELL', 'LANG', 'DISPLAY', 'XAUTHORITY']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  app = await electron.launch({
    executablePath: require('electron'), env,
    args: [
      '--user-data-dir=' + dir('chromium'), '--new-instance', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost',
      path.resolve('dist/main/index.js'), '--project=' + project,
    ],
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await app.evaluate(({ session }) => session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*'] }, (_request, done) => done({ cancel: true })));
  await ready(page);
  await page.evaluate((items) => {
    const expandedByPath = Object.fromEntries(items.map((item) => [item.path, false]));
    localStorage.setItem('pi-desktop-projects-v1', JSON.stringify({ version: 0, state: { projects: items, expandedByPath } }));
  }, projects);
  await page.reload();
  await ready(page);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('.folder-group')).toHaveCount(folders, { timeout: 30_000 });
  await expect(page.locator('.folder-group .folder-count')).toHaveCount(folders, { timeout: 30_000 });
  const counts = await page.locator('.folder-group .folder-count').allTextContents();
  expect(counts.map(Number)).toEqual([sessions, ...Array(folders - 1).fill(1)]);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const results = [await measure(page, cdp, false), await measure(page, cdp, true)];
  expect(errors).toEqual([]);
  console.log('FATE_SIDEBAR_TIMING', JSON.stringify({ folders, seeded: sessions, active: Number(counts[0]), rounds, results }));
} finally {
  try { await app?.close(); }
  finally { await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
}
