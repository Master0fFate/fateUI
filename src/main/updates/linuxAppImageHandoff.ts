import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, readlinkSync, readSync, realpathSync, statSync, writeSync } from 'node:fs';
import { chmod, copyFile, open, readFile } from 'node:fs/promises';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { Socket } from 'node:net';
import type { Readable, Writable } from 'node:stream';
import path from 'node:path';
import helperSource from './linuxUpdateHelper.py?raw';
import { appImageMount } from './appImageMount';

const unavailable = 'Automatic installation requires a user-owned AppImage in a secure, writable directory. Update manually from the releases page.';

export function acknowledgeLinuxUpdate(isPackaged: boolean, isPrimary: boolean): void {
  const token = process.env.FATE_UPDATE_ACK_TOKEN;
  const descriptor = process.env.FATE_UPDATE_ACK_FD;
  delete process.env.FATE_UPDATE_ACK_TOKEN;
  delete process.env.FATE_UPDATE_ACK_FD;
  if (process.platform !== 'linux' || !isPackaged || !isPrimary || !token || !/^[0-9a-f-]{36}$/u.test(token)
    || !descriptor || !/^\d{1,6}$/u.test(descriptor) || Number(descriptor) < 3) return;
  try { writeSync(Number(descriptor), `${token}\n`); } catch {}
}

// A real root session may stage its own private download. Never use an
// elevated identity for the ordinary AppImage restart and recovery helper.
export function updateAccount(): number {
  const uid = process.getuid?.();
  const euid = process.geteuid?.();
  const gid = process.getgid?.();
  const egid = process.getegid?.();
  if (uid === undefined || euid === undefined || gid === undefined || egid === undefined
    || euid !== uid || egid !== gid || (uid !== 0 && (gid === 0 || process.getgroups?.().includes(0)))) {
    throw new Error(unavailable);
  }
  return uid;
}

export function assertUnprivilegedUpdate(): number {
  const uid = updateAccount();
  if (uid === 0) throw new Error(unavailable);
  return uid;
}

export function assertSafeUpdateDirectory(directoryPath: string, uid: number, privateDirectory = false): string {
  const parent = realpathSync(directoryPath);
  for (let directory = parent; ; directory = path.dirname(directory)) {
    const info = lstatSync(directory);
    if (!info.isDirectory() || (info.uid !== uid && info.uid !== 0)
      || ((info.mode & 0o022) !== 0 && !(info.uid === 0 && (info.mode & 0o1000) !== 0))) throw new Error(unavailable);
    if (directory === parent && (info.uid !== uid || (info.mode & 0o700) !== 0o700
      || (privateDirectory && (info.mode & 0o077) !== 0))) throw new Error(unavailable);
    if (directory === path.dirname(directory)) break;
  }
  return parent;
}

function assertAppImageHeader(file: number): void {
  const machine = process.arch === 'x64' ? 62 : process.arch === 'arm64' ? 183 : 0;
  const header = Buffer.alloc(20);
  if (!machine || readSync(file, header, 0, header.length, 0) !== header.length
    || !header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
    || header[4] !== 2 || header[5] !== 1 || !header.subarray(8, 11).equals(Buffer.from([0x41, 0x49, 0x02]))
    || header.readUInt16LE(18) !== machine) throw new Error('The AppImage executable header is invalid.');
}

export function assertLinuxAppImageTarget(appImagePath: string | undefined): string {
  const uid = assertUnprivilegedUpdate();
  if (!appImagePath || !path.isAbsolute(appImagePath) || !appImagePath.endsWith('.AppImage')) throw new Error(unavailable);
  try {
    const parent = assertSafeUpdateDirectory(path.dirname(appImagePath), uid);
    const target = path.join(parent, path.basename(appImagePath));
    const file = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = fstatSync(file);
      if (!info.isFile() || info.uid !== uid || info.nlink !== 1 || (info.mode & 0o022) !== 0 || (info.mode & 0o300) !== 0o300) throw new Error();
      assertAppImageHeader(file);
    } finally {
      closeSync(file);
    }
    return target;
  } catch {
    throw new Error(unavailable);
  }
}

export function assertLinuxProductTarget(appImagePath: string | undefined, execPath: string, resourcesPath: string, isPackaged: boolean): string {
  if (process.platform !== 'linux' || !isPackaged) throw new Error(unavailable);
  return matchRunningImage(assertLinuxAppImageTarget(appImagePath), execPath, resourcesPath, assertUnprivilegedUpdate());
}

// Only a verified running image with a protected installation path is eligible.
// A shared directory, link, journal or failed mount check is not a request for
// more privilege. Keep the existing manual handoff for those cases.
export function assertProtectedAppImageTarget(appImagePath: string | undefined, execPath: string, resourcesPath: string): string {
  const uid = updateAccount();
  if (process.platform !== 'linux' || !appImagePath || !path.isAbsolute(appImagePath) || !appImagePath.endsWith('.AppImage')
    || realpathSync(appImagePath) !== appImagePath) throw new Error(unavailable);
  const file = openSync(appImagePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(file);
    if (!info.isFile() || info.nlink !== 1 || (info.mode & 0o7022) !== 0 || (info.mode & 0o111) === 0
      || (info.uid !== 0 && info.uid !== uid)) throw new Error(unavailable);
    assertAppImageHeader(file);
    let protectedPath = uid === 0 || info.uid === 0 || !(info.mode & 0o200);
    for (let dir = path.dirname(appImagePath); ; dir = path.dirname(dir)) {
      const parent = lstatSync(dir);
      if (!parent.isDirectory() || (parent.uid !== info.uid && parent.uid !== 0) || (parent.mode & 0o022)) throw new Error(unavailable);
      if (dir === path.dirname(appImagePath) && (parent.uid === 0 || !(parent.mode & 0o200))) protectedPath = true;
      if (dir === '/') break;
    }
    if (!protectedPath) throw new Error(unavailable);
  } finally { closeSync(file); }
  return matchRunningImage(appImagePath, execPath, resourcesPath, uid);
}

function matchRunningImage(target: string, execPath: string, resourcesPath: string, uid: number): string {
  try {
    const executable = realpathSync(execPath);
    const mount = path.dirname(executable);
    if (path.basename(executable) !== 'fate-ui' || realpathSync(resourcesPath) !== path.join(mount, 'resources')
      || realpathSync('/proc/self/exe') !== executable || readlinkSync('/proc/self/fd/1023') !== mount) throw new Error();
    const name = path.basename(target);
    const imageMount = appImageMount(readFileSync('/proc/self/mountinfo', 'utf8'),
      readFileSync('/proc/self/fdinfo/1023', 'utf8'), mount, name, uid);
    if (!imageMount) throw new Error();
    const targetInfo = statSync(target);
    const namespace = readlinkSync('/proc/self/ns/mnt');
    let daemons = 0;
    let matched = false;
    for (const pid of readdirSync('/proc')) {
      if (!/^\d+$/u.test(pid)) continue;
      try {
        const proc = `/proc/${pid}`;
        if (path.basename(readlinkSync(`${proc}/exe`)) !== name || statSync(proc).uid !== uid
          || readlinkSync(`${proc}/ns/mnt`) !== namespace) continue;
        const image = statSync(`${proc}/exe`);
        let hasImage = false;
        let hasFuse = false;
        let connection: string | undefined;
        for (const fd of readdirSync(`${proc}/fd`)) {
          try {
            const file = `${proc}/fd/${fd}`;
            const descriptor = statSync(file);
            if (descriptor.dev === targetInfo.dev && descriptor.ino === targetInfo.ino) hasImage = true;
            if (descriptor.isCharacterDevice() && readlinkSync(file) === '/dev/fuse') {
              const info = readFileSync(`${proc}/fdinfo/${fd}`, 'utf8');
              connection = /^fuse_connection:\s*(\d+)$/mu.exec(info)?.[1];
              hasFuse = true;
            }
          } catch {}
        }
        if (!hasFuse) continue;
        daemons++;
        if (!hasImage || image.dev !== targetInfo.dev || image.ino !== targetInfo.ino) continue;
        if (connection === imageMount.connection) return target;
        if (!connection) matched = true;
      } catch {}
    }
    // Some kernels omit fuse_connection. Accept only a one-to-one match
    // between this user's mount and the daemon executing and holding the
    // same physical AppImage open in our mount namespace.
    if (imageMount.unique && daemons === 1 && matched) return target;
  } catch {}
  throw new Error('The running application could not be securely matched to its AppImage. Update manually from the releases page.');
}

async function syncFile(filePath: string): Promise<void> {
  const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function hashFile(filePath: string): Promise<string> {
  const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
    return hash.digest('hex');
  } finally {
    await handle.close();
  }
}

async function processIdentity(pid: number): Promise<string> {
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
  const identity = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  if (!identity) throw new Error('The update process could not be identified.');
  return identity;
}

async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY);
  try { await handle.sync(); } finally { await handle.close(); }
}

export function trustedSystemPython(): string {
  for (const directory of ['/', '/usr', '/usr/bin', '/usr/lib']) {
    const info = statSync(directory);
    if (!info.isDirectory() || info.uid !== 0 || (info.mode & 0o022) !== 0) throw new Error('A trusted update helper is unavailable.');
  }
  const python = realpathSync('/usr/bin/python3');
  checkSystemTool(python);
  return python;
}

export function checkSystemTool(executable: string): void {
  const info = lstatSync(executable);
  if (!executable.startsWith('/usr/bin/') || !info.isFile() || info.uid !== 0
    || (info.mode & 0o022) || realpathSync(executable) !== executable) throw new Error('A trusted update helper is unavailable.');
  accessSync(executable, constants.X_OK);
}

export function assertLinuxUpdateHelper(): string {
  const python = trustedSystemPython();
  checkSystemTool('/usr/bin/flock');
  return python;
}

async function prepareLock(target: string): Promise<{ lock: string; python: string }> {
  const python = assertLinuxUpdateHelper();
  const lock = `${target}.fate-update.lock`;
  const handle = await open(lock, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  try {
    const lockInfo = await handle.stat();
    if (!lockInfo.isFile() || lockInfo.uid !== process.getuid?.() || lockInfo.nlink !== 1 || (lockInfo.mode & 0o077) !== 0) throw new Error('The update lock is not private.');
  } finally { await handle.close(); }
  return { lock, python };
}

function helperEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  for (const key of Object.keys(environment)) {
    if (key.startsWith('LD_') || key.startsWith('PYTHON') || key === 'ELECTRON_RUN_AS_NODE') delete environment[key];
  }
  return environment;
}

export async function recoverLinuxAppImage(
  appImagePath: string | undefined,
  execPath: string,
  resourcesPath: string,
  isPackaged: boolean,
  launchArgs: readonly string[] = [],
): Promise<(() => void) | null> {
  if (process.platform !== 'linux' || !appImagePath || !path.isAbsolute(appImagePath)) return null;
  try { lstatSync(`${appImagePath}.fate-update.json`); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const target = assertLinuxProductTarget(appImagePath, execPath, resourcesPath, isPackaged);
  const { lock, python } = await prepareLock(target);
  const parentIdentity = await processIdentity(process.pid);
  const child = spawn('/usr/bin/flock', ['-n', '-E', '75', '-F', lock, python, '-I', '-S', '-u', '-c', helperSource], {
    detached: true,
    stdio: ['pipe', 'pipe', 'ignore'],
    env: helperEnvironment(),
  });
  let response: string;
  try {
    response = await new Promise<string>((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error('Update recovery did not become ready.')), 15000);
      const finish = (value: string | Error) => {
        clearTimeout(timer);
        if (value instanceof Error) reject(value); else resolve(value);
      };
      child.once('error', finish);
      child.once('exit', (code) => finish(code === 75 ? 'SKIP\n' : new Error('Update recovery could not safely inspect the journal.')));
      child.stdout.on('data', (chunk: Buffer) => {
        output += chunk.toString('utf8');
        if (output === 'READY\n' || output === 'SKIP\n') finish(output);
        else if (output.length > 6) finish(new Error('Update recovery returned an invalid response.'));
      });
      child.stdin.on('error', () => undefined);
      child.stdin.write(`${JSON.stringify({ mode: 'recover', target, parentPid: process.pid, parentIdentity, launchEnv: process.env, launchArgs, launchCwd: process.cwd() })}\n`);
    });
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    throw error;
  }
  child.stdout.destroy();
  child.unref();
  if (child.stdin instanceof Socket) child.stdin.unref();
  if (response === 'SKIP\n') {
    child.stdin.destroy();
    return null;
  }
  return () => { child.stdin.end('OK\n'); };
}

export async function installLinuxAppImage(
  source: string,
  appImagePath: string | undefined,
  expectedSha256: string,
  verifyTarget?: () => void,
  launchArgs: readonly string[] = [],
  onPrepared?: (details: { backup: string; recoveryPath: string; notePath: string }) => void,
): Promise<{ backup: string; recoveryPath: string; notePath: string }> {
  if (!/^[0-9a-f]{64}$/u.test(expectedSha256)) throw new Error('The authenticated update digest is invalid.');
  const target = assertLinuxAppImageTarget(appImagePath);
  const original = statSync(target, { bigint: true });
  const directory = path.dirname(target);
  const suffix = randomUUID();
  const staged = `${target}.update-${suffix}`;
  const backup = `${target}.backup-${suffix}`;
  const recoveryPath = `${target}.fate-recover-${suffix}.py`;
  const notePath = `${target}.fate-recover-${suffix}.txt`;
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
  const note = `If Fate UI cannot start after an update, first consider whether another newer instance may have migrated your data. Restoring the previous app does not undo data migrations. After closing all Fate UI processes, you can run:\n\n/usr/bin/python3 -I -S ${quote(recoveryPath)} recover ${quote(target)}\n\nIf recovery refuses, leave the journal and backup in place for inspection. The backup is at:\n${backup}\n`;
  const journalPath = `${target}.fate-update.json`;
  const parentIdentity = await processIdentity(process.pid);
  const { lock, python } = await prepareLock(target);
  const journal = {
    version: 1,
    journalPath,
    target,
    staged,
    backup,
    recoveryPath,
    recoveryDigest: createHash('sha256').update(helperSource).digest('hex'),
    notePath,
    noteDigest: createHash('sha256').update(note).digest('hex'),
    previousDigest: await hashFile(target),
    updateDigest: expectedSha256,
    targetDevice: original.dev.toString(),
    targetInode: original.ino.toString(),
    stagedDevice: '',
    stagedInode: '',
    token: randomUUID(),
    parentPid: process.pid,
    parentIdentity,
    ownerPid: process.pid,
    ownerIdentity: parentIdentity,
    phase: 'preparing',
  };
  let locked = false;
  let handedOff = false;
  let helper: ChildProcessByStdio<Writable, Readable, null> | undefined;
  const waitForHelper = (child: ChildProcessByStdio<Writable, Readable, null>, expected: string) => new Promise<void>((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => finish(new Error('The update helper did not become ready.')), 15000);
    const finish = (error?: Error) => {
      clearTimeout(timer);
      child.removeListener('error', onError);
      child.removeListener('exit', onExit);
      child.stdout.removeListener('data', onData);
      if (error) reject(error); else resolve();
    };
    const onError = (error: Error) => finish(error);
    const onExit = () => finish(new Error('The update helper exited before it was ready.'));
    const onData = (chunk: Buffer) => {
      output += chunk.toString('utf8');
      if (output === `${expected}\n`) finish();
      else if (!`${expected}\n`.startsWith(output)) finish(new Error('The update helper returned an invalid response.'));
    };
    child.once('error', onError);
    child.once('exit', onExit);
    child.stdout.on('data', onData);
  });
  try {
    const child = spawn('/usr/bin/flock', ['-n', '-F', lock, python, '-I', '-S', '-u', '-c', helperSource], {
      detached: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: helperEnvironment(),
    });
    helper = child;
    child.stdin.on('error', () => undefined);
    const lockReady = waitForHelper(child, 'LOCKED');
    child.stdin.write(`${JSON.stringify({ mode: 'update', journal, launchEnv: process.env, launchArgs, launchCwd: process.cwd() })}\n`);
    await lockReady;
    locked = true;
    const recovery = await open(recoveryPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      await recovery.writeFile(helperSource);
      await recovery.sync();
    } finally { await recovery.close(); }
    const instructions = await open(notePath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      await instructions.writeFile(note);
      await instructions.sync();
    } finally { await instructions.close(); }
    await syncDirectory(directory);
    await copyFile(source, staged, constants.COPYFILE_EXCL);
    await chmod(staged, Number(original.mode & 0o777n));
    const stagedFile = openSync(staged, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { assertAppImageHeader(stagedFile); } finally { closeSync(stagedFile); }
    if (await hashFile(staged) !== expectedSha256) throw new Error('The staged update failed checksum verification.');
    const stagedInfo = statSync(staged, { bigint: true });
    journal.stagedDevice = stagedInfo.dev.toString();
    journal.stagedInode = stagedInfo.ino.toString();
    await syncFile(staged);
    assertLinuxAppImageTarget(target);
    if (await hashFile(target) !== journal.previousDigest) throw new Error('The installed application changed while preparing the update.');
    await copyFile(target, backup, constants.COPYFILE_EXCL);
    await chmod(backup, Number(original.mode & 0o777n));
    await syncFile(backup);
    if (await hashFile(backup) !== journal.previousDigest || await hashFile(target) !== journal.previousDigest) {
      throw new Error('The installed application changed while preparing the update.');
    }
    verifyTarget?.();
    const current = statSync(target, { bigint: true });
    if (current.dev !== original.dev || current.ino !== original.ino) throw new Error('The installed application changed while preparing the update.');
    await syncDirectory(directory);
    onPrepared?.({ backup, recoveryPath, notePath });
    verifyTarget?.();
    const ready = waitForHelper(child, 'READY');
    child.stdin.write(`${JSON.stringify({ stagedDevice: journal.stagedDevice, stagedInode: journal.stagedInode })}\n`);
    await ready;
    handedOff = true;
    child.stdout.destroy();
    child.unref();
    if (child.stdin instanceof Socket) child.stdin.unref();
    return { backup, recoveryPath, notePath };
  } finally {
    if (helper && !handedOff && helper.exitCode === null && helper.signalCode === null) {
      if (locked) helper.stdin.end(`${JSON.stringify({ cancel: true })}\n`);
      else helper.kill('SIGKILL');
      helper.unref();
    }
  }
}
