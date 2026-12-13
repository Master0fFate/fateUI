import { deflateSync, inflateSync } from 'node:zlib';
import type { AgentTeamLedgerEvent } from './AgentTeamTypes';

const ENCODING = 'fate-team-zlib-v1';
const MIN_BYTES = 8 * 1024;
const MAX_BYTES = 8 * 1024 * 1024;
interface PackedTeam { encoding: typeof ENCODING; bytes: number; data: string }

/** Each checkpoint is independent. A fork can recover its own latest state
 * without replaying deltas, and a torn tail cannot invalidate an older one. */
export function packCheckpoint(event: AgentTeamLedgerEvent): AgentTeamLedgerEvent {
  const team = event.payload.team;
  if (!team || typeof team !== 'object' || 'encoding' in team) return event;
  const raw = Buffer.from(JSON.stringify(team));
  if (raw.length < MIN_BYTES || raw.length > MAX_BYTES) return event;
  const data = deflateSync(raw, { level: 1 }).toString('base64');
  if (data.length + 128 >= raw.length) return event;
  const packed: PackedTeam = { encoding: ENCODING, bytes: raw.length, data };
  return { ...event, payload: { ...event.payload, team: packed } };
}

/** A zero size denotes an ordinary, uncompressed legacy snapshot. */
export function packedTeamBytes(value: unknown): number {
  if (!value || typeof value !== 'object' || !('encoding' in value)) return 0;
  const packed = value as Partial<PackedTeam>;
  if (packed.encoding !== ENCODING || typeof packed.bytes !== 'number' || !Number.isSafeInteger(packed.bytes)
    || packed.bytes < MIN_BYTES || packed.bytes > MAX_BYTES || typeof packed.data !== 'string'
    || packed.data.length > packed.bytes || packed.data.length < 8 || packed.data.length % 4 !== 0) return Infinity;
  return packed.bytes;
}

/** Never allocate from untrusted length fields without bounding both the
 * individual expansion and the caller's remaining aggregate read budget. */
export function unpackTeam(value: unknown, budget = MAX_BYTES): unknown {
  const bytes = packedTeamBytes(value);
  if (!bytes) return value;
  if (bytes > budget || !Number.isFinite(bytes)) return null;
  try {
    const { data } = value as PackedTeam;
    const compressed = Buffer.from(data, 'base64');
    if (compressed.toString('base64') !== data) return null;
    const raw = inflateSync(compressed, { maxOutputLength: bytes });
    if (raw.length !== bytes) return null;
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)) as unknown;
  } catch { return null; }
}
