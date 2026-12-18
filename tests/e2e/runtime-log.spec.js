'use strict';

const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');

const {
  createTempDataDir,
  removeDir,
  launchApp,
  closeApp,
  getClosedPortUrl,
  setSavePath
} = require('./helpers/app');

let app;
let page;
let dataDir;

async function openSettings() {
  await page.click('#btnSettings');
  await expect(page.locator('#viewSettings')).toBeVisible();
}

async function openRuntimeLogs() {
  await page.click('#btnOpenRuntimeLogs');
  await expect(page.locator('#runtimeLogModal')).toBeVisible();
}

function readRuntimeLog() {
  try {
    return fs.readFileSync(path.join(dataDir, 'logs', 'runtime.log'), 'utf8');
  } catch (err) {
    return '';
  }
}

test.afterEach(async () => {
  await closeApp(app);
  app = null;
  page = null;
  if (dataDir) {
    removeDir(dataDir);
    dataDir = null;
  }
});

test('设置页展示启动日志并按类别筛选', async () => {
  dataDir = createTempDataDir();
  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;

  await expect.poll(readRuntimeLog).toContain('app-start');
  await expect.poll(readRuntimeLog).toContain('app-ready');

  await openSettings();
  await openRuntimeLogs();

  await expect(page.locator('#runtimeLogList .runtime-log-item').first()).toBeVisible();
  await expect(page.locator('#runtimeLogList')).toContainText('启动应用');
  await expect(page.locator('#runtimeLogList')).toContainText('主界面已就绪');
  await expect(page.locator('#runtimeLogAll')).toHaveAttribute('aria-pressed', 'true');

  // 初始没有更新记录，切到「更新」显示空态
  await page.click('#runtimeLogUpdate');
  await expect(page.locator('#runtimeLogUpdate')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#runtimeLogList')).toBeHidden();
  await expect(page.locator('#runtimeLogEmpty')).toHaveText('该类别暂无日志');

  await page.click('#runtimeLogStartup');
  await expect(page.locator('#runtimeLogList .runtime-log-item').first()).toBeVisible();
  await expect(page.locator('#runtimeLogList')).toContainText('启动应用');

  await page.click('#runtimeLogAll');
  await expect(page.locator('#runtimeLogList')).toContainText('主界面已就绪');

  await page.keyboard.press('Escape');
  await expect(page.locator('#runtimeLogModal')).toBeHidden();
});

test('手动检测更新失败时显示明确原因并写入日志', async () => {
  const closedUrl = await getClosedPortUrl();
  dataDir = createTempDataDir();
  const launched = await launchApp({
    dataDir,
    env: {
      EXAM_UPDATE_FORCE_DEV: '1',
      EXAM_UPDATE_SERVER: closedUrl
    }
  });
  app = launched.app;
  page = launched.page;

  await openSettings();
  await page.click('#btnCheckUpdate');
  await expect(page.locator('#updateResult')).toBeVisible();
  await expect(page.locator('#updateResult')).toHaveAttribute('data-kind', 'error');
  await expect(page.locator('#updateResult')).toContainText('检查更新失败');

  await expect.poll(readRuntimeLog).toContain('check-failed');
  const content = readRuntimeLog();
  expect(content).toContain('无法获取更新配置');

  await openRuntimeLogs();
  const failedItem = page
    .locator('#runtimeLogList .runtime-log-item')
    .filter({ hasText: '检查更新失败' })
    .first();
  await expect(failedItem).toBeVisible();
  await expect(failedItem.locator('.runtime-log-level')).toHaveText('失败');
  await expect(failedItem).toContainText('无法获取更新配置');
  await expect(failedItem).toContainText(closedUrl.replace(/\/+$/, ''));

  // 更新类别的筛选仍保留失败记录
  await page.click('#runtimeLogUpdate');
  await expect(
    page.locator('#runtimeLogList .runtime-log-item').filter({ hasText: '检查更新失败' })
  ).toHaveCount(1);
  await expect(page.locator('#runtimeLogList')).not.toContainText('启动应用');
});

test('诊断信息包含更新与启动日志', async () => {
  dataDir = createTempDataDir();
  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;

  await openSettings();
  const target = path.join(dataDir, '诊断导出');
  await setSavePath(app, target);
  await page.click('#btnExportDiagnostics');
  await expect(page.locator('.toast').filter({ hasText: '已导出诊断信息' })).toBeVisible();

  const file = `${target}.txt`;
  expect(fs.existsSync(file)).toBe(true);
  const text = fs.readFileSync(file, 'utf8');
  expect(text).toContain('【更新与启动日志（');
  expect(text).toContain('app-start');
  expect(text).toContain('主界面已就绪');
  expect(text).toContain('【最近操作日志（');
});
