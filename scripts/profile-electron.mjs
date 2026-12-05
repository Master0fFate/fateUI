import { _electron as electron } from '@playwright/test';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { cpus, tmpdir, totalmem } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { performance } from 'node:perf_hooks';

const options = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  if (!process.argv[i]?.startsWith('--') || !process.argv[i + 1] || process.argv[i + 1].startsWith('--') || options.has(process.argv[i])) throw new Error('Use unique --option value pairs.');
  options.set(process.argv[i], process.argv[i + 1]);
}
for (const key of options.keys()) if (!['--out', '--seconds', '--history', '--deltas', '--mode', '--trace', '--scenario', '--rounds'].includes(key)) throw new Error(`Unknown option ${key}`);
const numberOption = (key, fallback, min, max) => {
  const value = options.has(key) ? Number(options.get(key)) : fallback;
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${key} must be an integer from ${min} to ${max}`);
  return value;
};
if (!options.has('--out')) throw new Error('Supply --out <new output directory>. Build first with pnpm build:e2e.');
const out = path.resolve(options.get('--out'));
const seconds = numberOption('--seconds', 10, 3, 120);
const history = numberOption('--history', 600, 0, 20000);
const deltas = numberOption('--deltas', 6000, 1, 100000);
const mode = options.get('--mode') ?? 'normal';
const trace = options.get('--trace') ?? 'off';
const scenario = options.get('--scenario') ?? 'live';
const rounds = numberOption('--rounds', 1, 1, 10);
if (!['live', 'history'].includes(scenario)) throw new Error('Invalid --scenario');
if (scenario === 'history' && (history < 100 || history > 3_998)) throw new Error('--scenario history requires --history from 100 to 3998');
if (scenario === 'history' && trace === 'on') throw new Error('--trace on is not supported with --scenario history');
if (scenario === 'live' && options.has('--rounds')) throw new Error('--rounds is only supported with --scenario history');
if (!['normal', 'performance', 'holy'].includes(mode)) throw new Error('Invalid --mode');
if (!['on', 'off'].includes(trace)) throw new Error('Invalid --trace');
const fixture = path.resolve('.test-dist/main/index.js');
await access(fixture).catch(() => { throw new Error('Missing build. Run pnpm build:e2e first.'); });
const sha256 = async (file) => createHash('sha256').update(await readFile(file)).digest('hex');
const electronPackage = path.dirname(createRequire(path.resolve('package.json')).resolve('electron'));
const executableName = (await readFile(path.join(electronPackage, 'path.txt'), 'utf8').catch(() => { throw new Error('Electron binary is not installed; install it explicitly before profiling.'); })).trim();
const distDirectory = path.resolve(electronPackage, 'dist');
const executableCandidate = path.resolve(distDirectory, executableName);
if (!executableName || !executableCandidate.startsWith(`${distDirectory}${path.sep}`)) throw new Error('Invalid Electron executable path.');
const electronExecutable = await realpath(executableCandidate).catch(() => { throw new Error('Electron binary is not installed; install it explicitly before profiling.'); });
await access(electronExecutable);
await mkdir(out, { recursive: false });
const temp = await mkdtemp(path.join(tmpdir(), 'fate-electron-profile-'));
const user = path.join(temp, 'user');
const project = path.join(temp, 'project');
const home = path.join(temp, 'home');
const env = {};
for (const key of ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'LANG', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']) {
  if (process.env[key] !== undefined) env[key] = process.env[key];
}
Object.assign(env, {
  HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
  TEMP: temp, TMP: temp, TMPDIR: temp,
  PI_DESKTOP_E2E_PROJECT: project, PI_DESKTOP_E2E_USER_DATA: user,
  FATE_GUI_DATA_DIR: path.join(user, 'fateGUI'), FATE_LOCK_DIR: path.join(temp, 'locks'),
  PI_CODING_AGENT_DIR: path.join(home, 'pi'), PI_OFFLINE: '1',
  XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'), XDG_CACHE_HOME: path.join(home, 'cache'),
  FATE_PROFILE_HARDWARE_ACCELERATION: '1', FATE_PROFILE_OFFLINE: '1',
  ...(scenario === 'history' ? { FATE_PROFILE_HISTORY_COUNT: String(history) } : {}),
  FATE_GUI_PROFILE_VISUAL_MODE: mode,
  HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9', NO_PROXY: '',
});
const result = { schemaVersion: 1, createdAt: new Date().toISOString(), options: { seconds, history, deltas, mode, trace, scenario, rounds }, environment: { platform: process.platform, arch: process.arch, node: process.version, cpu: cpus()[0]?.model, logicalCpus: cpus().length, totalMemoryBytes: totalmem() }, phases: [], errors: [], notes: ['E2E main with built production renderer and deterministic fake Pi; not the production main process.', 'GPU Engine values are Windows per-process per-engine utilization percentages; do not sum engines as a GPU-wide percentage.', 'CPU/RSS and GPU counters are sampled separately from the later trace pass; the sampler has overhead.', 'Browser network requests are blocked by the profiling fixture; proxy variables discourage network in other libraries but are not an OS firewall.', 'Hidden requestAnimationFrame is throttled and does not measure display refresh.'] };
const execFileAsync = promisify(execFile);
try {
  const revision = await execFileAsync('git', ['rev-parse', 'HEAD'], { timeout: 5000 });
  const status = await execFileAsync('git', ['status', '--porcelain', '--untracked-files=no'], { timeout: 5000 });
  result.environment.gitRevision = revision.stdout.trim();
  result.environment.trackedChanges = status.stdout.trim().split('\n').filter(Boolean);
} catch (error) { result.environment.gitError = String(error.message); }
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function within(label, timeoutMs, operation) {
  let timeout;
  try {
    return await Promise.race([
      operation(),
      new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error(`${label} did not finish in ${timeoutMs} ms`)), timeoutMs); }),
    ]);
  } finally { clearTimeout(timeout); }
}
let application;
let owned;
let cdp;
let sampler;
let running = false;
let phaseName = '';
let sampleError;
let cpuPreviousAt = null;
let cpuPreviousProcesses = [];
const samples = [];
async function gpuCounters(pids) {
  if (process.platform !== 'win32') return { available: false, reason: 'Windows only' };
  const ids = pids.filter(Number.isInteger).join('|');
  if (!ids) return { available: true, engines: [] };
  const script = `$ErrorActionPreference='Stop'; $s=Get-Counter '\\GPU Engine(*)\\Utilization Percentage'; @($s.CounterSamples | Where-Object { $_.InstanceName -match '(?:^|_)pid_(${ids})(?:_|$)' } | ForEach-Object { @{ instance=$_.InstanceName; percent=$_.CookedValue; status=$_.Status; timestamp=$_.Timestamp.ToUniversalTime().ToString('o') } }) | ConvertTo-Json -Compress`;
  try {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { timeout: 15000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    const parsed = JSON.parse(stdout.trim() || '[]');
    return { available: true, engines: Array.isArray(parsed) ? parsed : [parsed] };
  } catch (error) { return { available: false, reason: String(error.message) }; }
}
async function sampleLoop() {
  while (running) {
    const phase = phaseName;
    const cpuAt = new Date().toISOString();
    try {
      const metrics = await within('Electron process sample', 5000, () => application.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ pid: m.pid, creationTime: m.creationTime, type: m.type, cpuPercent: m.cpu.percentCPUUsage, workingSetKiB: m.memory.workingSetSize, peakWorkingSetKiB: m.memory.peakWorkingSetSize }))));
      const metricsAt = new Date().toISOString();
      const cpuFrom = cpuPreviousAt;
      const previousProcesses = cpuPreviousProcesses;
      cpuPreviousAt = cpuAt;
      cpuPreviousProcesses = metrics.map(({ pid, creationTime }) => ({ pid, creationTime }));
      const gpu = await gpuCounters(metrics.map((m) => m.pid));
      samples.push({ phase, cpuFrom, cpuAt, metricsAt, previousProcesses, gpuFrom: metricsAt, gpuTo: new Date().toISOString(), metrics, gpu });
    } catch (error) { sampleError = String(error); break; }
    if (running) await delay(250);
  }
}
async function runPhase(name, action) {
  phaseName = name;
  const readVisibility = async () => ({
    document: await application.firstWindow().then((page) => page.evaluate(() => document.visibilityState)),
    native: await application.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      return { visible: window.isVisible(), minimized: window.isMinimized() };
    }),
  });
  const visibilityBefore = await readVisibility();
  const metricsBefore = await cdp.send('Performance.getMetrics');
  const start = new Date().toISOString();
  const startMs = performance.now();
  let actionResult;
  let failure;
  try { actionResult = await action(); } catch (error) { failure = error; }
  const durationMs = performance.now() - startMs;
  const end = new Date().toISOString();
  const metricsAfter = await cdp.send('Performance.getMetrics');
  const visibilityAfter = await readVisibility();
  result.phases.push({ name, start, end, durationMs, success: !failure, ...(failure ? { error: String(failure) } : { actionResult }), visibilityBefore, visibilityAfter, metricsBefore, metricsAfter });
  if (failure) throw failure;
}
async function collectTrace(name, action) {
  const tracePath = path.join(out, `${name}-trace.json`);
  const completed = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
  await cdp.send('Tracing.start', { categories: 'devtools.timeline,blink.user_timing,disabled-by-default-devtools.timeline.frame', transferMode: 'ReturnAsStream' });
  let workload;
  try { workload = await action(); } finally { await cdp.send('Tracing.end'); }
  const { stream } = await completed;
  let content = '';
  while (true) {
    const chunk = await cdp.send('IO.read', { handle: stream });
    content += chunk.base64Encoded ? Buffer.from(chunk.data, 'base64').toString('utf8') : chunk.data;
    if (chunk.eof) break;
  }
  await cdp.send('IO.close', { handle: stream });
  await writeFile(tracePath, content);
  const events = JSON.parse(content).traceEvents ?? [];
  const wanted = new Set(['Paint', 'PaintImage', 'Layout', 'UpdateLayoutTree', 'CompositeLayers', 'DrawFrame', 'BeginFrame', 'FireAnimationFrame']);
  const counts = {};
  for (const event of events) if (wanted.has(event.name)) counts[event.name] = (counts[event.name] ?? 0) + 1;
  return { path: tracePath, eventCounts: counts, totalEvents: events.length, workload, note: 'Events include multiple processes and tracing perturbs performance; these are not presented frames or GPU utilization.' };
}
try {
  await Promise.all([mkdir(user), mkdir(project), mkdir(home)]);
  await writeFile(path.join(project, 'profile.txt'), 'Disposable profiling project.\n');
  application = await electron.launch({ executablePath: electronExecutable, args: [fixture], env, timeout: 60000 });
  owned = application.process();
  const page = await application.firstWindow();
  const renderer = fileURLToPath(page.url());
  const entryScripts = await page.locator('script[type=module][src]').evaluateAll((nodes) => nodes.map((node) => node.src));
  if (!entryScripts.length) throw new Error('No built renderer entry scripts loaded.');
  result.build = {
    runner: { sha256: await sha256(fileURLToPath(import.meta.url)) },
    fixture: { path: fixture, sha256: await sha256(fixture) },
    renderer: { path: renderer, sha256: await sha256(renderer) },
    entryScripts: await Promise.all(entryScripts.map(async (url) => {
      const file = fileURLToPath(url);
      return { path: file, sha256: await sha256(file) };
    })),
  };
  result.environment.electron = await application.evaluate(() => process.versions.electron);
  const native = await application.evaluate(({ BrowserWindow, screen }) => {
    const bounds = BrowserWindow.getAllWindows()[0].getBounds();
    const display = screen.getDisplayMatching(bounds);
    return { bounds, refreshRateHz: display.displayFrequency || null };
  });
  result.environment.windowBounds = native.bounds;
  result.environment.display = { ...await page.evaluate(() => ({ width: screen.width, height: screen.height, devicePixelRatio, innerWidth, innerHeight })), refreshRateHz: native.refreshRateHz };
  page.on('pageerror', (error) => result.errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => { if (message.type() === 'error') result.errors.push(`console: ${message.text().slice(0, 500)}`); });
  await page.getByRole('heading', { name: 'Start with your AI connection' }).waitFor({ timeout: 60000 });
  await page.getByRole('button', { name: /Open project/u }).first().click();
  const composer = page.getByLabel('Message Pi');
  await composer.waitFor({ state: 'visible' });
  await page.waitForFunction(() => !document.querySelector('#pi-composer')?.hasAttribute('disabled'));
  await page.waitForTimeout(2000);
  result.environment.gpuInfo = await within('Electron GPU information', 15000, () => application.evaluate(({ app }) => app.getGPUInfo('complete')));
  result.environment.gpuFeatureStatus = await application.evaluate(({ app }) => app.getGPUFeatureStatus());
  cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false });
  const workload = async () => {
    await composer.fill(`__FATE_LIVE_PROFILE__:${history}:${deltas}`);
    await page.getByRole('button', { name: 'Send message' }).click();
    await page.waitForFunction((count) => Number(document.querySelector('.conversation')?.getAttribute('data-entry-count') ?? 0) >= count, Math.min(5000, history + 3), { timeout: 120000 });
    await page.getByRole('button', { name: 'Send message' }).waitFor({ timeout: 120000 });
    const marker = page.getByText('FATE_PROFILE_COMPLETE_1', { exact: true });
    await marker.waitFor({ timeout: 5000 });
    return { completionMarker: 'FATE_PROFILE_COMPLETE_1' };
  };
  const scroll = () => within('Transcript scroll', seconds * 1000 + 5000, () => page.locator('.conversation-virtuoso').evaluate((element, duration) => new Promise((resolve) => {
    const start = performance.now();
    let frames = 0;
    let previous = start;
    const frameGapsMs = [];
    let maxScroll = 0;
    let minPosition = Infinity;
    let maxPosition = 0;
    function step(now) {
      const elapsed = now - start;
      minPosition = Math.min(minPosition, element.scrollTop);
      maxPosition = Math.max(maxPosition, element.scrollTop);
      frameGapsMs.push(now - previous);
      previous = now;
      maxScroll = Math.max(maxScroll, element.scrollHeight - element.clientHeight);
      const cycle = (elapsed % 4000) / 4000;
      element.scrollTop = Math.max(0, element.scrollHeight - element.clientHeight) * (cycle < 0.5 ? cycle * 2 : 2 - cycle * 2);
      frames += 1;
      if (elapsed < duration) requestAnimationFrame(step);
      else resolve({ frames, maxScroll, minPosition, maxPosition, elapsedMs: elapsed, frameGapsMs });
    }
    requestAnimationFrame(step);
  }), seconds * 1000));
  running = true;
  phaseName = 'idle-visible';
  sampler = sampleLoop();
  if (scenario === 'history') {
    const conversationState = () => page.locator('.conversation-virtuoso').evaluate((element) => ({
      scrollTop: element.scrollTop, maxScroll: element.scrollHeight - element.clientHeight,
      entries: Number(document.querySelector('.conversation')?.getAttribute('data-entry-count') ?? 0),
      visibleEntries: Number(document.querySelector('.conversation')?.getAttribute('data-visible-entry-count') ?? 0),
      mountedRows: document.querySelectorAll('.timeline-row').length,
    }));
    const markerInViewport = async (marker) => {
      const locator = page.getByText(marker, { exact: true });
      if (!await locator.isVisible()) return false;
      return locator.evaluate((element) => {
        const scroller = element.closest('.conversation-virtuoso');
        if (!scroller) return false;
        const item = element.getBoundingClientRect();
        const viewport = scroller.getBoundingClientRect();
        return item.bottom > viewport.top && item.top < viewport.bottom && item.right > viewport.left && item.left < viewport.right;
      });
    };
    result.historyForkChecks = [];
    const checkForks = async (location) => {
      phaseName = `history-check-fork-${location}`;
      await page.waitForFunction(() => {
        const scroller = document.querySelector('.conversation-virtuoso');
        if (!scroller) return false;
        const viewport = scroller.getBoundingClientRect();
        return [...scroller.querySelectorAll('button[aria-label="Fork from this message"]:not(:disabled)')].some((button) => {
          const row = button.closest('.timeline-row')?.getBoundingClientRect();
          return row && row.bottom > viewport.top && row.top < viewport.bottom;
        });
      }, null, { timeout: 10000 });
      const evidence = await page.evaluate(async () => {
        const state = await window.piDesktop.getRuntimeState();
        const scroller = document.querySelector('.conversation-virtuoso');
        const viewport = scroller.getBoundingClientRect();
        const enabledRows = [...scroller.querySelectorAll('button[aria-label="Fork from this message"]:not(:disabled)')].filter((button) => {
          const row = button.closest('.timeline-row')?.getBoundingClientRect();
          return row && row.bottom > viewport.top && row.top < viewport.bottom;
        }).length;
        return { sessionId: state.sessionId, forkPoints: state.forkPoints?.length ?? 0, enabledRows };
      });
      if (evidence.sessionId !== 'e2e-session-2' || evidence.forkPoints < 1 || evidence.enabledRows < 1) throw new Error(`Fork evidence unavailable at ${location}: ${JSON.stringify(evidence)}`);
      result.historyForkChecks.push({ location, ...evidence });
    };
    const seek = async (target, marker) => {
      const locator = page.locator('.conversation-virtuoso');
      const started = performance.now();
      let attempts = 0;
      while (performance.now() - started < 30000) {
        attempts += 1;
        await locator.evaluate((element, where) => { element.scrollTop = where === 'old' ? 0 : element.scrollHeight; }, target);
        await page.waitForTimeout(100);
        if (await markerInViewport(marker)) return { marker, attempts, ...await conversationState() };
      }
      throw new Error(`Failed to reach ${marker}; ${JSON.stringify(await conversationState())}`);
    };
    await runPhase('history-open-recent', async () => {
      await page.locator('.session-open').filter({ hasText: 'Second session' }).click();
      await page.getByText('FATE_HISTORY_RECENT', { exact: true }).waitFor({ state: 'visible', timeout: 60000 });
      if (!await markerInViewport('FATE_HISTORY_RECENT')) throw new Error('Recent marker mounted but outside the transcript viewport');
      const state = await conversationState();
      if (state.entries < history) throw new Error(`History has ${state.entries} entries; expected at least ${history}`);
      return { marker: 'FATE_HISTORY_RECENT', ...state };
    });
    await checkForks('open-recent');
    for (let round = 1; round <= rounds; round += 1) {
      await runPhase(`history-old-${round}`, () => seek('old', 'FATE_HISTORY_OLDEST'));
      await checkForks(`old-${round}`);
      await runPhase(`history-back-recent-${round}`, () => seek('recent', 'FATE_HISTORY_RECENT'));
      await checkForks(`recent-${round}`);
      await runPhase(`history-scroll-${round}`, async () => {
        const observation = await scroll();
        if (observation.frames < 2 || observation.maxScroll <= 0 || observation.maxPosition - observation.minPosition < 100) throw new Error(`Scroll did not traverse the transcript: ${JSON.stringify(observation)}`);
        return { ...observation, ...await conversationState() };
      });
      await runPhase(`history-return-recent-${round}`, () => seek('recent', 'FATE_HISTORY_RECENT'));
    }
    await runPhase('history-stream', async () => {
      await composer.fill(`__FATE_LIVE_PROFILE__:0:${deltas}`);
      await page.getByRole('button', { name: 'Send message' }).click();
      await page.getByText('FATE_PROFILE_COMPLETE_1', { exact: true }).waitFor({ timeout: 120000 });
      await page.getByRole('button', { name: 'Send message' }).waitFor({ timeout: 120000 });
      return { completionMarker: 'FATE_PROFILE_COMPLETE_1', ...await conversationState() };
    });
  } else {
  await runPhase('idle-visible', () => delay(seconds * 1000));
  await runPhase('workload-visible', workload);
  phaseName = 'settle-workload';
  await delay(1000);
  await runPhase('scroll-visible', scroll);
  phaseName = 'transition-minimized';
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
  await delay(1000);
  await runPhase('idle-minimized', () => delay(seconds * 1000));
  phaseName = 'transition-restored';
  await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].restore());
  await delay(1000);
  await runPhase('idle-restored', () => delay(seconds * 1000));
  const minimized = result.phases.find((phase) => phase.name === 'idle-minimized');
  const restored = result.phases.find((phase) => phase.name === 'idle-restored');
  if (!minimized.visibilityBefore.native.minimized || !minimized.visibilityAfter.native.minimized
    || !restored.visibilityBefore.native.visible || restored.visibilityBefore.native.minimized
    || !restored.visibilityAfter.native.visible || restored.visibilityAfter.native.minimized) {
    throw new Error('Owned native window did not stay minimized and restored as requested.');
  }
  }
  running = false;
  await sampler;
  if (sampleError) result.errors.push(`sampler: ${sampleError}`);
  if (trace === 'on') {
    result.metricsBeforeTrace = await cdp.send('Performance.getMetrics');
    const traceStart = performance.now();
    result.trace = await within('Trace collection', seconds * 1000 + 30000, () => collectTrace('scroll', scroll));
    result.trace.collectionMs = performance.now() - traceStart;
    result.metricsAfterTrace = await cdp.send('Performance.getMetrics');
  }
  result.workloadState = await page.evaluate(() => ({ entries: Number(document.querySelector('.conversation')?.getAttribute('data-entry-count') ?? 0), visibleEntries: Number(document.querySelector('.conversation')?.getAttribute('data-visible-entry-count') ?? 0), mountedRows: document.querySelectorAll('.timeline-row').length, visibility: document.visibilityState }));
} catch (error) {
  result.errors.push(error.stack ?? String(error));
  process.exitCode = 1;
} finally {
  running = false;
  if (sampler) await sampler.catch(() => {});
  if (application) await application.close().catch((error) => result.errors.push(`close: ${error.message}`));
  if (application && (!owned || (owned.exitCode === null && owned.signalCode === null))) {
    result.errors.push(`Owned Electron exit was not confirmed; profile retained at ${temp}`);
  } else {
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
      .catch((error) => result.errors.push(`Could not remove temporary profile ${temp}: ${error.message}`));
  }
  for (const phase of result.phases) {
    const validCpu = samples.filter((sample) => sample.cpuFrom && sample.cpuFrom >= phase.start && sample.metricsAt <= phase.end);
    const workingSetSamples = samples.filter((sample) => sample.cpuAt >= phase.start && sample.metricsAt <= phase.end);
    const validGpu = samples.filter((sample) => sample.gpuFrom >= phase.start && sample.gpuTo <= phase.end && sample.gpu.available);
    const engines = new Map();
    for (const sample of validGpu) for (const engine of sample.gpu.engines) {
      const timestamp = Date.parse(engine.timestamp);
      if (![0, 1].includes(engine.status) || !Number.isFinite(engine.percent) || !Number.isFinite(timestamp) || timestamp < Date.parse(phase.start) || timestamp > Date.parse(phase.end)) continue;
      const key = `${engine.instance}\0${engine.timestamp}`;
      engines.set(key, engine);
    }
    const metricMap = (snapshot) => Object.fromEntries(snapshot.metrics.map(({ name, value }) => [name, value]));
    const before = metricMap(phase.metricsBefore);
    const after = metricMap(phase.metricsAfter);
    phase.resourceSummary = {
      cpuIntervals: validCpu.length,
      cpuAndWorkingSet: validCpu.map(({ cpuFrom, metricsAt, metrics, previousProcesses }) => ({ cpuFrom, metricsAt, metrics: metrics.filter((metric) => previousProcesses.some((previous) => previous.pid === metric.pid && previous.creationTime === metric.creationTime)) })),
      workingSetSamples: workingSetSamples.map(({ metricsAt, metrics }) => ({ metricsAt, processes: metrics.map(({ pid, creationTime, type, workingSetKiB, peakWorkingSetKiB }) => ({ pid, creationTime, type, workingSetKiB, peakWorkingSetKiB })) })),
      gpuCounterObservations: validGpu.length,
      distinctGpuSampleTimes: new Set([...engines.values()].map(({ timestamp }) => timestamp)).size,
      distinctGpuEngineValues: engines.size,
      gpuEngines: [...engines.values()],
      taskDurationSeconds: after.TaskDuration - before.TaskDuration,
      jsHeapBeforeBytes: before.JSHeapUsedSize,
      jsHeapAfterBytes: after.JSHeapUsedSize,
    };
  }
  await writeFile(path.join(out, 'samples.json'), JSON.stringify(samples, null, 2));
  await writeFile(path.join(out, 'report.json'), JSON.stringify(result, null, 2));
  if (result.errors.length) process.exitCode = 1;
  console.log(JSON.stringify({ output: out, phases: result.phases.map(({ name, durationMs, visibilityBefore, visibilityAfter }) => ({ name, durationMs, visibilityBefore, visibilityAfter })), samples: samples.length, errors: result.errors }, null, 2));
}
