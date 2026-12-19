'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

const {
  createTempDataDir,
  removeDir,
  launchApp,
  closeApp,
  windowStates,
  emitExamInput,
  emergencyExitExam,
  startExam,
  startLocalServer,
  pushMessageResponses,
  getDialogs
} = require('./helpers/app');

const EXAM_ID = 'exam-local';

let app;
let page;
let dataDir;
let server;

async function openWithExam(url) {
  dataDir = createTempDataDir();
  fs.writeFileSync(
    path.join(dataDir, 'data.json'),
    JSON.stringify({
      version: 1,
      theme: 'light',
      closeBehavior: 'tray',
      exams: [
        {
          id: EXAM_ID,
          name: '本地考试',
          url,
          icon: '',
          createdAt: 1000
        }
      ]
    }),
    'utf8'
  );

  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;
}

test.beforeEach(async () => {
  server = await startLocalServer(
    '<!DOCTYPE html><html><head><meta charset="utf-8"><title>考试页面</title></head><body><p id="app">考试页面已加载</p></body></html>'
  );
});

test.afterEach(async () => {
  await closeApp(app);
  if (dataDir) {
    removeDir(dataDir);
  }
  if (server) {
    await server.close();
  }
});

test('进入考试打开全屏置顶的考试窗口并隐藏主界面', async () => {
  await openWithExam(server.url);
  const examPage = await startExam(page, app, '本地考试');

  await expect(examPage.locator('#app')).toHaveText('考试页面已加载');
  expect(examPage.url().startsWith(server.url)).toBe(true);
  // 进入考试会记录最近使用时间，供「最近使用」排序使用
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'data.json'), 'utf8'));
  expect(saved.exams[0].lastUsedAt).toBeGreaterThan(0);

  await expect
    .poll(async () => {
      const states = await windowStates(app);
      const exam = states.find((state) => state.url.startsWith('http://'));
      const home = states.find((state) => state.url.includes('home.html'));
      return Boolean(exam && home && exam.fullscreen && exam.alwaysOnTop && !home.visible);
    })
    .toBe(true);

  const states = await windowStates(app);
  const exam = states.find((state) => state.url.startsWith('http://'));
  expect(exam.title).toBe('创新队考试系统');
  expect(exam.devToolsOpened).toBe(false);
});

test('考试窗口仅放行白名单快捷键', async () => {
  await openWithExam(server.url);
  await startExam(page, app, '本地考试');

  const blocked = [
    { key: 'a', code: 'KeyA', control: true },
    { key: 'F12', code: 'F12' },
    { key: 'p', code: 'KeyP', control: true },
    { key: 's', code: 'KeyS', control: true },
    { key: 'I', code: 'KeyI', control: true, shift: true },
    { key: ' ', code: 'Space', alt: true },
    { key: 'Insert', code: 'Insert', shift: true },
    { key: 'F4', code: 'F4', alt: true },
    { key: 'Escape', code: 'Escape', control: true },
    { key: 'Tab', code: 'Tab', alt: true },
    { key: 'Meta', code: 'MetaLeft', meta: true }
  ];

  for (const input of blocked) {
    const result = await emitExamInput(app, { ...input, forceFocus: true });
    expect(result, JSON.stringify(input)).toEqual({ prevented: true });
  }

  const modifier = await emitExamInput(app, { key: 'Control', code: 'ControlLeft', forceFocus: true });
  expect(modifier).toEqual({ prevented: false });
});

test('窗口失焦时不拦截键盘事件', async () => {
  await openWithExam(server.url);
  await startExam(page, app, '本地考试');

  const focused = await emitExamInput(app, {
    key: 'a',
    code: 'KeyA',
    control: true,
    forceFocus: true
  });
  expect(focused).toEqual({ prevented: true });

  const blurred = await emitExamInput(app, {
    key: 'a',
    code: 'KeyA',
    control: true,
    forceFocus: false
  });
  expect(blurred).toEqual({ prevented: false });
});

// 在考试窗口创建前挂接全屏事件监听，避免只靠 isFullScreen() 轮询误判过渡完成
async function installFullScreenProbe() {
  await app.evaluate(({ app: electronApp }) => {
    global.__e2eFullScreenEvents = [];
    if (global.__e2eFullScreenProbeInstalled) {
      return;
    }
    global.__e2eFullScreenProbeInstalled = true;
    electronApp.on('browser-window-created', (_event, win) => {
      win.on('enter-full-screen', () => {
        global.__e2eFullScreenEvents.push({ id: win.id, type: 'enter', at: Date.now() });
      });
      win.on('leave-full-screen', () => {
        global.__e2eFullScreenEvents.push({ id: win.id, type: 'leave', at: Date.now() });
      });
    });
  });
}

async function readExamFullScreenState() {
  return app.evaluate(({ BrowserWindow }) => {
    const exam = BrowserWindow.getAllWindows().find((win) => {
      if (win.isDestroyed()) {
        return false;
      }
      const contents = win.webContents;
      if (!contents || contents.isDestroyed()) {
        return false;
      }
      const url = contents.getURL();
      return url.startsWith('http://') || url.startsWith('https://');
    });
    if (!exam) {
      return null;
    }
    return {
      id: exam.id,
      visible: exam.isVisible(),
      fullscreen: exam.isFullScreen(),
      maximized: exam.isMaximized(),
      events: (global.__e2eFullScreenEvents || [])
        .filter((entry) => entry.id === exam.id)
        .map((entry) => entry.type)
    };
  });
}

// 等待窗口可见、全屏状态符合预期且全屏事件在稳定窗口内不再变化，覆盖 enter/leave 过渡期
async function waitForExamFullScreen(expected, options = {}) {
  const timeout = options.timeout || 15000;
  const stableMs = options.stableMs === undefined ? 250 : options.stableMs;
  const deadline = Date.now() + timeout;
  let lastState = null;
  let lastEventCount = -1;
  let stableSince = Date.now();
  while (Date.now() < deadline) {
    const state = await readExamFullScreenState();
    lastState = state;
    if (state) {
      if (state.events.length !== lastEventCount) {
        lastEventCount = state.events.length;
        stableSince = Date.now();
      }
      if (
        state.visible &&
        state.fullscreen === expected &&
        Date.now() - stableSince >= stableMs
      ) {
        return state;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(
    `等待考试窗口${expected ? '进入' : '退出'}全屏超时：${JSON.stringify(lastState)}`
  );
}

test('F11 切换全屏状态', async () => {
  await openWithExam(server.url);
  await installFullScreenProbe();
  await startExam(page, app, '本地考试');

  // 等待 ready-to-show 完成、窗口真正可见且进入全屏稳定后再发送 F11；
  // 仅判断 isFullScreen() 可能在窗口尚未显示时就被构造参数误判为已完成
  await waitForExamFullScreen(true, { stableMs: 300 });

  const pressF11 = async (expectedFullscreen, expectedEvent) => {
    const before = await readExamFullScreenState();
    const beforeCount = before.events.filter((type) => type === expectedEvent).length;
    const result = await emitExamInput(app, { key: 'F11', code: 'F11', forceFocus: true });
    expect(result).toEqual({ prevented: true });
    const state = await waitForExamFullScreen(expectedFullscreen, {
      // 退出全屏后还会触发 maximize，留出更长的稳定期确认不会回弹
      stableMs: expectedFullscreen ? 250 : 450
    });
    // 个别平台可能对同一次切换触发多次同名事件，只要求观察到新的目标事件
    expect(state.events.filter((type) => type === expectedEvent).length).toBeGreaterThan(beforeCount);
    return state;
  };

  // 退出全屏：等待 leave-full-screen 事件与状态稳定后再发下一次 F11
  await pressF11(false, 'leave');
  // 再次进入全屏：等待 enter-full-screen 事件完成
  await pressF11(true, 'enter');

  // 连续多次 F11：每次都在前一次过渡完成后发送，避免过渡期竞态导致状态错位
  await pressF11(false, 'leave');
  await pressF11(true, 'enter');
});

test('Alt+F4 被专注模式拦截，组织者应急退出需确认且退出后主界面保持隐藏', async () => {
  await openWithExam(server.url);
  const examPage = await startExam(page, app, '本地考试');

  // 等待全屏切换完成，避免在窗口过渡期间关闭导致渲染进程异常
  await expect
    .poll(async () => {
      const exam = (await windowStates(app)).find((state) => state.url.startsWith('http://'));
      return exam ? exam.fullscreen : null;
    })
    .toBe(true);
  await page.waitForTimeout(500);

  // Alt+F4 只拦截，不退出、不判违规、不强制交卷
  const altF4 = await emitExamInput(app, { key: 'F4', code: 'F4', alt: true, forceFocus: true });
  expect(altF4).toEqual({ prevented: true });
  expect((await windowStates(app)).filter((state) => state.url.startsWith('http://'))).toHaveLength(1);
  await expect(examPage.locator('#app')).toHaveText('考试页面已加载');

  // 取消应急退出：考试继续
  const cancelled = await emergencyExitExam(app, { confirm: false });
  expect(cancelled).toEqual({ prevented: true });
  await expect
    .poll(async () => (await getDialogs(app)).some((dialog) => dialog.title === '组织者应急退出'))
    .toBe(true);
  await page.waitForTimeout(300);
  expect((await windowStates(app)).filter((state) => state.url.startsWith('http://'))).toHaveLength(1);

  // 确认应急退出：关闭考试窗口，主界面保持隐藏，应用不退出
  await emergencyExitExam(app, { confirm: true });
  await expect
    .poll(async () => (await windowStates(app)).filter((state) => state.url.startsWith('http://')).length)
    .toBe(0);
  const states = await windowStates(app);
  expect(states).toHaveLength(1);
  expect(states[0].visible).toBe(false);
  expect(await app.evaluate(() => 1 + 1)).toBe(2);
});

test('考试页面禁用剪贴板、右键菜单与拖拽', async () => {
  await openWithExam(server.url);
  const examPage = await startExam(page, app, '本地考试');

  const result = await examPage.evaluate(() => {
    const fire = (type) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    };
    return {
      clipboard: typeof navigator.clipboard,
      copyCommand: document.execCommand('copy'),
      pasteCommand: document.execCommand('paste'),
      copy: fire('copy'),
      cut: fire('cut'),
      paste: fire('paste'),
      contextmenu: fire('contextmenu'),
      dragstart: fire('dragstart'),
      drop: fire('drop')
    };
  });

  expect(result.clipboard).toBe('undefined');
  expect(result.copyCommand).toBe(false);
  expect(result.pasteCommand).toBe(false);
  expect(result.copy).toBe(true);
  expect(result.cut).toBe(true);
  expect(result.paste).toBe(true);
  expect(result.contextmenu).toBe(true);
  expect(result.dragstart).toBe(true);
  expect(result.drop).toBe(true);
});

test('考试页面禁止新窗口与危险协议跳转', async () => {
  await openWithExam(server.url);
  const examPage = await startExam(page, app, '本地考试');

  const opened = await examPage.evaluate(() => window.open('https://example.com') === null);
  expect(opened).toBe(true);

  const before = examPage.url();
  await examPage.evaluate(() => {
    window.location.href = 'file:///C:/Windows/win.ini';
  });
  await page.waitForTimeout(600);
  expect(examPage.url()).toBe(before);
});

test('考试窗口无法打开开发者工具', async () => {
  await openWithExam(server.url);
  await startExam(page, app, '本地考试');

  await app.evaluate(({ BrowserWindow }) => {
    const exam = BrowserWindow.getAllWindows().find(
      (win) => !win.webContents.getURL().startsWith('file://')
    );
    try {
      exam.webContents.openDevTools();
    } catch (err) {
      // devTools 关闭时可能直接抛错
    }
  });
  await page.waitForTimeout(500);

  const exam = (await windowStates(app)).find((state) => state.url.startsWith('http://'));
  expect(exam.devToolsOpened).toBe(false);
});

test('网页加载失败时弹出重试对话框并退出考试', async () => {
  await openWithExam('http://127.0.0.1:1/');

  await pushMessageResponses(app, [0, 1]);
  const newWindow = app.waitForEvent('window', {
    predicate: (win) => !win.url().startsWith('file://'),
    timeout: 20 * 1000
  });
  await page.locator('[aria-label="进入考试 本地考试"]').dispatchEvent('click');
  const examPage = await newWindow;
  await examPage.waitForLoadState('domcontentloaded').catch(() => {});

  await expect
    .poll(async () => (await getDialogs(app)).some((options) => options.message === '网页加载失败'))
    .toBe(true);

  await expect
    .poll(async () => (await windowStates(app)).filter((state) => state.url.startsWith('http://')).length)
    .toBe(0);

  const states = await windowStates(app);
  expect(states[0].visible).toBe(false);
});

test('取消进入考试不会创建考试窗口', async () => {
  await openWithExam(server.url);
  await pushMessageResponses(app, [1]);
  await page.locator('[aria-label="进入考试 本地考试"]').dispatchEvent('click');
  await page.waitForTimeout(500);

  const states = await windowStates(app);
  expect(states).toHaveLength(1);
  expect(states[0].visible).toBe(true);
});

test('考试进行中再次进入只聚焦，导入被拦截', async () => {
  await openWithExam(server.url);
  await startExam(page, app, '本地考试');

  const startResult = await page.evaluate((id) => window.homeAPI.startExam(id), EXAM_ID);
  expect(startResult).toEqual({ ok: true });
  expect((await windowStates(app)).filter((state) => state.url.startsWith('http://'))).toHaveLength(1);

  const importResult = await page.evaluate(() => window.homeAPI.importExam());
  expect(importResult).toEqual({ ok: false, error: '考试进行中，请稍后再试' });

  const before = (await getDialogs(app)).length;
  await app.evaluate(() => {
    global.__examE2E.secondInstance(['ChuangxinExamSystem.exe', '.', 'C:/not-exists.cxdkh']);
  });
  await page.waitForTimeout(400);
  expect((await getDialogs(app)).length).toBe(before);
  expect((await windowStates(app)).filter((state) => state.url.startsWith('http://'))).toHaveLength(1);
});
