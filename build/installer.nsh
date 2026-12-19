; 安装器与卸载器的自定义页面
; 由 electron-builder 的 NSIS 模板在脚本头部 include

!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"

!ifndef BUILD_UNINSTALLER
  Var createDesktopShortcutChoice
  Var createStartMenuShortcutChoice
  Var desktopShortcutCheckbox
  Var startMenuShortcutCheckbox

  ; 安装器：快捷方式选项默认勾选
  !macro customInit
    StrCpy $createDesktopShortcutChoice "1"
    StrCpy $createStartMenuShortcutChoice "1"
  !macroend

  Function ShortcutOptionsPage
    ; 静默更新不会显示页面，因此这里不额外判断 --updated
    !insertmacro MUI_HEADER_TEXT "选择附加任务" "选择是否创建桌面和开始菜单快捷方式。"

    nsDialogs::Create 1018
    Pop $0
    ${if} $0 == error
      Abort
    ${endif}

    ${NSD_CreateCheckbox} 0 0 100% 12u "创建桌面快捷方式"
    Pop $desktopShortcutCheckbox
    ${if} $createDesktopShortcutChoice == "1"
      ${NSD_Check} $desktopShortcutCheckbox
    ${endif}

    ${NSD_CreateCheckbox} 0 16u 100% 12u "创建开始菜单快捷方式"
    Pop $startMenuShortcutCheckbox
    ${if} $createStartMenuShortcutChoice == "1"
      ${NSD_Check} $startMenuShortcutCheckbox
    ${endif}

    nsDialogs::Show
  FunctionEnd

  Function ShortcutOptionsPageLeave
    ${NSD_GetState} $desktopShortcutCheckbox $0
    StrCpy $createDesktopShortcutChoice "$0"
    ${NSD_GetState} $startMenuShortcutCheckbox $0
    StrCpy $createStartMenuShortcutChoice "$0"
  FunctionEnd

  !macro customPageAfterChangeDir
    Page custom ShortcutOptionsPage ShortcutOptionsPageLeave
  !macroend

  ; electron-builder 会先按配置创建两个快捷方式，这里按用户选择删除未勾选项
  !macro customInstall
    ; 覆盖 electron-builder 默认的 "%1" 打开命令：双击 .cxdprofile 时以 --profile 静默导入
    WriteRegStr SHELL_CONTEXT "Software\Classes\创新队考试配置方案\shell" "" "open"
    WriteRegStr SHELL_CONTEXT "Software\Classes\创新队考试配置方案\shell\open" "" "使用创新队考试系统导入配置方案"
    WriteRegStr SHELL_CONTEXT "Software\Classes\创新队考试配置方案\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --profile "%1"'
    System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'

    ${ifNot} ${Silent}
    ${andIfNot} ${isUpdated}
      ${if} $createDesktopShortcutChoice != "1"
        Delete "$newDesktopLink"
      ${endif}
      ${if} $createStartMenuShortcutChoice != "1"
        Delete "$newStartMenuLink"
        StrCpy $launchLink "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ${endif}
    ${endif}
  !macroend
!endif

!ifdef BUILD_UNINSTALLER
  Var deleteAppDataChoice
  Var deleteAppDataCheckbox

  ; 卸载器：默认勾选同时删除应用数据
  !macro customUnInit
    StrCpy $deleteAppDataChoice "1"
  !macroend

  Function un.DeleteAppDataPage
    !insertmacro MUI_HEADER_TEXT "卸载选项" "选择是否同时删除应用数据。"

    nsDialogs::Create 1018
    Pop $0
    ${if} $0 == error
      Abort
    ${endif}

    ${NSD_CreateCheckbox} 0 0 100% 24u "同时删除应用数据（含考试配置、设置和更新缓存）"
    Pop $deleteAppDataCheckbox
    ${if} $deleteAppDataChoice == "1"
      ${NSD_Check} $deleteAppDataCheckbox
    ${endif}

    ${NSD_CreateLabel} 0 28u 100% 32u "不勾选时保留 %APPDATA%\创新队考试系统 下的考试配置与设置。"
    Pop $0

    nsDialogs::Show
  FunctionEnd

  Function un.DeleteAppDataPageLeave
    ${NSD_GetState} $deleteAppDataCheckbox $0
    StrCpy $deleteAppDataChoice "$0"
  FunctionEnd

  !macro customUnWelcomePage
    UninstPage custom un.DeleteAppDataPage un.DeleteAppDataPageLeave
  !macroend

  ; 升级时旧卸载器会带 --updated 被调用，此时必须保留数据
  !macro customUnInstall
    ${if} $deleteAppDataChoice == "1"
    ${andIfNot} ${isUpdated}
      ${if} $installMode == "all"
        SetShellVarContext current
      ${endif}
      ; Electron userData 使用 main.js 设置的 app.setName()，与 NSIS 的 APP_FILENAME 不同
      RMDir /r "$APPDATA\创新队考试系统"
      RMDir /r "$LOCALAPPDATA\创新队考试系统"
      RMDir /r "$APPDATA\${APP_FILENAME}"
      RMDir /r "$LOCALAPPDATA\${APP_FILENAME}"
      !ifdef APP_PRODUCT_FILENAME
        RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}"
        RMDir /r "$LOCALAPPDATA\${APP_PRODUCT_FILENAME}"
      !endif
      !ifdef APP_PACKAGE_NAME
        RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
        RMDir /r "$LOCALAPPDATA\${APP_PACKAGE_NAME}"
        RMDir /r "$LOCALAPPDATA\${APP_PACKAGE_NAME}-updater"
      !endif
      ${if} $installMode == "all"
        SetShellVarContext all
      ${endif}
    ${endif}
  !macroend
!endif
