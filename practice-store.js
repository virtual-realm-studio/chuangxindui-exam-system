'use strict';

// 练习模式（设备彩排）本地数据与临时会话：
// - practice.json 只保存最近一次彩排摘要与 inProgress 标记，不保存页面数据；
// - 与 data.json / session.json 完全隔离，不改变正式配置与壳会话；
// - 练习窗口使用独立非持久化 session partition（cxd-practice）。

const fs = require('fs');
const path = require('path');

const PRACTICE_FILE = 'practice.json';
const PRACTICE_VERSION = 1;
const PRACTICE_PARTITION = 'cxd-practice';
const MAX_FILE_BYTES = 16 * 1024;
const MAX_DURATION_MS = 24 * 60 * 60 * 1000;
const MAX_EXAM_ID_LENGTH = 120;
const MAX_EXAM_NAME_LENGTH = 100;
const MAX_URL_LENGTH = 2048;
const PREFLIGHT_ITEM_IDS = ['os', 'power', 'display', 'update', 'connectivity', 'time', 'remote'];
const PREFLIGHT_STATUSES = ['ok', 'warn', 'block'];
const PRACTICE_STATUSES = ['completed', 'interrupted', 'failed'];

let practiceSession = null;

function resolveDataDir() {
  if (process.env.EXAM_DATA_DIR) {
    return process.env.EXAM_DATA_DIR;
  }
  try {
    return require('electron').app.getPath('userData');
  } catch (err) {
    return process.cwd();
  }
}

function practiceFile() {
  return path.join(resolveDataDir(), PRACTICE_FILE);
}

function isHttpUrl(value) {
  if (typeof value !== 'string' || !value) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (err) {
    return false;
  }
}

function sanitizeText(value, maxLength) {
  const text = typeof value === 'string' ? value.trim() : '';
  return Array.from(text).slice(0, maxLength).join('');
}

function normalizeTimestamp(value) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : 0;
}

function normalizeDuration(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  return Math.min(MAX_DURATION_MS, Math.floor(num));
}

function sanitizePreflight(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const itemsRaw = Array.isArray(raw.items) ? raw.items : [];
  const byId = new Map();
  for (const item of itemsRaw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const id = typeof item.id === 'string' ? item.id : '';
    const status = typeof item.status === 'string' ? item.status : '';
    if (!PREFLIGHT_ITEM_IDS.includes(id) || !PREFLIGHT_STATUSES.includes(status) || byId.has(id)) {
      continue;
    }
    byId.set(id, { id, status });
  }
  const items = PREFLIGHT_ITEM_IDS.filter((id) => byId.has(id)).map((id) => byId.get(id));
  const blocked = raw.blocked === true;
  const warningsRaw = Number(raw.warnings);
  const warnings = Number.isFinite(warningsRaw)
    ? Math.max(0, Math.min(PREFLIGHT_ITEM_IDS.length, Math.floor(warningsRaw)))
    : 0;
  const ok = typeof raw.ok === 'boolean' ? raw.ok && !blocked : !blocked;
  return {
    checkedAt: normalizeTimestamp(raw.checkedAt),
    ok,
    blocked,
    warnings,
    items
  };
}

function sanitizePolicy(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    patrolEnabled: Boolean(source.patrolEnabled),
    keyboardLockEnabled: Boolean(source.keyboardLockEnabled)
  };
}

function sanitizePageLoad(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    ok: source.ok === true,
    checkedAt: normalizeTimestamp(source.checkedAt)
  };
}

function normalizeRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  if (raw.version !== PRACTICE_VERSION) {
    return null;
  }
  const lastExamId = sanitizeText(raw.lastExamId, MAX_EXAM_ID_LENGTH);
  const lastExamName = sanitizeText(raw.lastExamName, MAX_EXAM_NAME_LENGTH);
  const rawUrl = typeof raw.lastExamUrl === 'string' ? raw.lastExamUrl.trim() : '';
  if (!isHttpUrl(rawUrl)) {
    return null;
  }
  const lastExamUrl = sanitizeText(rawUrl, MAX_URL_LENGTH);
  if (!isHttpUrl(lastExamUrl)) {
    return null;
  }
  if (!lastExamId || !lastExamName) {
    return null;
  }
  const status = PRACTICE_STATUSES.includes(raw.status) ? raw.status : '';
  if (!status) {
    return null;
  }
  const startedAt = normalizeTimestamp(raw.startedAt);
  if (!startedAt) {
    return null;
  }
  const inProgress = raw.inProgress === true;
  const endedAt = normalizeTimestamp(raw.endedAt);
  if (!inProgress && !endedAt) {
    return null;
  }
  const durationMs = normalizeDuration(raw.durationMs);
  const lastPracticeAt = normalizeTimestamp(raw.lastPracticeAt) || endedAt || startedAt;
  return {
    version: PRACTICE_VERSION,
    inProgress,
    lastExamId,
    lastExamName,
    lastExamUrl,
    lastPracticeAt,
    startedAt,
    endedAt,
    durationMs,
    status,
    preflight: sanitizePreflight(raw.preflight),
    policy: sanitizePolicy(raw.policy),
    pageLoad: sanitizePageLoad(raw.pageLoad)
  };
}

function readRecord() {
  let buffer;
  try {
    buffer = fs.readFileSync(practiceFile());
  } catch (err) {
    return null;
  }
  if (!buffer || buffer.length > MAX_FILE_BYTES) {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(buffer.toString('utf8'));
  } catch (err) {
    return null;
  }
  return normalizeRecord(parsed);
}

function writeRecord(record) {
  const normalized = normalizeRecord(record);
  if (!normalized) {
    return null;
  }
  const file = practiceFile();
  const text = JSON.stringify(normalized, null, 2);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } catch (err) {
    // 目录已存在或无权限时由后续写入报错
  }
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(temp, text, 'utf8');
    fs.renameSync(temp, file);
  } catch (err) {
    try {
      fs.writeFileSync(file, text, 'utf8');
    } catch (err2) {
      try {
        fs.unlinkSync(temp);
      } catch (err3) {
        // 忽略临时文件清理失败
      }
      throw err2;
    }
    try {
      fs.unlinkSync(temp);
    } catch (err3) {
      // 忽略临时文件清理失败
    }
  }
  return normalized;
}

function deleteRecord() {
  try {
    fs.unlinkSync(practiceFile());
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'ENOENT');
  }
}

function beginPractice(input) {
  const opts = input && typeof input === 'object' ? input : {};
  const exam = opts.exam && typeof opts.exam === 'object' ? opts.exam : {};
  const now = Number.isFinite(opts.now) ? Math.round(opts.now) : Date.now();
  const startedAt = normalizeTimestamp(opts.startedAt) || now;
  const policy = opts.policy && typeof opts.policy === 'object' ? opts.policy : {};
  return writeRecord({
    version: PRACTICE_VERSION,
    inProgress: true,
    lastExamId: exam.id,
    lastExamName: exam.name,
    lastExamUrl: exam.url,
    lastPracticeAt: startedAt,
    startedAt,
    endedAt: 0,
    durationMs: 0,
    status: 'interrupted',
    preflight: opts.preflight || null,
    policy: {
      patrolEnabled: policy.patrolEnabled,
      keyboardLockEnabled: policy.keyboardLockEnabled
    },
    pageLoad: { ok: false, checkedAt: 0 }
  });
}

function updatePageLoad(patch) {
  const current = readRecord();
  if (!current) {
    return null;
  }
  const opts = patch && typeof patch === 'object' ? patch : {};
  const checkedAt = normalizeTimestamp(opts.checkedAt) || Date.now();
  return writeRecord({
    ...current,
    pageLoad: { ok: opts.ok === true, checkedAt }
  });
}

function finishPractice(patch) {
  const current = readRecord();
  if (!current) {
    return null;
  }
  const opts = patch && typeof patch === 'object' ? patch : {};
  const now = Number.isFinite(opts.now) ? Math.round(opts.now) : Date.now();
  const endedAt = normalizeTimestamp(opts.endedAt) || now;
  const startedAt = current.startedAt || endedAt;
  const durationMs = normalizeDuration(
    opts.durationMs !== undefined ? opts.durationMs : endedAt - startedAt
  );
  const status = PRACTICE_STATUSES.includes(opts.status)
    ? opts.status
    : opts.pageLoadOk === false
      ? 'failed'
      : 'completed';
  const pageLoadOk = opts.pageLoadOk !== undefined ? opts.pageLoadOk === true : current.pageLoad.ok;
  const pageLoadAt =
    normalizeTimestamp(opts.pageLoadAt) || current.pageLoad.checkedAt || endedAt;
  return writeRecord({
    ...current,
    inProgress: false,
    endedAt,
    durationMs,
    lastPracticeAt: endedAt,
    status,
    pageLoad: { ok: pageLoadOk, checkedAt: pageLoadAt }
  });
}

function recoverInterrupted(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const now = Number.isFinite(opts.now) ? Math.round(opts.now) : Date.now();
  const current = readRecord();
  if (!current || !current.inProgress) {
    return { recovered: false, record: current };
  }
  const endedAt = now;
  const updated = {
    ...current,
    inProgress: false,
    endedAt,
    durationMs: normalizeDuration(endedAt - current.startedAt),
    lastPracticeAt: endedAt,
    status: 'interrupted'
  };
  let record = updated;
  let writeFailed = false;
  try {
    const written = writeRecord(updated);
    if (written) {
      record = written;
    } else {
      writeFailed = true;
    }
  } catch (err) {
    writeFailed = true;
  }
  return { recovered: true, record, previous: current, writeFailed };
}

function getPracticeSession() {
  if (!practiceSession) {
    const { session } = require('electron');
    practiceSession = session.fromPartition(PRACTICE_PARTITION);
  }
  return practiceSession;
}

async function clearPracticeSession() {
  const errors = [];
  let target;
  try {
    target = getPracticeSession();
  } catch (err) {
    errors.push(err && err.code ? String(err.code) : 'partition-error');
    return { ok: false, errors };
  }
  try {
    await target.clearStorageData();
  } catch (err) {
    errors.push(err && err.code ? String(err.code) : 'clear-storage-failed');
  }
  try {
    await target.clearCache();
  } catch (err) {
    errors.push(err && err.code ? String(err.code) : 'clear-cache-failed');
  }
  return { ok: errors.length === 0, errors };
}

module.exports = {
  PRACTICE_FILE,
  PRACTICE_VERSION,
  PRACTICE_PARTITION,
  MAX_FILE_BYTES,
  MAX_DURATION_MS,
  MAX_EXAM_ID_LENGTH,
  MAX_EXAM_NAME_LENGTH,
  MAX_URL_LENGTH,
  PREFLIGHT_ITEM_IDS,
  PREFLIGHT_STATUSES,
  PRACTICE_STATUSES,
  practiceFile,
  isHttpUrl,
  normalizeRecord,
  sanitizePreflight,
  readRecord,
  writeRecord,
  deleteRecord,
  beginPractice,
  updatePageLoad,
  finishPractice,
  recoverInterrupted,
  getPracticeSession,
  clearPracticeSession
};
