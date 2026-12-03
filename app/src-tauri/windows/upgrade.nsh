; Tauri's current-user NSIS uninstall key and default directory use the product
; name, not the bundle identifier. Adopt the registered 0.4.x installation.
!define OLD_PRODUCT "Native ISP Cockpit"
!define OLD_UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\${OLD_PRODUCT}"
Var LegacyInstallDir

!macro NSIS_HOOK_PREINSTALL
  ReadRegStr $LegacyInstallDir HKCU "Software\${MANUFACTURER}\${OLD_PRODUCT}" ""
  ReadRegStr $0 HKCU "${OLD_UNINSTALL}" "MainBinaryName"
  ${If} $LegacyInstallDir != ""
  ${AndIf} $0 == "${MAINBINARYNAME}.exe"
  ${AndIf} ${FileExists} "$LegacyInstallDir\${MAINBINARYNAME}.exe"
    StrCpy $INSTDIR $LegacyInstallDir
    SetOutPath $INSTDIR
  ${Else}
    StrCpy $LegacyInstallDir ""
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $LegacyInstallDir != ""
    !insertmacro ClearpathRenameShortcut "$SMPROGRAMS"
    !insertmacro ClearpathRenameShortcut "$DESKTOP"
    DeleteRegKey HKCU "${OLD_UNINSTALL}"
    DeleteRegKey HKCU "Software\${MANUFACTURER}\${OLD_PRODUCT}"
  ${EndIf}
!macroend

!macro ClearpathRenameShortcut folder
  !insertmacro IsShortcutTarget "${folder}\${OLD_PRODUCT}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  Pop $0
  ${If} $0 = 1
    ${If} ${FileExists} "${folder}\${PRODUCTNAME}.lnk"
      Delete "${folder}\${OLD_PRODUCT}.lnk"
    ${Else}
      Rename "${folder}\${OLD_PRODUCT}.lnk" "${folder}\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${OLD_PRODUCT}"
  ${EndIf}
!macroend
