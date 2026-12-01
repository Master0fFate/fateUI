import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connectionPortSchema, sshConnectionProfileSchema, type SshConnectionProfile } from '../../shared/protocol/connectionProfiles';

export type SshTunnelFailure = 'ssh-unavailable' | 'config-unavailable' | 'unsupported-config' | 'host-verification-required' | 'authentication-failed'
  | 'port-collision' | 'connection-failed' | 'connection-canceled' | 'stop-pending';
const messages: Record<SshTunnelFailure, string> = {
  'ssh-unavailable': 'System OpenSSH is unavailable.',
  'config-unavailable': 'SSH config could not be read.',
  'unsupported-config': 'SSH config is unsupported. Use a single exact Host entry with HostName and supported options.',
  'host-verification-required': 'Verify this SSH host with your SSH tools before connecting.',
  'authentication-failed': 'The configured SSH key or agent could not authenticate.',
  'port-collision': 'The local tunnel port is in use. Select another port.',
  'connection-failed': 'The SSH tunnel could not connect.',
  'connection-canceled': 'The SSH connection was canceled.',
  'stop-pending': 'Tunnel stop is pending. Its process ownership remains held.',
};
export class SshTunnelError extends Error {
  constructor(readonly code: SshTunnelFailure) { super(messages[code]); this.name = 'SshTunnelError'; }
}
export interface SshTunnelOptions {
  /** Trusted main/test options only. No IPC method accepts these paths. */
  readonly executable?: string;
  readonly configFile?: string;
  readonly readyTimeoutMs?: number;
}
export interface TunnelEndpoint { readonly baseUrl: string; readonly forwardedHost: string; }
/** Preserve SSH account/config/agent access. Provider and askpass variables do not enter the child. */
export function buildSshEnvironment(inherited: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const allowed = new Set(['PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SYSTEMROOT', 'WINDIR',
    'COMSPEC', 'PATHEXT', 'HOMEDRIVE', 'HOMEPATH', 'SSH_AUTH_SOCK']);
  const environment: NodeJS.ProcessEnv = { LANG: 'C', LC_ALL: 'C' };
  for (const [key, value] of Object.entries(inherited)) {
    if (value === undefined || !allowed.has(key.toUpperCase())) continue;
    environment[key] = key.toUpperCase() === 'PATH' ? value.split(path.delimiter).filter((entry) => path.isAbsolute(entry)).join(path.delimiter) : value;
  }
  return environment;
}
const privatePath = (value: string): string => {
  if (!path.isAbsolute(value) || path.normalize(value) !== value || /[\u0000\r\n]/u.test(value)) throw new SshTunnelError('ssh-unavailable');
  return value;
};
export function buildSshArguments(input: unknown, localPort: number, configFile: string): string[] {
  const profile = sshConnectionProfileSchema.parse(input), chosen = connectionPortSchema.parse(localPort);
  return ['-F', privatePath(configFile), '-v', '-N', '-T', '-a', '-x',
    '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ConnectTimeout=5', '-o', 'ConnectionAttempts=1', '-o', 'ForwardAgent=no',
    '-o', 'PermitLocalCommand=no', '-o', 'RemoteCommand=none', '-o', 'RequestTTY=no',
    '-o', 'ControlMaster=no', '-o', 'ControlPersist=no', '-o', 'ControlPath=none', '-o', 'ForkAfterAuthentication=no',
    '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no', '-o', 'UpdateHostKeys=no',
    '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2',
    '-L', `127.0.0.1:${chosen}:127.0.0.1:${profile.remotePort}`, '--', profile.sshAlias];
}
async function createIsolatedConfig(alias: string, source?: string): Promise<{ directory: string; file: string }> {
  const home = os.homedir();
  let content: string;
  try { content = await fs.readFile(source ?? path.join(home, '.ssh', 'config'), 'utf8'); }
  catch { throw new SshTunnelError('config-unavailable'); }
  const fields = new Map<string, string>();
  const allowed = new Set(['hostname', 'user', 'port', 'identityfile', 'userknownhostsfile', 'identitiesonly']);
  let selected = false, found = false, inHost = false;
  for (const raw of content.split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([A-Za-z]+)\s+(?:"([^"\r\n]+)"|([^\s#]+))\s*$/u.exec(line);
    if (!match?.[1] || !(match[2] ?? match[3])) throw new SshTunnelError('unsupported-config');
    const key = match[1].toLowerCase(), value = (match[2] ?? match[3])!;
    if (key === 'host') {
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u.test(value)) throw new SshTunnelError('unsupported-config');
      inHost = true; selected = value.toLowerCase() === alias.toLowerCase(); found ||= selected;
      continue;
    }
    if (key === 'match' || key === 'include' || !inHost) throw new SshTunnelError('unsupported-config');
    if (!selected) continue;
    const isPath = key === 'identityfile' || key === 'userknownhostsfile';
    if (!allowed.has(key) || fields.has(key) || /[%"'\u0000-\u001f\u007f]/u.test(value)
      || (!isPath && (match[2] !== undefined || value.includes('\\')))) throw new SshTunnelError('unsupported-config');
    if (key === 'hostname' && !/^[A-Za-z0-9][A-Za-z0-9.:-]*$/u.test(value)) throw new SshTunnelError('unsupported-config');
    if (key === 'user' && !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/u.test(value)) throw new SshTunnelError('unsupported-config');
    if (key === 'port' && (!/^[0-9]+$/u.test(value) || Number(value) < 1 || Number(value) > 65535)) throw new SshTunnelError('unsupported-config');
    if (key === 'identitiesonly' && !/^(yes|no)$/iu.test(value)) throw new SshTunnelError('unsupported-config');
    const windowsPath = process.platform === 'win32' && /^[A-Za-z]:[\\/]/u.test(value);
    if (isPath && (!path.isAbsolute(value) && !value.startsWith('~/') || value.includes('\\') && !windowsPath)) throw new SshTunnelError('unsupported-config');
    const normalized = isPath && windowsPath ? value.replace(/\\/gu, '/') : value;
    fields.set(key, isPath && /[\s#]/u.test(normalized) ? `"${normalized}"` : normalized);
  }
  if (!found || !fields.has('hostname')) throw new SshTunnelError('unsupported-config');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'fate-ssh-'));
  const file = path.join(directory, 'config');
  try { await fs.writeFile(file, [...fields].map(([key, value]) => `${key} ${value}`).join('\n') + '\n', { mode: 0o600, flag: 'wx' }); }
  catch (error) { await fs.rm(directory, { recursive: true, force: true }); throw error; }
  return { directory, file };
}
export function classifySshFailure(privateStderr: string): SshTunnelError {
  if (/bad configuration option|unsupported option/iu.test(privateStderr)) return new SshTunnelError('ssh-unavailable');
  if (/host key verification failed|remote host identification has changed|no .* host key is known/iu.test(privateStderr)) return new SshTunnelError('host-verification-required');
  if (/permission denied|authentication failed|no supported authentication methods/iu.test(privateStderr)) return new SshTunnelError('authentication-failed');
  if (/address already in use|cannot listen to port|could not request local forwarding/iu.test(privateStderr)) return new SshTunnelError('port-collision');
  return new SshTunnelError('connection-failed');
}
/** A preflight closes its socket before ssh binds. The later bind marker/failure is mandatory. */
export async function reserveTunnelPort(requested?: number): Promise<number> {
  if (requested !== undefined) connectionPortSchema.parse(requested);
  const server = net.createServer((socket) => socket.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => reject(new SshTunnelError(error.code === 'EADDRINUSE' ? 'port-collision' : 'connection-failed')));
    server.listen(requested ?? 0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') { server.close(); throw new SshTunnelError('connection-failed'); }
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(new SshTunnelError('connection-failed')) : resolve()));
  return address.port;
}
function closedChild(child: ChildProcess): boolean { return child.pid === undefined || child.exitCode !== null || child.signalCode !== null; }
function waitForChildClose(child: ChildProcess, milliseconds: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (closedChild(child)) { resolve(true); return; }
    const finish = () => { clearTimeout(timer); child.off('close', finish); resolve(closedChild(child)); };
    const timer = setTimeout(finish, milliseconds); child.once('close', finish);
  });
}
/** Only this captured child is signaled. A timeout never proves that the child stopped. */
export async function stopOwnedSshChild(child: ChildProcess, graceMs = 1000, forceMs = 1000): Promise<void> {
  if (closedChild(child)) return;
  try { child.kill('SIGTERM'); } catch { /* A failed signal is not a stopped process. */ }
  if (await waitForChildClose(child, graceMs)) return;
  try { child.kill('SIGKILL'); } catch { /* Retain ownership if exit remains unproved. */ }
  if (!await waitForChildClose(child, forceMs)) throw new SshTunnelError('stop-pending');
}
function checkAbort(signal: AbortSignal): void { if (signal.aborted) throw new SshTunnelError('connection-canceled'); }
function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    checkAbort(signal);
    const cancel = () => { clearTimeout(timer); signal.removeEventListener('abort', cancel); reject(new SshTunnelError('connection-canceled')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, milliseconds);
    signal.addEventListener('abort', cancel, { once: true });
  });
}
function probeLoopback(port: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve, reject) => {
    checkAbort(signal);
    const socket = new net.Socket();
    const done = (ready: boolean) => { signal.removeEventListener('abort', cancel); socket.destroy(); resolve(ready); };
    const cancel = () => { socket.destroy(); signal.removeEventListener('abort', cancel); reject(new SshTunnelError('connection-canceled')); };
    signal.addEventListener('abort', cancel, { once: true }); socket.setTimeout(100);
    socket.once('connect', () => done(true)); socket.once('error', () => done(false)); socket.once('timeout', () => done(false));
    socket.connect(port, '127.0.0.1');
  });
}

/** Owns a local tunnel only. It cannot install, execute a remote command, or stop the host. */
export class SshTunnel {
  private readonly profile: SshConnectionProfile;
  private readonly executable: string;
  private readonly configFile: string | undefined;
  private readonly timeout: number;
  private child: ChildProcess | null = null;
  private closePromise: Promise<void> | null = null;
  private stopPromise: Promise<void> | null = null;
  private openPromise: Promise<TunnelEndpoint> | null = null;
  private readonly aborter = new AbortController();
  private opening = false;
  private active = false;
  constructor(profile: unknown, options: SshTunnelOptions = {}, private readonly onLost: () => void = () => undefined) {
    this.profile = sshConnectionProfileSchema.parse(profile);
    const systemSsh = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe') : '/usr/bin/ssh';
    this.executable = privatePath(options.executable ?? systemSsh);
    this.configFile = options.configFile === undefined ? undefined : privatePath(options.configFile);
    this.timeout = options.readyTimeoutMs ?? 10_000;
    if (!Number.isSafeInteger(this.timeout) || this.timeout < 100 || this.timeout > 30_000) throw new SshTunnelError('connection-failed');
  }
  get ownedPid(): number | null { return this.child?.pid ?? null; }
  open(cancellation: AbortSignal): Promise<TunnelEndpoint> {
    if (this.opening || this.child || this.aborter.signal.aborted) return Promise.reject(new SshTunnelError('connection-canceled'));
    this.opening = true;
    const opening = this.openInternal(cancellation);
    this.openPromise = opening;
    void opening.then(() => { if (this.openPromise === opening) this.openPromise = null; }, () => { if (this.openPromise === opening) this.openPromise = null; });
    return opening;
  }
  private async openInternal(cancellation: AbortSignal): Promise<TunnelEndpoint> {
    const signal = AbortSignal.any([cancellation, this.aborter.signal]);
    const end = Date.now() + this.timeout;
    let config: { directory: string; file: string } | undefined;
    let ready = false;
    try {
      config = await createIsolatedConfig(this.profile.sshAlias, this.configFile);
      checkAbort(signal);
      for (let attempt = 0; attempt < 3; attempt++) {
        checkAbort(signal);
        const localPort = await reserveTunnelPort(this.profile.localPort); checkAbort(signal);
        try { await this.start(localPort, signal, end, config.file); ready = true; return { baseUrl: `https://127.0.0.1:${localPort}`, forwardedHost: `127.0.0.1:${this.profile.remotePort}` }; }
        catch (error) {
          await this.stopChild();
          if (signal.aborted) throw new SshTunnelError('connection-canceled');
          if (error instanceof SshTunnelError && error.code === 'port-collision' && this.profile.localPort === undefined && attempt < 2 && Date.now() < end) continue;
          throw error;
        }
      }
      throw new SshTunnelError('port-collision');
    } finally {
      try {
        if (config) await fs.rm(config.directory, { recursive: true, force: true });
        if (ready) {
          checkAbort(signal);
          if (!this.active) throw new SshTunnelError('connection-failed');
        }
      } catch (error) {
        await this.stopChild();
        throw error;
      } finally { this.opening = false; }
    }
  }
  private async start(localPort: number, signal: AbortSignal, end: number, configFile: string): Promise<void> {
    const child = spawn(this.executable, buildSshArguments(this.profile, localPort, configFile), {
      shell: false, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: buildSshEnvironment(),
    });
    this.child = child;
    let stderr = '', failure: SshTunnelError | null = null, bindingSeen = false;
    const bindMarker = `Local forwarding listening on 127.0.0.1 port ${localPort}.`;
    child.stderr?.on('data', (chunk: Buffer) => {
      // Keep a small private diagnostic window. Never publish stderr or key paths.
      stderr = (stderr + chunk.toString('utf8')).slice(-8192);
      if (stderr.includes(bindMarker)) bindingSeen = true;
      if (/host key verification failed|remote host identification has changed|permission denied|address already in use|cannot listen to port|could not request local forwarding/iu.test(stderr)) failure = classifySshFailure(stderr);
    });
    child.once('close', () => {
      if (this.child !== child) return;
      this.child = null;
      if (this.active && !this.aborter.signal.aborted) { this.active = false; this.onLost(); }
    });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', () => { failure = new SshTunnelError('ssh-unavailable'); reject(failure); });
    });
    while (Date.now() < end) {
      checkAbort(signal);
      if (failure) throw failure;
      if (this.child !== child || closedChild(child)) throw classifySshFailure(stderr);
      // A race can bind a different local listener. TCP alone is not proof.
      if (bindingSeen && await probeLoopback(localPort, signal)) {
        checkAbort(signal);
        if (failure) throw failure;
        if (this.child !== child || closedChild(child)) throw classifySshFailure(stderr);
        this.active = true; return;
      }
      await delay(20, signal);
    }
    throw classifySshFailure(stderr);
  }
  private stopChild(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    const child = this.child; this.active = false;
    if (!child) return Promise.resolve();
    return this.stopPromise = stopOwnedSshChild(child).then(() => {
      if (this.child === child && closedChild(child)) this.child = null;
    }).finally(() => { this.stopPromise = null; });
  }
  async waitForExit(): Promise<void> {
    const child = this.child;
    if (!child || closedChild(child)) return;
    await new Promise<void>((resolve) => {
      const finish = () => { child.off('exit', finish); child.off('close', finish); resolve(); };
      child.once('exit', finish); child.once('close', finish);
      if (closedChild(child)) finish();
    });
  }
  close(): Promise<void> {
    this.aborter.abort();
    return this.closePromise ??= (async () => {
      const opening = this.openPromise;
      const [stopped] = await Promise.allSettled([this.stopChild(), opening]);
      if (stopped.status === 'rejected') throw stopped.reason;
      await this.stopChild();
    })().finally(() => { this.closePromise = null; });
  }
}
