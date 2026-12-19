'use strict';

const { test, expect } = require('@playwright/test');

const {
  createTempDataDir,
  removeDir,
  readData,
  launchApp,
  closeApp,
  closeHomeWindow,
  getDialogs,
  windowStates,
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

async function createExam(name, url) {
  await page.click('#btnCreateExam');
  await waitForAnimationFrames(page);
  await page.fill('#fieldName', name);
  await page.fill('#fieldUrl', url);
  await page.click('#btnFormSubmit');
  await expect(page.locator('.toast').filter({ hasText: '已创建考试' })).toBeVisible();
  await expect(page.locator('.exam-card').filter({ hasText: name })).toBeVisible();
}

test.beforeEach(async () => {
  dataDir = createTempDataDir();
  const launched = await launchApp({ dataDir });
  app = launched.app;
  page = launched.page;
});

test.afterEach(async () => {
  await closeApp(app);
  removeDir(dataDir);
});

test('主界面启动展示内置考试与空状态', async () => {
  await expect(page.locator('.brand-title')).toHaveText('创新队考试系统');
  await expect(page.locator('.badge')).toHaveText('内置');
  await expect(page.locator('.exam-card')).toHaveCount(1);
  await expect(page.locator('#examCount')).toHaveText('共 1 个考试');
  await expect(page.locator('#emptyState')).toBeVisible();
  await expect(page.locator('#fatalBanner')).toBeHidden();
  await expect(page.locator('#btnImportExam')).toBeEnabled();
  await expect(page.locator('#btnCreateExam')).toBeEnabled();
});

test('新建考试校验字段并成功创建', async () => {
  await page.click('#btnCreateExam');
  await waitForAnimationFrames(page);
  await expect(page.locator('#formModal')).toBeVisible();

  await page.click('#btnFormSubmit');
  await expect(page.locator('#errorName')).toHaveText('请输入考试名称');

  await page.fill('#fieldName', '数学期末考试');
  await page.fill('#fieldUrl', 'ftp://exam.example.com');
  await page.click('#btnFormSubmit');
  await expect(page.locator('#errorUrl')).toHaveText('仅支持 http:// 或 https:// 开头的网址');

  await page.fill('#fieldUrl', 'https://exam.example.com/math');
  await page.fill('#fieldIcon', 'not-a-url');
  await page.click('#btnFormSubmit');
  await expect(page.locator('#errorIcon')).toHaveText(
    '请输入完整网址，例如 https://exam.example.com'
  );

  await page.fill('#fieldIcon', 'https://exam.example.com/icon.png');
  await page.click('#btnFormSubmit');
  await expect(page.locator('#formModal')).toBeHidden();
  await expect(page.locator('.toast').filter({ hasText: '已创建考试' })).toBeVisible();
  await expect(page.locator('.exam-card')).toHaveCount(2);
  await expect(page.locator('#examCount')).toHaveText('共 2 个考试');
  await expect(page.locator('#emptyState')).toBeHidden();

  const data = readData(dataDir);
  expect(data.exams).toHaveLength(1);
  expect(data.exams[0]).toMatchObject({
    name: '数学期末考试',
    url: 'https://exam.example.com/math',
    icon: 'https://exam.example.com/icon.png'
  });
});

test('编辑考试后卡片与数据同步更新', async () => {
  await createExam('旧名称', 'https://old.example.com/');

  await page.locator('[aria-label="编辑 旧名称"]').click();
  await expect(page.locator('#formModal')).toBeVisible();
  await expect(page.locator('#fieldName')).toHaveValue('旧名称');
  await expect(page.locator('#fieldUrl')).toHaveValue('https://old.example.com/');

  await page.fill('#fieldName', '新名称');
  await page.fill('#fieldUrl', 'https://new.example.com/');
  await page.click('#btnFormSubmit');

  await expect(page.locator('.toast').filter({ hasText: '已保存修改' })).toBeVisible();
  await expect(page.locator('.exam-card').filter({ hasText: '新名称' })).toBeVisible();
  await expect(page.locator('.exam-card').filter({ hasText: '旧名称' })).toHaveCount(0);

  const data = readData(dataDir);
  expect(data.exams[0]).toMatchObject({ name: '新名称', url: 'https://new.example.com/' });
});

test('删除考试需要确认，取消不删除', async () => {
  await createExam('待删除考试', 'https://delete.example.com/');

  await page.locator('[aria-label="删除 待删除考试"]').click();
  await expect(page.locator('#confirmModal')).toBeVisible();
  await expect(page.locator('#confirmName')).toHaveText('待删除考试');

  await page.click('#btnConfirmCancel');
  await expect(page.locator('#confirmModal')).toBeHidden();
  await expect(page.locator('.exam-card')).toHaveCount(2);

  await page.locator('[aria-label="删除 待删除考试"]').click();
  await page.click('#btnConfirmOk');
  await expect(page.locator('.toast').filter({ hasText: '已删除考试' })).toBeVisible();
  await expect(page.locator('.exam-card')).toHaveCount(1);
  await expect(page.locator('#examCount')).toHaveText('共 1 个考试');

  const data = readData(dataDir);
  expect(data.exams).toHaveLength(0);
});

test('内置考试不提供导出、编辑、删除入口', async () => {
  const builtin = page.locator('.exam-card').filter({ hasText: '内置' }).first();
  await expect(builtin).toHaveClass(/is-builtin/);
  await expect(builtin.locator('.icon-btn')).toHaveCount(0);
  await expect(builtin.locator('[data-action="enter"]')).toBeVisible();
});

test('主题切换持久化，重启后保持深色', async () => {
  await page.click('#btnSettings');
  await expect(page.locator('#viewSettings')).toBeVisible();
  await expect(page.locator('#themeLight')).toHaveAttribute('aria-pressed', 'true');

  await page.click('#themeDark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(readData(dataDir).theme).toBe('dark');

  await relaunch();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.click('#btnSettings');
  await expect(page.locator('#themeDark')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#themeLight')).toHaveAttribute('aria-pressed', 'false');
});

test('关闭行为默认最小化到托盘并持久化', async () => {
  await page.click('#btnSettings');
  await expect(page.locator('#closeTray')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#closeQuit')).toHaveAttribute('aria-pressed', 'false');

  await page.click('#closeQuit');
  await expect(page.locator('#closeQuit')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => readData(dataDir).closeBehavior).toBe('quit');

  await relaunch();
  await page.click('#btnSettings');
  await expect(page.locator('#closeQuit')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#closeTray')).toHaveAttribute('aria-pressed', 'false');
});

test('关于对话框展示应用版本信息', async () => {
  await page.click('#btnSettings');
  await page.click('#btnAbout');

  await expect.poll(async () => (await getDialogs(app)).length).toBe(1);
  const dialogs = await getDialogs(app);
  expect(dialogs[0].message).toBe('创新队考试系统');
  expect(dialogs[0].detail).toContain('版本：2.3.0');
  expect(dialogs[0].detail).toContain('Electron：');
  expect(dialogs[0].detail).toMatch(/electron-builder：\d+\.\d+\.\d+/);
  expect(dialogs[0].detail).toMatch(/electron-updater：\d+\.\d+\.\d+/);
});

test('主界面禁止新窗口、页面跳转与开发者工具', async () => {
  const opened = await page.evaluate(() => window.open('https://example.com') === null);
  expect(opened).toBe(true);

  const before = page.url();
  await page.evaluate(() => {
    window.location.href = 'https://example.com/blocked';
  });
  await page.waitForTimeout(600);
  expect(page.url()).toBe(before);

  const states = await windowStates(app);
  expect(states).toHaveLength(1);
  expect(states[0].devToolsOpened).toBe(false);
});

test('关闭主界面时隐藏到托盘，第二实例可重新唤起', async () => {
  await closeHomeWindow(app);
  await expect
    .poll(async () => (await windowStates(app))[0].visible)
    .toBe(false);
  expect(await app.evaluate(() => 1 + 1)).toBe(2);

  await app.evaluate(() => {
    global.__examE2E.secondInstance(['ChuangxinExamSystem.exe', '.', '']);
  });
  await expect
    .poll(async () => (await windowStates(app))[0].visible)
    .toBe(true);
});

test('关闭行为设为直接退出时关闭主界面即退出应用', async () => {
  await page.evaluate(() => window.homeAPI.setCloseBehavior('quit'));
  expect(readData(dataDir).closeBehavior).toBe('quit');

  const closed = app.waitForEvent('close', { timeout: 20 * 1000 });
  await closeHomeWindow(app);
  await closed;

  // 进程已退出，避免 afterEach 再次关闭
  await expect(app.evaluate(() => 1)).rejects.toBeTruthy();
});
