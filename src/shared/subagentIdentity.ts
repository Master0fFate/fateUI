export const SUBAGENT_HANDLE_MAX_LENGTH = 64;
export const SUBAGENT_DISPLAY_NAME_MAX_LENGTH = 80;
export const SUBAGENT_HANDLE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u;

interface IdentitySource {
  id?: string | undefined;
  agentName?: string | undefined;
  task?: string | undefined;
  handle?: string | undefined;
  displayName?: string | undefined;
}

interface AllocateIdentityOptions {
  preferredHandle?: string;
  numbered?: boolean;
}

export interface SubagentIdentity {
  handle: string;
  displayName: string;
}

export function sanitizeSubagentDisplayName(value: string): string | null {
  const clean = value.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (!clean) return null;
  return clean.slice(0, SUBAGENT_DISPLAY_NAME_MAX_LENGTH).replace(/[\uD800-\uDBFF]$/u, '').trim() || null;
}

export function deriveSubagentDisplayName(task = '', profileName = ''): string {
  return sanitizeSubagentDisplayName(profileName)
    ?? sanitizeSubagentDisplayName(task.trim().split(/[\r\n]/u, 1)[0] ?? '')
    ?? 'Agent';
}

function profileDisplayName(agentName: string | undefined): string | undefined {
  return agentName === 'direct' ? undefined : agentName?.replace(/^(?:user|project)\//u, '');
}

export function subagentHandleBase(value: string, fallback = 'agent'): string {
  const slug = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/([a-z\d])([A-Z])/gu, '$1-$2')
    .toLocaleLowerCase()
    .replace(/&/gu, '-and-')
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .replace(/-{2,}/gu, '-');
  const bounded = slug.slice(0, SUBAGENT_HANDLE_MAX_LENGTH - 8).replace(/-+$/u, '');
  return bounded || fallback;
}

export function normalizeSubagentHandle(value: string): string | null {
  const normalized = value.trim().replace(/^@/u, '').toLocaleLowerCase();
  return normalized.length <= SUBAGENT_HANDLE_MAX_LENGTH && SUBAGENT_HANDLE_PATTERN.test(normalized) ? normalized : null;
}

function uniqueHandle(base: string, usedHandles: ReadonlySet<string>, numbered: boolean): { handle: string; ordinal: number } {
  if (!numbered && !usedHandles.has(base)) return { handle: base, ordinal: 1 };
  for (let ordinal = 1; ordinal < Number.MAX_SAFE_INTEGER; ordinal += 1) {
    const suffix = `-${ordinal}`;
    const candidate = `${base.slice(0, SUBAGENT_HANDLE_MAX_LENGTH - suffix.length).replace(/-+$/u, '')}${suffix}`;
    if (!usedHandles.has(candidate)) return { handle: candidate, ordinal };
  }
  throw new Error('Could not allocate a unique subagent handle.');
}

export function allocateSubagentIdentity(
  source: Pick<IdentitySource, 'agentName' | 'task' | 'displayName'>,
  usedHandles: ReadonlySet<string>,
  { preferredHandle, numbered = true }: AllocateIdentityOptions = {},
): SubagentIdentity {
  const baseDisplayName = sanitizeSubagentDisplayName(source.displayName ?? '')
    ?? deriveSubagentDisplayName(source.task, profileDisplayName(source.agentName));
  const baseHandle = subagentHandleBase(preferredHandle ?? baseDisplayName);
  const { handle, ordinal } = uniqueHandle(baseHandle, usedHandles, numbered);
  const displayName = ordinal > 1 && !numbered
    ? sanitizeSubagentDisplayName(`${baseDisplayName} ${ordinal}`) ?? baseDisplayName
    : baseDisplayName;
  return { handle, displayName };
}

export function ensureSubagentIdentity(source: IdentitySource, usedHandles: ReadonlySet<string>): SubagentIdentity {
  const existingHandle = source.handle ? normalizeSubagentHandle(source.handle) : null;
  const displayName = subagentDisplayName(source);
  if (existingHandle && !usedHandles.has(existingHandle)) return { handle: existingHandle, displayName };
  return { ...allocateSubagentIdentity({ ...source, displayName }, usedHandles), displayName };
}

function stableShortId(value: string): string {
  let hash = 0x811c9dc5;
  for (const character of value) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).padStart(6, '0').slice(-6);
}

export function subagentDisplayName(source: IdentitySource): string {
  const stored = source.displayName?.trim();
  if (stored && stored.length <= SUBAGENT_DISPLAY_NAME_MAX_LENGTH && !/[\u0000-\u001f\u007f]/u.test(stored)) return stored;
  return sanitizeSubagentDisplayName(stored ?? '')
    ?? deriveSubagentDisplayName(source.task, profileDisplayName(source.agentName));
}

export function subagentHandle(source: IdentitySource): string {
  const stored = source.handle ? normalizeSubagentHandle(source.handle) : null;
  if (stored) return stored;
  const base = subagentHandleBase(subagentDisplayName(source));
  return `${base.slice(0, SUBAGENT_HANDLE_MAX_LENGTH - 7)}-${stableShortId(source.id ?? `${source.agentName}\0${source.task}`)}`;
}
