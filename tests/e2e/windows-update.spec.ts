import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { assertWindowsStage, openWindowsSetup } from '../../src/main/updates/windowsSetup';

const run = promisify(execFile);

if (process.platform === 'win32') {
  test('Windows checks the token, stage ACL and final locked bytes before opening Setup', async () => {
    const root = await mkdtemp(path.join(tmpdir(), "Fate UI's test [local]-"));
    try {
      const stage = await mkdtemp(path.join(root, 'fate-ui-update-'));
      const file = path.join(stage, 'Fate-UI-3.1.1-beta-Windows-x64.exe');
      const system = path.join(process.env.SystemRoot!, 'System32');
      // Exercise ShellExecute with a harmless system utility. Never request elevation in CI.
      const source = path.join(system, 'whoami.exe');
      const hash = createHash('sha256').update(await readFile(source)).digest('hex');
      await copyFile(source, file);
      const { stdout } = await run(path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
        '-NoProfile', '-NonInteractive', '-Command',
        '[Console]::Write([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))',
      ]);
      if (stdout === 'True') {
        // An elevated account can create a file owned by the Administrators group.
        await run(path.join(system, 'icacls.exe'), [file, '/setowner', '*S-1-5-32-544']);
        expect(await assertWindowsStage(stage, file)).toBe(false);
      } else {
        expect(typeof await assertWindowsStage(stage, file)).toBe('boolean');
      }
      await expect(openWindowsSetup(file, '0'.repeat(64), false)).rejects.toMatchObject({ retryable: false, message: expect.stringContaining('changed') });
      await openWindowsSetup(file, hash, false);
      await run(path.join(system, 'icacls.exe'), [file, '/grant', '*S-1-1-0:(W)']);
      await expect(assertWindowsStage(stage, file)).rejects.toMatchObject({ retryable: false, message: expect.stringContaining('private') });
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });
}
