import type { GoogleAccount } from './GoogleAccount';

export const GOOGLE_WORKFLOW_HOURS = 8;
export const GOOGLE_WORKFLOW_MS = GOOGLE_WORKFLOW_HOURS * 60 * 60_000;

export type GoogleWorkflowDuration = 'timed' | 'no-timeout';

export interface GoogleWorkflowAuthorization {
  account: GoogleAccount;
  accountGrant: AbortSignal;
  accountLabel: string;
  agentId: string;
  agentRevision: number;
  expiresAt: number | null;
  signal: AbortSignal;
  isCurrent(): boolean;
}
