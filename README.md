# 创新队考试系统

基于 Electron 的 Windows 考试客户端。启动后进入主界面（非全屏、无巡检），由用户选择或创建考试；进入考试后自动全屏并开启键盘锁定与窗口置顶巡检，退出考试回到主界面，应用常驻托盘。

- 当前版本：`2.2.0`
- 应用标识：`org.cxdx.kh`（开发态使用独立标识 `org.cxdx.kh.dev`）
- 许可证：GNU Affero General Public License v3.0（见 [LICENSE](LICENSE)）

## 使用说明

面向直接使用本软件的人员。开发与构建相关内容见后文。

### 安装与首次启动

| 安装包 | 适用场景 | 说明 |
| --- | --- | --- |
| 安装包 | 机房、多人共用电脑或个人电脑 | 安装时选择「仅当前用户」或「所有用户」，可修改安装目录 |
| 免安装 zip | 临时使用、不允许安装 | 解压后直接运行目录内的 exe，不支持自动更新 |

- 安装器默认以当前用户权限启动，只有选择「所有用户」安装时才触发 UAC；两种安装方式都允许修改安装目录。
- 安装时可分别勾选是否创建桌面快捷方式和开始菜单快捷方式，默认勾选；不勾选则不创建。
- 卸载时可选择是否同时删除应用数据，默认勾选；删除范围包括当前用户的考试配置、设置与更新缓存。
- 应用运行时仍需管理员权限，与安装方式无关；首次启动可能出现 UAC 提示，请选择「是」；拒绝提权时应用会提示后退出。
- 安装版可在设置中检测更新；免安装版需手动下载新包覆盖。

### 主界面与考试管理

1. 启动后进入主界面，列出本机全部考试。内置的「创新队测试网页」带「内置」标记，固定置顶，不能编辑或删除。
2. 点右上角「新建考试」，填写考试名称（必填）、考试网页地址（必填，需 `http://` 或 `https://` 开头）、网页图标地址（可选），点「保存」。图标不填时显示默认图标。
3. 每张卡片右侧有导出、编辑、删除图标，底部是「进入考试」。删除会弹出确认框，删除后无法恢复。
4. 考试列表默认使用自定义顺序，可拖拽自定义卡片调整位置；排序方式与网格 / 列表视图可在设置中修改。
5. 考试配置保存在本机，重启应用后仍然保留；不会随账号同步到其他电脑。

### 进入考试

- 点击「进入考试」会先弹窗说明：考试期间全屏并启用键盘锁定，`Alt+F4` 退出考试，`F11` 切换全屏 / 退出全屏，退出考试不会关闭应用。
- 确认后主界面隐藏，考试窗口全屏打开并保持最前；其他程序窗口弹出时会被自动顶回。
- 考试期间仅放行 `Alt+F4`、`F11`、`F5`、`Ctrl+R`、`Ctrl+Space`（输入法切换）和正常文字输入；复制粘贴、右键菜单、打印、另存为、开发者工具、新窗口与危险协议跳转均被禁止。
- 截屏和屏幕共享可正常使用。
- 网页加载失败时会弹出带错误码的提示：点「重试」重新加载，或点「退出考试」结束考试。

### 退出考试与应用

- 考试中按 `Alt+F4` 退出考试，应用不退出，仍驻留系统托盘，并弹出提示气泡（可在设置中关闭该提示）。
- 单击或双击托盘图标按设置执行打开主界面、打开设置或无动作；右键托盘图标菜单为「打开应用」「设置」「退出并关闭」。
- 考试进行中托盘菜单只保留「返回考试」，防止误退出。
- 默认关闭主界面会隐藏到托盘，应用继续在后台运行；若在设置中把「关闭窗口」改为「直接关闭并退出」，关闭即结束应用。托盘菜单的「退出并关闭」始终可用；考试中按 `Alt+F4` 仍只退出考试，不会结束应用。

### 设置

所有设置修改后立即保存，重启应用后保留。

- **外观**：选择浅色、深色或跟随系统；跟随系统时会随 Windows 深浅色自动切换。
- **界面缩放**：100% / 110% / 125% 三档缩放主界面，不影响考试页面与更新进度窗口。
- **窗口与启动**：记住窗口位置与上次停留页面（默认开启）；启动后最小化到托盘；开机自启动（仅安装版生效）。
- **关闭窗口**：选择关闭主界面时最小化到托盘或直接退出应用。
- **考试列表**：排序方式支持「自定义顺序」「最近使用」「按名称」，视图支持「网格」「列表」；自定义顺序下可拖拽卡片调整位置，内置考试固定置顶。
- **托盘交互**：单击或双击托盘图标执行「打开主界面」「打开设置」或「无动作」；考试中始终返回考试。
- **通知与提示**：分别控制关闭窗口隐藏到托盘、退出考试时的系统提示，以及更新下载完成提示音。
- **更新**：启动自动检测支持「自动检测（弹窗提示）」「仅通知（只发系统通知）」「仅手动」；也可随时点「检测更新」手动检查。
- **关于**：列出应用版本、Electron、Chromium、V8、Node.js、electron-builder、electron-updater 版本，反馈问题时请一并提供。

### 导入与导出考试

- 考试卡片上的「导出」会把该考试生成为单个 `.cxdkh` 配置文件。
- 主界面工具栏的「导入考试」用于选择并导入 `.cxdkh` 文件。
- 导入前会弹出确认；若本机已存在同名考试或相同网页地址，可选择「覆盖更新」「新建副本」或「取消」。
- 安装版双击 `.cxdkh` 文件会自动打开应用并进入导入流程；免安装 zip 版没有文件关联，需用工具栏「导入考试」手动选择文件。
- 导入只会写入考试列表，不会自动进入考试。

### 自动更新

- 默认每次启动 5 秒后自动检测一次新版本；发现新版本会弹窗显示版本号与更新说明，点「立即更新」开始下载，「稍后」跳过本次。
- 可在设置中改为「仅通知」（只发系统通知并在设置页提示，不弹窗）或「仅手动」（关闭启动自动检测）。
- 下载在独立的进度窗口中显示，可随时取消；下载失败可「重试下载」或「返回主界面」。
- 下载完成后可「立即重启」安装，或「稍后」返回主界面，下次再安装；如开启提示音则播放系统提示音。
- 考试进行中不会弹出更新提示。

### 常见问题

| 现象 | 说明 |
| --- | --- |
| 考试中无法切换窗口、复制粘贴 | 考试期间键盘与剪贴板被锁定，属正常行为 |
| 考试中 `Alt+Tab`、`Win` 键仍可用 | 系统级快捷键由 Windows 优先处理，应用无法拦截 |
| 免安装版提示不支持自动更新 | 请下载最新安装包替换当前目录 |
| 启动时拒绝 UAC 后应用退出 | 应用需要管理员权限，请重新启动并允许提权 |
| 关闭窗口后找不到应用（默认设置下） | 应用已隐藏到托盘，单击或双击托盘图标即可恢复（可在设置中修改托盘点击动作） |
| 任务栏图标或通知名称显示为 Electron | 旧版开发态曾在开始菜单留下 `Electron.lnk` 并占用正式应用标识；安装版启动时会自动清理。仍显示时可手动删除 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Electron.lnk` 后重新登录 |

## 功能特性

### 主界面

- 默认以 1100 × 720 窗口启动，可缩放，不置顶、不全屏、不启巡检；开启窗口记忆后恢复上次大小、位置与停留页面，支持 100% / 110% / 125% 界面缩放。
- 内置考试「创新队测试网页」（`https://kh.cxdx.dpdns.org/`），固定置顶，不可修改、不可删除。
- 可创建自定义考试：名称（必填）、网页地址（必填，仅 http/https）、图标地址（可选）。
- 列出本机全部考试，支持进入、编辑、删除；数据保存在用户目录，重启后保留。
- 考试列表支持自定义顺序（可拖拽）、最近使用、按名称三种排序，以及网格 / 列表两种视图。
- 关闭主界面默认隐藏到托盘，并通过 Windows 原生通知提示可从托盘恢复；在设置中改为「直接关闭并退出」后，关闭即结束应用。

### 考试窗口

- 进入考试前弹窗说明退出方式与全屏/退出全屏方式，确认后才打开考试窗口。
- 考试窗口全屏、置顶，并启动 PowerShell 置顶巡检脚本（`resources/topmost-guard.ps1`），第三方窗口弹出时自动顶回；脚本不可用时降级为 Electron 定时置顶。
- 键盘白名单：仅放行 `Alt+F4`（退出考试）、`F11`（全屏切换）、`F5`、`Ctrl+R`（刷新）、`Ctrl+Space`（输入法切换）及普通字符输入，其余组合键与功能键一律拦截。
- 窗口聚焦时通过 `globalShortcut` 占用 `Alt+Space`，避免系统窗口菜单遮挡；失焦自动释放，不影响其他程序。
- 拦截 DevTools、`F12`、`Ctrl+Shift+I/J/C`、右键「检查」、复制/剪切/粘贴、拖拽、打印与另存为等快捷键。
- 页面主世界注入加固脚本，禁用 `navigator.clipboard` 与 `execCommand` 的 copy/cut/paste/selectall。
- 仅允许 `http/https` 页面跳转，禁止 `file://` 等危险协议、新窗口、外链与 webview。
- 考试页加载失败时停止巡检并弹出带错误码的重试对话框，避免错误框被置顶窗口遮挡。

### 托盘与退出

- 应用启动即驻留通知区。
- 非考试状态右键菜单：打开应用、设置、退出并关闭。
- 考试进行中右键菜单仅保留「返回考试」，防止误操作中断考试。
- 单击或双击托盘图标的动作可在设置中选择「打开主界面」「打开设置」或「无动作」，默认打开主界面；考试中始终返回考试。
- 「退出并关闭」始终可用；主界面关闭按钮默认隐藏到托盘，设置中改为「直接关闭并退出」后才结束进程。

### 设置与关于

- 外观主题：浅色 / 深色 / 跟随系统，选择结果持久化，并同步主窗口背景色。
- 界面缩放：100% / 110% / 125%，只作用于主界面。
- 窗口与启动：窗口位置与上次页面记忆、启动后最小化到托盘、开机自启动（仅安装版生效）。
- 关闭行为设置：选择关闭主界面时最小化到托盘或直接关闭并退出，立即生效并持久化。
- 考试列表设置：排序方式（自定义 / 最近使用 / 按名称）与视图（网格 / 列表），自定义顺序支持拖拽排序。
- 托盘交互：托盘单击 / 双击动作（打开主界面 / 打开设置 / 无动作）。
- 通知与提示：隐藏到托盘提示、退出考试提示、更新下载完成提示音分别可开关。
- 更新：自动检测方式（自动检测 / 仅通知 / 仅手动），手动检测更新显示最新版本、当前版本与更新说明。
- 关于弹窗列出应用版本、Electron、Chromium、V8、Node.js、electron-builder、electron-updater 版本。

### 考试配置文件（.cxdkh）

- 单个考试可导出为一个 `.cxdkh` 文件，内容为 UTF-8 JSON，便于在电脑之间迁移或分发。
- 考试卡片上的「导出」生成该考试的配置文件；内置考试固定置顶，不提供导出。
- 导入入口为主界面工具栏的「导入考试」；安装版双击 `.cxdkh` 文件会打开应用并进入导入流程。
- 若本机已存在同名考试或相同网页地址，导入时可选「覆盖更新」「新建副本」或「取消」。
- 导入只写入考试列表，不会自动进入考试。
- NSIS 安装版会注册 `.cxdkh` 文件关联；免安装 zip 版不写注册表。

### 权限与运行环境

- 麦克风、摄像头、地理位置等权限全部放行（`setPermissionRequestHandler` / `setPermissionCheckHandler` / `setDevicePermissionHandler` 均返回允许）。
- 屏幕共享请求自动选择第一个屏幕源，仅对应用自身窗口生效。
- 主窗口与内部弹窗关闭内容保护（`setContentProtection(false)`），允许截屏与屏幕共享。
- 启动时检测管理员权限，未提权则通过 UAC 自动重启并透传启动参数；提权失败弹窗提示后退出。
- 关闭远程调试端口，禁用 DevTools。

## 技术栈

| 项目 | 版本 |
| --- | --- |
| Electron | 45.7.0 |
| Chromium | 156.0.8078.129 |
| V8 | 15.6.75.95-electron |
| Node.js（运行时） | 24.23.0 |
| electron-builder | 26.18.1 |
| electron-updater | 6.8.12 |
| Playwright Test（`@playwright/test`） | 1.66.0 |

## 目录结构

```
.
├─ main.js                    主进程：窗口、托盘、提权、IPC、会话权限、考试配置导入导出
├─ exam-window.js             考试窗口：全屏、键盘白名单、置顶巡检、加载失败处理
├─ updater.js                 自动更新：检测、下载进度、重启安装
├─ update-window.js           独立下载进度窗口
├─ update-progress.html       下载进度界面
├─ update-progress-preload.js 下载进度窗口 preload
├─ home.html / home.css / home.js   主界面
├─ home-preload.js            主界面 preload（IPC 桥）
├─ store.js                   本地数据读写（考试列表、个性化设置、窗口与排序状态、.cxdkh 解析）
├─ tray.js                    托盘图标、菜单与可配置的点击动作
├─ preload.js                 考试页面 preload（按键、剪贴板、导航拦截）
├─ playwright.config.js       E2E 测试配置（Playwright Test，串行执行）
├─ tests/e2e/
│  ├─ helpers/app.js          Electron 启动、原生对话框打桩与窗口断言
│  ├─ store.spec.js           数据层：增删改查、个性化设置、排序、数据容错、导入导出
│  ├─ home.spec.js            主界面：考试管理、主题、关闭行为、导航限制
│  ├─ settings.spec.js        个性化设置：主题跟随系统、缩放、窗口记忆、托盘、通知、列表排序与拖拽
│  ├─ exam-config.spec.js     .cxdkh 导入导出与冲突处理
│  ├─ exam-window.spec.js     考试窗口：全屏置顶、快捷键、剪贴板与导航加固
│  └─ worker.spec.js          更新 Worker：路由、配置解析、Range 与文件安全
├─ resources/
│  └─ topmost-guard.ps1       第三方窗口置顶巡检脚本（打包后随 extraResources 落盘）
├─ build/
│  ├─ icon.ico                安装包与窗口图标
│  └─ installer.nsh           NSIS 自定义页面：快捷方式选项、卸载数据选项
├─ worker/                    更新分发服务（与主项目隔离）
│  ├─ package.json            Worker 构建与部署脚本
│  ├─ wrangler.toml           Worker 路由与 R2 绑定
│  ├─ src/index.js            只读分发接口
│  └─ scripts/publish.mjs     产物上传 R2 并清理历史版本
├─ .github/workflows/
│  ├─ build-windows.yml       构建安装包与免安装版、发布 R2 与 GitHub Release
│  ├─ e2e.yml                 push / PR 自动运行 E2E 测试
│  └─ upstream-sync.yml       fork 仓库定时同步上游
└─ dev-app-update.yml         开发态更新配置
```

## 环境要求

- Windows 10/11 x64
- Node.js 24.x（CI 使用 24.x，本地建议一致）
- 可访问 npm 源；安装依赖时 `postinstall` 会自动下载 Electron 二进制
- E2E 测试直接驱动项目内置的 Electron，不需要额外下载 Playwright 浏览器
- 检查 Worker 构建需要 `wrangler`（CI 会自动安装；本地可执行 `npm install -g wrangler`）

## 本地开发

```powershell
npm install
npm start
```

开发态说明：

- 使用 `process.defaultApp` 判定开发态（Electron 45 在该环境会误报 `app.isPackaged`）。
- 开发态使用独立应用标识 `org.cxdx.kh.dev`，避免 Electron 为开发运行创建的 `Electron.lnk` 占用正式 `org.cxdx.kh`，导致安装版任务栏图标与通知显示为 Electron。
- 开发态默认不检查更新，需要验证更新链路时设置 `EXAM_UPDATE_FORCE_DEV=1`。
- 主界面可直接创建考试，建议新增本地地址（如 `http://127.0.0.1:3000`）便于调试考试窗口行为。

### 自动化测试

```powershell
# 构建检查：应用目录打包 + Worker dry-run 打包
npm run test:build:app
npm run test:build:worker

# 运行全部 E2E 用例（含 Worker）
npm run test:e2e
```

- 使用 Playwright Test 驱动项目自带的 Electron；安装依赖时可设置 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` 跳过浏览器下载。
- 用例必须串行执行（托盘与单实例锁不能并行），覆盖六个层次：
  - 数据层：考试增删改查、个性化设置读写、排序与拖拽顺序、数据损坏回退、`.cxdkh` 解析、冲突判断与覆盖/副本导入；
  - 主界面：新建/编辑/删除、主题与关闭行为持久化、关于弹窗、导航与 DevTools 限制；
  - 个性化设置：主题跟随系统实时切换、界面缩放、窗口位置与上次页面记忆、启动最小化、托盘点击动作、通知与提示开关、列表排序/视图与拖拽排序、更新检测方式；
  - 考试配置：导出补全扩展名、冲突覆盖/副本/取消、非法与超大文件、启动参数与第二实例导入；
  - 考试窗口：全屏置顶、快捷键白名单与失焦放行、`Alt+F4` 退出、剪贴板/右键/拖拽、窗口与危险协议拦截、加载失败处理；
  - 更新 Worker：用内存 R2 绑定直接调用 Worker `fetch`，覆盖健康检查、CORS、旧通道地址 302、`latest.yml` 解析、HEAD、Range 断点续传、非法文件名与 404/405/416 响应。
- 构建检查：`npm run test:build:app` 用 electron-builder 生成免安装目录，`npm run test:build:worker` 用 `wrangler deploy --dry-run` 验证 Worker 能打包；CI 在跑用例前会依次执行两者。
- 测试进程会设置 `EXAM_E2E=1`，跳过 UAC 提权、自动更新与置顶巡检脚本，并为每个用例使用独立临时数据目录；正常启动不受影响。
- 测试报告输出到 `playwright-report/`，失败上下文输出到 `test-results/`，两者均已加入 `.gitignore`。

### 环境变量

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `EXAM_UPDATE_SERVER` | 更新服务根地址，覆盖默认值 | `https://ks.cxdx.dpdns.org` |
| `EXAM_UPDATE_FORCE_DEV` | 设为 `1` 时开发态也执行更新检测 | 未设置 |
| `EXAM_DATA_DIR` | 覆盖本地数据目录，供测试或临时脚本使用 | 未设置，使用 `userData` |
| `EXAM_ALLOW_REMOTE_DEBUG` | 设为 `1` 时保留远程调试端口（E2E 使用） | 未设置 |
| `EXAM_E2E` | 设为 `1` 时跳过提权、自动更新与置顶巡检脚本（E2E 使用） | 未设置 |

## 打包

```powershell
npm run dist       # 辅助安装包，输出 创新队考试系统-安装包-<version>.exe
npm run dist:zip   # 免安装，输出 创新队考试系统-免安装-<version>.zip
npm run dist:all   # 依次构建以上两个产物
```

- 所有命令均带 `--publish never`，不会隐式发布。
- 产物输出到 `dist/`，安装包同时生成 `latest.yml` 与 `.blockmap`，供 electron-updater 使用。
- 安装包为 NSIS 辅助安装（`oneClick: false`）：安装时选择当前用户或所有用户、修改安装目录，并勾选是否创建桌面/开始菜单快捷方式；安装器界面为简体中文。
- 默认以当前用户权限启动安装器，只有选择全机安装时才请求 UAC。
- 两种安装方式都会注册 `.cxdkh` 文件关联，双击考试配置文件即可启动应用并导入；卸载时可选择是否删除应用数据（默认删除）。
- 免安装 zip 不写注册表，双击 `.cxdkh` 不会自动关联，需使用主界面「导入考试」按钮。
- 若在中文路径、杀软实时防护开启的环境下构建失败（`EPERM`、`Can't open output file`），可先 `win-unpacked` 打包，再用 `electron-builder --prepackaged` 在临时 ASCII 目录输出，最后重命名产物。

## 自动更新

### 客户端流程

1. 启动 5 秒后自动检测一次（仅启动时检测，不轮询）；自动检测方式可在设置中选择「自动检测（弹窗）」「仅通知」或「仅手动」；设置页可随时手动检测。
2. 识别安装版：安装根目录存在 `Uninstall *.exe` 即视为安装版（electron-builder 可能把文件名转成 ASCII）；免安装 zip 版返回不支持。允许自定义安装目录后不再用路径判断。
3. 请求 `GET <server>/config` 获取版本号、`feedUrl` 与更新说明，与本地版本逐段比较。
4. 有新版本时弹窗询问，确认后创建独立下载进度窗口，停止全屏巡检并隐藏主窗口。
5. 下载支持实时进度、任务栏进度、取消与失败重试；完成后二次确认「立即重启 / 稍后」。
6. 选择立即重启则调用 `quitAndInstall`，并把当前安装目录传给安装器，避免自定义目录在更新后丢失；同时设 30 秒看门狗：若进程未退出则恢复主界面，避免更新流程锁死考试入口。
7. 考试中或更新流程中不触发检测，避免打断考试。

### 更新服务（Cloudflare Worker + R2）

| 接口 | 说明 |
| --- | --- |
| `GET /health` | 健康检查 |
| `GET /config` | 解析 `latest.yml`，返回 `version`、`feedUrl`、`downloadUrl`、`releasedAt` |
| `GET /update/latest.yml` | 原样返回清单，`no-store` |
| `GET\|HEAD /update/:file` | 分发安装包与 blockmap，支持 Range 断点续传 |
| `GET /config/:channel` | 旧版带通道地址，302 到 `/config` |
| `GET /update/:channel/latest.yml` | 旧版带通道地址，302 到 `/update/latest.yml` |
| `GET\|HEAD /update/:channel/:file` | 旧版带通道地址，302 到 `/update/:file` |
| `GET /update/:channel` | 旧版通道根地址，302 到 `/update` |

- 已取消 `allusers` / `currentuser` 通道，所有安装版共用一个更新源；旧版客户端请求带通道地址时由 Worker 302 到新地址，仍可正常检查与下载更新。
- R2 键结构：根目录下的 `latest.yml`、安装包与 blockmap。
- `worker/wrangler.toml` 绑定 R2 桶 `exam-updates`，并以 `ks.cxdx.dpdns.org` 作为自定义域（`workers.dev` 域名在国内不可直连）。

### 发布到 R2

```powershell
node worker/scripts/publish.mjs --dir dist
```

| 参数 | 说明 |
| --- | --- |
| `--dir` | 产物目录，默认 `<cwd>/dist` |
| `--bucket` | R2 桶名，默认 `exam-updates` |
| `--dry-run` | 只打印上传计划 |
| `--no-prune` | 跳过发布后的历史版本清理 |

上传 `latest.yml`、安装包与 blockmap 后，脚本会列举桶内全部对象，删除不在本次发布清单中的历史版本与已废弃的通道目录，仅保留最新一套文件。清理依赖 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID`，缺失时只打印警告，不阻塞发布。

## GitHub Actions

### 构建与发布（build-windows.yml）

`build-windows.yml`（手动触发 `workflow_dispatch`）依次执行：

1. 检出代码、安装 Node 24 与依赖，安装 `wrangler`
2. 读取 `package.json` 版本号，生成 `v<version>` 标签
3. 构建单一辅助安装包：`npm run dist` → 上传 R2 根目录
4. `npm run dist:zip` 构建免安装版
5. `wrangler deploy` 部署更新 Worker
6. 创建或更新 GitHub Release，并以 ASCII 文件名上传 `.exe` / `.zip`

需要在仓库 Secrets 中配置：

| Secret | 用途 |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | R2 上传、清理与 Worker 部署 |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 账户标识 |

工作流不依赖本地 `wrangler login`；R2 桶名通过 `env.R2_BUCKET` 指定。

### E2E 测试（e2e.yml）

`e2e.yml` 在每次 `push` 与 `pull_request` 时自动运行，也可通过 `workflow_dispatch` 手动触发：

1. 检出代码，安装 Node 24 与依赖（设置 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`，不下载 Playwright 浏览器）
2. 安装 `wrangler`，安装前先执行 `npm config set allow-scripts=esbuild,workerd`
3. 构建检查：`npm run test:build:app`（electron-builder 目录打包）与 `npm run test:build:worker`（Worker dry-run）
4. 执行 `npm run test:e2e`
5. 失败时上传 `playwright-report/` 与 `test-results/` 供排查

工作流运行在 `windows-latest`，使用真实 Electron 窗口、托盘与全屏能力；Worker 用例使用内存 R2 绑定，不需要 Cloudflare 凭据或额外 Secrets。

## 本地数据

- 路径：`%APPDATA%\创新队考试系统\data.json`（`app.getPath('userData')`）。
- 内容：考试列表（含内置考试与最近使用时间）、主题、界面缩放、关闭行为、窗口位置与上次页面、启动与托盘设置、通知与提示开关、考试排序与自定义顺序、更新检测方式。
- 更新缓存：`%LOCALAPPDATA%\chuangxindui-exam-system-updater`。
- 卸载时勾选「同时删除应用数据」会删除当前用户的上述数据与更新缓存；不勾选则保留。
- 写入采用临时文件 + 重命名的原子方式，失败时退化为直接写入；文件损坏会自动备份为 `data.json.bak-<时间戳>` 后重建默认数据。

## 已知限制

- `Alt+Tab`、`Win`、`Ctrl+Alt+Del` 等系统级快捷键由操作系统优先处理，应用层无法拦截。
- 全屏置顶巡检会处理第三方窗口，输入法候选框、任务栏、开始菜单及本应用弹窗会在排除名单内。
- 当前用户安装只降低安装阶段权限，应用运行仍需管理员权限；首次启动仍可能出现 UAC。
- 开机自启动仅在 Windows 安装版（打包态）写入系统启动项，开发态与 E2E 测试不会修改系统设置。
- 界面缩放只作用于主界面，考试页面与更新进度窗口保持原样。
- 窗口位置记忆仅在保存的位置仍位于某个显示器内时恢复，否则回到默认尺寸居中显示。
- 免安装 zip 版不支持自动更新，需下载安装包升级。
- 免安装 zip 版无 `.cxdkh` 文件关联，双击配置文件无法自动导入，需用主界面「导入考试」按钮手动导入。
- 客户端启用内容保护会导致第三方软件无法捕获考试窗口画面，当前已按要求放开（`setContentProtection(false)`）。
- E2E 测试会启动真实 Electron 窗口与系统托盘，需要带桌面会话的 Windows 环境，无法在无图形界面的服务器上运行。

## 许可证

本项目采用 GNU Affero General Public License v3.0，详见 [LICENSE](LICENSE)。
