const {
  app,
  BrowserWindow,
  Menu,
  session,
  dialog,
  desktopCapturer,
  ipcMain,
  nativeTheme,
  webContents: webContentsModule
} = require('electron');
const path = require('path');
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

const APP_NAME = '创新队考试系统';
const APP_USER_MODEL_ID = 'org.cxdx.kh';

const ICON_FILE = path.join(__dirname, 'favicon.ico');
const HOME_FILE = path.join(__dirname, 'home.html');
const HOME_PRELOAD_FILE = path.join(__dirname, 'home-preload.js');

const ELEVATED_FLAG = '--elevated';
const FORCE_ELEVATION_ENV = 'EXAM_FORCE_ELEVATION';
const SIMULATE_ELEVATION_FAIL_ENV = 'EXAM_SIMULATE_ELEVATION_FAIL';

// 关闭主界面与退出考试后的托盘提示
const HIDDEN_NOTIFY_BODY = '应用已隐藏到系统托盘，双击托盘图标或右键托盘图标可重新打开';
const EXAM_EXIT_NOTIFY_BODY = '已退出考试，应用仍在系统托盘运行，双击托盘图标或右键托盘图标可重新打开';

const WINDOW_BACKGROUNDS = {
  light: '#f3f5fa',
  dark: '#121821'
};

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
app.setAppUserModelId(APP_USER_MODEL_ID);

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

// 主界面：普通窗口，无键盘锁定、无置顶巡检
function createHomeWindow() {
  const theme = store.getTheme();
  const win = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 900,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    title: APP_NAME,
    icon: ICON_FILE,
    backgroundColor: WINDOW_BACKGROUNDS[theme] || WINDOW_BACKGROUNDS.light,
    webPreferences: {
      devTools: false,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
      preload: HOME_PRELOAD_FILE
    }
  });

  homeWindow = win;
  win.setMenuBarVisibility(false);
  // 保持允许截屏与屏幕共享
  win.setContentProtection(false);

  win.on('page-title-updated', (event) => {
    event.preventDefault();
    win.setTitle(APP_NAME);
  });

  win.once('ready-to-show', () => {
    if (win.isDestroyed()) {
      return;
    }
    win.show();
  });

  // 主界面只显示本地页面，禁止新窗口与页面跳转
  const { webContents } = win;
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });

  // 关闭按钮 / Alt+F4：隐藏到托盘；托盘不可用或正在退出时放行
  win.on('close', (event) => {
    if (isQuitting || !appTray) {
      return;
    }
    event.preventDefault();
    win.hide();
    appTray.notify(HIDDEN_NOTIFY_BODY);
  });

  win.on('closed', () => {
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

function showHomeWindow(view) {
  let win = getHomeWindow();

  if (win) {
    if (win.isMinimized()) {
      win.restore();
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
    appTray = createTray({ openApp, openSettings, quitApp, focusExam });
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

  // 托盘不可用时不做隐藏，直接显示主界面，保证应用仍可使用
  if (!appTray) {
    showHomeWindow();
    return;
  }

  // 退出考试后主界面保持隐藏，只能从托盘重新打开
  const home = getHomeWindow();
  if (home && home.isVisible()) {
    home.hide();
  }

  appTray.notify(EXAM_EXIT_NOTIFY_BODY);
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

  const parent = getHomeWindow();
  const options = {
    type: 'info',
    title: '进入考试',
    message: `即将进入考试「${exam.name}」`,
    detail: [
      '考试期间将全屏并启用键盘锁定：',
      '· 按 Alt+F4 退出考试',
      '· 按 F11 切换全屏 / 退出全屏',
      '',
      '退出考试不会关闭应用，而是隐藏到系统托盘，可通过托盘图标重新打开。'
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

function buildUpdateOptions() {
  return {
    isBlocked: () => Boolean(getExamWindow()) || updateFlowActive,
    getWindow: () => homeWindow,
    hideMainWindow,
    restoreMainWindow,
    setUpdateFlowActive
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

async function showAboutDialog() {
  const detail = [
    `版本：${app.getVersion()}`,
    `Electron：${process.versions.electron}`,
    `Chromium：${process.versions.chrome}`,
    `V8：${process.versions.v8}`,
    `Node.js：${process.versions.node}`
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
      const home = getHomeWindow();
      if (home) {
        home.setBackgroundColor(WINDOW_BACKGROUNDS[result.theme] || WINDOW_BACKGROUNDS.light);
      }
    }
    return result;
  });

  handleHome(
    'home:check-updates',
    () => checkForUpdatesNow(buildUpdateOptions()),
    () => ({ status: 'error', message: '无效请求' })
  );

  handleHome('home:about', () => showAboutDialog());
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

// 第二实例：考试中聚焦考试窗口，更新中聚焦进度窗口，否则显示主界面
function handleSecondInstance() {
  if (getExamWindow()) {
    focusExam();
    return;
  }
  if (updateFlowActive && updateWindow.focusWindow()) {
    return;
  }
  showHomeWindow();
}

if (ensureAdministrator()) {
  const hasSingleInstanceLock = app.requestSingleInstanceLock();

  if (!hasSingleInstanceLock) {
    app.quit();
  } else {
    app.on('second-instance', handleSecondInstance);

    app.whenReady()
      .then(() => {
        nativeTheme.themeSource = store.getTheme();
        configureSessionPermissions();
        registerIpcHandlers();
        createHomeWindow();
        createAppTray();
        // 启动自动检查：内部延迟 5 秒且单次调度
        scheduleUpdateCheck(buildUpdateOptions());
      })
      .catch((err) => {
        console.warn('[main] 启动初始化失败：', err && err.message ? err.message : err);
      });
  }
}
