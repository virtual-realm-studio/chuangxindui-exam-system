# 放开屏幕共享与截屏限制 Spec

## Why
考试过程中需要本机使用 QQ 屏幕共享把画面分享给别人看。当前客户端同时做了两层封锁：窗口内容保护使考试窗口从所有捕获画面中消失，屏幕共享权限被一律拒绝，导致共享不可用。本次按需求放开这两项限制，其余安全加固保持不变。

## What Changes
- 放开屏幕共享权限：仅放行 `display-capture` / `screen-capture`，摄像头、麦克风、通知、定位、剪贴板读取等仍全部拒绝。
- `setDisplayMediaRequestHandler` 从“直接拒绝”改为“为应用窗口的请求自动选择屏幕源”，失败时回退拒绝。
- 主窗口与内部弹窗取消内容保护：`setContentProtection(false)`，截屏/录屏/QQ 共享可正常看到画面。
- **不改动** `resources/topmost-guard.ps1`：全屏巡检仍会把 QQ 窗口取消置顶并最小化（用户明确选择不加入白名单）。
- **不改动** 键盘锁定、右键菜单、剪贴板、拖拽、导航/新窗口限制、webview 禁用、远程调试端口策略。
- 改完后重新打包三个产物（全机安装、当前用户安装、免安装 zip），仅做最小验证。

## Impact
- Affected specs: `lockdown-exam-client`（MODIFIED：截屏与屏幕共享两项）
- Affected code: `d:\创新队考试系统\main.js`（`configureSessionPermissions`、主窗口与内部弹窗的 `setContentProtection` 调用）
- 不影响：`preload.js`、`resources/topmost-guard.ps1`、`package.json` 构建配置

## ADDED Requirements

### Requirement: 屏幕共享权限放行
系统 SHALL 仅对来自应用自身窗口的 `display-capture` / `screen-capture` 权限请求返回允许，其余权限类型一律拒绝。

#### Scenario: 页面发起屏幕共享
- **WHEN** 考试页面（主窗口或内部弹窗）调用 `navigator.mediaDevices.getDisplayMedia`
- **THEN** 权限请求被允许，`setDisplayMediaRequestHandler` 回调一个屏幕源，Promise 解析出可用的视频轨

#### Scenario: 页面请求其他权限
- **WHEN** 页面请求摄像头、麦克风、通知、定位、剪贴板读取等
- **THEN** 权限请求被拒绝，`getUserMedia` 以 `NotAllowedError`/`NotFoundError` 拒绝

### Requirement: 截屏放开
系统 SHALL 取消主窗口与内部弹窗的窗口内容保护，使窗口可被系统截屏、录屏与第三方屏幕共享捕获。

#### Scenario: 窗口被捕获
- **WHEN** 使用 QQ 屏幕共享或其他截屏/录屏工具捕获桌面
- **THEN** 考试窗口画面正常出现在捕获结果中，不再是黑块或整体消失

#### Scenario: 内部弹窗被捕获
- **WHEN** 非全屏模式下打开内部 `window.open` 弹窗并被捕获
- **THEN** 该弹窗同样正常显示在捕获结果中

## MODIFIED Requirements

### Requirement: Electron 客户端内必须禁用（截屏 / 权限两项）
原要求：`setContentProtection(true)` 禁用窗口截屏，`setPermissionRequestHandler` 默认全拒。

修改后：
- 截屏保护取消，主窗口与内部弹窗均调用 `setContentProtection(false)`。
- 权限处理器改为白名单策略：仅 `display-capture`、`screen-capture` 放行，且请求方必须是应用自身窗口的 `webContents`；`setDevicePermissionHandler` 保持全部拒绝。

## REMOVED Requirements
### Requirement: 窗口从捕获中排除
**Reason**: 与 QQ 屏幕共享需求直接冲突，用户确认放开截屏。
**Migration**: 如需恢复防截屏，将两处 `setContentProtection(false)` 改回 `true` 即可。
