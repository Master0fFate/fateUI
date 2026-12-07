import { request } from 'node:https';
import { tailscaleServeIdentitySchema, tailscaleServeOriginSchema } from '../../shared/protocol/tailscaleServe';
import { MAX_COMMAND_BYTES, MAX_RESULT_BYTES } from '../../shared/protocol/methods';
import { RemoteHandshakeError } from './RemoteHandshake';

const unavailable = () => new Error('Private HTTPS transport is unavailable.');

function exchange(url: string, method: 'GET' | 'POST', headers: Record<string, string>, signal: AbortSignal,
  limit: number, body?: string): Promise<{ status: number; bytes: Buffer }> {
  return new Promise((resolve, reject) => {
    const call = request(new URL(url), { method, agent: false, rejectUnauthorized: true, signal, headers }, (response) => {
      const status = response.statusCode;
      if (status === undefined || status < 200 || status > 599 || status === 204 || status === 205 || status >= 300 && status < 400) {
        response.destroy(); reject(unavailable()); return;
      }
      const chunks: Buffer[] = []; let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.byteLength;
        if (size > limit) { response.destroy(); call.destroy(); reject(unavailable()); return; }
        chunks.push(chunk);
      });
      response.once('aborted', () => reject(unavailable())); response.once('error', () => reject(unavailable()));
      response.once('end', () => resolve({ status, bytes: Buffer.concat(chunks, size) }));
    });
    call.once('error', () => reject(unavailable())); call.end(body);
  });
}

export async function verifyPrivateHttpsIdentity(baseUrl: string, hostId: string, signal: AbortSignal): Promise<void> {
  const origin = tailscaleServeOriginSchema.parse(baseUrl);
  const { status, bytes } = await exchange(`${origin}/api/identity`, 'GET', { Accept: 'application/json' },
    AbortSignal.any([signal, AbortSignal.timeout(5_000)]), 1024);
  if (status !== 200) throw unavailable();
  const identity = tailscaleServeIdentitySchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as unknown);
  if (identity.hostId !== hostId) throw new RemoteHandshakeError('identity-mismatch');
}

export function createNativePrivateHttpsFetch(baseUrl: string): typeof fetch {
  const origin = tailscaleServeOriginSchema.parse(baseUrl), endpoint = `${origin}/api/command`;
  return async (input, init) => {
    if (input !== endpoint || init?.method !== 'POST' || typeof init.body !== 'string'
      || init.credentials !== 'omit' || init.redirect !== 'error' || Buffer.byteLength(init.body, 'utf8') > MAX_COMMAND_BYTES) throw unavailable();
    const incoming = new Headers(init.headers), authorization = incoming.get('Authorization'), ticket = incoming.get('X-Fate-Client-Ticket');
    if (!authorization || !/^Bearer fc1_[A-Za-z0-9_-]{43}$/u.test(authorization) || !ticket || !/^ft1_[A-Za-z0-9_-]{43}$/u.test(ticket)) throw unavailable();
    const { status, bytes } = await exchange(endpoint, 'POST', { Origin: origin, Authorization: authorization,
      'X-Fate-Client-Ticket': ticket, 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(init.body, 'utf8')) },
    AbortSignal.any([...(init.signal ? [init.signal] : []), AbortSignal.timeout(10_000)]), MAX_RESULT_BYTES, init.body);
    return new Response(new Uint8Array(bytes), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  };
}
