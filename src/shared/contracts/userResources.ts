import { z } from 'zod';
import { childToolNameSchema, childToolNames, toolMinimumPermission } from './multiAgent';

export const resourceName = z.string().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
  .refine((id) => !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/u.test(id), 'Reserved filename.');
export function suggestedResourceName(value: string) {
  return value.trim().normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '');
}

export function profileToolsForPermission(permission: string) {
  return childToolNames.filter((tool) => permission === 'inherit'
    || toolMinimumPermission[tool] === 'read-only' || toolMinimumPermission[tool] === permission);
}

export const teamMemberSchema = z.string().regex(/^user\/[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u).max(85);
export const teamPersistenceSchema = z.object({
  delegation: z.enum(['inherit', 'read-only']),
  verification: z.enum(['inherit', 'strict']),
}).strict();
export const teamRecipeSchema = teamPersistenceSchema.extend({
  members: z.array(teamMemberSchema).min(1).max(64).refine((value) => new Set(value).size === value.length),
  order: z.enum(['parallel', 'sequential']),
}).strict();

const common = {
  name: resourceName,
  description: z.string().trim().min(1).max(500).regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/u),
  instructions: z.string().trim().min(1).max(32_768).refine((value) => !value.includes('\0')),
};
export const newResourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('team'), ...common, team: teamRecipeSchema }).strict(),
  z.object({ kind: z.literal('skill'), ...common, manual: z.boolean() }).strict(),
  z.object({
    kind: z.literal('agent'), ...common,
    permission: z.enum(['read-only', 'edit', 'inherit']),
    model: z.string().max(500).regex(/^[^\s/]+\/[^\u0000-\u001f\u007f]+$/u).optional(),
    thinkingLevel: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
    skills: z.array(resourceName).max(64).optional(),
    tools: z.array(childToolNameSchema).max(childToolNames.length).optional(),
  }).strict(),
]);
export type NewUserResource = z.infer<typeof newResourceSchema>;
export const userResourceInputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('profiles') }).strict(),
  z.object({ action: z.literal('open'), kind: z.enum(['agent', 'skill']) }).strict(),
  z.object({ action: z.literal('create'), resource: newResourceSchema }).strict(),
]);
export const userResourceResultSchema = z.union([
  z.enum(['opened', 'created', 'reload', 'shadowed']), z.array(teamMemberSchema).max(200),
]);
