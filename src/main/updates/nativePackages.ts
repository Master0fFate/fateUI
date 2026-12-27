import { accessSync, constants, lstatSync, readFileSync, realpathSync } from 'node:fs';

// The PKG and DEB are not relocatable. An unpacked build or custom bundle
// must never silently install a second copy into a system location.
export function usesMacInstaller(executable: string, resources: string): boolean {
  const bundle = '/Applications/fate-ui.app';
  if (executable !== bundle + '/Contents/MacOS/fate-ui' || resources !== bundle + '/Contents/Resources') return false;
  try {
    if (realpathSync(executable) !== executable || realpathSync(resources) !== resources) return false;
    if (lstatSync(bundle).uid === 0 || process.getuid?.() === 0) return true;
  } catch { return false; }
  try {
    accessSync(bundle, constants.W_OK);
    accessSync('/Applications', constants.W_OK);
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'EACCES' || code === 'EPERM';
  }
}

export function usesDebianPackage(executable: string, resources: string): boolean {
  if (executable !== '/opt/Fate UI/fate-ui' || resources !== '/opt/Fate UI/resources') return false;
  try {
    const list = '/var/lib/dpkg/info/fateui.list';
    for (const file of [executable, list]) {
      const info = lstatSync(file);
      if (realpathSync(file) !== file || !info.isFile() || info.uid !== 0 || (info.mode & 0o022)) return false;
    }
    return realpathSync('/proc/self/exe') === executable && realpathSync(resources) === resources
      && readFileSync(list, 'utf8').split('\n').includes(executable);
  } catch { return false; }
}
