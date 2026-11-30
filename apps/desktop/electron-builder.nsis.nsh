# Per-user only: force the current-user mode so the wizard never offers a per-machine install.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

# The generated uninstaller renames `$INSTDIR` into `$PLUGINSDIR\old-install` on
# updates. `$PLUGINSDIR` is only valid after InitPluginsDir; without it the
# rename fails and the generated script Abort()s, which breaks overwrite installs.
!macro customUnInit
  InitPluginsDir
!macroend

# Replace the generated "remove old files" block: keep the fast atomic rename
# when it works, but degrade to a plain recursive delete instead of aborting the
# update when a file is still busy (e.g. antivirus or a slow file handle).
!macro customRemoveFiles
  ${if} ${isUpdated}
    CreateDirectory "$PLUGINSDIR\old-install"

    Push ""
    Call un.atomicRMDir
    Pop $R0

    ${if} $R0 != 0
      DetailPrint "Old files are busy, falling back to non-atomic removal: $R0"
      SetOutPath $TEMP
      RMDir /r "$INSTDIR"
    ${endif}
  ${else}
    # Move out of $INSTDIR so it can be removed.
    SetOutPath $TEMP
    RMDir /r "$INSTDIR"
  ${endif}
!macroend
