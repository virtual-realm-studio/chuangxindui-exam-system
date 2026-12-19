'use strict';

const fs = require('fs');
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
  getDialogs
} = require('./helpers/app');

let app;
let page;
let dataDir;
let server;

function writeSeed(dir, seed) {
  fs.writeFileSync(
    path.join(dir, 'data.json'),
    JSON.stringify({ version: 1, theme: 'light', closeBehavior: 'tray', ...seed }, null, 2),
    'utf8'
  );
}

function sessionPath(dir) {
  return path.join(dir, 'session.json');
}

function readSessionFile(dir) {
  try {
    return JSON.parse(fs.readFileSync(sessionPath(dir), 'utf8'));
  } catch (err) {
    return null;
  }
}

function readAudit() {
  const file = path.join(dataDir, 'logs', 'audit.log');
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

async function openApp(options = {}) {
  dataDir = options.dataDir || createTempDataDir();
  if (options.seed) {
    writeSeed(dataDir, options.seed);
  }
  const launched = await launchApp({ dataDir, args: options.args || [] });
  app = launched.app;
  page = launched.page;
  return launched;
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
        // Windows 下同时结束主进程与 Chromium 子进程，避免残留句柄占用单实例锁与缓存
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
  // 等待系统回收进程句柄与文件锁
  await new Promise((resolve) => setTimeout(resolve, 800));
}

async function launchAppWithRetry(options, attempts = 5) {
  let lastError = null;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await launchApp(options);
    } catch (err) {
      lastError = err;
      await new Promise((resolve) => setTimeout(resolve, 1000 * (i + 1)));
    }
  }
  throw lastError;
}

function examStates() {
  return windowStates(app).then((states) => states.filter((state) => state.url.startsWith('http://')));
}

test.describe('壳会话纯逻辑', () => {
  let dir;
  const session = require('../../session');

  test.beforeEach(() => {
    dir = createTempDataDir();
    process.env.EXAM_DATA_DIR = dir;
  });

  test.afterEach(() => {
    delete process.env.EXAM_DATA_DIR;
    removeDir(dir);
  });

  test('只写入 URL/名称/时间/退出码哈希，24 小时内可重开，过期自动清理', () => {
    const now = Date.now();
    const record = session.writeActiveSession(
      { examId: 'e1', url: 'https://exam.example.com/', name: '数学考试', startedAt: now - 1000 },
      { now }
    );
    expect(record).toBeTruthy();
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'session.json'), 'utf8'));
    expect(Object.keys(saved).sort()).toEqual([
      'examId',
      'exitCodeHash',
      'name',
      'startedAt',
      'updatedAt',
      'url',
      'version'
    ]);
    expect(saved.url).toBe('https://exam.example.com/');
    expect(saved.name).toBe('数学考试');
    expect(saved.exitCodeHash).toBe(
      crypto.createHash('sha256').update('active').digest('hex')
    );
    expect(JSON.stringify(saved)).not.toMatch(/answer|remaining|localStorage|examState/i);

    const within = session.peekResumable({ now: now + 23 * 60 * 60 * 1000 });
    expect(within.resume).toBe(true);
    expect(within.session.name).toBe('数学考试');

    // 心跳只刷新最近保存时间，不改变原始开始时间与退出码哈希
    const touched = session.touchSession({ now: now + 2000 });
    expect(touched.startedAt).toBe(now - 1000);
    expect(touched.updatedAt).toBe(now + 2000);
    expect(touched.exitCodeHash).toBe(
      crypto.createHash('sha256').update('active').digest('hex')
    );

    // 非 http/https 地址不写入会话
    expect(session.writeActiveSession({ url: 'file:///C:/exam.html', name: '非法地址' }, { now })).toBeNull();

    // 异常退出时只记录退出码哈希，不保存原始退出码
    const marked = session.markExitCode(3, { now: now + 5000 });
    expect(marked.exitCodeHash).toBe(crypto.createHash('sha256').update('3').digest('hex'));
    expect(fs.readFileSync(path.join(dir, 'session.json'), 'utf8')).not.toContain('"exitCode"');

    const expired = session.peekResumable({ now: now + 25 * 60 * 60 * 1000 });
    expect(expired.resume).toBe(false);
    expect(expired.reason).toBe('expired');
    expect(fs.existsSync(path.join(dir, 'session.json'))).toBe(false);
  });

  test('正常清理与损坏会话处理', () => {
    const fixedNow = Date.now();
    session.writeActiveSession({ url: 'https://exam.example.com/', name: '考试' }, { now: fixedNow });
    // 恰好 24 小时仍可重开，超过 1 毫秒即视为过期并清理
    expect(session.peekResumable({ now: fixedNow + 24 * 60 * 60 * 1000 }).resume).toBe(true);
    const expired = session.peekResumable({ now: fixedNow + 24 * 60 * 60 * 1000 + 1 });
    expect(expired.resume).toBe(false);
    expect(expired.reason).toBe('expired');
    expect(fs.existsSync(path.join(dir, 'session.json'))).toBe(false);

    session.writeActiveSession({ url: 'https://exam.example.com/', name: '考试' }, { now: fixedNow });
    expect(session.clearSession()).toBe(true);
    expect(session.peekResumable({ now: fixedNow }).resume).toBe(false);

    fs.writeFileSync(path.join(dir, 'session.json'), '{bad json', 'utf8');
    const broken = session.peekResumable({ now: fixedNow });
    expect(broken.resume).toBe(false);
    expect(broken.reason).toBe('corrupt');
    expect(fs.existsSync(path.join(dir, 'session.json'))).toBe(false);
  });
});

test.describe('考前自检纯逻辑', () => {
  const preflight = require('../../preflight');

  test('识别常见远控与投屏软件并区分硬阻断与警告', () => {
    const remote = preflight.classifyProcesses(['TeamViewer.exe', 'AnyDesk.exe', 'explorer.exe']);
    expect(remote.remote.map((item) => item.label)).toEqual(['TeamViewer', 'AnyDesk']);
    expect(remote.mirror).toEqual([]);

    const mirror = preflight.classifyProcesses(['Lebo.exe', 'seewocast.exe', 'notepad.exe']);
    expect(mirror.remote).toEqual([]);
    expect(mirror.mirror.map((item) => item.label)).toEqual(['乐播投屏', '希沃传屏']);

    const blocked = preflight.checkEntryBlock(
      { url: 'https://exam.example.com/' },
      { platform: 'win32', processNames: ['TeamViewer.exe'] }
    );
    expect(blocked.blocked).toBe(true);

    const warning = preflight.checkEntryBlock(
      { url: 'https://exam.example.com/' },
      { platform: 'win32', processNames: ['Lebo.exe'] }
    );
    expect(warning.blocked).toBe(false);

    const session = preflight.checkEntryBlock(
      { url: 'https://exam.example.com/' },
      { platform: 'win32', processNames: [], remoteSession: '远程桌面会话（RDP-Tcp#1）' }
    );
    expect(session.blocked).toBe(true);

    // 显式 remoteSession: false 时不再回退读取环境变量
    const explicitFalse = preflight.checkEntryBlock(
      { url: 'https://exam.example.com/' },
      { platform: 'win32', processNames: [], remoteSession: false, env: { SESSIONNAME: 'RDP-Tcp#1' } }
    );
    expect(explicitFalse.blocked).toBe(false);
  });

  test('自检七项结果：异常项仅警告，远控/远程桌面硬阻断', async () => {
    const baseOptions = {
      platform: 'win32',
      system: { platform: 'win32', arch: 'ia32', release: '6.1.7601' },
      isOnBatteryPower: true,
      displayInfo: { width: 1024, height: 600, scaleFactor: 1.5, displayCount: 1 },
      updateInfo: {
        currentVersion: '2.3.0',
        checkMode: 'manual',
        autoDownload: false,
        lastCheck: { status: 'error' }
      },
      connectivity: { ok: false, message: '连接超时：请检查网络连接' },
      timeCheck: { ok: false, message: '系统时间与考试站点相差约 10 分钟，请校准系统时间' },
      processNames: ['Lebo.exe'],
      env: {},
      now: 1700000000000
    };

    const warned = await preflight.runPreflight(
      { id: 'e1', name: '自检考试', url: 'https://exam.example.com/' },
      baseOptions
    );
    expect(warned.ok).toBe(true);
    expect(warned.blocked).toBe(false);
    expect(warned.checkedAt).toBe(1700000000000);
    expect(warned.items.map((item) => item.id)).toEqual([
      'os',
      'power',
      'display',
      'update',
      'connectivity',
      'time',
      'remote'
    ]);
    expect(warned.items.map((item) => item.status)).toEqual([
      'warn',
      'warn',
      'warn',
      'warn',
      'warn',
      'warn',
      'warn'
    ]);
    expect(warned.warnings).toBe(7);
    expect(warned.exam).toEqual({ id: 'e1', name: '自检考试', url: 'https://exam.example.com/' });
    expect(warned.items[0].message).toContain('仅支持 Windows 10/11 x64');
    expect(warned.items[2].message).toContain('缩放 150%');
    expect(warned.items[6].message).toContain('乐播投屏');

    const blocked = await preflight.runPreflight(
      { id: 'e2', name: '远控考试', url: 'https://exam.example.com/' },
      { ...baseOptions, processNames: ['TeamViewer.exe'] }
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.blocked).toBe(true);
    const remoteItem = blocked.items.find((item) => item.id === 'remote');
    expect(remoteItem.status).toBe('block');
    expect(remoteItem.message).toContain('TeamViewer');

    const remoteDesktop = await preflight.runPreflight(
      { id: 'e3', name: '远程桌面考试', url: 'https://exam.example.com/' },
      { ...baseOptions, processNames: [], env: { SESSIONNAME: 'RDP-Tcp#2' } }
    );
    expect(remoteDesktop.blocked).toBe(true);
  });
});

test.describe('2.3.0 客户端 MVP', () => {
  test.beforeEach(async () => {
    server = await startLocalServer(
      [
        '<!DOCTYPE html><html><head><meta charset="utf-8"><title>专注模式考试</title></head>',
        '<body><p id="app">专注模式页面已加载</p><p id="ticks">0</p>',
        '<script>',
        'window.__ticks = 0;',
        'setInterval(function () { window.__ticks += 1; document.getElementById("ticks").textContent = String(window.__ticks); }, 80);',
        'window.examState = { answers: { q1: "A" }, remaining: 123 };',
        'window.userData = { secret: "remaining-time-secret" };',
        'try { localStorage.setItem("userData", "secret-answer"); localStorage.setItem("examState", "local-answer"); } catch (e) {}',
        '</script></body></html>'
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

  test('专注模式：全屏置顶并拦截 Alt+Tab、Win、Alt+F4、Ctrl+Esc、F12，只拦截不判违规不强制交卷', async () => {
    await openApp({
      seed: {
        exams: [{ id: 'exam-focus', name: '本地考试', url: server.url, icon: '', createdAt: 100 }]
      }
    });
    const examPage = await startExam(page, app, '本地考试');
    await expect(examPage.locator('#app')).toHaveText('专注模式页面已加载');

    await expect
      .poll(async () => {
        const exam = (await examStates())[0];
        return exam ? exam.fullscreen : null;
      })
      .toBe(true);
    // Linux 窗口管理器下 isAlwaysOnTop 可能不回报，Windows 上必须为 true
    if (process.platform === 'win32') {
      await expect
        .poll(async () => {
          const exam = (await examStates())[0];
          return exam ? exam.alwaysOnTop : null;
        })
        .toBe(true);
    }

    const blockedInputs = [
      { key: 'Tab', code: 'Tab', alt: true },
      { key: 'Meta', code: 'MetaLeft', meta: true },
      { key: 'F4', code: 'F4', alt: true },
      { key: 'Escape', code: 'Escape', control: true },
      { key: 'F12', code: 'F12' },
      { key: 'I', code: 'KeyI', control: true, shift: true }
    ];
    for (const input of blockedInputs) {
      const result = await emitExamInput(app, { ...input, forceFocus: true });
      expect(result, JSON.stringify(input)).toEqual({ prevented: true });
    }

    // 页面仍存活且计时继续，不被客户端冻结；未触发退出或强制交卷
    const beforeTicks = await examPage.evaluate(() => window.__ticks);
    await examPage.waitForTimeout(350);
    const afterTicks = await examPage.evaluate(() => window.__ticks);
    expect(afterTicks).toBeGreaterThan(beforeTicks);
    expect((await examStates())).toHaveLength(1);
    await expect(examPage.locator('#app')).toHaveText('专注模式页面已加载');

    const auditText = JSON.stringify(readAudit());
    expect(auditText).not.toContain('violation');
    expect(auditText).not.toContain('违规');
    expect(readAudit().some((entry) => entry.event === 'exam-exit')).toBe(false);

    // 组织者应急退出需确认；确认后正常关闭
    const cancel = await emergencyExitExam(app, { confirm: false });
    expect(cancel).toEqual({ prevented: true });
    await page.waitForTimeout(250);
    expect(await examStates()).toHaveLength(1);

    const confirm = await emergencyExitExam(app, { confirm: true });
    expect(confirm).toEqual({ prevented: true });
    await expect.poll(async () => (await examStates()).length).toBe(0);
    expect(readAudit().some((entry) => entry.event === 'exam-emergency-exit')).toBe(true);
    expect(fs.existsSync(sessionPath(dataDir))).toBe(false);
  });

  test('副屏遮挡：考试时创建副屏遮挡窗口，退出后清理', async () => {
    await openApp({
      seed: {
        exams: [{ id: 'exam-overlay', name: '双屏考试', url: server.url, icon: '', createdAt: 100 }]
      }
    });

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

    await startExam(page, app, '双屏考试');

    await expect
      .poll(async () => {
        const states = await windowStates(app);
        return states.some((state) => state.url.includes('focus-overlay.html'));
      })
      .toBe(true);

    const overlay = (await windowStates(app)).find((state) => state.url.includes('focus-overlay.html'));
    expect(overlay.alwaysOnTop).toBe(true);
    expect(overlay.bounds.width).toBe(640);
    expect(overlay.bounds.height).toBe(480);

    await emergencyExitExam(app, { confirm: true });
    await expect.poll(async () => (await examStates()).length).toBe(0);
    await expect
      .poll(async () => (await windowStates(app)).some((state) => state.url.includes('focus-overlay.html')))
      .toBe(false);
  });

  test('壳会话：异常退出后 24 小时内重开原考试 URL 并恢复专注模式，正常退出清理', async () => {
    await openApp({
      seed: {
        exams: [{ id: 'exam-session', name: '会话考试', url: server.url, icon: '', createdAt: 100 }]
      }
    });
    const examPage = await startExam(page, app, '会话考试');
    await expect(examPage.locator('#app')).toHaveText('专注模式页面已加载');

    // 页面写入自己的状态，客户端不得读取或保存
    await examPage.evaluate(() => {
      window.examState.answers.q1 = 'SECRET-ANSWER';
      localStorage.setItem('examState', 'SECRET-LOCAL-STORAGE');
    });

    await expect.poll(() => Boolean(readSessionFile(dataDir))).toBe(true);
    const saved = readSessionFile(dataDir);
    expect(saved.url).toBe(server.url);
    expect(saved.name).toBe('会话考试');
    expect(typeof saved.startedAt).toBe('number');
    expect(typeof saved.updatedAt).toBe('number');
    expect(saved.exitCodeHash).toBe(
      crypto.createHash('sha256').update('active').digest('hex')
    );
    const rawSession = fs.readFileSync(sessionPath(dataDir), 'utf8');
    expect(rawSession).not.toContain('SECRET-ANSWER');
    expect(rawSession).not.toContain('SECRET-LOCAL-STORAGE');
    expect(rawSession).not.toMatch(/answer|remaining|localStorage|examState/i);

    // 模拟进程异常终止（不触发正常关闭清理）
    await killAppAbnormally(app);
    app = null;
    page = null;

    const relaunched = await launchAppWithRetry({ dataDir });
    app = relaunched.app;
    page = relaunched.page;

    await expect
      .poll(async () => (await examStates()).length, { timeout: 20 * 1000 })
      .toBe(1);
    await expect
      .poll(async () => {
        const exam = (await examStates())[0];
        if (!exam) {
          return null;
        }
        return {
          fullscreen: exam.fullscreen,
          alwaysOnTop: process.platform === 'win32' ? exam.alwaysOnTop : true
        };
      })
      .toEqual({ fullscreen: true, alwaysOnTop: true });
    const resumed = (await examStates())[0];
    expect(resumed.url.startsWith(server.url)).toBe(true);
    expect(resumed.title).toBe('创新队考试系统');

    // 直接加载原考试页面，不显示客户端恢复页
    const states = await windowStates(app);
    expect(states.some((state) => /recovery|restore|resume/i.test(state.url))).toBe(false);
    const homeState = states.find((state) => state.url.includes('home.html'));
    expect(homeState ? homeState.visible : false).toBe(false);
    const resumedPage = app.windows().find((win) => win.url().startsWith('http://'));
    expect(resumedPage).toBeTruthy();
    await expect(resumedPage.locator('#app')).toHaveText('专注模式页面已加载');
    expect(await resumedPage.evaluate(() => window.examState.answers.q1)).toBe('A');

    await expect
      .poll(() => readAudit().some((entry) => entry.event === 'session-reopen'))
      .toBe(true);
    const reopenLog = readAudit().find((entry) => entry.event === 'session-reopen');
    expect(reopenLog.detail.examUrl).toBe(server.url);
    expect(JSON.stringify(reopenLog)).not.toContain('SECRET');

    // 正常退出清理会话；再次启动不再重开
    await emergencyExitExam(app, { confirm: true });
    await expect.poll(async () => (await examStates()).length).toBe(0);
    await expect.poll(() => fs.existsSync(sessionPath(dataDir))).toBe(false);

    await closeApp(app);
    app = null;
    await new Promise((resolve) => setTimeout(resolve, 500));
    const afterClean = await launchAppWithRetry({ dataDir });
    app = afterClean.app;
    page = afterClean.page;
    await page.waitForTimeout(800);
    expect(await examStates()).toHaveLength(0);
    expect(readAudit().filter((entry) => entry.event === 'session-reopen')).toHaveLength(1);
  });

  test('壳会话：超过 24 小时不再重开并清理过期会话', async () => {
    const old = Date.now() - 25 * 60 * 60 * 1000;
    dataDir = createTempDataDir();
    writeSeed(dataDir, {
      exams: [{ id: 'exam-expired', name: '过期会话考试', url: server.url, icon: '', createdAt: 100 }]
    });
    fs.writeFileSync(
      sessionPath(dataDir),
      JSON.stringify({
        version: 1,
        examId: 'exam-expired',
        url: server.url,
        name: '过期会话考试',
        startedAt: old - 1000,
        updatedAt: old,
        exitCodeHash: crypto.createHash('sha256').update('active').digest('hex')
      }),
      'utf8'
    );

    const launched = await launchApp({ dataDir });
    app = launched.app;
    page = launched.page;

    await page.waitForTimeout(800);
    expect(await examStates()).toHaveLength(0);
    expect(fs.existsSync(sessionPath(dataDir))).toBe(false);
    const states = await windowStates(app);
    expect(states.some((state) => state.url.includes('home.html') && state.visible)).toBe(true);
    expect(readAudit().some((entry) => entry.event === 'session-expired')).toBe(true);
    expect(readAudit().some((entry) => entry.event === 'session-reopen')).toBe(false);
  });

  test('考前自检：只读报告、投屏警告可进入、远控/远程桌面硬阻断', async () => {
    const closedUrl = await getClosedPortUrl();
    await openApp({
      seed: {
        exams: [
          { id: 'exam-preflight', name: '自检考试', url: server.url, icon: '', createdAt: 100 },
          { id: 'exam-offline', name: '离线考试', url: closedUrl, icon: '', createdAt: 90 }
        ]
      }
    });

    // 等启动期的窗口位置保存完成后再取只读快照
    await page.waitForTimeout(800);
    const beforeData = JSON.stringify(readData(dataDir));
    await page.click('#btnPreflight');
    await expect(page.locator('#preflightModal')).toBeVisible();
    await page.selectOption('#preflightExam', 'exam-preflight');
    await page.click('#btnRunPreflight');

    await expect(page.locator('#preflightList .preflight-item')).toHaveCount(7);
    await expect(page.locator('#preflightStatus')).toBeVisible();
    await expect(page.locator('#preflightStatus')).toContainText('可以进入考试');
    const ids = await page.locator('#preflightList .preflight-item').evaluateAll((nodes) =>
      nodes.map((node) => node.dataset.id)
    );
    expect(ids).toEqual(['os', 'power', 'display', 'update', 'connectivity', 'time', 'remote']);
    await expect(page.locator('#preflightList .preflight-item[data-id="connectivity"]')).toHaveAttribute(
      'data-status',
      'ok'
    );
    await expect(page.locator('#preflightList .preflight-item[data-id="remote"]')).toHaveAttribute(
      'data-status',
      'ok'
    );
    await expect(page.locator('#preflightList .preflight-item[data-id="time"]')).toHaveAttribute(
      'data-status',
      'ok'
    );
    await expect(page.locator('#btnPreflightEnter')).toBeEnabled();
    expect(readAudit().some((entry) => entry.event === 'preflight-check')).toBe(true);

    // 断网/站点不可达只是警告，不硬阻断
    await page.selectOption('#preflightExam', 'exam-offline');
    await page.click('#btnRunPreflight');
    await expect(page.locator('#preflightList .preflight-item[data-id="connectivity"]')).toHaveAttribute(
      'data-status',
      'warn'
    );
    await expect(page.locator('#btnPreflightEnter')).toBeEnabled();

    // 投屏软件：警告但可进入
    await page.selectOption('#preflightExam', 'exam-preflight');
    await app.evaluate(() => global.__examE2E.setPreflightProcesses(['Lebo.exe']));
    await page.click('#btnRunPreflight');
    await expect(page.locator('#preflightList .preflight-item[data-id="remote"]')).toHaveAttribute(
      'data-status',
      'warn'
    );
    await expect(page.locator('#preflightList .preflight-item[data-id="remote"]')).toContainText('乐播投屏');
    await expect(page.locator('#btnPreflightEnter')).toBeEnabled();

    // 远控软件：硬阻断，弹窗内不能进入，直接点卡片也被阻断
    await app.evaluate(() => global.__examE2E.setPreflightProcesses(['TeamViewer.exe']));
    await page.click('#btnRunPreflight');
    await expect(page.locator('#preflightList .preflight-item[data-id="remote"]')).toHaveAttribute(
      'data-status',
      'block'
    );
    await expect(page.locator('#preflightStatus')).toContainText('阻断');
    await expect(page.locator('#btnPreflightEnter')).toBeDisabled();
    await page.click('#btnPreflightClose');
    await expect(page.locator('#preflightModal')).toBeHidden();

    await page.locator('[aria-label="进入考试 自检考试"]').dispatchEvent('click');
    await expect(page.locator('.toast').filter({ hasText: '远程控制' }).last()).toBeVisible();
    expect(await examStates()).toHaveLength(0);
    expect(readAudit().some((entry) => entry.event === 'preflight-blocked')).toBe(true);

    // 远程桌面会话同样硬阻断
    await app.evaluate(() => {
      global.__examE2E.setPreflightProcesses([]);
      global.__examE2E.setPreflightRemoteSession(true);
    });
    await page.click('#btnPreflight');
    await page.click('#btnRunPreflight');
    await expect(page.locator('#preflightList .preflight-item[data-id="remote"]')).toHaveAttribute(
      'data-status',
      'block'
    );
    await expect(page.locator('#btnPreflightEnter')).toBeDisabled();
    await page.click('#btnPreflightClose');

    // 只读：自检前后设置与考试列表未变化（排除窗口位置自动记忆）
    const stripBounds = (data) => {
      const copy = { ...(data || {}) };
      delete copy.windowBounds;
      return JSON.stringify(copy);
    };
    expect(stripBounds(readData(dataDir))).toBe(stripBounds(JSON.parse(beforeData)));
  });

  test('无页面桥接：考试页保持浏览器独立，客户端不读取页面状态', async () => {
    await openApp({
      seed: {
        exams: [{ id: 'exam-bridge', name: '无桥接考试', url: server.url, icon: '', createdAt: 100 }]
      }
    });
    const examPage = await startExam(page, app, '无桥接考试');
    await expect(examPage.locator('#app')).toHaveText('专注模式页面已加载');

    const info = await examPage.evaluate(() => ({
      homeAPI: typeof window.homeAPI,
      examAPI: typeof window.examAPI,
      examBridge: typeof window.examBridge,
      nodeRequire: typeof window.require,
      nodeProcess: typeof window.process,
      examState: window.examState && window.examState.answers ? window.examState.answers.q1 : null,
      storedUserData: localStorage.getItem('userData'),
      storedExamState: localStorage.getItem('examState'),
      recoveryHook: typeof window.__examRecovery,
      recoveryGlobals: ['__examRecovery', 'examRecovery', '__examResume', 'examResume'].filter(
        (key) => typeof window[key] !== 'undefined'
      )
    }));
    expect(info.homeAPI).toBe('undefined');
    expect(info.examAPI).toBe('undefined');
    expect(info.examBridge).toBe('undefined');
    expect(info.nodeRequire).toBe('undefined');
    expect(info.nodeProcess).toBe('undefined');
    expect(info.examState).toBe('A');
    expect(info.storedUserData).toBe('secret-answer');
    expect(info.storedExamState).toBe('local-answer');
    expect(info.recoveryHook).toBe('undefined');
    expect(info.recoveryGlobals).toEqual([]);

    // 页面本身无需客户端即可通过浏览器访问
    const response = await fetch(server.url);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('专注模式页面已加载');

    // 退出后不保存任何页面状态
    await emergencyExitExam(app, { confirm: true });
    await expect.poll(async () => (await examStates()).length).toBe(0);
    expect(fs.existsSync(sessionPath(dataDir))).toBe(false);
    const auditText = JSON.stringify(readAudit());
    expect(auditText).not.toContain('secret-answer');
    expect(auditText).not.toContain('local-answer');
    expect(auditText).not.toContain('remaining-time-secret');
  });

  test('网络：断网期间客户端不冻结页面与计时、不弹阻塞提示、不强制退出', async () => {
    await openApp({
      seed: {
        exams: [{ id: 'exam-net', name: '断网考试', url: server.url, icon: '', createdAt: 100 }]
      }
    });
    const examPage = await startExam(page, app, '断网考试');
    await expect(examPage.locator('#app')).toHaveText('专注模式页面已加载');
    await expect.poll(() => Boolean(readSessionFile(dataDir))).toBe(true);

    await app.evaluate(({ session }) => session.defaultSession.enableNetworkEmulation({ offline: true }));
    try {
      const before = await examPage.evaluate(() => window.__ticks);
      await examPage.waitForTimeout(450);
      const after = await examPage.evaluate(() => window.__ticks);
      expect(after).toBeGreaterThan(before);

      expect(await examStates()).toHaveLength(1);
      expect(await examPage.locator('#app').textContent()).toBe('专注模式页面已加载');
      const dialogs = await getDialogs(app);
      expect(
        dialogs.some(
          (dialog) => dialog.message === '网页加载失败' || dialog.message === '考试页面多次异常退出'
        )
      ).toBe(false);
      const audit = readAudit();
      expect(audit.some((entry) => entry.event === 'exam-exit' || entry.event === 'exam-crash')).toBe(
        false
      );
      expect(fs.existsSync(sessionPath(dataDir))).toBe(true);
    } finally {
      await app.evaluate(({ session }) => session.defaultSession.disableNetworkEmulation());
    }

    await emergencyExitExam(app, { confirm: true });
    await expect.poll(async () => (await examStates()).length).toBe(0);
    await expect.poll(() => fs.existsSync(sessionPath(dataDir))).toBe(false);
  });

  test('壳会话：页面自行关闭窗口（交卷）后清理会话，重启不再重开', async () => {
    await openApp({
      seed: {
        exams: [{ id: 'exam-close', name: '交卷考试', url: server.url, icon: '', createdAt: 100 }]
      }
    });
    const examPage = await startExam(page, app, '交卷考试');
    await expect(examPage.locator('#app')).toHaveText('专注模式页面已加载');
    await expect.poll(() => Boolean(readSessionFile(dataDir))).toBe(true);

    await examPage.evaluate(() => window.close());
    await expect.poll(async () => (await examStates()).length).toBe(0);
    await expect.poll(() => fs.existsSync(sessionPath(dataDir))).toBe(false);
    expect(readAudit().some((entry) => entry.event === 'exam-exit')).toBe(true);

    await closeApp(app);
    app = null;
    await new Promise((resolve) => setTimeout(resolve, 500));
    const relaunched = await launchAppWithRetry({ dataDir });
    app = relaunched.app;
    page = relaunched.page;
    await page.waitForTimeout(600);
    expect(await examStates()).toHaveLength(0);
    expect(readAudit().filter((entry) => entry.event === 'session-reopen')).toHaveLength(0);
  });

  test('考前自检：切换考试后旧检测结果不会回填到新考试', async () => {
    const closedUrl = await getClosedPortUrl();
    const slowServer = await startLocalServer('<html><body>慢速站点</body></html>', {
      delayMs: 500
    });
    try {
      await openApp({
        seed: {
          exams: [
            { id: 'exam-slow', name: '慢速考试', url: slowServer.url, icon: '', createdAt: 100 },
            { id: 'exam-closed', name: '离线考试', url: closedUrl, icon: '', createdAt: 90 }
          ]
        }
      });

      await page.click('#btnPreflight');
      await expect(page.locator('#preflightModal')).toBeVisible();
      await page.selectOption('#preflightExam', 'exam-slow');
      await page.click('#btnRunPreflight');
      await expect(page.locator('#preflightStatus')).toContainText('正在检测');

      // 检测进行中切换考试：立即清空旧视图并允许重新检测
      await page.selectOption('#preflightExam', 'exam-closed');
      await expect(page.locator('#preflightList .preflight-item')).toHaveCount(0);
      await expect(page.locator('#preflightStatus')).toBeHidden();
      await expect(page.locator('#btnRunPreflight')).toBeEnabled();
      await expect(page.locator('#btnPreflightEnter')).toBeDisabled();

      // 等旧请求（连通性 + 系统时间两次请求）全部返回后，旧结果仍不应回填
      await expect.poll(() => slowServer.getRequests(), { timeout: 10000 }).toBeGreaterThanOrEqual(2);
      await page.waitForTimeout(800);
      await expect(page.locator('#preflightList .preflight-item')).toHaveCount(0);
      await expect(page.locator('#preflightStatus')).toBeHidden();
      await expect(page.locator('#btnPreflightEnter')).toBeDisabled();

      await page.click('#btnRunPreflight');
      await expect(page.locator('#preflightList .preflight-item')).toHaveCount(7);
      await expect(page.locator('#preflightList .preflight-item[data-id="connectivity"]')).toHaveAttribute(
        'data-status',
        'warn'
      );
      await expect(page.locator('#btnPreflightEnter')).toBeEnabled();
    } finally {
      await slowServer.close();
    }
  });

  test('加载失败重试与状态提示保留', async () => {
    const closedUrl = await getClosedPortUrl();
    await openApp({
      seed: {
        skipExamConfirm: true,
        exams: [{ id: 'exam-fail', name: '加载失败考试', url: closedUrl, icon: '', createdAt: 100 }]
      }
    });

    await pushMessageResponses(app, [0, 2]);
    await page.locator('[aria-label="进入考试 加载失败考试"]').dispatchEvent('click');
    await expect
      .poll(async () => (await getDialogs(app)).some((dialog) => dialog.message === '网页加载失败'), {
        timeout: 20 * 1000
      })
      .toBe(true);
    const failed = (await getDialogs(app)).find((dialog) => dialog.message === '网页加载失败');
    expect(failed.detail).toContain('排查建议：连接被拒绝');
    expect(failed.buttons).toEqual(['重试', '生成诊断包…', '退出考试']);
    await expect.poll(async () => (await examStates()).length).toBe(0);
    expect(readAudit().some((entry) => entry.event === 'exam-load-failed')).toBe(true);
    expect(readAudit().some((entry) => entry.event === 'exam-reload-retry')).toBe(true);
  });
});
