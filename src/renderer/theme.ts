import { builtInThemes, themeDefinitionSchema, type ThemeDefinition } from '../shared/themes';

const cssTokenNames = {
  canvas: '--theme-canvas', panel: '--theme-panel', raised: '--theme-raised', raisedHover: '--theme-raised-hover',
  border: '--theme-border', borderStrong: '--theme-border-strong', text: '--theme-text', textSoft: '--theme-text-soft',
  muted: '--theme-muted', subtle: '--theme-subtle', accent: '--theme-accent', accentHover: '--theme-accent-hover',
  accentSoft: '--theme-accent-soft', currentSession: '--theme-current-session', lastActiveSession: '--theme-last-active-session',
  onAccent: '--theme-on-accent', success: '--theme-success', warning: '--theme-warning',
  danger: '--theme-danger', shadow: '--theme-shadow',
} as const;

export const fallbackThemes = [...builtInThemes];

/**
 * Persisted snapshot of the last applied theme. The renderer restores it
 * synchronously at boot so the window never flashes the default palette while
 * settings and the Pi theme catalog load asynchronously.
 */
export const THEME_STORAGE_KEY = 'fate:theme:last-applied';

export function persistAppliedTheme(theme: ThemeDefinition): void {
  try {
    const serialized = JSON.stringify(theme);
    if (localStorage.getItem(THEME_STORAGE_KEY) !== serialized) localStorage.setItem(THEME_STORAGE_KEY, serialized);
  } catch {
    // Storage can be unavailable (blocked storage, privacy mode, tests). The
    // theme still applies for this session; boot restore is best-effort only.
  }
}

/** Restore the persisted theme snapshot, or null when absent or invalid. */
export function readStoredTheme(): ThemeDefinition | null {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (!raw) return null;
    return themeDefinitionSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

// Green palettes can use nearly the same color for success and accent.
// Pick a distinct secondary from the selected palette once per theme change.
function assistantTint({ accent, success, warning }: ThemeDefinition['colors']): string {
  const distance = (color: string) => Math.hypot(...[1, 3, 5].map((index) =>
    parseInt(accent.slice(index, index + 2), 16) - parseInt(color.slice(index, index + 2), 16)));
  const separation = distance(success);
  return separation < 80 && distance(warning) > separation ? warning : success;
}

export function applyTheme(theme: ThemeDefinition, options: { persist?: boolean | undefined } = {}): void {
  const root = document.documentElement;
  const paletteChanged = root.dataset.theme !== theme.id
    || root.dataset.themeTone !== theme.tone
    || Object.entries(cssTokenNames).some(([key, variable]) => (
      root.style.getPropertyValue(variable) !== theme.colors[key as keyof ThemeDefinition['colors']]
    ));
  if (paletteChanged) {
    if (root.dataset.theme !== theme.id) root.dataset.theme = theme.id;
    if (root.dataset.themeTone !== theme.tone) root.dataset.themeTone = theme.tone;
    if (root.style.colorScheme !== theme.tone) root.style.colorScheme = theme.tone;
    for (const [key, variable] of Object.entries(cssTokenNames)) {
      const value = theme.colors[key as keyof ThemeDefinition['colors']];
      if (root.style.getPropertyValue(variable) !== value) root.style.setProperty(variable, value);
    }
    root.style.setProperty('--theme-assistant', assistantTint(theme.colors));
    window.dispatchEvent(new CustomEvent('fate-theme-change', { detail: theme }));
  }
  if (options.persist !== false) persistAppliedTheme(theme);
}

export function resolveTheme(themes: readonly ThemeDefinition[], id: string): ThemeDefinition {
  return themes.find((theme) => theme.id === id) ?? themes[0] ?? builtInThemes[0]!;
}
