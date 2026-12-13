; 3D Visor PRO installer hooks.
; After installing: the file types chosen before come back (installing over an older version runs its
; uninstall step, which removes them) and project files (.3dvp) open with 3D Visor PRO.
; On uninstall, remove the file associations this viewer created (current user and all users).

!macro NSIS_HOOK_POSTINSTALL
  ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --assoc-restore'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --unregister-all'
  ${EndIf}
!macroend
