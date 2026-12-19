const { app, net, dialog } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');
const updateWindow = require('./update-window');

// 更新服务占位地址，真实地址由环境变量或 Worker 下发配置覆盖
const DEFAULT_UPDATE_SERVER = 'https://ks.cxdx.dpdns.org';

// 启动后延迟检测，避免与窗口创建、托盘初始化抢占资源
const CHECK_DELAY_MS = 5000;
// 更新配置请求超时时间
const CONFIG_TIMEOUT_MS = 10000;

let scheduled = false;
let loggingRegistered = false;
// 最近一次更新检查结果，供考前自检读取（只读展示，不触发检查）
let lastCheckResult = null;

function getUpdateStatus() {
  return {
    currentVersion: app.getVersion(),
    lastCheck: lastCheckResult ? { ...lastCheckResult } : null
  };
}

// 解析更新服务器地址：环境变量优先，去掉末尾斜杠
function resolveServerUrl() {
  const raw = process.env.EXAM_UPDATE_SERVER || DEFAULT_UPDATE_SERVER;
  return String(raw).replace(/\/+$/, '');
}

// 开发态判定，与 main.js 的 isDefaultAppLaunch 保持一致（app.isPackaged 在该环境可能误报）
function isDevLaunch() {
  return Boolean(process.defaultApp);
}

// 安装版判定：NSIS 会在安装根目录放 Uninstall *.exe，免安装 zip 版没有该文件。
// 不能用安装目录判断，因为 2.1.3 起允许用户自定义安装目录；
// 也不能写死中文名，electron-builder 可能把产物文件名转成 ASCII。
function isInstalledBuild() {
  if (isDevLaunch()) {
    return true;
  }

  try {
    const installDir = path.dirname(process.execPath);
    return fs.readdirSync(installDir).some((name) => {
      const lower = name.toLowerCase();
      return lower.startsWith('uninstall ') && lower.endsWith('.exe');
    });
  } catch (err) {
    return false;
  }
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

// 归一化主进程注入的回调；缺失或类型不对时降级为空实现，不抛异常
function normalizeOptions(options) {
  const source = options || {};
  const pick = (name) => (typeof source[name] === 'function' ? source[name] : null);
  return {
    isBlocked: pick('isBlocked'),
    getWindow: pick('getWindow'),
    hideMainWindow: pick('hideMainWindow'),
    restoreMainWindow: pick('restoreMainWindow'),
    setUpdateFlowActive: pick('setUpdateFlowActive'),
    notifyAvailable: pick('notifyAvailable'),
    playUpdateDoneSound: pick('playUpdateDoneSound'),
    getUpdateCheckMode: pick('getUpdateCheckMode'),
    autoDownload: pick('autoDownload'),
    autoInstallOnQuit: pick('autoInstallOnQuit'),
    recordAudit: pick('recordAudit'),
    recordLog: pick('recordLog')
  };
}

// 写入更新日志（设置页「更新与启动日志」面板读取）；写入失败不影响更新流程
function logUpdate(actions, event, level, message, detail) {
  if (!actions || typeof actions.recordLog !== 'function') {
    return;
  }
  try {
    actions.recordLog(event, { level, message, detail: detail || {} });
  } catch (err) {
    // 日志写入失败忽略
  }
}

// 考试中或更新流程中：本次检查跳过；回调异常按未阻塞处理，避免卡死更新入口
function isUpdateBlocked(options) {
  if (!options.isBlocked) {
    return false;
  }
  try {
    return Boolean(options.isBlocked());
  } catch (err) {
    console.warn('[updater] 读取更新阻塞状态失败：', errorMessage(err));
    return false;
  }
}

// 取主界面窗口；已销毁或不存在时返回 null，调用方改为不带父窗口的对话框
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

// 错误原因文本，供日志与失败态提示复用
function errorMessage(err) {
  if (!err) {
    return '未知错误';
  }
  return err && err.message ? String(err.message) : String(err);
}

// 统一定时等待，用于让界面把 100% 显示出来
function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

// 拉取更新配置；超时、非 200、解析失败都静默返回 null（只记日志，不打扰用户）
async function fetchUpdateConfig(server) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG_TIMEOUT_MS);
  try {
    const response = await net.fetch(`${server}/config`, {
      cache: 'no-store',
      signal: controller.signal
    });
    if (!response || response.status !== 200) {
      console.warn('[updater] 更新配置请求失败，状态码：', response && response.status);
      return null;
    }
    return await response.json();
  } catch (err) {
    console.warn('[updater] 更新配置请求异常：', err && err.message ? err.message : err);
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

// 配置更新器：关闭自动下载与退出时自动安装，开发态读取项目根目录的开发配置
function configureAutoUpdater(config, isDev) {
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = false;

  if (!isDev) {
    // 用户可能改过安装目录，更新时显式传回当前目录，避免静默安装回默认路径
    autoUpdater.installDirectory = path.dirname(process.execPath);
  }

  if (isDev) {
    autoUpdater.forceDevUpdateConfig = true;
    // Electron 45 开发态会误报 app.isPackaged，显式指向项目内的开发配置
    const devConfigPath = path.join(app.getAppPath(), 'dev-app-update.yml');
    if (fs.existsSync(devConfigPath)) {
      autoUpdater.updateConfigPath = devConfigPath;
    }
  }

  autoUpdater.setFeedURL({ provider: 'generic', url: config.feedUrl });
}

// 创建下载取消令牌（与 electron-updater 共用同一份 builder-util-runtime）
function createCancellationToken() {
  const { CancellationToken } = require('builder-util-runtime');
  return new CancellationToken();
}

// 识别「用户取消」导致的失败，避免把主动取消显示成下载错误
function isCancellationError(err) {
  if (!err) {
    return false;
  }
  const name = String(err.name || '');
  const message = String(err.message || '');
  return name === 'CancellationError' || /cancell?ed/i.test(name) || /cancell?ed/i.test(message);
}

// 下载并提示重启：先建进度窗口，再隐藏主界面，最后在独立窗口中展示下载进度
async function downloadAndPromptInstall(params) {
  const source = params || {};
  const actions = source.actions || {};
  const config = source.config || {};
  const isDev = Boolean(source.isDev);
  const remoteVersion = String(source.remoteVersion || '');
  const currentVersion = String(source.currentVersion || '');

  try {
    // 1. 配置更新器
    configureAutoUpdater(config, isDev);

    // 2. 下载前再确认一次版本，主界面此时仍未隐藏
    const checkResult = await autoUpdater.checkForUpdates();
    const availableVersion = checkResult && checkResult.updateInfo ? checkResult.updateInfo.version : null;
    if (!availableVersion || compareVersions(availableVersion, currentVersion) <= 0) {
      logUpdate(actions, 'download-aborted', 'warn', '下载前复核版本未发现可用更新', {
        currentVersion,
        targetVersion: remoteVersion
      });
      await showMessageBox(resolveParentWindow(actions.getWindow), {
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
  } catch (err) {
    const detail = errorMessage(err);
    console.warn('[updater] 检查更新失败：', detail);
    logUpdate(actions, 'download-failed', 'error', '下载前检查更新失败：' + detail, {
      currentVersion,
      targetVersion: remoteVersion
    });
    await showMessageBox(resolveParentWindow(actions.getWindow), {
      type: 'error',
      title: '更新失败',
      message: '检查更新失败，应用可继续使用',
      detail,
      buttons: ['确定'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    });
    return;
  }

  // 单轮下载会话状态：finishing 保证取消 / 失败 / 完成只处理一次
  const session = {
    token: null,
    cancelled: false,
    finishing: false,
    onProgress: null
  };

  // 是否已返回主界面，避免重复恢复窗口或重复放开退出抑制
  let returnedToMain = false;

  // 唯一返回主界面入口：先清任务栏进度并关进度窗口，再恢复主界面，最后结束更新流程
  async function returnToMain() {
    if (returnedToMain) {
      return;
    }
    returnedToMain = true;

    try {
      updateWindow.setTaskbarProgress(-1);
    } catch (err) {
      console.warn('[updater] 清除任务栏进度失败：', errorMessage(err));
    }

    try {
      updateWindow.closeWindow();
    } catch (err) {
      console.warn('[updater] 关闭下载窗口失败：', errorMessage(err));
    }

    try {
      if (actions.restoreMainWindow) {
        await Promise.resolve(actions.restoreMainWindow());
      }
    } catch (err) {
      // 恢复失败不影响更新结果，仅记录日志
      console.warn('[updater] 恢复主界面失败：', errorMessage(err));
    }

    try {
      if (actions.setUpdateFlowActive) {
        actions.setUpdateFlowActive(false);
      }
    } catch (err) {
      console.warn('[updater] 结束更新流程失败：', errorMessage(err));
    }
  }

  // 取消订阅下载进度，避免多轮重试后监听器叠加
  function detachProgressListener() {
    const listener = session.onProgress;
    session.onProgress = null;
    if (!listener) {
      return;
    }
    try {
      autoUpdater.removeListener('download-progress', listener);
    } catch (err) {
      console.warn('[updater] 移除下载进度监听失败：', errorMessage(err));
    }
  }

  // 订阅下载进度：实时推送到进度窗口并同步任务栏进度
  function attachProgressListener() {
    detachProgressListener();
    const listener = (progress) => {
      const data = progress || {};
      const rawPercent = Number(data.percent);
      const percent = Number.isFinite(rawPercent) ? Math.min(100, Math.max(0, rawPercent)) : 0;
      try {
        updateWindow.sendProgress({
          percent,
          transferred: data.transferred,
          total: data.total,
          bytesPerSecond: data.bytesPerSecond
        });
        updateWindow.setTaskbarProgress(percent / 100);
      } catch (err) {
        console.warn('[updater] 推送下载进度失败：', errorMessage(err));
      }
    };
    session.onProgress = listener;
    autoUpdater.on('download-progress', listener);
  }

  // 下载成功后的二次确认：立即重启 / 稍后
  async function promptRestart() {
    if (returnedToMain) {
      return;
    }

    let autoInstallOnQuit = false;
    try {
      if (actions.autoInstallOnQuit) {
        autoInstallOnQuit = Boolean(actions.autoInstallOnQuit());
      }
    } catch (err) {
      console.warn('[updater] 读取退出时自动安装设置失败：', errorMessage(err));
    }

    let response = 1;
    try {
      const choice = await showMessageBox(null, {
        type: 'info',
        title: '更新已就绪',
        message: '更新已下载完成',
        detail: [
          `v${remoteVersion} 已下载完成`,
          `当前版本：v${currentVersion}`,
          '',
          autoInstallOnQuit && !isDev
            ? '点击“立即重启”完成安装；点击“稍后”返回主界面，退出应用时将自动安装更新。'
            : '点击“立即重启”完成安装，点击“稍后”返回主界面，稍后再安装。'
        ].join('\n'),
        buttons: ['立即重启', '稍后'],
        defaultId: 0,
        cancelId: 1,
        noLink: true
      });
      response = choice && typeof choice.response === 'number' ? choice.response : 1;
    } catch (err) {
      console.warn('[updater] 显示重启确认框失败：', errorMessage(err));
      response = 1;
    }

    if (response !== 0) {
      if (autoInstallOnQuit && !isDev) {
        try {
          autoUpdater.autoInstallOnAppQuit = true;
          // electron-updater 只在下载完成时按「当时」的 autoInstallOnAppQuit 注册退出安装钩子，
          // 而下载期间该开关固定为关闭（见 configureAutoUpdater），因此这里必须显式补注册，
          // 否则用户选择「稍后」后退出应用不会安装已下载的更新
          if (typeof autoUpdater.addQuitHandler === 'function') {
            autoUpdater.addQuitHandler();
          }
        } catch (err) {
          console.warn('[updater] 开启退出时自动安装失败：', errorMessage(err));
        }
        console.log('[updater] 用户选择稍后重启，退出应用时将自动安装更新');
        logUpdate(actions, 'install-on-quit-armed', 'info', `已设为退出应用时自动安装 v${remoteVersion}`, {
          version: remoteVersion
        });
        try {
          if (actions.recordAudit) {
            actions.recordAudit('update-auto-install-on-quit', { version: remoteVersion });
          }
        } catch (err) {
          // 审计失败忽略
        }
      } else {
        // 保持 autoInstallOnAppQuit 关闭，仅返回主界面
        console.log('[updater] 用户选择稍后重启，本次不自动安装');
        logUpdate(actions, 'install-later', 'info', `已选择稍后安装 v${remoteVersion}`, {
          version: remoteVersion
        });
      }
      await returnToMain();
      return;
    }

    // 立即重启安装：以 quitAndInstall 为准，关闭退出时自动安装标记
    try {
      autoUpdater.autoInstallOnAppQuit = false;
    } catch (err) {
      // 忽略
    }

    // 进入安装：更新流程保持激活，避免安装前因窗口全关而退出
    if (isDev) {
      // 开发态不执行真实安装，直接回到主界面，避免无窗口驻留
      console.log('[updater] 开发态不执行真实安装，返回主界面');
      logUpdate(actions, 'install-skipped', 'warn', '开发态不执行真实安装，已返回主界面', {
        version: remoteVersion
      });
      await returnToMain();
      return;
    }

    // 看门狗：安装器正常启动时进程会立即退出，定时器随之消失；
    // 若调用返回但进程未退出，则兜底恢复主界面，避免更新流程永久锁死考试入口
    const installWatchdog = setTimeout(() => {
      console.warn('[updater] 安装启动超时，恢复主界面');
      logUpdate(actions, 'install-timeout', 'error', '安装启动超时，已恢复主界面', {
        version: remoteVersion
      });
      returnToMain().catch((err) => {
        console.warn('[updater] 安装超时后恢复主界面失败：', errorMessage(err));
      });
    }, 30000);

    logUpdate(actions, 'install-start', 'info', `正在退出并安装 v${remoteVersion}`, {
      version: remoteVersion
    });

    try {
      autoUpdater.quitAndInstall(true, true);
    } catch (err) {
      clearTimeout(installWatchdog);
      const detail = errorMessage(err);
      console.warn('[updater] 调用安装失败：', detail);
      logUpdate(actions, 'install-failed', 'error', '调用安装失败：' + detail, {
        version: remoteVersion
      });
      await returnToMain();
    }
  }

  // 执行一次下载会话（首次下载与重试共用）
  async function runDownloadSession(isRetry) {
    session.cancelled = false;
    session.finishing = false;
    session.token = createCancellationToken();
    const token = session.token;

    logUpdate(
      actions,
      'download-start',
      'info',
      (isRetry ? '重新开始下载 v' : '开始下载 v') + remoteVersion,
      { currentVersion, targetVersion: remoteVersion, retry: isRetry === true }
    );

    attachProgressListener();

    let failure = null;
    try {
      await autoUpdater.downloadUpdate(token);
    } catch (err) {
      failure = err;
    } finally {
      detachProgressListener();
    }

    // 主动取消：静默处理，界面已由取消入口切回主界面
    if (session.cancelled || isCancellationError(failure)) {
      console.log('[updater] 更新下载已取消');
      logUpdate(actions, 'download-cancelled', 'info', `已取消下载 v${remoteVersion}`, {
        targetVersion: remoteVersion
      });
      return;
    }

    if (failure) {
      if (session.finishing) {
        return;
      }
      session.finishing = true;
      const detail = errorMessage(failure);
      console.warn('[updater] 更新下载失败：', detail);
      logUpdate(actions, 'download-failed', 'error', '更新下载失败：' + detail, {
        targetVersion: remoteVersion
      });
      updateWindow.setTaskbarProgress(-1);
      // 不关闭进度窗口，等待用户点「重试下载」或「返回主界面」
      updateWindow.sendState({
        state: 'failed',
        currentVersion,
        targetVersion: remoteVersion,
        message: detail
      });
      return;
    }

    if (session.finishing) {
      return;
    }
    session.finishing = true;

    console.log('[updater] 更新下载完成：v' + remoteVersion);
    logUpdate(actions, 'download-done', 'success', `v${remoteVersion} 下载完成`, {
      currentVersion,
      targetVersion: remoteVersion
    });
    updateWindow.setTaskbarProgress(1);
    // 下载完成提示音由主进程按用户偏好决定是否播放
    try {
      if (actions.playUpdateDoneSound) {
        actions.playUpdateDoneSound();
      }
    } catch (err) {
      console.warn('[updater] 播放更新完成提示音失败：', errorMessage(err));
    }
    updateWindow.sendState({
      state: 'done',
      currentVersion,
      targetVersion: remoteVersion
    });

    // 留出时间让界面显示 100%
    await delay(600);
    if (returnedToMain) {
      return;
    }
    updateWindow.closeWindow();
    await promptRestart();
  }

  // 取消下载：点「取消下载」或用户关闭进度窗口
  function handleCancel() {
    if (session.cancelled) {
      return;
    }
    session.cancelled = true;

    try {
      if (session.token) {
        session.token.cancel();
      }
    } catch (err) {
      console.warn('[updater] 取消下载失败：', errorMessage(err));
    }

    returnToMain().catch((err) => {
      console.warn('[updater] 取消后恢复主界面失败：', errorMessage(err));
    });
  }

  // 重试下载：重置状态后复用同一个下载会话
  function handleRetry() {
    if (returnedToMain || !updateWindow.isOpen()) {
      return;
    }

    session.cancelled = false;
    session.finishing = false;
    updateWindow.setTaskbarProgress(0);
    updateWindow.sendState({
      state: 'downloading',
      currentVersion,
      targetVersion: remoteVersion
    });

    logUpdate(actions, 'download-retry', 'info', `准备重试下载 v${remoteVersion}`, {
      targetVersion: remoteVersion
    });

    runDownloadSession(true).catch((err) => {
      console.warn('[updater] 重试下载出现未预期异常：', errorMessage(err));
    });
  }

  // 3. 先创建独立进度窗口；创建失败时只弹错误，不动主界面
  const progressWin = updateWindow.createWindow({
    currentVersion,
    targetVersion: remoteVersion,
    onCancel: handleCancel,
    onRetry: handleRetry,
    onBack: () => {
      returnToMain().catch((err) => {
        console.warn('[updater] 返回主界面失败：', errorMessage(err));
      });
    },
    onClosed: () => {
      console.log('[updater] 下载窗口已关闭');
    }
  });

  if (!progressWin) {
    logUpdate(actions, 'download-failed', 'error', '无法创建下载窗口，已取消本次更新', {
      targetVersion: remoteVersion
    });
    await showMessageBox(resolveParentWindow(actions.getWindow), {
      type: 'error',
      title: '更新失败',
      message: '无法创建下载窗口，应用可继续使用',
      detail: '请关闭其他占用窗口后重启应用再试，或联系管理员。',
      buttons: ['确定'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    });
    return;
  }

  // 4. 进入更新流程：标记更新中 → 隐藏主界面
  try {
    if (actions.setUpdateFlowActive) {
      actions.setUpdateFlowActive(true);
    }
  } catch (err) {
    console.warn('[updater] 标记更新流程失败：', errorMessage(err));
  }

  try {
    if (actions.hideMainWindow) {
      // 兼容同步/异步两种实现
      await Promise.resolve(actions.hideMainWindow());
    }
  } catch (err) {
    console.warn('[updater] 隐藏主界面失败：', errorMessage(err));
  }

  // 5. 开始下载
  try {
    await runDownloadSession(false);
  } catch (err) {
    const detail = errorMessage(err);
    console.warn('[updater] 下载会话异常：', detail);
    if (!session.cancelled) {
      session.finishing = true;
      logUpdate(actions, 'download-failed', 'error', '下载会话异常：' + detail, {
        targetVersion: remoteVersion
      });
      updateWindow.setTaskbarProgress(-1);
      updateWindow.sendState({
        state: 'failed',
        currentVersion,
        targetVersion: remoteVersion,
        message: detail
      });
    }
  }
}

// 完整检测流程：阻塞判定 → 安装版判定 → 拉配置 → 比版本 → 询问 → 交给下载流程
// 返回结果对象，自动检查时调用方丢弃返回值即等于静默处理
async function runCheck(rawOptions) {
  try {
    const result = await runCheckInner(rawOptions);
    lastCheckResult = {
      status: result && result.status ? result.status : 'unknown',
      remoteVersion: result && result.remoteVersion ? result.remoteVersion : '',
      message: result && result.message ? result.message : '',
      at: Date.now()
    };
    return result;
  } catch (err) {
    lastCheckResult = {
      status: 'error',
      remoteVersion: '',
      message: errorMessage(err),
      at: Date.now()
    };
    throw err;
  }
}

async function runCheckInner(rawOptions) {
  const actions = normalizeOptions(rawOptions);
  // manual：设置页手动检测；auto：启动后自动检测
  const trigger = rawOptions && typeof rawOptions.autoCheckMode === 'string' && rawOptions.autoCheckMode
    ? 'auto'
    : 'manual';

  if (isUpdateBlocked(actions)) {
    console.log('[updater] 考试中或更新流程中，跳过本次检查');
    logUpdate(actions, 'check-blocked', 'warn', '本次更新检查已跳过：正在考试或更新中', { trigger });
    return { status: 'blocked', message: '考试进行中，暂不能检查更新' };
  }

  const isDev = isDevLaunch();
  if (isDev && process.env.EXAM_UPDATE_FORCE_DEV !== '1') {
    console.log('[updater] 开发态不检查更新');
    logUpdate(actions, 'check-skipped', 'info', '已跳过更新检查：开发态不检查更新', { trigger });
    return { status: 'dev-skipped', message: '开发态不检查更新' };
  }

  if (!isInstalledBuild()) {
    console.log('[updater] 免安装版不支持自动更新');
    logUpdate(actions, 'check-skipped', 'warn', '已跳过更新检查：免安装版不支持自动更新', { trigger });
    return { status: 'unsupported', message: '免安装版不支持自动更新，请下载安装包更新' };
  }

  const server = resolveServerUrl();
  const config = await fetchUpdateConfig(server);
  if (!config || !config.version) {
    logUpdate(
      actions,
      'check-failed',
      'error',
      `检查更新失败：无法获取更新配置（${server}），请检查网络、代理或更新服务状态`,
      { trigger, server }
    );
    return { status: 'error', message: '检查更新失败，请稍后重试' };
  }

  config.feedUrl = String(config.feedUrl || `${server}/update`).replace(/\/+$/, '');
  const remoteVersion = String(config.version).trim();
  const currentVersion = app.getVersion();
  if (compareVersions(remoteVersion, currentVersion) <= 0) {
    logUpdate(actions, 'check-latest', 'success', `已是最新版本 v${remoteVersion}`, {
      trigger,
      currentVersion,
      remoteVersion
    });
    return { status: 'latest', currentVersion, remoteVersion };
  }

  // 拉配置期间可能已进入考试或更新流程：此时不弹任何更新提示
  if (isUpdateBlocked(actions)) {
    console.log('[updater] 检查期间进入考试或更新流程，放弃本次提示');
    logUpdate(actions, 'check-blocked', 'warn', '本次更新检查已跳过：检查期间进入考试或更新流程', {
      trigger
    });
    return { status: 'blocked', message: '考试进行中，暂不能检查更新' };
  }

  const detailLines = [`当前版本：v${currentVersion}`, `最新版本：v${remoteVersion}`];
  if (config.notes) {
    detailLines.push('', String(config.notes));
  }

  // 启动自动检测：仅通知模式不弹模态框，只发系统通知并提示设置页
  const autoCheckMode = rawOptions && typeof rawOptions.autoCheckMode === 'string'
    ? rawOptions.autoCheckMode
    : '';
  if (autoCheckMode === 'manual') {
    console.log('[updater] 已关闭启动自动检测');
    logUpdate(actions, 'check-skipped', 'info', '已跳过启动自动检查：当前为仅手动模式', { trigger });
    return { status: 'skipped', message: '已关闭启动自动检测' };
  }
  if (autoCheckMode === 'notify') {
    logUpdate(actions, 'check-available', 'success', `发现新版本 v${remoteVersion}（仅通知）`, {
      trigger,
      currentVersion,
      remoteVersion
    });
    try {
      if (actions.notifyAvailable) {
        actions.notifyAvailable({ version: remoteVersion });
      }
    } catch (err) {
      console.warn('[updater] 发送更新通知失败：', errorMessage(err));
    }
    return { status: 'available', currentVersion, remoteVersion, notified: true };
  }

  // 自动检测模式 + 已开启自动下载：跳过确认框，直接进入下载流程
  if (autoCheckMode === 'auto') {
    let autoDownload = false;
    try {
      if (actions.autoDownload) {
        autoDownload = Boolean(actions.autoDownload());
      }
    } catch (err) {
      console.warn('[updater] 读取自动下载设置失败：', errorMessage(err));
    }
    if (autoDownload) {
      logUpdate(actions, 'check-available', 'success', `发现新版本 v${remoteVersion}，开始自动下载`, {
        trigger,
        currentVersion,
        remoteVersion
      });
      downloadAndPromptInstall({
        actions,
        remoteVersion,
        currentVersion,
        config,
        isDev
      }).catch((err) => {
        console.warn('[updater] 自动下载更新出现未预期异常：', errorMessage(err));
      });
      return { status: 'available', currentVersion, remoteVersion, downloading: true };
    }
  }

  let choice = null;
  try {
    choice = await showMessageBox(resolveParentWindow(actions.getWindow), {
      type: 'info',
      title: '发现新版本',
      message: '发现新版本 v' + remoteVersion,
      detail: detailLines.join('\n'),
      buttons: ['立即更新', '稍后'],
      defaultId: 0,
      cancelId: 1,
      noLink: true
    });
  } catch (err) {
    console.warn('[updater] 显示更新确认框失败：', errorMessage(err));
    choice = null;
  }

  if (!choice || choice.response !== 0) {
    // 选择“稍后”：本次不再提示
    console.log('[updater] 用户选择稍后更新');
    logUpdate(actions, 'check-available', 'info', `发现新版本 v${remoteVersion}，已选择稍后更新`, {
      trigger,
      currentVersion,
      remoteVersion
    });
    return { status: 'available', currentVersion, remoteVersion, declined: true };
  }

  logUpdate(actions, 'check-available', 'success', `发现新版本 v${remoteVersion}，开始下载`, {
    trigger,
    currentVersion,
    remoteVersion
  });

  // 立即更新：不 await 整个下载流程，先返回结果让调用方恢复界面
  downloadAndPromptInstall({
    actions,
    remoteVersion,
    currentVersion,
    config,
    isDev
  }).catch((err) => {
    console.warn('[updater] 下载流程出现未预期异常：', errorMessage(err));
  });

  return { status: 'available', currentVersion, remoteVersion, downloading: true };
}

// 启动自动检查：每个进程只调度一次，延迟执行且不阻塞主界面
function scheduleUpdateCheck(options) {
  if (scheduled) {
    return;
  }
  scheduled = true;

  registerUpdaterLogging();

  setTimeout(() => {
    // 延迟期间用户可能已关闭自动检测：触发时按当前设置再判断一次
    const actions = normalizeOptions(options);
    let mode = 'auto';
    try {
      if (actions.getUpdateCheckMode) {
        mode = String(actions.getUpdateCheckMode() || 'auto');
      }
    } catch (err) {
      console.warn('[updater] 读取更新检测方式失败：', errorMessage(err));
    }
    if (mode === 'manual') {
      console.log('[updater] 已关闭启动自动检测，跳过本次检查');
      logUpdate(actions, 'check-skipped', 'info', '已跳过启动自动检查：当前为仅手动模式', {
        trigger: 'auto'
      });
      // 本次未执行检查，放开标记以便稍后切回自动模式时还能调度
      scheduled = false;
      return;
    }

    const merged = { ...(options || {}), autoCheckMode: mode };
    runCheck(merged)
      .then((result) => {
        // 考试或彩排期间跳过自动检查后放开标记，结束返回主界面时可重新调度
        if (result && result.status === 'blocked') {
          scheduled = false;
        }
      })
      .catch((err) => {
        console.warn('[updater] 检查更新出现未预期异常：', errorMessage(err));
      });
  }, CHECK_DELAY_MS);
}

// 设置页手动检测：始终返回结果对象，不等待下载完成
async function checkForUpdatesNow(options) {
  registerUpdaterLogging();

  try {
    return await runCheck(options);
  } catch (err) {
    const detail = errorMessage(err);
    console.warn('[updater] 手动检查更新出现未预期异常：', detail);
    logUpdate(normalizeOptions(options), 'check-failed', 'error', '检查更新出现未预期异常：' + detail, {
      trigger: 'manual'
    });
    return { status: 'error', message: '检查更新失败，请稍后重试' };
  }
}

module.exports = { scheduleUpdateCheck, checkForUpdatesNow, getUpdateStatus };
