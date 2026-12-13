import { z } from 'zod';
import { permissionLevelSchema, thinkingLevelSchema } from './ipc';

const folderPath = z.string().min(1).max(32_768).refine((value) => !value.includes('\0'));
const branch = z.string().min(1).max(1_024).nullable();
const generation = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const executionHomeChannels = {
  inspectFolder: 'project:inspect-home-folder',
  selectBranch: 'project:select-home-branch',
  chatOptions: 'project:home-chat-options',
  startChat: 'project:start-home-chat',
} as const;

export const inspectHomeFolderInputSchema = z.object({ path: folderPath.optional() }).strict();
export const homeFolderSchema = z.object({ path: folderPath, name: z.string().min(1), branch, branches: z.array(z.string().min(1).max(1_024)).max(1_000), selectionId: z.string().uuid() }).strict();
export const inspectHomeFolderResultSchema = homeFolderSchema.nullable();
export const selectHomeBranchInputSchema = z.object({ selectionId: z.string().uuid(), branch: z.string().min(1).max(1_024) }).strict();
const homeConflictFile = z.string().min(1).max(160).refine((value) => value.split('/').every((part) =>
  part.trim() === part && !/^(?:\.+|\.git)$/iu.test(part) && /^[\p{L}\p{N}_. @()+-]+$/u.test(part)));
export const homeBranchFailureSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('conflict'), file: homeConflictFile.optional() }).strict(),
  z.object({ status: z.enum(['stale', 'failed']) }).strict(),
]);
export type HomeBranchFailure = z.infer<typeof homeBranchFailureSchema>;
export const selectHomeBranchResultSchema = z.union([homeFolderSchema, homeBranchFailureSchema]);
const modelPart = (max: number) => z.string().min(1).max(max).regex(/^[^\p{Cc}]+$/u);
const homeModelSchema = z.object({ provider: modelPart(200), id: modelPart(300) }).strict();
const homeChatModelSchema = homeModelSchema.extend({
  name: modelPart(300), reasoning: z.boolean(), thinkingLevel: thinkingLevelSchema,
  thinkingLevels: z.array(thinkingLevelSchema).max(7).optional(),
  contextWindow: z.number().int().positive().optional(),
  pricing: z.object({ input: z.number().nonnegative(), output: z.number().nonnegative() }).strict().optional(),
});
export const homeChatOptionsInputSchema = z.object({ generation, includeHidden: z.boolean().optional() }).strict();
export const homeChatOptionsSchema = z.object({
  models: z.array(homeChatModelSchema).max(2_000), defaultModel: z.string().max(500).nullable(),
  hasHiddenModels: z.boolean().optional(),
  defaultPermission: permissionLevelSchema, maximumPermission: permissionLevelSchema,
}).strict();
export const homeChatChoicesSchema = z.object({
  model: homeModelSchema, level: permissionLevelSchema, thinkingLevel: thinkingLevelSchema, persistence: z.literal(true).optional(),
}).strict();
export type HomeChatOptions = z.infer<typeof homeChatOptionsSchema>;
export type HomeChatChoices = z.infer<typeof homeChatChoicesSchema>;
export const startHomeChatInputSchema = z.object({ generation, projectPath: folderPath, branch, selectionId: z.string().uuid(),
  choices: homeChatChoicesSchema, text: z.string().min(1).max(200_000).refine((value) => value.trim().length > 0) }).strict();
export const startHomeChatResultSchema = z.object({ status: z.enum(['accepted', 'not-started', 'unconfirmed']),
  sessionId: z.string().min(1).optional(), message: z.string().optional(), reselectFolder: z.literal(true).optional() }).strict();

export interface ExecutionHomeApi {
  getHomeChatOptions?: (input: z.infer<typeof homeChatOptionsInputSchema>) => Promise<HomeChatOptions>;
  inspectHomeFolder?: (input: z.infer<typeof inspectHomeFolderInputSchema>) => Promise<z.infer<typeof inspectHomeFolderResultSchema>>;
  selectHomeBranch?: (input: z.infer<typeof selectHomeBranchInputSchema>) => Promise<z.infer<typeof selectHomeBranchResultSchema>>;
  startHomeChat?: (input: z.infer<typeof startHomeChatInputSchema>) => Promise<z.infer<typeof startHomeChatResultSchema>>;
}
