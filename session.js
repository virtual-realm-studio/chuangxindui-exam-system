'use strict';

// 壳会话：只保存上次考试的 URL、名称、时间与退出码哈希，
// 不读取也不保存任何页面状态（答案、剩余时间、localStorage、DOM 等）。
// 正常退出时清理；异常退出后 24 小时内可据此重开原考试。

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SESSION_FILE = 'session.json';
const SESSION_VERSION = 1;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const EXIT_STATE_ACTIVE = 'active';

function resolveDataDir() {
  if (process.env.EXAM_DATA_DIR) {
    return process.env.EXAM_DATA_DIR;
  }
  return require('electron').app.getPath('userData');
}

function sessionFile() {
  return path.join(resolveDataDir(), SESSION_FILE);
}

function hashExitCode(state) {
  return crypto.createHash('sha256').update(String(state == null ? '' : state)).digest('hex');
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

function sanitizeName(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return Array.from(text).slice(0, 100).join('');
}

function sanitizeExamId(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return Array.from(text).slice(0, 120).join('');
}

function normalizeTimestamp(value) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : 0;
}

function normalizeSession(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  if (raw.version !== SESSION_VERSION) {
    return null;
  }
  if (!isHttpUrl(raw.url)) {
    return null;
  }
  const startedAt = normalizeTimestamp(raw.startedAt);
  const updatedAt = normalizeTimestamp(raw.updatedAt) || startedAt;
  if (!startedAt || !updatedAt) {
    return null;
  }
  if (typeof raw.exitCodeHash !== 'string' || !/^[a-f0-9]{64}$/.test(raw.exitCodeHash)) {
    return null;
  }
  return {
    version: SESSION_VERSION,
    examId: sanitizeExamId(raw.examId),
    url: String(raw.url),
    name: sanitizeName(raw.name) || '考试',
    startedAt,
    updatedAt,
    exitCodeHash: raw.exitCodeHash
  };
}

function writeSessionFile(record) {
  const file = sessionFile();
  const dir = path.dirname(file);
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    // 目录已存在或无权限时由后续写入报错
  }
  const text = JSON.stringify(record, null, 2);
  const temp = `${file}.tmp-${process.pid}`;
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
        // 忽略清理失败
      }
      throw err2;
    }
  }
  return record;
}

// 写入进行中的考试会话；重开时保留原始开始时间，刷新最近保存时间
function writeActiveSession(input, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const now = Number.isFinite(opts.now) ? Math.round(opts.now) : Date.now();
  const source = input && typeof input === 'object' ? input : {};
  const url = typeof source.url === 'string' ? source.url.trim() : '';
  if (!isHttpUrl(url)) {
    return null;
  }
  const startedAt = normalizeTimestamp(source.startedAt) || now;
  const record = {
    version: SESSION_VERSION,
    examId: sanitizeExamId(source.examId),
    url,
    name: sanitizeName(source.name) || '考试',
    startedAt,
    updatedAt: now,
    exitCodeHash: hashExitCode(EXIT_STATE_ACTIVE)
  };
  return writeSessionFile(record);
}

function readSession() {
  let text;
  try {
    text = fs.readFileSync(sessionFile(), 'utf8');
  } catch (err) {
    return null;
  }
  try {
    return normalizeSession(JSON.parse(text));
  } catch (err) {
    return null;
  }
}

function clearSession() {
  try {
    fs.unlinkSync(sessionFile());
    return true;
  } catch (err) {
    return err && err.code === 'ENOENT';
  }
}

// 刷新最近保存时间（心跳），不改变原始开始时间与退出码哈希
function touchSession(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const record = readSession();
  if (!record) {
    return null;
  }
  const now = Number.isFinite(opts.now) ? Math.round(opts.now) : Date.now();
  record.updatedAt = now;
  return writeSessionFile(record);
}

// 进程异常退出时记录退出码哈希（仅哈希，不保存原始退出码）
function markExitCode(code, options) {
  const opts = options && typeof options === 'object' ? options : {};
  const record = readSession();
  if (!record) {
    return null;
  }
  const now = Number.isFinite(opts.now) ? Math.round(opts.now) : Date.now();
  record.updatedAt = now;
  record.exitCodeHash = hashExitCode(String(code == null ? 'unknown' : code));
  return writeSessionFile(record);
}

// 只读会话快照：不清理过期/损坏文件、不写入 session.json；供诊断包使用
function readSessionSnapshot(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const now = Number.isFinite(opts.now) ? Math.round(opts.now) : Date.now();
  const ttl = Number.isFinite(opts.ttlMs) ? Math.max(0, opts.ttlMs) : SESSION_TTL_MS;
  const file = sessionFile();
  const empty = {
    present: false,
    status: 'missing',
    version: null,
    examId: '',
    name: '',
    url: '',
    startedAt: 0,
    updatedAt: 0,
    ageMs: 0,
    ttlMs: ttl,
    expired: false,
    resumable: false,
    exitState: 'none',
    exitCodeHashPresent: false
  };

  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return empty;
    }
    return { ...empty, status: 'unreadable', errorCode: err && err.code ? String(err.code) : 'read-error' };
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ...empty, present: true, status: 'corrupt' };
  }
  const record = normalizeSession(parsed);
  if (!record) {
    return { ...empty, present: true, status: 'corrupt', version: parsed && typeof parsed === 'object' ? parsed.version : null };
  }

  const ageMs = now - record.updatedAt;
  const expired = ageMs > ttl || ageMs < -ttl;
  const activeHash = hashExitCode(EXIT_STATE_ACTIVE);
  return {
    present: true,
    status: expired ? 'expired' : 'active',
    version: record.version,
    examId: record.examId,
    name: record.name,
    url: record.url,
    startedAt: record.startedAt,
    updatedAt: record.updatedAt,
    ageMs: Math.max(0, ageMs),
    ttlMs: ttl,
    expired,
    resumable: !expired,
    exitState: record.exitCodeHash === activeHash ? 'active' : 'recorded',
    exitCodeHashPresent: true
  };
}

// 判断是否存在 24 小时内可重开的会话；过期或损坏的会话会被清理
function peekResumable(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const now = Number.isFinite(opts.now) ? Math.round(opts.now) : Date.now();
  const ttl = Number.isFinite(opts.ttlMs) ? Math.max(0, opts.ttlMs) : SESSION_TTL_MS;
  const file = sessionFile();

  let exists = false;
  try {
    exists = fs.existsSync(file);
  } catch (err) {
    exists = false;
  }
  if (!exists) {
    return { resume: false, reason: 'none', session: null };
  }

  const session = readSession();
  if (!session) {
    clearSession();
    return { resume: false, reason: 'corrupt', session: null };
  }

  const ageMs = now - session.updatedAt;
  if (ageMs > ttl || ageMs < -ttl) {
    clearSession();
    return { resume: false, reason: 'expired', session };
  }

  return { resume: true, reason: 'active', session, ageMs };
}

module.exports = {
  SESSION_FILE,
  SESSION_VERSION,
  SESSION_TTL_MS,
  EXIT_STATE_ACTIVE,
  sessionFile,
  hashExitCode,
  normalizeSession,
  writeActiveSession,
  readSession,
  clearSession,
  touchSession,
  markExitCode,
  readSessionSnapshot,
  peekResumable
};
