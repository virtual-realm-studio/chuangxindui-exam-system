# Tasks

- [x] Task 1: 实现统一按键白名单与拦截逻辑
  - [x] SubTask 1.1: 在 `main.js` 中新增按键白名单判定函数，覆盖 Alt+F4、F11、F5、Ctrl+R、Ctrl+X/C/V/A、输入法切换组合、修饰键与普通输入键
  - [x] SubTask 1.2: 改造 `before-input-event`：先处理 F11 全屏切换与 F5/Ctrl+R 刷新，再对白名单外按键执行 `preventDefault`
  - [x] SubTask 1.3: 增加 `win.isFocused()` 守卫，窗口失焦时不拦截任何按键

- [x] Task 2: 验证键盘锁定行为
  - [x] SubTask 2.1: 验证放行项：F11 切换全屏、F5/Ctrl+R 刷新、Alt+F4 关闭、Ctrl+X/C/V/A 生效
  - [x] SubTask 2.2: 验证拦截项：Ctrl+W/T/N/P/S、Ctrl+Z、F12、Ctrl+Shift+I、Alt+Space、F1–F4/F6–F10 无响应
  - [x] SubTask 2.3: 验证普通字符、中文输入法切换（Ctrl+Space/Ctrl+Shift/Alt+Shift）、方向键/Tab/Enter/Backspace/Delete 正常
  - [x] SubTask 2.4: 验证窗口失焦后其他程序键盘操作正常

- [x] Task 3: 修复 Alt+Space 未被真正拦截的问题（验证发现系统菜单仍会弹出）
  - [x] SubTask 3.1: 窗口获得焦点时通过 `globalShortcut` 注册 `Alt+Space` 空回调，窗口失焦时注销，退出时统一清理，避免影响其他程序
  - [x] SubTask 3.2: 运行时验证：聚焦考试窗口按 Alt+Space 不再出现系统菜单、按 N 不再最小化；切到记事本后 Alt+Space 能正常弹出记事本系统菜单

- [x] Task 4: 重新构建发布产物
  - [x] SubTask 4.1: 运行 `npm run dist:all`，重新生成全机安装包、当前用户安装包与免安装 zip

# Task Dependencies
- Task 2 depends on Task 1
- Task 3 depends on Task 1
- Task 4 depends on Task 2, Task 3
