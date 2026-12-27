import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { InstallerError } from './updateStage';

const run = promisify(execFile);

function windowsPowerShell(): string {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !/^[a-z]:\\/iu.test(systemRoot)) throw new Error('A private Windows update stage is unavailable.');
  return path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

const flags = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'];

// Use the actual token and a create-new, delete-on-close access check. NTFS
// permissions cannot be inferred from fs.access(), folder names or a setting.
// Setup also checks the registered target for manual and older-client upgrades.
export async function assertWindowsStage(directory: string, filePath: string, installDirectory = path.dirname(process.execPath)): Promise<boolean> {
  if (!/^[a-z]:\\/iu.test(directory)) throw new Error('A private Windows update stage is unavailable.');
  const script = String.raw`$ErrorActionPreference='Stop'; $env:PSModulePath="$PSHOME\Modules";
    $i=[Security.Principal.WindowsIdentity]::GetCurrent();
    if (!$i.User -or $i.IsSystem -or $i.User.Value -in @('S-1-5-19','S-1-5-20')) { exit 21 }
    $p=[Security.Principal.WindowsPrincipal]::new($i);
    $admin=$p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator);
    $trusted=@($i.User.Value,'S-1-5-18','S-1-5-32-544');
    foreach($path in @($env:FATE_UPDATE_DIR, $env:FATE_UPDATE_FILE, [IO.Path]::GetDirectoryName($env:FATE_UPDATE_DIR))) {
      if ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) { exit 22 }
      $acl=Get-Acl -LiteralPath $path;
      $owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value;
      # Windows can assign elevated creations to BUILTIN\Administrators.
      # A later, unelevated session may reuse that same private download.
      if ($owner -ne $i.User.Value -and $owner -ne 'S-1-5-32-544') { exit 22 }
      $descriptor=[Security.AccessControl.RawSecurityDescriptor]::new($acl.GetSecurityDescriptorBinaryForm(),0);
      if ($null -eq $descriptor.DiscretionaryAcl) { exit 23 }
      foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and ([int64]$rule.FileSystemRights -band 0x500d0156) -and $trusted -notcontains $rule.IdentityReference.Value) { exit 23 }
      }
    }
    if (!$admin) {
      foreach ($dir in @($env:FATE_INSTALL_DIR, [IO.Path]::GetDirectoryName($env:FATE_INSTALL_DIR))) {
        try {
          $name=[IO.Path]::Combine($dir, [IO.Path]::GetRandomFileName());
          $probe=[IO.FileStream]::new($name,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None,1,[IO.FileOptions]::DeleteOnClose);
          $probe.Dispose();
        } catch [UnauthorizedAccessException] {
          [Console]::Out.Write('RUNAS'); exit 0
        } catch [IO.IOException] {
          # Disk/lock errors are not evidence that elevation would help.
        }
      }
    }
    [Console]::Out.Write('PRIVATE')`;
  try {
    const { stdout } = await run(windowsPowerShell(), [...flags, script], {
      timeout: 10000, windowsHide: true,
      env: { ...process.env, FATE_UPDATE_DIR: directory, FATE_UPDATE_FILE: filePath, FATE_INSTALL_DIR: installDirectory },
    });
    if (stdout === 'RUNAS') return true;
    if (stdout !== 'PRIVATE') throw new Error('Windows did not confirm the update folder permissions.');
    return false;
  } catch (error) {
    const code = (error as { code?: string | number }).code;
    if (code === 21) throw new InstallerError('Open Fate UI from your Windows account to run Setup. Windows service accounts cannot install updates.', true, error);
    if (code === 22 || code === 23) throw new InstallerError('Setup needs a private update folder owned by your Windows account. Check its permissions.', false, error);
    throw new InstallerError('Windows could not verify the update folder. Check that Windows PowerShell is available and retry.', true, error);
  }
}

// Keep the verified file open without write/delete sharing while ShellExecute
// (including a possible UAC consent dialog) acquires the image. No renderer
// values, shell command lines, user profiles or inherited working directory.
export async function openWindowsSetup(filePath: string, digest: string, requestElevation: boolean): Promise<void> {
  const script = String.raw`$ErrorActionPreference='Stop'; $env:PSModulePath="$PSHOME\Modules"
    $file=[IO.File]::Open($env:FATE_UPDATE_FILE,'Open','Read','Read')
    try {
      $hash=[Security.Cryptography.SHA256]::Create()
      try { $actual=[BitConverter]::ToString($hash.ComputeHash($file)).Replace('-','') }
      finally { $hash.Dispose() }
      if ($actual -ne $env:FATE_UPDATE_HASH) { exit 24 }
      $setup=[Diagnostics.ProcessStartInfo]::new()
      $setup.FileName=$env:FATE_UPDATE_FILE
      $setup.WorkingDirectory=[Environment]::SystemDirectory
      $setup.UseShellExecute=$true
      if ($env:FATE_UPDATE_UAC -eq '1') {
        $setup.Verb='runas'
        # /D must be the final NSIS option and is not quoted, even with spaces.
        $setup.Arguments='/FATEUPGRADE /D=' + $env:FATE_INSTALL_DIR
      }
      try {
        $started=[Diagnostics.Process]::Start($setup)
        if (!$started) { exit 25 }
        $started.Dispose()
      } catch {
        if ($_.Exception.GetBaseException().NativeErrorCode -eq 1223) { exit 26 }
        throw
      }
      [Console]::Out.Write('STARTED')
    } finally { $file.Dispose() }`;
  try {
    const { stdout } = await run(windowsPowerShell(), [...flags, script], {
      windowsHide: true,
      env: {
        ...process.env, FATE_UPDATE_FILE: filePath, FATE_UPDATE_HASH: digest,
        FATE_UPDATE_UAC: requestElevation ? '1' : '0', FATE_INSTALL_DIR: path.dirname(process.execPath),
      },
    });
    if (stdout !== 'STARTED') throw new Error('Windows did not confirm the launch of Setup.');
  } catch (error) {
    const code = (error as { code?: string | number }).code;
    if (code === 24) throw new InstallerError('The installer changed after download. Check for updates again.', false, error);
    if (code === 26) throw new InstallerError('Windows permission was cancelled. Retry when you’re ready to open Setup.', true, error);
    throw error;
  }
}
