import { z } from 'zod';
import { themeColorsSchema, themeDefinitionSchema } from './themes';
import { skinFontManifestSchema, skinFontDefinitionSchema } from './skinFonts';
import { bundledSkinAppearanceSchema, skinAppearanceManifestSchema, skinAppearanceSchema, skinStylesSchema } from './skinStyles';

export const MAX_SKIN_PACKS = 16;
export const MAX_SKIN_MANIFEST_BYTES = 32 * 1024;
export const MAX_SKIN_V2_MANIFEST_BYTES = 6 * 1024 * 1024;
export const MAX_SKIN_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_SKIN_MASK_BYTES = 128 * 1024;
const safeText = (maximum: number) => z.string().trim().min(1).max(maximum).regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/u, 'Control characters are not allowed.');
export const builtInSkinIdSchema = z.enum(['default', 'dreamcore', 'm3-expressive']);
export type BuiltInSkinId = z.infer<typeof builtInSkinIdSchema>;
export const skinPackFolderIdSchema = z.string().regex(/^[a-z][a-z0-9-]{1,31}$/).refine((id) => !/^(con|prn|aux|nul|com[0-9]|lpt[0-9]|default|dreamcore|angelcore|m3-expressive)$/u.test(id), 'This pack ID is reserved.');
export const skinPackIdSchema = z.string().startsWith('pack:').max(37).refine((id) => skinPackFolderIdSchema.safeParse(id.slice(5)).success, 'Invalid skin pack ID.');
const strictSkinIdSchema = z.union([builtInSkinIdSchema, skinPackIdSchema]);
export const skinIdSchema = strictSkinIdSchema.catch('default');
export type SkinId = z.infer<typeof skinIdSchema>;

export const skinLayoutSchema = z.object({
  contentWidth: z.number().int().min(720).max(1120).optional(),
  contentPadding: z.number().int().min(16).max(48).optional(),
  controlRadius: z.number().int().min(0).max(8).optional(),
  ruleContrast: z.enum(['subtle', 'strong']).optional(),
}).strict();
const backgroundOpacity = z.union([z.literal(0.06), z.literal(0.1), z.literal(0.16)]).default(0.1);
const backgroundManifest = z.union([
  z.object({ file: z.literal('background.png'), opacity: backgroundOpacity }).strict(),
  z.object({ data: z.string().min(1).max(Math.ceil(MAX_SKIN_IMAGE_BYTES / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/u), opacity: backgroundOpacity }).strict(),
]);
const skinVersion = z.string().regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}(?:-[a-z0-9.-]{1,20})?$/u);
export const skinPackManifestSchema = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  id: skinPackFolderIdSchema,
  name: safeText(48),
  version: skinVersion,
  description: safeText(240),
  author: safeText(80).optional(),
  base: builtInSkinIdSchema,
  layout: skinLayoutSchema.optional(),
  palette: z.object({ tone: z.enum(['dark', 'light']), colors: themeColorsSchema }).strict().optional(),
  background: backgroundManifest.optional(),
  fonts: z.array(skinFontManifestSchema).max(2).optional(),
  appearance: skinAppearanceManifestSchema.optional(),
  styles: skinStylesSchema.optional(),
}).strict().superRefine((pack, context) => {
  if (pack.schemaVersion === 1 && (pack.base === 'm3-expressive' || pack.fonts || pack.appearance || pack.styles || (pack.background && 'data' in pack.background))) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'The M3 Expressive base, fonts, embedded images, and appearance presets require schemaVersion 2.' });
  }
  const fonts = pack.fonts ?? [];
  if (new Set(fonts.map((font) => font.id)).size !== fonts.length || new Set(fonts.map((font) => font.file)).size !== fonts.length) context.addIssue({ code: z.ZodIssueCode.custom, message: 'Font IDs and filenames must be unique.' });
  for (const role of ['interfaceFont', 'codeFont'] as const) {
    const value = pack.appearance?.[role];
    if (value?.startsWith('local:') && !fonts.some((font) => font.id === value.slice(6) && (role !== 'codeFont' || font.monospace))) context.addIssue({ code: z.ZodIssueCode.custom, path: ['appearance', role], message: 'Declare the local font; code fonts must be marked monospace.' });
  }
});
export type SkinPackManifest = z.infer<typeof skinPackManifestSchema>;

export const officialSkinSlugSchema = z.enum(['angelcore', 'm3-expressive']);
const officialSkinIdentities = {
  angelcore: { id: 'dreamcore', name: 'Angelcore' },
  'm3-expressive': { id: 'm3-expressive', name: 'M3 Expressive' },
} as const;
export const officialSkinIndexSchema = z.object({
  schemaVersion: z.literal(1),
  skins: z.array(officialSkinSlugSchema).max(officialSkinSlugSchema.options.length).refine((slugs) => new Set(slugs).size === slugs.length),
}).strict();
export const officialSkinManifestSchema = z.object({
  schemaVersion: z.literal(2),
  id: officialSkinSlugSchema,
  name: safeText(48),
  version: skinVersion,
  description: safeText(240),
  base: z.enum(['dreamcore', 'm3-expressive']),
  layout: skinLayoutSchema.optional(),
  appearance: bundledSkinAppearanceSchema.optional(),
  styles: skinStylesSchema.optional(),
}).strict().refine((preset) => preset.base === officialSkinIdentities[preset.id].id && preset.name === officialSkinIdentities[preset.id].name, 'Unexpected official skin identity.');
export type OfficialSkinManifest = z.infer<typeof officialSkinManifestSchema>;
export type OfficialSkinSlug = z.infer<typeof officialSkinSlugSchema>;

export const skinDefinitionSchema = z.object({
  id: strictSkinIdSchema,
  name: safeText(48),
  description: safeText(240),
  base: builtInSkinIdSchema,
  origin: z.enum(['built-in', 'legacy', 'official', 'pack']),
  version: z.string().max(32).optional(),
  author: safeText(80).optional(),
  layout: skinLayoutSchema.optional(),
  appearance: skinAppearanceSchema.optional(),
  styles: skinStylesSchema.optional(),
  fonts: z.array(skinFontDefinitionSchema).max(2).optional(),
  palette: themeDefinitionSchema.optional(),
  background: z.object({
    data: z.string().min(1).max(Math.ceil(MAX_SKIN_MASK_BYTES / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/u),
    opacity: z.union([z.literal(0.06), z.literal(0.1), z.literal(0.16)]),
  }).strict().optional(),
}).strict().refine((skin) => {
  if (skin.origin === 'pack') return skin.id.startsWith('pack:');
  if (skin.origin === 'built-in') return skin.id === 'default' && skin.base === 'default';
  return skin.id !== 'default' && skin.id === skin.base && !skin.fonts && !skin.palette && !skin.background;
}, 'Skin origin and ID must agree.');
export type SkinDefinition = z.infer<typeof skinDefinitionSchema>;
export const skinCatalogSchema = z.object({
  skins: z.array(skinDefinitionSchema).min(1).max(MAX_SKIN_PACKS + 1 + officialSkinSlugSchema.options.length),
  storagePath: z.string().max(4096),
  diagnostics: z.array(z.string().max(500)).max(MAX_SKIN_PACKS + 1),
}).strict();
export type SkinCatalog = z.infer<typeof skinCatalogSchema>;
export const skinCatalogRequestSchema = z.object({ discover: z.boolean().optional() }).strict();
export const skinPackRequestSchema = z.object({ id: skinPackIdSchema }).strict();
export const skinImportResultSchema = z.object({ catalog: skinCatalogSchema, importedId: skinPackIdSchema }).strict().nullable();
export const skinExportResultSchema = z.object({ path: z.string().max(4096) }).strict().nullable();

export const builtInSkins: readonly SkinDefinition[] = [
  { id: 'default', base: 'default', origin: 'built-in', name: 'Default', description: 'The focused, continuous Fate UI workbench.' },
];
export const skinBaseDefaults: Record<BuiltInSkinId, Pick<SkinDefinition, 'appearance' | 'styles'>> = {
  default: {},
  dreamcore: { appearance: { interfaceFont: 'jetbrains-mono', persistence: { pulse: 'dither' } }, styles: { normal: { sidebar: { padding: 14 }, settings: { padding: 18 }, music: { padding: 12 }, tooltips: { padding: 8 } }, compact: { sidebar: { padding: 8 }, settings: { padding: 12 }, music: { padding: 8 } } } },
  'm3-expressive': { appearance: { interfaceFont: 'roboto-flex' } },
};
export function builtInSkinName(id: BuiltInSkinId): string {
  return id === 'default' ? 'Default' : id === 'dreamcore' ? officialSkinIdentities.angelcore.name : officialSkinIdentities['m3-expressive'].name;
}
export function legacySkinDefinition(id: string): SkinDefinition | undefined {
  if (id !== 'dreamcore' && id !== 'm3-expressive') return undefined;
  return { id, base: id, name: builtInSkinName(id), origin: 'legacy', description: 'Previously selected skin.' };
}
export function resolveSkinDefinition(id: string, catalog: readonly SkinDefinition[]): SkinDefinition {
  return catalog.find((skin) => skin.id === id) ?? legacySkinDefinition(id) ?? builtInSkins[0]!;
}
export function officialSkinDefinition(manifest: OfficialSkinManifest): SkinDefinition {
  const { schemaVersion: _schemaVersion, ...preset } = manifest;
  return skinDefinitionSchema.parse({ ...preset, id: preset.base, origin: 'official' });
}
export function resolveSkinId(value: unknown): SkinId { return skinIdSchema.parse(value); }
export function skinPackThemeId(id: string): string { return `pack-${skinPackIdSchema.parse(id).slice(5)}`; }
