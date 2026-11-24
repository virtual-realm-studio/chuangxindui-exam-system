# Tasks

- [x] Task 1: 探测本机四类系统界面的窗口特征，确定检测规则
  - [x] SubTask 1.1: 模拟按下 Win 键，枚举前台窗口与顶层窗口的 class、进程名、标题，确认开始菜单特征（预期进程 `StartMenuExperienceHost`）
  - [x] SubTask 1.2: 模拟按下 Win+S，确认搜索面板特征（预期进程 `SearchHost`，记录 class / 标题）
  - [x] SubTask 1.3: 模拟按下 Win+Tab，确认任务视图特征（class / 标题 / 进程，如 `MultitaskingViewFrame`、`XamlExplorerHostIslandWindow`、`ShellExperienceHost` 等候选）
  - [x] SubTask 1.4: 模拟按下 Win+D，确认显示桌面的判定依据（前台为 `Progman`/`WorkerW`，或考试窗口 `IsIconic`）
  - [x] SubTask 1.5: 汇总检测规则，作为 Task 2 的实现依据

- [x] Task 2: 扩展 `resources/topmost-guard.ps1` 实现四态收回
  - [x] SubTask 2.1: C# 原生块增加 `keybd_event` 按键注入（VK_LWIN 0x5B、VK_ESCAPE 0x1B）、`GetWindowText`，以及 `OpenProcess/QueryFullProcessImageName` 进程名查询（兼容 SearchHost 等 AppContainer 进程）
  - [x] SubTask 2.2: 增加开始菜单 / 搜索界面 / 搜索面板 / 任务视图检测函数，只按前台窗口判定，不扩大排除表之外的影响面
  - [x] SubTask 2.3: 主循环接入处理逻辑：开始菜单与 SearchHost 搜索界面补发 Win，ShellHost 搜索面板与任务视图发送 Esc；单次动作内最多尝试 3 次，失败抢回考试窗口焦点兜底
  - [x] SubTask 2.4: 每类动作共享 400ms 冷却，避免按键风暴与系统界面反复闪现

- [x] Task 3: 开发态验证与回归
  - [x] SubTask 3.1: 全屏态验证开始菜单/搜索界面（含连续三次按 Win）、搜索面板、任务视图、显示桌面均自动收回（热态 ≤1.2s，冷启动约 3–5s）
  - [x] SubTask 3.2: F11 退出全屏后验证 Win / Win+S / Win+D / Win+Tab 不被干预
  - [x] SubTask 3.3: 回归验证自身弹窗、输入法候选框、普通 UWP 应用、Alt+Space、键盘锁定、F11、Alt+F4、管理员提权

- [x] Task 4: 打包态验证并重建产物
  - [x] SubTask 4.1: 核对打包后 `resources/topmost-guard.ps1` 为更新版本
  - [x] SubTask 4.2: 用打包产物实测三类界面收回与全屏限界
  - [x] SubTask 4.3: 重新生成全机安装包、当前用户安装包、免安装 zip

# Task Dependencies
- Task 2 depends on Task 1
- Task 3 depends on Task 2
- Task 4 depends on Task 3
