; AceLearn NSIS customisation.
;
; File associations are *candidates* only: each extension gets an OpenWithProgids value and our ProgID gets the icon
; and open command, but the extension's default ProgID (the value of Software\Classes\.ext) is never written. The
; user keeps their current default app and can choose AceLearn from "Open with".
;
; Uninstall removes only the value and ProgID this installer owns. It never deletes the extension key or touches a
; third-party ProgID, so an existing PDF/Office/Markdown handler stays intact.

!macro ACELEARN_ASSOCIATE EXT PROGID DESCRIPTION
  WriteRegNone SHELL_CONTEXT "Software\Classes\.${EXT}\OpenWithProgids" "${PROGID}"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${PROGID}" "" "${DESCRIPTION}"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${PROGID}\FriendlyTypeName" "" "${DESCRIPTION}"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${PROGID}\DefaultIcon" "" "$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\",0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\${PROGID}\shell\open\command" "" "$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\" $\"%1$\""
!macroend

!macro ACELEARN_UNASSOCIATE EXT PROGID
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.${EXT}\OpenWithProgids" "${PROGID}"
  DeleteRegKey SHELL_CONTEXT "Software\Classes\${PROGID}"
!macroend

!macro customInstall
  !insertmacro ACELEARN_ASSOCIATE "pdf" "AceLearn.Pdf" "AceLearn PDF courseware"
  !insertmacro ACELEARN_ASSOCIATE "pptx" "AceLearn.Pptx" "AceLearn PowerPoint courseware"
  !insertmacro ACELEARN_ASSOCIATE "docx" "AceLearn.Docx" "AceLearn Word courseware"
  !insertmacro ACELEARN_ASSOCIATE "md" "AceLearn.Markdown" "AceLearn Markdown courseware"
  !insertmacro ACELEARN_ASSOCIATE "markdown" "AceLearn.Markdown" "AceLearn Markdown courseware"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro customUnInstall
  !insertmacro ACELEARN_UNASSOCIATE "pdf" "AceLearn.Pdf"
  !insertmacro ACELEARN_UNASSOCIATE "pptx" "AceLearn.Pptx"
  !insertmacro ACELEARN_UNASSOCIATE "docx" "AceLearn.Docx"
  !insertmacro ACELEARN_UNASSOCIATE "md" "AceLearn.Markdown"
  !insertmacro ACELEARN_UNASSOCIATE "markdown" "AceLearn.Markdown"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
