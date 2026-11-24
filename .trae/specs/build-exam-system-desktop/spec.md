# 创新队考试系统桌面客户端 Spec

## Why
把现有网站 `https://kh.cxdx.dpdns.org/` 包装为 Windows 桌面应用，启动即独占全屏、屏蔽调试与右键等干扰，并通过 F11 在“全屏”与“普通最大化窗口”之间切换，同时提供可分发的 NSIS 安装程序，供考试机安装使用。

## What Changes
- 新增 Electron 主进程应用（无本地页面，直接加载远程站点）。
- 窗口行为：启动即全屏（覆盖任务栏，全屏时无标题栏/边框/菜单）；F11 退出全屏后变为带标题栏的普通最大化窗口，再按 F11 回到全屏。
- 使用限制：隐藏 Electron 默认菜单栏；禁用开发者工具（F12 / Ctrl+Shift+I）；禁用网页右键菜单（输入框内保留复制/粘贴）；保留 F5 / Ctrl+R 刷新。
- 外链处理：站内指向 ccw.site / Scratch / TurboWarp 等外部链接用系统默认浏览器打开，应用窗口不离开考试页。
- 品牌信息：应用名称为“创新队考试系统”，窗口标题固定为该名称，窗口与打包图标使用项目根目录的 `favicon.ico`（打包前生成 256×256 版本）。
- 交付物：使用 electron-builder 生成 Windows x64 NSIS 安装程序，全机安装（需管理员权限），创建桌面与开始菜单快捷方式，安装完成后自动运行。

## Impact
- 受影响能力：桌面应用启动、窗口/全屏控制、键盘与菜单限制、外链跳转、Windows 安装包构建。
- 受影响代码（均为新增）：
  - `package.json`（应用元数据、脚本、electron-builder 配置、开发依赖）
  - `main.js`（主进程：窗口、全屏、快捷键、限制逻辑）
  - `.npmrc`（Electron / electron-builder 下载镜像，保证构建可完成）
  - `build/icon.ico`（由 `favicon.ico` 生成的 256×256 多尺寸图标，供打包使用）
  - `dist/`（构建产物，安装包）
- 不修改 `favicon.ico` 原始文件。

## ADDED Requirements

### Requirement: 启动加载考试系统
应用启动后 SHALL 在窗口中加载 `https://kh.cxdx.dpdns.org/`，并在页面就绪后再显示窗口，避免白屏闪烁。

#### Scenario: 正常启动
- **WHEN** 用户双击桌面快捷方式或运行 exe
- **THEN** 应用窗口直接进入全屏并显示考试系统首页

### Requirement: 全屏与 F11 切换
应用启动时 SHALL 进入独占全屏（覆盖任务栏，无标题栏/边框/菜单）。按下 F11 SHALL 退出全屏并切换为带标题栏的普通最大化窗口；再次按下 F11 SHALL 重新进入全屏。

#### Scenario: 退出全屏
- **WHEN** 在全屏状态下按下 F11
- **THEN** 窗口退出全屏，显示系统标题栏并处于最大化状态

#### Scenario: 重新进入全屏
- **WHEN** 在最大化窗口状态下按下 F11
- **THEN** 窗口重新进入全屏，标题栏、边框与菜单均不可见，任务栏被覆盖

#### Scenario: 连续快速切换
- **WHEN** 连续多次按下 F11
- **THEN** 全屏状态与窗口状态始终与最后一次按键一致，不出现半屏、残留标题栏或窗口错位

### Requirement: 应用名称与标题
应用名称、窗口标题、任务管理器/卸载列表中的显示名称 SHALL 为“创新队考试系统”，且不被网页自身标题覆盖。

#### Scenario: 网页修改标题
- **WHEN** 页面通过脚本修改 `document.title`
- **THEN** 窗口标题仍保持“创新队考试系统”

### Requirement: 菜单与调试限制
应用 SHALL 隐藏默认菜单栏，并禁用开发者工具与网页右键菜单；输入框内右键 SHALL 仍可进行复制、粘贴、剪切、全选。

#### Scenario: 打开开发者工具
- **WHEN** 用户按下 F12 或 Ctrl+Shift+I
- **THEN** 不出现开发者工具窗口，页面无变化

#### Scenario: 页面空白处右键
- **WHEN** 用户在非输入区域点击鼠标右键
- **THEN** 不弹出任何菜单

#### Scenario: 输入框内右键
- **WHEN** 用户在输入框/文本域内点击鼠标右键
- **THEN** 弹出仅包含剪切、复制、粘贴、全选的精简菜单，功能可用

#### Scenario: 非全屏时的菜单栏
- **WHEN** 用户按 F11 退出全屏
- **THEN** 窗口只显示系统标题栏，不显示 File/Edit/View 等应用菜单

### Requirement: 保留刷新
应用 SHALL 支持 F5 与 Ctrl+R 重新加载当前页面。

#### Scenario: 刷新页面
- **WHEN** 用户按下 F5 或 Ctrl+R
- **THEN** 考试系统页面重新加载，窗口全屏状态保持不变

### Requirement: 外部链接处理
应用内指向外部域名的 http/https 链接 SHALL 使用系统默认浏览器打开，当前应用窗口 SHALL 停留在考试系统页面；应用内同域导航与页面内锚点不受影响。

#### Scenario: 点击学习资源外链
- **WHEN** 用户在学习资源区域点击 ccw.site / Scratch / TurboWarp 链接
- **THEN** 系统默认浏览器打开该链接，Electron 窗口仍显示考试系统页面

#### Scenario: 站内页面跳转
- **WHEN** 用户在站内切换页面/锚点
- **THEN** 在应用窗口内正常跳转，不触发外部浏览器

### Requirement: 图标
窗口图标 SHALL 使用 `favicon.ico`；安装包、可执行文件与快捷方式图标 SHALL 使用由 `favicon.ico` 生成的 256×256 多尺寸 `build/icon.ico`，原始 `favicon.ico` 不被修改。

#### Scenario: 查看图标
- **WHEN** 用户查看任务栏窗口图标、桌面快捷方式、开始菜单条目与安装程序
- **THEN** 均显示创新队考试系统图标，且图标清晰无损坏

### Requirement: Windows 安装程序
构建 SHALL 产出 Windows x64 NSIS 安装程序，采用全机安装模式（需管理员权限，默认安装到 Program Files），安装时创建桌面与开始菜单快捷方式，安装完成后自动运行应用。

#### Scenario: 安装
- **WHEN** 用户双击安装包并同意 UAC 提权
- **THEN** 应用安装到系统 Program Files 目录，桌面与开始菜单出现“创新队考试系统”快捷方式，安装完成后应用自动启动并进入全屏

#### Scenario: 卸载
- **WHEN** 用户通过“应用和功能”或开始菜单卸载
- **THEN** 应用文件与快捷方式被移除，卸载过程无报错

### Requirement: 构建可复现
项目 SHALL 提供可重复执行的构建方式：安装本地开发依赖（electron、electron-builder）后执行构建脚本即可生成安装包，下载源通过项目内 `.npmrc` 指向可用镜像。

#### Scenario: 重新构建
- **WHEN** 在项目根目录执行依赖安装与构建脚本
- **THEN** 在 `dist/` 目录生成新的 NSIS 安装包，无需手动修改配置
