# Tasks

- [x] Task 1: 放开屏幕共享权限（main.js `configureSessionPermissions`）
  - [x] SubTask 1.1: 定义放行集合 `display-capture` / `screen-capture`，`setPermissionRequestHandler` 与 `setPermissionCheckHandler` 仅对应用自身窗口（主窗口、内部弹窗的 webContents）放行这两项，其余仍拒绝
  - [x] SubTask 1.2: `setDevicePermissionHandler` 保持全部拒绝
  - [x] SubTask 1.3: `setDisplayMediaRequestHandler` 改为用 `desktopCapturer.getSources({ types: ['screen'] })` 选取屏幕源并 `callback({ video: source })`，来源非应用窗口或获取失败时回退 `callback(null)`
- [x] Task 2: 取消内容保护（main.js）
  - [x] SubTask 2.1: 主窗口 `win.setContentProtection(false)`
  - [x] SubTask 2.2: 内部弹窗 `popup.setContentProtection(false)`
  - [x] SubTask 2.3: 确认 `resources/topmost-guard.ps1`、`preload.js` 未被改动
- [x] Task 3: 开发态最小验证
  - [x] SubTask 3.1: 启动开发态，检查主窗口 `GetWindowDisplayAffinity` 返回 0（WDA_NONE）
  - [x] SubTask 3.2: 页面内调用 `getDisplayMedia` 能拿到视频轨
  - [x] SubTask 3.3: 摄像头/麦克风 `getUserMedia` 仍被拒绝
- [x] Task 4: 重新打包三产物
  - [x] SubTask 4.1: 重建全机安装包、当前用户安装包、免安装 zip（`--publish never`，构建前清空 `CI`/`GH_TOKEN`）
  - [x] SubTask 4.2: 核对产物存在、版本号 1.1.0、asar 内 `main.js` 哈希与源码一致

# Task Dependencies
- Task 2 与 Task 1 相互独立，可并行
- Task 3 依赖 Task 1、Task 2
- Task 4 依赖 Task 3
