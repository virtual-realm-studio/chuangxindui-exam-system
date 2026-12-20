'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { test, expect } = require('@playwright/test');

const {
  ROOT,
  createTempDataDir,
  removeDir,
  readData,
  launchApp,
  closeApp,
  setSavePath,
  setOpenPath,
  pushMessageResponses,
  getDialogs,
  windowStates,
  emitExamInput,
  emergencyExitExam,
  startLocalServer,
  getClosedPortUrl,
  waitForAnimationFrames
} = require('./helpers/app');

const examPackage = require('../../exam-package');
const redaction = require('../../diagnostic-redact');
const diagnosticBundle = require('../../diagnostic-bundle');
const store = require('../../store');
const shellSession = require('../../session');

let app;
let page;
let dataDir;
let server;

function seedData(dir, seed) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'data.json'),
    JSON.stringify({ version: 1, theme: 'light', closeBehavior: 'tray', ...seed }, null, 2),
    'utf8'
  );
}

async function launch(options = {}) {
  dataDir = options.dataDir || dataDir || createTempDataDir();
  if (options.seed) {
    seedData(dataDir, options.seed);
  }
  const launched = await launchApp({
    dataDir,
    args: options.args || [],
    env: options.env || {},
    messageResponses: options.messageResponses
  });
  app = launched.app;
  page = launched.page;
  return launched;
}

async function relaunch(options = {}) {
  await closeApp(app);
  app = null;
  page = null;
  return launch(options);
}

function readAudit(dir = dataDir) {
  const file = path.join(dir, 'logs', 'audit.log');
  if (!fs.existsSync(file)) {
    return [];
  }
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

function readRuntimeLog(dir = dataDir) {
  try {
    return fs.readFileSync(path.join(dir, 'logs', 'runtime.log'), 'utf8');
  } catch (err) {
    return '';
  }
}

function readZipEntries(filePath) {
  const zip = examPackage.readZip(fs.readFileSync(filePath));
  return zip.files;
}

function textOf(files, entryPath) {
  const buffer = files.get(entryPath);
  return buffer ? buffer.toString('utf8') : '';
}

function allZipText(files) {
  return Array.from(files.entries())
    .map(([name, buffer]) => `${name}\n${buffer.toString('utf8')}`)
    .join('\n');
}

function listTempLeftovers() {
  try {
    return fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('cxd-diagnostic-'));
  } catch (err) {
    return [];
  }
}

function listPartFiles(dir) {
  try {
    return fs.readdirSync(dir).filter((name) => name.includes('.part-'));
  } catch (err) {
    return [];
  }
}

function localStamp(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function openDiagnosticModal() {
  await page.click('#btnSettings');
  await expect(page.locator('#viewSettings')).toBeVisible();
  await page.click('#btnGenerateDiagnosticBundle');
  await expect(page.locator('#diagnosticBundleModal')).toBeVisible();
}

// 替换主进程 shell.showItemInFolder，避免 E2E 在无桌面/CI 环境真的拉起文件管理器
async function stubShowItemInFolder() {
  await app.evaluate(({ shell }) => {
    global.__e2eShowItemCalls = [];
    shell.showItemInFolder = (filePath) => {
      global.__e2eShowItemCalls.push(filePath);
    };
  });
}

async function getShowItemCalls() {
  return app.evaluate(() => (global.__e2eShowItemCalls || []).slice());
}

// 断言长内容弹窗在首个滚动位置即可看到底部操作按钮
async function getStickyFootInfo(layerId, buttonId) {
  return page.evaluate(
    ({ layerId, buttonId }) => {
      const layer = document.getElementById(layerId);
      const panel = layer.querySelector('.modal');
      const button = document.getElementById(buttonId);
      const foot = button.closest('.modal-foot');
      const panelRect = panel.getBoundingClientRect();
      const buttonRect = button.getBoundingClientRect();
      return {
        position: getComputedStyle(foot).position,
        overflow: panel.scrollHeight > panel.clientHeight,
        scrollTop: panel.scrollTop,
        visible:
          buttonRect.width > 0 &&
          buttonRect.height > 0 &&
          buttonRect.top >= panelRect.top - 1 &&
          buttonRect.bottom <= panelRect.bottom + 1 &&
          buttonRect.bottom <= window.innerHeight + 1
      };
    },
    { layerId, buttonId }
  );
}

async function startExamDirect(examId) {
  const result = await page.evaluate((id) => window.homeAPI.startExam(id), examId);
  expect(result).toEqual({ ok: true });
  await expect
    .poll(async () => (await windowStates(app)).filter((state) => state.url.startsWith('http')).length, {
      timeout: 20 * 1000
    })
    .toBe(1);
  await page.waitForTimeout(400);
}

async function forceCrashExamRenderer() {
  await app.evaluate(({ BrowserWindow }) => {
    const exam = BrowserWindow.getAllWindows().find((win) => {
      if (win.isDestroyed()) return false;
      const url = win.webContents && !win.webContents.isDestroyed() ? win.webContents.getURL() : '';
      return !url.startsWith('file://');
    });
    if (exam) {
      exam.webContents.forcefullyCrashRenderer();
    }
  });
}

async function exitExamByEmergencyConfirm() {
  await pushMessageResponses(app, [0]);
  await emitExamInput(app, {
    key: 'q',
    code: 'KeyQ',
    control: true,
    alt: true,
    shift: true,
    forceFocus: true
  });
}

test.afterEach(async () => {
  await closeApp(app);
  app = null;
  page = null;
  if (server) {
    await server.close().catch(() => {});
    server = null;
  }
  if (dataDir) {
    removeDir(dataDir);
    dataDir = null;
  }
});

/* =========================================================
   数据层：脱敏与日志处理
   ========================================================= */

test('脱敏规则：用户目录/用户名/主机名/UNC/IP/MAC/凭据/URL 且保留版本与错误码', () => {
  const ctx = redaction.createContext({
    username: 'Alice',
    hostname: 'DESKTOP-ABC123',
    homedir: 'C:\\Users\\Alice',
    envHostname: 'DESKTOP-ABC123'
  });
  const redact = (value) => redaction.redactString(value, ctx);

  expect(redact('C:\\Users\\Alice\\AppData\\Roaming\\创新队考试系统\\logs\\audit.log')).toBe(
    '<USER_HOME>\\AppData\\Roaming\\创新队考试系统\\logs\\audit.log'
  );
  expect(redact('C:/Users/Alice/x and /home/alice/y and /Users/Alice/z')).toBe(
    '<USER_HOME>/x and <USER_HOME>/y and <USER_HOME>/z'
  );
  expect(redact('user Alice / DESKTOP-ABC123 / alice')).toBe('user <USER> / <COMPUTERNAME> / <USER>');
  expect(redact('\\\\DESKTOP-ABC123\\share\\a and \\\\fileserver\\share\\b')).toBe(
    '\\\\<COMPUTERNAME>\\share\\a and \\\\<HOST>\\share\\b'
  );
  expect(redact('192.168.1.10:8080 [2001:db8::1]:443 ::1')).toBe('<IP>:8080 [<IP>]:443 <IP>');
  expect(redact('AA:BB:CC:DD:EE:FF AA-BB-CC-DD-EE-FF AABB.CCDD.EEFF')).toBe('<MAC> <MAC> <MAC>');
  expect(
    redact('https://user:pass@192.168.1.10:8080/exam?token=abc#frag')
  ).toBe('https://<IP>:8080/exam');
  expect(redact('Authorization: Bearer secret-token')).toBe('Authorization: <REDACTED>');
  expect(redact('Cookie: sid=abc; theme=dark')).toBe('Cookie: <REDACTED>');
  expect(redact('password=hunter2 token=abc pwd: "x"')).toBe(
    'password=<REDACTED> token=<REDACTED> pwd: <REDACTED>'
  );
  // 版本号、错误码、事件名、模块名与时间戳不得误伤
  expect(
    redact('v2.4.0 Chromium 156.0.8078.129 10.0.19045 ERR_CONNECTION_TIMED_OUT ENOENT app-start main 2026-12-19T19:30:00+08:00')
  ).toBe('v2.4.0 Chromium 156.0.8078.129 10.0.19045 ERR_CONNECTION_TIMED_OUT ENOENT app-start main 2026-12-19T19:30:00+08:00');

  const value = redaction.redactValue(
    {
      time: 123,
      event: 'app-start',
      detail: {
        password: 'p@ss',
        token: { nested: 'abc' },
        api_key: 'k',
        path: 'C:\\Users\\Alice\\file.txt',
        host: 'DESKTOP-ABC123',
        ip: '10.0.0.5',
        safe: 'ERR_CONNECTION_TIMED_OUT'
      }
    },
    ctx
  );
  expect(value.time).toBe(123);
  expect(value.detail.password).toBeUndefined();
  expect(value.detail.token).toBeUndefined();
  expect(value.detail.api_key).toBeUndefined();
  expect(value.detail.path).toBe('<USER_HOME>\\file.txt');
  expect(value.detail.host).toBe('<COMPUTERNAME>');
  expect(value.detail.ip).toBe('<IP>');
  expect(value.detail.safe).toBe('ERR_CONNECTION_TIMED_OUT');
  expect(redaction.isSensitiveKey('accessToken')).toBe(true);
  expect(redaction.isSensitiveKey('Set-Cookie')).toBe(true);
  expect(redaction.isSensitiveKey('exitCodeHash')).toBe(false);

  // URL 编码用户目录、JSON 形态凭据文本与常见 API Key 键名
  expect(redact('C%3A%5CUsers%5CAlice%5Csecret.txt')).toBe('<USER_HOME>%5Csecret.txt');
  expect(redact('C:%5CUsers%5CAlice%5Csecret.txt')).not.toContain('Alice');
  expect(redact('%2Fhome%2FAlice%2Fsecret.txt')).not.toContain('Alice');
  expect(redact('{"password":"hunter2","token":"abc"}')).toBe(
    '{"password":"<REDACTED>","token":"<REDACTED>"}'
  );
  expect(redact('x-api-key=key123 secret_key=abc accessToken: "zzz"')).not.toContain('key123');
  expect(redact('x-api-key=key123 secret_key=abc accessToken: "zzz"')).not.toContain('zzz');
  // 已生成占位符不被后续用户名/主机名规则二次改写
  const collisionCtx = redaction.createContext({
    username: 'Alice',
    hostname: 'user',
    homedir: 'C:\\Users\\Alice',
    envHostname: ''
  });
  expect(redaction.redactString('Alice', collisionCtx)).toBe('<USER>');
  // 动态对象键中的敏感路径同样脱敏；敏感键仍整键删除
  const dynamicKeys = redaction.redactValue(
    { 'C:\\Users\\Alice\\k': 'v', password: 'p', normal: 'x' },
    ctx
  );
  expect(Object.keys(dynamicKeys).sort()).toEqual(['<USER_HOME>\\k', 'normal']);
});

test('日志处理：24 小时过滤、损坏行包装与引导日志脱敏', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxd-diag-logs-'));
  try {
    const now = Date.now();
    const auditPath = path.join(dir, 'audit.log');
    const runtimePath = path.join(dir, 'runtime.log');
    const bootstrapPath = path.join(dir, 'package-bootstrap.log');
    const ctx = redaction.createContext({
      username: 'Alice',
      hostname: 'DESKTOP-ABC123',
      homedir: 'C:\\Users\\Alice',
      envHostname: 'DESKTOP-ABC123'
    });
    const lines = [
      JSON.stringify({ time: now - 25 * 3600 * 1000, event: 'old-event', detail: {} }),
      JSON.stringify({
        time: now - 1000,
        event: 'recent-event',
        detail: {
          path: 'C:\\Users\\Alice\\exam.log',
          password: 'p@ss',
          token: 'tok',
          ip: '192.168.1.10',
          mac: 'AA:BB:CC:DD:EE:FF',
          url: 'https://alice:pw@kh.cxdx.dpdns.org/exam?token=abc#frag'
        }
      }),
      'not-json {broken',
      JSON.stringify({ event: 'no-time', detail: {} })
    ];
    fs.writeFileSync(auditPath, lines.join('\n') + '\n', 'utf8');
    fs.writeFileSync(
      runtimePath,
      JSON.stringify({
        time: now - 2000,
        category: 'startup',
        event: 'app-ready',
        level: 'info',
        message: '主界面已就绪',
        detail: { host: 'DESKTOP-ABC123' }
      }) + '\n',
      'utf8'
    );
    fs.writeFileSync(
      bootstrapPath,
      [
        `${localStamp(now - 26 * 3600 * 1000)} old bootstrap C:\\Users\\Alice\\pkg`,
        `${localStamp(now - 60 * 1000)} Alice DESKTOP-ABC123 192.168.1.10`,
        'no timestamp line'
      ].join('\n') + '\n',
      'utf8'
    );

    const result = diagnosticBundle.processLogs({
      nowMs: now,
      ctx,
      logPaths: { audit: auditPath, runtime: runtimePath, bootstrap: bootstrapPath }
    });
    const [audit, runtime, bootstrap] = result.logs;

    expect(audit.originalEntries).toBe(4);
    expect(audit.windowEntries).toBe(2);
    expect(audit.includedEntries).toBe(2);
    expect(audit.droppedByWindowEntries).toBe(2);
    expect(audit.malformedLines).toBe(1);
    expect(audit.undatedLines).toBe(1);
    expect(audit.truncated).toBe(false);
    const auditText = result.contents.audit.toString('utf8');
    expect(auditText).not.toContain('old-event');
    expect(auditText).toContain('recent-event');
    expect(auditText).toContain('log-unparsed');
    // 每一行仍可被 JSON 解析
    const auditEntries = auditText
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const recent = auditEntries.find((entry) => entry.event === 'recent-event');
    expect(recent.detail.path).toBe('<USER_HOME>\\exam.log');
    expect(recent.detail.ip).toBe('<IP>');
    expect(recent.detail.mac).toBe('<MAC>');
    expect(recent.detail.url).toBe('https://kh.cxdx.dpdns.org/exam');
    expect(auditText).not.toContain('p@ss');
    expect(auditText).not.toContain('token=abc');
    expect(auditText).not.toContain('pw@');

    expect(runtime.originalEntries).toBe(1);
    expect(runtime.includedEntries).toBe(1);
    expect(result.contents.runtime.toString('utf8')).toContain('<COMPUTERNAME>');

    expect(bootstrap.present).toBe(true);
    expect(bootstrap.includedEntries).toBe(1);
    expect(bootstrap.undatedLines).toBe(1);
    expect(bootstrap.droppedByWindowEntries).toBe(2);
    const bootstrapText = result.contents.bootstrap.toString('utf8');
    expect(bootstrapText).toContain('<USER> <COMPUTERNAME> <IP>');
    expect(bootstrapText).not.toContain('Alice');
    expect(bootstrapText).not.toContain('old bootstrap');

    expect(result.logTruncation.byTimeWindow).toBe(true);
    expect(result.logTruncation.bySizeCap).toBe(false);
    expect(result.logTruncation.truncated).toBe(false);
    expect(result.logTruncation.includedEntries).toBe(4);
    expect(result.logTruncation.droppedByWindowEntries).toBe(4);
  } finally {
    removeDir(dir);
  }
});

test('日志处理：超过 5 MB 时按时间保留最新条目并记录截断统计', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxd-diag-big-'));
  try {
    const now = Date.now();
    const auditPath = path.join(dir, 'audit.log');
    const runtimePath = path.join(dir, 'runtime.log');
    const bootstrapPath = path.join(dir, 'package-bootstrap.log');
    const ctx = redaction.createContext({ username: 'Alice', hostname: 'DESKTOP-ABC123', homedir: 'C:\\Users\\Alice' });
    const base = now - 20 * 3600 * 1000;
    const pad = 'x'.repeat(900);
    const parts = [];
    parts.push(JSON.stringify({ time: now - 25 * 3600 * 1000, event: 'too-old', detail: {} }));
    // 约 1100 条 × 1000+ 字节，合计超过 5 MB
    for (let i = 0; i < 5600; i += 1) {
      parts.push(JSON.stringify({ time: base + i * 1000, event: `evt-${i}`, detail: { pad } }));
    }
    fs.writeFileSync(auditPath, parts.join('\n') + '\n', 'utf8');
    fs.writeFileSync(runtimePath, '', 'utf8');

    const result = diagnosticBundle.processLogs({
      nowMs: now,
      ctx,
      logPaths: { audit: auditPath, runtime: runtimePath, bootstrap: bootstrapPath }
    });
    const auditContent = result.contents.audit;
    expect(auditContent.length).toBeLessThanOrEqual(diagnosticBundle.MAX_LOG_BYTES);
    expect(result.contents.runtime.length).toBe(0);
    const text = auditContent.toString('utf8');
    expect(text).toContain('"event":"evt-5599"');
    expect(text).not.toContain('"event":"evt-0"');
    expect(text).not.toContain('too-old');

    const audit = result.logs[0];
    expect(audit.truncated).toBe(true);
    expect(audit.droppedBySizeCapEntries).toBeGreaterThan(0);
    expect(audit.droppedByWindowEntries).toBe(1);
    expect(audit.originalEntries).toBe(5601);
    expect(audit.windowEntries).toBe(5600);
    expect(audit.includedEntries + audit.droppedBySizeCapEntries).toBe(5600);
    expect(result.logTruncation).toMatchObject({
      truncated: true,
      byTimeWindow: true,
      bySizeCap: true,
      capBytes: 5 * 1024 * 1024
    });
    expect(result.logTruncation.droppedBySizeCapEntries).toBe(audit.droppedBySizeCapEntries);
    expect(result.logTruncation.includedEntries).toBe(audit.includedEntries);
    expect(audit.newestDroppedAt).toBeTruthy();
    expect(audit.oldestIncludedAt).toBeTruthy();
  } finally {
    removeDir(dir);
  }
});

test('日志超长行截断与回退不泄露原始凭据；缺失源与只读快照不修改源文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxd-diag-long-'));
  const snapshotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxd-diag-snapshot-'));
  const previousDataDir = process.env.EXAM_DATA_DIR;
  try {
    const now = Date.now();
    const auditPath = path.join(dir, 'audit.log');
    const runtimePath = path.join(dir, 'runtime.log');
    const bootstrapPath = path.join(dir, 'package-bootstrap.log');
    const detail = {};
    for (let i = 0; i < 12; i += 1) {
      detail[`k${i}`] = `${i === 0 ? 'password=p@ss-SECRET ' : ''}${'x'.repeat(7000)}`;
    }
    fs.writeFileSync(
      auditPath,
      JSON.stringify({ time: now - 1000, event: 'huge-line', detail }) + '\n',
      'utf8'
    );
    const ctx = redaction.createContext({
      username: 'Alice',
      hostname: 'DESKTOP-ABC123',
      homedir: 'C:\\Users\\Alice',
      envHostname: 'DESKTOP-ABC123'
    });
    const result = diagnosticBundle.processLogs({
      nowMs: now,
      ctx,
      logPaths: { audit: auditPath, runtime: runtimePath, bootstrap: bootstrapPath }
    });
    const text = result.contents.audit.toString('utf8');
    expect(text).not.toContain('p@ss-SECRET');
    const line = text.trim();
    expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(64 * 1024);
    expect(() => JSON.parse(line)).not.toThrow();
    expect(JSON.parse(line).event).toBe('huge-line');
    expect(result.logs[0].includedEntries).toBe(1);
    expect(result.logs[1].present).toBe(false);
    expect(result.logs[1].readStatus).toBe('missing');
    expect(result.logs[2].present).toBe(false);
    expect(result.logs[2].readStatus).toBe('missing');
    expect(result.contents.bootstrap).toBe(null);

    process.env.EXAM_DATA_DIR = snapshotDir;
    const sessionPath = shellSession.sessionFile();
    const missing = shellSession.readSessionSnapshot({ now });
    expect(missing.status).toBe('missing');
    expect(missing.present).toBe(false);
    expect(fs.existsSync(sessionPath)).toBe(false);

    fs.writeFileSync(sessionPath, 'not-a-json-session', 'utf8');
    const corrupt = shellSession.readSessionSnapshot({ now });
    expect(corrupt.status).toBe('corrupt');
    expect(fs.readFileSync(sessionPath, 'utf8')).toBe('not-a-json-session');

    fs.writeFileSync(
      sessionPath,
      JSON.stringify({
        version: 1,
        examId: 'expired-exam',
        url: 'https://kh.cxdx.dpdns.org/exam',
        name: '过期考试',
        startedAt: now - 25 * 3600 * 1000,
        updatedAt: now - 25 * 3600 * 1000,
        exitCodeHash: shellSession.hashExitCode('active')
      }),
      'utf8'
    );
    const expired = shellSession.readSessionSnapshot({ now });
    expect(expired.status).toBe('expired');
    expect(expired.expired).toBe(true);
    expect(expired.resumable).toBe(false);
    expect(fs.existsSync(sessionPath)).toBe(true);

    const dataPath = path.join(snapshotDir, 'data.json');
    fs.writeFileSync(dataPath, '{"version":1,"theme":', 'utf8');
    const snapshot = store.getDiagnosticSettingsSnapshot();
    expect(snapshot.readStatus).toBe('corrupt');
    expect(snapshot.settings).toBe(null);
    expect(fs.readFileSync(dataPath, 'utf8')).toBe('{"version":1,"theme":');
    expect(fs.readdirSync(snapshotDir).filter((name) => name.includes('.bak-'))).toEqual([]);
  } finally {
    if (previousDataDir === undefined) {
      delete process.env.EXAM_DATA_DIR;
    } else {
      process.env.EXAM_DATA_DIR = previousDataDir;
    }
    removeDir(dir);
    removeDir(snapshotDir);
  }
});

/* =========================================================
   E2E：设置页入口、生成与包结构
   ========================================================= */

test('设置页入口、隐私说明、旧版导出文案与完整生成（脱敏、校验和、只读）', async () => {
  dataDir = createTempDataDir();
  const bootstrapDir = path.join(dataDir, 'localappdata');
  const bootstrapPath = path.join(bootstrapDir, '创新队考试系统', 'logs', 'package-bootstrap.log');
  fs.mkdirSync(path.dirname(bootstrapPath), { recursive: true });
  const now = Date.now();
  fs.writeFileSync(
    bootstrapPath,
    [
      `${localStamp(now - 2 * 60 * 1000)} Alice 启动考试包 DESKTOP-ABC123 192.168.1.10`,
      `${localStamp(now - 30 * 3600 * 1000)} 过期引导日志`
    ].join('\n') + '\n',
    'utf8'
  );

  await launch({
    dataDir,
    env: { LOCALAPPDATA: bootstrapDir },
    seed: {
      theme: 'dark',
      closeBehavior: 'tray',
      autoDownloadUpdate: false,
      exams: [
        { id: 'exam-one', name: '诊断演示考试', url: 'https://kh.cxdx.dpdns.org/exam', icon: '', notes: 'ANSWER_MARKER_XYZ', createdAt: 100 },
        { id: 'exam-two', name: '第二场考试', url: 'https://example.com/exam2', icon: '', createdAt: 200 }
      ]
    }
  });
  await stubShowItemInFolder();

  const username = os.userInfo().username;
  const hostname = os.hostname();
  const homedir = os.homedir();
  const auditPath = path.join(dataDir, 'logs', 'audit.log');
  const runtimePath = path.join(dataDir, 'logs', 'runtime.log');
  fs.mkdirSync(path.dirname(auditPath), { recursive: true });
  const auditFixture = [
    JSON.stringify({ time: now - 30 * 3600 * 1000, event: 'expired-audit', detail: {} }),
    JSON.stringify({
      time: now - 2000,
      event: 'fixture-sensitive',
      detail: {
        password: 'p@ss-SECRET',
        token: 'tok-SECRET',
        authorization: 'Bearer secret-token',
        home: `${homedir}\\AppData\\Roaming`,
        user: username,
        computer: hostname,
        ip: '192.168.1.10',
        ipv6: '[2001:db8::1]:443',
        mac: 'AA:BB:CC:DD:EE:FF',
        unc: '\\\\fileserver\\share\\x',
        url: 'https://user:pass@kh.cxdx.dpdns.org/exam?token=query-secret#frag',
        cookie: 'Cookie: sid=cookie-secret',
        version: '2.4.0',
        errorCode: 'ERR_CONNECTION_TIMED_OUT'
      }
    }),
    'broken-line-{sensitive'
  ];
  fs.appendFileSync(auditPath, auditFixture.join('\n') + '\n', 'utf8');
  fs.appendFileSync(
    runtimePath,
    JSON.stringify({
      time: now - 1000,
      category: 'startup',
      event: 'fixture-runtime',
      level: 'warn',
      message: `启动失败 ${homedir} Authorization: Bearer secret-token`,
      detail: { host: hostname, ip: '10.0.0.5', mac: 'AA:BB:CC:DD:EE:FF', token: 'tok-SECRET' }
    }) + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(dataDir, 'session.json'),
    JSON.stringify({
      version: 1,
      examId: 'exam-one',
      url: 'https://user:pass@192.168.1.5:8443/exam?token=abc#frag',
      name: `诊断考试 ${username}`,
      startedAt: now - 5000,
      updatedAt: now - 1000,
      exitCodeHash: shellSession.hashExitCode('active')
    }),
    'utf8'
  );

  await page.click('#btnSettings');
  await expect(page.locator('#viewSettings')).toBeVisible();
  const card = page.locator('.setting-card').filter({ hasText: '日志与诊断' });
  await expect(card).toContainText('诊断包只保存在本地，不会自动上传；不包含考试答案与题目内容');
  await expect(page.locator('#btnGenerateDiagnosticBundle')).toHaveText('生成诊断包');
  await expect(page.locator('#btnExportDiagnostics')).toHaveText('导出文本诊断（旧版）');
  await expect(page.locator('#btnOpenAuditLogs')).toBeVisible();

  // 设置搜索可匹配「诊断包」「反馈」「日志」「隐私」
  await page.fill('#settingsSearch', '隐私');
  await expect(card).toBeVisible();
  await page.fill('#settingsSearch', '');
  await page.dispatchEvent('#settingsSearch', 'input');

  // 等设置页 lastView 异步保存完成后再取只读快照，避免把界面自身写入误判为诊断包修改
  await expect.poll(() => readData(dataDir).lastView).toBe('settings');
  await page.waitForTimeout(150);
  const dataBefore = fs.readFileSync(path.join(dataDir, 'data.json'));
  const sessionBefore = fs.readFileSync(path.join(dataDir, 'session.json'));
  const dialogsBefore = (await getDialogs(app)).length;
  const tempBefore = listTempLeftovers();

  // 表单取消：不弹保存框、不生成文件、不创建临时目录
  await page.click('#btnGenerateDiagnosticBundle');
  await expect(page.locator('#diagnosticBundleModal')).toBeVisible();
  await expect(page.locator('#diagnosticBundleTitle')).toHaveText('生成诊断包');
  const modalText = await page.locator('#diagnosticBundleModal').innerText();
  for (const snippet of [
    '收集内容',
    '明确不收集',
    '脱敏说明',
    '上传与责任说明',
    '基础环境',
    '最近 24 小时日志',
    '考试答案',
    'localStorage',
    '用户名、计算机名、IP 地址、MAC 地址',
    '应用不会自动上传'
  ]) {
    expect(modalText).toContain(snippet);
  }
  await expect(page.locator('#includeScreenshot')).not.toBeChecked();
  await expect(page.locator('#btnDiagnosticSubmit')).toHaveText('生成诊断包');
  // 长内容弹窗：隐私说明与表单超出首屏时，底部操作区吸底且无需滚动即可看到按钮
  expect(await getStickyFootInfo('diagnosticBundleModal', 'btnDiagnosticSubmit')).toEqual({
    position: 'sticky',
    overflow: true,
    scrollTop: 0,
    visible: true
  });
  await page.click('#btnDiagnosticCancel');
  await expect(page.locator('#diagnosticBundleModal')).toBeHidden();
  expect((await getDialogs(app)).length).toBe(dialogsBefore);
  expect(listTempLeftovers()).toEqual(tempBefore);

  // 正式生成：未输入 .zip 自动补全
  await page.click('#btnGenerateDiagnosticBundle');
  await expect(page.locator('#diagnosticBundleModal')).toBeVisible();
  const target = path.join(dataDir, 'diagnostic-output');
  await setSavePath(app, target);
  await page.click('#btnDiagnosticSubmit');
  await expect(page.locator('#diagnosticBundleSuccessView')).toBeVisible({ timeout: 20 * 1000 });
  await expect(page.locator('.toast').filter({ hasText: '已生成诊断包：' })).toBeVisible();
  await expect(page.locator('#diagnosticBundleSuccessView')).toContainText('请手动发送给组织者；应用不会自动上传。');
  await expect(page.locator('#diagnosticBundleSuccessView')).toContainText('丢弃');

  const zipPath = `${target}.zip`;
  expect(fs.existsSync(zipPath)).toBe(true);
  expect(path.basename(zipPath)).toMatch(/^diagnostic-output\.zip$/);

  // 成功页「打开所在目录」：通过 IPC 调用 shell.showItemInFolder 定位刚生成的诊断包
  await expect(page.locator('#btnDiagnosticOpenFolder')).toBeVisible();
  await expect(page.locator('#btnDiagnosticOpenFolder')).toHaveText('打开所在目录');
  expect(await getShowItemCalls()).toEqual([]);
  await page.click('#btnDiagnosticOpenFolder');
  await expect.poll(getShowItemCalls).toEqual([zipPath]);
  await expect(page.locator('#diagnosticBundleSuccessView')).toBeVisible();
  await expect(page.locator('#diagnosticBundleModal')).toBeVisible();

  const saveDialog = (await getDialogs(app)).find((dialog) => dialog.title === '生成诊断包' && dialog.defaultPath);
  expect(saveDialog).toBeTruthy();
  const documentsDir = await app.evaluate(({ app: electronApp }) => electronApp.getPath('documents'));
  expect(path.dirname(saveDialog.defaultPath)).toBe(documentsDir);
  expect(path.basename(saveDialog.defaultPath)).toMatch(/^创新队诊断包-v2\.5\.0-\d{8}-\d{6}\.zip$/);
  expect(saveDialog.filters[0].extensions).toEqual(['zip']);
  expect(saveDialog.properties).toContain('showOverwriteConfirmation');

  const files = readZipEntries(zipPath);
  const names = Array.from(files.keys()).sort();
  expect(names).toEqual(
    [
      'README.txt',
      'SHA256SUMS.txt',
      'diagnostic-manifest.json',
      'logs/audit.log',
      'logs/package-bootstrap.log',
      'logs/runtime.log',
      'session.json',
      'settings-redacted.json',
      'system-info.json'
    ].sort()
  );

  const manifest = JSON.parse(textOf(files, 'diagnostic-manifest.json'));
  expect(manifest.format).toBe('cxddiagnostic');
  expect(manifest.version).toBe(1);
  expect(manifest.schemaVersion).toBe(1);
  expect(manifest.appVersion).toBe('2.5.0');
  expect(manifest.timezone).toBe('Asia/Shanghai');
  expect(manifest.trigger).toBe('settings');
  expect(manifest.errorCategory).toBe(null);
  expect(manifest.createdAt).toMatch(/\+08:00$/);
  expect(manifest.autoUpload).toBe(false);
  expect(manifest.exclusions).toEqual([
    'exam-answers',
    'exam-question-bank',
    'exam-page-dom',
    'exam-page-storage',
    'cookies',
    'credentials',
    'auto-upload'
  ]);
  expect(manifest.redaction).toMatchObject({ version: 1, applied: true });
  expect(manifest.limits).toEqual({ maxLogBytes: 5 * 1024 * 1024, logWindowHours: 24 });
  expect(manifest.bundleId).toMatch(/^[0-9a-f-]{36}$/);
  expect(manifest.logs.map((item) => item.source)).toEqual([
    'audit.log',
    'runtime.log',
    'package-bootstrap.log'
  ]);
  expect(manifest.logTruncation.byTimeWindow).toBe(true);
  expect(manifest.logTruncation.bySizeCap).toBe(false);
  expect(manifest.logTruncation.truncated).toBe(false);
  expect(manifest.logTruncation.droppedByWindowEntries).toBeGreaterThan(0);
  expect(manifest.logTruncation.capBytes).toBe(5242880);
  expect(manifest.screenshot).toMatchObject({
    requested: false,
    included: false,
    status: 'not-requested',
    capturedWindow: null,
    mayContainExamContent: true
  });
  expect(manifest.session).toEqual({ present: true, status: 'active' });
  expect(manifest.files.length).toBe(7);
  for (const item of manifest.files) {
    expect(files.has(item.path)).toBe(true);
    const actual = files.get(item.path);
    expect(item.size).toBe(actual.length);
    expect(item.sha256).toBe(examPackage.sha256Hex(actual));
  }

  const sumsText = textOf(files, 'SHA256SUMS.txt');
  const sumsMap = new Map();
  sumsText
    .split(/\r?\n/)
    .filter(Boolean)
    .forEach((line) => {
      const match = /^([a-f0-9]{64})  (.+)$/.exec(line);
      expect(match).toBeTruthy();
      sumsMap.set(match[2], match[1]);
    });
  expect(Array.from(sumsMap.keys()).sort()).toEqual(
    names.filter((name) => name !== 'SHA256SUMS.txt').sort()
  );
  for (const [entryPath, hash] of sumsMap) {
    expect(hash).toBe(examPackage.sha256Hex(files.get(entryPath)));
  }

  const systemInfo = JSON.parse(textOf(files, 'system-info.json'));
  expect(systemInfo.os.platform).toBe(process.platform);
  expect(systemInfo.app.version).toBe('2.5.0');
  expect(systemInfo.app.buildType).toBeDefined();
  expect(systemInfo.update.channel).toBe('stable');
  expect(systemInfo.network).toHaveProperty('online');
  expect(JSON.stringify(systemInfo)).not.toContain(username);
  expect(JSON.stringify(systemInfo)).not.toContain(hostname);

  const settingsRedacted = JSON.parse(textOf(files, 'settings-redacted.json'));
  expect(settingsRedacted.readStatus).toBe('ok');
  expect(settingsRedacted.settings.theme).toBe('dark');
  expect(Object.keys(settingsRedacted.settings).sort()).toEqual(
    [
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
    ].sort()
  );
  expect(settingsRedacted.counts).toEqual({ totalExams: 3, customExams: 2, builtinExams: 1 });
  expect(JSON.stringify(settingsRedacted)).not.toContain('诊断演示考试');
  expect(JSON.stringify(settingsRedacted)).not.toContain('windowBounds');

  const sessionPayload = JSON.parse(textOf(files, 'session.json'));
  expect(sessionPayload.present).toBe(true);
  expect(sessionPayload.status).toBe('active');
  expect(sessionPayload.url).toBe('https://<IP>:8443/exam');
  expect(sessionPayload.examName).toContain('<USER>');
  expect(sessionPayload.exitState).toBe('active');
  expect(sessionPayload.exitCodeHashPresent).toBe(true);
  expect(sessionPayload.exitCodeHash).toBeUndefined();
  expect(JSON.stringify(sessionPayload)).not.toContain(shellSession.hashExitCode('active'));

  const readme = textOf(files, 'README.txt');
  for (const snippet of [
    '生成时间（Asia/Shanghai）',
    '应用版本：v2.5.0',
    'SHA256SUMS.txt',
    'Get-FileHash -Algorithm SHA256',
    '不会自动上传',
    '未包含旧版 .txt 诊断信息',
    '日志已按时间保留最近记录（丢弃',
    'diagnostic-manifest.json',
    'logs/audit.log',
    'logs/package-bootstrap.log'
  ]) {
    expect(readme).toContain(snippet);
  }

  // 包内全文不得包含任何原始敏感值或答案标记
  const allText = allZipText(files);
  const zipBuffer = fs.readFileSync(zipPath);
  const zipContains = (needle) => zipBuffer.includes(Buffer.from(needle, 'utf8'));
  for (const secret of [
    'p@ss-SECRET',
    'tok-SECRET',
    'secret-token',
    'query-secret',
    'cookie-secret',
    'ANSWER_MARKER_XYZ',
    '192.168.1.10',
    '10.0.0.5',
    '2001:db8::1',
    'AA:BB:CC:DD:EE:FF',
    '\\\\fileserver\\share',
    'user:pass@',
    'token=abc',
    'expired-audit',
    '过期引导日志'
  ]) {
    expect(allText).not.toContain(secret);
    expect(zipContains(secret)).toBe(false);
  }
  expect(allText).not.toContain(homedir);
  expect(allText).not.toContain(username);
  expect(allText).not.toContain(hostname);
  for (const placeholder of ['<USER_HOME>', '<USER>', '<COMPUTERNAME>', '<IP>', '<MAC>', '<HOST>', '<REDACTED>']) {
    expect(allText).toContain(placeholder);
  }
  expect(allText).toContain('2.5.0');
  expect(allText).toContain('ERR_CONNECTION_TIMED_OUT');
  expect(systemInfo.app.chromium).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  expect(allText).toContain(systemInfo.app.chromium);

  // 不修改 data.json / session.json / 原始 session.json
  expect(fs.readFileSync(path.join(dataDir, 'data.json')).equals(dataBefore)).toBe(true);
  expect(fs.readFileSync(path.join(dataDir, 'session.json')).equals(sessionBefore)).toBe(true);
  expect(fs.existsSync(path.join(dataDir, 'session.json'))).toBe(true);
  expect(listPartFiles(dataDir)).toEqual([]);
  expect(listTempLeftovers()).toEqual(tempBefore);

  // 成功审计在快照之后写入，不出现在本次包内
  const auditLogs = readAudit();
  const exportAudit = auditLogs.filter((entry) => entry.event === 'diagnostic-bundle-export').pop();
  expect(exportAudit).toBeTruthy();
  expect(exportAudit.detail.trigger).toBe('settings');
  expect(exportAudit.detail.bytes).toBeGreaterThan(0);
  expect(exportAudit.detail.hasScreenshot).toBe(false);
  expect(exportAudit.detail.formatVersion).toBe(1);
  expect(exportAudit.detail.path).toBeUndefined();
  expect(textOf(files, 'logs/audit.log')).not.toContain('diagnostic-bundle-export');

  // 「打开所在目录」失败：文件已被移动/删除时给出提示，不调用系统文件管理器
  const callsBeforeMissing = await getShowItemCalls();
  const movedPath = `${zipPath}.moved`;
  fs.renameSync(zipPath, movedPath);
  await page.click('#btnDiagnosticOpenFolder');
  await expect(
    page.locator('.toast').filter({ hasText: '找不到诊断包文件，可能已被移动或删除' })
  ).toBeVisible();
  expect(await getShowItemCalls()).toEqual(callsBeforeMissing);
  fs.renameSync(movedPath, zipPath);

  // 系统文件管理器调用异常时同样提示手动前往保存位置
  await app.evaluate(({ shell }) => {
    shell.showItemInFolder = () => {
      throw new Error('shell unavailable');
    };
  });
  await page.click('#btnDiagnosticOpenFolder');
  await expect(
    page.locator('.toast').filter({ hasText: '无法打开所在目录，请手动前往保存位置' })
  ).toBeVisible();
  await expect(page.locator('#diagnosticBundleSuccessView')).toBeVisible();

  // 旧版 .txt 导出保持原行为与 Toast
  const txtTarget = path.join(dataDir, 'legacy-diagnostic');
  await setSavePath(app, txtTarget);
  await page.click('#btnDiagnosticSuccessClose');
  await expect(page.locator('#diagnosticBundleModal')).toBeHidden();
  await page.click('#btnExportDiagnostics');
  await expect(page.locator('.toast').filter({ hasText: '已导出诊断信息' })).toBeVisible();
  expect(fs.existsSync(`${txtTarget}.txt`)).toBe(true);
  expect(fs.readFileSync(`${txtTarget}.txt`, 'utf8')).toContain('创新队考试系统诊断信息');
});

/* =========================================================
   E2E：截图勾选、二次确认与失败
   ========================================================= */

test('截图默认不包含；勾选后需风险确认；成功附带 PNG，失败不阻断生成', async () => {
  await launch();
  await openDiagnosticModal();

  await expect(page.locator('#includeScreenshot')).not.toBeChecked();
  await page.locator('label[for="includeScreenshot"]').click();
  await expect(page.locator('#diagnosticScreenshotRisk')).toHaveAttribute('role', 'alert');
  await expect(page.locator('#diagnosticScreenshotRisk')).toHaveClass(/is-active/);
  await expect(page.locator('#btnDiagnosticSubmit')).toHaveText('生成诊断包（含截图）');

  const dialogsBefore = (await getDialogs(app)).length;
  await page.click('#btnDiagnosticSubmit');
  await expect(page.locator('#diagnosticRiskView')).toBeVisible();
  await expect(page.locator('#diagnosticBundleTitle')).toHaveText('截图风险确认');
  await expect(page.locator('#diagnosticRiskView')).toContainText('截图可能包含题目、答案或个人信息');
  await expect(page.locator('#diagnosticRiskView')).toContainText('只截取当前窗口');
  await page.click('#btnDiagnosticRiskCancel');
  await expect(page.locator('#diagnosticBundleFormView')).toBeVisible();
  await expect(page.locator('#includeScreenshot')).not.toBeChecked();
  await expect(page.locator('#btnDiagnosticSubmit')).toHaveText('生成诊断包');
  expect((await getDialogs(app)).length).toBe(dialogsBefore);

  // 风险确认后附带截图生成
  await page.locator('label[for="includeScreenshot"]').click();
  const target = path.join(dataDir, 'with-shot');
  await setSavePath(app, target);
  await page.click('#btnDiagnosticSubmit');
  await expect(page.locator('#diagnosticRiskView')).toBeVisible();
  await page.click('#btnDiagnosticRiskConfirm');
  await expect(page.locator('#diagnosticBundleSuccessView')).toBeVisible({ timeout: 20 * 1000 });
  await expect(page.locator('#diagnosticBundleSuccessView')).toContainText('已包含当前应用窗口截图');

  const files = readZipEntries(`${target}.zip`);
  expect(files.has('screenshots/screenshot.png')).toBe(true);
  const png = files.get('screenshots/screenshot.png');
  expect(png.length).toBeGreaterThan(8);
  expect(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
  const manifest = JSON.parse(textOf(files, 'diagnostic-manifest.json'));
  expect(manifest.screenshot.status).toBe('captured');
  expect(manifest.screenshot.included).toBe(true);
  expect(manifest.screenshot.requested).toBe(true);
  expect(manifest.screenshot.capturedWindow).toBe('home');
  expect(manifest.screenshot.format).toBe('png');
  expect(manifest.screenshot.width).toBeGreaterThan(0);
  expect(manifest.screenshot.height).toBeGreaterThan(0);
  expect(manifest.screenshot.size).toBe(png.length);
  expect(manifest.screenshot.sha256).toBe(examPackage.sha256Hex(png));
  expect(manifest.screenshot.mayContainExamContent).toBe(true);
  expect(manifest.screenshot.disclaimer).toContain('截图可能包含题目、答案或个人信息');
  expect(manifest.screenshot.errorCode).toBe(null);
  expect(textOf(files, 'SHA256SUMS.txt')).toContain(`  screenshots/screenshot.png`);
  const readme = textOf(files, 'README.txt');
  expect(readme).toContain('已附带截图');
  expect(readme).toContain('未做内容擦除或脱敏');
  const shotEntry = manifest.files.find((item) => item.path === 'screenshots/screenshot.png');
  expect(shotEntry).toMatchObject({
    size: png.length,
    sha256: examPackage.sha256Hex(png),
    required: false,
    present: true
  });

  // 截图失败不阻断生成，写清单标记与成功态警告
  await page.click('#btnDiagnosticSuccessClose');
  await app.evaluate(() => {
    process.env.EXAM_DIAGNOSTIC_TEST_FAIL = 'screenshot';
  });
  await openDiagnosticModal();
  await page.locator('label[for="includeScreenshot"]').click();
  const failedTarget = path.join(dataDir, 'shot-failed');
  await setSavePath(app, failedTarget);
  await page.click('#btnDiagnosticSubmit');
  await page.click('#btnDiagnosticRiskConfirm');
  await expect(page.locator('#diagnosticBundleSuccessView')).toBeVisible({ timeout: 20 * 1000 });
  await expect(page.locator('#diagnosticSuccessWarning')).toContainText('截图获取失败，诊断包未包含截图');
  const failedFiles = readZipEntries(`${failedTarget}.zip`);
  expect(failedFiles.has('screenshots/screenshot.png')).toBe(false);
  const failedManifest = JSON.parse(textOf(failedFiles, 'diagnostic-manifest.json'));
  expect(failedManifest.screenshot.status).toBe('capture-failed');
  expect(failedManifest.screenshot.included).toBe(false);
  expect(failedManifest.screenshot.requested).toBe(true);
  expect(failedManifest.screenshot.errorCode).toBeTruthy();
  expect(textOf(failedFiles, 'README.txt')).toContain('截图获取失败');
});

/* =========================================================
   E2E：超 5 MB 日志截断
   ========================================================= */

test('超过 5 MB 的最新日志被保留并在清单、README 与成功态明确标记', async () => {
  await launch();
  const now = Date.now();
  const auditPath = path.join(dataDir, 'logs', 'audit.log');
  fs.mkdirSync(path.dirname(auditPath), { recursive: true });
  const pad = 'y'.repeat(900);
  const lines = [JSON.stringify({ time: now - 25 * 3600 * 1000, event: 'expired-entry', detail: {} })];
  const base = now - 20 * 3600 * 1000;
  for (let i = 0; i < 5600; i += 1) {
    lines.push(JSON.stringify({ time: base + i * 1000, event: `bulk-${i}`, detail: { pad } }));
  }
  fs.writeFileSync(auditPath, lines.join('\n') + '\n', 'utf8');

  await openDiagnosticModal();
  const target = path.join(dataDir, 'truncated-output');
  await setSavePath(app, target);
  await page.click('#btnDiagnosticSubmit');
  await expect(page.locator('#diagnosticBundleSuccessView')).toBeVisible({ timeout: 30 * 1000 });
  await expect(page.locator('#diagnosticSuccessWarning')).toContainText('日志已按时间保留最近记录（丢弃');
  await expect(page.locator('#diagnosticSuccessWarning')).toContainText('diagnostic-manifest.json');
  await expect(page.locator('.toast').filter({ hasText: '已生成诊断包：' })).toBeVisible();

  const files = readZipEntries(`${target}.zip`);
  const auditSize = files.get('logs/audit.log').length;
  const runtimeSize = files.get('logs/runtime.log').length;
  expect(auditSize + runtimeSize).toBeLessThanOrEqual(5 * 1024 * 1024);
  const auditText = textOf(files, 'logs/audit.log');
  expect(auditText).toContain('"event":"bulk-5599"');
  expect(auditText).not.toContain('"event":"bulk-0"');
  expect(auditText).not.toContain('expired-entry');

  const manifest = JSON.parse(textOf(files, 'diagnostic-manifest.json'));
  expect(manifest.logTruncation.bySizeCap).toBe(true);
  expect(manifest.logTruncation.truncated).toBe(true);
  expect(manifest.logTruncation.droppedBySizeCapEntries).toBeGreaterThan(0);
  expect(manifest.logTruncation.byTimeWindow).toBe(true);
  const auditManifest = manifest.logs.find((item) => item.source === 'audit.log');
  expect(auditManifest.truncated).toBe(true);
  expect(auditManifest.droppedBySizeCapEntries).toBeGreaterThan(0);
  expect(auditManifest.includedBytes).toBe(auditSize);
  expect(auditManifest.oldestIncludedAt).toMatch(/\+08:00$/);
  expect(auditManifest.newestDroppedAt).toMatch(/\+08:00$/);
  expect(manifest.files.find((item) => item.path === 'logs/audit.log').size).toBe(auditSize);
  const readme = textOf(files, 'README.txt');
  expect(readme).toContain('日志已按时间保留最近记录（丢弃');
  expect(readme).toContain('按 5 MB 上限截断');
  const auditLines = auditText.split(/\r?\n/).filter(Boolean);
  expect(auditLines.length).toBe(auditManifest.includedEntries);
  auditLines.forEach((line) => {
    expect(() => JSON.parse(line)).not.toThrow();
  });
});

/* =========================================================
   E2E：取消、保存框取消与原子失败清理
   ========================================================= */

test('生成中取消、保存框取消与各类失败均原子清理且不破坏已有目标文件', async () => {
  await launch();
  await openDiagnosticModal();
  const tempBefore = listTempLeftovers();

  // 生成中取消
  await app.evaluate(() => {
    process.env.EXAM_DIAGNOSTIC_TEST_DELAY_MS = '900';
  });
  const cancelTarget = path.join(dataDir, 'cancel-output');
  await setSavePath(app, cancelTarget);
  await page.click('#btnDiagnosticSubmit');
  await expect(page.locator('#diagnosticBundleProgressView')).toBeVisible();
  await expect(page.locator('#diagnosticProgress')).toHaveAttribute('role', 'progressbar');
  await page.click('#btnDiagnosticAbort');
  await expect(page.locator('.toast').filter({ hasText: '已取消生成诊断包' })).toBeVisible();
  await expect(page.locator('#diagnosticBundleFormView')).toBeVisible();
  expect(fs.existsSync(`${cancelTarget}.zip`)).toBe(false);
  expect(listPartFiles(dataDir)).toEqual([]);
  expect(listTempLeftovers()).toEqual(tempBefore);
  await app.evaluate(() => {
    process.env.EXAM_DIAGNOSTIC_TEST_DELAY_MS = '0';
  });

  // 保存对话框取消：返回表单且不生成文件
  await setSavePath(app, '');
  await page.click('#btnDiagnosticSubmit');
  await expect(page.locator('#diagnosticBundleFormView')).toBeVisible();
  await expect(page.locator('#diagnosticBundleProgressView')).toBeHidden();

  // 失败矩阵：已有目标文件必须保持不变，临时目录与 .part 全部清理
  const target = path.join(dataDir, 'atomic-output.zip');
  fs.writeFileSync(target, 'EXISTING-TARGET-SENTINEL', 'utf8');
  await setSavePath(app, target);
  const cases = [
    ['enospc', '磁盘空间不足'],
    ['eacces', '保存诊断包失败，请检查保存位置权限或安全软件后重试'],
    ['verify', '诊断包生成校验失败，已清理临时文件'],
    ['tempdir', '无法创建临时目录，请检查磁盘或安全软件后重试'],
    ['zipwrite', '诊断包生成失败，请重试'],
    ['rename', '保存诊断包失败，请检查保存位置权限或安全软件后重试']
  ];

  for (let i = 0; i < cases.length; i += 1) {
    const [mode, expectedText] = cases[i];
    await app.evaluate((_, value) => {
      process.env.EXAM_DIAGNOSTIC_TEST_FAIL = value;
    }, mode);
    if (i > 0) {
      await page.click('#btnDiagnosticFailureRetry');
      await expect(page.locator('#diagnosticBundleFormView')).toBeVisible();
      await expect(page.locator('#includeScreenshot')).not.toBeChecked();
    }
    await page.click('#btnDiagnosticSubmit');
    await expect(page.locator('#diagnosticBundleFailureView')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#diagnosticFailureMessage')).toContainText(expectedText);
    expect(fs.readFileSync(target, 'utf8')).toBe('EXISTING-TARGET-SENTINEL');
    expect(listPartFiles(dataDir)).toEqual([]);
    expect(listTempLeftovers()).toEqual(tempBefore);
  }

  // 清除故障注入后重试成功并覆盖目标文件
  await app.evaluate(() => {
    process.env.EXAM_DIAGNOSTIC_TEST_FAIL = '';
  });
  await page.click('#btnDiagnosticFailureRetry');
  await expect(page.locator('#diagnosticBundleFormView')).toBeVisible();
  await page.click('#btnDiagnosticSubmit');
  await expect(page.locator('#diagnosticBundleSuccessView')).toBeVisible({ timeout: 20 * 1000 });
  expect(fs.readFileSync(target).subarray(0, 2).toString('utf8')).toBe('PK');
  const files = readZipEntries(target);
  expect(files.has('diagnostic-manifest.json')).toBe(true);
});

test('并发触发只启动一个诊断包任务，其余返回任务进行中提示', async () => {
  await launch();
  const tempBefore = listTempLeftovers();
  await app.evaluate(() => {
    process.env.EXAM_DIAGNOSTIC_TEST_DELAY_MS = '500';
  });
  try {
    const target = path.join(dataDir, 'concurrent-output');
    await setSavePath(app, target);
    const results = await page.evaluate(() =>
      Promise.all([
        window.homeAPI.generateDiagnosticBundle({ trigger: 'settings', includeScreenshot: false }),
        window.homeAPI.generateDiagnosticBundle({ trigger: 'settings', includeScreenshot: false })
      ])
    );
    expect(results.filter((item) => item && item.ok).length).toBe(1);
    expect(
      results.some((item) => item && !item.ok && item.error === '已有诊断包任务正在进行，请稍候')
    ).toBe(true);
    expect(listTempLeftovers()).toEqual(tempBefore);
    expect(listPartFiles(dataDir)).toEqual([]);
  } finally {
    await app.evaluate(() => {
      process.env.EXAM_DIAGNOSTIC_TEST_DELAY_MS = '0';
    });
  }
});

/* =========================================================
   E2E：只读与部分数据损坏
   ========================================================= */

test('设置/会话损坏与日志不可读仍生成并在清单标记，不改动源文件', async () => {
  await launch();
  await openDiagnosticModal();
  // 等设置页 lastView 异步保存完成后再写入损坏数据，避免界面自身写回覆盖测试夹具
  await expect.poll(() => readData(dataDir).lastView).toBe('settings');
  await page.waitForTimeout(150);
  const dataPath = path.join(dataDir, 'data.json');
  const sessionPath = path.join(dataDir, 'session.json');
  const runtimePath = path.join(dataDir, 'logs', 'runtime.log');
  const corruptData = '{"version":1,"theme":';
  const corruptSession = 'not-a-json-session';
  fs.writeFileSync(dataPath, corruptData, 'utf8');
  fs.writeFileSync(sessionPath, corruptSession, 'utf8');
  try {
    fs.unlinkSync(runtimePath);
  } catch (err) {
    // 文件可能不存在
  }
  fs.mkdirSync(runtimePath, { recursive: true });
  const beforeFiles = fs.readdirSync(dataDir).sort();

  const target = path.join(dataDir, 'partial-output');
  await setSavePath(app, target);
  await page.click('#btnDiagnosticSubmit');
  await expect(page.locator('#diagnosticBundleSuccessView')).toBeVisible({ timeout: 20 * 1000 });
  const warning = page.locator('#diagnosticSuccessWarning');
  await expect(warning).toContainText('部分日志无法读取，已在清单中标记');
  await expect(warning).toContainText('部分本地配置无法读取，已在清单中标记');

  expect(fs.readFileSync(dataPath, 'utf8')).toBe(corruptData);
  expect(fs.readFileSync(sessionPath, 'utf8')).toBe(corruptSession);
  expect(fs.statSync(runtimePath).isDirectory()).toBe(true);
  expect(fs.existsSync(sessionPath)).toBe(true);
  expect(fs.readdirSync(dataDir).filter((name) => name.includes('.bak-'))).toEqual([]);

  const files = readZipEntries(`${target}.zip`);
  const settings = JSON.parse(textOf(files, 'settings-redacted.json'));
  expect(settings.readStatus).toBe('corrupt');
  expect(settings.settings).toBe(null);
  const sessionPayload = JSON.parse(textOf(files, 'session.json'));
  expect(sessionPayload.present).toBe(true);
  expect(sessionPayload.status).toBe('corrupt');
  const manifest = JSON.parse(textOf(files, 'diagnostic-manifest.json'));
  expect(manifest.session).toEqual({ present: true, status: 'corrupt' });
  const runtimeManifest = manifest.logs.find((item) => item.source === 'runtime.log');
  expect(runtimeManifest.present).toBe(true);
  expect(runtimeManifest.readStatus).toBe('unreadable');
  expect(runtimeManifest.errorCode).toBeTruthy();
  expect(files.get('logs/runtime.log').length).toBe(0);
  const readme = textOf(files, 'README.txt');
  expect(readme).toContain('部分日志无法读取');
  expect(readme).toContain('部分本地配置无法读取');
  expect(beforeFiles).toContain('data.json');
});

test('启动时清理超过 24 小时的 cxd-diagnostic-* 临时目录且不误删其他目录', async () => {
  const stamp = crypto.randomUUID().slice(0, 8);
  const oldDir = path.join(os.tmpdir(), `cxd-diagnostic-old-${stamp}`);
  const newDir = path.join(os.tmpdir(), `cxd-diagnostic-new-${stamp}`);
  const otherDir = path.join(os.tmpdir(), `cxd-other-old-${stamp}`);
  const twoDaysAgo = new Date(Date.now() - 48 * 3600 * 1000);
  for (const dir of [oldDir, newDir, otherDir]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'marker.txt'), 'x', 'utf8');
  }
  fs.utimesSync(oldDir, twoDaysAgo, twoDaysAgo);
  fs.utimesSync(otherDir, twoDaysAgo, twoDaysAgo);
  try {
    await launch();
    await expect.poll(() => fs.existsSync(oldDir)).toBe(false);
    expect(fs.existsSync(newDir)).toBe(true);
    expect(fs.existsSync(otherDir)).toBe(true);
  } finally {
    for (const dir of [oldDir, newDir, otherDir]) {
      removeDir(dir);
    }
  }
});

/* =========================================================
   E2E：错误对话框入口与去重
   ========================================================= */

test('可反馈错误对话框增加「生成诊断包…」入口且同一错误签名 10 分钟内不重复打开', async () => {
  await launch();
  const missingConfig = path.join(dataDir, 'not-exists.cxdkh');
  await setOpenPath(app, missingConfig);

  await pushMessageResponses(app, [1]);
  await page.evaluate(() => window.homeAPI.importExam());
  await expect
    .poll(async () => (await getDialogs(app)).some((dialog) => dialog.message === '无法导入考试配置'))
    .toBe(true);
  const firstDialog = (await getDialogs(app)).find((dialog) => dialog.message === '无法导入考试配置');
  expect(firstDialog.buttons).toEqual(['确定', '生成诊断包…']);
  expect(firstDialog.defaultId).toBe(0);
  await expect(page.locator('#diagnosticBundleModal')).toBeVisible();
  await expect(page.locator('#diagnosticBundleTitle')).toHaveText('生成诊断包');
  const errorTarget = path.join(dataDir, 'error-trigger-output');
  await setSavePath(app, errorTarget);
  await page.click('#btnDiagnosticSubmit');
  await expect(page.locator('#diagnosticBundleSuccessView')).toBeVisible({ timeout: 20 * 1000 });
  const errorFiles = readZipEntries(`${errorTarget}.zip`);
  const errorManifest = JSON.parse(textOf(errorFiles, 'diagnostic-manifest.json'));
  expect(errorManifest.trigger).toBe('home-error');
  expect(errorManifest.errorCategory).toBe('config-import');
  await page.click('#btnDiagnosticSuccessClose');
  await expect(page.locator('#diagnosticBundleModal')).toBeHidden();

  const dialogCountBefore = (await getDialogs(app)).length;
  await pushMessageResponses(app, [1]);
  await page.evaluate(() => window.homeAPI.importExam());
  await expect
    .poll(async () => (await getDialogs(app)).length)
    .toBeGreaterThan(dialogCountBefore);
  await expect
    .poll(async () => (await getDialogs(app)).filter((dialog) => dialog.message === '无法导入考试配置').length)
    .toBe(2);
  await page.waitForTimeout(300);
  // 同一错误签名 10 分钟内不重复打开诊断包模态框
  await expect(page.locator('#diagnosticBundleModal')).toBeHidden();
});

/* =========================================================
   E2E：崩溃与异常退出提示
   ========================================================= */

function writeRunState(dir, state) {
  fs.writeFileSync(path.join(dir, 'run-state.json'), JSON.stringify(state, null, 2), 'utf8');
}

test('主进程异常退出：下次启动提示一次，选择忽略后正常退出不再提示', async () => {
  dataDir = createTempDataDir();
  writeRunState(dataDir, {
    version: 1,
    runId: 'run-old-ignore',
    appVersion: '2.4.0',
    startedAt: Date.now() - 5000,
    cleanExit: false,
    ready: true,
    shortRunStreak: 0
  });
  await launch({ dataDir, messageResponses: [1] });
  await expect
    .poll(async () => (await getDialogs(app)).some((dialog) => dialog.title === '检测到上次运行异常退出'))
    .toBe(true);
  const prompt = (await getDialogs(app)).find((dialog) => dialog.title === '检测到上次运行异常退出');
  expect(prompt.message).toBe('上次运行未正常结束。是否生成诊断包反馈给组织者？');
  expect(prompt.detail).toContain('生成前会展示收集范围与隐私说明');
  expect(prompt.buttons).toEqual(['生成诊断包…', '忽略']);
  expect(prompt.defaultId).toBe(1);
  expect(prompt.cancelId).toBe(1);

  const diagState = JSON.parse(fs.readFileSync(path.join(dataDir, 'diagnostic-state.json'), 'utf8'));
  expect(diagState.pendingCrash).toBe(null);
  expect(diagState.lastPromptedRunId).toBe('run-old-ignore');

  // 正常退出后再次启动不提示
  await relaunch({ dataDir });
  await page.waitForTimeout(600);
  expect((await getDialogs(app)).some((dialog) => dialog.title === '检测到上次运行异常退出')).toBe(false);
  const currentRunState = JSON.parse(fs.readFileSync(path.join(dataDir, 'run-state.json'), 'utf8'));
  expect(currentRunState.runId).not.toBe('run-old-ignore');
  expect(currentRunState.cleanExit).toBe(false);
  // 正常关闭后 run-state.json 标记 cleanExit
  await closeApp(app);
  app = null;
  const closedRunState = JSON.parse(fs.readFileSync(path.join(dataDir, 'run-state.json'), 'utf8'));
  expect(closedRunState.cleanExit).toBe(true);
});

test('主进程异常退出选择「生成诊断包…」打开隐私说明模态框；同一 runId 不重复提示', async () => {
  dataDir = createTempDataDir();
  writeRunState(dataDir, {
    version: 1,
    runId: 'run-old-generate',
    appVersion: '2.4.0',
    startedAt: Date.now() - 5000,
    cleanExit: false,
    ready: true,
    shortRunStreak: 0
  });
  await launch({ dataDir, messageResponses: [0] });
  await expect(page.locator('#diagnosticBundleModal')).toBeVisible();
  await expect(page.locator('#diagnosticBundleTitle')).toHaveText('生成诊断包');
  await page.click('#btnDiagnosticCancel');
  await expect(page.locator('#diagnosticBundleModal')).toBeHidden();
  const diagState = JSON.parse(fs.readFileSync(path.join(dataDir, 'diagnostic-state.json'), 'utf8'));
  expect(diagState.lastPromptedRunId).toBe('run-old-generate');
  expect(diagState.pendingCrash).toBe(null);

  // 即使同一 runId 再次被记录为异常退出，也不重复提示
  await closeApp(app);
  app = null;
  writeRunState(dataDir, {
    version: 1,
    runId: 'run-old-generate',
    appVersion: '2.4.0',
    startedAt: Date.now() - 4000,
    cleanExit: false,
    ready: true,
    shortRunStreak: 0
  });
  await launch({ dataDir });
  await page.waitForTimeout(600);
  expect((await getDialogs(app)).some((dialog) => dialog.title === '检测到上次运行异常退出')).toBe(false);
});

test('连续 3 次 10 秒内异常退出触发崩溃循环保护：不弹原生框，仅主界面提示条与运行日志', async () => {
  dataDir = createTempDataDir();
  writeRunState(dataDir, {
    version: 1,
    runId: 'run-loop-3',
    appVersion: '2.4.0',
    startedAt: Date.now() - 1000,
    cleanExit: false,
    ready: false,
    shortRunStreak: 2
  });
  await launch({ dataDir });
  await expect(page.locator('#diagnosticNotice')).toBeVisible();
  await expect(page.locator('#diagnosticNotice')).toContainText('检测到上次运行异常退出');
  expect((await getDialogs(app)).some((dialog) => dialog.title === '检测到上次运行异常退出')).toBe(false);
  await expect.poll(() => readRuntimeLog()).toContain('diagnostic-crash-loop-suppressed');
  await page.click('#btnDiagnosticNoticeIgnore');
  await expect(page.locator('#diagnosticNotice')).toBeHidden();
});

test('存在 24 小时内可重开考试：自动重开优先不弹框，考试结束后再提示一次', async () => {
  server = await startLocalServer('<html><body><div id="app">恢复考试页面</div></body></html>');
  dataDir = createTempDataDir();
  seedData(dataDir, {
    skipExamConfirm: true,
    exitExamAction: 'home',
    notifications: { examExit: false },
    exams: [{ id: 'resume-exam', name: '恢复考试', url: server.url, icon: '', createdAt: 100 }]
  });
  const now = Date.now();
  fs.writeFileSync(
    path.join(dataDir, 'session.json'),
    JSON.stringify({
      version: 1,
      examId: 'resume-exam',
      url: server.url,
      name: '恢复考试',
      startedAt: now - 60 * 1000,
      updatedAt: now - 1000,
      exitCodeHash: shellSession.hashExitCode('active')
    }),
    'utf8'
  );
  writeRunState(dataDir, {
    version: 1,
    runId: 'run-resume-old',
    appVersion: '2.4.0',
    startedAt: now - 5000,
    cleanExit: false,
    ready: true,
    shortRunStreak: 0
  });

  await launch({ dataDir });
  await expect
    .poll(async () => (await windowStates(app)).filter((state) => state.url.startsWith('http://')).length)
    .toBe(1);
  await page.waitForTimeout(700);
  // 自动重开考试期间不弹异常退出提示框
  expect((await getDialogs(app)).some((dialog) => dialog.title === '检测到上次运行异常退出')).toBe(false);
  // 主界面保持隐藏（自动重开优先）
  const homeState = (await windowStates(app)).find((state) => state.url.includes('home.html'));
  expect(homeState.visible).toBe(false);

  // 退出考试回到主界面后提示一次，选择忽略
  await pushMessageResponses(app, [0, 1]);
  await emitExamInput(app, {
    key: 'q',
    code: 'KeyQ',
    control: true,
    alt: true,
    shift: true,
    forceFocus: true
  });
  await expect
    .poll(async () => (await windowStates(app)).filter((state) => state.url.startsWith('http://')).length)
    .toBe(0);
  await expect
    .poll(async () => (await getDialogs(app)).some((dialog) => dialog.title === '检测到上次运行异常退出'))
    .toBe(true);

  await relaunch({ dataDir });
  await page.waitForTimeout(600);
  expect((await getDialogs(app)).some((dialog) => dialog.title === '检测到上次运行异常退出')).toBe(false);
  expect((await windowStates(app)).filter((state) => state.url.startsWith('http://')).length).toBe(0);
});

test('考试页面渲染进程崩溃自动恢复不打断，退出考试后主界面一次性提示条并可生成诊断包', async () => {
  server = await startLocalServer('<html><body><div id="app">崩溃恢复页面</div></body></html>');
  await launch({
    seed: {
      skipExamConfirm: true,
      exitExamAction: 'home',
      notifications: { examExit: false },
      exams: [{ id: 'crash-exam', name: '崩溃恢复考试', url: server.url, icon: '', createdAt: 100 }]
    }
  });
  await startExamDirect('crash-exam');
  await expect.poll(() => server.getRequests()).toBeGreaterThan(0);
  await page.waitForTimeout(300);
  const beforeRequests = server.getRequests();
  await expect(page.locator('#diagnosticNotice')).toBeHidden();
  await forceCrashExamRenderer();
  await expect.poll(() => server.getRequests(), { timeout: 20 * 1000 }).toBeGreaterThan(beforeRequests);
  await expect
    .poll(() => readAudit().some((entry) => entry.event === 'exam-crash-recovered'))
    .toBe(true);
  expect((await getDialogs(app)).some((dialog) => dialog.message === '考试页面多次异常退出')).toBe(false);

  await exitExamByEmergencyConfirm();
  await expect
    .poll(async () => (await windowStates(app)).filter((state) => state.url.startsWith('http://')).length)
    .toBe(0);
  await expect(page.locator('#diagnosticNotice')).toBeVisible({ timeout: 10 * 1000 });
  await expect(page.locator('#diagnosticNotice')).toContainText('检测到考试页面曾异常退出（本次会话 1 次，原因：crashed）');
  await expect(page.locator('#btnDiagnosticNoticeGenerate')).toBeVisible();
  await expect(page.locator('#btnDiagnosticNoticeIgnore')).toBeVisible();

  const target = path.join(dataDir, 'renderer-crash-output');
  await setSavePath(app, target);
  await page.click('#btnDiagnosticNoticeGenerate');
  await expect(page.locator('#diagnosticBundleModal')).toBeVisible();
  await page.click('#btnDiagnosticSubmit');
  await expect(page.locator('#diagnosticBundleSuccessView')).toBeVisible({ timeout: 20 * 1000 });
  const files = readZipEntries(`${target}.zip`);
  const manifest = JSON.parse(textOf(files, 'diagnostic-manifest.json'));
  expect(manifest.trigger).toBe('renderer-crash-prompt');
  const audit = readAudit();
  const exportAudit = audit.filter((entry) => entry.event === 'diagnostic-bundle-export').pop();
  expect(exportAudit.detail.trigger).toBe('renderer-crash-prompt');
});

test('考试页面连续异常 >2 次对话框含原生诊断入口，生成后返回原对话框并可退出', async () => {
  server = await startLocalServer('<html><body><div id="app">连续崩溃页面</div></body></html>');
  await launch({
    seed: {
      skipExamConfirm: true,
      exitExamAction: 'home',
      notifications: { examExit: false },
      exams: [{ id: 'multi-crash', name: '连续崩溃考试', url: server.url, icon: '', createdAt: 100 }]
    }
  });
  const target = path.join(dataDir, 'exam-crash-output');
  await setSavePath(app, target);
  // 连续崩溃框选「生成诊断包…」→ 隐私确认「不含截图」→ 成功结果「确定」→ 返回连续崩溃框并「退出考试」
  await pushMessageResponses(app, [1, 0, 0, 2]);
  await startExamDirect('multi-crash');
  await expect.poll(() => server.getRequests()).toBeGreaterThan(0);
  await page.waitForTimeout(300);

  for (let i = 1; i <= 3; i += 1) {
    const beforeRequests = server.getRequests();
    await forceCrashExamRenderer();
    await expect
      .poll(() => readAudit().filter((entry) => entry.event === 'exam-crash').length, { timeout: 20 * 1000 })
      .toBeGreaterThanOrEqual(i);
    if (i < 3) {
      await expect
        .poll(() => server.getRequests(), { timeout: 20 * 1000 })
        .toBeGreaterThan(beforeRequests);
      await page.waitForTimeout(500);
    }
  }

  await expect
    .poll(async () => (await getDialogs(app)).some((dialog) => dialog.message === '考试页面多次异常退出'), { timeout: 20 * 1000 })
    .toBe(true);
  const crashDialog = (await getDialogs(app)).find((dialog) => dialog.message === '考试页面多次异常退出');
  expect(crashDialog.buttons).toEqual(['重新加载', '生成诊断包…', '退出考试']);
  expect(crashDialog.defaultId).toBe(0);
  expect(crashDialog.cancelId).toBe(2);

  await expect
    .poll(async () => (await getDialogs(app)).some((dialog) => dialog.title === '生成诊断包' && dialog.message === '是否生成诊断包并保存到本地？'))
    .toBe(true);
  const privacyDialog = (await getDialogs(app)).find(
    (dialog) => dialog.title === '生成诊断包' && dialog.message === '是否生成诊断包并保存到本地？'
  );
  expect(privacyDialog.buttons).toEqual(['生成诊断包（不含截图）', '附带截图并生成…', '取消']);
  expect(privacyDialog.defaultId).toBe(2);
  expect(privacyDialog.cancelId).toBe(2);

  await expect
    .poll(async () => (await getDialogs(app)).some((dialog) => typeof dialog.message === 'string' && dialog.message.startsWith('诊断包已生成：')))
    .toBe(true);
  await expect.poll(() => fs.existsSync(`${target}.zip`)).toBe(true);
  await expect
    .poll(async () => (await getDialogs(app)).filter((dialog) => dialog.message === '考试页面多次异常退出').length)
    .toBe(2);
  await expect
    .poll(async () => (await windowStates(app)).filter((state) => state.url.startsWith('http://')).length)
    .toBe(0);

  const files = readZipEntries(`${target}.zip`);
  const manifest = JSON.parse(textOf(files, 'diagnostic-manifest.json'));
  expect(manifest.trigger).toBe('exam-crash');
  expect(manifest.screenshot.status).toBe('not-requested');
  // 直接退出考试后不再追加主界面提示
  await page.waitForTimeout(400);
  expect((await windowStates(app)).some((state) => state.url.includes('home.html') && state.visible)).toBe(true);
  const noticeVisible = await page.locator('#diagnosticNotice').isVisible();
  expect(noticeVisible).toBe(false);
});

test('网页加载失败对话框含原生诊断入口，取消后返回原对话框并退出', async () => {
  const closedUrl = await getClosedPortUrl();
  await launch({
    seed: {
      skipExamConfirm: true,
      exitExamAction: 'home',
      notifications: { examExit: false },
      exams: [{ id: 'load-fail', name: '加载失败考试', url: closedUrl, icon: '', createdAt: 100 }]
    }
  });
  // 选择生成 → 隐私确认取消 → 返回加载失败框 → 退出考试
  await pushMessageResponses(app, [1, 2, 2]);
  await page.evaluate((id) => window.homeAPI.startExam(id), 'load-fail');
  await expect
    .poll(async () => (await getDialogs(app)).some((dialog) => dialog.message === '网页加载失败'), { timeout: 20 * 1000 })
    .toBe(true);
  const loadDialog = (await getDialogs(app)).find((dialog) => dialog.message === '网页加载失败');
  expect(loadDialog.buttons).toEqual(['重试', '生成诊断包…', '退出考试']);
  expect(loadDialog.defaultId).toBe(0);
  expect(loadDialog.cancelId).toBe(2);
  await expect
    .poll(async () => (await getDialogs(app)).some((dialog) => dialog.title === '生成诊断包' && dialog.message === '是否生成诊断包并保存到本地？'))
    .toBe(true);
  const privacyDialog = (await getDialogs(app)).find(
    (dialog) => dialog.title === '生成诊断包' && dialog.message === '是否生成诊断包并保存到本地？'
  );
  expect(privacyDialog.defaultId).toBe(2);
  expect(privacyDialog.cancelId).toBe(2);
  await expect
    .poll(async () => (await getDialogs(app)).filter((dialog) => dialog.message === '网页加载失败').length)
    .toBe(2);
  await expect
    .poll(async () => (await windowStates(app)).filter((state) => state.url.startsWith('http://')).length)
    .toBe(0);
  expect(listPartFiles(dataDir)).toEqual([]);
});

test('主界面渲染进程崩溃记录 home-crash 并最多自动重载一次后显示一次性提示条', async () => {
  await launch();
  await app.evaluate(({ BrowserWindow }) => {
    const home = BrowserWindow.getAllWindows().find((win) => {
      if (win.isDestroyed()) return false;
      return win.webContents && !win.webContents.isDestroyed() && win.webContents.getURL().includes('home.html');
    });
    if (home) {
      home.webContents.forcefullyCrashRenderer();
    }
  });
  await expect
    .poll(() => readAudit().some((entry) => entry.event === 'home-crash' && entry.detail.recovered === true), { timeout: 20 * 1000 })
    .toBe(true);
  // 渲染进程崩溃后 Playwright 旧 page 句柄不可用，通过主进程读取主界面 DOM 验证提示条
  const readNotice = () =>
    app.evaluate(({ BrowserWindow }) => {
      const home = BrowserWindow.getAllWindows().find(
        (win) => !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed() && win.webContents.getURL().includes('home.html')
      );
      if (!home) return null;
      return home.webContents.executeJavaScript(
        '(() => { const el = document.getElementById("diagnosticNotice"); return el ? { hidden: el.hidden, text: el.innerText } : null; })()'
      );
    });
  await expect
    .poll(async () => {
      const notice = await readNotice();
      return Boolean(notice && notice.hidden === false && notice.text.includes('检测到主界面异常退出'));
    }, { timeout: 15 * 1000 })
    .toBe(true);
  await app.evaluate(({ BrowserWindow }) => {
    const home = BrowserWindow.getAllWindows().find(
      (win) => !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed() && win.webContents.getURL().includes('home.html')
    );
    return home.webContents.executeJavaScript('document.getElementById("btnDiagnosticNoticeIgnore").click()');
  });
  await expect
    .poll(async () => {
      const notice = await readNotice();
      return Boolean(notice && notice.hidden === true);
    })
    .toBe(true);
  const crashEvents = readAudit().filter((entry) => entry.event === 'home-crash');
  expect(crashEvents.length).toBe(1);
});
