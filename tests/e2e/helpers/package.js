'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const examPackage = require('../../../exam-package');

function defaultSettings(overrides) {
  return {
    theme: 'dark',
    accentColor: 'purple',
    uiScale: 110,
    compactMode: false,
    highContrast: false,
    closeBehavior: 'tray',
    trayAction: 'openApp',
    startMinimized: false,
    startMaximized: false,
    rememberWindow: true,
    examSort: 'custom',
    examView: 'grid',
    skipExamConfirm: true,
    exitExamAction: 'hide',
    notifications: {
      hideToTray: true,
      examExit: true,
      updateDoneSound: false,
      examExitSound: false,
      silent: false
    },
    patrolEnabled: true,
    keyboardLockEnabled: true,
    updateCheckMode: 'manual',
    autoDownloadUpdate: false,
    autoInstallOnQuit: false,
    autoBackup: true,
    backupLimit: 10,
    ...(overrides || {})
  };
}

function buildHelperExam(options, exam) {
  const source = exam && typeof exam === 'object' ? exam : {};
  return {
    name: source.name || options.examName || '考试包考试',
    url: source.url || options.examUrl || 'https://package-exam.example.com/',
    icon: source.icon !== undefined ? source.icon : (options.examIcon || ''),
    group: source.group !== undefined ? source.group : (options.group || '2026'),
    tags: Array.isArray(source.tags) ? source.tags.slice() : (Array.isArray(options.tags) ? options.tags.slice() : ['选拔']),
    favorite: source.favorite === true || options.favorite === true,
    notes: source.notes !== undefined ? source.notes : (options.notes || ''),
    patrolEnabled: source.patrolEnabled !== undefined
      ? source.patrolEnabled
      : (options.patrolEnabled === undefined ? true : options.patrolEnabled),
    keyboardLockEnabled: source.keyboardLockEnabled !== undefined
      ? source.keyboardLockEnabled
      : (options.keyboardLockEnabled === undefined ? true : options.keyboardLockEnabled),
    ...(source.extra || {})
  };
}

function normalizeHelperWindow(raw) {
  if (!raw) return null;
  return {
    start: raw.start,
    end: raw.end,
    mode: raw.mode === 'strict' ? 'strict' : 'advisory'
  };
}

function buildPackageParts(options = {}) {
  const schemaVersion = options.schemaVersion === 3 ? 3 : 2;
  const appVersion = options.appVersion || '2.4.0';
  const installerBuffer = options.installerBuffer || Buffer.concat([Buffer.from('MZ'), Buffer.alloc(4096, 7)]);
  const exam = buildHelperExam(options, options.exam);
  const packageId = options.packageId || crypto.randomUUID();
  const installer = {
    file: examPackage.installerRelativePath(appVersion),
    originalName: examPackage.installerOriginalName(appVersion),
    version: appVersion,
    size: installerBuffer.length,
    sha256: examPackage.sha256Hex(installerBuffer),
    sha512: examPackage.sha512Hex(installerBuffer)
  };
  let payload;
  if (schemaVersion === 3) {
    const exams = Array.isArray(options.exams) && options.exams.length
      ? options.exams.map((item) => buildHelperExam(options, item))
      : [exam];
    let sessions;
    if (Array.isArray(options.sessions)) {
      sessions = options.sessions.map((item, index) => {
        const examIndex = Number.isInteger(item.examIndex) ? item.examIndex : index;
        const target = exams[examIndex] || exam;
        let win = null;
        if (item.window !== undefined) {
          win = normalizeHelperWindow(item.window);
        } else if (item.start || item.end) {
          win = normalizeHelperWindow({ start: item.start, end: item.end, mode: item.mode });
        }
        return {
          sessionId: item.sessionId || crypto.randomUUID(),
          examIndex,
          examName: item.examName !== undefined ? item.examName : target.name,
          examUrl: item.examUrl !== undefined ? item.examUrl : target.url,
          window: win
        };
      });
    } else {
      sessions = exams.map((item, index) => ({
        sessionId: (Array.isArray(options.sessionIds) && options.sessionIds[index]) || crypto.randomUUID(),
        examIndex: index,
        examName: item.name,
        examUrl: item.url,
        window: index === 0 && options.timeWindow
          ? normalizeHelperWindow(options.timeWindow)
          : (Array.isArray(options.windows) ? normalizeHelperWindow(options.windows[index]) : null)
      }));
    }
    payload = {
      format: 'cxdexam-package',
      version: 3,
      schemaVersion: 3,
      app: '创新队考试系统',
      exportedAt: options.exportedAt || new Date().toISOString(),
      package: {
        packageId,
        appVersion,
        minClientVersion: options.minClientVersion || '2.5.0',
        description: options.description === undefined ? '' : options.description,
        sessions,
        installer
      },
      settings: defaultSettings(options.settings),
      exams
    };
  } else {
    payload = {
      format: 'cxdexam-package',
      version: 2,
      schemaVersion: 2,
      app: '创新队考试系统',
      exportedAt: options.exportedAt || new Date().toISOString(),
      package: {
        packageId,
        appVersion,
        minClientVersion: options.minClientVersion || appVersion,
        description: options.description === undefined ? '' : options.description,
        timeWindow: options.timeWindow === undefined ? null : options.timeWindow,
        entry: {
          examIndex: 0,
          examName: exam.name,
          examUrl: exam.url
        },
        installer
      },
      settings: defaultSettings(options.settings),
      exams: [exam]
    };
  }
  if (typeof options.editPayload === 'function') {
    options.editPayload(payload);
  }
  const built = examPackage.buildPackageFiles({ payload, installerBuffer });
  return { payload, installerBuffer, built };
}

function cloneEntries(entries) {
  return entries.map((entry) => ({ ...entry, data: Buffer.from(entry.data) }));
}

function repackWithEdits(entries, edits = {}) {
  const cloned = cloneEntries(entries);
  const byPath = new Map(cloned.map((entry) => [entry.path, entry]));
  const configEntry = byPath.get(examPackage.CONFIG_FILE);
  let configObj = JSON.parse(configEntry.data.toString('utf8'));
  if (typeof edits.editConfig === 'function') {
    edits.editConfig(configObj);
  }
  const configData = Buffer.from(JSON.stringify(configObj, null, 2), 'utf8');
  configEntry.data = configData;

  const manifestEntry = byPath.get(examPackage.MANIFEST_FILE);
  const manifestObj = JSON.parse(manifestEntry.data.toString('utf8'));
  if (manifestObj.config) {
    manifestObj.config.sha256 = examPackage.sha256Hex(configData);
  }
  if (Array.isArray(manifestObj.files)) {
    manifestObj.files.forEach((item) => {
      if (item.path === examPackage.CONFIG_FILE) {
        item.size = configData.length;
        item.sha256 = examPackage.sha256Hex(configData);
      }
    });
  }
  if (typeof edits.editManifest === 'function') {
    edits.editManifest(manifestObj);
  }
  const manifestData = Buffer.from(JSON.stringify(manifestObj, null, 2), 'utf8');
  manifestEntry.data = manifestData;

  const installerPath = manifestObj.installer && manifestObj.installer.file
    ? manifestObj.installer.file
    : examPackage.installerRelativePath(manifestObj.appVersion);
  const sumsOrder = [
    examPackage.ENTRY_CMD,
    examPackage.ENTRY_PS1,
    examPackage.MANIFEST_FILE,
    examPackage.CONFIG_FILE,
    examPackage.README_FILE,
    installerPath
  ];
  const sumsText = sumsOrder
    .map((rel) => `${examPackage.sha256Hex(byPath.get(rel).data)}  ${rel}`)
    .join('\n') + '\n';
  byPath.get(examPackage.SUMS_FILE).data = Buffer.from(sumsText, 'utf8');
  return cloned;
}

function writeEntriesDir(dirPath, entries) {
  fs.mkdirSync(dirPath, { recursive: true });
  entries.forEach((entry) => {
    const full = path.join(dirPath, ...entry.path.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, entry.data);
  });
}

function writePackageZip(filePath, options = {}) {
  const parts = buildPackageParts(options);
  let entries = parts.built.entries;
  if (typeof options.editEntries === 'function') {
    entries = cloneEntries(entries);
    options.editEntries(entries, parts.built);
  }
  const zipBuffer = examPackage.createZip(entries);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, zipBuffer);
  return { zipPath: filePath, ...parts, entries, zipBuffer };
}

function writePackageDir(dirPath, options = {}) {
  const parts = buildPackageParts(options);
  let entries = parts.built.entries;
  if (typeof options.editEntries === 'function') {
    entries = cloneEntries(entries);
    options.editEntries(entries, parts.built);
  }
  writeEntriesDir(dirPath, entries);
  return { packageDir: dirPath, ...parts, entries };
}

// 不经过安全路径校验的极简 stored zip，用于构造路径穿越等恶意包
function createRawStoredZip(entries) {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), 'utf8');
    const name = Buffer.from(entry.path, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, data);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt16LE(0, 10);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(name.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, name);
    offset += local.length + name.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, eocd]);
}

function readAuditLogs(dataDir) {
  const file = path.join(dataDir, 'logs', 'audit.log');
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch (err) {
        return null;
      }
    })
    .filter(Boolean);
}

function readRuntimeLogs(dataDir) {
  const file = path.join(dataDir, 'logs', 'runtime.log');
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch (err) {
        return null;
      }
    })
    .filter(Boolean);
}

module.exports = {
  defaultSettings,
  buildPackageParts,
  cloneEntries,
  repackWithEdits,
  writeEntriesDir,
  writePackageZip,
  writePackageDir,
  createRawStoredZip,
  readAuditLogs,
  readRuntimeLogs
};
