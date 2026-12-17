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
  webContents: webContentsModule
} = require('electron');
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const store = require('./store');
const { createExamWindow } = require('./exam-window');
const { createTray } = require('./tray');
const { scheduleUpdateCheck, checkForUpdatesNow } = require('./updater');
const updateWindow = require('./update-window');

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
const IMPORT_EXAM_BLOCKED_BODY = '考试进行中，无法导入考试配置';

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

// 通过 UAC 以管理员身份重新启动自身；成功返回 true
function relaunchElevated() {
  const exePath = process.execPath;
  const workingDirectory = isDefaultAppLaunch() ? app.getAppPath() : path.dirname(process.execPath);
  const argumentList = buildElevatedArguments().map(quotePowerShellLiteral).join(',');
  // 提权后的进程不继承测试开关，避免强制分支在子进程再次触发
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Remove-Item Env:EXAM_FORCE_ELEVATION -ErrorAction SilentlyContinue',
    'Remove-Item Env:EXAM_SIMULATE_ELEVATION_FAIL -ErrorAction SilentlyContinue',
    `$proc = Start-Process -FilePath ${quotePowerShellLiteral(exePath)} -ArgumentList @(${argumentList}) -WorkingDirectory ${quotePowerShellLiteral(workingDirectory)} -Verb RunAs -PassThru`,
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
let appTray = null;
let isQuitting = false;
let updateFlowActive = false;

function isUsable(win) {
  return Boolean(win) && !win.isDestroyed();
}

function getHomeWindow() {
  return isUsable(homeWindow) ? homeWindow : null;
}

function getExamWindow() {
  return isUsable(examWindow) ? examWindow : null;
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
  webContents.on('did-finish-load', () => {
    if (win.isDestroyed()) {
      return;
    }
    applyUiScaleToWindow(win);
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

function showErrorDialog(message, detail) {
  const parent = getHomeWindow();
  const options = {
    type: 'error',
    title: APP_NAME,
    message,
    detail: detail || '',
    buttons: ['确定'],
    defaultId: 0,
    noLink: true
  };
  const request = parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
  request.catch(() => {});
}

function onExamClosed() {
  examWindow = null;

  if (appTray) {
    appTray.setExamMode(false);
  }

  if (isQuitting) {
    return;
  }

  if (store.getNotifications().examExitSound) {
    beepSystemSound();
  }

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

async function startExam(id) {
  const exam = store.listExams().find((item) => item.id === id);
  if (!exam) {
    return { ok: false, error: '考试不存在' };
  }

  if (getExamWindow()) {
    focusExam();
    return { ok: true };
  }

  if (updateFlowActive) {
    return { ok: false, error: '更新进行中，请稍后再试' };
  }

  if (!store.getSkipExamConfirm()) {
    const parent = getHomeWindow();
    const exitHint = store.getExitExamAction() === 'home'
      ? '退出考试不会关闭应用，将返回主界面。'
      : '退出考试不会关闭应用，而是隐藏到系统托盘，可通过托盘图标重新打开。';
    const options = {
      type: 'info',
      title: '进入考试',
      message: `即将进入考试「${exam.name}」`,
      detail: [
        '考试期间将全屏并启用键盘锁定：',
        '· 按 Alt+F4 退出考试',
        '· 按 F11 切换全屏 / 退出全屏',
        '',
        exitHint
      ].join('\n'),
      buttons: ['进入考试', '取消'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    };

    let choice;
    try {
      choice = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    } catch (err) {
      return { ok: false, error: '无法进入考试' };
    }

    if (!choice || choice.response !== 0) {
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

  if (getExamWindow()) {
    focusExam();
    return { ok: true };
  }

  try {
    const home = getHomeWindow();
    if (home) {
      home.hide();
    }

    const win = createExamWindow(exam);
    examWindow = win;
    win.on('closed', onExamClosed);

    if (appTray) {
      appTray.setExamMode(true);
    }

    // 记录最近使用时间，供「最近使用」排序；内置考试固定置顶无需记录
    if (!exam.builtin) {
      store.markExamUsed(exam.id);
    }

    return { ok: true };
  } catch (err) {
    console.warn('[main] 创建考试窗口失败：', err && err.message ? err.message : err);
    showHomeWindow();
    showErrorDialog('无法进入考试', err && err.message ? err.message : String(err));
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
  try {
    shell.beep();
  } catch (err) {
    console.warn('[main] 播放提示音失败：', err && err.message ? err.message : err);
  }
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
    isBlocked: () => Boolean(getExamWindow()) || updateFlowActive,
    getWindow: () => homeWindow,
    hideMainWindow,
    restoreMainWindow,
    setUpdateFlowActive,
    getUpdateCheckMode: () => store.getUpdateCheckMode(),
    autoDownload: () => store.getAutoDownloadUpdate(),
    notifyAvailable: notifyUpdateAvailable,
    playUpdateDoneSound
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

  return { ok: true, path: file };
}

// 导入前的统一拦截：考试进行中或更新进行中
function checkImportBlocked() {
  if (getExamWindow()) {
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
    showErrorDialog('无法导入考试配置', error);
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
    showErrorDialog('无法导入考试配置', error);
    return { ok: false, error };
  }

  const status = result.mode === 'overwrite' ? 'updated' : 'imported';
  const name = exam.name;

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

  return { ok: true, path: file };
}

// 导入考试配置方案：覆盖当前设置与自定义考试列表
async function importProfileConfig() {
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

  applyRuntimeSettings();
  scheduleAutoUpdateCheck();
  return { ok: true, examCount: result.examCount };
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

  applyRuntimeSettings();
  scheduleAutoUpdateCheck();
  return { ok: true };
}

function resetAppSettings() {
  const result = store.resetSettings();
  if (result && result.ok) {
    applyRuntimeSettings();
    scheduleAutoUpdateCheck();
  }
  return result;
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
    trayActivate: () => {
      if (appTray && typeof appTray.activate === 'function') {
        appTray.activate();
      }
    }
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
function configureSessionPermissions() {
  const defaultSession = session.defaultSession;

  defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(true);
  });
  defaultSession.setPermissionCheckHandler(() => true);
  defaultSession.setDevicePermissionHandler(() => true);
  defaultSession.setDisplayMediaRequestHandler((request, callback) => {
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

  handleHome('home:create-exam', (_event, payload) => store.addExam(payload));

  handleHome('home:update-exam', (_event, id, payload) => store.updateExam(id, payload));

  handleHome('home:delete-exam', (_event, id) => store.removeExam(id));

  handleHome('home:start-exam', (_event, id) => startExam(id));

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

  handleHome('home:list-backups', () => store.listBackups());

  handleHome('home:restore-backup', (_event, name) => restoreBackupWithConfirm(name));

  handleHome(
    'home:check-updates',
    () => checkForUpdatesNow(buildUpdateOptions()),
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
});

// 关机 / 注销时系统直接结束会话：标记退出态，不拦截窗口关闭，避免阻止系统关机
app.on('session-end', () => {
  isQuitting = true;
});

app.on('will-quit', () => {
  if (appTray) {
    appTray.destroy();
  }
  const exam = getExamWindow();
  if (exam) {
    exam.destroy();
  }
});

// 与第二实例一致：考试中聚焦考试、更新中聚焦进度窗口、否则显示主界面
app.on('activate', () => {
  handleSecondInstance();
});

// 第二实例：考试中聚焦考试窗口，更新中聚焦进度窗口，否则显示主界面并导入附带文件
function handleSecondInstance(_event, argv) {
  const file = extractExamFile(Array.isArray(argv) ? argv.slice(1) : []);

  if (getExamWindow()) {
    if (appTray) {
      appTray.notify(IMPORT_EXAM_BLOCKED_BODY);
    }
    focusExam();
    return;
  }
  if (updateFlowActive) {
    updateWindow.focusWindow();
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
        configureSessionPermissions();
        registerIpcHandlers();
        // 每天首次启动自动备份一次数据
        store.backupIfNeeded();
        // 先建托盘再建主界面：启动最小化到托盘需要据此决定是否显示窗口
        createAppTray();
        const hideOnStart = store.getStartMinimized() && Boolean(appTray) && !pendingExamFile;
        createHomeWindow({ showOnReady: !hideOnStart });
        // 启动参数带入的配置文件：等主界面显示后再导入（E2E 由测试钩子显式触发）
        if (pendingExamFile && !E2E_MODE) {
          queueExamFile(pendingExamFile);
        }
        applyLaunchOnBoot(store.getLaunchOnBoot());
        // 启动自动检查：仅自动/仅通知模式调度；内部延迟 5 秒且单次调度
        scheduleAutoUpdateCheck();
      })
      .catch((err) => {
        console.warn('[main] 启动初始化失败：', err && err.message ? err.message : err);
      });
  }
}
