'use strict';

// 考前自检：只读检查运行环境与考试站点状态，不自动修复、不修改任何设置。
// 远程控制 / 远程桌面为硬阻断项，其余问题仅提示警告。

const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { checkUrlReachable, describeNetworkError } = require('./net-diagnostics');

const CLOCK_SKEW_LIMIT_MS = 5 * 60 * 1000;
const TIME_CHECK_TIMEOUT_MS = 8000;

const REMOTE_PATTERNS = [
  { label: 'TeamViewer', test: /^(teamviewer|tv_w32|tv_x64)/ },
  { label: 'AnyDesk', test: /^anydesk/ },
  { label: 'ToDesk', test: /^todesk/ },
  { label: '向日葵远程控制', test: /^(sunlogin|awesun)/ },
  { label: 'RustDesk', test: /^rustdesk/ },
  { label: 'VNC', test: /^(winvnc|vncserver|tvnserver|uvnc|vncviewer|tigervnc|rvnc|vncmanager)/ },
  { label: '远程桌面连接', test: /^(mstsc|msrdc|msra)$/ },
  { label: 'Chrome 远程桌面', test: /^(remoting_host|remoting_desktop|chromoting)/ },
  { label: 'Parsec', test: /^parsec/ },
  { label: 'Splashtop', test: /^(splashtop|srservice|srserver|srapp|srau)/ },
  { label: 'Radmin', test: /^(radmin|rserver3|rvcontrol)/ },
  { label: 'Ammyy Admin', test: /^(ammyy|aa_v3)/ },
  { label: 'LogMeIn', test: /^(lmi|logmein)/ },
  { label: 'GoToMyPC', test: /^(g2m|gotomypc)/ },
  { label: 'Zoho Assist', test: /^(zaservice|za_access|zohoassist)/ },
  { label: 'ScreenConnect', test: /^(screenconnect|connectwise)/ },
  { label: 'NoMachine', test: /^(nomachine|nxserver|nxnode|nxplayer)/ },
  { label: 'AnyViewer', test: /^anyviewer/ },
  { label: 'Iperius Remote', test: /^iperiusremote/ },
  { label: 'Remote Utilities', test: /^(rutserv|remoteutilities)/ },
  { label: 'AirDroid', test: /^airdroid/ }
];

const MIRROR_PATTERNS = [
  { label: '乐播投屏', test: /^(lebo|lebolive|lebomirror)/ },
  { label: '希沃传屏', test: /^(seewo|seewocast|seewolink)/ },
  { label: 'AirServer', test: /^airserver/ },
  { label: '傲软投屏', test: /^(apowermirror|apower)/ },
  { label: '幕享', test: /^letsview/ },
  { label: 'Reflector', test: /^reflector/ },
  { label: 'scrcpy', test: /^scrcpy/ },
  { label: 'Vysor', test: /^vysor/ },
  { label: '华为多屏协同', test: /^(hwmultiscreen|multidevicecollaboration|pcmanager)/ },
  { label: 'Dell Mobile Connect', test: /^(dellmobileconnect|mobileconnect)/ },
  { label: 'Samsung Flow', test: /^(samsungflow|flowserver)/ },
  { label: 'Intel Unison', test: /^unison/ },
  { label: '爱思投屏', test: /^(airescreen|i4tools)/ }
];

function normalizeProcessName(raw) {
  let name = typeof raw === 'string' ? raw.trim() : '';
  if (!name) {
    return '';
  }
  // 去掉可能附带的路径、引号与 .exe 后缀
  name = name.replace(/^"+|"+$/g, '');
  const base = path.basename(name.replace(/\\/g, '/'));
  return base.replace(/\.exe$/i, '').toLowerCase();
}

function classifyProcesses(processNames) {
  const list = Array.isArray(processNames) ? processNames : [];
  const seen = new Set();
  const remote = [];
  const mirror = [];

  for (const raw of list) {
    const name = normalizeProcessName(raw);
    if (!name || seen.has(name)) {
      continue;
    }
    seen.add(name);
    const remoteRule = REMOTE_PATTERNS.find((rule) => rule.test.test(name));
    if (remoteRule) {
      remote.push({ process: raw, label: remoteRule.label });
      continue;
    }
    const mirrorRule = MIRROR_PATTERNS.find((rule) => rule.test.test(name));
    if (mirrorRule) {
      mirror.push({ process: raw, label: mirrorRule.label });
    }
  }

  return { remote, mirror };
}

function listProcessNames() {
  try {
    if (process.platform === 'win32') {
      const result = spawnSync('tasklist.exe', ['/FO', 'CSV', '/NH'], {
        windowsHide: true,
        timeout: 5000,
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024
      });
      if (result.error || typeof result.stdout !== 'string') {
        return [];
      }
      const names = [];
      for (const line of result.stdout.split(/\r?\n/)) {
        const match = line.match(/^\s*"([^"]+)"/);
        if (match) {
          names.push(match[1]);
        }
      }
      return names;
    }

    const result = spawnSync('ps', ['-eo', 'comm='], {
      timeout: 5000,
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024
    });
    if (result.error || typeof result.stdout !== 'string') {
      return [];
    }
    return result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch (err) {
    return [];
  }
}

function detectRemoteSession(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const platform = opts.platform || process.platform;
  if (platform !== 'win32') {
    return '';
  }
  const env = opts.env || process.env;
  const sessionName = String(env.SESSIONNAME || '').trim();
  if (/^RDP-/i.test(sessionName)) {
    return `远程桌面会话（${sessionName}）`;
  }
  if (String(env.CLIENTNAME || '').trim()) {
    return '远程桌面会话';
  }
  return '';
}

function describeWindows(system) {
  const info = system && typeof system === 'object' ? system : {};
  const platform = info.platform || process.platform;
  const arch = info.arch || process.arch;
  const release = String(info.release || os.release());

  if (platform !== 'win32') {
    return {
      status: 'warn',
      message: `当前系统为 ${platform} ${arch}（${release}），仅支持 Windows 10/11 x64`
    };
  }

  const parts = release.split('.').map((part) => parseInt(part, 10));
  const major = Number.isFinite(parts[0]) ? parts[0] : 0;
  const build = Number.isFinite(parts[2]) ? parts[2] : 0;
  let label = 'Windows';
  if (major >= 10) {
    label = build >= 22000 ? 'Windows 11' : 'Windows 10';
  } else if (major === 6) {
    label = build >= 9600 ? 'Windows 8.1' : '旧版 Windows';
  }

  if (major < 10) {
    return {
      status: 'warn',
      message: `检测到 ${label}（${release}，${arch}），仅支持 Windows 10/11 x64`
    };
  }
  if (arch !== 'x64') {
    return {
      status: 'warn',
      message: `检测到 ${label} ${arch}（${release}），仅支持 x64 版本`
    };
  }
  return {
    status: 'ok',
    message: `${label}（${release}，${arch}）`
  };
}

function readPowerStatus(options) {
  if (options && typeof options.isOnBatteryPower === 'boolean') {
    return {
      status: options.isOnBatteryPower ? 'warn' : 'ok',
      message: options.isOnBatteryPower ? '当前使用电池供电，请连接电源' : '已连接电源'
    };
  }
  try {
    const { powerMonitor } = require('electron');
    const onBattery = Boolean(powerMonitor.isOnBatteryPower());
    return {
      status: onBattery ? 'warn' : 'ok',
      message: onBattery ? '当前使用电池供电，请连接电源' : '已连接电源'
    };
  } catch (err) {
    return { status: 'warn', message: '无法读取电源状态，请确认已连接电源' };
  }
}

function readDisplayInfo(options) {
  if (options && options.displayInfo && typeof options.displayInfo === 'object') {
    return options.displayInfo;
  }
  try {
    const { screen } = require('electron');
    const primary = screen.getPrimaryDisplay();
    const size = primary && primary.size ? primary.size : { width: 0, height: 0 };
    return {
      width: Number(size.width) || 0,
      height: Number(size.height) || 0,
      scaleFactor: Number(primary && primary.scaleFactor) || 1,
      displayCount: typeof screen.getAllDisplays === 'function' ? screen.getAllDisplays().length : 1
    };
  } catch (err) {
    return null;
  }
}

function describeDisplay(info) {
  if (!info || !info.width || !info.height) {
    return { status: 'warn', message: '无法读取屏幕分辨率与缩放信息' };
  }
  const width = Math.round(info.width);
  const height = Math.round(info.height);
  const scale = Number(info.scaleFactor) > 0 ? Math.round(Number(info.scaleFactor) * 100) : 100;
  const count = Number(info.displayCount) > 1 ? Math.round(info.displayCount) : 1;
  const parts = [`${width}×${height}`, `缩放 ${scale}%`];
  if (count > 1) {
    parts.push(`检测到 ${count} 个显示器（考试期间副屏将被遮挡）`);
  }
  const low = width < 1280 || height < 720;
  return {
    status: low ? 'warn' : 'ok',
    message: `${parts.join('，')}${low ? '；分辨率低于 1280×720，可能影响答题显示' : ''}`
  };
}

function describeUpdate(info) {
  const source = info && typeof info === 'object' ? info : {};
  const version = source.currentVersion ? `v${source.currentVersion}` : '未知版本';
  const modeLabels = { auto: '自动检测', notify: '仅通知', manual: '仅手动' };
  const mode = modeLabels[source.checkMode] || '自动检测';
  const parts = [`当前版本 ${version}`, `更新检测：${mode}`];
  if (source.autoDownload) {
    parts.push('发现更新后自动下载');
  }
  const last = source.lastCheck && typeof source.lastCheck === 'object' ? source.lastCheck : null;
  let status = 'ok';
  if (last) {
    if (last.status === 'error') {
      status = 'warn';
      parts.push('上次检查更新失败，请稍后重试');
    } else if (last.status === 'latest') {
      parts.push('上次检查已是最新版本');
    } else if (last.status === 'available') {
      parts.push(`上次检查发现新版本${last.remoteVersion ? ' v' + last.remoteVersion : ''}`);
    } else if (last.status === 'blocked' || last.status === 'dev-skipped' || last.status === 'skipped' || last.status === 'unsupported') {
      parts.push('上次检查未执行或不受支持');
    }
  } else {
    parts.push('尚未执行更新检查');
  }
  return { status, message: parts.join('；') };
}

// 读取考试站点 Date 响应头并与本机时间比较，只读校验系统时间
function checkClockSkew(url, now) {
  return new Promise((resolve) => {
    let net;
    try {
      net = require('electron').net;
    } catch (err) {
      resolve({ ok: false, message: '无法读取系统时间校验接口' });
      return;
    }

    const startedNow = Number.isFinite(now) ? now : Date.now();
    let settled = false;
    let timer = null;
    let request = null;

    const finish = (result) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      resolve(result);
    };

    try {
      request = net.request({
        method: 'GET',
        url,
        redirect: 'follow',
        cache: 'no-store'
      });
    } catch (err) {
      finish({ ok: false, message: '无法连接考试站点校验系统时间' });
      return;
    }

    timer = setTimeout(() => {
      try {
        request.abort();
      } catch (err) {
        // 忽略中止失败
      }
      finish({ ok: false, message: '获取考试站点时间超时，无法校验系统时间' });
    }, TIME_CHECK_TIMEOUT_MS);

    request.on('response', (response) => {
      const headers = (response && response.headers) || {};
      let dateValue = '';
      for (const key of Object.keys(headers)) {
        if (key.toLowerCase() === 'date') {
          const raw = headers[key];
          dateValue = Array.isArray(raw) ? raw[0] : raw;
          break;
        }
      }
      if (response && typeof response.on === 'function') {
        response.on('data', () => {});
        response.on('error', () => {});
      }
      if (!dateValue) {
        finish({ ok: false, message: '考试站点未返回时间信息，无法校验系统时间' });
        return;
      }
      const serverTime = Date.parse(String(dateValue));
      if (!Number.isFinite(serverTime)) {
        finish({ ok: false, message: '考试站点返回的时间格式无法识别' });
        return;
      }
      const skewMs = startedNow - serverTime;
      const absMs = Math.abs(skewMs);
      if (absMs > CLOCK_SKEW_LIMIT_MS) {
        finish({
          ok: false,
          skewMs,
          message: `系统时间与考试站点相差约 ${Math.max(1, Math.round(absMs / 60000))} 分钟，请校准系统时间`
        });
        return;
      }
      finish({
        ok: true,
        skewMs,
        message: `系统时间正常（偏差 ${Math.abs(Math.round(skewMs / 1000))} 秒）`
      });
    });

    request.on('error', (err) => {
      const parts = [];
      if (err && err.code) parts.push(String(err.code));
      if (err && err.message) parts.push(String(err.message));
      const described = describeNetworkError(parts.join(' '));
      finish({ ok: false, message: `无法校验系统时间：${described.message}` });
    });

    request.on('abort', () => {
      finish({ ok: false, message: '获取考试站点时间被中止，无法校验系统时间' });
    });

    try {
      request.end();
    } catch (err) {
      finish({ ok: false, message: '无法发起系统时间校验请求' });
    }
  });
}

function describeSoftware(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const platform = opts.platform || process.platform;
  const hasOverride = Array.isArray(opts.processNames);
  let processNames = opts.processNames;

  if (!hasOverride) {
    if (platform !== 'win32') {
      // 投屏/远控软件名单针对 Windows；非 Windows 环境（如 Linux E2E）跳过，避免误报
      processNames = [];
    } else {
      processNames = listProcessNames();
    }
  }

  const classified = classifyProcesses(processNames);
  let remoteSession = '';
  if (typeof opts.remoteSession === 'string') {
    remoteSession = opts.remoteSession;
  } else if (opts.remoteSession === true) {
    remoteSession = '远程桌面会话';
  } else if (opts.remoteSession !== false && !opts.skipRemoteSession) {
    remoteSession = detectRemoteSession(opts);
  }

  const reasons = [];
  if (remoteSession) {
    reasons.push(remoteSession);
  }
  classified.remote.forEach((item) => {
    if (!reasons.includes(item.label)) {
      reasons.push(item.label);
    }
  });

  if (reasons.length) {
    return {
      status: 'block',
      message: `检测到远程控制/远程桌面：${reasons.join('、')}，请关闭后再进入考试`,
      blocked: true,
      remote: classified.remote,
      mirror: classified.mirror,
      remoteSession
    };
  }

  if (classified.mirror.length) {
    const labels = [];
    classified.mirror.forEach((item) => {
      if (!labels.includes(item.label)) {
        labels.push(item.label);
      }
    });
    return {
      status: 'warn',
      message: `检测到投屏/录屏软件：${labels.join('、')}，请确认已关闭`,
      blocked: false,
      remote: classified.remote,
      mirror: classified.mirror,
      remoteSession
    };
  }

  return {
    status: 'ok',
    message: platform === 'win32' || hasOverride
      ? '未检测到常见投屏或远控软件'
      : '当前非 Windows 环境，跳过投屏/远控软件检测',
    blocked: false,
    remote: [],
    mirror: [],
    remoteSession: ''
  };
}

// 进入考试前的轻量硬阻断检查：只检查远控/远程桌面，不访问网络
function checkEntryBlock(exam, options) {
  const software = describeSoftware(options);
  return {
    blocked: software.blocked,
    reasons: software.status === 'block' ? [software.message] : [],
    remote: software.remote,
    mirror: software.mirror,
    remoteSession: software.remoteSession
  };
}

async function runPreflight(exam, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const target = exam && typeof exam === 'object' ? exam : {};
  const url = typeof target.url === 'string' ? target.url.trim() : '';
  const platform = opts.platform || process.platform;

  const items = [];
  const pushItem = (id, label, result) => {
    const status = result && ['ok', 'warn', 'block'].includes(result.status) ? result.status : 'warn';
    items.push({
      id,
      label,
      status,
      message: result && result.message ? String(result.message) : ''
    });
  };

  pushItem('os', 'Windows 版本与位数', describeWindows(opts.system));
  pushItem('power', '电源', readPowerStatus(opts));
  pushItem('display', '分辨率与缩放', describeDisplay(readDisplayInfo(opts)));
  pushItem('update', '更新状态', describeUpdate(opts.updateInfo));

  let connectivity;
  if (opts.connectivity && typeof opts.connectivity === 'object') {
    connectivity = opts.connectivity;
  } else if (url) {
    try {
      connectivity = await checkUrlReachable(url);
    } catch (err) {
      connectivity = { ok: false, message: '无法检测考试站点连通性' };
    }
  } else {
    connectivity = { ok: false, message: '考试未配置有效网址' };
  }
  pushItem('connectivity', '考试域名连通性', {
    status: connectivity && connectivity.ok ? 'ok' : 'warn',
    message: connectivity && connectivity.message ? connectivity.message : '无法访问考试网址'
  });

  let timeResult;
  if (opts.timeCheck && typeof opts.timeCheck === 'object') {
    timeResult = opts.timeCheck;
  } else if (url && /^https?:\/\//i.test(url)) {
    try {
      timeResult = await checkClockSkew(url, now);
    } catch (err) {
      timeResult = { ok: false, message: '校验系统时间失败' };
    }
  } else {
    timeResult = { ok: false, message: '考试未配置有效网址，无法校验系统时间' };
  }
  pushItem('time', '系统时间', {
    status: timeResult && timeResult.ok ? 'ok' : 'warn',
    message: timeResult && timeResult.message ? timeResult.message : '无法校验系统时间'
  });

  const software = describeSoftware({ ...opts, platform });
  pushItem('remote', '投屏 / 远控软件', software);

  const blocked = items.some((item) => item.status === 'block');
  const warnings = items.filter((item) => item.status === 'warn').length;

  return {
    ok: !blocked,
    blocked,
    warnings,
    checkedAt: now,
    exam: {
      id: target.id || '',
      name: target.name || '',
      url
    },
    items
  };
}

module.exports = {
  REMOTE_PATTERNS,
  MIRROR_PATTERNS,
  CLOCK_SKEW_LIMIT_MS,
  normalizeProcessName,
  classifyProcesses,
  listProcessNames,
  detectRemoteSession,
  describeSoftware,
  describeWindows,
  describeDisplay,
  describeUpdate,
  checkClockSkew,
  checkEntryBlock,
  runPreflight
};
