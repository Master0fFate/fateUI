import { createHash } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { assertPrivateWindowsAcl } from '../../core/storage/WindowsPrivateAcl';
import { readClientCredentialReference } from '../../server/auth/AuthStore';
import { connectionProfileSchema, type ConnectionProfile } from '../../shared/contracts/connections';
import { httpsConnectionProfileSchema, sshConnectionProfileSchema } from '../../shared/protocol/connectionProfiles';
import { readPrivateConnectionJson, writePrivateConnectionJson } from './PrivateConnectionFile';
import { OwnerLock } from '../../core/ownership/OwnerLock';

const origin = z.string().refine((value) => /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/u.test(value)
  && Number(new URL(value).port) <= 65535, 'Use an explicit numeric loopback SSH tunnel.');
const reference = z.string().refine((value) => path.isAbsolute(value) && path.normalize(value) === value);
export const approvedConnectionProfileSchema = connectionProfileSchema.omit({ transport: true }).extend({ approved: z.literal(true),
  baseUrl: origin, credentialRef: reference }).strict();
const approvedHttpsConnectionProfileSchema = httpsConnectionProfileSchema.extend({ credentialRef: reference });
export type ApprovedHttpsConnectionProfile = z.infer<typeof approvedHttpsConnectionProfileSchema>;
export const approvedSshConnectionProfileSchema = sshConnectionProfileSchema.extend({ credentialRef: reference }).strict();
const storedSshConnectionProfileSchema = approvedSshConnectionProfileSchema.extend({ tlsFingerprint: approvedSshConnectionProfileSchema.shape.tlsFingerprint.optional() });
export type ApprovedSshConnectionProfile = z.infer<typeof storedSshConnectionProfileSchema>;
export type StoredConnectionProfile = ApprovedConnectionProfile | ApprovedSshConnectionProfile | ApprovedHttpsConnectionProfile;
export function isHttpsConnectionProfile(profile: StoredConnectionProfile): profile is ApprovedHttpsConnectionProfile {
  return 'transport' in profile && profile.transport === 'https';
}
export function publicConnectionProfile(profile: StoredConnectionProfile): ConnectionProfile {
  const { id, label, hostId } = profile;
  return connectionProfileSchema.parse({ id, label, hostId, ...(isHttpsConnectionProfile(profile) ? { transport: 'https' } : {}) });
}
export function isSshConnectionProfile(profile: StoredConnectionProfile): profile is ApprovedSshConnectionProfile {
  return 'transport' in profile && profile.transport === 'ssh';
}
const storeSchema = z.object({ version: z.literal(1), profiles: z.array(z.union([approvedConnectionProfileSchema, storedSshConnectionProfileSchema, approvedHttpsConnectionProfileSchema])).max(16) }).strict()
  .refine(({ profiles }) => new Set(profiles.map((profile) => profile.id)).size === profiles.length);
export type ApprovedConnectionProfile = z.infer<typeof approvedConnectionProfileSchema>;
const unavailable = () => new Error('Approved desktop connection profiles are unavailable.');

/** Main-owned private configuration. Renderer choices contain no credential path or token. */
export class ConnectionProfileStore {
  private profiles: readonly StoredConnectionProfile[];
  private writes: Promise<void> = Promise.resolve();
  constructor(profiles: readonly StoredConnectionProfile[] = [],
    private readonly readCredential: (approvedPath: string) => Promise<string> = readClientCredentialReference) {
    this.profiles = storeSchema.parse({ version: 1, profiles }).profiles;
  }
  static async fromFile(file: string): Promise<ConnectionProfileStore> {
    if (!path.isAbsolute(file) || path.normalize(file) !== file) throw unavailable();
    let before;
    try { before = await fs.lstat(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new ConnectionProfileStore();
      throw unavailable();
    }
    try {
      const parent = await fs.lstat(path.dirname(file));
      if (!before.isFile() || before.isSymbolicLink() || before.size < 1 || before.size > 64 * 1024
        || !parent.isDirectory() || parent.isSymbolicLink()
        || process.platform !== 'win32' && ((before.mode | parent.mode) & 0o077) !== 0) throw unavailable();
      await assertPrivateWindowsAcl(path.dirname(file));
      await assertPrivateWindowsAcl(file);
      const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const live = await handle.stat();
        if (!live.isFile() || live.size !== before.size || live.dev !== before.dev || live.ino !== before.ino) throw unavailable();
        const bytes = Buffer.alloc(64 * 1024 + 1);
        const read = await handle.read(bytes, 0, bytes.length, 0);
        if (read.bytesRead !== before.size) throw unavailable();
        const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, read.bytesRead)));
        return new ConnectionProfileStore(storeSchema.parse(value).profiles);
      } finally { await handle.close(); }
    } catch { throw unavailable(); }
  }
  list(): readonly ConnectionProfile[] {
    return this.profiles.map(publicConnectionProfile);
  }
  saveSsh(input: unknown, file: string, live: () => boolean, replaceId?: string): Promise<void> {
    return this.save(approvedSshConnectionProfileSchema.parse(input), file, live, replaceId);
  }
  saveHttps(input: unknown, file: string, live: () => boolean, replaceId?: string): Promise<void> {
    return this.save(approvedHttpsConnectionProfileSchema.parse(input), file, live, replaceId);
  }
  private save(profile: StoredConnectionProfile, file: string, live: () => boolean, replaceId?: string): Promise<void> {
    const expected = replaceId ? this.resolve(replaceId) : undefined;
    return this.update(file, live, (profiles) => {
      if (!replaceId) return [...profiles, profile];
      const index = profiles.findIndex((item) => item.id === replaceId);
      if (index < 0 || JSON.stringify(profiles[index]) !== JSON.stringify(expected)) throw unavailable();
      return profiles.map((item, position) => position === index ? profile : item);
    });
  }
  delete(id: string, file: string, live: () => boolean): Promise<void> {
    const expected = this.resolve(id);
    return this.update(file, live, (profiles) => {
      const found = profiles.find((item) => item.id === id);
      if (!found || JSON.stringify(found) !== JSON.stringify(expected)) throw unavailable();
      return profiles.filter((item) => item.id !== id);
    });
  }
  private update(file: string, live: () => boolean, change: (profiles: readonly StoredConnectionProfile[]) => readonly StoredConnectionProfile[]): Promise<void> {
    const write = this.writes.then(async () => {
      if (!live() || !path.isAbsolute(file) || path.normalize(file) !== file) throw unavailable();
      const parent = path.dirname(file);
      await fs.mkdir(parent, { recursive: true, mode: 0o700 });
      if (await fs.realpath(parent) !== parent || !live()) throw unavailable();
      const owner = await OwnerLock.acquire(path.join(parent, '.locks'), 'connection-profiles', file);
      try {
        const disk = await readPrivateConnectionJson(file, 64 * 1024);
        const previous = disk === undefined ? [] : storeSchema.parse(disk).profiles;
        if (JSON.stringify(previous) !== JSON.stringify(this.profiles)) throw unavailable();
        const next = storeSchema.parse({ version: 1, profiles: change(this.profiles) });
        await writePrivateConnectionJson(file, next, 64 * 1024, live);
        this.profiles = next.profiles;
      } finally { await owner.release(); }
    });
    this.writes = write.catch(() => undefined);
    return write;
  }
  resolve(id: string): StoredConnectionProfile {
    const found = this.profiles.find((profile) => profile.id === id);
    if (!found) throw new Error('Select an approved desktop connection profile.');
    return isHttpsConnectionProfile(found) ? approvedHttpsConnectionProfileSchema.parse(found) : { ...found };
  }
  async credential(id: string): Promise<string> {
    const profile = this.resolve(id);
    try {
      if (isHttpsConnectionProfile(profile) && await fs.realpath(profile.credentialRef) !== profile.credentialRef) throw unavailable();
      const credential = await this.readCredential(profile.credentialRef);
      if (!/^fc1_[A-Za-z0-9_-]{43}$/u.test(credential)
        || isHttpsConnectionProfile(profile) && createHash('sha256').update(credential).digest('hex') !== profile.credentialDigest) throw unavailable();
      return credential;
    } catch { throw new Error('The approved client credential is unavailable.'); }
  }
}
