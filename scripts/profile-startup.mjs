import { _electron as electron, expect } from '@playwright/test';
import { access, mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { cpus, tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index], process.argv[index + 1]);
const runs = Number(args.get('--runs') ?? 3);
if (!Number.isSafeInteger(runs) || runs < 1 || runs > 20) throw new Error('--runs must be an integer from 1 to 20.');
const appMode = args.get('--app') ?? 'e2e';
if (!['desktop', 'e2e'].includes(appMode)) throw new Error('--app must be either e2e or desktop.');
const workload = args.get('--workload') ?? 'onboarding';
if (!['onboarding', 'restore'].includes(workload)) throw new Error('--workload must be either onboarding or restore.');
if (workload === 'restore' && appMode !== 'desktop') throw new Error('--workload restore requires --app desktop.');
const label = args.get('--label') ?? 'startup';
const output = path.resolve(args.get('--out') ?? `.parallax/performance/${label}.json`);
const entry = path.resolve(appMode === 'desktop' ? 'dist/main/index.js' : '.test-dist/main/index.js');
await access(entry);
const results = [];
for (let iteration = 1; iteration <= runs; iteration += 1) {
  const directory = await mkdtemp(path.join(tmpdir(), 'fate-startup-profile-'));
  const project = path.join(directory, 'project');
  const userData = path.join(directory, 'profile');
  const home = path.join(directory, 'home');
  const data = path.join(directory, 'fateGUI');
  const agent = path.join(directory, 'agent');
  const config = path.join(directory, 'config');
  const locks = path.join(directory, 'locks');
  let app;
  try {
    const directories = [project, userData, home, agent, config, locks, 'appData', 'localAppData', 'temp', 'xdgConfig', 'xdgData', 'xdgCache'];
    if (workload === 'restore') directories.push(data);
    await Promise.all(directories.map((name) => mkdir(path.resolve(directory, name))));
    const canonicalProject = workload === 'restore' ? path.normalize(await realpath(project)) : null;
    if (canonicalProject !== null) {
      await Promise.all([
        writeFile(path.join(data, 'trusted-projects.json'), JSON.stringify({ version: 1, paths: [canonicalProject] })),
        writeFile(path.join(data, 'recent-project.json'), JSON.stringify({ path: canonicalProject })),
      ]);
    }
    const started = performance.now();
    const env = { ...process.env };
    for (const name of Object.keys(env)) {
      if (/^(?:FATE_|PI_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$)/iu.test(name)) delete env[name];
    }
    Object.assign(env, {
      HOME: home,
      USERPROFILE: home,
      APPDATA: path.join(directory, 'appData'),
      LOCALAPPDATA: path.join(directory, 'localAppData'),
      TEMP: path.join(directory, 'temp'),
      TMP: path.join(directory, 'temp'),
      XDG_CONFIG_HOME: path.join(directory, 'xdgConfig'),
      XDG_DATA_HOME: path.join(directory, 'xdgData'),
      XDG_CACHE_HOME: path.join(directory, 'xdgCache'),
      FATE_GUI_DATA_DIR: data,
      FATE_LOCK_DIR: locks,
      PI_CODING_AGENT_DIR: agent,
      PI_AGENT_DIR: agent,
      PI_CONFIG_DIR: config,
      PI_OFFLINE: '1',
      VITE_DEV_SERVER_URL: '',
    });
    // A normal launch goes to Home, including when a recent folder exists.
    // Use the same explicit project argument as the desktop launcher.
    const launchArgs = appMode === 'desktop'
      ? [`--user-data-dir=${userData}`, '--new-instance', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost', entry,
        ...(canonicalProject ? [`--project=${canonicalProject}`] : [])]
      : [entry];
    if (appMode === 'e2e') {
      env.PI_DESKTOP_E2E_PROJECT = project;
      env.PI_DESKTOP_E2E_USER_DATA = userData;
    }
    app = await electron.launch({
      executablePath: createRequire(path.resolve('package.json'))('electron'), args: launchArgs, env,
    });
    const page = await app.firstWindow();
    const firstWindowMs = performance.now() - started;
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((window) => window.isVisible()))).toBe(true);
    const nativeVisibleObservedMs = performance.now() - started;
    await expect(page.locator('[data-bridge-status="ready"]')).toBeVisible();
    const bridgeReadyMs = performance.now() - started;
    const waitForWorkload = async () => {
      if (workload === 'onboarding') {
        await expect(page.getByRole('heading', { name: 'Start a new chat' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Choose folder' })).toBeEnabled();
      } else {
        await expect.poll(() => page.evaluate(async () => {
          const state = await window.piDesktop.getRuntimeState();
          return { path: state.project?.path, status: state.status };
        }), { timeout: 60_000 }).toEqual(expect.objectContaining({ path: canonicalProject, status: expect.stringMatching(/^(ready|auth-required)$/u) }));
      }
    };
    await waitForWorkload();
    await page.evaluate(() => document.fonts.ready);
    const launchToReadyMs = performance.now() - started;
    const firstContentfulPaintMs = await page.evaluate(async () => {
      const find = () => performance.getEntriesByName('first-contentful-paint', 'paint')[0]?.startTime ?? null;
      if (find() !== null) return find();
      return new Promise((resolve) => {
        const observer = new PerformanceObserver(() => {
          const value = find();
          if (value !== null) { observer.disconnect(); clearTimeout(timeout); resolve(value); }
        });
        observer.observe({ type: 'paint', buffered: true });
        const timeout = setTimeout(() => { observer.disconnect(); resolve(null); }, 5000);
      });
    });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    const cdp = await page.context().newCDPSession(page);
    const requestedUrls = new Set();
    await cdp.send('Network.enable');
    cdp.on('Network.requestWillBeSent', ({ request }) => requestedUrls.add(request.url));
    // file: resources are absent from Chromium Resource Timing. Capture actual
    // requests through CDP before reload instead of accepting an empty result.
    // Launch-to-ready above remains a separate fresh-process diagnostic.
    await page.reload();
    await waitForWorkload();
    await page.evaluate(() => document.fonts.ready);
    const observed = await page.evaluate(() => ({
      navigation: performance.getEntriesByType('navigation').map((entry) => ({ durationMs: entry.duration, domContentLoadedMs: entry.domContentLoadedEventEnd })),
    }));
    const resources = [];
    for (const url of [...requestedUrls].filter((url) => url.startsWith('file:'))) {
      const file = fileURLToPath(url);
      resources.push({ file: path.basename(file), bytes: (await stat(file)).size });
    }
    resources.sort((a, b) => a.file.localeCompare(b.file));
    expect(resources.some(({ file }) => file.endsWith('.js')), 'Startup resource capture must include JavaScript').toBe(true);
    expect(resources.some(({ file }) => file.endsWith('.woff2')), 'Startup resource capture must include fonts').toBe(true);
    const heavy = resources.filter(({ file }) => /^(Monaco|editor\.api|ts\.worker|editor\.worker|TerminalPanel|SettingsDialog|mermaid)/iu.test(file));
    expect(heavy, 'Closed optional features must not load their heavy code at startup').toEqual([]);
    expect(errors).toEqual([]);
    await cdp.send('HeapProfiler.collectGarbage');
    const heap = await cdp.send('Runtime.getHeapUsage');
    const result = {
      iteration, firstWindowMs, nativeVisibleObservedMs, firstContentfulPaintMs, bridgeReadyMs, launchToReadyMs, retainedHeapBytes: heap.usedSize, navigation: observed.navigation,
      loadedLocalBytes: resources.reduce((sum, resource) => sum + resource.bytes, 0),
      loadedFontBytes: resources.filter(({ file }) => /\.(woff2?|ttf|otf)$/u.test(file)).reduce((sum, resource) => sum + resource.bytes, 0),
      resources, consoleErrors: errors,
    };
    results.push(result);
    console.log(`[${label}] ${iteration}/${runs}: ${nativeVisibleObservedMs.toFixed(2)} ms window visible; ${bridgeReadyMs.toFixed(2)} ms bridge ready; ${launchToReadyMs.toFixed(2)} ms workload ready`);
  } finally {
    if (app) await app.close().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
}
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const report = {
  schemaVersion: 3, label, app: appMode, workloadMode: workload, capturedAt: new Date().toISOString(),
  environment: { node: process.version, platform: process.platform, cpu: cpus()[0]?.model },
  workload: `Fresh offline Electron ${appMode === 'desktop' ? 'repo-built desktop (not packaged)' : 'E2E fixture'} process/profile with ${workload === 'restore' ? 'a trusted empty project opened explicitly to ready or auth-required' : 'Home ready to choose a folder'} and fonts ready. Window visibility is observed by polling BrowserWindow.isVisible, contentful paint is relative to the initial renderer navigation. Reload resource and heap diagnostics are separate. OS caches are not cleared.`,
  summary: {
    medianFirstWindowMs: median(results.map((run) => run.firstWindowMs)),
    medianNativeVisibleObservedMs: median(results.map((run) => run.nativeVisibleObservedMs)),
    medianFirstContentfulPaintMs: results.every((run) => run.firstContentfulPaintMs !== null) ? median(results.map((run) => run.firstContentfulPaintMs)) : null,
    medianBridgeReadyMs: median(results.map((run) => run.bridgeReadyMs)),
    medianLaunchToReadyMs: median(results.map((run) => run.launchToReadyMs)),
    medianRetainedHeapBytes: median(results.map((run) => run.retainedHeapBytes)),
    medianLoadedLocalBytes: median(results.map((run) => run.loadedLocalBytes)),
    medianLoadedFontBytes: median(results.map((run) => run.loadedFontBytes)),
  },
  runs: results,
};
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ output, summary: report.summary }, null, 2));
