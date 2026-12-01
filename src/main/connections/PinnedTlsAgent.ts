import { createHash, timingSafeEqual } from 'node:crypto';
import { Agent } from 'node:https';
import { connect, type TLSSocket } from 'node:tls';

export function createPinnedTlsAgent(origin: string, fingerprint: string): Agent {
  if (!/^https:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/u.test(origin) || Number(new URL(origin).port) > 65535
    || !/^[a-f0-9]{64}$/u.test(fingerprint)) throw new Error('Invalid pinned TLS endpoint.');
  const port = Number(new URL(origin).port), expected = Buffer.from(fingerprint, 'hex');
  const agent = new Agent({ keepAlive: false, maxCachedSessions: 0 });
  agent.createConnection = (_options, callback) => {
    const socket = connect({ host: '127.0.0.1', port, rejectUnauthorized: false, minVersion: 'TLSv1.2' });
    let settled = false;
    const finish = (error: Error | null, verified?: TLSSocket) => {
      if (settled) return;
      settled = true;
      socket.setTimeout(0);
      if (error) socket.destroy();
      callback?.(error, verified ?? socket);
    };
    socket.setTimeout(5000, () => finish(new Error('Pinned TLS connection unavailable.')));
    socket.once('error', () => finish(new Error('Pinned TLS connection unavailable.')));
    socket.once('secureConnect', () => {
      const certificate = socket.getPeerCertificate();
      const actual = certificate.raw && createHash('sha256').update(certificate.raw).digest();
      if (!actual || !timingSafeEqual(expected, actual)) { finish(new Error('Pinned TLS identity mismatch.')); return; }
      const validFrom = Date.parse(certificate.valid_from), validTo = Date.parse(certificate.valid_to), now = Date.now();
      if (!Number.isFinite(validFrom) || !Number.isFinite(validTo) || now < validFrom || now > validTo) {
        finish(new Error('Pinned TLS certificate is outside its validity period.')); return;
      }
      socket.disableRenegotiation();
      finish(null, socket);
    });
    return undefined as unknown as TLSSocket;
  };
  return agent;
}
