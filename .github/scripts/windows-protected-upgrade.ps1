# Run inside the hosted Windows installer smoke, after the regular uninstall.
# /S returns ERROR_ELEVATION_REQUIRED instead of showing an interactive UAC desktop.
param([switch]$Limited)
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
  throw 'This check requires a fresh GitHub-hosted Windows runner.'
}
if ($Limited) {
  try {
    $id = [Security.Principal.WindowsIdentity]::GetCurrent()
    if ([Security.Principal.WindowsPrincipal]::new($id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
      throw 'The permission check requires a non-administrator token.'
    }
    $probe = & $env:FATE_TEST_NODE $env:FATE_TEST_SCRIPT $env:FATE_TEST_MODULE $env:FATE_TEST_FOLDER limited 2>&1
    if ($LASTEXITCODE -ne 0) { throw "Non-elevated update check failed. $probe" }
    $result = Start-Process -FilePath $env:FATE_TEST_SETUP -ArgumentList '/S' -Wait -PassThru
    [IO.File]::WriteAllText($env:FATE_TEST_RESULT, [string]$result.ExitCode)
  } catch {
    [IO.File]::WriteAllText($env:FATE_TEST_RESULT, $_.Exception.Message)
  }
  exit
}

$protectedDirectory = Join-Path $programFiles "Fate UI Test $([guid]::NewGuid().ToString('N'))"
$protectedAsar = Join-Path $protectedDirectory 'resources\app.asar'
$protectedUninstaller = Join-Path $protectedDirectory "Uninstall $executableName.exe"
if (@($protectedDirectory, $installKey, $shortcut, $scratch) | Where-Object { Test-Path -LiteralPath $_ }) {
  throw 'A protected-folder test path already exists.'
}

$null = New-Item -ItemType Directory -Path $scratch
try {
  # With another account's HKCU, an in-app upgrade must never turn into a
  # fresh installation. Exercise that path before the reference is installed.
  $missing = Start-Process -FilePath $installer -ArgumentList '/S', '/FATEUPGRADE', "/D=$protectedDirectory" -Wait -PassThru
  if ($missing.ExitCode -ne 1 -or (Test-Path -LiteralPath $protectedDirectory) -or (Test-Path -LiteralPath $installKey)) {
    throw 'An in-app upgrade continued without its matching registration.'
  }
  $originalSetup = $installer
  $originalVersion = $version
  if ($env:GITHUB_EVENT_NAME -eq 'workflow_dispatch') {
    # Exercise the actual affected beta on manual verification runs only.
    $originalVersion = '3.1.1-beta'
    $originalSetup = Join-Path $scratch 'previous.exe'
    curl.exe --fail --silent --show-error --location --retry 3 --proto '=https' --proto-redir '=https' -o $originalSetup 'https://github.com/Master0fFate/fateUI/releases/download/v3.1.1-beta/Fate-UI-3.1.1-beta-Windows-x64.exe'
    if ($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath $originalSetup).Hash -ne '4a1412a48eabee8fccad157feabbfbeed4ac3657c94e31ef393ad8e63374f668') {
      throw 'The 3.1.1-beta reference installer could not be verified.'
    }
  }
  $install = Start-Process -FilePath $originalSetup -ArgumentList '/S', '/NOCLI', "/D=$protectedDirectory" -Wait -PassThru
  if ($install.ExitCode -ne 0) { throw "Installing in Program Files failed with code $($install.ExitCode)." }
  Assert-Registration $installKey $originalVersion $protectedDirectory
  $before = (Get-FileHash -LiteralPath $protectedAsar).Hash
  $env:FATE_TEST_SETUP = $installer
  $env:FATE_TEST_RESULT = Join-Path $scratch 'limited.txt'
  $env:FATE_TEST_NODE = (Get-Command node.exe).Source
  $env:FATE_TEST_FOLDER = $protectedDirectory
  $env:FATE_TEST_SCRIPT = (Resolve-Path 'tests/updates/smoke-windows-stage.mjs').Path
  pnpm exec vite build --ssr src/main/updates/windowsSetup.ts --outDir "$scratch\module"
  if ($LASTEXITCODE -ne 0) { throw 'Could not build Windows updater check.' }
  $env:FATE_TEST_MODULE = (Resolve-Path "$scratch\module\windowsSetup.js").Path
  & $env:FATE_TEST_NODE $env:FATE_TEST_SCRIPT $env:FATE_TEST_MODULE $env:FATE_TEST_FOLDER admin
  if ($LASTEXITCODE -ne 0) { throw 'Elevated update check failed.' }
  # Basic User runs with administrative rights removed and the same HKCU.
  # This is an access check only. No account or machine policy changes.
  if ($PSCommandPath -match '\s') { throw 'Expected a hosted workspace without spaces.' }
  runas.exe /trustlevel:0x20000 "powershell.exe -NoProfile -NonInteractive -File $PSCommandPath -Limited"
  if ($LASTEXITCODE -ne 0) { throw 'Could not start the limited Windows test.' }
  $deadline = [DateTime]::UtcNow.AddSeconds(90)
  while (-not (Test-Path -LiteralPath $env:FATE_TEST_RESULT)) {
    if ([DateTime]::UtcNow -gt $deadline) { throw 'The limited Windows test did not complete.' }
    Start-Sleep -Milliseconds 250
  }
  $limitedCode = [IO.File]::ReadAllText($env:FATE_TEST_RESULT)
  if ($limitedCode -ne '740') { throw "Expected an elevation request, received '$limitedCode'." }
  Assert-Registration $installKey $originalVersion $protectedDirectory
  if ((Get-FileHash -LiteralPath $protectedAsar).Hash -ne $before -or (Test-Path -LiteralPath "$protectedDirectory.fate-upgrade-backup")) {
    throw 'The limited installer touched the previous installation.'
  }
  Write-Host 'An ordinary token requested UAC for a per-user installation in Program Files and left it untouched.'
  $upgrade = Start-Process -FilePath $installer -ArgumentList '/S', '/FATEUPGRADE', "/D=$protectedDirectory" -Wait -PassThru
  if ($upgrade.ExitCode -ne 0) { throw "Elevated upgrade exited with code $($upgrade.ExitCode)." }
  Assert-Registration $installKey $version $protectedDirectory
  if ((Get-FileHash -LiteralPath $protectedAsar).Hash -ne (Get-FileHash -LiteralPath 'release\win-unpacked\resources\app.asar').Hash) {
    throw 'The upgraded application differs from this build.'
  }
  Write-Host "Elevated per-user upgrade from $originalVersion to $version installed this build in the original Program Files folder."
} finally {
  Remove-Item Env:FATE_TEST_SETUP, Env:FATE_TEST_RESULT, Env:FATE_TEST_NODE, Env:FATE_TEST_FOLDER, Env:FATE_TEST_SCRIPT, Env:FATE_TEST_MODULE -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $protectedUninstaller -PathType Leaf) {
    Invoke-SmokeUninstall $protectedDirectory $scratch
  }
  Remove-Item -LiteralPath $scratch -Recurse -Force
}
