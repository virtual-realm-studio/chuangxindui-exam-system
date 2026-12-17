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
  windowStates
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
