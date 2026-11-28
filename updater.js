const { app, net, dialog } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');

// 更新服务占位地址，真实地址由环境变量或 Worker 下发配置覆盖
const DEFAULT_UPDATE_SERVER = 'https://ks.cxdx.dpdns.org';

// 启动后延迟检测，避免与窗口创建、全屏置顶巡检抢占资源
const CHECK_DELAY_MS = 5000;
// 通道配置请求超时时间
const CONFIG_TIMEOUT_MS = 10000;

let scheduled = false;
let loggingRegistered = false;

// 解析更新服务器地址：环境变量优先，去掉末尾斜杠
function resolveServerUrl() {
  const raw = process.env.EXAM_UPDATE_SERVER || DEFAULT_UPDATE_SERVER;
  return String(raw).replace(/\/+$/, '');
}

// 开发态判定，与 main.js 的 isDefaultAppLaunch 保持一致（app.isPackaged 在该环境可能误报）
function isDevLaunch() {
  return Boolean(process.defaultApp);
}

// 归一化路径，便于做前缀比较
function normalizePath(value) {
  return String(value || '')
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase();
}

// 判断目标路径是否位于指定目录之下
function isUnderDirectory(targetPath, rootDir) {
  const root = normalizePath(rootDir);
  if (!root) {
    return false;
  }
  return targetPath === root || targetPath.startsWith(root + '\\');
}

// 安装通道识别：allusers / currentuser；免安装（zip 解压）运行返回 null
function resolveChannel() {
  if (isDevLaunch()) {
    return process.env.EXAM_UPDATE_CHANNEL || 'allusers';
  }

  const execPath = normalizePath(process.execPath);
  const programFilesRoots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']];
  for (const rootDir of programFilesRoots) {
    if (isUnderDirectory(execPath, rootDir)) {
      return 'allusers';
    }
  }

  const userPrograms = normalizePath(process.env.LOCALAPPDATA) + '\\programs';
  if (isUnderDirectory(execPath, userPrograms)) {
    return 'currentuser';
  }

  return null;
}

// 取版本号数字段，忽略预发布与构建后缀
function parseVersionParts(version) {
  const core = String(version || '')
    .trim()
    .split('-')[0]
    .split('+')[0];
  return core.split('.').map((part) => {
    const num = parseInt(part, 10);
    return Number.isFinite(num) ? num : 0;
  });
}

// 逐段比较版本号：返回 1 表示 a 更新，0 表示相同，-1 表示 a 更旧
function compareVersions(a, b) {
  const left = parseVersionParts(a);
  const right = parseVersionParts(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const l = left[i] || 0;
    const r = right[i] || 0;
    if (l > r) {
      return 1;
    }
    if (l < r) {
      return -1;
    }
  }
  return 0;
}

// 获取主窗口；已销毁或不存在时返回 null，调用方改为不带父窗口的对话框
function resolveParentWindow(getWindow) {
  if (typeof getWindow !== 'function') {
    return null;
  }
  try {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      return win;
    }
  } catch (err) {
    // 取窗口失败按无父窗口处理
  }
  return null;
}

// 统一弹窗入口：有父窗口时挂到父窗口上
function showMessageBox(parentWindow, options) {
  if (parentWindow) {
    return dialog.showMessageBox(parentWindow, options);
  }
  return dialog.showMessageBox(options);
}

// 拉取通道配置；超时、非 200、解析失败都静默返回 null（只记日志，不打扰考生）
async function fetchChannelConfig(server, channel) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG_TIMEOUT_MS);
  try {
    const response = await net.fetch(`${server}/config/${channel}`, {
      cache: 'no-store',
      signal: controller.signal
    });
    if (!response || response.status !== 200) {
      console.warn('[updater] 通道配置请求失败，状态码：', response && response.status);
      return null;
    }
    return await response.json();
  } catch (err) {
    console.warn('[updater] 通道配置请求异常：', err && err.message ? err.message : err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// 注册更新器日志，避免 error 事件无人处理后导致进程崩溃
function registerUpdaterLogging() {
  if (loggingRegistered) {
    return;
  }
  loggingRegistered = true;

  let lastLoggedProgress = -1;

  autoUpdater.on('error', (err) => {
    console.warn('[updater] 更新器异常：', err && err.message ? err.message : err);
  });

  autoUpdater.on('update-available', (info) => {
    console.log('[updater] 发现可用更新：v' + (info && info.version ? info.version : '未知'));
  });

  autoUpdater.on('download-progress', (progress) => {
    const percent = Math.floor((progress && progress.percent) || 0);
    // 每 10% 打印一次，避免日志刷屏
    if (percent >= lastLoggedProgress + 10) {
      lastLoggedProgress = percent;
      console.log('[updater] 下载进度：' + percent + '%');
    }
  });
}

// 下载并提示重启；任何异常都只弹错误框，保证应用继续可用
async function downloadAndPromptInstall(options) {
  const { parentWindow, remoteVersion, currentVersion, config, isDev, stopGuard } = options;

  try {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowPrerelease = false;
    if (isDev) {
      // 开发态读取项目根目录的 dev-app-update.yml
      autoUpdater.forceDevUpdateConfig = true;
      // Electron 45 开发态会误报 app.isPackaged，显式指向项目内的开发配置
      const devConfigPath = path.join(app.getAppPath(), 'dev-app-update.yml');
      if (fs.existsSync(devConfigPath)) {
        autoUpdater.updateConfigPath = devConfigPath;
      }
    }

    autoUpdater.setFeedURL({ provider: 'generic', url: config.feedUrl });

    const checkResult = await autoUpdater.checkForUpdates();
    const availableVersion = checkResult && checkResult.updateInfo ? checkResult.updateInfo.version : null;
    if (!availableVersion || compareVersions(availableVersion, currentVersion) <= 0) {
      await showMessageBox(parentWindow, {
        type: 'info',
        title: '未找到可用更新',
        message: '未找到可用更新',
        buttons: ['确定'],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      });
      return;
    }

    await autoUpdater.downloadUpdate();
  } catch (err) {
    const detail = err && err.message ? err.message : String(err);
    console.warn('[updater] 更新下载失败：', detail);
    await showMessageBox(parentWindow, {
      type: 'error',
      title: '更新失败',
      message: '更新下载失败，应用可继续使用',
      detail,
      buttons: ['确定'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    });
    return;
  }

  const restartChoice = await showMessageBox(parentWindow, {
    type: 'info',
    title: '更新已就绪',
    message: '更新已下载完成',
    detail: [
      `v${remoteVersion} 已下载完成`,
      `当前版本：v${currentVersion}`,
      '',
      '点击“立即重启”完成安装，点击“稍后”可在下次手动启动时再安装。'
    ].join('\n'),
    buttons: ['立即重启', '稍后'],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  });

  if (!restartChoice || restartChoice.response !== 0) {
    // 不自动安装：autoInstallOnAppQuit 已关闭，仅记录日志
    console.log('[updater] 用户选择稍后重启，本次不自动安装');
    return;
  }

  try {
    if (typeof stopGuard === 'function') {
      stopGuard();
    }
  } catch (err) {
    console.warn('[updater] 停止置顶巡检失败：', err && err.message ? err.message : err);
  }

  if (isDev) {
    console.log('[updater] 开发态不执行真实安装，跳过 quitAndInstall');
    return;
  }

  autoUpdater.quitAndInstall(true, true);
}

// 完整检测流程：拉配置 → 比版本 → 询问 → 下载 → 询问重启
async function runUpdateCheck(options) {
  const { getWindow, stopGuard } = options;
  const isDev = isDevLaunch();

  if (isDev && process.env.EXAM_UPDATE_FORCE_DEV !== '1') {
    return;
  }

  const channel = resolveChannel();
  if (!channel) {
    // 免安装运行不做自动更新，静默跳过
    return;
  }

  const server = resolveServerUrl();
  const config = await fetchChannelConfig(server, channel);
  if (!config || !config.version) {
    return;
  }

  const remoteVersion = String(config.version).trim();
  const currentVersion = app.getVersion();
  if (compareVersions(remoteVersion, currentVersion) <= 0) {
    return;
  }

  const parentWindow = resolveParentWindow(getWindow);
  const detailLines = [`当前版本：v${currentVersion}`, `最新版本：v${remoteVersion}`];
  if (config.notes) {
    detailLines.push('', String(config.notes));
  }

  const choice = await showMessageBox(parentWindow, {
    type: 'info',
    title: '发现新版本',
    message: '发现新版本 v' + remoteVersion,
    detail: detailLines.join('\n'),
    buttons: ['立即更新', '稍后'],
    defaultId: 0,
    cancelId: 1,
    noLink: true
  });

  if (!choice || choice.response !== 0) {
    // 选择“稍后”：本次启动不再提示
    console.log('[updater] 用户选择稍后更新');
    return;
  }

  await downloadAndPromptInstall({
    parentWindow,
    remoteVersion,
    currentVersion,
    config,
    isDev,
    stopGuard
  });
}

// 对外入口：每个进程只调度一次，延迟执行且不阻塞窗口
function scheduleUpdateCheck(options) {
  if (scheduled) {
    return;
  }
  scheduled = true;

  registerUpdaterLogging();

  setTimeout(() => {
    runUpdateCheck(options || {}).catch((err) => {
      console.warn('[updater] 检查更新出现未预期异常：', err && err.message ? err.message : err);
    });
  }, CHECK_DELAY_MS);
}

module.exports = { scheduleUpdateCheck };
