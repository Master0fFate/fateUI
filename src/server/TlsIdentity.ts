import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, X509Certificate } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { assertPrivateWindowsAcl } from '../core/storage/WindowsPrivateAcl';

export interface TlsIdentity { readonly key: string; readonly cert: string; readonly fingerprint: string }

function der(tag: number, value: Buffer): Buffer {
  const length = value.length < 128 ? Buffer.from([value.length]) : value.length < 256
    ? Buffer.from([0x81, value.length]) : Buffer.from([0x82, value.length >> 8, value.length & 255]);
  return Buffer.concat([Buffer.from([tag]), length, value]);
}
const sequence = (...values: Buffer[]) => der(0x30, Buffer.concat(values));
const oid = (hex: string) => der(0x06, Buffer.from(hex, 'hex'));
const algorithm = () => sequence(oid('2a8648ce3d040302'));
function certificateTime(date: Date): Buffer {
  const year = date.getUTCFullYear();
  const generalized = year < 1950 || year >= 2050;
  const dateYear = generalized ? String(year).padStart(4, '0') : String(year % 100).padStart(2, '0');
  return der(generalized ? 0x18 : 0x17, Buffer.from(`${dateYear}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}${String(date.getUTCHours()).padStart(2, '0')}${String(date.getUTCMinutes()).padStart(2, '0')}${String(date.getUTCSeconds()).padStart(2, '0')}Z`));
}
function generate(): TlsIdentity {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const name = sequence(der(0x31, sequence(oid('550403'), der(0x0c, Buffer.from('Fate UI companion')))));
  const now = Date.now();
  const serial = randomBytes(16); serial[0] = (serial[0]! & 0x3f) | 0x40;
  const tbs = sequence(der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, serial), algorithm(), name,
    sequence(certificateTime(new Date(now - 60_000)), certificateTime(new Date(now + 3650 * 24 * 60 * 60 * 1000))), name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, sequence(sequence(oid('551d11'), der(0x04, sequence(der(0x87, Buffer.from([127, 0, 0, 1]))))))));
  const certificate = sequence(tbs, algorithm(), der(0x03, Buffer.concat([Buffer.from([0]), sign('sha256', tbs, privateKey)])));
  const cert = `-----BEGIN CERTIFICATE-----\n${certificate.toString('base64').match(/.{1,64}/gu)!.join('\n')}\n-----END CERTIFICATE-----\n`;
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), cert,
    fingerprint: new X509Certificate(cert).fingerprint256.replaceAll(':', '').toLowerCase() };
}
function target(root: string): string { return path.join(root, 'companion-tls.json'); }
function validate(value: unknown, allowExpired = false): TlsIdentity {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Companion TLS identity is invalid.');
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== 'cert,key,version' || record.version !== 1
    || typeof record.key !== 'string' || typeof record.cert !== 'string') throw new Error('Companion TLS identity is invalid.');
  const cert = new X509Certificate(record.cert), key = createPrivateKey(record.key);
  if (!cert.checkPrivateKey(key) || !cert.verify(createPublicKey(key)) || !allowExpired && Date.parse(cert.validTo) <= Date.now()
    || Date.parse(cert.validFrom) > Date.now()) throw new Error('Companion TLS identity is invalid or expired.');
  return { key: record.key, cert: record.cert, fingerprint: cert.fingerprint256.replaceAll(':', '').toLowerCase() };
}
async function recoverLinkedStage(root: string, file: string): Promise<void> {
  const destination = await fs.lstat(file);
  if (!destination.isFile() || destination.isSymbolicLink() || destination.nlink !== 2) return;
  for (const name of await fs.readdir(root)) {
    if (!/^\.companion-tls-[0-9a-f]{32}\.tmp$/u.test(name)) continue;
    const stage = path.join(root, name);
    const candidate = await fs.lstat(stage).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!candidate?.isFile() || candidate.isSymbolicLink() || candidate.dev !== destination.dev || candidate.ino !== destination.ino) continue;
    await fs.unlink(stage).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    return;
  }
}
export async function readTlsIdentity(root: string, allowExpired = false): Promise<TlsIdentity> {
  const file = target(root);
  await recoverLinkedStage(root, file);
  const before = await fs.lstat(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size < 1 || before.size > 32768
    || process.platform !== 'win32' && ((before.mode & 0o077) !== 0 || process.getuid && before.uid !== process.getuid())) {
    throw new Error('Companion TLS identity storage is unsafe.');
  }
  await assertPrivateWindowsAcl(file);
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const live = await handle.stat();
    if (!live.isFile() || live.nlink !== 1 || live.size !== before.size || live.dev !== before.dev || live.ino !== before.ino) throw new Error('Companion TLS identity storage changed.');
    const data = Buffer.alloc(32769), { bytesRead } = await handle.read(data, 0, data.length, 0);
    if (bytesRead !== before.size) throw new Error('Companion TLS identity storage changed.');
    return validate(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, bytesRead))), allowExpired);
  } finally { await handle.close(); }
}
export async function provisionTlsIdentity(root: string, rotate = false): Promise<TlsIdentity> {
  if (rotate) await readTlsIdentity(root, true);
  const identity = generate(), destination = target(root);
  await assertPrivateWindowsAcl(root);
  const file = path.join(root, `.companion-tls-${randomBytes(16).toString('hex')}.tmp`);
  const handle = await fs.open(file, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    try {
      await assertPrivateWindowsAcl(file);
      await handle.writeFile(JSON.stringify({ version: 1, key: identity.key, cert: identity.cert }), 'utf8');
      await handle.sync();
      const data = Buffer.alloc(32769), { bytesRead } = await handle.read(data, 0, data.length, 0);
      if (bytesRead >= data.length) throw new Error('Companion TLS identity is invalid.');
      validate(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, bytesRead))));
    } finally { await handle.close(); }
    await assertPrivateWindowsAcl(file);
    if (rotate) await fs.rename(file, destination);
    else await fs.link(file, destination);
    await fs.unlink(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    try { const directory = await fs.open(root, 'r'); try { await directory.sync(); } finally { await directory.close(); } }
    catch (error) { if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EINVAL', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error; }
    return await readTlsIdentity(root);
  } finally {
    await fs.unlink(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}
