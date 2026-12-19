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
  setSavePath,
  setOpenPath,
  pushMessageResponses,
  getDialogs,
  windowStates,
  emitExamInput,
  emergencyExitExam,
  startExam,
  startLocalServer,
  getClosedPortUrl,
  waitForAnimationFrames
} = require('./helpers/app');

let app;
let page;
let dataDir;
let server;

function seedData(dir, seed) {
  fs.writeFileSync(
    path.join(dir, 'data.json'),
    JSON.stringify({ version: 1, theme: 'light', closeBehavior: 'tray', ...seed }, null, 2),
    'utf8'
  );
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

async function relaunch(args = []) {
  await closeApp(app);
  const launched = await launchApp({ dataDir, args });
  app = launched.app;
  page = launched.page;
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

function customCardNames() {
  return page.locator('.exam-card:not(.is-builtin) .exam-name-text').allTextContents();
}

async function exitExamByOrganizer() {
  // 等待全屏切换与页面加载稳定，避免关闭瞬间触发加载中止提示
  await page.waitForTimeout(500);
  const result = await emergencyExitExam(app, { confirm: true });
  expect(result).toEqual({ prevented: true });
  await expect
    .poll(async () => (await windowStates(app)).filter((state) => state.url.startsWith('http://')).length)
    .toBe(0);
}

async function findExamWindowText() {
  return app.evaluate(async ({ BrowserWindow }) => {
    const exam = BrowserWindow.getAllWindows().find((win) => {
      if (win.isDestroyed()) {
        return false;
      }
      const url = win.webContents && !win.webContents.isDestroyed() ? win.webContents.getURL() : '';
      return !url.includes('home.html');
    });
    if (!exam || !exam.webContents || exam.webContents.isDestroyed()) {
      return '';
    }
    try {
      return await exam.webContents.executeJavaScript(
        "document.getElementById('app') ? document.getElementById('app').textContent : ''"
      );
    } catch (err) {
      return '';
    }
  });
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

test('关闭防作弊保护前弹出严禁作弊提醒并持久化', async () => {
  await openApp();
  await page.click('#btnSettings');

  await expect(page.locator('#togglePatrolEnabled')).toBeChecked();
  await expect(page.locator('#toggleKeyboardLockEnabled')).toBeChecked();

  const patrolRow = page.locator('.switch-row').filter({ hasText: '全屏置顶巡检' });
  await patrolRow.click();
  await expect(page.locator('#securityModal')).toBeVisible();
  await expect(page.locator('#securityMessage')).toContainText('全屏置顶巡检');
  await expect(page.locator('#securityDetail')).toContainText('严禁作弊');
  await expect(page.locator('#securityDetail')).toContainText('共享屏幕');
  await expect(page.locator('#securityDetail')).toContainText('监考');
  await expect(page.locator('#togglePatrolEnabled')).toBeChecked();
  expect(readData(dataDir)?.patrolEnabled).not.toBe(false);

  await page.click('#btnSecurityCancel');
  await expect(page.locator('#securityModal')).toBeHidden();
  await expect(page.locator('#togglePatrolEnabled')).toBeChecked();
  expect(readData(dataDir)?.patrolEnabled).not.toBe(false);

  await patrolRow.click();
  await page.click('#btnSecurityOk');
  await expect(page.locator('#securityModal')).toBeHidden();
  await expect(page.locator('#togglePatrolEnabled')).not.toBeChecked();
  await expect.poll(() => readData(dataDir).patrolEnabled).toBe(false);
  await expect
    .poll(() =>
      readAudit().some(
        (entry) =>
          entry.event === 'security-global-change' &&
          entry.detail &&
          entry.detail.key === 'patrolEnabled' &&
          entry.detail.value === false
      )
    )
    .toBe(true);

  const keyboardRow = page.locator('.switch-row').filter({ hasText: '键盘锁定' });
  await keyboardRow.click();
  await expect(page.locator('#securityModal')).toBeVisible();
  await expect(page.locator('#securityDetail')).toContainText('严禁作弊');
  await page.keyboard.press('Escape');
  await expect(page.locator('#securityModal')).toBeHidden();
  await expect(page.locator('#toggleKeyboardLockEnabled')).toBeChecked();

  await keyboardRow.click();
  await page.click('#btnSecurityOk');
  await expect(page.locator('#toggleKeyboardLockEnabled')).not.toBeChecked();
  await expect.poll(() => readData(dataDir).keyboardLockEnabled).toBe(false);

  await relaunch();
  await expect(page.locator('#viewSettings')).toBeVisible();
  await expect(page.locator('#togglePatrolEnabled')).not.toBeChecked();
  await expect(page.locator('#toggleKeyboardLockEnabled')).not.toBeChecked();
});

test('单场防作弊策略修改提示并在进入考试时生效', async () => {
  server = await startLocalServer(
    '<!DOCTYPE html><html><head><meta charset="utf-8"><title>策略考试</title></head><body><p id="app">策略考试页面</p></body></html>'
  );
  await openApp({
    seed: {
      exams: [
        {
          id: 'policy-exam',
          name: '策略考试',
          url: server.url,
          icon: '',
          createdAt: 100
        }
      ]
    }
  });

  await page.locator('[aria-label="编辑 策略考试"]').click();
  await expect(page.locator('#patrolPolicyInherit')).toHaveAttribute('aria-pressed', 'true');

  await page.click('#patrolPolicyOff');
  await expect(page.locator('#securityModal')).toBeVisible();
  await expect(page.locator('#securityMessage')).toContainText('本场考试');
  await expect(page.locator('#securityMessage')).toContainText('全屏置顶巡检');
  await expect(page.locator('#securityDetail')).toContainText('严禁作弊');
  await expect(page.locator('#securityDetail')).toContainText('共享屏幕');
  await page.click('#btnSecurityCancel');
  await expect(page.locator('#securityModal')).toBeHidden();
  await expect(page.locator('#patrolPolicyInherit')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#patrolPolicyOff')).toHaveAttribute('aria-pressed', 'false');

  await page.click('#patrolPolicyOff');
  await page.click('#btnSecurityOk');
  await expect(page.locator('#patrolPolicyOff')).toHaveAttribute('aria-pressed', 'true');

  await page.click('#keyboardPolicyOff');
  await expect(page.locator('#securityModal')).toBeVisible();
  await expect(page.locator('#securityMessage')).toContainText('键盘锁定');
  await page.click('#btnSecurityOk');
  await expect(page.locator('#keyboardPolicyOff')).toHaveAttribute('aria-pressed', 'true');

  await page.click('#btnFormSubmit');
  await expect(page.locator('.toast').filter({ hasText: '已保存修改' })).toBeVisible();
  await expect
    .poll(() => {
      const data = readData(dataDir);
      const exam = data && data.exams[0];
      return exam ? `${exam.patrolEnabled}|${exam.keyboardLockEnabled}` : '';
    })
    .toBe('false|false');
  await expect
    .poll(() =>
      readAudit().some(
        (entry) =>
          entry.event === 'security-exam-change' &&
          entry.detail &&
          entry.detail.examName === '策略考试'
      )
    )
    .toBe(true);

  await pushMessageResponses(app, [0]);
  const newWindow = app.waitForEvent('window', {
    predicate: (win) => !win.url().startsWith('file://'),
    timeout: 20 * 1000
  });
  await page.locator('[aria-label="进入考试 策略考试"]').dispatchEvent('click');
  const examPage = await newWindow;
  await examPage.waitForLoadState('load');
  await expect(examPage.locator('#app')).toHaveText('策略考试页面');

  const dialogs = await getDialogs(app);
  const confirmDialog = dialogs.find((dialog) => dialog.title === '进入考试');
  expect(confirmDialog).toBeTruthy();
  expect(confirmDialog.detail).toContain('已关闭全屏置顶巡检');
  expect(confirmDialog.detail).toContain('已关闭键盘锁定');

  await expect
    .poll(async () => {
      const exam = (await windowStates(app)).find((state) => state.url.startsWith('http://'));
      return exam ? { alwaysOnTop: exam.alwaysOnTop, fullscreen: exam.fullscreen } : null;
    })
    .toEqual({ alwaysOnTop: false, fullscreen: true });

  const inputResult = await emitExamInput(app, {
    key: 'a',
    code: 'KeyA',
    control: true,
    forceFocus: true
  });
  expect(inputResult).toEqual({ prevented: false });

  await exitExamByOrganizer();
});

test('开启跳过确认后考前须知仍先展示', async () => {
  server = await startLocalServer(
    '<!DOCTYPE html><html><head><meta charset="utf-8"><title>须知考试</title></head><body><p id="app">ok</p></body></html>'
  );
  await openApp({
    seed: {
      skipExamConfirm: true,
      exams: [
        {
          id: 'notes-exam',
          name: '须知考试',
          url: server.url,
          icon: '',
          createdAt: 100,
          notes: '请携带身份证和准考证。'
        }
      ]
    }
  });

  await pushMessageResponses(app, [1]);
  await page.locator('[aria-label="进入考试 须知考试"]').dispatchEvent('click');
  await expect
    .poll(async () => (await getDialogs(app)).some((dialog) => dialog.title === '考前须知'))
    .toBe(true);
  const notice = (await getDialogs(app)).find((dialog) => dialog.title === '考前须知');
  expect(notice.message).toBe('进入「须知考试」前请阅读考前须知');
  expect(notice.detail).toBe('请携带身份证和准考证。');
  expect(notice.buttons).toEqual(['进入考试', '取消']);

  await expect(page.locator('[aria-label="进入考试 须知考试"]')).toBeEnabled();
  await page.waitForTimeout(300);
  expect((await windowStates(app)).filter((state) => state.url.startsWith('http://'))).toHaveLength(0);

  await pushMessageResponses(app, [0]);
  const newWindow = app.waitForEvent('window', {
    predicate: (win) => !win.url().startsWith('file://'),
    timeout: 20 * 1000
  });
  await page.locator('[aria-label="进入考试 须知考试"]').dispatchEvent('click');
  const examPage = await newWindow;
  await examPage.waitForLoadState('load');
  await expect(examPage.locator('#app')).toHaveText('ok');
  await expect
    .poll(async () => (await windowStates(app)).filter((state) => state.url.startsWith('http://')).length)
    .toBe(1);
  await expect
    .poll(() =>
      readAudit().some(
        (entry) =>
          entry.event === 'exam-start' &&
          entry.detail &&
          entry.detail.examName === '须知考试' &&
          entry.detail.source === 'skip-confirm'
      )
    )
    .toBe(true);

  await exitExamByOrganizer();
});

test('分组、标签、收藏置顶与筛选', async () => {
  await openApp();

  const createExam = async (name, url, group, tags, notes, favorite) => {
    await page.click('#btnCreateExam');
    await waitForAnimationFrames(page);
    await page.fill('#fieldName', name);
    await page.fill('#fieldUrl', url);
    await page.fill('#fieldGroup', group);
    await page.fill('#fieldTags', tags);
    if (notes) {
      await page.fill('#fieldNotes', notes);
    }
    if (favorite) {
      await page.locator('.switch-row').filter({ hasText: '收藏并置顶' }).click();
    }
    await page.click('#btnFormSubmit');
    await expect(page.locator('.toast').filter({ hasText: '已创建考试' }).last()).toBeVisible();
    await expect(page.locator('.exam-card').filter({ hasText: name })).toBeVisible();
  };

  await createExam('高一数学', 'https://math.example.com/', '高一', '数学，期末', '请带准考证', true);
  await createExam('高二英语', 'https://english.example.com/', '高二', '英语', '', false);

  const saved = readData(dataDir).exams;
  const math = saved.find((exam) => exam.name === '高一数学');
  expect(math).toMatchObject({
    group: '高一',
    tags: ['数学', '期末'],
    favorite: true,
    notes: '请带准考证'
  });
  expect(await customCardNames()).toEqual(['高一数学', '高二英语']);

  const mathCard = page.locator('.exam-card').filter({ hasText: '高一数学' });
  await expect(mathCard.locator('.tag-chip.is-group')).toHaveText('高一');
  await expect(mathCard.locator('.tag-chip').filter({ hasText: '数学' })).toHaveCount(1);
  await expect(mathCard.locator('.exam-note')).toContainText('请带准考证');

  const groupOptions = await page.locator('#filterGroup option').allTextContents();
  expect(groupOptions).toContain('高一');
  expect(groupOptions).toContain('高二');
  const tagOptions = await page.locator('#filterTag option').allTextContents();
  expect(tagOptions).toContain('数学');
  expect(tagOptions).toContain('英语');

  await page.selectOption('#filterGroup', '高一');
  await expect(page.locator('.exam-card')).toHaveCount(1);
  await expect(page.locator('#examCount')).toHaveText('显示 1 / 3 个考试');

  await page.selectOption('#filterTag', '期末');
  await expect(page.locator('.exam-card')).toHaveCount(1);

  await page.selectOption('#filterGroup', '高二');
  await expect(page.locator('.exam-card')).toHaveCount(0);
  await expect(page.locator('#emptyState')).toBeVisible();
  await expect(page.locator('#emptyTitle')).toHaveText('没有匹配的考试');

  await page.selectOption('#filterGroup', '');
  await page.selectOption('#filterTag', '');
  await expect(page.locator('.exam-card')).toHaveCount(3);

  await page.locator('[aria-label="收藏置顶 高二英语"]').click();
  await expect(page.locator('.toast').filter({ hasText: '已收藏并置顶' })).toBeVisible();
  await expect
    .poll(() => {
      const data = readData(dataDir);
      const exam = data && data.exams.find((item) => item.name === '高二英语');
      return Boolean(exam && exam.favorite);
    })
    .toBe(true);
  await expect.poll(customCardNames).toEqual(['高二英语', '高一数学']);

  await page.locator('[aria-label="取消收藏 高二英语"]').click();
  await expect(page.locator('.toast').filter({ hasText: '已取消收藏' })).toBeVisible();
  await expect
    .poll(() => {
      const data = readData(dataDir);
      const exam = data && data.exams.find((item) => item.name === '高二英语');
      return Boolean(exam && exam.favorite);
    })
    .toBe(false);
  await expect.poll(customCardNames).toEqual(['高一数学', '高二英语']);
});

test('批量导入 CSV 并创建桌面快捷方式', async () => {
  await openApp();
  const csvFile = path.join(dataDir, '批量导入.csv');
  fs.writeFileSync(
    csvFile,
    '\uFEFF' +
      [
        '名称,网址,图标,分组,标签,须知,收藏',
        '导入一,https://one.example.com/,https://one.example.com/icon.png,高三年级,数学;期末,请携带准考证,是',
        '导入二,https://two.example.com/,,高二年级,英语,,',
        '"导入三,带逗号",https://three.example.com/,,高三年级,,,',
        '坏地址,ftp://bad.example.com/,,,,,'
      ].join('\r\n'),
    'utf8'
  );

  await setOpenPath(app, csvFile);
  await pushMessageResponses(app, [0]);
  await page.click('#btnImportBatch');

  await expect(
    page.locator('.toast').filter({ hasText: '已批量导入 3 个考试，跳过 1 条' })
  ).toBeVisible();
  await expect(page.locator('.exam-card')).toHaveCount(4);

  const dialogs = await getDialogs(app);
  expect(dialogs[0].title).toBe('批量导入考试');
  expect(dialogs[0].filters[0].extensions).toContain('csv');
  expect(dialogs[1].message).toBe('是否批量导入 3 个考试？');

  const data = readData(dataDir);
  expect(data.exams).toHaveLength(3);
  const first = data.exams.find((exam) => exam.name === '导入一');
  expect(first).toMatchObject({
    group: '高三年级',
    tags: ['数学', '期末'],
    notes: '请携带准考证',
    favorite: true,
    icon: 'https://one.example.com/icon.png'
  });
  expect(data.exams.some((exam) => exam.name === '导入三,带逗号')).toBe(true);

  await page.locator('[aria-label="创建桌面快捷方式 导入一"]').click();
  await expect(page.locator('.toast').filter({ hasText: '已创建桌面快捷方式' })).toBeVisible();
  const shortcutPath = path.join(dataDir, 'desktop', '创新队考试系统-导入一.lnk');
  await expect.poll(() => fs.existsSync(shortcutPath)).toBe(true);
  await expect
    .poll(() => readAudit().some((entry) => entry.event === 'exam-shortcut'))
    .toBe(true);
});

test('网址连通性检测区分可访问与连接被拒绝', async () => {
  server = await startLocalServer('<!DOCTYPE html><html><body><p>ok</p></body></html>');
  const closedUrl = await getClosedPortUrl();
  await openApp();

  await page.click('#btnCreateExam');
  await waitForAnimationFrames(page);
  await page.fill('#fieldName', '连通性考试');
  await page.fill('#fieldUrl', closedUrl);
  await page.click('#btnCheckUrl');
  await expect(page.locator('#urlCheckResult')).toBeVisible();
  await expect(page.locator('#urlCheckResult')).toHaveAttribute('data-kind', 'error');
  await expect(page.locator('#urlCheckResult')).toContainText('连接被拒绝');

  await page.fill('#fieldUrl', server.url);
  await expect(page.locator('#urlCheckResult')).toBeHidden();
  await page.click('#btnCheckUrl');
  await expect(page.locator('#urlCheckResult')).toHaveAttribute('data-kind', 'success');
  await expect(page.locator('#urlCheckResult')).toContainText('网址可访问');
  await expect
    .poll(() =>
      readAudit().some(
        (entry) => entry.event === 'url-check' && entry.detail && entry.detail.ok === true
      )
    )
    .toBe(true);
});

test('考试页面崩溃后自动恢复并记录日志', async () => {
  server = await startLocalServer(
    '<!DOCTYPE html><html><head><meta charset="utf-8"><title>崩溃恢复</title></head><body><p id="app">考试页面已加载</p></body></html>'
  );
  await openApp({
    seed: {
      exams: [
        {
          id: 'crash-exam',
          name: '崩溃恢复考试',
          url: server.url,
          icon: '',
          createdAt: 100
        }
      ]
    }
  });

  const examPage = await startExam(page, app, '崩溃恢复考试');
  await expect(examPage.locator('#app')).toHaveText('考试页面已加载');
  const beforeRequests = server.getRequests();
  expect(beforeRequests).toBeGreaterThanOrEqual(1);

  await app.evaluate(({ BrowserWindow }) => {
    const exam = BrowserWindow.getAllWindows().find((win) => {
      if (win.isDestroyed()) {
        return false;
      }
      const url = win.webContents && !win.webContents.isDestroyed() ? win.webContents.getURL() : '';
      return !url.includes('home.html');
    });
    if (exam) {
      exam.webContents.forcefullyCrashRenderer();
    }
  });

  await expect.poll(() => server.getRequests(), { timeout: 20 * 1000 }).toBeGreaterThan(beforeRequests);
  await expect.poll(findExamWindowText, { timeout: 20 * 1000 }).toContain('考试页面已加载');
  await expect
    .poll(() => {
      const logs = readAudit();
      return (
        logs.some((entry) => entry.event === 'exam-crash') &&
        logs.some((entry) => entry.event === 'exam-crash-recovered')
      );
    })
    .toBe(true);

  await exitExamByOrganizer();
});

test('加载失败提示包含排查建议并记录日志', async () => {
  const closedUrl = await getClosedPortUrl();
  await openApp({
    seed: {
      skipExamConfirm: true,
      exams: [
        {
          id: 'fail-exam',
          name: '无法加载考试',
          url: closedUrl,
          icon: '',
          createdAt: 100
        }
      ]
    }
  });

  await pushMessageResponses(app, [1]);
  await page.locator('[aria-label="进入考试 无法加载考试"]').dispatchEvent('click');
  await expect
    .poll(async () => (await getDialogs(app)).some((dialog) => dialog.message === '网页加载失败'), {
      timeout: 20 * 1000
    })
    .toBe(true);

  const failed = (await getDialogs(app)).find((dialog) => dialog.message === '网页加载失败');
  expect(failed.detail).toContain('排查建议：连接被拒绝');
  await expect
    .poll(async () => (await windowStates(app)).filter((state) => state.url.startsWith('http://')).length)
    .toBe(0);
  await expect
    .poll(() => readAudit().some((entry) => entry.event === 'exam-load-failed'))
    .toBe(true);
});

test('查看操作日志并导出诊断信息', async () => {
  await openApp();

  await page.click('#btnCreateExam');
  await waitForAnimationFrames(page);
  await page.fill('#fieldName', '日志考试');
  await page.fill('#fieldUrl', 'https://log.example.com/');
  await page.click('#btnFormSubmit');
  await expect(page.locator('.toast').filter({ hasText: '已创建考试' })).toBeVisible();

  await page.click('#btnSettings');
  await page.click('#btnOpenAuditLogs');
  await expect(page.locator('#auditModal')).toBeVisible();
  await expect.poll(async () => page.locator('#auditList .audit-item').count()).toBeGreaterThan(0);
  await expect(page.locator('#auditList')).toContainText('启动应用');
  await expect(page.locator('#auditList')).toContainText('新建考试');

  await page.click('#btnAuditClose');
  await expect(page.locator('#auditModal')).toBeHidden();

  const target = path.join(dataDir, '诊断信息导出');
  await setSavePath(app, target);
  await page.click('#btnExportDiagnostics');
  await expect(page.locator('.toast').filter({ hasText: '已导出诊断信息' })).toBeVisible();

  const file = `${target}.txt`;
  expect(fs.existsSync(file)).toBe(true);
  const text = fs.readFileSync(file, 'utf8');
  expect(text).toContain('创新队考试系统诊断信息');
  expect(text).toContain('【个性化与防作弊设置】');
  expect(text).toContain('"patrolEnabled": true');
  expect(text).toContain('exam-create');
  expect(text).toContain('日志考试');
});

test('退出应用时自动安装更新设置持久化', async () => {
  await openApp();
  await page.click('#btnSettings');
  await page.locator('.switch-row').filter({ hasText: '退出应用时自动安装已下载更新' }).click();
  await expect.poll(() => readData(dataDir).autoInstallOnQuit).toBe(true);
  await expect(page.locator('#toggleAutoInstallOnQuit')).toBeChecked();

  await relaunch();
  await expect(page.locator('#viewSettings')).toBeVisible();
  await expect(page.locator('#toggleAutoInstallOnQuit')).toBeChecked();
});

test('命令行 --exam 启动直接进入指定考试', async () => {
  server = await startLocalServer(
    '<!DOCTYPE html><html><head><meta charset="utf-8"><title>命令行考试</title></head><body><p id="app">命令行考试页面</p></body></html>'
  );
  await openApp({
    seed: {
      exams: [
        {
          id: 'cli-exam',
          name: '命令行考试',
          url: server.url,
          icon: '',
          createdAt: 100
        }
      ]
    },
    args: ['--exam', '命令行考试']
  });

  await expect
    .poll(async () => (await windowStates(app)).some((state) => state.url.startsWith('http://')), {
      timeout: 20 * 1000
    })
    .toBe(true);
  await expect.poll(findExamWindowText, { timeout: 20 * 1000 }).toContain('命令行考试页面');
  await expect
    .poll(() =>
      readAudit().some(
        (entry) =>
          entry.event === 'exam-start' &&
          entry.detail &&
          entry.detail.source === 'cli' &&
          entry.detail.examName === '命令行考试'
      )
    )
    .toBe(true);

  const states = await windowStates(app);
  const home = states.find((state) => state.url.includes('home.html'));
  const exam = states.find((state) => state.url.startsWith('http://'));
  expect(exam).toBeTruthy();
  expect(home ? home.visible : false).toBe(false);

  await exitExamByOrganizer();
});

test('命令行 --reset-settings 与 --profile 在启动时生效', async () => {
  dataDir = createTempDataDir();
  seedData(dataDir, {
    theme: 'dark',
    accentColor: 'green',
    patrolEnabled: false,
    autoInstallOnQuit: true,
    exams: [
      {
        id: 'keep-exam',
        name: '保留考试',
        url: 'https://keep.example.com/',
        icon: '',
        createdAt: 100
      }
    ]
  });

  let launched = await launchApp({ dataDir, args: ['--reset-settings'] });
  app = launched.app;
  page = launched.page;

  await expect
    .poll(() => {
      const data = readData(dataDir);
      return data
        ? `${data.theme}|${data.accentColor}|${data.patrolEnabled}|${data.autoInstallOnQuit}|${data.exams.length}`
        : '';
    })
    .toBe('light|blue|true|false|1');
  await expect
    .poll(() =>
      readAudit().some(
        (entry) =>
          entry.event === 'settings-reset' && entry.detail && entry.detail.source === 'cli'
      )
    )
    .toBe(true);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  await closeApp(app);
  const profilePath = path.join(dataDir, '测试方案.cxdprofile');
  fs.writeFileSync(
    profilePath,
    JSON.stringify(
      {
        format: 'cxdprofile',
        version: 1,
        app: '创新队考试系统',
        settings: {
          theme: 'dark',
          accentColor: 'purple',
          uiScale: 110,
          patrolEnabled: false,
          keyboardLockEnabled: false,
          autoInstallOnQuit: true
        },
        exams: [
          {
            name: '方案导入考试',
            url: 'https://profile.example.com/',
            icon: '',
            group: '高一',
            tags: ['数学'],
            favorite: true,
            notes: '方案须知',
            patrolEnabled: true,
            keyboardLockEnabled: false
          }
        ]
      },
      null,
      2
    ),
    'utf8'
  );

  launched = await launchApp({ dataDir, args: ['--profile', profilePath] });
  app = launched.app;
  page = launched.page;

  await expect
    .poll(() => {
      const data = readData(dataDir);
      const exam = data && data.exams.find((item) => item.name === '方案导入考试');
      return data && exam
        ? [
            data.theme,
            data.accentColor,
            data.patrolEnabled,
            data.keyboardLockEnabled,
            data.autoInstallOnQuit,
            exam.group,
            exam.tags.join(','),
            exam.notes,
            exam.patrolEnabled,
            exam.keyboardLockEnabled
          ].join('|')
        : '';
    })
    .toBe('dark|purple|false|false|true|高一|数学|方案须知|true|false');
  await expect
    .poll(() =>
      readAudit().some(
        (entry) =>
          entry.event === 'profile-import' && entry.detail && entry.detail.source === 'cli'
      )
    )
    .toBe(true);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'purple');
  await expect(page.locator('.exam-card').filter({ hasText: '方案导入考试' })).toBeVisible();
});
