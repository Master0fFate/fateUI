import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { nodePtyRuntimeRelativeBases } from './verify-packaged-native-deps.mjs';

it('keeps the Linux launcher filename and window class in sync without changing the profile or executable', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  expect(manifest).toMatchObject({
    name: 'pi-fategui',
    desktopName: 'io.github.master0ffate.fateui.desktop',
    build: { executableName: 'fate-ui', linux: { syncDesktopName: true } },
  });
});

describe('packaged node-pty runtime selection', () => {
  it('matches node-pty load order and normalizes electron-builder numeric architectures', () => {
    expect(nodePtyRuntimeRelativeBases('darwin', 1)).toEqual([
      'build/Release',
      'build/Debug',
      'prebuilds/darwin-x64',
    ]);
    expect(nodePtyRuntimeRelativeBases('mac', 3)).toEqual([
      'build/Release',
      'build/Debug',
      'prebuilds/darwin-arm64',
    ]);
  });
});
