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
const THEMES = ['light', 'dark'];

function dataDir() {
  // EXAM_DATA_DIR 仅用于临时脚本/自测，正式运行取 userData
  if (process.env.EXAM_DATA_DIR) return process.env.EXAM_DATA_DIR;
  return require('electron').app.getPath('userData');
}

function dataFile() {
  return path.join(dataDir(), DATA_FILE);
}

function defaultData() {
  return { version: 1, theme: 'light', exams: [] };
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
  const icon = typeof raw.icon === 'string' && (raw.icon === '' || isHttpUrl(raw.icon)) ? raw.icon : '';

  return { id, name, url, icon, createdAt };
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

  return {
    version: 1,
    theme: THEMES.includes(parsed.theme) ? parsed.theme : 'light',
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
  const custom = load().exams.slice().sort((a, b) => b.createdAt - a.createdAt);
  return [BUILTIN_EXAM, ...custom];
}

function getState() {
  const data = load();
  return {
    theme: data.theme,
    exams: [BUILTIN_EXAM, ...data.exams.slice().sort((a, b) => b.createdAt - a.createdAt)]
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
    createdAt: Date.now()
  };
  data.exams.push(exam);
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

module.exports = {
  BUILTIN_EXAM,
  getState,
  listExams,
  addExam,
  updateExam,
  removeExam,
  setTheme,
  getTheme
};
