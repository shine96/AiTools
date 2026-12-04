; electron-builder 自动包含这个文件（buildResources 目录下的 installer.nsh）
;
; 应用内更新会以 `--updated --force-run /currentuser|/allusers` 运行安装包（不带 /S）：
;   - --updated 跳过选择目录等页面，所以只显示安装进度页；
;   - 下面的 customInstall 在装完后自动关闭安装程序并打开新版本；
;   - customFinishPage 和默认的「完成」页一样，只是更新时跳过它，不需要用户再点「完成」。
; 手动运行安装包（没有 --updated）时，行为和默认安装程序完全一样。

!macro customInstall
  ${if} ${isUpdated}
  ${andIfNot} ${Silent}
    SetAutoClose true
    HideWindow
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "--updated"
  ${endIf}
!macroend

!macro customFinishPage
  Function aitoolsSkipFinishIfUpdated
    ${if} ${isUpdated}
      Abort
    ${endIf}
  FunctionEnd

  !ifndef HIDE_RUN_AFTER_FINISH
    Function StartApp
      ${if} ${isUpdated}
        StrCpy $1 "--updated"
      ${else}
        StrCpy $1 ""
      ${endIf}
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
    FunctionEnd

    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !endif
  !define MUI_PAGE_CUSTOMFUNCTION_PRE aitoolsSkipFinishIfUpdated
  !insertmacro MUI_PAGE_FINISH
!macroend
