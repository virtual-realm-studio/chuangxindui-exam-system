const { app, BrowserWindow, Menu, shell, session, globalShortcut, dialog, desktopCapturer, webContents: webContentsModule } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');
const { scheduleUpdateCheck } = require('./updater');

// 默认移除远程调试端口，除非显式允许（考试环境禁止调试）
const ALLOW_REMOTE_DEBUG_ENV = 'EXAM_ALLOW_REMOTE_DEBUG';
if (process.env[ALLOW_REMOTE_DEBUG_ENV] !== '1') {
  app.commandLine.removeSwitch('remote-debugging-port');
}

const APP_NAME = '创新队考试系统';
const APP_URL = 'https://kh.cxdx.dpdns.org/';
const ALLOWED_HOST = 'kh.cxdx.dpdns.org';

const ELEVATED_FLAG = '--elevated';
const FORCE_ELEVATION_ENV = 'EXAM_FORCE_ELEVATION';
const SIMULATE_ELEVATION_FAIL_ENV = 'EXAM_SIMULATE_ELEVATION_FAIL';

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

const POPUP_WINDOW_OPTIONS = {
  width: 1024,
  height: 720,
  show: true,
  autoHideMenuBar: true,
  title: APP_NAME,
  icon: path.join(__dirname, 'favicon.ico'),
  webPreferences: {
    devTools: false,
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    webviewTag: false,
    preload: path.join(__dirname, 'preload.js')
  }
};

app.setName(APP_NAME);
Menu.setApplicationMenu(null);

let mainWindow = null;
let updateFlowActive = false;

// 更新流程进行中：主窗口已关闭、进度窗口可能还没创建，禁止因“所有窗口关闭”退出应用
function setUpdateFlowActive(active) {
  updateFlowActive = Boolean(active);
}

const popupWindows = new Set();

let guardProcess = null;
let guardFallbackTimer = null;
let guardEnabled = false;

function isAllowedUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname === ALLOWED_HOST;
  } catch (err) {
    return false;
  }
}

function isExternalHttpUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (err) {
    return false;
  }
}

// 考试系统自身弹窗：允许同站点页面与 about:blank 在程序内打开
function isInternalPopupUrl(rawUrl) {
  return rawUrl === 'about:blank' || isAllowedUrl(rawUrl);
}

// 主窗口处于全屏即视为考试锁定状态
function isExamLocked() {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFullScreen());
}

// 注入页面主世界的剪贴板加固脚本
const PAGE_HARDENING_SCRIPT = `(() => {
  try {
    Object.defineProperty(Navigator.prototype, 'clipboard', {
      configurable: true,
      get: () => undefined
    });
  } catch (err) {
    try {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        get: () => undefined
      });
    } catch (err2) {}
  }
  try {
    const originalExecCommand = document.execCommand.bind(document);
    document.execCommand = (command, ...args) => {
      const name = String(command || '').toLowerCase();
      if (name === 'copy' || name === 'cut' || name === 'paste' || name === 'selectall') {
        return false;
      }
      return originalExecCommand(command, ...args);
    };
  } catch (err) {}
})();`;

function injectPageHardening(webContents) {
  webContents.executeJavaScript(PAGE_HARDENING_SCRIPT).catch(() => {});
}

// 仅放行应用自身窗口的屏幕共享，其余权限一律拒绝
const SCREEN_SHARE_PERMISSIONS = new Set(['display-capture', 'screen-capture']);

function isAppWindowContents(contents) {
  if (!contents || contents.isDestroyed()) {
    return false;
  }
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents === contents) {
    return true;
  }
  for (const popup of popupWindows) {
    if (!popup.isDestroyed() && popup.webContents === contents) {
      return true;
    }
  }
  return false;
}

function isScreenShareAllowed(contents, permission) {
  return SCREEN_SHARE_PERMISSIONS.has(permission) && isAppWindowContents(contents);
}

function configureSessionPermissions() {
  const defaultSession = session.defaultSession;

  defaultSession.setPermissionRequestHandler((contents, permission, callback) => {
    callback(isScreenShareAllowed(contents, permission));
  });
  defaultSession.setPermissionCheckHandler((contents, permission) => {
    return isScreenShareAllowed(contents, permission);
  });
  defaultSession.setDevicePermissionHandler(() => false);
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

const MODIFIER_KEYS = new Set(['control', 'shift', 'alt', 'meta', 'altgraph', 'capslock']);

function isAllowedInput(input) {
  const key = (input.key || '').toLowerCase();
  const { control: ctrl, alt, shift, meta } = input;

  // 修饰键本身放行，保证输入法与组合键切换可识别
  if (MODIFIER_KEYS.has(key)) {
    return true;
  }

  // Alt+F4 关闭应用
  if (alt && !ctrl && !meta && key === 'f4') {
    return true;
  }

  // F11 全屏切换、F5 刷新
  if (!ctrl && !alt && !meta && (key === 'f11' || key === 'f5')) {
    return true;
  }

  // Ctrl+R 刷新
  if (ctrl && !alt && !meta && key === 'r') {
    return true;
  }

  // Ctrl+Space 输入法切换
  if (ctrl && !alt && !meta && (key === ' ' || input.code === 'Space')) {
    return true;
  }

  // 无 Ctrl/Alt/Win 的普通输入（字母、数字、中文、方向键、Tab、Enter、编辑键等）
  if (!ctrl && !alt && !meta) {
    // Shift+Insert / Shift+Delete 等编辑快捷键不在白名单
    if (shift && (key === 'insert' || key === 'delete')) {
      return false;
    }
    // F1–F12 仅放行 F5、F11
    if (/^f\d{1,2}$/.test(key)) {
      return false;
    }
    return true;
  }

  return false;
}

const SYSTEM_SHORTCUT_GUARDS = ['Alt+Space'];

function registerSystemShortcutGuards() {
  for (const accelerator of SYSTEM_SHORTCUT_GUARDS) {
    globalShortcut.register(accelerator, () => {});
  }
}

function unregisterSystemShortcutGuards() {
  for (const accelerator of SYSTEM_SHORTCUT_GUARDS) {
    globalShortcut.unregister(accelerator);
  }
}

function resolveGuardScript() {
  const candidates = [
    path.join(__dirname, 'resources', 'topmost-guard.ps1'),
    path.join(process.resourcesPath, 'topmost-guard.ps1')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

function getNativeHandle(win) {
  const handleBuffer = win.getNativeWindowHandle();
  if (handleBuffer.length >= 8) {
    return handleBuffer.readBigUInt64LE(0).toString();
  }
  return handleBuffer.readUInt32LE(0).toString();
}

function startFallbackLoop(win) {
  if (guardFallbackTimer) {
    return;
  }
  guardFallbackTimer = setInterval(() => {
    if (!win || win.isDestroyed() || !win.isFullScreen()) {
      return;
    }
    try {
      win.setAlwaysOnTop(true, 'screen-saver');
      win.moveTop();
      if (!win.isFocused()) {
        win.show();
        win.focus();
      }
    } catch (err) {
      // 忽略单次兜底失败
    }
  }, 300);
}

function stopTopmostGuard(win) {
  guardEnabled = false;

  const child = guardProcess;
  guardProcess = null;
  if (child) {
    try {
      child.kill();
    } catch (err) {
      // 子进程可能已退出
    }
  }

  if (guardFallbackTimer) {
    clearInterval(guardFallbackTimer);
    guardFallbackTimer = null;
  }

  if (win && !win.isDestroyed()) {
    try {
      win.setAlwaysOnTop(false);
    } catch (err) {
      // 忽略
    }
  }
}

function startTopmostGuard(win) {
  if (!win || win.isDestroyed()) {
    return;
  }

  // ready-to-show 与 enter-full-screen 可能连续触发，避免重复启动巡检进程
  if (guardEnabled && guardProcess && guardProcess.exitCode === null && !guardProcess.killed) {
    try {
      win.setAlwaysOnTop(true, 'screen-saver');
    } catch (err) {
      // 忽略
    }
    return;
  }

  stopTopmostGuard(win);

  guardEnabled = true;

  try {
    win.setAlwaysOnTop(true, 'screen-saver');
  } catch (err) {
    // 忽略
  }

  const scriptPath = resolveGuardScript();
  if (!fs.existsSync(scriptPath)) {
    startFallbackLoop(win);
    return;
  }

  let handle;
  try {
    handle = getNativeHandle(win);
  } catch (err) {
    startFallbackLoop(win);
    return;
  }

  let child = null;
  try {
    child = spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-WindowStyle',
      'Hidden',
      '-File',
      scriptPath,
      '-AppPid',
      String(process.pid),
      '-AppHwnd',
      handle,
      '-IntervalMs',
      '200'
    ], {
      windowsHide: true,
      stdio: 'ignore'
    });
  } catch (err) {
    startFallbackLoop(win);
    return;
  }

  guardProcess = child;

  const handleGuardFailure = () => {
    // 已被新守卫替换或已主动停止时不处理
    if (guardProcess !== child) {
      return;
    }
    guardProcess = null;
    if (guardEnabled && !win.isDestroyed() && win.isFullScreen()) {
      startFallbackLoop(win);
    }
  };

  child.on('error', handleGuardFailure);
  child.on('exit', handleGuardFailure);
}

function attachPopupHandlers(popup) {
  popupWindows.add(popup);
  popup.setMenuBarVisibility(false);
  popup.setContentProtection(false);

  popup.on('page-title-updated', (event) => {
    event.preventDefault();
    popup.setTitle(APP_NAME);
  });

  popup.on('closed', () => {
    popupWindows.delete(popup);
  });

  const { webContents } = popup;

  webContents.on('context-menu', (event) => {
    event.preventDefault();
  });

  webContents.on('dom-ready', () => {
    injectPageHardening(webContents);
  });

  webContents.setWindowOpenHandler(({ url }) => {
    if (isExamLocked()) {
      return { action: 'deny' };
    }
    if (isInternalPopupUrl(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: POPUP_WINDOW_OPTIONS };
    }
    if (isExternalHttpUrl(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  webContents.on('will-navigate', (event, url) => {
    if (isInternalPopupUrl(url)) {
      return;
    }
    event.preventDefault();
    if (!isExamLocked() && isExternalHttpUrl(url)) {
      shell.openExternal(url);
    }
  });

  webContents.on('did-create-window', setupPopupWindow);
}

function setupPopupWindow(popup) {
  attachPopupHandlers(popup);
  if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isFullScreen()) {
    return;
  }
  try {
    popup.setAlwaysOnTop(true, 'screen-saver');
    popup.moveTop();
  } catch (err) {
    // 忽略
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    fullscreen: true,
    autoHideMenuBar: true,
    title: APP_NAME,
    icon: path.join(__dirname, 'favicon.ico'),
    webPreferences: {
      devTools: false,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  mainWindow = win;
  win.setMenuBarVisibility(false);
  win.setContentProtection(false);

  win.on('system-context-menu', (event) => {
    event.preventDefault();
  });

  win.on('focus', registerSystemShortcutGuards);
  win.on('blur', () => {
    unregisterSystemShortcutGuards();
  });

  let fullScreenIntent = true;

  function toggleFullScreen() {
    fullScreenIntent = !fullScreenIntent;
    if (fullScreenIntent) {
      win.setFullScreen(true);
    } else {
      win.once('leave-full-screen', () => {
        if (!win.isDestroyed() && !fullScreenIntent) {
          win.maximize();
        }
      });
      win.setFullScreen(false);
    }
  }

  win.once('ready-to-show', () => {
    win.show();
    win.setFullScreen(true);
    startTopmostGuard(win);
    scheduleUpdateCheck({
      getWindow: () => mainWindow,
      stopGuard: () => stopTopmostGuard(mainWindow),
      closeExamWindow: () => new Promise((resolve) => {
        const win = mainWindow;
        if (!win || win.isDestroyed()) {
          mainWindow = null;
          resolve();
          return;
        }
        let settled = false;
        const finish = () => {
          if (settled) {
            return;
          }
          settled = true;
          resolve();
        };
        win.once('closed', finish);
        try {
          win.close();
        } catch (err) {
          // 忽略关闭失败，交给下面的强制销毁兜底
        }
        setTimeout(() => {
          if (!win.isDestroyed()) {
            try {
              win.destroy();
            } catch (err) {
              // 忽略销毁失败
            }
          }
          finish();
        }, 1500);
      }),
      reopenExamWindow: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          return;
        }
        mainWindow = null;
        createWindow();
      },
      setUpdateFlowActive
    });
    if (win.isFocused()) {
      registerSystemShortcutGuards();
    }
  });

  win.on('enter-full-screen', () => {
    startTopmostGuard(win);
  });

  win.on('leave-full-screen', () => {
    stopTopmostGuard(win);
    // 退出全屏后取消自身弹窗的置顶，恢复普通窗口行为
    for (const popup of popupWindows) {
      if (!popup.isDestroyed()) {
        try {
          popup.setAlwaysOnTop(false);
        } catch (err) {
          // 忽略
        }
      }
    }
  });

  win.on('page-title-updated', (event) => {
    event.preventDefault();
    win.setTitle(APP_NAME);
  });

  win.on('closed', () => {
    stopTopmostGuard(win);
    unregisterSystemShortcutGuards();
    for (const popup of popupWindows) {
      if (!popup.isDestroyed()) {
        popup.close();
      }
    }
    popupWindows.clear();
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  const { webContents } = win;

  webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') {
      return;
    }

    // 窗口失焦时不拦截，其他程序键盘操作保持正常
    if (!win.isFocused()) {
      return;
    }

    const key = (input.key || '').toLowerCase();

    if (!isAllowedInput(input)) {
      event.preventDefault();
      return;
    }

    if (key === 'f11') {
      event.preventDefault();
      toggleFullScreen();
    } else if ((!input.control && key === 'f5') || (input.control && key === 'r')) {
      event.preventDefault();
      webContents.reload();
    } else if (input.alt && !input.control && !input.meta && key === 'f4') {
      event.preventDefault();
      win.close();
    }
  });

  webContents.on('context-menu', (event) => {
    event.preventDefault();
  });

  webContents.on('dom-ready', () => {
    injectPageHardening(webContents);
  });

  webContents.setWindowOpenHandler(({ url }) => {
    if (isExamLocked()) {
      return { action: 'deny' };
    }
    if (isInternalPopupUrl(url)) {
      return { action: 'allow', overrideBrowserWindowOptions: POPUP_WINDOW_OPTIONS };
    }
    if (isExternalHttpUrl(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  webContents.on('did-create-window', setupPopupWindow);

  webContents.on('will-navigate', (event, url) => {
    if (isAllowedUrl(url)) {
      return;
    }
    event.preventDefault();
    if (!isExamLocked() && isExternalHttpUrl(url)) {
      shell.openExternal(url);
    }
  });

  win.loadURL(APP_URL);
}

// 全局禁止任何页面挂载 webview
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
});

if (ensureAdministrator()) {
  app.whenReady().then(() => {
    configureSessionPermissions();
    createWindow();
  });
}

app.on('window-all-closed', () => {
  if (updateFlowActive) {
    return;
  }
  app.quit();
});

app.on('activate', () => {
  if (!mainWindow) {
    createWindow();
  }
});

app.on('will-quit', () => {
  stopTopmostGuard(mainWindow);
  unregisterSystemShortcutGuards();
});
