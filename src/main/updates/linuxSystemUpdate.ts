import { spawn } from 'node:child_process';
import { constants, lstatSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { checkSystemTool, trustedSystemPython, updateAccount } from './linuxAppImageHandoff';
import { InstallerError, stagedFileInfo } from './updateStage';
import helperSource from './linuxSystemUpdate.py?raw';

type SystemAction = 'install-deb' | 'install-appimage';

export function linuxInstallCommand(uid: number, python: string) {
  const agent = '/usr/bin/pkexec';
  const program = uid === 0 ? python : agent;
  const args = uid === 0 ? [] : ['--disable-internal-agent', python];
  return { program, args: [...args, '-I', '-S', '-c', helperSource] };
}

function installRequest(action: SystemAction, target: string, version: string, digest: string, size: number) {
  const request = { action, version, sha256: digest, size };
  if (action === 'install-deb') return request;
  const info = lstatSync(target, { bigint: true });
  return { ...request, target, owner: Number(info.uid), device: String(info.dev), inode: String(info.ino), ctime: String(info.ctimeNs) };
}

// Only the file replacement or dpkg transaction runs as root. No app argv,
// profile, shell, inherited code-loading environment or automatic root restart.
export async function installLinuxSystemUpdate(
  file: string, version: string, digest: string, action: SystemAction, authorizedTarget: () => string,
): Promise<void> {
  const info = await stagedFileInfo(file);
  const target = authorizedTarget();
  const request = installRequest(action, target, version, digest, info.size);
  const uid = updateAccount();
  let command;
  try {
    command = linuxInstallCommand(uid, trustedSystemPython());
    if (uid !== 0) checkSystemTool(command.program);
    if (action === 'install-deb') {
      checkSystemTool('/usr/bin/dpkg');
      checkSystemTool('/usr/bin/dpkg-deb');
      checkSystemTool('/usr/bin/dpkg-query');
    }
  } catch (error) {
    throw new InstallerError('Linux could not find a trusted system installer. Check Python 3 and polkit or use the package from GitHub Releases.', true, error);
  }
  const input = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await input.stat();
    if (opened.ino !== info.ino || opened.dev !== info.dev || opened.nlink !== 1 || !opened.isFile() || opened.size !== info.size) {
      throw new InstallerError('The downloaded update changed. Check for updates again.');
    }
    const child = spawn(command.program, command.args, {
      cwd: '/', env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LANG: 'C.UTF-8' }, stdio: ['pipe', 'pipe', 'ignore'],
    });
    const result = new Promise<number | null>((resolve) => {
      child.once('error', () => resolve(null));
      child.once('close', resolve);
    });
    child.stdin.on('error', () => undefined);
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let phase = 'READY';
    let failure: unknown;
    try {
      for await (const line of lines) {
        if (line !== phase) throw new InstallerError('Unexpected response from the Linux system installer.');
        if (phase === 'READY') {
          if (authorizedTarget() !== target) throw new InstallerError('The update target changed. Check for updates again.');
          child.stdin.write(JSON.stringify(request) + '\n');
          const stream = input.createReadStream({ autoClose: false, end: opened.size - 1 });
          await pipeline(stream, child.stdin, { end: false });
          if (stream.bytesRead !== opened.size) throw new InstallerError('The download changed. Check for updates again.');
          phase = 'VERIFIED';
        } else if (phase === 'VERIFIED') {
          if (authorizedTarget() !== target) throw new InstallerError('The update target changed. Check for updates again.');
          child.stdin.end('INSTALL\n');
          phase = 'DONE';
        } else {
          phase = 'finished';
        }
      }
    } catch (error) {
      failure = error;
    } finally {
      // EOF before INSTALL aborts the transaction. Wait for the helper to
      // clean up its private copy even when the approval was withdrawn.
      child.stdin.destroy();
      lines.close();
    }
    const status = await result;
    if (failure instanceof InstallerError) throw failure;
    if (status === 126) throw new InstallerError('Administrator permission was cancelled. Retry when you’re ready.', true);
    if (status === 127) throw new InstallerError('Linux could not authorize installation. Check your polkit authentication agent and retry.', true);
    if (status === 10) throw new InstallerError('The update or its target could not be verified. Check for updates again.');
    if (failure || status !== 0 || phase !== 'finished') {
      throw new InstallerError('Linux could not finish installing the update. Check package locks and available space, then retry.', true, failure);
    }
  } finally { await input.close(); }
}
