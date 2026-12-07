import { afterEach, describe, expect, it } from 'vitest';
import { builtInSkins, legacySkinDefinition, type SkinDefinition } from '../../shared/skins';
import { scopedSkinSurfaceNames, skinStylesSchema, skinSurfaceNames, type SkinSurfaceName } from '../../shared/skinStyles';
import { applySurfaceStyles } from './surfaceStyles';
import { skinSurfaceSelectors, surfaceRules } from './surfaces';

afterEach(() => { document.documentElement.style.cssText = ''; delete document.documentElement.dataset.skinStyled; });
describe('whole-UI surface style contract', () => {
  it('maps every creator surface, including tooltips, model picker, tasks, queue and music', () => {
    const scoped = new Set<SkinSurfaceName>(scopedSkinSurfaceNames);
    const shared = skinSurfaceNames.filter((name) => !scoped.has(name));
    expect(Object.keys(skinSurfaceSelectors).sort()).toEqual(shared.filter((name) => name !== 'global').sort());
    const rules = surfaceRules();
    for (const name of shared) expect(rules).toContain(`--skin-${name}-control-radius`);
  });
  it('accepts an independent questionnaire field in custom skin styles', () => {
    const styles = skinStylesSchema.parse({ normal: { questionnaire: { surface: 'raised', surfaceRadius: 6 } }, compact: { questionnaire: { padding: 4 } } });
    const skin: SkinDefinition = { ...legacySkinDefinition('dreamcore')!, styles };
    applySurfaceStyles(skin, false, false);
    expect(document.documentElement.style.getPropertyValue('--skin-questionnaire-background')).toBe('var(--theme-raised)');
    expect(surfaceRules()).toContain('.question-card');
    applySurfaceStyles(skin, true, false);
    expect(document.documentElement.style.getPropertyValue('--skin-questionnaire-padding')).toBe('4px');
    applySurfaceStyles(builtInSkins[0]!, false, false);
  });

  it('layers normal, compact and compact-session styles and clears them for Default', () => {
    const skin: SkinDefinition = { ...legacySkinDefinition('dreamcore')!, styles: { normal: { music: { controlRadius: 3 } }, compact: { music: { controlRadius: 1 } }, compactSessions: { sidebar: { rowHeight: 28 } } } };
    applySurfaceStyles(skin, false, false);
    expect(document.documentElement.style.getPropertyValue('--skin-music-control-radius')).toBe('3px');
    applySurfaceStyles(skin, true, true);
    expect(document.documentElement.style.getPropertyValue('--skin-music-control-radius')).toBe('1px');
    expect(document.documentElement.style.getPropertyValue('--skin-sidebar-row-height')).toBe('28px');
    applySurfaceStyles(builtInSkins[0]!, false, false);
    expect(document.documentElement.dataset.skinStyled).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue('--skin-music-control-radius')).toBe('');
  });
});
