import { z } from 'zod';

const folderPath = z.string().min(1).max(32_768).refine((value) => !value.includes('\0'));
const branch = z.string().min(1).max(1_024).nullable();
const generation = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const executionHomeChannels = {
  inspectFolder: 'project:inspect-home-folder',
  startChat: 'project:start-home-chat',
} as const;

export const inspectHomeFolderInputSchema = z.object({ path: folderPath.optional() }).strict();
export const homeFolderSchema = z.object({ path: folderPath, name: z.string().min(1), branch, selectionId: z.string().uuid() }).strict();
export const inspectHomeFolderResultSchema = homeFolderSchema.nullable();
export const startHomeChatInputSchema = z.object({ generation, projectPath: folderPath, branch, selectionId: z.string().uuid(),
  text: z.string().min(1).max(200_000).refine((value) => value.trim().length > 0) }).strict();
export const startHomeChatResultSchema = z.object({ status: z.enum(['accepted', 'not-started', 'unconfirmed']),
  sessionId: z.string().min(1).optional(), message: z.string().optional() }).strict();

export interface ExecutionHomeApi {
  inspectHomeFolder?: (input: z.infer<typeof inspectHomeFolderInputSchema>) => Promise<z.infer<typeof inspectHomeFolderResultSchema>>;
  startHomeChat?: (input: z.infer<typeof startHomeChatInputSchema>) => Promise<z.infer<typeof startHomeChatResultSchema>>;
}
