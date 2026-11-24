# Tasks

- [x] Task 1: 收紧键盘白名单与右键菜单
  - [x] SubTask 1.1: 在 `main.js` 的 `isAllowedInput` 中移除 Ctrl+X/C/V/A 放行，确保 Ctrl+Insert、Shift+Insert 仍被拦截
  - [x] SubTask 1.2: 删除主窗口输入框右键菜单模板，`context-menu` 事件一律 `preventDefault`
  - [x] SubTask 1.3: 内部弹窗同样完全禁用右键菜单

- [x] Task 2: 新增 `preload.js` 实现 DOM 层剪贴板与拖拽拦截
  - [x] SubTask 2.1: 在捕获阶段拦截 `copy`/`cut`/`paste` 与 `dragstart`/`dragenter`/`dragover`/`drop` 事件并取消默认行为
  - [x] SubTask 2.2: 在主世界注入脚本，使 `navigator.clipboard` 不可用，`document.execCommand('copy'|'cut'|'paste'|'selectAll')` 返回 false
  - [x] SubTask 2.3: 主窗口与内部弹窗均挂载 preload；`package.json` 的 `build.files` 增加 `preload.js`

- [x] Task 3: 权限全拒、截屏保护、webview 禁用与远程调试关闭
  - [x] SubTask 3.1: 对 `session.defaultSession` 设置权限请求、权限检查、设备权限处理器全部拒绝，并取消 display-media 请求
  - [x] SubTask 3.2: 主窗口与内部弹窗启用 `setContentProtection(true)`
  - [x] SubTask 3.3: 为所有 webContents 挂载 `will-attach-webview` 拒绝逻辑
  - [x] SubTask 3.4: 启动初始化阶段移除 `--remote-debugging-port`，`EXAM_ALLOW_REMOTE_DEBUG=1` 时保留

- [x] Task 4: 全屏下拒绝新窗口与外链
  - [x] SubTask 4.1: `setWindowOpenHandler` 在全屏时一律 deny，非全屏沿用内部弹窗/系统浏览器策略
  - [x] SubTask 4.2: `will-navigate` 在全屏时阻止站外跳转且不打开系统浏览器，非全屏沿用旧策略

- [x] Task 5: 开发态验证
  - [x] SubTask 5.1: 验证 Ctrl+X/C/V/A、右键菜单、navigator.clipboard、execCommand、拖拽全部无效，普通输入与鼠标选中正常
  - [x] SubTask 5.2: 验证 getUserMedia/getDisplayMedia 被拒绝、permissions.query 为 denied、webview 无法挂载
  - [x] SubTask 5.3: 用 Win32 `GetWindowDisplayAffinity` 验证内容保护为 `WDA_EXCLUDEFROMCAPTURE`
  - [x] SubTask 5.4: 验证全屏 window.open 返回空、外链不开系统浏览器；退出全屏后恢复旧行为
  - [x] SubTask 5.5: 验证生产启动移除调试端口，`EXAM_ALLOW_REMOTE_DEBUG=1` 时端口可用
  - [x] SubTask 5.6: 回归 F11/F5/Ctrl+R/Alt+F4/输入法切换、置顶守护、提权、窗口标题

- [x] Task 6: 打包态验证并重建产物
  - [x] SubTask 6.1: 在 `dist\win-unpacked` 执行与开发态一致的验收集合
  - [x] SubTask 6.2: 清除 `CI`/`GH_TOKEN` 后执行 `npm run dist:all`，重建全机、当前用户、免安装三个产物并核对资源与哈希

# Task Dependencies
- Task 5 depends on Task 1, Task 2, Task 3, Task 4
- Task 6 depends on Task 5
