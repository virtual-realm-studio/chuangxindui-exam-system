# 全屏考试态收回 Win 键系统界面 Spec

## Why
考生按 Win 键会弹出开始菜单（Win+S 搜索、Win+D 显示桌面、Win+Tab 任务视图），可以借此离开考试界面或窥视其他内容。这类系统界面由 Windows 外壳优先处理，应用层无法用键盘事件拦截，只能在出现后由程序主动收回。

## What Changes
- 扩展 `resources/topmost-guard.ps1`：在全屏置顶守护运行期间，**只以前台窗口**判定并主动关闭四类系统界面（任务栏搜索框等常驻窗口不作为打开依据）。
- 开始菜单 / 搜索界面：前台为 `StartMenuExperienceHost`（开始菜单）或 `SearchHost`（本机单按 Win 唤出的搜索界面）时，补发一次 Win 键收回；未收回时抢回考试窗口焦点兜底。
- 搜索面板（Win+S）：前台为 `ShellHost` / `ShellUXFrameWindowClass` 时发送 Esc 关闭。
- 任务视图（Win+Tab）：前台为 `explorer` 的 `XamlExplorerHostIslandWindow`（标题“任务视图”）时发送 Esc 关闭。
- 显示桌面（Win+D）：沿用现有“考试窗口被最小化则恢复 + 前台不是考试窗口则抢回”的逻辑。
- 每类动作共享 400ms 冷却，避免按键风暴与界面反复开关；考试系统自身弹窗存在期间不干预。
- 仅在全屏置顶守护运行期间生效；按 F11 退出全屏后守护停止，不再干预 Win 键行为。
- 其他 Win 组合键（Win+E、Win+R、Win+L 等）不在控制范围。

## Impact
- Affected specs: `enforce-fullscreen-topmost`（置顶守护）、`lock-exam-keyboard`（键盘锁定边界）
- Affected code: `resources/topmost-guard.ps1`；`main.js` 预计无需改动（守护已按全屏启动/停止，脚本随 `extraResources` 打包到 asar 外）

## ADDED Requirements

### Requirement: 全屏态自动收回开始菜单与 Win 唤出的搜索界面
系统 SHALL 在全屏置顶守护运行期间检测前台为 `StartMenuExperienceHost` 或 `SearchHost` 的窗口，并在其出现后补发 Win 键使其收回。

#### Scenario: 考生按 Win 弹出开始菜单 / 搜索界面
- **WHEN** 全屏考试中考生按下 Win 键，开始菜单或搜索界面出现
- **THEN** 守护进程检测到后发送 Win 键收回（热态实测 240–470ms；本机搜索界面首次冷启动时可能延长至约 3.5s）
- **AND** 考试窗口保持全屏、置顶并回到前台

#### Scenario: 补发 Win 键未生效
- **WHEN** 单次动作内 3 次发送 Win 键后界面仍然存在
- **THEN** 守护进程抢回考试窗口焦点，界面随焦点切换关闭

### Requirement: 全屏态自动关闭搜索面板
系统 SHALL 在全屏置顶守护运行期间检测前台为 `ShellHost` / `ShellUXFrameWindowClass` 的搜索面板并发送 Esc 关闭。

#### Scenario: 考生按 Win+S
- **WHEN** 全屏考试中搜索面板出现并占据前台
- **THEN** 守护进程发送 Esc 关闭搜索面板（实测 295–755ms）
- **AND** 考试窗口回到前台并保持置顶

### Requirement: 全屏态自动关闭任务视图
系统 SHALL 在全屏置顶守护运行期间检测任务视图窗口并发送 Esc 关闭。

#### Scenario: 考生按 Win+Tab
- **WHEN** 全屏考试中任务视图出现
- **THEN** 守护进程发送 Esc 关闭任务视图（实测 573–1168ms）
- **AND** 考试窗口回到前台并保持置顶

### Requirement: 全屏态自动恢复显示桌面
系统 SHALL 在桌面被显示时恢复考试窗口。

#### Scenario: 考生按 Win+D
- **WHEN** 全屏考试中桌面成为前台窗口，或考试窗口被最小化
- **THEN** 守护进程恢复考试窗口（取消最小化）、重新置顶并抢回前台

### Requirement: 仅全屏态生效
系统 SHALL 只在全屏置顶守护运行期间干预 Win 键行为。

#### Scenario: 非全屏状态按 Win
- **WHEN** 考生按 F11 退出全屏后按下 Win / Win+D / Win+Tab
- **THEN** 守护已停止，程序不补发按键、不关闭系统界面

### Requirement: 不干扰正常系统与自身窗口
系统 SHALL 只在前台窗口命中开始菜单、搜索界面、搜索面板、任务视图时才执行收回动作；常驻的任务栏搜索框等可见窗口不作为判定依据。

#### Scenario: 输入法候选框 / 自身弹窗 / 其他 UWP 应用 / 任务栏搜索框
- **WHEN** 输入法候选框、考试系统自身弹窗、普通 UWP 应用窗口、未展开的任务栏搜索框出现
- **THEN** 不被识别为系统界面，不被关闭，保持既有行为
