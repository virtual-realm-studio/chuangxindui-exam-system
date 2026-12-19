'use strict';

// 诊断包生成：只读采集本机信息、日志、设置与会话元数据，脱敏后打包为本地 zip。
// 不做任何网络请求或自动上传；不修改 data.json、session.json 与源日志。

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const store = require('./store');
const shellSession = require('./session');
const preflight = require('./preflight');
const examPackage = require('./exam-package');
const redaction = require('./diagnostic-redact');

const FORMAT = 'cxddiagnostic';
const FORMAT_VERSION = 1;
const SCHEMA_VERSION = 1;
const REDACTION_VERSION = redaction.REDACTION_VERSION;
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const LOG_WINDOW_MS = 24 * 60 * 60 * 1000;
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
const SOURCE_MAX_BYTES = 64 * 1024 * 1024;
const SOURCE_TAIL_BYTES = 32 * 1024 * 1024;
const MAX_LOG_LINE_BYTES = 64 * 1024;
const TEMP_PREFIX = 'cxd-diagnostic-';
const STALE_TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const APP_NAME = '创新队考试系统';
const DEFAULT_UPDATE_SERVER = 'https://ks.cxdx.dpdns.org';
const SCREENSHOT_MAX_RAW_BYTES = 5 * 1024 * 1024;
const SCREENSHOT_MAX_BYTES = 10 * 1024 * 1024;
const SCREENSHOT_MAX_EDGE = 1920;
const SCREENSHOT_DISCLAIMER = '截图可能包含题目、答案或个人信息，由考生自行决定是否附带并承担风险。';
const TIMEZONE = 'Asia/Shanghai';
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

const TRIGGERS = [
  'settings',
  'home-error',
  'exam-error',
  'exam-crash',
  'main-crash-prompt',
  'renderer-crash-prompt',
  'home-crash-prompt'
];

const ERROR_CATEGORIES = [
  'startup',
  'package-import',
  'exam-start',
  'update',
  'config-import',
  'csv-import',
  'general'
];

const EXCLUSIONS = [
  'exam-answers',
  'exam-question-bank',
  'exam-page-dom',
  'exam-page-storage',
  'cookies',
  'credentials',
  'auto-upload'
];

const ERRORS = {
  tempDir: '无法创建临时目录，请检查磁盘或安全软件后重试',
  diskFull: '保存诊断包失败，磁盘空间不足，请清理后重试',
  savePermission: '保存诊断包失败，请检查保存位置权限或安全软件后重试',
  saveFailed: '保存诊断包失败，请检查磁盘或安全软件后重试',
  buildFailed: '诊断包生成失败，请重试',
  verifyFailed: '诊断包生成校验失败，已清理临时文件',
  screenshotFailed: '截图获取失败，诊断包未包含截图（原因已写入清单）',
  logsPartial: '部分日志无法读取，已在清单中标注',
  logsPartialMessage: '部分日志无法读取，已在清单中标记',
  settingsPartialMessage: '部分本地配置无法读取，已在清单中标记',
  cancelled: '已取消生成诊断包',
  busy: '已有诊断包任务正在进行，请稍候'
};

class DiagnosticError extends Error {
  constructor(code, message) {
    super(message || ERRORS.buildFailed);
    this.name = 'DiagnosticError';
    this.code = code || 'diagnostic-error';
  }
}

function makeAbortError() {
  return new DiagnosticError('cancelled', ERRORS.cancelled);
}

function isCancelledError(err) {
  return Boolean(err && (err.code === 'cancelled' || err.name === 'AbortError'));
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    throw makeAbortError();
  }
}

function delayWithAbort(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(makeAbortError());
      return;
    }
    const timer = setTimeout(() => {
      if (signal && signal.aborted) {
        reject(makeAbortError());
      } else {
        resolve();
      }
    }, ms);
    if (signal && typeof signal.addEventListener === 'function') {
      const onAbort = () => {
        clearTimeout(timer);
        reject(makeAbortError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function formatIsoShanghai(ms) {
  const value = Number(ms);
  if (!Number.isFinite(value) || value <= 0) {
    return null;
  }
  const shifted = new Date(value + SHANGHAI_OFFSET_MS);
  return `${shifted.toISOString().slice(0, 19)}+08:00`;
}

function formatShanghaiStamp(ms) {
  const value = Number.isFinite(Number(ms)) ? Number(ms) : Date.now();
  const shifted = new Date(value + SHANGHAI_OFFSET_MS);
  const iso = shifted.toISOString();
  return `${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 19).replace(/:/g, '')}`;
}

function buildDefaultFileName(appVersion, nowMs) {
  const version = appVersion ? String(appVersion) : '';
  return `创新队诊断包-v${version}-${formatShanghaiStamp(nowMs)}.zip`;
}

function getAppVersion(fallback) {
  if (fallback) {
    return String(fallback);
  }
  try {
    const electron = require('electron');
    if (electron && electron.app && typeof electron.app.getVersion === 'function') {
      return electron.app.getVersion();
    }
  } catch (err) {
    // 非 Electron 环境（单元测试）回退到 package.json
  }
  try {
    return String(require('./package.json').version || '');
  } catch (err) {
    return '';
  }
}

function detectBuildType() {
  if (process.defaultApp) {
    return 'dev';
  }
  try {
    const installDir = path.dirname(process.execPath);
    const hasUninstaller = fs.readdirSync(installDir).some((name) => {
      const lower = name.toLowerCase();
      return lower.startsWith('uninstall ') && lower.endsWith('.exe');
    });
    return hasUninstaller ? 'installed' : 'portable';
  } catch (err) {
    return 'portable';
  }
}

function roundMB(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num < 0) {
    return 0;
  }
  return Math.round(num / (1024 * 1024));
}

function windowsLabel(release) {
  const parts = String(release || '').split('.').map((part) => parseInt(part, 10));
  const major = Number.isFinite(parts[0]) ? parts[0] : 0;
  const build = Number.isFinite(parts[2]) ? parts[2] : 0;
  if (major >= 10) {
    return build >= 22000 ? 'Windows 11' : 'Windows 10';
  }
  if (major === 6) {
    return build >= 9600 ? 'Windows 8.1' : '旧版 Windows';
  }
  return 'Windows';
}

function collectDiskInfo(nowUnused) {
  const result = [];
  const targets = [
    { role: 'dataDir', dir: store.dataDir() },
    { role: 'tempDir', dir: os.tmpdir() }
  ];
  for (const target of targets) {
    try {
      if (typeof fs.statfsSync !== 'function') {
        result.push({ role: target.role, totalMB: null, freeMB: null, errorCode: 'statfs-unavailable' });
        continue;
      }
      const stat = fs.statfsSync(target.dir);
      const blockSize = Number(stat.bsize) || 0;
      result.push({
        role: target.role,
        totalMB: roundMB(Number(stat.blocks) * blockSize),
        freeMB: roundMB(Number(stat.bavail != null ? stat.bavail : stat.bfree) * blockSize)
      });
    } catch (err) {
      result.push({
        role: target.role,
        totalMB: null,
        freeMB: null,
        errorCode: err && err.code ? String(err.code) : 'statfs-error'
      });
    }
  }
  return result;
}

function collectDisplayInfo() {
  try {
    const electron = require('electron');
    const screen = electron && electron.screen;
    if (!screen) {
      return { primary: null, count: 0, all: [], errorCode: 'display-unavailable' };
    }
    const primary = screen.getPrimaryDisplay();
    const list = typeof screen.getAllDisplays === 'function' ? screen.getAllDisplays() : (primary ? [primary] : []);
    const mapDisplay = (display) => {
      const size = display && display.size ? display.size : { width: 0, height: 0 };
      return {
        width: Math.round(Number(size.width) || 0),
        height: Math.round(Number(size.height) || 0),
        scaleFactor: Number(display && display.scaleFactor) > 0 ? Number(display.scaleFactor) : 1
      };
    };
    return {
      primary: primary ? mapDisplay(primary) : null,
      count: Array.isArray(list) ? list.length : 0,
      all: Array.isArray(list) ? list.map(mapDisplay) : []
    };
  } catch (err) {
    return { primary: null, count: 0, all: [], errorCode: 'display-unavailable' };
  }
}

function collectNetworkOnline() {
  try {
    const electron = require('electron');
    const electronNet = electron && electron.net;
    if (electronNet && typeof electronNet.isOnline === 'function') {
      return { online: Boolean(electronNet.isOnline()), collectedBy: 'electron-net-isOnline' };
    }
  } catch (err) {
    // 非 Electron 环境
  }
  return { online: false, collectedBy: 'unavailable', errorCode: 'net-unavailable' };
}

function sanitizeServerHost(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || DEFAULT_UPDATE_SERVER));
    let host = parsed.hostname || '';
    // IPv4 / IPv6 字面量替换为 <IP>
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':')) {
      host = '<IP>';
    }
    return host;
  } catch (err) {
    return '';
  }
}

function collectUpdateInfo(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const settings = opts.settings && typeof opts.settings === 'object' ? opts.settings : {};
  let lastCheck = null;
  try {
    const updater = require('./updater');
    const status = updater.getUpdateStatus ? updater.getUpdateStatus() : null;
    const raw = status && status.lastCheck && typeof status.lastCheck === 'object' ? status.lastCheck : null;
    if (raw) {
      lastCheck = {
        status: typeof raw.status === 'string' ? raw.status : 'unknown',
        at: formatIsoShanghai(raw.at),
        remoteVersion: typeof raw.remoteVersion === 'string' ? raw.remoteVersion : ''
      };
    }
  } catch (err) {
    lastCheck = null;
  }
  return {
    channel: 'stable',
    serverHost: sanitizeServerHost(process.env.EXAM_UPDATE_SERVER || DEFAULT_UPDATE_SERVER),
    checkMode: typeof settings.updateCheckMode === 'string' ? settings.updateCheckMode : 'auto',
    autoDownloadUpdate: settings.autoDownloadUpdate === true,
    autoInstallOnQuit: settings.autoInstallOnQuit === true,
    lastCheck
  };
}

function collectSystemInfo(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const appVersion = getAppVersion(opts.appVersion);
  const platform = process.platform;
  const arch = process.arch;
  const release = os.release();

  let osSection;
  try {
    const ctx = redaction.createContext(opts.redactionContext);
    let name;
    if (platform === 'win32') {
      try {
        const described = preflight.describeWindows({ platform, arch, release });
        name = String(described.message || '').split('（')[0] || windowsLabel(release);
      } catch (err) {
        name = windowsLabel(release);
      }
    } else if (platform === 'darwin') {
      name = 'macOS';
    } else if (platform === 'linux') {
      name = 'Linux';
    } else {
      name = platform;
    }
    let locale = '';
    try {
      const electron = require('electron');
      if (electron && electron.app && typeof electron.app.getLocale === 'function') {
        locale = electron.app.getLocale();
      }
    } catch (err) {
      locale = '';
    }
    let timezone = TIMEZONE;
    try {
      timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || TIMEZONE;
    } catch (err) {
      timezone = TIMEZONE;
    }
    osSection = {
      platform,
      name: redaction.redactString(name, ctx),
      release,
      arch,
      locale: locale || '',
      timezone,
      utcOffsetMinutes: new Date().getTimezoneOffset()
    };
  } catch (err) {
    osSection = {
      platform,
      name: windowsLabel(release),
      release,
      arch,
      locale: '',
      timezone: TIMEZONE,
      utcOffsetMinutes: -480,
      errorCode: 'os-error'
    };
  }

  let memory = { totalMB: 0, freeMB: 0 };
  try {
    memory = {
      totalMB: roundMB(os.totalmem()),
      freeMB: roundMB(os.freemem())
    };
  } catch (err) {
    memory = { totalMB: null, freeMB: null, errorCode: 'memory-error' };
  }

  let appSection;
  try {
    const buildType = detectBuildType();
    appSection = {
      name: APP_NAME,
      version: appVersion,
      electron: process.versions.electron || '',
      chromium: process.versions.chrome || '',
      node: process.versions.node || '',
      v8: process.versions.v8 || '',
      buildType,
      dev: buildType === 'dev',
      elevated: opts.elevated != null ? Boolean(opts.elevated) : process.argv.includes('--elevated')
    };
  } catch (err) {
    appSection = {
      name: APP_NAME,
      version: appVersion,
      electron: process.versions.electron || '',
      chromium: process.versions.chrome || '',
      node: process.versions.node || '',
      v8: process.versions.v8 || '',
      buildType: 'unknown',
      dev: false,
      elevated: false,
      errorCode: 'app-error'
    };
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    collectedAt: formatIsoShanghai(nowMs),
    collectedAtMs: nowMs,
    os: osSection,
    memory,
    disk: collectDiskInfo(),
    display: collectDisplayInfo(),
    network: collectNetworkOnline(),
    app: appSection,
    update: collectUpdateInfo({ settings: opts.settings })
  };
}

/* =========================================================
   日志读取、脱敏与 5 MB 截断
   ========================================================= */

function resolveBootstrapLogPath() {
  if (process.env.EXAM_DIAGNOSTIC_BOOTSTRAP_LOG) {
    return process.env.EXAM_DIAGNOSTIC_BOOTSTRAP_LOG;
  }
  const candidates = [];
  if (process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, APP_NAME, 'logs', 'package-bootstrap.log'));
  }
  const tempRoot = process.env.TEMP || process.env.TMP || os.tmpdir();
  candidates.push(path.join(tempRoot, APP_NAME, 'logs', 'package-bootstrap.log'));
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch (err) {
      // 继续尝试下一个候选
    }
  }
  return candidates[0];
}

function readSourceFile(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { present: false, readStatus: 'missing', text: '', originalBytes: 0, sourceTailRead: false, errorCode: null };
    }
    return {
      present: true,
      readStatus: 'unreadable',
      text: '',
      originalBytes: 0,
      sourceTailRead: false,
      errorCode: err && err.code ? String(err.code) : 'read-error'
    };
  }
  if (!stat.isFile()) {
    return { present: true, readStatus: 'unreadable', text: '', originalBytes: 0, sourceTailRead: false, errorCode: 'EISDIR' };
  }
  try {
    if (stat.size > SOURCE_MAX_BYTES) {
      const length = Math.min(SOURCE_TAIL_BYTES, stat.size);
      const start = stat.size - length;
      const buffer = Buffer.alloc(length);
      const fd = fs.openSync(file, 'r');
      try {
        let offset = 0;
        while (offset < length) {
          const read = fs.readSync(fd, buffer, offset, length - offset, start + offset);
          if (read <= 0) break;
          offset += read;
        }
        let text = buffer.subarray(0, offset).toString('utf8');
        // 丢弃被截断的首行片段，避免制造无意义的损坏行
        const firstNewline = text.indexOf('\n');
        if (firstNewline >= 0) {
          text = text.slice(firstNewline + 1);
        } else {
          text = '';
        }
        return {
          present: true,
          readStatus: 'tail-read',
          text,
          originalBytes: stat.size,
          sourceTailRead: true,
          errorCode: null
        };
      } finally {
        try {
          fs.closeSync(fd);
        } catch (err) {
          // 忽略关闭失败
        }
      }
    }
    const text = fs.readFileSync(file, 'utf8');
    return {
      present: true,
      readStatus: 'ok',
      text,
      originalBytes: stat.size,
      sourceTailRead: false,
      errorCode: null
    };
  } catch (err) {
    return {
      present: true,
      readStatus: 'unreadable',
      text: '',
      originalBytes: 0,
      sourceTailRead: false,
      errorCode: err && err.code ? String(err.code) : 'read-error'
    };
  }
}

function shrinkStrings(value, maxLength, depth) {
  const level = Number.isFinite(depth) ? depth : 0;
  if (typeof value === 'string') {
    if (value.length <= maxLength) return value;
    return value.slice(0, maxLength) + '…[truncated]';
  }
  if (Array.isArray(value)) {
    return value.map((item) => shrinkStrings(item, maxLength, level + 1));
  }
  if (value && typeof value === 'object' && level < 8) {
    const result = {};
    for (const key of Object.keys(value)) {
      result[key] = shrinkStrings(value[key], maxLength, level + 1);
    }
    return result;
  }
  return value;
}

function limitLogLine(redactedEntry, redactedFallbackText) {
  let line = JSON.stringify(redactedEntry);
  if (Buffer.byteLength(line, 'utf8') <= MAX_LOG_LINE_BYTES) {
    return line;
  }
  const fullRedacted = line;
  const shrunk = shrinkStrings(redactedEntry, 8192, 0);
  line = JSON.stringify(shrunk);
  if (Buffer.byteLength(line, 'utf8') <= MAX_LOG_LINE_BYTES) {
    return line;
  }
  const time = Number(redactedEntry && redactedEntry.time) || 0;
  const event = redactedEntry && typeof redactedEntry.event === 'string'
    ? redactedEntry.event.slice(0, 80)
    : 'log-truncated';
  // 回退文本必须是已脱敏内容，避免超长日志行回退时带出原始敏感值
  const fallbackSource = String(redactedFallbackText != null ? redactedFallbackText : fullRedacted);
  let limit = Math.min(MAX_LOG_LINE_BYTES - 512, 60000);
  while (limit > 64) {
    const cut = Buffer.from(fallbackSource, 'utf8')
      .subarray(0, limit)
      .toString('utf8')
      .replace(/\uFFFD+$/, '');
    const candidate = JSON.stringify({ time, event, detail: { raw: cut + '…[truncated]' } });
    if (Buffer.byteLength(candidate, 'utf8') <= MAX_LOG_LINE_BYTES) {
      return candidate;
    }
    limit = Math.floor(limit * 0.75);
  }
  return JSON.stringify({ time, event, detail: { raw: '…[truncated]' } });
}

function parseBootstrapTime(line) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(line || ''));
  if (!match) {
    return 0;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return 0;
  }
  const ms = new Date(year, month - 1, day, hour, minute, second).getTime();
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

function processLogs(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const fromMs = nowMs - LOG_WINDOW_MS;
  const toMs = nowMs;
  const upperMs = toMs + FUTURE_TOLERANCE_MS;
  const ctx = opts.ctx || redaction.createContext();
  const signal = opts.signal;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  const logPaths = opts.logPaths || {};
  const sources = [
    {
      key: 'audit',
      name: 'audit.log',
      kind: 'json',
      path: logPaths.audit || store.auditLogFile()
    },
    {
      key: 'runtime',
      name: 'runtime.log',
      kind: 'json',
      path: logPaths.runtime || store.runtimeLogFile()
    },
    {
      key: 'bootstrap',
      name: 'package-bootstrap.log',
      kind: 'text',
      path: logPaths.bootstrap || resolveBootstrapLogPath()
    }
  ];

  const manifests = [];
  const contentByKey = {};
  const allCandidates = [];
  let totalOriginalEntries = 0;
  let totalProcessed = 0;
  const totalEstimate = sources.reduce((sum, source) => {
    try {
      const stat = fs.statSync(source.path);
      return sum + Math.min(20000, Math.max(1, Math.floor(stat.size / 80)));
    } catch (err) {
      return sum;
    }
  }, 0);

  sources.forEach((source, sourceIndex) => {
    throwIfAborted(signal);
    const read = readSourceFile(source.path);
    const manifest = {
      source: source.name,
      path: `logs/${source.name}`,
      present: read.readStatus !== 'missing',
      readStatus: read.readStatus,
      originalEntries: 0,
      originalBytes: read.originalBytes,
      windowEntries: 0,
      windowBytes: 0,
      includedEntries: 0,
      includedBytes: 0,
      droppedByWindowEntries: 0,
      droppedBySizeCapEntries: 0,
      truncated: false,
      malformedLines: 0,
      undatedLines: 0,
      oldestIncludedAt: null,
      newestDroppedAt: null,
      errorCode: read.errorCode || null,
      sourceTailRead: read.sourceTailRead === true
    };

    const candidates = [];
    let newestDroppedMs = 0;

    if (read.readStatus === 'ok' || read.readStatus === 'tail-read') {
      const lines = read.text.split(/\r?\n/).filter((line) => line.trim() !== '');
      manifest.originalEntries = lines.length;
      totalOriginalEntries += lines.length;

      lines.forEach((rawLine, lineIndex) => {
        totalProcessed += 1;
        if (totalProcessed % 200 === 0) {
          throwIfAborted(signal);
          const percent = Math.min(44, 15 + Math.round((totalProcessed / Math.max(1, totalEstimate)) * 28));
          onProgress({ percent, detail: `${totalProcessed} 条` });
        }
        if (source.kind === 'json') {
          let parsed = null;
          let parseOk = false;
          try {
            parsed = JSON.parse(rawLine);
            parseOk = Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
          } catch (err) {
            parseOk = false;
          }
          if (!parseOk) {
            manifest.malformedLines += 1;
            const redactedRaw = redaction.redactString(rawLine.slice(0, 60000), ctx);
            const wrapped = {
              time: 0,
              event: 'log-unparsed',
              detail: { raw: redactedRaw }
            };
            const lineText = limitLogLine(wrapped, redactedRaw);
            const bytes = Buffer.byteLength(lineText + '\n', 'utf8');
            manifest.windowEntries += 1;
            manifest.windowBytes += bytes;
            candidates.push({
              sourceIndex,
              sourceKey: source.key,
              lineIndex,
              time: 0,
              lineText,
              bytes,
              malformed: true
            });
            return;
          }
          const rawTime = Number(parsed.time);
          if (!Number.isFinite(rawTime) || rawTime <= 0) {
            manifest.undatedLines += 1;
            manifest.droppedByWindowEntries += 1;
            return;
          }
          if (rawTime < fromMs || rawTime > upperMs) {
            manifest.droppedByWindowEntries += 1;
            if (rawTime > newestDroppedMs) {
              newestDroppedMs = rawTime;
            }
            return;
          }
          const redacted = redaction.redactValue(parsed, ctx, 0);
          if (redacted && typeof redacted === 'object') {
            redacted.time = rawTime;
            if (typeof parsed.event === 'string' && typeof redacted.event !== 'string') {
              redacted.event = parsed.event;
            }
          }
          const lineText = limitLogLine(redacted);
          const bytes = Buffer.byteLength(lineText + '\n', 'utf8');
          manifest.windowEntries += 1;
          manifest.windowBytes += bytes;
          candidates.push({
            sourceIndex,
            sourceKey: source.key,
            lineIndex,
            time: rawTime,
            lineText,
            bytes,
            malformed: false
          });
        } else {
          const ms = parseBootstrapTime(rawLine);
          if (!ms) {
            manifest.undatedLines += 1;
            manifest.droppedByWindowEntries += 1;
            return;
          }
          if (ms < fromMs || ms > upperMs) {
            manifest.droppedByWindowEntries += 1;
            if (ms > newestDroppedMs) {
              newestDroppedMs = ms;
            }
            return;
          }
          const redactedLine = redaction.redactString(rawLine, ctx);
          const bytes = Buffer.byteLength(redactedLine + '\n', 'utf8');
          manifest.windowEntries += 1;
          manifest.windowBytes += bytes;
          candidates.push({
            sourceIndex,
            sourceKey: source.key,
            lineIndex,
            time: ms,
            lineText: redactedLine,
            bytes,
            malformed: false
          });
        }
      });
    }

    manifests.push({ manifest, candidates, source, newestDroppedMs });
  });

  throwIfAborted(signal);

  // 全局按时间保留最新：时间降序，同时间按源顺序与行号稳定排序
  const sorted = allCandidates.slice();
  for (const item of manifests) {
    for (const candidate of item.candidates) {
      allCandidates.push(candidate);
      sorted.push(candidate);
    }
  }
  sorted.sort((a, b) => {
    if (b.time !== a.time) return b.time - a.time;
    if (a.sourceIndex !== b.sourceIndex) return a.sourceIndex - b.sourceIndex;
    return a.lineIndex - b.lineIndex;
  });

  let usedBytes = 0;
  let stopIndex = sorted.length;
  let edgeTruncated = false;
  let edgeTruncatedSourceIndex = -1;
  for (let i = 0; i < sorted.length; i += 1) {
    const candidate = sorted[i];
    if (usedBytes + candidate.bytes <= MAX_LOG_BYTES) {
      candidate.selected = true;
      usedBytes += candidate.bytes;
      continue;
    }
    if (usedBytes === 0) {
      // 极端单条超限保护：截断最新一条为可容纳大小
      const marker = '…[truncated]';
      let limit = Math.max(128, MAX_LOG_BYTES - 256);
      let raw = candidate.lineText;
      while (limit > 64) {
        const cut = Buffer.from(raw, 'utf8').subarray(0, limit).toString('utf8').replace(/\uFFFD+$/, '');
        const wrapped = {
          time: candidate.time,
          event: candidate.malformed ? 'log-unparsed' : 'log-truncated',
          detail: { raw: cut + marker }
        };
        const lineText = JSON.stringify(wrapped);
        const bytes = Buffer.byteLength(lineText + '\n', 'utf8');
        if (bytes <= MAX_LOG_BYTES) {
          candidate.lineText = lineText;
          candidate.bytes = bytes;
          candidate.selected = true;
          usedBytes = bytes;
          edgeTruncated = true;
          edgeTruncatedSourceIndex = candidate.sourceIndex;
          candidate.edgeTruncated = true;
          break;
        }
        limit = Math.floor(limit * 0.75);
      }
      if (!candidate.selected) {
        stopIndex = i;
        break;
      }
      continue;
    }
    stopIndex = i;
    break;
  }

  for (let i = stopIndex; i < sorted.length; i += 1) {
    const candidate = sorted[i];
    candidate.droppedBySize = true;
  }

  let totalIncludedEntries = 0;
  let totalDroppedByWindow = 0;
  let totalDroppedBySize = 0;
  let totalIncludedBytes = 0;

  for (const item of manifests) {
    const { manifest } = item;
    const selected = item.candidates.filter((candidate) => candidate.selected);
    const droppedBySize = item.candidates.filter((candidate) => candidate.droppedBySize);

    for (const candidate of selected) {
      manifest.includedEntries += 1;
      manifest.includedBytes += candidate.bytes;
      totalIncludedBytes += candidate.bytes;
    }
    manifest.droppedBySizeCapEntries = droppedBySize.length;
    if (
      droppedBySize.length > 0 ||
      (edgeTruncated && item.source && manifests.indexOf(item) === edgeTruncatedSourceIndex)
    ) {
      manifest.truncated = true;
    }

    let oldestIncluded = 0;
    for (const candidate of selected) {
      if (candidate.time > 0 && (!oldestIncluded || candidate.time < oldestIncluded)) {
        oldestIncluded = candidate.time;
      }
    }
    manifest.oldestIncludedAt = formatIsoShanghai(oldestIncluded);

    let newestDropped = item.newestDroppedMs || 0;
    for (const candidate of droppedBySize) {
      if (candidate.time > newestDropped) {
        newestDropped = candidate.time;
      }
    }
    manifest.newestDroppedAt = formatIsoShanghai(newestDropped);

    // 分文件按时间升序回写（旧 → 新）
    selected.sort((a, b) => {
      if (a.time !== b.time) return a.time - b.time;
      return a.lineIndex - b.lineIndex;
    });
    const content = selected.length
      ? selected.map((candidate) => candidate.lineText).join('\n') + '\n'
      : '';
    contentByKey[item.source.key] = content;

    totalIncludedEntries += manifest.includedEntries;
    totalDroppedByWindow += manifest.droppedByWindowEntries;
    totalDroppedBySize += manifest.droppedBySizeCapEntries;
  }

  const bySizeCap = totalDroppedBySize > 0 || edgeTruncated;
  const byTimeWindow = totalDroppedByWindow > 0;
  const logTruncation = {
    truncated: bySizeCap,
    byTimeWindow,
    bySizeCap,
    capBytes: MAX_LOG_BYTES,
    originalEntries: totalOriginalEntries,
    includedEntries: totalIncludedEntries,
    droppedByWindowEntries: totalDroppedByWindow,
    droppedBySizeCapEntries: totalDroppedBySize
  };

  const logsPartialFailure = manifests.some((item) => item.manifest.readStatus === 'unreadable');
  const bootstrapManifest = manifests[2].manifest;
  const bootstrapIncluded = Boolean(contentByKey.bootstrap && contentByKey.bootstrap.length > 0);

  return {
    logs: manifests.map((item) => item.manifest),
    logTruncation,
    logWindow: {
      fromMs,
      toMs,
      from: formatIsoShanghai(fromMs),
      to: formatIsoShanghai(toMs)
    },
    contents: {
      audit: Buffer.from(contentByKey.audit || '', 'utf8'),
      runtime: Buffer.from(contentByKey.runtime || '', 'utf8'),
      bootstrap: bootstrapIncluded ? Buffer.from(contentByKey.bootstrap, 'utf8') : null
    },
    bootstrapIncluded,
    bootstrapManifest,
    logsPartialFailure,
    totalDropped: totalDroppedByWindow + totalDroppedBySize,
    includedBytes: totalIncludedBytes
  };
}

/* =========================================================
   设置、会话与截图载荷
   ========================================================= */

function buildSettingsPayload(snapshot, ctx, collectedAt) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const settings = source.settings && typeof source.settings === 'object'
    ? redaction.redactValue(source.settings, ctx, 0)
    : null;
  const counts = source.counts && typeof source.counts === 'object'
    ? {
        totalExams: Number(source.counts.totalExams) || 0,
        customExams: Number(source.counts.customExams) || 0,
        builtinExams: Number(source.counts.builtinExams) || 0
      }
    : { totalExams: 0, customExams: 0, builtinExams: 0 };
  const readStatus = ['ok', 'unreadable', 'corrupt'].includes(source.readStatus)
    ? source.readStatus
    : 'unreadable';
  return {
    schemaVersion: SCHEMA_VERSION,
    redactionVersion: REDACTION_VERSION,
    collectedAt,
    settings,
    counts,
    readStatus
  };
}

function buildSessionPayload(snapshot, ctx) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const status = typeof source.status === 'string' ? source.status : 'missing';
  const present = source.present === true;
  const startedAtMs = Number(source.startedAt) || 0;
  const updatedAtMs = Number(source.updatedAt) || 0;
  const examName = redaction.redactString(
    Array.from(String(source.name || '').trim()).slice(0, 100).join(''),
    ctx
  );
  const url = source.url ? redaction.redactString(String(source.url), ctx) : '';
  return {
    schemaVersion: SCHEMA_VERSION,
    present,
    status,
    version: Number.isFinite(Number(source.version)) && source.version != null ? Number(source.version) : null,
    examId: redaction.redactString(String(source.examId || ''), ctx),
    examName,
    url,
    startedAt: formatIsoShanghai(startedAtMs),
    startedAtMs,
    updatedAt: formatIsoShanghai(updatedAtMs),
    updatedAtMs,
    ageMs: Number(source.ageMs) || 0,
    ttlMs: Number(source.ttlMs) || shellSession.SESSION_TTL_MS,
    expired: source.expired === true,
    resumable: source.resumable === true,
    exitState: typeof source.exitState === 'string' ? source.exitState : 'none',
    exitCodeHashPresent: source.exitCodeHashPresent === true
  };
}

function normalizeScreenshotResult(captured, nowMs) {
  if (!captured || !Buffer.isBuffer(captured.buffer) || captured.buffer.length === 0) {
    throw Object.assign(new Error('empty-image'), { code: 'empty-image' });
  }
  if (captured.buffer.length > SCREENSHOT_MAX_BYTES) {
    throw Object.assign(new Error('too-large'), { code: 'too-large' });
  }
  const width = Math.max(0, Math.round(Number(captured.width) || 0));
  const height = Math.max(0, Math.round(Number(captured.height) || 0));
  const capturedWindow = captured.capturedWindow === 'exam' ? 'exam' : 'home';
  const capturedAtMs = Number.isFinite(Number(captured.capturedAtMs))
    ? Number(captured.capturedAtMs)
    : nowMs;
  return {
    buffer: captured.buffer,
    width,
    height,
    format: 'png',
    capturedWindow,
    capturedAtMs,
    sha256: examPackage.sha256Hex(captured.buffer),
    size: captured.buffer.length
  };
}

/* =========================================================
   README 与清单
   ========================================================= */

function buildReadme(input) {
  const {
    nowMs,
    appVersion,
    trigger,
    logsResult,
    settingsPayload,
    sessionPayload,
    screenshot,
    logsPartialFailure
  } = input;
  const truncation = logsResult.logTruncation;
  const totalDropped = logsResult.totalDropped;
  const lines = [];
  lines.push('创新队考试系统诊断包');
  lines.push('========================================');
  lines.push(`生成时间（Asia/Shanghai）：${formatIsoShanghai(nowMs)}`);
  lines.push(`应用版本：v${appVersion}`);
  lines.push(`诊断包格式：${FORMAT}（version ${FORMAT_VERSION} / schemaVersion ${SCHEMA_VERSION}）`);
  lines.push(`触发来源：${trigger}`);
  lines.push('');
  lines.push('【包内文件】');
  lines.push('diagnostic-manifest.json - 诊断包清单、日志统计、截图状态与文件校验信息');
  lines.push('system-info.json - 基础环境信息（系统、内存、磁盘容量、显示、网络在线、应用与更新信息）');
  lines.push('logs/audit.log - 最近 24 小时操作日志（已脱敏，JSON Lines）');
  lines.push('logs/runtime.log - 最近 24 小时更新与启动日志（已脱敏，JSON Lines）');
  if (logsResult.bootstrapIncluded) {
    lines.push('logs/package-bootstrap.log - 最近 24 小时考试包引导日志（已脱敏纯文本）');
  } else {
    lines.push('logs/package-bootstrap.log - 未包含（本机不存在、不可读或无 24 小时内记录）');
  }
  lines.push('settings-redacted.json - 脱敏后的白名单设置与考试数量摘要（不含考试列表内容）');
  lines.push('session.json - 脱敏后的壳会话元数据快照（不含原始会话文件与退出码哈希）');
  if (screenshot.included) {
    lines.push('screenshots/screenshot.png - 考生主动勾选附带的当前应用窗口截图（未脱敏）');
  }
  lines.push('README.txt - 本说明');
  lines.push('SHA256SUMS.txt - 除自身外所有包内文件的 SHA-256 校验和');
  lines.push('');
  lines.push('【隐私与脱敏】');
  lines.push('已脱敏：用户名、计算机名、IP 地址、MAC 地址与用户目录路径替换为固定占位符；令牌、密码、凭据整键移除或替换为 <REDACTED>；URL 去除凭据、查询串与锚点。');
  lines.push('明确未收集：考试答案、题库、剩余时间、成绩/证书；考试页面内容、DOM、localStorage / sessionStorage / IndexedDB、Cookie 或浏览器缓存；账号密码、令牌、API Key、私钥、凭据；原始 data.json、考试列表内容、备份、更新缓存与其他应用数据。');
  lines.push('本诊断包只保存在本地，不会自动上传、不会自动发送给任何人，也不会自动打开邮件或聊天工具；请考生自行通过组织者指定渠道发送。');
  lines.push('诊断包内容未经第三方审查，发送前请自行确认内容可以提供给组织者。');
  lines.push('');
  lines.push('【日志窗口与上限】');
  lines.push(`日志窗口：最近 24 小时（${logsResult.logWindow.from} 至 ${logsResult.logWindow.to}，Asia/Shanghai）。`);
  lines.push(`单包日志上限：5 MB（${MAX_LOG_BYTES} 字节，未压缩）。超出时按时间保留最新记录。`);
  lines.push(`源日志轮转限制：audit.log 超过 512 KB 仅保留最近 400 条，runtime.log 超过 256 KB 仅保留最近 500 条；诊断包只能包含当前文件内仍存在的记录，无法恢复已被轮转丢弃的历史日志。`);
  if (totalDropped > 0) {
    lines.push(`日志已按时间保留最近记录（丢弃 ${totalDropped} 条），截断信息已写入 diagnostic-manifest.json。`);
    lines.push(`其中按 24 小时窗口过滤 ${truncation.droppedByWindowEntries} 条，按 5 MB 上限截断 ${truncation.droppedBySizeCapEntries} 条。`);
  } else if (truncation.truncated || truncation.bySizeCap) {
    lines.push('日志已按 5 MB 上限截断最新记录，截断信息已写入 diagnostic-manifest.json。');
  } else {
    lines.push('本次日志未发生时间窗口外过滤或 5 MB 上限截断。');
  }
  if (logsPartialFailure) {
    lines.push('部分日志无法读取，已在清单中标记（详见 diagnostic-manifest.json 的 logs[].readStatus / errorCode）。');
  }
  if (settingsPayload.readStatus !== 'ok') {
    lines.push('部分本地配置无法读取，已在清单中标记（settings-redacted.json 的 readStatus）。');
  }
  lines.push('');
  lines.push('【截图状态】');
  if (screenshot.status === 'captured') {
    const windowLabel = screenshot.capturedWindow === 'exam' ? '考试窗口' : '主界面窗口';
    lines.push(`已附带截图：仅截取当前应用窗口（${windowLabel}），未抓取全屏、副屏或其他应用。`);
    lines.push(`风险提示：${SCREENSHOT_DISCLAIMER}`);
    lines.push('截图未做内容擦除或脱敏，可能包含题目、答案或个人信息。');
  } else if (screenshot.status === 'capture-failed') {
    lines.push(`截图获取失败，诊断包未包含截图（原因已写入清单：${screenshot.errorCode || 'capture-failed'}）。`);
  } else {
    lines.push('未附带截图（考生未勾选）。');
  }
  lines.push('');
  lines.push('【校验方法】');
  lines.push('SHA256SUMS.txt 每行格式为「64 位小写十六进制 SHA-256 + 两个空格 + 相对路径」，覆盖除自身外所有包内文件（含 diagnostic-manifest.json）。');
  lines.push('Windows PowerShell 可执行：Get-FileHash -Algorithm SHA256 <文件>，将结果与 SHA256SUMS.txt 中对应路径的哈希比对；也可使用 7-Zip 解压后用任意 SHA-256 工具核对。');
  lines.push('');
  lines.push('【未包含内容】');
  lines.push('未包含旧版 .txt 诊断信息、原始 data.json、考试列表内容、备份、更新缓存、安装包、原始 session.json 与会话退出码哈希，也未包含考试页面数据、答案、题库、Cookie 或浏览器存储。');
  lines.push('');
  lines.push('【建议排查顺序】');
  lines.push('建议组织者先查看 diagnostic-manifest.json 了解版本、日志截断与截图状态，再按时间线查看 logs/runtime.log 与 logs/audit.log 定位问题。');
  lines.push('');
  return lines.join('\n');
}

function buildManifest(input) {
  const {
    nowMs,
    appVersion,
    trigger,
    errorCategory,
    files,
    logsResult,
    screenshot,
    sessionPayload,
    logsPayload
  } = input;
  const buildType = input.systemInfo && input.systemInfo.app ? input.systemInfo.app.buildType : 'unknown';
  const dev = Boolean(input.systemInfo && input.systemInfo.app && input.systemInfo.app.dev);
  const normalizedCategory = ERROR_CATEGORIES.includes(errorCategory) ? errorCategory : null;
  return {
    format: FORMAT,
    version: FORMAT_VERSION,
    schemaVersion: SCHEMA_VERSION,
    bundleId: crypto.randomUUID(),
    createdAt: formatIsoShanghai(nowMs),
    createdAtMs: nowMs,
    timezone: TIMEZONE,
    appVersion,
    generator: {
      name: APP_NAME,
      version: appVersion,
      electron: process.versions.electron || '',
      chromium: process.versions.chrome || '',
      node: process.versions.node || '',
      v8: process.versions.v8 || '',
      platform: process.platform,
      arch: process.arch,
      buildType,
      dev
    },
    trigger,
    errorCategory: normalizedCategory,
    limits: {
      maxLogBytes: MAX_LOG_BYTES,
      logWindowHours: 24
    },
    sourceRotationLimits: {
      'audit.log': { maxBytes: 512 * 1024, keepEntries: 400 },
      'runtime.log': { maxBytes: 256 * 1024, keepEntries: 500 }
    },
    logWindow: logsResult.logWindow,
    redaction: {
      version: REDACTION_VERSION,
      applied: true,
      rules: redaction.RULES.slice()
    },
    exclusions: EXCLUSIONS.slice(),
    autoUpload: false,
    logs: logsResult.logs,
    logTruncation: logsResult.logTruncation,
    screenshot: {
      requested: screenshot.requested,
      included: screenshot.included,
      status: screenshot.status,
      capturedWindow: screenshot.capturedWindow,
      width: screenshot.width,
      height: screenshot.height,
      format: screenshot.format,
      size: screenshot.size,
      sha256: screenshot.sha256,
      capturedAt: screenshot.capturedAt,
      mayContainExamContent: true,
      disclaimer: SCREENSHOT_DISCLAIMER,
      errorCode: screenshot.errorCode
    },
    session: {
      present: sessionPayload.present === true,
      status: sessionPayload.status
    },
    files
  };
}

function buildSha256Sums(fileEntries) {
  return fileEntries
    .slice()
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((entry) => `${entry.sha256}  ${entry.path}`)
    .join('\n') + '\n';
}

/* =========================================================
   ZIP 回读校验与原子写出
   ========================================================= */

function isSafeAsciiEntryPath(entryPath) {
  if (typeof entryPath !== 'string' || !entryPath) return false;
  if (entryPath.startsWith('/') || entryPath.endsWith('/')) return false;
  if (entryPath.includes('\\') || entryPath.includes('..') || entryPath.includes(':')) return false;
  if (!/^[\x21-\x7e]+$/.test(entryPath)) return false;
  return true;
}

function verifyZipBuffer(buffer, expectedBuffers) {
  let zip;
  try {
    zip = examPackage.readZip(buffer);
  } catch (err) {
    throw new DiagnosticError('verify-failed', ERRORS.verifyFailed);
  }
  if (!zip || !zip.files || (zip.directories && zip.directories.length > 0)) {
    throw new DiagnosticError('verify-failed', ERRORS.verifyFailed);
  }
  const expectedPaths = Array.from(expectedBuffers.keys()).sort();
  const actualPaths = Array.from(zip.files.keys()).sort();
  if (expectedPaths.length !== actualPaths.length) {
    throw new DiagnosticError('verify-failed', ERRORS.verifyFailed);
  }
  for (let i = 0; i < expectedPaths.length; i += 1) {
    if (expectedPaths[i] !== actualPaths[i] || !isSafeAsciiEntryPath(actualPaths[i])) {
      throw new DiagnosticError('verify-failed', ERRORS.verifyFailed);
    }
  }
  for (const entryPath of expectedPaths) {
    const actual = zip.files.get(entryPath);
    const expected = expectedBuffers.get(entryPath);
    if (!Buffer.isBuffer(actual) || !Buffer.isBuffer(expected) || !actual.equals(expected)) {
      throw new DiagnosticError('verify-failed', ERRORS.verifyFailed);
    }
  }

  let manifest;
  try {
    manifest = JSON.parse(zip.files.get('diagnostic-manifest.json').toString('utf8'));
  } catch (err) {
    throw new DiagnosticError('verify-failed', ERRORS.verifyFailed);
  }
  if (
    !manifest ||
    manifest.format !== FORMAT ||
    manifest.version !== FORMAT_VERSION ||
    manifest.schemaVersion !== SCHEMA_VERSION
  ) {
    throw new DiagnosticError('verify-failed', ERRORS.verifyFailed);
  }

  const sumsText = zip.files.get('SHA256SUMS.txt').toString('utf8');
  const sumsMap = new Map();
  const sumLines = sumsText.split(/\r?\n/).filter((line) => line !== '');
  for (const line of sumLines) {
    const match = /^([a-f0-9]{64})  (.+)$/.exec(line);
    if (!match || sumsMap.has(match[2])) {
      throw new DiagnosticError('verify-failed', ERRORS.verifyFailed);
    }
    sumsMap.set(match[2], match[1]);
  }
  const expectedSumPaths = expectedPaths.filter((entryPath) => entryPath !== 'SHA256SUMS.txt').sort();
  if (sumsMap.size !== expectedSumPaths.length) {
    throw new DiagnosticError('verify-failed', ERRORS.verifyFailed);
  }
  for (const entryPath of expectedSumPaths) {
    if (!sumsMap.has(entryPath)) {
      throw new DiagnosticError('verify-failed', ERRORS.verifyFailed);
    }
    const actualSha = examPackage.sha256Hex(zip.files.get(entryPath));
    if (sumsMap.get(entryPath) !== actualSha) {
      throw new DiagnosticError('verify-failed', ERRORS.verifyFailed);
    }
  }
  if (Array.isArray(manifest.files)) {
    for (const item of manifest.files) {
      if (!item || typeof item.path !== 'string') {
        throw new DiagnosticError('verify-failed', ERRORS.verifyFailed);
      }
      if (!zip.files.has(item.path)) {
        throw new DiagnosticError('verify-failed', ERRORS.verifyFailed);
      }
      const actual = zip.files.get(item.path);
      if (item.size !== actual.length || item.sha256 !== examPackage.sha256Hex(actual)) {
        throw new DiagnosticError('verify-failed', ERRORS.verifyFailed);
      }
    }
  }
  return zip;
}

function mapWriteError(err) {
  if (err instanceof DiagnosticError) {
    return err;
  }
  const code = err && err.code ? String(err.code) : '';
  if (code === 'ENOSPC') {
    return new DiagnosticError('disk-full', ERRORS.diskFull);
  }
  if (code === 'EACCES' || code === 'EPERM' || code === 'EBUSY' || code === 'EROFS') {
    return new DiagnosticError('save-permission', ERRORS.savePermission);
  }
  return new DiagnosticError('save-failed', ERRORS.saveFailed);
}

function removeQuietly(target) {
  if (!target) return;
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch (err) {
    // 清理失败仅忽略
  }
}

function cleanupStaleTempDirs(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const root = opts.tmpRoot || os.tmpdir();
  const maxAgeMs = Number.isFinite(Number(opts.maxAgeMs)) ? Number(opts.maxAgeMs) : STALE_TEMP_MAX_AGE_MS;
  const removed = [];
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (err) {
    return removed;
  }
  const now = Date.now();
  for (const entry of entries) {
    if (!entry.name.startsWith(TEMP_PREFIX)) continue;
    const full = path.join(root, entry.name);
    if (path.dirname(full) !== path.resolve(root)) continue;
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch (err) {
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
    if (now - stat.mtimeMs < maxAgeMs) continue;
    try {
      fs.rmSync(full, { recursive: true, force: true });
      removed.push(entry.name);
    } catch (err) {
      console.warn('[diagnostic-bundle] 清理过期临时目录失败：', err && err.message ? err.message : err);
    }
  }
  return removed;
}

/* =========================================================
   主生成流程
   ========================================================= */

async function generateDiagnosticBundle(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const nowMs = Number.isFinite(opts.nowMs) ? Math.round(opts.nowMs) : Date.now();
  const appVersion = getAppVersion(opts.appVersion);
  const trigger = TRIGGERS.includes(opts.trigger) ? opts.trigger : 'settings';
  const errorCategory = ERROR_CATEGORIES.includes(opts.errorCategory) ? opts.errorCategory : null;
  const includeScreenshot = opts.includeScreenshot === true;
  const signal = opts.signal;
  const failMode = typeof opts.failMode === 'string'
    ? opts.failMode
    : (process.env.EXAM_E2E === '1' ? (process.env.EXAM_DIAGNOSTIC_TEST_FAIL || '') : '');
  const captureScreenshot = typeof opts.captureScreenshot === 'function' ? opts.captureScreenshot : null;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {};
  const targetPath = typeof opts.targetPath === 'string' ? opts.targetPath : '';

  if (!targetPath) {
    throw new DiagnosticError('save-failed', ERRORS.saveFailed);
  }

  const emit = (stage, percent, message, detail) => {
    try {
      onProgress({
        stage,
        percent: Math.max(0, Math.min(100, Math.round(percent))),
        message,
        detail: detail == null ? '' : String(detail)
      });
    } catch (err) {
      // 进度回调失败不影响生成
    }
  };

  const tempDir = path.join(os.tmpdir(), `${TEMP_PREFIX}${crypto.randomUUID()}`);
  let tempDirCreated = false;
  let partPath = '';
  let renamed = false;

  try {
    throwIfAborted(signal);
    emit('prepare', 5, '正在准备环境信息…');
    if (failMode === 'tempdir') {
      throw new DiagnosticError('temp-dir', ERRORS.tempDir);
    }
    try {
      fs.mkdirSync(tempDir, { recursive: false, mode: 0o700 });
      tempDirCreated = true;
    } catch (err) {
      throw new DiagnosticError('temp-dir', ERRORS.tempDir);
    }
    throwIfAborted(signal);

    const ctx = redaction.createContext(opts.redactionContext);
    const settingsSnapshot = store.getDiagnosticSettingsSnapshot();

    // 1. 基础环境
    const systemInfo = collectSystemInfo({
      nowMs,
      appVersion,
      elevated: opts.elevated,
      settings: settingsSnapshot.settings || {},
      redactionContext: opts.redactionContext
    });
    emit('prepare', 10, '正在准备环境信息…', '');
    throwIfAborted(signal);
    if (process.env.EXAM_E2E === '1') {
      const testDelay = Number(process.env.EXAM_DIAGNOSTIC_TEST_DELAY_MS);
      if (Number.isFinite(testDelay) && testDelay > 0) {
        await delayWithAbort(testDelay, signal);
      }
    }

    // 2. 最近 24 小时日志
    emit('logs', 15, '正在读取并脱敏最近 24 小时日志…', '');
    const logsResult = processLogs({
      nowMs,
      ctx,
      signal,
      logPaths: opts.logPaths,
      onProgress: (update) => {
        emit('logs', update.percent, '正在读取并脱敏最近 24 小时日志…', update.detail || '');
      }
    });
    emit('logs', 45, '正在读取并脱敏最近 24 小时日志…', `${logsResult.logTruncation.includedEntries} 条`);
    throwIfAborted(signal);

    // 3. 设置与会话
    emit('settings', 48, '正在收集设置与会话元数据…');
    const collectedAt = formatIsoShanghai(nowMs);
    const settingsPayload = buildSettingsPayload(settingsSnapshot, ctx, collectedAt);
    const sessionSnapshot = shellSession.readSessionSnapshot({ now: nowMs });
    const sessionPayload = buildSessionPayload(sessionSnapshot, ctx);
    emit('settings', 60, '正在收集设置与会话元数据…');
    throwIfAborted(signal);

    // 4. 可选截图
    const screenshot = {
      requested: includeScreenshot,
      included: false,
      status: 'not-requested',
      capturedWindow: null,
      width: 0,
      height: 0,
      format: null,
      size: 0,
      sha256: null,
      capturedAt: null,
      mayContainExamContent: true,
      disclaimer: SCREENSHOT_DISCLAIMER,
      errorCode: null,
      buffer: null
    };
    if (includeScreenshot) {
      emit('screenshot', 62, '正在截取当前窗口…');
      try {
        throwIfAborted(signal);
        if (failMode === 'screenshot') {
          throw Object.assign(new Error('simulated-capture-failure'), { code: 'capture-failed' });
        }
        if (!captureScreenshot) {
          throw Object.assign(new Error('capture-unavailable'), { code: 'capture-unavailable' });
        }
        const raw = await captureScreenshot();
        const normalized = normalizeScreenshotResult(raw, nowMs);
        screenshot.included = true;
        screenshot.status = 'captured';
        screenshot.capturedWindow = normalized.capturedWindow;
        screenshot.width = normalized.width;
        screenshot.height = normalized.height;
        screenshot.format = normalized.format;
        screenshot.size = normalized.size;
        screenshot.sha256 = normalized.sha256;
        screenshot.capturedAt = formatIsoShanghai(normalized.capturedAtMs);
        screenshot.buffer = normalized.buffer;
      } catch (err) {
        if (isCancelledError(err)) {
          throw err;
        }
        screenshot.included = false;
        screenshot.status = 'capture-failed';
        screenshot.capturedWindow = null;
        screenshot.width = 0;
        screenshot.height = 0;
        screenshot.format = null;
        screenshot.size = 0;
        screenshot.sha256 = null;
        screenshot.capturedAt = null;
        screenshot.errorCode = err && err.code ? String(err.code) : 'capture-failed';
      }
      emit('screenshot', 74, '正在截取当前窗口…');
      throwIfAborted(signal);
    }

    // 5. 组装载荷文件
    emit('packaging', 77, '正在打包并校验诊断包…');
    const readmeText = redaction.redactString(buildReadme({
      nowMs,
      appVersion,
      trigger,
      logsResult,
      settingsPayload,
      sessionPayload,
      screenshot,
      logsPartialFailure: logsResult.logsPartialFailure
    }), ctx);

    const payloadFiles = [
      {
        path: 'system-info.json',
        data: Buffer.from(JSON.stringify(systemInfo, null, 2) + '\n', 'utf8'),
        required: true
      },
      {
        path: 'logs/audit.log',
        data: logsResult.contents.audit,
        required: true
      },
      {
        path: 'logs/runtime.log',
        data: logsResult.contents.runtime,
        required: true
      }
    ];
    if (logsResult.bootstrapIncluded && logsResult.contents.bootstrap) {
      payloadFiles.push({
        path: 'logs/package-bootstrap.log',
        data: logsResult.contents.bootstrap,
        required: false
      });
    }
    payloadFiles.push({
      path: 'settings-redacted.json',
      data: Buffer.from(JSON.stringify(settingsPayload, null, 2) + '\n', 'utf8'),
      required: true
    });
    payloadFiles.push({
      path: 'session.json',
      data: Buffer.from(JSON.stringify(sessionPayload, null, 2) + '\n', 'utf8'),
      required: true
    });
    if (screenshot.included && screenshot.buffer) {
      payloadFiles.push({
        path: 'screenshots/screenshot.png',
        data: screenshot.buffer,
        required: false
      });
    }
    payloadFiles.push({
      path: 'README.txt',
      data: Buffer.from(readmeText, 'utf8'),
      required: true
    });

    const filesManifest = payloadFiles.map((file) => ({
      path: file.path,
      size: file.data.length,
      sha256: examPackage.sha256Hex(file.data),
      required: file.required === true,
      present: true
    }));

    const manifest = buildManifest({
      nowMs,
      appVersion,
      trigger,
      errorCategory,
      files: filesManifest,
      logsResult,
      screenshot,
      sessionPayload,
      logsPayload: settingsPayload,
      systemInfo
    });
    const manifestBuffer = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');

    const fileBuffers = new Map();
    for (const file of payloadFiles) {
      fileBuffers.set(file.path, file.data);
    }
    fileBuffers.set('diagnostic-manifest.json', manifestBuffer);

    const sumEntries = Array.from(fileBuffers.keys()).map((entryPath) => ({
      path: entryPath,
      sha256: examPackage.sha256Hex(fileBuffers.get(entryPath))
    }));
    const sumsBuffer = Buffer.from(buildSha256Sums(sumEntries), 'utf8');
    fileBuffers.set('SHA256SUMS.txt', sumsBuffer);

    const zipOrder = [
      'diagnostic-manifest.json',
      'system-info.json',
      'logs/audit.log',
      'logs/runtime.log'
    ];
    if (fileBuffers.has('logs/package-bootstrap.log')) {
      zipOrder.push('logs/package-bootstrap.log');
    }
    zipOrder.push('settings-redacted.json', 'session.json');
    if (fileBuffers.has('screenshots/screenshot.png')) {
      zipOrder.push('screenshots/screenshot.png');
    }
    zipOrder.push('README.txt', 'SHA256SUMS.txt');

    throwIfAborted(signal);
    emit('packaging', 82, '正在打包并校验诊断包…');
    if (failMode === 'zipwrite') {
      throw new DiagnosticError('zip-write', ERRORS.buildFailed);
    }
    let zipBuffer;
    try {
      zipBuffer = examPackage.createZip(
        zipOrder.map((entryPath) => ({ path: entryPath, data: fileBuffers.get(entryPath) }))
      );
    } catch (err) {
      throw new DiagnosticError('zip-write', ERRORS.buildFailed);
    }

    const tempZipPath = path.join(tempDir, 'diagnostic.zip');
    try {
      fs.writeFileSync(tempZipPath, zipBuffer);
    } catch (err) {
      throw mapWriteError(err);
    }
    throwIfAborted(signal);

    // 6. 回读校验
    emit('packaging', 88, '正在打包并校验诊断包…');
    let tempZipBuffer;
    try {
      tempZipBuffer = fs.readFileSync(tempZipPath);
    } catch (err) {
      throw new DiagnosticError('verify-failed', ERRORS.verifyFailed);
    }
    if (failMode === 'verify' && tempZipBuffer.length > 0) {
      tempZipBuffer = Buffer.from(tempZipBuffer);
      tempZipBuffer[tempZipBuffer.length - 1] ^= 0xff;
    }
    verifyZipBuffer(tempZipBuffer, fileBuffers);
    emit('packaging', 94, '正在打包并校验诊断包…');

    // 7. 原子写出 .part-<uuid> → rename
    throwIfAborted(signal);
    emit('writing', 95, '正在保存诊断包…');
    partPath = `${targetPath}.part-${crypto.randomUUID()}`;
    try {
      if (failMode === 'enospc') {
        throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
      }
      if (failMode === 'eacces') {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      }
      fs.writeFileSync(partPath, tempZipBuffer);
      try {
        const fd = fs.openSync(partPath, 'r+');
        try {
          fs.fsyncSync(fd);
        } catch (err) {
          // 部分平台不支持 fsync，忽略
        }
        fs.closeSync(fd);
      } catch (err) {
        // fsync 不可用时忽略
      }
      throwIfAborted(signal);
      if (failMode === 'rename') {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      }
      fs.renameSync(partPath, targetPath);
      renamed = true;
    } catch (err) {
      if (isCancelledError(err)) {
        throw err;
      }
      throw mapWriteError(err);
    }
    emit('writing', 100, '正在保存诊断包…', '');

    const totalDropped = logsResult.totalDropped;
    return {
      ok: true,
      path: targetPath,
      fileName: path.basename(targetPath),
      bytes: tempZipBuffer.length,
      appVersion,
      trigger,
      createdAt: formatIsoShanghai(nowMs),
      logTruncation: logsResult.logTruncation,
      logsTruncated: totalDropped > 0 || logsResult.logTruncation.truncated === true,
      includedLogEntries: logsResult.logTruncation.includedEntries,
      droppedEntries: totalDropped,
      hasScreenshot: screenshot.included,
      screenshotStatus: screenshot.status,
      screenshotErrorCode: screenshot.errorCode,
      logsPartialFailure: logsResult.logsPartialFailure,
      settingsReadStatus: settingsPayload.readStatus,
      sessionStatus: sessionPayload.status,
      manifest
    };
  } catch (err) {
    if (isCancelledError(err)) {
      throw err instanceof DiagnosticError ? err : makeAbortError();
    }
    if (err instanceof DiagnosticError) {
      throw err;
    }
    throw new DiagnosticError('build-failed', ERRORS.buildFailed);
  } finally {
    if (partPath && !renamed) {
      try {
        fs.unlinkSync(partPath);
      } catch (err) {
        // 忽略临时文件清理失败
      }
    }
    if (tempDirCreated) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch (err) {
        console.warn('[diagnostic-bundle] 清理临时目录失败：', err && err.message ? err.message : err);
      }
    }
  }
}

module.exports = {
  FORMAT,
  FORMAT_VERSION,
  SCHEMA_VERSION,
  REDACTION_VERSION,
  MAX_LOG_BYTES,
  LOG_WINDOW_MS,
  FUTURE_TOLERANCE_MS,
  TEMP_PREFIX,
  SCREENSHOT_MAX_RAW_BYTES,
  SCREENSHOT_MAX_BYTES,
  SCREENSHOT_MAX_EDGE,
  SCREENSHOT_DISCLAIMER,
  TRIGGERS,
  ERROR_CATEGORIES,
  EXCLUSIONS,
  ERRORS,
  DiagnosticError,
  formatIsoShanghai,
  formatShanghaiStamp,
  buildDefaultFileName,
  collectSystemInfo,
  resolveBootstrapLogPath,
  processLogs,
  buildSettingsPayload,
  buildSessionPayload,
  buildReadme,
  verifyZipBuffer,
  cleanupStaleTempDirs,
  generateDiagnosticBundle
};
