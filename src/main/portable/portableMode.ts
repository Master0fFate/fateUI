import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface PortableRun {
  readonly runRoot: string;
  readonly dataRoot: string;
  readonly piAgentDir: string;
  readonly lockRoot: string;
  readonly userDataPath: string;
  cleanup(): void;
}

export function isPortableRun(env: NodeJS.ProcessEnv = process.env, isPackaged = false): boolean {
  return env.FATE_PORTABLE === '1' || (isPackaged && Boolean(env.PORTABLE_EXECUTABLE_FILE?.trim()));
}

export function preparePortableRun(env: NodeJS.ProcessEnv = process.env): PortableRun {
  const runRoot = mkdtempSync(path.join(os.tmpdir(), 'fate-ui-portable-'));
  const dataRoot = path.join(runRoot, 'fateGUI');
  const piAgentDir = path.join(runRoot, 'pi-agent');
  const lockRoot = path.join(runRoot, 'locks');
  const userDataPath = path.join(runRoot, 'electron');
  env.FATE_PORTABLE = '1';
  env.FATE_GUI_DATA_DIR = dataRoot;
  env.PI_CODING_AGENT_DIR = piAgentDir;
  env.FATE_LOCK_DIR = lockRoot;
  env.FATE_CHECKOUTS_DIR = path.join(runRoot, 'checkouts');
  env.FATE_ATTACHMENTS_DIR = path.join(runRoot, 'attachments');
  env.FATE_DESKTOP_CONNECTION_PROFILES = path.join(dataRoot, 'connections', 'v1', 'profiles.json');
  let cleaned = false;
  return {
    runRoot,
    dataRoot,
    piAgentDir,
    lockRoot,
    userDataPath,
    cleanup: () => {
      if (cleaned) return;
      cleaned = true;
      try { rmSync(runRoot, { recursive: true, force: true }); } catch { }
      if (!existsSync(runRoot)) return;
      try {
        const script = "const fs=require('fs');const [root,pid]=process.argv.slice(1);const deadline=Date.now()+120000;(function attempt(){try{fs.rmSync(root,{recursive:true,force:true});}catch{}if(fs.existsSync(root)&&Date.now()<deadline){let alive=true;try{process.kill(Number(pid),0);}catch{alive=false;}if(alive||fs.existsSync(root))setTimeout(attempt,250);}})();";
        const child = spawn(process.execPath, ['-e', script, runRoot, String(process.pid)], {
          detached: true,
          stdio: 'ignore',
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
          windowsHide: true,
        });
        child.unref();
      } catch { }
    },
  };
}
