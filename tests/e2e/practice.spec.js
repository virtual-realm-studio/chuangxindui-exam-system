'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { test, expect } = require('@playwright/test');

const {
  createTempDataDir,
  removeDir,
  readData,
  launchApp,
  closeApp,
  windowStates,
  emitExamInput,
  emergencyExitExam,
  startExam,
  startLocalServer,
  getClosedPortUrl,
  pushMessageResponses,
  getDialogs,
  setSavePath,
  waitForAnimationFrames
} = require('./helpers/app');

const examPackage = require('../../exam-package');
const practiceStore = require('../../practice-store');

let app;
let page;
let dataDir;
let server;

function practicePath(dir) {
  return path.join(dir, 'practice.json');
}

function sessionPath(dir) {
  return path.join(dir, 'session.json');
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return null;
  }
}

function readPractice(dir = dataDir) {
  return readJson(practicePath(dir));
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

function seedData(dir, seed) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'data.json'),
    JSON.stringify({ version: 1, theme: 'light', closeBehavior: 'tray', ...seed }, null, 2),
    'utf8'
  );
}

function listFilesRecursive(dir, base = '') {
  const results = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return results;
  }
  for (const entry of entries) {
    const relative = base ? `${base}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full, relative));
    } else if (entry.isFile()) {
      results.push({ relative, full });
    }
  }
  return results;
}

function listDirsRecursive(dir, base = '') {
  const results = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return results;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const relative = base ? `${base}/${entry.name}` : entry.name;
    results.push(relative);
    results.push(...listDirsRecursive(path.join(dir, entry.name), relative));
  }
  return results;
}

function findMarkerOnDisk(dir, marker) {
  const utf8 = Buffer.from(marker, 'utf8');
  const utf16 = Buffer.from(marker, 'utf16le');
  const hits = new Set();
  for (const relative of listDirsRecursive(dir)) {
    if (relative.toLowerCase().includes('cxd-practice')) {
      hits.add(`path:${relative}`);
    }
  }
  for (const file of listFilesRecursive(dir)) {
    if (file.relative.toLowerCase().includes('cxd-practice')) {
      hits.add(`path:${file.relative}`);
      continue;
    }
    let buffer;
    try {
      buffer = fs.readFileSync(file.full);
    } catch (err) {
      continue;
    }
    if (buffer.includes(utf8) || buffer.includes(utf16)) {
      hits.add(file.relative);
    }
  }
  return Array.from(hits);
}

function stripBounds(data) {
  const copy = { ...(data || {}) };
  delete copy.windowBounds;
  return copy;
}

function listBackups(dir) {
  try {
    return fs.readdirSync(path.join(dir, 'backups')).sort();
  } catch (err) {
    return [];
  }
}

async function findPracticeWindowText() {
  return app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((item) => {
      if (item.isDestroyed()) {
        return false;
      }
      const contents = item.webContents;
      if (!contents || contents.isDestroyed()) {
        return false;
      }
      const url = contents.getURL();
      return url.startsWith('http://') || url.startsWith('https://');
    });
    if (!win || !win.webContents || win.webContents.isDestroyed()) {
      return '';
    }
    try {
      return await win.webContents.executeJavaScript(
        "document.getElementById('app') ? document.getElementById('app').textContent : ''"
      );
    } catch (err) {
      return '';
    }
  });
}

async function openApp(options = {}) {
  dataDir = options.dataDir || createTempDataDir();
  if (options.seed) {
    seedData(dataDir, options.seed);
  }
  const launched = await launchApp({ dataDir, args: options.args || [] });
  app = launched.app;
  page = launched.page;
  return launched;
}

async function restartWithRetry(options = {}, attempts = 5) {
  let lastError = null;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await launchApp({
        dataDir: options.dataDir || dataDir,
        args: options.args || [],
        messageResponses: options.messageResponses
      });
    } catch (err) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, 1000 * (i + 1)));
    }
  }
  throw lastError;
}

async function killAppAbnormally(target) {
  const child = target.process();
  if (!child || child.exitCode !== null) {
    return;
  }
  await new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    child.once('exit', finish);
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          timeout: 10000
        });
      } else {
        child.kill('SIGKILL');
      }
    } catch (err) {
      finish();
    }
    setTimeout(finish, 8000);
  });
  await new Promise((resolve) => setTimeout(resolve, 800));
}

async function practiceWindows() {
  const states = await windowStates(app);
  return states.filter(
    (state) =>
      state.url.startsWith('http://') ||
      state.url.startsWith('https://')
  );
}

async function openPracticeModal() {
  await page.click('#btnPractice');
  await expect(page.locator('#practiceModal')).toBeVisible();
}

async function runPracticeCheck(examId) {
  await page.selectOption('#practiceExam', examId);
  await page.click('#btnRunPracticeCheck');
  await expect(page.locator('#practiceList .preflight-item')).toHaveCount(7);
  await expect(page.locator('#practiceStatus')).toBeVisible();
}

async function startPracticeFromModal(options = {}) {
  const confirm = options.confirm !== false;
  await pushMessageResponses(app, [confirm ? 0 : 1]);
  if (confirm) {
    const newWindow = app.waitForEvent('window', {
      predicate: (win) => !win.url().startsWith('file://'),
      timeout: 20 * 1000
    });
    await page.click('#btnPracticeStart');
    const win = await newWindow;
    await win.waitForLoadState('load');
    return win;
  }
  await page.click('#btnPracticeStart');
  await page.waitForTimeout(300);
  return null;
}

async function getPracticePage() {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const win = app.windows().find((item) => {
      try {
        return item.url().startsWith('http://') || item.url().startsWith('https://');
      } catch (err) {
        return false;
      }
    });
    if (win) {
      return win;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('等待彩排窗口超时');
}

async function endPracticeConfirm(confirm = true) {
  await pushMessageResponses(app, [confirm ? 0 : 1]);
  const result = await emitExamInput(app, {
    key: 'q',
    code: 'KeyQ',
    control: true,
    alt: true,
    shift: true,
    forceFocus: true
  });
  return result;
}

async function forceCrashPracticeRenderer() {
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((item) => {
      if (item.isDestroyed()) return false;
      const url = item.webContents && !item.webContents.isDestroyed() ? item.webContents.getURL() : '';
      return url.startsWith('http://') || url.startsWith('https://');
    });
    if (win) {
      win.webContents.forcefullyCrashRenderer();
    }
  });
}

function startFlakyServer(html) {
  let requests = 0;
  let failNext = 0;
  const state = {
    failNext: 0
  };
  const serverInstance = http.createServer((req, res) => {
    requests += 1;
    if (state.failNext > 0) {
      state.failNext -= 1;
      try {
        req.socket.destroy();
      } catch (err) {
        // 忽略断开失败
      }
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      Date: new Date().toUTCString()
    });
    res.end(html);
  });
  return new Promise((resolve) => {
    serverInstance.listen(0, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${serverInstance.address().port}/`,
        state,
        getRequests: () => requests,
        setFailNext: (count) => {
          state.failNext = Number(count) || 0;
        },
        close: () => new Promise((done) => serverInstance.close(done))
      });
    });
  });
}

function practiceAuditEvents(dir = dataDir) {
  return readAudit(dir).filter((entry) => String(entry.event || '').startsWith('practice-'));
}

test.describe('练习数据层（practice.json）', () => {
  let dir;

  test.beforeEach(() => {
    dir = createTempDataDir();
    process.env.EXAM_DATA_DIR = dir;
  });

  test.afterEach(() => {
    delete process.env.EXAM_DATA_DIR;
    removeDir(dir);
  });

  test('原子读写、字段清洗与非法内容容错', () => {
    const startedAt = 1797649000000;
    const preflight = {
      checkedAt: startedAt - 1000,
      ok: true,
      blocked: false,
      warnings: 1,
      items: [
        { id: 'remote', status: 'ok' },
        { id: 'os', status: 'ok' },
        { id: 'power', status: 'warn' },
        { id: 'display', status: 'ok' },
        { id: 'update', status: 'ok' },
        { id: 'connectivity', status: 'ok' },
        { id: 'time', status: 'ok' },
        { id: 'unknown', status: 'block' },
        { id: 'os', status: 'block' }
      ]
    };
    const record = practiceStore.beginPractice({
      exam: {
        id: 'e'.repeat(200),
        name: '名'.repeat(150),
        url: 'https://kh.cxdx.dpdns.org/path?x=1'
      },
      policy: { patrolEnabled: 1, keyboardLockEnabled: 0 },
      preflight,
      startedAt,
      now: startedAt
    });
    expect(record).toBeTruthy();
    expect(record.inProgress).toBe(true);
    expect(record.status).toBe('interrupted');
    expect(record.version).toBe(1);
    expect(record.lastExamId.length).toBe(120);
    expect(record.lastExamName.length).toBe(100);
    expect(record.lastExamUrl).toBe('https://kh.cxdx.dpdns.org/path?x=1');
    expect(record.policy).toEqual({ patrolEnabled: true, keyboardLockEnabled: false });
    expect(record.preflight.items.map((item) => item.id)).toEqual(practiceStore.PREFLIGHT_ITEM_IDS);
    expect(record.preflight.items.map((item) => item.status)).toEqual([
      'ok',
      'warn',
      'ok',
      'ok',
      'ok',
      'ok',
      'ok'
    ]);
    expect(record.pageLoad).toEqual({ ok: false, checkedAt: 0 });
    expect(record.lastPracticeAt).toBe(startedAt);

    const raw = fs.readFileSync(practicePath(dir), 'utf8');
    expect(raw).not.toContain('secret');
    expect(Buffer.byteLength(raw, 'utf8')).toBeLessThan(4096);
    const tmpFiles = fs.readdirSync(dir).filter((name) => name.includes('.tmp-'));
    expect(tmpFiles).toEqual([]);

    const updated = practiceStore.updatePageLoad({ ok: true, checkedAt: startedAt + 5000 });
    expect(updated.pageLoad).toEqual({ ok: true, checkedAt: startedAt + 5000 });
    const finished = practiceStore.finishPractice({
      endedAt: startedAt + 30 * 60 * 60 * 1000,
      status: 'completed',
      pageLoadOk: true
    });
    expect(finished.inProgress).toBe(false);
    expect(finished.status).toBe('completed');
    expect(finished.durationMs).toBe(practiceStore.MAX_DURATION_MS);
    expect(finished.lastPracticeAt).toBe(finished.endedAt);
    expect(finished.pageLoad.ok).toBe(true);

    // 非法 URL / 状态 / 版本 / 超大文件 / 损坏 JSON 均视为无记录
    fs.writeFileSync(
      practicePath(dir),
      JSON.stringify({ ...finished, lastExamUrl: 'file:///C:/exam.html' }),
      'utf8'
    );
    expect(practiceStore.readRecord()).toBeNull();
    fs.writeFileSync(practicePath(dir), JSON.stringify({ ...finished, status: 'weird' }), 'utf8');
    expect(practiceStore.readRecord()).toBeNull();
    fs.writeFileSync(practicePath(dir), JSON.stringify({ ...finished, version: 2 }), 'utf8');
    expect(practiceStore.readRecord()).toBeNull();
    fs.writeFileSync(practicePath(dir), '{bad json', 'utf8');
    expect(practiceStore.readRecord()).toBeNull();
    fs.writeFileSync(practicePath(dir), 'x'.repeat(practiceStore.MAX_FILE_BYTES + 1), 'utf8');
    expect(practiceStore.readRecord()).toBeNull();

    // 损坏视为无记录时不阻塞恢复
    expect(practiceStore.recoverInterrupted({ now: startedAt }).recovered).toBe(false);
  });

  test('inProgress 恢复与清除只影响 practice.json', () => {
    const startedAt = 1797649000000;
    practiceStore.beginPractice({
      exam: { id: 'exam-1', name: '恢复考试', url: 'https://exam.example.com/' },
      policy: { patrolEnabled: true, keyboardLockEnabled: true },
      preflight: {
        checkedAt: startedAt,
        ok: true,
        blocked: false,
        warnings: 0,
        items: practiceStore.PREFLIGHT_ITEM_IDS.map((id) => ({ id, status: 'ok' }))
      },
      startedAt,
      now: startedAt
    });
    fs.writeFileSync(path.join(dir, 'data.json'), '{"version":1}', 'utf8');
    fs.writeFileSync(path.join(dir, 'session.json'), '{"version":1}', 'utf8');

    const recovered = practiceStore.recoverInterrupted({ now: startedAt + 120000 });
    expect(recovered.recovered).toBe(true);
    expect(recovered.record.inProgress).toBe(false);
    expect(recovered.record.status).toBe('interrupted');
    expect(recovered.record.endedAt).toBe(startedAt + 120000);
    expect(recovered.record.durationMs).toBe(120000);
    expect(recovered.record.lastPracticeAt).toBe(startedAt + 120000);
    expect(fs.readFileSync(path.join(dir, 'data.json'), 'utf8')).toBe('{"version":1}');
    expect(fs.readFileSync(path.join(dir, 'session.json'), 'utf8')).toBe('{"version":1}');

    expect(practiceStore.recoverInterrupted({ now: startedAt + 200000 }).recovered).toBe(false);

    practiceStore.deleteRecord();
    expect(fs.existsSync(practicePath(dir))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'data.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'session.json'))).toBe(true);
  });
});

test.describe('练习模式 E2E', () => {
  test.beforeEach(async () => {
    server = await startLocalServer(
      [
        '<!DOCTYPE html><html><head><meta charset="utf-8"><title>彩排测试页</title></head>',
        '<body><p id="app">彩排页面已加载</p>',
        '<script>window.__ticks = 0; setInterval(function(){ window.__ticks += 1; }, 80);</script>',
        '</body></html>'
      ].join('')
    );
  });

  test.afterEach(async () => {
    if (app) {
      await closeApp(app);
      app = null;
    }
    page = null;
    if (dataDir) {
      removeDir(dataDir);
      dataDir = null;
    }
    if (server) {
      await server.close();
      server = null;
    }
  });

  test('入口、自检复用与阻断规则', async () => {
    await openApp({
      seed: {
        exams: [
          { id: 'exam-practice-ui', name: '彩排界面考试', url: server.url, icon: '', createdAt: 100, notes: '请诚信作答' }
        ]
      }
    });

    await expect(page.locator('#btnPractice')).toBeVisible();
    await expect(page.locator('#btnPractice')).toContainText('设备彩排');
    // 设置页分组与卡片
    await page.click('#btnSettings');
    await expect(page.locator('#viewSettings')).toBeVisible();
    const card = page.locator('.setting-card').filter({ hasText: '设备彩排' });
    await expect(card).toBeVisible();
    await expect(page.locator('#practiceCardRecent')).toContainText('尚未进行设备彩排');
    await expect(page.locator('#btnClearPracticeData')).toBeDisabled();
    await page.locator('#settingsSearch').fill('练习');
    await expect(page.locator('.setting-card').filter({ has: page.locator('#btnPracticeFromSettings') })).toBeVisible();
    await page.locator('#settingsSearch').fill('');
    // 设置页卡片按钮打开同一个彩排弹窗
    await page.click('#btnPracticeFromSettings');
    await expect(page.locator('#practiceModal')).toBeVisible();
    await page.click('#btnPracticeClose');
    await expect(page.locator('#practiceModal')).toBeHidden();
    await page.click('#btnBack');
    await expect(page.locator('#viewHome')).toBeVisible();

    await openPracticeModal();
    const optionTexts = await page.locator('#practiceExam option').allTextContents();
    expect(optionTexts.some((text) => text.includes('创新队测试网页') || text.includes('彩排界面考试'))).toBe(true);
    expect(optionTexts).toContain('彩排界面考试');
    await expect(page.locator('#practiceRecent')).toContainText('尚未进行设备彩排');
    await expect(page.locator('#btnPracticeStart')).toBeDisabled();
    await expect(page.locator('#btnRunPracticeCheck')).toContainText('开始检查');
    // 没有彩排记录：清除按钮禁用，直接调用接口也直接返回无记录且不弹确认框
    await expect(page.locator('#btnPracticeClearFoot')).toBeDisabled();
    const dialogsBeforeEmptyClear = (await getDialogs(app)).length;
    expect(await page.evaluate(() => window.homeAPI.clearPracticeData())).toEqual({
      ok: false,
      error: '暂无可清除的彩排记录'
    });
    expect((await getDialogs(app)).length).toBe(dialogsBeforeEmptyClear);

    await page.selectOption('#practiceExam', 'exam-practice-ui');
    await runPracticeCheck('exam-practice-ui');
    const ids = await page.locator('#practiceList .preflight-item').evaluateAll((nodes) =>
      nodes.map((node) => node.dataset.id)
    );
    expect(ids).toEqual(['os', 'power', 'display', 'update', 'connectivity', 'time', 'remote']);
    await expect(page.locator('#btnRunPracticeCheck')).toContainText('重新检查');
    await expect(page.locator('#btnPracticeStart')).toBeEnabled();
    // 检查结果展开后弹窗超出一屏时，底部操作区吸底且无需滚动即可看到按钮
    const footInfo = await page.evaluate(() => {
      const panel = document.querySelector('#practiceModal .modal');
      const foot = document.querySelector('#practiceModal .modal-foot');
      const button = document.getElementById('btnPracticeStart');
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
    });
    expect(footInfo).toEqual({ position: 'sticky', overflow: true, scrollTop: 0, visible: true });
    const audit = readAudit();
    const checkLog = audit.filter((entry) => entry.event === 'practice-check').pop();
    expect(checkLog).toBeTruthy();
    expect(checkLog.detail.examId).toBe('exam-practice-ui');
    expect(checkLog.detail.items.length).toBe(7);
    expect(audit.some((entry) => entry.event === 'preflight-check')).toBe(false);

    // 取消确认框：不写 practice-start、不开窗、不改 practice.json
    const dialogsBefore = (await getDialogs(app)).length;
    const cancelled = await startPracticeFromModal({ confirm: false });
    expect(cancelled).toBeNull();
    const cancelDialog = (await getDialogs(app)).slice(dialogsBefore).find((dialog) => dialog.title === '开始设备彩排');
    expect(cancelDialog).toBeTruthy();
    expect(cancelDialog.message).toContain('彩排界面考试');
    expect(cancelDialog.message).toContain('不计成绩');
    expect(cancelDialog.detail).toContain('不会修改考试列表');
    expect(cancelDialog.detail).toContain('全屏置顶巡检「已启用」');
    expect(cancelDialog.detail).toContain('键盘锁定「已启用」');
    expect(cancelDialog.detail).toContain('Ctrl+Alt+Del');
    expect(cancelDialog.detail).toContain('Win+L');
    expect(cancelDialog.detail).toContain('临时会话');
    expect(cancelDialog.detail).toContain('考前须知：请诚信作答');
    expect(cancelDialog.buttons).toEqual(['开始彩排', '取消']);
    expect(await practiceWindows()).toHaveLength(0);
    expect(readAudit().some((entry) => entry.event === 'practice-start')).toBe(false);
    expect(fs.existsSync(practicePath(dataDir))).toBe(false);

    // 阻断项禁用开始并显示阻断文案
    await app.evaluate(() => global.__examE2E.setPreflightProcesses(['TeamViewer.exe']));
    await page.click('#btnRunPracticeCheck');
    await expect(page.locator('#practiceList .preflight-item[data-id="remote"]')).toHaveAttribute(
      'data-status',
      'block'
    );
    await expect(page.locator('#practiceStatus')).toContainText(
      '存在阻断项：检测到远程控制或远程桌面，无法开始设备彩排。请关闭后重新检测。'
    );
    await expect(page.locator('#btnPracticeStart')).toBeDisabled();
    const blockedLog = readAudit().filter((entry) => entry.event === 'practice-check').pop();
    expect(blockedLog.detail.blocked).toBe(true);

    // 切换考试清空旧结果
    await page.selectOption('#practiceExam', 'builtin-chuangxindui-test');
    await expect(page.locator('#practiceList .preflight-item')).toHaveCount(0);
    await expect(page.locator('#practiceStatus')).toBeHidden();
    await expect(page.locator('#btnPracticeStart')).toBeDisabled();
    await expect(page.locator('#btnRunPracticeCheck')).toContainText('开始检查');
    await app.evaluate(() => global.__examE2E.setPreflightProcesses([]));
  });

  test('完整彩排流程、隔离、专注模式演练、A3 落盘检查与诊断包衔接', async () => {
    await openApp({
      seed: {
        autoBackup: false,
        skipExamConfirm: true,
        exitExamAction: 'hide',
        notifications: { examExitSound: true, examExit: true },
        exams: [
          {
            id: 'exam-practice-full',
            name: '完整彩排考试',
            url: server.url,
            icon: '',
            createdAt: 100,
            notes: '请独立作答'
          }
        ]
      }
    });
    await page.waitForTimeout(600);
    await app.evaluate(({ screen }) => {
      const primary = screen.getPrimaryDisplay();
      global.__examE2E.setDisplaysOverride([
        primary,
        {
          id: 999999,
          bounds: { x: 0, y: 0, width: 640, height: 480 },
          workArea: { x: 0, y: 0, width: 640, height: 480 },
          size: { width: 640, height: 480 },
          scaleFactor: 1
        }
      ]);
    });
    const dataBefore = JSON.stringify(stripBounds(readData(dataDir)));
    const backupsBefore = listBackups(dataDir);
    expect(fs.existsSync(sessionPath(dataDir))).toBe(false);

    await openPracticeModal();
    await runPracticeCheck('exam-practice-full');
    const practicePage = await startPracticeFromModal({ confirm: true });
    await expect(practicePage.locator('#app')).toHaveText('彩排页面已加载');
    expect(practicePage.url()).toBe(server.url);

    await expect
      .poll(async () => {
        const list = await practiceWindows();
        return list.length ? list[0].title : '';
      })
      .toBe('设备彩排 · 创新队考试系统');
    await expect
      .poll(async () => {
        const list = await practiceWindows();
        return list.length ? list[0].fullscreen : null;
      })
      .toBe(true);
    const homeState = (await windowStates(app)).find((state) => state.url.includes('home.html'));
    expect(homeState ? homeState.visible : false).toBe(false);

    // 副屏遮挡使用练习态文案
    await expect
      .poll(async () =>
        (await windowStates(app)).some(
          (state) => state.url.includes('focus-overlay.html') && state.url.includes('mode=practice')
        )
      )
      .toBe(true);
    const overlayText = await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((item) => {
        if (item.isDestroyed()) return false;
        const contents = item.webContents;
        return contents && !contents.isDestroyed() && contents.getURL().includes('focus-overlay.html');
      });
      if (!win) return '';
      try {
        return await win.webContents.executeJavaScript('document.body.innerText');
      } catch (err) {
        return '';
      }
    });
    expect(overlayText).toContain('专注模式 · 彩排');
    expect(overlayText).toContain('设备彩排进行中');
    expect(overlayText).toContain('回到彩排所在屏幕');
    expect(overlayText).toContain('Ctrl+Alt+Shift+Q');
    expect(overlayText).toContain('托盘菜单选择「结束彩排」');

    // 页面 localStorage 标记只留在临时会话
    const marker = `practice-marker-${crypto.randomBytes(8).toString('hex')}`;
    await practicePage.evaluate((value) => {
      localStorage.setItem('cxdPracticeProbe', value);
      sessionStorage.setItem('cxdPracticeProbe', value);
    }, marker);

    // 专注模式与正式一致：硬拦截按键仍生效，页面继续运行
    const blocked = await emitExamInput(app, { key: 'F12', code: 'F12', forceFocus: true });
    expect(blocked).toEqual({ prevented: true });
    const blockedDevtools = await emitExamInput(app, {
      key: 'I',
      code: 'KeyI',
      control: true,
      shift: true,
      forceFocus: true
    });
    expect(blockedDevtools).toEqual({ prevented: true });
    const blockedAltTab = await emitExamInput(app, {
      key: 'Tab',
      code: 'Tab',
      alt: true,
      forceFocus: true
    });
    expect(blockedAltTab).toEqual({ prevented: true });
    const beforeTicks = await practicePage.evaluate(() => window.__ticks);
    await practicePage.waitForTimeout(300);
    expect(await practicePage.evaluate(() => window.__ticks)).toBeGreaterThan(beforeTicks);

    // 练习中的日志、文件与隔离
    const auditDuring = readAudit();
    expect(auditDuring.some((entry) => entry.event === 'practice-start')).toBe(true);
    const startLog = auditDuring.find((entry) => entry.event === 'practice-start');
    expect(startLog.detail).toMatchObject({
      examId: 'exam-practice-full',
      examName: '完整彩排考试',
      patrolEnabled: true,
      keyboardLockEnabled: true
    });
    expect(JSON.stringify(auditDuring)).not.toContain(marker);
    for (const forbidden of [
      'exam-start',
      'exam-exit',
      'preflight-check',
      'preflight-blocked',
      'session-reopen',
      'session-expired'
    ]) {
      expect(auditDuring.some((entry) => entry.event === forbidden), forbidden).toBe(false);
    }
    const recordDuring = readPractice();
    expect(recordDuring.inProgress).toBe(true);
    expect(recordDuring.lastExamId).toBe('exam-practice-full');
    expect(recordDuring.preflight.items).toHaveLength(7);
    expect(recordDuring.policy).toEqual({ patrolEnabled: true, keyboardLockEnabled: true });
    expect(JSON.stringify(recordDuring)).not.toContain(marker);
    expect(JSON.stringify(stripBounds(readData(dataDir)))).toBe(dataBefore);
    expect(listBackups(dataDir)).toEqual(backupsBefore);
    expect(fs.existsSync(sessionPath(dataDir))).toBe(false);

    // 结束彩排：取消后继续，确认后关闭并显示总结
    const cancelledEnd = await endPracticeConfirm(false);
    expect(cancelledEnd).toEqual({ prevented: true });
    await page.waitForTimeout(250);
    expect(await practiceWindows()).toHaveLength(1);
    const endDialog = (await getDialogs(app)).filter((dialog) => dialog.title === '结束设备彩排').pop();
    expect(endDialog).toBeTruthy();
    expect(endDialog.message).toBe('确认结束设备彩排？');
    expect(endDialog.detail).toContain('考试：完整彩排考试');
    expect(endDialog.detail).toContain('临时页面数据');
    expect(endDialog.buttons).toEqual(['结束彩排', '继续彩排']);
    expect(readAudit().some((entry) => entry.event === 'practice-end')).toBe(false);

    // 托盘「结束彩排」取消后恢复置顶巡检并继续彩排
    await pushMessageResponses(app, [1]);
    await app.evaluate(() => global.__examE2E.practiceExitFromTray());
    await expect
      .poll(async () => (await getDialogs(app)).filter((dialog) => dialog.title === '结束设备彩排').length)
      .toBe(2);
    expect(await practiceWindows()).toHaveLength(1);
    if (process.platform === 'win32') {
      await expect
        .poll(async () => {
          const list = await practiceWindows();
          return list.length ? list[0].alwaysOnTop : false;
        })
        .toBe(true);
    }

    const confirmedEnd = await endPracticeConfirm(true);
    expect(confirmedEnd).toEqual({ prevented: true });
    await expect.poll(async () => (await practiceWindows()).length).toBe(0);
    await expect
      .poll(async () => (await windowStates(app)).some((state) => state.url.includes('focus-overlay.html')))
      .toBe(false);
    await expect(page.locator('#practiceSummaryModal')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('#practiceSummaryTitle')).toHaveText('设备彩排完成');
    const summaryText = await page.locator('#practiceSummaryModal').innerText();
    expect(summaryText).toContain('完整彩排考试');
    expect(summaryText).toContain(server.url);
    expect(summaryText).toContain('设备与网络检查：');
    expect(summaryText).toContain('（7 项）');
    expect(summaryText).toContain('全屏置顶巡检「已演练」');
    expect(summaryText).toContain('键盘锁定「已演练」');
    expect(summaryText).toContain('页面加载：已成功加载考试页面');
    expect(summaryText).toContain('本次时长：');
    expect(summaryText).toContain(
      '本次为设备彩排，不计成绩，也不生成正式证书；练习使用的临时页面数据已清除，不影响正式考试。'
    );
    expect(summaryText).not.toContain('当前有防作弊策略处于关闭状态');

    const auditAfter = readAudit();
    const endLog = auditAfter.filter((entry) => entry.event === 'practice-end').pop();
    expect(endLog).toBeTruthy();
    expect(endLog.detail.examId).toBe('exam-practice-full');
    expect(endLog.detail.reason).toBe('user');
    expect(endLog.detail.pageLoadOk).toBe(true);
    expect(typeof endLog.detail.durationMs).toBe('number');
    const recordAfter = readPractice();
    expect(recordAfter.inProgress).toBe(false);
    expect(recordAfter.status).toBe('completed');
    expect(recordAfter.endedAt).toBeGreaterThan(0);
    expect(recordAfter.pageLoad.ok).toBe(true);
    expect(JSON.stringify(stripBounds(readData(dataDir)))).toBe(dataBefore);
    expect(listBackups(dataDir)).toEqual(backupsBefore);
    expect(fs.existsSync(sessionPath(dataDir))).toBe(false);
    const homeAfter = (await windowStates(app)).find((state) => state.url.includes('home.html'));
    expect(homeAfter ? homeAfter.visible : false).toBe(true);

    // A3：练习临时会话内容不落盘
    expect(findMarkerOnDisk(dataDir, marker)).toEqual([]);

    // 诊断包衔接：从总结打开既有 diagnosticBundleModal 并生成
    await page.click('#btnPracticeSummaryDiagnostic');
    await expect(page.locator('#practiceSummaryModal')).toBeHidden();
    await expect(page.locator('#diagnosticBundleModal')).toBeVisible();
    const diagnosticText = await page.locator('#diagnosticBundleModal').innerText();
    expect(diagnosticText).toContain('收集内容');
    expect(diagnosticText).toContain('明确不收集');
    expect(diagnosticText).toContain('不会自动上传');
    await expect(page.locator('#includeScreenshot')).not.toBeChecked();
    const zipTarget = path.join(dataDir, 'practice-diagnostic');
    await setSavePath(app, zipTarget);
    await page.click('#btnDiagnosticSubmit');
    await expect(page.locator('#diagnosticBundleSuccessView')).toBeVisible({ timeout: 20 * 1000 });
    const zipPath = `${zipTarget}.zip`;
    const zip = examPackage.readZip(fs.readFileSync(zipPath));
    const files = zip.files;
    expect(files.has('practice.json')).toBe(false);
    const manifest = JSON.parse(files.get('diagnostic-manifest.json').toString('utf8'));
    expect(manifest.format).toBe('cxddiagnostic');
    expect(manifest.version).toBe(1);
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.trigger).toBe('settings');
    expect(manifest.files.some((item) => item.path === 'practice.json')).toBe(false);
    const auditZipText = files.get('logs/audit.log').toString('utf8');
    expect(auditZipText).toContain('practice-check');
    expect(auditZipText).toContain('practice-start');
    expect(auditZipText).toContain('practice-end');
    expect(auditZipText).not.toContain(marker);
    const sessionSnapshot = JSON.parse(files.get('session.json').toString('utf8'));
    expect(sessionSnapshot.present).toBe(false);
    expect(sessionSnapshot.status).toBe('missing');
    expect(Array.from(files.values()).some((buffer) => buffer.toString('utf8').includes(marker))).toBe(false);
    await page.click('#btnDiagnosticSuccessClose');
    await expect(page.locator('#diagnosticBundleModal')).toBeHidden();

    // 操作日志中文映射
    await page.click('#btnSettings');
    await page.click('#btnOpenAuditLogs');
    await expect(page.locator('#auditModal')).toBeVisible();
    const auditText = await page.locator('#auditModal').innerText();
    expect(auditText).toContain('开始设备彩排');
    expect(auditText).toContain('结束设备彩排');
    expect(auditText).toContain('设备彩排自检');
    await page.click('#btnAuditClose');
  });

  test('页面存储隔离：默认会话与练习会话互不可见，且默认会话数据不被练习修改', async () => {
    await openApp({
      seed: {
        autoBackup: false,
        exitExamAction: 'home',
        exams: [
          { id: 'exam-iso', name: '隔离考试', url: server.url, icon: '', createdAt: 100 }
        ]
      }
    });

    // 正式考试使用默认持久化会话写入标记
    const formalPage = await startExam(page, app, '隔离考试');
    await expect(formalPage.locator('#app')).toContainText('彩排页面已加载');
    await formalPage.evaluate(() => {
      localStorage.setItem('cxdFormalProbe', 'formal-only');
    });
    await emergencyExitExam(app, { confirm: true });
    await expect.poll(async () => (await practiceWindows()).length).toBe(0);
    expect(fs.existsSync(sessionPath(dataDir))).toBe(false);

    // 练习使用独立内存会话，看不到正式会话数据
    await openPracticeModal();
    await runPracticeCheck('exam-iso');
    const practicePage = await startPracticeFromModal({ confirm: true });
    await expect(practicePage.locator('#app')).toContainText('彩排页面已加载');
    expect(await practicePage.evaluate(() => localStorage.getItem('cxdFormalProbe'))).toBeNull();
    const practiceMarker = `practice-only-${crypto.randomBytes(6).toString('hex')}`;
    await practicePage.evaluate((value) => {
      localStorage.setItem('cxdPracticeProbe', value);
    }, practiceMarker);

    await endPracticeConfirm(true);
    await expect.poll(async () => (await practiceWindows()).length).toBe(0);
    await expect(page.locator('#practiceSummaryModal')).toBeVisible({ timeout: 20000 });
    await page.click('#btnPracticeSummaryDone');

    // 练习结束后练习分区数据为空且不落盘
    expect(findMarkerOnDisk(dataDir, practiceMarker)).toEqual([]);
    const parsedPractice = readPractice();
    expect(parsedPractice.inProgress).toBe(false);
    expect(JSON.stringify(parsedPractice)).not.toContain(practiceMarker);

    // 正式会话数据未受练习影响，也看不到练习数据
    const formalAgain = await startExam(page, app, '隔离考试');
    await expect(formalAgain.locator('#app')).toContainText('彩排页面已加载');
    expect(await formalAgain.evaluate(() => localStorage.getItem('cxdFormalProbe'))).toBe('formal-only');
    expect(await formalAgain.evaluate(() => localStorage.getItem('cxdPracticeProbe'))).toBeNull();
    await emergencyExitExam(app, { confirm: true });
    await expect.poll(async () => (await practiceWindows()).length).toBe(0);
  });

  test('清除彩排数据与练习中拒绝清除', async () => {
    const now = Date.now();
    seedData(dataDir = createTempDataDir(), {
      autoBackup: false,
      exams: [
        { id: 'exam-clear', name: '清除考试', url: server.url, icon: '', createdAt: 100 }
      ]
    });
    fs.writeFileSync(
      practicePath(dataDir),
      JSON.stringify(
        {
          version: 1,
          inProgress: false,
          lastExamId: 'exam-clear',
          lastExamName: '清除考试',
          lastExamUrl: server.url,
          lastPracticeAt: now,
          startedAt: now - 60000,
          endedAt: now,
          durationMs: 60000,
          status: 'completed',
          preflight: {
            checkedAt: now - 60000,
            ok: true,
            blocked: false,
            warnings: 1,
            items: practiceStore.PREFLIGHT_ITEM_IDS.map((id) => ({
              id,
              status: id === 'power' ? 'warn' : 'ok'
            }))
          },
          policy: { patrolEnabled: true, keyboardLockEnabled: true },
          pageLoad: { ok: true, checkedAt: now - 30000 }
        },
        null,
        2
      ),
      'utf8'
    );
    const launched = await launchApp({ dataDir });
    app = launched.app;
    page = launched.page;

    await page.click('#btnSettings');
    await expect(page.locator('#practiceCardRecent')).toContainText('清除考试');
    await expect(page.locator('#practiceCardRecent')).toContainText('已完成');
    await expect(page.locator('#practiceCardRecent')).toContainText('检查警告 1 项');
    await expect(page.locator('#btnClearPracticeData')).toBeEnabled();

    // 取消清除
    const dialogsBefore = (await getDialogs(app)).length;
    await pushMessageResponses(app, [1]);
    await page.click('#btnClearPracticeData');
    await expect
      .poll(async () => (await getDialogs(app)).length)
      .toBe(dialogsBefore + 1);
    const clearDialog = (await getDialogs(app))[dialogsBefore];
    expect(clearDialog.title).toBe('清除彩排数据');
    expect(clearDialog.message).toBe('确认清除本机保存的最近一次彩排记录与临时会话数据？');
    expect(clearDialog.detail).toContain('不会影响考试列表、设置、正式考试成绩、证书与操作日志');
    expect(clearDialog.buttons).toEqual(['清除', '取消']);
    expect(fs.existsSync(practicePath(dataDir))).toBe(true);

    // 练习进行中通过主界面 API 清除会被拒绝
    await page.click('#btnBack');
    await openPracticeModal();
    await expect(page.locator('#btnPracticeClearFoot')).toBeEnabled();
    await runPracticeCheck('exam-clear');
    await startPracticeFromModal({ confirm: true });
    await expect.poll(async () => (await practiceWindows()).length).toBe(1);
    const rejected = await page.evaluate(() => window.homeAPI.clearPracticeData());
    expect(rejected).toMatchObject({ ok: false, error: '彩排进行中，请先结束设备彩排' });
    expect(fs.existsSync(practicePath(dataDir))).toBe(true);
    await endPracticeConfirm(true);
    await expect.poll(async () => (await practiceWindows()).length).toBe(0);
    await expect(page.locator('#practiceSummaryModal')).toBeVisible({ timeout: 20000 });
    await page.click('#btnPracticeSummaryDone');

    // 确认清除：只删除 practice.json，其他文件与日志保留
    await page.click('#btnSettings');
    await expect.poll(() => readData(dataDir).lastView).toBe('settings');
    await page.waitForTimeout(150);
    await pushMessageResponses(app, [0]);
    const dataBeforeClear = fs.readFileSync(path.join(dataDir, 'data.json'));
    const auditsDir = path.join(dataDir, 'logs', 'audit.log');
    const auditSizeBefore = fs.existsSync(auditsDir) ? fs.statSync(auditsDir).size : 0;
    const backupsExisted = fs.existsSync(path.join(dataDir, 'backups'));
    const backupsBefore = backupsExisted ? fs.readdirSync(path.join(dataDir, 'backups')).sort() : [];
    await page.click('#btnClearPracticeData');
    await expect.poll(() => fs.existsSync(practicePath(dataDir))).toBe(false);
    await expect(page.locator('.toast').filter({ hasText: '已清除彩排数据' })).toBeVisible();
    await expect(page.locator('#practiceCardRecent')).toContainText('尚未进行设备彩排');
    await expect(page.locator('#btnClearPracticeData')).toBeDisabled();
    expect(Buffer.compare(fs.readFileSync(path.join(dataDir, 'data.json')), dataBeforeClear)).toBe(0);
    expect(fs.existsSync(path.join(dataDir, 'backups'))).toBe(backupsExisted);
    if (backupsExisted) {
      expect(fs.readdirSync(path.join(dataDir, 'backups')).sort()).toEqual(backupsBefore);
    }
    expect(fs.existsSync(auditsDir)).toBe(true);
    expect(fs.statSync(auditsDir).size).toBeGreaterThanOrEqual(auditSizeBefore);
    const clearLog = readAudit().filter((entry) => entry.event === 'practice-data-clear').pop();
    expect(clearLog).toBeTruthy();
    expect(clearLog.detail.hadRecord).toBe(true);
    expect(fs.existsSync(sessionPath(dataDir))).toBe(false);

    // 清除后无记录：点击禁用按钮与直接调用接口均不弹确认框、不再新增审计
    const dialogsAfterClear = (await getDialogs(app)).length;
    await page.evaluate(() => document.getElementById('btnClearPracticeData').click());
    await page.waitForTimeout(150);
    expect((await getDialogs(app)).length).toBe(dialogsAfterClear);
    expect(await page.evaluate(() => window.homeAPI.clearPracticeData())).toEqual({
      ok: false,
      error: '暂无可清除的彩排记录'
    });
    expect((await getDialogs(app)).length).toBe(dialogsAfterClear);
    expect(readAudit().filter((entry) => entry.event === 'practice-data-clear')).toHaveLength(1);
    await page.click('#btnPracticeFromSettings');
    await expect(page.locator('#practiceModal')).toBeVisible();
    await expect(page.locator('#btnPracticeClearFoot')).toBeDisabled();
    expect(await page.evaluate(() => window.homeAPI.clearPracticeData())).toEqual({
      ok: false,
      error: '暂无可清除的彩排记录'
    });
    expect((await getDialogs(app)).length).toBe(dialogsAfterClear);
  });

  test('练习异常退出：重启提示一次、清理临时数据且不触发正式会话重开', async () => {
    await openApp({
      seed: {
        autoBackup: false,
        exams: [
          { id: 'exam-recover', name: '恢复考试', url: server.url, icon: '', createdAt: 100 }
        ]
      }
    });
    await page.waitForTimeout(500);
    const dataBefore = JSON.stringify(stripBounds(readData(dataDir)));
    await openPracticeModal();
    await runPracticeCheck('exam-recover');
    const practicePage = await startPracticeFromModal({ confirm: true });
    await expect(practicePage.locator('#app')).toContainText('彩排页面已加载');
    await expect.poll(() => Boolean(readPractice() && readPractice().inProgress)).toBe(true);
    expect(fs.existsSync(sessionPath(dataDir))).toBe(false);

    await killAppAbnormally(app);
    app = null;
    page = null;

    const relaunched = await restartWithRetry({ dataDir });
    app = relaunched.app;
    page = relaunched.page;
    await expect.poll(async () => (await practiceWindows()).length).toBe(0);
    await expect(page.locator('.toast').filter({ hasText: '上次设备彩排未正常结束，已清理临时数据' })).toBeVisible();
    const record = readPractice();
    expect(record.inProgress).toBe(false);
    expect(record.status).toBe('interrupted');
    expect(record.endedAt).toBeGreaterThan(0);
    expect(record.durationMs).toBeGreaterThanOrEqual(0);
    expect(record.lastPracticeAt).toBe(record.endedAt);
    const audit = readAudit();
    const recoverLog = audit.filter((entry) => entry.event === 'practice-recover').pop();
    expect(recoverLog).toBeTruthy();
    expect(recoverLog.detail.examName).toBe('恢复考试');
    expect(typeof recoverLog.detail.startedAt).toBe('number');
    expect(audit.some((entry) => entry.event === 'session-reopen')).toBe(false);
    expect(fs.existsSync(sessionPath(dataDir))).toBe(false);
    expect(JSON.stringify(stripBounds(readData(dataDir)))).toBe(dataBefore);
    expect(readRuntimeLog()).toContain('practice-recover');
  });

  test('练习中正常退出应用：同步落盘 interrupted 与 practice-end，重启不提示恢复', async () => {
    await openApp({
      seed: {
        autoBackup: false,
        exams: [
          { id: 'exam-quit', name: '退出彩排考试', url: server.url, icon: '', createdAt: 100 }
        ]
      }
    });
    await page.waitForTimeout(500);
    const dataBefore = JSON.stringify(stripBounds(readData(dataDir)));
    await openPracticeModal();
    await runPracticeCheck('exam-quit');
    const practicePage = await startPracticeFromModal({ confirm: true });
    await expect(practicePage.locator('#app')).toContainText('彩排页面已加载');
    await expect.poll(() => Boolean(readPractice() && readPractice().inProgress)).toBe(true);

    await closeApp(app);
    app = null;
    page = null;

    const recordAfterQuit = readPractice();
    expect(recordAfterQuit.inProgress).toBe(false);
    expect(recordAfterQuit.status).toBe('interrupted');
    expect(recordAfterQuit.endedAt).toBeGreaterThan(0);
    const endLog = readAudit()
      .filter((entry) => entry.event === 'practice-end')
      .pop();
    expect(endLog).toBeTruthy();
    expect(endLog.detail.reason).toBe('app-quit');
    expect(fs.existsSync(sessionPath(dataDir))).toBe(false);

    const relaunched = await restartWithRetry({ dataDir });
    app = relaunched.app;
    page = relaunched.page;
    await page.waitForTimeout(400);
    await expect(page.locator('.toast').filter({ hasText: '上次设备彩排未正常结束' })).toHaveCount(0);
    const audit = readAudit();
    expect(audit.some((entry) => entry.event === 'practice-recover')).toBe(false);
    expect(audit.some((entry) => entry.event === 'session-reopen')).toBe(false);
    expect(fs.existsSync(sessionPath(dataDir))).toBe(false);
    expect(JSON.stringify(stripBounds(readData(dataDir)))).toBe(dataBefore);
  });

  test('预置正式壳会话不被练习修改或清理，重启不因练习触发重开', async () => {
    await openApp({
      seed: {
        autoBackup: false,
        exams: [
          { id: 'exam-session-keep', name: '会话保留考试', url: server.url, icon: '', createdAt: 100 }
        ]
      }
    });
    const now = Date.now();
    const sessionContent = JSON.stringify(
      {
        version: 1,
        examId: 'exam-session-keep',
        url: server.url,
        name: '会话保留考试',
        startedAt: now - 1000,
        updatedAt: now,
        exitCodeHash: crypto.createHash('sha256').update('active').digest('hex')
      },
      null,
      2
    );
    fs.writeFileSync(sessionPath(dataDir), sessionContent, 'utf8');
    await openPracticeModal();
    await runPracticeCheck('exam-session-keep');
    await startPracticeFromModal({ confirm: true });
    await expect.poll(async () => (await practiceWindows()).length).toBe(1);
    expect(fs.readFileSync(sessionPath(dataDir), 'utf8')).toBe(sessionContent);
    await endPracticeConfirm(true);
    await expect.poll(async () => (await practiceWindows()).length).toBe(0);
    await expect(page.locator('#practiceSummaryModal')).toBeVisible({ timeout: 20000 });
    expect(fs.readFileSync(sessionPath(dataDir), 'utf8')).toBe(sessionContent);
    expect(readAudit().some((entry) => entry.event === 'session-reopen')).toBe(false);
    await page.click('#btnPracticeSummaryDone');
    // 清理预置会话，避免用例结束时残留
    fs.unlinkSync(sessionPath(dataDir));
  });

  test('页面加载失败：重试成功可继续，结束彩排记录未完成总结', async () => {
    const flaky = await startFlakyServer(
      '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><p id="app">重试成功页面</p></body></html>'
    );
    try {
      await openApp({
        seed: {
          autoBackup: false,
          exams: [
            { id: 'exam-flaky', name: '重试考试', url: flaky.url, icon: '', createdAt: 100 }
          ]
        }
      });
      await openPracticeModal();
      await runPracticeCheck('exam-flaky');
      flaky.setFailNext(1);
      const dialogsBefore = (await getDialogs(app)).length;
      await pushMessageResponses(app, [0, 0]);
      const newWindow = app.waitForEvent('window', {
        predicate: (win) => !win.url().startsWith('file://'),
        timeout: 20 * 1000
      });
      await page.click('#btnPracticeStart');
      const practicePage = await newWindow;
      await expect
        .poll(async () => {
          const dialogs = (await getDialogs(app)).slice(dialogsBefore);
          return dialogs.some((dialog) => dialog.title === '网页加载失败');
        }, { timeout: 20000 })
        .toBe(true);
      const failDialog = (await getDialogs(app))
        .slice(dialogsBefore)
        .find((dialog) => dialog.title === '网页加载失败');
      expect(failDialog.message).toBe('设备彩排页面加载失败');
      expect(failDialog.detail).toContain('彩排：重试考试');
      expect(failDialog.detail).toContain(flaky.url);
      expect(failDialog.detail).toContain('排查建议：');
      expect(failDialog.buttons).toEqual(['重试', '结束彩排']);

      await expect.poll(findPracticeWindowText, { timeout: 20000 }).toBe('重试成功页面');
      await expect
        .poll(() => readAudit().some((entry) => entry.event === 'practice-reload-retry'))
        .toBe(true);
      const retryLog = readAudit().filter((entry) => entry.event === 'practice-reload-retry').pop();
      expect(retryLog.detail).toMatchObject({ mode: 'practice', source: 'load-dialog' });
      await expect
        .poll(() => readAudit().some((entry) => entry.event === 'practice-load-failed'))
        .toBe(true);
      const loadFailLog = readAudit().filter((entry) => entry.event === 'practice-load-failed').pop();
      expect(loadFailLog.detail.mode).toBe('practice');
      expect(loadFailLog.detail.examId).toBe('exam-flaky');

      await endPracticeConfirm(true);
      await expect.poll(async () => (await practiceWindows()).length).toBe(0);
      await expect(page.locator('#practiceSummaryModal')).toBeVisible({ timeout: 20000 });
      await expect(page.locator('#practiceSummaryTitle')).toHaveText('设备彩排完成');
      await page.click('#btnPracticeSummaryDone');
    } finally {
      await flaky.close();
    }
  });

  test('页面不可达：结束后显示未完成总结与诊断建议', async () => {
    const closedUrl = await getClosedPortUrl();
    await openApp({
      seed: {
        autoBackup: false,
        exams: [
          { id: 'exam-offline-practice', name: '离线彩排考试', url: closedUrl, icon: '', createdAt: 100 }
        ]
      }
    });
    await openPracticeModal();
    await runPracticeCheck('exam-offline-practice');
    const dialogsBefore = (await getDialogs(app)).length;
    // 开始确认 → 加载失败对话框「结束彩排」
    await pushMessageResponses(app, [0, 1]);
    const newWindow = app.waitForEvent('window', {
      predicate: (win) => !win.url().startsWith('file://'),
      timeout: 20 * 1000
    });
    await page.click('#btnPracticeStart');
    await newWindow.catch(() => {});
    await expect
      .poll(async () => {
        const dialogs = (await getDialogs(app)).slice(dialogsBefore);
        return dialogs.some((dialog) => dialog.message === '设备彩排页面加载失败');
      }, { timeout: 20000 })
      .toBe(true);
    const failDialog = (await getDialogs(app))
      .slice(dialogsBefore)
      .find((dialog) => dialog.message === '设备彩排页面加载失败');
    expect(failDialog.buttons).toEqual(['重试', '结束彩排']);
    await expect.poll(async () => (await practiceWindows()).length).toBe(0, { timeout: 20000 });
    await expect(page.locator('#practiceSummaryModal')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('#practiceSummaryTitle')).toHaveText('设备彩排未完成');
    const summaryText = await page.locator('#practiceSummaryModal').innerText();
    expect(summaryText).toContain('页面加载：加载失败：');
    expect(summaryText).toContain('重新检查网络');
    const audit = readAudit();
    const endLog = audit.filter((entry) => entry.event === 'practice-end').pop();
    expect(endLog.detail.reason).toBe('page-load-failed');
    expect(endLog.detail.pageLoadOk).toBe(false);
    const record = readPractice();
    expect(record.inProgress).toBe(false);
    expect(record.status).toBe('failed');
    expect(record.pageLoad.ok).toBe(false);
  });

  test('渲染进程崩溃自动恢复，连续崩溃后可结束彩排', async () => {
    await openApp({
      seed: {
        autoBackup: false,
        exams: [
          { id: 'exam-crash-practice', name: '崩溃彩排考试', url: server.url, icon: '', createdAt: 100 }
        ]
      }
    });
    await openPracticeModal();
    await runPracticeCheck('exam-crash-practice');
    const practicePage = await startPracticeFromModal({ confirm: true });
    await expect(practicePage.locator('#app')).toContainText('彩排页面已加载');
    const beforeCrashRequests = server.getRequests();

    await forceCrashPracticeRenderer();
    await expect
      .poll(() => readAudit().some((entry) => entry.event === 'practice-crash'))
      .toBe(true);
    await expect
      .poll(() => readAudit().some((entry) => entry.event === 'practice-crash-recovered'))
      .toBe(true);
    const crashLog = readAudit().filter((entry) => entry.event === 'practice-crash').pop();
    expect(crashLog.detail.mode).toBe('practice');
    expect(crashLog.detail.examId).toBe('exam-crash-practice');
    const recoveredLog = readAudit().filter((entry) => entry.event === 'practice-crash-recovered').pop();
    expect(recoveredLog.detail.mode).toBe('practice');
    // 等待自动恢复后的页面加载完成
    await expect.poll(findPracticeWindowText, { timeout: 20000 }).toBe('彩排页面已加载');
    expect(server.getRequests()).toBeGreaterThan(beforeCrashRequests);

    await forceCrashPracticeRenderer();
    await expect
      .poll(() => readAudit().filter((entry) => entry.event === 'practice-crash').length)
      .toBeGreaterThanOrEqual(2);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await pushMessageResponses(app, [1]);
    await forceCrashPracticeRenderer();
    await expect
      .poll(async () => {
        const dialogs = await getDialogs(app);
        return dialogs.some((dialog) => dialog.message === '彩排页面多次异常退出');
      }, { timeout: 20000 })
      .toBe(true);
    const crashDialog = (await getDialogs(app)).filter((dialog) => dialog.message === '彩排页面多次异常退出').pop();
    expect(crashDialog.detail).toContain('彩排：崩溃彩排考试');
    expect(crashDialog.buttons).toEqual(['重新加载', '结束彩排']);
    await expect.poll(async () => (await practiceWindows()).length).toBe(0);
    await expect(page.locator('#practiceSummaryModal')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('#practiceSummaryTitle')).toHaveText('设备彩排未完成');
    const endLog = readAudit().filter((entry) => entry.event === 'practice-end').pop();
    expect(endLog.detail.reason).toBe('page-crash');
    expect(endLog.detail.pageLoadOk).toBe(false);
    expect(readPractice().status).toBe('failed');
  });

  test('策略继承与单场覆盖、设置页入口、数据不变与更新/方案导入阻断', async () => {
    await openApp({
      seed: {
        autoBackup: false,
        exitExamAction: 'home',
        patrolEnabled: false,
        keyboardLockEnabled: false,
        exams: [
          {
            id: 'exam-policy-inherit',
            name: '策略继承考试',
            url: server.url,
            icon: '',
            createdAt: 100
          },
          {
            id: 'exam-policy-override',
            name: '策略覆盖考试',
            url: server.url,
            icon: '',
            createdAt: 200,
            patrolEnabled: true,
            keyboardLockEnabled: true
          }
        ]
      }
    });
    await page.waitForTimeout(500);
    await page.click('#btnSettings');
    await expect(page.locator('#viewSettings')).toBeVisible();
    await expect.poll(() => readData(dataDir).lastView).toBe('settings');
    const dataBefore = JSON.stringify(stripBounds(readData(dataDir)));

    // 从设置页卡片进入：继承全局关闭策略
    await page.click('#btnPracticeFromSettings');
    await expect(page.locator('#practiceModal')).toBeVisible();
    await runPracticeCheck('exam-policy-inherit');
    const inheritPage = await startPracticeFromModal({ confirm: true });
    await expect(inheritPage.locator('#app')).toHaveText('彩排页面已加载');
    const inheritDialog = (await getDialogs(app)).filter((dialog) => dialog.title === '开始设备彩排').pop();
    expect(inheritDialog).toBeTruthy();
    expect(inheritDialog.detail).toContain('全屏置顶巡检「已关闭（本次不演练）」');
    expect(inheritDialog.detail).toContain('键盘锁定「已关闭（本次不演练）」');
    expect(inheritDialog.detail).toContain('当前防作弊策略有项目已关闭');
    if (process.platform === 'win32') {
      await expect
        .poll(async () => {
          const list = await practiceWindows();
          return list.length ? list[0].alwaysOnTop : null;
        })
        .toBe(false);
    }
    const ctrlAInherit = await emitExamInput(app, {
      key: 'a',
      code: 'KeyA',
      control: true,
      forceFocus: true
    });
    expect(ctrlAInherit).toEqual({ prevented: false });
    expect(readPractice().policy).toEqual({ patrolEnabled: false, keyboardLockEnabled: false });
    const inheritStart = readAudit()
      .filter((entry) => entry.event === 'practice-start')
      .pop();
    expect(inheritStart.detail).toMatchObject({
      examId: 'exam-policy-inherit',
      patrolEnabled: false,
      keyboardLockEnabled: false
    });
    await endPracticeConfirm(true);
    await expect.poll(async () => (await practiceWindows()).length).toBe(0);
    await expect(page.locator('#practiceSummaryModal')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('#practiceSummaryTitle')).toHaveText('设备彩排完成');
    const inheritSummary = await page.locator('#practiceSummaryModal').innerText();
    expect(inheritSummary).toContain('全屏置顶巡检「当前设置已关闭」');
    expect(inheritSummary).toContain('键盘锁定「当前设置已关闭」');
    expect(inheritSummary).toContain('当前有防作弊策略处于关闭状态');
    await page.click('#btnPracticeSummaryDone');
    expect(JSON.stringify(stripBounds(readData(dataDir)))).toBe(dataBefore);

    // 主界面入口：单场覆盖开启；更新进行中阻断开始彩排
    await openPracticeModal();
    await runPracticeCheck('exam-policy-override');
    await app.evaluate(() => global.__examE2E.setUpdateFlowActive(true));
    const updateBusy = await page.evaluate(
      (id) => window.homeAPI.startPractice(id),
      'exam-policy-override'
    );
    expect(updateBusy).toEqual({ ok: false, error: '正在更新，暂时无法开始设备彩排' });
    await app.evaluate(() => global.__examE2E.setUpdateFlowActive(false));
    const overridePage = await startPracticeFromModal({ confirm: true });
    await expect(overridePage.locator('#app')).toHaveText('彩排页面已加载');
    const overrideDialog = (await getDialogs(app)).filter((dialog) => dialog.title === '开始设备彩排').pop();
    expect(overrideDialog.detail).toContain('全屏置顶巡检「已启用」');
    expect(overrideDialog.detail).toContain('键盘锁定「已启用」');
    expect(overrideDialog.detail).not.toContain('当前防作弊策略有项目已关闭');
    if (process.platform === 'win32') {
      await expect
        .poll(async () => {
          const list = await practiceWindows();
          return list.length ? list[0].alwaysOnTop : null;
        })
        .toBe(true);
    }
    const ctrlAOverride = await emitExamInput(app, {
      key: 'a',
      code: 'KeyA',
      control: true,
      forceFocus: true
    });
    expect(ctrlAOverride).toEqual({ prevented: true });
    expect(readPractice().policy).toEqual({ patrolEnabled: true, keyboardLockEnabled: true });
    const importBlocked = await page.evaluate(() => window.homeAPI.importProfile());
    expect(importBlocked).toMatchObject({
      ok: false,
      blocked: true,
      error: '彩排进行中，无法导入配置方案'
    });
    const overrideStart = readAudit()
      .filter((entry) => entry.event === 'practice-start')
      .pop();
    expect(overrideStart.detail).toMatchObject({
      examId: 'exam-policy-override',
      patrolEnabled: true,
      keyboardLockEnabled: true
    });
    await endPracticeConfirm(true);
    await expect.poll(async () => (await practiceWindows()).length).toBe(0);
    await expect(page.locator('#practiceSummaryModal')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('#practiceSummaryTitle')).toHaveText('设备彩排完成');
    const overrideSummary = await page.locator('#practiceSummaryModal').innerText();
    expect(overrideSummary).toContain('全屏置顶巡检「已演练」');
    expect(overrideSummary).toContain('键盘锁定「已演练」');
    expect(overrideSummary).not.toContain('当前有防作弊策略处于关闭状态');
    await page.click('#btnPracticeSummaryDone');
    expect(JSON.stringify(stripBounds(readData(dataDir)))).toBe(dataBefore);
    const audit = readAudit();
    expect(audit.some((entry) => entry.event === 'security-global-change')).toBe(false);
    expect(audit.some((entry) => entry.event === 'security-exam-change')).toBe(false);
  });

  test('并发与阻断：正式考试与彩排互斥、第二实例、导出与更新阻断', async () => {
    await openApp({
      seed: {
        autoBackup: false,
        exitExamAction: 'home',
        exams: [
          { id: 'exam-concurrency', name: '并发考试', url: server.url, icon: '', createdAt: 100 }
        ]
      }
    });

    // 正式考试进行中拒绝开始彩排
    await openPracticeModal();
    await runPracticeCheck('exam-concurrency');
    await page.click('#btnPracticeClose');
    const formalPage = await startExam(page, app, '并发考试');
    await expect(formalPage.locator('#app')).toContainText('彩排页面已加载');
    const blockedByExam = await page.evaluate((id) => window.homeAPI.startPractice(id), 'exam-concurrency');
    expect(blockedByExam).toMatchObject({ ok: false, error: '考试进行中，无法开始设备彩排' });
    await emergencyExitExam(app, { confirm: true });
    await expect.poll(async () => (await practiceWindows()).length).toBe(0);

    // 进入彩排
    await openPracticeModal();
    await runPracticeCheck('exam-concurrency');
    await startPracticeFromModal({ confirm: true });
    await expect.poll(async () => (await practiceWindows()).length).toBe(1);

    // 彩排中启动正式考试被拒绝并聚焦彩排窗口
    const blockedStart = await page.evaluate((id) => window.homeAPI.startExam(id), 'exam-concurrency');
    expect(blockedStart).toMatchObject({ ok: false, error: '彩排进行中，请先结束设备彩排' });
    expect(await practiceWindows()).toHaveLength(1);

    // 重复发起彩排仅聚焦已有窗口，不弹确认框
    const dialogsBeforeDup = (await getDialogs(app)).length;
    const duplicate = await page.evaluate((id) => window.homeAPI.startPractice(id), 'exam-concurrency');
    expect(duplicate).toEqual({ ok: true });
    expect((await getDialogs(app)).length).toBe(dialogsBeforeDup);
    expect(await practiceWindows()).toHaveLength(1);

    // 导出考试包与检查更新被阻断
    const exportResult = await page.evaluate(
      (id) => window.homeAPI.exportExamPackage({ examId: id }),
      'exam-concurrency'
    );
    expect(exportResult).toMatchObject({ ok: false, error: '彩排进行中，暂时无法导出考试包' });
    const updateResult = await page.evaluate(() => window.homeAPI.checkForUpdates());
    expect(updateResult).toEqual({
      status: 'blocked',
      message: '彩排进行中，暂时无法检查更新'
    });
    const audit = readAudit();
    const updateLog = audit.filter((entry) => entry.event === 'update-check').pop();
    expect(updateLog.detail.status).toBe('blocked');

    // 第二实例：--exam / --profile / --exam-package 均被阻断
    await app.evaluate(() =>
      global.__examE2E.secondInstance(['ChuangxinExamSystem.exe', '--exam', 'exam-concurrency'])
    );
    await app.evaluate(() =>
      global.__examE2E.secondInstance(['ChuangxinExamSystem.exe', '--profile', 'dummy.cxdprofile'])
    );
    await app.evaluate(() =>
      global.__examE2E.secondInstance(['ChuangxinExamSystem.exe', '--exam-package', 'dummy.zip'])
    );
    await expect
      .poll(() => readRuntimeLog().includes('彩排进行中，请先结束设备彩排'))
      .toBe(true);
    expect(readRuntimeLog()).toContain('彩排进行中，无法导入配置方案');
    expect(readRuntimeLog()).toContain('彩排进行中，无法导入考试包');
    expect(readAudit().some((entry) => entry.event === 'exam-start')).toBe(true); // 仅此前正式考试
    expect(readAudit().filter((entry) => entry.event === 'exam-start')).toHaveLength(1);
    expect((await getDialogs(app)).length).toBe(dialogsBeforeDup);

    await endPracticeConfirm(true);
    await expect.poll(async () => (await practiceWindows()).length).toBe(0);
    await expect(page.locator('#practiceSummaryModal')).toBeVisible({ timeout: 20000 });
    await page.click('#btnPracticeSummaryDone');
  });
});
