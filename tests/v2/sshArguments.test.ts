import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { sshConnectionProfileSchema } from '../../src/shared/protocol/connectionProfiles';
import { buildSshArguments, buildSshEnvironment, classifySshFailure, reserveTunnelPort, stopOwnedSshChild, SshTunnel } from '../../src/main/connections/SshTunnel';
import { ConnectionProfileStore } from '../../src/main/connections/ConnectionProfileStore';
import { DesktopConnectionRouter } from '../../src/main/connections/DesktopConnectionRouter';

const profile = { id: randomUUID(), label: 'Fixture host', hostId: randomUUID(), approved: true as const, transport: 'ssh' as const,
  sshAlias: 'fixture-only', remotePort: 44221, tlsFingerprint: 'a'.repeat(64), credentialRef: path.join(process.env.FATE_V2_TEST_ROOT!, 'client-reference'),
  workspaceId: randomUUID(), workspaceGeneration: 3 };

describe('SSH argument and ownership unit checks; not SSH acceptance', () => {
  it('keeps system SSH in an array with strict tunnel-only flags and no multiplex master', () => {
    const args = buildSshArguments(profile, 44222, path.resolve('isolated-ssh-config'));
    for (const option of ['-N', '-T', '-a', '-x', 'BatchMode=yes', 'StrictHostKeyChecking=yes', 'ExitOnForwardFailure=yes',
      'ForwardAgent=no', 'PermitLocalCommand=no', 'RemoteCommand=none', 'ControlMaster=no', 'ControlPersist=no', 'ControlPath=none', 'ForkAfterAuthentication=no']) expect(args).toContain(option);
    expect(args.slice(-2)).toEqual(['--', 'fixture-only']);
    expect(args).toContain('127.0.0.1:44222:127.0.0.1:44221');
    expect(args).not.toContain('ClearAllForwardings=yes'); expect(args).not.toContain(profile.credentialRef);
  });
  it.each(['-Fanything', 'x y', 'x;echo', 'x\nHost', 'x@y', 'x$(echo)', '`id`'])('rejects unsafe alias %j', (sshAlias) => {
    expect(() => buildSshArguments({ ...profile, sshAlias }, 44222, path.resolve('isolated-ssh-config'))).toThrow();
  });
  it.each([0, -1, 65536, 1.5, '22'])('rejects invalid remote port %j', (remotePort) => {
    expect(sshConnectionProfileSchema.safeParse({ ...profile, remotePort }).success).toBe(false);
  });
  it('retains old direct M4 profiles and returns no private SSH fields to the renderer', async () => {
    const direct = { id: randomUUID(), label: 'Direct host', hostId: randomUUID(), approved: true as const,
      baseUrl: 'http://127.0.0.1:44223', credentialRef: profile.credentialRef };
    const { tlsFingerprint: _fingerprint, ...oldSsh } = { ...profile, id: randomUUID() };
    const directory = await fs.mkdtemp(path.join(process.env.FATE_V2_TEST_ROOT!, 'legacy-ssh-'));
    const file = path.join(directory, 'profiles.json');
    const readCredential = vi.fn(async () => `fc1_${'x'.repeat(43)}`);
    let router: DesktopConnectionRouter | undefined;
    try {
      await fs.writeFile(file, JSON.stringify({ version: 1, profiles: [direct, oldSsh] }), { mode: 0o600 });
      const loaded = await ConnectionProfileStore.fromFile(file);
      await loaded.saveSsh(profile, file, () => true);
      const store = await ConnectionProfileStore.fromFile(file);
      expect(store.resolve(direct.id)).toEqual(direct); expect(store.resolve(profile.id)).toEqual(profile);
      expect(store.resolve(oldSsh.id)).toEqual(oldSsh);
      expect(store.list()).toEqual([direct, oldSsh, profile].map(({ id, label, hostId }) => ({ id, label, hostId })));
      expect(JSON.stringify(store.list())).not.toContain(profile.credentialRef); expect(JSON.stringify(store.list())).not.toContain(profile.sshAlias);
      router = new DesktopConnectionRouter(new ConnectionProfileStore([direct, oldSsh], readCredential));
      await router.select({ kind: 'remote', profileId: direct.id });
      const directResult = await router.connect({ generation: router.state.generation }, () => true);
      expect(directResult).toMatchObject({ kind: 'remote', status: 'error', message: 'direct-profile-unavailable' });
      expect(readCredential).not.toHaveBeenCalled();
      await expect(router.routeLegacy('project:open', () => undefined)).rejects.toThrow(/local desktop/u);
      await router.select({ kind: 'remote', profileId: oldSsh.id });
      const result = await router.connect({ generation: router.state.generation }, () => true);
      expect(result).toMatchObject({ kind: 'remote', status: 'error', message: 'ssh-service-verification-unavailable' });
      expect(readCredential).not.toHaveBeenCalled();
    } finally { await router?.close(); await fs.rm(directory, { recursive: true, force: true }); }
  });
  it('keeps configured SSH agent access but does not copy provider/askpass environment to ssh', () => {
    expect(buildSshEnvironment({ PATH: '/usr/bin', HOME: '/fixture/home', SSH_AUTH_SOCK: '/fixture/agent',
      OPENAI_API_KEY: 'fixture-only-secret', SSH_ASKPASS: '/fixture/prompt', NODE_OPTIONS: '--inspect' }))
      .toEqual({ PATH: '/usr/bin', HOME: '/fixture/home', SSH_AUTH_SOCK: '/fixture/agent', LANG: 'C', LC_ALL: 'C' });
  });
  it.each([
    ['Host key verification failed.', 'host-verification-required'],
    ['WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!', 'host-verification-required'],
    ['Permission denied (publickey).', 'authentication-failed'],
    ['bind [127.0.0.1]:123: Address already in use', 'port-collision'],
  ])('classifies bounded private stderr %j without returning its bytes', (stderr, code) => {
    const error = classifySshFailure(stderr); expect(error.code).toBe(code); expect(error.message).not.toContain(stderr);
  });
  it('uses a real local socket to refuse a port collision', async () => {
    const server = net.createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('Fixture socket is unavailable.');
    try { await expect(reserveTunnelPort(address.port)).rejects.toMatchObject({ code: 'port-collision' }); }
    finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  });
  it('reports missing real ssh executable without accepting a listener', async () => {
    const configFile = path.join(process.env.FATE_V2_TEST_ROOT!, 'ssh-config');
    await fs.writeFile(configFile, 'Host fixture-only\n  HostName 127.0.0.1\n');
    const tunnel = new SshTunnel(profile, { executable: path.join(process.env.FATE_V2_TEST_ROOT!, 'absent-ssh'), configFile });
    try {
      await expect(tunnel.open(new AbortController().signal)).rejects.toMatchObject({ code: 'ssh-unavailable' });
      expect(tunnel.ownedPid).toBeNull(); await tunnel.close();
    } finally { await fs.rm(configFile, { force: true }); }
  });
  it('keeps a failed SSH selection remote and does not admit a local workspace operation', async () => {
    const router = new DesktopConnectionRouter(new ConnectionProfileStore([profile], async () => `fc1_${'x'.repeat(43)}`), {}, {
      tunnelOptions: { executable: path.join(process.env.FATE_V2_TEST_ROOT!, 'absent-ssh'), configFile: path.join(process.env.FATE_V2_TEST_ROOT!, 'absent-config') },
    });
    try {
      await router.select({ kind: 'remote', profileId: profile.id });
      await router.connect({ generation: router.state.generation }, () => true);
      expect(router.state).toMatchObject({ kind: 'remote', status: 'error', message: 'ssh-config-unavailable', scope: null });
      await expect(router.routeLegacy('project:open', () => undefined)).rejects.toThrow(/local desktop/u);
    } finally { await router.close(); }
  });
  it('opens the SSH tunnel for a provisioned profile and keeps failures remote', async () => {
    const readCredential = vi.fn(async () => `fc1_${'x'.repeat(43)}`);
    const store = new ConnectionProfileStore([profile], readCredential);
    const opening = vi.spyOn(SshTunnel.prototype, 'open').mockRejectedValue(new Error('fixture failure'));
    const router = new DesktopConnectionRouter(store);
    try {
      await router.select({ kind: 'remote', profileId: profile.id });
      const result = await router.connect({ generation: router.state.generation }, () => true);
      expect(readCredential).toHaveBeenCalledOnce(); expect(opening).toHaveBeenCalledOnce();
      expect(result).toMatchObject({ kind: 'remote', status: 'error', message: 'connection-failed', scope: null });
    } finally { opening.mockRestore(); await router.close(); }
  });
  it('closes one real child and leaves the separate original host PID alive', async () => {
    const owned = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', shell: false });
    const host = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', shell: false });
    try {
      await Promise.all([once(owned, 'spawn'), once(host, 'spawn')]);
      await stopOwnedSshChild(owned, 1000, 1000); expect(owned.exitCode !== null || owned.signalCode !== null).toBe(true);
      if (!host.pid) throw new Error('Independent fixture PID is unavailable.'); process.kill(host.pid, 0);
    } finally { await Promise.all([stopOwnedSshChild(owned, 1000, 1000), stopOwnedSshChild(host, 1000, 1000)]); }
  });
  it('retains the real child after refused signals and holds shutdown until its exit', async () => {
    const owned = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', shell: false });
    await once(owned, 'spawn'); const kill = vi.spyOn(owned, 'kill').mockReturnValue(false);
    const tunnel = new SshTunnel(profile);
    (tunnel as unknown as { child: typeof owned }).child = owned;
    const router = new DesktopConnectionRouter(new ConnectionProfileStore([profile]));
    (router as unknown as { tunnel: SshTunnel }).tunnel = tunnel;
    let settled = false;
    let shutdown: Promise<void> | undefined;
    try {
      await expect(stopOwnedSshChild(owned, 1, 1)).rejects.toMatchObject({ code: 'stop-pending' });
      expect(owned.exitCode).toBeNull(); expect(owned.signalCode).toBeNull();
      kill.mockClear();
      shutdown = router.closeForShutdown().then(() => { settled = true; });
      await vi.waitFor(() => expect(kill).toHaveBeenCalledTimes(2), { timeout: 3000 });
      await new Promise((resolve) => setTimeout(resolve, 1100));
      expect(settled).toBe(false); expect(tunnel.ownedPid).toBe(owned.pid);
      await expect(router.select({ kind: 'remote', profileId: profile.id })).rejects.toThrow();
      kill.mockRestore(); await stopOwnedSshChild(owned, 1000, 1000); await shutdown;
      expect(settled).toBe(true); expect(tunnel.ownedPid).toBeNull();
    } finally { kill.mockRestore(); await stopOwnedSshChild(owned, 1000, 1000); await shutdown; }
  }, 10000);
});
