'use strict';

const fs = require('fs');
const path = require('path');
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
  emitExamInput,
  startExam,
  startLocalServer
} = require('./helpers/app');

let app;
let page;
let dataDir;
let server;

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

function profilePayload(overrides = {}) {
  return {
    format: 'cxdprofile',
    version: 1,
    app: '创新队考试系统',
    exportedAt: new Date().toISOString(),
    settings: {
      theme: 'dark',
      accentColor: 'purple',
      uiScale: 110,
      patrolEnabled: false,
      keyboardLockEnabled: false,
      autoBackup: true
    },
    exams: [
      {
        name: '方案考试一',
        url: 'https://profile-one.example.com/',
        icon: '',
        group: '高一',
        tags: ['数学'],
        favorite: true,
        notes: '方案一须知',
        patrolEnabled: true,
        keyboardLockEnabled: false
      },
      {
        name: '方案考试二',
        url: 'https://profile-two.example.com/',
        icon: ''
      }
    ],
    ...overrides
  };
}

function writeProfile(filePath, overrides) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(profilePayload(overrides), null, 2), 'utf8');
  return filePath;
}

function readLogs(name) {
  const file = path.join(dataDir, 'logs', name);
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

function readAudit() {
  return readLogs('audit.log');
}

function readRuntime() {
  return readLogs('runtime.log');
}

function profileImportLogs() {
  return readAudit().filter((entry) => entry.event === 'profile-import');
}

// 比较业务数据时忽略窗口位置（启动或显示窗口时可能自动保存窗口状态）
function stableDataSnapshot() {
  const data = readData(dataDir) || {};
  const copy = { ...data };
  delete copy.windowBounds;
  return JSON.stringify(copy);
}

function importProfileSecondInstance(profilePath, extraArgs = []) {
  return app.evaluate((_, payload) => {
    return global.__examE2E.secondInstance([
      'ChuangxinExamSystem.exe',
      ...(payload.extraArgs || []),
      '--profile',
      payload.profilePath
    ]);
  }, { profilePath, extraArgs });
}

function importResultToast(pageRef) {
  return pageRef.locator('.toast').filter({ hasText: '已导入考试方案（共' });
}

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
});

test('冷启动双击裸 .cxdprofile：静默导入、保留内置考试、显示主界面并 Toast 一次', async () => {
  dataDir = createTempDataDir();
  seedData(dataDir, {
    startMinimized: true,
    theme: 'light',
    accentColor: 'blue',
    exams: [
      { id: 'old-exam', name: '旧考试', url: 'https://old.example.com/', icon: '', createdAt: 100 }
    ]
  });

  const longDir = path.join(
    dataDir,
    '长路径目录-ABCDEFGHIJKLMN',
    '第二层-ABCDEFGHIJKLMN',
    '第三层-ABCDEFGHIJKLMN'
  );
  const profilePath = writeProfile(path.join(longDir, "配置 方案 & ' #.cxdprofile"));

  const launched = await launchApp({ dataDir, args: [profilePath] });
  app = launched.app;
  page = launched.page;

  await expect(importResultToast(page)).toHaveCount(1);
  await expect(importResultToast(page)).toBeVisible();
  await expect(importResultToast(page)).toContainText('已导入考试方案（共 2 个自定义考试）');

  await expect
    .poll(() => {
      const data = readData(dataDir);
      return data ? data.exams.map((exam) => exam.name).join(',') : '';
    })
    .toBe('方案考试一,方案考试二');

  const data = readData(dataDir);
  expect(data.theme).toBe('dark');
  expect(data.accentColor).toBe('purple');
  expect(data.uiScale).toBe(110);
  expect(data.patrolEnabled).toBe(false);
  expect(data.keyboardLockEnabled).toBe(false);

  await expect
    .poll(async () => {
      const states = await windowStates(app);
      const home = states.find((state) => state.url.includes('home.html'));
      return home ? home.visible : false;
    })
    .toBe(true);

  await expect(page.locator('.exam-card').filter({ hasText: '创新队测试网页' })).toBeVisible();
  await expect(page.locator('.exam-card').filter({ hasText: '方案考试一' })).toBeVisible();
  await expect(page.locator('.exam-card').filter({ hasText: '旧考试' })).toHaveCount(0);

  expect(profileImportLogs()).toHaveLength(1);
  expect(profileImportLogs()[0].detail).toMatchObject({ source: 'cli', examCount: 2 });
  const startup = readRuntime().filter((entry) => entry.event === 'startup-cli');
  expect(startup.length).toBeGreaterThan(0);
  expect(startup[startup.length - 1]).toMatchObject({ level: 'success' });
  expect(startup[startup.length - 1].detail).toMatchObject({
    source: 'launch',
    args: '--profile',
    profile: path.basename(profilePath)
  });

  // 开启自动备份时导入前会先备份当前数据
  const backups = fs
    .readdirSync(path.join(dataDir, 'backups'))
    .filter((name) => /^data-\d{8}-\d{6}-\d{3}(?:-\d+)?\.json$/.test(name));
  expect(backups.length).toBeGreaterThan(0);
});

test('冷启动异常 .cxdprofile：先显示主界面再弹错误框，数据保持不变', async () => {
  dataDir = createTempDataDir();
  seedData(dataDir, {
    theme: 'dark',
    accentColor: 'green',
    exams: [
      { id: 'keep-exam', name: '保持考试', url: 'https://keep.example.com/', icon: '', createdAt: 100 }
    ]
  });
  const missingPath = path.join(dataDir, '不存在的方案.cxdprofile');
  const launched = await launchApp({ dataDir, args: ['--profile', missingPath] });
  app = launched.app;
  page = launched.page;

  await expect
    .poll(async () => (await getDialogs(app)).length)
    .toBeGreaterThan(0);

  const dialogs = await getDialogs(app);
  expect(dialogs[0].message).toBe('启动参数处理失败');
  expect(dialogs[0].detail).toBe('无法读取配置文件，请确认文件存在');

  await expect
    .poll(async () => {
      const states = await windowStates(app);
      const home = states.find((state) => state.url.includes('home.html'));
      return home ? home.visible : false;
    })
    .toBe(true);

  const data = readData(dataDir);
  expect(data.theme).toBe('dark');
  expect(data.accentColor).toBe('green');
  expect(data.exams.map((exam) => exam.name)).toEqual(['保持考试']);
  expect(profileImportLogs()).toHaveLength(0);
  const startup = readRuntime().filter((entry) => entry.event === 'startup-cli');
  expect(startup[startup.length - 1]).toMatchObject({ level: 'error' });

  // 关闭错误框后主界面仍可操作
  await pushMessageResponses(app, [0]);
  await expect(page.locator('.exam-card').filter({ hasText: '保持考试' })).toBeVisible();
});

test('异常文件类型在第二实例导入时逐项提示且不修改数据', async () => {
  dataDir = createTempDataDir();
  seedData(dataDir, {
    theme: 'dark',
    accentColor: 'green',
    exams: [
      { id: 'keep-exam', name: '保持考试', url: 'https://keep.example.com/', icon: '', createdAt: 100 }
    ]
  });

  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;
  // 等启动阶段的窗口位置保存与数据归一化完成后再取快照
  await page.waitForTimeout(700);
  const before = stableDataSnapshot();

  const dirPath = path.join(dataDir, '目录.cxdprofile');
  fs.mkdirSync(dirPath);
  const largePath = path.join(dataDir, '超大.cxdprofile');
  fs.writeFileSync(largePath, 'x'.repeat(1024 * 1024 + 16), 'utf8');
  const emptyPath = path.join(dataDir, '空文件.cxdprofile');
  fs.writeFileSync(emptyPath, '', 'utf8');
  const garbagePath = path.join(dataDir, '乱码.cxdprofile');
  fs.writeFileSync(garbagePath, '这不是 JSON 内容', 'utf8');
  const wrongFormatPath = path.join(dataDir, '格式不对.cxdprofile');
  fs.writeFileSync(wrongFormatPath, JSON.stringify({ format: 'cxdkh', exams: [] }), 'utf8');
  const noExamsPath = path.join(dataDir, '缺考试.cxdprofile');
  fs.writeFileSync(noExamsPath, JSON.stringify({ format: 'cxdprofile' }), 'utf8');
  const invalidExamPath = path.join(dataDir, '无效考试.cxdprofile');
  fs.writeFileSync(
    invalidExamPath,
    JSON.stringify({ format: 'cxdprofile', exams: [{ name: '坏考试', url: 'ftp://invalid' }] }),
    'utf8'
  );

  const cases = [
    [path.join(dataDir, '不存在.cxdprofile'), '无法读取配置文件，请确认文件存在'],
    [dirPath, '无法读取配置文件，请确认文件存在'],
    [largePath, '配置方案文件超过 1 MB，无法导入'],
    [emptyPath, '文件内容不是有效的 JSON'],
    [garbagePath, '文件内容不是有效的 JSON'],
    [wrongFormatPath, '不是有效的创新队考试配置方案'],
    [noExamsPath, '配置方案缺少考试列表'],
    [invalidExamPath, '配置方案包含无效的考试信息']
  ];

  let expectedDialogs = 0;
  for (const [filePath, expectedError] of cases) {
    await importProfileSecondInstance(filePath);
    expectedDialogs += 1;
    await expect
      .poll(async () => (await getDialogs(app)).length)
      .toBe(expectedDialogs);
    const dialogs = await getDialogs(app);
    const last = dialogs[dialogs.length - 1];
    expect(last.message).toBe('启动参数处理失败');
    expect(last.detail).toBe(expectedError);
    expect(stableDataSnapshot()).toBe(before);
    expect(profileImportLogs()).toHaveLength(0);
  }

  const states = await windowStates(app);
  const home = states.find((state) => state.url.includes('home.html'));
  expect(home && home.visible).toBe(true);
});

test('已运行后双击方案：恢复隐藏主界面、刷新设置页并只 Toast 一次', async () => {
  dataDir = createTempDataDir();
  seedData(dataDir, {
    exams: [
      { id: 'old-exam', name: '旧考试', url: 'https://old.example.com/', icon: '', createdAt: 100 }
    ]
  });
  const profilePath = writeProfile(path.join(dataDir, '运行中方案.cxdprofile'));

  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;

  await page.click('#btnSettings');
  await expect(page.locator('#viewSettings')).toBeVisible();
  // 模拟隐藏到托盘（部分测试环境没有系统托盘，直接隐藏窗口避免应用退出）
  await app.evaluate(({ BrowserWindow }) => {
    const home = BrowserWindow.getAllWindows().find((win) =>
      win.webContents.getURL().includes('home.html')
    );
    if (home) {
      home.hide();
    }
  });
  await expect
    .poll(async () => {
      const states = await windowStates(app);
      const home = states.find((state) => state.url.includes('home.html'));
      return home ? home.visible : null;
    })
    .toBe(false);

  await importProfileSecondInstance(profilePath);

  await expect
    .poll(() => {
      const data = readData(dataDir);
      return data ? data.exams.map((exam) => exam.name).join(',') : '';
    })
    .toBe('方案考试一,方案考试二');

  await expect
    .poll(async () => {
      const states = await windowStates(app);
      return states.filter((state) => state.url.includes('home.html')).length;
    })
    .toBe(1);
  const states = await windowStates(app);
  const home = states.find((state) => state.url.includes('home.html'));
  expect(home && home.visible).toBe(true);

  // 设置页数值与运行时缩放同步刷新
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'purple');
  await expect(page.locator('#themeDark')).toHaveClass(/is-active/);
  await expect(page.locator('#accentPurple')).toHaveClass(/is-active/);
  const zoomFactor = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((item) =>
      item.webContents.getURL().includes('home.html')
    );
    return win ? win.webContents.getZoomFactor() : 0;
  });
  expect(zoomFactor).toBeCloseTo(1.1, 2);

  await expect(importResultToast(page)).toHaveCount(1);
  await expect(importResultToast(page)).toContainText('已导入考试方案（共 2 个自定义考试）');
  expect(profileImportLogs()).toHaveLength(1);
  expect(profileImportLogs()[0].detail).toMatchObject({ source: 'cli', examCount: 2 });
});

test('显式 --profile 与裸 .cxdprofile 路径不会重复导入', async () => {
  dataDir = createTempDataDir();
  const profilePath = writeProfile(path.join(dataDir, '去重方案.cxdprofile'));
  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;

  // 同一次启动同时出现显式 --profile 与重复裸路径，只导入一次
  await app.evaluate((_, filePath) => {
    return global.__examE2E.secondInstance([
      'ChuangxinExamSystem.exe',
      '--profile',
      filePath,
      filePath
    ]);
  }, profilePath);
  await expect.poll(() => profileImportLogs().length).toBe(1);

  // 仅裸路径等价于 --profile，导入一次
  await app.evaluate((_, filePath) => {
    return global.__examE2E.secondInstance(['ChuangxinExamSystem.exe', filePath]);
  }, profilePath);
  await expect.poll(() => profileImportLogs().length).toBe(2);

  const data = readData(dataDir);
  expect(data.exams.map((exam) => exam.name)).toEqual(['方案考试一', '方案考试二']);
});

test('连续快速双击 5 次：串行处理、替换语义、无多余窗口', async () => {
  dataDir = createTempDataDir();
  seedData(dataDir, {
    exams: [
      { id: 'old-exam', name: '旧考试', url: 'https://old.example.com/', icon: '', createdAt: 100 }
    ]
  });
  const profilePath = writeProfile(path.join(dataDir, '连续方案.cxdprofile'));
  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;

  await app.evaluate((_, filePath) => {
    const pending = [];
    for (let i = 0; i < 5; i += 1) {
      pending.push(global.__examE2E.secondInstance(['ChuangxinExamSystem.exe', filePath]));
    }
    return Promise.all(pending);
  }, profilePath);

  await expect.poll(() => profileImportLogs().length).toBe(5);
  const data = readData(dataDir);
  expect(data.exams).toHaveLength(2);
  expect(data.exams.map((exam) => exam.name)).toEqual(['方案考试一', '方案考试二']);

  const states = await windowStates(app);
  expect(states.filter((state) => state.url.includes('home.html'))).toHaveLength(1);
  expect(states).toHaveLength(1);
  const home = states[0];
  expect(home.visible).toBe(true);
});

test('考试进行中双击方案：阻止导入并记录提示', async () => {
  dataDir = createTempDataDir();
  server = await startLocalServer('<html><body><div id="app">考试页面</div></body></html>');
  seedData(dataDir, {
    skipExamConfirm: true,
    exams: [
      { id: 'exam-1', name: '本地考试', url: server.url, icon: '', createdAt: 100 }
    ]
  });
  const profilePath = writeProfile(path.join(dataDir, '考试中方案.cxdprofile'));
  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;

  const examPage = await startExam(page, app, '本地考试');
  const before = stableDataSnapshot();
  const dialogsBefore = (await getDialogs(app)).length;

  await importProfileSecondInstance(profilePath);
  await expect
    .poll(() =>
      readRuntime().some(
        (entry) =>
          entry.event === 'profile-import-blocked' &&
          entry.detail &&
          entry.detail.reason === 'exam'
      )
    )
    .toBe(true);

  const blocked = readRuntime().find(
    (entry) => entry.event === 'profile-import-blocked' && entry.detail.reason === 'exam'
  );
  expect(blocked.message).toBe('考试进行中，无法导入配置方案');
  expect(stableDataSnapshot()).toBe(before);
  expect(profileImportLogs()).toHaveLength(0);
  expect((await getDialogs(app)).length).toBe(dialogsBefore);
  expect(
    (await windowStates(app)).filter((state) => state.url.startsWith('http://'))
  ).toHaveLength(1);

  // 考试结束后也不补导
  await examPage.waitForLoadState('load');
  await emitExamInput(app, { key: 'F4', code: 'F4', alt: true, forceFocus: true });
  await expect
    .poll(async () =>
      (await windowStates(app)).filter((state) => state.url.startsWith('http://')).length
    )
    .toBe(0);
  await page.waitForTimeout(300);
  expect(profileImportLogs()).toHaveLength(0);
  expect(stableDataSnapshot()).toBe(before);
});

test('更新进行中双击方案：不导入、不排队、不弹错误框', async () => {
  dataDir = createTempDataDir();
  seedData(dataDir, {
    exams: [
      { id: 'old-exam', name: '旧考试', url: 'https://old.example.com/', icon: '', createdAt: 100 }
    ]
  });
  const profilePath = writeProfile(path.join(dataDir, '更新中方案.cxdprofile'));
  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;
  await page.waitForTimeout(700);

  const before = stableDataSnapshot();
  await app.evaluate(() => global.__examE2E.setUpdateFlowActive(true));
  const dialogsBefore = (await getDialogs(app)).length;

  await importProfileSecondInstance(profilePath);
  await expect
    .poll(() =>
      readRuntime().some(
        (entry) =>
          entry.event === 'profile-import-blocked' &&
          entry.detail &&
          entry.detail.reason === 'update'
      )
    )
    .toBe(true);

  const blocked = readRuntime().find(
    (entry) => entry.event === 'profile-import-blocked' && entry.detail.reason === 'update'
  );
  expect(blocked.message).toBe('正在更新，暂时无法导入配置方案');
  expect(stableDataSnapshot()).toBe(before);
  expect(profileImportLogs()).toHaveLength(0);
  expect((await getDialogs(app)).length).toBe(dialogsBefore);

  await app.evaluate(() => global.__examE2E.setUpdateFlowActive(false));
  await page.waitForTimeout(300);
  expect(profileImportLogs()).toHaveLength(0);
  expect(stableDataSnapshot()).toBe(before);
});
