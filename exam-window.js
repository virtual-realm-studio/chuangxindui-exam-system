const { BrowserWindow, globalShortcut, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { describeNetworkError } = require('./net-diagnostics');

const APP_NAME = '创新队考试系统';

// E2E 测试开关：跳过 PowerShell 置顶巡检，避免 CI 中干扰窗口焦点
const E2E_MODE = process.env.EXAM_E2E === '1';

// Alt+Space 会唤出系统窗口菜单，考试窗口获得焦点期间直接占用
const SYSTEM_SHORTCUT_GUARDS = ['Alt+Space'];

const MODIFIER_KEYS = new Set(['control', 'shift', 'alt', 'meta', 'altgraph', 'capslock']);

// 置顶巡检状态：同一时间只服务一个考试窗口
let guardProcess = null;
let guardFallbackTimer = null;
let guardEnabled = false;
// 加载失败弹框期间抑制置顶巡检，避免原生对话框被考试窗口盖住
let examLoadFailureActive = false;
// 当前考试窗口生效的防作弊策略（由 createExamWindow 传入）
let examPolicy = { patrolEnabled: true, keyboardLockEnabled: true };

function isHttpUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (err) {
    return false;
  }
}

function isAllowedInput(input) {
  const key = (input.key || '').toLowerCase();
  const { control: ctrl, alt, shift, meta } = input;

  // 修饰键本身放行，保证输入法与组合键切换可识别
  if (MODIFIER_KEYS.has(key)) {
    return true;
  }

  // Alt+F4 退出考试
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

function registerSystemShortcutGuards() {
  if (!examPolicy.keyboardLockEnabled) {
    unregisterSystemShortcutGuards();
    return;
  }
  for (const accelerator of SYSTEM_SHORTCUT_GUARDS) {
    globalShortcut.register(accelerator, () => {});
  }
}

function unregisterSystemShortcutGuards() {
  for (const accelerator of SYSTEM_SHORTCUT_GUARDS) {
    globalShortcut.unregister(accelerator);
  }
}

// 开发态取工程内脚本，打包态取 resources 目录下的脚本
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

// 巡检不可用时的兜底：Electron 定时把窗口顶到最前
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

  // 加载失败弹框期间不启动置顶
  if (examLoadFailureActive) {
    return;
  }

  // 用户显式关闭了全屏置顶巡检：不设置置顶、不启动巡检与兜底循环
  if (!examPolicy.patrolEnabled) {
    stopTopmostGuard(win);
    return;
  }

  // E2E 只保留 Electron 置顶，不启动巡检子进程
  if (E2E_MODE) {
    try {
      win.setAlwaysOnTop(true, 'screen-saver');
    } catch (err) {
      // 忽略
    }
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

// 创建并返回考试窗口；托盘、通知、主界面由主进程负责
function createExamWindow(exam, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const examName = (exam && exam.name) || APP_NAME;
  const examUrl = exam && exam.url;

  examPolicy = {
    patrolEnabled: opts.patrolEnabled !== false,
    keyboardLockEnabled: opts.keyboardLockEnabled !== false
  };

  const emitEvent = (event, detail) => {
    if (typeof opts.onEvent !== 'function') {
      return;
    }
    try {
      opts.onEvent(event, detail || {});
    } catch (err) {
      // 事件上报失败不影响考试窗口
    }
  };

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

  win.setMenuBarVisibility(false);
  // 保持允许截屏与屏幕共享
  win.setContentProtection(false);

  let closingWindow = false;
  win.on('close', () => {
    closingWindow = true;
  });

  win.on('system-context-menu', (event) => {
    event.preventDefault();
  });

  win.on('page-title-updated', (event) => {
    event.preventDefault();
    win.setTitle(APP_NAME);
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
    if (win.isDestroyed()) {
      return;
    }
    win.show();
    win.setFullScreen(true);
    startTopmostGuard(win);
    win.focus();
    if (win.isFocused()) {
      registerSystemShortcutGuards();
    }
  });

  win.on('enter-full-screen', () => {
    startTopmostGuard(win);
  });

  win.on('leave-full-screen', () => {
    // 仅停止置顶巡检，键盘锁定继续生效
    stopTopmostGuard(win);
  });

  let rendererCrashCount = 0;
  let rendererCrashDialogOpen = false;
  let rendererCrashTimer = null;
  let rendererCrashReloadTimer = null;

  win.on('closed', () => {
    closingWindow = true;
    if (rendererCrashTimer) {
      clearTimeout(rendererCrashTimer);
      rendererCrashTimer = null;
    }
    if (rendererCrashReloadTimer) {
      clearTimeout(rendererCrashReloadTimer);
      rendererCrashReloadTimer = null;
    }
    stopTopmostGuard(win);
    examLoadFailureActive = false;
    unregisterSystemShortcutGuards();
  });

  const { webContents } = win;

  webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') {
      return;
    }

    // 窗口失焦时不拦截，其他程序键盘操作保持正常
    if (win.isDestroyed() || !win.isFocused()) {
      return;
    }

    const key = (input.key || '').toLowerCase();

    // 关闭键盘锁定后不拦截普通按键与组合键，只保留退出 / 全屏 / 刷新
    if (!examPolicy.keyboardLockEnabled) {
      if (input.alt && !input.control && !input.meta && key === 'f4') {
        event.preventDefault();
        win.close();
      } else if (key === 'f11') {
        event.preventDefault();
        toggleFullScreen();
      } else if (
        (!input.control && !input.alt && !input.meta && key === 'f5') ||
        (input.control && !input.alt && !input.meta && key === 'r')
      ) {
        event.preventDefault();
        webContents.reload();
      }
      return;
    }

    if (!isAllowedInput(input)) {
      event.preventDefault();
      return;
    }

    if (input.alt && !input.control && !input.meta && key === 'f4') {
      // Alt+F4 退出考试，收尾由主进程监听 closed 完成
      event.preventDefault();
      win.close();
    } else if (key === 'f11') {
      event.preventDefault();
      toggleFullScreen();
    } else if ((!input.control && key === 'f5') || (input.control && key === 'r')) {
      event.preventDefault();
      webContents.reload();
    }
  });

  webContents.on('context-menu', (event) => {
    event.preventDefault();
  });

  webContents.on('dom-ready', () => {
    injectPageHardening(webContents);
  });

  webContents.on('did-finish-load', () => {
    if (rendererCrashTimer) {
      clearTimeout(rendererCrashTimer);
    }
    // 页面稳定运行一段时间后重置崩溃计数，允许后续再次触发自动恢复
    rendererCrashTimer = setTimeout(() => {
      rendererCrashTimer = null;
      rendererCrashCount = 0;
    }, 15000);
  });

  // 渲染进程崩溃：优先自动重新加载（最多 2 次），仍失败则弹出手动重试/退出对话框
  webContents.on('render-process-gone', (_event, details) => {
    if (closingWindow || win.isDestroyed()) {
      return;
    }
    if (typeof opts.isQuitting === 'function') {
      try {
        if (opts.isQuitting()) return;
      } catch (err) {
        // 忽略退出状态读取失败
      }
    }

    const reason = details && details.reason ? String(details.reason) : 'unknown';
    if (reason === 'clean-exit') {
      return;
    }

    rendererCrashCount += 1;
    emitEvent('exam-crash', { reason, count: rendererCrashCount });

    if (rendererCrashCount <= 2) {
      emitEvent('exam-crash-recovered', { reason, attempt: rendererCrashCount });
      if (rendererCrashReloadTimer) {
        clearTimeout(rendererCrashReloadTimer);
      }
      rendererCrashReloadTimer = setTimeout(() => {
        rendererCrashReloadTimer = null;
        if (closingWindow || win.isDestroyed()) {
          return;
        }
        try {
          webContents.reload();
        } catch (err) {
          try {
            win.loadURL(examUrl);
          } catch (err2) {
            console.warn('[exam-window] 崩溃后重新加载失败:', err2 && err2.message);
          }
        }
      }, 300);
      return;
    }

    if (rendererCrashDialogOpen) {
      return;
    }
    rendererCrashDialogOpen = true;
    examLoadFailureActive = true;
    stopTopmostGuard(win);

    dialog.showMessageBox(win, {
      type: 'error',
      title: APP_NAME,
      message: '考试页面多次异常退出',
      detail: [
        `考试：${examName}`,
        `地址：${examUrl}`,
        `原因：${reason}`,
        '',
        '页面已连续异常，请点击“重新加载”继续考试，或“退出考试”。'
      ].join('\n'),
      buttons: ['重新加载', '退出考试'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    }).then((result) => {
      rendererCrashDialogOpen = false;
      if (win.isDestroyed()) {
        return;
      }
      if (result && result.response === 0) {
        rendererCrashCount = 0;
        emitEvent('exam-reload-retry', { source: 'crash-dialog' });
        win.loadURL(examUrl).then(() => {
          if (win.isDestroyed()) {
            return;
          }
          examLoadFailureActive = false;
          if (win.isFullScreen()) {
            startTopmostGuard(win);
          }
        }).catch((err) => {
          console.warn('[exam-window] 崩溃后手动重试加载失败:', err && err.message);
        });
      } else {
        win.close();
      }
    }).catch(() => {
      rendererCrashDialogOpen = false;
    });
  });

  // 考试中禁止任何新窗口
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // 允许 http/https 任意域名在同一窗口跳转，其余协议拦截
  webContents.on('will-navigate', (event, url) => {
    if (isHttpUrl(url)) {
      return;
    }
    event.preventDefault();
  });

  // 同一次失败可能触发多次事件，避免弹出多个框
  let loadFailureDialogOpen = false;

  function promptLoadFailure(errorDesc, errorCode) {
    if (loadFailureDialogOpen || closingWindow || win.isDestroyed()) {
      return;
    }

    loadFailureDialogOpen = true;

    // 窗口尚未显示时错误框会挂不上，先恢复全屏可见再提示
    if (!win.isVisible()) {
      try {
        win.show();
        win.setFullScreen(true);
        startTopmostGuard(win);
        win.focus();
      } catch (err) {
        // 忽略显示失败，继续弹框
      }
    }

    // 考试窗口 alwaysOnTop 会盖住原生对话框，先暂停巡检
    examLoadFailureActive = true;
    stopTopmostGuard(win);
    try {
      win.setAlwaysOnTop(false);
    } catch (err) {
      // 忽略取消置顶失败
    }

    emitEvent('exam-load-failed', { errorDesc, errorCode });
    const hint = describeNetworkError(`${errorDesc} ${errorCode}`);

    dialog.showMessageBox(win, {
      type: 'error',
      title: APP_NAME,
      message: '网页加载失败',
      detail: [
        `考试：${examName}`,
        `地址：${examUrl}`,
        `错误：${errorDesc}（${errorCode}）`,
        '',
        `排查建议：${hint.message}`
      ].join('\n'),
      buttons: ['重试', '退出考试'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    }).then((result) => {
      loadFailureDialogOpen = false;
      if (win.isDestroyed()) {
        return;
      }
      if (result.response === 0) {
        emitEvent('exam-reload-retry', { source: 'load-dialog' });
        // 重试成功后恢复巡检；失败时保持抑制，交给下一次 promptLoadFailure
        win.loadURL(examUrl).then(() => {
          if (win.isDestroyed()) {
            return;
          }
          examLoadFailureActive = false;
          if (win.isFullScreen()) {
            startTopmostGuard(win);
          }
        }).catch((err) => {
          console.warn('[exam-window] 重试加载失败:', err && err.message);
        });
      } else {
        win.close();
      }
    }).catch(() => {
      loadFailureDialogOpen = false;
    });
  }

  webContents.on('did-fail-load', (_event, errorCode, errorDesc, _validatedURL, isMainFrame) => {
    if (isMainFrame === false || closingWindow) {
      return;
    }
    // -3 为用户主动中止或导航被替换
    if (errorCode === -3) {
      return;
    }
    promptLoadFailure(errorDesc, errorCode);
  });

  win.loadURL(examUrl).catch((err) => {
    if (closingWindow || win.isDestroyed()) {
      return;
    }
    console.warn('[exam-window] 加载考试页面失败:', err && err.message);
    // did-fail-load 未触发时的兜底（例如页面停在 chrome-error://）
    promptLoadFailure(err && err.message ? err.message : String(err), 'LOAD_FAILED');
  });

  return win;
}

module.exports = { createExamWindow };
