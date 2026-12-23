; pdex: per-user Explorer thumbnail handler for PDFs (cover page + pdex badge).
; The DLL is copied to a per-version folder in %LOCALAPPDATA% so Explorer holding it open
; never blocks an update of the app folder.
!define PDEX_THUMB_CLSID "{7B3F2A61-6C1D-4E8B-9A57-3D2E8F1C4B90}"
!define PDEX_THUMB_IID "{e357fccd-a995-4576-b01f-234630154e96}"

!macro customInstall
  StrCpy $R9 "$LOCALAPPDATA\pdex\thumb\${VERSION}"
  CreateDirectory "$R9"
  ClearErrors
  CopyFiles /SILENT "$INSTDIR\resources\pdexthumb.dll" "$R9\pdexthumb.dll"
  IfFileExists "$R9\pdexthumb.dll" 0 pdex_thumb_done
    WriteRegStr HKCU "Software\Classes\CLSID\${PDEX_THUMB_CLSID}" "" "pdex PDF Thumbnail Provider"
    WriteRegStr HKCU "Software\Classes\CLSID\${PDEX_THUMB_CLSID}\InprocServer32" "" "$R9\pdexthumb.dll"
    WriteRegStr HKCU "Software\Classes\CLSID\${PDEX_THUMB_CLSID}\InprocServer32" "ThreadingModel" "Apartment"
    WriteRegStr HKCU "Software\Classes\pdex.pdf\ShellEx\${PDEX_THUMB_IID}" "" "${PDEX_THUMB_CLSID}"
    WriteRegStr HKCU "Software\Classes\Applications\pdex.exe\ShellEx\${PDEX_THUMB_IID}" "" "${PDEX_THUMB_CLSID}"
    WriteRegDWORD HKCU "Software\Classes\pdex.pdf" "Treatment" 0
    ; SHCNE_ASSOCCHANGED: refresh icons/thumbnails
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  pdex_thumb_done:
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey HKCU "Software\Classes\pdex.pdf\ShellEx\${PDEX_THUMB_IID}"
    DeleteRegKey HKCU "Software\Classes\Applications\pdex.exe\ShellEx\${PDEX_THUMB_IID}"
    DeleteRegKey HKCU "Software\Classes\CLSID\${PDEX_THUMB_CLSID}"
    RMDir /r /REBOOTOK "$LOCALAPPDATA\pdex\thumb"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ${endIf}
!macroend
