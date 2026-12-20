'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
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
  emergencyExitExam,
  startExam,
  startLocalServer
} = require('./helpers/app');
const {
  writePackageZip,
  writePackageDir,
  repackWithEdits,
  createRawStoredZip,
  readAuditLogs,
  readRuntimeLogs
} = require('./helpers/package');

const store = require('../../store');
const examPackage = require('../../exam-package');

/* =========================================================
   本地 mock 更新服务
   ========================================================= */

function startMockUpdateServer(options = {}) {
  const mode = options.mode || 'ok';
  const appVersion = options.version || '2.5.0';
  const installer = options.installerBuffer || Buffer.concat([Buffer.from('MZ'), Buffer.alloc(8192, 3)]);
  const sha512Hex = examPackage.sha512Hex(installer);
  const sha512Base64 = Buffer.from(sha512Hex, 'hex').toString('base64');
  const requests = [];
  let port = 0;
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    const base = `http://127.0.0.1:${port}`;
    if (req.url === '/config') {
      if (mode === 'config-error') {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('error');
        return;
      }
      const version = mode === 'version-mismatch' ? '2.3.0' : appVersion;
      const payload = {
        version,
        feedUrl: `${base}/update`,
        releasedAt: '2026-12-19T00:00:00.000Z'
      };
      if (mode !== 'no-download-url') {
        payload.downloadUrl = `${base}/update/installer.exe`;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
      return;
    }
    if (req.url === '/update/latest.yml') {
      if (mode === 'latest-error') {
        res.writeHead(404);
        res.end('missing');
        return;
      }
      const lines = ['version: ' + (mode === 'latest-version-mismatch' ? '2.6.0' : appVersion)];
      lines.push('path: installer.exe');
      if (mode !== 'latest-missing') {
        lines.push('sha512: ' + sha512Base64);
        lines.push('size: ' + installer.length);
      }
      res.writeHead(200, { 'content-type': 'text/yaml' });
      res.end(lines.join('\n') + '\n');
      return;
    }
    if (req.url === '/update/installer.exe') {
      if (mode === 'installer-404') {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      if (mode === 'slow') {
        res.writeHead(200, { 'content-length': installer.length });
        res.write(installer.subarray(0, 1024));
        const timer = setTimeout(() => {
          try {
            res.end(installer.subarray(1024));
          } catch (err) {
            // 连接可能已被客户端取消
          }
        }, 8000);
        res.on('close', () => clearTimeout(timer));
        return;
      }
      if (mode === 'bad-mz') {
        const bad = Buffer.concat([Buffer.from('XX'), Buffer.alloc(8192, 3)]);
        const badB64 = Buffer.from(examPackage.sha512Hex(bad), 'hex').toString('base64');
        res.writeHead(200, { 'content-length': bad.length });
        res.end(bad);
        return;
      }
      if (mode === 'bad-hash') {
        res.writeHead(200, { 'content-length': installer.length });
        res.end(Buffer.concat([Buffer.from('MZ'), Buffer.alloc(8192, 9)]));
        return;
      }
      if (mode === 'bad-length') {
        res.writeHead(200, { 'content-length': installer.length + 10 });
        res.end(installer);
        return;
      }
      res.writeHead(200, { 'content-length': installer.length });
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
        port,
        requests,
        installer,
        close: () => new Promise((done) => server.close(done))
      });
    });
  });
}

function seedData(dir, seed) {
  fs.writeFileSync(
    path.join(dir, 'data.json'),
    JSON.stringify(
      {
        version: 1,
        theme: 'light',
        accentColor: 'blue',
        autoBackup: true,
        closeBehavior: 'tray',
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

async function withTempDataAsync(seed, fn) {
  const dir = createTempDataDir();
  seedData(dir, seed);
  const previous = process.env.EXAM_DATA_DIR;
  process.env.EXAM_DATA_DIR = dir;
  try {
    return await fn(dir);
  } finally {
    if (previous === undefined) delete process.env.EXAM_DATA_DIR;
    else process.env.EXAM_DATA_DIR = previous;
    removeDir(dir);
  }
}

// 模拟 2.3.0 旧解析器的格式判断逻辑
function legacy230ParseProfile(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: '文件内容不是有效的 JSON' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.format !== 'cxdprofile') {
    return { ok: false, error: '不是有效的创新队考试配置方案' };
  }
  return { ok: true };
}

/* =========================================================
   数据层 / 模块测试
   ========================================================= */

test.describe('考试包数据层与导出模块', () => {
  test('包配置格式、白名单快照、黑名单排除与旧格式兼容', () => {
    withTempData(
      {
        theme: 'dark',
        accentColor: 'purple',
        uiScale: 110,
        launchOnBoot: true,
        windowBounds: { width: 1000, height: 700, x: 10, y: 20, maximized: false },
        lastView: 'settings',
        examOrder: ['e1', 'e2'],
        exams: [
          {
            id: 'e1',
            name: '考试一',
            url: 'https://exam.example.com/a',
            icon: '',
            createdAt: 100,
            lastUsedAt: 50,
            group: 'G',
            tags: ['t1'],
            favorite: true,
            notes: '须知',
            patrolEnabled: true,
            keyboardLockEnabled: false
          },
          { id: 'e2', name: '考试二', url: 'https://exam.example.com/b', icon: '', createdAt: 200 }
        ]
      },
      () => {
        const built = store.buildExamPackagePayload({
          sessions: [
            {
              examId: 'e1',
              start: '2026-12-20T09:00:00+08:00',
              end: '2026-12-20T11:00:00+08:00',
              mode: 'strict'
            }
          ],
          description: '说明\r\n第二行',
          appVersion: '2.5.0',
          installer: {
            file: examPackage.installerRelativePath('2.5.0'),
            originalName: 'orig.exe',
            version: '2.5.0',
            size: 10,
            sha256: 'a'.repeat(64),
            sha512: 'b'.repeat(128)
          }
        });
        expect(built.ok).toBe(true);
        const payload = built.payload;
        expect(payload.format).toBe('cxdexam-package');
        expect(payload.version).toBe(3);
        expect(payload.schemaVersion).toBe(3);
        expect(payload.package.appVersion).toBe('2.5.0');
        expect(payload.package.minClientVersion).toBe('2.5.0');
        expect(payload.package.timeWindow).toBeUndefined();
        expect(payload.package.entry).toBeUndefined();
        expect(payload.package.sessions).toHaveLength(1);
        expect(payload.package.sessions[0]).toMatchObject({
          examIndex: 0,
          examName: '考试一',
          examUrl: 'https://exam.example.com/a',
          window: {
            start: '2026-12-20T09:00:00+08:00',
            end: '2026-12-20T11:00:00+08:00',
            mode: 'strict'
          }
        });
        expect(typeof payload.package.sessions[0].sessionId).toBe('string');
        expect(payload.exams).toHaveLength(1);
        expect(payload.exams[0]).toEqual({
          name: '考试一',
          url: 'https://exam.example.com/a',
          icon: '',
          group: 'G',
          tags: ['t1'],
          favorite: true,
          notes: '须知',
          patrolEnabled: true,
          keyboardLockEnabled: false
        });
        expect(payload.exams[0].id).toBeUndefined();
        expect(payload.exams[0].createdAt).toBeUndefined();
        expect(payload.exams[0].lastUsedAt).toBeUndefined();
        expect(payload.settings.theme).toBe('dark');
        expect(Object.keys(payload.settings).sort()).toEqual(store.PACKAGE_SETTINGS_WHITELIST.slice().sort());
        expect(Object.keys(payload.settings)).toHaveLength(22);
        expect(payload.settings.notifications).toEqual({
          hideToTray: true,
          examExit: true,
          updateDoneSound: false,
          examExitSound: false,
          silent: false
        });
        ['windowBounds', 'lastView', 'launchOnBoot', 'examOrder'].forEach((key) => {
          expect(payload.settings[key]).toBeUndefined();
          expect(payload[key]).toBeUndefined();
        });
        expect(payload.package.description).toBe('说明\n第二行');

        const parsed = store.parseExamPackageFile(JSON.stringify(payload), { currentVersion: '2.5.0' });
        expect(parsed.ok).toBe(true);
        expect(parsed.schemaVersion).toBe(3);
        expect(parsed.exam.name).toBe('考试一');
        expect(parsed.sessions).toHaveLength(1);
        expect(parsed.sessions[0].window.mode).toBe('strict');

        // 2.4.0 日常入口遇到包配置时引导使用一键开考
        const guide = store.parseProfileFile(JSON.stringify(payload));
        expect(guide.ok).toBe(false);
        expect(guide.error).toBe('这是考试包配置文件，请解压考试包后双击「一键开考.cmd」');

        // 模拟 2.3.0 解析器：因 format 不等于 cxdprofile 明确失败，不部分导入
        const legacy = legacy230ParseProfile(JSON.stringify(payload));
        expect(legacy).toEqual({ ok: false, error: '不是有效的创新队考试配置方案' });

        // 旧 .cxdprofile v1 导出结构保持不变，不含 schemaVersion，不写入 timeWindow
        const profile = store.buildProfilePayload();
        expect(profile.ok).toBe(true);
        expect(profile.payload.format).toBe('cxdprofile');
        expect(profile.payload.version).toBe(1);
        expect(profile.payload.schemaVersion).toBeUndefined();
        expect(JSON.stringify(profile.payload)).not.toContain('timeWindow');
        expect(store.parseProfileFile(JSON.stringify(profile.payload)).ok).toBe(true);

        // .cxdkh 解析保持不变
        const cxdkh = store.parseExamFile(
          JSON.stringify({ format: 'cxdkh', version: 1, exam: { name: '单场', url: 'https://a.example.com/' } })
        );
        expect(cxdkh.ok).toBe(true);
        expect(cxdkh.exam.name).toBe('单场');
      }
    );
  });

  test('版本比较、时间窗口解析与配置校验错误分支', () => {
    expect(store.compareVersions('2.4.0', '2.4.0')).toBe(0);
    expect(store.compareVersions('2.5.0', '2.4.0')).toBe(1);
    expect(store.compareVersions('2.4.0', '2.5.0')).toBe(-1);
    expect(store.compareVersions('2.4.0-dev.1', '2.4.0')).toBe(-1);
    expect(store.compareVersions('2.4.0', '2.4.0-dev.1')).toBe(1);
    expect(store.compareVersions('2.4.0+build.1', '2.4.0')).toBe(0);
    expect(store.compareVersions('invalid', '2.4.0')).toBe(null);
    expect(store.isValidVersion('2.4.0')).toBe(true);
    expect(store.isValidVersion('2.4')).toBe(false);

    expect(store.normalizeExportTimeWindow('', '')).toEqual({ ok: true, timeWindow: null });
    expect(store.normalizeExportTimeWindow('2026-12-20T09:00:00+08:00', '')).toEqual({
      ok: false,
      error: '请同时填写开始时间和结束时间'
    });
    expect(store.normalizeExportTimeWindow('2026-12-20T11:00:00+08:00', '2026-12-20T09:00:00+08:00')).toEqual({
      ok: false,
      error: '结束时间必须晚于开始时间'
    });
    expect(
      store.normalizeExportTimeWindow('2026-12-20T09:00:00+08:00', '2026-12-20T11:00:00+08:00').ok
    ).toBe(true);

    expect(store.validatePackageTimeWindow(null)).toEqual({ ok: true, timeWindow: null });
    expect(store.validatePackageTimeWindow({ start: '2026-12-20T09:00:00', end: '2026-12-20T11:00:00' }).ok).toBe(false);
    expect(
      store.validatePackageTimeWindow({
        start: '2026-12-20T11:00:00+08:00',
        end: '2026-12-20T09:00:00+08:00'
      }).ok
    ).toBe(false);

    const base = {
      format: 'cxdexam-package',
      version: 2,
      schemaVersion: 2,
      package: {
        packageId: 'p-1',
        appVersion: '2.4.0',
        minClientVersion: '2.4.0',
        description: '',
        timeWindow: null,
        entry: { examIndex: 0, examName: '考试', examUrl: 'https://exam.example.com/' },
        installer: {
          file: 'installer/ChuangxinExamSystem-Setup-2.4.0.exe',
          originalName: 'orig.exe',
          version: '2.4.0',
          size: 10,
          sha256: 'a'.repeat(64),
          sha512: 'b'.repeat(128)
        }
      },
      settings: {},
      exams: [{ name: '考试', url: 'https://exam.example.com/', icon: '' }]
    };

    const high = JSON.parse(JSON.stringify(base));
    high.schemaVersion = 4;
    high.version = 4;
    expect(store.parseExamPackageFile(JSON.stringify(high))).toEqual({
      ok: false,
      error: '考试包版本过高，请升级创新队考试系统后重试。'
    });

    // schema 2 的 timeWindow 映射为单场 + advisory
    const legacyWindow = JSON.parse(JSON.stringify(base));
    legacyWindow.package.timeWindow = {
      start: '2026-12-20T09:00:00+08:00',
      end: '2026-12-20T11:00:00+08:00'
    };
    const parsedLegacy = store.parseExamPackageFile(JSON.stringify(legacyWindow), { currentVersion: '2.5.0' });
    expect(parsedLegacy.ok).toBe(true);
    expect(parsedLegacy.schemaVersion).toBe(2);
    expect(parsedLegacy.sessions).toHaveLength(1);
    expect(parsedLegacy.sessions[0].sessionId).toBe('legacy-0');
    expect(parsedLegacy.sessions[0].window).toEqual({
      start: '2026-12-20T09:00:00+08:00',
      end: '2026-12-20T11:00:00+08:00',
      mode: 'advisory'
    });
    expect(parsedLegacy.timeWindow.mode).toBe('advisory');

    const badFormat = JSON.parse(JSON.stringify(base));
    badFormat.format = 'cxdprofile';
    expect(store.parseExamPackageFile(JSON.stringify(badFormat)).error).toContain('格式或版本无效');

    const noExam = JSON.parse(JSON.stringify(base));
    noExam.exams = [];
    expect(store.parseExamPackageFile(JSON.stringify(noExam))).toEqual({
      ok: false,
      error: '考试包必须且只能包含一场有效考试。'
    });

    const twoExams = JSON.parse(JSON.stringify(base));
    twoExams.exams.push({ name: '考试2', url: 'https://exam2.example.com/', icon: '' });
    expect(store.parseExamPackageFile(JSON.stringify(twoExams)).error).toBe('考试包必须且只能包含一场有效考试。');

    const entryMismatch = JSON.parse(JSON.stringify(base));
    entryMismatch.package.entry.examName = '其他';
    expect(store.parseExamPackageFile(JSON.stringify(entryMismatch)).error).toBe(
      '考试包入口与考试信息不一致，请联系组织者重新获取考试包。'
    );

    const badWindow = JSON.parse(JSON.stringify(base));
    badWindow.package.timeWindow = { start: 'bad', end: 'bad' };
    expect(store.parseExamPackageFile(JSON.stringify(badWindow)).error).toBe(
      '考试包时间窗口格式无效，请联系组织者重新获取考试包。'
    );

    const lowClient = store.parseExamPackageFile(JSON.stringify(base), { currentVersion: '2.3.0' });
    expect(lowClient.ok).toBe(false);
    expect(lowClient.error).toContain('版本过低');

    expect(store.parseExamPackageFile('{bad json').ok).toBe(false);
  });

  test('覆盖 / 追加同 URL 幂等 / 黑名单保留 / 原子失败', () => {
    withTempData(
      {
        theme: 'light',
        launchOnBoot: false,
        windowBounds: { width: 1000, height: 700, x: 10, y: 20, maximized: false },
        lastView: 'settings',
        examOrder: ['old1', 'old2'],
        exams: [
          {
            id: 'old1',
            name: '旧考试',
            url: 'https://package-exam.example.com/',
            icon: '',
            createdAt: 100,
            lastUsedAt: 20
          },
          { id: 'old2', name: '另一场', url: 'https://other.example.com/', icon: '', createdAt: 200 }
        ]
      },
      (dir) => {
        const parts = require('./helpers/package').buildPackageParts({
          examName: '考试包考试',
          examUrl: 'https://package-exam.example.com/',
          settings: { theme: 'dark', accentColor: 'green', uiScale: 125, patrolEnabled: false },
          timeWindow: null
        });
        const parsed = store.parseExamPackageFile(JSON.stringify(parts.payload), { currentVersion: '2.4.0' });
        expect(parsed.ok).toBe(true);

        // 追加：同 URL 更新原条目，保留 id/createdAt/位置
        const appended = store.importExamPackage(parsed, 'append');
        expect(appended.ok).toBe(true);
        expect(appended.mode).toBe('append');
        let data = readData(dir);
        expect(data.exams).toHaveLength(2);
        expect(data.exams.map((item) => item.id)).toEqual(['old1', 'old2']);
        expect(data.exams[0].name).toBe('考试包考试');
        expect(data.exams[0].createdAt).toBe(100);
        expect(data.exams[0].lastUsedAt).toBe(20);
        expect(data.examOrder).toEqual(['old1', 'old2']);
        expect(data.theme).toBe('dark');
        expect(data.accentColor).toBe('green');
        expect(data.uiScale).toBe(125);
        expect(data.patrolEnabled).toBe(false);
        expect(data.launchOnBoot).toBe(false);
        expect(data.lastView).toBe('settings');
        expect(data.windowBounds).toMatchObject({ width: 1000, height: 700 });
        expect(fs.existsSync(path.join(dir, 'backups'))).toBe(true);

        // 再次追加仍不产生重复
        const appendedAgain = store.importExamPackage(parsed, 'append');
        expect(appendedAgain.ok).toBe(true);
        data = readData(dir);
        expect(data.exams).toHaveLength(2);
        expect(data.exams[0].id).toBe('old1');

        // 覆盖：只留包内这一场，生成新 id 与顺序
        const overwritten = store.importExamPackage(parsed, 'overwrite');
        expect(overwritten.ok).toBe(true);
        expect(overwritten.mode).toBe('overwrite');
        data = readData(dir);
        expect(data.exams).toHaveLength(1);
        expect(data.exams[0].name).toBe('考试包考试');
        expect(data.exams[0].id).not.toBe('old1');
        expect(data.examOrder).toEqual([data.exams[0].id]);
        expect(data.launchOnBoot).toBe(false);
        expect(data.lastView).toBe('settings');

        // 原子失败：写入失败时不部分写入
        const beforeFail = fs.readFileSync(path.join(dir, 'data.json'), 'utf8');
        const fsModule = require('fs');
        const originalWrite = fsModule.writeFileSync;
        const originalRename = fsModule.renameSync;
        const dataFile = path.join(dir, 'data.json');
        fsModule.writeFileSync = function patchedWrite(target, ...args) {
          if (String(target).includes('data.json')) {
            const error = new Error('模拟写入失败');
            error.code = 'EACCES';
            throw error;
          }
          return originalWrite.call(fsModule, target, ...args);
        };
        fsModule.renameSync = function patchedRename(source, target, ...args) {
          if (String(target).includes('data.json')) {
            const error = new Error('模拟重命名失败');
            error.code = 'EACCES';
            throw error;
          }
          return originalRename.call(fsModule, source, target, ...args);
        };
        try {
          const another = require('./helpers/package').buildPackageParts({
            examName: '失败考试',
            examUrl: 'https://fail.example.com/'
          });
          const anotherParsed = store.parseExamPackageFile(JSON.stringify(another.payload), {
            currentVersion: '2.4.0'
          });
          const failed = store.importExamPackage(anotherParsed, 'append');
          expect(failed).toEqual({ ok: false, error: '保存失败，请检查磁盘或安全软件后重试' });
        } finally {
          fsModule.writeFileSync = originalWrite;
          fsModule.renameSync = originalRename;
        }
        expect(fs.readFileSync(dataFile, 'utf8')).toBe(beforeFail);

        // 旧 v1 方案导入语义不变
        const v1 = JSON.stringify({
          format: 'cxdprofile',
          version: 1,
          settings: { theme: 'light' },
          exams: [{ name: '旧方案考试', url: 'https://legacy.example.com/' }]
        });
        const parsedV1 = store.parseProfileFile(v1);
        expect(parsedV1.ok).toBe(true);
        const importedV1 = store.importProfile(parsedV1);
        expect(importedV1.ok).toBe(true);
      }
    );
  });

  test('zip 路径穿越、重复条目、额外文件、清单不一致与不安全路径均被拒绝', () => {
    const dir = createTempDataDir();
    try {
      const parts = require('./helpers/package').buildPackageParts({
        examName: '校验考试',
        examUrl: 'https://verify.example.com/'
      });
      const entries = parts.built.entries;

      expect(() => examPackage.createZip([{ path: '../evil.txt', data: Buffer.from('x') }])).toThrow();
      expect(() => examPackage.createZip([{ path: '/abs.txt', data: Buffer.from('x') }])).toThrow();
      expect(() => examPackage.createZip([{ path: 'a\\b.txt', data: Buffer.from('x') }])).toThrow();
      expect(() => examPackage.createZip([{ path: 'a:b.txt', data: Buffer.from('x') }])).toThrow();
      expect(() =>
        examPackage.createZip([
          { path: 'a.txt', data: Buffer.from('1') },
          { path: 'a.txt', data: Buffer.from('2') }
        ])
      ).toThrow();
      expect(store.isSafePackageRelativePath('../evil')).toBe(false);
      expect(store.isSafePackageRelativePath('installer/con.exe')).toBe(false);
      expect(store.isSafePackageRelativePath('installer/ok.exe')).toBe(true);

      // 路径穿越 zip
      const traversalZip = createRawStoredZip([{ path: '../evil.txt', data: Buffer.from('x') }]);
      const traversalPath = path.join(dir, 'traversal.zip');
      fs.writeFileSync(traversalPath, traversalZip);
      const traversalResult = examPackage.validatePackageFromPath(traversalPath, { currentVersion: '2.4.0' });
      expect(traversalResult.ok).toBe(false);
      expect(traversalResult.error).toBe('考试包文件不完整或已损坏，请联系组织者重新获取考试包。');

      // 重复条目 raw zip
      const dupZip = createRawStoredZip([
        { path: 'a.txt', data: Buffer.from('1') },
        { path: 'a.txt', data: Buffer.from('2') }
      ]);
      const dupPath = path.join(dir, 'dup.zip');
      fs.writeFileSync(dupPath, dupZip);
      expect(examPackage.validatePackageFromPath(dupPath, { currentVersion: '2.4.0' }).ok).toBe(false);

      // 损坏安装包字节
      const damagedEntries = require('./helpers/package').cloneEntries(entries);
      const installerEntry = damagedEntries.find((item) => item.path.startsWith('installer/'));
      installerEntry.data[10] = installerEntry.data[10] ^ 0xff;
      const damagedDir = path.join(dir, 'damaged');
      require('./helpers/package').writeEntriesDir(damagedDir, damagedEntries);
      const damagedResult = examPackage.validatePackageFromPath(damagedDir, { currentVersion: '2.4.0' });
      expect(damagedResult.ok).toBe(false);
      expect(damagedResult.error).toContain('不完整或已损坏');

      // 额外未知文件
      const extraDir = path.join(dir, 'extra');
      require('./helpers/package').writeEntriesDir(extraDir, entries);
      fs.writeFileSync(path.join(extraDir, 'extra.txt'), 'extra');
      expect(examPackage.validatePackageFromPath(extraDir, { currentVersion: '2.4.0' }).ok).toBe(false);

      // 清单与配置不一致（description 不同，重算哈希后仍应报不一致）
      const mismatched = repackWithEdits(entries, {
        editConfig(payload) {
          payload.package.description = '配置中被改写的说明';
        }
      });
      const mismatchDir = path.join(dir, 'mismatch');
      require('./helpers/package').writeEntriesDir(mismatchDir, mismatched);
      const mismatchResult = examPackage.validatePackageFromPath(mismatchDir, { currentVersion: '2.4.0' });
      expect(mismatchResult.ok).toBe(false);
      expect(mismatchResult.error).toBe('考试包清单与配置不一致，请联系组织者重新获取考试包。');

      // schemaVersion 过高
      const tooHigh = repackWithEdits(entries, {
        editConfig(payload) {
          payload.schemaVersion = 4;
          payload.version = 4;
        },
        editManifest(manifest) {
          manifest.schemaVersion = 4;
          manifest.version = 4;
        }
      });
      const highDir = path.join(dir, 'high');
      require('./helpers/package').writeEntriesDir(highDir, tooHigh);
      const highResult = examPackage.validatePackageFromPath(highDir, { currentVersion: '2.4.0' });
      expect(highResult.ok).toBe(false);
      expect(highResult.error).toContain('版本过高');

      // 入口不一致
      const entryMismatch = repackWithEdits(entries, {
        editConfig(payload) {
          payload.package.entry.examName = '另一个入口名';
        }
      });
      const entryDir = path.join(dir, 'entry-mismatch');
      require('./helpers/package').writeEntriesDir(entryDir, entryMismatch);
      const entryResult = examPackage.validatePackageFromPath(entryDir, { currentVersion: '2.4.0' });
      expect(entryResult.ok).toBe(false);
      expect(entryResult.error).toBe('考试包入口与考试信息不一致，请联系组织者重新获取考试包。');

      // 时间窗口非法
      const badWindow = repackWithEdits(entries, {
        editConfig(payload) {
          payload.package.timeWindow = { start: 'not-a-date', end: 'also-bad' };
        }
      });
      const badWindowDir = path.join(dir, 'bad-window');
      require('./helpers/package').writeEntriesDir(badWindowDir, badWindow);
      const badWindowResult = examPackage.validatePackageFromPath(badWindowDir, { currentVersion: '2.4.0' });
      expect(badWindowResult.ok).toBe(false);
      expect(badWindowResult.error).toContain('时间窗口格式无效');

      // 正常 zip 可校验
      const okZip = path.join(dir, 'ok.zip');
      writePackageZip(okZip, { examName: '正常考试', examUrl: 'https://ok.example.com/' });
      const okResult = examPackage.validatePackageFromPath(okZip, { currentVersion: '2.4.0' });
      expect(okResult.ok).toBe(true);
      expect(okResult.sourceType).toBe('zip');
    } finally {
      removeDir(dir);
    }
  });

  test('导出流程：成功、版本不一致、下载失败、安装包校验失败、取消、回读校验失败与临时清理', async () => {
    const dir = createTempDataDir();
    seedData(dir, {
      exams: [
        { id: 'e1', name: '导出考试', url: 'https://export.example.com/', icon: '', createdAt: 100 },
        { id: 'e2', name: '其他考试', url: 'https://other.example.com/', icon: '', createdAt: 200 }
      ]
    });
    const previous = process.env.EXAM_DATA_DIR;
    process.env.EXAM_DATA_DIR = dir;
    let server;
    try {
      // 成功
      server = await startMockUpdateServer({ mode: 'ok' });
      const outPath = path.join(dir, 'out.zip');
      const stages = [];
      const exported = await examPackage.exportExamPackage({
        appVersion: '2.5.0',
        sessions: [
          {
            examId: 'e1',
            start: '2026-12-20T09:00:00+08:00',
            end: '2026-12-20T11:00:00+08:00',
            mode: 'strict'
          }
        ],
        description: '导出说明',
        targetPath: outPath,
        fetchImpl: global.fetch,
        serverUrl: server.url,
        allowInsecureHttp: true,
        onProgress: (progress) => stages.push(progress.stage)
      });
      expect(exported.ok).toBe(true);
      expect(exported.bytes).toBeGreaterThan(0);
      expect(stages).toContain('downloading');
      expect(stages[stages.length - 1]).toBe('done');
      expect(server.requests).toContain('/config');
      expect(server.requests).toContain('/update/latest.yml');
      expect(server.requests).toContain('/update/installer.exe');

      const zipBuffer = fs.readFileSync(outPath);
      const zip = examPackage.readZip(zipBuffer);
      expect(Array.from(zip.files.keys()).sort()).toEqual(
        [
          '一键开考.cmd',
          'start-exam.ps1',
          'exam-package.json',
          'exam-package.cxdprofile',
          'README.txt',
          'SHA256SUMS.txt',
          'installer/ChuangxinExamSystem-Setup-2.5.0.exe'
        ].sort()
      );
      // cmd 纯 ASCII；ps1 与 README 为 UTF-8 BOM
      expect(/^[\x00-\x7f]*$/.test(zip.files.get('一键开考.cmd').toString('utf8'))).toBe(true);
      expect(Array.from(zip.files.get('start-exam.ps1').subarray(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
      expect(Array.from(zip.files.get('README.txt').subarray(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
      const manifest = examPackage.parseManifest(zip.files.get('exam-package.json').toString('utf8'));
      expect(manifest.schemaVersion).toBe(3);
      expect(manifest.appVersion).toBe('2.5.0');
      expect(manifest.minClientVersion).toBe('2.5.0');
      expect(manifest.installer.originalName).toBe('installer.exe');
      expect(manifest.sessions).toHaveLength(1);
      expect(manifest.sessions[0].window.mode).toBe('strict');
      const config = JSON.parse(zip.files.get('exam-package.cxdprofile').toString('utf8'));
      expect(config.format).toBe('cxdexam-package');
      expect(config.version).toBe(3);
      expect(config.schemaVersion).toBe(3);
      expect(config.exams).toHaveLength(1);
      expect(config.exams[0].name).toBe('导出考试');
      expect(config.package.sessions).toHaveLength(1);
      expect(config.package.sessions[0].window.mode).toBe('strict');
      expect(Object.keys(config.settings)).toHaveLength(22);
      expect(config.settings.windowBounds).toBeUndefined();
      expect(config.settings.launchOnBoot).toBeUndefined();
      const readme = zip.files.get('README.txt').toString('utf8');
      expect(readme).toContain('导出说明');
      expect(readme).toContain('建议进入时间段');
      expect(readme).toContain('严格时间窗口');
      expect(readme).toContain('设备彩排');
      expect(readme).toContain('不计成绩');
      expect(readme).toContain('AGPL');
      const verified = examPackage.verifyPackageFiles(zip.files, {
        directories: zip.directories,
        currentVersion: '2.5.0'
      });
      expect(verified.ok).toBe(true);
      expect(exported.sessionCount).toBe(1);
      expect(exported.strictWindowCount).toBe(1);

      // 临时目录无残留（只检查我们本次导出新产生的 cxd-exam-package-* 目录）
      const tmpBefore = new Set(
        fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('cxd-exam-package-'))
      );
      await server.close();
      server = null;

      // 版本不一致
      server = await startMockUpdateServer({ mode: 'version-mismatch' });
      const mismatchPath = path.join(dir, 'mismatch.zip');
      await expect(
        examPackage.exportExamPackage({
          appVersion: '2.5.0',
          examId: 'e1',
          targetPath: mismatchPath,
          fetchImpl: global.fetch,
          serverUrl: server.url,
          allowInsecureHttp: true
        })
      ).rejects.toMatchObject({ code: 'version-mismatch', message: expect.stringContaining('不一致') });
      expect(fs.existsSync(mismatchPath)).toBe(false);
      expect(server.requests).not.toContain('/update/installer.exe');
      await server.close();
      server = null;

      // 下载失败（404）
      server = await startMockUpdateServer({ mode: 'installer-404' });
      const failDownloadPath = path.join(dir, 'fail-download.zip');
      await expect(
        examPackage.exportExamPackage({
          appVersion: '2.5.0',
          examId: 'e1',
          targetPath: failDownloadPath,
          fetchImpl: global.fetch,
          serverUrl: server.url,
          allowInsecureHttp: true
        })
      ).rejects.toMatchObject({ code: 'download', message: expect.stringContaining('下载安装包失败') });
      expect(fs.existsSync(failDownloadPath)).toBe(false);
      expect(fs.existsSync(`${failDownloadPath}.part-anything`)).toBe(false);
      await server.close();
      server = null;

      // 获取更新配置失败
      server = await startMockUpdateServer({ mode: 'config-error' });
      await expect(
        examPackage.exportExamPackage({
          appVersion: '2.5.0',
          examId: 'e1',
          targetPath: path.join(dir, 'config-error.zip'),
          fetchImpl: global.fetch,
          serverUrl: server.url,
          allowInsecureHttp: true
        })
      ).rejects.toMatchObject({ message: '无法获取官方更新信息，请检查网络后重试' });
      await server.close();
      server = null;

      // 清单缺少校验信息
      server = await startMockUpdateServer({ mode: 'latest-missing' });
      await expect(
        examPackage.exportExamPackage({
          appVersion: '2.5.0',
          examId: 'e1',
          targetPath: path.join(dir, 'latest-missing.zip'),
          fetchImpl: global.fetch,
          serverUrl: server.url,
          allowInsecureHttp: true
        })
      ).rejects.toMatchObject({ message: '官方更新清单缺少安装包或校验信息，无法生成考试包' });
      await server.close();
      server = null;

      // 哈希校验失败
      server = await startMockUpdateServer({ mode: 'bad-hash' });
      const badHashPath = path.join(dir, 'bad-hash.zip');
      await expect(
        examPackage.exportExamPackage({
          appVersion: '2.5.0',
          examId: 'e1',
          targetPath: badHashPath,
          fetchImpl: global.fetch,
          serverUrl: server.url,
          allowInsecureHttp: true
        })
      ).rejects.toMatchObject({ message: '安装包校验失败，请重试或联系管理员' });
      expect(fs.existsSync(badHashPath)).toBe(false);
      await server.close();
      server = null;

      // PE 文件头校验失败（MZ）
      server = await startMockUpdateServer({ mode: 'bad-mz' });
      const badMzPath = path.join(dir, 'bad-mz.zip');
      await expect(
        examPackage.exportExamPackage({
          appVersion: '2.5.0',
          examId: 'e1',
          targetPath: badMzPath,
          fetchImpl: global.fetch,
          serverUrl: server.url,
          allowInsecureHttp: true
        })
      ).rejects.toMatchObject({ message: '安装包校验失败，请重试或联系管理员' });
      expect(fs.existsSync(badMzPath)).toBe(false);
      await server.close();
      server = null;

      // 取消下载
      server = await startMockUpdateServer({ mode: 'slow' });
      const cancelPath = path.join(dir, 'cancel.zip');
      const controller = new AbortController();
      await expect(
        examPackage.exportExamPackage({
          appVersion: '2.5.0',
          examId: 'e1',
          targetPath: cancelPath,
          fetchImpl: global.fetch,
          serverUrl: server.url,
          allowInsecureHttp: true,
          signal: controller.signal,
          onProgress: (progress) => {
            if (progress.stage === 'downloading' && progress.transferred > 0) {
              controller.abort();
            }
          }
        })
      ).rejects.toMatchObject({ code: 'cancelled', message: '已取消导出考试包' });
      expect(fs.existsSync(cancelPath)).toBe(false);
      await server.close();
      server = null;

      // 回读校验失败（测试钩子）
      server = await startMockUpdateServer({ mode: 'ok' });
      const corruptPath = path.join(dir, 'corrupt.zip');
      await expect(
        examPackage.exportExamPackage({
          appVersion: '2.5.0',
          examId: 'e1',
          targetPath: corruptPath,
          fetchImpl: global.fetch,
          serverUrl: server.url,
          allowInsecureHttp: true,
          corruptVerifyForTest: true
        })
      ).rejects.toMatchObject({
        code: 'verify-zip',
        message: '考试包生成校验失败，已清理临时文件'
      });
      expect(fs.existsSync(corruptPath)).toBe(false);
      await server.close();
      server = null;

      // 启动清理超过 24 小时的临时目录
      const staleRoot = path.join(dir, 'tmp-root');
      fs.mkdirSync(staleRoot, { recursive: true });
      const oldDir = path.join(staleRoot, 'cxd-exam-package-old');
      const freshDir = path.join(staleRoot, 'cxd-exam-package-fresh');
      const otherDir = path.join(staleRoot, 'other-dir');
      fs.mkdirSync(oldDir);
      fs.mkdirSync(freshDir);
      fs.mkdirSync(otherDir);
      const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
      fs.utimesSync(oldDir, oldTime, oldTime);
      fs.utimesSync(otherDir, oldTime, oldTime);
      const removed = examPackage.cleanupStaleTempDirs({ tmpRoot: staleRoot, maxAgeMs: 24 * 60 * 60 * 1000 });
      expect(removed).toEqual(['cxd-exam-package-old']);
      expect(fs.existsSync(oldDir)).toBe(false);
      expect(fs.existsSync(freshDir)).toBe(true);
      expect(fs.existsSync(otherDir)).toBe(true);

      // 本次导出未在系统临时目录留下新的 cxd-exam-package-* 残留
      const tmpAfter = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('cxd-exam-package-'));
      tmpAfter.forEach((name) => expect(tmpBefore.has(name)).toBe(true));

      // 默认文件名规则
      const stamp = examPackage.formatShanghaiStamp(new Date('2026-12-19T00:30:00Z'));
      expect(stamp).toBe('20261219-0830');
      expect(examPackage.sanitizePackageExamName('  a<b>:c?.  ')).toBe('a_b__c_');
      expect(examPackage.sanitizePackageExamName('CON')).toBe('_CON');
      expect(examPackage.sanitizePackageExamName('')).toBe('考试');
      expect(examPackage.sanitizePackageExamName('长'.repeat(50))).toHaveLength(40);
      expect(examPackage.buildDefaultPackageFileName('选拔考试', '2.4.0', new Date('2026-12-19T00:30:00Z'))).toBe(
        '创新队考试包-选拔考试-v2.4.0-20261219-0830.zip'
      );
      expect(examPackage.buildPackageFileName(['考试一', '考试二', '考试三'], '2.5.0', new Date('2026-12-19T00:30:00Z'))).toBe(
        '创新队考试包-多场次3场-v2.5.0-20261219-0830.zip'
      );
      expect(examPackage.buildPackageFileName(['唯一考试'], '2.5.0', new Date('2026-12-19T00:30:00Z'))).toBe(
        '创新队考试包-唯一考试-v2.5.0-20261219-0830.zip'
      );
    } finally {
      if (server) await server.close();
      if (previous === undefined) delete process.env.EXAM_DATA_DIR;
      else process.env.EXAM_DATA_DIR = previous;
      removeDir(dir);
    }
  });
});

/* =========================================================
   Electron E2E：导出 UI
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

test('设置页导出考试包：表单校验、默认文件名、进度与成功写出完整 zip', async () => {
  mockFeed = await startMockUpdateServer({ mode: 'ok' });
  dataDir = createTempDataDir();
  seedData(dataDir, {
    theme: 'light',
    launchOnBoot: true,
    windowBounds: { width: 1100, height: 720, x: 10, y: 10, maximized: false },
    exams: [
      { id: 'exam-1', name: '2026 冬季选拔', url: 'https://exam.example.com/', icon: '', createdAt: 100 }
    ]
  });
  const launched = await launchApp({
    dataDir,
    env: { EXAM_UPDATE_SERVER: mockFeed.url }
  });
  app = launched.app;
  page = launched.page;

  await page.click('#btnSettings');
  await expect(page.locator('#viewSettings')).toBeVisible();
  await page.click('#btnExportExamPackage');
  await expect(page.locator('#packageExportModal')).toBeVisible();

  // 仅列出自定义考试，不含内置考试；默认勾选第一场
  const examListText = await page.locator('#packageExamList').textContent();
  expect(examListText).toContain('2026 冬季选拔');
  expect(examListText).not.toContain('创新队测试网页');
  await expect(page.locator('#packageExamList input[data-package-exam="exam-1"]')).toBeChecked();

  // 严格模式缺时间
  await page.selectOption('select[data-window-mode="exam-1"]', 'strict');
  await page.click('#btnPackageExportSubmit');
  await expect(page.locator('#packageWindowError')).toHaveText('严格时间窗口必须填写开始时间和结束时间');

  // 只填开始时间
  await page.fill('input[data-window-start="exam-1"]', '2026-12-20T09:00');
  await page.click('#btnPackageExportSubmit');
  await expect(page.locator('#packageWindowError')).toHaveText('请同时填写开始时间和结束时间');

  // 结束早于开始
  await page.fill('input[data-window-end="exam-1"]', '2026-12-20T08:00');
  await page.click('#btnPackageExportSubmit');
  await expect(page.locator('#packageWindowError')).toHaveText('结束时间必须晚于开始时间');

  // 正确填写并生成
  await page.fill('input[data-window-end="exam-1"]', '2026-12-20T11:00');
  await page.fill('#packageDescription', '冬季选拔说明');
  await expect(page.locator('#packageDescriptionCount')).toHaveText('6');
  const outputPath = path.join(dataDir, '导出 考试包');
  await setSavePath(app, outputPath);
  await page.click('#btnPackageExportSubmit');
  await expect(page.locator('#packageExportSuccessView')).toBeVisible({ timeout: 30 * 1000 });
  await expect(page.locator('#packageExportSuccessName')).toHaveText('导出 考试包.zip');
  await expect(page.locator('#packageExportSuccessDetail')).toContainText('版本：v2.5.0');
  await expect(page.locator('#packageExportSuccessDetail')).toContainText('场次：1 场');
  const finalPath = `${outputPath}.zip`;
  expect(fs.existsSync(finalPath)).toBe(true);

  const dialogs = await getDialogs(app);
  const saveDialog = dialogs.find((item) => item.title === '导出考试包');
  expect(saveDialog).toBeTruthy();
  expect(path.basename(saveDialog.defaultPath)).toMatch(
    /^创新队考试包-2026 冬季选拔-v2\.5\.0-\d{8}-\d{4}\.zip$/
  );

  const zip = examPackage.readZip(fs.readFileSync(finalPath));
  expect(zip.files.has('一键开考.cmd')).toBe(true);
  expect(zip.files.has('start-exam.ps1')).toBe(true);
  expect(zip.files.has('exam-package.json')).toBe(true);
  expect(zip.files.has('exam-package.cxdprofile')).toBe(true);
  expect(zip.files.has('installer/ChuangxinExamSystem-Setup-2.5.0.exe')).toBe(true);
  expect(zip.files.has('README.txt')).toBe(true);
  expect(zip.files.has('SHA256SUMS.txt')).toBe(true);
  const config = JSON.parse(zip.files.get('exam-package.cxdprofile').toString('utf8'));
  expect(config.format).toBe('cxdexam-package');
  expect(config.version).toBe(3);
  expect(config.schemaVersion).toBe(3);
  expect(config.exams).toHaveLength(1);
  expect(config.exams[0].name).toBe('2026 冬季选拔');
  expect(Object.keys(config.settings)).toHaveLength(22);
  expect(config.settings.windowBounds).toBeUndefined();
  expect(config.settings.launchOnBoot).toBeUndefined();
  expect(config.settings.lastView).toBeUndefined();
  expect(config.package.description).toBe('冬季选拔说明');
  expect(config.package.sessions).toHaveLength(1);
  expect(config.package.sessions[0].window.start).toMatch(/^2026-12-20T09:00:00[+-]\d{2}:\d{2}$/);
  expect(config.package.sessions[0].window.end).toMatch(/^2026-12-20T11:00:00[+-]\d{2}:\d{2}$/);
  expect(config.package.sessions[0].window.mode).toBe('strict');
  const readme = zip.files.get('README.txt').toString('utf8');
  expect(readme).toContain('冬季选拔说明');
  expect(examPackage.sha512Hex(zip.files.get(config.package.installer.file))).toBe(config.package.installer.sha512);
  expect(examPackage.verifyPackageFiles(zip.files, { currentVersion: '2.5.0' }).ok).toBe(true);

  // 审计日志
  const audit = readAuditLogs(dataDir).filter((entry) => entry.event === 'exam-package-export');
  expect(audit).toHaveLength(1);
  expect(audit[0].detail).toMatchObject({
    examId: 'exam-1',
    examName: '2026 冬季选拔',
    appVersion: '2.5.0',
    schemaVersion: 3,
    sessionCount: 1,
    strictWindowCount: 1,
    examNames: ['2026 冬季选拔']
  });
  // 没有 .part 残留
  const leftovers = fs.readdirSync(dataDir).filter((name) => name.includes('.part-'));
  expect(leftovers).toEqual([]);
});

test('无自定义考试时导出按钮禁用并提示空态；保存对话框取消不下载', async () => {
  mockFeed = await startMockUpdateServer({ mode: 'ok' });
  dataDir = createTempDataDir();
  seedData(dataDir, { exams: [] });
  const launched = await launchApp({ dataDir, env: { EXAM_UPDATE_SERVER: mockFeed.url } });
  app = launched.app;
  page = launched.page;

  await page.click('#btnSettings');
  await page.click('#btnExportExamPackage');
  await expect(page.locator('#packageExamEmpty')).toBeVisible();
  await expect(page.locator('#packageExamEmpty')).toHaveText('还没有自定义考试，请先新建考试');
  await expect(page.locator('#btnPackageExportSubmit')).toBeDisabled();
  await page.click('#btnPackageExportCancel');
  await expect(page.locator('#packageExportModal')).toBeHidden();

  // 添加一场考试后再次打开，取消保存对话框不开始下载
  await closeApp(app);
  app = null;
  dataDir = createTempDataDir();
  seedData(dataDir, {
    exams: [{ id: 'exam-1', name: '取消保存考试', url: 'https://exam.example.com/', icon: '', createdAt: 1 }]
  });
  const relaunched = await launchApp({ dataDir, env: { EXAM_UPDATE_SERVER: mockFeed.url } });
  app = relaunched.app;
  page = relaunched.page;
  await page.click('#btnSettings');
  await page.click('#btnExportExamPackage');
  await setSavePath(app, '');
  await page.click('#btnPackageExportSubmit');
  await expect(page.locator('#packageExportFormView')).toBeVisible();
  await expect(page.locator('#packageExportModal')).toBeVisible();
  await page.waitForTimeout(300);
  expect(mockFeed.requests).toHaveLength(0);
});

test('导出失败与回读校验失败展示错误且不产生输出文件（E2E）', async () => {
  mockFeed = await startMockUpdateServer({ mode: 'bad-hash' });
  dataDir = createTempDataDir();
  seedData(dataDir, {
    exams: [{ id: 'exam-1', name: '失败考试', url: 'https://exam.example.com/', icon: '', createdAt: 1 }]
  });
  const launched = await launchApp({ dataDir, env: { EXAM_UPDATE_SERVER: mockFeed.url } });
  app = launched.app;
  page = launched.page;
  await page.click('#btnSettings');
  await page.click('#btnExportExamPackage');
  const outputPath = path.join(dataDir, '失败输出.zip');
  await setSavePath(app, outputPath);
  await page.click('#btnPackageExportSubmit');
  await expect(page.locator('#packageExportProgressError')).toBeVisible({ timeout: 20 * 1000 });
  await expect(page.locator('#packageExportProgressError')).toHaveText('安装包校验失败，请重试或联系管理员');
  expect(fs.existsSync(outputPath)).toBe(false);
  expect(fs.readdirSync(dataDir).filter((name) => name.includes('.part-'))).toEqual([]);
  await expect(page.locator('#btnPackageExportRetry')).toBeVisible();
  await expect(page.locator('#btnPackageExportDone')).toBeVisible();

  // 关闭后用回读校验失败钩子重新启动
  await closeApp(app);
  app = null;
  await mockFeed.close();
  mockFeed = await startMockUpdateServer({ mode: 'ok' });
  dataDir = createTempDataDir();
  seedData(dataDir, {
    exams: [{ id: 'exam-1', name: '回读失败考试', url: 'https://exam.example.com/', icon: '', createdAt: 1 }]
  });
  const second = await launchApp({
    dataDir,
    env: { EXAM_UPDATE_SERVER: mockFeed.url, EXAM_PACKAGE_TEST_CORRUPT: '1' }
  });
  app = second.app;
  page = second.page;
  await page.click('#btnSettings');
  await page.click('#btnExportExamPackage');
  const corruptOut = path.join(dataDir, '回读失败.zip');
  await setSavePath(app, corruptOut);
  await page.click('#btnPackageExportSubmit');
  await expect(page.locator('#packageExportProgressError')).toBeVisible({ timeout: 20 * 1000 });
  await expect(page.locator('#packageExportProgressError')).toHaveText('考试包生成校验失败，已清理临时文件');
  expect(fs.existsSync(corruptOut)).toBe(false);
});

test('导出下载中取消：提示已取消导出考试包、返回表单并清理临时文件', async () => {
  mockFeed = await startMockUpdateServer({ mode: 'slow' });
  dataDir = createTempDataDir();
  seedData(dataDir, {
    exams: [{ id: 'exam-1', name: '取消导出考试', url: 'https://exam.example.com/', icon: '', createdAt: 1 }]
  });
  const launched = await launchApp({ dataDir, env: { EXAM_UPDATE_SERVER: mockFeed.url } });
  app = launched.app;
  page = launched.page;
  await page.click('#btnSettings');
  await page.click('#btnExportExamPackage');
  const outputPath = path.join(dataDir, '取消导出.zip');
  await setSavePath(app, outputPath);
  await page.click('#btnPackageExportSubmit');
  await expect(page.locator('#packageExportProgressView')).toBeVisible();
  await expect(page.locator('#btnPackageExportAbort')).toBeVisible();
  await page.waitForTimeout(400);
  await page.click('#btnPackageExportAbort');
  await expect(page.locator('#packageExportFormView')).toBeVisible({ timeout: 15 * 1000 });
  const toast = page.locator('.toast').filter({ hasText: '已取消导出考试包' });
  await expect(toast).toHaveCount(1);
  expect(fs.existsSync(outputPath)).toBe(false);
  expect(fs.readdirSync(dataDir).filter((name) => name.includes('.part-'))).toEqual([]);
});

/* =========================================================
   Electron E2E：--exam-package 导入流程
   ========================================================= */

function importPackageSecondInstance(packagePath) {
  return app.evaluate((_, payload) => {
    return global.__examE2E.secondInstance(['ChuangxinExamSystem.exe', '--exam-package', payload]);
  }, packagePath);
}

function importPackageEqualsSecondInstance(packagePath) {
  return app.evaluate((_, payload) => {
    return global.__examE2E.secondInstance(['ChuangxinExamSystem.exe', '--exam-package=' + payload]);
  }, packagePath);
}

function stableDataSnapshot(dir) {
  const data = readData(dir) || {};
  const copy = { ...data };
  delete copy.windowBounds;
  return JSON.stringify(copy);
}

async function waitForExamWindow() {
  return app.waitForEvent('window', {
    predicate: (win) => !win.url().startsWith('file://'),
    timeout: 20 * 1000
  });
}

async function closeExamWindowViaEmergency(appRef) {
  await emergencyExitExam(appRef);
  await expect
    .poll(async () => (await windowStates(appRef)).filter((item) => item.url.startsWith('http')).length, {
      timeout: 15 * 1000
    })
    .toBe(0);
}

test('--exam-package <zip> 无自定义考试直接覆盖、设置快照生效、时间窗口外提示后直达考试', async () => {
  server = await startLocalServer('<html><body><div id="exam">考试页面</div></body></html>');
  dataDir = createTempDataDir();
  seedData(dataDir, {
    theme: 'light',
    accentColor: 'blue',
    uiScale: 100,
    launchOnBoot: false,
    windowBounds: { width: 1100, height: 720, x: 10, y: 10, maximized: false },
    lastView: 'settings',
    exams: []
  });
  const zipPath = path.join(dataDir, '包 考试包.zip');
  writePackageZip(zipPath, {
    examName: '包内直达考试',
    examUrl: server.url,
    notes: '',
    description: '包说明',
    timeWindow: {
      start: '2020-01-01T00:00:00+08:00',
      end: '2020-01-01T01:00:00+08:00'
    },
    settings: {
      theme: 'dark',
      accentColor: 'green',
      uiScale: 125,
      patrolEnabled: false,
      keyboardLockEnabled: false
    }
  });

  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;
  await page.waitForTimeout(300);
  const examWindowPromise = waitForExamWindow();
  await pushMessageResponses(app, [0]);
  await importPackageSecondInstance(zipPath);
  const examWindow = await examWindowPromise;
  await examWindow.waitForLoadState('load');

  await expect
    .poll(() => {
      const data = readData(dataDir);
      return data && data.exams.length === 1 ? data.exams[0].name : '';
    })
    .toBe('包内直达考试');
  const data = readData(dataDir);
  expect(data.theme).toBe('dark');
  expect(data.accentColor).toBe('green');
  expect(data.uiScale).toBe(125);
  expect(data.patrolEnabled).toBe(false);
  expect(data.keyboardLockEnabled).toBe(false);
  expect(data.launchOnBoot).toBe(false);
  expect(data.lastView).toBe('settings');
  expect(data.windowBounds).toBeTruthy();
  expect(data.windowBounds.width).toBeGreaterThan(0);
  expect(data.windowBounds.height).toBeGreaterThan(0);

  const dialogs = await getDialogs(app);
  expect(dialogs.some((item) => item.title === '导入考试包')).toBe(false);
  const windowDialog = dialogs.find((item) => item.title === '建议进入时间段');
  expect(windowDialog).toBeTruthy();
  expect(windowDialog.message).toContain('当前不在建议进入时间段');
  expect(windowDialog.message).toContain('仍可继续开考');
  expect(windowDialog.buttons).toEqual(['我知道了，继续开考']);

  await expect
    .poll(() => readAuditLogs(dataDir).filter((entry) => entry.event === 'exam-start' && entry.detail.source === 'package').length)
    .toBeGreaterThan(0);
  const importLog = readAuditLogs(dataDir).find((entry) => entry.event === 'exam-package-import');
  expect(importLog.detail).toMatchObject({
    source: 'second-instance',
    mode: 'overwrite',
    examName: '包内直达考试',
    appVersion: '2.4.0'
  });
  const startup = readRuntimeLogs(dataDir).filter((entry) => entry.event === 'startup-cli');
  const lastStartup = startup[startup.length - 1];
  expect(lastStartup).toMatchObject({ level: 'success' });
  expect(lastStartup.detail.args).toBe('--exam-package');
  expect(lastStartup.detail.package).toBe('包 考试包.zip');
});

test('--exam-package 已有自定义考试：追加（同 URL 幂等）、覆盖、取消', async () => {
  server = await startLocalServer('<html><body><div id="exam">考试页面</div></body></html>');
  dataDir = createTempDataDir();
  seedData(dataDir, {
    theme: 'light',
    exams: [
      { id: 'old-exam', name: '旧考试', url: 'https://old.example.com/', icon: '', createdAt: 100 }
    ]
  });
  const zipPath = path.join(dataDir, '操作考试包.zip');
  writePackageZip(zipPath, {
    examName: '包内考试',
    examUrl: server.url,
    notes: '',
    timeWindow: null,
    settings: { theme: 'dark' }
  });

  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;

  // 默认追加（response 1）
  let examWindowPromise = waitForExamWindow();
  await pushMessageResponses(app, [1]);
  await importPackageSecondInstance(zipPath);
  let examWindow = await examWindowPromise;
  await examWindow.waitForLoadState('load');
  await expect.poll(() => readData(dataDir).exams.map((item) => item.name).join(',')).toBe('包内考试,旧考试');
  let data = readData(dataDir);
  const firstImportedId = data.exams[0].id;
  expect(data.exams[1].id).toBe('old-exam');
  expect(readAuditLogs(dataDir).filter((entry) => entry.event === 'exam-package-import')).toHaveLength(1);
  const confirmDialog = (await getDialogs(app)).find((item) => item.title === '导入考试包');
  expect(confirmDialog.message).toBe('本机已有自定义考试，请选择导入方式');
  expect(confirmDialog.buttons).toEqual(['覆盖', '追加', '取消']);
  expect(confirmDialog.defaultId).toBe(1);
  expect(confirmDialog.cancelId).toBe(2);
  expect(confirmDialog.detail).toContain('覆盖：只保留考试包内的考试');
  expect(confirmDialog.detail).toContain('追加：保留现有自定义考试');
  await closeExamWindowViaEmergency(app);

  // 再次追加同一包：同 URL 更新原条目，不产生重复
  examWindowPromise = waitForExamWindow();
  await pushMessageResponses(app, [1]);
  await importPackageSecondInstance(zipPath);
  examWindow = await examWindowPromise;
  await examWindow.waitForLoadState('load');
  await expect.poll(() => readData(dataDir).exams.length).toBe(2);
  data = readData(dataDir);
  expect(data.exams[0].id).toBe(firstImportedId);
  expect(data.exams.map((item) => item.name)).toEqual(['包内考试', '旧考试']);
  expect(readAuditLogs(dataDir).filter((entry) => entry.event === 'exam-package-import')).toHaveLength(2);
  await closeExamWindowViaEmergency(app);

  // 覆盖（response 0）：只留包内考试
  examWindowPromise = waitForExamWindow();
  await pushMessageResponses(app, [0]);
  await importPackageSecondInstance(zipPath);
  examWindow = await examWindowPromise;
  await examWindow.waitForLoadState('load');
  await expect.poll(() => readData(dataDir).exams.length).toBe(1);
  data = readData(dataDir);
  expect(data.exams[0].name).toBe('包内考试');
  expect(data.exams[0].id).not.toBe(firstImportedId);
  expect(readAuditLogs(dataDir).filter((entry) => entry.event === 'exam-package-import').pop().detail.mode).toBe('overwrite');
  await closeExamWindowViaEmergency(app);

  // 取消（response 2）：不修改数据、不进入考试、提示已取消
  const beforeCancel = stableDataSnapshot(dataDir);
  const dialogsBefore = (await getDialogs(app)).length;
  await pushMessageResponses(app, [2]);
  await importPackageSecondInstance(zipPath);
  await expect
    .poll(async () => (await getDialogs(app)).length)
    .toBe(dialogsBefore + 1);
  const cancelDialog = (await getDialogs(app))[dialogsBefore];
  expect(cancelDialog.title).toBe('导入考试包');
  await expect.poll(() => page.locator('.toast').filter({ hasText: '已取消导入考试包' }).count()).toBe(1);
  await page.waitForTimeout(300);
  expect(stableDataSnapshot(dataDir)).toBe(beforeCancel);
  expect(readAuditLogs(dataDir).filter((entry) => entry.event === 'exam-package-import')).toHaveLength(3);
  expect((await windowStates(app)).filter((item) => item.url.startsWith('http'))).toHaveLength(0);
  const startup = readRuntimeLogs(dataDir).filter((entry) => entry.event === 'startup-cli').pop();
  expect(startup.message).toBe('已取消导入考试包');
});

test('--exam-package 支持已解压目录与 = 写法，时间窗口内不弹提示', async () => {
  server = await startLocalServer('<html><body><div id="exam">考试页面</div></body></html>');
  dataDir = createTempDataDir();
  seedData(dataDir, { exams: [] });
  const specialDir = path.join(dataDir, "包 目录 & ' #");
  writePackageDir(specialDir, {
    examName: '目录考试',
    examUrl: server.url,
    notes: '',
    timeWindow: {
      start: '2000-01-01T00:00:00+08:00',
      end: '2999-01-01T00:00:00+08:00'
    }
  });

  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;
  const examWindowPromise = waitForExamWindow();
  await importPackageEqualsSecondInstance(specialDir);
  const examWindow = await examWindowPromise;
  await examWindow.waitForLoadState('load');
  await expect.poll(() => readData(dataDir).exams.map((item) => item.name).join(',')).toBe('目录考试');
  const dialogs = await getDialogs(app);
  expect(dialogs.some((item) => item.title === '建议进入时间段')).toBe(false);
});

test('考试包异常：损坏/路径穿越/版本过高/入口不一致/清单不一致/时间窗口无效/冲突参数与日常入口引导', async () => {
  dataDir = createTempDataDir();
  seedData(dataDir, {
    theme: 'light',
    exams: [{ id: 'keep', name: '保持考试', url: 'https://keep.example.com/', icon: '', createdAt: 10 }]
  });
  const baseParts = require('./helpers/package').buildPackageParts({
    examName: '异常包考试',
    examUrl: 'https://bad.example.com/'
  });
  const entries = baseParts.built.entries;

  const traversalPath = path.join(dataDir, 'traversal.zip');
  fs.writeFileSync(
    traversalPath,
    createRawStoredZip([{ path: '../evil.txt', data: Buffer.from('x') }])
  );

  const highPath = path.join(dataDir, 'high.zip');
  fs.writeFileSync(
    highPath,
    examPackage.createZip(
      repackWithEdits(entries, {
        editConfig(payload) {
          payload.schemaVersion = 4;
          payload.version = 4;
        },
        editManifest(manifest) {
          manifest.schemaVersion = 4;
          manifest.version = 4;
        }
      })
    )
  );

  const entryMismatchPath = path.join(dataDir, 'entry.zip');
  fs.writeFileSync(
    entryMismatchPath,
    examPackage.createZip(
      repackWithEdits(entries, {
        editConfig(payload) {
          payload.package.entry.examName = '其他名称';
        }
      })
    )
  );

  const mismatchPath = path.join(dataDir, 'mismatch.zip');
  fs.writeFileSync(
    mismatchPath,
    examPackage.createZip(
      repackWithEdits(entries, {
        editConfig(payload) {
          payload.package.description = '被改写的描述';
        }
      })
    )
  );

  const badWindowPath = path.join(dataDir, 'bad-window.zip');
  fs.writeFileSync(
    badWindowPath,
    examPackage.createZip(
      repackWithEdits(entries, {
        editConfig(payload) {
          payload.package.timeWindow = { start: 'bad', end: 'bad' };
        }
      })
    )
  );

  const damagedEntries = require('./helpers/package').cloneEntries(entries);
  const installerEntry = damagedEntries.find((item) => item.path.startsWith('installer/'));
  installerEntry.data[20] = installerEntry.data[20] ^ 0xff;
  const damagedPath = path.join(dataDir, 'damaged.zip');
  fs.writeFileSync(damagedPath, examPackage.createZip(damagedEntries));

  const extraDir = path.join(dataDir, 'extra-dir');
  require('./helpers/package').writeEntriesDir(extraDir, entries);
  fs.writeFileSync(path.join(extraDir, 'extra.txt'), 'extra');

  const configFile = path.join(dataDir, '包配置.cxdprofile');
  fs.writeFileSync(
    configFile,
    entries.find((item) => item.path === 'exam-package.cxdprofile').data
  );

  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;
  await page.waitForTimeout(500);
  const before = stableDataSnapshot(dataDir);
  const dialogsBefore = (await getDialogs(app)).length;

  const cases = [
    [path.join(dataDir, '不存在.zip'), '考试包文件不完整或已损坏'],
    [traversalPath, '考试包文件不完整或已损坏'],
    [damagedPath, '考试包文件不完整或已损坏'],
    [extraDir, '考试包文件不完整或已损坏'],
    [highPath, '考试包版本过高，请升级创新队考试系统后重试'],
    [entryMismatchPath, '考试包入口与考试信息不一致'],
    [mismatchPath, '考试包清单与配置不一致'],
    [badWindowPath, '考试包时间窗口格式无效']
  ];

  let expectedDialogs = dialogsBefore;
  for (const [packagePath, expectedDetail] of cases) {
    await importPackageSecondInstance(packagePath);
    expectedDialogs += 1;
    await expect.poll(async () => (await getDialogs(app)).length).toBe(expectedDialogs);
    const last = (await getDialogs(app))[expectedDialogs - 1];
    expect(last.message).toBe('无法导入考试包');
    expect(last.detail).toContain(expectedDetail);
    expect(stableDataSnapshot(dataDir)).toBe(before);
  }

  // 日常导入入口（--profile）遇到包配置给出引导错误，不导入
  await app.evaluate((_, filePath) => {
    return global.__examE2E.secondInstance(['ChuangxinExamSystem.exe', '--profile', filePath]);
  }, configFile);
  expectedDialogs += 1;
  await expect.poll(async () => (await getDialogs(app)).length).toBe(expectedDialogs);
  const guide = (await getDialogs(app))[expectedDialogs - 1];
  expect(guide.message).toBe('启动参数处理失败');
  expect(guide.detail).toBe('这是考试包配置文件，请解压考试包后双击「一键开考.cmd」');
  expect(stableDataSnapshot(dataDir)).toBe(before);

  // 日常 UI 导入方案入口同样给出引导错误
  await page.click('#btnSettings');
  await page.waitForTimeout(200);
  const beforeUiImport = stableDataSnapshot(dataDir);
  await setOpenPath(app, configFile);
  await page.click('#btnImportProfile');
  await expect(page.locator('.toast').filter({ hasText: '这是考试包配置文件' })).toHaveCount(1);
  expect(stableDataSnapshot(dataDir)).toBe(beforeUiImport);
  expectedDialogs = (await getDialogs(app)).length;

  // --exam-package 与 --profile 互斥
  await app.evaluate((_, payload) => {
    return global.__examE2E.secondInstance([
      'ChuangxinExamSystem.exe',
      '--exam-package',
      payload.pkg,
      '--profile',
      payload.file
    ]);
  }, { pkg: highPath, file: configFile });
  expectedDialogs += 1;
  await expect.poll(async () => (await getDialogs(app)).length).toBe(expectedDialogs);
  const conflict = (await getDialogs(app))[expectedDialogs - 1];
  expect(conflict.message).toBe('启动参数处理失败');
  expect(conflict.detail).toBe('考试包参数不能与其他导入或进入考试参数同时使用');
  expect(stableDataSnapshot(dataDir)).toBe(beforeUiImport);
  expect(readAuditLogs(dataDir).filter((entry) => entry.event === 'exam-package-import')).toHaveLength(0);
});

test('冷启动 --exam-package <zip>：导入配置并直接进入指定考试', async () => {
  server = await startLocalServer('<html><body><div id="exam">冷启动考试页面</div></body></html>');
  dataDir = createTempDataDir();
  seedData(dataDir, { theme: 'light', exams: [] });
  const zipPath = path.join(dataDir, '冷启动考试包.zip');
  writePackageZip(zipPath, {
    examName: '冷启动考试',
    examUrl: server.url,
    notes: '',
    timeWindow: null,
    settings: { theme: 'dark', accentColor: 'purple' }
  });

  const examWindowPromise = (async () => {
    const launched = await launchApp({ dataDir, args: ['--exam-package', zipPath] });
    return launched;
  })();
  const launched = await examWindowPromise;
  app = launched.app;
  page = launched.page;

  await expect
    .poll(async () => (await windowStates(app)).filter((item) => item.url.startsWith('http')).length, {
      timeout: 20 * 1000
    })
    .toBe(1);
  await expect.poll(() => {
    const data = readData(dataDir);
    return data && data.exams.length === 1 ? data.exams[0].name : '';
  }).toBe('冷启动考试');
  const data = readData(dataDir);
  expect(data.theme).toBe('dark');
  expect(data.accentColor).toBe('purple');
  await expect
    .poll(() =>
      readAuditLogs(dataDir).filter(
        (entry) =>
          entry.event === 'exam-package-import' &&
          entry.detail.source === 'launch' &&
          entry.detail.mode === 'overwrite'
      ).length
    )
    .toBe(1);
  const startup = readRuntimeLogs(dataDir).filter((entry) => entry.event === 'startup-cli').pop();
  expect(startup.detail).toMatchObject({ source: 'launch', args: '--exam-package' });
});

test('考试进行中与更新进行中阻止 --exam-package 导入', async () => {
  server = await startLocalServer('<html><body><div id="exam">考试页面</div></body></html>');
  dataDir = createTempDataDir();
  seedData(dataDir, {
    skipExamConfirm: true,
    exams: [{ id: 'local-exam', name: '本地考试', url: server.url, icon: '', createdAt: 100 }]
  });
  const zipPath = path.join(dataDir, '阻断考试包.zip');
  writePackageZip(zipPath, {
    examName: '阻断包考试',
    examUrl: 'https://blocked.example.com/',
    notes: ''
  });
  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;

  const examPage = await startExam(page, app, '本地考试');
  await examPage.waitForLoadState('load');
  const before = stableDataSnapshot(dataDir);
  const dialogsBefore = (await getDialogs(app)).length;

  await importPackageSecondInstance(zipPath);
  await expect
    .poll(() =>
      readRuntimeLogs(dataDir).some(
        (entry) => entry.event === 'exam-package-import-blocked' && entry.detail.reason === 'exam'
      )
    )
    .toBe(true);
  const blockedExam = readRuntimeLogs(dataDir).find(
    (entry) => entry.event === 'exam-package-import-blocked' && entry.detail.reason === 'exam'
  );
  expect(blockedExam.message).toBe('考试进行中，无法导入考试包');
  expect(stableDataSnapshot(dataDir)).toBe(before);
  expect((await getDialogs(app)).length).toBe(dialogsBefore);
  expect(readAuditLogs(dataDir).filter((entry) => entry.event === 'exam-package-import')).toHaveLength(0);
  expect((await windowStates(app)).filter((item) => item.url.startsWith('http'))).toHaveLength(1);

  await closeExamWindowViaEmergency(app);
  await app.evaluate(() => global.__examE2E.setUpdateFlowActive(true));
  await importPackageSecondInstance(zipPath);
  await expect
    .poll(() =>
      readRuntimeLogs(dataDir).some(
        (entry) => entry.event === 'exam-package-import-blocked' && entry.detail.reason === 'update'
      )
    )
    .toBe(true);
  const blockedUpdate = readRuntimeLogs(dataDir).find(
    (entry) => entry.event === 'exam-package-import-blocked' && entry.detail.reason === 'update'
  );
  expect(blockedUpdate.message).toBe('正在更新，暂时无法导入考试包');
  expect(stableDataSnapshot(dataDir)).toBe(before);
  expect(readAuditLogs(dataDir).filter((entry) => entry.event === 'exam-package-import')).toHaveLength(0);
  await app.evaluate(() => global.__examE2E.setUpdateFlowActive(false));
});
