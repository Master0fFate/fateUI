import net from 'node:net';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { once } from 'node:events';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import './loopbackGuard.mjs';
import { test, expect } from '@playwright/test';
import { mock } from 'node:test';
import { createFateCore } from '../../src/core/createFateCore';
import { MultiProjectPiRuntime } from '../../src/main/pi/MultiProjectPiRuntime';
import { ownerCredentialPath } from '../../src/server/auth/AuthStore';
import { startAuthenticatedNodeServerWithFactory } from '../../src/server/http/startAuthenticatedNodeServer';
import { FakePiSdkAdapter } from '../v2/helpers/fakePi';
import { privateTestRoot } from '../v2/helpers/isolatedEnvironment';
import { RemoteCoreClient } from '../../src/main/connections/RemoteCoreClient';
import { createServer, get } from 'node:https';
import { createServer as createTlsServer } from 'node:tls';
import { createNativeForwardedFetch } from '../../src/main/connections/NativeForwardedHttp';
import { createPinnedTlsAgent } from '../../src/main/connections/PinnedTlsAgent';
import { DesktopConnectionRouter } from '../../src/main/connections/DesktopConnectionRouter';
import { ConnectionProfileStore } from '../../src/main/connections/ConnectionProfileStore';
import { SshTunnel, stopOwnedSshChild } from '../../src/main/connections/SshTunnel';
import { NativeEventTransport } from '../../src/main/connections/NativeEventTransport';

const fixtureKey = `-----BEGIN PRIVATE KEY-----
MIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCTRl+4Nzdg0WRn
llO5Dt8lHDJZGhe3C96c7KxKtR9yuaN77GaFkSFyoy5DyYqLDNnT8GmIuXsRyytm
LI/gVCxHCET9aYX3PRdsk4sfSU1bpmEEyHKua2to1L3GHgUqjggzYoSGztSpyZgZ
5OySoBSG+lNV7djshbkIHl8ic3zpZt5PZnBqpGv5XWD7LDA/wlBwZAEvjMzk/IHC
KEfzKFyydF2UQJakMxGBbdt+nyBD4tA/eDkavg5o+3lZLsjj/UqTPMMsStwjfsrM
QNxqcMGpWk8yR1obOrWbUILqirD9LtJnVtVehsu1F3HwnNsQtpxxXZ3cIqCL3uBT
yoQ06zZXAgMBAAECggEAFbgeK6uw9g1LUl+AD12bGPz0i+FmN+9/MANTUV0uuxuX
eZIeeHozxZU9IHAbh3Aou7HLzocUGEavKs1NlpazRPJ6QikKwbB3wOJtdPq5dtet
nSf2ibR7zaT6K7qHpoP1v6Y6xyq/gB6j2MXDAcir3lASdCy0fgUmiYT5ILqJZF42
+0oQTeVlcBQcHdBLDmAm5hJ5pw/8d7OOYr3K4X+xphbc6Om1+sC80Cc8dzRRwvNa
FtUyDxzFpECCL6EpHmtDh6fa8Mt7dF42RV3eG7hPkwOUJWc4/5leoGcEEAyq7996
1U6K99lN/wMfH1TTtDlLnHJpQx2fD6pRjr5y/93asQKBgQDLf/wBfhQ45++KJFCK
7j1JZMu94L/wgeXm6Y/tJaQ8Y/Pb4QzGXTFWsFe3L50Avt7rxPil+Okr7dlssyAF
Er1251Lq1tWMl6K18fC86bWIlTCojOKLjqhbznWTCSf6IH0kQNlB+aE6USWVAByN
TabvmlfeAxf4/IWKRnSbbzD2/wKBgQC5RQt15Cy7EWNYVn1T7oEnMel6+E1dBI3t
juBN5VAgrub8cr4G/OcYUeSe4VtA/g8sz30WeYJUiOcGJ9YdfPTeewH1jwEGVt4N
E6C85sahltIUYi+HugppbwvtH75wtZZ1hq66nIoVtnMeHN5pi7qug/UmSW4wcFlG
+qluO8/YqQKBgHzEQkjT+SgOo+HJdAxKFw9JmlUXV/boXYFez9xxCKnyClBUQdXY
y2hAA/ePXK5ZWCmrgVuZKbTCRl0L0eTqYXlmSIMtJo7lZWAyLwxUKfXMqqGch0VT
OMvY4GM+6ODFTJSOoeV+XKh5mhYplFfaNTCQK7E1qlwAzwtBOTsXSCkXAoGAWEnV
501gH5lurUcyHFA5TfNUH1y6iUxFUmLW82gG4jxXKRCJDA1zFzzXZPthoDwyARmz
s4UeHajL5zwOpijJDEi0K1AFnf7BfJvQ6pRTLegQntQXcGew1IOtvEd3WoC+fa08
EQPOLgCvJTd+qe+De+y4Y5F0qDKx6MhE+5oXN1kCgYB3TIu/UHXfimaIeALTKQBQ
wEE1TBZkmKLvtKeT4laPp/brZ6Q80KiCYI+FSAApJ8hiwxteWEOn/PyIR8EV3EtF
e9l4Y7lZvQGi6XvsAZah1LED2XTxoPWEU+YnPKJ+XYYBnLF/1vPluTaSAypzFG6f
o4vAV1GLYZHsoC4fxq18Ow==
-----END PRIVATE KEY-----`;
const fixtureCertificate = `-----BEGIN CERTIFICATE-----
MIIDBTCCAe2gAwIBAgIUUY54b3r55ucUXlLgJdX7i4EIAc8wDQYJKoZIhvcNAQEL
BQAwEjEQMA4GA1UEAwwHZml4dHVyZTAeFw0yNjExMzAxODA5MzVaFw0zNjExMjcx
ODA5MzVaMBIxEDAOBgNVBAMMB2ZpeHR1cmUwggEiMA0GCSqGSIb3DQEBAQUAA4IB
DwAwggEKAoIBAQCTRl+4Nzdg0WRnllO5Dt8lHDJZGhe3C96c7KxKtR9yuaN77GaF
kSFyoy5DyYqLDNnT8GmIuXsRyytmLI/gVCxHCET9aYX3PRdsk4sfSU1bpmEEyHKu
a2to1L3GHgUqjggzYoSGztSpyZgZ5OySoBSG+lNV7djshbkIHl8ic3zpZt5PZnBq
pGv5XWD7LDA/wlBwZAEvjMzk/IHCKEfzKFyydF2UQJakMxGBbdt+nyBD4tA/eDka
vg5o+3lZLsjj/UqTPMMsStwjfsrMQNxqcMGpWk8yR1obOrWbUILqirD9LtJnVtVe
hsu1F3HwnNsQtpxxXZ3cIqCL3uBTyoQ06zZXAgMBAAGjUzBRMB0GA1UdDgQWBBRt
X8Xs1ayKiQG6TgB8dsua+syH0jAfBgNVHSMEGDAWgBRtX8Xs1ayKiQG6TgB8dsua
+syH0jAPBgNVHRMBAf8EBTADAQH/MA0GCSqGSIb3DQEBCwUAA4IBAQAAYNSSN7S6
KWC4VNCq713dU+ragkFc2GSLXGtxbV5YmLGOqohap9TsGR94O0rj/GNyUPukFh4q
c2jcpAagyOE82Kg76D5wEv8qTXrHHjI9ZA2eV7DPOKcrH4vYktcCnw/e5/Bvgh6+
NbjQBcA0MDDk7dCZPxUp2a7wMxayX1QQNaReiAcix9Y5y8il7vbX46Jl1Kb1yKOY
Bpw48HljTHJZ7FfgCH+tn5OJX60DKsti+kRijUTnDWnCkux3wS71eOj4OBheY+mh
lnoIBve0mduvMjEzFoFUeXb8wQJEvhNIJx1TlYfW9cgC6V/LHBPorm4rmAlNSsVW
fUBaeHkcFmKF
-----END CERTIFICATE-----`;
const tlsFingerprint = createHash('sha256').update(new X509Certificate(fixtureCertificate).raw).digest('hex');
const tlsOptions = { key: fixtureKey, cert: fixtureCertificate };

async function freePort(): Promise<number> {
  const probe = net.createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
  const address = probe.address();
  if (!address || typeof address === 'string') throw new Error('Fixture port is unavailable.');
  await new Promise<void>((resolve) => probe.close(() => resolve())); return address.port;
}

test.describe('real loopback relay HTTP/WS header and host-health checks; not OpenSSH acceptance', () => {
  test('rejects bodyless and redirected command responses without following another route', async () => {
    let status = 204; const urls: Array<string | undefined> = [];
    const server = createServer(tlsOptions, (request, response) => { urls.push(request.url); response.writeHead(status, { Location: '/different' }); response.end(); });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('Fixture port is unavailable.');
    const origin = `https://127.0.0.1:${address.port}`, send = createNativeForwardedFetch(origin, '127.0.0.1:49332', tlsFingerprint);
    const input: RequestInit = { method: 'POST', body: '{}', credentials: 'omit', redirect: 'error',
      headers: { Authorization: `Bearer fc1_${'a'.repeat(43)}`, 'X-Fate-Client-Ticket': `ft1_${'b'.repeat(43)}` } };
    try {
      const wrongPin = createNativeForwardedFetch(origin, '127.0.0.1:49332', '0'.repeat(64));
      await expect(wrongPin(`${origin}/api/command`, input)).rejects.toThrow();
      expect(urls).toEqual([]);
      await expect(send(`${origin}/api/command`, input)).rejects.toThrow(/transport/u);
      status = 302; await expect(send(`${origin}/api/command`, input)).rejects.toThrow(/transport/u);
      expect(urls).toEqual(['/api/command', '/api/command']);
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  });
  test('keeps the original Host guard and verifies host identity/readiness through a different local port', async () => {
    const root = await fs.mkdtemp(path.join(privateTestRoot(), 'forwarded-host-'));
    const home = path.join(root, 'home'), workspace = path.join(root, 'workspace');
    await fs.mkdir(home, { mode: 0o700 }); await fs.mkdir(workspace, { mode: 0o700 });
    const port = await freePort(), adapter = new FakePiSdkAdapter();
    const server = await startAuthenticatedNodeServerWithFactory({ profile: { profileId: 'forwarded', home }, workspaces: [workspace],
      host: '127.0.0.1', port, flags: { terminal: false, browser: false }, maxPermission: 'edit' },
    (options) => createFateCore({ ...options, adapter,
      createRuntime: (dependencies) => new MultiProjectPiRuntime({ ...dependencies,
        createSessionTitleGenerator: () => ({ generate: async () => null }) }) }), () => undefined);
    const sockets = new Set<net.Socket>(), observedHosts: string[] = [];
    const relay = createTlsServer(tlsOptions, (socket) => {
      const upstream = net.connect(port, '127.0.0.1'); sockets.add(socket); sockets.add(upstream);
      socket.once('data', (chunk: Buffer) => { const host = /\r\nHost:\s*([^\r\n]+)/iu.exec(chunk.toString('utf8'))?.[1]; if (host) observedHosts.push(host); });
      socket.on('error', () => upstream.destroy()); upstream.on('error', () => socket.destroy());
      socket.on('close', () => { sockets.delete(socket); upstream.destroy(); }); upstream.on('close', () => { sockets.delete(upstream); socket.destroy(); });
      socket.pipe(upstream); upstream.pipe(socket);
    });
    relay.listen(0, '127.0.0.1'); await once(relay, 'listening');
    const local = relay.address(); if (!local || typeof local === 'string') throw new Error('Fixture relay is unavailable.');
    const baseUrl = `https://127.0.0.1:${local.port}`, forwardedHost = `127.0.0.1:${port}`;
    const owner = await fs.readFile(ownerCredentialPath(server.core.paths), 'utf8');
    const issued = await server.auth.issueClientCredential(owner, [workspace]);
    const hostId = await fs.readFile(path.join(path.dirname(server.core.paths.dataRoot), 'host-id'), 'utf8');
    const origin = server.core.runtime.workspaceOrigin(workspace); if (!origin) throw new Error('Registered fixture workspace is unavailable.');
    const client = new RemoteCoreClient({ id: randomUUID(), approved: true, label: 'Fixture host', hostId, baseUrl,
      credentialRef: path.join(root, 'unused-fixture-reference') }, issued.credential, 1, () => undefined, [], {
      forwardedHost, tlsFingerprint, handshake: { hostId, ...origin }, outcomeStorage: true, saveOutcomes: async () => undefined,
    });
    try {
      // The relay's port remains unauthorized. This is the unchanged real Host guard.
      const health = await new Promise<number | undefined>((resolve, reject) => {
        get(`${baseUrl}/healthz`, { agent: createPinnedTlsAgent(baseUrl, tlsFingerprint) }, (response) => {
          response.resume(); response.once('end', () => resolve(response.statusCode));
        }).once('error', reject);
      });
      expect(health).toBe(403);
      observedHosts.length = 0;
      const rejected = new RemoteCoreClient({ ...client.profile, id: randomUUID() }, issued.credential, 3, () => undefined, [], {
        forwardedHost, tlsFingerprint: '0'.repeat(64), handshake: { hostId, ...origin }, outcomeStorage: true, saveOutcomes: async () => undefined,
      });
      try { await rejected.connect(() => true); expect(rejected.state.status).toBe('error'); expect(observedHosts).toEqual([]); }
      finally { rejected.close(); }
      await client.connect(() => true); expect(client.state.status).toBe('observing');
      expect(client.state.scope).toMatchObject({ ...origin, hostId, serverEpoch: server.serverEpoch });
      expect(client.state.providerStatus).toBe('auth-required');
      expect(observedHosts.filter((value) => value === forwardedHost).length).toBeGreaterThanOrEqual(2);
      const sshProfile = { id: randomUUID(), label: 'SSH fixture', hostId, approved: true as const, transport: 'ssh' as const,
        sshAlias: 'fixture', remotePort: port, tlsFingerprint, credentialRef: path.join(root, 'unused-fixture-reference'),
        workspaceId: origin.workspaceId, workspaceGeneration: origin.workspaceGeneration };
      const children: ChildProcess[] = [], disconnects: Array<() => void> = [];
      const open = mock.method(SshTunnel.prototype, 'open', async function (this: SshTunnel) {
        const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', shell: false });
        children.push(child); await once(child, 'spawn');
        (this as unknown as { child: ChildProcess }).child = child;
        return { baseUrl, forwardedHost };
      });
      const makeRouter = (fingerprint: string) => new DesktopConnectionRouter(new ConnectionProfileStore([
        { ...sshProfile, tlsFingerprint: fingerprint },
      ], async () => issued.credential), { outcomeStorage: true, saveOutcomes: async () => undefined,
        makeEvents: (onEvent, onDisconnect) => {
          disconnects.push(onDisconnect);
          return new NativeEventTransport(baseUrl, issued.credential, onEvent, onDisconnect, forwardedHost, fingerprint);
        } });
      const badRouter = makeRouter('0'.repeat(64)), router = makeRouter(tlsFingerprint);
      try {
        observedHosts.length = 0;
        await badRouter.select({ kind: 'remote', profileId: sshProfile.id });
        await badRouter.connect({ generation: badRouter.state.generation }, () => true);
        expect(badRouter.state.status).toBe('error'); expect(observedHosts).toEqual([]);
        await router.select({ kind: 'remote', profileId: sshProfile.id });
        await router.connect({ generation: router.state.generation }, () => true);
        expect(router.state.status).toBe('observing');
        expect(router.state.scope).toMatchObject({ ...origin, hostId, serverEpoch: server.serverEpoch });
        expect(observedHosts.filter((value) => value === forwardedHost).length).toBeGreaterThanOrEqual(2);
        const firstChild = children.at(-1)!;
        const oldDisconnect = disconnects.at(-1)!;
        const disconnected = new Promise<void>((resolve) => {
          const unsubscribe = router.subscribe((state) => {
            if (state.status === 'disconnected' && state.message === 'disconnected') { unsubscribe(); resolve(); }
          });
        });
        for (const socket of sockets) socket.destroy();
        await disconnected;
        expect(firstChild.exitCode !== null || firstChild.signalCode !== null).toBe(true);
        await router.connect({ generation: router.state.generation }, () => true);
        expect(router.state.status).toBe('observing');
        const newChild = children.at(-1)!, generation = router.state.generation;
        oldDisconnect();
        expect(router.state.generation).toBe(generation);
        expect(router.state.status).toBe('observing');
        expect(newChild.exitCode).toBeNull(); expect(newChild.signalCode).toBeNull();
      } finally {
        await badRouter.close(); await router.close(); open.mock.restore();
        await Promise.all(children.map((child) => stopOwnedSshChild(child)));
      }
      const journal = path.join(server.core.paths.dataRoot, 'commands', 'v1');
      await fs.mkdir(journal, { recursive: true, mode: 0o700 }); await fs.writeFile(path.join(journal, 'unknown.json'), '{}', { mode: 0o600 });
      const unhealthy = new RemoteCoreClient({ ...client.profile, id: randomUUID() }, issued.credential, 2, () => undefined, [], {
        forwardedHost, tlsFingerprint, handshake: { hostId, ...origin }, outcomeStorage: true, saveOutcomes: async () => undefined,
      });
      try { await unhealthy.connect(() => true); expect(unhealthy.state.message).toBe('profile-unhealthy'); expect(unhealthy.state.scope).toBeNull(); }
      finally { unhealthy.close(); await fs.rm(path.join(journal, 'unknown.json')); }
    } finally {
      client.close(); for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => relay.close(() => resolve()));
      expect((await server.stop()).status).toBe('settled'); await adapter.dispose(); await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
});

test.afterEach(() => mock.reset());
