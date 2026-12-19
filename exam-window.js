const { BrowserWindow, globalShortcut, dialog, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { describeNetworkError } = require('./net-diagnostics');

const APP_NAME = '创新队考试系统';
const PRACTICE_TITLE = '设备彩排 · 创新队考试系统';

// E2E 测试开关：跳过 PowerShell 置顶巡检，避免 CI 中干扰窗口焦点
const E2E_MODE = process.env.EXAM_E2E === '1';

// Alt+Space 会唤出系统窗口菜单，考试窗口获得焦点期间直接占用
const SYSTEM_SHORTCUT_GUARDS = ['Alt+Space'];

// 专注模式：Win 键由硬拦截处理，不再作为可放行修饰键
const MODIFIER_KEYS = new Set(['control', 'shift', 'alt', 'altgraph', 'capslock']);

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

const PRACTICE_EVENT_MAP = {
  'exam-load-failed': 'practice-load-failed',
  'exam-reload-retry': 'practice-reload-retry',
  'exam-crash': 'practice-crash',
  'exam-crash-recovered': 'practice-crash-recovered'
};

// 创建并返回考试窗口；托盘、通知、主界面由主进程负责
function createExamWindow(exam, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const examName = (exam && exam.name) || APP_NAME;
  const examUrl = exam && exam.url;
  const practiceMode = opts.practiceMode === true;
  const windowTitle = practiceMode ? PRACTICE_TITLE : APP_NAME;

  examPolicy = {
    patrolEnabled: opts.patrolEnabled !== false,
    keyboardLockEnabled: opts.keyboardLockEnabled !== false
  };

  const emitEvent = (event, detail) => {
    if (typeof opts.onEvent !== 'function') {
      return;
    }
    if (practiceMode && event === 'exam-emergency-exit-requested') {
      return;
    }
    const mappedEvent = practiceMode && PRACTICE_EVENT_MAP[event] ? PRACTICE_EVENT_MAP[event] : event;
    const payload = practiceMode ? { ...(detail || {}), mode: 'practice' } : detail || {};
    try {
      opts.onEvent(mappedEvent, payload);
    } catch (err) {
      // 事件上报失败不影响考试窗口
    }
  };

  const webPreferences = {
    devTools: false,
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    webviewTag: false,
    preload: path.join(__dirname, 'preload.js')
  };
  if (opts.session && typeof opts.session === 'object') {
    webPreferences.session = opts.session;
  }

  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    fullscreen: true,
    autoHideMenuBar: true,
    title: windowTitle,
    icon: path.join(__dirname, 'favicon.ico'),
    webPreferences
  });

  win.setMenuBarVisibility(false);
  // 保持允许截屏与屏幕共享
  win.setContentProtection(false);

  /* ---------- 副屏遮挡：专注模式下覆盖其余显示器，退出/离开全屏时清理 ---------- */
  let overlayWindows = [];
  let overlaySignature = '';
  let overlayDestroying = false;

  function resolveDisplays() {
    try {
      if (typeof opts.getDisplays === 'function') {
        const list = opts.getDisplays();
        if (Array.isArray(list) && list.length) {
          return list;
        }
      }
      return screen.getAllDisplays();
    } catch (err) {
      return [];
    }
  }

  function resolveExamDisplayId() {
    try {
      const displays = resolveDisplays();
      const matching = screen.getDisplayMatching(win.getBounds());
      if (matching && displays.some((display) => display && display.id === matching.id)) {
        return matching.id;
      }
      if (typeof opts.getDisplays === 'function') {
        const primary = screen.getPrimaryDisplay();
        if (primary && displays.some((display) => display && display.id === primary.id)) {
          return primary.id;
        }
        return displays[0] ? displays[0].id : null;
      }
      return matching ? matching.id : null;
    } catch (err) {
      return null;
    }
  }

  function closeOverlays() {
    overlaySignature = '';
    if (!overlayWindows.length) {
      return;
    }
    overlayDestroying = true;
    const list = overlayWindows;
    overlayWindows = [];
    for (const overlay of list) {
      try {
        if (overlay && !overlay.isDestroyed()) {
          overlay.destroy();
        }
      } catch (err) {
        // 忽略单个遮挡窗口销毁失败
      }
    }
    overlayDestroying = false;
  }

  function syncSecondaryOverlays() {
    if (win.isDestroyed() || !examPolicy.patrolEnabled || !win.isFullScreen()) {
      closeOverlays();
      return;
    }
    const displays = resolveDisplays();
    const examDisplayId = resolveExamDisplayId();
    const secondary = displays.filter((display) => display && display.id !== examDisplayId);
    const signature = secondary
      .map((display) => {
        const bounds = display.bounds || {};
        return [display.id, bounds.x, bounds.y, bounds.width, bounds.height].join(':');
      })
      .join('|');
    if (signature === overlaySignature && overlayWindows.every((overlay) => !overlay.isDestroyed())) {
      return;
    }

    closeOverlays();
    overlaySignature = signature;
    for (const display of secondary) {
      const bounds = display.bounds || {};
      if (!(bounds.width > 0) || !(bounds.height > 0)) {
        continue;
      }
      let overlay = null;
      try {
        overlay = new BrowserWindow({
          x: Math.round(bounds.x),
          y: Math.round(bounds.y),
          width: Math.round(bounds.width),
          height: Math.round(bounds.height),
          frame: false,
          show: false,
          fullscreen: false,
          fullscreenable: false,
          resizable: false,
          movable: false,
          minimizable: false,
          maximizable: false,
          skipTaskbar: true,
          alwaysOnTop: true,
          focusable: false,
          backgroundColor: '#0b1020',
          title: '',
          webPreferences: {
            devTools: false,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webviewTag: false
          }
        });
      } catch (err) {
        continue;
      }
      try {
        overlay.setMenuBarVisibility(false);
        overlay.setAlwaysOnTop(true, 'screen-saver');
        overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      } catch (err) {
        // 忽略平台差异
      }
      // 保持空标题，避免置顶巡检脚本把副屏遮挡窗口误判为应用自身弹窗
      overlay.on('page-title-updated', (event) => {
        event.preventDefault();
        try {
          overlay.setTitle('');
        } catch (err) {
          // 忽略标题设置失败
        }
      });
      overlay.on('close', (event) => {
        if (!overlayDestroying && !win.isDestroyed()) {
          event.preventDefault();
        }
      });
      overlay.once('ready-to-show', () => {
        if (overlay && !overlay.isDestroyed()) {
          overlay.showInactive();
        }
      });
      const overlayOptions = practiceMode ? { query: { mode: 'practice' } } : undefined;
      overlay.loadFile(path.join(__dirname, 'focus-overlay.html'), overlayOptions).catch(() => {});
      overlayWindows.push(overlay);
    }
  }

  const handleDisplayChange = () => {
    if (!win.isDestroyed()) {
      syncSecondaryOverlays();
    }
  };
  try {
    screen.on('display-added', handleDisplayChange);
    screen.on('display-removed', handleDisplayChange);
    screen.on('display-metrics-changed', handleDisplayChange);
  } catch (err) {
    // 忽略显示器事件监听失败
  }

  let closingWindow = false;
  let emergencyExitBusy = false;

  // 组织者应急退出：暂停巡检后交由主进程弹确认框，确认后正常关闭窗口
  async function requestEmergencyExit() {
    if (emergencyExitBusy || closingWindow || win.isDestroyed()) {
      return;
    }
    emergencyExitBusy = true;
    if (!practiceMode) {
      emitEvent('exam-emergency-exit-requested', {});
    }
    examLoadFailureActive = true;
    stopTopmostGuard(win);
    try {
      let confirmed = false;
      if (typeof opts.onEmergencyExit === 'function') {
        confirmed = await opts.onEmergencyExit({ win, examName, examUrl });
      }
      if (confirmed && !win.isDestroyed()) {
        win.close();
      }
    } catch (err) {
      console.warn('[exam-window] 组织者应急退出失败:', err && err.message ? err.message : err);
    } finally {
      emergencyExitBusy = false;
      if (!win.isDestroyed() && !closingWindow) {
        examLoadFailureActive = false;
        if (win.isFullScreen()) {
          startTopmostGuard(win);
          syncSecondaryOverlays();
        }
      }
    }
  }

  win.on('close', () => {
    closingWindow = true;
  });

  win.on('system-context-menu', (event) => {
    event.preventDefault();
  });

  win.on('page-title-updated', (event) => {
    event.preventDefault();
    win.setTitle(windowTitle);
  });

  // 托盘结束彩排时由主进程暂停置顶巡检后再弹确认框，避免原生对话框被遮挡
  win.__cxdRunWithGuardPaused = async (fn) => {
    examLoadFailureActive = true;
    stopTopmostGuard(win);
    try {
      return typeof fn === 'function' ? await fn() : undefined;
    } finally {
      if (!win.isDestroyed() && !closingWindow) {
        examLoadFailureActive = false;
        if (win.isFullScreen()) {
          startTopmostGuard(win);
          syncSecondaryOverlays();
        }
      }
    }
  };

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
    syncSecondaryOverlays();
    win.focus();
    if (win.isFocused()) {
      registerSystemShortcutGuards();
    }
  });

  win.on('enter-full-screen', () => {
    startTopmostGuard(win);
    syncSecondaryOverlays();
  });

  win.on('leave-full-screen', () => {
    // 仅停止置顶巡检与副屏遮挡，键盘锁定继续生效
    stopTopmostGuard(win);
    closeOverlays();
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
    closeOverlays();
    try {
      screen.removeListener('display-added', handleDisplayChange);
      screen.removeListener('display-removed', handleDisplayChange);
      screen.removeListener('display-metrics-changed', handleDisplayChange);
    } catch (err) {
      // 忽略监听移除失败
    }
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
    const ctrl = Boolean(input.control);
    const alt = Boolean(input.alt);
    const shift = Boolean(input.shift);
    const meta = Boolean(input.meta);

    // 组织者应急退出：Ctrl+Alt+Shift+Q，交由主进程弹出确认框
    if (ctrl && alt && shift && !meta && key === 'q') {
      event.preventDefault();
      requestEmergencyExit();
      return;
    }

    // 专注模式硬拦截：Win、Alt+Tab、Alt+F4、Ctrl+Esc、F12 与开发者工具快捷键
    // 只拦截按键，不记录违规、不强制交卷
    if (meta) {
      event.preventDefault();
      return;
    }
    if (alt && !ctrl && !shift && key === 'tab') {
      event.preventDefault();
      return;
    }
    if (alt && !ctrl && !shift && key === 'f4') {
      event.preventDefault();
      return;
    }
    if (ctrl && !alt && !shift && key === 'escape') {
      event.preventDefault();
      return;
    }
    if (
      key === 'f12' ||
      (ctrl && shift && !alt && (key === 'i' || key === 'j' || key === 'c'))
    ) {
      event.preventDefault();
      return;
    }

    // 关闭键盘锁定后不拦截普通按键与组合键，只保留全屏 / 刷新
    if (!examPolicy.keyboardLockEnabled) {
      if (key === 'f11') {
        event.preventDefault();
        toggleFullScreen();
      } else if (
        (!ctrl && !alt && !meta && key === 'f5') ||
        (ctrl && !alt && !meta && key === 'r')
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

    if (key === 'f11') {
      event.preventDefault();
      toggleFullScreen();
    } else if ((!ctrl && key === 'f5') || (ctrl && key === 'r')) {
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

    const promptCrashDialog = () => {
      if (closingWindow || win.isDestroyed()) {
        rendererCrashDialogOpen = false;
        return;
      }
      const crashOptions = practiceMode
        ? {
            type: 'error',
            title: APP_NAME,
            message: '彩排页面多次异常退出',
            detail: [
              `彩排：${examName}`,
              `地址：${examUrl}`,
              `原因：${reason}`,
              '',
              '页面已连续异常，请点击“重新加载”继续彩排，或“结束彩排”。'
            ].join('\n'),
            buttons: ['重新加载', '结束彩排'],
            defaultId: 0,
            cancelId: 1,
            noLink: true
          }
        : {
            type: 'error',
            title: APP_NAME,
            message: '考试页面多次异常退出',
            detail: [
              `考试：${examName}`,
              `地址：${examUrl}`,
              `原因：${reason}`,
              '',
              '页面已连续异常，请点击“重新加载”继续考试，或“退出考试”；也可生成诊断包反馈给组织者。'
            ].join('\n'),
            buttons: ['重新加载', '生成诊断包…', '退出考试'],
            defaultId: 0,
            cancelId: 2,
            noLink: true
          };
      dialog.showMessageBox(win, crashOptions).then(async (result) => {
        if (closingWindow || win.isDestroyed()) {
          rendererCrashDialogOpen = false;
          return;
        }
        const response = result && typeof result.response === 'number' ? result.response : crashOptions.cancelId;
        if (!practiceMode && response === 1) {
          if (typeof opts.onGenerateDiagnostic === 'function') {
            try {
              await opts.onGenerateDiagnostic({
                trigger: 'exam-crash',
                errorCode: 'renderer-crash',
                win
              });
            } catch (err) {
              console.warn('[exam-window] 生成诊断包流程失败：', err && err.message ? err.message : err);
            }
          }
          if (closingWindow || win.isDestroyed()) {
            rendererCrashDialogOpen = false;
            return;
          }
          // 生成完成/取消/失败后回到同一个崩溃对话框
          promptCrashDialog();
          return;
        }
        rendererCrashDialogOpen = false;
        if (response === 0) {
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
          if (practiceMode && typeof opts.onPracticeExitReason === 'function') {
            try {
              opts.onPracticeExitReason('page-crash');
            } catch (err) {
              // 忽略退出原因回调失败
            }
          }
          win.close();
        }
      }).catch(() => {
        rendererCrashDialogOpen = false;
      });
    };
    promptCrashDialog();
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
  let loadFailureHandled = false;

  function promptLoadFailure(errorDesc, errorCode) {
    if (loadFailureDialogOpen || closingWindow || win.isDestroyed()) {
      return;
    }

    loadFailureDialogOpen = true;
    loadFailureHandled = true;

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

    // 考试窗口 alwaysOnTop 会盖住原生对话框，先暂停巡检；练习态同时暂停副屏遮挡
    examLoadFailureActive = true;
    stopTopmostGuard(win);
    if (practiceMode) {
      closeOverlays();
    }
    try {
      win.setAlwaysOnTop(false);
    } catch (err) {
      // 忽略取消置顶失败
    }

    emitEvent('exam-load-failed', { errorDesc, errorCode });
    const hint = describeNetworkError(`${errorDesc} ${errorCode}`);

    const promptFailureDialog = () => {
      if (closingWindow || win.isDestroyed()) {
        loadFailureDialogOpen = false;
        return;
      }
      const failureOptions = practiceMode
        ? {
            type: 'error',
            title: '网页加载失败',
            message: '设备彩排页面加载失败',
            detail: [
              `彩排：${examName}`,
              `地址：${examUrl}`,
              `错误：${errorDesc}（${errorCode}）`,
              '',
              `排查建议：${hint.message}`
            ].join('\n'),
            buttons: ['重试', '结束彩排'],
            defaultId: 0,
            cancelId: 1,
            noLink: true
          }
        : {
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
            buttons: ['重试', '生成诊断包…', '退出考试'],
            defaultId: 0,
            cancelId: 2,
            noLink: true
          };
      dialog.showMessageBox(win, failureOptions).then(async (result) => {
        if (closingWindow || win.isDestroyed()) {
          loadFailureDialogOpen = false;
          return;
        }
        const response = result && typeof result.response === 'number' ? result.response : failureOptions.cancelId;
        if (!practiceMode && response === 1) {
          if (typeof opts.onGenerateDiagnostic === 'function') {
            try {
              await opts.onGenerateDiagnostic({
                trigger: 'exam-error',
                errorCode: 'load-failed',
                win
              });
            } catch (err) {
              console.warn('[exam-window] 生成诊断包流程失败：', err && err.message ? err.message : err);
            }
          }
          if (closingWindow || win.isDestroyed()) {
            loadFailureDialogOpen = false;
            return;
          }
          promptFailureDialog();
          return;
        }
        loadFailureDialogOpen = false;
        if (response === 0) {
          emitEvent('exam-reload-retry', { source: 'load-dialog' });
          // 重试成功后恢复巡检；失败时保持抑制，交给下一次 promptLoadFailure
          win.loadURL(examUrl).then(() => {
            if (win.isDestroyed()) {
              return;
            }
            examLoadFailureActive = false;
            if (win.isFullScreen()) {
              startTopmostGuard(win);
              if (practiceMode) {
                syncSecondaryOverlays();
              }
            }
          }).catch((err) => {
            console.warn('[exam-window] 重试加载失败:', err && err.message);
          });
        } else {
          if (practiceMode && typeof opts.onPracticeExitReason === 'function') {
            try {
              opts.onPracticeExitReason('page-load-failed');
            } catch (err) {
              // 忽略退出原因回调失败
            }
          }
          win.close();
        }
      }).catch(() => {
        loadFailureDialogOpen = false;
      });
    };
    promptFailureDialog();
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
    if (closingWindow || win.isDestroyed() || loadFailureHandled) {
      return;
    }
    // 重试加载替换原导航时旧 promise 会以 ERR_ABORTED 拒绝，忽略避免重复弹框
    if (err && err.code === 'ERR_ABORTED') {
      return;
    }
    console.warn('[exam-window] 加载考试页面失败:', err && err.message);
    // did-fail-load 未触发时的兜底（例如页面停在 chrome-error://）
    promptLoadFailure(err && err.message ? err.message : String(err), 'LOAD_FAILED');
  });

  return win;
}

module.exports = { createExamWindow };
