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
const THEMES = ['light', 'dark', 'system'];
const CLOSE_BEHAVIORS = ['tray', 'quit'];
const DEFAULT_CLOSE_BEHAVIOR = 'tray';
const UI_SCALES = [100, 110, 125];
const UPDATE_CHECK_MODES = ['auto', 'notify', 'manual'];
const TRAY_ACTIONS = ['openApp', 'openSettings', 'none'];
const EXAM_SORTS = ['custom', 'recent', 'name'];
const EXAM_VIEWS = ['grid', 'list'];
const LAST_VIEWS = ['home', 'settings'];
const NOTIFICATION_KEYS = ['hideToTray', 'examExit', 'updateDoneSound'];
const NOTIFICATION_DEFAULTS = {
  hideToTray: true,
  examExit: true,
  updateDoneSound: false
};

function dataDir() {
  // EXAM_DATA_DIR 仅用于临时脚本/自测，正式运行取 userData
  if (process.env.EXAM_DATA_DIR) return process.env.EXAM_DATA_DIR;
  return require('electron').app.getPath('userData');
}

function dataFile() {
  return path.join(dataDir(), DATA_FILE);
}

function defaultData() {
  return {
    version: 1,
    theme: 'light',
    closeBehavior: DEFAULT_CLOSE_BEHAVIOR,
    uiScale: 100,
    updateCheckMode: 'auto',
    notifications: { ...NOTIFICATION_DEFAULTS },
    trayAction: 'openApp',
    launchOnBoot: false,
    startMinimized: false,
    rememberWindow: true,
    examSort: 'custom',
    examView: 'grid',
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
    updateDoneSound: normalizeBoolean(source.updateDoneSound, NOTIFICATION_DEFAULTS.updateDoneSound)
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

// 按当前排序设置排列自定义考试；内置考试由调用方固定放在最前
function sortCustomExams(exams, data) {
  const list = exams.slice();

  if (data.examSort === 'name') {
    return list.sort((a, b) => {
      const byName = a.name.localeCompare(b.name, 'zh-CN');
      return byName !== 0 ? byName : (b.createdAt || 0) - (a.createdAt || 0);
    });
  }

  if (data.examSort === 'recent') {
    return list.sort((a, b) => {
      const byRecent = (b.lastUsedAt || 0) - (a.lastUsedAt || 0);
      return byRecent !== 0 ? byRecent : (b.createdAt || 0) - (a.createdAt || 0);
    });
  }

  const order = buildExamOrder(data.examOrder, list);
  const index = new Map(order.map((id, position) => [id, position]));
  return list.sort((a, b) => {
    const left = index.has(a.id) ? index.get(a.id) : Number.MAX_SAFE_INTEGER;
    const right = index.has(b.id) ? index.get(b.id) : Number.MAX_SAFE_INTEGER;
    if (left !== right) return left - right;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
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

  return { ok: true, name, url, icon };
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

  return { id, name, url, icon, createdAt, lastUsedAt };
}

function backupBrokenFile(file) {
  try {
    fs.renameSync(file, `${file}.bak-${Date.now()}`);
  } catch (err) {
    // 备份失败忽略，仍回退默认值
  }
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

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      (parsed.exams !== undefined && !Array.isArray(parsed.exams))) {
    backupBrokenFile(file);
    return defaultData();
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

  const uiScale = Number(parsed.uiScale);

  return {
    version: 1,
    theme: THEMES.includes(parsed.theme) ? parsed.theme : 'light',
    closeBehavior: CLOSE_BEHAVIORS.includes(parsed.closeBehavior)
      ? parsed.closeBehavior
      : DEFAULT_CLOSE_BEHAVIOR,
    uiScale: UI_SCALES.includes(uiScale) ? uiScale : 100,
    updateCheckMode: UPDATE_CHECK_MODES.includes(parsed.updateCheckMode)
      ? parsed.updateCheckMode
      : 'auto',
    notifications: sanitizeNotifications(parsed.notifications),
    trayAction: TRAY_ACTIONS.includes(parsed.trayAction) ? parsed.trayAction : 'openApp',
    launchOnBoot: normalizeBoolean(parsed.launchOnBoot, false),
    startMinimized: normalizeBoolean(parsed.startMinimized, false),
    rememberWindow: normalizeBoolean(parsed.rememberWindow, true),
    examSort: EXAM_SORTS.includes(parsed.examSort) ? parsed.examSort : 'custom',
    examView: EXAM_VIEWS.includes(parsed.examView) ? parsed.examView : 'grid',
    examOrder: buildExamOrder(parsed.examOrder, exams),
    windowBounds: sanitizeWindowBounds(parsed.windowBounds),
    lastView: LAST_VIEWS.includes(parsed.lastView) ? parsed.lastView : 'home',
    exams
  };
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
    theme: data.theme,
    closeBehavior: data.closeBehavior,
    uiScale: data.uiScale,
    updateCheckMode: data.updateCheckMode,
    notifications: { ...data.notifications },
    trayAction: data.trayAction,
    launchOnBoot: data.launchOnBoot,
    startMinimized: data.startMinimized,
    rememberWindow: data.rememberWindow,
    examSort: data.examSort,
    examView: data.examView,
    examOrder: data.examOrder.slice(),
    windowBounds: data.windowBounds ? { ...data.windowBounds } : null,
    lastView: data.lastView,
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
    lastUsedAt: 0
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

  const exam = {
    ...data.exams[index],
    name: checked.name,
    url: checked.url,
    icon: checked.icon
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

function getExam(id) {
  return listExams().find((item) => item.id === id) || null;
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
        icon: exam.icon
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
  return { ok: true, exam: { name: checked.name, url: checked.url, icon: checked.icon } };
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

    const exam = {
      ...data.exams[index],
      name: checked.name,
      url: checked.url,
      icon: checked.icon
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
    lastUsedAt: 0
  };
  data.exams.push(exam);
  data.examOrder = buildExamOrder([exam.id, ...data.examOrder], data.exams);
  if (!save(data)) return { ok: false, error: SAVE_FAILED_ERROR };
  return { ok: true, mode: 'new', exam };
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
  getExam,
  buildExportPayload,
  parseExamFile,
  findConflict,
  importExam
};
