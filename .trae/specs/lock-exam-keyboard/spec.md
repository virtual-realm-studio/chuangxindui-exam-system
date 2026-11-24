# 考试界面键盘锁定 Spec

## Why
考试机环境中，学生可能通过浏览器或系统快捷键关闭窗口、打开新页面、打印、查看页面源码或打开辅助功能，影响考试秩序。需要在考试窗口获得焦点时锁定除必要快捷键外的全部按键与快捷键，同时不影响正常答题输入与切出窗口后的系统操作。

## What Changes
- 在 `main.js` 的 `before-input-event` 中新增统一的白名单判定与默认拦截逻辑，替换现有仅处理 F11/F12/F5 的分支。
- 窗口聚焦时，仅放行以下按键与快捷键：
  - 关闭与窗口控制：Alt+F4、F11。
  - 刷新：F5、Ctrl+R。
  - 剪贴板：Ctrl+X、Ctrl+C、Ctrl+V、Ctrl+A。
  - 输入法切换：Ctrl+Space、Ctrl+Shift、Alt+Shift，以及 Control/Shift/Alt/Meta 等修饰键本身。
  - 普通按键：无 Ctrl/Alt/Meta 修饰的字符、数字、中文输入、方向键、Tab、Enter、Backspace、Delete、Insert、Home/End、PageUp/PageDown、Esc。
  - 功能键：F5、F11（F1–F12 中仅此两个放行）。
- 其余按键与快捷键一律 `preventDefault` 拦截，包括但不限于：
  - F1–F4、F6–F10、F12。
  - Ctrl+W/T/N/P/S/O/U/D/L/G/J/H/M/E/K/F/B/I 等 Ctrl 组合。
  - Ctrl+Shift 组合（输入法切换所需的修饰键本身除外）、Shift+F10。
  - Alt+Space、Alt+字母等 Alt 组合（Alt+F4、Alt+Shift 除外）。
  - Ctrl+Z/Y、Ctrl+Insert、Shift+Insert 等未列入白名单的编辑快捷键。
- 窗口失焦（`win.isFocused()` 为 false）时不执行任何拦截；切到其他程序后键盘行为完全恢复正常。
- 保留现有行为：F11 在独占全屏与最大化窗口之间切换；F5/Ctrl+R 刷新；Alt+F4 关闭应用；右键菜单、外链、固定标题逻辑不变。

## Impact
- Affected specs: build-exam-system-desktop（键盘限制能力扩展）
- Affected code: `main.js`（`before-input-event` 监听逻辑）

## ADDED Requirements

### Requirement: 考试窗口内按键锁定
系统 SHALL 在考试主窗口获得焦点时拦截除白名单外的所有键盘按键与快捷键。

#### Scenario: 拦截浏览器快捷键
- **WHEN** 窗口聚焦且用户按下 Ctrl+W、Ctrl+T、Ctrl+N、Ctrl+P、Ctrl+S、Ctrl+Z、F12 或 Ctrl+Shift+I
- **THEN** 页面不执行对应动作，窗口保持当前状态

#### Scenario: 放行必要快捷键
- **WHEN** 用户按下 F11
- **THEN** 在独占全屏与最大化窗口之间切换
- **WHEN** 用户按下 F5 或 Ctrl+R
- **THEN** 页面刷新
- **WHEN** 用户按下 Alt+F4
- **THEN** 应用正常关闭
- **WHEN** 在输入框中按下 Ctrl+X、Ctrl+C、Ctrl+V 或 Ctrl+A
- **THEN** 执行剪切、复制、粘贴或全选

#### Scenario: 保留正常输入
- **WHEN** 用户输入字母、数字、中文，或按下方向键、Tab、Enter、Backspace、Delete、Esc
- **THEN** 页面正常接收输入，答题不受影响

#### Scenario: 放行输入法切换
- **WHEN** 用户按下 Ctrl+Space、Ctrl+Shift 或 Alt+Shift
- **THEN** 输入法或键盘布局切换正常生效

#### Scenario: 窗口失焦
- **WHEN** 考试窗口失去焦点，用户切换到其他程序
- **THEN** 应用不再拦截任何按键，系统与其他程序的键盘操作正常

### Requirement: 系统级快捷键限制说明
系统 SHALL NOT 通过全局钩子拦截操作系统保留的快捷键。

#### Scenario: 系统保留快捷键
- **WHEN** 用户按下 Alt+Tab、Win、Ctrl+Alt+Del 或 Ctrl+Shift+Esc
- **THEN** 由操作系统优先处理，应用层无法拦截（平台能力限制）

## MODIFIED Requirements

### Requirement: 现有快捷键处理
现有 F11 全屏切换、F5/Ctrl+R 刷新、F12/Ctrl+Shift+I 屏蔽逻辑 SHALL 合并进统一白名单拦截逻辑，行为保持不变；新增的拦截范围为白名单外的所有其他按键与快捷键。

#### Scenario: 全屏切换保持稳定
- **WHEN** 用户连续快速按下 F11
- **THEN** 最终状态与按键次数一致，不出现窗口状态错乱

#### Scenario: 刷新保持可用
- **WHEN** 用户按下 F5 或 Ctrl+R
- **THEN** 页面重新加载
