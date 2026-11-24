# Tasks

- [x] Task 1: 实现管理员检测与 UAC 提权重启
  - [x] SubTask 1.1: 在 `main.js` 新增管理员身份检测函数（无控制台窗口闪烁，失败时回退到 PowerShell 主体身份检测）
  - [x] SubTask 1.2: 新增提权重启函数，使用 PowerShell `Start-Process -Verb RunAs` 启动自身；打包态透传原参数，开发态追加应用目录；统一追加 `--elevated` 标记
  - [x] SubTask 1.3: 在注册窗口创建之前接入启动判断：管理员直接进入现有流程；非管理员执行提权重启
  - [x] SubTask 1.4: 提权成功时原进程立即退出且不创建窗口、不启动置顶巡检
- [x] Task 2: 实现提权失败弹窗、退出与防循环
  - [x] SubTask 2.1: 提权失败（命令失败或用户取消 UAC）时，在 `app.whenReady()` 后弹出原生错误对话框，提示需以管理员身份运行，确认后以非 0 退出码退出
  - [x] SubTask 2.2: 带 `--elevated` 仍为非管理员时不再二次提权，直接走失败提示与退出
  - [x] SubTask 2.3: 新增环境变量测试开关 `EXAM_FORCE_ELEVATION` 与 `EXAM_SIMULATE_ELEVATION_FAIL`，未设置时不影响正常启动
- [x] Task 3: 本机验证（UAC 已关闭，仅验证提权相关逻辑）
  - [x] SubTask 3.1: 正常启动验证：检测为管理员，无 UAC、无二次启动，界面正常全屏
  - [x] SubTask 3.2: `EXAM_FORCE_ELEVATION=1` 验证提权重启：新进程出现、带 `--elevated`、原进程退出、仅一个考试窗口
  - [x] SubTask 3.3: `EXAM_FORCE_ELEVATION=1` + `EXAM_SIMULATE_ELEVATION_FAIL=1` 验证失败弹窗与退出码
  - [x] SubTask 3.4: `EXAM_FORCE_ELEVATION=1` + `--elevated` 验证不再二次提权、直接失败提示
  - [x] SubTask 3.5: 回归验证提权成功后的全屏、键盘锁定、置顶巡检、F11、Alt+F4
- [x] Task 4: 重新构建并验证打包产物
  - [x] SubTask 4.1: 重新构建全机安装包、当前用户安装包、免安装 zip（清除 `CI`/`GH_TOKEN`，使用 `--publish never`）
  - [x] SubTask 4.2: 在 `dist\win-unpacked` 下用强制开关验证打包态提权重启与失败弹窗
  - [x] SubTask 4.3: 核对产物不含测试残留，进程退出后无巡检残留

# Task Dependencies
- Task 2 依赖 Task 1
- Task 3 依赖 Task 1、Task 2
- Task 4 依赖 Task 3
