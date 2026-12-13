import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SkinPackService, validatePackFont } from './SkinPackService';
import { skinDesign, skinDesignId, skinExportRequestSchema } from '../../shared/skinDesign';
import { builtInThemes } from '../../shared/themes';
import { builtInSkins, MAX_SKIN_PACKS, MAX_SKIN_MANIFEST_BYTES } from '../../shared/skins';

let root: string;
const manifest = { schemaVersion: 1, id: 'test-pack', name: 'Test pack', version: '1.0.0', description: 'A validated pack.', base: 'dreamcore', layout: { contentWidth: 840 } };
beforeEach(async () => { root = await mkdtemp(path.join(os.tmpdir(), 'fate-skin-pack-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); });
async function source(extra: Record<string, unknown> = {}) {
  const folder = path.join(root, `source-${Math.random().toString(16).slice(2)}`);
  await mkdir(folder);
  await writeFile(path.join(folder, 'skin.json'), JSON.stringify({ ...manifest, ...extra }));
  return folder;
}
const service = () => new SkinPackService(path.join(root, 'data'));

describe('skin pack filesystem boundary', () => {
  it('loads the documented Quiet Orbit example as a default-based skin with its own palette and cycle', async () => {
    const { catalog } = await service().importFolder(path.resolve('examples/skins/quiet-orbit'));
    expect(catalog.skins.find((entry) => entry.id === 'pack:quiet-orbit')).toMatchObject({
      base: 'default', palette: { colors: { accent: '#66d9c8' } },
      appearance: { persistence: { color: '#47c8ba', pulse: 'wave', periodMs: 3700 } },
    });
  });
  it('creates a portable starter skin, imports it into a clean profile, and never overwrites an existing folder', async () => {
    const visual = {
      interfaceFont: 'skin-font:private:font', codeFont: 'jetbrains-mono', compactMode: true,
      persistence: { pulse: 'wave' as const, color: '#acefcc', periodMs: 3300 },
      terminalShell: '/private', performanceMode: true, reduceMotion: false, projectPath: '/private', permissionLevel: 'full-access',
    };
    const custom = skinDesign('Quiet Orbit', { ...builtInSkins[0]!, layout: { contentPadding: 18 }, background: { data: 'private', opacity: 0.1 } }, builtInThemes[0]!, visual);
    const folder = await service().exportFolder(custom, root);
    // macOS /var and Windows short temp paths are aliases. The export
    // returns the selected directory's canonical path on every platform.
    expect(path.dirname(folder)).toBe(await realpath(root));
    expect(await readdir(folder)).toEqual(['skin.json']);
    const json = await readFile(path.join(folder, 'skin.json'), 'utf8');
    expect(json).not.toMatch(/private|terminalShell|permissionLevel|reduceMotion|performanceMode|background|projectPath/u);
    await expect(service().exportFolder(custom, root)).rejects.toThrow('already exists');
    expect(await readFile(path.join(folder, 'skin.json'), 'utf8')).toBe(json);
    const fresh = new SkinPackService(path.join(root, 'fresh'));
    const { importedId, catalog } = await fresh.importFolder(folder);
    expect(importedId).toBe('pack:quiet-orbit');
    expect(catalog.skins.find((entry) => entry.id === importedId)).toMatchObject({
      base: 'default', palette: { colors: builtInThemes[0]!.colors }, layout: { contentPadding: 18 },
      appearance: { persistence: visual.persistence, compactMode: true, codeFont: 'jetbrains-mono' },
    });
    for (const name of ['../default', 'NUL', 'Бриз', '海風', '2'.repeat(48), 'Crème Brûlée']) {
      const slug = skinDesignId(name);
      expect(slug).toMatch(/^[a-z][a-z0-9-]{1,31}$/u);
      expect(['default', 'nul']).not.toContain(slug);
    }
    expect(skinExportRequestSchema.safeParse({ design: custom, path: '/private' }).success).toBe(false);
    for (const extra of [{ appearance: { persistence: { enabled: true } } }, { files: {} }, { id: '../arbitrary' }, { fonts: [] }]) {
      expect(skinExportRequestSchema.safeParse({ design: { ...custom, ...extra } }).success).toBe(false);
    }
  });
  it('installs a design once without an intermediate export and preserves it on slug collisions', async () => {
    const packs = service();
    const pulse = { color: '#47c8ba', periodMs: 3700, pulse: 'dither' as const };
    const custom = skinDesign('Slá te', builtInSkins[0]!, builtInThemes[0]!, { persistence: pulse });
    custom.palette.colors.accent = '#b78305';
    const result = await packs.create(custom);
    expect(result.importedId).toBe('pack:sla-te');
    const folder = path.join(packs.storagePath, 'sla-te');
    expect(await readdir(folder)).toEqual(['skin.json']);
    const file = path.join(folder, 'skin.json');
    const original = await readFile(file);
    await expect(packs.create({ ...custom, name: 'Sla-te', appearance: {} })).rejects.toThrow('already exists');
    expect(await readFile(file)).toEqual(original);
    const reloaded = (await service().list()).skins.find((skin) => skin.id === result.importedId);
    expect(reloaded).toMatchObject({ name: 'Slá te', appearance: { persistence: pulse }, palette: { colors: { accent: '#b78305' } } });
  });

  it('keeps all built-ins first and all sixteen pack slots available', async () => {
    const packs = service();
    for (let index = 0; index < MAX_SKIN_PACKS; index += 1) {
      await packs.importFolder(await source({ id: `pack-${index}`, name: `AAA pack ${index}` }));
    }
    const catalog = await packs.list();
    expect(catalog.skins.slice(0, builtInSkins.length)).toEqual(builtInSkins);
    expect(catalog.skins).toHaveLength(builtInSkins.length + MAX_SKIN_PACKS);
    await expect(packs.importFolder(await source({ id: 'one-too-many' }))).rejects.toThrow('At most 16');
    await expect(packs.create(skinDesign('Extra', builtInSkins[0]!, builtInThemes[0]!, {}))).rejects.toThrow('At most 16');
  });
  it('imports v2 bundled fonts and normalizes embedded PNG data into a managed file', async () => {
    const png = await readFile(path.resolve('examples/skins/ashen-terminal/background.png'));
    const font = await readFile(path.resolve('node_modules/@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2'));
    const packs = new SkinPackService(path.join(root, 'data'), () => png);
    const input = await source({ schemaVersion: 2, fonts: [{ id: 'mono', name: 'Pack Mono', file: 'mono.woff2', monospace: true }], appearance: { interfaceFont: 'local:mono', codeFont: 'local:mono', compactMode: true }, background: { data: png.toString('base64'), opacity: 0.1 }, styles: { compact: { music: { controlRadius: 2 } } } });
    await writeFile(path.join(input, 'mono.woff2'), font);
    const result = await packs.importFolder(input);
    const skin = result.catalog.skins.at(-1)!;
    expect(skin.fonts?.[0]).toMatchObject({ id: 'skin-font:test-pack:mono', name: 'Pack Mono', format: 'woff2' });
    expect(skin.appearance).toMatchObject({ interfaceFont: 'skin-font:test-pack:mono', codeFont: 'skin-font:test-pack:mono', compactMode: true });
    expect(skin.styles?.compact?.music?.controlRadius).toBe(2);
    const stored = JSON.parse(await readFile(path.join(packs.storagePath, manifest.id, 'skin.json'), 'utf8'));
    expect(stored.background).toEqual({ file: 'background.png', opacity: 0.1 });
    expect(await readFile(path.join(packs.storagePath, manifest.id, 'mono.woff2'))).toEqual(font);
  });

  it('rejects fake font binaries, expansion bombs, and undeclared font files', async () => {
    expect(() => validatePackFont(Buffer.from('<script/>'), 'mono.woff2')).toThrow('WOFF');
    const font = await readFile(path.resolve('node_modules/@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2'));
    font.writeUInt32BE(64 * 1024 * 1024, 16);
    expect(() => validatePackFont(font, 'mono.woff2')).toThrow('expanded-size');
    const input = await source();
    await writeFile(path.join(input, 'mono.woff2'), font);
    await expect(service().importFolder(input)).rejects.toThrow('Unsupported skin file');
  });

  it('installs, discovers after restart, exports, and removes only its pack folder', async () => {
    const input = await source();
    await writeFile(path.join(input, 'README.md'), 'Pack credits');
    const packs = service();
    const result = await packs.importFolder(input);
    expect(result.importedId).toBe('pack:test-pack');
    expect(result.catalog.storagePath).toBe(path.join(root, 'data', 'skins'));
    expect(result.catalog.skins.find((skin) => skin.id === result.importedId)).toMatchObject({ base: 'dreamcore', origin: 'pack', layout: { contentWidth: 840 } });
    expect((await service().list()).skins).toHaveLength(builtInSkins.length + 1);
    const destination = path.join(root, 'export');
    await mkdir(destination);
    const exported = await packs.exportFolder(result.importedId, destination);
    expect(JSON.parse(await readFile(path.join(exported, 'skin.json'), 'utf8'))).toEqual(manifest);
    expect(await readFile(path.join(exported, 'README.md'), 'utf8')).toBe('Pack credits');
    await expect(packs.exportFolder(result.importedId, destination)).rejects.toThrow('already exists');
    await packs.remove(result.importedId);
    expect((await packs.list()).skins).toHaveLength(builtInSkins.length);
    expect(await readdir(packs.storagePath)).toEqual([]);
    expect(JSON.parse(await readFile(path.join(input, 'skin.json'), 'utf8'))).toEqual(manifest);
    expect(await readFile(path.join(exported, 'README.md'), 'utf8')).toBe('Pack credits');
  });

  it('rejects duplicate/concurrent installs without overwriting an existing pack', async () => {
    const input = await source();
    const packs = service();
    const results = await Promise.allSettled([packs.importFolder(input), packs.importFolder(input)]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await packs.list()).skins.filter((skin) => skin.origin === 'pack')).toHaveLength(1);
  });

  it('normalizes image bytes once on import and exports the normalized asset', async () => {
    const png = await readFile(path.resolve('examples/skins/ashen-terminal/background.png'));
    const prepare = vi.fn(() => png);
    const packs = new SkinPackService(path.join(root, 'data'), prepare);
    const input = await source({ background: { file: 'background.png', opacity: 0.1 } });
    await writeFile(path.join(input, 'background.png'), png);
    await packs.importFolder(input);
    await packs.list();
    await packs.list();
    expect(prepare).toHaveBeenCalledOnce();
    const installed = await readFile(path.join(packs.storagePath, manifest.id, 'background.png'));
    expect(installed).toEqual(png);
    expect((await packs.list()).skins.at(-1)?.background?.data).toBe(png.toString('base64'));
  });

  it.each(['run.js', 'theme.css', 'index.html', 'nested'])('rejects unsupported entry %s', async (name) => {
    const input = await source();
    if (name === 'nested') await mkdir(path.join(input, name));
    else await writeFile(path.join(input, name), 'untrusted');
    const packs = service();
    await expect(packs.importFolder(input)).rejects.toThrow('Unsupported skin file');
    await expect(readdir(packs.storagePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects oversized files and PNG impersonation before copying anything', async () => {
    const input = await source();
    const packs = service();
    await writeFile(path.join(input, 'skin.json'), ' '.repeat(MAX_SKIN_MANIFEST_BYTES + 1));
    await expect(packs.importFolder(input)).rejects.toThrow('limit');
    const imageInput = await source({ background: { file: 'background.png' } });
    await writeFile(path.join(imageInput, 'background.png'), '<svg><script/></svg>');
    await expect(packs.importFolder(imageInput)).rejects.toThrow('real PNG');
    await expect(readdir(packs.storagePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects hard-linked files and linked source directories', async () => {
    const input = await source();
    await link(path.join(input, 'skin.json'), path.join(root, 'another-manifest.json'));
    await expect(service().importFolder(input)).rejects.toThrow('not links');
    const regular = await source();
    const linked = path.join(root, 'linked');
    await symlink(regular, linked, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(service().importFolder(linked)).rejects.toThrow('symlink or junction');
  });

  it('refuses a symlinked installation root and preserves outside contents', async () => {
    const outside = path.join(root, 'outside');
    const data = path.join(root, 'data');
    await mkdir(outside); await mkdir(data);
    await writeFile(path.join(outside, 'keep.txt'), 'keep');
    await symlink(outside, path.join(data, 'skins'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(service().importFolder(await source())).rejects.toThrow();
    expect(await readdir(outside)).toEqual(['keep.txt']);
  });

  it('reports malformed and mismatched installed folders instead of loading them', async () => {
    const packs = service();
    await packs.ensureStorage();
    const folder = path.join(packs.storagePath, 'wrong-pack');
    await mkdir(folder);
    await writeFile(path.join(folder, 'skin.json'), JSON.stringify(manifest));
    const result = await packs.list();
    expect(result.skins).toHaveLength(builtInSkins.length);
    expect(result.diagnostics[0]).toContain('folder name must match');
    await expect(packs.remove('pack:wrong-pack')).rejects.toThrow('not the requested');
    await expect(packs.remove('default')).rejects.toThrow();
    await expect(packs.remove('pack:../outside')).rejects.toThrow();
    expect(await readdir(folder)).toEqual(['skin.json']);
  });
});
