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
    keyboardLockEnabled: sanitizePolicyValue(raw.keyboardLockEnabled)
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
    keyboardLockEnabled: checked.keyboardLockEnabled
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

  const checked = validateInput(payload);
  if (!checked.ok) return { ok: false, error: checked.error };

  const base = data.exams[index];
  const source = payload && typeof payload === 'object' ? payload : {};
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
      : base.keyboardLockEnabled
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
      keyboardLockEnabled: checked.keyboardLockEnabled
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
        : base.keyboardLockEnabled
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
    keyboardLockEnabled: checked.keyboardLockEnabled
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
      keyboardLockEnabled: checked.keyboardLockEnabled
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
  GROUP_MAX,
  NOTES_MAX,
  NOTIFICATION_KEYS,
  NOTIFICATION_DEFAULTS,
  getState,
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
  createBackup,
  backupIfNeeded,
  listBackups,
  restoreBackup
};
