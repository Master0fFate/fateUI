import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import electronPath from 'electron';
import { build } from 'vite';
import waitOn from 'wait-on';
import { createDevelopmentBuildGate } from './dev-builds.mjs';
import { checkModuleUpdates } from './check-module-updates.mjs';
import { developmentDesktopEnvironment, resolveDevelopmentProfile } from './dev-profile.mjs';

const root = path.resolve(import.meta.dirname, '..');
const developmentProfile = resolveDevelopmentProfile(root);
mkdirSync(developmentProfile.profileRoot, { recursive: true });
const watchers = [];
// Vite config loading can set NODE_ENV in this process. Keep the desktop's
// original environment independent of the build tools.
const desktopEnvironment = developmentDesktopEnvironment(developmentProfile);
const restartDelayMs = 350;

let electronProcess;
let restartTimer;
let stopping = false;
let restarting = false;
let restartChain = Promise.resolve();

function electronArguments() {
  // Keep Chromium separate without bypassing the shared data ownership check.
  const args = ['.', `--user-data-dir=${developmentProfile.electronUserData}`];
  const debuggingPort = process.env.PI_DESKTOP_REMOTE_DEBUGGING_PORT;
  if (debuggingPort && /^\d{2,5}$/.test(debuggingPort)) args.push(`--remote-debugging-port=${debuggingPort}`);
  return args;
}

function startElectron() {
  if (stopping || !gate.ready() || electronProcess) return;
  const child = spawn(electronPath, electronArguments(), {
    cwd: root,
    env: desktopEnvironment,
    stdio: 'inherit',
    windowsHide: false,
  });
  electronProcess = child;
  child.once('spawn', () => {
    console.log(`[dev-electron] started isolated Electron (pid ${child.pid})`);
    console.log(`[dev-electron] development profile: ${developmentProfile.profileRoot}`);
    console.log(`[dev-electron] Fate data: ${developmentProfile.fateGuiData}`);
  });
  child.on('error', (error) => {
    if (child.pid === undefined) fail(error);
    else console.error(`[dev-electron] Electron process error: ${error.message}`);
  });
  child.once('exit', (code, signal) => {
    if (electronProcess !== child) return;
    electronProcess = undefined;
    if (stopping || restarting) return;
    if (code && code !== 0) console.error(`[dev-electron] Electron exited with code ${code}${signal ? ` (${signal})` : ''}.`);
    else console.log('[dev-electron] Electron closed; stopping the development stack.');
    void shutdown().finally(() => process.exit(code ?? 0));
  });
}

async function stopElectron() {
  const child = electronProcess;
  electronProcess = undefined;
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => {
    const forceTimer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 3_000);
    child.once('exit', () => {
      clearTimeout(forceTimer);
      resolve();
    });
    child.kill();
  });
}

function scheduleRestart(changedFile) {
  if (stopping) return;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = setTimeout(() => {
    restartTimer = undefined;
    restartChain = restartChain.then(async () => {
      console.log(`[dev-electron] ${changedFile} rebuilt. Restarting Electron.`);
      restarting = true;
      await stopElectron();
      startElectron();
      restarting = false;
    });
  }, restartDelayMs);
}

function fail(error) {
  if (stopping) return;
  console.error(`[dev-electron] Startup failed. ${error.message}`);
  void shutdown().finally(() => process.exit(1));
}

const gate = createDevelopmentBuildGate({
  launch: (changed) => changed ? scheduleRestart(changed) : startElectron(),
  invalidate: () => { clearTimeout(restartTimer); restartTimer = undefined; },
  fail,
});

async function watchBuild(name) {
  const watcher = await build({ configFile: path.join(root, `vite.${name}.config.ts`), build: { watch: {} } });
  if (stopping) { await watcher.close(); return; }
  watchers.push(watcher);
  watcher.on('event', (event) => gate.onEvent(name, event));
}

async function shutdown() {
  if (stopping) return;
  stopping = true;
  if (restartTimer) clearTimeout(restartTimer);
  await Promise.allSettled([stopElectron(), ...watchers.map((watcher) => watcher.close())]);
}

process.once('SIGINT', () => { void shutdown().finally(() => process.exit(0)); });
process.once('SIGTERM', () => { void shutdown().finally(() => process.exit(0)); });
process.once('SIGHUP', () => { void shutdown().finally(() => process.exit(0)); });

// Keep the advisory registry request off the critical launch path.
void checkModuleUpdates();
void Promise.all([
  watchBuild('main'), watchBuild('preload'),
  waitOn({ resources: ['tcp:127.0.0.1:5173'] }).then(gate.rendererReady),
]).catch(fail);
