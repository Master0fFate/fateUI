import { Type } from 'typebox';
import { defineTool, type SessionManager, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { PERSISTENCE_BRIEF_LIMIT, PERSISTENCE_MAX_CRITERIA, type PersistenceState } from '../../../shared/contracts/persistence';
import type { PersistenceCoordinator } from './PersistenceCoordinator';

const phaseValues = ['intake', 'planning', 'research', 'implementation', 'validation', 'verification', 'handoff'] as const;
const reportStatusValues = ['pending', 'active', 'satisfied', 'failed'] as const;

/** Canonical Persistence tool identities. The runtime keeps these tools registered
 * but only exposes them to the model while a run is active, so the set is
 * the single source of truth for the activation gate. */
export const PERSISTENCE_TOOL_NAMES = {
  status: 'persistence_status',
  report: 'persistence_report',
  complete: 'persistence_complete',
} as const;
export const PERSISTENCE_TOOL_NAME_SET: ReadonlySet<string> = new Set<string>(Object.values(PERSISTENCE_TOOL_NAMES));

function enumString(values: readonly string[], description: string) {
  return Type.Unsafe<string>({ type: 'string', enum: values, description });
}

export interface PersistenceReportInput {
  outcome: 'progress' | 'blocked' | 'completion-candidate';
  summary: string;
  phase?: typeof phaseValues[number];
  blocker?: string;
  taskPlan?: Array<{ title: string; detail: string; required?: boolean }>;
  pendingTaskChanges?: {
    add?: Array<{ title: string; detail: string; required?: boolean }>;
    removeCriterionIds?: string[];
  };
  criterionUpdates?: Array<{ criterionId: string; status: typeof reportStatusValues[number]; evidenceIds?: string[] }>;
  resolvedFailures?: Array<{ failedEvidenceId: string; passingEvidenceId: string; reason: string }>;
  ownerAssignments?: Array<{ criterionId: string; nodeId: string }>;
}

export interface PersistenceCompletionInput {
  summary: string;
  criterionEvidence?: Array<{ criterionId: string; evidenceIds: string[] }>;
}

// Pi serializes tool details into the session file. Keep the durable state in
// its repository instead of duplicating a multi-megabyte snapshot per call.
// Only an accepted, verbatim confirmation of the immediately preceding
// visible answer can end without another provider call. Inspect a bounded
// chain of Pi parent links, never search earlier turns or match substrings.
function confirmingReply(
  session: Pick<SessionManager, 'getLeafEntry' | 'getEntry'>, callId: string, summary: string,
): string | undefined {
  const entry = session.getLeafEntry();
  if (entry?.type !== 'message' || entry.message.role !== 'assistant' || !entry.parentId
    || entry.message.stopReason !== 'toolUse') return;
  const actions = entry.message.content.filter((item) => item.type !== 'thinking');
  if (actions.length !== 1 || actions[0]?.type !== 'toolCall' || actions[0].id !== callId
    || actions[0].name !== PERSISTENCE_TOOL_NAMES.complete) return;

  const next = session.getEntry(entry.parentId);
  if (next?.type !== 'custom_message' || next.customType !== 'fate-persistence-continuation'
    || next.display !== false || !next.parentId || !next.details || typeof next.details !== 'object'
    || !('goalId' in next.details) || typeof next.details.goalId !== 'string' || !next.details.goalId) return;
  const runId = next.details.goalId;
  let previous = session.getEntry(next.parentId);
  // A slow turn can checkpoint the same active run between these messages.
  if (previous?.type === 'custom' && previous.customType === 'fate-persistence-event' && previous.parentId) {
    const saved = previous.data as Partial<PersistenceState> & { goalId?: string };
    if (saved?.goalId !== runId || saved.status !== 'active') return;
    previous = session.getEntry(previous.parentId);
  }
  if (previous?.type !== 'message' || previous.message.role !== 'assistant' || previous.message.stopReason !== 'stop') return;
  const parts = previous.message.content.filter((item) => item.type !== 'thinking');
  if (parts.length === 1 && parts[0]?.type === 'text' && summary.trim() && parts[0].text.trim() === summary.trim()) {
    return runId;
  }
}

function receipt({ id, revision, status, phase }: PersistenceState) {
  return { id, revision, status, phase };
}

export function createPersistenceTools(coordinator: PersistenceCoordinator): ToolDefinition[] {
  return [
    defineTool({
      name: PERSISTENCE_TOOL_NAMES.status,
      label: 'Check progress',
      promptSnippet: 'Inspect the current run and current evidence',
      description: 'After doing the work, look up the latest evidence and task IDs here. If the objective is clipped after compaction, read the full saved request with briefOffset 0 and follow the returned offsets. Apply subsequent user steering.',
      parameters: Type.Object({
        briefOffset: Type.Optional(Type.Integer({ minimum: 0, maximum: PERSISTENCE_BRIEF_LIMIT, description: 'Read a page of the original request, starting at zero or the next returned offset.' })),
      }, { additionalProperties: false }),
      executionMode: 'parallel',
      execute: async (_toolCallId, params, _signal, _onUpdate, context) => {
        const status = await coordinator.statusForModel(context.sessionManager.getSessionId(), params.briefOffset);
        return { content: [{ type: 'text' as const, text: status.text }], details: receipt(status.details) };
      },
    }),
    defineTool({
      name: PERSISTENCE_TOOL_NAMES.report,
      label: 'Update progress',
      promptSnippet: 'Report progress with evidence, a blocker, or a completion candidate',
      description: 'Report bounded interim progress to Persistence. A taskPlan is optional and can record a concrete breakdown of the work. It may also update phase, attach current evidence IDs to criteria, assign criterion ownership, or report an exact blocker. To retire a failed verification whose command needed a fix, submit resolvedFailures with the failed and later passing evidence IDs and a brief reason in a separate progress report; Fate checks the verification scope and keeps the failed record for audit. The completion-candidate outcome remains available for compatibility; prefer persistence_complete for the final handoff. This tool cannot pause, cancel, clear, budget, elevate permissions, or mark the run completed.',
      promptGuidelines: [
        'Start useful work directly with authorized tools. Use taskPlan for an optional durable breakdown, not as a prerequisite to work or completion.',
        'Give every planned task a distinct action title and a detailed observable completion condition. Do not copy the full objective, use placeholders, duplicate tasks, or add the final verification task.',
        'When new user steering changes remaining scope, use pendingTaskChanges. It may add new pending tasks or remove untouched pending criteria only; it never rewrites the active or completed work.',
        'Use only current IDs from the evidence ledger or persistence_status. Prose claims cannot prove work.',
        'If a corrected validation command leaves its earlier failed run current, use resolvedFailures to link the failed ID to a later passing check of the same scope. An unrelated pass cannot clear a failure.',
        'Use persistence_complete, not a prose claim, when all work and checks are finished.',
        'Try another authorized approach before reporting a blocker. If work requires outside input, tell the user what is missing in chat before calling this tool with blocked. That call ends the turn. Never claim a check ran if it could not run.',
      ],
      parameters: Type.Object({
        outcome: enumString(['progress', 'blocked', 'completion-candidate'], 'Control-plane interpretation of this report.'),
        summary: Type.String({ minLength: 1, maxLength: 4_000 }),
        phase: Type.Optional(enumString(phaseValues, 'Current execution phase.')),
        blocker: Type.Optional(Type.String({ minLength: 1, maxLength: 4_000 })),
        taskPlan: Type.Optional(Type.Array(Type.Object({
          title: Type.String({ minLength: 4, maxLength: 240 }),
          detail: Type.String({ minLength: 8, maxLength: 2_000 }),
          required: Type.Optional(Type.Boolean()),
        }, { additionalProperties: false }), { minItems: 2, maxItems: PERSISTENCE_MAX_CRITERIA - 1 })),
        pendingTaskChanges: Type.Optional(Type.Object({
          add: Type.Optional(Type.Array(Type.Object({
            title: Type.String({ minLength: 4, maxLength: 240 }),
            detail: Type.String({ minLength: 8, maxLength: 2_000 }),
            required: Type.Optional(Type.Boolean()),
          }, { additionalProperties: false }), { maxItems: PERSISTENCE_MAX_CRITERIA - 1 })),
          removeCriterionIds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 160 }), { maxItems: PERSISTENCE_MAX_CRITERIA - 1 })),
        }, { additionalProperties: false })),
        criterionUpdates: Type.Optional(Type.Array(Type.Object({
          criterionId: Type.String({ minLength: 1, maxLength: 160 }),
          status: enumString(reportStatusValues, 'Proposed criterion state. Satisfaction requires current evidence.'),
          evidenceIds: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 160 }), { maxItems: 64 })),
        }, { additionalProperties: false }), { maxItems: 32 })),
        resolvedFailures: Type.Optional(Type.Array(Type.Object({
          failedEvidenceId: Type.String({ minLength: 1, maxLength: 160 }),
          passingEvidenceId: Type.String({ minLength: 1, maxLength: 160 }),
          reason: Type.String({ minLength: 8, maxLength: 500 }),
        }, { additionalProperties: false }), { minItems: 1, maxItems: 16 })),
        ownerAssignments: Type.Optional(Type.Array(Type.Object({
          criterionId: Type.String({ minLength: 1, maxLength: 160 }),
          nodeId: Type.String({ minLength: 1, maxLength: 160 }),
        }, { additionalProperties: false }), { maxItems: 64 })),
      }, { additionalProperties: false }),
      executionMode: 'sequential',
      execute: async (_toolCallId, params, _signal, _onUpdate, context) => {
        const result = await coordinator.report(context.sessionManager.getSessionId(), params as PersistenceReportInput);
        return { content: [{ type: 'text' as const, text: result.text }], details: receipt(result.details), ...(result.rejections.length > 0 ? { rejections: result.rejections } : {}), ...(result.details.status === 'blocked' ? { terminate: true } : {}) };
      },
    }),
    defineTool({
      name: PERSISTENCE_TOOL_NAMES.complete,
      label: 'Check completion',
      promptSnippet: 'Atomically complete Persistence when current evidence proves the objective',
      description: 'Finish the run before answering. Refresh IDs after new work with persistence_status. Call once with summary and criterionEvidence. Wait for the tool result. If rejected, fix the listed issues before retrying.',
      promptGuidelines: [
        'Work first. Check the result against the source. Use the current evidence ledger or refresh it with persistence_status.',
        'Call this only when every user-work criterion has current non-verifier evidence. Persistence owns the final atomic completion criterion.',
        'After completion, stop using tools and send the user the final answer once.',
        'If completion is not accepted, resolve actionable findings or stop and report the blocker. Do not claim success in prose.',
      ],
      parameters: Type.Object({
        summary: Type.String({ minLength: 1, maxLength: 4_000, description: 'Concise final handoff describing the finished work and checks.' }),
        criterionEvidence: Type.Optional(Type.Array(Type.Object({
          criterionId: Type.String({ minLength: 1, maxLength: 160 }),
          evidenceIds: Type.Array(Type.String({ minLength: 1, maxLength: 160 }), { minItems: 1, maxItems: 64 }),
        }, { additionalProperties: false }), { maxItems: 32 })),
      }, { additionalProperties: false }),
      executionMode: 'sequential',
      execute: async (toolCallId, params, _signal, _onUpdate, context) => {
        const input = params as PersistenceCompletionInput;
        let previous: string | undefined;
        try { previous = confirmingReply(context.sessionManager, toolCallId, input.summary); }
        catch { /* A missing history adapter keeps the normal final response. */ }
        const result = await coordinator.requestCompletion(context.sessionManager.getSessionId(), input);
        const confirmed = previous !== undefined && result.details.status === 'completed' && previous === result.details.id;
        return {
          content: [{ type: 'text' as const, text: result.text }],
          details: receipt(result.details),
          ...(confirmed || result.details.status === 'blocked' ? { terminate: true } : {}),
        };
      },
    }),
  ] as ToolDefinition[];
}
