import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app } from 'electron';
import { hasNewInstanceFlag } from '../launchProject';

let cachedElevated: boolean | null = null;
const startupParentOption = '--fate-elevation-parent=';

interface StartupRelaunch {
  readonly projectPath: string | null;
  readonly connectionProfile: string | null;
  readonly newInstance: boolean;
}

export function takeWindowsElevationParentPid(): number | null {
  if (process.platform !== 'win32') return null;
  const index = process.argv.findIndex((argument) => argument.startsWith(startupParentOption));
  if (index === -1) return null;
  const [argument] = process.argv.splice(index, 1);
  const value = argument!.slice(startupParentOption.length);
  if (!/^[1-9]\d{0,9}$/u.test(value)) return null;
  const pid = Number(value);
  return pid <= 0x7fff_ffff && pid !== process.pid ? pid : null;
}

export async function waitForWindowsElevationParent(pid: number): Promise<void> {
  const deadline = performance.now() + 5_000;
  while (performance.now() < deadline) {
    try { process.kill(pid, 0); }
    catch { return; }
    await delay(25);
  }
}

export function isElevated(): boolean {
  if (cachedElevated !== null) return cachedElevated;
  if (process.platform === 'win32') {
    try {
      execFileSync('net', ['session'], { stdio: 'pipe', windowsHide: true });
      cachedElevated = true;
    } catch {
      cachedElevated = false;
    }
  } else {
    cachedElevated = process.getuid?.() === 0;
  }
  return cachedElevated;
}

function launchAndWait(command: string, args: string[], env?: NodeJS.ProcessEnv): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, stdio: 'ignore', windowsHide: true });
    child.once('error', () => resolve(false));
    child.once('exit', (code) => resolve(code === 0));
  });
}

function quoteWindowsArgument(argument: string): string {
  return '"' + argument.replace(/(\\*)"/gu, '$1$1\\"').replace(/\\+$/u, '$&$&') + '"';
}

export async function relaunchElevated(startup?: StartupRelaunch): Promise<boolean> {
  const exe = process.execPath;
  const args = process.argv.slice(process.platform === 'win32' || app.isPackaged ? 1 : 2);

  if (process.platform === 'win32') {
    if (!app.isPackaged && args[0] && !args[0].startsWith('-')) args[0] = path.resolve(args[0]);
    if (startup) {
      if (startup.projectPath) {
        const index = args.findLastIndex((argument) => argument === '--project' || argument.startsWith('--project='));
        if (index === -1) args.push('--project=' + startup.projectPath);
        else if (args[index] === '--project') args[index + 1] = startup.projectPath;
        else args[index] = '--project=' + startup.projectPath;
      }
      if (startup.connectionProfile) {
        const index = args.findIndex((argument) => argument.startsWith('--connection-profile='));
        const profileArgument = '--connection-profile=' + startup.connectionProfile;
        if (index === -1) args.push(profileArgument);
        else args[index] = profileArgument;
      }
      if (startup.newInstance && !hasNewInstanceFlag(args)) args.push('--new-instance');
      args.push(startupParentOption + process.pid);
    }
    const command = "$launch = @{ FilePath = $env:FATE_ELEVATION_EXECUTABLE; Verb = 'RunAs'; ErrorAction = 'Stop' };"
      + ' if ($env:FATE_ELEVATION_ARGUMENTS) { $launch.ArgumentList = $env:FATE_ELEVATION_ARGUMENTS };'
      + ' Remove-Item Env:FATE_ELEVATION_EXECUTABLE, Env:FATE_ELEVATION_ARGUMENTS -ErrorAction SilentlyContinue;'
      + ' Start-Process @launch';
    const launched = await launchAndWait(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { ...process.env, FATE_ELEVATION_EXECUTABLE: exe, FATE_ELEVATION_ARGUMENTS: args.map(quoteWindowsArgument).join(' ') },
    );
    if (!launched) return false;
  } else if (process.platform === 'darwin') {
    const escaped = [exe, ...args].map((a) => `"${a.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(' ');
    const launched = await launchAndWait('osascript', ['-e', `do shell script "${escaped} &" with administrator privileges`]);
    if (!launched) return false;
  } else {
    spawn('pkexec', [exe, ...args], { detached: true, stdio: 'ignore' }).unref();
  }

  app.exit(0);
  return true;
}

const REG_PATH = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System';
const REG_VALUE = 'PromptOnSecureDesktop';
let savedSecureDesktop: number | null = null;

export function disableSecureDesktop(): void {
  if (process.platform !== 'win32' || !isElevated()) return;
  try {
    const out = execFileSync('reg', ['query', REG_PATH, '/v', REG_VALUE], { encoding: 'utf8', windowsHide: true });
    const match = out.match(/REG_DWORD\s+(0x[0-9a-fA-F]+)/);
    savedSecureDesktop = match?.[1] ? parseInt(match[1], 16) : 1;
    if (savedSecureDesktop === 0) return;
    execFileSync('reg', ['add', REG_PATH, '/v', REG_VALUE, '/t', 'REG_DWORD', '/d', '0', '/f'], { windowsHide: true });
  } catch {
    savedSecureDesktop = null;
  }
}

export function restoreSecureDesktop(): void {
  if (process.platform !== 'win32' || savedSecureDesktop === null || savedSecureDesktop === 0) return;
  try {
    execFileSync('reg', ['add', REG_PATH, '/v', REG_VALUE, '/t', 'REG_DWORD', '/d', String(savedSecureDesktop), '/f'], { windowsHide: true });
  } catch {}
  savedSecureDesktop = null;
}
