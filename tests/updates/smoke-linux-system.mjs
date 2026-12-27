// Run only in the disposable hosted Linux job, after the normal DEB install.
// Exercise the same bundled TS/Python transaction as an already-elevated app.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, chown, copyFile, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [bundle, image, packageFile, version] = process.argv.slice(2);
assert.equal(process.getuid(), 0);
assert.match(image, /^\/fate-ui-update-[0-9A-Za-z]+\/Fate UI\.AppImage$/u);
assert.equal((await stat(image)).uid, 0);
assert.equal(basename(packageFile), 'Fate-UI-' + version + '-Linux-x64.deb');
const { installLinuxSystemUpdate, linuxInstallCommand } = await import(pathToFileURL(resolve(bundle)));
const python = '/usr/bin/python3';
assert.equal(linuxInstallCommand(0, python).program, python);
const limited = linuxInstallCommand(1001, python);
assert.equal(limited.program, '/usr/bin/pkexec');
assert.deepEqual(limited.args.slice(0, 2), ['--disable-internal-agent', python]);

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

const dir = await mkdtemp('/var/tmp/fate-ui-update-');
try {
  const app = join(dir, 'Fate-UI-' + version + '-Linux-x64.AppImage');
  const deb = join(dir, basename(packageFile));
  await copyFile(image, app);
  await copyFile(packageFile, deb);
  // A privileged copy can preserve the build account's uid. Real downloads
  // belong to the account that opened the private staging file.
  await chown(deb, 0, 0);
  await chmod(app, 0o600);
  await chmod(deb, 0o600);
  const original = await stat(image);
  const hash = await digest(app);
  const installImage = (checksum, authorize) => installLinuxSystemUpdate(app, version, checksum, 'install-appimage', authorize);
  await assert.rejects(installImage('0'.repeat(64), () => image), { retryable: false, message: /could not be verified/u });
  let checks = 0;
  await assert.rejects(installImage(hash, () => ++checks === 3 ? '' : image), /target changed/u);
  assert.equal(checks, 3);
  assert.equal((await stat(image)).ino, original.ino);
  assert.deepEqual(await readdir(dirname(image)), [basename(image)]);
  await installImage(hash, () => image);
  const replaced = await stat(image);
  assert.notEqual(replaced.ino, original.ino);
  assert.equal(replaced.uid, original.uid);
  assert.equal(replaced.mode, original.mode);
  assert.equal(await digest(image), hash);
  const backups = (await readdir(dirname(image))).filter(entry => entry.startsWith(basename(image) + '.backup-'));
  assert.equal(backups.length, 1);
  assert.equal((await stat(join(dirname(image), backups[0]))).ino, original.ino);
  console.log('Protected AppImage verified checksum rejection, withdrawn approval, replacement and backup.');
  const executable = '/opt/Fate UI/fate-ui';
  const debHash = await digest(deb);
  await assert.rejects(installLinuxSystemUpdate(deb, '0.0.1', debHash, 'install-deb', () => executable),
    { retryable: false, message: /could not be verified/u });
  await installLinuxSystemUpdate(deb, version, debHash, 'install-deb', () => executable);
  assert.equal((await readFile('/opt/Fate UI/resources/PRODVER', 'utf8')).trim(), version);
  assert.equal((await stat(executable)).uid, 0);
  console.log('Debian installer rejected mismatched metadata and completed a verified package transaction.');
} finally {
  await rm(dir, { recursive: true, force: true });
}
