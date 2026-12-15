import type { AppSettings } from '../shared/contracts/ipc';
import type { ThemeDefinition } from '../shared/themes';
import type { SkinDefinition } from '../shared/skins';
import { applyFonts } from './fonts';
import { applySkin, applySkinDefinition, getAppliedSkin, getSkinDefinitions } from './skin';
import { resolveSkinAppearance } from '../shared/skinAppearance';
import { applySurfaceStyles } from './skins/surfaceStyles';
import { applyTheme, resolveTheme } from './theme';

type VisualSettings = Pick<
  AppSettings,
  'appearance' | 'codeFont' | 'compactMode' | 'holyShitMode' | 'interfaceFont' | 'performanceMode' | 'reduceMotion' | 'skinId' | 'themeId'
> & Partial<Pick<AppSettings, 'compactSessions' | 'skinAppearanceOverrides'>>;

function setDatasetValue(root: HTMLElement, key: string, value: string): void {
  if (root.dataset[key] !== value) root.dataset[key] = value;
}

export function applyNonThemeVisualSettings(
  settings: VisualSettings,
  options: { persistSkin?: boolean | undefined; previewSkin?: SkinDefinition | undefined } = {},
): void {
  const skins = getSkinDefinitions();
  const resolved = resolveSkinAppearance(settings, options.previewSkin ? [options.previewSkin, ...skins] : skins);
  settings = resolved;
  const root = document.documentElement;
  const performanceMode = settings.performanceMode || settings.reduceMotion || settings.holyShitMode;
  const pulse = resolved.persistence;
  setDatasetValue(root, 'persistencePulse', pulse?.pulse ?? 'wave');
  for (const [name, value] of Object.entries({
    '--skin-wheel-color': resolved.promptWheel?.color ?? '',
    '--skin-wheel-spacing': resolved.promptWheel?.spacing ? String(resolved.promptWheel.spacing) + 'px' : '',
    '--skin-wheel-thickness': resolved.promptWheel?.thickness ? String(resolved.promptWheel.thickness) + 'px' : '',
    '--skin-thread-fade': resolved.transcriptFade?.toString() ?? '',
    '--skin-pulse-color': pulse?.color ?? '',
    '--skin-pulse-period': pulse?.periodMs ? `${pulse.periodMs}ms` : '',
  })) {
    if (root.style.getPropertyValue(name) !== value) {
      if (value) root.style.setProperty(name, value);
      else root.style.removeProperty(name);
    }
  }
  setDatasetValue(root, 'reduceMotion', String(performanceMode));
  setDatasetValue(root, 'performanceMode', String(performanceMode));
  setDatasetValue(root, 'holyShitMode', String(settings.holyShitMode));
  setDatasetValue(root, 'compactMode', String(settings.compactMode));
  setDatasetValue(root, 'compactSessions', String(settings.compactSessions ?? false));
  setDatasetValue(root, 'appearance', settings.appearance);
  if (options.previewSkin) applySkinDefinition(options.previewSkin, { persist: false });
  else applySkin(settings.skinId, { persist: options.persistSkin });
  applySurfaceStyles(getAppliedSkin(), settings.compactMode, settings.compactSessions ?? false);
  applyFonts(settings.interfaceFont, settings.codeFont);
}

export function applyVisualSettings(
  settings: VisualSettings,
  themes: readonly ThemeDefinition[],
  options: { persistSkin?: boolean | undefined; persistTheme?: boolean | undefined; previewSkin?: SkinDefinition | undefined } = {},
): void {
  applyNonThemeVisualSettings(settings, options);
  applyTheme(resolveTheme(themes, settings.themeId), { persist: options.persistTheme });
}
