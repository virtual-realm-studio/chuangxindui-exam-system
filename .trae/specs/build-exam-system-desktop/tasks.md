# Tasks

- [x] Task 1: 初始化 Electron 项目骨架
  - [x] SubTask 1.1: 创建 `package.json`，写入应用元数据（name、productName 为“创新队考试系统”、version、main 指向 `main.js`）、`start` / `dist` 脚本与 electron-builder 的 `build` 配置（appId、win x64、nsis 全机安装、快捷方式、安装后自动运行、图标与产物名）
  - [x] SubTask 1.2: 创建 `.npmrc`，配置 Electron 与 electron-builder 二进制的 npmmirror 镜像，避免下载失败
  - [x] SubTask 1.3: 安装本地开发依赖 `electron`、`electron-builder`，确认 `npm start` 可启动应用

- [x] Task 2: 实现主进程窗口与全屏逻辑
  - [x] SubTask 2.1: 创建 `main.js`，配置 BrowserWindow：使用 `favicon.ico` 作为窗口图标、固定标题“创新队考试系统”、`autoHideMenuBar: true`、`show: false`、`webPreferences.devTools: false`
  - [x] SubTask 2.2: 加载 `https://kh.cxdx.dpdns.org/`，在 `ready-to-show` 后再显示窗口并进入全屏
  - [x] SubTask 2.3: 监听 `page-title-updated` 并阻止默认行为，保证窗口标题不被网页覆盖
  - [x] SubTask 2.4: 实现 F11 切换：全屏 → 退出全屏并最大化；最大化窗口 → 进入全屏，保证连续快速按键状态一致

- [x] Task 3: 实现使用限制与快捷键
  - [x] SubTask 3.1: 移除应用菜单（`Menu.setApplicationMenu(null)`）
  - [x] SubTask 3.2: 通过 `before-input-event` 拦截 F12 / Ctrl+Shift+I，确保开发者工具无法打开
  - [x] SubTask 3.3: 实现右键策略：非输入区域不弹出菜单，输入框/文本域内弹出仅含剪切、复制、粘贴、全选的精简菜单
  - [x] SubTask 3.4: 通过 `before-input-event` 注册 F5、Ctrl+R 刷新页面，刷新后保持当前全屏状态

- [x] Task 4: 实现外链与导航处理
  - [x] SubTask 4.1: 使用 `setWindowOpenHandler` 拦截新窗口请求，http/https 外链交给系统默认浏览器（`shell.openExternal`）并拒绝在应用内新建窗口
  - [x] SubTask 4.2: 监听 `will-navigate`，跨域 http/https 导航同样转交系统浏览器并阻止应用内跳转，同域导航与锚点正常放行

- [x] Task 5: 准备图标资源
  - [x] SubTask 5.1: 读取 `favicon.ico`（现有最大尺寸 48×48），用 PowerShell/.NET 放大并生成包含 16/32/48/64/128/256 多尺寸的 `build/icon.ico`，保证 electron-builder 对 256×256 图标的要求；不修改原始 `favicon.ico`

- [x] Task 6: 构建并验证安装程序
  - [x] SubTask 6.1: 执行 `npm run dist` 生成 Windows x64 NSIS 安装包，确认 `dist/` 中产物存在且无构建错误
  - [x] SubTask 6.2: 安装验证：UAC 提权、安装到 Program Files、桌面与开始菜单快捷方式、安装完自动运行、卸载正常

# Task Dependencies
- Task 2 依赖 Task 1
- Task 3 依赖 Task 2
- Task 4 依赖 Task 2
- Task 5 依赖 Task 1（可与 Task 3、Task 4 并行）
- Task 6 依赖 Task 2、Task 3、Task 4、Task 5
