!include MUI2.nsh
!include x64.nsh
!include nsDialogs.nsh
!include UAC.nsh
!include WordFunc.nsh

!ifndef ZIP_COMPRESSION
  !error "The installer requires one embedded ZIP payload."
!endif
!ifdef APP_64
  !define FATE_ARCH "x64"
  !define FATE_PACKAGE "${APP_64}"
  !define FATE_PACKAGE_SIZE ${APP_64_UNPACKED_SIZE}
!endif
!ifdef APP_ARM64
  !define FATE_ARCH "arm64"
  !define FATE_PACKAGE "${APP_ARM64}"
  !define FATE_PACKAGE_SIZE ${APP_ARM64_UNPACKED_SIZE}
!endif
!ifdef APP_32
  !define FATE_ARCH "ia32"
  !define FATE_PACKAGE "${APP_32}"
  !define FATE_PACKAGE_SIZE ${APP_32_UNPACKED_SIZE}
!endif

!define FATE_TITLE "${PRODUCT_NAME} ${VERSION} (${FATE_ARCH})"
!define FATE_EXE "${PRODUCT_FILENAME}.exe"
!define FATE_UNINSTALLER "Uninstall ${PRODUCT_FILENAME}.exe"
!define FATE_UNINSTALL_ROOT "Software\Microsoft\Windows\CurrentVersion\Uninstall"
!define FATE_INSTALL_PREFIX "Fate-UI-"
!define FATE_UNINSTALL_KEY "${FATE_UNINSTALL_ROOT}\${FATE_INSTALL_PREFIX}${FATE_ARCH}"
!define FATE_LEGACY_KEY "${FATE_UNINSTALL_ROOT}\${APP_GUID}"
!define FATE_SIDE_BY_SIDE_PREFIX "Fate-UI-SideBySide-"
!define FATE_SHORTCUT "$SMPROGRAMS\${PRODUCT_NAME} (${FATE_ARCH}).lnk"
!define FATE_DEFAULT_DIR "$LocalAppData\Programs\${PRODUCT_NAME}"

Name "${FATE_TITLE}"
RequestExecutionLevel user
InstallDir "${FATE_DEFAULT_DIR}"

Var FateAddToPath
Var FatePathCheckbox
Var FateStage
Var FateParent
Var FatePromoted
Var FateInstallSucceeded
Var FateRegistered
Var FateShortcutCreated
Var FateError
Var FateMachineScope
Var FatePreviousKey
Var FatePreviousDirectory
Var FatePreviousVersion
Var FatePreviousSize
Var FatePreviousCli
Var FatePreviousShortcut
Var FateBackup
Var FateShortcutMoved
Var FateRequestedDirectory
Var FateDefaultDirectory
Var FateLockScope
Var FateLockDirectory
Var FateLockKey

!macro FateAcquireMutex
  ${If} $FateMachineScope == 1
    System::Call 'kernel32::CreateMutexW(p 0, i 1, w "Global\${APP_GUID}-SideBySide") p.r1 ?e'
  ${Else}
    System::Call 'kernel32::CreateMutexW(p 0, i 1, w "${APP_GUID}-SideBySide") p.r1 ?e'
  ${EndIf}
  Pop $0
!macroend

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "Setup installs ${FATE_TITLE}. If Fate UI is already installed, Setup upgrades it in the same folder.$\r$\n$\r$\nSave your work and quit Fate UI before continuing."
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_PRE FateSkipUpgradePage
!insertmacro MUI_PAGE_DIRECTORY
Page custom FatePathPage FatePathPageLeave
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TEXT "You can also open Fate UI from the Start menu."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open fateUI"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!define MUI_FINISHPAGE_RUN_FUNCTION FateOpenOnFinish
!define MUI_PAGE_CUSTOMFUNCTION_SHOW FateConfigureFinishPage
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro addLangs

Section "Install" FateInstallSection
  SetErrorLevel 1
  StrCpy $FateError "Choose a new installation folder. Setup will not replace an existing folder or install inside another Fate UI installation."
  System::Call 'kernel32::GetFullPathNameW(w "$INSTDIR", i ${NSIS_MAX_STRLEN}, w .r0, p 0) i.r1'
  ${If} $1 == 0
  ${OrIf} $1 >= ${NSIS_MAX_STRLEN}
    Goto failed
  ${EndIf}
  StrCpy $INSTDIR "$0"
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i.r0'
  ${If} $FatePreviousDirectory == ""
    StrCmp $0 -1 +2
      Goto failed
  ${Else}
    StrCmp $INSTDIR $FatePreviousDirectory 0 failed
    IntOp $0 $0 & 0x410
    StrCmp $0 16 0 failed
  ${EndIf}
  ${GetParent} "$INSTDIR" $FateParent
  StrCmp $FateParent "" failed
  StrCpy $0 "$FateParent"
  ${DoWhile} $0 != ""
    System::Call 'kernel32::GetFileAttributesW(w r0) i.r2'
    ${If} $2 != -1
      IntOp $2 $2 & 0x400
      StrCmp $2 0 +2
        Goto failed
    ${EndIf}
    IfFileExists "$0\${FATE_EXE}" failed
    IfFileExists "$0\${FATE_UNINSTALLER}" failed
    StrCpy $1 "$0"
    ${GetParent} "$1" $0
    ${If} $0 == $1
      ${Break}
    ${EndIf}
  ${Loop}

  StrCpy $FateError "Setup found a conflicting Fate UI registration or Start menu shortcut in this Windows account."
  ${If} $FatePreviousKey != "${FATE_UNINSTALL_KEY}"
    ClearErrors
    EnumRegValue $0 SHCTX "${FATE_UNINSTALL_KEY}" 0
    IfErrors +2
      Goto failed
    IfFileExists "${FATE_SHORTCUT}" failed
  ${EndIf}

  ${If} $FatePreviousDirectory != ""
    StrCpy $FateError "Setup found a previous upgrade backup at $INSTDIR.fate-upgrade-backup. Close Fate UI and recover that backup before retrying Setup."
    System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR.fate-upgrade-backup") i.r0'
    StrCmp $0 -1 +2
      Goto failed
  ${EndIf}

  StrCpy $FateError "Setup could not write the new installation folder. Check its permissions and available disk space."
  ClearErrors
  CreateDirectory "$FateParent"
  IfErrors failed
  GetTempFileName $2 "$FateParent"
  IfErrors failed
  Delete "$2"
  IfErrors failed
  System::Call 'kernel32::CreateDirectoryW(w r2, p 0) i.r0'
  StrCmp $0 0 failed
  StrCpy $FateStage "$2"

  StrCpy $FateError "Setup could not extract or verify the new application files. Check available disk space and try downloading Setup again."
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  SetOverwrite try
  !ifdef COMPRESS
    SetCompress off
  !endif
  ClearErrors
  File /oname=app.zip "${FATE_PACKAGE}"
  IfErrors failed
  !ifdef COMPRESS
    SetCompress "${COMPRESS}"
  !endif
  nsisunz::Unzip "$PLUGINSDIR\app.zip" "$FateStage"
  Pop $0
  ${If} $0 != "success"
    DetailPrint "$0"
    Goto failed
  ${EndIf}
  IfFileExists "$FateStage\${FATE_EXE}" 0 failed
  IfFileExists "$FateStage\fate.cmd" 0 failed
  IfFileExists "$FateStage\resources\app.asar" 0 failed
  IfFileExists "$FateStage\resources\yt-dlp.exe" 0 failed
  ClearErrors
  FileOpen $0 "$FateStage\resources\PRODVER" r
  IfErrors failed
  FileRead $0 $1
  FileClose $0
  StrCmpS $1 "${VERSION}" 0 failed
  ClearErrors
  WriteUninstaller "$FateStage\${FATE_UNINSTALLER}"
  IfErrors failed

  ${If} $FatePreviousDirectory != ""
    StrCpy $FateError "Close Fate UI, then run Setup again. Setup could not open the existing executable for upgrade."
    Call FateWaitForPreviousExe
    IfErrors failed
    StrCpy $FateError "Setup could not verify the registered Fate UI installation at $INSTDIR."
    Call FateVerifyPreviousFiles
    IfErrors failed
    StrCpy $FateError "Setup could not move the previous installation into its temporary backup. Close Fate UI and try again."
    System::Call 'kernel32::MoveFileW(w "$INSTDIR", w "$INSTDIR.fate-upgrade-backup") i.r0'
    StrCmp $0 0 failed
    StrCpy $FateBackup "$INSTDIR.fate-upgrade-backup"
  ${EndIf}

  StrCpy $FateError "Setup could not move the new files into the installation folder."
  System::Call 'kernel32::MoveFileW(w "$FateStage", w "$INSTDIR") i.r0'
  StrCmp $0 0 failed
  StrCpy $FatePromoted 1

  StrCpy $FateError "Setup could not register the new version."
  StrCpy $FateRegistered 1
  ClearErrors
  ${If} $FatePreviousKey != "${FATE_UNINSTALL_KEY}"
    WriteRegStr SHCTX "${FATE_UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
    WriteRegStr SHCTX "${FATE_UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\${FATE_EXE},0"
    WriteRegStr SHCTX "${FATE_UNINSTALL_KEY}" "UninstallString" '$\"$INSTDIR\${FATE_UNINSTALLER}$\"'
    WriteRegStr SHCTX "${FATE_UNINSTALL_KEY}" "QuietUninstallString" '$\"$INSTDIR\${FATE_UNINSTALLER}$\" /S'
    WriteRegDWORD SHCTX "${FATE_UNINSTALL_KEY}" "NoModify" 1
    WriteRegDWORD SHCTX "${FATE_UNINSTALL_KEY}" "NoRepair" 1
    ${If} $FatePreviousCli == 1
      WriteRegDWORD SHCTX "${FATE_UNINSTALL_KEY}" "FateCliPath" 1
    ${EndIf}
  ${EndIf}
  WriteRegStr SHCTX "${FATE_UNINSTALL_KEY}" "DisplayName" "${FATE_TITLE}"
  WriteRegStr SHCTX "${FATE_UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegDWORD SHCTX "${FATE_UNINSTALL_KEY}" "EstimatedSize" ${FATE_PACKAGE_SIZE}
  IfErrors failed
  ${IfNot} ${FileExists} "${FATE_SHORTCUT}"
    SetOutPath "$INSTDIR"
    CreateShortCut "${FATE_SHORTCUT}" "$INSTDIR\${FATE_EXE}"
    IfErrors failed
    StrCpy $FateShortcutCreated 1
  ${EndIf}

  ${If} $FatePreviousKey != ""
  ${AndIf} $FatePreviousKey != "${FATE_UNINSTALL_KEY}"
    StrCpy $FateError "Setup could not retire the previous Fate UI registration."
    ${If} $FatePreviousShortcut != ""
    ${AndIf} ${FileExists} "$FatePreviousShortcut"
      System::Call 'kernel32::GetFileAttributesW(w "$FatePreviousShortcut") i.r0'
      IntOp $0 $0 & 0x410
      StrCmp $0 0 0 failed
      System::Call 'kernel32::MoveFileW(w "$FatePreviousShortcut", w "$FatePreviousShortcut.fate-upgrade-backup") i.r0'
      StrCmp $0 0 failed
      StrCpy $FateShortcutMoved 1
    ${EndIf}
    ClearErrors
    DeleteRegKey SHCTX "$FatePreviousKey"
    IfErrors failed
    ${If} $FatePreviousKey == "${FATE_LEGACY_KEY}"
      DeleteRegKey SHCTX "Software\${APP_GUID}"
    ${EndIf}
  ${EndIf}

  ${If} $FatePreviousDirectory == ""
  ${AndIf} $FateAddToPath == 1
    StrCpy $FateError "Setup could not add the new folder to your PATH without changing existing entries. Retry with the PATH option unchecked."
    SetErrorLevel 3
    Call FateAddUserPath
    IfErrors failed
  ${EndIf}
  ${If} $FateShortcutMoved == 1
    Delete "$FatePreviousShortcut.fate-upgrade-backup"
  ${EndIf}
  ${If} $FateBackup != ""
    SetOutPath "$TEMP"
    ClearErrors
    RMDir /r "$FateBackup"
    ${If} ${Errors}
      DetailPrint "The upgrade is installed. Setup could not fully remove the previous files at $FateBackup."
      MessageBox MB_OK|MB_ICONEXCLAMATION "Fate UI was upgraded. Close any running Fate UI windows, then remove the remaining backup at $FateBackup." /SD IDOK
    ${EndIf}
  ${EndIf}
  StrCpy $FateInstallSucceeded 1
  SetErrorLevel 0
  Goto done

  failed:
    SetOutPath "$TEMP"
    ${If} $FateShortcutCreated == 1
      Delete "${FATE_SHORTCUT}"
    ${EndIf}
    ${If} $FateRegistered == 1
      ${If} $FatePreviousKey == "${FATE_UNINSTALL_KEY}"
        WriteRegStr SHCTX "${FATE_UNINSTALL_KEY}" "DisplayVersion" "$FatePreviousVersion"
        WriteRegStr SHCTX "${FATE_UNINSTALL_KEY}" "DisplayName" "${PRODUCT_NAME} $FatePreviousVersion (${FATE_ARCH})"
        WriteRegDWORD SHCTX "${FATE_UNINSTALL_KEY}" "EstimatedSize" $FatePreviousSize
      ${Else}
        DeleteRegKey SHCTX "${FATE_UNINSTALL_KEY}"
      ${EndIf}
    ${EndIf}
    ${If} $FateShortcutMoved == 1
      System::Call 'kernel32::MoveFileW(w "$FatePreviousShortcut.fate-upgrade-backup", w "$FatePreviousShortcut") i.r0'
      ${If} $0 == 0
        StrCpy $FateError "$FateError$\r$\nSetup could not restore the previous Start menu shortcut."
      ${EndIf}
    ${EndIf}
    ${If} $FatePromoted == 1
      System::Call 'kernel32::MoveFileW(w "$INSTDIR", w "$FateStage") i.r0'
      ${If} $0 == 0
      ${AndIf} $FateBackup == ""
        RMDir /r "$INSTDIR"
      ${EndIf}
    ${EndIf}
    ${If} $FateBackup != ""
      System::Call 'kernel32::MoveFileW(w "$FateBackup", w "$INSTDIR") i.r0'
      ${If} $0 == 0
        StrCpy $FateError "$FateError$\r$\nThe previous files are at $FateBackup. Close Fate UI and restore that folder before retrying Setup."
      ${EndIf}
    ${EndIf}
    ${If} $FateStage != ""
      RMDir /r "$FateStage"
    ${EndIf}
    DetailPrint "$FateError"
    MessageBox MB_OK|MB_ICONSTOP "$FateError" /SD IDOK
    Abort
  done:
SectionEnd

Function .onInit
  SetShellVarContext current
  !ifdef APP_ARM64
    ${IfNot} ${IsNativeARM64}
      MessageBox MB_OK|MB_ICONSTOP "This installer requires Windows on ARM64." /SD IDOK
      SetErrorLevel 1
      Quit
    ${EndIf}
  !endif
  !ifdef APP_64
    ${IfNot} ${RunningX64}
      MessageBox MB_OK|MB_ICONSTOP "This installer requires 64-bit Windows." /SD IDOK
      SetErrorLevel 1
      Quit
    ${EndIf}
  !endif
  ${If} ${RunningX64}
    SetRegView 64
  ${EndIf}
  StrCpy $FateRequestedDirectory $INSTDIR
  StrCpy $FateDefaultDirectory "${FATE_DEFAULT_DIR}"
  Call FateFindPreviousInstall
  Call FateRequireUpgradeAccess

  StrCpy $FateAddToPath 1
  ${GetParameters} $R0
  ; RunAs can select another administrator's HKCU. An in-app upgrade
  ; must never become a fresh install or target that account's other copy.
  ${GetOptions} $R0 "/FATEUPGRADE" $R1
  ${IfNot} ${Errors}
    ${If} $FatePreviousDirectory == ""
    ${OrIf} $FatePreviousDirectory != $FateRequestedDirectory
      MessageBox MB_OK|MB_ICONSTOP "Setup could not verify this upgrade for the selected Windows account. Use the account that installed Fate UI." /SD IDOK
      SetErrorLevel 1
      Quit
    ${EndIf}
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/NOCLI" $R1
  ${IfNot} ${Errors}
    StrCpy $FateAddToPath 0
  ${EndIf}
  SectionSetSize ${FateInstallSection} ${FATE_PACKAGE_SIZE}
  !insertmacro FateAcquireMutex
  ${If} $1 == 0
  ${OrIf} $0 == 183
    MessageBox MB_OK|MB_ICONSTOP "Another Fate UI setup or uninstall is already running." /SD IDOK
    SetErrorLevel 1
    Quit
  ${EndIf}
  StrCpy $FateLockScope $FateMachineScope
  StrCpy $FateLockDirectory $FatePreviousDirectory
  StrCpy $FateLockKey $FatePreviousKey
  Call FateFindPreviousInstall
  ${If} $FateLockScope != $FateMachineScope
  ${OrIf} $FateLockDirectory != $FatePreviousDirectory
  ${OrIf} $FateLockKey != $FatePreviousKey
    MessageBox MB_OK|MB_ICONSTOP "The existing Fate UI installation changed while Setup started. Run Setup again." /SD IDOK
    SetErrorLevel 1
    Quit
  ${EndIf}
FunctionEnd

Function FateConfigureFinishPage
  ${If} $mui.FinishPage.Run == ""
    Return
  ${EndIf}
  ${If} $FateInstallSucceeded == 1
    ${If} ${UAC_IsInnerInstance}
      Return
    ${EndIf}
    !insertmacro UAC_GetIntegrityLevel $0
    ${If} $0 >= 0x2000
    ${AndIf} $0 < 0x3000
      Return
    ${EndIf}
  ${EndIf}
  ShowWindow $mui.FinishPage.Run ${SW_HIDE}
  ${NSD_SetFocus} $mui.Button.Next
FunctionEnd

Function FateOpenOnFinish
  ${If} ${Silent}
  ${OrIf} $FateInstallSucceeded != 1
    Return
  ${EndIf}
  ${If} ${UAC_IsInnerInstance}
    !insertmacro UAC_AsUser_Call Function FateLaunchInstalledApp ${UAC_SYNCINSTDIR}
  ${Else}
    Call FateLaunchInstalledApp
  ${EndIf}
FunctionEnd

Function FateLaunchInstalledApp
  !insertmacro UAC_GetIntegrityLevel $0
  ${If} $0 < 0x2000
  ${OrIf} $0 >= 0x3000
    Return
  ${EndIf}
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i.r0'
  IntOp $0 $0 & 0x410
  StrCmp $0 16 0 done
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\${FATE_EXE}") i.r0'
  IntOp $0 $0 & 0x410
  StrCmp $0 0 0 done
  SetOutPath "$INSTDIR"
  Exec '$\"$INSTDIR\${FATE_EXE}$\"'
  done:
FunctionEnd

Function FateSkipUpgradePage
  ${If} $FatePreviousDirectory != ""
    Abort
  ${EndIf}
FunctionEnd

Function FateFindPreviousInstall
  SetShellVarContext current
  StrCpy $FatePreviousKey ""
  StrCpy $FatePreviousDirectory ""
  StrCpy $FatePreviousVersion ""
  StrCpy $FatePreviousSize ""
  StrCpy $FatePreviousCli ""
  StrCpy $FatePreviousShortcut ""
  StrCpy $FateMachineScope 0
  StrCpy $R7 0
  Call FateScanRegistrations

  SetShellVarContext all
  StrCpy $R7 1
  Call FateScanRegistrations
  ${If} $FatePreviousDirectory != ""
    System::Call 'kernel32::GetFileAttributesW(w "$FatePreviousDirectory.fate-upgrade-backup") i.r0'
    ${If} $0 != -1
      MessageBox MB_OK|MB_ICONSTOP "Setup found a previous upgrade backup at $FatePreviousDirectory.fate-upgrade-backup. Close Fate UI and recover that backup before retrying Setup." /SD IDOK
      SetErrorLevel 1
      Quit
    ${EndIf}
  ${EndIf}
  ${If} $FateMachineScope == 0
    SetShellVarContext current
  ${Else}
    ${IfNot} ${FileExists} "$FatePreviousDirectory\${FATE_EXE}"
    ${OrIf} $FatePreviousDirectory != "$PROGRAMFILES64\${PRODUCT_FILENAME}"
      MessageBox MB_OK|MB_ICONSTOP "Setup cannot safely upgrade this all-users installation. Remove it through Installed Apps before installing Fate UI." /SD IDOK
      SetErrorLevel 1
      Quit
    ${EndIf}
  ${EndIf}

  StrCpy $INSTDIR $FateRequestedDirectory
  ${If} $FatePreviousDirectory != ""
    ${If} $INSTDIR != $FateDefaultDirectory
    ${AndIf} $INSTDIR != $FatePreviousDirectory
      MessageBox MB_OK|MB_ICONSTOP "Setup upgrades Fate UI in its existing folder. Use $FatePreviousDirectory or omit /D." /SD IDOK
      SetErrorLevel 1
      Quit
    ${EndIf}
    StrCpy $INSTDIR $FatePreviousDirectory
  ${EndIf}
FunctionEnd

Function FateRequireUpgradeAccess
  ; A UAC credential prompt can switch HKCU. Only use the elevated process's
  ; independently discovered registration, and never fall back to a new install.
  ${If} ${UAC_IsInnerInstance}
    !insertmacro UAC_AsUser_GetGlobal $0 $FatePreviousDirectory
    !insertmacro UAC_AsUser_GetGlobal $1 $FateMachineScope
    !insertmacro UAC_AsUser_GetGlobal $2 $FatePreviousKey
    ${If} $FatePreviousDirectory == ""
    ${OrIf} $0 != $FatePreviousDirectory
    ${OrIf} $1 != $FateMachineScope
    ${OrIf} $2 != $FatePreviousKey
      MessageBox MB_OK|MB_ICONSTOP "Setup cannot find the same Fate UI installation under this account. Use the Windows account that installed Fate UI." /SD IDOK
      SetErrorLevel 1
      Quit
    ${EndIf}
  ${EndIf}
  ${If} $FatePreviousDirectory == ""
    Return
  ${EndIf}

  ; Staging needs FILE_ADD_FILE and FILE_ADD_SUBDIRECTORY on the parent.
  ; Check write access inside the folder and DELETE for renaming.
  ${If} $FateMachineScope == 0
    ${GetParent} "$FatePreviousDirectory" $0
    System::Call 'kernel32::CreateFileW(w r0, i 0x6, i 7, p 0, i 3, i 0x02200000, p 0) p.r1 ?e'
    Pop $2
    ${If} $1 != -1
      System::Call 'kernel32::CloseHandle(p r1)'
      System::Call 'kernel32::CreateFileW(w "$FatePreviousDirectory", i 0x10002, i 7, p 0, i 3, i 0x02200000, p 0) p.r1 ?e'
      Pop $2
      ${If} $1 != -1
        System::Call 'kernel32::CloseHandle(p r1)'
        Return
      ${EndIf}
    ${EndIf}
    ; Only access denial or a missing privilege warrants a prompt. Let Setup
    ; report other errors (including sharing violations) in the usual way.
    ${If} $2 != 5
    ${AndIf} $2 != 1314
      Return
    ${EndIf}
  ${EndIf}
  ; UAC_IsAdmin can report true for a restricted token on a machine with
  ; UAC disabled. Check effective Administrators membership as Windows does
  ; for the directory access check, including deny-only group membership.
  System::Call 'advapi32::ConvertStringSidToSidW(w "S-1-5-32-544", *p .r0) i.r1'
  ${If} $1 == 0
    Goto membershipError
  ${EndIf}
  System::Call 'advapi32::CheckTokenMembership(p 0, p r0, *i .r1) i.r2'
  System::Call 'kernel32::LocalFree(p r0)'
  ${If} $2 == 0
    Goto membershipError
  ${EndIf}
  ${If} $1 != 0
    Return
  ${EndIf}
  ; Do this before taking the mutex or creating any staging files. The child
  ; repeats all registration, path, tree and version checks under its own token.
  ${IfNot} ${UAC_IsInnerInstance}
    ${If} ${Silent}
      SetErrorLevel 740
      Quit
    ${EndIf}
    !insertmacro UAC_RunElevated
    ${If} $0 == 0
    ${AndIf} $1 == 1
      SetErrorLevel $2
      Quit
    ${EndIf}
    ${If} $0 == 1223
      SetErrorLevel 1223
      Quit
    ${EndIf}
  ${EndIf}
  membershipError:
  MessageBox MB_OK|MB_ICONSTOP "Windows needs administrator permission to upgrade Fate UI in $FatePreviousDirectory. Run Setup again to retry." /SD IDOK
  SetErrorLevel 1
  Quit
FunctionEnd

Function FateScanRegistrations
  StrCpy $R0 "${FATE_UNINSTALL_KEY}"
  Call FateSelectRegistration
  StrCpy $R0 "${FATE_LEGACY_KEY}"
  Call FateSelectRegistration
  StrCpy $R4 0
  ${Do}
    ClearErrors
    EnumRegKey $R5 SHCTX "${FATE_UNINSTALL_ROOT}" $R4
    ${If} ${Errors}
    ${OrIf} $R5 == ""
      ${Break}
    ${EndIf}
    IntOp $R4 $R4 + 1
    ${If} $R5 != "${FATE_INSTALL_PREFIX}${FATE_ARCH}"
      ${If} $R5 == "${FATE_INSTALL_PREFIX}x64"
      ${OrIf} $R5 == "${FATE_INSTALL_PREFIX}arm64"
      ${OrIf} $R5 == "${FATE_INSTALL_PREFIX}ia32"
        MessageBox MB_OK|MB_ICONSTOP "Setup found a different architecture of Fate UI already installed. Use the installer matching that copy." /SD IDOK
        SetErrorLevel 1
        Quit
      ${EndIf}
    ${EndIf}
    StrLen $0 "${FATE_SIDE_BY_SIDE_PREFIX}"
    StrCpy $1 $R5 $0
    ${If} $1 == "${FATE_SIDE_BY_SIDE_PREFIX}"
      StrCpy $R0 "${FATE_UNINSTALL_ROOT}\$R5"
      Call FateSelectRegistration
    ${EndIf}
  ${Loop}
FunctionEnd

Function FateSelectRegistration
  ClearErrors
  EnumRegValue $0 SHCTX "$R0" 0
  IfErrors done
  ${If} $FatePreviousKey != ""
    MessageBox MB_OK|MB_ICONSTOP "Setup found more than one registered Fate UI installation. Remove the extra copies through Installed Apps, then run Setup again." /SD IDOK
    SetErrorLevel 1
    Quit
  ${EndIf}

  StrCpy $FatePreviousKey $R0
  StrCpy $FateMachineScope $R7
  ReadRegStr $FatePreviousVersion SHCTX "$R0" "DisplayVersion"
  ReadRegDWORD $FatePreviousSize SHCTX "$R0" "EstimatedSize"
  ReadRegDWORD $FatePreviousCli SHCTX "$R0" "FateCliPath"
  ${If} $R0 == "${FATE_LEGACY_KEY}"
    ReadRegStr $FatePreviousDirectory SHCTX "Software\${APP_GUID}" "InstallLocation"
    ${If} $FateMachineScope == 0
    ${AndIf} $FatePreviousDirectory != "$LocalAppData\Programs\${PRODUCT_FILENAME}"
      MessageBox MB_OK|MB_ICONSTOP "Setup cannot safely upgrade this older custom installation. Move any personal files out of its app folder, then remove Fate UI through Installed Apps before retrying Setup." /SD IDOK
      SetErrorLevel 1
      Quit
    ${EndIf}
    ReadRegStr $FatePreviousCli SHCTX "Software\${APP_GUID}" "FateCliPath"
    StrCpy $FatePreviousShortcut "$SMPROGRAMS\${PRODUCT_NAME}.lnk"
    ${If} $FateMachineScope == 1
      StrCpy $1 ' /allusers'
    ${Else}
      StrCpy $1 ' /currentuser'
    ${EndIf}
  ${Else}
    ReadRegStr $FatePreviousDirectory SHCTX "$R0" "InstallLocation"
    StrCpy $1 ""
  ${EndIf}
  ReadRegStr $0 SHCTX "$R0" "UninstallString"
  StrCmp $FatePreviousDirectory "" invalid
  StrCmp $0 '$\"$FatePreviousDirectory\${FATE_UNINSTALLER}$\"$1' 0 invalid

  ${If} $R0 != "${FATE_LEGACY_KEY}"
  ${AndIf} $R0 != "${FATE_UNINSTALL_KEY}"
    StrCmp $R0 "${FATE_UNINSTALL_ROOT}\${FATE_SIDE_BY_SIDE_PREFIX}$FatePreviousVersion-${FATE_ARCH}" 0 invalid
    StrCpy $FatePreviousShortcut "$SMPROGRAMS\${PRODUCT_NAME} $FatePreviousVersion (${FATE_ARCH}).lnk"
  ${EndIf}

  StrCpy $0 "$FatePreviousVersion"
  Call FateVersionCore
  IfErrors invalid
  StrCpy $R1 $1
  StrCpy $R2 $0
  StrCpy $0 "${VERSION}"
  Call FateVersionCore
  IfErrors invalid
  StrCpy $R3 $1
  ${VersionCompare} $R2 $0 $1
  ${If} $1 == 1
    Goto downgrade
  ${EndIf}
  ${If} $1 == 0
    Call FateComparePrerelease
    IfErrors downgrade
  ${EndIf}

  Goto done
  invalid:
    MessageBox MB_OK|MB_ICONSTOP "Setup could not verify the registered Fate UI installation. Open Installed Apps to check its version and installation scope." /SD IDOK
    SetErrorLevel 1
    Quit
  downgrade:
    MessageBox MB_OK|MB_ICONSTOP "Setup cannot replace Fate UI $FatePreviousVersion with ${VERSION}. Use the same version or a newer release." /SD IDOK
    SetErrorLevel 1
    Quit
  done:
FunctionEnd

Function FateVersionCore
  StrLen $1 $0
  ${If} $1 < 5
  ${OrIf} $1 > 128
    SetErrors
    Return
  ${EndIf}
  StrCpy $1 0
  StrCpy $2 0
  ${Do}
    StrCpy $3 $0 1 $1
    ${If} $3 == ""
    ${OrIf} $3 == "-"
    ${OrIf} $3 == "+"
      ${Break}
    ${EndIf}
    ${If} $3 == "."
      IntOp $2 $2 + 1
    ${Else}
      ${StrStr} $4 "0123456789" $3
      ${If} $4 == ""
        SetErrors
        Return
      ${EndIf}
    ${EndIf}
    IntOp $1 $1 + 1
  ${Loop}
  ${If} $2 != 2
    SetErrors
    Return
  ${EndIf}
  StrCpy $5 $1
  ${Do}
    StrCpy $3 $0 1 $5
    ${If} $3 == ""
      ${Break}
    ${EndIf}
    ${StrStr} $4 "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-.+" $3
    ${If} $4 == ""
      SetErrors
      Return
    ${EndIf}
    IntOp $5 $5 + 1
  ${Loop}
  StrCpy $5 $0 "" $1
  StrCpy $0 $0 $1
  ${StrStr} $4 $0 ".."
  StrCpy $2 $0 1
  StrCpy $3 $0 1 -1
  ${If} $4 != ""
  ${OrIf} $2 == "."
  ${OrIf} $3 == "."
    SetErrors
    Return
  ${EndIf}
  StrCpy $1 ""
  StrCpy $2 $5 1
  ${If} $2 == "-"
    StrCpy $5 $5 "" 1
    ${StrStr} $3 $5 "+"
    StrLen $2 $5
    StrLen $3 $3
    IntOp $2 $2 - $3
    StrCpy $1 $5 $2
    ${If} $1 == ""
      SetErrors
      Return
    ${EndIf}
  ${EndIf}
  ClearErrors
FunctionEnd

Function FateComparePrerelease
  ${If} $R3 == ""
    Goto accepted
  ${EndIf}
  ${If} $R1 == ""
    Goto rejected
  ${EndIf}
  ${Do}
    ${If} $R1 == ""
      Goto accepted
    ${EndIf}
    ${If} $R3 == ""
      Goto rejected
    ${EndIf}
    StrCpy $6 $R1
    Call FateShiftVersionIdentifier
    StrCpy $R1 $6
    StrCpy $R8 $7
    StrCpy $R9 $8
    StrCpy $6 $R3
    Call FateShiftVersionIdentifier
    StrCpy $R3 $6
    ${If} $R9 != $8
      ${If} $R9 == 1
        Goto accepted
      ${EndIf}
      Goto rejected
    ${EndIf}
    ${If} $R9 == 1
      StrLen $0 $R8
      StrLen $1 $7
      ${If} $0 < $1
        Goto accepted
      ${EndIf}
      ${If} $0 > $1
        Goto rejected
      ${EndIf}
    ${EndIf}
    System::Call 'kernel32::CompareStringOrdinal(w "$R8", i -1, w r7, i -1, i 0) i.r0'
    ${If} $0 == 1
      Goto accepted
    ${EndIf}
    ${If} $0 != 2
      Goto rejected
    ${EndIf}
  ${Loop}
  accepted:
    ClearErrors
    Return
  rejected:
    SetErrors
FunctionEnd

Function FateShiftVersionIdentifier
  StrCpy $8 1
  StrCpy $9 0
  ${Do}
    StrCpy $2 $6 1 $9
    ${If} $2 == ""
    ${OrIf} $2 == "."
      ${Break}
    ${EndIf}
    ${StrStr} $3 "0123456789" $2
    ${If} $3 == ""
      StrCpy $8 0
    ${EndIf}
    IntOp $9 $9 + 1
  ${Loop}
  StrCpy $7 $6 $9
  IntOp $9 $9 + 1
  StrCpy $6 $6 "" $9
FunctionEnd

Function FateVerifyPreviousFiles
  Push "$INSTDIR"
  Call FateCheckTree
  IfErrors failed
  IfFileExists "$INSTDIR\${FATE_EXE}" 0 failed
  IfFileExists "$INSTDIR\${FATE_UNINSTALLER}" 0 failed
  IfFileExists "$INSTDIR\fate.cmd" 0 failed
  IfFileExists "$INSTDIR\resources\app.asar" 0 failed
  ClearErrors
  FileOpen $0 "$INSTDIR\resources\PRODVER" r
  IfErrors failed
  FileRead $0 $1
  FileClose $0
  StrCmpS $1 $FatePreviousVersion 0 failed
  ClearErrors
  Return
  failed:
    SetErrors
FunctionEnd

!macro FateWaitForExe scope attempts
Function ${scope}FateWaitForPreviousExe
  StrCpy $R0 ${attempts}
  retry:
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\${FATE_EXE}", i 0x40000000, i 0, p 0, i 3, i 0x80, p 0) p.r0 ?e'
    Pop $1
    ${If} $0 == -1
      ${If} $1 != 32
      ${AndIf} $1 != 33
        SetErrors
        Return
      ${EndIf}
      IntOp $R0 $R0 - 1
      ${If} $R0 == 0
        SetErrors
        Return
      ${EndIf}
      Sleep 250
      Goto retry
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r0)'
    ClearErrors
FunctionEnd
!macroend

!insertmacro FateWaitForExe "" 40
; A shared image can remain locked for more than five seconds after shutdown.
; Only sharing and lock violations retry. A busy app stays fully installed.
!insertmacro FateWaitForExe "un." 60

!macro FateTreeCheck scope
Function ${scope}FateCheckTree
  Exch $R0
  Push $R1
  Push $R2
  Push $R3
  System::Call 'kernel32::GetFileAttributesW(w r10) i.r11'
  StrCmp $R1 -1 failed
  IntOp $R2 $R1 & 0x400
  StrCmp $R2 0 0 failed
  IntOp $R2 $R1 & 0x10
  StrCmp $R2 0 passed
  ClearErrors
  FindFirst $R1 $R2 "$R0\*"
  IfErrors failed
  ${Do}
    ${If} $R2 != "."
    ${AndIf} $R2 != ".."
      StrLen $R3 $R0
      StrLen $R4 $R2
      IntOp $R3 $R3 + $R4
      IntOp $R3 $R3 + 1
      ${If} $R3 >= ${NSIS_MAX_STRLEN}
        Goto close_failed
      ${EndIf}
      Push "$R0\$R2"
      Call ${scope}FateCheckTree
      IfErrors close_failed
    ${EndIf}
    FindNext $R1 $R2
    IfErrors +2
      ${Continue}
    ${Break}
  ${Loop}
  FindClose $R1
  passed:
    ClearErrors
    Goto done
  close_failed:
    FindClose $R1
  failed:
    SetErrors
  done:
    Pop $R3
    Pop $R2
    Pop $R1
    Pop $R0
FunctionEnd
!macroend

!insertmacro FateTreeCheck ""
!insertmacro FateTreeCheck "un."

Function FatePathPage
  Call FateSkipUpgradePage
  !insertmacro MUI_HEADER_TEXT "Command-line launcher" "Make the fate command available in new terminals."
  nsDialogs::Create 1018
  Pop $0
  StrCmp $0 error 0 +2
    Abort
  ${NSD_CreateCheckbox} 0 0 100% 20u "Add Fate UI to my PATH"
  Pop $FatePathCheckbox
  ${NSD_SetState} $FatePathCheckbox $FateAddToPath
  ${NSD_CreateLabel} 0 30u 100% 48u "This makes the fate command available in new terminals."
  Pop $0
  nsDialogs::Show
FunctionEnd

Function FatePathPageLeave
  ${NSD_GetState} $FatePathCheckbox $FateAddToPath
FunctionEnd

Function FateAddUserPath
  !insertmacro FateReadPath
  ${If} $3 != 0
    SetErrors
    Return
  ${EndIf}
  ${StrStr} $3 "$INSTDIR" ";"
  ${If} $3 != ""
    SetErrors
    Return
  ${EndIf}
  ${If} $1 == 2
    ${StrStr} $3 "$INSTDIR" "%"
    ${If} $3 != ""
      SetErrors
      Return
    ${EndIf}
  ${EndIf}
  ${StrStr} $3 ";$0;" ";$INSTDIR;"
  ${If} $3 != ""
    ClearErrors
    Return
  ${EndIf}
  StrLen $3 "$INSTDIR"
  IntOp $3 $3 + $2
  IntOp $3 $3 + 1
  ${If} $3 > ${FATE_PATH_LIMIT}
    SetErrors
    Return
  ${EndIf}
  ClearErrors
  WriteRegDWORD SHCTX "${FATE_UNINSTALL_KEY}" "FateCliPath" 1
  ${If} ${Errors}
    Return
  ${EndIf}
  ${If} $0 == ""
    StrCpy $0 "$INSTDIR"
  ${Else}
    StrCpy $0 "$INSTDIR;$0"
  ${EndIf}
  !insertmacro FateWritePath
  ${IfNot} ${Errors}
    !insertmacro FateNotifyEnvironment
    ClearErrors
  ${EndIf}
FunctionEnd

Function un.onInit
  SetShellVarContext current
  StrCpy $FateMachineScope 0
  ${If} ${RunningX64}
    SetRegView 64
  ${EndIf}
  ReadRegStr $0 HKCU "${FATE_UNINSTALL_KEY}" "InstallLocation"
  ${If} $0 != $INSTDIR
    ReadRegStr $0 HKLM "${FATE_UNINSTALL_KEY}" "InstallLocation"
    ${If} $0 != $INSTDIR
    ${OrIf} $INSTDIR != "$PROGRAMFILES64\${PRODUCT_FILENAME}"
      MessageBox MB_OK|MB_ICONSTOP "This uninstaller is not registered for this folder and Windows account." /SD IDOK
      SetErrorLevel 5
      Quit
    ${EndIf}
    ${IfNot} ${UAC_IsAdmin}
      ${IfNot} ${UAC_IsInnerInstance}
        !insertmacro UAC_RunElevated
        ${If} $0 == 0
        ${AndIf} $1 == 1
          SetErrorLevel $2
          Quit
        ${EndIf}
      ${EndIf}
      MessageBox MB_OK|MB_ICONSTOP "Administrator permission is required to uninstall Fate UI for all users." /SD IDOK
      SetErrorLevel 5
      Quit
    ${EndIf}
    SetShellVarContext all
    StrCpy $FateMachineScope 1
  ${EndIf}
  !insertmacro FateAcquireMutex
  ${If} $1 == 0
  ${OrIf} $0 == 183
    MessageBox MB_OK|MB_ICONSTOP "Another Fate UI setup or uninstall is already running." /SD IDOK
    SetErrorLevel 4
    Quit
  ${EndIf}
  ReadRegStr $0 SHCTX "${FATE_UNINSTALL_KEY}" "InstallLocation"
  ${If} $0 == ""
  ${OrIf} $0 != $INSTDIR
    MessageBox MB_OK|MB_ICONSTOP "This uninstaller is not registered for this folder and Windows account." /SD IDOK
    SetErrorLevel 5
    Quit
  ${EndIf}
FunctionEnd

Function un.FateRemovePath
  !insertmacro FateReadPath
  ${If} $3 != 0
    SetErrors
    Return
  ${EndIf}
  StrCpy $4 ";$0;"
  ${UnStrStr} $5 "$4" ";$INSTDIR;"
  ${If} $5 == ""
    ClearErrors
    Return
  ${EndIf}
  StrLen $6 $4
  StrLen $7 $5
  IntOp $6 $6 - $7
  ${If} $6 == 0
    StrCpy $4 ""
  ${Else}
    StrCpy $4 $4 $6
  ${EndIf}
  StrLen $7 "$INSTDIR"
  IntOp $7 $7 + 1
  StrCpy $5 "$5" "" $7
  StrCpy $0 "$4$5" -1 1
  !insertmacro FateWritePath
  ${IfNot} ${Errors}
    !insertmacro FateNotifyEnvironment
    ClearErrors
  ${EndIf}
FunctionEnd

Section "Uninstall"
  SetOutPath "$TEMP"
  SetErrorLevel 6
  StrCpy $0 "$INSTDIR"
  ${DoWhile} $0 != ""
    System::Call 'kernel32::GetFileAttributesW(w r0) i.r2'
    ${If} $2 != -1
      IntOp $2 $2 & 0x400
      StrCmp $2 0 +2
        Goto un_failed
    ${EndIf}
    StrCpy $1 "$0"
    ${GetParent} "$1" $0
    ${If} $0 == $1
      ${Break}
    ${EndIf}
  ${Loop}
  Push "$INSTDIR"
  Call un.FateCheckTree
  IfErrors un_failed
  SetErrorLevel 7
  ${If} ${FileExists} "$INSTDIR\${FATE_EXE}"
    Call un.FateWaitForPreviousExe
    IfErrors un_failed
  ${EndIf}

  SetErrorLevel 8
  StrCpy $R0 20
  un_remove_files:
    ClearErrors
    RMDir /r "$INSTDIR"
    System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i.r0 ?e'
    Pop $1
    StrCmp $0 -1 0 un_retry_remove
    StrCmp $1 2 un_removed
    StrCmp $1 3 un_removed
  un_retry_remove:
    IntOp $R0 $R0 - 1
    StrCmp $R0 0 un_failed
    Sleep 250
    Goto un_remove_files
  un_removed:
  ReadRegDWORD $0 SHCTX "${FATE_UNINSTALL_KEY}" "FateCliPath"
  ${If} $0 == 1
    Call un.FateRemovePath
    ${If} ${Errors}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Could not remove $INSTDIR from your PATH. You can remove it in Environment Variables." /SD IDOK
    ${EndIf}
  ${EndIf}
  Delete "${FATE_SHORTCUT}"
  DeleteRegKey SHCTX "${FATE_UNINSTALL_KEY}"
  SetErrorLevel 0
  Goto un_done

  un_failed:
    MessageBox MB_OK|MB_ICONSTOP "Fate UI could not be fully removed. Close any running Fate UI windows and try again." /SD IDOK
    Abort
  un_done:
SectionEnd
