import { PiDesktopError } from './errors';

// Only the marker matters. Former Agent sessions may be read, but must not
// acquire the tools and permission of an ordinary project chat on restore.
export function isArchivedAgentSession(entries: readonly unknown[]): boolean {
  return entries.some((entry) => entry !== null && typeof entry === 'object'
    && 'type' in entry && entry.type === 'custom'
    && 'customType' in entry && entry.customType === 'fate-saved-agent-v1');
}

export function assertExecutableSession(entries: readonly unknown[]): void {
  if (!isArchivedAgentSession(entries)) return;
  throw new PiDesktopError({
    code: 'INVALID_REQUEST',
    message: 'This saved Agent transcript is an archive. You can read or export it, or start a new chat.',
    retryable: false,
  });
}
