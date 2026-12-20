'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 内置考试：固定置顶，不可修改/删除
const BUILTIN_EXAM = {
  id: 'builtin-chuangxindui-test',
  name: '创新队测试网页',
  url: 'https://kh.cxdx.dpdns.org/',
  icon: '',
  builtin: true,
  createdAt: 0
};

const DATA_FILE = 'data.json';
const BACKUP_DIR = 'backups';
const BACKUP_PATTERN = /^data-\d{8}-\d{6}-\d{3}(?:-\d+)?\.json$/;
const LOG_DIR = 'logs';
const AUDIT_LOG_FILE = 'audit.log';
const AUDIT_LOG_MAX_BYTES = 512 * 1024;
// 更新与启动日志：独立于审计日志，供设置页「更新与启动日志」面板读取
const RUNTIME_LOG_FILE = 'runtime.log';
const RUNTIME_LOG_MAX_BYTES = 256 * 1024;
const RUNTIME_LOG_KEEP_LINES = 500;
const RUNTIME_LOG_CATEGORIES = ['update', 'startup'];
const RUNTIME_LOG_LEVELS = ['info', 'success', 'warn', 'error'];
const PROFILE_FORMAT = 'cxdprofile';
const PROFILE_VERSION = 1;
// 2.5.0 考试包配置格式（后缀仍为 .cxdprofile，但 format 不同，旧客户端会在格式校验处明确失败）
const PACKAGE_FORMAT = 'cxdexam-package';
const PACKAGE_SCHEMA_VERSION = 3;
const PACKAGE_MIN_SCHEMA_VERSION = 2;
const PACKAGE_MAX_SESSIONS = 8;
const TIME_WINDOW_MODES = ['advisory', 'strict'];
// 考试包设置快照白名单（共 22 个顶层字段）；新增设置默认不进入包
const PACKAGE_SETTINGS_WHITELIST = [
  'theme',
  'accentColor',
  'uiScale',
  'compactMode',
  'highContrast',
  'closeBehavior',
  'trayAction',
  'startMinimized',
  'startMaximized',
  'rememberWindow',
  'examSort',
  'examView',
  'skipExamConfirm',
  'exitExamAction',
  'notifications',
  'patrolEnabled',
  'keyboardLockEnabled',
  'updateCheckMode',
  'autoDownloadUpdate',
  'autoInstallOnQuit',
  'autoBackup',
  'backupLimit'
];
// 诊断包设置白名单（共 23 个顶层字段，含 launchOnBoot）；新增设置默认不进入诊断包
const DIAGNOSTIC_SETTINGS_WHITELIST = [
  'theme',
  'closeBehavior',
  'uiScale',
  'updateCheckMode',
  'autoDownloadUpdate',
  'notifications',
  'trayAction',
  'launchOnBoot',
  'startMinimized',
  'startMaximized',
  'rememberWindow',
  'examSort',
  'examView',
  'accentColor',
  'compactMode',
  'highContrast',
  'skipExamConfirm',
  'exitExamAction',
  'autoBackup',
  'backupLimit',
  'patrolEnabled',
  'keyboardLockEnabled',
  'autoInstallOnQuit'
];
const PACKAGE_ERRORS = {
  damaged: '考试包文件不完整或已损坏，请联系组织者重新获取考试包。',
  mismatch: '考试包清单与配置不一致，请联系组织者重新获取考试包。',
  schemaTooHigh: '考试包版本过高，请升级创新队考试系统后重试。',
  examInvalid: '考试包必须且只能包含一场有效考试。',
  entryMismatch: '考试包入口与考试信息不一致，请联系组织者重新获取考试包。',
  timeWindowInvalid: '考试包时间窗口格式无效，请联系组织者重新获取考试包。',
  formatInvalid: '考试包格式或版本无效，请联系组织者重新获取考试包。',
  configInvalid: '考试包配置无效，请联系组织者重新获取考试包。',
  clientTooLow: '当前客户端版本过低，请升级创新队考试系统后重试。',
  profileGuide: '这是考试包配置文件，请解压考试包后双击「一键开考.cmd」'
};
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})$/;
const SHA256_HEX = /^[a-fA-F0-9]{64}$/;
const SHA512_HEX = /^[a-fA-F0-9]{128}$/;
const GROUP_MAX = 30;
const TAG_MAX_COUNT = 10;
const TAG_MAX_LENGTH = 20;
const NOTES_MAX = 500;
const BULK_MAX_ROWS = 500;
const THEMES = ['light', 'dark', 'system'];
const CLOSE_BEHAVIORS = ['tray', 'quit'];
const DEFAULT_CLOSE_BEHAVIOR = 'tray';
const UI_SCALES = [100, 110, 125];
const UPDATE_CHECK_MODES = ['auto', 'notify', 'manual'];
const TRAY_ACTIONS = ['openApp', 'openSettings', 'none'];
const EXAM_SORTS = ['custom', 'recent', 'name'];
const EXAM_VIEWS = ['grid', 'list'];
const LAST_VIEWS = ['home', 'settings'];
const ACCENT_COLORS = ['blue', 'green', 'purple'];
const EXIT_EXAM_ACTIONS = ['hide', 'home'];
const BACKUP_LIMITS = [5, 10, 20];
const NOTIFICATION_KEYS = ['hideToTray', 'examExit', 'updateDoneSound', 'examExitSound', 'silent'];
const NOTIFICATION_DEFAULTS = {
  hideToTray: true,
  examExit: true,
  updateDoneSound: false,
  examExitSound: false,
  silent: false
};

function dataDir() {
  // EXAM_DATA_DIR 仅用于临时脚本/自测，正式运行取 userData
  if (process.env.EXAM_DATA_DIR) return process.env.EXAM_DATA_DIR;
  return require('electron').app.getPath('userData');
}

function dataFile() {
  return path.join(dataDir(), DATA_FILE);
}

function backupDir() {
  return path.join(dataDir(), BACKUP_DIR);
}

// 统一的设置字段清洗：用于加载、配置方案解析与导入
function sanitizeSettings(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const uiScale = Number(source.uiScale);
  const backupLimit = Number(source.backupLimit);

  return {
    theme: THEMES.includes(source.theme) ? source.theme : 'light',
    closeBehavior: CLOSE_BEHAVIORS.includes(source.closeBehavior)
      ? source.closeBehavior
      : DEFAULT_CLOSE_BEHAVIOR,
    uiScale: UI_SCALES.includes(uiScale) ? uiScale : 100,
    updateCheckMode: UPDATE_CHECK_MODES.includes(source.updateCheckMode)
      ? source.updateCheckMode
      : 'auto',
    autoDownloadUpdate: normalizeBoolean(source.autoDownloadUpdate, false),
    notifications: sanitizeNotifications(source.notifications),
    trayAction: TRAY_ACTIONS.includes(source.trayAction) ? source.trayAction : 'openApp',
    launchOnBoot: normalizeBoolean(source.launchOnBoot, false),
    startMinimized: normalizeBoolean(source.startMinimized, false),
    startMaximized: normalizeBoolean(source.startMaximized, false),
    rememberWindow: normalizeBoolean(source.rememberWindow, true),
    examSort: EXAM_SORTS.includes(source.examSort) ? source.examSort : 'custom',
    examView: EXAM_VIEWS.includes(source.examView) ? source.examView : 'grid',
    accentColor: ACCENT_COLORS.includes(source.accentColor) ? source.accentColor : 'blue',
    compactMode: normalizeBoolean(source.compactMode, false),
    highContrast: normalizeBoolean(source.highContrast, false),
    skipExamConfirm: normalizeBoolean(source.skipExamConfirm, false),
    exitExamAction: EXIT_EXAM_ACTIONS.includes(source.exitExamAction) ? source.exitExamAction : 'hide',
    autoBackup: normalizeBoolean(source.autoBackup, true),
    backupLimit: BACKUP_LIMITS.includes(backupLimit) ? backupLimit : 10,
    patrolEnabled: normalizeBoolean(source.patrolEnabled, true),
    keyboardLockEnabled: normalizeBoolean(source.keyboardLockEnabled, true),
    autoInstallOnQuit: normalizeBoolean(source.autoInstallOnQuit, false)
  };
}

// 考试分组/标签/须知/单场防作弊策略的通用清洗
function sanitizeText(value, maxLength) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return '';
  return Array.from(text).slice(0, maxLength).join('');
}

function sanitizeTags(raw) {
  let source = [];
  if (Array.isArray(raw)) {
    source = raw;
  } else if (typeof raw === 'string') {
    source = raw.split(/[,，;；|]/);
  }

  const seen = new Set();
  const result = [];
  for (const item of source) {
    const tag = sanitizeText(item, TAG_MAX_LENGTH);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    result.push(tag);
    if (result.length >= TAG_MAX_COUNT) break;
  }
  return result;
}

function sanitizePolicyValue(value) {
  if (value === true) return true;
  if (value === false) return false;
  return null;
}

function defaultData() {
  return {
    version: 1,
    ...sanitizeSettings({}),
    examOrder: [],
    windowBounds: null,
    lastView: 'home',
    exams: []
  };
}

// 布尔值容错：非布尔时回退默认值
function normalizeBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function sanitizeNotifications(raw) {
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    hideToTray: normalizeBoolean(source.hideToTray, NOTIFICATION_DEFAULTS.hideToTray),
    examExit: normalizeBoolean(source.examExit, NOTIFICATION_DEFAULTS.examExit),
    updateDoneSound: normalizeBoolean(source.updateDoneSound, NOTIFICATION_DEFAULTS.updateDoneSound),
    examExitSound: normalizeBoolean(source.examExitSound, NOTIFICATION_DEFAULTS.examExitSound),
    silent: normalizeBoolean(source.silent, NOTIFICATION_DEFAULTS.silent)
  };
}

function sanitizeWindowBounds(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const width = Number(raw.width);
  const height = Number(raw.height);
  const x = Number(raw.x);
  const y = Number(raw.y);

  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

  return {
    width: Math.round(width),
    height: Math.round(height),
    x: Math.round(x),
    y: Math.round(y),
    maximized: raw.maximized === true
  };
}

// 归一化自定义顺序：过滤非法与已删除 id，去重，缺失项按创建时间倒序补到末尾
function buildExamOrder(rawOrder, exams) {
  const existing = new Set(exams.map((exam) => exam.id));
  const seen = new Set();
  const result = [];

  if (Array.isArray(rawOrder)) {
    rawOrder.forEach((id) => {
      if (typeof id === 'string' && existing.has(id) && !seen.has(id)) {
        seen.add(id);
        result.push(id);
      }
    });
  }

  exams
    .filter((exam) => !seen.has(exam.id))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .forEach((exam) => result.push(exam.id));

  return result;
}

// 收藏常数置顶：在已排好的列表内稳定地把收藏项提到前面
function applyFavoriteOrder(list) {
  const favorites = [];
  const normal = [];
  list.forEach((exam) => {
    if (exam.favorite === true) favorites.push(exam);
    else normal.push(exam);
  });
  return favorites.concat(normal);
}

// 按当前排序设置排列自定义考试；内置考试由调用方固定放在最前
function sortCustomExams(exams, data) {
  let list = exams.slice();

  if (data.examSort === 'name') {
    list.sort((a, b) => {
      const byName = a.name.localeCompare(b.name, 'zh-CN');
      return byName !== 0 ? byName : (b.createdAt || 0) - (a.createdAt || 0);
    });
  } else if (data.examSort === 'recent') {
    list.sort((a, b) => {
      const byRecent = (b.lastUsedAt || 0) - (a.lastUsedAt || 0);
      return byRecent !== 0 ? byRecent : (b.createdAt || 0) - (a.createdAt || 0);
    });
  } else {
    const order = buildExamOrder(data.examOrder, list);
    const index = new Map(order.map((id, position) => [id, position]));
    list.sort((a, b) => {
      const left = index.has(a.id) ? index.get(a.id) : Number.MAX_SAFE_INTEGER;
      const right = index.has(b.id) ? index.get(b.id) : Number.MAX_SAFE_INTEGER;
      if (left !== right) return left - right;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
  }

  return applyFavoriteOrder(list);
}

function isHttpUrl(value) {
  if (typeof value !== 'string' || !value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (err) {
    return false;
  }
}

// 校验并归一化表单输入
function validateInput(input) {
  const source = input && typeof input === 'object' ? input : {};
  const name = typeof source.name === 'string' ? source.name.trim() : '';
  const url = typeof source.url === 'string' ? source.url.trim() : '';
  const icon = typeof source.icon === 'string' ? source.icon.trim() : '';

  if (!name) return { ok: false, error: '请填写考试名称' };
  if (name.length > 50) return { ok: false, error: '考试名称不能超过 50 个字符' };
  if (!url) return { ok: false, error: '请填写考试网页地址' };
  if (!isHttpUrl(url)) return { ok: false, error: '考试网页地址必须是 http 或 https 地址' };
  if (icon && !isHttpUrl(icon)) return { ok: false, error: '网页图标必须是 http 或 https 地址' };

  return {
    ok: true,
    name,
    url,
    icon,
    group: sanitizeText(source.group, GROUP_MAX),
    tags: sanitizeTags(source.tags),
    favorite: source.favorite === true,
    notes: sanitizeText(source.notes, NOTES_MAX),
    patrolEnabled: sanitizePolicyValue(source.patrolEnabled),
    keyboardLockEnabled: sanitizePolicyValue(source.keyboardLockEnabled)
  };
}

// 清洗单条自定义考试；非法返回 null
function sanitizeExam(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!name || name.length > 50) return null;
  if (!isHttpUrl(url)) return null;

  let id;
  if (typeof raw.id === 'string' && raw.id.trim()) id = raw.id.trim();
  else if (raw.id === undefined || raw.id === null || raw.id === '') id = crypto.randomUUID();
  else return null;
  if (id === BUILTIN_EXAM.id) return null;

  const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
    ? raw.createdAt
    : Date.now();
  const lastUsedAt = typeof raw.lastUsedAt === 'number' && Number.isFinite(raw.lastUsedAt) && raw.lastUsedAt > 0
    ? raw.lastUsedAt
    : 0;
  const icon = typeof raw.icon === 'string' && (raw.icon === '' || isHttpUrl(raw.icon)) ? raw.icon : '';

  return {
    id,
    name,
    url,
    icon,
    createdAt,
    lastUsedAt,
    group: sanitizeText(raw.group, GROUP_MAX),
    tags: sanitizeTags(raw.tags),
    favorite: raw.favorite === true,
    notes: sanitizeText(raw.notes, NOTES_MAX),
    patrolEnabled: sanitizePolicyValue(raw.patrolEnabled),
    keyboardLockEnabled: sanitizePolicyValue(raw.keyboardLockEnabled),
    timeWindow: sanitizeExamTimeWindow(raw.timeWindow)
  };
}

function backupBrokenFile(file) {
  try {
    fs.renameSync(file, `${file}.bak-${Date.now()}`);
  } catch (err) {
    // 备份失败忽略，仍回退默认值
  }
}

// 归一化完整数据对象；结构非法返回 null
function normalizeData(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      (parsed.exams !== undefined && !Array.isArray(parsed.exams))) {
    return null;
  }

  const exams = [];
  const seen = new Set();
  (parsed.exams || []).forEach((raw) => {
    const exam = sanitizeExam(raw);
    if (exam && !seen.has(exam.id)) {
      seen.add(exam.id);
      exams.push(exam);
    }
  });

  return {
    version: 1,
    ...sanitizeSettings(parsed),
    examOrder: buildExamOrder(parsed.examOrder, exams),
    windowBounds: sanitizeWindowBounds(parsed.windowBounds),
    lastView: LAST_VIEWS.includes(parsed.lastView) ? parsed.lastView : 'home',
    exams
  };
}

// 读取数据；任何异常都回退默认值，绝不抛出
function load() {
  const file = dataFile();
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return defaultData();
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    backupBrokenFile(file);
    return defaultData();
  }

  const normalized = normalizeData(parsed);
  if (!normalized) {
    backupBrokenFile(file);
    return defaultData();
  }
  return normalized;
}

const SAVE_FAILED_ERROR = '保存失败，请检查磁盘或安全软件后重试';

// 原子写入：先写临时文件再重命名；失败时降级直接覆盖写入，两者都失败返回 false
function save(data) {
  const file = dataFile();
  const tmp = `${file}.tmp`;
  const text = JSON.stringify(data, null, 2);

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch (err) {
    console.warn('[store] 原子保存失败，尝试直接写入：', err && err.message);
  }

  try {
    fs.writeFileSync(file, text, 'utf8');
    return true;
  } catch (err) {
    console.warn('[store] 保存数据失败：', err && err.message);
    return false;
  }
}

function listExams() {
  const data = load();
  return [BUILTIN_EXAM, ...sortCustomExams(data.exams, data)];
}

// 诊断包只读快照：直接读取 data.json，不触发 backupBrokenFile/load 的副作用，
// 只输出白名单设置与考试数量，不包含 exams 列表、窗口位置或路径。
function getDiagnosticSettingsSnapshot() {
  const file = dataFile();
  const emptyCounts = { totalExams: 0, customExams: 0, builtinExams: 0 };
  const safeDefaults = sanitizeSettings({});
  const pickWhitelist = (source) => {
    const cleaned = sanitizeSettings(source);
    const result = {};
    DIAGNOSTIC_SETTINGS_WHITELIST.forEach((key) => {
      if (key === 'notifications') {
        result.notifications = { ...cleaned.notifications };
      } else if (cleaned[key] !== undefined) {
        result[key] = cleaned[key];
      }
    });
    return result;
  };

  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      const customExams = 0;
      return {
        readStatus: 'ok',
        settings: pickWhitelist(safeDefaults),
        counts: { totalExams: customExams + 1, customExams, builtinExams: 1 }
      };
    }
    return {
      readStatus: 'unreadable',
      settings: null,
      counts: emptyCounts,
      errorCode: err && err.code ? String(err.code) : 'read-error'
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { readStatus: 'corrupt', settings: null, counts: emptyCounts };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      (parsed.exams !== undefined && !Array.isArray(parsed.exams))) {
    return { readStatus: 'corrupt', settings: null, counts: emptyCounts };
  }

  const rawExams = Array.isArray(parsed.exams) ? parsed.exams : [];
  const customExams = rawExams.filter((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const url = typeof raw.url === 'string' ? raw.url.trim() : '';
    return Boolean(name) && name.length <= 50 && isHttpUrl(url);
  }).length;
  return {
    readStatus: 'ok',
    settings: pickWhitelist(parsed),
    counts: { totalExams: customExams + 1, customExams, builtinExams: 1 }
  };
}

function getState() {
  const data = load();
  return {
    ...data,
    notifications: { ...data.notifications },
    examOrder: data.examOrder.slice(),
    windowBounds: data.windowBounds ? { ...data.windowBounds } : null,
    exams: [BUILTIN_EXAM, ...sortCustomExams(data.exams, data)]
  };
}

function addExam(input) {
  const checked = validateInput(input);
  if (!checked.ok) return { ok: false, error: checked.error };

  const data = load();
  const exam = {
    id: crypto.randomUUID(),
    name: checked.name,
    url: checked.url,
    icon: checked.icon,
    createdAt: Date.now(),
    lastUsedAt: 0,
    group: checked.group,
    tags: checked.tags,
    favorite: checked.favorite,
    notes: checked.notes,
    patrolEnabled: checked.patrolEnabled,
    keyboardLockEnabled: checked.keyboardLockEnabled,
    timeWindow: null
  };
  data.exams.push(exam);
  data.examOrder = buildExamOrder([exam.id, ...data.examOrder], data.exams);
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true };
}

function updateExam(id, payload) {
  if (id === BUILTIN_EXAM.id) return { ok: false, error: '内置考试不可修改' };

  const data = load();
  const index = data.exams.findIndex((item) => item.id === id);
  if (index === -1) return { ok: false, error: '考试不存在' };

  const base = data.exams[index];
  const baseWindow = resolveExamTimeWindow(base);
  const source = payload && typeof payload === 'object' ? payload : {};
  // 严格时间窗口考试：网址与时间窗口不可由客户端编辑，即使渲染进程被绕过也以原记录为准
  const effectivePayload = baseWindow && baseWindow.mode === 'strict' && source.url !== undefined
    ? { ...source, url: base.url }
    : payload;
  const checked = validateInput(effectivePayload);
  if (!checked.ok) return { ok: false, error: checked.error };

  const exam = {
    ...base,
    name: checked.name,
    url: checked.url,
    icon: checked.icon,
    group: source.group !== undefined ? checked.group : base.group,
    tags: source.tags !== undefined ? checked.tags : base.tags,
    favorite: source.favorite !== undefined ? checked.favorite : base.favorite,
    notes: source.notes !== undefined ? checked.notes : base.notes,
    patrolEnabled: source.patrolEnabled !== undefined ? checked.patrolEnabled : base.patrolEnabled,
    keyboardLockEnabled: source.keyboardLockEnabled !== undefined
      ? checked.keyboardLockEnabled
      : base.keyboardLockEnabled,
    timeWindow: baseWindow
  };
  data.exams[index] = exam;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, exam };
}

function removeExam(id) {
  if (id === BUILTIN_EXAM.id) return { ok: false, error: '内置考试不可删除' };

  const data = load();
  const exams = data.exams.filter((item) => item.id !== id);
  if (exams.length === data.exams.length) return { ok: false, error: '考试不存在' };

  data.exams = exams;
  data.examOrder = buildExamOrder(data.examOrder, exams);
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true };
}

function setTheme(theme) {
  if (!THEMES.includes(theme)) return { ok: false, error: '无效的主题' };

  const data = load();
  data.theme = theme;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, theme };
}

function getTheme() {
  return load().theme;
}

function getCloseBehavior() {
  return load().closeBehavior;
}

function setCloseBehavior(value) {
  if (!CLOSE_BEHAVIORS.includes(value)) return { ok: false, error: '无效的关闭行为' };

  const data = load();
  data.closeBehavior = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, closeBehavior: value };
}

function getUiScale() {
  return load().uiScale;
}

function setUiScale(value) {
  const scale = Number(value);
  if (!UI_SCALES.includes(scale)) return { ok: false, error: '无效的界面缩放' };

  const data = load();
  data.uiScale = scale;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, uiScale: scale };
}

function getUpdateCheckMode() {
  return load().updateCheckMode;
}

function setUpdateCheckMode(value) {
  if (!UPDATE_CHECK_MODES.includes(value)) return { ok: false, error: '无效的更新检测方式' };

  const data = load();
  data.updateCheckMode = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, updateCheckMode: value };
}

function getNotifications() {
  return { ...load().notifications };
}

function setNotification(key, value) {
  if (!NOTIFICATION_KEYS.includes(key) || typeof value !== 'boolean') {
    return { ok: false, error: '无效的通知设置' };
  }

  const data = load();
  const notifications = { ...data.notifications, [key]: value };
  data.notifications = notifications;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, notifications: { ...notifications } };
}

function getTrayAction() {
  return load().trayAction;
}

function setTrayAction(value) {
  if (!TRAY_ACTIONS.includes(value)) return { ok: false, error: '无效的托盘动作' };

  const data = load();
  data.trayAction = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, trayAction: value };
}

function getLaunchOnBoot() {
  return load().launchOnBoot;
}

function setLaunchOnBoot(value) {
  if (typeof value !== 'boolean') return { ok: false, error: '无效的开机自启动设置' };

  const data = load();
  data.launchOnBoot = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, launchOnBoot: value };
}

function getStartMinimized() {
  return load().startMinimized;
}

function setStartMinimized(value) {
  if (typeof value !== 'boolean') return { ok: false, error: '无效的启动方式' };

  const data = load();
  data.startMinimized = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, startMinimized: value };
}

function getRememberWindow() {
  return load().rememberWindow;
}

function setRememberWindow(value) {
  if (typeof value !== 'boolean') return { ok: false, error: '无效的窗口记忆设置' };

  const data = load();
  data.rememberWindow = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, rememberWindow: value };
}

function getExamSort() {
  return load().examSort;
}

function setExamSort(value) {
  if (!EXAM_SORTS.includes(value)) return { ok: false, error: '无效的排序方式' };

  const data = load();
  data.examSort = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, examSort: value };
}

function getExamView() {
  return load().examView;
}

function setExamView(value) {
  if (!EXAM_VIEWS.includes(value)) return { ok: false, error: '无效的列表视图' };

  const data = load();
  data.examView = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, examView: value };
}

function setExamOrder(ids) {
  if (!Array.isArray(ids)) return { ok: false, error: '无效的考试顺序' };

  const data = load();
  const order = buildExamOrder(ids, data.exams);
  data.examOrder = order;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, examOrder: order.slice() };
}

function getLastView() {
  return load().lastView;
}

function setLastView(value) {
  if (!LAST_VIEWS.includes(value)) return { ok: false, error: '无效的页面' };

  const data = load();
  data.lastView = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, lastView: value };
}

function getWindowBounds() {
  return load().windowBounds;
}

function setWindowBounds(bounds) {
  const normalized = sanitizeWindowBounds(bounds);
  if (!normalized) return { ok: false, error: '无效的窗口位置' };

  const data = load();
  data.windowBounds = normalized;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, windowBounds: { ...normalized } };
}

// 记录考试最近使用时间，用于「最近使用」排序；内置考试不进自定义列表
function markExamUsed(id) {
  const data = load();
  const index = data.exams.findIndex((item) => item.id === id);
  if (index === -1) return { ok: false, error: '考试不存在' };

  data.exams[index] = { ...data.exams[index], lastUsedAt: Date.now() };
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true };
}

function setAccentColor(value) {
  if (!ACCENT_COLORS.includes(value)) return { ok: false, error: '无效的强调色' };

  const data = load();
  data.accentColor = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, accentColor: value };
}

function setCompactMode(value) {
  if (typeof value !== 'boolean') return { ok: false, error: '无效的紧凑布局设置' };

  const data = load();
  data.compactMode = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, compactMode: value };
}

function setHighContrast(value) {
  if (typeof value !== 'boolean') return { ok: false, error: '无效的高对比度设置' };

  const data = load();
  data.highContrast = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, highContrast: value };
}

function getStartMaximized() {
  return load().startMaximized;
}

function setStartMaximized(value) {
  if (typeof value !== 'boolean') return { ok: false, error: '无效的启动最大化设置' };

  const data = load();
  data.startMaximized = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, startMaximized: value };
}

function getSkipExamConfirm() {
  return load().skipExamConfirm;
}

function getExitExamAction() {
  return load().exitExamAction;
}

function getAutoDownloadUpdate() {
  return load().autoDownloadUpdate;
}

function setSkipExamConfirm(value) {
  if (typeof value !== 'boolean') return { ok: false, error: '无效的考试确认设置' };

  const data = load();
  data.skipExamConfirm = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, skipExamConfirm: value };
}

function setExitExamAction(value) {
  if (!EXIT_EXAM_ACTIONS.includes(value)) return { ok: false, error: '无效的退出考试行为' };

  const data = load();
  data.exitExamAction = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, exitExamAction: value };
}

function setAutoDownloadUpdate(value) {
  if (typeof value !== 'boolean') return { ok: false, error: '无效的自动下载更新设置' };

  const data = load();
  data.autoDownloadUpdate = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, autoDownloadUpdate: value };
}

function setAutoBackup(value) {
  if (typeof value !== 'boolean') return { ok: false, error: '无效的自动备份设置' };

  const data = load();
  data.autoBackup = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, autoBackup: value };
}

function setBackupLimit(value) {
  const limit = Number(value);
  if (!BACKUP_LIMITS.includes(limit)) return { ok: false, error: '无效的备份保留数量' };

  const data = load();
  data.backupLimit = limit;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, backupLimit: limit };
}

// 恢复默认设置：保留考试列表与自定义顺序
function resetSettings() {
  const data = load();
  if (data.autoBackup) {
    createBackup();
  }
  const defaults = defaultData();
  const next = {
    ...defaults,
    exams: data.exams,
    examOrder: data.examOrder,
    windowBounds: null,
    lastView: 'home'
  };
  if (!save(next)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true };
}

function getExam(id) {
  return listExams().find((item) => item.id === id) || null;
}

function getPatrolEnabled() {
  return load().patrolEnabled;
}

function setPatrolEnabled(value) {
  if (typeof value !== 'boolean') return { ok: false, error: '无效的全屏置顶巡检设置' };

  const data = load();
  data.patrolEnabled = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, patrolEnabled: value };
}

function getKeyboardLockEnabled() {
  return load().keyboardLockEnabled;
}

function setKeyboardLockEnabled(value) {
  if (typeof value !== 'boolean') return { ok: false, error: '无效的键盘锁定设置' };

  const data = load();
  data.keyboardLockEnabled = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, keyboardLockEnabled: value };
}

function getAutoInstallOnQuit() {
  return load().autoInstallOnQuit;
}

function setAutoInstallOnQuit(value) {
  if (typeof value !== 'boolean') return { ok: false, error: '无效的退出时自动安装设置' };

  const data = load();
  data.autoInstallOnQuit = value;
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, autoInstallOnQuit: value };
}

// 解析某场考试生效的防作弊策略：单场覆盖优先，否则跟随全局
function resolveExamPolicy(exam) {
  const data = load();
  const patrol = exam && typeof exam.patrolEnabled === 'boolean'
    ? exam.patrolEnabled
    : data.patrolEnabled;
  const keyboard = exam && typeof exam.keyboardLockEnabled === 'boolean'
    ? exam.keyboardLockEnabled
    : data.keyboardLockEnabled;
  return {
    patrolEnabled: patrol !== false,
    keyboardLockEnabled: keyboard !== false
  };
}

function setExamFavorite(id, value) {
  if (id === BUILTIN_EXAM.id) return { ok: false, error: '内置考试不可修改' };
  if (typeof value !== 'boolean') return { ok: false, error: '无效的收藏设置' };

  const data = load();
  const index = data.exams.findIndex((item) => item.id === id);
  if (index === -1) return { ok: false, error: '考试不存在' };

  data.exams[index] = { ...data.exams[index], favorite: value };
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, favorite: value, exam: data.exams[index] };
}

/* =========================================================
   批量导入（CSV）与审计日志
   ========================================================= */

function parseCsvLine(line) {
  const cells = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(current);
      current = '';
    } else {
      current += ch;
    }
  }

  if (inQuotes) {
    throw new Error('引号未闭合');
  }
  cells.push(current);
  return cells;
}

// 解析批量导入 CSV：名称,网址,图标,分组,标签,须知,收藏(可选)
function parseExamCsv(text) {
  if (typeof text !== 'string') return { ok: false, error: '文件内容不是有效的 CSV' };

  const content = text.replace(/^\uFEFF/, '');
  const lines = content.split(/\r?\n/);
  const rows = [];
  const errors = [];
  let headerChecked = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;

    let cells;
    try {
      cells = parseCsvLine(line);
    } catch (err) {
      errors.push({ line: i + 1, message: 'CSV 格式错误（引号未闭合）' });
      continue;
    }

    if (!headerChecked) {
      headerChecked = true;
      const first = String(cells[0] || '').trim().toLowerCase();
      const second = String(cells[1] || '').trim().toLowerCase();
      if (
        first.includes('名称') || first === 'name' ||
        second.includes('网址') || second.includes('地址') || second === 'url'
      ) {
        continue;
      }
    }

    if (rows.length + errors.length >= BULK_MAX_ROWS) {
      errors.push({ line: i + 1, message: '超过单次最多 ' + BULK_MAX_ROWS + ' 条的限制，已忽略后续行' });
      break;
    }

    const mapped = {
      name: String(cells[0] || '').trim(),
      url: String(cells[1] || '').trim(),
      icon: String(cells[2] || '').trim(),
      group: String(cells[3] || '').trim(),
      tags: String(cells[4] || '').trim(),
      notes: String(cells[5] || '').trim(),
      favorite: /^(1|true|yes|是|收藏)$/i.test(String(cells[6] || '').trim())
    };

    const checked = validateInput(mapped);
    if (!checked.ok) {
      errors.push({ line: i + 1, message: checked.error });
      continue;
    }
    rows.push({ ...checked, line: i + 1 });
  }

  return { ok: true, rows, errors };
}

function importExamsBulk(inputs) {
  if (!Array.isArray(inputs)) return { ok: false, error: '无效的批量导入数据' };

  const data = load();
  const existingNames = new Set(data.exams.map((exam) => exam.name.trim()));
  const existingUrls = new Set(data.exams.map((exam) => normalizeUrl(exam.url)));
  const newIds = [];
  const skipped = [];
  let imported = 0;

  inputs.forEach((raw) => {
    const checked = validateInput(raw);
    if (!checked.ok) {
      skipped.push({ name: raw && raw.name ? String(raw.name) : '', reason: checked.error });
      return;
    }
    const urlKey = normalizeUrl(checked.url);
    if (existingNames.has(checked.name)) {
      skipped.push({ name: checked.name, reason: '已存在同名考试' });
      return;
    }
    if (existingUrls.has(urlKey)) {
      skipped.push({ name: checked.name, reason: '已存在同地址考试' });
      return;
    }

    const exam = {
      id: crypto.randomUUID(),
      name: checked.name,
      url: checked.url,
      icon: checked.icon,
      createdAt: Date.now(),
      lastUsedAt: 0,
      group: checked.group,
      tags: checked.tags,
      favorite: checked.favorite,
      notes: checked.notes,
      patrolEnabled: checked.patrolEnabled,
      keyboardLockEnabled: checked.keyboardLockEnabled,
      timeWindow: null
    };
    data.exams.push(exam);
    existingNames.add(checked.name);
    existingUrls.add(urlKey);
    newIds.push(exam.id);
    imported += 1;
  });

  if (imported > 0) {
    data.examOrder = buildExamOrder([...newIds, ...data.examOrder], data.exams);
    if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  }
  return { ok: true, imported, skipped };
}

function auditLogFile() {
  return path.join(dataDir(), LOG_DIR, AUDIT_LOG_FILE);
}

// 审计日志采用 JSON Lines 追加写入；超过上限保留最近 400 条
function recordAudit(event, detail) {
  try {
    const file = auditLogFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const entry = {
      time: Date.now(),
      event: String(event || ''),
      detail: detail === undefined ? {} : detail
    };
    fs.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8');

    try {
      if (fs.statSync(file).size > AUDIT_LOG_MAX_BYTES) {
        const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).slice(-400);
        fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8');
      }
    } catch (err) {
      // 日志轮转失败忽略
    }
  } catch (err) {
    console.warn('[store] 写入审计日志失败：', err && err.message ? err.message : err);
  }
}

function listAuditLogs(limit) {
  const max = Number.isFinite(Number(limit))
    ? Math.min(1000, Math.max(1, Math.floor(Number(limit))))
    : 200;

  try {
    const lines = fs.readFileSync(auditLogFile(), 'utf8').split(/\r?\n/).filter(Boolean);
    const result = [];
    for (let i = lines.length - 1; i >= 0 && result.length < max; i -= 1) {
      try {
        const entry = JSON.parse(lines[i]);
        if (entry && typeof entry === 'object' && typeof entry.event === 'string') {
          result.push({
            time: Number(entry.time) || 0,
            event: entry.event,
            detail: entry.detail && typeof entry.detail === 'object' ? entry.detail : {}
          });
        }
      } catch (err) {
        // 忽略损坏的单行日志
      }
    }
    return result;
  } catch (err) {
    return [];
  }
}

/* =========================================================
   更新与启动日志（运行时日志）
   ========================================================= */

function runtimeLogFile() {
  return path.join(dataDir(), LOG_DIR, RUNTIME_LOG_FILE);
}

// 仅保留可读的浅层字段，避免把异常对象或超长文本写进日志
function sanitizeLogDetail(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};

  const result = {};
  Object.keys(raw).slice(0, 12).forEach((key) => {
    const value = raw[key];
    if (value === null || typeof value === 'boolean') {
      result[key] = value;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      result[key] = value;
    } else if (typeof value === 'string') {
      const text = value.trim();
      if (text) result[key] = sanitizeText(text, 200);
    }
  });
  return result;
}

// 记录一条更新/启动日志：category 为 update 或 startup，失败原因写入 message 与 detail
function recordRuntimeLog(category, event, payload) {
  try {
    const file = runtimeLogFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const source = payload && typeof payload === 'object' ? payload : {};
    const entry = {
      time: Date.now(),
      category: RUNTIME_LOG_CATEGORIES.includes(category) ? category : 'update',
      event: sanitizeText(String(event || ''), 60) || 'unknown',
      level: RUNTIME_LOG_LEVELS.includes(source.level) ? source.level : 'info',
      message: sanitizeText(source.message, 300),
      detail: sanitizeLogDetail(source.detail)
    };
    fs.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8');

    try {
      if (fs.statSync(file).size > RUNTIME_LOG_MAX_BYTES) {
        const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).slice(-RUNTIME_LOG_KEEP_LINES);
        fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8');
      }
    } catch (err) {
      // 日志轮转失败忽略
    }
  } catch (err) {
    console.warn('[store] 写入更新与启动日志失败：', err && err.message ? err.message : err);
  }
}

// 倒序读取更新/启动日志；category 为空时返回全部类别
function listRuntimeLogs(limit, category) {
  const max = Number.isFinite(Number(limit))
    ? Math.min(500, Math.max(1, Math.floor(Number(limit))))
    : 100;
  const filter = RUNTIME_LOG_CATEGORIES.includes(category) ? category : '';

  try {
    const lines = fs.readFileSync(runtimeLogFile(), 'utf8').split(/\r?\n/).filter(Boolean);
    const result = [];
    for (let i = lines.length - 1; i >= 0 && result.length < max; i -= 1) {
      try {
        const entry = JSON.parse(lines[i]);
        if (!entry || typeof entry !== 'object' || typeof entry.event !== 'string') {
          continue;
        }
        const entryCategory = RUNTIME_LOG_CATEGORIES.includes(entry.category) ? entry.category : 'update';
        if (filter && entryCategory !== filter) {
          continue;
        }
        result.push({
          time: Number(entry.time) || 0,
          category: entryCategory,
          event: entry.event,
          level: RUNTIME_LOG_LEVELS.includes(entry.level) ? entry.level : 'info',
          message: typeof entry.message === 'string' ? entry.message : '',
          detail: entry.detail && typeof entry.detail === 'object' ? entry.detail : {}
        });
      } catch (err) {
        // 忽略损坏的单行日志
      }
    }
    return result;
  } catch (err) {
    return [];
  }
}

// URL 归一化仅用于冲突判断；非法地址退回 trim 后的原始字符串
function normalizeUrl(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  try {
    return new URL(text).href;
  } catch (err) {
    return text;
  }
}

// 构造单个考试的导出内容；内置考试不允许导出
function buildExportPayload(id) {
  if (id === BUILTIN_EXAM.id) return { ok: false, error: '内置考试不可导出' };

  const exam = load().exams.find((item) => item.id === id);
  if (!exam) return { ok: false, error: '考试不存在' };

  return {
    ok: true,
    payload: {
      format: 'cxdkh',
      version: 1,
      app: '创新队考试系统',
      exportedAt: new Date().toISOString(),
      exam: {
        name: exam.name,
        url: exam.url,
        icon: exam.icon,
        group: exam.group || '',
        tags: Array.isArray(exam.tags) ? exam.tags.slice() : [],
        favorite: exam.favorite === true,
        notes: exam.notes || '',
        patrolEnabled: sanitizePolicyValue(exam.patrolEnabled),
        keyboardLockEnabled: sanitizePolicyValue(exam.keyboardLockEnabled)
      }
    }
  };
}

// 解析 .cxdkh 配置文件内容
function parseExamFile(text) {
  if (typeof text !== 'string') return { ok: false, error: '文件内容不是有效的 JSON' };

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: '文件内容不是有效的 JSON' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.format !== 'cxdkh') {
    return { ok: false, error: '不是有效的创新队考试配置文件' };
  }

  const source = parsed.exam;
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    return { ok: false, error: '配置文件缺少考试信息' };
  }

  const checked = validateInput(source);
  if (!checked.ok) return { ok: false, error: checked.error };

  const exam = { name: checked.name, url: checked.url, icon: checked.icon };
  ['group', 'tags', 'favorite', 'notes', 'patrolEnabled', 'keyboardLockEnabled'].forEach((key) => {
    if (source[key] !== undefined) {
      exam[key] = checked[key];
    }
  });
  return { ok: true, exam };
}

// 在自定义考试中查找同名或同地址的冲突项
function findConflict(name, url) {
  const targetName = typeof name === 'string' ? name.trim() : '';
  const targetUrl = normalizeUrl(url);

  const found = load().exams.find((item) => {
    if (targetName && item.name.trim() === targetName) return true;
    return normalizeUrl(item.url) === targetUrl;
  });
  return found || null;
}

// 写入导入的考试：overwrite 复用原 id 与 createdAt，new 生成新记录
function importExam(parsedExam, strategy, existingId) {
  if (strategy !== 'overwrite' && strategy !== 'new') {
    return { ok: false, error: '无效的导入方式' };
  }

  const checked = validateInput(parsedExam);
  if (!checked.ok) return { ok: false, error: checked.error };

  const data = load();

  if (strategy === 'overwrite') {
    if (existingId === BUILTIN_EXAM.id) return { ok: false, error: '考试不存在' };

    const index = data.exams.findIndex((item) => item.id === existingId);
    if (index === -1) return { ok: false, error: '考试不存在' };

    const base = data.exams[index];
    const has = (key) => Object.prototype.hasOwnProperty.call(parsedExam, key);
    const exam = {
      ...base,
      name: checked.name,
      url: checked.url,
      icon: checked.icon,
      group: has('group') ? checked.group : base.group,
      tags: has('tags') ? checked.tags : base.tags,
      favorite: has('favorite') ? checked.favorite : base.favorite,
      notes: has('notes') ? checked.notes : base.notes,
      patrolEnabled: has('patrolEnabled') ? checked.patrolEnabled : base.patrolEnabled,
      keyboardLockEnabled: has('keyboardLockEnabled')
        ? checked.keyboardLockEnabled
        : base.keyboardLockEnabled,
      timeWindow: null
    };
    data.exams[index] = exam;
    if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
    return { ok: true, mode: 'overwrite', exam };
  }

  const exam = {
    id: crypto.randomUUID(),
    name: checked.name,
    url: checked.url,
    icon: checked.icon,
    createdAt: Date.now(),
    lastUsedAt: 0,
    group: checked.group,
    tags: checked.tags,
    favorite: checked.favorite,
    notes: checked.notes,
    patrolEnabled: checked.patrolEnabled,
    keyboardLockEnabled: checked.keyboardLockEnabled,
    timeWindow: null
  };
  data.exams.push(exam);
  data.examOrder = buildExamOrder([exam.id, ...data.examOrder], data.exams);
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, mode: 'new', exam };
}

/* =========================================================
   配置方案导出 / 导入
   ========================================================= */

// 导出当前设置与全部自定义考试（按自定义顺序）
function buildProfilePayload() {
  const data = load();
  const orderedIds = buildExamOrder(data.examOrder, data.exams);
  const byId = new Map(data.exams.map((exam) => [exam.id, exam]));

  const exams = orderedIds
    .map((id) => byId.get(id))
    .filter(Boolean)
    .map((exam) => ({
      name: exam.name,
      url: exam.url,
      icon: exam.icon,
      createdAt: exam.createdAt,
      lastUsedAt: exam.lastUsedAt,
      group: exam.group || '',
      tags: Array.isArray(exam.tags) ? exam.tags.slice() : [],
      favorite: exam.favorite === true,
      notes: exam.notes || '',
      patrolEnabled: sanitizePolicyValue(exam.patrolEnabled),
      keyboardLockEnabled: sanitizePolicyValue(exam.keyboardLockEnabled)
    }));

  return {
    ok: true,
    payload: {
      format: PROFILE_FORMAT,
      version: PROFILE_VERSION,
      app: '创新队考试系统',
      exportedAt: new Date().toISOString(),
      settings: sanitizeSettings(data),
      exams
    }
  };
}

// 解析配置方案文件：校验格式、清洗设置与考试
function parseProfileFile(text) {
  if (typeof text !== 'string') return { ok: false, error: '文件内容不是有效的 JSON' };

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: '文件内容不是有效的 JSON' };
  }

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.format === PACKAGE_FORMAT) {
    return { ok: false, error: PACKAGE_ERRORS.profileGuide };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.format !== PROFILE_FORMAT) {
    return { ok: false, error: '不是有效的创新队考试配置方案' };
  }

  if (!Array.isArray(parsed.exams)) {
    return { ok: false, error: '配置方案缺少考试列表' };
  }

  const exams = [];
  for (const raw of parsed.exams) {
    const checked = validateInput(raw);
    if (!checked.ok) {
      return { ok: false, error: '配置方案包含无效的考试信息' };
    }
    const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
      ? raw.createdAt
      : 0;
    const lastUsedAt = typeof raw.lastUsedAt === 'number' && Number.isFinite(raw.lastUsedAt) && raw.lastUsedAt > 0
      ? raw.lastUsedAt
      : 0;
    exams.push({
      name: checked.name,
      url: checked.url,
      icon: checked.icon,
      createdAt,
      lastUsedAt,
      group: checked.group,
      tags: checked.tags,
      favorite: checked.favorite,
      notes: checked.notes,
      patrolEnabled: checked.patrolEnabled,
      keyboardLockEnabled: checked.keyboardLockEnabled
    });
  }

  return {
    ok: true,
    settings: sanitizeSettings(parsed.settings),
    exams
  };
}

// 导入配置方案：替换设置与自定义考试列表，保留当前窗口位置与停留页面
function importProfile(input) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.exams)) {
    return { ok: false, error: '无效的配置方案' };
  }

  const data = load();
  if (data.autoBackup) {
    createBackup();
  }

  const settings = sanitizeSettings(input.settings);
  const exams = [];
  const seen = new Set();

  input.exams.forEach((raw) => {
    const checked = validateInput(raw);
    if (!checked.ok) return;
    let id = crypto.randomUUID();
    while (seen.has(id)) id = crypto.randomUUID();
    seen.add(id);

    const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
      ? raw.createdAt
      : Date.now();
    const lastUsedAt = typeof raw.lastUsedAt === 'number' && Number.isFinite(raw.lastUsedAt) && raw.lastUsedAt > 0
      ? raw.lastUsedAt
      : 0;

    exams.push({
      id,
      name: checked.name,
      url: checked.url,
      icon: checked.icon,
      createdAt,
      lastUsedAt,
      group: checked.group,
      tags: checked.tags,
      favorite: checked.favorite,
      notes: checked.notes,
      patrolEnabled: checked.patrolEnabled,
      keyboardLockEnabled: checked.keyboardLockEnabled,
      timeWindow: null
    });
  });

  const next = {
    ...data,
    ...settings,
    exams,
    examOrder: exams.map((exam) => exam.id),
    windowBounds: data.windowBounds,
    lastView: data.lastView
  };

  if (!save(next)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, examCount: exams.length };
}

/* =========================================================
   考试包配置（2.4.0）：解析、快照白名单、覆盖 / 追加导入
   ========================================================= */

function isValidVersion(value) {
  return parseVersionInfo(value) !== null;
}

function parseVersionInfo(version) {
  if (typeof version !== 'string') return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version.trim());
  if (!match) return null;
  const prerelease = match[4] ? match[4].split('.') : [];
  if (prerelease.some((part) => !part)) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease
  };
}

// 版本比较：逐段数字比较；同核心版本下预发布版低于正式版；无法解析返回 null
function compareVersions(a, b) {
  const left = parseVersionInfo(a);
  const right = parseVersionInfo(b);
  if (!left || !right) return null;
  for (let i = 0; i < 3; i += 1) {
    if (left.core[i] > right.core[i]) return 1;
    if (left.core[i] < right.core[i]) return -1;
  }
  if (!left.prerelease.length && !right.prerelease.length) return 0;
  if (!left.prerelease.length) return 1;
  if (!right.prerelease.length) return -1;
  const length = Math.max(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < length; i += 1) {
    const l = left.prerelease[i];
    const r = right.prerelease[i];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    const lNum = /^\d+$/.test(l);
    const rNum = /^\d+$/.test(r);
    if (lNum && rNum) {
      const diff = Number(l) - Number(r);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (lNum !== rNum) {
      return lNum ? -1 : 1;
    } else if (l !== r) {
      return l > r ? 1 : -1;
    }
  }
  return 0;
}

function parseIsoWithOffset(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!ISO_WITH_OFFSET.test(text)) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

function normalizeTimeWindowMode(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  return TIME_WINDOW_MODES.includes(text) ? text : '';
}

// 本地 data.json 时间窗口清洗：非法归一化为 null；缺少 mode 时按 advisory 容错
function sanitizeExamTimeWindow(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const startMs = parseIsoWithOffset(raw.start);
  const endMs = parseIsoWithOffset(raw.end);
  if (startMs === null || endMs === null || endMs <= startMs) return null;
  let mode = 'advisory';
  if (raw.mode !== undefined && raw.mode !== null && raw.mode !== '') {
    mode = normalizeTimeWindowMode(raw.mode);
    if (!mode) return null;
  }
  return { start: raw.start.trim(), end: raw.end.trim(), mode };
}

// 解析考试记录的时间窗口；内置考试始终为 null
function resolveExamTimeWindow(exam) {
  if (!exam || typeof exam !== 'object' || exam.builtin) return null;
  return sanitizeExamTimeWindow(exam.timeWindow);
}

// 导出表单时间窗口校验：起止同时为空或同时填写，且 start < end；严格模式必须有起止
function normalizeExportTimeWindow(startRaw, endRaw, modeRaw) {
  const start = typeof startRaw === 'string' ? startRaw.trim() : '';
  const end = typeof endRaw === 'string' ? endRaw.trim() : '';
  let mode = 'advisory';
  if (modeRaw !== undefined && modeRaw !== null && modeRaw !== '') {
    mode = normalizeTimeWindowMode(modeRaw);
    if (!mode) return { ok: false, error: '时间窗口模式无效' };
  }
  if (!start && !end) {
    if (mode === 'strict') {
      return { ok: false, error: '严格时间窗口必须填写开始时间和结束时间' };
    }
    return { ok: true, timeWindow: null };
  }
  if (!start || !end) return { ok: false, error: '请同时填写开始时间和结束时间' };
  const startMs = parseIsoWithOffset(start);
  const endMs = parseIsoWithOffset(end);
  if (startMs === null || endMs === null) {
    return { ok: false, error: '时间窗口格式无效' };
  }
  if (endMs <= startMs) return { ok: false, error: '结束时间必须晚于开始时间' };
  return { ok: true, timeWindow: { start, end, mode } };
}

// 考试包内时间窗口校验：null 或带时区偏移的 ISO 8601 且 start < end；
// schema 3 要求显式 mode，schema 2 由调用方强制映射为 advisory
function validatePackageTimeWindow(raw, options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (raw === null || raw === undefined) return { ok: true, timeWindow: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: PACKAGE_ERRORS.timeWindowInvalid };
  }
  const startMs = parseIsoWithOffset(raw.start);
  const endMs = parseIsoWithOffset(raw.end);
  if (startMs === null || endMs === null || endMs <= startMs) {
    return { ok: false, error: PACKAGE_ERRORS.timeWindowInvalid };
  }
  let mode = 'advisory';
  const hasMode = raw.mode !== undefined && raw.mode !== null && raw.mode !== '';
  if (hasMode) {
    mode = normalizeTimeWindowMode(raw.mode);
    if (!mode) return { ok: false, error: PACKAGE_ERRORS.timeWindowInvalid };
  } else if (opts.requireMode) {
    return { ok: false, error: PACKAGE_ERRORS.timeWindowInvalid };
  }
  if (opts.forceMode) mode = opts.forceMode;
  return { ok: true, timeWindow: { start: raw.start.trim(), end: raw.end.trim(), mode } };
}

// 说明字段：纯文本，保留换行，去除控制字符，最长 500 字符
function sanitizeDescription(value) {
  if (typeof value !== 'string') return '';
  const text = value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .trim();
  return Array.from(text).slice(0, 500).join('');
}

function isSafePackageRelativePath(value) {
  if (typeof value !== 'string' || !value) return false;
  if (value.startsWith('/') || value.startsWith('\\')) return false;
  if (value.includes('\\') || value.includes(':')) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return false;
  }
  const segments = value.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') return false;
    if (/[*?"<>|]/.test(segment)) return false;
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(segment)) return false;
  }
  return true;
}

// 设置快照只取白名单字段，其余字段（含窗口位置、开机启动等）绝不进入包
function pickPackageSettings(raw) {
  const cleaned = sanitizeSettings(raw);
  const result = {};
  PACKAGE_SETTINGS_WHITELIST.forEach((key) => {
    result[key] = key === 'notifications' ? { ...cleaned.notifications } : cleaned[key];
  });
  return result;
}

function pickPackageExamFields(checked) {
  return {
    name: checked.name,
    url: checked.url,
    icon: checked.icon,
    group: checked.group,
    tags: checked.tags.slice(),
    favorite: checked.favorite,
    notes: checked.notes,
    patrolEnabled: checked.patrolEnabled,
    keyboardLockEnabled: checked.keyboardLockEnabled
  };
}

// 校验并解析导出场次输入（不涉及安装包与网络），供导出预检与 payload 构造共用
function resolveExportSessions(source) {
  const src = source && typeof source === 'object' ? source : {};
  let rawSessions;
  if (Array.isArray(src.sessions)) {
    rawSessions = src.sessions;
  } else if (typeof src.examId === 'string' && src.examId) {
    // 兼容单场调用：examId + start/end/mode 或 timeWindow
    rawSessions = [{
      examId: src.examId,
      start: src.start,
      end: src.end,
      mode: src.mode,
      window: src.timeWindow
    }];
  } else {
    rawSessions = [];
  }
  if (!rawSessions.length) return { ok: false, error: '请至少选择一场考试' };
  if (rawSessions.length > PACKAGE_MAX_SESSIONS) {
    return { ok: false, error: `最多选择 ${PACKAGE_MAX_SESSIONS} 场考试` };
  }
  if (typeof src.description === 'string' && Array.from(src.description).length > 500) {
    return { ok: false, error: '考试说明不能超过 500 个字符' };
  }

  const data = load();
  const exams = [];
  const sessions = [];
  const usedUrls = new Set();
  const usedSessionIds = new Set();

  for (let i = 0; i < rawSessions.length; i += 1) {
    const raw = rawSessions[i] && typeof rawSessions[i] === 'object' ? rawSessions[i] : {};
    const examId = typeof raw.examId === 'string' ? raw.examId.trim() : '';
    if (!examId) return { ok: false, error: '请至少选择一场考试' };
    if (examId === BUILTIN_EXAM.id) return { ok: false, error: '内置考试不可导出' };
    const exam = data.exams.find((item) => item.id === examId);
    if (!exam) return { ok: false, error: '考试不存在' };
    const checked = validateInput(exam);
    if (!checked.ok) return { ok: false, error: checked.error };
    const urlKey = normalizeUrl(checked.url);
    if (usedUrls.has(urlKey)) {
      return { ok: false, error: '所选考试中存在相同网址，请只保留一场' };
    }
    usedUrls.add(urlKey);

    let windowResult;
    if (raw.window !== undefined) {
      if (raw.window === null) {
        windowResult = { ok: true, timeWindow: null };
      } else if (typeof raw.window === 'object' && !Array.isArray(raw.window)) {
        windowResult = normalizeExportTimeWindow(raw.window.start, raw.window.end, raw.window.mode);
      } else {
        windowResult = { ok: false, error: PACKAGE_ERRORS.timeWindowInvalid };
      }
    } else {
      windowResult = normalizeExportTimeWindow(raw.start, raw.end, raw.mode);
    }
    if (!windowResult.ok) return { ok: false, error: windowResult.error };

    let sessionId = typeof raw.sessionId === 'string' ? raw.sessionId.trim() : '';
    if (!sessionId) sessionId = crypto.randomUUID();
    if (usedSessionIds.has(sessionId)) sessionId = crypto.randomUUID();
    usedSessionIds.add(sessionId);

    exams.push(pickPackageExamFields(checked));
    sessions.push({
      sessionId,
      examIndex: i,
      examName: checked.name,
      examUrl: checked.url,
      window: windowResult.timeWindow
    });
  }

  return {
    ok: true,
    exams,
    sessions,
    description: sanitizeDescription(src.description)
  };
}

// 构造考试包配置（format: cxdexam-package，version/schemaVersion: 3，支持 1–8 场）
function buildExamPackagePayload(input) {
  const source = input && typeof input === 'object' ? input : {};
  const resolved = resolveExportSessions(source);
  if (!resolved.ok) return { ok: false, error: resolved.error };

  const appVersion = typeof source.appVersion === 'string' ? source.appVersion.trim() : '';
  const minClientVersion = typeof source.minClientVersion === 'string' && source.minClientVersion.trim()
    ? source.minClientVersion.trim()
    : appVersion;
  if (!isValidVersion(appVersion) || !isValidVersion(minClientVersion)) {
    return { ok: false, error: PACKAGE_ERRORS.formatInvalid };
  }

  const installerRaw = source.installer && typeof source.installer === 'object' ? source.installer : {};
  const installer = {
    file: typeof installerRaw.file === 'string' ? installerRaw.file : '',
    originalName: typeof installerRaw.originalName === 'string' ? installerRaw.originalName : '',
    version: typeof installerRaw.version === 'string' ? installerRaw.version.trim() : '',
    size: Number(installerRaw.size),
    sha256: typeof installerRaw.sha256 === 'string' ? installerRaw.sha256.toLowerCase() : '',
    sha512: typeof installerRaw.sha512 === 'string' ? installerRaw.sha512.toLowerCase() : ''
  };
  const expectedInstallerFile = `installer/ChuangxinExamSystem-Setup-${appVersion}.exe`;
  if (
    !isSafePackageRelativePath(installer.file) ||
    installer.file !== expectedInstallerFile ||
    !installer.originalName ||
    installer.version !== appVersion ||
    !Number.isInteger(installer.size) ||
    installer.size <= 0 ||
    !SHA256_HEX.test(installer.sha256) ||
    !SHA512_HEX.test(installer.sha512)
  ) {
    return { ok: false, error: PACKAGE_ERRORS.configInvalid };
  }

  const data = load();
  const packageId = typeof source.packageId === 'string' && source.packageId.trim()
    ? source.packageId.trim()
    : crypto.randomUUID();
  const exportedAt = typeof source.exportedAt === 'string' && source.exportedAt
    ? source.exportedAt
    : new Date().toISOString();

  return {
    ok: true,
    payload: {
      format: PACKAGE_FORMAT,
      version: PACKAGE_SCHEMA_VERSION,
      schemaVersion: PACKAGE_SCHEMA_VERSION,
      app: '创新队考试系统',
      exportedAt,
      package: {
        packageId,
        appVersion,
        minClientVersion,
        description: resolved.description,
        sessions: resolved.sessions,
        installer
      },
      settings: pickPackageSettings(data),
      exams: resolved.exams
    }
  };
}

// 解析考试包配置（兼容 schema 2 / schema 3）；任何失败整包拒绝
function parseExamPackageFile(text, options) {
  if (typeof text !== 'string') return { ok: false, error: PACKAGE_ERRORS.damaged };

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: PACKAGE_ERRORS.damaged };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.format !== PACKAGE_FORMAT) {
    return { ok: false, error: PACKAGE_ERRORS.formatInvalid };
  }

  const schemaVersion = parsed.schemaVersion;
  const version = parsed.version;
  if (
    (Number.isInteger(schemaVersion) && schemaVersion > PACKAGE_SCHEMA_VERSION) ||
    (Number.isInteger(version) && version > PACKAGE_SCHEMA_VERSION)
  ) {
    return { ok: false, error: PACKAGE_ERRORS.schemaTooHigh };
  }
  if (
    !Number.isInteger(schemaVersion) ||
    !Number.isInteger(version) ||
    schemaVersion !== version ||
    schemaVersion < PACKAGE_MIN_SCHEMA_VERSION ||
    schemaVersion > PACKAGE_SCHEMA_VERSION
  ) {
    return { ok: false, error: PACKAGE_ERRORS.formatInvalid };
  }

  const pkg = parsed.package;
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
    return { ok: false, error: PACKAGE_ERRORS.configInvalid };
  }

  const packageId = typeof pkg.packageId === 'string' ? pkg.packageId.trim() : '';
  const appVersion = typeof pkg.appVersion === 'string' ? pkg.appVersion.trim() : '';
  const minClientVersion = typeof pkg.minClientVersion === 'string' ? pkg.minClientVersion.trim() : '';
  if (!packageId || !isValidVersion(appVersion) || !isValidVersion(minClientVersion)) {
    return { ok: false, error: PACKAGE_ERRORS.configInvalid };
  }
  if (options && typeof options.currentVersion === 'string' && isValidVersion(options.currentVersion)) {
    const compared = compareVersions(options.currentVersion, minClientVersion);
    if (compared !== null && compared < 0) {
      return { ok: false, error: PACKAGE_ERRORS.clientTooLow };
    }
  }

  let description = '';
  if (pkg.description !== undefined && pkg.description !== null) {
    if (typeof pkg.description !== 'string' || Array.from(pkg.description).length > 500) {
      return { ok: false, error: PACKAGE_ERRORS.configInvalid };
    }
    description = sanitizeDescription(pkg.description);
  }

  const installerRaw = pkg.installer;
  if (!installerRaw || typeof installerRaw !== 'object' || Array.isArray(installerRaw)) {
    return { ok: false, error: PACKAGE_ERRORS.configInvalid };
  }
  const installerFile = typeof installerRaw.file === 'string' ? installerRaw.file : '';
  const expectedInstallerFile = `installer/ChuangxinExamSystem-Setup-${appVersion}.exe`;
  if (
    !isSafePackageRelativePath(installerFile) ||
    installerFile !== expectedInstallerFile ||
    typeof installerRaw.originalName !== 'string' ||
    !installerRaw.originalName.trim() ||
    typeof installerRaw.version !== 'string' ||
    installerRaw.version.trim() !== appVersion ||
    !Number.isInteger(installerRaw.size) ||
    installerRaw.size <= 0 ||
    typeof installerRaw.sha256 !== 'string' ||
    !SHA256_HEX.test(installerRaw.sha256) ||
    typeof installerRaw.sha512 !== 'string' ||
    !SHA512_HEX.test(installerRaw.sha512)
  ) {
    return { ok: false, error: PACKAGE_ERRORS.configInvalid };
  }
  const installer = {
    file: installerFile,
    originalName: installerRaw.originalName.trim(),
    version: appVersion,
    size: installerRaw.size,
    sha256: installerRaw.sha256.toLowerCase(),
    sha512: installerRaw.sha512.toLowerCase()
  };

  if (!parsed.settings || typeof parsed.settings !== 'object' || Array.isArray(parsed.settings)) {
    return { ok: false, error: PACKAGE_ERRORS.configInvalid };
  }

  if (schemaVersion === 2) {
    // 2.4.0 schema 2：单场 + 旧 timeWindow 映射为 advisory
    const timeWindowResult = validatePackageTimeWindow(
      pkg.timeWindow === undefined ? null : pkg.timeWindow,
      { forceMode: 'advisory' }
    );
    if (!timeWindowResult.ok) return { ok: false, error: timeWindowResult.error };

    const entry = pkg.entry;
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      entry.examIndex !== 0 ||
      typeof entry.examName !== 'string' ||
      typeof entry.examUrl !== 'string'
    ) {
      return { ok: false, error: PACKAGE_ERRORS.entryMismatch };
    }

    if (!Array.isArray(parsed.exams) || parsed.exams.length !== 1) {
      return { ok: false, error: PACKAGE_ERRORS.examInvalid };
    }
    const rawExam = parsed.exams[0];
    if (!rawExam || typeof rawExam !== 'object' || Array.isArray(rawExam)) {
      return { ok: false, error: PACKAGE_ERRORS.examInvalid };
    }
    const checked = validateInput(rawExam);
    if (!checked.ok) return { ok: false, error: PACKAGE_ERRORS.examInvalid };

    if (entry.examName !== checked.name || entry.examUrl !== checked.url) {
      return { ok: false, error: PACKAGE_ERRORS.entryMismatch };
    }

    const exam = pickPackageExamFields(checked);
    const session = {
      sessionId: 'legacy-0',
      examIndex: 0,
      examName: checked.name,
      examUrl: checked.url,
      window: timeWindowResult.timeWindow
    };
    return {
      ok: true,
      schemaVersion: 2,
      package: {
        packageId,
        appVersion,
        minClientVersion,
        description,
        sessions: [session],
        timeWindow: timeWindowResult.timeWindow,
        entry: { examIndex: 0, examName: checked.name, examUrl: checked.url },
        installer
      },
      packageId,
      appVersion,
      minClientVersion,
      description,
      sessions: [session],
      timeWindow: timeWindowResult.timeWindow,
      entry: { examIndex: 0, examName: checked.name, examUrl: checked.url },
      installer,
      exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
      settings: pickPackageSettings(parsed.settings),
      exam,
      exams: [exam]
    };
  }

  // schema 3：多场次 + 逐场时间窗口
  if (
    !Array.isArray(pkg.sessions) ||
    pkg.sessions.length < 1 ||
    pkg.sessions.length > PACKAGE_MAX_SESSIONS
  ) {
    return { ok: false, error: PACKAGE_ERRORS.configInvalid };
  }
  if (
    !Array.isArray(parsed.exams) ||
    parsed.exams.length < 1 ||
    parsed.exams.length > PACKAGE_MAX_SESSIONS ||
    parsed.exams.length !== pkg.sessions.length
  ) {
    return { ok: false, error: PACKAGE_ERRORS.configInvalid };
  }

  const checkedExams = [];
  const usedUrls = new Set();
  for (const rawExam of parsed.exams) {
    if (!rawExam || typeof rawExam !== 'object' || Array.isArray(rawExam)) {
      return { ok: false, error: PACKAGE_ERRORS.configInvalid };
    }
    const checked = validateInput(rawExam);
    if (!checked.ok) return { ok: false, error: PACKAGE_ERRORS.configInvalid };
    const urlKey = normalizeUrl(checked.url);
    if (usedUrls.has(urlKey)) {
      return { ok: false, error: PACKAGE_ERRORS.configInvalid };
    }
    usedUrls.add(urlKey);
    checkedExams.push(checked);
  }

  const sessions = [];
  const usedSessionIds = new Set();
  const usedIndexes = new Set();
  for (const rawSession of pkg.sessions) {
    if (!rawSession || typeof rawSession !== 'object' || Array.isArray(rawSession)) {
      return { ok: false, error: PACKAGE_ERRORS.configInvalid };
    }
    const sessionId = typeof rawSession.sessionId === 'string' ? rawSession.sessionId.trim() : '';
    if (!sessionId || usedSessionIds.has(sessionId)) {
      return { ok: false, error: PACKAGE_ERRORS.configInvalid };
    }
    usedSessionIds.add(sessionId);
    const examIndex = rawSession.examIndex;
    if (
      !Number.isInteger(examIndex) ||
      examIndex < 0 ||
      examIndex >= checkedExams.length ||
      usedIndexes.has(examIndex)
    ) {
      return { ok: false, error: PACKAGE_ERRORS.configInvalid };
    }
    usedIndexes.add(examIndex);
    if (typeof rawSession.examName !== 'string' || typeof rawSession.examUrl !== 'string') {
      return { ok: false, error: PACKAGE_ERRORS.entryMismatch };
    }
    const windowResult = validatePackageTimeWindow(
      rawSession.window === undefined ? null : rawSession.window,
      { requireMode: true }
    );
    if (!windowResult.ok) return { ok: false, error: windowResult.error };
    sessions.push({
      sessionId,
      examIndex,
      examName: rawSession.examName,
      examUrl: rawSession.examUrl,
      window: windowResult.timeWindow
    });
  }

  for (const session of sessions) {
    const exam = checkedExams[session.examIndex];
    if (session.examName !== exam.name || session.examUrl !== exam.url) {
      return { ok: false, error: PACKAGE_ERRORS.entryMismatch };
    }
  }

  const exams = checkedExams.map(pickPackageExamFields);
  const firstSession = sessions[0];
  const firstExam = exams[firstSession.examIndex];
  const firstWindow = firstSession.window;
  return {
    ok: true,
    schemaVersion: 3,
    package: {
      packageId,
      appVersion,
      minClientVersion,
      description,
      sessions,
      installer
    },
    packageId,
    appVersion,
    minClientVersion,
    description,
    sessions,
    timeWindow: firstWindow,
    entry: {
      examIndex: firstSession.examIndex,
      examName: firstSession.examName,
      examUrl: firstSession.examUrl
    },
    installer,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
    settings: pickPackageSettings(parsed.settings),
    exam: firstExam,
    exams
  };
}

// 导入考试包配置：overwrite 只留包内全部场次；append 保留现有考试并更新同 URL 条目
function importExamPackage(parsed, mode) {
  if (mode !== 'overwrite' && mode !== 'append') {
    return { ok: false, error: '无效的导入方式' };
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.settings) {
    return { ok: false, error: PACKAGE_ERRORS.configInvalid };
  }

  const isSchema3 = parsed.schemaVersion === 3;
  const examList = Array.isArray(parsed.exams) && parsed.exams.length ? parsed.exams : (parsed.exam ? [parsed.exam] : []);
  let sessionList;
  if (Array.isArray(parsed.sessions) && parsed.sessions.length) {
    sessionList = parsed.sessions;
  } else if (parsed.exam) {
    sessionList = [{
      sessionId: 'legacy-0',
      examIndex: 0,
      examName: parsed.exam.name,
      examUrl: parsed.exam.url,
      window: parsed.timeWindow === undefined ? null : parsed.timeWindow
    }];
  } else {
    return { ok: false, error: PACKAGE_ERRORS.configInvalid };
  }
  if (sessionList.length < 1 || sessionList.length > PACKAGE_MAX_SESSIONS) {
    return { ok: false, error: PACKAGE_ERRORS.configInvalid };
  }

  const prepared = [];
  const usedUrls = new Set();
  for (const session of sessionList) {
    if (!session || typeof session !== 'object') {
      return { ok: false, error: PACKAGE_ERRORS.configInvalid };
    }
    const index = Number.isInteger(session.examIndex) ? session.examIndex : 0;
    const rawExam = examList[index];
    if (!rawExam) return { ok: false, error: PACKAGE_ERRORS.configInvalid };
    const checked = validateInput(rawExam);
    if (!checked.ok) {
      return { ok: false, error: isSchema3 ? PACKAGE_ERRORS.configInvalid : PACKAGE_ERRORS.examInvalid };
    }
    const urlKey = normalizeUrl(checked.url);
    if (usedUrls.has(urlKey)) {
      return { ok: false, error: PACKAGE_ERRORS.configInvalid };
    }
    usedUrls.add(urlKey);
    const windowResult = validatePackageTimeWindow(
      session.window === undefined ? null : session.window,
      isSchema3 ? { requireMode: true } : { forceMode: 'advisory' }
    );
    if (!windowResult.ok) return { ok: false, error: windowResult.error };
    prepared.push({ checked, window: windowResult.timeWindow });
  }

  const data = load();
  if (data.autoBackup) {
    createBackup();
  }

  const settings = pickPackageSettings(parsed.settings);
  const now = Date.now();
  let exams;
  let examOrder;
  const importedExams = [];

  if (mode === 'overwrite') {
    const created = prepared.map((item) => ({
      id: crypto.randomUUID(),
      ...pickPackageExamFields(item.checked),
      createdAt: now,
      lastUsedAt: 0,
      timeWindow: item.window
    }));
    exams = created.slice();
    examOrder = created.map((exam) => exam.id);
    importedExams.push(...created);
  } else {
    exams = data.exams.slice();
    const newExams = [];
    for (const item of prepared) {
      const targetUrl = normalizeUrl(item.checked.url);
      const existingIndex = exams.findIndex((exam) => normalizeUrl(exam.url) === targetUrl);
      if (existingIndex !== -1) {
        const base = exams[existingIndex];
        const updated = {
          ...base,
          ...pickPackageExamFields(item.checked),
          timeWindow: item.window
        };
        exams[existingIndex] = updated;
        importedExams.push(updated);
      } else {
        const created = {
          id: crypto.randomUUID(),
          ...pickPackageExamFields(item.checked),
          createdAt: now,
          lastUsedAt: 0,
          timeWindow: item.window
        };
        newExams.push(created);
        importedExams.push(created);
      }
    }
    if (newExams.length) {
      exams = [...newExams, ...exams];
    }
    examOrder = buildExamOrder([...newExams.map((exam) => exam.id), ...data.examOrder], exams);
  }

  const next = {
    ...data,
    ...settings,
    windowBounds: data.windowBounds,
    lastView: data.lastView,
    launchOnBoot: data.launchOnBoot,
    exams,
    examOrder
  };

  if (!save(next)) return { ok: false, error: SAVE_FAILED_ERROR };
  return {
    ok: true,
    mode,
    exam: importedExams[0],
    exams: importedExams,
    examCount: exams.length,
    sessionCount: sessionList.length,
    strictWindowCount: prepared.filter((item) => item.window && item.window.mode === 'strict').length
  };
}

/* =========================================================
   数据备份与恢复
   ========================================================= */

function formatBackupStamp(date) {
  const value = date || new Date();
  const pad = (num, length) => String(num).padStart(length, '0');
  return [
    value.getFullYear(),
    pad(value.getMonth() + 1, 2),
    pad(value.getDate(), 2),
    '-',
    pad(value.getHours(), 2),
    pad(value.getMinutes(), 2),
    pad(value.getSeconds(), 2),
    '-',
    pad(value.getMilliseconds(), 3)
  ].join('');
}

function isBackupName(name) {
  return typeof name === 'string' && BACKUP_PATTERN.test(name) && path.basename(name) === name;
}

function listBackupNames() {
  try {
    return fs
      .readdirSync(backupDir())
      .filter((name) => BACKUP_PATTERN.test(name))
      .sort((a, b) => b.localeCompare(a));
  } catch (err) {
    return [];
  }
}

function pruneBackups() {
  const limit = load().backupLimit;
  const names = listBackupNames();
  names.slice(limit).forEach((name) => {
    try {
      fs.unlinkSync(path.join(backupDir(), name));
    } catch (err) {
      // 删除旧备份失败忽略
    }
  });
}

function createBackup() {
  const file = dataFile();
  if (!fs.existsSync(file)) return null;

  try {
    const dir = backupDir();
    fs.mkdirSync(dir, { recursive: true });
    const base = `data-${formatBackupStamp()}`;
    let suffix = 0;
    let name = `${base}-${String(suffix).padStart(4, '0')}.json`;
    while (fs.existsSync(path.join(dir, name))) {
      suffix += 1;
      name = `${base}-${String(suffix).padStart(4, '0')}.json`;
    }
    fs.copyFileSync(file, path.join(dir, name));
    pruneBackups();
    const stat = fs.statSync(path.join(dir, name));
    return { name, size: stat.size, mtime: stat.mtimeMs };
  } catch (err) {
    console.warn('[store] 创建备份失败：', err && err.message ? err.message : err);
    return null;
  }
}

// 启动时自动备份：每天最多一份；未开启自动备份或数据文件不存在时跳过
function backupIfNeeded() {
  const data = load();
  if (!data.autoBackup) return null;
  const file = dataFile();
  if (!fs.existsSync(file)) return null;

  const names = listBackupNames();
  const today = formatBackupStamp().slice(0, 8);
  if (names.length && names[0].startsWith(`data-${today}-`)) {
    return null;
  }
  return createBackup();
}

function listBackups() {
  return listBackupNames()
    .map((name) => {
      try {
        const stat = fs.statSync(path.join(backupDir(), name));
        return { name, size: stat.size, mtime: stat.mtimeMs };
      } catch (err) {
        return null;
      }
    })
    .filter(Boolean);
}

function restoreBackup(name) {
  if (!isBackupName(name)) return { ok: false, error: '无效的备份文件' };

  const file = path.join(backupDir(), name);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { ok: false, error: '备份文件不存在' };
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: '备份文件已损坏' };
  }

  const normalized = normalizeData(parsed);
  if (!normalized) return { ok: false, error: '备份文件已损坏' };
  if (!save(normalized)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true };
}

module.exports = {
  BUILTIN_EXAM,
  THEMES,
  CLOSE_BEHAVIORS,
  DEFAULT_CLOSE_BEHAVIOR,
  UI_SCALES,
  UPDATE_CHECK_MODES,
  TRAY_ACTIONS,
  EXAM_SORTS,
  EXAM_VIEWS,
  LAST_VIEWS,
  ACCENT_COLORS,
  EXIT_EXAM_ACTIONS,
  BACKUP_LIMITS,
  PROFILE_FORMAT,
  PACKAGE_FORMAT,
  PACKAGE_SCHEMA_VERSION,
  PACKAGE_MIN_SCHEMA_VERSION,
  PACKAGE_MAX_SESSIONS,
  TIME_WINDOW_MODES,
  PACKAGE_SETTINGS_WHITELIST,
  DIAGNOSTIC_SETTINGS_WHITELIST,
  PACKAGE_ERRORS,
  GROUP_MAX,
  NOTES_MAX,
  NOTIFICATION_KEYS,
  NOTIFICATION_DEFAULTS,
  getState,
  getDiagnosticSettingsSnapshot,
  auditLogFile,
  runtimeLogFile,
  dataDir,
  listExams,
  addExam,
  updateExam,
  removeExam,
  setTheme,
  getTheme,
  getCloseBehavior,
  setCloseBehavior,
  getUiScale,
  setUiScale,
  getUpdateCheckMode,
  setUpdateCheckMode,
  getNotifications,
  setNotification,
  getTrayAction,
  setTrayAction,
  getLaunchOnBoot,
  setLaunchOnBoot,
  getStartMinimized,
  setStartMinimized,
  getRememberWindow,
  setRememberWindow,
  getExamSort,
  setExamSort,
  getExamView,
  setExamView,
  setExamOrder,
  getLastView,
  setLastView,
  getWindowBounds,
  setWindowBounds,
  markExamUsed,
  setAccentColor,
  setCompactMode,
  setHighContrast,
  getStartMaximized,
  setStartMaximized,
  getSkipExamConfirm,
  setSkipExamConfirm,
  getExitExamAction,
  setExitExamAction,
  getAutoDownloadUpdate,
  setAutoDownloadUpdate,
  setAutoBackup,
  setBackupLimit,
  resetSettings,
  getExam,
  getPatrolEnabled,
  setPatrolEnabled,
  getKeyboardLockEnabled,
  setKeyboardLockEnabled,
  getAutoInstallOnQuit,
  setAutoInstallOnQuit,
  resolveExamPolicy,
  setExamFavorite,
  parseExamCsv,
  importExamsBulk,
  recordAudit,
  listAuditLogs,
  recordRuntimeLog,
  listRuntimeLogs,
  buildExportPayload,
  parseExamFile,
  findConflict,
  importExam,
  buildProfilePayload,
  parseProfileFile,
  importProfile,
  isValidVersion,
  compareVersions,
  normalizeExportTimeWindow,
  validatePackageTimeWindow,
  sanitizeExamTimeWindow,
  resolveExamTimeWindow,
  sanitizeDescription,
  isSafePackageRelativePath,
  pickPackageSettings,
  resolveExportSessions,
  buildExamPackagePayload,
  parseExamPackageFile,
  importExamPackage,
  createBackup,
  backupIfNeeded,
  listBackups,
  restoreBackup
};
