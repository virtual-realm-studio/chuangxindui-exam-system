'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const store = require('./store');

const ENTRY_CMD = '一键开考.cmd';
const ENTRY_PS1 = 'start-exam.ps1';
const MANIFEST_FILE = 'exam-package.json';
const CONFIG_FILE = 'exam-package.cxdprofile';
const README_FILE = 'README.txt';
const SUMS_FILE = 'SHA256SUMS.txt';
const MANIFEST_FORMAT = 'cxdexam-package-manifest';
const INSTALLER_DIR = 'installer';
const SOURCE_URL = 'https://github.com/virtual-realm-studio/chuangxindui-exam-system';
const ERRORS = store.PACKAGE_ERRORS;
const EXPORT_MIN_VERSION = '2.4.0';
const DEFAULT_UPDATE_SERVER = 'https://ks.cxdx.dpdns.org';
const CONFIG_TIMEOUT_MS = 10000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const TEMP_PREFIX = 'cxd-exam-package-';
const MAX_ZIP_ENTRY_SIZE = 1024 * 1024 * 1024;

const EXPORT_ERRORS = {
  dev: '开发环境不支持导出考试包，请在安装版中操作',
  noExam: '还没有自定义考试，请先新建考试',
  config: '无法获取官方更新信息，请检查网络后重试',
  versionMismatch: '官方更新地址当前版本（v{remote}）与当前客户端（v{current}）不一致，请先更新客户端后重试',
  missingInstaller: '官方更新清单缺少安装包或校验信息，无法生成考试包',
  download: '下载安装包失败：{reason}',
  verifyInstaller: '安装包校验失败，请重试或联系管理员',
  tempDir: '无法创建临时目录，请检查磁盘或安全软件后重试',
  verifyZip: '考试包生成校验失败，已清理临时文件',
  save: '保存考试包失败，请检查磁盘或安全软件后重试',
  cancelled: '已取消导出考试包'
};

class PackageError extends Error {
  constructor(message, code) {
    super(message || ERRORS.damaged);
    this.name = 'PackageError';
    this.code = code || 'package';
  }
}

class ExportError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ExportError';
    this.code = code;
  }
}

function installerRelativePath(version) {
  return `${INSTALLER_DIR}/ChuangxinExamSystem-Setup-${version}.exe`;
}

function installerOriginalName(version) {
  return `创新队考试系统-安装包-${version}.exe`;
}

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sha512Hex(buffer) {
  return crypto.createHash('sha512').update(buffer).digest('hex');
}

function normalizeSha512(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (/^[a-fA-F0-9]{128}$/.test(text)) return text.toLowerCase();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return '';
  try {
    const decoded = Buffer.from(text, 'base64');
    if (decoded.length !== 64) return '';
    return decoded.toString('hex');
  } catch (err) {
    return '';
  }
}

/* =========================================================
   最小 ZIP 写入 / 读取（基于 Node 内置 zlib，不新增依赖）
   ========================================================= */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const value = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date();
  const year = Math.max(1980, value.getFullYear());
  const time = (value.getHours() << 11) | (value.getMinutes() << 5) | Math.floor(value.getSeconds() / 2);
  const day = ((year - 1980) << 9) | ((value.getMonth() + 1) << 5) | value.getDate();
  return { time, date: day };
}

function createZip(entries) {
  if (!Array.isArray(entries) || !entries.length) {
    throw new PackageError(ERRORS.damaged, 'zip-empty');
  }
  const seen = new Set();
  const prepared = entries.map((entry) => {
    const entryPath = entry && typeof entry.path === 'string' ? entry.path : '';
    if (!store.isSafePackageRelativePath(entryPath) || seen.has(entryPath)) {
      throw new PackageError(ERRORS.damaged, 'zip-path');
    }
    seen.add(entryPath);
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data || ''), 'utf8');
    const shouldCompress = entry.compress !== false && data.length > 0;
    const compressed = shouldCompress ? zlib.deflateRawSync(data, { level: 6 }) : data;
    return {
      path: entryPath,
      name: Buffer.from(entryPath, 'utf8'),
      data,
      compressed,
      method: shouldCompress ? 8 : 0,
      crc: crc32(data)
    };
  });
  if (prepared.length > 65535) {
    throw new PackageError(ERRORS.damaged, 'zip-count');
  }

  const stamp = dosDateTime(new Date());
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const item of prepared) {
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(item.method, 8);
    local.writeUInt16LE(stamp.time, 10);
    local.writeUInt16LE(stamp.date, 12);
    local.writeUInt32LE(item.crc, 14);
    local.writeUInt32LE(item.compressed.length, 18);
    local.writeUInt32LE(item.data.length, 22);
    local.writeUInt16LE(item.name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, item.name, item.compressed);

    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(item.method, 10);
    dir.writeUInt16LE(stamp.time, 12);
    dir.writeUInt16LE(stamp.date, 14);
    dir.writeUInt32LE(item.crc, 16);
    dir.writeUInt32LE(item.compressed.length, 20);
    dir.writeUInt32LE(item.data.length, 24);
    dir.writeUInt16LE(item.name.length, 28);
    dir.writeUInt16LE(0, 30);
    dir.writeUInt16LE(0, 32);
    dir.writeUInt16LE(0, 34);
    dir.writeUInt16LE(0, 36);
    dir.writeUInt32LE(0, 38);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, item.name);

    offset += local.length + item.name.length + item.compressed.length;
  }

  const centralBuffer = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(prepared.length, 8);
  eocd.writeUInt16LE(prepared.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...chunks, centralBuffer, eocd]);
}

function readZip(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new PackageError(ERRORS.damaged, 'zip-short');
  }
  let eocdOffset = -1;
  const minOffset = Math.max(0, buffer.length - 22 - 65535);
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (
      buffer.readUInt32LE(i) === 0x06054b50 &&
      i + 22 + buffer.readUInt16LE(i + 20) === buffer.length
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new PackageError(ERRORS.damaged, 'zip-eocd');
  }

  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const cdDisk = buffer.readUInt16LE(eocdOffset + 6);
  const diskEntries = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (diskNumber !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) {
    throw new PackageError(ERRORS.damaged, 'zip-multidisk');
  }
  if (cdOffset + cdSize > buffer.length) {
    throw new PackageError(ERRORS.damaged, 'zip-cd-bounds');
  }

  const files = new Map();
  const directories = [];
  let cursor = cdOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new PackageError(ERRORS.damaged, 'zip-cd-entry');
    }
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const crc = buffer.readUInt32LE(cursor + 16);
    const compSize = buffer.readUInt32LE(cursor + 20);
    const uncompSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const diskStart = buffer.readUInt16LE(cursor + 34);
    const externalAttrs = buffer.readUInt32LE(cursor + 38);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const nameStart = cursor + 46;
    const nextCursor = nameStart + nameLen + extraLen + commentLen;
    if (nextCursor > buffer.length) {
      throw new PackageError(ERRORS.damaged, 'zip-cd-name');
    }
    const rawName = buffer.subarray(nameStart, nameStart + nameLen).toString('utf8');
    cursor = nextCursor;

    if ((flags & 0x0001) !== 0 || diskStart !== 0) {
      throw new PackageError(ERRORS.damaged, 'zip-encrypted');
    }
    if (method !== 0 && method !== 8) {
      throw new PackageError(ERRORS.damaged, 'zip-method');
    }
    if (uncompSize > MAX_ZIP_ENTRY_SIZE) {
      throw new PackageError(ERRORS.damaged, 'zip-entry-size');
    }
    const unixMode = (externalAttrs >>> 16) & 0xf000;
    if (unixMode === 0xa000) {
      throw new PackageError(ERRORS.damaged, 'zip-symlink');
    }
    if (rawName.endsWith('/')) {
      const dirName = rawName.slice(0, -1);
      if (!store.isSafePackageRelativePath(dirName) || compSize !== 0 || uncompSize !== 0) {
        throw new PackageError(ERRORS.damaged, 'zip-dir');
      }
      if (files.has(dirName) || directories.includes(dirName)) {
        throw new PackageError(ERRORS.damaged, 'zip-dup');
      }
      directories.push(dirName);
      continue;
    }
    if (!store.isSafePackageRelativePath(rawName)) {
      throw new PackageError(ERRORS.damaged, 'zip-path');
    }
    if (files.has(rawName) || directories.includes(rawName)) {
      throw new PackageError(ERRORS.damaged, 'zip-dup');
    }
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new PackageError(ERRORS.damaged, 'zip-local');
    }
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > buffer.length) {
      throw new PackageError(ERRORS.damaged, 'zip-data-bounds');
    }
    const localName = buffer
      .subarray(localOffset + 30, localOffset + 30 + localNameLen)
      .toString('utf8');
    if (localName !== rawName) {
      throw new PackageError(ERRORS.damaged, 'zip-local-name');
    }
    const compressed = buffer.subarray(dataStart, dataStart + compSize);
    let content;
    try {
      if (method === 0) {
        content = Buffer.from(compressed);
      } else {
        content = zlib.inflateRawSync(compressed, {
          maxOutputLength: Math.max(uncompSize, 1) + 1024
        });
      }
    } catch (err) {
      throw new PackageError(ERRORS.damaged, 'zip-inflate');
    }
    if (content.length !== uncompSize || crc32(content) !== crc) {
      throw new PackageError(ERRORS.damaged, 'zip-crc');
    }
    files.set(rawName, content);
  }

  return { files, directories };
}

/* =========================================================
   清单、配置与包完整性校验
   ========================================================= */

function parseLatestYml(text) {
  const source = String(text || '').replace(/^\uFEFF/, '');
  const result = {};
  source.split(/\r?\n/).forEach((line) => {
    const match = /^([A-Za-z0-9_-]+):\s*(.*?)\s*$/.exec(line);
    if (!match) return;
    let value = match[2];
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[match[1]] = value;
  });
  return result;
}

function parseManifestSessions(rawSessions) {
  if (
    !Array.isArray(rawSessions) ||
    rawSessions.length < 1 ||
    rawSessions.length > store.PACKAGE_MAX_SESSIONS
  ) {
    throw new PackageError(ERRORS.configInvalid, 'manifest-sessions');
  }
  const seenIds = new Set();
  const seenIndexes = new Set();
  const sessions = [];
  for (const raw of rawSessions) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new PackageError(ERRORS.configInvalid, 'manifest-session-shape');
    }
    const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId.trim() : '';
    if (!sessionId || seenIds.has(sessionId)) {
      throw new PackageError(ERRORS.configInvalid, 'manifest-session-id');
    }
    seenIds.add(sessionId);
    if (
      !Number.isInteger(raw.examIndex) ||
      raw.examIndex < 0 ||
      raw.examIndex >= store.PACKAGE_MAX_SESSIONS ||
      seenIndexes.has(raw.examIndex)
    ) {
      throw new PackageError(ERRORS.configInvalid, 'manifest-session-index');
    }
    seenIndexes.add(raw.examIndex);
    if (
      typeof raw.examName !== 'string' ||
      !raw.examName ||
      typeof raw.examUrl !== 'string' ||
      !raw.examUrl
    ) {
      throw new PackageError(ERRORS.entryMismatch, 'manifest-session-entry');
    }
    const windowResult = store.validatePackageTimeWindow(
      raw.window === undefined ? null : raw.window,
      { requireMode: true }
    );
    if (!windowResult.ok) {
      throw new PackageError(ERRORS.timeWindowInvalid, 'manifest-session-window');
    }
    sessions.push({
      sessionId,
      examIndex: raw.examIndex,
      examName: raw.examName,
      examUrl: raw.examUrl,
      window: windowResult.timeWindow
    });
  }
  return sessions;
}

function parseManifest(text) {
  let manifest;
  try {
    manifest = JSON.parse(String(text || '').replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new PackageError(ERRORS.damaged, 'manifest-json');
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new PackageError(ERRORS.formatInvalid, 'manifest-shape');
  }
  if (manifest.format !== MANIFEST_FORMAT) {
    throw new PackageError(ERRORS.formatInvalid, 'manifest-format');
  }
  const schemaVersion = manifest.schemaVersion;
  const version = manifest.version;
  if (
    (Number.isInteger(schemaVersion) && schemaVersion > store.PACKAGE_SCHEMA_VERSION) ||
    (Number.isInteger(version) && version > store.PACKAGE_SCHEMA_VERSION)
  ) {
    throw new PackageError(ERRORS.schemaTooHigh, 'manifest-schema-high');
  }
  if (
    !Number.isInteger(schemaVersion) ||
    !Number.isInteger(version) ||
    schemaVersion !== version ||
    schemaVersion < store.PACKAGE_MIN_SCHEMA_VERSION ||
    schemaVersion > store.PACKAGE_SCHEMA_VERSION
  ) {
    throw new PackageError(ERRORS.formatInvalid, 'manifest-version');
  }
  const packageId = typeof manifest.packageId === 'string' ? manifest.packageId.trim() : '';
  const appVersion = typeof manifest.appVersion === 'string' ? manifest.appVersion.trim() : '';
  const minClientVersion = typeof manifest.minClientVersion === 'string'
    ? manifest.minClientVersion.trim()
    : '';
  if (!packageId || !store.isValidVersion(appVersion) || !store.isValidVersion(minClientVersion)) {
    throw new PackageError(ERRORS.formatInvalid, 'manifest-version-value');
  }
  if (typeof manifest.createdAt !== 'string' || !manifest.createdAt) {
    throw new PackageError(ERRORS.formatInvalid, 'manifest-created');
  }
  let description = '';
  if (manifest.description !== undefined && manifest.description !== null) {
    if (typeof manifest.description !== 'string' || Array.from(manifest.description).length > 500) {
      throw new PackageError(ERRORS.configInvalid, 'manifest-description');
    }
    description = store.sanitizeDescription(manifest.description);
  }

  let timeWindow = null;
  let entry = null;
  let sessions = [];
  if (schemaVersion === 2) {
    const timeWindowResult = store.validatePackageTimeWindow(
      manifest.timeWindow === undefined ? null : manifest.timeWindow,
      { forceMode: 'advisory' }
    );
    if (!timeWindowResult.ok) {
      throw new PackageError(ERRORS.timeWindowInvalid, 'manifest-timewindow');
    }
    timeWindow = timeWindowResult.timeWindow;
    const rawEntry = manifest.entry;
    if (
      !rawEntry ||
      typeof rawEntry !== 'object' ||
      Array.isArray(rawEntry) ||
      rawEntry.examIndex !== 0 ||
      typeof rawEntry.examName !== 'string' ||
      !rawEntry.examName ||
      typeof rawEntry.examUrl !== 'string' ||
      !rawEntry.examUrl
    ) {
      throw new PackageError(ERRORS.entryMismatch, 'manifest-entry');
    }
    entry = { examIndex: 0, examName: rawEntry.examName, examUrl: rawEntry.examUrl };
    sessions = [{
      sessionId: 'legacy-0',
      examIndex: 0,
      examName: rawEntry.examName,
      examUrl: rawEntry.examUrl,
      window: timeWindow
    }];
  } else {
    sessions = parseManifestSessions(manifest.sessions);
    const first = sessions[0];
    entry = { examIndex: first.examIndex, examName: first.examName, examUrl: first.examUrl };
  }

  const installerRaw = manifest.installer;
  if (!installerRaw || typeof installerRaw !== 'object' || Array.isArray(installerRaw)) {
    throw new PackageError(ERRORS.formatInvalid, 'manifest-installer');
  }
  const installerFile = typeof installerRaw.file === 'string' ? installerRaw.file : '';
  if (
    !store.isSafePackageRelativePath(installerFile) ||
    installerFile !== installerRelativePath(appVersion) ||
    typeof installerRaw.originalName !== 'string' ||
    !installerRaw.originalName.trim() ||
    typeof installerRaw.version !== 'string' ||
    installerRaw.version.trim() !== appVersion ||
    !Number.isInteger(installerRaw.size) ||
    installerRaw.size <= 0 ||
    typeof installerRaw.sha256 !== 'string' ||
    !/^[a-fA-F0-9]{64}$/.test(installerRaw.sha256) ||
    typeof installerRaw.sha512 !== 'string' ||
    !/^[a-fA-F0-9]{128}$/.test(installerRaw.sha512)
  ) {
    throw new PackageError(ERRORS.formatInvalid, 'manifest-installer-fields');
  }
  const installer = {
    file: installerFile,
    originalName: installerRaw.originalName.trim(),
    version: appVersion,
    size: installerRaw.size,
    sha256: installerRaw.sha256.toLowerCase(),
    sha512: installerRaw.sha512.toLowerCase()
  };

  const configRaw = manifest.config;
  if (
    !configRaw ||
    typeof configRaw !== 'object' ||
    Array.isArray(configRaw) ||
    configRaw.file !== CONFIG_FILE ||
    typeof configRaw.sha256 !== 'string' ||
    !/^[a-fA-F0-9]{64}$/.test(configRaw.sha256)
  ) {
    throw new PackageError(ERRORS.formatInvalid, 'manifest-config');
  }
  const config = { file: CONFIG_FILE, sha256: configRaw.sha256.toLowerCase() };

  if (!Array.isArray(manifest.files)) {
    throw new PackageError(ERRORS.damaged, 'manifest-files');
  }
  const files = [];
  const seen = new Set();
  for (const item of manifest.files) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.path !== 'string' ||
      !store.isSafePackageRelativePath(item.path) ||
      !Number.isInteger(item.size) ||
      item.size < 0 ||
      typeof item.sha256 !== 'string' ||
      !/^[a-fA-F0-9]{64}$/.test(item.sha256)
    ) {
      throw new PackageError(ERRORS.damaged, 'manifest-file-item');
    }
    if (seen.has(item.path)) {
      throw new PackageError(ERRORS.damaged, 'manifest-file-dup');
    }
    seen.add(item.path);
    files.push({ path: item.path, size: item.size, sha256: item.sha256.toLowerCase() });
  }

  return {
    format: MANIFEST_FORMAT,
    version: schemaVersion,
    schemaVersion,
    packageId,
    createdAt: manifest.createdAt,
    appVersion,
    minClientVersion,
    description,
    timeWindow,
    entry,
    sessions,
    installer,
    config,
    files
  };
}

function sameTimeWindow(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.start === b.start && a.end === b.end && (a.mode || 'advisory') === (b.mode || 'advisory');
}

function sameSessions(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i];
    const right = b[i];
    if (
      left.sessionId !== right.sessionId ||
      left.examIndex !== right.examIndex ||
      left.examName !== right.examName ||
      left.examUrl !== right.examUrl ||
      !sameTimeWindow(left.window, right.window)
    ) {
      return false;
    }
  }
  return true;
}

function verifyPackageFiles(files, options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (!(files instanceof Map)) throw new PackageError(ERRORS.damaged, 'files-map');

  const directories = Array.isArray(opts.directories) ? opts.directories : [];
  for (const dir of directories) {
    if (dir !== INSTALLER_DIR) {
      throw new PackageError(ERRORS.damaged, 'extra-dir');
    }
  }

  const manifestBuffer = files.get(MANIFEST_FILE);
  if (!manifestBuffer) throw new PackageError(ERRORS.damaged, 'missing-manifest');
  const manifest = parseManifest(manifestBuffer.toString('utf8'));
  const expectedFiles = [
    ENTRY_CMD,
    ENTRY_PS1,
    MANIFEST_FILE,
    CONFIG_FILE,
    README_FILE,
    SUMS_FILE,
    manifest.installer.file
  ];
  const expectedSet = new Set(expectedFiles);
  if (files.size !== expectedSet.size) {
    throw new PackageError(ERRORS.damaged, 'file-count');
  }
  for (const key of files.keys()) {
    if (!expectedSet.has(key)) {
      throw new PackageError(ERRORS.damaged, 'extra-file');
    }
  }
  for (const expected of expectedFiles) {
    if (!files.has(expected)) {
      throw new PackageError(ERRORS.damaged, 'missing-file');
    }
  }

  const sumsText = files
    .get(SUMS_FILE)
    .toString('utf8')
    .replace(/^\uFEFF/, '');
  const sumsMap = new Map();
  const lines = sumsText.split(/\r?\n/).filter((line) => line !== '');
  for (const line of lines) {
    const match = /^([0-9a-fA-F]{64})  (.+)$/.exec(line);
    if (!match) throw new PackageError(ERRORS.damaged, 'sums-format');
    const hash = match[1].toLowerCase();
    const rel = match[2];
    if (!store.isSafePackageRelativePath(rel) || sumsMap.has(rel)) {
      throw new PackageError(ERRORS.damaged, 'sums-path');
    }
    sumsMap.set(rel, hash);
  }
  const listedExpected = expectedFiles.filter((name) => name !== SUMS_FILE);
  if (sumsMap.size !== listedExpected.length) {
    throw new PackageError(ERRORS.damaged, 'sums-count');
  }
  for (const rel of listedExpected) {
    if (!sumsMap.has(rel)) throw new PackageError(ERRORS.damaged, 'sums-missing');
    if (sha256Hex(files.get(rel)) !== sumsMap.get(rel)) {
      throw new PackageError(ERRORS.damaged, 'sums-hash');
    }
  }

  const manifestFilePaths = [ENTRY_CMD, ENTRY_PS1, CONFIG_FILE, README_FILE, manifest.installer.file];
  if (manifest.files.length !== manifestFilePaths.length) {
    throw new PackageError(ERRORS.damaged, 'manifest-files-count');
  }
  const manifestFileMap = new Map(manifest.files.map((item) => [item.path, item]));
  if (manifestFileMap.size !== manifestFilePaths.length) {
    throw new PackageError(ERRORS.damaged, 'manifest-files-dup');
  }
  for (const rel of manifestFilePaths) {
    const info = manifestFileMap.get(rel);
    if (!info) throw new PackageError(ERRORS.damaged, 'manifest-files-missing');
    const content = files.get(rel);
    if (content.length !== info.size || sha256Hex(content) !== info.sha256) {
      throw new PackageError(ERRORS.damaged, 'manifest-file-mismatch');
    }
  }

  const configBuffer = files.get(CONFIG_FILE);
  if (sha256Hex(configBuffer) !== manifest.config.sha256) {
    throw new PackageError(ERRORS.damaged, 'config-hash');
  }
  const installerBuffer = files.get(manifest.installer.file);
  if (
    installerBuffer.length !== manifest.installer.size ||
    sha256Hex(installerBuffer) !== manifest.installer.sha256 ||
    sha512Hex(installerBuffer) !== manifest.installer.sha512
  ) {
    throw new PackageError(ERRORS.damaged, 'installer-hash');
  }

  const configText = configBuffer.toString('utf8').replace(/^\uFEFF/, '');
  const parsed = store.parseExamPackageFile(configText, { currentVersion: opts.currentVersion });
  if (!parsed.ok) {
    throw new PackageError(parsed.error, 'config-parse');
  }

  const config = parsed.package;
  if (
    parsed.schemaVersion !== manifest.schemaVersion ||
    config.packageId !== manifest.packageId ||
    config.appVersion !== manifest.appVersion ||
    config.minClientVersion !== manifest.minClientVersion ||
    config.description !== manifest.description ||
    config.installer.file !== manifest.installer.file ||
    config.installer.originalName !== manifest.installer.originalName ||
    config.installer.version !== manifest.installer.version ||
    config.installer.size !== manifest.installer.size ||
    config.installer.sha256 !== manifest.installer.sha256 ||
    config.installer.sha512 !== manifest.installer.sha512
  ) {
    throw new PackageError(ERRORS.mismatch, 'manifest-config-mismatch');
  }
  if (manifest.schemaVersion === 2) {
    if (
      !sameTimeWindow(config.timeWindow, manifest.timeWindow) ||
      !config.entry ||
      !manifest.entry ||
      config.entry.examIndex !== manifest.entry.examIndex ||
      config.entry.examName !== manifest.entry.examName ||
      config.entry.examUrl !== manifest.entry.examUrl
    ) {
      throw new PackageError(ERRORS.mismatch, 'manifest-config-mismatch');
    }
    if (parsed.exam.name !== manifest.entry.examName || parsed.exam.url !== manifest.entry.examUrl) {
      throw new PackageError(ERRORS.entryMismatch, 'entry-exam-mismatch');
    }
  } else {
    if (!sameSessions(config.sessions, manifest.sessions)) {
      throw new PackageError(ERRORS.mismatch, 'manifest-sessions-mismatch');
    }
    for (const session of manifest.sessions) {
      const exam = parsed.exams[session.examIndex];
      if (!exam || exam.name !== session.examName || exam.url !== session.examUrl) {
        throw new PackageError(ERRORS.entryMismatch, 'session-exam-mismatch');
      }
    }
  }

  return { ok: true, manifest, config: parsed };
}

function readDirectoryPackage(root) {
  const files = new Map();
  const directories = [];
  const walk = (current, relPrefix) => {
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      let stat;
      try {
        stat = fs.lstatSync(full);
      } catch (err) {
        throw new PackageError(ERRORS.damaged, 'dir-stat');
      }
      if (stat.isSymbolicLink()) {
        throw new PackageError(ERRORS.damaged, 'dir-symlink');
      }
      if (stat.isDirectory()) {
        directories.push(rel);
        walk(full, rel);
      } else if (stat.isFile()) {
        if (!store.isSafePackageRelativePath(rel)) {
          throw new PackageError(ERRORS.damaged, 'dir-path');
        }
        if (stat.size > MAX_ZIP_ENTRY_SIZE) {
          throw new PackageError(ERRORS.damaged, 'dir-size');
        }
        files.set(rel, fs.readFileSync(full));
      } else {
        throw new PackageError(ERRORS.damaged, 'dir-special');
      }
    }
  };
  walk(root, '');
  return { files, directories };
}

function validatePackageFromPath(packagePath, options) {
  const opts = options && typeof options === 'object' ? options : {};
  try {
    if (typeof packagePath !== 'string' || !packagePath) {
      throw new PackageError(ERRORS.damaged, 'path-empty');
    }
    let stat;
    try {
      stat = fs.statSync(packagePath);
    } catch (err) {
      throw new PackageError(ERRORS.damaged, 'path-missing');
    }
    if (stat.isDirectory()) {
      const { files, directories } = readDirectoryPackage(packagePath);
      const result = verifyPackageFiles(files, { ...opts, directories });
      return { ok: true, sourceType: 'directory', ...result };
    }
    if (stat.isFile()) {
      if (stat.size > MAX_ZIP_ENTRY_SIZE * 2) {
        throw new PackageError(ERRORS.damaged, 'zip-too-large');
      }
      const buffer = fs.readFileSync(packagePath);
      const { files, directories } = readZip(buffer);
      const result = verifyPackageFiles(files, { ...opts, directories });
      return { ok: true, sourceType: 'zip', ...result };
    }
    throw new PackageError(ERRORS.damaged, 'path-type');
  } catch (err) {
    if (err instanceof PackageError) {
      return { ok: false, error: err.message, code: err.code };
    }
    console.warn('[exam-package] 校验考试包失败：', err && err.message ? err.message : err);
    return { ok: false, error: ERRORS.damaged, code: 'exception' };
  }
}

/* =========================================================
   引导脚本 / README 生成
   ========================================================= */

function buildCmdScript() {
  // 仅 ASCII 内容，路径由 %~dp0 提供并加引号
  // 直接在压缩包预览中双击时系统通常只解出本文件，缺少 start-exam.ps1 等文件，需给出明确提示而不是闪退
  return [
    '@echo off',
    'setlocal DisableDelayedExpansion',
    'set "PS_EXE=%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"',
    'if not exist "%PS_EXE%" (',
    '  echo Windows PowerShell was not found. Cannot start the exam package.',
    '  pause',
    '  exit /b 1',
    ')',
    'if not exist "%~dp0start-exam.ps1" (',
    '  echo start-exam.ps1 was not found in this folder.',
    '  echo Please extract all files from the exam package zip to a local folder first,',
    '  echo then double-click this file again.',
    '  pause',
    '  exit /b 2',
    ')',
    '"%PS_EXE%" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0start-exam.ps1"',
    'set "CXD_EXIT_CODE=%ERRORLEVEL%"',
    'if not "%CXD_EXIT_CODE%"=="0" pause',
    'exit /b %CXD_EXIT_CODE%',
    ''
  ].join('\r\n');
}

function buildStartExamPs1() {
  return `param(
  [switch]$Elevated,
  [switch]$TestMode,
  [string]$TestInstalledVersion = '',
  [string]$TestInstalledExe = '',
  [string]$TestLogPath = '',
  [string]$TestInstallResult = 'ok',
  [int]$TestInstallExitCode = 0,
  [switch]$TestRunning,
  [switch]$TestLaunchFail,
  [switch]$TestElevationDenied,
  [string]$PackageDir = ''
)

$ErrorActionPreference = 'Stop'
$script:PackageRoot = if ($PackageDir) { $PackageDir } else { $PSScriptRoot }
if (-not $script:PackageRoot) {
  $script:PackageRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
}
$script:PackageRoot = [System.IO.Path]::GetFullPath($script:PackageRoot)
$rootSeparator = [string][System.IO.Path]::DirectorySeparatorChar
if ($script:PackageRoot.Length -gt 1 -and $script:PackageRoot.EndsWith($rootSeparator) -and -not ($script:PackageRoot.Length -eq 3 -and $script:PackageRoot.Substring(1, 1) -eq ':')) {
  $script:PackageRoot = $script:PackageRoot.Substring(0, $script:PackageRoot.Length - 1)
}
$script:LogFile = ''
if ($TestLogPath) {
  $script:LogFile = $TestLogPath
} else {
  $base = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { $env:TEMP }
  $script:LogFile = Join-Path (Join-Path (Join-Path $base '创新队考试系统') 'logs') 'package-bootstrap.log'
}
$script:AppTitle = '创新队考试系统'
$script:ManifestFormat = 'cxdexam-package-manifest'
$script:PackageFormat = 'cxdexam-package'
$script:ErrDamaged = '考试包文件不完整或已损坏，请联系组织者重新获取考试包。'
$script:ErrMismatch = '考试包清单与配置不一致，请联系组织者重新获取考试包。'
$script:ErrSchemaHigh = '考试包版本过高，请升级创新队考试系统后重试。'
$script:ErrExamInvalid = '考试包必须且只能包含一场有效考试。'
$script:ErrEntryMismatch = '考试包入口与考试信息不一致，请联系组织者重新获取考试包。'
$script:ErrTimeWindow = '考试包时间窗口格式无效，请联系组织者重新获取考试包。'
$script:ErrSessionInvalid = '考试包场次信息无效，请联系组织者重新获取考试包。'
$script:ErrFormat = '考试包格式或版本无效，请联系组织者重新获取考试包。'
$script:Validation = $null

function Write-Log([string]$Message) {
  try {
    $dir = Split-Path -Parent $script:LogFile
    if ($dir -and -not (Test-Path -LiteralPath $dir)) {
      New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }
    $line = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss') + ' ' + $Message
    Add-Content -LiteralPath $script:LogFile -Value $line -Encoding UTF8
    if ($TestMode) { Write-Output $line }
  } catch {
    # 日志写入失败不影响主流程
  }
}

function Show-FailureMessage([string]$Message) {
  Write-Log ('ERROR: ' + $Message)
  if ($TestMode) {
    [Console]::Error.WriteLine($Message)
    return
  }
  try {
    $shell = New-Object -ComObject WScript.Shell
    $null = $shell.Popup($Message, 0, $script:AppTitle, 16)
  } catch {
    try {
      Add-Type -AssemblyName System.Windows.Forms
      [System.Windows.Forms.MessageBox]::Show($Message, $script:AppTitle, 'OK', 'Error') | Out-Null
    } catch {
      Write-Host $Message
    }
  }
}

function Fail([int]$Code, [string]$Message) {
  Show-FailureMessage $Message
  Write-Log ('EXIT: ' + $Code)
  exit $Code
}

function Assert-True([bool]$Condition, [string]$Message) {
  if (-not $Condition) { throw $Message }
}

function Test-SafeRelativePath([string]$RelativePath) {
  if ([string]::IsNullOrWhiteSpace($RelativePath)) { return $false }
  if ($RelativePath.StartsWith('/') -or $RelativePath.StartsWith('\\')) { return $false }
  if ($RelativePath.Contains('\\')) { return $false }
  if ($RelativePath.Contains(':')) { return $false }
  foreach ($ch in $RelativePath.ToCharArray()) {
    $code = [int]$ch
    if ($code -lt 32 -or $code -eq 127) { return $false }
  }
  foreach ($segment in $RelativePath.Split('/')) {
    if ($segment -eq '' -or $segment -eq '.' -or $segment -eq '..') { return $false }
    if ($segment -match '[*?"<>|]') { return $false }
    if ($segment -match '^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\\..*)?$') { return $false }
  }
  return $true
}

function Resolve-PackageFile([string]$RelativePath) {
  if (-not (Test-SafeRelativePath $RelativePath)) { throw $script:ErrDamaged }
  $separator = [string][System.IO.Path]::DirectorySeparatorChar
  $native = $RelativePath -replace '/', $separator
  $full = [System.IO.Path]::GetFullPath((Join-Path $script:PackageRoot $native))
  $prefix = $script:PackageRoot
  if (-not $prefix.EndsWith($separator)) { $prefix = $prefix + $separator }
  if (-not $full.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw $script:ErrDamaged
  }
  return $full
}

function Get-RawTimeWindowInfo([string]$RawJson) {
  $match = [regex]::Match($RawJson, '"timeWindow"\\s*:\\s*(null|\\{[^}]*\\})')
  if (-not $match.Success) { throw $script:ErrTimeWindow }
  if ($match.Groups[1].Value -eq 'null') { return $null }
  $body = $match.Groups[1].Value
  $startMatch = [regex]::Match($body, '"start"\\s*:\\s*"([^"]+)"')
  $endMatch = [regex]::Match($body, '"end"\\s*:\\s*"([^"]+)"')
  if (-not $startMatch.Success -or -not $endMatch.Success) { throw $script:ErrTimeWindow }
  $start = $startMatch.Groups[1].Value
  $end = $endMatch.Groups[1].Value
  $pattern = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,7})?(?:Z|[+-]\\d{2}:\\d{2})$'
  if ($start -notmatch $pattern -or $end -notmatch $pattern) { throw $script:ErrTimeWindow }
  $startValue = [DateTimeOffset]::MinValue
  $endValue = [DateTimeOffset]::MinValue
  $parseOk = $true
  try {
    $startValue = [DateTimeOffset]::Parse($start, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::None)
    $endValue = [DateTimeOffset]::Parse($end, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::None)
  } catch {
    $parseOk = $false
  }
  if (-not $parseOk -or $endValue -le $startValue) { throw $script:ErrTimeWindow }
  return @{ Start = $start; End = $end }
}

function Get-SessionWindowKey($Session) {
  if ($null -eq $Session) { throw $script:ErrSessionInvalid }
  $windowProp = $Session.PSObject.Properties['window']
  if ($null -eq $windowProp) { throw $script:ErrSessionInvalid }
  $w = $windowProp.Value
  if ($null -eq $w) { return '' }
  $start = [string]$w.start
  $end = [string]$w.end
  $mode = [string]$w.mode
  if ($mode -ne 'advisory' -and $mode -ne 'strict') { throw $script:ErrTimeWindow }
  $pattern = '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{1,7})?(?:Z|[+-]\\d{2}:\\d{2})$'
  if ($start -notmatch $pattern -or $end -notmatch $pattern) { throw $script:ErrTimeWindow }
  $startValue = [DateTimeOffset]::MinValue
  $endValue = [DateTimeOffset]::MinValue
  $parseOk = $true
  try {
    $startValue = [DateTimeOffset]::Parse($start, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::None)
    $endValue = [DateTimeOffset]::Parse($end, [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::None)
  } catch {
    $parseOk = $false
  }
  if (-not $parseOk -or $endValue -le $startValue) { throw $script:ErrTimeWindow }
  return ($start + '|' + $end + '|' + $mode)
}

function Get-NormalizedUrlKey([string]$RawUrl) {
  $text = ([string]$RawUrl).Trim()
  if ($text -eq '') { return '' }
  try {
    $uri = New-Object -TypeName System.Uri -ArgumentList $text
    if ($uri.IsAbsoluteUri -and ($uri.Scheme -eq 'http' -or $uri.Scheme -eq 'https')) {
      return $uri.AbsoluteUri
    }
  } catch {
    # 非法 URL 回退为小写比较，客户端还会继续拒绝
  }
  return $text.ToLowerInvariant()
}

function Get-SessionSignatures($SessionsRaw, [int]$ExamCount) {
  $sessions = @($SessionsRaw)
  if ($sessions.Count -lt 1 -or $sessions.Count -gt 8) { throw $script:ErrSessionInvalid }
  $seenIds = @{}
  $seenIndexes = @{}
  $list = New-Object System.Collections.ArrayList
  foreach ($s in $sessions) {
    if ($null -eq $s) { throw $script:ErrSessionInvalid }
    $sid = ([string]$s.sessionId).Trim()
    if ([string]::IsNullOrWhiteSpace($sid)) { throw $script:ErrSessionInvalid }
    if ($seenIds.ContainsKey($sid)) { throw $script:ErrSessionInvalid }
    $seenIds[$sid] = $true
    $idxText = [string]$s.examIndex
    if ($idxText -notmatch '^\\d+$') { throw $script:ErrSessionInvalid }
    $idx = [int]$idxText
    if ($idx -lt 0 -or $idx -ge $ExamCount) { throw $script:ErrSessionInvalid }
    if ($seenIndexes.ContainsKey($idx)) { throw $script:ErrSessionInvalid }
    $seenIndexes[$idx] = $true
    $name = [string]$s.examName
    $url = [string]$s.examUrl
    if ([string]::IsNullOrWhiteSpace($name) -or [string]::IsNullOrWhiteSpace($url)) { throw $script:ErrSessionInvalid }
    $winKey = Get-SessionWindowKey $s
    [void]$list.Add(($sid + '|' + $idx + '|' + $name + '|' + $url + '|' + $winKey))
  }
  return ,$list
}

function Get-FileHashHex([string]$FilePath, [string]$Algorithm) {
  $stream = $null
  $hasher = $null
  try {
    $stream = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
    if ($Algorithm -eq 'SHA512') {
      $hasher = [System.Security.Cryptography.SHA512]::Create()
    } else {
      $hasher = [System.Security.Cryptography.SHA256]::Create()
    }
    $hashBytes = $hasher.ComputeHash($stream)
    return ([System.BitConverter]::ToString($hashBytes) -replace '-', '').ToLowerInvariant()
  } finally {
    if ($null -ne $hasher) { $hasher.Dispose() }
    if ($null -ne $stream) { $stream.Dispose() }
  }
}

function Test-PackageIntact {
  $fixedFiles = @('一键开考.cmd', 'start-exam.ps1', 'exam-package.json', 'exam-package.cxdprofile', 'README.txt', 'SHA256SUMS.txt')
  foreach ($rel in $fixedFiles) {
    $full = Resolve-PackageFile $rel
    Assert-True (Test-Path -LiteralPath $full -PathType Leaf) $script:ErrDamaged
  }

  $manifestPath = Resolve-PackageFile 'exam-package.json'
  $manifestRaw = [System.IO.File]::ReadAllText($manifestPath, [System.Text.Encoding]::UTF8)
  $manifest = $null
  try { $manifest = $manifestRaw | ConvertFrom-Json } catch { throw $script:ErrDamaged }
  Assert-True ($null -ne $manifest) $script:ErrDamaged
  Assert-True ([string]$manifest.format -eq $script:ManifestFormat) $script:ErrFormat
  $mSchema = $manifest.schemaVersion
  $mVersion = $manifest.version
  if (($mSchema -is [int] -or $mSchema -is [long]) -and [long]$mSchema -gt 3) { throw $script:ErrSchemaHigh }
  if (($mVersion -is [int] -or $mVersion -is [long]) -and [long]$mVersion -gt 3) { throw $script:ErrSchemaHigh }
  Assert-True (($mSchema -is [int] -or $mSchema -is [long]) -and ($mVersion -is [int] -or $mVersion -is [long])) $script:ErrFormat
  $mSchemaInt = [long]$mSchema
  $mVersionInt = [long]$mVersion
  Assert-True (($mSchemaInt -eq 2 -or $mSchemaInt -eq 3) -and $mSchemaInt -eq $mVersionInt) $script:ErrFormat
  $isSchema3 = ($mSchemaInt -eq 3)

  $packageId = [string]$manifest.packageId
  $appVersion = [string]$manifest.appVersion
  $minClientVersion = [string]$manifest.minClientVersion
  $verPattern = '^v?\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?$'
  Assert-True (-not [string]::IsNullOrWhiteSpace($packageId)) $script:ErrFormat
  Assert-True ($appVersion -match $verPattern -and $minClientVersion -match $verPattern) $script:ErrFormat
  $desc = [string]$manifest.description
  $twManifest = $null
  $entry = $null
  if ($isSchema3) {
    $manifestSessionsRaw = @($manifest.sessions)
    Assert-True ($manifestSessionsRaw.Count -ge 1 -and $manifestSessionsRaw.Count -le 8) $script:ErrSessionInvalid
    $entry = $manifestSessionsRaw[0]
  } else {
    $twManifest = Get-RawTimeWindowInfo $manifestRaw
    $entry = $manifest.entry
    Assert-True ($null -ne $entry) $script:ErrEntryMismatch
    Assert-True ([string]$entry.examIndex -eq '0') $script:ErrEntryMismatch
    Assert-True (-not [string]::IsNullOrWhiteSpace([string]$entry.examName)) $script:ErrEntryMismatch
    Assert-True (-not [string]::IsNullOrWhiteSpace([string]$entry.examUrl)) $script:ErrEntryMismatch
  }

  $installer = $manifest.installer
  Assert-True ($null -ne $installer) $script:ErrFormat
  $installerFile = [string]$installer.file
  $expectedInstaller = 'installer/ChuangxinExamSystem-Setup-' + $appVersion + '.exe'
  Assert-True ((Test-SafeRelativePath $installerFile) -and $installerFile -eq $expectedInstaller) $script:ErrFormat
  Assert-True (-not [string]::IsNullOrWhiteSpace([string]$installer.originalName)) $script:ErrFormat
  Assert-True ([string]$installer.version -eq $appVersion) $script:ErrFormat
  $installerSize = [long]0
  try { $installerSize = [long]$installer.size } catch { throw $script:ErrFormat }
  Assert-True ($installerSize -gt 0) $script:ErrFormat
  $installerSha256 = ([string]$installer.sha256).ToLowerInvariant()
  $installerSha512 = ([string]$installer.sha512).ToLowerInvariant()
  Assert-True ($installerSha256 -match '^[0-9a-f]{64}$') $script:ErrFormat
  Assert-True ($installerSha512 -match '^[0-9a-f]{128}$') $script:ErrFormat

  $configMeta = $manifest.config
  Assert-True ($null -ne $configMeta) $script:ErrFormat
  $configSha256 = ([string]$configMeta.sha256).ToLowerInvariant()
  Assert-True ([string]$configMeta.file -eq 'exam-package.cxdprofile' -and $configSha256 -match '^[0-9a-f]{64}$') $script:ErrFormat

  $installerPath = Resolve-PackageFile $installerFile
  Assert-True (Test-Path -LiteralPath $installerPath -PathType Leaf) $script:ErrDamaged

  $expectedFiles = @('一键开考.cmd', 'start-exam.ps1', 'exam-package.json', 'exam-package.cxdprofile', 'README.txt', 'SHA256SUMS.txt', $installerFile)
  $sumsPath = Resolve-PackageFile 'SHA256SUMS.txt'
  $sumsRaw = [System.IO.File]::ReadAllText($sumsPath, [System.Text.Encoding]::UTF8)
  if ($sumsRaw.Length -gt 0 -and [int]$sumsRaw[0] -eq 0xFEFF) {
    $sumsRaw = $sumsRaw.Substring(1)
  }
  $sumLines = @($sumsRaw -split "\\r?\\n" | Where-Object { $_ -ne '' })
  Assert-True ($sumLines.Count -eq ($expectedFiles.Count - 1)) $script:ErrDamaged
  $sumMap = @{}
  foreach ($line in $sumLines) {
    $m = [regex]::Match($line, '^([0-9a-fA-F]{64})  (.+)$')
    if (-not $m.Success) { throw $script:ErrDamaged }
    $hash = $m.Groups[1].Value.ToLowerInvariant()
    $rel = $m.Groups[2].Value
    if (-not (Test-SafeRelativePath $rel)) { throw $script:ErrDamaged }
    if ($sumMap.ContainsKey($rel)) { throw $script:ErrDamaged }
    $sumMap[$rel] = $hash
  }
  Assert-True ($sumMap.Count -eq $sumLines.Count) $script:ErrDamaged
  foreach ($rel in $expectedFiles) {
    if ($rel -eq 'SHA256SUMS.txt') { continue }
    if (-not $sumMap.ContainsKey($rel)) { throw $script:ErrDamaged }
    $full = Resolve-PackageFile $rel
    $actual = Get-FileHashHex $full 'SHA256'
    if ($actual -ne $sumMap[$rel]) { throw $script:ErrDamaged }
  }

  $manifestFiles = @($manifest.files)
  Assert-True ($manifestFiles.Count -eq 5) $script:ErrDamaged
  $manifestFileMap = @{}
  foreach ($item in $manifestFiles) {
    if ($null -eq $item) { throw $script:ErrDamaged }
    $rel = [string]$item.path
    if (-not (Test-SafeRelativePath $rel)) { throw $script:ErrDamaged }
    if ($manifestFileMap.ContainsKey($rel)) { throw $script:ErrDamaged }
    $full = Resolve-PackageFile $rel
    Assert-True (Test-Path -LiteralPath $full -PathType Leaf) $script:ErrDamaged
    $actualSize = (Get-Item -LiteralPath $full).Length
    $actualHash = Get-FileHashHex $full 'SHA256'
    Assert-True ([string]$item.size -eq [string]$actualSize) $script:ErrDamaged
    Assert-True (([string]$item.sha256).ToLowerInvariant() -eq $actualHash) $script:ErrDamaged
    $manifestFileMap[$rel] = $true
  }
  foreach ($rel in @('一键开考.cmd', 'start-exam.ps1', 'exam-package.cxdprofile', 'README.txt', $installerFile)) {
    Assert-True ($manifestFileMap.ContainsKey($rel)) $script:ErrDamaged
  }

  $configPath = Resolve-PackageFile 'exam-package.cxdprofile'
  $configActualHash = Get-FileHashHex $configPath 'SHA256'
  Assert-True ($configActualHash -eq $configSha256) $script:ErrDamaged

  $installerItem = Get-Item -LiteralPath $installerPath
  Assert-True ([long]$installerItem.Length -eq [long]$installerSize) $script:ErrDamaged
  $installerActualSha256 = Get-FileHashHex $installerPath 'SHA256'
  $installerActualSha512 = Get-FileHashHex $installerPath 'SHA512'
  Assert-True ($installerActualSha256 -eq $installerSha256) $script:ErrDamaged
  Assert-True ($installerActualSha512 -eq $installerSha512) $script:ErrDamaged

  $configRaw = [System.IO.File]::ReadAllText($configPath, [System.Text.Encoding]::UTF8)
  $config = $null
  try { $config = $configRaw | ConvertFrom-Json } catch { throw $script:ErrDamaged }
  Assert-True ($null -ne $config) $script:ErrDamaged
  Assert-True ([string]$config.format -eq $script:PackageFormat) $script:ErrFormat
  $cSchema = $config.schemaVersion
  $cVersion = $config.version
  if (($cSchema -is [int] -or $cSchema -is [long]) -and [long]$cSchema -gt 3) { throw $script:ErrSchemaHigh }
  if (($cVersion -is [int] -or $cVersion -is [long]) -and [long]$cVersion -gt 3) { throw $script:ErrSchemaHigh }
  Assert-True (($cSchema -is [int] -or $cSchema -is [long]) -and ($cVersion -is [int] -or $cVersion -is [long])) $script:ErrFormat
  $cSchemaInt = [long]$cSchema
  $cVersionInt = [long]$cVersion
  Assert-True (($cSchemaInt -eq 2 -or $cSchemaInt -eq 3) -and $cSchemaInt -eq $cVersionInt) $script:ErrFormat
  Assert-True ($cSchemaInt -eq $mSchemaInt -and $cVersionInt -eq $mVersionInt) $script:ErrMismatch
  $cp = $config.package
  Assert-True ($null -ne $cp) $script:ErrMismatch
  $twConfig = $null
  if (-not $isSchema3) { $twConfig = Get-RawTimeWindowInfo $configRaw }

  Assert-True ([string]$cp.packageId -eq $packageId) $script:ErrMismatch
  Assert-True ([string]$cp.appVersion -eq $appVersion) $script:ErrMismatch
  Assert-True ([string]$cp.minClientVersion -eq $minClientVersion) $script:ErrMismatch
  Assert-True ([string]$cp.description -eq $desc) $script:ErrMismatch
  if (-not $isSchema3) {
    Assert-True (($null -eq $twManifest) -eq ($null -eq $twConfig)) $script:ErrMismatch
    if ($null -ne $twManifest) {
      Assert-True ($twManifest.Start -eq $twConfig.Start -and $twManifest.End -eq $twConfig.End) $script:ErrMismatch
    }
    $cEntry = $cp.entry
    Assert-True ($null -ne $cEntry) $script:ErrMismatch
    Assert-True ([string]$cEntry.examIndex -eq [string]$entry.examIndex) $script:ErrMismatch
    Assert-True ([string]$cEntry.examName -eq [string]$entry.examName) $script:ErrMismatch
    Assert-True ([string]$cEntry.examUrl -eq [string]$entry.examUrl) $script:ErrMismatch
  }
  $cInstaller = $cp.installer
  Assert-True ($null -ne $cInstaller) $script:ErrMismatch
  Assert-True ([string]$cInstaller.file -eq [string]$installer.file) $script:ErrMismatch
  Assert-True ([string]$cInstaller.originalName -eq [string]$installer.originalName) $script:ErrMismatch
  Assert-True ([string]$cInstaller.version -eq [string]$installer.version) $script:ErrMismatch
  Assert-True ([long]$cInstaller.size -eq [long]$installer.size) $script:ErrMismatch
  Assert-True (([string]$cInstaller.sha256).ToLowerInvariant() -eq $installerSha256) $script:ErrMismatch
  Assert-True (([string]$cInstaller.sha512).ToLowerInvariant() -eq $installerSha512) $script:ErrMismatch

  $exams = @($config.exams)
  if ($isSchema3) {
    Assert-True ($exams.Count -ge 1 -and $exams.Count -le 8) $script:ErrSessionInvalid
    $cSessionsRaw = @($cp.sessions)
    Assert-True ($cSessionsRaw.Count -eq $exams.Count) $script:ErrSessionInvalid
    $mSessionsRaw = @($manifest.sessions)
    Assert-True ($mSessionsRaw.Count -eq $cSessionsRaw.Count) $script:ErrMismatch
    $seenUrls = @{}
    for ($i = 0; $i -lt $exams.Count; $i += 1) {
      $ex = $exams[$i]
      Assert-True ($null -ne $ex) $script:ErrSessionInvalid
      Assert-True (-not [string]::IsNullOrWhiteSpace([string]$ex.name)) $script:ErrSessionInvalid
      Assert-True (-not [string]::IsNullOrWhiteSpace([string]$ex.url)) $script:ErrSessionInvalid
      $urlKey = Get-NormalizedUrlKey ([string]$ex.url)
      if ($seenUrls.ContainsKey($urlKey)) { throw $script:ErrSessionInvalid }
      $seenUrls[$urlKey] = $true
    }
    $mSessions = Get-SessionSignatures $manifest.sessions $exams.Count
    $cSessions = Get-SessionSignatures $cp.sessions $exams.Count
    Assert-True ($mSessions.Count -eq $cSessions.Count) $script:ErrMismatch
    for ($i = 0; $i -lt $cSessions.Count; $i += 1) {
      Assert-True ($mSessions[$i] -eq $cSessions[$i]) $script:ErrMismatch
    }
    foreach ($s in $cSessionsRaw) {
      $idx = [int]$s.examIndex
      $ex = $exams[$idx]
      Assert-True ([string]$s.examName -eq [string]$ex.name -and [string]$s.examUrl -eq [string]$ex.url) $script:ErrEntryMismatch
    }
    $firstSession = $cSessionsRaw[0]
    $entry = [pscustomobject]@{
      examIndex = [int]$firstSession.examIndex
      examName = [string]$firstSession.examName
      examUrl = [string]$firstSession.examUrl
    }
  } else {
    Assert-True ($exams.Count -eq 1) $script:ErrExamInvalid
    $exam0 = $exams[0]
    Assert-True ($null -ne $exam0) $script:ErrExamInvalid
    Assert-True (-not [string]::IsNullOrWhiteSpace([string]$exam0.name)) $script:ErrExamInvalid
    Assert-True (-not [string]::IsNullOrWhiteSpace([string]$exam0.url)) $script:ErrExamInvalid
    Assert-True ([string]$exam0.name -eq [string]$entry.examName -and [string]$exam0.url -eq [string]$entry.examUrl) $script:ErrEntryMismatch
  }

  $script:Validation = [pscustomobject]@{
    Manifest = $manifest
    Config = $config
    AppVersion = $appVersion
    PackageId = $packageId
    Entry = $entry
    InstallerPath = $installerPath
    InstallerFile = $installerFile
    SchemaVersion = $mSchemaInt
  }
}

function Compare-VersionString([string]$Left, [string]$Right) {
  $pattern = '^v?(\\d+)\\.(\\d+)\\.(\\d+)(?:-([0-9A-Za-z.-]+))?(?:\\+[0-9A-Za-z.-]+)?$'
  $ml = [regex]::Match($Left, $pattern)
  $mr = [regex]::Match($Right, $pattern)
  if (-not $ml.Success -or -not $mr.Success) { throw 'INVALID_VERSION' }
  for ($i = 1; $i -le 3; $i += 1) {
    $lv = [long]$ml.Groups[$i].Value
    $rv = [long]$mr.Groups[$i].Value
    if ($lv -gt $rv) { return 1 }
    if ($lv -lt $rv) { return -1 }
  }
  $lp = $ml.Groups[4].Value
  $rp = $mr.Groups[4].Value
  if ($lp -eq '' -and $rp -eq '') { return 0 }
  if ($lp -eq '') { return 1 }
  if ($rp -eq '') { return -1 }
  $lparts = $lp.Split('.')
  $rparts = $rp.Split('.')
  $count = [Math]::Max($lparts.Length, $rparts.Length)
  for ($i = 0; $i -lt $count; $i += 1) {
    if ($i -ge $lparts.Length) { return -1 }
    if ($i -ge $rparts.Length) { return 1 }
    $a = $lparts[$i]
    $b = $rparts[$i]
    $aNum = $a -match '^\\d+$'
    $bNum = $b -match '^\\d+$'
    if ($aNum -and $bNum) {
      $av = [long]$a
      $bv = [long]$b
      if ($av -gt $bv) { return 1 }
      if ($av -lt $bv) { return -1 }
    } elseif ($aNum -ne $bNum) {
      if ($aNum) { return -1 } else { return 1 }
    } elseif ($a -ne $b) {
      if ($a -gt $b) { return 1 } else { return -1 }
    }
  }
  return 0
}

function Get-InstalledClient {
  if ($TestMode) {
    if ([string]::IsNullOrWhiteSpace($TestInstalledVersion)) { return $null }
    $exe = $TestInstalledExe
    $dir = ''
    if ($exe) { $dir = Split-Path -Parent $exe }
    return [pscustomobject]@{ Version = $TestInstalledVersion; InstallDir = $dir; ExePath = $exe; Scope = 'allusers' }
  }

  $sources = @(
    @{ Hive = [Microsoft.Win32.Registry]::LocalMachine; View = [Microsoft.Win32.RegistryView]::Registry64; Scope = 'allusers'; Path = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall' },
    @{ Hive = [Microsoft.Win32.Registry]::LocalMachine; View = [Microsoft.Win32.RegistryView]::Registry32; Scope = 'allusers'; Path = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall' },
    @{ Hive = [Microsoft.Win32.Registry]::CurrentUser; View = [Microsoft.Win32.RegistryView]::Registry64; Scope = 'currentuser'; Path = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall' },
    @{ Hive = [Microsoft.Win32.Registry]::CurrentUser; View = [Microsoft.Win32.RegistryView]::Registry32; Scope = 'currentuser'; Path = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall' }
  )
  foreach ($source in $sources) {
    try {
      $base = $source.Hive.OpenBaseKey($source.View)
      $key = $base.OpenSubKey($source.Path)
      if ($null -eq $key) { continue }
      foreach ($name in $key.GetSubKeyNames()) {
        $sub = $key.OpenSubKey($name)
        if ($null -eq $sub) { continue }
        $displayName = [string]$sub.GetValue('DisplayName')
        $displayVersion = [string]$sub.GetValue('DisplayVersion')
        $installLocation = [string]$sub.GetValue('InstallLocation')
        $uninstall = [string]$sub.GetValue('UninstallString')
        $isMatch = ($displayName -eq '创新队考试系统') -or ($displayName -eq $script:AppTitle) -or ($uninstall -match 'ChuangxinExamSystem') -or ($name -eq 'org.cxdx.kh')
        if (-not $isMatch) { continue }
        if ([string]::IsNullOrWhiteSpace($displayVersion)) { continue }
        $exePath = ''
        if ($installLocation) {
          $candidate = Join-Path $installLocation 'ChuangxinExamSystem.exe'
          if (Test-Path -LiteralPath $candidate -PathType Leaf) { $exePath = $candidate }
        }
        if (-not $exePath) {
          $candidates = @()
          if ($env:ProgramFiles) { $candidates += (Join-Path $env:ProgramFiles '创新队考试系统\\ChuangxinExamSystem.exe') }
          $pf86 = [Environment]::GetEnvironmentVariable('ProgramFiles(x86)')
          if ($pf86) { $candidates += (Join-Path $pf86 '创新队考试系统\\ChuangxinExamSystem.exe') }
          if ($env:LOCALAPPDATA) { $candidates += (Join-Path $env:LOCALAPPDATA 'Programs\\创新队考试系统\\ChuangxinExamSystem.exe') }
          foreach ($candidate in $candidates) {
            if (Test-Path -LiteralPath $candidate -PathType Leaf) {
              $exePath = $candidate
              $installLocation = Split-Path -Parent $candidate
              break
            }
          }
        }
        return [pscustomobject]@{
          Version = $displayVersion
          InstallDir = $installLocation
          ExePath = $exePath
          Scope = $source.Scope
        }
      }
    } catch {
      # 单个注册表视图读取失败时继续检查其他视图
    }
  }
  return $null
}

function Quote-WinArg([string]$Value) {
  if ($null -eq $Value -or $Value -eq '') { return '""' }
  if ($Value -notmatch '[\\s"]') { return $Value }
  $builder = New-Object System.Text.StringBuilder
  [void]$builder.Append('"')
  $backslashes = 0
  foreach ($ch in $Value.ToCharArray()) {
    if ($ch -eq '\\') {
      $backslashes += 1
    } elseif ($ch -eq '"') {
      if ($backslashes -gt 0) { [void]$builder.Append('\\' * ($backslashes * 2 + 1)) } else { [void]$builder.Append('\\') }
      [void]$builder.Append('"')
      $backslashes = 0
    } else {
      if ($backslashes -gt 0) { [void]$builder.Append('\\' * $backslashes); $backslashes = 0 }
      [void]$builder.Append($ch)
    }
  }
  if ($backslashes -gt 0) { [void]$builder.Append('\\' * ($backslashes * 2)) }
  [void]$builder.Append('"')
  return $builder.ToString()
}

function Get-ClientProcesses {
  if ($TestMode) {
    if ($TestRunning) { return @([pscustomobject]@{ ProcessId = 0; CommandLine = '' }) }
    return @()
  }
  try {
    return @(Get-CimInstance Win32_Process -Filter "Name='ChuangxinExamSystem.exe'" -ErrorAction SilentlyContinue | ForEach-Object {
      [pscustomobject]@{ ProcessId = [int]$_.ProcessId; CommandLine = [string]$_.CommandLine }
    })
  } catch {
    try {
      return @(Get-Process -Name 'ChuangxinExamSystem' -ErrorAction SilentlyContinue | ForEach-Object {
        [pscustomobject]@{ ProcessId = [int]$_.Id; CommandLine = '' }
      })
    } catch {
      return @()
    }
  }
}

function Invoke-Installer([string]$InstallerPath, [string]$Arguments, [string]$Scope) {
  Write-Log ('ACTION: INSTALL ' + $InstallerPath + ' ARGS: ' + $Arguments + ' SCOPE: ' + $Scope)
  if ($TestMode) {
    if ($TestInstallResult -eq 'fail') {
      Fail 7 ('安装或升级创新队考试系统失败（退出码 ' + $TestInstallExitCode + '），请检查安全软件或联系管理员。')
    }
    if ($TestInstallResult -eq 'verify-fail') {
      Fail 8 '安装结果校验失败，请检查安全软件或联系管理员。'
    }
    return
  }
  $existing = @(Get-ClientProcesses | ForEach-Object { $_.ProcessId })
  $proc = $null
  try {
    $proc = Start-Process -FilePath $InstallerPath -ArgumentList $Arguments -PassThru
  } catch {
    Fail 7 '安装或升级创新队考试系统失败（退出码 1），请检查安全软件或联系管理员。'
  }
  $exited = $false
  try {
    $exited = $proc.WaitForExit(300000)
  } catch {
    $exited = $false
  }
  if (-not $exited) {
    try { $proc.Kill() } catch {}
    Fail 7 '安装或升级创新队考试系统失败（退出码 -1），请检查安全软件或联系管理员。'
  }
  $exitCode = 0
  try { $exitCode = $proc.ExitCode } catch { $exitCode = 1 }
  if ($exitCode -ne 0) {
    Fail 7 ('安装或升级创新队考试系统失败（退出码 ' + $exitCode + '），请检查安全软件或联系管理员。')
  }
  # 静默安装若意外自动启动了客户端，结束未带 --exam-package 的新进程，避免干扰后续导入
  try {
    Start-Sleep -Milliseconds 800
    $newProcesses = @(Get-CimInstance Win32_Process -Filter "Name='ChuangxinExamSystem.exe'" -ErrorAction SilentlyContinue)
    foreach ($item in $newProcesses) {
      if ($existing -contains [int]$item.ProcessId) { continue }
      $cmd = [string]$item.CommandLine
      if ($cmd -notmatch '--exam-package') {
        Write-Log ('Stopping auto-started client process: ' + $item.ProcessId)
        try { Stop-Process -Id $item.ProcessId -Force -ErrorAction SilentlyContinue } catch {}
      }
    }
  } catch {
    # 清理自动启动进程失败不阻塞主流程
  }
}

$mutex = $null
$hasMutex = $false
try {
  Write-Log ('START package bootstrap root=' + $script:PackageRoot + ' test=' + $TestMode)
  try {
    Test-PackageIntact
  } catch {
    Fail 2 ([string]$_.Exception.Message)
  }
  Write-Log 'Package validation passed before elevation'

  if (-not $TestMode -and -not $Elevated) {
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
      $psExe = Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'
      if (-not (Test-Path -LiteralPath $psExe)) { $psExe = 'powershell.exe' }
      $selfPath = $PSCommandPath
      if (-not $selfPath) { $selfPath = $MyInvocation.MyCommand.Path }
      $argLine = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File ' + (Quote-WinArg $selfPath) + ' -Elevated -PackageDir ' + (Quote-WinArg $script:PackageRoot)
      Write-Log 'Requesting elevation'
      try {
        $elevatedProc = Start-Process -FilePath $psExe -ArgumentList $argLine -Verb RunAs -PassThru
      } catch {
        Fail 3 '需要管理员权限才能安装并进入考试，已取消。'
      }
      try {
        $elevatedProc.WaitForExit()
        exit $elevatedProc.ExitCode
      } catch {
        Fail 3 '需要管理员权限才能安装并进入考试，已取消。'
      }
    }
  }
  if ($TestMode -and $TestElevationDenied) {
    Fail 3 '需要管理员权限才能安装并进入考试，已取消。'
  }

  try {
    $mutex = New-Object System.Threading.Mutex($false, 'Local\\CxDExamPackageBootstrap')
    try {
      $hasMutex = $mutex.WaitOne(0)
    } catch [System.Threading.AbandonedMutexException] {
      $hasMutex = $true
    }
  } catch {
    $hasMutex = $false
  }
  if (-not $hasMutex) {
    Fail 4 '考试包正在处理中，请稍候…'
  }
  Write-Log 'Mutex acquired'

  # 提权后再次校验关键文件
  try {
    Test-PackageIntact
  } catch {
    Fail 2 ([string]$_.Exception.Message)
  }
  Write-Log 'Package validation passed after elevation'

  $appVersion = $script:Validation.AppVersion
  $installerPath = $script:Validation.InstallerPath
  $installerFile = $script:Validation.InstallerFile
  $entry = $script:Validation.Entry

  $installed = Get-InstalledClient
  $exePath = ''
  $needInstall = $false
  $isUpgrade = $false
  $installScope = 'allusers'
  $installDir = ''

  if ($null -eq $installed) {
    $needInstall = $true
    $installScope = 'allusers'
    Write-Log 'Client not installed; full install'
  } else {
    $installedVersion = [string]$installed.Version
    $compare = 0
    try {
      $compare = Compare-VersionString $installedVersion $appVersion
    } catch {
      Fail 5 '无法识别已安装的客户端版本，请联系管理员。'
    }
    Write-Log ('Installed version=' + $installedVersion + ' package=' + $appVersion + ' compare=' + $compare)
    if ($compare -lt 0) {
      if ((@(Get-ClientProcesses)).Count -gt 0) {
        Fail 6 '检测到旧版创新队考试系统正在运行，请先退出应用（含系统托盘）后重新双击「一键开考.cmd」。'
      }
      $needInstall = $true
      $isUpgrade = $true
      $installScope = if ($installed.Scope -eq 'currentuser') { 'currentuser' } else { 'allusers' }
      $installDir = [string]$installed.InstallDir
      if (-not $installDir -and $installed.ExePath) { $installDir = Split-Path -Parent $installed.ExePath }
    } else {
      $exePath = [string]$installed.ExePath
      if (-not $exePath -or -not (Test-Path -LiteralPath $exePath -PathType Leaf)) {
        if ($TestMode) {
          $exePath = $TestInstalledExe
          if (-not $exePath) { $exePath = 'ChuangxinExamSystem.exe' }
        } else {
          Fail 8 '安装结果校验失败，请检查安全软件或联系管理员。'
        }
      }
    }
  }

  if ($needInstall) {
    $argsList = @('/S')
    if ($installScope -eq 'currentuser') { $argsList += '/currentuser' } else { $argsList += '/allusers' }
    if ($isUpgrade -and $installDir) {
      $argLine = ($argsList -join ' ') + ' /D=' + $installDir
    } else {
      $argLine = $argsList -join ' '
    }
    Invoke-Installer $installerPath $argLine $installScope

    if ($TestMode) {
      if ($TestInstalledExe) { $exePath = $TestInstalledExe } else { $exePath = 'ChuangxinExamSystem.exe' }
    } else {
      $after = Get-InstalledClient
      if ($null -eq $after) {
        Fail 8 '安装结果校验失败，请检查安全软件或联系管理员。'
      }
      $afterCompare = 0
      try {
        $afterCompare = Compare-VersionString ([string]$after.Version) $appVersion
      } catch {
        Fail 8 '安装结果校验失败，请检查安全软件或联系管理员。'
      }
      if ($afterCompare -ne 0) {
        Fail 8 '安装结果校验失败，请检查安全软件或联系管理员。'
      }
      $exePath = [string]$after.ExePath
      if (-not $exePath -or -not (Test-Path -LiteralPath $exePath -PathType Leaf)) {
        Fail 8 '安装结果校验失败，请检查安全软件或联系管理员。'
      }
    }
  }

  $launchArgs = '--exam-package ' + (Quote-WinArg $script:PackageRoot)
  Write-Log ('ACTION: LAUNCH ' + $exePath + ' ARGS: ' + $launchArgs)
  if ($TestMode) {
    if ($TestLaunchFail) {
      Fail 9 '无法启动创新队考试系统，请检查安装目录或联系管理员。'
    }
    Write-Log ('SUCCESS packageId=' + $script:Validation.PackageId + ' exam=' + [string]$entry.examName + ' installer=' + $installerFile)
    exit 0
  }
  try {
    $client = Start-Process -FilePath $exePath -ArgumentList $launchArgs -PassThru
    if ($null -eq $client) { throw 'start failed' }
  } catch {
    Fail 9 '无法启动创新队考试系统，请检查安装目录或联系管理员。'
  }
  Write-Log ('SUCCESS packageId=' + $script:Validation.PackageId + ' exam=' + [string]$entry.examName + ' installer=' + $installerFile)
  exit 0
} finally {
  if ($hasMutex -and $null -ne $mutex) {
    try { $mutex.ReleaseMutex() } catch {}
  }
  if ($null -ne $mutex) {
    try { $mutex.Dispose() } catch {}
  }
}
`;
}

function formatWindowTime(iso) {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(String(iso || ''));
  if (!match) return String(iso || '');
  const offset = match[3] === 'Z' ? '+00:00' : match[3];
  return `${match[1]} ${match[2]}（UTC${offset}）`;
}

function buildReadme(info) {
  const sessions = Array.isArray(info.sessions)
    ? info.sessions
    : [{
      examName: info.examName,
      examUrl: info.examUrl,
      window: info.timeWindow || null,
      notes: info.notes || ''
    }];
  const sessionCount = sessions.length;
  const lines = [
    `创新队考试系统 v${info.appVersion}`,
    '',
    '一、考试信息',
    `场次数量：${sessionCount} 场`
  ];
  sessions.forEach((session, index) => {
    const window = session.window || null;
    let windowText = '未设置';
    if (window) {
      const modeLabel = window.mode === 'strict' ? '严格' : '建议';
      windowText = `${modeLabel}（${formatWindowTime(window.start)} 至 ${formatWindowTime(window.end)}）`;
    }
    lines.push(`场次 ${index + 1}：${session.examName}`);
    lines.push(`考试网址：${session.examUrl}`);
    lines.push(`时间窗口：${windowText}`);
    if (session.notes) {
      lines.push(`考前须知：${session.notes}`);
    }
  });
  lines.push('说明：考试时需联网加载该考试页面，考试包内不包含考试网页内容。');
  if (info.description) {
    lines.push('', '组织者说明：', info.description);
  }
  lines.push(
    '',
    '二、时间窗口说明',
    '建议进入时间段（仅提示模式）：该时间段仅作为建议进入时间提示，不会阻止进入，不是考试倒计时，不会自动交卷。',
    '严格模式：严格时间窗口：仅在上述时间段内允许进入考试；客户端以考试站点网络时间为准，时间窗外或无法获取可信时间时将阻止进入；进入后不会自动交卷或关闭考试。',
    '未设置时间窗口的场次不受时间限制。',
    '',
    '三、操作步骤',
    '1. 请先将压缩包内的全部文件解压到本地文件夹（不要在压缩软件预览窗口中直接运行）。',
    '2. 双击「一键开考.cmd」。',
    '3. 在用户账户控制（UAC）提示中选择「是」，允许管理员权限。',
    '4. 等待脚本自动完成校验、安装或升级、导入考试包配置。',
    '5. 如提示本机已有自定义考试，请选择「覆盖」或「追加」；不确定时建议选择「追加」。',
    sessionCount > 1
      ? '6. 导入完成后将回到主界面，请选择本场考试进入；严格时间窗口场次仅在规定时间内可进入。'
      : '6. 导入完成后将直接进入指定考试；如弹出建议进入时间段提示，确认后仍可继续开考；严格时间窗口场次在时间窗外会提示并停留主界面。',
    '7. 建议在正式开考前先打开客户端，在主界面「设备彩排」中选择本场考试完成设备与网络彩排（不计成绩、不影响正式考试）。',
    '',
    '四、版本与安装规则',
    '• 已安装同版本或更高版本：跳过安装，直接使用已安装的客户端导入。',
    '• 已安装较低版本：自动静默升级到包内版本，保留已有数据。',
    '• 不会降级安装旧版本。',
    '• 包内固定客户端版本：v' + info.appVersion,
    '',
    '五、校验与常见问题',
    '• 本包内所有文件（除 SHA256SUMS.txt 自身）均记录在 SHA256SUMS.txt 中，格式为「SHA-256 哈希  相对路径」。',
    '• 可使用 PowerShell 执行 Get-FileHash -Algorithm SHA256 对照校验；任何文件缺失、哈希不一致或清单与配置不一致都会中止流程。',
    '• 提示考试包文件不完整或已损坏：请重新获取并完整解压考试包。',
    '• UAC 被拒绝或取消：需要管理员权限才能安装并进入考试，已取消。',
    '• 安装失败/超时：请检查安全软件拦截、磁盘空间或联系管理员。',
    '• 考试进行中或更新进行中：请先完成当前考试/更新后再双击「一键开考.cmd」。',
    '• 选择取消导入：不会修改本机任何设置与考试。',
    '• 不在考试时间窗口内：请在组织者规定的时间段内进入；如时间有误请联系组织者。',
    '• 无法校准考试时间：请检查网络或代理后重试；严格时间窗口需要访问考试站点获取时间。',
    '• 多场次考试包：导入后请在主界面选择本场考试；选错场次可退出后重新选择。',
    '• 当前安装包未做代码签名，Windows SmartScreen 可能提示未知发布者；请仅从组织者指定渠道获取考试包，并核对文件哈希。',
    '',
    '六、许可与源码',
    '本软件以 GNU Affero General Public License v3.0（AGPL-3.0）许可发布。',
    `源码获取地址：${SOURCE_URL}`,
    '组织者分发包含本软件安装包的考试包时，请履行 AGPL-3.0 的源码提供义务。'
  );
  return lines.join('\r\n') + '\r\n';
}

function buildPackageFiles(input) {
  const payload = input.payload;
  const installerBuffer = input.installerBuffer;
  const appVersion = payload.package.appVersion;
  const installerFile = payload.package.installer.file;
  const schemaVersion = payload.schemaVersion === 2 ? 2 : 3;
  const cmdBuffer = Buffer.from(buildCmdScript(), 'ascii');
  const ps1Buffer = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(buildStartExamPs1().replace(/\r?\n/g, '\r\n'), 'utf8')
  ]);
  const configText = JSON.stringify(payload, null, 2);
  const configBuffer = Buffer.from(configText, 'utf8');
  let readmeText;
  if (schemaVersion === 2) {
    readmeText = buildReadme({
      appVersion,
      examName: payload.exams[0].name,
      examUrl: payload.exams[0].url,
      notes: payload.exams[0].notes || '',
      description: payload.package.description,
      timeWindow: payload.package.timeWindow
    });
  } else {
    const sessions = Array.isArray(payload.package.sessions) ? payload.package.sessions : [];
    readmeText = buildReadme({
      appVersion,
      description: payload.package.description,
      sessions: sessions.map((session) => {
        const exam = payload.exams[session.examIndex] || {};
        return {
          examName: session.examName,
          examUrl: session.examUrl,
          window: session.window || null,
          notes: exam.notes || ''
        };
      })
    });
  }
  const readmeBuffer = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from(readmeText, 'utf8')
  ]);

  const files = [
    { path: ENTRY_CMD, data: cmdBuffer },
    { path: ENTRY_PS1, data: ps1Buffer },
    { path: CONFIG_FILE, data: configBuffer },
    { path: README_FILE, data: readmeBuffer },
    { path: installerFile, data: installerBuffer }
  ];
  const fileInfo = files.map((item) => ({
    path: item.path,
    size: item.data.length,
    sha256: sha256Hex(item.data)
  }));
  const manifest = schemaVersion === 2
    ? {
      format: MANIFEST_FORMAT,
      version: 2,
      schemaVersion: 2,
      packageId: payload.package.packageId,
      createdAt: payload.exportedAt,
      appVersion,
      minClientVersion: payload.package.minClientVersion,
      description: payload.package.description,
      timeWindow: payload.package.timeWindow,
      entry: payload.package.entry,
      installer: payload.package.installer,
      config: {
        file: CONFIG_FILE,
        sha256: sha256Hex(configBuffer)
      },
      files: fileInfo
    }
    : {
      format: MANIFEST_FORMAT,
      version: 3,
      schemaVersion: 3,
      packageId: payload.package.packageId,
      createdAt: payload.exportedAt,
      appVersion,
      minClientVersion: payload.package.minClientVersion,
      description: payload.package.description,
      sessions: payload.package.sessions,
      installer: payload.package.installer,
      config: {
        file: CONFIG_FILE,
        sha256: sha256Hex(configBuffer)
      },
      files: fileInfo
    };
  const manifestBuffer = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');

  const sumsOrder = [ENTRY_CMD, ENTRY_PS1, MANIFEST_FILE, CONFIG_FILE, README_FILE, installerFile];
  const allByPath = new Map([
    [MANIFEST_FILE, manifestBuffer],
    ...files.map((item) => [item.path, item.data])
  ]);
  const sumsText = sumsOrder
    .map((rel) => `${sha256Hex(allByPath.get(rel))}  ${rel}`)
    .join('\n') + '\n';
  const sumsBuffer = Buffer.from(sumsText, 'utf8');

  return {
    payload,
    manifest,
    entries: [
      { path: ENTRY_CMD, data: cmdBuffer, compress: true },
      { path: ENTRY_PS1, data: ps1Buffer, compress: true },
      { path: MANIFEST_FILE, data: manifestBuffer, compress: true },
      { path: CONFIG_FILE, data: configBuffer, compress: true },
      { path: README_FILE, data: readmeBuffer, compress: true },
      { path: installerFile, data: installerBuffer, compress: false },
      { path: SUMS_FILE, data: sumsBuffer, compress: true }
    ]
  };
}

/* =========================================================
   导出流程（下载安装包 → 校验 → 生成 zip → 回读校验 → 原子写出）
   ========================================================= */

function isLoopbackHost(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}

function validateServerUrl(rawUrl, allowInsecureHttp) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (err) {
    return null;
  }
  if (parsed.protocol === 'https:') return parsed;
  if (parsed.protocol === 'http:' && (allowInsecureHttp || isLoopbackHost(parsed.hostname))) {
    return parsed;
  }
  return null;
}

function makeAbortError() {
  return new ExportError('cancelled', EXPORT_ERRORS.cancelled);
}

function isCancelledError(err) {
  if (!err) return false;
  return err.code === 'cancelled' || err.name === 'AbortError' || err.code === 'ABORT_ERR';
}

async function fetchWithTimeout(fetchImpl, url, options, timeoutMs, externalSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      throw makeAbortError();
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const cleanup = () => {
    clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  };
  try {
    const response = await fetchImpl(url, { ...(options || {}), signal: controller.signal });
    return { response, cleanup, timedOut: () => timedOut };
  } catch (err) {
    cleanup();
    if (externalSignal && externalSignal.aborted) throw makeAbortError();
    throw err;
  }
}

function reportProgress(onProgress, payload) {
  if (typeof onProgress !== 'function') return;
  try {
    onProgress(payload);
  } catch (err) {
    // 进度回调失败不影响导出
  }
}

function parseHttpError(err) {
  if (!err) return '未知错误';
  if (err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN') return '无法解析更新服务域名';
  if (err.code === 'ECONNREFUSED') return '连接被拒绝';
  if (err.code === 'ETIMEDOUT') return '请求超时';
  return err.message ? String(err.message) : String(err);
}

async function exportExamPackage(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const appVersion = String(opts.appVersion || '').trim();
  const fetchImpl = opts.fetchImpl;
  const onProgress = opts.onProgress;
  const signal = opts.signal || null;
  const targetPath = typeof opts.targetPath === 'string' ? opts.targetPath : '';
  let tempDir = '';
  let partPath = '';

  try {
    if (typeof fetchImpl !== 'function') {
      throw new ExportError('config', EXPORT_ERRORS.config);
    }
    if (!targetPath) {
      throw new ExportError('save', EXPORT_ERRORS.save);
    }
    const sessionInput = Array.isArray(opts.sessions)
      ? { sessions: opts.sessions, description: opts.description }
      : {
        examId: opts.examId,
        start: opts.start,
        end: opts.end,
        mode: opts.mode,
        timeWindow: opts.timeWindow,
        description: opts.description
      };
    const precheck = store.resolveExportSessions(sessionInput);
    if (!precheck.ok) {
      throw new ExportError('window', precheck.error);
    }

    reportProgress(onProgress, { stage: 'preparing', percent: 0, message: '正在准备…' });
    try {
      tempDir = path.join(os.tmpdir(), `${TEMP_PREFIX}${crypto.randomUUID()}`);
      fs.mkdirSync(tempDir, { mode: 0o700 });
    } catch (err) {
      throw new ExportError('temp', EXPORT_ERRORS.tempDir);
    }
    const installerRel = installerRelativePath(appVersion);
    const installerTempPath = path.join(tempDir, ...installerRel.split('/'));
    try {
      fs.mkdirSync(path.dirname(installerTempPath), { recursive: true });
    } catch (err) {
      throw new ExportError('temp', EXPORT_ERRORS.tempDir);
    }

    if (signal && signal.aborted) throw makeAbortError();

    const rawServer = opts.serverUrl || process.env.EXAM_UPDATE_SERVER || DEFAULT_UPDATE_SERVER;
    const serverUrl = validateServerUrl(rawServer, Boolean(opts.allowInsecureHttp));
    if (!serverUrl) {
      throw new ExportError('config', EXPORT_ERRORS.config);
    }
    const serverBase = serverUrl.origin + serverUrl.pathname.replace(/\/+$/, '');
    const serverOrigin = serverUrl.origin;

    reportProgress(onProgress, { stage: 'config', percent: 2, message: '正在获取官方更新信息…' });
    let configResult;
    try {
      configResult = await fetchWithTimeout(
        fetchImpl,
        `${serverBase}/config`,
        { cache: 'no-store', method: 'GET' },
        CONFIG_TIMEOUT_MS,
        signal
      );
    } catch (err) {
      if (isCancelledError(err)) throw makeAbortError();
      throw new ExportError('config', EXPORT_ERRORS.config);
    }
    const configResponse = configResult.response;
    if (!configResponse || configResponse.status !== 200) {
      configResult.cleanup();
      throw new ExportError('config', EXPORT_ERRORS.config);
    }
    let configJson;
    try {
      configJson = await configResponse.json();
    } catch (err) {
      if (isCancelledError(err) || (signal && signal.aborted)) throw makeAbortError();
      throw new ExportError('config', EXPORT_ERRORS.config);
    } finally {
      configResult.cleanup();
    }
    if (!configJson || typeof configJson !== 'object' || typeof configJson.version !== 'string') {
      throw new ExportError('config', EXPORT_ERRORS.config);
    }
    const remoteVersion = configJson.version.trim();
    if (!store.isValidVersion(remoteVersion)) {
      throw new ExportError('config', EXPORT_ERRORS.config);
    }
    if (store.compareVersions(remoteVersion, appVersion) !== 0) {
      throw new ExportError(
        'version-mismatch',
        EXPORT_ERRORS.versionMismatch
          .replace('{remote}', remoteVersion)
          .replace('{current}', appVersion)
      );
    }
    let feedUrl;
    try {
      feedUrl = new URL(
        typeof configJson.feedUrl === 'string' && configJson.feedUrl.trim()
          ? configJson.feedUrl.trim()
          : `${serverBase}/update`,
        `${serverBase}/`
      );
    } catch (err) {
      throw new ExportError('config', EXPORT_ERRORS.config);
    }
    if (feedUrl.origin !== serverOrigin) {
      throw new ExportError('config', EXPORT_ERRORS.config);
    }
    const feedBase = feedUrl.origin + feedUrl.pathname.replace(/\/+$/, '');

    let latestResult;
    try {
      latestResult = await fetchWithTimeout(
        fetchImpl,
        `${feedBase}/latest.yml`,
        { cache: 'no-store', method: 'GET' },
        CONFIG_TIMEOUT_MS,
        signal
      );
    } catch (err) {
      if (isCancelledError(err)) throw makeAbortError();
      throw new ExportError('config', EXPORT_ERRORS.config);
    }
    if (!latestResult.response || latestResult.response.status !== 200) {
      latestResult.cleanup();
      throw new ExportError('config', EXPORT_ERRORS.config);
    }
    let latestText;
    try {
      latestText = await latestResult.response.text();
    } catch (err) {
      if (isCancelledError(err) || (signal && signal.aborted)) throw makeAbortError();
      throw new ExportError('config', EXPORT_ERRORS.config);
    } finally {
      latestResult.cleanup();
    }
    const latest = parseLatestYml(latestText);
    const latestVersion = typeof latest.version === 'string' ? latest.version.trim() : '';
    const latestSize = Number(latest.size);
    const latestSha512 = normalizeSha512(latest.sha512);
    const latestPath = typeof latest.path === 'string' ? latest.path.trim() : '';
    if (!latestVersion || !Number.isInteger(latestSize) || latestSize <= 0 || !latestSha512 || !latestPath) {
      throw new ExportError('missing-installer', EXPORT_ERRORS.missingInstaller);
    }
    if (!store.isValidVersion(latestVersion)) {
      throw new ExportError('missing-installer', EXPORT_ERRORS.missingInstaller);
    }
    if (store.compareVersions(latestVersion, appVersion) !== 0) {
      throw new ExportError(
        'version-mismatch',
        EXPORT_ERRORS.versionMismatch
          .replace('{remote}', latestVersion)
          .replace('{current}', appVersion)
      );
    }

    let downloadUrl;
    try {
      if (typeof configJson.downloadUrl === 'string' && configJson.downloadUrl.trim()) {
        downloadUrl = new URL(configJson.downloadUrl.trim(), `${feedBase}/`);
      } else {
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(latestPath) || latestPath.startsWith('//')) {
          throw new Error('cross-origin');
        }
        downloadUrl = new URL(latestPath.replace(/^\/+/, ''), `${feedBase}/`);
      }
    } catch (err) {
      throw new ExportError('download', EXPORT_ERRORS.download.replace('{reason}', '安装包地址无效'));
    }
    if (downloadUrl.origin !== feedUrl.origin || (downloadUrl.protocol !== 'https:' && downloadUrl.protocol !== 'http:')) {
      throw new ExportError('download', EXPORT_ERRORS.download.replace('{reason}', '安装包地址与官方更新服务不同源'));
    }

    if (signal && signal.aborted) throw makeAbortError();
    reportProgress(onProgress, {
      stage: 'downloading',
      percent: 5,
      transferred: 0,
      total: latestSize,
      message: '正在下载安装包…'
    });

    let downloadResult;
    try {
      downloadResult = await fetchWithTimeout(
        fetchImpl,
        downloadUrl.toString(),
        { method: 'GET' },
        DOWNLOAD_TIMEOUT_MS,
        signal
      );
    } catch (err) {
      if (isCancelledError(err)) throw makeAbortError();
      throw new ExportError('download', EXPORT_ERRORS.download.replace('{reason}', parseHttpError(err)));
    }
    const downloadResponse = downloadResult.response;
    try {
      if (!downloadResponse || downloadResponse.status !== 200) {
        throw new ExportError(
          'download',
          EXPORT_ERRORS.download.replace('{reason}', `HTTP ${downloadResponse ? downloadResponse.status : '无响应'}`)
        );
      }
      if (downloadResponse.url) {
        let finalUrl;
        try {
          finalUrl = new URL(downloadResponse.url);
        } catch (err) {
          finalUrl = null;
        }
        if (!finalUrl || finalUrl.origin !== feedUrl.origin) {
          throw new ExportError('download', EXPORT_ERRORS.download.replace('{reason}', '重定向到非官方地址'));
        }
      }
      const contentLengthHeader = downloadResponse.headers
        ? downloadResponse.headers.get('content-length')
        : null;
      if (contentLengthHeader !== null && contentLengthHeader !== '') {
        const declared = Number(contentLengthHeader);
        if (Number.isFinite(declared) && declared !== latestSize) {
          throw new ExportError('verify-installer', EXPORT_ERRORS.verifyInstaller);
        }
      }
      if (!downloadResponse.body) {
        throw new ExportError('download', EXPORT_ERRORS.download.replace('{reason}', '响应内容为空'));
      }

      const headerHash512 = crypto.createHash('sha512');
      const headerHash256 = crypto.createHash('sha256');
      const reader = downloadResponse.body.getReader();
      let transferred = 0;
      let lastReported = 0;
      const fd = fs.openSync(installerTempPath, 'w');
      try {
        while (true) {
          if (signal && signal.aborted) throw makeAbortError();
          let chunk;
          try {
            chunk = await reader.read();
          } catch (err) {
            if (signal && signal.aborted) throw makeAbortError();
            throw new ExportError('download', EXPORT_ERRORS.download.replace('{reason}', parseHttpError(err)));
          }
          if (chunk.done) break;
          const value = Buffer.from(chunk.value);
          if (!value.length) continue;
          transferred += value.length;
          headerHash512.update(value);
          headerHash256.update(value);
          try {
            fs.writeSync(fd, value);
          } catch (err) {
            throw new ExportError('download', EXPORT_ERRORS.download.replace('{reason}', '写入临时文件失败'));
          }
          if (transferred - lastReported > 64 * 1024 || transferred === latestSize) {
            lastReported = transferred;
            const ratio = Math.min(1, transferred / latestSize);
            reportProgress(onProgress, {
              stage: 'downloading',
              percent: Math.round(5 + ratio * 75),
              transferred,
              total: latestSize,
              message: '正在下载安装包…'
            });
          }
        }
      } finally {
        try {
          fs.closeSync(fd);
        } catch (err) {
          // 忽略关闭失败
        }
        try {
          if (signal && signal.aborted) {
            await reader.cancel();
          }
        } catch (err) {
          // 忽略取消失败
        }
      }

      if (signal && signal.aborted) throw makeAbortError();
      if (transferred !== latestSize) {
        throw new ExportError('verify-installer', EXPORT_ERRORS.verifyInstaller);
      }
      const actualSha512 = headerHash512.digest('hex');
      if (actualSha512 !== latestSha512) {
        throw new ExportError('verify-installer', EXPORT_ERRORS.verifyInstaller);
      }
      const actualSha256 = headerHash256.digest('hex');
      const header = Buffer.alloc(2);
      const headFd = fs.openSync(installerTempPath, 'r');
      try {
        const read = fs.readSync(headFd, header, 0, 2, 0);
        if (read < 2 || header[0] !== 0x4d || header[1] !== 0x5a) {
          throw new ExportError('verify-installer', EXPORT_ERRORS.verifyInstaller);
        }
      } finally {
        fs.closeSync(headFd);
      }

      let originalName = path.basename(latestPath.replace(/\\/g, '/'));
      try {
        originalName = decodeURIComponent(originalName);
      } catch (err) {
        // 保留原始文件名
      }
      if (!originalName) originalName = installerOriginalName(appVersion);

      reportProgress(onProgress, { stage: 'generating', percent: 85, message: '正在生成配置…' });
      const payloadResult = store.buildExamPackagePayload({
        ...sessionInput,
        appVersion,
        minClientVersion: opts.minClientVersion || appVersion,
        packageId: crypto.randomUUID(),
        exportedAt: new Date().toISOString(),
        installer: {
          file: installerRel,
          originalName,
          version: appVersion,
          size: latestSize,
          sha256: actualSha256,
          sha512: actualSha512
        }
      });
      if (!payloadResult.ok) {
        throw new ExportError('payload', payloadResult.error);
      }
      const installerBuffer = fs.readFileSync(installerTempPath);
      const built = buildPackageFiles({
        payload: payloadResult.payload,
        installerBuffer
      });
      // 生成文件写入临时目录，便于统一清理
      built.entries.forEach((entry) => {
        const full = path.join(tempDir, ...entry.path.split('/'));
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, entry.data);
      });

      if (signal && signal.aborted) throw makeAbortError();
      reportProgress(onProgress, { stage: 'packing', percent: 92, message: '正在打包…' });
      const zipBuffer = createZip(built.entries);
      const tempZipPath = path.join(tempDir, 'exam-package.zip');
      try {
        fs.writeFileSync(tempZipPath, zipBuffer);
      } catch (err) {
        throw new ExportError('save', EXPORT_ERRORS.save);
      }

      if (signal && signal.aborted) throw makeAbortError();
      reportProgress(onProgress, { stage: 'verifying', percent: 96, message: '正在校验考试包…' });
      try {
        const verifyBuffer = fs.readFileSync(tempZipPath);
        const readBack = readZip(verifyBuffer);
        if (opts.corruptVerifyForTest === true) {
          readBack.files.set(CONFIG_FILE, Buffer.from('{"corrupt":true}', 'utf8'));
        }
        verifyPackageFiles(readBack.files, {
          directories: readBack.directories,
          currentVersion: appVersion
        });
        const expectedPaths = built.entries.map((entry) => entry.path).sort();
        const actualPaths = Array.from(readBack.files.keys()).sort();
        if (
          expectedPaths.length !== actualPaths.length ||
          expectedPaths.some((item, index) => item !== actualPaths[index])
        ) {
          throw new PackageError(ERRORS.damaged, 'readback-list');
        }
      } catch (err) {
        throw new ExportError('verify-zip', EXPORT_ERRORS.verifyZip);
      }

      if (signal && signal.aborted) throw makeAbortError();
      reportProgress(onProgress, { stage: 'saving', percent: 99, message: '正在保存考试包…' });
      partPath = `${targetPath}.part-${crypto.randomUUID()}`;
      try {
        fs.copyFileSync(tempZipPath, partPath);
        fs.renameSync(partPath, targetPath);
        partPath = '';
      } catch (err) {
        throw new ExportError('save', EXPORT_ERRORS.save);
      }

      reportProgress(onProgress, { stage: 'done', percent: 100, message: '考试包已生成' });
      const builtSessions = payloadResult.payload.package.sessions;
      const builtExams = payloadResult.payload.exams;
      return {
        ok: true,
        path: targetPath,
        bytes: zipBuffer.length,
        packageId: payloadResult.payload.package.packageId,
        appVersion,
        examId: Array.isArray(opts.sessions) ? '' : opts.examId,
        examName: builtExams[0].name,
        examNames: builtExams.map((exam) => exam.name),
        sessionCount: builtSessions.length,
        strictWindowCount: builtSessions.filter((session) => session.window && session.window.mode === 'strict').length,
        sessionIds: builtSessions.map((session) => session.sessionId),
        hasTimeWindow: builtSessions.some((session) => Boolean(session.window)),
        originalName
      };
    } catch (err) {
      if (isCancelledError(err) || (signal && signal.aborted)) {
        throw makeAbortError();
      }
      throw err;
    } finally {
      downloadResult.cleanup();
    }
  } finally {
    if (partPath) {
      try {
        fs.rmSync(partPath, { force: true });
      } catch (err) {
        // 忽略清理失败
      }
    }
    if (tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch (err) {
        console.warn('[exam-package] 清理临时目录失败：', err && err.message ? err.message : err);
      }
    }
  }
}

/* =========================================================
   文件名与临时目录清理
   ========================================================= */

function sanitizePackageExamName(name) {
  let cleaned = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .trim()
    .replace(/\.+$/, '')
    .trim();
  if (!cleaned) cleaned = '考试';
  cleaned = Array.from(cleaned).slice(0, 40).join('').trim().replace(/[. ]+$/, '');
  if (!cleaned) cleaned = '考试';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned)) {
    cleaned = `_${cleaned}`;
  }
  return cleaned;
}

function formatShanghaiStamp(date) {
  const value = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(value);
  const map = {};
  parts.forEach((part) => {
    map[part.type] = part.value;
  });
  const hour = map.hour === '24' ? '00' : map.hour;
  return `${map.year}${map.month}${map.day}-${hour}${map.minute}`;
}

function buildDefaultPackageFileName(examName, appVersion, date) {
  return `创新队考试包-${sanitizePackageExamName(examName)}-v${appVersion}-${formatShanghaiStamp(date)}.zip`;
}

// 多场次包文件名：单场沿用考试名，多场为「多场次N场」
function buildPackageFileName(examNames, appVersion, date) {
  const list = Array.isArray(examNames) ? examNames : [examNames];
  if (list.length <= 1) {
    return buildDefaultPackageFileName(list[0] || '考试', appVersion, date);
  }
  return `创新队考试包-多场次${list.length}场-v${appVersion}-${formatShanghaiStamp(date)}.zip`;
}

function cleanupStaleTempDirs(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const root = opts.tmpRoot || os.tmpdir();
  const maxAgeMs = Number.isFinite(Number(opts.maxAgeMs)) ? Number(opts.maxAgeMs) : 24 * 60 * 60 * 1000;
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
      console.warn('[exam-package] 清理过期临时目录失败：', err && err.message ? err.message : err);
    }
  }
  return removed;
}

module.exports = {
  ENTRY_CMD,
  ENTRY_PS1,
  MANIFEST_FILE,
  CONFIG_FILE,
  README_FILE,
  SUMS_FILE,
  MANIFEST_FORMAT,
  ERRORS,
  EXPORT_ERRORS,
  PackageError,
  ExportError,
  installerRelativePath,
  installerOriginalName,
  sha256Hex,
  sha512Hex,
  normalizeSha512,
  crc32,
  createZip,
  readZip,
  parseLatestYml,
  parseManifest,
  verifyPackageFiles,
  validatePackageFromPath,
  buildCmdScript,
  buildStartExamPs1,
  buildReadme,
  buildPackageFiles,
  exportExamPackage,
  sanitizePackageExamName,
  formatShanghaiStamp,
  buildDefaultPackageFileName,
  buildPackageFileName,
  cleanupStaleTempDirs
};
