import { z } from 'zod';
import { builtInCodeFontSchema, builtInInterfaceFontSchema, codeFontSchema, interfaceFontSchema, localFontReferenceSchema } from './skinFonts';

export const scopedSkinSurfaceNames = ['home', 'contextRail', 'contextPicker', 'attachments'] as const;
export const skinSurfaceNames = ['global', 'shell', 'sidebar', 'conversation', 'composer', 'questionnaire', 'queue', 'tasks', 'persistence', 'agents', 'tools', 'activity', 'notifications', 'context', 'resources', 'music', 'settings', 'dialogs', 'modelPicker', 'hyp3rc0d3', 'tooltips', 'files', 'changes', 'browser', 'learning', 'automations', ...scopedSkinSurfaceNames] as const;
export type SkinSurfaceName = typeof skinSurfaceNames[number];
export const skinSurfaceStyleSchema = z.object({
  controlRadius: z.number().int().min(0).max(12).optional(),
  surfaceRadius: z.number().int().min(0).max(16).optional(),
  padding: z.number().int().min(4).max(24).optional(),
  rowHeight: z.number().int().min(24).max(48).optional(),
  fontSize: z.number().int().min(11).max(16).optional(),
  surface: z.enum(['canvas', 'panel', 'raised']).optional(),
  border: z.enum(['border', 'borderStrong', 'textSoft']).optional(),
}).strict();
// Ignore a retired surface in installed packs without losing the rest of the skin.
function currentSurfaces(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'goal')) return value;
  const { goal: _retired, ...current } = value as Record<string, unknown>;
  return current;
}
const surfaceMap = z.preprocess(currentSurfaces, z.object(Object.fromEntries(skinSurfaceNames.map((name) => [name, skinSurfaceStyleSchema.optional()])) as Record<SkinSurfaceName, z.ZodOptional<typeof skinSurfaceStyleSchema>>).strict());
export const skinStylesSchema = z.object({ normal: surfaceMap.optional(), compact: surfaceMap.optional(), compactSessions: surfaceMap.optional() }).strict();
export type SkinStyles = z.infer<typeof skinStylesSchema>;
export type SkinSurfaceStyle = z.infer<typeof skinSurfaceStyleSchema>;
// Visual only. A pack can never enable a run or change its permissions.
export const persistenceAppearanceSchema = z.object({
  pulse: z.enum(['wave', 'dither', 'static']).optional(),
  color: z.string().regex(/^#[0-9a-f]{6}$/iu).optional(),
  periodMs: z.number().int().min(1600).max(9000).optional(),
}).strict();
const promptWheelAppearanceSchema = z.object({
  color: z.string().regex(/^#[0-9a-f]{6}$/iu).optional(),
  spacing: z.number().int().min(14).max(22).optional(),
  thickness: z.number().int().min(1).max(3).optional(),
}).strict();
const visualFlags = {
  persistence: persistenceAppearanceSchema.optional(),
  promptWheel: promptWheelAppearanceSchema.optional(),
  transcriptFade: z.number().min(0.1).max(0.5).optional(),
  compactMode: z.boolean().optional(), compactSessions: z.boolean().optional(),
  performanceMode: z.boolean().optional(), reduceMotion: z.boolean().optional(), holyShitMode: z.boolean().optional(),
};
export const skinAppearanceSchema = z.object({ interfaceFont: interfaceFontSchema.optional(), codeFont: codeFontSchema.optional(), ...visualFlags }).strict();
export const bundledSkinAppearanceSchema = z.object({ interfaceFont: builtInInterfaceFontSchema.optional(), codeFont: builtInCodeFontSchema.optional(), ...visualFlags }).strict();
export const skinAppearanceManifestSchema = z.object({
  interfaceFont: z.union([builtInInterfaceFontSchema, localFontReferenceSchema]).optional(),
  codeFont: z.union([builtInCodeFontSchema, localFontReferenceSchema]).optional(),
  ...visualFlags,
}).strict();
export type SkinAppearance = z.infer<typeof skinAppearanceSchema>;
export const skinAppearanceOverridesSchema = z.record(z.string().regex(/^(default|dreamcore|m3-expressive|pack:[a-z][a-z0-9-]{1,31})$/u), skinAppearanceSchema).refine((value) => Object.keys(value).length <= 19, 'At most 19 skin preferences can be retained.');
