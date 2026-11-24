# 考试客户端防绕过加固 Spec

## Why
当前客户端已锁定大部分快捷键与调试入口，但仍放行剪贴板与全选、输入框右键菜单，并在全屏考试状态下允许同站 `window.open` 内部弹窗、把外链交给系统浏览器，学生可借此复制题目、带出考试页或打开外部资料。需要按清单统一收紧，使全屏考试期间客户端成为封闭环境。

## What Changes
- **BREAKING** 键盘白名单收缩：移除 Ctrl+X/C/V/A 放行；保留 Alt+F4、F11、F5、Ctrl+R、Ctrl+Space 与普通输入。
- **BREAKING** 右键菜单完全禁用：主窗口与内部弹窗均不再弹出任何菜单，移除输入框内的剪切/复制/粘贴/全选精简菜单。
- **BREAKING** 剪贴板与全选锁定：在快捷键拦截之外，同时禁用 `navigator.clipboard`、`document.execCommand` 的 copy/cut/paste/selectAll，以及页面 copy/cut/paste 事件。
- **BREAKING** 拖拽禁用：阻止向页面拖入文本或文件（文件拖入不触发导航），也阻止从页面拖出内容。
- **BREAKING** 全屏下的新窗口与外链：全屏时拒绝所有 `window.open`，站外链接与站外跳转不再唤起系统浏览器；非全屏保留既有行为（同站 `window.open` 内部弹窗、外链交系统浏览器）。
- 权限默认全拒：`setPermissionRequestHandler` / `setPermissionCheckHandler` / `setDevicePermissionHandler` 全部拒绝，`setDisplayMediaRequestHandler` 取消屏幕共享请求，不弹系统权限提示。
- 截屏保护：主窗口与内部弹窗启用 `setContentProtection(true)`，Windows 10 2004+ 下从系统截屏/录屏 API 中排除。
- webview 禁用：拒绝任何 `<webview>` 挂载。
- 远程调试关闭：生产启动移除 `--remote-debugging-port`，仅当 `EXAM_ALLOW_REMOTE_DEBUG=1` 时保留用于自动化验收。
- 保持不变：开发者工具禁用与菜单移除、F12/Ctrl+Shift+I/J/C 拦截、F5/Ctrl+R 刷新、Alt+F4/F11、同站导航白名单、管理员提权、全屏置顶与 Win 键收回。

## Impact
- Affected specs: build-exam-system-desktop、lock-exam-keyboard、enforce-fullscreen-topmost
- Affected code:
  - `main.js`（白名单、右键菜单、会话权限、截屏保护、webview、全屏窗口/外链策略、远程调试开关）
  - `preload.js`（新增：DOM 层剪贴板与拖拽拦截，主世界注入剪贴板 API 禁用）
  - `package.json`（`build.files` 增加 `preload.js`）
  - `dist/`（重新生成三个发布产物）

## ADDED Requirements

### Requirement: 剪贴板与全选锁定
系统 SHALL 在考试窗口内阻止复制、剪切、粘贴与全选，覆盖 Ctrl+X/C/V/A、Ctrl+Insert、Shift+Insert、右键菜单、页面 `copy/cut/paste` 事件、`navigator.clipboard` 与 `document.execCommand('copy'|'cut'|'paste'|'selectAll')`，同时保持普通文字输入、鼠标选中与输入法正常工作。

#### Scenario: 快捷键复制粘贴
- **WHEN** 窗口聚焦且用户在输入框内按下 Ctrl+X、Ctrl+C 或 Ctrl+V
- **THEN** 剪贴板内容不变，输入框文本不变

#### Scenario: 全选
- **WHEN** 用户按下 Ctrl+A
- **THEN** 页面与输入框均不执行全选

#### Scenario: 页面脚本调用剪贴板
- **WHEN** 页面脚本访问 `navigator.clipboard` 或调用 `document.execCommand('copy')`
- **THEN** 剪贴板 API 不可用，execCommand 返回 false，不写入也不读取剪贴板

#### Scenario: 正常输入不受影响
- **WHEN** 用户键入字符、中文输入、方向键、Tab、Enter、Backspace、Delete
- **THEN** 输入正常，鼠标拖选文本仍可用

### Requirement: 右键菜单完全禁用
系统 SHALL 在考试主窗口与内部弹窗中屏蔽所有右键菜单，包括输入框、文本域与可编辑区域。

#### Scenario: 输入框内右键
- **WHEN** 用户在输入框内点击鼠标右键
- **THEN** 不出现任何菜单

### Requirement: 拖拽禁用
系统 SHALL 阻止拖拽文本或文件进入页面，以及把页面内容拖出；文件拖入不得触发页面导航。

#### Scenario: 拖入文件
- **WHEN** 用户把本地文件拖到考试窗口内松开
- **THEN** 不打开文件、不发生页面跳转、输入框不插入文件名

#### Scenario: 拖入/拖出文本
- **WHEN** 用户在页面内拖动选中的文本，或把页面文本拖出窗口
- **THEN** 拖放被取消，不产生复制或导航

### Requirement: 权限默认全拒
系统 SHALL 拒绝网页的全部权限请求与权限检查，至少覆盖 camera、microphone、notifications、geolocation、clipboard-read、clipboard-sanitized-write、display-capture、midi、hid、serial、usb、bluetooth 等，且不弹出系统权限提示。

#### Scenario: 请求摄像头/麦克风
- **WHEN** 页面调用 `getUserMedia`
- **THEN** Promise 被拒绝，不出现系统授权提示

#### Scenario: 请求屏幕共享
- **WHEN** 页面调用 `getDisplayMedia`
- **THEN** 请求被取消，无法获得屏幕或窗口画面

#### Scenario: 查询权限状态
- **WHEN** 页面调用 `navigator.permissions.query`
- **THEN** 返回 denied

### Requirement: 截屏保护
主窗口与内部弹窗 SHALL 启用内容保护，使窗口在 Windows 10 2004 及以上的系统截屏/录屏 API 中被排除（`GetWindowDisplayAffinity` 为 `WDA_EXCLUDEFROMCAPTURE`）。

#### Scenario: 系统截屏
- **WHEN** 在受支持系统上对考试窗口进行截屏或录屏
- **THEN** 考试窗口内容不出现在截取结果中

### Requirement: webview 禁用
系统 SHALL 拒绝任何 `<webview>` 挂载，网页无法创建内嵌浏览视图。

#### Scenario: 页面创建 webview
- **WHEN** 页面插入 `<webview src="...">`
- **THEN** 不创建内嵌视图，不加载目标页面

### Requirement: 生产关闭远程调试端口
应用 SHALL 在启动初始化阶段移除 `--remote-debugging-port` 开关，使生产运行不暴露调试端口；仅当环境变量 `EXAM_ALLOW_REMOTE_DEBUG=1` 时保留该开关，供自动化验收使用。

#### Scenario: 生产启动
- **WHEN** 未设置测试开关，但启动参数带有 `--remote-debugging-port=9346`
- **THEN** 该端口不监听、无法通过 CDP 连接

#### Scenario: 验收启动
- **WHEN** 设置 `EXAM_ALLOW_REMOTE_DEBUG=1` 并传入调试端口
- **THEN** 端口可正常连接，验收脚本可执行

## MODIFIED Requirements

### Requirement: 键盘白名单
键盘白名单 SHALL 调整为：Alt+F4、F11、F5、Ctrl+R、Ctrl+Space、修饰键本身，以及无 Ctrl/Alt/Win 的普通输入；Ctrl+X/C/V/A、Ctrl+Insert、Shift+Insert 不再放行。窗口失焦时不执行任何拦截。

#### Scenario: 拦截剪贴板快捷键
- **WHEN** 窗口聚焦且用户按下 Ctrl+X/C/V/A
- **THEN** 按键被拦截，页面无对应动作

#### Scenario: 保留既有放行项
- **WHEN** 用户按下 F11、F5、Ctrl+R、Alt+F4 或 Ctrl+Space
- **THEN** 全屏切换、刷新、关闭、输入法切换分别正常执行

### Requirement: 全屏下的新窗口与外链
全屏状态下所有 `window.open` SHALL 被拒绝（含同站页面与 `about:blank`），站外链接与站外跳转 SHALL 被阻止且不打开系统浏览器，应用窗口停留在考试页；非全屏状态下保持既有行为：同站 `window.open` 在程序内以内部弹窗打开，外链用系统浏览器打开。

#### Scenario: 全屏点击外链
- **WHEN** 全屏考试状态下点击站外链接或 `target="_blank"` 链接
- **THEN** 不新建窗口、不打开系统浏览器、当前页面不跳转

#### Scenario: 全屏页面调用 window.open
- **WHEN** 全屏状态下页面脚本调用 `window.open`
- **THEN** 返回空，不产生新窗口

#### Scenario: 非全屏保持旧行为
- **WHEN** 按 F11 退出全屏后点击外链或同站 `window.open`
- **THEN** 外链交系统浏览器打开，同站弹窗在程序内打开

### Requirement: 应用菜单与调试
应用 SHALL 继续隐藏菜单栏、禁用开发者工具并屏蔽右键菜单；本 spec 将“输入框内右键保留剪切/复制/粘贴/全选”替换为“所有右键菜单均禁用”。

#### Scenario: 尝试打开开发者工具
- **WHEN** 用户按下 F12、Ctrl+Shift+I/J/C 或尝试通过菜单打开
- **THEN** 开发者工具不出现

## REMOVED Requirements

### Requirement: 输入框内右键剪贴板菜单
**Reason**: 剪贴板与全选全面禁用，右键菜单不再提供可用入口。
**Migration**: 无需迁移；输入与鼠标选中能力保留。
