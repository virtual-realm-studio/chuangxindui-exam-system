# Tasks

- [x] Task 1: 编写全屏巡检脚本 `resources/topmost-guard.ps1`
  - [x] SubTask 1.1: 通过 `Add-Type` 声明 Win32 API（EnumWindows/GetWindow/GetWindowLong/SetWindowPos/ShowWindow/GetForegroundWindow/SetForegroundWindow/GetClassName/GetWindowThreadProcessId/IsWindowVisible/IsIconic）
  - [x] SubTask 1.2: 按 Z 序定位考试窗口上方的窗口，排除本进程、输入法、Shell（任务栏/桌面/开始菜单）与空标题工具窗
  - [x] SubTask 1.3: 对目标窗口移除 `WS_EX_TOPMOST` 并最小化，然后把考试窗口置顶并抢回前台
  - [x] SubTask 1.4: 循环间隔可配置（默认 200ms），父进程退出后自动结束，异常静默不刷屏

- [x] Task 2: 在 `main.js` 中接入全屏置顶守卫
  - [x] SubTask 2.1: 进入全屏时 `setAlwaysOnTop(true, 'screen-saver')` 并启动巡检进程；退出全屏时取消置顶并终止巡检
  - [x] SubTask 2.2: 全屏且失焦时立即 `show/focus/moveTop` 抢回焦点；非全屏不抢
  - [x] SubTask 2.3: 巡检进程启动失败时启用 Electron 定时置顶兜底，并在窗口关闭/应用退出时清理
  - [x] SubTask 2.4: 正确处理 F11 往返与启动即全屏的初始状态

- [x] Task 3: 打包配置
  - [x] SubTask 3.1: `package.json` 增加 `build.extraResources`，把 `resources/topmost-guard.ps1` 放到安装目录 `resources` 下（asar 外）
  - [x] SubTask 3.2: 运行 `npm run dist:all` 重新生成全机安装、当前用户安装、免安装 zip 三种产物

- [x] Task 4: 行为验证
  - [x] SubTask 4.1: 开发态验证普通窗口、置顶窗口、输入法候选框、F11 往返、非全屏不抢焦点、Alt+F4 退出
  - [x] SubTask 4.2: 冒烟验证打包产物中脚本路径可解析、巡检生效、退出无残留进程

# Task Dependencies
- Task 2 depends on Task 1
- Task 3 depends on Task 2
- Task 4 depends on Task 2（开发态）、Task 3（打包态）
