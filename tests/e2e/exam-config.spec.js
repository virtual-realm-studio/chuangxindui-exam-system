'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

const {
  createTempDataDir,
  removeDir,
  readData,
  writeConfigFile,
  launchApp,
  closeApp,
  setSavePath,
  setOpenPath,
  pushMessageResponses,
  getDialogs
} = require('./helpers/app');

let app;
let page;
let dataDir;

async function openApp(options = {}) {
  dataDir = options.dataDir || createTempDataDir();
  if (options.exams && options.exams.length) {
    fs.writeFileSync(
      path.join(dataDir, 'data.json'),
      JSON.stringify({
        version: 1,
        theme: 'light',
        closeBehavior: 'tray',
        exams: options.exams
      }),
      'utf8'
    );
  }
  const launched = await launchApp({ dataDir, args: options.args || [] });
  app = launched.app;
  page = launched.page;
}

test.afterEach(async () => {
  await closeApp(app);
  if (dataDir) {
    removeDir(dataDir);
  }
});

test('导出考试会补全扩展名并写入完整配置', async () => {
  await openApp({
    exams: [
      {
        id: 'exam-export',
        name: '导出考试',
        url: 'https://export.example.com/',
        icon: '',
        createdAt: 1000
      }
    ]
  });

  const target = path.join(dataDir, '导出配置');
  await setSavePath(app, target);
  await page.locator('[aria-label="导出 导出考试"]').click();

  await expect(page.locator('.toast').filter({ hasText: '已导出考试配置文件' })).toBeVisible();

  const file = `${target}.cxdkh`;
  expect(fs.existsSync(file)).toBe(true);
  const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
  expect(payload).toMatchObject({
    format: 'cxdkh',
    version: 1,
    app: '创新队考试系统',
    exam: { name: '导出考试', url: 'https://export.example.com/', icon: '' }
  });
  expect(Number.isNaN(Date.parse(payload.exportedAt))).toBe(false);
});

test('取消导出不写入文件', async () => {
  await openApp({
    exams: [
      { id: 'exam-cancel', name: '取消导出', url: 'https://cancel.example.com/', icon: '', createdAt: 1 }
    ]
  });

  await page.locator('[aria-label="导出 取消导出"]').click();
  await expect.poll(async () => (await getDialogs(app)).length).toBe(1);

  const dialogs = await getDialogs(app);
  expect(dialogs[0].title).toBe('导出考试配置');
  expect(dialogs[0].filters[0].extensions).toContain('cxdkh');
  expect(fs.readdirSync(dataDir).some((name) => name.endsWith('.cxdkh'))).toBe(false);
});

test('内置考试通过 IPC 导出会被拒绝', async () => {
  await openApp();
  const result = await page.evaluate(() =>
    window.homeAPI.exportExam('builtin-chuangxindui-test')
  );
  expect(result).toEqual({ ok: false, error: '内置考试不可导出' });
});

test('工具栏导入新考试后列表刷新', async () => {
  await openApp();
  const file = writeConfigFile(path.join(dataDir, '新学期配置.cxdkh'), {
    name: '导入考试',
    url: 'https://import.example.com/',
    icon: ''
  });

  await setOpenPath(app, file);
  await pushMessageResponses(app, [0]);
  await page.click('#btnImportExam');

  await expect(page.locator('.toast').filter({ hasText: '已导入考试「导入考试」' })).toBeVisible();
  await expect(page.locator('.exam-card')).toHaveCount(2);
  await expect(page.locator('#examCount')).toHaveText('共 2 个考试');

  const data = readData(dataDir);
  expect(data.exams).toHaveLength(1);
  expect(data.exams[0]).toMatchObject({ name: '导入考试', url: 'https://import.example.com/' });

  const dialogs = await getDialogs(app);
  expect(dialogs[0].filters[0].extensions).toContain('cxdkh');
  expect(dialogs[1].message).toBe('是否导入考试「导入考试」？');
});

test('同名冲突选择覆盖更新时保留原记录', async () => {
  await openApp({
    exams: [
      {
        id: 'seed-conflict',
        name: '冲突考试',
        url: 'https://old.example.com/',
        icon: '',
        createdAt: 12345
      }
    ]
  });

  const file = writeConfigFile(path.join(dataDir, '冲突配置.cxdkh'), {
    name: '冲突考试',
    url: 'https://new.example.com/',
    icon: ''
  });

  await setOpenPath(app, file);
  await pushMessageResponses(app, [0]);
  await page.click('#btnImportExam');

  await expect
    .poll(async () => (await getDialogs(app)).length)
    .toBe(2);
  const dialogs = await getDialogs(app);
  expect(dialogs[1].message).toBe('已存在同名或同地址的考试');
  expect(dialogs[1].buttons).toEqual(['覆盖更新', '新建副本', '取消']);

  await expect(page.locator('.toast').filter({ hasText: '已覆盖更新考试「冲突考试」' })).toBeVisible();
  await expect(page.locator('.exam-card')).toHaveCount(2);

  const data = readData(dataDir);
  expect(data.exams).toHaveLength(1);
  expect(data.exams[0]).toMatchObject({
    id: 'seed-conflict',
    name: '冲突考试',
    url: 'https://new.example.com/',
    createdAt: 12345
  });
});

test('同名冲突选择新建副本时保留原记录并新增', async () => {
  await openApp({
    exams: [
      {
        id: 'seed-keep',
        name: '冲突考试',
        url: 'https://keep.example.com/',
        icon: '',
        createdAt: 777
      }
    ]
  });

  const file = writeConfigFile(path.join(dataDir, '副本配置.cxdkh'), {
    name: '冲突考试',
    url: 'https://copy.example.com/',
    icon: ''
  });

  await setOpenPath(app, file);
  await pushMessageResponses(app, [1]);
  await page.click('#btnImportExam');

  await expect(page.locator('.toast').filter({ hasText: '已导入考试「冲突考试」' })).toBeVisible();
  await expect(page.locator('.exam-card')).toHaveCount(3);

  const data = readData(dataDir);
  expect(data.exams).toHaveLength(2);
  expect(data.exams.some((exam) => exam.id === 'seed-keep')).toBe(true);
  expect(data.exams.some((exam) => exam.url === 'https://copy.example.com/')).toBe(true);
  expect(data.exams.filter((exam) => exam.name === '冲突考试')).toHaveLength(2);
});

test('同名冲突选择取消时不写入数据', async () => {
  await openApp({
    exams: [
      {
        id: 'seed-cancel',
        name: '冲突考试',
        url: 'https://keep.example.com/',
        icon: '',
        createdAt: 1
      }
    ]
  });

  const file = writeConfigFile(path.join(dataDir, '取消配置.cxdkh'), {
    name: '冲突考试',
    url: 'https://ignored.example.com/',
    icon: ''
  });

  await setOpenPath(app, file);
  await pushMessageResponses(app, [2]);
  await page.click('#btnImportExam');

  await expect
    .poll(async () => (await getDialogs(app)).length)
    .toBe(2);
  await page.waitForTimeout(400);
  await expect(page.locator('.exam-card')).toHaveCount(2);

  const data = readData(dataDir);
  expect(data.exams).toHaveLength(1);
  expect(data.exams[0].url).toBe('https://keep.example.com/');
});

test('导入非法 JSON 文件时提示错误', async () => {
  await openApp();
  const file = path.join(dataDir, '坏文件.cxdkh');
  fs.writeFileSync(file, '{ 不是 JSON', 'utf8');

  await setOpenPath(app, file);
  await page.click('#btnImportExam');

  await expect(page.locator('.toast').filter({ hasText: '文件内容不是有效的 JSON' })).toBeVisible();
  await expect(page.locator('.exam-card')).toHaveCount(1);
});

test('导入非 cxdkh 格式文件时提示错误', async () => {
  await openApp();
  const file = path.join(dataDir, '其他格式.cxdkh');
  fs.writeFileSync(file, JSON.stringify({ format: 'other', exam: {} }), 'utf8');

  await setOpenPath(app, file);
  await page.click('#btnImportExam');

  await expect(
    page.locator('.toast').filter({ hasText: '不是有效的创新队考试配置文件' })
  ).toBeVisible();
});

test('导入超过 256 KB 的文件被拒绝', async () => {
  await openApp();
  const file = path.join(dataDir, '超大配置.cxdkh');
  fs.writeFileSync(file, JSON.stringify({ format: 'cxdkh', padding: 'x'.repeat(257 * 1024) }), 'utf8');

  await setOpenPath(app, file);
  await page.click('#btnImportExam');

  await expect(page.locator('.toast').filter({ hasText: '配置文件超过 256 KB' })).toBeVisible();
  await expect(page.locator('.exam-card')).toHaveCount(1);
});

test('启动参数携带配置文件时登记为待导入', async () => {
  const seedDir = createTempDataDir();
  const file = writeConfigFile(path.join(seedDir, '启动导入.cxdkh'), {
    name: '启动导入考试',
    url: 'https://argv.example.com/',
    icon: ''
  });

  await openApp({ dataDir: seedDir, args: [file] });

  const pending = await app.evaluate(() => global.__examE2E.getPendingExamFile());
  expect(pending).toBe(file);

  await pushMessageResponses(app, [0]);
  await app.evaluate(() => global.__examE2E.flushPendingExamFile());

  await expect(
    page.locator('.toast').filter({ hasText: '已导入考试「启动导入考试」' })
  ).toBeVisible();
  await expect(page.locator('.exam-card')).toHaveCount(2);
});

test('第二实例携带配置文件时直接导入', async () => {
  await openApp();
  const file = writeConfigFile(path.join(dataDir, '第二实例.cxdkh'), {
    name: '第二实例考试',
    url: 'https://second.example.com/',
    icon: ''
  });

  await pushMessageResponses(app, [0]);
  await app.evaluate((_, configPath) => {
    global.__examE2E.secondInstance(['ChuangxinExamSystem.exe', '.', configPath]);
  }, file);

  await expect(
    page.locator('.toast').filter({ hasText: '已导入考试「第二实例考试」' })
  ).toBeVisible();
  await expect(page.locator('.exam-card')).toHaveCount(2);
});
