const { BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');

const WINDOW_TITLE = '创新队考试系统更新';
const PAGE_FILE = path.join(__dirname, 'update-progress.html');
const PRELOAD_FILE = path.join(__dirname, 'update-progress-preload.js');
const PAGE_URL = pathToFileURL(PAGE_FILE).toString();

const CHANNEL_PROGRESS = 'update:progress';
const CHANNEL_STATE = 'update:state';
const CHANNEL_CANCEL = 'update:cancel';
const CHANNEL_RETRY = 'update:retry';
const CHANNEL_BACK = 'update:back';

let progressWindow = null;
// 当前窗口对应的回调集合（createWindow 的 options）
let windowOptions = null;
// 是否由本模块调用 closeWindow() 主动关闭，用于区分用户点标题栏关闭
let closingByProgram = false;
// 已注册的具名 IPC 处理器引用，供 closed 时注销
let ipcHandlers = null;
// 最近一次状态推送：页面未就绪时的推送会丢失，需在 did-finish-load 后补发
let lastStatePayload = null;

function isUsable(win) {
  return Boolean(win) && !win.isDestroyed();
}

// 注销具名监听，避免反复打开/关闭导致监听器堆积
function unregisterIpcHandlers() {
  if (!ipcHandlers) {
    return;
  }
  const handlers = ipcHandlers;
  ipcHandlers = null;
  try {
    ipcMain.removeListener(CHANNEL_CANCEL, handlers.cancel);
    ipcMain.removeListener(CHANNEL_RETRY, handlers.retry);
    ipcMain.removeListener(CHANNEL_BACK, handlers.back);
  } catch (err) {
    console.warn('[update-window] 注销 IPC 监听失败：', err && err.message ? err.message : err);
  }
}

// 注册具名监听：只接受来自进度窗口自身的 IPC
function registerIpcHandlers(options) {
  unregisterIpcHandlers();

  const build = (action) => (event) => {
    const win = progressWindow;
    if (!isUsable(win) || !event || event.sender !== win.webContents) {
      return;
    }
    if (typeof action !== 'function') {
      return;
    }
    try {
      action();
    } catch (err) {
      console.warn('[update-window] IPC 回调异常：', err && err.message ? err.message : err);
    }
  };

  const handlers = {
    cancel: build(options && options.onCancel),
    retry: build(options && options.onRetry),
    back: build(options && options.onBack)
  };

  ipcMain.on(CHANNEL_CANCEL, handlers.cancel);
  ipcMain.on(CHANNEL_RETRY, handlers.retry);
  ipcMain.on(CHANNEL_BACK, handlers.back);
  ipcHandlers = handlers;
}

// 仅允许加载本模块自己的本地页面
function isAllowedUrl(url) {
  return String(url || '').split('#')[0] === PAGE_URL;
}

function postToWindow(channel, payload) {
  const win = progressWindow;
  if (!isUsable(win)) {
    return;
  }
  const contents = win.webContents;
  if (!contents || contents.isDestroyed()) {
    return;
  }
  try {
    contents.send(channel, payload);
  } catch (err) {
    // 窗口正在销毁时忽略发送失败
  }
}

function createWindow(options) {
  const config = options || {};

  // 已有可用窗口则复用，不创建第二个
  if (isUsable(progressWindow)) {
    windowOptions = config;
    registerIpcHandlers(config);
    const win = progressWindow;
    try {
      if (!win.isVisible()) {
        win.show();
      }
      win.focus();
    } catch (err) {
      // 忽略聚焦失败
    }
    sendState({
      state: 'downloading',
      currentVersion: config.currentVersion,
      targetVersion: config.targetVersion
    });
    return win;
  }

  unregisterIpcHandlers();
  windowOptions = config;
  closingByProgram = false;
  lastStatePayload = null;

  let win;
  try {
    win = new BrowserWindow({
      width: 540,
      height: 260,
      show: false,
      center: true,
      resizable: false,
      minimizable: true,
      maximizable: false,
      fullscreenable: false,
      autoHideMenuBar: true,
      title: WINDOW_TITLE,
      icon: path.join(__dirname, 'favicon.ico'),
      backgroundColor: '#0f172a',
      webPreferences: {
        devTools: false,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: false,
        preload: PRELOAD_FILE
      }
    });
  } catch (err) {
    console.warn('[update-window] 创建进度窗口失败：', err && err.message ? err.message : err);
    windowOptions = null;
    return null;
  }

  progressWindow = win;
  win.setMenuBarVisibility(false);
  // 与主窗口一致：允许截屏和屏幕共享
  win.setContentProtection(false);
  // 主界面可能设置了界面缩放，进度窗口固定 100% 避免继承同一 origin 的缩放
  try {
    win.webContents.setZoomFactor(1);
  } catch (err) {
    // 忽略缩放设置失败
  }
  win.webContents.on('did-finish-load', () => {
    if (!isUsable(win)) {
      return;
    }
    try {
      win.webContents.setZoomFactor(1);
    } catch (err) {
      // 忽略缩放设置失败
    }
    // 页面就绪前推送的状态（例如下载立即失败）会被丢弃，这里补发最后一次状态，
    // 否则进度窗口会一直停在“正在下载”且没有重试按钮
    if (lastStatePayload) {
      postToWindow(CHANNEL_STATE, lastStatePayload);
    }
  });

  const contents = win.webContents;
  contents.on('context-menu', (event) => {
    event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => {
    if (isAllowedUrl(url)) {
      return;
    }
    event.preventDefault();
  });

  win.once('ready-to-show', () => {
    if (!isUsable(win)) {
      return;
    }
    win.show();
    // 下载可能在窗口显示前就已失败：此时必须保留失败态，不能无条件重置为“正在下载”，
    // 否则进度窗口会停在 0% 且没有重试按钮
    if (lastStatePayload) {
      postToWindow(CHANNEL_STATE, lastStatePayload);
      return;
    }
    const current = windowOptions || {};
    sendState({
      state: 'downloading',
      currentVersion: current.currentVersion,
      targetVersion: current.targetVersion
    });
  });

  win.on('closed', () => {
    const programmatic = closingByProgram;
    const handlers = windowOptions || {};
    closingByProgram = false;

    unregisterIpcHandlers();

    // 用户点标题栏关闭按钮：按取消下载处理
    if (!programmatic && typeof handlers.onCancel === 'function') {
      try {
        handlers.onCancel();
      } catch (err) {
        console.warn('[update-window] 取消回调异常：', err && err.message ? err.message : err);
      }
    }

    if (typeof handlers.onClosed === 'function') {
      try {
        handlers.onClosed();
      } catch (err) {
        console.warn('[update-window] 关闭回调异常：', err && err.message ? err.message : err);
      }
    }

    if (progressWindow === win) {
      progressWindow = null;
    }
    windowOptions = null;
    lastStatePayload = null;
  });

  registerIpcHandlers(config);

  try {
    const loading = win.loadFile(PAGE_FILE);
    if (loading && typeof loading.catch === 'function') {
      loading.catch((err) => {
        console.warn('[update-window] 加载进度页面失败：', err && err.message ? err.message : err);
      });
    }
  } catch (err) {
    console.warn('[update-window] 加载进度页面失败：', err && err.message ? err.message : err);
  }

  return win;
}

function sendProgress(payload) {
  postToWindow(CHANNEL_PROGRESS, payload || {});
}

function sendState(payload) {
  lastStatePayload = payload || {};
  postToWindow(CHANNEL_STATE, lastStatePayload);
}

// 任务栏进度：0..1 为进度，-1 为清除
function setTaskbarProgress(value) {
  const win = progressWindow;
  if (!isUsable(win)) {
    return;
  }
  try {
    win.setProgressBar(value);
  } catch (err) {
    // 忽略设置失败
  }
}

function closeWindow() {
  const win = progressWindow;
  if (!isUsable(win)) {
    progressWindow = null;
    unregisterIpcHandlers();
    return;
  }
  closingByProgram = true;
  progressWindow = null;
  unregisterIpcHandlers();
  try {
    win.close();
  } catch (err) {
    console.warn('[update-window] 关闭进度窗口失败：', err && err.message ? err.message : err);
  }
}

function isOpen() {
  return isUsable(progressWindow);
}

// 更新流程中由托盘「打开应用」调用：把进度窗口带到前台；窗口不可用时返回 false
function focusWindow() {
  const win = progressWindow;
  if (!isUsable(win)) {
    return false;
  }
  try {
    win.show();
    win.focus();
    return true;
  } catch (err) {
    console.warn('[update-window] 聚焦进度窗口失败：', err && err.message ? err.message : err);
    return false;
  }
}

module.exports = {
  createWindow,
  sendProgress,
  sendState,
  setTaskbarProgress,
  closeWindow,
  isOpen,
  focusWindow
};
