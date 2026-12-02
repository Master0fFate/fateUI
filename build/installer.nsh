!include LogicLib.nsh
!include FileFunc.nsh
!include StrFunc.nsh
!include WinMessages.nsh

${StrStr}
${UnStrStr}

!define /math FATE_PATH_LIMIT ${NSIS_MAX_STRLEN} - 3

!macro FateReadPath
  StrCpy $0 ""
  IntOp $2 ${NSIS_MAX_STRLEN} * 2
  ${If} $FateMachineScope == 1
    System::Call 'advapi32::RegGetValueW(p 0x80000002, w "SYSTEM\CurrentControlSet\Control\Session Manager\Environment", w "Path", i 0x10000006, *i .r1, w .r0, *i r2) i.r3'
  ${Else}
    System::Call 'advapi32::RegGetValueW(p 0x80000001, w "Environment", w "Path", i 0x10000006, *i .r1, w .r0, *i r2) i.r3'
  ${EndIf}
  ${If} $3 == 2
    StrCpy $0 ""
    StrCpy $1 2
    StrCpy $3 0
  ${EndIf}
  StrLen $2 $0
  ${If} $2 > ${FATE_PATH_LIMIT}
    StrCpy $3 234
  ${EndIf}
!macroend

!macro FateWritePath
  ClearErrors
  ${If} $FateMachineScope == 1
    ${If} $1 == 1
      WriteRegStr HKLM "SYSTEM\CurrentControlSet\Control\Session Manager\Environment" "Path" "$0"
    ${Else}
      WriteRegExpandStr HKLM "SYSTEM\CurrentControlSet\Control\Session Manager\Environment" "Path" "$0"
    ${EndIf}
  ${ElseIf} $1 == 1
    WriteRegStr HKCU "Environment" "Path" "$0"
  ${Else}
    WriteRegExpandStr HKCU "Environment" "Path" "$0"
  ${EndIf}
!macroend

!macro FateNotifyEnvironment
  SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=2000
!macroend
