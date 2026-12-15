import { z } from 'zod';
import { builtInCodeFontSchema, builtInInterfaceFontSchema } from './skinFonts';
import { bundledSkinAppearanceSchema, skinStylesSchema, type SkinAppearance } from './skinStyles';
import { builtInSkinIdSchema, skinLayoutSchema, skinPackFolderIdSchema, skinPackManifestSchema, skinPackRequestSchema, type SkinDefinition } from './skins';
import { themeColorsSchema, type ThemeDefinition } from './themes';

// A starter pack is a portable visual preset. Do not copy pack files, device
// paths, personal wallpaper, settings or licensing-dependent fonts into it.
const skinDesignSchema = z.object({
  name: z.string().trim().min(2).max(48).regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/u),
  base: builtInSkinIdSchema,
  layout: skinLayoutSchema.optional(),
  styles: skinStylesSchema.optional(),
  appearance: bundledSkinAppearanceSchema,
  palette: z.object({ tone: z.enum(['dark', 'light']), colors: themeColorsSchema }).strict(),
}).strict();
export type SkinDesign = z.infer<typeof skinDesignSchema>;
const designRequest = z.object({ design: skinDesignSchema }).strict();
export const skinExportRequestSchema = z.union([skinPackRequestSchema, designRequest]);
// Loading a folder still uses the OS picker. A design supplies only validated
// visual settings. The main process chooses its storage folder from the name.
export const skinImportRequestSchema = z.union([z.object({}).strict(), designRequest]);

export function skinDesignId(name: string): string {
  const part = name.trim().normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/gu, '-').slice(0, 32).replace(/^-|-$/gu, '');
  if (skinPackFolderIdSchema.safeParse(part).success) return part;
  const suffix = part || Array.from(name.trim()).slice(0, 4).map((character) => character.codePointAt(0)!.toString(36)).join('-');
  return `skin-${suffix}`.slice(0, 32).replace(/-$/u, '');
}

export function skinDesign(name: string, skin: SkinDefinition, theme: ThemeDefinition, visual: SkinAppearance): SkinDesign {
  const ui = builtInInterfaceFontSchema.safeParse(visual.interfaceFont);
  const code = builtInCodeFontSchema.safeParse(visual.codeFont);
  return skinDesignSchema.parse({
    name, base: skin.base, styles: skin.styles, layout: skin.layout,
    palette: { tone: theme.tone, colors: theme.colors },
    appearance: {
      interfaceFont: ui.data, codeFont: code.data,
      compactMode: visual.compactMode, compactSessions: visual.compactSessions,
      persistence: visual.persistence,
      promptWheel: visual.promptWheel,
      transcriptFade: visual.transcriptFade,
    },
  });
}

export function skinDesignManifest(design: SkinDesign) {
  const preset = skinDesignSchema.parse(design);
  return skinPackManifestSchema.parse({
    ...preset, id: skinDesignId(preset.name), schemaVersion: 2, version: '1.0.0', description: 'Custom Fate UI skin.',
  });
}
