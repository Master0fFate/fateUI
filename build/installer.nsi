!include MUI2.nsh
!include x64.nsh
!include nsDialogs.nsh

!ifndef ZIP_COMPRESSION
  !error "The side-by-side installer requires one embedded ZIP payload."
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
!define FATE_UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Fate-UI-SideBySide-${VERSION}-${FATE_ARCH}"
!define FATE_SHORTCUT "$SMPROGRAMS\${FATE_TITLE}.lnk"

Name "${FATE_TITLE}"
RequestExecutionLevel user
InstallDir "$LocalAppData\Programs\Fate UI ${VERSION}-${FATE_ARCH}"

Var FateAddToPath
Var FatePathCheckbox
Var FateStage
Var FateParent
Var FatePromoted
Var FateRegistered
Var FateShortcutCreated
Var FateError

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "This installs ${FATE_TITLE} for your Windows account. Existing Fate UI installations and shortcuts will not be removed.$\r$\n$\r$\nYou can keep your current version open while Setup runs."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
Page custom FatePathPage FatePathPageLeave
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TEXT "Close any running Fate UI windows, then open ${FATE_TITLE} from the Start menu. Your previous version is still installed."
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
  StrCmp $0 -1 +2
    Goto failed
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

  StrCpy $FateError "This version of Fate UI already has an Installed apps entry or Start menu shortcut. Uninstall that version before reinstalling it."
  ClearErrors
  EnumRegValue $0 HKCU "${FATE_UNINSTALL_KEY}" 0
  IfErrors +2
    Goto failed
  IfFileExists "${FATE_SHORTCUT}" failed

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

  StrCpy $FateError "Setup could not move the new files into the selected folder. Choose a new folder and try again."
  System::Call 'kernel32::MoveFileW(w "$FateStage", w "$INSTDIR") i.r0'
  StrCmp $0 0 failed
  StrCpy $FateStage ""
  StrCpy $FatePromoted 1

  StrCpy $FateError "Setup could not register the new version for your Windows account."
  StrCpy $FateRegistered 1
  ClearErrors
  WriteRegStr HKCU "${FATE_UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${FATE_UNINSTALL_KEY}" "DisplayName" "${FATE_TITLE}"
  WriteRegStr HKCU "${FATE_UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${FATE_UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\${FATE_EXE},0"
  WriteRegStr HKCU "${FATE_UNINSTALL_KEY}" "UninstallString" '$\"$INSTDIR\${FATE_UNINSTALLER}$\"'
  WriteRegStr HKCU "${FATE_UNINSTALL_KEY}" "QuietUninstallString" '$\"$INSTDIR\${FATE_UNINSTALLER}$\" /S'
  WriteRegDWORD HKCU "${FATE_UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${FATE_UNINSTALL_KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${FATE_UNINSTALL_KEY}" "EstimatedSize" ${FATE_PACKAGE_SIZE}
  IfErrors failed
  SetOutPath "$INSTDIR"
  CreateShortCut "${FATE_SHORTCUT}" "$INSTDIR\${FATE_EXE}"
  IfErrors failed
  StrCpy $FateShortcutCreated 1

  ${If} $FateAddToPath == 1
    StrCpy $FateError "Setup could not add the new folder to your PATH without changing existing entries. Retry with the PATH option unchecked."
    SetErrorLevel 3
    Call FateAddUserPath
    IfErrors failed
  ${EndIf}
  SetErrorLevel 0
  Goto done

  failed:
    SetOutPath "$TEMP"
    ${If} $FateShortcutCreated == 1
      Delete "${FATE_SHORTCUT}"
    ${EndIf}
    ${If} $FateRegistered == 1
      DeleteRegKey HKCU "${FATE_UNINSTALL_KEY}"
    ${EndIf}
    ${If} $FatePromoted == 1
      RMDir /r "$INSTDIR"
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
  StrCpy $FateAddToPath 1
  ${GetParameters} $R0
  ${GetOptions} $R0 "/NOCLI" $R1
  ${IfNot} ${Errors}
    StrCpy $FateAddToPath 0
  ${EndIf}
  SectionSetSize ${FateInstallSection} ${FATE_PACKAGE_SIZE}
  System::Call 'kernel32::CreateMutexW(p 0, i 1, w "${APP_GUID}-SideBySide") p.r1 ?e'
  Pop $0
  ${If} $1 == 0
  ${OrIf} $0 == 183
    MessageBox MB_OK|MB_ICONSTOP "Another Fate UI setup or uninstall is already running." /SD IDOK
    SetErrorLevel 1
    Quit
  ${EndIf}
FunctionEnd

Function FatePathPage
  !insertmacro MUI_HEADER_TEXT "Command-line launcher" "Make the fate command available in new terminals."
  nsDialogs::Create 1018
  Pop $0
  StrCmp $0 error 0 +2
    Abort
  ${NSD_CreateCheckbox} 0 0 100% 20u "Add this version of Fate UI to my PATH"
  Pop $FatePathCheckbox
  ${NSD_SetState} $FatePathCheckbox $FateAddToPath
  ${NSD_CreateLabel} 0 30u 100% 48u "Existing PATH entries stay in place. If an all-users installation provides the command, it may still take precedence."
  Pop $0
  nsDialogs::Show
FunctionEnd

Function FatePathPageLeave
  ${NSD_GetState} $FatePathCheckbox $FateAddToPath
FunctionEnd

Function FateAddUserPath
  !insertmacro FateReadUserPath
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
  WriteRegDWORD HKCU "${FATE_UNINSTALL_KEY}" "FateCliPath" 1
  ${If} ${Errors}
    Return
  ${EndIf}
  ${If} $0 == ""
    StrCpy $0 "$INSTDIR"
  ${Else}
    StrCpy $0 "$INSTDIR;$0"
  ${EndIf}
  !insertmacro FateWriteUserPath
  ${IfNot} ${Errors}
    !insertmacro FateNotifyEnvironment
    ClearErrors
  ${EndIf}
FunctionEnd

Function un.onInit
  SetShellVarContext current
  System::Call 'kernel32::CreateMutexW(p 0, i 1, w "${APP_GUID}-SideBySide") p.r1 ?e'
  Pop $0
  ${If} $1 == 0
  ${OrIf} $0 == 183
    MessageBox MB_OK|MB_ICONSTOP "Another Fate UI setup or uninstall is already running." /SD IDOK
    SetErrorLevel 4
    Quit
  ${EndIf}
  ReadRegStr $0 HKCU "${FATE_UNINSTALL_KEY}" "InstallLocation"
  ${If} $0 == ""
  ${OrIf} $0 != $INSTDIR
    MessageBox MB_OK|MB_ICONSTOP "This uninstaller is not registered for this folder and Windows account." /SD IDOK
    SetErrorLevel 5
    Quit
  ${EndIf}
FunctionEnd

Function un.FateRemoveUserPath
  !insertmacro FateReadUserPath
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
  !insertmacro FateWriteUserPath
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
  SetErrorLevel 7
  StrCpy $R0 20
  un_check_executable:
    ${If} ${FileExists} "$INSTDIR\${FATE_EXE}"
      System::Call 'kernel32::CreateFileW(w "$INSTDIR\${FATE_EXE}", i 0x40000000, i 0, p 0, i 3, i 0x80, p 0) p.r0 ?e'
      Pop $1
      ${If} $0 == -1
        ${If} $1 != 32
        ${AndIf} $1 != 33
          Goto un_failed
        ${EndIf}
        IntOp $R0 $R0 - 1
        StrCmp $R0 0 un_failed
        Sleep 250
        Goto un_check_executable
      ${EndIf}
      System::Call 'kernel32::CloseHandle(p r0)'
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
  ReadRegDWORD $0 HKCU "${FATE_UNINSTALL_KEY}" "FateCliPath"
  ${If} $0 == 1
    Call un.FateRemoveUserPath
    ${If} ${Errors}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Could not remove $INSTDIR from your PATH. You can remove it in Environment Variables." /SD IDOK
    ${EndIf}
  ${EndIf}
  Delete "${FATE_SHORTCUT}"
  DeleteRegKey HKCU "${FATE_UNINSTALL_KEY}"
  SetErrorLevel 0
  Goto un_done

  un_failed:
    MessageBox MB_OK|MB_ICONSTOP "Fate UI could not be fully removed. Close any running Fate UI windows and try again." /SD IDOK
    Abort
  un_done:
SectionEnd
