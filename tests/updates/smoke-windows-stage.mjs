import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [bundle, protectedDirectory, token] = process.argv.slice(2);
const { assertWindowsStage } = await import(pathToFileURL(bundle));
assert.equal(process.platform, 'win32');
assert.ok(token === 'admin' || token === 'limited');
const root = await mkdtemp(join(process.env.LOCALAPPDATA, 'fate-test-'));
try {
  const privateInstall = join(root, 'My Fate UI');
  await mkdir(privateInstall);
  const stage = await mkdtemp(join(root, 'fate-ui-update-'));
  const file = join(stage, 'Fate-UI-3.1.1-beta-Windows-x64.exe');
  await writeFile(file, 'ACL and token checks only');
  assert.equal(await assertWindowsStage(stage, file, privateInstall), false);
  assert.deepEqual(await readdir(privateInstall), []);
  assert.equal(await assertWindowsStage(stage, file, protectedDirectory), token === 'limited');
  console.log('Checked protected and writable installations (' + token + ' token).');
} finally {
  await rm(root, { force: true, recursive: true, maxRetries: 5 });
}
