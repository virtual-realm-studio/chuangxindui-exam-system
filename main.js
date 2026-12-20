const {
  app,
  BrowserWindow,
  Menu,
  session,
  screen,
  shell,
  dialog,
  desktopCapturer,
  ipcMain,
  nativeTheme,
  net,
  webContents: webContentsModule
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');
const store = require('./store');
const shellSession = require('./session');
const practiceStore = require('./practice-store');
const preflight = require('./preflight');
const { createExamWindow } = require('./exam-window');
const { createTray } = require('./tray');
const { scheduleUpdateCheck, checkForUpdatesNow, getUpdateStatus } = require('./updater');
const updateWindow = require('./update-window');
const { checkUrlReachable, describeNetworkError } = require('./net-diagnostics');
const { systemSound } = require('./system-sound');
const examPackage = require('./exam-package');
const timeWindow = require('./time-window');
const diagnosticBundle = require('./diagnostic-bundle');
const diagnosticState = require('./diagnostic-state');

// 默认移除远程调试端口，除非显式允许（考试环境禁止调试）
const ALLOW_REMOTE_DEBUG_ENV = 'EXAM_ALLOW_REMOTE_DEBUG';
if (process.env[ALLOW_REMOTE_DEBUG_ENV] !== '1') {
  app.commandLine.removeSwitch('remote-debugging-port');
}

// E2E 测试开关：仅测试进程设置，跳过 CI 无法满足的提权与自动更新调度
const E2E_MODE = process.env.EXAM_E2E === '1';

const APP_NAME = '创新队考试系统';
const APP_USER_MODEL_ID = 'org.cxdx.kh';
// 开发态使用独立标识：Electron 会为开发运行在开始菜单创建以 Electron 命名的快捷方式，
// 若沿用正式 AUMID，Windows 会把安装版的任务栏与通知也识别成 Electron
const DEV_APP_USER_MODEL_ID = 'org.cxdx.kh.dev';

const ICON_FILE = path.join(__dirname, 'favicon.ico');
const HOME_FILE = path.join(__dirname, 'home.html');
const HOME_PRELOAD_FILE = path.join(__dirname, 'home-preload.js');

const ELEVATED_FLAG = '--elevated';
const FORCE_ELEVATION_ENV = 'EXAM_FORCE_ELEVATION';
const SIMULATE_ELEVATION_FAIL_ENV = 'EXAM_SIMULATE_ELEVATION_FAIL';

// 关闭主界面与退出考试后的托盘提示
const HIDDEN_NOTIFY_BODY = '应用已隐藏到系统托盘，双击托盘图标或右键托盘图标可重新打开';
const EXAM_EXIT_NOTIFY_BODY = '已退出考试，应用仍在系统托盘运行，双击托盘图标或右键托盘图标可重新打开';

// 考试配置文件（.cxdkh）导入导出
const EXAM_FILE_EXT = '.cxdkh';
const EXAM_FILE_MAX_BYTES = 256 * 1024;
const EXAM_FILE_FILTER = [{ name: '创新队考试配置文件', extensions: ['cxdkh'] }];

// 考试配置方案（个性化设置 + 全部自定义考试）
const PROFILE_FILE_EXT = '.cxdprofile';
const PROFILE_FILE_MAX_BYTES = 1024 * 1024;
const PROFILE_FILE_FILTER = [{ name: '创新队考试配置方案', extensions: ['cxdprofile'] }];

// 批量导入考试 CSV
const CSV_FILE_EXT = '.csv';
const CSV_FILE_MAX_BYTES = 1024 * 1024;
const CSV_FILE_FILTER = [{ name: '考试批量导入 CSV', extensions: ['csv'] }];

// 诊断信息导出
const DIAG_FILE_FILTER = [{ name: '诊断信息文本', extensions: ['txt'] }];
const DIAGNOSTIC_BUNDLE_FILE_FILTER = [{ name: '诊断包', extensions: ['zip'] }];
const DIAGNOSTIC_ERROR_SIGNATURE_WINDOW_MS = 10 * 60 * 1000;
const DIAGNOSTIC_NOTICE_MAIN_CRASH_MESSAGE = '上次运行未正常结束。是否生成诊断包反馈给组织者？';
const DIAGNOSTIC_NOTICE_DETAIL = '生成前会展示收集范围与隐私说明；诊断包只保存在本地，不会自动上传。';
const IMPORT_EXAM_BLOCKED_BODY = '考试进行中，无法导入考试配置';
const PROFILE_IMPORT_BLOCKED_EXAM_BODY = '考试进行中，无法导入配置方案';
const PROFILE_IMPORT_BLOCKED_UPDATE_BODY = '正在更新，暂时无法导入配置方案';
const PACKAGE_IMPORT_BLOCKED_EXAM_BODY = '考试进行中，无法导入考试包';
const PACKAGE_IMPORT_BLOCKED_UPDATE_BODY = '正在更新，暂时无法导入考试包';
const PACKAGE_FILE_FILTER = [{ name: '创新队考试包', extensions: ['zip'] }];

// 练习模式（设备彩排）提示文案
const PRACTICE_BLOCKED_BY_EXAM_BODY = '考试进行中，无法开始设备彩排';
const PRACTICE_BLOCKS_EXAM_BODY = '彩排进行中，请先结束设备彩排';
const PRACTICE_IMPORT_CONFIG_BLOCKED_BODY = '彩排进行中，无法导入考试配置';
const PRACTICE_IMPORT_PROFILE_BLOCKED_BODY = '彩排进行中，无法导入配置方案';
const PRACTICE_IMPORT_PACKAGE_BLOCKED_BODY = '彩排进行中，无法导入考试包';
const PRACTICE_EXPORT_PACKAGE_BLOCKED_BODY = '彩排进行中，暂时无法导出考试包';
const PRACTICE_UPDATE_BLOCKED_BODY = '彩排进行中，暂时无法检查更新';
const PRACTICE_BUSY_UPDATE_BODY = '正在更新，暂时无法开始设备彩排';
const PRACTICE_BUSY_PACKAGE_BODY = '正在处理考试包，暂时无法开始设备彩排';
const PRACTICE_BUSY_PROFILE_BODY = '正在导入配置方案，暂时无法开始设备彩排';
const PRACTICE_RECOVERED_TOAST_BODY = '上次设备彩排未正常结束，已清理临时数据';

const WINDOW_BACKGROUNDS = {
  light: '#f3f5fa',
  dark: '#121821'
};

const DEFAULT_WINDOW_WIDTH = 1100;
const DEFAULT_WINDOW_HEIGHT = 720;
const MIN_WINDOW_WIDTH = 900;
const MIN_WINDOW_HEIGHT = 600;

// 按主题设置解析窗口底色；system 跟随系统当前深浅色
function resolveThemeBackground(theme) {
  if (theme === 'dark') {
    return WINDOW_BACKGROUNDS.dark;
  }
  if (theme === 'light') {
    return WINDOW_BACKGROUNDS.light;
  }
  return nativeTheme.shouldUseDarkColors ? WINDOW_BACKGROUNDS.dark : WINDOW_BACKGROUNDS.light;
}

// 通过令牌完整性级别判断是否已是管理员；失败时回退到 PowerShell 主体身份检测
function isRunningAsAdmin() {
  try {
    const result = spawnSync('whoami.exe', ['/groups'], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 5000
    });
    if (!result.error && typeof result.stdout === 'string' && result.stdout) {
      return result.stdout.includes('S-1-16-12288');
    }
  } catch (err) {
    // 继续尝试 PowerShell 检测
  }

  try {
    const result = spawnSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-WindowStyle',
      'Hidden',
      '-Command',
      "if (([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { 'true' } else { 'false' }"
    ], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 8000
    });
    return String(result.stdout || '').trim().toLowerCase() === 'true';
  } catch (err) {
    return false;
  }
}

// 开发态判定：Electron 45 中 app.isPackaged 在 electron.exe 直接启动时可能误报为 true
function isDefaultAppLaunch() {
  return Boolean(process.defaultApp);
}

// 旧版开发态曾使用正式 AUMID，Electron 会在开始菜单留下 Electron.lnk，
// 使安装版的任务栏图标与通知被识别为 Electron；安装版启动时清理该遗留快捷方式
const STALE_DEV_SHORTCUT_NAME = 'Electron.lnk';

function cleanupStaleDevShortcut() {
  if (process.platform !== 'win32' || isDefaultAppLaunch()) {
    return;
  }

  try {
    const shortcut = path.join(
      app.getPath('appData'),
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs',
      STALE_DEV_SHORTCUT_NAME
    );
    if (!fs.existsSync(shortcut)) {
      return;
    }

    // 仅删除同时带有本应用正式 AUMID 且指向 electron.exe 的快捷方式，避免误删其他快捷方式
    const content = fs.readFileSync(shortcut);
    const hasAppId = content.includes(Buffer.from(APP_USER_MODEL_ID, 'utf16le'));
    const hasElectronTarget =
      content.toString('latin1').toLowerCase().includes('electron.exe') ||
      content.includes(Buffer.from('electron.exe', 'utf16le'));
    if (!hasAppId || !hasElectronTarget) {
      return;
    }

    fs.unlinkSync(shortcut);
  } catch (err) {
    console.warn('[main] 清理遗留 Electron 快捷方式失败：', err && err.message ? err.message : err);
  }
}

// 打包态透传用户参数；开发态带应用目录；统一追加提权标记
function buildElevatedArguments() {
  const isDev = isDefaultAppLaunch();
  const userArgs = process.argv.slice(isDev ? 2 : 1).filter((arg) => arg !== ELEVATED_FLAG);
  const args = isDev ? [app.getAppPath(), ...userArgs] : userArgs;
  args.push(ELEVATED_FLAG);
  return args;
}

function quotePowerShellLiteral(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

// 按 Windows 命令行规则引用单个参数，保证空格、引号、&、'、# 与中文路径提权后原样传递
function quoteWindowsArgument(value) {
  const text = String(value);
  if (!text) {
    return '""';
  }
  if (!/[\s"]/.test(text)) {
    return text;
  }
  let result = '"';
  let backslashes = 0;
  for (const ch of text) {
    if (ch === '\\') {
      backslashes += 1;
    } else if (ch === '"') {
      result += '\\'.repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
    } else {
      if (backslashes) {
        result += '\\'.repeat(backslashes);
        backslashes = 0;
      }
      result += ch;
    }
  }
  if (backslashes) {
    result += '\\'.repeat(backslashes * 2);
  }
  return result + '"';
}

// 通过 UAC 以管理员身份重新启动自身；成功返回 true
function relaunchElevated() {
  const exePath = process.execPath;
  const workingDirectory = isDefaultAppLaunch() ? app.getAppPath() : path.dirname(process.execPath);
  const argumentLine = buildElevatedArguments().map(quoteWindowsArgument).join(' ');
  // 提权后的进程不继承测试开关，避免强制分支在子进程再次触发
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Remove-Item Env:EXAM_FORCE_ELEVATION -ErrorAction SilentlyContinue',
    'Remove-Item Env:EXAM_SIMULATE_ELEVATION_FAIL -ErrorAction SilentlyContinue',
    `$proc = Start-Process -FilePath ${quotePowerShellLiteral(exePath)} -ArgumentList ${quotePowerShellLiteral(argumentLine)} -WorkingDirectory ${quotePowerShellLiteral(workingDirectory)} -Verb RunAs -PassThru`,
    '$null = $proc'
  ].join('; ');

  try {
    const result = spawnSync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-WindowStyle',
      'Hidden',
      '-Command',
      script
    ], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 120000
    });
    return !result.error && result.status === 0;
  } catch (err) {
    return false;
  }
}

// 提权失败提示：必须在 app ready 后显示，确认后以非 0 退出码退出
function showElevationFailureDialog(reason) {
  const detail = reason
    ? `${reason}\n\n请确认 UAC 提权后再试，或右键选择“以管理员身份运行”。`
    : '请确认 UAC 提权后再试，或右键选择“以管理员身份运行”。';
  app.whenReady().then(() => {
    dialog.showMessageBoxSync({
      type: 'error',
      title: APP_NAME,
      message: '需要以管理员身份运行',
      detail,
      buttons: ['确定'],
      defaultId: 0,
      noLink: true
    });
    app.exit(1);
  });
}

// 返回 true 表示可以继续正常启动；false 表示已进入提权或失败退出流程
function ensureAdministrator() {
  // 测试环境不弹 UAC，避免 CI 无人值守时阻塞
  if (E2E_MODE) {
    return true;
  }

  const forced = process.env[FORCE_ELEVATION_ENV] === '1';
  if (!forced && isRunningAsAdmin()) {
    return true;
  }

  if (process.argv.includes(ELEVATED_FLAG)) {
    showElevationFailureDialog('当前进程仍未获得管理员权限，提权未生效。');
    return false;
  }

  if (process.env[SIMULATE_ELEVATION_FAIL_ENV] === '1') {
    showElevationFailureDialog('已模拟提权失败（测试开关）。');
    return false;
  }

  if (relaunchElevated()) {
    app.exit(0);
    return false;
  }

  showElevationFailureDialog('UAC 提权请求被取消或执行失败。');
  return false;
}

app.setName(APP_NAME);
Menu.setApplicationMenu(null);
app.setAppUserModelId(isDefaultAppLaunch() ? DEV_APP_USER_MODEL_ID : APP_USER_MODEL_ID);

// E2E：单实例锁与缓存随用例独立数据目录隔离，避免并行/连续启动互相干扰
if (E2E_MODE && process.env.EXAM_DATA_DIR) {
  app.setPath('userData', process.env.EXAM_DATA_DIR);
}

let homeWindow = null;
let examWindow = null;
let currentExam = null;
let practiceWindow = null;
let practiceExam = null;
let practiceRuntime = null;
let lastPracticeCheck = null;
let pendingPracticeNotice = null;
let practiceExitDialogOpen = false;
let practiceCheckSeq = 0;
let profileImportActive = false;
let packageImportActive = false;
let appTray = null;
let isQuitting = false;
let updateFlowActive = false;
// 考试包导出进行中：主进程防重、阻止自动更新检查与手动更新
let packageExportTask = null;
// 诊断包生成任务与主界面模态框显隐状态（全局同一时刻仅允许一个任务/模态框）
let diagnosticBundleTask = null;
let diagnosticModalVisible = false;
let diagnosticSaveInProgress = false;
let diagnosticOpenGuardUntil = 0;
const diagnosticErrorSignatures = new Map();
// 主进程异常退出、渲染进程崩溃提示状态（仅当前运行期）
let startupExamStarting = false;
let mainCrashPromptInFlight = false;
let pendingRendererCrashNotice = null;
let homeRendererCrashReloaded = false;
let homeRendererCrashPromptedInRun = false;
let sessionHeartbeatTimer = null;
let emergencyExitDialogOpen = false;
// 仅 E2E 使用的显示器覆盖，用于验证副屏遮挡逻辑
let e2eDisplaysOverride = null;

function isUsable(win) {
  return Boolean(win) && !win.isDestroyed();
}

function getHomeWindow() {
  return isUsable(homeWindow) ? homeWindow : null;
}

function getFormalExamWindow() {
  return isUsable(examWindow) ? examWindow : null;
}

function getPracticeWindow() {
  return isUsable(practiceWindow) ? practiceWindow : null;
}

// 同一时间最多一个考试窗口（正式或彩排）；调用方通过 isPracticeActive() 区分
function getExamWindow() {
  return getFormalExamWindow() || getPracticeWindow();
}

function isPracticeActive() {
  return Boolean(getPracticeWindow()) || Boolean(practiceRuntime && !practiceRuntime.finalized);
}

/* =========================================================
   主界面窗口
   ========================================================= */

// 主题为 system 或系统深浅色变化时，同步主窗口底色
function applyHomeThemeBackground() {
  const home = getHomeWindow();
  if (!home) {
    return;
  }
  try {
    home.setBackgroundColor(resolveThemeBackground(store.getTheme()));
  } catch (err) {
    console.warn('[main] 同步主界面背景色失败：', err && err.message ? err.message : err);
  }
}

// 把设置中的界面缩放应用到主界面；缩放只作用于主界面，不影响进度窗口与考试窗口
function applyUiScaleToWindow(win) {
  if (!isUsable(win)) {
    return;
  }
  const scale = store.getUiScale();
  try {
    win.webContents.setZoomFactor(scale / 100);
  } catch (err) {
    console.warn('[main] 应用界面缩放失败：', err && err.message ? err.message : err);
  }
}

// 读取上次窗口状态；不记住窗口或位置已不在任何屏幕内时回到默认尺寸并居中
function resolveInitialWindowBounds() {
  const fallback = { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT };
  if (!store.getRememberWindow()) {
    return fallback;
  }

  const saved = store.getWindowBounds();
  if (!saved) {
    return fallback;
  }

  const width = Math.max(MIN_WINDOW_WIDTH, Math.round(saved.width));
  const height = Math.max(MIN_WINDOW_HEIGHT, Math.round(saved.height));

  let visible = false;
  try {
    visible = screen.getAllDisplays().some((display) => {
      const area = display.workArea;
      const overlapX = Math.min(saved.x + width, area.x + area.width) - Math.max(saved.x, area.x);
      const overlapY = Math.min(saved.y + height, area.y + area.height) - Math.max(saved.y, area.y);
      return overlapX >= 120 && overlapY >= 80;
    });
  } catch (err) {
    visible = false;
  }

  if (!visible) {
    return { width, height };
  }

  return {
    width,
    height,
    x: Math.round(saved.x),
    y: Math.round(saved.y),
    maximized: Boolean(saved.maximized)
  };
}

let homeBoundsTimer = null;

function saveHomeWindowBounds(win) {
  if (!isUsable(win) || win !== homeWindow) {
    return;
  }
  if (!store.getRememberWindow()) {
    return;
  }
  try {
    // 最小化与全屏时不记录尺寸，避免把异常状态写回
    if (win.isMinimized() || win.isFullScreen()) {
      return;
    }
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) {
      return;
    }
    store.setWindowBounds({
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      maximized
    });
  } catch (err) {
    console.warn('[main] 保存主界面窗口位置失败：', err && err.message ? err.message : err);
  }
}

function scheduleSaveHomeWindowBounds(win) {
  if (homeBoundsTimer) {
    clearTimeout(homeBoundsTimer);
  }
  homeBoundsTimer = setTimeout(() => {
    homeBoundsTimer = null;
    saveHomeWindowBounds(win);
  }, 400);
}

// 主界面：普通窗口，无键盘锁定、无置顶巡检
function createHomeWindow(options) {
  const opts = options || {};
  const showOnReady = opts.showOnReady !== false;
  const bounds = resolveInitialWindowBounds();

  const windowOptions = {
    width: bounds.width,
    height: bounds.height,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false,
    autoHideMenuBar: true,
    title: APP_NAME,
    icon: ICON_FILE,
    backgroundColor: resolveThemeBackground(store.getTheme()),
    webPreferences: {
      devTools: false,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
      preload: HOME_PRELOAD_FILE
    }
  };
  if (typeof bounds.x === 'number' && typeof bounds.y === 'number') {
    windowOptions.x = bounds.x;
    windowOptions.y = bounds.y;
  }

  const win = new BrowserWindow(windowOptions);

  homeWindow = win;
  win.__restoreMaximized = Boolean(bounds.maximized) || store.getStartMaximized();
  win.setMenuBarVisibility(false);
  // 保持允许截屏与屏幕共享
  win.setContentProtection(false);
  applyUiScaleToWindow(win);

  const { webContents } = win;
  let pendingHomeCrashNotice = false;

  webContents.on('did-finish-load', () => {
    if (win.isDestroyed()) {
      return;
    }
    applyUiScaleToWindow(win);
    try {
      diagnosticState.markRunReady();
    } catch (err) {
      // 运行状态写入失败不影响主界面
    }
    if (pendingHomeCrashNotice) {
      pendingHomeCrashNotice = false;
      if (!homeRendererCrashPromptedInRun) {
        homeRendererCrashPromptedInRun = true;
        setTimeout(() => {
          if (isQuitting || !getHomeWindow()) {
            return;
          }
          sendToHome('home:diagnostic-notice', {
            kind: 'home-crash',
            trigger: 'home-crash-prompt',
            message: '检测到主界面异常退出，是否生成诊断包？',
            detail: DIAGNOSTIC_NOTICE_DETAIL
          });
        }, 120);
      }
    }
    if (pendingPracticeNotice) {
      const notice = pendingPracticeNotice;
      pendingPracticeNotice = null;
      setTimeout(() => {
        if (isQuitting) {
          return;
        }
        sendToHome('home:practice-notice', { message: notice });
      }, 120);
    }
    // 等 ready-to-show/show 完成后再判断主界面是否可见，避免误判为最小化启动
    setTimeout(() => {
      if (!isQuitting) {
        deliverPostExamDiagnosticNotices();
      }
    }, 250);
  });

  webContents.on('render-process-gone', (_event, details) => {
    if (isQuitting || win.isDestroyed()) {
      return;
    }
    const reason = details && details.reason ? String(details.reason) : 'unknown';
    if (reason === 'clean-exit') {
      return;
    }
    const canReload = !homeRendererCrashReloaded;
    try {
      store.recordAudit('home-crash', { reason, recovered: canReload });
    } catch (err) {
      // 审计失败不影响主界面恢复
    }
    if (!canReload) {
      return;
    }
    homeRendererCrashReloaded = true;
    pendingHomeCrashNotice = true;
    try {
      webContents.reload();
    } catch (err) {
      pendingHomeCrashNotice = false;
      console.warn('[main] 主界面崩溃后重载失败：', err && err.message ? err.message : err);
    }
  });

  win.on('page-title-updated', (event) => {
    event.preventDefault();
    win.setTitle(APP_NAME);
  });

  win.once('ready-to-show', () => {
    if (win.isDestroyed()) {
      return;
    }
    if (!showOnReady) {
      return;
    }
    if (win.__restoreMaximized) {
      try {
        win.maximize();
      } catch (err) {
        // 忽略最大化失败
      }
      win.__restoreMaximized = false;
    }
    win.show();
    win.focus();
    setTimeout(() => {
      if (!isQuitting) {
        deliverPostExamDiagnosticNotices();
      }
    }, 80);
  });

  win.on('show', () => {
    setTimeout(() => {
      if (!isQuitting) {
        deliverPostExamDiagnosticNotices();
      }
    }, 80);
  });

  // 主界面只显示本地页面，禁止新窗口与页面跳转
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });

  ['resize', 'move', 'maximize', 'unmaximize'].forEach((eventName) => {
    win.on(eventName, () => scheduleSaveHomeWindowBounds(win));
  });

  // 关闭按钮 / Alt+F4：按设置隐藏到托盘或退出；托盘不可用或正在退出时放行
  win.on('close', (event) => {
    if (homeBoundsTimer) {
      clearTimeout(homeBoundsTimer);
      homeBoundsTimer = null;
    }
    saveHomeWindowBounds(win);

    if (isQuitting || !appTray) {
      return;
    }
    event.preventDefault();
    if (store.getCloseBehavior() === 'quit') {
      quitApp();
      return;
    }
    win.hide();
    if (store.getNotifications().hideToTray) {
      appTray.notify(HIDDEN_NOTIFY_BODY);
    }
  });

  win.on('closed', () => {
    if (homeBoundsTimer) {
      clearTimeout(homeBoundsTimer);
      homeBoundsTimer = null;
    }
    if (homeWindow === win) {
      homeWindow = null;
    }
  });

  win.loadFile(HOME_FILE).catch((err) => {
    console.warn('[main] 加载主界面失败：', err && err.message ? err.message : err);
  });

  return win;
}

// 主界面未加载完时把导航指令挂到 did-finish-load 之后
function sendNavigate(win, view) {
  const contents = win && !win.isDestroyed() ? win.webContents : null;
  if (!contents || contents.isDestroyed()) {
    return;
  }

  const deliver = () => {
    if (contents.isDestroyed()) {
      return;
    }
    contents.send('home:navigate', view);
  };

  if (contents.isLoading()) {
    contents.once('did-finish-load', deliver);
    return;
  }
  deliver();
}

// 主界面未加载完时把消息挂到 did-finish-load 之后
function sendToHome(channel, payload) {
  const win = getHomeWindow();
  if (!win) {
    return;
  }

  const contents = win.webContents;
  if (contents.isDestroyed()) {
    return;
  }

  const deliver = () => {
    if (contents.isDestroyed()) {
      return;
    }
    contents.send(channel, payload);
  };

  if (contents.isLoading()) {
    contents.once('did-finish-load', deliver);
    return;
  }
  deliver();
}

function showHomeWindow(view) {
  let win = getHomeWindow();

  if (win) {
    if (win.isMinimized()) {
      win.restore();
    }
    if (win.__restoreMaximized && !win.isMaximized()) {
      try {
        win.maximize();
      } catch (err) {
        // 忽略最大化失败
      }
      win.__restoreMaximized = false;
    }
    win.show();
    win.focus();
  } else {
    // 新建窗口由 ready-to-show 负责显示，避免页面未就绪时闪白
    win = createHomeWindow();
  }

  if (view) {
    sendNavigate(win, view);
  }
}

/* =========================================================
   托盘
   ========================================================= */

function focusExam() {
  const win = getExamWindow();
  if (!win) {
    return;
  }
  // 不强制全屏：F11 退出全屏后的状态需要保留
  win.show();
  win.focus();
}

function focusPracticeWindow() {
  const win = getPracticeWindow();
  if (win) {
    win.show();
    win.focus();
    return true;
  }
  if (!appTray) {
    console.warn('[main] 托盘不可用，无法聚焦已有彩排窗口');
  }
  return false;
}

function openApp() {
  if (getExamWindow()) {
    focusExam();
    return;
  }
  if (updateFlowActive && updateWindow.focusWindow()) {
    return;
  }
  showHomeWindow();
}

function openSettings() {
  if (updateFlowActive && updateWindow.focusWindow()) {
    return;
  }
  if (getExamWindow()) {
    focusExam();
    return;
  }
  showHomeWindow('settings');
}

function quitApp() {
  isQuitting = true;
  try {
    diagnosticState.markCleanExit();
  } catch (err) {
    // 退出状态写入失败不影响退出
  }
  if (isPracticeActive()) {
    // 练习结束或应用退出：先同步落盘 interrupted 与 practice-end，不触碰正式 session.json
    finalizePracticeOnQuit();
  } else {
    // 正常退出应用：清理壳会话，避免下次启动误判为异常退出
    clearExamSession();
  }

  if (appTray) {
    appTray.destroy();
  }

  const exam = getExamWindow();
  if (exam) {
    exam.destroy();
  }

  const home = getHomeWindow();
  if (home) {
    home.destroy();
  }

  app.quit();
}

function createAppTray() {
  try {
    appTray = createTray({
      openApp,
      openSettings,
      quitApp,
      focusExam,
      focusPractice: focusPracticeWindow,
      endPractice: practiceExitFromTray,
      emergencyExit: emergencyExitFromTray,
      getClickAction: () => store.getTrayAction(),
      getNotifySilent: () => store.getNotifications().silent
    });
    appTray.setExamMode(false);
  } catch (err) {
    // 托盘不可用时主界面关闭不再隐藏，避免应用无法找回
    console.warn('[main] 创建托盘失败：', err && err.message ? err.message : err);
    appTray = null;
  }
}

/* =========================================================
   进入 / 退出考试
   ========================================================= */

function showErrorDialog(message, detail, options) {
  const parent = getHomeWindow();
  const opts = options && typeof options === 'object' ? options : {};
  const diagnostic = opts.diagnostic && typeof opts.diagnostic === 'object' ? opts.diagnostic : null;
  const dialogOptions = {
    type: 'error',
    title: APP_NAME,
    message,
    detail: detail || '',
    buttons: diagnostic ? ['确定', '生成诊断包…'] : ['确定'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  };
  const request = parent
    ? dialog.showMessageBox(parent, dialogOptions)
    : dialog.showMessageBox(dialogOptions);
  request
    .then((result) => {
      if (diagnostic && result && result.response === 1) {
        openDiagnosticBundleFromError(message, detail, diagnostic);
      }
    })
    .catch(() => {});
}

// 等主界面显示后再挂错误框，保证冷启动失败时先看到主界面
function showErrorDialogAfterHomeVisible(message, detail, options) {
  const win = getHomeWindow();
  if (!win) {
    setTimeout(() => showErrorDialogAfterHomeVisible(message, detail, options), 50);
    return;
  }
  let delivered = false;
  const deliver = () => {
    if (delivered) {
      return;
    }
    delivered = true;
    setTimeout(() => showErrorDialog(message, detail, options), 150);
  };
  if (win.isVisible()) {
    deliver();
    return;
  }
  win.once('show', deliver);
  // 极端情况下主界面未能触发 show，仍保证错误可见
  setTimeout(deliver, 2000);
}

function diagnosticErrorOptions(category, trigger) {
  return {
    diagnostic: {
      trigger: trigger || 'home-error',
      category: typeof category === 'string' ? category : 'general'
    }
  };
}

function isDiagnosticBusy() {
  return Boolean(diagnosticBundleTask || diagnosticSaveInProgress);
}

function normalizeDiagnosticErrorSignature(message, detail) {
  const raw = `${message || ''}\n${String(detail || '').split(/\r?\n/)[0] || ''}`;
  return raw
    .replace(/\d{4}[-/]\d{2}[-/]\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?/g, '<TIME>')
    .replace(/[A-Za-z]:[\\/][^\s"'<>|]+/g, '<PATH>')
    .replace(/(?:\/[\w.-]+){2,}/g, '<PATH>')
    .replace(/\b\d{10,13}\b/g, '<NUM>')
    .replace(/\s+/g, ' ')
    .trim();
}

function openDiagnosticBundleFromError(message, detail, diagnostic) {
  const info = diagnostic && typeof diagnostic === 'object' ? diagnostic : {};
  const now = Date.now();
  for (const [key, at] of diagnosticErrorSignatures) {
    if (now - at > DIAGNOSTIC_ERROR_SIGNATURE_WINDOW_MS) {
      diagnosticErrorSignatures.delete(key);
    }
  }
  const signature = normalizeDiagnosticErrorSignature(message, detail);
  if (diagnosticErrorSignatures.has(signature)) {
    return false;
  }
  if (diagnosticModalVisible || isDiagnosticBusy() || now < diagnosticOpenGuardUntil) {
    return false;
  }
  diagnosticErrorSignatures.set(signature, now);
  diagnosticOpenGuardUntil = now + 400;
  showHomeWindow();
  // 错误对话框优先：同时待展示的崩溃提示合并到主界面提示条，不连续弹框也不丢失
  try {
    if (diagnosticState.getPendingCrash() && diagnosticState.consumePendingCrashPrompt()) {
      const home = getHomeWindow();
      if (home && !home.isVisible() && appTray) {
        appTray.notify('检测到上次运行异常退出，可在设置页生成诊断包');
      }
      sendToHome('home:diagnostic-notice', {
        kind: 'main-crash',
        trigger: 'main-crash-prompt',
        message: '检测到上次运行异常退出',
        detail: DIAGNOSTIC_NOTICE_MAIN_CRASH_MESSAGE
      });
    }
  } catch (err) {
    // 忽略状态清理失败
  }
  if (pendingRendererCrashNotice) {
    deliverPendingRendererCrashNotice();
  }
  openDiagnosticBundleInHome({
    trigger: info.trigger || 'home-error',
    category: info.category || 'general'
  });
  return true;
}

function openDiagnosticBundleInHome(payload) {
  const info = payload && typeof payload === 'object' ? payload : {};
  const trigger = diagnosticBundle.TRIGGERS.includes(info.trigger) ? info.trigger : 'settings';
  if (diagnosticModalVisible || isDiagnosticBusy()) {
    return false;
  }
  showHomeWindow();
  const home = getHomeWindow();
  if (!home) {
    return false;
  }
  const deliver = () => {
    if (!getHomeWindow() || diagnosticModalVisible || isDiagnosticBusy()) {
      return;
    }
    sendToHome('home:open-diagnostic-bundle', {
      trigger,
      category: typeof info.category === 'string' ? info.category : ''
    });
  };
  if (home.webContents.isLoading()) {
    home.webContents.once('did-finish-load', deliver);
  } else {
    deliver();
  }
  return true;
}

/* =========================================================
   诊断包生成、截图与崩溃提示
   ========================================================= */

function buildDiagnosticSaveOptions(nowMs, appVersion, parent) {
  const options = {
    title: '生成诊断包',
    defaultPath: path.join(
      app.getPath('documents'),
      diagnosticBundle.buildDefaultFileName(appVersion, nowMs)
    ),
    filters: DIAGNOSTIC_BUNDLE_FILE_FILTER,
    properties: ['createDirectory', 'showOverwriteConfirmation']
  };
  return { options, parent };
}

function captureWindowPng(targetWin, capturedWindow, signal) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    let onAbort = null;
    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal && onAbort && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
      onAbort = null;
    };
    const fail = (code) => {
      const err = new Error(code);
      err.code = code;
      reject(err);
    };
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    if (signal && signal.aborted) {
      finish(fail, 'cancelled');
      return;
    }
    if (signal && typeof signal.addEventListener === 'function') {
      onAbort = () => finish(fail, 'cancelled');
      signal.addEventListener('abort', onAbort, { once: true });
    }
    if (!targetWin || targetWin.isDestroyed()) {
      finish(fail, 'window-destroyed');
      return;
    }
    try {
      if (!targetWin.isVisible()) {
        finish(fail, 'window-hidden');
        return;
      }
      if (typeof targetWin.isMinimized === 'function' && targetWin.isMinimized()) {
        finish(fail, 'window-minimized');
        return;
      }
      if (!targetWin.webContents || targetWin.webContents.isDestroyed()) {
        finish(fail, 'window-unavailable');
        return;
      }
    } catch (err) {
      finish(fail, 'window-unavailable');
      return;
    }

    timer = setTimeout(() => finish(fail, 'capture-timeout'), 5000);

    Promise.resolve()
      .then(() => targetWin.webContents.capturePage())
      .then((image) => {
        if (!image || (typeof image.isEmpty === 'function' && image.isEmpty())) {
          finish(fail, 'empty-image');
          return;
        }
        try {
          let size = image.getSize();
          let buffer = image.toPNG();
          if (buffer.length > diagnosticBundle.SCREENSHOT_MAX_RAW_BYTES) {
            const maxEdge = diagnosticBundle.SCREENSHOT_MAX_EDGE;
            const longest = Math.max(size.width || 0, size.height || 0) || 1;
            const scale = Math.min(1, maxEdge / longest);
            const resized = image.resize({
              width: Math.max(1, Math.round((size.width || 1) * scale)),
              height: Math.max(1, Math.round((size.height || 1) * scale))
            });
            size = resized.getSize();
            buffer = resized.toPNG();
          }
          if (!buffer || buffer.length === 0) {
            finish(fail, 'empty-image');
            return;
          }
          if (buffer.length > diagnosticBundle.SCREENSHOT_MAX_BYTES) {
            finish(fail, 'too-large');
            return;
          }
          finish(resolve, {
            buffer,
            width: size.width || 0,
            height: size.height || 0,
            capturedWindow: capturedWindow === 'exam' ? 'exam' : 'home',
            capturedAtMs: Date.now()
          });
        } catch (err) {
          finish(fail, 'encode-failed');
        }
      })
      .catch(() => finish(fail, 'capture-failed'));
  });
}

function recordDiagnosticBundleSuccess(result) {
  try {
    store.recordAudit('diagnostic-bundle-export', {
      trigger: result.trigger,
      bytes: result.bytes,
      hasScreenshot: result.hasScreenshot === true,
      logsTruncated: result.logsTruncated === true,
      includedLogEntries: result.includedLogEntries || 0,
      formatVersion: diagnosticBundle.FORMAT_VERSION
    });
  } catch (err) {
    // 审计写入失败不影响诊断包结果
  }
}

function recordDiagnosticBundleFailure(err, trigger) {
  try {
    store.recordRuntimeLog('startup', 'diagnostic-bundle-failed', {
      level: 'error',
      message: '生成诊断包失败',
      detail: {
        code: err && err.code ? String(err.code) : 'build-failed',
        trigger: typeof trigger === 'string' ? trigger : 'settings'
      }
    });
  } catch (err2) {
    // 日志写入失败忽略
  }
}

async function runDiagnosticBundleTask(options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (diagnosticBundleTask) {
    throw new diagnosticBundle.DiagnosticError('busy', diagnosticBundle.ERRORS.busy);
  }
  const parentWin = opts.parentWin || null;
  const source = opts.source === 'exam' ? 'exam' : 'home';
  const controller = new AbortController();
  const task = {
    controller,
    source,
    targetPath: opts.targetPath,
    includeScreenshot: opts.includeScreenshot === true,
    parentWin
  };
  diagnosticBundleTask = task;
  const onParentClosed = () => {
    try {
      controller.abort();
    } catch (err) {
      // 忽略中止失败
    }
  };
  if (parentWin && typeof parentWin.once === 'function') {
    parentWin.once('closed', onParentClosed);
  }
  try {
    const captureTarget = opts.captureTarget === 'exam' ? 'exam' : 'home';
    const result = await diagnosticBundle.generateDiagnosticBundle({
      targetPath: opts.targetPath,
      appVersion: app.getVersion(),
      trigger: opts.trigger,
      includeScreenshot: opts.includeScreenshot === true,
      signal: controller.signal,
      elevated: process.argv.includes(ELEVATED_FLAG),
      nowMs: Date.now(),
      errorCategory: opts.errorCategory,
      captureScreenshot: opts.includeScreenshot === true
        ? () => captureWindowPng(
            captureTarget === 'exam' ? getFormalExamWindow() : getHomeWindow(),
            captureTarget,
            controller.signal
          )
        : null,
      onProgress: (progress) => {
        if (source === 'home' && diagnosticBundleTask === task) {
          sendToHome('home:diagnostic-bundle-progress', progress);
        }
      }
    });
    recordDiagnosticBundleSuccess(result);
    return result;
  } catch (err) {
    if (err && err.code !== 'cancelled') {
      recordDiagnosticBundleFailure(err, opts.trigger);
    }
    throw err;
  } finally {
    if (parentWin && typeof parentWin.removeListener === 'function') {
      try {
        parentWin.removeListener('closed', onParentClosed);
      } catch (err) {
        // 忽略监听移除失败
      }
    }
    if (diagnosticBundleTask === task) {
      diagnosticBundleTask = null;
    }
  }
}

async function generateDiagnosticBundleFromHome(payload) {
  if (isDiagnosticBusy()) {
    return { ok: false, error: diagnosticBundle.ERRORS.busy };
  }
  diagnosticSaveInProgress = true;
  try {
    const input = payload && typeof payload === 'object' ? payload : {};
    const trigger = diagnosticBundle.TRIGGERS.includes(input.trigger) ? input.trigger : 'settings';
    const errorCategory = diagnosticBundle.ERROR_CATEGORIES.includes(input.category) ? input.category : null;
    const includeScreenshot = input.includeScreenshot === true;
    const parent = getHomeWindow();
    const nowMs = Date.now();
    const save = buildDiagnosticSaveOptions(nowMs, app.getVersion(), parent);
    let choice;
    try {
      choice = parent
        ? await dialog.showSaveDialog(parent, save.options)
        : await dialog.showSaveDialog(save.options);
    } catch (err) {
      return { ok: false, error: diagnosticBundle.ERRORS.saveFailed };
    }
    if (!choice || choice.canceled || !choice.filePath) {
      return { cancelled: true };
    }
    const targetPath = choice.filePath.toLowerCase().endsWith('.zip')
      ? choice.filePath
      : `${choice.filePath}.zip`;

    try {
      const result = await runDiagnosticBundleTask({
        targetPath,
        trigger,
        errorCategory,
        includeScreenshot,
        source: 'home',
        parentWin: parent,
        captureTarget: 'home'
      });
      return {
        ok: true,
        fileName: result.fileName,
        path: result.path,
        bytes: result.bytes,
        appVersion: result.appVersion,
        hasScreenshot: result.hasScreenshot,
        screenshotStatus: result.screenshotStatus,
        screenshotErrorCode: result.screenshotErrorCode,
        logsTruncated: result.logsTruncated,
        includedLogEntries: result.includedLogEntries,
        droppedEntries: result.droppedEntries,
        logsPartialFailure: result.logsPartialFailure,
        settingsReadStatus: result.settingsReadStatus,
        sessionStatus: result.sessionStatus
      };
    } catch (err) {
      if (err && err.code === 'cancelled') {
        return { ok: false, cancelled: true, error: diagnosticBundle.ERRORS.cancelled };
      }
      return {
        ok: false,
        error: err && err.message ? String(err.message) : diagnosticBundle.ERRORS.buildFailed
      };
    }
  } finally {
    diagnosticSaveInProgress = false;
  }
}

function cancelDiagnosticBundle() {
  if (!diagnosticBundleTask) {
    return { ok: false, error: '当前没有进行中的诊断包任务' };
  }
  try {
    diagnosticBundleTask.controller.abort();
  } catch (err) {
    // 忽略中止失败
  }
  return { ok: true };
}

function formatDiagnosticBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function askScreenshotRiskOnExam(win) {
  const risk = await dialog.showMessageBox(win, {
    type: 'warning',
    title: '截图风险确认',
    message: '截图可能包含题目、答案或个人信息',
    detail: '将只截取当前考试窗口画面（不抓全屏、副屏或其他应用）并写入诊断包。是否附带截图由你自行决定并承担风险。',
    buttons: ['我已知晓，附带截图继续', '取消'],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  });
  return Boolean(risk && risk.response === 0);
}

// 考试窗口内原生诊断流程：隐私确认 →（可选）截图风险确认 → 保存对话框 → 生成 → 结果框
async function runExamDiagnosticFlow(options) {
  const opts = options && typeof options === 'object' ? options : {};
  let win = getFormalExamWindow();
  if (!win) {
    return { cancelled: true };
  }
  if (isDiagnosticBusy() || diagnosticModalVisible) {
    try {
      await dialog.showMessageBox(win, {
        type: 'info',
        title: APP_NAME,
        message: diagnosticBundle.ERRORS.busy,
        buttons: ['确定'],
        defaultId: 0,
        noLink: true
      });
    } catch (err) {
      // 窗口已关闭时忽略
    }
    return { ok: false, busy: true, error: diagnosticBundle.ERRORS.busy };
  }
  const trigger = opts.trigger === 'exam-crash' ? 'exam-crash' : 'exam-error';
  let includeScreenshot = false;
  diagnosticSaveInProgress = true;

  try {
    try {
      const privacy = await dialog.showMessageBox(win, {
        type: 'question',
        title: '生成诊断包',
        message: '是否生成诊断包并保存到本地？',
        detail: [
          '收集范围：基础环境、最近 24 小时日志、脱敏设置、会话元数据。',
          '明确不收集：考试答案、题库、考试页面内容、Cookie、localStorage。',
          '脱敏说明：用户名、计算机名、IP 地址、MAC 地址与用户目录路径替换为占位符；令牌、密码、凭据移除。',
          '日志单包上限 5 MB，超出时按时间保留最近记录并在清单中标记；诊断包只保存在本地，不会自动上传。'
        ].join('\n'),
        buttons: ['生成诊断包（不含截图）', '附带截图并生成…', '取消'],
        defaultId: 2,
        cancelId: 2,
        noLink: true
      });
      if (!privacy || privacy.response >= 2) {
        return { cancelled: true };
      }
      includeScreenshot = privacy.response === 1;
      if (includeScreenshot) {
        const confirmed = await askScreenshotRiskOnExam(win);
        if (!confirmed) {
          return { cancelled: true };
        }
      }
    } catch (err) {
      return { cancelled: true };
    }

    for (;;) {
      win = getFormalExamWindow();
      if (!win) {
        return { cancelled: true };
      }
      let targetPath;
      try {
        const save = buildDiagnosticSaveOptions(Date.now(), app.getVersion(), win);
        const choice = await dialog.showSaveDialog(win, save.options);
        if (!choice || choice.canceled || !choice.filePath) {
          return { cancelled: true };
        }
        targetPath = choice.filePath.toLowerCase().endsWith('.zip')
          ? choice.filePath
          : `${choice.filePath}.zip`;
      } catch (err) {
        return { ok: false, error: diagnosticBundle.ERRORS.saveFailed };
      }

      let result = null;
      let failureMessage = '';
      try {
        result = await runDiagnosticBundleTask({
          targetPath,
          trigger,
          includeScreenshot,
          source: 'exam',
          parentWin: win,
          captureTarget: 'exam'
        });
      } catch (err) {
        if (err && err.code === 'cancelled') {
          return { cancelled: true };
        }
        failureMessage = err && err.message ? String(err.message) : diagnosticBundle.ERRORS.buildFailed;
      }

      const currentWin = getFormalExamWindow();
      if (!currentWin) {
        return { cancelled: true };
      }

      if (result && result.ok) {
        const detailLines = [
          `保存位置：${result.path}`,
          `文件大小：${formatDiagnosticBytes(result.bytes)}`,
          `应用版本：v${result.appVersion}`,
          result.screenshotStatus === 'captured'
            ? '截图：已包含当前考试窗口截图（可能包含题目、答案或个人信息）'
            : result.screenshotStatus === 'capture-failed'
              ? '截图：截图获取失败，未包含截图（原因已写入清单）'
              : '截图：未包含截图',
          result.logsTruncated
            ? `日志：${result.includedLogEntries} 条；日志已按时间保留最近记录（丢弃 ${result.droppedEntries} 条），截断信息已写入 diagnostic-manifest.json。`
            : `日志：${result.includedLogEntries} 条`
        ];
        if (result.logsPartialFailure) {
          detailLines.push('部分日志无法读取，已在清单中标记');
        }
        if (result.settingsReadStatus && result.settingsReadStatus !== 'ok') {
          detailLines.push('部分本地配置无法读取，已在清单中标记');
        }
        detailLines.push('请手动发送给组织者；应用不会自动上传。');
        try {
          await dialog.showMessageBox(currentWin, {
            type: 'info',
            title: APP_NAME,
            message: `诊断包已生成：${result.fileName}`,
            detail: detailLines.join('\n'),
            buttons: ['确定'],
            defaultId: 0,
            noLink: true
          });
        } catch (err) {
          // 窗口销毁则不再弹结果框
        }
        return result;
      }

      let retry = false;
      try {
        const choice = await dialog.showMessageBox(currentWin, {
          type: 'error',
          title: APP_NAME,
          message: failureMessage || diagnosticBundle.ERRORS.buildFailed,
          detail: '未生成最终文件，临时文件已清理。',
          buttons: ['重试', '取消'],
          defaultId: 0,
          cancelId: 1,
          noLink: true
        });
        retry = Boolean(choice && choice.response === 0);
      } catch (err) {
        return { ok: false, error: failureMessage || diagnosticBundle.ERRORS.buildFailed };
      }
      if (!retry) {
        return { ok: false, error: failureMessage || diagnosticBundle.ERRORS.buildFailed };
      }
      if (includeScreenshot) {
        try {
          const confirmed = await askScreenshotRiskOnExam(currentWin);
          if (!confirmed) {
            return { cancelled: true };
          }
        } catch (err) {
          return { cancelled: true };
        }
      }
    }
  } finally {
    diagnosticSaveInProgress = false;
  }
}

function deliverPostExamDiagnosticNotices() {
  if (isQuitting) {
    return;
  }
  if (getExamWindow() || startupExamStarting) {
    return;
  }
  deliverPendingRendererCrashNotice();
  maybePresentPendingMainCrashPrompt();
}

function handleExamDiagnosticEvent(event, detail) {
  if (event !== 'exam-crash') {
    return;
  }
  const info = detail && typeof detail === 'object' ? detail : {};
  const count = Number(info.count) || 0;
  const reason = info.reason ? String(info.reason) : 'unknown';
  if (count > 2) {
    // 连续异常已进入阻塞式错误对话框，不再追加主界面提示（避免重复）
    pendingRendererCrashNotice = null;
    return;
  }
  const previous = pendingRendererCrashNotice;
  pendingRendererCrashNotice = {
    count: previous && previous.count ? previous.count + 1 : 1,
    reason,
    at: Date.now()
  };
}

function deliverPendingRendererCrashNotice() {
  if (!pendingRendererCrashNotice) {
    return;
  }
  const notice = pendingRendererCrashNotice;
  pendingRendererCrashNotice = null;
  const home = getHomeWindow();
  const visible = Boolean(home && home.isVisible());
  if (!visible && appTray) {
    appTray.notify('检测到考试页面异常，可在设置页生成诊断包');
  }
  sendToHome('home:diagnostic-notice', {
    kind: 'renderer-crash',
    trigger: 'renderer-crash-prompt',
    message: `检测到考试页面曾异常退出（本次会话 ${notice.count} 次，原因：${notice.reason}）`,
    detail: '是否生成诊断包反馈给组织者？生成前会展示收集范围与隐私说明。'
  });
}

function maybePresentPendingMainCrashPrompt() {
  if (isQuitting || mainCrashPromptInFlight) {
    return;
  }
  if (getExamWindow() || startupExamStarting) {
    return;
  }
  const pending = diagnosticState.getPendingCrash();
  if (!pending) {
    return;
  }
  const home = getHomeWindow();
  if (!home) {
    return;
  }
  if (home.webContents && home.webContents.isLoading()) {
    return;
  }
  const consumeAndBanner = () => {
    const consumed = diagnosticState.consumePendingCrashPrompt();
    if (!consumed) {
      return;
    }
    if (!home.isVisible() && appTray) {
      appTray.notify('检测到上次运行异常退出，可在设置页生成诊断包');
    }
    sendToHome('home:diagnostic-notice', {
      kind: 'main-crash',
      trigger: 'main-crash-prompt',
      message: '检测到上次运行异常退出',
      detail: DIAGNOSTIC_NOTICE_MAIN_CRASH_MESSAGE
    });
  };

  const visible = home.isVisible();
  if (!visible || pending.suppressNative) {
    consumeAndBanner();
    return;
  }

  const consumed = diagnosticState.consumePendingCrashPrompt();
  if (!consumed) {
    return;
  }
  mainCrashPromptInFlight = true;
  dialog
    .showMessageBox(home, {
      type: 'warning',
      title: '检测到上次运行异常退出',
      message: DIAGNOSTIC_NOTICE_MAIN_CRASH_MESSAGE,
      detail: DIAGNOSTIC_NOTICE_DETAIL,
      buttons: ['生成诊断包…', '忽略'],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    })
    .then((result) => {
      if (result && result.response === 0) {
        openDiagnosticBundleInHome({ trigger: 'main-crash-prompt', category: 'main-crash' });
      }
    })
    .catch(() => {})
    .finally(() => {
      mainCrashPromptInFlight = false;
    });
}

/* ---------- 壳会话：保存 URL/名称/时间/退出码哈希，正常退出清理 ---------- */

function stopSessionHeartbeat() {
  if (sessionHeartbeatTimer) {
    clearInterval(sessionHeartbeatTimer);
    sessionHeartbeatTimer = null;
  }
}

function startSessionHeartbeat() {
  stopSessionHeartbeat();
  sessionHeartbeatTimer = setInterval(() => {
    if (!currentExam || !getFormalExamWindow()) {
      stopSessionHeartbeat();
      return;
    }
    try {
      shellSession.touchSession();
    } catch (err) {
      // 心跳写入失败不影响考试
    }
  }, 30 * 1000);
  if (typeof sessionHeartbeatTimer.unref === 'function') {
    sessionHeartbeatTimer.unref();
  }
}

function beginExamSession(exam, existing) {
  let record = null;
  try {
    record = shellSession.writeActiveSession({
      examId: exam && exam.id ? exam.id : '',
      url: exam && exam.url ? exam.url : '',
      name: exam && exam.name ? exam.name : '',
      startedAt: existing && existing.startedAt ? existing.startedAt : undefined
    });
  } catch (err) {
    console.warn('[main] 写入壳会话失败：', err && err.message ? err.message : err);
  }
  if (record) {
    startSessionHeartbeat();
  }
  return record;
}

function clearExamSession() {
  stopSessionHeartbeat();
  try {
    shellSession.clearSession();
  } catch (err) {
    // 忽略清理失败
  }
}

/* ---------- 考前自检与专注模式硬阻断 ---------- */

function getPreflightOverrides() {
  const overrides = {};
  if (!E2E_MODE) {
    return overrides;
  }
  const hook = global.__examE2E;
  if (hook && Array.isArray(hook.preflightProcesses)) {
    overrides.processNames = hook.preflightProcesses.slice();
  }
  if (hook && typeof hook.preflightRemoteSession === 'boolean') {
    overrides.remoteSession = hook.preflightRemoteSession;
  } else {
    // E2E 运行环境可能处于远程会话，默认跳过系统会话判定，仅按进程名单检查
    overrides.skipRemoteSession = true;
  }
  return overrides;
}

function checkExamEntryBlock(exam) {
  try {
    return preflight.checkEntryBlock(exam, getPreflightOverrides());
  } catch (err) {
    return { blocked: false, reasons: [] };
  }
}

async function runPreflightForExam(exam) {
  const updateStatus = getUpdateStatus();
  const options = {
    ...getPreflightOverrides(),
    updateInfo: {
      currentVersion: app.getVersion(),
      checkMode: store.getUpdateCheckMode(),
      autoDownload: store.getAutoDownloadUpdate(),
      lastCheck: updateStatus.lastCheck
    }
  };
  return preflight.runPreflight(exam, options);
}

/* ---------- 组织者应急退出 ---------- */

async function requestEmergencyExit() {
  const exam = getFormalExamWindow();
  if (!exam || emergencyExitDialogOpen) {
    return false;
  }
  emergencyExitDialogOpen = true;
  const info = currentExam || {};
  try {
    const choice = await dialog.showMessageBox(exam, {
      type: 'warning',
      title: '组织者应急退出',
      message: '确认由组织者应急退出考试？',
      detail: [
        `考试：${info.name || APP_NAME}`,
        '此入口仅供现场组织者处理设备故障、突发情况等应急场景。',
        '退出仅关闭考试窗口并结束本次专注模式，不读取页面状态，也不会自动交卷。',
        '退出后将清理异常退出重开记录。'
      ].join('\n'),
      buttons: ['确认退出', '取消'],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    });
    if (choice && choice.response === 0) {
      store.recordAudit('exam-emergency-exit', {
        examId: info.id || '',
        examName: info.name || ''
      });
      return true;
    }
    return false;
  } catch (err) {
    console.warn('[main] 组织者应急退出确认失败：', err && err.message ? err.message : err);
    return false;
  } finally {
    emergencyExitDialogOpen = false;
  }
}

function emergencyExitFromTray() {
  requestEmergencyExit()
    .then((confirmed) => {
      if (!confirmed) {
        return;
      }
      const exam = getFormalExamWindow();
      if (exam) {
        exam.close();
      }
    })
    .catch((err) => {
      console.warn('[main] 托盘应急退出失败：', err && err.message ? err.message : err);
    });
}

function onExamClosed() {
  examWindow = null;
  clearExamSession();

  if (currentExam) {
    store.recordAudit('exam-exit', { examId: currentExam.id, examName: currentExam.name });
    currentExam = null;
  }

  if (appTray) {
    appTray.setExamMode(false);
  }

  if (isQuitting) {
    return;
  }

  if (store.getNotifications().examExitSound) {
    beepSystemSound();
  }

  // 考试结束后稍候投递崩溃提示（等待主界面显隐状态落定）
  setTimeout(() => {
    deliverPostExamDiagnosticNotices();
  }, 150);

  // 托盘不可用时不做隐藏，直接显示主界面，保证应用仍可使用
  if (!appTray) {
    showHomeWindow();
    return;
  }

  // 设置要求退出考试后直接显示主界面
  if (store.getExitExamAction() === 'home') {
    showHomeWindow();
    return;
  }

  // 默认退出考试后主界面保持隐藏，只能从托盘重新打开
  const home = getHomeWindow();
  if (home && home.isVisible()) {
    home.hide();
  }

  if (store.getNotifications().examExit) {
    appTray.notify(EXAM_EXIT_NOTIFY_BODY);
  }
}

/* =========================================================
   练习模式（设备彩排）
   ========================================================= */

function clearPracticeSessionAndLog(context) {
  return practiceStore
    .clearPracticeSession()
    .then((result) => {
      if (result && result.errors && result.errors.length) {
        try {
          store.recordRuntimeLog('startup', 'practice-session-clear-failed', {
            level: 'warn',
            message: '清理练习会话数据失败',
            detail: {
              context: context || 'practice',
              errors: result.errors.slice(0, 3)
            }
          });
        } catch (err) {
          // 日志写入失败不影响流程
        }
      }
      return result;
    })
    .catch((err) => {
      try {
        store.recordRuntimeLog('startup', 'practice-session-clear-failed', {
          level: 'warn',
          message: '清理练习会话数据失败',
          detail: {
            context: context || 'practice',
            errors: [err && err.code ? String(err.code) : 'clear-failed']
          }
        });
      } catch (err2) {
        // 忽略日志失败
      }
      return { ok: false, errors: ['clear-failed'] };
    });
}

function updatePracticePageLoad(ok) {
  try {
    practiceStore.updatePageLoad({ ok: Boolean(ok), checkedAt: Date.now() });
  } catch (err) {
    console.warn('[main] 更新练习页面加载状态失败：', err && err.message ? err.message : err);
  }
}

function notifyPracticeBlocked(body, reason, source) {
  if (appTray) {
    appTray.notify(body);
  } else {
    console.warn('[main] 托盘不可用，无法提示：' + body);
  }
  try {
    store.recordRuntimeLog('startup', 'practice-blocked', {
      level: 'warn',
      message: body,
      detail: { reason: reason || '', source: source || 'ui' }
    });
  } catch (err) {
    // 忽略日志写入失败
  }
}

async function runPracticeCheck(examId) {
  const exam = store.listExams().find((item) => item.id === examId);
  if (!exam) {
    return { ok: false, error: '考试不存在' };
  }
  const seq = (practiceCheckSeq += 1);
  try {
    const result = await runPreflightForExam(exam);
    store.recordAudit('practice-check', {
      examId: exam.id,
      examName: exam.name,
      blocked: result.blocked,
      warnings: result.warnings,
      items: result.items.map((item) => `${item.id}:${item.status}`)
    });
    // 仅最新一次检查结果可作为开始彩排的依据，避免切换考试后旧请求晚到覆盖新结果
    if (seq === practiceCheckSeq) {
      lastPracticeCheck = {
        examId: exam.id,
        examName: exam.name,
        checkedAt: result.checkedAt,
        ok: result.ok,
        blocked: result.blocked,
        warnings: result.warnings,
        items: result.items.map((item) => ({ id: item.id, status: item.status }))
      };
    }
    return result;
  } catch (err) {
    return { ok: false, error: '检查失败，请重试' };
  }
}

async function requestPracticeExit() {
  const win = getPracticeWindow();
  if (!win || practiceExitDialogOpen) {
    return false;
  }
  practiceExitDialogOpen = true;
  const info = (practiceRuntime && practiceRuntime.exam) || practiceExam || {};
  try {
    const choice = await dialog.showMessageBox(win, {
      type: 'warning',
      title: '结束设备彩排',
      message: '确认结束设备彩排？',
      detail: [
        `考试：${info.name || APP_NAME}`,
        '结束后将退出专注模式并清除本次彩排的临时页面数据，不会影响考试列表、设置、正式考试成绩与证书。'
      ].join('\n'),
      buttons: ['结束彩排', '继续彩排'],
      defaultId: 1,
      cancelId: 1,
      noLink: true
    });
    if (choice && choice.response === 0) {
      if (practiceRuntime && !practiceRuntime.finalized) {
        practiceRuntime.exitReason = 'user';
      }
      return true;
    }
    return false;
  } catch (err) {
    console.warn('[main] 结束设备彩排确认失败：', err && err.message ? err.message : err);
    return false;
  } finally {
    practiceExitDialogOpen = false;
  }
}

function practiceExitFromTray() {
  const win = getPracticeWindow();
  if (!win) {
    return;
  }
  const run = async () => {
    const confirmed = await requestPracticeExit();
    if (!confirmed) {
      return;
    }
    const current = getPracticeWindow();
    if (current) {
      current.close();
    }
  };
  const execute = () =>
    run().catch((err) => {
      console.warn('[main] 托盘结束彩排失败：', err && err.message ? err.message : err);
    });
  if (typeof win.__cxdRunWithGuardPaused === 'function') {
    win.__cxdRunWithGuardPaused(execute).catch((err) => {
      console.warn('[main] 托盘结束彩排失败：', err && err.message ? err.message : err);
    });
  } else {
    execute();
  }
}

function onPracticeClosed() {
  practiceWindow = null;
  const runtime = practiceRuntime;
  if (!runtime || runtime.finalized) {
    if (appTray) {
      appTray.setPracticeMode(false);
    }
    return;
  }
  runtime.finalized = true;
  const exam = runtime.exam || practiceExam || {};
  const endedAt = Date.now();
  const durationMs = Math.max(0, endedAt - runtime.startedAt);
  const reason = runtime.exitReason || 'user';
  const pageLoadOk = runtime.pageLoadOk === true;
  let status = 'completed';
  if (reason === 'app-quit') {
    status = 'interrupted';
  } else if (reason === 'page-load-failed' || reason === 'page-crash' || !pageLoadOk) {
    status = 'failed';
  }
  const clampedDuration = Math.min(durationMs, practiceStore.MAX_DURATION_MS);
  let summary = null;
  try {
    try {
      practiceStore.finishPractice({
        endedAt,
        durationMs,
        status,
        pageLoadOk,
        pageLoadAt: runtime.pageLoadAt || endedAt
      });
    } catch (err) {
      console.warn('[main] 写入练习摘要失败：', err && err.message ? err.message : err);
    }
    try {
      store.recordAudit('practice-end', {
        examId: exam.id || '',
        examName: exam.name || '',
        reason,
        durationMs: clampedDuration,
        pageLoadOk
      });
    } catch (err) {
      // 审计写入失败不影响结束流程
    }
    const baseSummary = {
      status,
      reason,
      examId: exam.id || '',
      examName: exam.name || '',
      examUrl: exam.url || '',
      preflight: runtime.preflight
        ? {
            ok: runtime.preflight.ok === true,
            blocked: runtime.preflight.blocked === true,
            warnings: runtime.preflight.warnings || 0,
            items: Array.isArray(runtime.preflight.items) ? runtime.preflight.items : []
          }
        : null,
      policy: runtime.policy || { patrolEnabled: true, keyboardLockEnabled: true },
      pageLoadOk,
      loadErrorDesc: runtime.loadErrorDesc || '',
      loadErrorCode: runtime.loadErrorCode || '',
      pageLoadHint: '',
      durationMs: clampedDuration
    };
    try {
      baseSummary.pageLoadHint = pageLoadOk
        ? ''
        : describeNetworkError(`${runtime.loadErrorDesc || ''} ${runtime.loadErrorCode || ''}`).message;
    } catch (err) {
      // 网络诊断失败不阻塞结束流程
    }
    summary = baseSummary;
  } finally {
    try {
      clearPracticeSessionAndLog('end');
    } catch (err) {
      // 清理失败不影响状态复位
    }
    if (appTray) {
      try {
        appTray.setPracticeMode(false);
      } catch (err) {
        // 托盘复位失败不影响主界面恢复
      }
    }
    if (practiceRuntime === runtime) {
      practiceRuntime = null;
      practiceExam = null;
    }
    if (!isQuitting) {
      try {
        showHomeWindow();
        if (summary) {
          sendToHome('home:open-practice-summary', summary);
        }
      } catch (err) {
        console.warn('[main] 恢复主界面失败：', err && err.message ? err.message : err);
      }
      try {
        scheduleAutoUpdateCheck();
      } catch (err) {
        // 恢复自动更新调度失败不影响主界面
      }
    }
  }
}

function finalizePracticeOnQuit() {
  const runtime = practiceRuntime;
  if (!runtime || runtime.finalized) {
    return;
  }
  runtime.finalized = true;
  runtime.exitReason = 'app-quit';
  if (!runtime.started) {
    clearPracticeSessionAndLog('app-quit');
    practiceRuntime = null;
    practiceExam = null;
    return;
  }
  const exam = runtime.exam || practiceExam || {};
  const endedAt = Date.now();
  const durationMs = Math.max(0, endedAt - runtime.startedAt);
  try {
    practiceStore.finishPractice({
      endedAt,
      durationMs,
      status: 'interrupted',
      pageLoadOk: runtime.pageLoadOk === true,
      pageLoadAt: endedAt
    });
  } catch (err) {
    console.warn('[main] 应用退出写入练习摘要失败：', err && err.message ? err.message : err);
  }
  try {
    store.recordAudit('practice-end', {
      examId: exam.id || '',
      examName: exam.name || '',
      reason: 'app-quit',
      durationMs: Math.min(durationMs, practiceStore.MAX_DURATION_MS),
      pageLoadOk: runtime.pageLoadOk === true
    });
  } catch (err) {
    // 审计写入失败不影响退出
  }
  clearPracticeSessionAndLog('app-quit');
  practiceRuntime = null;
  practiceExam = null;
}

async function startPractice(examId) {
  if (isQuitting) {
    return { ok: false, cancelled: true };
  }
  const exam = store.listExams().find((item) => item.id === examId);
  if (!exam) {
    return { ok: false, error: '考试不存在' };
  }
  if (getFormalExamWindow()) {
    notifyPracticeBlocked(PRACTICE_BLOCKED_BY_EXAM_BODY, 'exam', 'ui');
    focusExam();
    return { ok: false, error: PRACTICE_BLOCKED_BY_EXAM_BODY };
  }
  if (getPracticeWindow()) {
    focusPracticeWindow();
    return { ok: true };
  }
  if (isPracticeActive()) {
    return { ok: false, error: '设备彩排正在启动，请稍候' };
  }
  if (updateFlowActive) {
    updateWindow.focusWindow();
    return { ok: false, error: PRACTICE_BUSY_UPDATE_BODY };
  }
  if (packageExportTask || packageImportActive) {
    return { ok: false, error: PRACTICE_BUSY_PACKAGE_BODY };
  }
  if (profileImportActive) {
    return { ok: false, error: PRACTICE_BUSY_PROFILE_BODY };
  }

  const check = lastPracticeCheck;
  if (!check || check.examId !== exam.id) {
    return { ok: false, error: '请先完成设备彩排检查' };
  }
  if (check.blocked) {
    return {
      ok: false,
      error: '存在阻断项：检测到远程控制或远程桌面，无法开始设备彩排。请关闭后重新检测。'
    };
  }

  const policy = store.resolveExamPolicy(exam);
  const notes = typeof exam.notes === 'string' ? exam.notes.trim() : '';
  const detailLines = [
    '本次彩排不会修改考试列表、设置、成绩与证书，也不占用正式考试会话。',
    `将进入专注模式：全屏置顶巡检「${policy.patrolEnabled ? '已启用' : '已关闭（本次不演练）'}」；键盘锁定「${policy.keyboardLockEnabled ? '已启用' : '已关闭（本次不演练）'}」。`,
    '会拦截 Alt+Tab、Win、Alt+F4、Ctrl+Esc、F12、任务栏与剪贴板复制粘贴；按 F11 切换全屏。',
    '结束彩排：按 Ctrl+Alt+Shift+Q，或右键托盘图标选择「结束彩排」。',
    'Ctrl+Alt+Del、Win+L 等系统保留组合键无法拦截，请严格遵守考试纪律。',
    '考试页面使用临时会话，页面内显示的分数或证书仅供练习，关闭后自动丢弃，不计入正式成绩。'
  ];
  if (!policy.patrolEnabled || !policy.keyboardLockEnabled) {
    detailLines.push('当前防作弊策略有项目已关闭，彩排不会模拟对应拦截；建议正式考试前在设置中开启。');
  }
  const practiceTimeWindow = store.resolveExamTimeWindow(exam);
  if (practiceTimeWindow) {
    detailLines.push(
      `正式考试时间窗口：${formatWindowModeLabel(practiceTimeWindow.mode)} ${timeWindow.formatWindowRange(practiceTimeWindow)}；设备彩排不受时间窗口限制。`
    );
  }
  if (notes) {
    detailLines.push('', `考前须知：${notes}`);
  }
  const homeWin = getHomeWindow();
  const parent = homeWin && homeWin.isVisible() ? homeWin : null;
  const dialogOptions = {
    type: 'info',
    title: '开始设备彩排',
    message: `即将进入「${exam.name}」设备彩排（不计成绩）`,
    detail: detailLines.join('\n'),
    buttons: ['开始彩排', '取消'],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  };
  let choice;
  try {
    choice = parent
      ? await dialog.showMessageBox(parent, dialogOptions)
      : await dialog.showMessageBox(dialogOptions);
  } catch (err) {
    return { ok: false, error: '无法开始设备彩排' };
  }
  if (!choice || choice.response !== 0) {
    return { ok: false, cancelled: true };
  }

  if (isQuitting) {
    return { ok: false, cancelled: true };
  }
  if (getFormalExamWindow()) {
    notifyPracticeBlocked(PRACTICE_BLOCKED_BY_EXAM_BODY, 'exam', 'ui');
    focusExam();
    return { ok: false, error: PRACTICE_BLOCKED_BY_EXAM_BODY };
  }
  if (updateFlowActive) {
    updateWindow.focusWindow();
    return { ok: false, error: PRACTICE_BUSY_UPDATE_BODY };
  }
  if (packageExportTask || packageImportActive) {
    return { ok: false, error: PRACTICE_BUSY_PACKAGE_BODY };
  }
  if (profileImportActive) {
    return { ok: false, error: PRACTICE_BUSY_PROFILE_BODY };
  }
  if (getPracticeWindow()) {
    focusPracticeWindow();
    return { ok: true };
  }
  if (isPracticeActive()) {
    return { ok: false, error: '设备彩排正在启动，请稍候' };
  }

  const startedAt = Date.now();
  const runtime = {
    exam,
    policy,
    preflight: check,
    startedAt,
    pageLoadOk: false,
    loadErrorDesc: '',
    loadErrorCode: '',
    exitReason: 'user',
    started: false,
    finalized: false
  };
  // 清理临时会话期间即视为彩排启动中，阻止并发的正式考试窗口创建
  practiceRuntime = runtime;

  try {
    await clearPracticeSessionAndLog('before-start');
    if (isQuitting || runtime.finalized || practiceRuntime !== runtime) {
      if (practiceRuntime === runtime) {
        practiceRuntime = null;
      }
      if (appTray) {
        appTray.setPracticeMode(false);
      }
      return { ok: false, cancelled: true };
    }
    if (getFormalExamWindow()) {
      if (practiceRuntime === runtime) {
        practiceRuntime = null;
      }
      notifyPracticeBlocked(PRACTICE_BLOCKED_BY_EXAM_BODY, 'exam', 'ui');
      focusExam();
      return { ok: false, error: PRACTICE_BLOCKED_BY_EXAM_BODY };
    }
    try {
      const record = practiceStore.beginPractice({
        exam,
        policy,
        preflight: check,
        startedAt,
        now: startedAt
      });
      if (!record) {
        console.warn('[main] 写入 practice.json 失败，继续内存态彩排');
      }
    } catch (err) {
      console.warn('[main] 写入 practice.json 失败：', err && err.message ? err.message : err);
    }
    store.recordAudit('practice-start', {
      examId: exam.id,
      examName: exam.name,
      patrolEnabled: policy.patrolEnabled,
      keyboardLockEnabled: policy.keyboardLockEnabled
    });
    runtime.started = true;

    const home = getHomeWindow();
    if (home) {
      home.hide();
    }
    const win = createExamWindow(exam, {
      session: practiceStore.getPracticeSession(),
      practiceMode: true,
      patrolEnabled: policy.patrolEnabled,
      keyboardLockEnabled: policy.keyboardLockEnabled,
      isQuitting: () => isQuitting,
      onEmergencyExit: () => requestPracticeExit(),
      onPracticeExitReason: (reason) => {
        if (practiceRuntime === runtime) {
          runtime.exitReason = reason;
          if (reason === 'page-load-failed' || reason === 'page-crash') {
            runtime.pageLoadOk = false;
            if (reason === 'page-crash' && !runtime.loadErrorDesc) {
              runtime.loadErrorDesc = '页面多次异常退出';
              runtime.loadErrorCode = 'RENDERER_CRASH';
            }
          }
        }
      },
      getDisplays: E2E_MODE ? () => e2eDisplaysOverride || screen.getAllDisplays() : undefined,
      onEvent: (event, detail) => {
        const info = detail && typeof detail === 'object' ? detail : {};
        if (event === 'practice-load-failed') {
          runtime.pageLoadOk = false;
          runtime.loadErrorDesc = info.errorDesc ? String(info.errorDesc) : '';
          runtime.loadErrorCode = info.errorCode !== undefined ? String(info.errorCode) : '';
          updatePracticePageLoad(false);
        }
        store.recordAudit(event, {
          examId: exam.id,
          examName: exam.name,
          ...info
        });
      }
    });
    practiceWindow = win;
    practiceExam = exam;
    win.on('closed', onPracticeClosed);
    win.webContents.on('did-finish-load', () => {
      if (practiceRuntime !== runtime || runtime.finalized || win.isDestroyed()) {
        return;
      }
      if (runtime.exitReason === 'page-load-failed' || runtime.exitReason === 'page-crash') {
        return;
      }
      let loadedUrl = '';
      try {
        loadedUrl = win.webContents.getURL();
      } catch (err) {
        loadedUrl = '';
      }
      if (!/^https?:\/\//i.test(loadedUrl)) {
        return;
      }
      runtime.pageLoadOk = true;
      runtime.loadErrorDesc = '';
      runtime.loadErrorCode = '';
      runtime.pageLoadAt = Date.now();
      updatePracticePageLoad(true);
    });
    if (appTray) {
      appTray.setPracticeMode(true);
    }
    return { ok: true };
  } catch (err) {
    const message = err && err.message ? String(err.message) : String(err);
    practiceWindow = null;
    practiceExam = null;
    if (practiceRuntime === runtime) {
      runtime.finalized = true;
    }
    try {
      practiceStore.finishPractice({
        endedAt: Date.now(),
        durationMs: 0,
        status: 'failed',
        pageLoadOk: false
      });
    } catch (err2) {
      // 忽略清理写入失败
    }
    try {
      store.recordAudit('practice-end', {
        examId: exam.id,
        examName: exam.name,
        reason: 'page-crash',
        durationMs: 0,
        pageLoadOk: false
      });
    } catch (err2) {
      // 忽略审计失败
    }
    clearPracticeSessionAndLog('create-failed');
    if (practiceRuntime === runtime) {
      practiceRuntime = null;
    }
    if (appTray) {
      appTray.setPracticeMode(false);
    }
    showHomeWindow();
    showErrorDialog('无法进入设备彩排', `无法开始设备彩排：${message}`);
    return { ok: false, error: `无法开始设备彩排：${message}` };
  }
}

async function clearPracticeDataWithConfirm() {
  if (isPracticeActive()) {
    return { ok: false, error: PRACTICE_BLOCKS_EXAM_BODY };
  }
  const record = practiceStore.readRecord();
  if (!record || !record.lastPracticeAt) {
    return { ok: false, error: '暂无可清除的彩排记录' };
  }
  const hadRecord = true;
  const parent = getHomeWindow();
  const parentVisible = parent && parent.isVisible() ? parent : null;
  const options = {
    type: 'warning',
    title: '清除彩排数据',
    message: '确认清除本机保存的最近一次彩排记录与临时会话数据？',
    detail: '此操作不会影响考试列表、设置、正式考试成绩、证书与操作日志。',
    buttons: ['清除', '取消'],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  };
  let choice;
  try {
    choice = parentVisible
      ? await dialog.showMessageBox(parentVisible, options)
      : await dialog.showMessageBox(options);
  } catch (err) {
    return { ok: false, error: '无法清除彩排数据' };
  }
  if (!choice || choice.response !== 0) {
    return { cancelled: true };
  }
  practiceStore.deleteRecord();
  await clearPracticeSessionAndLog('clear-data');
  store.recordAudit('practice-data-clear', hadRecord ? { hadRecord: true } : {});
  lastPracticeCheck = null;
  return { ok: true, hadRecord };
}

// 异常退出后 24 小时内重开原考试 URL 并恢复专注模式；不显示客户端恢复页、不读取页面状态
async function resumeExamFromSession(record) {
  if (!record || !record.url) {
    return { ok: false };
  }
  const exam = {
    id: record.examId || 'session-resume',
    name: record.name || '考试',
    url: record.url,
    icon: '',
    builtin: false
  };
  const ageMs = Math.max(0, Date.now() - record.updatedAt);
  store.recordAudit('session-reopen', {
    examId: exam.id,
    examName: exam.name,
    examUrl: exam.url,
    ageMs
  });
  const result = await startExam(exam.id, {
    skipConfirm: true,
    from: 'resume',
    resumeExam: exam,
    resumeSession: record
  });
  if (!result || !result.ok) {
    // 启动失败或被硬阻断时保留会话，条件满足后可在有效期内再次尝试
    showHomeWindow();
    if (result && result.error && !result.windowBlocked) {
      showErrorDialog('无法重开考试', result.error, diagnosticErrorOptions('exam-start'));
    }
  }
  return result;
}

function resolveTrustedTimeForExam(exam) {
  const stub = E2E_MODE && global.__examE2E ? global.__examE2E.trustedTimeStub : null;
  const override = typeof stub === 'function'
    ? stub
    : (stub && typeof stub === 'object' ? () => stub : undefined);
  return timeWindow.resolveTrustedNow(exam, { override });
}

function formatWindowModeLabel(mode) {
  return mode === 'strict' ? '严格' : '建议';
}

// 严格时间窗口阻止对话框：不提供「继续开考」，关闭后停留主界面
async function showExamWindowBlockedDialog(exam, window, reason, trusted) {
  const homeWin = getHomeWindow();
  if (!homeWin || !homeWin.isVisible()) {
    showHomeWindow();
  }
  const parent = getHomeWindow();
  const isUnavailable = reason === 'time-unavailable';
  const title = isUnavailable ? '无法校准考试时间' : '不在考试时间窗口内';
  const message = isUnavailable
    ? '无法获取考试站点的可信时间，暂时无法进入严格时间窗口考试'
    : reason === 'before-start'
      ? '考试尚未开始'
      : '考试已结束';
  const detailLines = [
    `考试：${exam.name || ''}`,
    `时间窗口：${timeWindow.formatWindowRange(window)}（严格）`
  ];
  if (trusted && trusted.ok) {
    detailLines.push(`当前可信时间：${timeWindow.formatTrustedTime(trusted.serverTime)}`);
  } else {
    const reasonText = trusted && trusted.reason === 'timeout'
      ? '请求超时'
      : trusted && trusted.reason === 'no-date'
        ? '考试站点未返回 Date 响应头'
        : trusted && trusted.reason === 'invalid-date'
          ? '考试站点返回的 Date 响应头无法识别'
          : '网络不可用或请求失败';
    detailLines.push(`当前可信时间：无法获取（${reasonText}）`);
  }
  detailLines.push('请在规定时间内进入；如时间有误请联系组织者。');
  if (trusted && trusted.ok && trusted.skewExceeded) {
    const minutes = Math.max(1, Math.round(Math.abs(trusted.skewMs) / 60000));
    detailLines.push(`本机时间与考试站点相差约 ${minutes} 分钟，已按考试站点时间判断，请校准系统时间`);
  }
  const options = {
    type: isUnavailable ? 'warning' : 'info',
    title,
    message,
    detail: detailLines.join('\n'),
    buttons: ['我知道了'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  };
  try {
    if (parent) {
      await dialog.showMessageBox(parent, options);
    } else {
      await dialog.showMessageBox(options);
    }
  } catch (err) {
    console.warn('[main] 显示时间窗口阻止提示失败：', err && err.message ? err.message : err);
  }
  return title;
}

async function startExam(id, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const resumeExam = opts.resumeExam && typeof opts.resumeExam === 'object' ? opts.resumeExam : null;
  let exam = resumeExam || store.listExams().find((item) => item.id === id);
  if (!exam) {
    return { ok: false, error: '考试不存在' };
  }
  if (resumeExam) {
    // 重开时从本机考试记录补回时间窗口（会话本身不保存窗口）
    const allExams = store.listExams();
    const stored = allExams.find((item) => item.id === resumeExam.id) ||
      allExams.find((item) => !item.builtin && item.url === resumeExam.url);
    if (stored) {
      exam = { ...resumeExam, timeWindow: stored.timeWindow || null };
    }
  }

  if (isPracticeActive()) {
    focusPracticeWindow();
    return { ok: false, error: PRACTICE_BLOCKS_EXAM_BODY };
  }

  if (getFormalExamWindow()) {
    focusExam();
    return { ok: true };
  }

  if (updateFlowActive) {
    return { ok: false, error: '更新进行中，请稍后再试' };
  }

  // 远程控制 / 远程桌面硬阻断：仅读取进程与会话信息，不自动修复
  const entryBlock = checkExamEntryBlock(exam);
  if (entryBlock.blocked) {
    const message = entryBlock.reasons[0] || '检测到远程控制或远程桌面，无法进入考试';
    store.recordAudit('preflight-blocked', {
      examId: exam.id || '',
      examName: exam.name || '',
      reasons: entryBlock.reasons
    });
    return { ok: false, error: message };
  }

  // 时间窗口：advisory 仅提示；strict 以考试站点 Date 响应头为准，窗口外阻止进入
  const resolvedWindow = store.resolveExamTimeWindow(exam);
  let windowAudit = null;
  let resumeException = false;
  if (resolvedWindow) {
    if (resolvedWindow.mode === 'advisory') {
      const startMs = Date.parse(resolvedWindow.start);
      const endMs = Date.parse(resolvedWindow.end);
      const localNow = Date.now();
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && (localNow < startMs || localNow > endMs)) {
        const homeWin = getHomeWindow();
        const parent = homeWin && homeWin.isVisible() ? homeWin : null;
        const advisoryOptions = {
          type: 'info',
          title: '建议进入时间段',
          message: `当前不在建议进入时间段（${timeWindow.formatWindowRange(resolvedWindow)}），仍可继续开考。`,
          buttons: ['我知道了，继续开考'],
          defaultId: 0,
          noLink: true
        };
        try {
          if (parent) {
            await dialog.showMessageBox(parent, advisoryOptions);
          } else {
            await dialog.showMessageBox(advisoryOptions);
          }
        } catch (err) {
          console.warn('[main] 显示建议进入时间段提示失败：', err && err.message ? err.message : err);
        }
      }
    } else if (resolvedWindow.mode === 'strict') {
      const startMs = Date.parse(resolvedWindow.start);
      const endMs = Date.parse(resolvedWindow.end);
      const resumeStartedAt = opts.from === 'resume' && opts.resumeSession
        ? Number(opts.resumeSession.startedAt)
        : 0;
      if (
        opts.from === 'resume' &&
        Number.isFinite(resumeStartedAt) &&
        resumeStartedAt >= startMs &&
        resumeStartedAt <= endMs
      ) {
        // 异常重开豁免：原 startedAt 在窗口内且仍在 24 小时 TTL 内，即使当前已过结束时间或无法校时也允许重开
        resumeException = true;
        windowAudit = {
          windowMode: 'strict',
          timeSource: 'resume-exception',
          skewMs: null,
          windowResumeException: true,
          resumeSessionStartedAt: resumeStartedAt
        };
      } else {
        const trusted = await resolveTrustedTimeForExam(exam);
        const evaluation = trusted.ok ? timeWindow.evaluateWindow(resolvedWindow, trusted.serverTime) : null;
        const blockedReason = !trusted.ok
          ? 'time-unavailable'
          : (evaluation && evaluation.valid && !evaluation.inWindow ? evaluation.reason : '');
        if (!trusted.ok || blockedReason) {
          const checkedAt = Date.now();
          store.recordAudit('exam-window-blocked', {
            examId: exam.id || '',
            examName: exam.name || '',
            mode: 'strict',
            reason: blockedReason || 'time-unavailable',
            windowStart: resolvedWindow.start,
            windowEnd: resolvedWindow.end,
            checkedAt,
            serverTime: trusted.ok ? trusted.serverTime : null,
            timeSource: trusted.ok ? 'exam-server' : 'unavailable',
            skewMs: trusted.ok ? trusted.skewMs : null,
            ...(opts.packageId ? { packageId: opts.packageId } : {})
          });
          const title = await showExamWindowBlockedDialog(
            exam,
            resolvedWindow,
            blockedReason || 'time-unavailable',
            trusted
          );
          return {
            ok: false,
            blocked: true,
            windowBlocked: true,
            error: title,
            windowReason: blockedReason || 'time-unavailable'
          };
        }
        windowAudit = {
          windowMode: 'strict',
          timeSource: 'exam-server',
          skewMs: trusted.skewMs
        };
      }
    }
  }

  const skipConfirm = opts.skipConfirm === true || store.getSkipExamConfirm();
  const notes = typeof exam.notes === 'string' ? exam.notes.trim() : '';
  const policy = store.resolveExamPolicy(exam);

  if (!skipConfirm) {
    const homeWin = getHomeWindow();
    const parent = homeWin && homeWin.isVisible() ? homeWin : null;
    const exitHint = store.getExitExamAction() === 'home'
      ? '退出考试不会关闭应用，将返回主界面。'
      : '退出考试不会关闭应用，而是隐藏到系统托盘，可通过托盘图标重新打开。';
    const detailLines = [
      '考试期间将进入专注模式：',
      policy.patrolEnabled ? '· 已启用全屏置顶巡检与副屏遮挡' : '· 已关闭全屏置顶巡检（请确保已开启共享屏幕等监考措施）',
      policy.keyboardLockEnabled ? '· 已启用键盘锁定' : '· 已关闭键盘锁定',
      '· 拦截 Alt+Tab、Win、Alt+F4、Ctrl+Esc、F12 与任务栏',
      '· 组织者应急退出：Ctrl+Alt+Shift+Q 或托盘菜单「组织者应急退出」',
      '· 按 F11 切换全屏 / 退出全屏'
    ];
    if (resolvedWindow && resolvedWindow.mode === 'strict') {
      detailLines.push(`时间窗口：严格，${timeWindow.formatWindowRange(resolvedWindow)}（当前在时间窗口内）`);
      if (windowAudit && typeof windowAudit.skewMs === 'number') {
        const skewAbs = Math.abs(windowAudit.skewMs);
        if (skewAbs > timeWindow.CLOCK_SKEW_LIMIT_MS) {
          const minutes = Math.max(1, Math.round(skewAbs / 60000));
          detailLines.push(`本机时间与考试站点相差约 ${minutes} 分钟，已按考试站点时间判断，请校准系统时间`);
        }
      }
    }
    if (notes) {
      detailLines.push('', '考前须知：', notes);
    }
    detailLines.push('', exitHint);
    const dialogOptions = {
      type: 'info',
      title: '进入考试',
      message: `即将进入考试「${exam.name}」`,
      detail: detailLines.join('\n'),
      buttons: ['进入考试', '取消'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    };

    let choice;
    try {
      choice = parent ? await dialog.showMessageBox(parent, dialogOptions) : await dialog.showMessageBox(dialogOptions);
    } catch (err) {
      return { ok: false, error: '无法进入考试' };
    }

    if (!choice || choice.response !== 0) {
      return { ok: false, cancelled: true };
    }
  } else if (notes) {
    // 即使开启「跳过进入考试确认弹窗」，有考前须知时仍先展示须知
    const homeWin = getHomeWindow();
    const parent = homeWin && homeWin.isVisible() ? homeWin : null;
    const noticeOptions = {
      type: 'info',
      title: '考前须知',
      message: `进入「${exam.name}」前请阅读考前须知`,
      detail: notes,
      buttons: ['进入考试', '取消'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    };
    let notice;
    try {
      notice = parent ? await dialog.showMessageBox(parent, noticeOptions) : await dialog.showMessageBox(noticeOptions);
    } catch (err) {
      return { ok: false, error: '无法进入考试' };
    }
    if (!notice || notice.response !== 0) {
      return { ok: false, cancelled: true };
    }
  }

  // 确认框停留期间状态可能已变化：退出、更新启动或已存在考试窗口，均不再创建
  if (isQuitting) {
    return { ok: false, cancelled: true };
  }

  if (updateFlowActive) {
    return { ok: false, error: '更新进行中，请稍后再试' };
  }

  if (getFormalExamWindow()) {
    focusExam();
    return { ok: true };
  }

  // 进入新考试：清空上一次考试的渲染进程崩溃提示
  pendingRendererCrashNotice = null;
  sendToHome('home:clear-diagnostic-notice');

  // 写入壳会话：只包含考试 URL/名称/时间与退出码哈希，不读取页面状态
  beginExamSession(exam, opts.resumeSession);

  try {
    const home = getHomeWindow();
    if (home) {
      home.hide();
    }

    const win = createExamWindow(exam, {
      patrolEnabled: policy.patrolEnabled,
      keyboardLockEnabled: policy.keyboardLockEnabled,
      isQuitting: () => isQuitting,
      onEmergencyExit: () => requestEmergencyExit(),
      onGenerateDiagnostic: (payload) => runExamDiagnosticFlow(payload),
      getDisplays: E2E_MODE ? () => e2eDisplaysOverride || screen.getAllDisplays() : undefined,
      onEvent: (event, detail) => {
        handleExamDiagnosticEvent(event, detail);
        store.recordAudit(event, {
          examId: exam.id,
          examName: exam.name,
          ...(detail || {})
        });
      }
    });
    examWindow = win;
    currentExam = exam;
    win.on('closed', onExamClosed);

    if (appTray) {
      appTray.setExamMode(true);
    }

    store.recordAudit('exam-start', {
      examId: exam.id,
      examName: exam.name,
      patrolEnabled: policy.patrolEnabled,
      keyboardLockEnabled: policy.keyboardLockEnabled,
      source: opts.from === 'package'
        ? 'package'
        : opts.from === 'cli'
          ? 'cli'
          : opts.from === 'resume'
            ? 'resume'
            : skipConfirm
              ? 'skip-confirm'
              : 'dialog',
      ...(windowAudit || {}),
      ...(opts.packageId ? { packageId: opts.packageId } : {})
    });

    // 记录最近使用时间，供「最近使用」排序；内置考试固定置顶无需记录
    if (!exam.builtin && store.getExam(exam.id)) {
      store.markExamUsed(exam.id);
    }

    return { ok: true };
  } catch (err) {
    clearExamSession();
    console.warn('[main] 创建考试窗口失败：', err && err.message ? err.message : err);
    showHomeWindow();
    showErrorDialog('无法进入考试', err && err.message ? err.message : String(err), diagnosticErrorOptions('exam-start'));
    return { ok: false, error: '无法启动考试窗口' };
  }
}

/* =========================================================
   更新流程接线
   ========================================================= */

// 更新流程进行中：即使所有窗口都关闭也不退出应用
function setUpdateFlowActive(active) {
  updateFlowActive = Boolean(active);
}

// 考试包导出是否进行中
function isPackageExporting() {
  return Boolean(packageExportTask);
}

function hideMainWindow() {
  // 应用退出过程中不再操作主界面
  if (isQuitting) {
    return;
  }
  const home = getHomeWindow();
  if (home) {
    home.hide();
  }
}

function restoreMainWindow() {
  if (isQuitting) {
    return;
  }
  const home = getHomeWindow();
  if (!home) {
    createHomeWindow();
    return;
  }
  if (home.isMinimized()) {
    home.restore();
  }
  home.show();
  home.focus();
}

function beepSystemSound() {
  // Windows 下由独立子进程异步播放，避免 shell.beep() 在主进程主线程同步播放阻塞窗口消息循环
  systemSound.play();
}

function playUpdateDoneSound() {
  if (!store.getNotifications().updateDoneSound) {
    return;
  }
  beepSystemSound();
}

// 把存储中的设置同步到运行时（主题、缩放、开机自启动等）
function applyRuntimeSettings() {
  nativeTheme.themeSource = store.getTheme();
  applyHomeThemeBackground();
  applyUiScaleToWindow(getHomeWindow());
  applyLaunchOnBoot(store.getLaunchOnBoot());
}

function scheduleAutoUpdateCheck() {
  if (!E2E_MODE && store.getUpdateCheckMode() !== 'manual') {
    scheduleUpdateCheck(buildUpdateOptions());
  }
}

// 「仅通知」模式：发系统通知并提示设置页，不弹模态框
function notifyUpdateAvailable(info) {
  const version = info && info.version ? String(info.version) : '';
  if (appTray && version) {
    appTray.notify('发现新版本 v' + version + '，可在设置中查看并更新');
  }
  sendToHome('home:update-available', { version });
}

function buildUpdateOptions() {
  return {
    isBlocked: () => Boolean(getExamWindow()) || updateFlowActive || isPackageExporting(),
    getWindow: () => homeWindow,
    hideMainWindow,
    restoreMainWindow,
    setUpdateFlowActive,
    getUpdateCheckMode: () => store.getUpdateCheckMode(),
    autoDownload: () => store.getAutoDownloadUpdate(),
    autoInstallOnQuit: () => store.getAutoInstallOnQuit(),
    notifyAvailable: notifyUpdateAvailable,
    playUpdateDoneSound,
    recordAudit: (event, detail) => store.recordAudit(event, detail),
    recordLog: (event, payload) => store.recordRuntimeLog('update', event, payload)
  };
}

/* =========================================================
   考试配置导入 / 导出
   ========================================================= */

// 文件名安全化：替换 Windows 非法字符与控制字符，空名称回退，规避保留名
function sanitizeFileName(name) {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .trim();
  const base = cleaned || '考试配置';
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(base) ? `_${base}` : base;
}

// 导出指定考试为 .cxdkh 配置文件
async function exportExamConfig(id) {
  const built = store.buildExportPayload(id);
  if (!built || !built.ok) {
    return built;
  }

  const parent = getHomeWindow();
  const defaultPath = path.join(
    app.getPath('documents'),
    `${sanitizeFileName(built.payload.exam.name)}${EXAM_FILE_EXT}`
  );
  const options = {
    title: '导出考试配置',
    defaultPath,
    filters: EXAM_FILE_FILTER,
    properties: ['createDirectory', 'showOverwriteConfirmation']
  };

  let choice;
  try {
    choice = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
  } catch (err) {
    console.warn('[main] 打开导出对话框失败：', err && err.message ? err.message : err);
    return { ok: false, error: '保存文件失败，请检查磁盘或安全软件后重试' };
  }

  if (!choice || choice.canceled || !choice.filePath) {
    return { cancelled: true };
  }

  // 用户未输入扩展名时自动补全
  const file = choice.filePath.toLowerCase().endsWith(EXAM_FILE_EXT)
    ? choice.filePath
    : `${choice.filePath}${EXAM_FILE_EXT}`;

  try {
    fs.writeFileSync(file, JSON.stringify(built.payload, null, 2), 'utf8');
  } catch (err) {
    console.warn('[main] 写入考试配置失败：', err && err.message ? err.message : err);
    return { ok: false, error: '保存文件失败，请检查磁盘或安全软件后重试' };
  }

  store.recordAudit('exam-export', { examId: id, examName: built.payload.exam.name });
  return { ok: true, path: file };
}

// 导入前的统一拦截：考试 / 彩排进行中或更新进行中
function checkImportBlocked() {
  if (isPracticeActive()) {
    if (appTray) {
      appTray.notify(PRACTICE_IMPORT_CONFIG_BLOCKED_BODY);
    } else {
      console.warn('[main] 托盘不可用，无法提示：' + PRACTICE_IMPORT_CONFIG_BLOCKED_BODY);
    }
    focusPracticeWindow();
    return { ok: false, blocked: true, error: PRACTICE_IMPORT_CONFIG_BLOCKED_BODY };
  }
  if (getFormalExamWindow()) {
    if (appTray) {
      appTray.notify(IMPORT_EXAM_BLOCKED_BODY);
    }
    focusExam();
    return { ok: false, error: '考试进行中，请稍后再试' };
  }
  if (updateFlowActive) {
    return { ok: false, error: '更新进行中，请稍后再试' };
  }
  return null;
}

// 读取并导入 .cxdkh 配置文件；冲突时询问覆盖或新建
async function importExamFromFile(filePath) {
  const blocked = checkImportBlocked();
  if (blocked) {
    return blocked;
  }

  const fail = (error) => {
    showErrorDialog('无法导入考试配置', error, diagnosticErrorOptions('config-import'));
    return { ok: false, error };
  };

  if (!filePath) {
    return fail('无法读取配置文件，请确认文件存在');
  }

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    return fail('无法读取配置文件，请确认文件存在');
  }

  if (!stat.isFile()) {
    return fail('无法读取配置文件，请确认文件存在');
  }

  if (stat.size > EXAM_FILE_MAX_BYTES) {
    return fail('配置文件超过 256 KB，无法导入');
  }

  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    return fail('无法读取配置文件，请检查权限后重试');
  }

  const parsed = store.parseExamFile(text);
  if (!parsed.ok) {
    return fail(parsed.error);
  }

  const exam = parsed.exam;
  const conflict = store.findConflict(exam.name, exam.url);
  const options = conflict
    ? {
        type: 'warning',
        title: '导入考试配置',
        message: '已存在同名或同地址的考试',
        detail: [
          `已有考试：${conflict.name}`,
          `已有地址：${conflict.url}`,
          '',
          '覆盖更新：保留原考试的位置与创建时间，仅更新名称、地址和图标。',
          '新建副本：保留已有考试，另外新增一条导入的考试。'
        ].join('\n'),
        buttons: ['覆盖更新', '新建副本', '取消'],
        defaultId: 0,
        cancelId: 2,
        noLink: true
      }
    : {
        type: 'info',
        title: '导入考试配置',
        message: `是否导入考试「${exam.name}」？`,
        detail: `网页地址：${exam.url}`,
        buttons: ['导入', '取消'],
        defaultId: 0,
        cancelId: 1,
        noLink: true
      };

  const parent = getHomeWindow();
  let choice;
  try {
    choice = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  } catch (err) {
    console.warn('[main] 显示导入确认框失败：', err && err.message ? err.message : err);
    return { ok: false, error: '无法导入考试配置' };
  }

  if (!choice) {
    return { cancelled: true };
  }

  const cancelId = options.cancelId;
  if (choice.response === cancelId || (!conflict && choice.response !== 0)) {
    return { cancelled: true };
  }

  const strategy = conflict && choice.response === 0 ? 'overwrite' : 'new';
  const existingId = strategy === 'overwrite' ? conflict.id : undefined;

  const result = store.importExam(exam, strategy, existingId);
  if (!result || !result.ok) {
    const error = result && result.error ? result.error : '无法导入考试配置';
    showErrorDialog('无法导入考试配置', error, diagnosticErrorOptions('config-import'));
    return { ok: false, error };
  }

  const status = result.mode === 'overwrite' ? 'updated' : 'imported';
  const name = exam.name;
  store.recordAudit('exam-import', { name, url: exam.url, mode: result.mode });

  sendToHome('home:import-result', { status, name });
  showHomeWindow();
  const home = getHomeWindow();
  if (home) {
    home.focus();
  }

  return { ok: true, status, name };
}

// 工具栏导入：先选择文件，再走统一导入流程
async function pickAndImportExam() {
  const blocked = checkImportBlocked();
  if (blocked) {
    return blocked;
  }

  const parent = getHomeWindow();
  const options = {
    title: '导入考试配置',
    filters: EXAM_FILE_FILTER,
    properties: ['openFile']
  };

  let choice;
  try {
    choice = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  } catch (err) {
    console.warn('[main] 打开导入对话框失败：', err && err.message ? err.message : err);
    return { ok: false, error: '无法导入考试配置' };
  }

  if (!choice || choice.canceled || !choice.filePaths || !choice.filePaths.length) {
    return { cancelled: true };
  }

  return importExamFromFile(choice.filePaths[0]);
}

// 导出考试配置方案（个性化设置 + 全部自定义考试）
async function exportProfileConfig() {
  const built = store.buildProfilePayload();
  if (!built || !built.ok) {
    return built;
  }

  const parent = getHomeWindow();
  const defaultPath = path.join(
    app.getPath('documents'),
    `创新队考试配置方案${PROFILE_FILE_EXT}`
  );
  const options = {
    title: '导出考试配置方案',
    defaultPath,
    filters: PROFILE_FILE_FILTER,
    properties: ['createDirectory', 'showOverwriteConfirmation']
  };

  let choice;
  try {
    choice = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
  } catch (err) {
    console.warn('[main] 打开方案导出对话框失败：', err && err.message ? err.message : err);
    return { ok: false, error: '保存文件失败，请检查磁盘或安全软件后重试' };
  }

  if (!choice || choice.canceled || !choice.filePath) {
    return { cancelled: true };
  }

  const file = choice.filePath.toLowerCase().endsWith(PROFILE_FILE_EXT)
    ? choice.filePath
    : `${choice.filePath}${PROFILE_FILE_EXT}`;

  try {
    fs.writeFileSync(file, JSON.stringify(built.payload, null, 2), 'utf8');
  } catch (err) {
    console.warn('[main] 写入考试配置方案失败：', err && err.message ? err.message : err);
    return { ok: false, error: '保存文件失败，请检查磁盘或安全软件后重试' };
  }

  store.recordAudit('profile-export', { examCount: built.payload.exams.length });
  return { ok: true, path: file };
}

// 导入考试配置方案：覆盖当前设置与自定义考试列表
async function importProfileConfig() {
  if (isPracticeActive()) {
    notifyProfileImportBlocked(PRACTICE_IMPORT_PROFILE_BLOCKED_BODY, 'practice');
    focusPracticeWindow();
    return { ok: false, blocked: true, error: PRACTICE_IMPORT_PROFILE_BLOCKED_BODY };
  }
  profileImportActive = true;
  try {
    return await importProfileConfigInner();
  } finally {
    profileImportActive = false;
  }
}

async function importProfileConfigInner() {
  const parent = getHomeWindow();
  const options = {
    title: '导入考试配置方案',
    filters: PROFILE_FILE_FILTER,
    properties: ['openFile']
  };

  let choice;
  try {
    choice = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  } catch (err) {
    console.warn('[main] 打开方案导入对话框失败：', err && err.message ? err.message : err);
    return { ok: false, error: '无法导入考试配置方案' };
  }

  if (!choice || choice.canceled || !choice.filePaths || !choice.filePaths.length) {
    return { cancelled: true };
  }

  const filePath = choice.filePaths[0];
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    return { ok: false, error: '无法读取配置文件，请确认文件存在' };
  }
  if (!stat.isFile()) {
    return { ok: false, error: '无法读取配置文件，请确认文件存在' };
  }
  if (stat.size > PROFILE_FILE_MAX_BYTES) {
    return { ok: false, error: '配置方案文件超过 1 MB，无法导入' };
  }

  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    return { ok: false, error: '无法读取配置文件，请检查权限后重试' };
  }

  const parsed = store.parseProfileFile(text);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }

  const confirmOptions = {
    type: 'warning',
    title: '导入考试配置方案',
    message: '导入将覆盖当前设置与自定义考试列表',
    detail: [
      `包含 ${parsed.exams.length} 个自定义考试`,
      '现有设置与自定义考试将被替换，内置考试保留。'
    ].join('\n'),
    buttons: ['导入覆盖', '取消'],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  };

  let confirm;
  try {
    confirm = parent
      ? await dialog.showMessageBox(parent, confirmOptions)
      : await dialog.showMessageBox(confirmOptions);
  } catch (err) {
    console.warn('[main] 显示方案导入确认框失败：', err && err.message ? err.message : err);
    return { ok: false, error: '无法导入考试配置方案' };
  }

  if (!confirm || confirm.response !== 0) {
    return { cancelled: true };
  }

  const result = store.importProfile(parsed);
  if (!result || !result.ok) {
    return { ok: false, error: result && result.error ? result.error : '无法导入考试配置方案' };
  }

  store.recordAudit('profile-import', { source: 'ui', examCount: result.examCount });
  applyRuntimeSettings();
  scheduleAutoUpdateCheck();
  return { ok: true, examCount: result.examCount };
}

// 导出考试包：校验表单 → 保存对话框 → 下载安装包 → 生成并回读校验 zip → 原子写出
async function exportExamPackageFromUi(payload) {
  if (packageExportTask) {
    return { ok: false, error: '已有考试包导出任务正在进行，请稍候' };
  }
  if (isPracticeActive()) {
    return { ok: false, error: PRACTICE_EXPORT_PACKAGE_BLOCKED_BODY };
  }
  if (isDefaultAppLaunch() && !E2E_MODE && process.env.EXAM_ALLOW_PACKAGE_EXPORT_DEV !== '1') {
    return { ok: false, error: examPackage.EXPORT_ERRORS.dev };
  }
  if (updateFlowActive) {
    return { ok: false, error: '正在更新，暂时无法导出考试包' };
  }

  const input = payload && typeof payload === 'object' ? payload : {};
  const examId = typeof input.examId === 'string' ? input.examId : '';
  const state = store.getState();
  const customExams = state.exams.filter((exam) => !exam.builtin);
  if (!customExams.length) {
    return { ok: false, error: examPackage.EXPORT_ERRORS.noExam };
  }
  const description = typeof input.description === 'string' ? input.description : '';
  if (Array.from(description).length > 500) {
    return { ok: false, error: '考试说明不能超过 500 个字符' };
  }
  const sessionInput = Array.isArray(input.sessions)
    ? input.sessions
    : (examId ? [{
      examId,
      start: input.start,
      end: input.end,
      mode: input.mode
    }] : []);
  if (!sessionInput.length) {
    return { ok: false, error: '请至少选择一场考试' };
  }
  if (sessionInput.length > store.PACKAGE_MAX_SESSIONS) {
    return { ok: false, error: `最多选择 ${store.PACKAGE_MAX_SESSIONS} 场考试` };
  }
  const resolvedSessions = store.resolveExportSessions({
    sessions: sessionInput,
    description
  });
  if (!resolvedSessions.ok) {
    return { ok: false, error: resolvedSessions.error };
  }

  const appVersion = app.getVersion();
  const examNames = resolvedSessions.exams.map((item) => item.name);
  const defaultPath = path.join(
    app.getPath('documents'),
    examPackage.buildPackageFileName(examNames, appVersion)
  );
  const saveOptions = {
    title: '导出考试包',
    defaultPath,
    filters: PACKAGE_FILE_FILTER,
    properties: ['createDirectory', 'showOverwriteConfirmation']
  };
  const parent = getHomeWindow();
  let choice;
  try {
    choice = parent
      ? await dialog.showSaveDialog(parent, saveOptions)
      : await dialog.showSaveDialog(saveOptions);
  } catch (err) {
    console.warn('[main] 打开考试包导出对话框失败：', err && err.message ? err.message : err);
    return { ok: false, error: examPackage.EXPORT_ERRORS.save };
  }
  if (!choice || choice.canceled || !choice.filePath) {
    return { cancelled: true };
  }
  const targetPath = choice.filePath.toLowerCase().endsWith('.zip')
    ? choice.filePath
    : `${choice.filePath}.zip`;

  const controller = new AbortController();
  const task = { controller };
  packageExportTask = task;
  try {
    const result = await examPackage.exportExamPackage({
      appVersion,
      sessions: sessionInput,
      description,
      targetPath,
      fetchImpl: net.fetch.bind(net),
      allowInsecureHttp: E2E_MODE || process.env.EXAM_ALLOW_INSECURE_PACKAGE_FEED === '1',
      serverUrl: process.env.EXAM_UPDATE_SERVER || undefined,
      onProgress: (progress) => {
        if (packageExportTask === task) {
          sendToHome('home:exam-package-progress', progress);
        }
      },
      signal: controller.signal,
      corruptVerifyForTest: E2E_MODE && process.env.EXAM_PACKAGE_TEST_CORRUPT === '1'
    });
    const firstSessionExamId = sessionInput[0] && typeof sessionInput[0].examId === 'string'
      ? sessionInput[0].examId
      : '';
    store.recordAudit('exam-package-export', {
      examId: result.examId || examId || firstSessionExamId,
      examName: result.examName,
      appVersion: result.appVersion,
      packageId: result.packageId,
      bytes: result.bytes,
      hasTimeWindow: result.hasTimeWindow,
      schemaVersion: 3,
      sessionCount: result.sessionCount,
      strictWindowCount: result.strictWindowCount,
      sessionIds: result.sessionIds || [],
      examNames: result.examNames || []
    });
    return {
      ok: true,
      path: result.path,
      fileName: path.basename(result.path),
      appVersion: result.appVersion,
      examName: result.examName,
      sessionCount: result.sessionCount,
      examNames: result.examNames || []
    };
  } catch (err) {
    if (err && err.code === 'cancelled') {
      return { ok: false, cancelled: true, error: examPackage.EXPORT_ERRORS.cancelled };
    }
    const message = err && err.message ? String(err.message) : '导出考试包失败，请重试';
    if (err && err.code !== 'window') {
      store.recordRuntimeLog('startup', 'exam-package-export-failed', {
        level: 'error',
        message,
        detail: { code: err.code || 'export-error' }
      });
    }
    return { ok: false, error: message };
  } finally {
    if (packageExportTask === task) {
      packageExportTask = null;
    }
  }
}

function cancelExamPackageExport() {
  if (!packageExportTask) {
    return { ok: false, error: '当前没有进行中的导出任务' };
  }
  packageExportTask.controller.abort();
  return { ok: true };
}

// 考试包导入阻断提示：托盘可用时通知，否则写日志
function notifyPackageImportBlocked(body, reason, source) {
  if (appTray) {
    appTray.notify(body);
  } else {
    console.warn('[main] 托盘不可用，无法提示：' + body);
  }
  store.recordRuntimeLog('startup', 'exam-package-import-blocked', {
    level: 'warn',
    message: body,
    detail: { reason, source: source || 'cli' }
  });
}

function showPackageImportError(error) {
  const win = getHomeWindow();
  const options = diagnosticErrorOptions('package-import');
  if (win && win.isVisible()) {
    showErrorDialog('无法导入考试包', error, options);
  } else {
    showErrorDialogAfterHomeVisible('无法导入考试包', error, options);
  }
}

function waitForHomeVisible() {
  return new Promise((resolve) => {
    const win = getHomeWindow();
    if (!win) {
      resolve(null);
      return;
    }
    if (win.isVisible()) {
      resolve(win);
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(win);
    };
    win.once('show', finish);
    setTimeout(finish, 3000);
  });
}

// 导入考试包（zip 或已解压目录）：校验 → 阻断检查 → 覆盖/追加/取消 → 单次原子写入 → 进入指定考试
async function importExamPackageFromCli(packagePath, options) {
  if (packageImportActive) {
    return { ok: false, error: '已有考试包导入任务正在进行，请稍候' };
  }
  packageImportActive = true;
  try {
    return await importExamPackageFromCliInner(packagePath, options);
  } finally {
    packageImportActive = false;
  }
}

async function importExamPackageFromCliInner(packagePath, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const source = opts.source || 'cli';

  const verified = examPackage.validatePackageFromPath(packagePath, {
    currentVersion: app.getVersion()
  });
  if (!verified || !verified.ok) {
    const error = verified && verified.error ? verified.error : examPackage.ERRORS.damaged;
    showPackageImportError(error);
    return { ok: false, error };
  }
  const parsed = verified.config;

  if (isPracticeActive()) {
    notifyPackageImportBlocked(PRACTICE_IMPORT_PACKAGE_BLOCKED_BODY, 'practice', source);
    focusPracticeWindow();
    return { ok: false, blocked: true, error: PRACTICE_IMPORT_PACKAGE_BLOCKED_BODY };
  }
  if (getFormalExamWindow()) {
    notifyPackageImportBlocked(PACKAGE_IMPORT_BLOCKED_EXAM_BODY, 'exam', source);
    focusExam();
    return { ok: false, blocked: true, error: PACKAGE_IMPORT_BLOCKED_EXAM_BODY };
  }
  if (updateFlowActive) {
    updateWindow.focusWindow();
    notifyPackageImportBlocked(PACKAGE_IMPORT_BLOCKED_UPDATE_BODY, 'update', source);
    return { ok: false, blocked: true, error: PACKAGE_IMPORT_BLOCKED_UPDATE_BODY };
  }

  const currentState = store.getState();
  const existingCustom = currentState.exams.filter((exam) => !exam.builtin);
  let mode = 'overwrite';

  if (existingCustom.length > 0) {
    showHomeWindow();
    await waitForHomeVisible();
    const parent = getHomeWindow();
    const sessionDetailLines = parsed.sessions.map((session, index) => {
      const windowText = session.window
        ? `${formatWindowModeLabel(session.window.mode)} ${timeWindow.formatWindowRange(session.window)}`
        : '未设置';
      return `${index + 1}. ${session.examName}\n   网址：${session.examUrl}\n   时间窗口：${windowText}`;
    });
    const confirmOptions = {
      type: 'question',
      title: '导入考试包',
      message: '本机已有自定义考试，请选择导入方式',
      detail: [
        `包内场次：${parsed.sessions.length} 场`,
        ...sessionDetailLines,
        `本机现有自定义考试：${existingCustom.length} 个`,
        '',
        '覆盖：只保留考试包内的考试，现有自定义考试将被移除（内置考试保留）。',
        '追加：保留现有自定义考试，并加入考试包内的考试（同地址考试将更新）。'
      ].join('\n'),
      buttons: ['覆盖', '追加', '取消'],
      defaultId: 1,
      cancelId: 2,
      noLink: true
    };
    let choice;
    try {
      choice = parent
        ? await dialog.showMessageBox(parent, confirmOptions)
        : await dialog.showMessageBox(confirmOptions);
    } catch (err) {
      console.warn('[main] 显示考试包导入确认框失败：', err && err.message ? err.message : err);
      choice = null;
    }
    if (!choice || (choice.response !== 0 && choice.response !== 1)) {
      showHomeWindow();
      sendToHome('home:import-result', { kind: 'package-cancelled' });
      return { ok: false, cancelled: true, error: '已取消导入考试包' };
    }
    mode = choice.response === 0 ? 'overwrite' : 'append';
  }

  const result = store.importExamPackage(parsed, mode);
  if (!result || !result.ok) {
    const error = result && result.error ? result.error : '保存失败，请检查磁盘或安全软件后重试';
    showPackageImportError(error);
    return { ok: false, error };
  }

  const sessionCount = parsed.sessions.length;
  const strictWindowCount = parsed.sessions.filter(
    (session) => session.window && session.window.mode === 'strict'
  ).length;
  const examNames = result.exams.map((item) => item.name);
  store.recordAudit('exam-package-import', {
    source,
    mode,
    packageId: parsed.packageId,
    examName: result.exam.name,
    appVersion: parsed.appVersion,
    schemaVersion: parsed.schemaVersion || 2,
    sessionCount,
    strictWindowCount,
    examNames,
    sessionIds: parsed.sessions.map((session) => session.sessionId)
  });
  applyRuntimeSettings();
  sendToHome('home:refresh-state');

  const importedExam = result.exam;

  if (sessionCount > 1) {
    // 多场次包：不自动进入，回到主界面并提示一次场次列表
    showHomeWindow();
    const parent = getHomeWindow();
    const detailLines = parsed.sessions.map((session, index) => {
      const windowText = session.window
        ? `${formatWindowModeLabel(session.window.mode)} ${timeWindow.formatWindowRange(session.window)}`
        : '未设置';
      return `${index + 1}. ${session.examName}\n网址：${session.examUrl}\n时间窗口：${windowText}`;
    });
    const infoOptions = {
      type: 'info',
      title: '考试包已导入',
      message: `已导入 ${sessionCount} 场考试，请在主界面选择本场考试进入。`,
      detail: detailLines.join('\n'),
      buttons: ['知道了'],
      defaultId: 0,
      noLink: true
    };
    try {
      if (parent) {
        await dialog.showMessageBox(parent, infoOptions);
      } else {
        await dialog.showMessageBox(infoOptions);
      }
    } catch (err) {
      console.warn('[main] 显示多场次导入提示失败：', err && err.message ? err.message : err);
    }
    return {
      ok: true,
      mode,
      exam: importedExam,
      exams: result.exams,
      examName: importedExam.name,
      examNames,
      packageId: parsed.packageId,
      sessionCount,
      multiSession: true,
      startResult: null
    };
  }

  const started = await startExam(importedExam.id, {
    skipConfirm: true,
    from: 'package',
    packageId: parsed.packageId
  });
  const windowBlocked = Boolean(started && started.windowBlocked);
  if (!started || !started.ok) {
    showHomeWindow();
    if (started && started.error && !windowBlocked) {
      showErrorDialog('无法进入考试', started.error, diagnosticErrorOptions('exam-start'));
    }
  }
  return {
    ok: true,
    mode,
    exam: importedExam,
    exams: result.exams,
    examName: importedExam.name,
    examNames,
    packageId: parsed.packageId,
    sessionCount,
    multiSession: false,
    windowBlocked,
    startResult: started
  };
}

// 恢复数据备份：二次确认后替换当前数据并同步运行时设置
async function restoreBackupWithConfirm(name) {
  const parent = getHomeWindow();
  const options = {
    type: 'warning',
    title: '恢复数据备份',
    message: '确定恢复该备份吗？',
    detail: '当前设置与考试列表将被备份内容替换，恢复后无法撤销。',
    buttons: ['恢复', '取消'],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  };

  let choice;
  try {
    choice = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  } catch (err) {
    console.warn('[main] 显示恢复备份确认框失败：', err && err.message ? err.message : err);
    return { ok: false, error: '无法恢复备份' };
  }

  if (!choice || choice.response !== 0) {
    return { cancelled: true };
  }

  const result = store.restoreBackup(name);
  if (!result || !result.ok) {
    return { ok: false, error: result && result.error ? result.error : '无法恢复备份' };
  }

  store.recordAudit('backup-restore', { name });
  applyRuntimeSettings();
  scheduleAutoUpdateCheck();
  return { ok: true };
}

function resetAppSettings() {
  const result = store.resetSettings();
  if (result && result.ok) {
    store.recordAudit('settings-reset', { source: 'ui' });
    applyRuntimeSettings();
    scheduleAutoUpdateCheck();
  }
  return result;
}

/* =========================================================
   批量导入、快捷方式、连通性检测、审计与诊断
   ========================================================= */

// 批量导入考试 CSV
async function importExamsCsvDialog() {
  const parent = getHomeWindow();
  const options = {
    title: '批量导入考试',
    filters: CSV_FILE_FILTER,
    properties: ['openFile']
  };

  let choice;
  try {
    choice = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  } catch (err) {
    console.warn('[main] 打开批量导入对话框失败：', err && err.message ? err.message : err);
    return { ok: false, error: '无法打开批量导入对话框' };
  }

  if (!choice || choice.canceled || !choice.filePaths || !choice.filePaths.length) {
    return { cancelled: true };
  }

  const filePath = choice.filePaths[0];
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    return { ok: false, error: '无法读取 CSV 文件，请确认文件存在' };
  }
  if (!stat.isFile()) {
    return { ok: false, error: '无法读取 CSV 文件，请确认文件存在' };
  }
  if (stat.size > CSV_FILE_MAX_BYTES) {
    return { ok: false, error: 'CSV 文件超过 1 MB，无法批量导入' };
  }

  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    return { ok: false, error: '无法读取 CSV 文件，请检查权限后重试' };
  }

  const parsed = store.parseExamCsv(text);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }
  if (!parsed.rows.length) {
    const firstError = parsed.errors.length ? parsed.errors[0].message : 'CSV 中没有有效的考试数据';
    showErrorDialog('无法批量导入考试', firstError, diagnosticErrorOptions('csv-import'));
    return { ok: false, error: firstError };
  }

  const skippedPreview = parsed.errors
    .slice(0, 5)
    .map((item) => `第 ${item.line} 行：${item.message}`);
  const confirmOptions = {
    type: 'info',
    title: '批量导入考试',
    message: `是否批量导入 ${parsed.rows.length} 个考试？`,
    detail: [
      `可导入：${parsed.rows.length} 个`,
      `格式错误：${parsed.errors.length} 条`,
      skippedPreview.length ? `\n${skippedPreview.join('\n')}` : ''
    ].filter(Boolean).join('\n'),
    buttons: ['导入', '取消'],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  };

  let confirm;
  try {
    confirm = parent
      ? await dialog.showMessageBox(parent, confirmOptions)
      : await dialog.showMessageBox(confirmOptions);
  } catch (err) {
    return { ok: false, error: '无法批量导入考试' };
  }
  if (!confirm || confirm.response !== 0) {
    return { cancelled: true };
  }

  const result = store.importExamsBulk(parsed.rows);
  if (!result || !result.ok) {
    const error = result && result.error ? result.error : '批量导入考试失败';
    showErrorDialog('无法批量导入考试', error, diagnosticErrorOptions('csv-import'));
    return { ok: false, error };
  }

  const skippedCount = parsed.errors.length + result.skipped.length;
  store.recordAudit('exam-bulk-import', {
    file: path.basename(filePath),
    imported: result.imported,
    skipped: skippedCount
  });
  return { ok: true, imported: result.imported, skipped: skippedCount };
}

// 为单场考试创建桌面快捷方式（Windows .lnk）
function createExamShortcut(id) {
  const exam = store.getExam(id);
  if (!exam) {
    return { ok: false, error: '考试不存在' };
  }
  if (process.platform !== 'win32') {
    return { ok: false, error: '仅 Windows 支持创建桌面快捷方式' };
  }
  if (typeof shell.writeShortcutLink !== 'function') {
    return { ok: false, error: '当前环境不支持创建快捷方式' };
  }

  const isDev = isDefaultAppLaunch();
  const desktopDir =
    E2E_MODE && process.env.EXAM_SHORTCUT_DIR
      ? process.env.EXAM_SHORTCUT_DIR
      : app.getPath('desktop');
  const fileName = `${sanitizeFileName(APP_NAME + '-' + exam.name)}.lnk`;
  const shortcutPath = path.join(desktopDir, fileName);
  const args = isDev
    ? `"${app.getAppPath()}" --exam "${exam.id}"`
    : `--exam "${exam.id}"`;

  try {
    fs.mkdirSync(desktopDir, { recursive: true });
    const operation = fs.existsSync(shortcutPath) ? 'replace' : 'create';
    const ok = shell.writeShortcutLink(shortcutPath, operation, {
      target: process.execPath,
      args,
      cwd: isDev ? app.getAppPath() : path.dirname(process.execPath),
      description: `创新队考试系统 - ${exam.name}`,
      // 打包后 favicon.ico 位于 app.asar 内，Windows 快捷方式无法读取，
      // 改用已内嵌应用图标的 exe，避免桌面快捷方式显示为空白图标
      icon: isDev ? ICON_FILE : process.execPath,
      iconIndex: 0,
      appUserModelId: APP_USER_MODEL_ID
    });
    if (!ok) {
      return { ok: false, error: '创建桌面快捷方式失败，请检查桌面写入权限后重试' };
    }
  } catch (err) {
    console.warn('[main] 创建桌面快捷方式失败：', err && err.message ? err.message : err);
    return { ok: false, error: '创建桌面快捷方式失败，请检查桌面写入权限后重试' };
  }

  store.recordAudit('exam-shortcut', { examId: exam.id, examName: exam.name });
  return { ok: true, path: shortcutPath };
}

// 检测考试网址连通性
async function checkUrlForForm(rawUrl) {
  const result = await checkUrlReachable(rawUrl);
  store.recordAudit('url-check', {
    url: typeof rawUrl === 'string' ? rawUrl.trim() : '',
    ok: Boolean(result && result.ok),
    kind: result && result.kind ? result.kind : 'ok',
    status: result && result.status ? result.status : 0
  });
  return result;
}

// 导出诊断信息：运行环境 + 设置摘要 + 考试摘要 + 最近审计日志
async function exportDiagnosticsFile() {
  const parent = getHomeWindow();
  const now = new Date();
  const pad = (num) => String(num).padStart(2, '0');
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    '-',
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds())
  ].join('');
  const defaultPath = path.join(app.getPath('documents'), `创新队诊断信息-${stamp}.txt`);
  const options = {
    title: '导出诊断信息',
    defaultPath,
    filters: DIAG_FILE_FILTER,
    properties: ['createDirectory', 'showOverwriteConfirmation']
  };

  let choice;
  try {
    choice = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
  } catch (err) {
    return { ok: false, error: '保存文件失败，请检查磁盘或安全软件后重试' };
  }
  if (!choice || choice.canceled || !choice.filePath) {
    return { cancelled: true };
  }
  const file = choice.filePath.toLowerCase().endsWith('.txt')
    ? choice.filePath
    : `${choice.filePath}.txt`;

  const state = store.getState();
  const settingsSummary = {
    theme: state.theme,
    closeBehavior: state.closeBehavior,
    uiScale: state.uiScale,
    updateCheckMode: state.updateCheckMode,
    autoDownloadUpdate: state.autoDownloadUpdate,
    autoInstallOnQuit: state.autoInstallOnQuit,
    notifications: state.notifications,
    trayAction: state.trayAction,
    launchOnBoot: state.launchOnBoot,
    startMinimized: state.startMinimized,
    startMaximized: state.startMaximized,
    rememberWindow: state.rememberWindow,
    examSort: state.examSort,
    examView: state.examView,
    accentColor: state.accentColor,
    compactMode: state.compactMode,
    highContrast: state.highContrast,
    skipExamConfirm: state.skipExamConfirm,
    exitExamAction: state.exitExamAction,
    autoBackup: state.autoBackup,
    backupLimit: state.backupLimit,
    patrolEnabled: state.patrolEnabled,
    keyboardLockEnabled: state.keyboardLockEnabled
  };
  const examsSummary = state.exams.map((exam) => ({
    name: exam.name,
    url: exam.url,
    builtin: Boolean(exam.builtin),
    group: exam.group || '',
    tags: Array.isArray(exam.tags) ? exam.tags : [],
    favorite: exam.favorite === true,
    hasNotes: Boolean(exam.notes),
    patrolEnabled: typeof exam.patrolEnabled === 'boolean' ? exam.patrolEnabled : null,
    keyboardLockEnabled: typeof exam.keyboardLockEnabled === 'boolean' ? exam.keyboardLockEnabled : null
  }));
  const logs = store.listAuditLogs(200);
  const runtimeLogs = store.listRuntimeLogs(200);

  const lines = [
    '创新队考试系统诊断信息',
    `导出时间：${now.toLocaleString('zh-CN', { hour12: false })}`,
    `应用版本：v${app.getVersion()}`,
    `Electron：${process.versions.electron}`,
    `Chromium：${process.versions.chrome}`,
    `Node.js：${process.versions.node}`,
    `操作系统：${process.platform} ${process.arch} ${os.release()}`,
    `数据目录：${app.getPath('userData')}`,
    '',
    '【个性化与防作弊设置】',
    JSON.stringify(settingsSummary, null, 2),
    '',
    '【考试列表】',
    JSON.stringify(examsSummary, null, 2),
    '',
    `【更新与启动日志（${runtimeLogs.length} 条）】`,
    ...runtimeLogs.map((entry) => {
      const time = entry.time ? new Date(entry.time).toLocaleString('zh-CN', { hour12: false }) : '-';
      const category = entry.category === 'startup' ? '启动' : '更新';
      return `[${time}] [${category}][${entry.level}] ${entry.event} ${entry.message} ${JSON.stringify(entry.detail || {})}`;
    }),
    '',
    `【最近操作日志（${logs.length} 条）】`,
    ...logs.map((entry) => {
      const time = entry.time ? new Date(entry.time).toLocaleString('zh-CN', { hour12: false }) : '-';
      return `[${time}] ${entry.event} ${JSON.stringify(entry.detail || {})}`;
    })
  ];

  try {
    fs.writeFileSync(file, lines.join('\n'), 'utf8');
  } catch (err) {
    return { ok: false, error: '保存文件失败，请检查磁盘或安全软件后重试' };
  }

  store.recordAudit('diagnostics-export', { path: path.basename(file) });
  return { ok: true, path: file };
}

// 读取并解析配置方案文件：只读校验，不修改本地数据
function readProfileFile(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    return { ok: false, error: '无法读取配置文件，请确认文件存在' };
  }
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
      return { ok: false, error: '无法读取配置文件，请检查权限后重试' };
    }
    return { ok: false, error: '无法读取配置文件，请确认文件存在' };
  }
  if (!stat.isFile()) return { ok: false, error: '无法读取配置文件，请确认文件存在' };
  if (stat.size > PROFILE_FILE_MAX_BYTES) return { ok: false, error: '配置方案文件超过 1 MB，无法导入' };

  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    return { ok: false, error: '无法读取配置文件，请检查权限后重试' };
  }
  return store.parseProfileFile(text);
}

// 命令行/静默导入配置方案（不弹确认框）
function importProfileFileSilent(filePath) {
  const parsed = readProfileFile(filePath);
  if (!parsed.ok) return parsed;

  const result = store.importProfile(parsed);
  if (!result || !result.ok) {
    return { ok: false, error: result && result.error ? result.error : '无法导入配置方案' };
  }
  store.recordAudit('profile-import', { source: 'cli', examCount: result.examCount });
  return { ok: true, examCount: result.examCount };
}

// 考试/更新进行中阻止方案导入：托盘可用时通知，不可用时至少写日志
function notifyProfileImportBlocked(body, reason) {
  if (appTray) {
    appTray.notify(body);
  } else {
    console.warn('[main] 托盘不可用，无法提示：' + body);
  }
  store.recordRuntimeLog('startup', 'profile-import-blocked', {
    level: 'warn',
    message: body,
    detail: { reason, source: 'second-instance' }
  });
}

function findExamByTarget(target) {
  const value = typeof target === 'string' ? target.trim() : '';
  if (!value) return null;
  const exams = store.listExams();
  const exact = exams.find((exam) => exam.id === value);
  if (exact) return exact;
  const lower = value.toLowerCase();
  return exams.find((exam) => exam.name === value) ||
    exams.find((exam) => exam.name.toLowerCase() === lower) ||
    null;
}

async function startExamByTarget(target, options) {
  const exam = findExamByTarget(target);
  if (!exam) {
    return { ok: false, error: '未找到指定考试：' + String(target || '') };
  }
  return startExam(exam.id, options);
}

// 解析命令行参数：--exam <名称或 ID>、--profile <方案文件>、--exam-package <考试包>、--reset-settings；
// 同时兼容“打开方式”或拖到 exe 产生的裸 .cxdprofile 路径（映射为 --profile，已有 --profile 时不重复导入）
function parseCliOptions(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const result = { exam: '', profile: '', examPackage: '', resetSettings: false };

  for (let i = 0; i < args.length; i += 1) {
    const arg = typeof args[i] === 'string' ? args[i] : '';
    if (!arg) continue;
    if (arg === '--reset-settings') {
      result.resetSettings = true;
    } else if (arg === '--exam') {
      if (typeof args[i + 1] === 'string' && args[i + 1]) {
        result.exam = args[i + 1];
        i += 1;
      }
    } else if (arg.startsWith('--exam=')) {
      result.exam = arg.slice('--exam='.length);
    } else if (arg === '--profile') {
      if (typeof args[i + 1] === 'string' && args[i + 1]) {
        result.profile = args[i + 1];
        i += 1;
      }
    } else if (arg.startsWith('--profile=')) {
      result.profile = arg.slice('--profile='.length);
    } else if (arg === '--exam-package') {
      if (typeof args[i + 1] === 'string' && args[i + 1]) {
        result.examPackage = args[i + 1];
        i += 1;
      }
    } else if (arg.startsWith('--exam-package=')) {
      result.examPackage = arg.slice('--exam-package='.length);
    } else if (
      !result.profile &&
      !arg.startsWith('--') &&
      arg.toLowerCase().endsWith(PROFILE_FILE_EXT)
    ) {
      result.profile = arg;
    }
  }

  return result;
}

function hasCliPackageConflict(cli) {
  return Boolean(cli && cli.examPackage && (cli.profile || cli.resetSettings || cli.exam));
}

// 记录启动参数应用结果，便于「更新与启动日志」面板排查批处理/快捷方式启动问题
function recordStartupCli(cli, source, error, cancelled) {
  const applied = [];
  if (cli && cli.resetSettings) applied.push('--reset-settings');
  if (cli && cli.profile) applied.push('--profile');
  if (cli && cli.exam) applied.push('--exam');
  if (cli && cli.examPackage) applied.push('--exam-package');
  if (!applied.length && !error) {
    return;
  }

  const level = error ? 'error' : cancelled ? 'info' : 'success';
  const message = error
    ? `启动参数处理失败：${error}`
    : cancelled
      ? '已取消导入考试包'
      : `已应用启动参数：${applied.join(' ')}`;
  store.recordRuntimeLog('startup', 'startup-cli', {
    level,
    message,
    detail: {
      source,
      args: applied.join(' '),
      exam: cli && cli.exam ? cli.exam : '',
      profile: cli && cli.profile ? path.basename(cli.profile) : '',
      package: cli && cli.examPackage ? path.basename(cli.examPackage) : ''
    }
  });
}

// 从命令行参数中提取第一个有效的 .cxdkh 文件路径
function extractExamFile(argv) {
  const args = Array.isArray(argv) ? argv : [];
  for (const arg of args) {
    if (typeof arg !== 'string' || !arg) {
      continue;
    }
    if (!arg.toLowerCase().endsWith(EXAM_FILE_EXT)) {
      continue;
    }
    try {
      if (fs.existsSync(arg) && fs.statSync(arg).isFile()) {
        return arg;
      }
    } catch (err) {
      // 忽略无法访问的参数
    }
  }
  return '';
}

// 待导入的配置文件：来自启动参数或第二实例
let pendingExamFile = extractExamFile(process.argv.slice(1));
// 命令行参数：--exam / --profile / --reset-settings
const initialCliOptions = parseCliOptions(process.argv.slice(1));

// 主界面可见后执行待导入文件，避免对话框挂在隐藏窗口上
function flushPendingExamFile() {
  const file = pendingExamFile;
  if (!file) {
    return;
  }

  const win = getHomeWindow();
  if (!win || !win.isVisible()) {
    return;
  }

  pendingExamFile = '';
  importExamFromFile(file).catch((err) => {
    console.warn('[main] 导入考试配置失败：', err && err.message ? err.message : err);
  });
}

// 登记待导入文件；主界面尚未显示时等它显示后再导入
function queueExamFile(file) {
  if (!file) {
    return;
  }

  pendingExamFile = file;
  const win = getHomeWindow();
  if (win && !win.isVisible()) {
    win.once('show', flushPendingExamFile);
    return;
  }
  flushPendingExamFile();
}

// 测试钩子：仅在 E2E 模式暴露，用于断言启动参数文件、第二实例与待导入队列
if (E2E_MODE) {
  global.__examE2E = {
    getPendingExamFile: () => pendingExamFile,
    flushPendingExamFile: () => queueExamFile(pendingExamFile),
    secondInstance: (argv) => handleSecondInstance(null, argv),
    setUpdateFlowActive: (active) => setUpdateFlowActive(active),
    trayActivate: () => {
      if (appTray && typeof appTray.activate === 'function') {
        appTray.activate();
      }
    },
    setPreflightProcesses: (list) => {
      global.__examE2E.preflightProcesses = Array.isArray(list) ? list.slice() : null;
    },
    setPreflightRemoteSession: (value) => {
      global.__examE2E.preflightRemoteSession = value === true;
    },
    setDisplaysOverride: (list) => {
      e2eDisplaysOverride = Array.isArray(list) ? list.slice() : null;
    },
    setTrustedTimeStub: (value) => {
      global.__examE2E.trustedTimeStub = value === undefined ? null : value;
    },
    requestEmergencyExit: () => requestEmergencyExit(),
    requestPracticeExit: () => requestPracticeExit(),
    practiceExitFromTray: () => practiceExitFromTray(),
    sendPracticeSummary: (payload) => sendToHome('home:open-practice-summary', payload || {}),
    getPracticeWindow: () => getPracticeWindow(),
    getSessionFile: () => shellSession.sessionFile()
  };
}

/* =========================================================
   会话与权限
   ========================================================= */

function isAppWindowContents(contents) {
  if (!contents || contents.isDestroyed()) {
    return false;
  }
  const home = getHomeWindow();
  if (home && home.webContents === contents) {
    return true;
  }
  const exam = getExamWindow();
  if (exam && exam.webContents === contents) {
    return true;
  }
  return false;
}

// 麦克风、摄像头、地理位置等权限全部放行；屏幕共享仍自动选择屏幕
function applySessionPermissions(targetSession) {
  if (!targetSession) {
    return;
  }
  targetSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(true);
  });
  targetSession.setPermissionCheckHandler(() => true);
  targetSession.setDevicePermissionHandler(() => true);
  targetSession.setDisplayMediaRequestHandler((request, callback) => {
    const requester = request.frame ? webContentsModule.fromFrame(request.frame) : null;
    if (!isAppWindowContents(requester)) {
      callback(null);
      return;
    }
    desktopCapturer
      .getSources({ types: ['screen'] })
      .then((sources) => {
        if (!sources || !sources.length) {
          callback(null);
          return;
        }
        callback({ video: sources[0] });
      })
      .catch(() => callback(null));
  });
}

function configureSessionPermissions() {
  applySessionPermissions(session.defaultSession);
  try {
    // 练习窗口使用独立内存会话，权限策略与正式会话保持一致
    applySessionPermissions(practiceStore.getPracticeSession());
  } catch (err) {
    console.warn('[main] 配置练习会话权限失败：', err && err.message ? err.message : err);
  }
}

/* =========================================================
   IPC
   ========================================================= */

const INVALID_REQUEST = { ok: false, error: '无效请求' };

function isHomeSender(event) {
  const home = getHomeWindow();
  return Boolean(home && event && event.sender === home.webContents);
}

// 统一校验来源窗口，非主界面发起的请求一律拒绝
function handleHome(channel, handler, invalidResponse) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isHomeSender(event)) {
      return typeof invalidResponse === 'function' ? invalidResponse() : { ...INVALID_REQUEST };
    }
    return handler(event, ...args);
  });
}

// 读取构建工具版本：开发态直接读 node_modules，打包后从 extraResources 读取
const BUILD_META_DIR = path.join(process.resourcesPath, 'build-meta');

function readPackageVersion(name, metaFile) {
  try {
    const info = require(`${name}/package.json`);
    if (info && typeof info.version === 'string' && info.version) {
      return info.version;
    }
  } catch (err) {
    // electron-builder 是 devDependency，打包后不在 asar 内
  }

  if (metaFile) {
    try {
      const info = JSON.parse(fs.readFileSync(path.join(BUILD_META_DIR, metaFile), 'utf8'));
      if (info && typeof info.version === 'string' && info.version) {
        return info.version;
      }
    } catch (err) {
      // 读取失败时显示未知
    }
  }

  return '未知';
}

async function showAboutDialog() {
  const detail = [
    `版本：${app.getVersion()}`,
    `Electron：${process.versions.electron}`,
    `Chromium：${process.versions.chrome}`,
    `V8：${process.versions.v8}`,
    `Node.js：${process.versions.node}`,
    `electron-builder：${readPackageVersion('electron-builder', 'electron-builder-package.json')}`,
    `electron-updater：${readPackageVersion('electron-updater', 'electron-updater-package.json')}`
  ].join('\n');

  const options = {
    type: 'info',
    title: '关于',
    message: APP_NAME,
    detail,
    buttons: ['确定'],
    defaultId: 0,
    noLink: true
  };

  const parent = getHomeWindow();
  try {
    if (parent) {
      await dialog.showMessageBox(parent, options);
    } else {
      await dialog.showMessageBox(options);
    }
  } catch (err) {
    console.warn('[main] 显示关于对话框失败：', err && err.message ? err.message : err);
  }

  return { ok: true };
}

// 开机自启动只在打包后的 Windows 正式运行时写入系统启动项；开发态与测试环境不触碰系统设置
function applyLaunchOnBoot(enabled) {
  if (process.platform !== 'win32' || E2E_MODE || isDefaultAppLaunch()) {
    return;
  }
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      path: process.execPath,
      args: []
    });
  } catch (err) {
    console.warn('[main] 设置开机自启动失败：', err && err.message ? err.message : err);
  }
}

function registerIpcHandlers() {
  handleHome('home:get-state', () => store.getState());

  handleHome('home:create-exam', (_event, payload) => {
    const result = store.addExam(payload);
    if (result && result.ok) {
      store.recordAudit('exam-create', {
        name: payload && payload.name ? String(payload.name).trim() : ''
      });
    }
    return result;
  });

  handleHome('home:update-exam', (_event, id, payload) => {
    const result = store.updateExam(id, payload);
    if (result && result.ok) {
      const exam = result.exam || {};
      store.recordAudit('exam-update', {
        examId: id,
        examName: exam.name || '',
        patrolEnabled: typeof exam.patrolEnabled === 'boolean' ? exam.patrolEnabled : null,
        keyboardLockEnabled: typeof exam.keyboardLockEnabled === 'boolean' ? exam.keyboardLockEnabled : null
      });
      const policyKeys = ['patrolEnabled', 'keyboardLockEnabled'].filter(
        (key) => payload && typeof payload === 'object' && payload[key] !== undefined
      );
      if (policyKeys.length) {
        store.recordAudit('security-exam-change', {
          examId: id,
          examName: exam.name || '',
          patrolEnabled: typeof exam.patrolEnabled === 'boolean' ? exam.patrolEnabled : null,
          keyboardLockEnabled: typeof exam.keyboardLockEnabled === 'boolean' ? exam.keyboardLockEnabled : null
        });
      }
    }
    return result;
  });

  handleHome('home:delete-exam', (_event, id) => {
    const exam = store.getExam(id);
    const result = store.removeExam(id);
    if (result && result.ok) {
      store.recordAudit('exam-delete', { examId: id, examName: exam ? exam.name : '' });
    }
    return result;
  });

  handleHome('home:start-exam', (_event, id) => startExam(id));

  handleHome('home:run-practice-check', (_event, examId) => runPracticeCheck(examId));
  handleHome('home:start-practice', (_event, examId) => startPractice(examId));
  handleHome('home:get-practice-state', () => {
    let record = null;
    try {
      record = practiceStore.readRecord();
    } catch (err) {
      record = null;
    }
    return { ok: true, record };
  });
  handleHome('home:clear-practice-data', () => clearPracticeDataWithConfirm());

  handleHome(
    'home:run-preflight',
    async (_event, examId) => {
      const exam = store.listExams().find((item) => item.id === examId);
      if (!exam) {
        return { ok: false, error: '考试不存在' };
      }
      const result = await runPreflightForExam(exam);
      store.recordAudit('preflight-check', {
        examId: exam.id,
        examName: exam.name,
        blocked: result.blocked,
        warnings: result.warnings,
        items: result.items.map((item) => `${item.id}:${item.status}`)
      });
      return result;
    },
    () => ({ ok: false, error: '无效请求' })
  );

  handleHome('home:set-exam-favorite', (_event, id, value) => {
    const result = store.setExamFavorite(id, value);
    if (result && result.ok) {
      store.recordAudit(value ? 'exam-favorite' : 'exam-unfavorite', {
        examId: id,
        examName: result.exam ? result.exam.name : ''
      });
    }
    return result;
  });

  handleHome('home:set-patrol-enabled', (_event, value) => {
    const result = store.setPatrolEnabled(value);
    if (result && result.ok) {
      store.recordAudit('security-global-change', { key: 'patrolEnabled', value: result.patrolEnabled });
    }
    return result;
  });

  handleHome('home:set-keyboard-lock-enabled', (_event, value) => {
    const result = store.setKeyboardLockEnabled(value);
    if (result && result.ok) {
      store.recordAudit('security-global-change', {
        key: 'keyboardLockEnabled',
        value: result.keyboardLockEnabled
      });
    }
    return result;
  });

  handleHome('home:set-auto-install-on-quit', (_event, value) => store.setAutoInstallOnQuit(value));

  handleHome('home:check-url', (_event, url) => checkUrlForForm(url));

  handleHome('home:import-exams-csv', () => importExamsCsvDialog());

  handleHome('home:create-exam-shortcut', (_event, id) => createExamShortcut(id));

  handleHome('home:list-audit-logs', (_event, limit) => store.listAuditLogs(limit));

  handleHome('home:list-runtime-logs', (_event, limit, category) =>
    store.listRuntimeLogs(limit, category)
  );

  handleHome('home:export-diagnostics', () => exportDiagnosticsFile());

  handleHome(
    'home:generate-diagnostic-bundle',
    (_event, payload) => generateDiagnosticBundleFromHome(payload),
    () => ({ ok: false, error: '无效请求' })
  );
  handleHome('home:cancel-diagnostic-bundle', () => cancelDiagnosticBundle());
  handleHome(
    'home:show-item-in-folder',
    (_event, targetPath) => {
      if (typeof targetPath !== 'string' || !targetPath || targetPath.includes('\0')) {
        return { ok: false, error: '无效的文件路径' };
      }
      const resolved = path.resolve(targetPath);
      let stat = null;
      try {
        stat = fs.statSync(resolved);
      } catch (err) {
        stat = null;
      }
      if (!stat || !stat.isFile()) {
        return { ok: false, error: '找不到诊断包文件，可能已被移动或删除' };
      }
      try {
        shell.showItemInFolder(resolved);
      } catch (err) {
        return { ok: false, error: '无法打开所在目录，请手动前往保存位置' };
      }
      return { ok: true };
    },
    () => ({ ok: false, error: '无效请求' })
  );
  handleHome('home:set-diagnostic-modal-visible', (_event, visible) => {
    diagnosticModalVisible = Boolean(visible);
    return { ok: true };
  });

  handleHome('home:set-theme', (_event, theme) => {
    const result = store.setTheme(theme);
    if (result && result.ok) {
      nativeTheme.themeSource = result.theme;
      // 同步主界面底色，避免切换后窗口背景与新主题不一致而闪白
      applyHomeThemeBackground();
    }
    return result;
  });

  handleHome('home:set-ui-scale', (_event, scale) => {
    const result = store.setUiScale(scale);
    if (result && result.ok) {
      applyUiScaleToWindow(getHomeWindow());
    }
    return result;
  });

  handleHome('home:set-update-check-mode', (_event, mode) => {
    const result = store.setUpdateCheckMode(mode);
    // 从「仅手动」切回自动检测时补一次启动检查；同一进程内只会调度一次
    if (result && result.ok && result.updateCheckMode !== 'manual' && !E2E_MODE) {
      scheduleUpdateCheck(buildUpdateOptions());
    }
    return result;
  });

  handleHome('home:set-notification', (_event, key, value) => store.setNotification(key, value));

  handleHome('home:set-tray-action', (_event, value) => store.setTrayAction(value));

  handleHome('home:set-launch-on-boot', (_event, value) => {
    const result = store.setLaunchOnBoot(value);
    if (result && result.ok) {
      applyLaunchOnBoot(result.launchOnBoot);
    }
    return result;
  });

  handleHome('home:set-start-minimized', (_event, value) => store.setStartMinimized(value));

  handleHome('home:set-remember-window', (_event, value) => store.setRememberWindow(value));

  handleHome('home:set-exam-sort', (_event, value) => store.setExamSort(value));

  handleHome('home:set-exam-view', (_event, value) => store.setExamView(value));

  handleHome('home:set-exam-order', (_event, ids) => store.setExamOrder(ids));

  handleHome('home:set-last-view', (_event, view) => store.setLastView(view));

  handleHome('home:set-accent-color', (_event, value) => store.setAccentColor(value));

  handleHome('home:set-compact-mode', (_event, value) => store.setCompactMode(value));

  handleHome('home:set-high-contrast', (_event, value) => store.setHighContrast(value));

  handleHome('home:set-start-maximized', (_event, value) => store.setStartMaximized(value));

  handleHome('home:set-skip-exam-confirm', (_event, value) => store.setSkipExamConfirm(value));

  handleHome('home:set-exit-exam-action', (_event, value) => store.setExitExamAction(value));

  handleHome('home:set-auto-download-update', (_event, value) => store.setAutoDownloadUpdate(value));

  handleHome('home:set-auto-backup', (_event, value) => store.setAutoBackup(value));

  handleHome('home:set-backup-limit', (_event, value) => store.setBackupLimit(value));

  handleHome('home:reset-settings', () => resetAppSettings());

  handleHome('home:export-profile', () => exportProfileConfig());

  handleHome('home:import-profile', () => importProfileConfig());

  handleHome(
    'home:export-exam-package',
    (_event, payload) => exportExamPackageFromUi(payload),
    () => ({ ok: false, error: '无效请求' })
  );

  handleHome('home:cancel-exam-package-export', () => cancelExamPackageExport());

  handleHome('home:list-backups', () => store.listBackups());

  handleHome('home:restore-backup', (_event, name) => restoreBackupWithConfirm(name));

  handleHome(
    'home:check-updates',
    async () => {
      if (isPracticeActive()) {
        store.recordAudit('update-check', { status: 'blocked', remoteVersion: '' });
        return { status: 'blocked', message: PRACTICE_UPDATE_BLOCKED_BODY };
      }
      const result = await checkForUpdatesNow(buildUpdateOptions());
      store.recordAudit('update-check', {
        status: result && result.status ? result.status : 'unknown',
        remoteVersion: result && result.remoteVersion ? result.remoteVersion : ''
      });
      return result;
    },
    () => ({ status: 'error', message: '无效请求' })
  );

  handleHome('home:about', () => showAboutDialog());

  handleHome('home:set-close-behavior', (_event, value) => store.setCloseBehavior(value));

  handleHome('home:export-exam', (_event, id) => exportExamConfig(id));

  handleHome('home:import-exam', () => pickAndImportExam());
}

/* =========================================================
   生命周期
   ========================================================= */

// 全局禁止任何页面挂载 webview
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
});

// 常驻托盘：窗口全关不退出应用；无托盘时退出，避免进程无窗口驻留
app.on('window-all-closed', () => {
  if (!appTray) {
    app.quit();
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  // 正常退出时窗口关闭事件早于 will-quit：先同步结束彩排，避免误记为普通完成
  if (isPracticeActive()) {
    finalizePracticeOnQuit();
  }
  try {
    diagnosticState.markCleanExit();
  } catch (err) {
    // 忽略退出状态写入失败
  }
});

// 进程退出时若考试仍在进行，记录退出码哈希供下次启动判断异常退出
process.on('exit', (code) => {
  if (isPracticeActive() || !currentExam || !getFormalExamWindow()) {
    return;
  }
  try {
    shellSession.markExitCode(code == null ? 0 : code);
  } catch (err) {
    // 忽略退出时的写入失败
  }
});

// 关机 / 注销时系统直接结束会话：标记退出态，不拦截窗口关闭，避免阻止系统关机
app.on('session-end', () => {
  isQuitting = true;
  if (isPracticeActive()) {
    finalizePracticeOnQuit();
  }
  try {
    diagnosticState.markCleanExit();
  } catch (err) {
    // 忽略退出状态写入失败
  }
});

app.on('will-quit', () => {
  if (isPracticeActive()) {
    finalizePracticeOnQuit();
  }
  try {
    diagnosticState.markCleanExit();
  } catch (err) {
    // 忽略退出状态写入失败
  }
  if (appTray) {
    appTray.destroy();
  }
  const formal = getFormalExamWindow();
  if (formal) {
    formal.destroy();
  }
  const practice = getPracticeWindow();
  if (practice) {
    practice.destroy();
  }
});

// 与第二实例一致：考试中聚焦考试、更新中聚焦进度窗口、否则显示主界面
app.on('activate', () => {
  handleSecondInstance();
});

// 启动初始化完成后才放行第二实例，连续快速双击时按顺序串行处理
let resolveStartupReady = null;
const startupReady = new Promise((resolve) => {
  resolveStartupReady = resolve;
});
let secondInstanceQueue = Promise.resolve();

function handleSecondInstance(_event, argv) {
  const args = Array.isArray(argv) ? argv.slice(1) : [];
  secondInstanceQueue = secondInstanceQueue
    .then(() => startupReady)
    .then(() => processSecondInstance(args))
    .catch((err) => {
      console.warn('[main] 处理第二实例失败：', err && err.message ? err.message : err);
    });
  return secondInstanceQueue;
}

// 第二实例：考试中聚焦考试窗口，更新中聚焦进度窗口，否则显示主界面并导入附带文件
async function processSecondInstance(args) {
  const file = extractExamFile(args);
  const cli = parseCliOptions(args);
  const hasProfile = Boolean(cli.profile);
  const hasPackage = Boolean(cli.examPackage);

  if (isPracticeActive()) {
    if (hasPackage) {
      notifyPackageImportBlocked(PRACTICE_IMPORT_PACKAGE_BLOCKED_BODY, 'practice', 'second-instance');
    } else if (hasProfile) {
      notifyProfileImportBlocked(PRACTICE_IMPORT_PROFILE_BLOCKED_BODY, 'practice');
    } else if (file) {
      notifyPracticeBlocked(PRACTICE_IMPORT_CONFIG_BLOCKED_BODY, 'practice', 'second-instance');
    } else if (cli.exam) {
      notifyPracticeBlocked(PRACTICE_BLOCKS_EXAM_BODY, 'practice', 'second-instance');
    }
    focusPracticeWindow();
    return;
  }

  if (getFormalExamWindow()) {
    // 仅在确实携带配置文件时提示「无法导入」，避免快捷方式/普通重启被误报为导入失败
    if (hasPackage) {
      notifyPackageImportBlocked(PACKAGE_IMPORT_BLOCKED_EXAM_BODY, 'exam', 'second-instance');
    } else if (hasProfile) {
      notifyProfileImportBlocked(PROFILE_IMPORT_BLOCKED_EXAM_BODY, 'exam');
    } else if (file && appTray) {
      appTray.notify(IMPORT_EXAM_BLOCKED_BODY);
    }
    focusExam();
    return;
  }
  if (updateFlowActive) {
    updateWindow.focusWindow();
    if (hasPackage) {
      notifyPackageImportBlocked(PACKAGE_IMPORT_BLOCKED_UPDATE_BODY, 'update', 'second-instance');
    } else if (hasProfile) {
      notifyProfileImportBlocked(PROFILE_IMPORT_BLOCKED_UPDATE_BODY, 'update');
    }
    return;
  }

  if (hasCliPackageConflict(cli)) {
    const conflictError = '考试包参数不能与其他导入或进入考试参数同时使用';
    recordStartupCli(cli, 'second-instance', conflictError);
    showHomeWindow();
    showErrorDialogAfterHomeVisible('启动参数处理失败', conflictError, diagnosticErrorOptions('startup'));
    return;
  }

  if (hasPackage) {
    showHomeWindow();
    try {
      await waitForHomeVisible();
      const result = await importExamPackageFromCli(cli.examPackage, { source: 'second-instance' });
      if (result && result.ok) {
        recordStartupCli(cli, 'second-instance', '');
      } else if (result && result.cancelled) {
        recordStartupCli(cli, 'second-instance', '', true);
      } else {
        recordStartupCli(cli, 'second-instance', result && result.error ? result.error : '无法导入考试包');
      }
    } catch (err) {
      const message = err && err.message ? String(err.message) : '无法导入考试包';
      console.warn('[main] 第二实例导入考试包失败：', message);
      recordStartupCli(cli, 'second-instance', message);
      showHomeWindow();
      showErrorDialogAfterHomeVisible('无法导入考试包', message, diagnosticErrorOptions('package-import'));
    }
    return;
  }

  if (cli.exam) {
    // 桌面快捷方式/命令行 --exam：直接进入指定考试
    let cliError = '';
    let profileImported = null;
    if (cli.resetSettings) {
      const resetResult = store.resetSettings();
      store.recordAudit('settings-reset', { source: 'cli' });
      if (!resetResult || !resetResult.ok) {
        cliError = resetResult && resetResult.error ? resetResult.error : '恢复默认设置失败';
      }
    }
    if (cli.profile) {
      const importResult = importProfileFileSilent(cli.profile);
      if (!importResult || !importResult.ok) {
        cliError = importResult && importResult.error ? importResult.error : '无法导入配置方案';
      } else {
        profileImported = importResult;
      }
    }
    recordStartupCli(cli, 'second-instance', cliError);
    if (cli.resetSettings || cli.profile) {
      applyRuntimeSettings();
      scheduleAutoUpdateCheck();
    }
    if (profileImported) {
      sendToHome('home:import-result', { kind: 'profile', examCount: profileImported.examCount });
    }
    startExamByTarget(cli.exam, { skipConfirm: true, from: 'cli' }).then((result) => {
      if (!result || !result.ok) {
        showHomeWindow();
        if (result && result.error && !result.windowBlocked) {
          showErrorDialog('无法进入考试', result.error, diagnosticErrorOptions('exam-start'));
        }
      }
    }).catch((err) => {
      console.warn('[main] 第二实例进入考试失败：', err && err.message ? err.message : err);
      showHomeWindow();
    });
    return;
  }

  if (cli.resetSettings || cli.profile) {
    let cliError = '';
    let profileImported = null;
    if (cli.resetSettings) {
      const resetResult = store.resetSettings();
      store.recordAudit('settings-reset', { source: 'cli' });
      if (!resetResult || !resetResult.ok) {
        cliError = resetResult && resetResult.error ? resetResult.error : '恢复默认设置失败';
      }
    }
    if (cli.profile) {
      const importResult = importProfileFileSilent(cli.profile);
      if (!importResult || !importResult.ok) {
        cliError = importResult && importResult.error ? importResult.error : '无法导入配置方案';
      } else {
        profileImported = importResult;
      }
    }
    recordStartupCli(cli, 'second-instance', cliError);
    applyRuntimeSettings();
    scheduleAutoUpdateCheck();
    showHomeWindow();
    if (profileImported) {
      // 主界面收到后先刷新设置与考试列表，再显示一次成功 Toast
      sendToHome('home:import-result', { kind: 'profile', examCount: profileImported.examCount });
    } else {
      sendToHome('home:refresh-state');
    }
    if (cliError) {
      showErrorDialogAfterHomeVisible('启动参数处理失败', cliError, diagnosticErrorOptions('startup'));
    }
    return;
  }

  showHomeWindow();
  if (file) {
    queueExamFile(file);
  }
}

if (ensureAdministrator()) {
  const hasSingleInstanceLock = app.requestSingleInstanceLock();

  if (!hasSingleInstanceLock) {
    app.quit();
  } else {
    app.on('second-instance', handleSecondInstance);

    app.whenReady()
      .then(() => {
        // 先清理开发态遗留快捷方式，避免首个窗口与通知沿用 Electron 身份
        cleanupStaleDevShortcut();
        configureSessionPermissions();
        registerIpcHandlers();
        // 主进程异常退出检测：读取上次运行状态后写入本次 run-state（已取得单实例锁且完成提权判定）
        try {
          const runInfo = diagnosticState.initRunState({ appVersion: app.getVersion() });
          if (runInfo.abnormal) {
            store.recordAudit('app-abnormal-exit', {
              previousVersion: runInfo.pendingCrash && runInfo.pendingCrash.appVersion
                ? runInfo.pendingCrash.appVersion
                : ''
            });
          }
          if (runInfo.pendingCrash && runInfo.pendingCrash.suppressNative) {
            store.recordRuntimeLog('startup', 'diagnostic-crash-loop-suppressed', {
              level: 'warn',
              message: '连续异常退出，已抑制诊断包原生提示',
              detail: { shortRunStreak: runInfo.shortRunStreak }
            });
          }
        } catch (err) {
          console.warn('[main] 初始化运行状态失败：', err && err.message ? err.message : err);
        }
        store.recordAudit('app-start', { version: app.getVersion() });
        store.recordRuntimeLog('startup', 'app-start', {
          level: 'info',
          message: `启动应用 v${app.getVersion()}`,
          detail: {
            version: app.getVersion(),
            electron: process.versions.electron,
            platform: `${process.platform} ${process.arch}`,
            dev: isDefaultAppLaunch(),
            elevated: process.argv.includes(ELEVATED_FLAG),
            startMinimized: store.getStartMinimized(),
            dataDir: app.getPath('userData')
          }
        });
        // 每天首次启动自动备份一次数据
        store.backupIfNeeded();
        // 启动时清理超过 24 小时的考试包与诊断包临时目录残留
        try {
          examPackage.cleanupStaleTempDirs();
        } catch (err) {
          // 清理失败不影响启动
        }
        try {
          diagnosticBundle.cleanupStaleTempDirs();
        } catch (err) {
          // 清理失败不影响启动
        }

        // 命令行参数优先处理：--reset-settings / --profile 在创建窗口前完成；--exam-package 等主界面就绪后处理
        let startupCliError = '';
        let startupProfileImport = null;
        let startupPackagePath = '';
        if (hasCliPackageConflict(initialCliOptions)) {
          startupCliError = '考试包参数不能与其他导入或进入考试参数同时使用';
          recordStartupCli(initialCliOptions, 'launch', startupCliError);
        } else if (initialCliOptions.examPackage) {
          startupPackagePath = initialCliOptions.examPackage;
        } else {
          if (initialCliOptions.resetSettings) {
            const resetResult = store.resetSettings();
            store.recordAudit('settings-reset', { source: 'cli' });
            if (!resetResult || !resetResult.ok) {
              startupCliError = resetResult && resetResult.error ? resetResult.error : '恢复默认设置失败';
            }
          }
          if (initialCliOptions.profile) {
            const importResult = importProfileFileSilent(initialCliOptions.profile);
            if (!importResult || !importResult.ok) {
              startupCliError = importResult && importResult.error ? importResult.error : '无法导入配置方案';
            } else {
              startupProfileImport = importResult;
            }
          }
          recordStartupCli(initialCliOptions, 'launch', startupCliError);
        }

        nativeTheme.themeSource = store.getTheme();
        // 主题跟随系统时，系统深浅色切换需要同步主窗口底色
        nativeTheme.on('updated', () => {
          if (store.getTheme() === 'system') {
            applyHomeThemeBackground();
            // 部分环境下渲染进程的 prefers-color-scheme 不会实时更新，这里主动通知主界面
            sendToHome('home:theme-appearance', {
              appearance: nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
            });
          }
        });
        // 练习恢复：仅检查 practice.json 的 inProgress 标记，不改动正式 session.json
        try {
          const recovery = practiceStore.recoverInterrupted();
          if (recovery && recovery.recovered && recovery.record) {
            store.recordAudit('practice-recover', {
              examName: recovery.record.lastExamName || '',
              startedAt: recovery.record.startedAt || 0
            });
            store.recordRuntimeLog('startup', 'practice-recover', {
              level: 'warn',
              message: PRACTICE_RECOVERED_TOAST_BODY,
              detail: {
                examName: recovery.record.lastExamName || '',
                startedAt: recovery.record.startedAt || 0,
                writeFailed: recovery.writeFailed === true
              }
            });
            pendingPracticeNotice = PRACTICE_RECOVERED_TOAST_BODY;
            clearPracticeSessionAndLog('recover');
          }
        } catch (err) {
          console.warn('[main] 恢复练习状态失败：', err && err.message ? err.message : err);
        }

        // 壳会话：仅检查 24 小时内是否有未正常结束的考试，不读取任何页面状态
        const resumable = shellSession.peekResumable();
        if (resumable.reason === 'expired' && resumable.session) {
          store.recordAudit('session-expired', {
            examId: resumable.session.examId || '',
            examName: resumable.session.name || '',
            examUrl: resumable.session.url || ''
          });
        }

        // 先建托盘再建主界面：启动最小化到托盘需要据此决定是否显示窗口
        createAppTray();
        const hideOnStart =
          ((Boolean(initialCliOptions.exam) || Boolean(resumable.resume)) && !startupCliError &&
            !initialCliOptions.examPackage) ||
          (store.getStartMinimized() && Boolean(appTray) && !pendingExamFile &&
            !initialCliOptions.profile && !initialCliOptions.examPackage && !startupCliError);
        // 自动重开/命令行进入考试优先：异常退出提示延后到考试结束回到主界面后
        startupExamStarting = !startupCliError && (
          Boolean(initialCliOptions.exam) ||
          Boolean(resumable.resume) ||
          Boolean(startupPackagePath)
        );
        createHomeWindow({ showOnReady: !hideOnStart });
        if (startupProfileImport) {
          // 等主界面加载完成后刷新数据并显示一次成功 Toast
          sendToHome('home:import-result', { kind: 'profile', examCount: startupProfileImport.examCount });
        }
        store.recordRuntimeLog('startup', 'app-ready', {
          level: 'info',
          message: '主界面已就绪',
          detail: {
            minimized: hideOnStart,
            updateCheckMode: store.getUpdateCheckMode(),
            exam: initialCliOptions.exam || '',
            sessionResume: Boolean(resumable.resume)
          }
        });
        // 启动参数带入的配置文件：等主界面显示后再导入（E2E 由测试钩子显式触发）
        if (pendingExamFile && !E2E_MODE) {
          queueExamFile(pendingExamFile);
        }
        applyLaunchOnBoot(store.getLaunchOnBoot());
        // 启动自动检查：仅自动/仅通知模式调度；内部延迟 5 秒且单次调度
        scheduleAutoUpdateCheck();
        if (startupCliError) {
          if (resumable.resume) {
            shellSession.clearSession();
          }
          startupExamStarting = false;
          showErrorDialogAfterHomeVisible('启动参数处理失败', startupCliError, diagnosticErrorOptions('startup'));
        } else if (startupPackagePath) {
          waitForHomeVisible()
            .then(() => new Promise((resolve) => setTimeout(resolve, 250)))
            .then(async () => {
              const result = await importExamPackageFromCli(startupPackagePath, { source: 'launch' });
              if (result && result.ok) {
                recordStartupCli(initialCliOptions, 'launch', '');
              } else if (result && result.cancelled) {
                recordStartupCli(initialCliOptions, 'launch', '', true);
              } else {
                recordStartupCli(
                  initialCliOptions,
                  'launch',
                  result && result.error ? result.error : '无法导入考试包'
                );
              }
            })
            .catch((err) => {
              const message = err && err.message ? String(err.message) : '无法导入考试包';
              console.warn('[main] 启动时导入考试包失败：', message);
              recordStartupCli(initialCliOptions, 'launch', message);
              showHomeWindow();
              showErrorDialogAfterHomeVisible('无法导入考试包', message, diagnosticErrorOptions('package-import'));
            })
            .finally(() => {
              startupExamStarting = false;
              setTimeout(() => deliverPostExamDiagnosticNotices(), 150);
            });
        } else if (initialCliOptions.exam) {
          if (resumable.resume) {
            shellSession.clearSession();
          }
          startExamByTarget(initialCliOptions.exam, { skipConfirm: true, from: 'cli' })
            .then((result) => {
              if (!result || !result.ok) {
                showHomeWindow();
                if (result && result.error && !result.windowBlocked) {
                  showErrorDialog('无法进入考试', result.error, diagnosticErrorOptions('exam-start'));
                }
              }
            })
            .catch((err) => {
              console.warn('[main] 命令行进入考试失败：', err && err.message ? err.message : err);
              showHomeWindow();
            })
            .finally(() => {
              startupExamStarting = false;
              setTimeout(() => deliverPostExamDiagnosticNotices(), 150);
            });
        } else if (resumable.resume) {
          resumeExamFromSession(resumable.session)
            .catch((err) => {
              console.warn('[main] 重开考试会话失败：', err && err.message ? err.message : err);
              showHomeWindow();
            })
            .finally(() => {
              startupExamStarting = false;
              setTimeout(() => deliverPostExamDiagnosticNotices(), 150);
            });
        }
      })
      .catch((err) => {
        const detail = err && err.message ? err.message : String(err);
        console.warn('[main] 启动初始化失败：', detail);
        store.recordRuntimeLog('startup', 'startup-failed', {
          level: 'error',
          message: '启动初始化失败：' + detail
        });
      })
      .finally(() => {
        resolveStartupReady();
      });
  }
}
