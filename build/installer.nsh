; AceLearn NSIS customisation.
;
; File associations are *candidates* only: each extension gets an OpenWithProgids value and our ProgID gets the icon
; and open command, but the extension's default ProgID (the value of Software\Classes\.ext) is never written. The
; user keeps their current default app and can choose AceLearn from "Open with".
;
; Uninstall removes only the value and ProgID this installer owns. It never deletes the extension key or touches a
; third-party ProgID, so an existing PDF/Office/Markdown handler stays intact.

!include "${BUILD_RESOURCES_DIR}/nsis-owned-files.nsh"
!ifndef BUILD_UNINSTALLER
  Var AceLearnUpdateDataDir
!endif

!macro customHeader
  !ifdef BUILD_UNINSTALLER
    LangString ACELEARN_REMOVE_FAILED 1033 "An application file is in use. Close all AceLearn instances and try again. Your other files have not been removed."
    LangString ACELEARN_REMOVE_FAILED 2052 "程序文件被占用，请关闭所有 AceLearn 实例后重试。其它文件未被删除。"
  !endif
  !ifndef BUILD_UNINSTALLER
    LangString ACELEARN_UPDATE_TITLE 1033 "Update complete"
    LangString ACELEARN_UPDATE_TITLE 2052 "更新完成"
    LangString ACELEARN_UPDATE_BODY 1033 "AceLearn ${VERSION} has been installed. Your courseware and learning data have been kept. Click Start using to open the updated application."
    LangString ACELEARN_UPDATE_BODY 2052 "AceLearn ${VERSION} 已安装完成，课件与学习数据均已保留。点击“开始使用”打开新版。"
    LangString ACELEARN_START_USING 1033 "Start using"
    LangString ACELEARN_START_USING 2052 "开始使用"
    LangString ACELEARN_MARKER_FAILED 1033 "Unable to finish the installation in this directory. Check its permissions and free disk space, then try again."
    LangString ACELEARN_MARKER_FAILED 2052 "无法完成此目录中的安装。请检查目录权限与剩余磁盘空间后重试。"
  !endif
!macroend

; Don't offer an installation-scope change on an in-app update. Let the standard assistant
; request elevation for an existing machine-wide install, and keep first installs interactive.
!macro customInstallMode
  !ifndef BUILD_UNINSTALLER
    ${If} ${isUpdated}
      ${If} $installMode == "all"
        StrCpy $isForceMachineInstall "1"
      ${Else}
        StrCpy $isForceCurrentInstall "1"
      ${EndIf}
    ${EndIf}
  !endif
!macroend

!macro customInit
  ${If} ${isUpdated}
    ; Node quotes the entire --key=value argument when the value contains spaces.
    ; Read decoded argv tokens, not substrings of the raw command line.
    ReadEnvStr $AceLearnUpdateDataDir "DECKRUSH_UPDATE_DATA_DIR"
    ReadEnvStr $R4 "DECKRUSH_UPDATE_LANGUAGE"
    ${StdUtils.ParameterCnt} $R0
    ${For} $R1 1 $R0
      ${StdUtils.ParameterStr} $R2 $R1
      StrCpy $R3 $R2 27
      ${If} $R3 == "--acelearn-update-data-dir="
        StrCpy $AceLearnUpdateDataDir $R2 "" 27
      ${EndIf}
      StrCpy $R3 $R2 27
      ${If} $R3 == "--acelearn-update-language="
        StrCpy $R4 $R2 "" 27
      ${EndIf}
    ${Next}
    ${If} $R4 == "2052"
    ${OrIf} $R4 == "1033"
      StrCpy $LANGUAGE $R4
    ${EndIf}
  ${EndIf}
!macroend

; Keep the standard installer progress page. The finish page remains open until the user starts the new app.
!macro customFinishPage
  Function AceLearnStartApp
    StrCpy $1 ""
    ${If} ${isUpdated}
      StrCpy $1 "--updated"
      ${If} $AceLearnUpdateDataDir != ""
        StrCpy $1 '$1 --data-dir "$AceLearnUpdateDataDir"'
      ${EndIf}
    ${EndIf}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION AceLearnStartApp
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW AceLearnFinishShow
  !insertmacro MUI_PAGE_FINISH

  Function AceLearnFinishShow
    ${If} ${isUpdated}
    ${AndIfNot} ${RebootFlag}
      SendMessage $mui.FinishPage.Title ${WM_SETTEXT} 0 "STR:$(ACELEARN_UPDATE_TITLE)"
      SendMessage $mui.FinishPage.Text ${WM_SETTEXT} 0 "STR:$(ACELEARN_UPDATE_BODY)"
      SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:$(ACELEARN_START_USING)"
      ${NSD_Check} $mui.FinishPage.Run
      ShowWindow $mui.FinishPage.Run ${SW_HIDE}
    ${EndIf}
  FunctionEnd
!macroend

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
  ; This marker is installed by NSIS only, never embedded in the portable executable.
  ClearErrors
  FileOpen $0 "$INSTDIR\resources\acelearn-nsis" w
  IfErrors acelearn_marker_failed
  FileWrite $0 "AceLearn NSIS"
  FileClose $0
  IfErrors acelearn_marker_failed acelearn_marker_done
  acelearn_marker_failed:
    MessageBox MB_OK|MB_ICONSTOP "$(ACELEARN_MARKER_FAILED)"
    Abort
  acelearn_marker_done:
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
