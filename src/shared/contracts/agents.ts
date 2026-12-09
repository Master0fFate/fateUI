import { z } from 'zod';
import type { RuntimeState } from './ipc';

const id = z.string().uuid();
const time = z.number().int().safe().nonnegative();
const revision = z.number().int().positive().safe();
const name = z.string().trim().min(1, 'Add a name.').max(80).refine((value) => !/[\u0000-\u001f\u007f]/u.test(value), 'Names cannot contain control characters.');
export const agentPermissionSchema = z.enum(['read-only', 'edit', 'full-access']);
export const agentModelSchema = z.object({ provider: z.string().min(1).max(200), id: z.string().min(1).max(500) }).strict();
export const agentDefaultsSchema = z.object({
  model: agentModelSchema.nullable(),
  thinkingLevel: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
  permission: agentPermissionSchema,
  workspace: z.enum(['shared', 'worktree']),
  conductorRouting: z.boolean().optional(),
}).strict();
const tone = z.string().trim().max(500);
const avatar = z.string().trim().max(16).refine((value) => !/[\s\p{Cc}]/u.test(value) && [...new Intl.Segmenter().segment(value)].length <= 2, 'Use one emoji as the avatar.');
export const agentDraftSchema = z.object({
  name, description: z.string().max(1000), instructions: z.string().max(65_536),
  skillRefs: z.array(z.string().min(1).max(200)).max(50), defaults: agentDefaultsSchema, enabled: z.boolean(), google: z.boolean().default(false),
  tone: tone.optional(), avatar: avatar.optional(),
}).strict();
export const agentDefinitionSchema = agentDraftSchema.extend({
  schemaVersion: z.literal(1), id, scope: z.enum(['user', 'project']), projectPath: z.string().nullable(),
  revision, createdAt: time, updatedAt: time, deleted: z.boolean(),
}).passthrough();
export const routineDraftSchema = z.object({
  name, agentId: id, message: z.string().trim().min(1, 'Add a message.').max(200_000), intervalMinutes: z.number().int('Use whole minutes.').min(1, 'Use 1 to 10080 minutes.').max(10_080, 'Use 1 to 10080 minutes.'),
  timeZone: z.string().min(1).max(100).refine((value) => { try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; } }, 'Choose a valid IANA timezone.'),
  enabled: z.boolean(), notify: z.boolean(), osNotify: z.boolean(),
}).strict();
export const routineDefinitionSchema = routineDraftSchema.extend({
  schemaVersion: z.literal(2), id, revision, createdAt: time, updatedAt: time, deleted: z.boolean(), automationSourceId: id.nullable(),
}).passthrough();
export const watchConditionSchema = z.enum(['change', 'appears', 'disappears', 'below', 'above']);
const watchFields = z.object({
  name, agentId: id,
  url: z.string().trim().max(2048).refine((value) => { try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; } }, 'Enter an http or https address.'),
  condition: watchConditionSchema, text: z.string().trim().max(500), price: z.number().positive().max(1_000_000_000).nullable(),
  intervalMinutes: z.number().int('Use whole minutes.').min(1, 'Use 1 to 10080 minutes.').max(10_080, 'Use 1 to 10080 minutes.'), enabled: z.boolean(),
}).strict();
const watchTarget = (watch: z.infer<typeof watchFields>) => watch.condition === 'change' || (watch.condition === 'appears' || watch.condition === 'disappears' ? watch.text.length > 0 : watch.price !== null);
export const watchDraftSchema = watchFields.refine(watchTarget, 'Add the text or price to watch for.');
export const watchDefinitionSchema = watchFields.extend({
  schemaVersion: z.literal(1), id, revision, createdAt: time, updatedAt: time, deleted: z.boolean(),
}).passthrough().refine(watchTarget, 'Add the text or price to watch for.');
export const watchStateSchema = z.object({
  schemaVersion: z.literal(1), watchId: id, revision, basis: z.string().regex(/^[a-f0-9]{64}$/u),
  nextCheckAt: time, lastCheckedAt: time.nullable(), lastHitAt: time.nullable(),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/u).nullable(), matched: z.boolean().nullable(), price: z.number().nonnegative().nullable(),
  failures: z.number().int().min(0).max(5), pausedAt: time.nullable(), error: z.string().max(1000).nullable(),
}).strict();
export const agentStateSchema = z.object({
  schemaVersion: z.literal(1), agentId: id, revision, homeSessionId: z.string().nullable(), homeProjectPath: z.string().nullable(),
  appliedRevision: z.number().int().nonnegative(), lastOpenedAt: time.nullable(), lastRunAt: time.nullable(),
}).strict().refine((state) => state.homeSessionId === null ? state.homeProjectPath === null && state.appliedRevision === 0 : state.homeProjectPath !== null && state.appliedRevision > 0, 'Home ownership and applied revision must be complete.');
export const agentRunSchema = z.object({
  schemaVersion: z.literal(2), id: z.string().min(1).max(200), agentId: id, agentRevision: revision, routineId: id.nullable(),
  projectPath: z.string().min(1), request: z.string().max(200_000), mode: z.enum(['turn', 'goal']),
  scheduledFor: time, startedAt: time.nullable(), finishedAt: time.nullable(),
  status: z.enum(['queued', 'running', 'needs-attention', 'succeeded', 'failed', 'skipped']),
  sessionId: z.string().nullable(), resultSummary: z.string().max(4000), error: z.string().max(8000).nullable(), permission: agentPermissionSchema,
}).strict();
export const savedAgentSessionSchema = z.object({
  schemaVersion: z.literal(1), agentId: id, revision, name, instructions: z.string().max(65_536), tone: tone.optional(),
  skillRefs: z.array(z.string().min(1).max(200)).max(50), defaults: agentDefaultsSchema,
  background: z.boolean(), runId: z.string().nullable(), projectPath: z.string().min(1), google: z.boolean().optional(),
}).strict();
export const agentLibrarySchema = z.object({
  agents: z.array(agentDefinitionSchema).max(500), routines: z.array(routineDefinitionSchema).max(500),
  runs: z.array(agentRunSchema).max(1000), states: z.array(agentStateSchema).max(500), diagnostics: z.array(z.string()).max(500),
  nextDue: z.record(z.number().nullable()),
  watches: z.array(watchDefinitionSchema).max(500), watchStates: z.array(watchStateSchema).max(500),
}).strict();
const expected = z.object({ revision, digest: z.string().regex(/^[a-f0-9]{64}$/u) }).strict();
export const agentSaveSchema = z.object({ id: id.optional(), expected: expected.nullable(), value: agentDraftSchema }).strict();
export const routineSaveSchema = z.object({ id: id.optional(), expected: expected.nullable(), value: routineDraftSchema }).strict();
export const watchSaveSchema = z.object({ id: id.optional(), expected: expected.nullable(), value: watchDraftSchema }).strict();
export const libraryItemSchema = z.object({ kind: z.enum(['agent', 'routine', 'watch']), id, expected }).strict();
export const agentOpenSchema = z.object({ agentId: id }).strict();
export const automationCopyInputSchema = z.object({ automationId: id, sourceDigest: z.string().regex(/^[a-f0-9]{64}$/u), agentId: id }).strict();
export const legacyImportItemSchema = z.object({
  sourceId: id, sourceDigest: z.string(), name: z.string(), prompt: z.string(), existingRoutineId: id.nullable(), error: z.string().max(8_000).optional(),
}).strict();
export const legacyImportListSchema = z.array(legacyImportItemSchema).max(500);
export const agentsEmptyInputSchema = z.object({}).strict();
export type LegacyImportItem = z.infer<typeof legacyImportItemSchema>;
export const agentRevisionsSchema = z.record(expected);
export const agentLibraryResultSchema = agentLibrarySchema.extend({ revisions: agentRevisionsSchema }).strict();

export type AgentDefinition = z.infer<typeof agentDefinitionSchema>;
export type AgentDraft = z.infer<typeof agentDraftSchema>;
export type AgentPermission = z.infer<typeof agentPermissionSchema>;
export type AgentState = z.infer<typeof agentStateSchema>;
export type RoutineDefinition = z.infer<typeof routineDefinitionSchema>;
export type RoutineDraft = z.infer<typeof routineDraftSchema>;
export type AgentRun = z.infer<typeof agentRunSchema>;
export type SavedAgentSession = z.infer<typeof savedAgentSessionSchema>;
export type AgentLibrary = z.infer<typeof agentLibraryResultSchema>;
export type AgentSave = z.infer<typeof agentSaveSchema>;
export type RoutineSave = z.infer<typeof routineSaveSchema>;
export type WatchCondition = z.infer<typeof watchConditionSchema>;
export type WatchDefinition = z.infer<typeof watchDefinitionSchema>;
export type WatchDraft = z.infer<typeof watchDraftSchema>;
export type WatchState = z.infer<typeof watchStateSchema>;
export type WatchSave = z.infer<typeof watchSaveSchema>;

export const agentChannels = {
  agentsList: 'agents:list', agentsSave: 'agents:save', agentsSaveRoutine: 'agents:save-routine', agentsDelete: 'agents:delete',
  agentsOpen: 'agents:open', agentsCancel: 'agents:cancel', agentsOpenRun: 'agents:open-run',
  agentsLegacyList: 'agents:legacy-list', agentsCopy: 'agents:copy', agentsChanged: 'agents:changed',
  agentsSaveWatch: 'agents:save-watch',
} as const;
export const agentInboxChannels = { agentsInbox: 'agents:inbox', agentsInboxRead: 'agents:inbox-read', agentsNotifications: 'agents:notifications' } as const;
export const agentInboxItemSchema = z.object({
  id, agentId: id, kind: z.enum(['run', 'routine', 'watch']), status: z.enum(['succeeded', 'failed', 'interrupted', 'notice']),
  title: z.string().trim().min(1).max(200), summary: z.string().max(2000), runId: z.string().min(1).max(200).nullable(), source: z.enum(['chat', 'run']),
  at: time, readAt: time.nullable(),
}).strict();
export const agentInboxSchema = z.object({ items: z.array(agentInboxItemSchema).max(500), unread: z.record(z.number().int().nonnegative()), muted: z.array(id).max(1000) }).strict();
export const agentInboxReadSchema = z.object({ agentId: id.optional(), itemIds: z.array(id).max(500).optional() }).strict();
export const agentNotificationsSchema = z.object({ agentId: id, notify: z.boolean() }).strict();
export type AgentInboxItem = z.infer<typeof agentInboxItemSchema>;
export type AgentInboxOverview = z.infer<typeof agentInboxSchema>;
export const agentRunIdSchema = z.object({ runId: z.string().min(1).max(200) }).strict();
export const agentChangedSchema = z.object({ agentId: id.optional(), runId: z.string().optional(), status: agentRunSchema.shape.status.optional(), message: z.string().max(8000).optional(), focus: z.boolean().optional() }).strict();
export type AgentChange = z.infer<typeof agentChangedSchema>;
export interface AgentsApi {
  getAgentLibrary(): Promise<AgentLibrary>;
  saveAgentDefinition(input: AgentSave): Promise<AgentDefinition>;
  saveRoutineDefinition(input: RoutineSave): Promise<RoutineDefinition>;
  saveWatchDefinition(input: WatchSave): Promise<WatchDefinition>;
  deleteAgentLibraryItem(input: z.infer<typeof libraryItemSchema>): Promise<void>;
  openAgentConversation(input: z.infer<typeof agentOpenSchema>): Promise<RuntimeState>;
  cancelAgentRun(input: z.infer<typeof agentRunIdSchema>): Promise<void>;
  openAgentRunSession(input: z.infer<typeof agentRunIdSchema>): Promise<RuntimeState>;
  listLegacyAutomations(): Promise<LegacyImportItem[]>;
  copyAutomationToRoutine(input: z.infer<typeof automationCopyInputSchema>): Promise<RoutineDefinition>;
  onAgentLibraryChanged(listener: (event: AgentChange) => void): () => void;
  getAgentInbox(): Promise<AgentInboxOverview>;
  markAgentInboxRead(input: z.infer<typeof agentInboxReadSchema>): Promise<void>;
  setAgentNotifications(input: z.infer<typeof agentNotificationsSchema>): Promise<void>;
}
