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
  closeHomeWindow,
  windowStates,
  setSavePath,
  setOpenPath,
  pushMessageResponses,
  getDialogs,
  startLocalServer,
  emitExamInput,
  waitForAnimationFrames
} = require('./helpers/app');

let app;
let page;
let dataDir;

async function relaunch() {
  await closeApp(app);
  const next = await launchApp({ dataDir });
  app = next.app;
  page = next.page;
}

async function restartWithSeed(seed) {
  await closeApp(app);
  removeDir(dataDir);
  dataDir = createTempDataDir();
  fs.writeFileSync(
    path.join(dataDir, 'data.json'),
    JSON.stringify({ version: 1, exams: [], ...seed }, null, 2),
    'utf8'
  );
  const next = await launchApp({ dataDir });
  app = next.app;
  page = next.page;
}

function homeWindowBounds() {
  return app.evaluate(({ BrowserWindow }) => {
    const home = BrowserWindow.getAllWindows().find((win) =>
      win.webContents.getURL().includes('home.html')
    );
    return home ? home.getBounds() : null;
  });
}

function homeZoomFactor() {
  return app.evaluate(({ BrowserWindow }) => {
    const home = BrowserWindow.getAllWindows().find((win) =>
      win.webContents.getURL().includes('home.html')
    );
    return home ? home.webContents.getZoomFactor() : 0;
  });
}

function customCardNames() {
  return page.locator('.exam-card:not(.is-builtin) .exam-name-text').allTextContents();
}

function homeMaximized() {
  return app.evaluate(({ BrowserWindow }) => {
    const home = BrowserWindow.getAllWindows().find((win) =>
      win.webContents.getURL().includes('home.html')
    );
    return home ? home.isMaximized() : false;
  });
}

test.beforeEach(async () => {
  dataDir = createTempDataDir();
  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;
});

test.afterEach(async () => {
  await closeApp(app);
  if (dataDir) {
    removeDir(dataDir);
  }
});

test('主题支持跟随系统并实时响应系统深浅色', async () => {
  await page.click('#btnSettings');
  await expect(page.locator('#themeSystem')).toHaveAttribute('aria-pressed', 'false');

  await page.click('#themeSystem');
  await expect(page.locator('#themeSystem')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => readData(dataDir).theme).toBe('system');

  const expected = await page.evaluate(() =>
    window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  );
  await expect(page.locator('html')).toHaveAttribute('data-theme', expected);

  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'dark';
  });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'light';
  });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'system';
  });
});

test('界面缩放保存到设置并应用到主界面，重启后保持', async () => {
  await page.click('#btnSettings');
  await page.click('#scale125');
  await expect(page.locator('#scale125')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => readData(dataDir).uiScale).toBe(125);
  await expect.poll(homeZoomFactor).toBe(1.25);

  await page.click('#scale110');
  await expect.poll(() => readData(dataDir).uiScale).toBe(110);
  await expect.poll(homeZoomFactor).toBe(1.1);

  await relaunch();
  await expect.poll(homeZoomFactor).toBe(1.1);
  await expect(page.locator('#viewSettings')).toBeVisible();
  await expect(page.locator('#scale110')).toHaveAttribute('aria-pressed', 'true');
});

test('开启窗口记忆时恢复上次窗口位置与停留页面', async () => {
  await restartWithSeed({
    rememberWindow: true,
    lastView: 'settings',
    windowBounds: { width: 940, height: 620, x: 40, y: 40, maximized: false }
  });

  await expect(page.locator('#viewSettings')).toBeVisible();
  await expect
    .poll(async () => {
      const bounds = await homeWindowBounds();
      return bounds ? `${bounds.width}x${bounds.height}` : '';
    })
    .toBe('940x620');

  await app.evaluate(({ BrowserWindow }) => {
    const home = BrowserWindow.getAllWindows().find((win) =>
      win.webContents.getURL().includes('home.html')
    );
    home.setBounds({ x: 60, y: 50, width: 960, height: 630 });
  });

  await expect
    .poll(() => {
      const data = readData(dataDir);
      return data && data.windowBounds
        ? `${data.windowBounds.width}x${data.windowBounds.height}`
        : '';
    })
    .toBe('960x630');

  await page.click('#btnBack');
  await expect.poll(() => readData(dataDir).lastView).toBe('home');

  await relaunch();
  await expect(page.locator('#viewHome')).toBeVisible();
  const restored = await homeWindowBounds();
  expect(Math.abs(restored.width - 960)).toBeLessThanOrEqual(2);
  expect(Math.abs(restored.height - 630)).toBeLessThanOrEqual(2);
});

test('关闭窗口记忆时不恢复上次位置与页面', async () => {
  await restartWithSeed({
    rememberWindow: false,
    lastView: 'settings',
    windowBounds: { width: 940, height: 620, x: 40, y: 40, maximized: false }
  });

  await expect(page.locator('#viewHome')).toBeVisible();
  await expect(page.locator('#viewSettings')).toBeHidden();
  const bounds = await homeWindowBounds();
  expect(bounds.width).not.toBe(940);

  await page.click('#btnSettings');
  await expect(page.locator('#toggleRememberWindow')).not.toBeChecked();
});

test('启动最小化到托盘与托盘点击动作生效', async () => {
  await restartWithSeed({ startMinimized: true, trayAction: 'openApp' });

  await expect
    .poll(async () => (await windowStates(app))[0].visible)
    .toBe(false);

  await app.evaluate(() => global.__examE2E.trayActivate());
  await expect
    .poll(async () => (await windowStates(app))[0].visible)
    .toBe(true);

  await page.click('#btnSettings');
  await page.click('#trayOpenSettings');
  await expect.poll(() => readData(dataDir).trayAction).toBe('openSettings');

  await page.click('#btnBack');
  await closeHomeWindow(app);
  await expect
    .poll(async () => (await windowStates(app))[0].visible)
    .toBe(false);

  await app.evaluate(() => global.__examE2E.trayActivate());
  await expect
    .poll(async () => (await windowStates(app))[0].visible)
    .toBe(true);
  await expect(page.locator('#viewSettings')).toBeVisible();
});

test('启动、托盘、通知与提示开关持久化', async () => {
  await page.click('#btnSettings');
  const row = (text) => page.locator('.switch-row').filter({ hasText: text });

  await row('开机自启动').click();
  await expect.poll(() => readData(dataDir).launchOnBoot).toBe(true);

  await row('启动后最小化到托盘').click();
  await expect.poll(() => readData(dataDir).startMinimized).toBe(true);

  await row('记住窗口位置与上次页面').click();
  await expect.poll(() => readData(dataDir).rememberWindow).toBe(false);

  await row('关闭窗口时提示已隐藏到托盘').click();
  await expect.poll(() => readData(dataDir).notifications.hideToTray).toBe(false);

  await row('退出考试时提示仍在托盘运行').click();
  await expect.poll(() => readData(dataDir).notifications.examExit).toBe(false);

  await row('更新下载完成时播放提示音').click();
  await expect.poll(() => readData(dataDir).notifications.updateDoneSound).toBe(true);

  await relaunch();
  // 已关闭窗口记忆，重启后回到主界面
  await expect(page.locator('#viewHome')).toBeVisible();
  await page.click('#btnSettings');
  await expect(page.locator('#toggleLaunchOnBoot')).toBeChecked();
  await expect(page.locator('#toggleStartMinimized')).toBeChecked();
  await expect(page.locator('#toggleRememberWindow')).not.toBeChecked();
  await expect(page.locator('#toggleNotifyHide')).not.toBeChecked();
  await expect(page.locator('#toggleNotifyExamExit')).not.toBeChecked();
  await expect(page.locator('#toggleSoundUpdateDone')).toBeChecked();
});

test('没有可拖拽卡片时隐藏拖拽排序提示', async () => {
  // 仅内置考试：固定置顶且不可拖拽，不显示提示
  await restartWithSeed({ examSort: 'custom', exams: [] });
  await expect(page.locator('.exam-card')).toHaveCount(1);
  await expect(page.locator('.exam-card.is-builtin')).toHaveCount(1);
  await expect(page.locator('#examSortHint')).toBeHidden();

  // 仅 1 个自定义考试：无法调整顺序，仍隐藏提示
  await restartWithSeed({
    examSort: 'custom',
    exams: [
      { id: 'solo', name: '单个考试', url: 'https://solo.example.com/', icon: '', createdAt: 100 }
    ]
  });
  await expect(page.locator('.exam-card:not(.is-builtin)')).toHaveCount(1);
  await expect(page.locator('#examSortHint')).toBeHidden();

  // 2 个自定义考试：可拖拽调整顺序，显示提示
  await restartWithSeed({
    examSort: 'custom',
    exams: [
      { id: 'drag-a', name: '拖拽 A', url: 'https://a.example.com/', icon: '', createdAt: 100 },
      { id: 'drag-b', name: '拖拽 B', url: 'https://b.example.com/', icon: '', createdAt: 200 }
    ]
  });
  await expect(page.locator('.exam-card:not(.is-builtin)')).toHaveCount(2);
  await expect(page.locator('#examSortHint')).toBeVisible();

  // 删除到只剩 1 个自定义考试后再次隐藏
  await page.locator('.exam-card:not(.is-builtin) [data-action="delete"]').first().click();
  await expect(page.locator('#confirmModal')).toBeVisible();
  await page.click('#btnConfirmOk');
  await expect(page.locator('.exam-card:not(.is-builtin)')).toHaveCount(1);
  await expect(page.locator('#examSortHint')).toBeHidden();
});

test('考试列表支持拖拽排序、排序方式与列表视图', async () => {
  await restartWithSeed({
    exams: [
      { id: 'a', name: 'A', url: 'https://a.example.com/', icon: '', createdAt: 100 },
      { id: 'b', name: 'B', url: 'https://b.example.com/', icon: '', createdAt: 200 },
      { id: 'c', name: 'C', url: 'https://c.example.com/', icon: '', createdAt: 300 }
    ]
  });

  // 默认自定义顺序按创建时间倒序
  await expect.poll(customCardNames).toEqual(['C', 'B', 'A']);
  await expect(page.locator('#examSortHint')).toBeVisible();

  // 拖拽 B 到 C 之前，顺序变为 B、C、A
  await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.exam-card:not(.is-builtin)'));
    const from = cards.find(
      (card) => card.querySelector('.exam-name-text').textContent === 'B'
    );
    const to = cards.find(
      (card) => card.querySelector('.exam-name-text').textContent === 'C'
    );
    const dataTransfer = new DataTransfer();
    from.dispatchEvent(
      new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer })
    );
    to.dispatchEvent(
      new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer })
    );
    to.dispatchEvent(
      new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer })
    );
    from.dispatchEvent(
      new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer })
    );
  });

  await expect.poll(customCardNames).toEqual(['B', 'C', 'A']);
  await expect
    .poll(() => (readData(dataDir).examOrder || []).join(','))
    .toBe('b,c,a');

  await page.click('#btnSettings');
  await page.click('#sortName');
  await expect.poll(() => readData(dataDir).examSort).toBe('name');
  await page.click('#btnBack');
  await expect.poll(customCardNames).toEqual(['A', 'B', 'C']);
  await expect(page.locator('#examSortHint')).toBeHidden();

  await page.click('#btnSettings');
  await page.click('#sortRecent');
  await expect.poll(() => readData(dataDir).examSort).toBe('recent');
  await page.click('#btnBack');
  await expect.poll(customCardNames).toEqual(['C', 'B', 'A']);

  await page.click('#btnSettings');
  await page.click('#sortCustom');
  await expect.poll(() => readData(dataDir).examSort).toBe('custom');
  await page.click('#btnBack');
  await expect.poll(customCardNames).toEqual(['B', 'C', 'A']);

  await page.click('#btnSettings');
  await page.click('#viewList');
  await expect.poll(() => readData(dataDir).examView).toBe('list');
  await page.click('#btnBack');
  await expect(page.locator('#examGrid')).toHaveClass(/is-list/);

  await relaunch();
  await expect(page.locator('#examGrid')).toHaveClass(/is-list/);
  await page.click('#btnSettings');
  await expect(page.locator('#viewList')).toHaveAttribute('aria-pressed', 'true');
});

test('更新检测方式可切换，仅通知模式会更新设置页提示', async () => {
  await page.click('#btnSettings');
  await page.click('#updateCheckNotify');
  await expect.poll(() => readData(dataDir).updateCheckMode).toBe('notify');
  await expect(page.locator('#updateCheckNotify')).toHaveAttribute('aria-pressed', 'true');

  await app.evaluate(({ BrowserWindow }) => {
    const home = BrowserWindow.getAllWindows().find((win) =>
      win.webContents.getURL().includes('home.html')
    );
    home.webContents.send('home:update-available', { version: '2.3.0' });
  });
  await expect(page.locator('#updateVersion')).toContainText('发现新版本 v2.3.0');

  await page.click('#updateCheckManual');
  await expect.poll(() => readData(dataDir).updateCheckMode).toBe('manual');
  await expect(page.locator('#updateCheckManual')).toHaveAttribute('aria-pressed', 'true');
});


test('强调色、紧凑布局与高对比度生效并持久化', async () => {
  await page.click('#btnSettings');
  await page.click('#accentGreen');
  await expect.poll(() => readData(dataDir).accentColor).toBe('green');
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'green');
  const primary = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()
  );
  expect(primary).toBe('#15803d');

  const row = (text) => page.locator('.switch-row').filter({ hasText: text });
  await row('紧凑布局').click();
  await expect.poll(() => readData(dataDir).compactMode).toBe(true);
  await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');

  await row('高对比度').click();
  await expect.poll(() => readData(dataDir).highContrast).toBe(true);
  await expect(page.locator('html')).toHaveAttribute('data-contrast', 'high');

  await relaunch();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'green');
  await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');
  await expect(page.locator('html')).toHaveAttribute('data-contrast', 'high');
  await expect(page.locator('#accentGreen')).toHaveAttribute('aria-pressed', 'true');
});

test('自动备份设置、查看与恢复备份', async () => {
  await restartWithSeed({
    autoBackup: true,
    backupLimit: 10,
    theme: 'light',
    exams: [
      { id: 'backup-exam', name: '备份考试', url: 'https://backup.example.com/', icon: '', createdAt: 100 }
    ]
  });

  await page.click('#btnSettings');
  await expect(
    page.locator('.setting-card').filter({ hasText: '数据备份' }).locator('.setting-meta p')
  ).toHaveText('启动时每天自动备份一次 data.json，点击「查看备份」可恢复历史数据。');
  const row = (text) => page.locator('.switch-row').filter({ hasText: text });
  await row('自动备份').click();
  await expect.poll(() => readData(dataDir).autoBackup).toBe(false);
  await page.click('#backupLimit20');
  await expect.poll(() => readData(dataDir).backupLimit).toBe(20);

  await page.click('#themeDark');
  await expect.poll(() => readData(dataDir).theme).toBe('dark');

  await page.click('#btnOpenBackups');
  await expect(page.locator('#backupModal')).toBeVisible();
  await expect(page.locator('#backupList .backup-item')).toHaveCount(1);

  await pushMessageResponses(app, [0]);
  await page.locator('#backupList .backup-item button').click();
  await expect(page.locator('#backupModal')).toBeHidden();
  await expect(page.locator('.toast').filter({ hasText: '已恢复备份' })).toBeVisible();

  await expect.poll(() => readData(dataDir).theme).toBe('light');
  const data = readData(dataDir);
  expect(data.autoBackup).toBe(true);
  expect(data.backupLimit).toBe(10);
  expect(data.exams).toHaveLength(1);
  expect(data.exams[0].name).toBe('备份考试');
});

test('导出与导入考试配置方案', async () => {
  await page.click('#btnSettings');
  await page.click('#themeDark');
  await expect.poll(() => readData(dataDir).theme).toBe('dark');
  await page.click('#accentPurple');
  await expect.poll(() => readData(dataDir).accentColor).toBe('purple');

  const target = path.join(dataDir, '我的方案');
  await setSavePath(app, target);
  await page.click('#btnExportProfile');
  await expect(page.locator('.toast').filter({ hasText: '已导出考试方案' })).toBeVisible();

  const exportedFile = `${target}.cxdprofile`;
  expect(fs.existsSync(exportedFile)).toBe(true);
  const exported = JSON.parse(fs.readFileSync(exportedFile, 'utf8'));
  expect(exported).toMatchObject({
    format: 'cxdprofile',
    version: 1,
    settings: { theme: 'dark', accentColor: 'purple' }
  });
  expect(Array.isArray(exported.exams)).toBe(true);

  const profileFile = path.join(dataDir, '导入方案.cxdprofile');
  fs.writeFileSync(
    profileFile,
    JSON.stringify({
      format: 'cxdprofile',
      version: 1,
      app: '创新队考试系统',
      settings: {
        theme: 'light',
        accentColor: 'green',
        uiScale: 110,
        closeBehavior: 'quit',
        compactMode: true
      },
      exams: [{ name: '方案考试', url: 'https://profile.example.com/', icon: '' }]
    }),
    'utf8'
  );

  await setOpenPath(app, profileFile);
  await pushMessageResponses(app, [0]);
  await page.click('#btnImportProfile');
  await expect(page.locator('.toast').filter({ hasText: '已导入考试方案' })).toBeVisible();

  await expect.poll(() => {
    const data = readData(dataDir);
    return data ? data.accentColor : '';
  }).toBe('green');
  const data = readData(dataDir);
  expect(data.theme).toBe('light');
  expect(data.uiScale).toBe(110);
  expect(data.closeBehavior).toBe('quit');
  expect(data.compactMode).toBe(true);
  expect(data.exams).toHaveLength(1);
  expect(data.exams[0].name).toBe('方案考试');

  await expect(page.locator('html')).toHaveAttribute('data-accent', 'green');
  await expect(page.locator('html')).toHaveAttribute('data-density', 'compact');
  await page.click('#btnBack');
  await expect(page.locator('.exam-card').filter({ hasText: '方案考试' })).toBeVisible();
});

test('恢复默认设置保留考试并重置个性化项', async () => {
  await restartWithSeed({
    theme: 'dark',
    accentColor: 'green',
    uiScale: 125,
    compactMode: true,
    notifications: {
      hideToTray: false,
      examExit: false,
      updateDoneSound: true,
      examExitSound: true,
      silent: true
    },
    exams: [
      { id: 'keep-me', name: '保留的考试', url: 'https://keep.example.com/', icon: '', createdAt: 100 }
    ]
  });

  await page.click('#btnSettings');
  await page.click('#btnResetSettings');
  await expect(page.locator('#resetModal')).toBeVisible();
  // 初始焦点落在「取消」，视觉顺序仍为「取消」在左；首个 Tab 不直接落到破坏性按钮
  await expect
    .poll(() => page.evaluate(() => document.activeElement && document.activeElement.id))
    .toBe('btnResetCancel');
  const resetButtonOrder = await page.evaluate(() => {
    const cancel = document.getElementById('btnResetCancel').getBoundingClientRect();
    const ok = document.getElementById('btnResetOk').getBoundingClientRect();
    return { cancelLeft: cancel.left, okLeft: ok.left };
  });
  expect(resetButtonOrder.cancelLeft).toBeLessThan(resetButtonOrder.okLeft);
  await page.keyboard.press('Tab');
  await expect
    .poll(() =>
      page.evaluate(() => ({
        id: document.activeElement && document.activeElement.id,
        label: document.activeElement && document.activeElement.getAttribute('aria-label')
      }))
    )
    .toEqual({ id: '', label: '关闭' });
  await page.click('#btnResetOk');
  await expect(page.locator('#resetModal')).toBeHidden();
  await expect(page.locator('.toast').filter({ hasText: '已恢复默认设置' })).toBeVisible();

  await expect.poll(() => {
    const data = readData(dataDir);
    return data
      ? `${data.theme}|${data.accentColor}|${data.uiScale}|${data.compactMode}|${data.notifications.silent}`
      : '';
  }).toBe('light|blue|100|false|false');

  const data = readData(dataDir);
  expect(data.exams).toHaveLength(1);
  expect(data.exams[0].name).toBe('保留的考试');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'blue');
  await expect(page.locator('html')).toHaveAttribute('data-density', 'normal');
  await expect.poll(homeZoomFactor).toBe(1);
});

test('启动最大化、跳过确认与退出考试后显示主界面', async () => {
  const server = await startLocalServer(
    '<!DOCTYPE html><html><head><meta charset="utf-8"><title>考试</title></head><body><p id="app">ok</p></body></html>'
  );
  try {
    await restartWithSeed({
      startMaximized: true,
      exitExamAction: 'home',
      skipExamConfirm: true,
      rememberWindow: false,
      exams: [
        { id: 'exam-local', name: '本地考试', url: server.url, icon: '', createdAt: 100 }
      ]
    });

    await expect.poll(homeMaximized).toBe(true);

    const dialogsBefore = (await getDialogs(app)).length;
    const newWindow = app.waitForEvent('window', {
      predicate: (win) => !win.url().startsWith('file://'),
      timeout: 20 * 1000
    });
    await page.locator('[aria-label="进入考试 本地考试"]').dispatchEvent('click');
    const examPage = await newWindow;
    await examPage.waitForLoadState('load');

    // 已开启跳过确认，不弹确认框
    expect((await getDialogs(app)).length).toBe(dialogsBefore);

    await pushMessageResponses(app, [0]);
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
      .poll(async () => (await windowStates(app))[0].visible)
      .toBe(true);
    await expect(page.locator('#viewHome')).toBeVisible();
  } finally {
    await server.close();
  }
});

test('自动下载更新、通知静音与退出考试行为设置持久化', async () => {
  await page.click('#btnSettings');
  const row = (text) => page.locator('.switch-row').filter({ hasText: text });

  await page.click('#exitHome');
  await expect.poll(() => readData(dataDir).exitExamAction).toBe('home');

  await row('跳过进入考试确认弹窗').click();
  await expect.poll(() => readData(dataDir).skipExamConfirm).toBe(true);

  await row('通知静音（禁用系统提示音）').click();
  await expect.poll(() => readData(dataDir).notifications.silent).toBe(true);

  await row('退出考试时播放提示音').click();
  await expect.poll(() => readData(dataDir).notifications.examExitSound).toBe(true);

  await row('发现更新后自动下载').click();
  await expect.poll(() => readData(dataDir).autoDownloadUpdate).toBe(true);

  await row('启动时最大化').click();
  await expect.poll(() => readData(dataDir).startMaximized).toBe(true);

  await relaunch();
  await expect(page.locator('#viewSettings')).toBeVisible();
  await expect(page.locator('#exitHome')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#toggleSkipExamConfirm')).toBeChecked();
  await expect(page.locator('#toggleNotifySilent')).toBeChecked();
  await expect(page.locator('#toggleExamExitSound')).toBeChecked();
  await expect(page.locator('#toggleAutoDownloadUpdate')).toBeChecked();
  await expect(page.locator('#toggleStartMaximized')).toBeChecked();
});

test('设置页支持搜索过滤', async () => {
  await page.click('#btnSettings');
  await page.fill('#settingsSearch', '托盘');
  await expect(
    page.locator('.setting-card').filter({ has: page.locator('#trayOpenApp') })
  ).toBeVisible();
  await expect(
    page.locator('.setting-card').filter({ has: page.locator('#themeLight') })
  ).toBeHidden();
  await expect(page.locator('.settings-group').filter({ hasText: '外观与显示' })).toBeHidden();

  await page.fill('#settingsSearch', '不存在的设置项xyz');
  await expect(page.locator('#settingsEmpty')).toBeVisible();
  await expect(page.locator('.setting-card:visible')).toHaveCount(0);

  await page.fill('#settingsSearch', '');
  await expect(page.locator('#themeLight')).toBeVisible();
  await expect(page.locator('#settingsEmpty')).toBeHidden();
});

test('主界面支持按名称与地址搜索考试', async () => {
  const createExam = async (name, url) => {
    await page.click('#btnCreateExam');
    await waitForAnimationFrames(page);
    await page.fill('#fieldName', name);
    await page.fill('#fieldUrl', url);
    await page.click('#btnFormSubmit');
    await expect(page.locator('.exam-card').filter({ hasText: name })).toBeVisible();
  };

  await createExam('数学期末考试', 'https://math.example.com/');
  await createExam('英语期末考试', 'https://english.example.com/');
  await expect(page.locator('.exam-card')).toHaveCount(3);

  await page.fill('#examSearch', '数学');
  await expect(page.locator('.exam-card')).toHaveCount(1);
  await expect(page.locator('.exam-card')).toContainText('数学期末考试');
  await expect(page.locator('#examCount')).toHaveText('显示 1 / 3 个考试');
  await expect(page.locator('#btnClearExamSearch')).toBeVisible();

  await page.fill('#examSearch', 'example.com');
  await expect(page.locator('.exam-card')).toHaveCount(2);

  await page.fill('#examSearch', '不存在的考试');
  await expect(page.locator('.exam-card')).toHaveCount(0);
  await expect(page.locator('#emptyState')).toBeVisible();
  await expect(page.locator('#emptyTitle')).toHaveText('没有匹配的考试');

  await page.click('#btnClearExamSearch');
  await expect(page.locator('#examSearch')).toHaveValue('');
  await expect(page.locator('.exam-card')).toHaveCount(3);
  await expect(page.locator('#examCount')).toHaveText('共 3 个考试');
  await expect(page.locator('#emptyState')).toBeHidden();
});
