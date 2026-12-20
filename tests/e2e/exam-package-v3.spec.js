'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { test, expect } = require('@playwright/test');

const {
  createTempDataDir,
  removeDir,
  readData,
  launchApp,
  closeApp,
  pushMessageResponses,
  getDialogs,
  windowStates,
  setSavePath,
  startExam,
  emitExamInput
} = require('./helpers/app');
const {
  writePackageZip,
  readAuditLogs
} = require('./helpers/package');

const store = require('../../store');
const examPackage = require('../../exam-package');
const timeWindow = require('../../time-window');
const diagnosticBundle = require('../../diagnostic-bundle');
const practiceStore = require('../../practice-store');
const shellSession = require('../../session');

/* =========================================================
   数据层工具
   ========================================================= */

function seedData(dir, seed) {
  fs.writeFileSync(
    path.join(dir, 'data.json'),
    JSON.stringify(
      {
        version: 1,
        theme: 'light',
        accentColor: 'blue',
        autoBackup: false,
        closeBehavior: 'tray',
        skipExamConfirm: true,
        ...seed
      },
      null,
      2
    ),
    'utf8'
  );
}

function withTempData(seed, fn) {
  const dir = createTempDataDir();
  seedData(dir, seed);
  const previous = process.env.EXAM_DATA_DIR;
  process.env.EXAM_DATA_DIR = dir;
  try {
    return fn(dir);
  } finally {
    if (previous === undefined) delete process.env.EXAM_DATA_DIR;
    else process.env.EXAM_DATA_DIR = previous;
    removeDir(dir);
  }
}

function buildSchema3Payload(options = {}) {
  const appVersion = options.appVersion || '2.5.0';
  const exams = options.exams || [
    { name: '第一考场', url: 'https://exam1.example.com/' },
    { name: '第二考场', url: 'https://exam2.example.com/' }
  ];
  const rawSessions = options.sessions || exams.map((exam, index) => ({
    examIndex: index,
    examName: exam.name,
    examUrl: exam.url,
    window: index === 0
      ? { start: '2026-12-20T09:00:00+08:00', end: '2026-12-20T10:00:00+08:00', mode: 'strict' }
      : null
  }));
  const sessions = rawSessions.map((session) => ({
    sessionId: session.sessionId || crypto.randomUUID(),
    ...session
  }));
  const payload = {
    format: 'cxdexam-package',
    version: 3,
    schemaVersion: 3,
    app: '创新队考试系统',
    exportedAt: '2026-12-20T09:00:00.000Z',
    package: {
      packageId: options.packageId || crypto.randomUUID(),
      appVersion,
      minClientVersion: options.minClientVersion || '2.5.0',
      description: options.description || '',
      sessions,
      installer: {
        file: examPackage.installerRelativePath(appVersion),
        originalName: examPackage.installerOriginalName(appVersion),
        version: appVersion,
        size: 10,
        sha256: 'a'.repeat(64),
        sha512: 'b'.repeat(128)
      }
    },
    settings: {
      theme: 'light',
      accentColor: 'blue',
      uiScale: 100,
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
      autoBackup: false,
      backupLimit: 10
    },
    exams: exams.map((exam) => ({
      name: exam.name,
      url: exam.url,
      icon: '',
      group: '2026 冬季选拔',
      tags: ['正式考试'],
      favorite: false,
      notes: '',
      patrolEnabled: true,
      keyboardLockEnabled: true
    }))
  };
  if (typeof options.editPayload === 'function') {
    options.editPayload(payload);
  }
  return payload;
}

// 模拟 2.4.0 旧解析器的 schema 门禁（schemaVersion > 2 明确失败，不部分导入）
function legacy240ParseManifest(text) {
  const manifest = JSON.parse(String(text || '').replace(/^\uFEFF/, ''));
  if (!manifest || typeof manifest !== 'object' || manifest.format !== 'cxdexam-package-manifest') {
    return { ok: false, error: '考试包格式或版本无效，请联系组织者重新获取考试包。' };
  }
  if (
    (Number.isInteger(manifest.schemaVersion) && manifest.schemaVersion > 2) ||
    (Number.isInteger(manifest.version) && manifest.version > 2)
  ) {
    return { ok: false, error: '考试包版本过高，请升级创新队考试系统后重试。' };
  }
  if (manifest.schemaVersion !== 2 || manifest.version !== 2) {
    return { ok: false, error: '考试包格式或版本无效，请联系组织者重新获取考试包。' };
  }
  return { ok: true };
}

function legacy240ParseConfig(text) {
  const parsed = JSON.parse(String(text || '').replace(/^\uFEFF/, ''));
  if (!parsed || typeof parsed !== 'object' || parsed.format !== 'cxdexam-package') {
    return { ok: false, error: '考试包格式或版本无效，请联系组织者重新获取考试包。' };
  }
  if (
    (Number.isInteger(parsed.schemaVersion) && parsed.schemaVersion > 2) ||
    (Number.isInteger(parsed.version) && parsed.version > 2)
  ) {
    return { ok: false, error: '考试包版本过高，请升级创新队考试系统后重试。' };
  }
  if (parsed.schemaVersion !== 2 || parsed.version !== 2) {
    return { ok: false, error: '考试包格式或版本无效，请联系组织者重新获取考试包。' };
  }
  return { ok: true };
}

/* =========================================================
   本地考试站点 / mock 更新服务
   ========================================================= */

function startExamServer(options = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({
      method: req.method,
      url: req.url,
      headers: req.headers
    });
    const send = () => {
      if (res.writableEnded || res.destroyed) return;
      if (options.noDate) {
        res.sendDate = false;
      }
      if (req.method === 'HEAD' && options.headStatus) {
        if (options.headNoDate) res.sendDate = false;
        res.writeHead(options.headStatus, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end();
        return;
      }
      if (req.method === 'HEAD' && options.headNoDate) {
        res.sendDate = false;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(options.html || '<html><body><div id="exam">考试页面</div></body></html>');
    };
    if (options.delayMs) {
      const timer = setTimeout(send, options.delayMs);
      res.on('close', () => clearTimeout(timer));
    } else {
      send();
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}/`,
        requests,
        close: () => new Promise((done) => server.close(done))
      });
    });
  });
}

function startMockFeed(version = '2.5.0') {
  const installer = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(8192, 3)]);
  const sha512Base64 = Buffer.from(examPackage.sha512Hex(installer), 'hex').toString('base64');
  const requests = [];
  let port = 0;
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    const base = `http://127.0.0.1:${port}`;
    if (req.url === '/config') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        version,
        feedUrl: `${base}/update`,
        downloadUrl: `${base}/update/installer.exe`
      }));
      return;
    }
    if (req.url === '/update/latest.yml') {
      res.writeHead(200, { 'Content-Type': 'text/yaml' });
      res.end([
        'version: ' + version,
        'path: installer.exe',
        'sha512: ' + sha512Base64,
        'size: ' + installer.length,
        ''
      ].join('\n'));
      return;
    }
    if (req.url === '/update/installer.exe') {
      res.writeHead(200, { 'Content-Length': installer.length });
      res.end(installer);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        requests,
        close: () => new Promise((done) => server.close(done))
      });
    });
  });
}

/* =========================================================
   数据层与模块测试
   ========================================================= */

test.describe('2.5.0 schema 3 与时间窗口数据层', () => {
  test('schema 3 场次边界、窗口校验、清单/配置一致性与 2.4.0 旧客户端门禁', () => {
    const exams = [];
    for (let i = 0; i < 9; i += 1) {
      exams.push({ id: `e${i + 1}`, name: `考场${i + 1}`, url: `https://exam${i + 1}.example.com/`, icon: '', createdAt: i + 1 });
    }
    withTempData({ exams }, () => {
      const installer = {
        file: examPackage.installerRelativePath('2.5.0'),
        originalName: 'orig.exe',
        version: '2.5.0',
        size: 10,
        sha256: 'a'.repeat(64),
        sha512: 'b'.repeat(128)
      };
      const baseInput = {
        appVersion: '2.5.0',
        description: '',
        installer
      };

      // 0 场 / 9 场边界
      expect(store.buildExamPackagePayload({ ...baseInput, sessions: [] })).toEqual({
        ok: false,
        error: '请至少选择一场考试'
      });
      const nine = exams.map((exam, index) => ({
        examId: exam.id,
        start: '2026-12-20T09:00:00+08:00',
        end: '2026-12-20T10:00:00+08:00',
        mode: 'advisory'
      }));
      expect(store.buildExamPackagePayload({ ...baseInput, sessions: nine }).error).toBe('最多选择 8 场考试');

      // 1 场与 8 场成功
      const one = store.buildExamPackagePayload({
        ...baseInput,
        sessions: [{ examId: 'e1', start: '', end: '', mode: 'advisory' }]
      });
      expect(one.ok).toBe(true);
      expect(one.payload.package.sessions).toHaveLength(1);
      expect(one.payload.package.sessions[0].window).toBeNull();
      const eight = store.buildExamPackagePayload({
        ...baseInput,
        sessions: nine.slice(0, 8)
      });
      expect(eight.ok).toBe(true);
      expect(eight.payload.package.sessions).toHaveLength(8);
      expect(eight.payload.exams).toHaveLength(8);

      // 重复网址
      const dup = store.buildExamPackagePayload({
        ...baseInput,
        sessions: [
          { examId: 'e1', start: '', end: '', mode: 'advisory' },
          { examId: 'e1', start: '', end: '', mode: 'advisory' }
        ]
      });
      expect(dup.error).toBe('所选考试中存在相同网址，请只保留一场');

      // 严格模式缺时间 / 只填一项 / 结束不晚于开始
      expect(
        store.buildExamPackagePayload({
          ...baseInput,
          sessions: [{ examId: 'e1', start: '', end: '', mode: 'strict' }]
        }).error
      ).toBe('严格时间窗口必须填写开始时间和结束时间');
      expect(
        store.buildExamPackagePayload({
          ...baseInput,
          sessions: [{ examId: 'e1', start: '2026-12-20T09:00:00+08:00', end: '', mode: 'advisory' }]
        }).error
      ).toBe('请同时填写开始时间和结束时间');
      expect(
        store.buildExamPackagePayload({
          ...baseInput,
          sessions: [{ examId: 'e1', start: '2026-12-20T10:00:00+08:00', end: '2026-12-20T09:00:00+08:00', mode: 'advisory' }]
        }).error
      ).toBe('结束时间必须晚于开始时间');
      expect(
        store.buildExamPackagePayload({
          ...baseInput,
          sessions: [{ examId: 'e1', start: '', end: '', mode: 'invalid' }]
        }).error
      ).toBe('时间窗口模式无效');

      // 解析 schema 3 配置与各种非法分支
      const payload = buildSchema3Payload();
      const parsed = store.parseExamPackageFile(JSON.stringify(payload), { currentVersion: '2.5.0' });
      expect(parsed.ok).toBe(true);
      expect(parsed.schemaVersion).toBe(3);
      expect(parsed.sessions).toHaveLength(2);
      expect(parsed.sessions[0].window.mode).toBe('strict');
      expect(parsed.sessions[1].window).toBeNull();

      const mutate = (fn) => {
        const copy = JSON.parse(JSON.stringify(payload));
        fn(copy);
        return store.parseExamPackageFile(JSON.stringify(copy), { currentVersion: '2.5.0' });
      };
      expect(mutate((p) => { p.package.sessions = []; p.exams = []; }).error).toContain('配置无效');
      expect(mutate((p) => { p.package.sessions[1].sessionId = p.package.sessions[0].sessionId; }).error).toContain('配置无效');
      expect(mutate((p) => { p.package.sessions[0].examIndex = 5; }).error).toContain('配置无效');
      expect(mutate((p) => { p.package.sessions[1].examIndex = 0; }).error).toContain('配置无效');
      expect(mutate((p) => { p.package.sessions[0].examName = '错误名称'; }).error).toBe(
        '考试包入口与考试信息不一致，请联系组织者重新获取考试包。'
      );
      expect(mutate((p) => { p.exams[1].url = p.exams[0].url; }).error).toContain('配置无效');
      expect(mutate((p) => { p.package.sessions[0].window.mode = 'bad'; }).error).toBe(
        '考试包时间窗口格式无效，请联系组织者重新获取考试包。'
      );
      expect(mutate((p) => { delete p.package.sessions[0].window.mode; }).error).toBe(
        '考试包时间窗口格式无效，请联系组织者重新获取考试包。'
      );
      expect(mutate((p) => { p.package.sessions[0].window = null; }).ok).toBe(true);
      expect(mutate((p) => { p.schemaVersion = 4; p.version = 4; }).error).toBe(
        '考试包版本过高，请升级创新队考试系统后重试。'
      );
      expect(mutate((p) => { p.version = 2; }).error).toContain('格式或版本无效');
      expect(mutate((p) => { p.package.minClientVersion = '2.6.0'; }).error).toContain('版本过低');

      // 2.4.0 旧客户端读取 schema 3：明确失败、不部分导入
      const installerBuffer = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64, 1)]);
      payload.package.installer.size = installerBuffer.length;
      payload.package.installer.sha256 = examPackage.sha256Hex(installerBuffer);
      payload.package.installer.sha512 = examPackage.sha512Hex(installerBuffer);
      const built = examPackage.buildPackageFiles({
        payload,
        installerBuffer
      });
      const manifestText = JSON.stringify(built.manifest);
      const configText = JSON.stringify(payload);
      expect(legacy240ParseManifest(manifestText)).toEqual({
        ok: false,
        error: '考试包版本过高，请升级创新队考试系统后重试。'
      });
      expect(legacy240ParseConfig(configText)).toEqual({
        ok: false,
        error: '考试包版本过高，请升级创新队考试系统后重试。'
      });
      // 2.5.0 可完整回读校验
      const zip = examPackage.createZip(built.entries);
      const readBack = examPackage.readZip(zip);
      const verified = examPackage.verifyPackageFiles(readBack.files, {
        directories: readBack.directories,
        currentVersion: '2.5.0'
      });
      expect(verified.ok).toBe(true);
      expect(verified.manifest.schemaVersion).toBe(3);
      expect(verified.manifest.sessions).toHaveLength(2);

      // 清单与配置 sessions 不一致整包拒绝
      const entries = built.entries.map((entry) => ({
        ...entry,
        data: Buffer.isBuffer(entry.data) ? Buffer.from(entry.data) : entry.data
      }));
      const manifestEntry = entries.find((entry) => entry.path === examPackage.MANIFEST_FILE);
      const manifestObj = JSON.parse(manifestEntry.data.toString('utf8'));
      manifestObj.sessions[0].window.mode = 'advisory';
      manifestEntry.data = Buffer.from(JSON.stringify(manifestObj, null, 2), 'utf8');
      const sumsEntry = entries.find((entry) => entry.path === examPackage.SUMS_FILE);
      const sumsLines = [
        [examPackage.ENTRY_CMD, entries.find((e) => e.path === examPackage.ENTRY_CMD)],
        [examPackage.ENTRY_PS1, entries.find((e) => e.path === examPackage.ENTRY_PS1)],
        [examPackage.MANIFEST_FILE, manifestEntry],
        [examPackage.CONFIG_FILE, entries.find((e) => e.path === examPackage.CONFIG_FILE)],
        [examPackage.README_FILE, entries.find((e) => e.path === examPackage.README_FILE)],
        [manifestObj.installer.file, entries.find((e) => e.path === manifestObj.installer.file)]
      ].map(([rel, entry]) => `${examPackage.sha256Hex(entry.data)}  ${rel}`).join('\n') + '\n';
      sumsEntry.data = Buffer.from(sumsLines, 'utf8');
      const mismatchZip = examPackage.createZip(entries);
      const mismatchDir = createTempDataDir();
      const mismatchFile = path.join(mismatchDir, 'mismatch.zip');
      fs.writeFileSync(mismatchFile, mismatchZip);
      const mismatch = examPackage.validatePackageFromPath(mismatchFile, { currentVersion: '2.5.0' });
      removeDir(mismatchDir);
      expect(mismatch.ok).toBe(false);
      expect(mismatch.error).toBe('考试包清单与配置不一致，请联系组织者重新获取考试包。');
    });
  });

  test('可信时间模块：HEAD 成功、回退 GET、超时、无 Date、非法 Date 与只读约束', async () => {
    const serverMs = Math.floor(Date.now() / 1000) * 1000;
    const makeNet = (handler) => {
      const requests = [];
      return {
        requests,
        request(options) {
          requests.push(options);
          const listeners = {};
          let aborted = false;
          const req = {
            on(event, cb) {
              listeners[event] = cb;
              return req;
            },
            end() {
              handler({ options, listeners, isAborted: () => aborted });
            },
            abort() {
              aborted = true;
              if (listeners.abort) listeners.abort();
            }
          };
          return req;
        }
      };
    };

    // HEAD 成功，仅读响应头后中止响应流
    let destroyed = 0;
    const net1 = makeNet(({ options, listeners }) => {
      listeners.response({
        statusCode: 200,
        headers: { date: new Date(serverMs).toUTCString() },
        destroy() {
          destroyed += 1;
        }
      });
    });
    const r1 = await timeWindow.resolveTrustedNow('https://exam.example.com/?a=1', {
      netImpl: net1,
      now: serverMs + 1000
    });
    expect(r1.ok).toBe(true);
    expect(r1.serverTime).toBe(serverMs);
    expect(r1.method).toBe('HEAD');
    expect(r1.timeSource).toBe('exam-server');
    expect(r1.skewMs).toBe(1000);
    expect(net1.requests[0]).toMatchObject({
      method: 'HEAD',
      url: 'https://exam.example.com/?a=1',
      useSessionCookies: false,
      redirect: 'follow'
    });
    expect(destroyed).toBe(1);

    // HEAD 405 -> 回退 GET（Range 只读头）
    const net2 = makeNet(({ options, listeners }) => {
      if (options.method === 'HEAD') {
        listeners.response({ statusCode: 405, headers: { date: new Date(serverMs).toUTCString() }, destroy() {} });
      } else {
        listeners.response({ statusCode: 200, headers: { date: new Date(serverMs).toUTCString() }, destroy() {} });
      }
    });
    const r2 = await timeWindow.resolveTrustedNow('https://exam.example.com/', { netImpl: net2, now: serverMs });
    expect(r2.ok).toBe(true);
    expect(r2.method).toBe('GET');
    expect(net2.requests.map((item) => item.method)).toEqual(['HEAD', 'GET']);
    expect(net2.requests[1].headers).toEqual({ Range: 'bytes=0-0' });

    // HEAD 无 Date -> 回退 GET 成功
    const net3 = makeNet(({ options, listeners }) => {
      if (options.method === 'HEAD') {
        listeners.response({ statusCode: 200, headers: {}, destroy() {} });
      } else {
        listeners.response({ statusCode: 200, headers: { Date: new Date(serverMs).toUTCString() }, destroy() {} });
      }
    });
    const r3 = await timeWindow.resolveTrustedNow('https://exam.example.com/', { netImpl: net3, now: serverMs });
    expect(r3.ok).toBe(true);
    expect(r3.method).toBe('GET');

    // 无 Date / 非法 Date / 网络错误
    const netNoDate = makeNet(({ listeners }) => {
      listeners.response({ statusCode: 200, headers: {}, destroy() {} });
    });
    const rNoDate = await timeWindow.resolveTrustedNow('https://exam.example.com/', { netImpl: netNoDate, now: serverMs });
    expect(rNoDate).toMatchObject({ ok: false, reason: 'no-date', timeSource: 'unavailable' });
    expect(netNoDate.requests.map((item) => item.method)).toEqual(['HEAD', 'GET']);

    const netBadDate = makeNet(({ listeners }) => {
      listeners.response({ statusCode: 200, headers: { date: 'not-a-date' }, destroy() {} });
    });
    const rBadDate = await timeWindow.resolveTrustedNow('https://exam.example.com/', { netImpl: netBadDate, now: serverMs });
    expect(rBadDate).toMatchObject({ ok: false, reason: 'invalid-date' });

    const netError = makeNet(({ listeners }) => {
      listeners.error(new Error('boom'));
    });
    const rError = await timeWindow.resolveTrustedNow('https://exam.example.com/', { netImpl: netError, now: serverMs });
    expect(rError.ok).toBe(false);

    // 超时不回退本机时间
    let abortedCount = 0;
    const netTimeout = {
      requests: [],
      request(options) {
        this.requests.push(options);
        const listeners = {};
        return {
          on(event, cb) {
            listeners[event] = cb;
            return this;
          },
          end() {},
          abort() {
            abortedCount += 1;
            if (listeners.abort) listeners.abort();
          }
        };
      }
    };
    const rTimeout = await timeWindow.resolveTrustedNow('https://exam.example.com/', {
      netImpl: netTimeout,
      now: serverMs,
      timeoutMs: 40
    });
    expect(rTimeout).toMatchObject({ ok: false, reason: 'timeout', timeSource: 'unavailable' });
    expect(abortedCount).toBeGreaterThan(0);

    // 窗口边界：start <= now <= end
    const win = { start: '2026-12-20T09:00:00+08:00', end: '2026-12-20T10:00:00+08:00', mode: 'strict' };
    const startMs = Date.parse(win.start);
    const endMs = Date.parse(win.end);
    expect(timeWindow.evaluateWindow(win, startMs)).toMatchObject({ valid: true, inWindow: true });
    expect(timeWindow.evaluateWindow(win, endMs)).toMatchObject({ valid: true, inWindow: true });
    expect(timeWindow.evaluateWindow(win, startMs - 1)).toMatchObject({ inWindow: false, reason: 'before-start' });
    expect(timeWindow.evaluateWindow(win, endMs + 1)).toMatchObject({ inWindow: false, reason: 'after-end' });
  });

  test('数据层：timeWindow 清洗、严格考试更新保护、备份恢复、重置设置与 v1 方案隔离', () => {
    const strictWindow = {
      start: '2026-12-20T09:00:00+08:00',
      end: '2026-12-20T10:00:00+08:00',
      mode: 'strict'
    };
    const advisoryWindow = {
      start: '2026-12-20T10:00:00+08:00',
      end: '2026-12-20T11:00:00+08:00',
      mode: 'advisory'
    };
    withTempData(
      {
        autoBackup: true,
        exams: [
          { id: 'strict-1', name: '严格考试', url: 'https://strict.example.com/', icon: '', createdAt: 100, lastUsedAt: 50, timeWindow: strictWindow },
          { id: 'advisory-1', name: '建议考试', url: 'https://advisory.example.com/', icon: '', createdAt: 200, timeWindow: advisoryWindow },
          { id: 'normal-1', name: '普通考试', url: 'https://normal.example.com/', icon: '', createdAt: 300 },
          { id: 'bad-1', name: '非法窗口', url: 'https://bad.example.com/', icon: '', createdAt: 400, timeWindow: { start: 'bad', end: 'bad', mode: 'strict' } }
        ]
      },
      (dir) => {
        let state = store.getState();
        const strictExam = state.exams.find((item) => item.id === 'strict-1');
        const advisoryExam = state.exams.find((item) => item.id === 'advisory-1');
        const normalExam = state.exams.find((item) => item.id === 'normal-1');
        const badExam = state.exams.find((item) => item.id === 'bad-1');
        expect(store.resolveExamTimeWindow(strictExam)).toEqual(strictWindow);
        expect(store.resolveExamTimeWindow(advisoryExam)).toEqual(advisoryWindow);
        expect(store.resolveExamTimeWindow(normalExam)).toBeNull();
        expect(store.resolveExamTimeWindow(badExam)).toBeNull();
        expect(store.resolveExamTimeWindow({ builtin: true, timeWindow: strictWindow })).toBeNull();

        // 本地数据缺少 mode 时按 advisory 容错
        expect(store.resolveExamTimeWindow({
          id: 'x',
          timeWindow: { start: '2026-12-20T09:00:00+08:00', end: '2026-12-20T10:00:00+08:00' }
        }).mode).toBe('advisory');

        expect(store.createBackup()).toBeTruthy();

        // 严格考试：即使绕过渲染进程修改网址与窗口，也保留原 url / timeWindow
        const updatedStrict = store.updateExam('strict-1', {
          name: '严格考试改名',
          url: 'https://evil.example.com/',
          icon: '',
          group: 'G',
          tags: ['t'],
          favorite: true,
          notes: '须知',
          timeWindow: { start: '2030-01-01T00:00:00+08:00', end: '2030-01-01T01:00:00+08:00', mode: 'advisory' }
        });
        expect(updatedStrict.ok).toBe(true);
        expect(updatedStrict.exam.url).toBe('https://strict.example.com/');
        expect(updatedStrict.exam.timeWindow).toEqual(strictWindow);
        expect(updatedStrict.exam.name).toBe('严格考试改名');

        // 建议考试：允许改网址，窗口保留
        const updatedAdvisory = store.updateExam('advisory-1', {
          name: '建议考试',
          url: 'https://advisory-new.example.com/',
          icon: '',
          group: '',
          tags: [],
          favorite: false,
          notes: ''
        });
        expect(updatedAdvisory.ok).toBe(true);
        expect(updatedAdvisory.exam.url).toBe('https://advisory-new.example.com/');
        expect(updatedAdvisory.exam.timeWindow).toEqual(advisoryWindow);

        // 手动新建考试无窗口
        expect(store.addExam({ name: '新建', url: 'https://new.example.com/' }).ok).toBe(true);
        state = store.getState();
        expect(state.exams.find((item) => item.name === '新建').timeWindow).toBeNull();

        // .cxdkh 覆盖严格考试后窗口移除
        const parsedCxdkh = store.parseExamFile(JSON.stringify({
          format: 'cxdkh',
          version: 1,
          exam: { name: '严格考试改名', url: 'https://strict.example.com/' }
        }));
        expect(store.importExam(parsedCxdkh.exam, 'overwrite', 'strict-1').ok).toBe(true);
        expect(store.getExam('strict-1').timeWindow).toBeNull();

        // 备份 / 恢复保留 timeWindow；resetSettings 保留考试与窗口
        const backups = store.listBackups();
        expect(backups.length).toBeGreaterThan(0);
        expect(store.restoreBackup(backups[0].name).ok).toBe(true);
        const restored = store.getExam('advisory-1');
        expect(restored.timeWindow).toEqual(advisoryWindow);
        expect(store.resetSettings().ok).toBe(true);
        expect(store.getExam('advisory-1').timeWindow).toEqual(advisoryWindow);

        // .cxdprofile v1 不写入 timeWindow，覆盖导入后旧窗口随旧考试移除
        const profile = store.buildProfilePayload();
        expect(profile.ok).toBe(true);
        expect(JSON.stringify(profile.payload)).not.toContain('timeWindow');
        const importedProfile = store.importProfile(store.parseProfileFile(JSON.stringify(profile.payload)));
        expect(importedProfile.ok).toBe(true);
        state = store.getState();
        expect(state.exams.every((exam) => exam.builtin || exam.timeWindow === null)).toBe(true);
      }
    );
  });

  test('多场次导入覆盖 / 追加：顺序、同 URL 更新保留 id 与位置、新场次前插', () => {
    withTempData(
      {
        autoBackup: false,
        exams: [
          { id: 'old-a', name: '旧A', url: 'https://a.example.com/', icon: '', createdAt: 100, lastUsedAt: 20 },
          { id: 'old-b', name: '旧B', url: 'https://b.example.com/', icon: '', createdAt: 200, lastUsedAt: 0 }
        ]
      },
      (dir) => {
        const strictWindow = { start: '2026-12-20T09:00:00+08:00', end: '2026-12-20T10:00:00+08:00', mode: 'strict' };
        const advisoryWindow = { start: '2026-12-20T10:00:00+08:00', end: '2026-12-20T11:00:00+08:00', mode: 'advisory' };
        const payload = buildSchema3Payload({
          exams: [
            { name: '新1', url: 'https://n1.example.com/' },
            { name: '旧A更新', url: 'https://a.example.com/' },
            { name: '新2', url: 'https://n2.example.com/' }
          ],
          sessions: [
            { examIndex: 0, examName: '新1', examUrl: 'https://n1.example.com/', window: strictWindow },
            { examIndex: 1, examName: '旧A更新', examUrl: 'https://a.example.com/', window: advisoryWindow },
            { examIndex: 2, examName: '新2', examUrl: 'https://n2.example.com/', window: null }
          ]
        });
        const parsed = store.parseExamPackageFile(JSON.stringify(payload), { currentVersion: '2.5.0' });
        expect(parsed.ok).toBe(true);

        const appended = store.importExamPackage(parsed, 'append');
        expect(appended.ok).toBe(true);
        expect(appended.sessionCount).toBe(3);
        expect(appended.strictWindowCount).toBe(1);
        let data = readData(dir);
        expect(data.exams.map((exam) => exam.name)).toEqual(['新1', '新2', '旧A更新', '旧B']);
        expect(data.exams[0].timeWindow).toEqual(strictWindow);
        expect(data.exams[1].timeWindow).toBeNull();
        expect(data.exams[2].id).toBe('old-a');
        expect(data.exams[2].createdAt).toBe(100);
        expect(data.exams[2].lastUsedAt).toBe(20);
        expect(data.exams[2].timeWindow).toEqual(advisoryWindow);
        expect(data.exams[3].id).toBe('old-b');

        const overwritten = store.importExamPackage(parsed, 'overwrite');
        expect(overwritten.ok).toBe(true);
        data = readData(dir);
        expect(data.exams.map((exam) => exam.name)).toEqual(['新1', '旧A更新', '新2']);
        expect(data.exams[0].timeWindow).toEqual(strictWindow);
        expect(data.exams[1].timeWindow).toEqual(advisoryWindow);
        expect(data.exams[2].timeWindow).toBeNull();
        expect(data.exams[1].id).not.toBe('old-a');
        expect(data.examOrder).toEqual(data.exams.map((exam) => exam.id));
      }
    );
  });

  test('诊断包、练习记录与会话协议保持 2.4.0 兼容', () => {
    expect(diagnosticBundle.FORMAT).toBe('cxddiagnostic');
    expect(diagnosticBundle.SCHEMA_VERSION).toBe(1);
    expect(diagnosticBundle.FORMAT_VERSION).toBe(1);
    expect(diagnosticBundle.TRIGGERS).toHaveLength(7);
    expect(practiceStore.PRACTICE_VERSION).toBe(1);
    expect(shellSession.SESSION_VERSION).toBe(1);
    expect(shellSession.SESSION_TTL_MS).toBe(24 * 60 * 60 * 1000);
  });
});

/* =========================================================
   Electron E2E
   ========================================================= */

let app;
let page;
let dataDir;
let server;
let mockFeed;

test.afterEach(async () => {
  await closeApp(app);
  app = null;
  page = null;
  if (dataDir) {
    removeDir(dataDir);
    dataDir = null;
  }
  if (server) {
    await server.close();
    server = null;
  }
  if (mockFeed) {
    await mockFeed.close();
    mockFeed = null;
  }
});

function importPackageSecondInstance(packagePath) {
  return app.evaluate((_, payload) => {
    return global.__examE2E.secondInstance(['ChuangxinExamSystem.exe', '--exam-package', payload]);
  }, packagePath);
}

async function setTrustedTimeStub(stub) {
  await app.evaluate((_, value) => {
    global.__examE2E.setTrustedTimeStub(value);
  }, stub);
}

async function waitForHttpWindows(count) {
  await expect
    .poll(async () => (await windowStates(app)).filter((item) => item.url.startsWith('http')).length, {
      timeout: 20 * 1000
    })
    .toBe(count);
}

async function closeExamWindowViaEmergency() {
  await pushMessageResponses(app, [0]);
  await emitExamInput(app, {
    key: 'q',
    code: 'KeyQ',
    control: true,
    alt: true,
    shift: true,
    forceFocus: true
  });
  await waitForHttpWindows(0);
}

test('多场次 schema 3 包导入：确认框列出场次、不自动进入、卡片窗口标记与单场直达', async () => {
  server = await startExamServer();
  dataDir = createTempDataDir();
  seedData(dataDir, {
    exams: [
      { id: 'existing', name: '旧考试', url: 'https://old.example.com/', icon: '', createdAt: 100 }
    ]
  });
  const now = Date.now();
  const inWindow = {
    start: new Date(now - 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    end: new Date(now + 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  };
  const futureWindow = {
    start: new Date(now + 2 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    end: new Date(now + 3 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  };
  const pastWindow = {
    start: new Date(now - 3 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    end: new Date(now - 2 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  };
  const zipPath = path.join(dataDir, '多场次考试包.zip');
  writePackageZip(zipPath, {
    schemaVersion: 3,
    appVersion: '2.5.0',
    exams: [
      { name: '第一考场', url: server.url },
      { name: '第二考场', url: `${server.url}?room=2` },
      { name: '第三考场', url: `${server.url}?room=3` },
      { name: '第四考场', url: `${server.url}?room=4` }
    ],
    sessions: [
      { examIndex: 0, window: { ...inWindow, mode: 'strict' } },
      { examIndex: 1, window: { ...futureWindow, mode: 'strict' } },
      { examIndex: 2, window: { ...pastWindow, mode: 'advisory' } },
      { examIndex: 3, window: null }
    ],
    settings: { theme: 'light', skipExamConfirm: true }
  });

  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;
  await page.waitForTimeout(300);

  // 已有自定义考试：选择追加（response 1），随后多场次信息框自动确认
  await pushMessageResponses(app, [1]);
  await importPackageSecondInstance(zipPath);
  await expect
    .poll(async () => {
      const dialogs = await getDialogs(app);
      return dialogs.some((item) => item.title === '考试包已导入');
    })
    .toBe(true);
  await page.waitForTimeout(300);

  // 不自动进入考试
  expect((await windowStates(app)).filter((item) => item.url.startsWith('http'))).toHaveLength(0);

  const dialogs = await getDialogs(app);
  const confirmDialog = dialogs.find((item) => item.title === '导入考试包');
  expect(confirmDialog).toBeTruthy();
  expect(confirmDialog.message).toBe('本机已有自定义考试，请选择导入方式');
  expect(confirmDialog.buttons).toEqual(['覆盖', '追加', '取消']);
  expect(confirmDialog.detail).toContain('包内场次：4 场');
  expect(confirmDialog.detail).toContain('1. 第一考场');
  expect(confirmDialog.detail).toContain('时间窗口：严格');
  expect(confirmDialog.detail).toContain('时间窗口：建议');
  expect(confirmDialog.detail).toContain('时间窗口：未设置');
  expect(confirmDialog.detail).toContain('本机现有自定义考试：1 个');

  const infoDialog = dialogs.find((item) => item.title === '考试包已导入');
  expect(infoDialog.message).toBe('已导入 4 场考试，请在主界面选择本场考试进入。');
  expect(infoDialog.buttons).toEqual(['知道了']);
  expect(infoDialog.detail).toContain('1. 第一考场');
  expect(infoDialog.detail).toContain('4. 第四考场');
  expect(infoDialog.detail).toContain('时间窗口：严格');
  expect(infoDialog.detail).toContain('时间窗口：建议');
  expect(infoDialog.detail).toContain('时间窗口：未设置');

  const data = readData(dataDir);
  expect(data.exams.map((item) => item.name)).toEqual(['第一考场', '第二考场', '第三考场', '第四考场', '旧考试']);
  expect(data.exams[0].timeWindow.mode).toBe('strict');
  expect(data.exams[2].timeWindow.mode).toBe('advisory');
  expect(data.exams[3].timeWindow).toBeNull();

  const importLog = readAuditLogs(dataDir).find((entry) => entry.event === 'exam-package-import');
  expect(importLog.detail).toMatchObject({
    schemaVersion: 3,
    sessionCount: 4,
    strictWindowCount: 2,
    examNames: ['第一考场', '第二考场', '第三考场', '第四考场']
  });
  expect(importLog.detail.sessionIds).toHaveLength(4);

  // 主界面卡片窗口标记
  const cardStrict = page.locator('.exam-card').filter({ hasText: '第一考场' }).first();
  const cardAdvisory = page.locator('.exam-card').filter({ hasText: '第三考场' }).first();
  const cardNone = page.locator('.exam-card').filter({ hasText: '第四考场' }).first();
  await expect(cardStrict.locator('.exam-window-badge')).toContainText('严格时间窗：');
  await expect(cardAdvisory.locator('.exam-window-badge')).toContainText('建议时间窗：');
  await expect(cardNone.locator('.exam-window-badge')).toHaveCount(0);

  // 未来严格场次：窗口外阻止，不创建窗口、不写会话、不更新 lastUsedAt
  const dialogsBefore = (await getDialogs(app)).length;
  await page
    .locator('.exam-card')
    .filter({ hasText: '第二考场' })
    .first()
    .locator('[data-action="enter"]')
    .dispatchEvent('click');
  await expect
    .poll(async () => (await getDialogs(app)).length)
    .toBe(dialogsBefore + 1);
  const blockedDialog = (await getDialogs(app))[dialogsBefore];
  expect(blockedDialog.title).toBe('不在考试时间窗口内');
  expect(blockedDialog.message).toBe('考试尚未开始');
  expect(blockedDialog.buttons).toEqual(['我知道了']);
  expect(blockedDialog.detail).toContain('考试：第二考场');
  expect(blockedDialog.detail).toContain('时间窗口：');
  expect(blockedDialog.detail).toContain('（严格）');
  expect(blockedDialog.detail).toContain('当前可信时间：');
  expect(blockedDialog.detail).toContain('请在规定时间内进入；如时间有误请联系组织者。');
  await waitForHttpWindows(0);
  expect(fs.existsSync(path.join(dataDir, 'session.json'))).toBe(false);
  expect(readData(dataDir).exams.find((item) => item.name === '第二考场').lastUsedAt).toBe(0);
  await expect
    .poll(() =>
      readAuditLogs(dataDir).some(
        (entry) => entry.event === 'exam-window-blocked' && entry.detail.reason === 'before-start'
      )
    )
    .toBe(true);
  const blockedLog = readAuditLogs(dataDir).find(
    (entry) => entry.event === 'exam-window-blocked' && entry.detail.reason === 'before-start'
  );
  expect(blockedLog.detail).toMatchObject({
    examName: '第二考场',
    mode: 'strict',
    timeSource: 'exam-server'
  });
  expect(typeof blockedLog.detail.serverTime).toBe('number');
  expect(typeof blockedLog.detail.skewMs).toBe('number');

  // 建议窗口场次：窗口外弹提示后仍可进入
  const dialogsBeforeAdvisory = (await getDialogs(app)).length;
  const examWindowPromise = app.waitForEvent('window', {
    predicate: (win) => !win.url().startsWith('file://'),
    timeout: 20 * 1000
  });
  await page
    .locator('.exam-card')
    .filter({ hasText: '第三考场' })
    .first()
    .locator('[data-action="enter"]')
    .dispatchEvent('click');
  const advisoryWindow = await examWindowPromise;
  await advisoryWindow.waitForLoadState('load');
  const advisoryDialog = (await getDialogs(app))
    .slice(dialogsBeforeAdvisory)
    .find((item) => item.title === '建议进入时间段');
  expect(advisoryDialog).toBeTruthy();
  expect(advisoryDialog.message).toContain('当前不在建议进入时间段');
  expect(advisoryDialog.message).toContain('仍可继续开考');
  await closeExamWindowViaEmergency();

  // 窗口内严格场次：校时通过后直接进入
  const strictWindowPromise = app.waitForEvent('window', {
    predicate: (win) => !win.url().startsWith('file://'),
    timeout: 20 * 1000
  });
  await page
    .locator('.exam-card')
    .filter({ hasText: '第一考场' })
    .first()
    .locator('[data-action="enter"]')
    .dispatchEvent('click');
  const strictExamWindow = await strictWindowPromise;
  await strictExamWindow.waitForLoadState('load');
  await expect
    .poll(() =>
      readAuditLogs(dataDir).some(
        (entry) =>
          entry.event === 'exam-start' &&
          entry.detail.examName === '第一考场' &&
          entry.detail.windowMode === 'strict' &&
          entry.detail.timeSource === 'exam-server'
      )
    )
    .toBe(true);
  await closeExamWindowViaEmergency();

  // 严格窗口校时请求只读响应头：未加载页面脚本前仅 HEAD 请求且不带 Cookie
  expect(server.requests.length).toBeGreaterThan(0);
  server.requests.forEach((item) => {
    expect(item.headers.cookie).toBeUndefined();
  });
});

test('严格窗口校时：HEAD 成功进入、HEAD 失败回退 GET、只读响应头中止', async () => {
  server = await startExamServer({ headStatus: 405 });
  dataDir = createTempDataDir();
  const now = Date.now();
  seedData(dataDir, {
    skipExamConfirm: false,
    exams: [
      {
        id: 'strict-get',
        name: '回退GET考试',
        url: server.url,
        icon: '',
        createdAt: 100,
        timeWindow: {
          start: new Date(now - 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
          end: new Date(now + 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
          mode: 'strict'
        }
      }
    ]
  });
  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;

  const examPage = await startExam(page, app, '回退GET考试');
  await examPage.waitForLoadState('load');
  expect(server.requests.slice(0, 2).map((item) => item.method)).toEqual(['HEAD', 'GET']);
  expect(server.requests[1].headers.range).toBe('bytes=0-0');
  expect(server.requests.every((item) => item.headers.cookie === undefined)).toBe(true);

  const dialogs = await getDialogs(app);
  const confirmDialog = dialogs.find((item) => item.title === '进入考试');
  expect(confirmDialog).toBeTruthy();
  expect(confirmDialog.detail).toContain('时间窗口：严格，');
  expect(confirmDialog.detail).toContain('（当前在时间窗口内）');
  expect(dialogs.some((item) => item.title === '不在考试时间窗口内')).toBe(false);
  expect(dialogs.some((item) => item.title === '无法校准考试时间')).toBe(false);
  const startLog = readAuditLogs(dataDir).find(
    (entry) => entry.event === 'exam-start' && entry.detail.examName === '回退GET考试'
  );
  expect(startLog.detail).toMatchObject({ windowMode: 'strict', timeSource: 'exam-server' });
  expect(typeof startLog.detail.skewMs).toBe('number');
  await closeExamWindowViaEmergency();
});

test('严格窗口：HEAD 成功时不回退 GET；无 Date 与超时阻止进入且不回退本机时间', async () => {
  server = await startExamServer();
  dataDir = createTempDataDir();
  const now = Date.now();
  seedData(dataDir, {
    skipExamConfirm: true,
    exams: [
      {
        id: 'strict-ok',
        name: '严格成功考试',
        url: server.url,
        icon: '',
        createdAt: 100,
        timeWindow: {
          start: new Date(now - 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
          end: new Date(now + 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
          mode: 'strict'
        }
      }
    ]
  });
  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;

  const examPage = await startExam(page, app, '严格成功考试');
  await examPage.waitForLoadState('load');
  expect(server.requests[0].method).toBe('HEAD');
  expect(server.requests.some((item) => item.headers.range === 'bytes=0-0')).toBe(false);
  await closeExamWindowViaEmergency();

  // 无 Date 响应头：HEAD + GET 均无 Date -> 阻止
  await closeApp(app);
  app = null;
  await server.close();
  server = await startExamServer({ noDate: true });
  dataDir = createTempDataDir();
  seedData(dataDir, {
    skipExamConfirm: true,
    exams: [
      {
        id: 'strict-nodate',
        name: '无时间考试',
        url: server.url,
        icon: '',
        createdAt: 100,
        timeWindow: {
          start: new Date(now - 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
          end: new Date(now + 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
          mode: 'strict'
        }
      }
    ]
  });
  const second = await launchApp({ dataDir });
  app = second.app;
  page = second.page;
  const dialogsBefore = (await getDialogs(app)).length;
  await page
    .locator('.exam-card')
    .filter({ hasText: '无时间考试' })
    .first()
    .locator('[data-action="enter"]')
    .dispatchEvent('click');
  await expect
    .poll(async () => (await getDialogs(app)).length)
    .toBe(dialogsBefore + 1);
  const noDateDialog = (await getDialogs(app))[dialogsBefore];
  expect(noDateDialog.title).toBe('无法校准考试时间');
  expect(noDateDialog.message).toBe('无法获取考试站点的可信时间，暂时无法进入严格时间窗口考试');
  expect(noDateDialog.buttons).toEqual(['我知道了']);
  expect(noDateDialog.detail).toContain('当前可信时间：无法获取');
  await waitForHttpWindows(0);
  expect(fs.existsSync(path.join(dataDir, 'session.json'))).toBe(false);
  expect(server.requests.map((item) => item.method)).toEqual(['HEAD', 'GET']);
  await expect
    .poll(() =>
      readAuditLogs(dataDir).some(
        (entry) => entry.event === 'exam-window-blocked' && entry.detail.reason === 'time-unavailable'
      )
    )
    .toBe(true);
  const unavailableLog = readAuditLogs(dataDir).find(
    (entry) => entry.event === 'exam-window-blocked' && entry.detail.reason === 'time-unavailable'
  );
  expect(unavailableLog.detail).toMatchObject({ timeSource: 'unavailable', serverTime: null, skewMs: null });

  // 超时桩：同样阻止并说明原因
  await setTrustedTimeStub({ ok: false, reason: 'timeout' });
  const dialogsBeforeTimeout = (await getDialogs(app)).length;
  await page
    .locator('.exam-card')
    .filter({ hasText: '无时间考试' })
    .first()
    .locator('[data-action="enter"]')
    .dispatchEvent('click');
  await expect
    .poll(async () => (await getDialogs(app)).length)
    .toBe(dialogsBeforeTimeout + 1);
  const timeoutDialog = (await getDialogs(app))[dialogsBeforeTimeout];
  expect(timeoutDialog.title).toBe('无法校准考试时间');
  expect(timeoutDialog.detail).toContain('请求超时');
  await waitForHttpWindows(0);
  await setTrustedTimeStub(null);
});

test('严格窗口：after-end 阻止、偏差提示与 --exam 阻止不二次弹错', async () => {
  server = await startExamServer();
  dataDir = createTempDataDir();
  const now = Date.now();
  const pastWindow = {
    start: new Date(now - 3 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    end: new Date(now - 2 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  };
  seedData(dataDir, {
    skipExamConfirm: true,
    exams: [
      {
        id: 'strict-past',
        name: '已结束考试',
        url: server.url,
        icon: '',
        createdAt: 100,
        timeWindow: { ...pastWindow, mode: 'strict' }
      }
    ]
  });
  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;

  // 站点时间比本机快约 10 分钟：窗口判定以站点时间为准并附加偏差提示
  await setTrustedTimeStub({ ok: true, serverTime: Date.now() + 10 * 60 * 1000 });
  const dialogsBefore = (await getDialogs(app)).length;
  await page
    .locator('.exam-card')
    .filter({ hasText: '已结束考试' })
    .first()
    .locator('[data-action="enter"]')
    .dispatchEvent('click');
  await expect
    .poll(async () => (await getDialogs(app)).length)
    .toBe(dialogsBefore + 1);
  const endDialog = (await getDialogs(app))[dialogsBefore];
  expect(endDialog.title).toBe('不在考试时间窗口内');
  expect(endDialog.message).toBe('考试已结束');
  expect(endDialog.detail).toContain('本机时间与考试站点相差约 10 分钟');
  expect(endDialog.detail).toContain('已按考试站点时间判断');
  await waitForHttpWindows(0);
  const endLog = readAuditLogs(dataDir).find(
    (entry) => entry.event === 'exam-window-blocked' && entry.detail.reason === 'after-end'
  );
  expect(endLog).toBeTruthy();
  expect(Math.abs(endLog.detail.skewMs)).toBeGreaterThan(5 * 60 * 1000);

  // --exam 第二实例进入严格窗口考试：阻止、停留主界面、不二次弹「无法进入考试」
  await setTrustedTimeStub(null);
  const dialogsBeforeCli = (await getDialogs(app)).length;
  await app.evaluate(() => {
    return global.__examE2E.secondInstance(['ChuangxinExamSystem.exe', '--exam', '已结束考试']);
  });
  await expect
    .poll(async () => (await getDialogs(app)).length)
    .toBe(dialogsBeforeCli + 1);
  const cliDialog = (await getDialogs(app))[dialogsBeforeCli];
  expect(cliDialog.title).toBe('不在考试时间窗口内');
  expect(cliDialog.message).toBe('考试已结束');
  await waitForHttpWindows(0);
  const allDialogs = await getDialogs(app);
  expect(allDialogs.some((item) => item.message === '无法进入考试')).toBe(false);
  expect((await windowStates(app)).some((item) => item.url.includes('home.html') && item.visible)).toBe(true);
});

test('异常重开豁免：严格窗口已结束且无法校时，24 小时内 startedAt 在窗口内仍允许重开', async () => {
  server = await startExamServer({ noDate: true });
  dataDir = createTempDataDir();
  const now = Date.now();
  const startedAt = now - 90 * 60 * 1000;
  const windowStart = now - 120 * 60 * 1000;
  const windowEnd = now - 60 * 60 * 1000;
  seedData(dataDir, {
    skipExamConfirm: true,
    exams: [
      {
        id: 'strict-resume',
        name: '严格重开考试',
        url: server.url,
        icon: '',
        createdAt: 100,
        timeWindow: {
          start: new Date(windowStart).toISOString().replace(/\.\d{3}Z$/, 'Z'),
          end: new Date(windowEnd).toISOString().replace(/\.\d{3}Z$/, 'Z'),
          mode: 'strict'
        }
      }
    ]
  });
  const activeHash = crypto.createHash('sha256').update('active').digest('hex');
  fs.writeFileSync(
    path.join(dataDir, 'session.json'),
    JSON.stringify({
      version: 1,
      examId: 'strict-resume',
      url: server.url,
      name: '严格重开考试',
      startedAt,
      updatedAt: now - 30 * 60 * 1000,
      exitCodeHash: activeHash
    }, null, 2),
    'utf8'
  );

  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;

  await waitForHttpWindows(1);
  const dialogs = await getDialogs(app);
  expect(dialogs.some((item) => item.title === '不在考试时间窗口内')).toBe(false);
  expect(dialogs.some((item) => item.title === '无法校准考试时间')).toBe(false);
  await expect
    .poll(() =>
      readAuditLogs(dataDir).some(
        (entry) =>
          entry.event === 'exam-start' &&
          entry.detail.source === 'resume' &&
          entry.detail.windowResumeException === true &&
          entry.detail.resumeSessionStartedAt === startedAt
      )
    )
    .toBe(true);
  const startLog = readAuditLogs(dataDir).find(
    (entry) => entry.event === 'exam-start' && entry.detail.source === 'resume'
  );
  expect(startLog.detail).toMatchObject({ windowMode: 'strict', timeSource: 'resume-exception' });
  await closeExamWindowViaEmergency();
});

test('严格考试卡片、只读编辑、绕过保护、删除确认与练习彩排不受限', async () => {
  server = await startExamServer();
  dataDir = createTempDataDir();
  const now = Date.now();
  const strictWindow = {
    start: new Date(now - 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    end: new Date(now + 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    mode: 'strict'
  };
  const advisoryWindow = {
    start: new Date(now - 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    end: new Date(now + 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    mode: 'advisory'
  };
  seedData(dataDir, {
    skipExamConfirm: true,
    exams: [
      { id: 'strict-edit', name: '严格编辑考试', url: server.url, icon: '', createdAt: 100, timeWindow: strictWindow },
      { id: 'advisory-edit', name: '建议编辑考试', url: `${server.url}?a=1`, icon: '', createdAt: 200, timeWindow: advisoryWindow },
      { id: 'normal-edit', name: '普通编辑考试', url: `${server.url}?n=1`, icon: '', createdAt: 300 }
    ]
  });
  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;

  const strictCard = page.locator('.exam-card').filter({ hasText: '严格编辑考试' }).first();
  const advisoryCard = page.locator('.exam-card').filter({ hasText: '建议编辑考试' }).first();
  const normalCard = page.locator('.exam-card').filter({ hasText: '普通编辑考试' }).first();
  await expect(strictCard.locator('.exam-window-badge')).toContainText('严格时间窗：');
  await expect(advisoryCard.locator('.exam-window-badge')).toContainText('建议时间窗：');
  await expect(normalCard.locator('.exam-window-badge')).toHaveCount(0);

  // 编辑严格考试：网址只读、窗口只读说明、其他字段可编辑且保存保留窗口
  await strictCard.locator('[data-action="edit"]').dispatchEvent('click');
  await expect(page.locator('#formModal')).toBeVisible();
  expect(await page.locator('#fieldUrl').evaluate((el) => el.readOnly)).toBe(true);
  await expect(page.locator('#strictWindowHint')).toBeVisible();
  await expect(page.locator('#strictWindowHint')).toHaveText(
    '该考试由考试包导入并启用严格时间窗口，考试地址与时间窗口不可修改；如需调整请重新导出考试包覆盖导入。'
  );
  await expect(page.locator('#examTimeWindowHint')).toContainText('时间窗口（只读）：严格');
  await page.fill('#fieldName', '严格编辑考试改名');
  await page.click('#btnFormSubmit');
  await expect(page.locator('.toast').filter({ hasText: '已保存修改' }).last()).toBeVisible();
  let data = readData(dataDir);
  let strictExam = data.exams.find((item) => item.id === 'strict-edit');
  expect(strictExam.name).toBe('严格编辑考试改名');
  expect(strictExam.url).toBe(server.url);
  expect(strictExam.timeWindow).toEqual(strictWindow);

  // 绕过渲染进程直接调用 IPC：仍不能修改严格考试的网址与时间窗口
  const bypass = await page.evaluate((id) => {
    return window.homeAPI.updateExam(id, {
      name: '严格绕过改名',
      url: 'https://evil.example.com/',
      timeWindow: {
        start: '2030-01-01T00:00:00+08:00',
        end: '2030-01-01T01:00:00+08:00',
        mode: 'advisory'
      }
    });
  }, 'strict-edit');
  expect(bypass.ok).toBe(true);
  data = readData(dataDir);
  strictExam = data.exams.find((item) => item.id === 'strict-edit');
  expect(strictExam.name).toBe('严格绕过改名');
  expect(strictExam.url).toBe(server.url);
  expect(strictExam.timeWindow).toEqual(strictWindow);

  // 编辑建议考试：网址可编辑，窗口保留
  await advisoryCard.locator('[data-action="edit"]').dispatchEvent('click');
  await expect(page.locator('#formModal')).toBeVisible();
  expect(await page.locator('#fieldUrl').evaluate((el) => el.readOnly)).toBe(false);
  await expect(page.locator('#strictWindowHint')).toBeHidden();
  await expect(page.locator('#examTimeWindowHint')).toContainText('修改网址后该时间窗口仍随本考试保留并生效');
  await page.fill('#fieldUrl', 'https://advisory-changed.example.com/');
  await page.click('#btnFormSubmit');
  await expect(page.locator('.toast').filter({ hasText: '已保存修改' }).last()).toBeVisible();
  data = readData(dataDir);
  const advisoryExam = data.exams.find((item) => item.id === 'advisory-edit');
  expect(advisoryExam.url).toBe('https://advisory-changed.example.com/');
  expect(advisoryExam.timeWindow).toEqual(advisoryWindow);

  // 练习彩排：不受时间窗口限制，确认框展示正式窗口信息
  await page.click('#btnPractice');
  await expect(page.locator('#practiceModal')).toBeVisible();
  await page.selectOption('#practiceExam', 'strict-edit');
  await page.click('#btnRunPracticeCheck');
  await expect(page.locator('#practiceList .preflight-item')).toHaveCount(7);
  const practiceWindowPromise = app.waitForEvent('window', {
    predicate: (win) => !win.url().startsWith('file://'),
    timeout: 20 * 1000
  });
  await pushMessageResponses(app, [0]);
  await page.click('#btnPracticeStart');
  const practicePage = await practiceWindowPromise;
  await practicePage.waitForLoadState('load');
  const practiceDialog = (await getDialogs(app))
    .filter((item) => item.title === '开始设备彩排')
    .pop();
  expect(practiceDialog).toBeTruthy();
  expect(practiceDialog.detail).toContain('正式考试时间窗口：严格');
  expect(practiceDialog.detail).toContain('设备彩排不受时间窗口限制');
  await expect
    .poll(async () => {
      const list = (await windowStates(app)).filter((item) => item.url.startsWith('http'));
      return list.length ? list[0].title : '';
    })
    .toBe('设备彩排 · 创新队考试系统');
  await pushMessageResponses(app, [0]);
  const endResult = await emitExamInput(app, {
    key: 'q',
    code: 'KeyQ',
    control: true,
    alt: true,
    shift: true,
    forceFocus: true
  });
  expect(endResult).toEqual({ prevented: true });
  await waitForHttpWindows(0);
  await expect(page.locator('#practiceSummaryModal')).toBeVisible();
  await page.click('#btnPracticeSummaryDone');
  await expect(page.locator('#practiceSummaryModal')).toBeHidden();

  // 删除严格考试：额外确认提示；取消不删除；确认后删除
  await page.locator('.exam-card').filter({ hasText: '严格绕过改名' }).first().locator('[data-action="delete"]').dispatchEvent('click');
  await expect(page.locator('#confirmModal')).toBeVisible();
  await expect(page.locator('#confirmWindowWarning')).toBeVisible();
  await expect(page.locator('#confirmWindowWarning')).toHaveText(
    '该考试带严格时间窗口，删除后不再受该时间窗口约束，需重新导入考试包才能恢复。'
  );
  await page.click('#btnConfirmCancel');
  await expect(page.locator('#confirmModal')).toBeHidden();
  expect(readData(dataDir).exams.some((item) => item.id === 'strict-edit')).toBe(true);
  await page.locator('.exam-card').filter({ hasText: '严格绕过改名' }).first().locator('[data-action="delete"]').dispatchEvent('click');
  await expect(page.locator('#confirmModal')).toBeVisible();
  await page.click('#btnConfirmOk');
  await expect(page.locator('.toast').filter({ hasText: '已删除考试' })).toBeVisible();
  expect(readData(dataDir).exams.some((item) => item.id === 'strict-edit')).toBe(false);

  // 建议 / 普通考试删除不显示严格窗口警告
  await page.locator('.exam-card').filter({ hasText: '建议编辑考试' }).first().locator('[data-action="delete"]').dispatchEvent('click');
  await expect(page.locator('#confirmModal')).toBeVisible();
  await expect(page.locator('#confirmWindowWarning')).toBeHidden();
  await page.click('#btnConfirmCancel');
});

test('导出多场次考试包：多选上限 8 场、逐场窗口、默认文件名、成功页与重复网址校验', async () => {
  mockFeed = await startMockFeed('2.5.0');
  dataDir = createTempDataDir();
  const exams = [];
  for (let i = 1; i <= 9; i += 1) {
    exams.push({
      id: `exam-${i}`,
      name: `考场 ${i}`,
      url: `https://exam${i}.example.com/`,
      icon: '',
      createdAt: i
    });
  }
  seedData(dataDir, { exams, examOrder: exams.map((exam) => exam.id) });
  let launched = await launchApp({
    dataDir,
    env: { EXAM_UPDATE_SERVER: mockFeed.url }
  });
  app = launched.app;
  page = launched.page;

  await page.click('#btnSettings');
  await page.click('#btnExportExamPackage');
  await expect(page.locator('#packageExportModal')).toBeVisible();
  await expect(page.locator('#packageExamList input[data-package-exam="exam-1"]')).toBeChecked();

  // 勾选到 8 场后其余复选框禁用并提示
  for (let i = 2; i <= 8; i += 1) {
    await page.locator(`#packageExamList input[data-package-exam="exam-${i}"]`).check();
  }
  await expect(page.locator('#packageExamLimitHint')).toBeVisible();
  await expect(page.locator('#packageExamLimitHint')).toHaveText('最多选择 8 场考试');
  await expect(page.locator('#packageExamList input[data-package-exam="exam-9"]')).toBeDisabled();
  await expect(page.locator('#packageWindowList .package-window-item')).toHaveCount(8);

  // 逐场设置：第 1 场严格，第 2 场建议，其余不设置
  await page.selectOption('select[data-window-mode="exam-1"]', 'strict');
  await page.fill('input[data-window-start="exam-1"]', '2026-12-20T09:00');
  await page.fill('input[data-window-end="exam-1"]', '2026-12-20T10:00');
  await page.selectOption('select[data-window-mode="exam-2"]', 'advisory');
  await page.fill('input[data-window-start="exam-2"]', '2026-12-20T10:00');
  await page.fill('input[data-window-end="exam-2"]', '2026-12-20T11:00');
  await page.fill('#packageDescription', '多场次说明');
  const outputPath = path.join(dataDir, '多场次导出');
  await setSavePath(app, outputPath);
  await page.click('#btnPackageExportSubmit');
  await expect(page.locator('#packageExportSuccessView')).toBeVisible({ timeout: 30 * 1000 });
  await expect(page.locator('#packageExportSuccessDetail')).toContainText('版本：v2.5.0');
  await expect(page.locator('#packageExportSuccessDetail')).toContainText('场次：8 场');
  await expect(page.locator('#packageExportSuccessDetail')).toContainText('考场 1');

  const finalPath = `${outputPath}.zip`;
  expect(fs.existsSync(finalPath)).toBe(true);
  const saveDialog = (await getDialogs(app)).find((item) => item.title === '导出考试包');
  expect(path.basename(saveDialog.defaultPath)).toMatch(
    /^创新队考试包-多场次8场-v2\.5\.0-\d{8}-\d{4}\.zip$/
  );
  const zip = examPackage.readZip(fs.readFileSync(finalPath));
  const config = JSON.parse(zip.files.get('exam-package.cxdprofile').toString('utf8'));
  expect(config.schemaVersion).toBe(3);
  expect(config.exams).toHaveLength(8);
  expect(config.package.sessions).toHaveLength(8);
  expect(config.package.sessions[0].window.mode).toBe('strict');
  expect(config.package.sessions[1].window.mode).toBe('advisory');
  expect(config.package.sessions[2].window).toBeNull();
  expect(config.package.sessions[7].window).toBeNull();
  const readme = zip.files.get('README.txt').toString('utf8');
  expect(readme).toContain('场次数量：8 场');
  expect(readme).toContain('严格时间窗口：');
  expect(examPackage.verifyPackageFiles(zip.files, { currentVersion: '2.5.0' }).ok).toBe(true);
  const audit = readAuditLogs(dataDir).filter((entry) => entry.event === 'exam-package-export');
  expect(audit).toHaveLength(1);
  expect(audit[0].detail).toMatchObject({
    schemaVersion: 3,
    sessionCount: 8,
    strictWindowCount: 1,
    examNames: exams.slice(0, 8).map((exam) => exam.name)
  });
  expect(audit[0].detail.sessionIds).toHaveLength(8);

  // 重复网址：导出前校验阻止，不发起下载
  await closeApp(app);
  app = null;
  dataDir = createTempDataDir();
  seedData(dataDir, {
    examOrder: ['dup-1', 'dup-2'],
    exams: [
      { id: 'dup-1', name: '重复一', url: 'https://dup.example.com/', icon: '', createdAt: 1 },
      { id: 'dup-2', name: '重复二', url: 'https://dup.example.com', icon: '', createdAt: 2 }
    ]
  });
  const second = await launchApp({
    dataDir,
    env: { EXAM_UPDATE_SERVER: mockFeed.url }
  });
  app = second.app;
  page = second.page;
  const requestsBefore = mockFeed.requests.length;
  await page.click('#btnSettings');
  await page.click('#btnExportExamPackage');
  await page.locator('#packageExamList input[data-package-exam="dup-2"]').check();
  await page.click('#btnPackageExportSubmit');
  await expect(page.locator('#packageExportFormError')).toHaveText('所选考试中存在相同网址，请只保留一场');
  await expect(page.locator('#packageExportFormView')).toBeVisible();
  await page.waitForTimeout(300);
  expect(mockFeed.requests.length).toBe(requestsBefore);
});
