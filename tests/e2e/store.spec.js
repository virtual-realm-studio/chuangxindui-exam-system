'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');

const store = require('../../store');
const { describeNetworkError, checkUrlReachable } = require('../../net-diagnostics');

let dataDir;

test.beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxdkh-store-'));
  process.env.EXAM_DATA_DIR = dataDir;
});

test.afterEach(() => {
  delete process.env.EXAM_DATA_DIR;
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch (err) {
    // 忽略清理失败
  }
});

function dataFile() {
  return path.join(dataDir, 'data.json');
}

test('默认状态为浅色、关闭到托盘、仅内置考试', () => {
  const state = store.getState();
  expect(state.theme).toBe('light');
  expect(state.closeBehavior).toBe('tray');
  expect(state.uiScale).toBe(100);
  expect(state.updateCheckMode).toBe('auto');
  expect(state.notifications).toEqual({
    hideToTray: true,
    examExit: true,
    updateDoneSound: false,
    examExitSound: false,
    silent: false
  });
  expect(state.trayAction).toBe('openApp');
  expect(state.launchOnBoot).toBe(false);
  expect(state.startMinimized).toBe(false);
  expect(state.startMaximized).toBe(false);
  expect(state.rememberWindow).toBe(true);
  expect(state.examSort).toBe('custom');
  expect(state.examView).toBe('grid');
  expect(state.accentColor).toBe('blue');
  expect(state.compactMode).toBe(false);
  expect(state.highContrast).toBe(false);
  expect(state.skipExamConfirm).toBe(false);
  expect(state.exitExamAction).toBe('hide');
  expect(state.autoBackup).toBe(true);
  expect(state.backupLimit).toBe(10);
  expect(state.autoDownloadUpdate).toBe(false);
  expect(state.autoInstallOnQuit).toBe(false);
  expect(state.patrolEnabled).toBe(true);
  expect(state.keyboardLockEnabled).toBe(true);
  expect(state.lastView).toBe('home');
  expect(state.windowBounds).toBeNull();
  expect(state.exams).toHaveLength(1);
  expect(state.exams[0]).toMatchObject({ id: store.BUILTIN_EXAM.id, builtin: true });
});

test('新增考试会裁剪空白并持久化', () => {
  const result = store.addExam({
    name: '  数学期末  ',
    url: '  https://exam.example.com/math  ',
    icon: ''
  });
  expect(result).toEqual({ ok: true });

  const exams = store.listExams();
  expect(exams).toHaveLength(2);
  const custom = exams.find((exam) => !exam.builtin);
  expect(custom).toMatchObject({
    name: '数学期末',
    url: 'https://exam.example.com/math',
    icon: ''
  });
  expect(typeof custom.id).toBe('string');
  expect(typeof custom.createdAt).toBe('number');

  const saved = JSON.parse(fs.readFileSync(dataFile(), 'utf8'));
  expect(saved.exams).toHaveLength(1);
  expect(saved.exams[0].name).toBe('数学期末');
  expect(saved.closeBehavior).toBe('tray');
});

test('新增考试校验名称、地址与图标', () => {
  expect(store.addExam({ name: '', url: 'https://a.com' })).toEqual({
    ok: false,
    error: '请填写考试名称'
  });
  expect(store.addExam({ name: 'x'.repeat(51), url: 'https://a.com' })).toEqual({
    ok: false,
    error: '考试名称不能超过 50 个字符'
  });
  expect(store.addExam({ name: '考试', url: '' })).toEqual({
    ok: false,
    error: '请填写考试网页地址'
  });
  expect(store.addExam({ name: '考试', url: 'ftp://a.com' })).toEqual({
    ok: false,
    error: '考试网页地址必须是 http 或 https 地址'
  });
  expect(store.addExam({ name: '考试', url: 'https://a.com', icon: 'javascript:alert(1)' })).toEqual({
    ok: false,
    error: '网页图标必须是 http 或 https 地址'
  });
  expect(store.listExams()).toHaveLength(1);
});

test('编辑考试更新字段，内置考试不可修改', () => {
  store.addExam({ name: '旧名称', url: 'https://old.example.com/' });
  const custom = store.listExams().find((exam) => !exam.builtin);

  const result = store.updateExam(custom.id, {
    name: '新名称',
    url: 'https://new.example.com/',
    icon: 'https://cdn.example.com/icon.png'
  });
  expect(result.ok).toBe(true);

  const updated = store.listExams().find((exam) => exam.id === custom.id);
  expect(updated).toMatchObject({
    name: '新名称',
    url: 'https://new.example.com/',
    icon: 'https://cdn.example.com/icon.png',
    createdAt: custom.createdAt
  });

  expect(store.updateExam(store.BUILTIN_EXAM.id, { name: 'x', url: 'https://a.com' })).toEqual({
    ok: false,
    error: '内置考试不可修改'
  });
  expect(store.updateExam('missing-id', { name: 'x', url: 'https://a.com' })).toEqual({
    ok: false,
    error: '考试不存在'
  });
});

test('删除考试生效，内置考试不可删除', () => {
  store.addExam({ name: '待删除', url: 'https://delete.example.com/' });
  const custom = store.listExams().find((exam) => !exam.builtin);

  expect(store.removeExam(custom.id)).toEqual({ ok: true });
  expect(store.listExams()).toHaveLength(1);

  expect(store.removeExam(store.BUILTIN_EXAM.id)).toEqual({
    ok: false,
    error: '内置考试不可删除'
  });
  expect(store.removeExam('missing-id')).toEqual({ ok: false, error: '考试不存在' });
});

test('主题切换与非法值处理', () => {
  expect(store.getTheme()).toBe('light');
  expect(store.setTheme('dark')).toEqual({ ok: true, theme: 'dark' });
  expect(store.getTheme()).toBe('dark');
  expect(store.setTheme('system')).toEqual({ ok: true, theme: 'system' });
  expect(store.getTheme()).toBe('system');
  expect(store.setTheme('blue')).toEqual({ ok: false, error: '无效的主题' });
  expect(store.getTheme()).toBe('system');
});

test('个性化设置读写与非法值处理', () => {
  expect(store.setUiScale(110)).toEqual({ ok: true, uiScale: 110 });
  expect(store.getUiScale()).toBe(110);
  expect(store.setUiScale(105)).toEqual({ ok: false, error: '无效的界面缩放' });
  expect(store.getUiScale()).toBe(110);

  expect(store.setUpdateCheckMode('notify')).toEqual({ ok: true, updateCheckMode: 'notify' });
  expect(store.getUpdateCheckMode()).toBe('notify');
  expect(store.setUpdateCheckMode('never')).toEqual({ ok: false, error: '无效的更新检测方式' });

  expect(store.setNotification('hideToTray', false)).toEqual({
    ok: true,
    notifications: {
      hideToTray: false,
      examExit: true,
      updateDoneSound: false,
      examExitSound: false,
      silent: false
    }
  });
  expect(store.setNotification('updateDoneSound', true)).toEqual({
    ok: true,
    notifications: {
      hideToTray: false,
      examExit: true,
      updateDoneSound: true,
      examExitSound: false,
      silent: false
    }
  });
  expect(store.setNotification('silent', true)).toEqual({
    ok: true,
    notifications: {
      hideToTray: false,
      examExit: true,
      updateDoneSound: true,
      examExitSound: false,
      silent: true
    }
  });
  expect(store.setNotification('examExitSound', true)).toEqual({
    ok: true,
    notifications: {
      hideToTray: false,
      examExit: true,
      updateDoneSound: true,
      examExitSound: true,
      silent: true
    }
  });
  expect(store.setNotification('unknown', true)).toEqual({ ok: false, error: '无效的通知设置' });
  expect(store.setNotification('examExit', 'no')).toEqual({ ok: false, error: '无效的通知设置' });
  expect(store.getNotifications()).toEqual({
    hideToTray: false,
    examExit: true,
    updateDoneSound: true,
    examExitSound: true,
    silent: true
  });

  expect(store.setTrayAction('openSettings')).toEqual({ ok: true, trayAction: 'openSettings' });
  expect(store.getTrayAction()).toBe('openSettings');
  expect(store.setTrayAction('explode')).toEqual({ ok: false, error: '无效的托盘动作' });

  expect(store.setLaunchOnBoot(true)).toEqual({ ok: true, launchOnBoot: true });
  expect(store.setLaunchOnBoot('yes')).toEqual({ ok: false, error: '无效的开机自启动设置' });
  expect(store.getLaunchOnBoot()).toBe(true);

  expect(store.setStartMinimized(true)).toEqual({ ok: true, startMinimized: true });
  expect(store.setStartMinimized(1)).toEqual({ ok: false, error: '无效的启动方式' });

  expect(store.setRememberWindow(false)).toEqual({ ok: true, rememberWindow: false });
  expect(store.setRememberWindow(null)).toEqual({ ok: false, error: '无效的窗口记忆设置' });

  expect(store.setExamSort('name')).toEqual({ ok: true, examSort: 'name' });
  expect(store.setExamSort('random')).toEqual({ ok: false, error: '无效的排序方式' });
  expect(store.setExamView('list')).toEqual({ ok: true, examView: 'list' });
  expect(store.setExamView('table')).toEqual({ ok: false, error: '无效的列表视图' });

  expect(store.setLastView('settings')).toEqual({ ok: true, lastView: 'settings' });
  expect(store.setLastView('about')).toEqual({ ok: false, error: '无效的页面' });
  expect(store.getLastView()).toBe('settings');

  const bounds = { width: 1000, height: 640, x: 120, y: 80, maximized: true };
  expect(store.setWindowBounds(bounds)).toEqual({ ok: true, windowBounds: bounds });
  expect(store.getWindowBounds()).toEqual(bounds);
  expect(store.setWindowBounds({ width: -1, height: 640, x: 0, y: 0 })).toEqual({
    ok: false,
    error: '无效的窗口位置'
  });
  expect(store.setWindowBounds(null)).toEqual({ ok: false, error: '无效的窗口位置' });

  const state = store.getState();
  expect(state).toMatchObject({
    uiScale: 110,
    updateCheckMode: 'notify',
    notifications: {
      hideToTray: false,
      examExit: true,
      updateDoneSound: true,
      examExitSound: true,
      silent: true
    },
    trayAction: 'openSettings',
    launchOnBoot: true,
    startMinimized: true,
    rememberWindow: false,
    examSort: 'name',
    examView: 'list',
    lastView: 'settings',
    windowBounds: bounds
  });
});

test('自定义顺序、按名称与最近使用排序', () => {
  fs.writeFileSync(
    dataFile(),
    JSON.stringify({
      version: 1,
      examSort: 'custom',
      examOrder: ['b', 'a', 'c'],
      exams: [
        { id: 'a', name: 'Alpha', url: 'https://a.example.com/', icon: '', createdAt: 100, lastUsedAt: 0 },
        { id: 'b', name: 'Beta', url: 'https://b.example.com/', icon: '', createdAt: 200, lastUsedAt: 0 },
        { id: 'c', name: 'Gamma', url: 'https://c.example.com/', icon: '', createdAt: 300, lastUsedAt: 0 }
      ]
    }),
    'utf8'
  );

  expect(store.listExams().map((exam) => exam.id)).toEqual([
    store.BUILTIN_EXAM.id,
    'b',
    'a',
    'c'
  ]);

  store.setExamSort('name');
  expect(store.listExams().map((exam) => exam.id)).toEqual([
    store.BUILTIN_EXAM.id,
    'a',
    'b',
    'c'
  ]);

  store.setExamSort('recent');
  expect(store.listExams().map((exam) => exam.id)).toEqual([
    store.BUILTIN_EXAM.id,
    'c',
    'b',
    'a'
  ]);

  expect(store.markExamUsed('a')).toEqual({ ok: true });
  expect(store.listExams().map((exam) => exam.id)).toEqual([
    store.BUILTIN_EXAM.id,
    'a',
    'c',
    'b'
  ]);
  expect(store.markExamUsed('missing')).toEqual({ ok: false, error: '考试不存在' });
});

test('拖拽顺序过滤无效 id 并补全缺失考试', () => {
  store.addExam({ name: '甲', url: 'https://a.example.com/' });
  store.addExam({ name: '乙', url: 'https://b.example.com/' });
  const custom = store.listExams().filter((exam) => !exam.builtin);
  const first = custom[0].id;
  const second = custom[1].id;

  expect(store.setExamOrder([second, 'missing-id', second, first])).toEqual({
    ok: true,
    examOrder: [second, first]
  });
  expect(store.listExams().filter((exam) => !exam.builtin).map((exam) => exam.id)).toEqual([
    second,
    first
  ]);

  const state = store.getState();
  expect(state.examOrder).toEqual([second, first]);

  expect(store.setExamOrder('bad')).toEqual({ ok: false, error: '无效的考试顺序' });
});

test('关闭行为切换与非法值处理', () => {
  expect(store.getCloseBehavior()).toBe('tray');
  expect(store.setCloseBehavior('quit')).toEqual({ ok: true, closeBehavior: 'quit' });
  expect(store.getCloseBehavior()).toBe('quit');
  expect(store.setCloseBehavior('hide')).toEqual({ ok: false, error: '无效的关闭行为' });
  expect(store.getCloseBehavior()).toBe('quit');
  expect(store.DEFAULT_CLOSE_BEHAVIOR).toBe('tray');
});

test('数据文件损坏时备份并回退默认值', () => {
  fs.writeFileSync(dataFile(), '{ 不是 JSON', 'utf8');
  expect(store.getState().theme).toBe('light');
  expect(store.listExams()).toHaveLength(1);
  expect(fs.readdirSync(dataDir).some((name) => name.startsWith('data.json.bak-'))).toBe(true);
});

test('非法字段与重复 id 在读取时被过滤', () => {
  fs.writeFileSync(
    dataFile(),
    JSON.stringify({
      version: 1,
      theme: 'blue',
      closeBehavior: 'explode',
      exams: [
        { id: 'dup', name: '第一条', url: 'https://a.example.com/', icon: '', createdAt: 2 },
        { id: 'dup', name: '重复', url: 'https://b.example.com/', icon: '', createdAt: 1 },
        { id: 'bad-url', name: '坏地址', url: 'file:///c:/x', icon: '', createdAt: 3 },
        { id: 'bad-name', name: '', url: 'https://c.example.com/', icon: '', createdAt: 4 },
        { id: store.BUILTIN_EXAM.id, name: '冒充内置', url: 'https://d.example.com/', icon: '', createdAt: 5 }
      ]
    }),
    'utf8'
  );

  const state = store.getState();
  expect(state.theme).toBe('light');
  expect(state.closeBehavior).toBe('tray');
  expect(state.exams).toHaveLength(2);
  expect(state.exams[1]).toMatchObject({ id: 'dup', name: '第一条' });
});

test('导出内置考试与不存在的考试会被拒绝', () => {
  expect(store.buildExportPayload(store.BUILTIN_EXAM.id)).toEqual({
    ok: false,
    error: '内置考试不可导出'
  });
  expect(store.buildExportPayload('missing-id')).toEqual({ ok: false, error: '考试不存在' });
});

test('导出内容包含完整 cxdkh 结构', () => {
  store.addExam({ name: '导出考试', url: 'https://export.example.com/', icon: 'https://export.example.com/i.png' });
  const custom = store.listExams().find((exam) => !exam.builtin);

  const built = store.buildExportPayload(custom.id);
  expect(built.ok).toBe(true);
  expect(built.payload).toMatchObject({
    format: 'cxdkh',
    version: 1,
    app: '创新队考试系统',
    exam: {
      name: '导出考试',
      url: 'https://export.example.com/',
      icon: 'https://export.example.com/i.png'
    }
  });
  expect(Number.isNaN(Date.parse(built.payload.exportedAt))).toBe(false);
});

test('解析 cxdkh 文件的各类错误', () => {
  expect(store.parseExamFile(null)).toEqual({ ok: false, error: '文件内容不是有效的 JSON' });
  expect(store.parseExamFile('{oops')).toEqual({ ok: false, error: '文件内容不是有效的 JSON' });
  expect(store.parseExamFile('[]')).toEqual({
    ok: false,
    error: '不是有效的创新队考试配置文件'
  });
  expect(store.parseExamFile('{"format":"other"}')).toEqual({
    ok: false,
    error: '不是有效的创新队考试配置文件'
  });
  expect(store.parseExamFile('{"format":"cxdkh"}')).toEqual({
    ok: false,
    error: '配置文件缺少考试信息'
  });
  expect(store.parseExamFile('{"format":"cxdkh","exam":{"name":"只有名称"}}')).toEqual({
    ok: false,
    error: '请填写考试网页地址'
  });
});

test('解析合法文件时裁剪空白', () => {
  const parsed = store.parseExamFile(
    JSON.stringify({
      format: 'cxdkh',
      version: 1,
      exam: { name: '  导入考试  ', url: ' https://import.example.com/ ', icon: ' ' }
    })
  );
  expect(parsed).toEqual({
    ok: true,
    exam: { name: '导入考试', url: 'https://import.example.com/', icon: '' }
  });
});

test('冲突判断覆盖同名与归一化地址', () => {
  store.addExam({ name: '同名考试', url: 'https://conflict.example.com/' });

  expect(store.findConflict('同名考试', 'https://another.example.com/')).not.toBeNull();
  expect(store.findConflict('另一个名称', 'https://conflict.example.com')).not.toBeNull();
  expect(store.findConflict('另一个名称', 'https://none.example.com/')).toBeNull();
});

test('覆盖导入保留原 id 与创建时间', () => {
  store.addExam({ name: '覆盖前', url: 'https://before.example.com/' });
  const custom = store.listExams().find((exam) => !exam.builtin);

  const result = store.importExam(
    { name: '覆盖后', url: 'https://after.example.com/', icon: '' },
    'overwrite',
    custom.id
  );
  expect(result.ok).toBe(true);
  expect(result.mode).toBe('overwrite');
  expect(result.exam.id).toBe(custom.id);
  expect(result.exam.createdAt).toBe(custom.createdAt);

  const stored = store.listExams().find((exam) => exam.id === custom.id);
  expect(stored).toMatchObject({ name: '覆盖后', url: 'https://after.example.com/' });
});

test('新建副本导入生成独立记录', () => {
  store.addExam({ name: '原考试', url: 'https://origin.example.com/' });
  const custom = store.listExams().find((exam) => !exam.builtin);

  const result = store.importExam(
    { name: '原考试', url: 'https://copy.example.com/', icon: '' },
    'new'
  );
  expect(result.ok).toBe(true);
  expect(result.mode).toBe('new');
  expect(result.exam.id).not.toBe(custom.id);
  expect(store.listExams()).toHaveLength(3);
});

test('导入方式与目标 id 非法时拒绝写入', () => {
  expect(store.importExam({ name: 'x', url: 'https://a.com' }, 'merge', 'id')).toEqual({
    ok: false,
    error: '无效的导入方式'
  });
  expect(store.importExam({ name: 'x', url: 'https://a.com' }, 'overwrite', 'missing-id')).toEqual({
    ok: false,
    error: '考试不存在'
  });
  expect(
    store.importExam(
      { name: 'x', url: 'https://a.com' },
      'overwrite',
      store.BUILTIN_EXAM.id
    )
  ).toEqual({ ok: false, error: '考试不存在' });
});

test('新增个性化设置读写与非法值处理', () => {
  expect(store.setAccentColor('green')).toEqual({ ok: true, accentColor: 'green' });
  expect(store.setAccentColor('pink')).toEqual({ ok: false, error: '无效的强调色' });
  expect(store.setCompactMode(true)).toEqual({ ok: true, compactMode: true });
  expect(store.setCompactMode('yes')).toEqual({ ok: false, error: '无效的紧凑布局设置' });
  expect(store.setHighContrast(true)).toEqual({ ok: true, highContrast: true });
  expect(store.setHighContrast(1)).toEqual({ ok: false, error: '无效的高对比度设置' });
  expect(store.setStartMaximized(true)).toEqual({ ok: true, startMaximized: true });
  expect(store.setStartMaximized('1')).toEqual({ ok: false, error: '无效的启动最大化设置' });
  expect(store.setSkipExamConfirm(true)).toEqual({ ok: true, skipExamConfirm: true });
  expect(store.setSkipExamConfirm('1')).toEqual({ ok: false, error: '无效的考试确认设置' });
  expect(store.setExitExamAction('home')).toEqual({ ok: true, exitExamAction: 'home' });
  expect(store.setExitExamAction('close')).toEqual({ ok: false, error: '无效的退出考试行为' });
  expect(store.setAutoDownloadUpdate(true)).toEqual({ ok: true, autoDownloadUpdate: true });
  expect(store.setAutoDownloadUpdate('1')).toEqual({ ok: false, error: '无效的自动下载更新设置' });
  expect(store.setAutoBackup(false)).toEqual({ ok: true, autoBackup: false });
  expect(store.setAutoBackup('no')).toEqual({ ok: false, error: '无效的自动备份设置' });
  expect(store.setBackupLimit(20)).toEqual({ ok: true, backupLimit: 20 });
  expect(store.setBackupLimit(7)).toEqual({ ok: false, error: '无效的备份保留数量' });

  expect(store.getState()).toMatchObject({
    accentColor: 'green',
    compactMode: true,
    highContrast: true,
    startMaximized: true,
    skipExamConfirm: true,
    exitExamAction: 'home',
    autoDownloadUpdate: true,
    autoBackup: false,
    backupLimit: 20
  });
});

test('恢复默认设置保留考试列表与自定义顺序', () => {
  store.addExam({ name: '甲', url: 'https://a.example.com/' });
  store.addExam({ name: '乙', url: 'https://b.example.com/' });
  const custom = store.listExams().filter((exam) => !exam.builtin);
  const ids = custom.map((exam) => exam.id);
  store.setExamOrder([ids[1], ids[0]]);
  store.setTheme('dark');
  store.setAccentColor('purple');
  store.setUiScale(125);
  store.setCompactMode(true);
  store.setBackupLimit(20);
  store.setWindowBounds({ width: 1000, height: 640, x: 10, y: 10, maximized: false });
  store.setLastView('settings');

  expect(store.resetSettings()).toEqual({ ok: true });
  const state = store.getState();
  expect(state.theme).toBe('light');
  expect(state.accentColor).toBe('blue');
  expect(state.uiScale).toBe(100);
  expect(state.compactMode).toBe(false);
  expect(state.backupLimit).toBe(10);
  expect(state.windowBounds).toBeNull();
  expect(state.lastView).toBe('home');
  expect(state.exams.filter((exam) => !exam.builtin).map((exam) => exam.id)).toEqual([
    ids[1],
    ids[0]
  ]);
});

test('配置方案导出、解析与导入', () => {
  store.addExam({ name: '甲', url: 'https://a.example.com/' });
  store.addExam({ name: '乙', url: 'https://b.example.com/', icon: 'https://b.example.com/i.png' });
  store.setTheme('dark');
  store.setAccentColor('purple');
  store.setUiScale(125);
  store.setExitExamAction('home');

  const built = store.buildProfilePayload();
  expect(built.ok).toBe(true);
  expect(built.payload).toMatchObject({
    format: store.PROFILE_FORMAT,
    version: 1,
    app: '创新队考试系统',
    settings: {
      theme: 'dark',
      accentColor: 'purple',
      uiScale: 125,
      exitExamAction: 'home'
    }
  });
  expect(built.payload.exams.map((exam) => exam.name)).toEqual(['乙', '甲']);

  expect(store.parseProfileFile('{bad')).toEqual({ ok: false, error: '文件内容不是有效的 JSON' });
  expect(store.parseProfileFile('{}')).toEqual({
    ok: false,
    error: '不是有效的创新队考试配置方案'
  });
  expect(store.parseProfileFile(JSON.stringify({ format: 'cxdprofile' }))).toEqual({
    ok: false,
    error: '配置方案缺少考试列表'
  });
  expect(
    store.parseProfileFile(
      JSON.stringify({ format: 'cxdprofile', exams: [{ name: '坏考试', url: 'ftp://a.com' }] })
    )
  ).toEqual({ ok: false, error: '配置方案包含无效的考试信息' });

  const parsed = store.parseProfileFile(JSON.stringify(built.payload));
  expect(parsed.ok).toBe(true);
  expect(parsed.exams).toHaveLength(2);
  expect(parsed.settings.accentColor).toBe('purple');

  expect(store.importProfile(parsed)).toEqual({ ok: true, examCount: 2 });
  const state = store.getState();
  expect(state.theme).toBe('dark');
  expect(state.accentColor).toBe('purple');
  expect(state.uiScale).toBe(125);
  expect(state.exitExamAction).toBe('home');
  expect(state.exams.filter((exam) => !exam.builtin).map((exam) => exam.name)).toEqual([
    '乙',
    '甲'
  ]);
  expect(state.exams.some((exam) => exam.builtin)).toBe(true);
});

test('防作弊全局设置、退出自动安装与单场策略解析', () => {
  expect(store.getPatrolEnabled()).toBe(true);
  expect(store.getKeyboardLockEnabled()).toBe(true);
  expect(store.getAutoInstallOnQuit()).toBe(false);

  expect(store.setPatrolEnabled(false)).toEqual({ ok: true, patrolEnabled: false });
  expect(store.getPatrolEnabled()).toBe(false);
  expect(store.setPatrolEnabled('no')).toEqual({ ok: false, error: '无效的全屏置顶巡检设置' });

  expect(store.setKeyboardLockEnabled(false)).toEqual({ ok: true, keyboardLockEnabled: false });
  expect(store.getKeyboardLockEnabled()).toBe(false);
  expect(store.setKeyboardLockEnabled(1)).toEqual({ ok: false, error: '无效的键盘锁定设置' });

  expect(store.setAutoInstallOnQuit(true)).toEqual({ ok: true, autoInstallOnQuit: true });
  expect(store.getAutoInstallOnQuit()).toBe(true);
  expect(store.setAutoInstallOnQuit('yes')).toEqual({
    ok: false,
    error: '无效的退出时自动安装设置'
  });

  expect(store.resolveExamPolicy({})).toEqual({
    patrolEnabled: false,
    keyboardLockEnabled: false
  });
  expect(store.resolveExamPolicy({ patrolEnabled: true, keyboardLockEnabled: null })).toEqual({
    patrolEnabled: true,
    keyboardLockEnabled: false
  });
  expect(store.resolveExamPolicy({ patrolEnabled: false, keyboardLockEnabled: true })).toEqual({
    patrolEnabled: false,
    keyboardLockEnabled: true
  });

  store.resetSettings();
  expect(store.getPatrolEnabled()).toBe(true);
  expect(store.getKeyboardLockEnabled()).toBe(true);
  expect(store.getAutoInstallOnQuit()).toBe(false);
});

test('考试分组、标签、须知、收藏与单场策略持久化', () => {
  expect(
    store.addExam({
      name: '扩展考试',
      url: 'https://ext.example.com/',
      icon: '',
      group: '  高三年级  ',
      tags: '数学，期末; 数学 | 重点',
      favorite: true,
      notes: '  请携带准考证  ',
      patrolEnabled: false,
      keyboardLockEnabled: true
    })
  ).toEqual({ ok: true });

  let custom = store.listExams().find((exam) => !exam.builtin);
  expect(custom).toMatchObject({
    group: '高三年级',
    tags: ['数学', '期末', '重点'],
    favorite: true,
    notes: '请携带准考证',
    patrolEnabled: false,
    keyboardLockEnabled: true
  });

  store.addExam({ name: '普通考试', url: 'https://normal.example.com/' });
  const all = store.listExams().filter((exam) => !exam.builtin);
  expect(all[0].name).toBe('扩展考试');
  expect(all[1].name).toBe('普通考试');

  expect(store.updateExam(custom.id, { name: '扩展考试改名', url: custom.url })).toMatchObject({
    ok: true
  });
  custom = store.listExams().find((exam) => exam.id === custom.id);
  expect(custom.name).toBe('扩展考试改名');
  expect(custom.group).toBe('高三年级');
  expect(custom.tags).toEqual(['数学', '期末', '重点']);
  expect(custom.notes).toBe('请携带准考证');
  expect(custom.patrolEnabled).toBe(false);

  expect(store.setExamFavorite(custom.id, false)).toMatchObject({ ok: true, favorite: false });
  expect(store.setExamFavorite(custom.id, 'yes')).toEqual({ ok: false, error: '无效的收藏设置' });
  expect(store.setExamFavorite(store.BUILTIN_EXAM.id, true)).toEqual({
    ok: false,
    error: '内置考试不可修改'
  });
  expect(store.setExamFavorite('missing', true)).toEqual({ ok: false, error: '考试不存在' });
});

test('CSV 解析与批量导入跳过无效与冲突记录', () => {
  const csv = [
    '\uFEFF名称,网址,图标,分组,标签,须知,收藏',
    '导入甲,https://a.example.com/,https://a.example.com/i.png,高一,数学;期末,请带准考证,是',
    '导入乙,https://b.example.com/,,,,,',
    '"导入丙,带逗号",https://c.example.com/,,高一,英语,,',
    '坏地址,ftp://bad.example.com/,,,,,',
    ''
  ].join('\r\n');

  const parsed = store.parseExamCsv(csv);
  expect(parsed.ok).toBe(true);
  expect(parsed.rows).toHaveLength(3);
  expect(parsed.errors).toHaveLength(1);
  expect(parsed.rows[0]).toMatchObject({
    name: '导入甲',
    url: 'https://a.example.com/',
    icon: 'https://a.example.com/i.png',
    group: '高一',
    tags: ['数学', '期末'],
    notes: '请带准考证',
    favorite: true
  });
  expect(parsed.rows[2].name).toBe('导入丙,带逗号');
  expect(parsed.rows[1].favorite).toBe(false);

  store.addExam({ name: '导入甲', url: 'https://existing.example.com/' });
  const result = store.importExamsBulk(parsed.rows);
  expect(result.ok).toBe(true);
  expect(result.imported).toBe(2);
  expect(result.skipped).toEqual([{ name: '导入甲', reason: '已存在同名考试' }]);
  const exams = store.listExams().filter((exam) => !exam.builtin);
  expect(exams.map((exam) => exam.name)).toContain('导入乙');
  expect(exams.map((exam) => exam.name)).toContain('导入丙,带逗号');
  expect(exams.find((exam) => exam.name === '导入乙').group).toBe('');

  expect(store.parseExamCsv(null)).toEqual({ ok: false, error: '文件内容不是有效的 CSV' });
  expect(store.parseExamCsv('"未闭合,https://a.com/').errors[0].message).toBe(
    'CSV 格式错误（引号未闭合）'
  );
  expect(store.importExamsBulk('bad')).toEqual({ ok: false, error: '无效的批量导入数据' });
});

test('导出与配置方案携带考试扩展字段', () => {
  store.addExam({
    name: '扩展导出',
    url: 'https://export-ext.example.com/',
    group: '高一',
    tags: ['数学'],
    favorite: true,
    notes: '须知内容',
    patrolEnabled: false,
    keyboardLockEnabled: true
  });
  const custom = store.listExams().find((exam) => !exam.builtin);
  const built = store.buildExportPayload(custom.id);
  expect(built.ok).toBe(true);
  expect(built.payload.exam).toMatchObject({
    group: '高一',
    tags: ['数学'],
    favorite: true,
    notes: '须知内容',
    patrolEnabled: false,
    keyboardLockEnabled: true
  });

  const parsed = store.parseExamFile(JSON.stringify(built.payload));
  expect(parsed.ok).toBe(true);
  expect(parsed.exam).toMatchObject({
    group: '高一',
    tags: ['数学'],
    favorite: true,
    notes: '须知内容',
    patrolEnabled: false,
    keyboardLockEnabled: true
  });

  const profile = store.buildProfilePayload();
  expect(profile.payload.exams[0]).toMatchObject({
    group: '高一',
    tags: ['数学'],
    favorite: true,
    notes: '须知内容',
    patrolEnabled: false,
    keyboardLockEnabled: true
  });
});

test('网络错误诊断区分 DNS、证书、代理、超时与连接被拒绝', async () => {
  expect(describeNetworkError('net::ERR_NAME_NOT_RESOLVED')).toMatchObject({ kind: 'dns' });
  expect(describeNetworkError('net::ERR_CERT_AUTHORITY_INVALID')).toMatchObject({ kind: 'cert' });
  expect(describeNetworkError('net::ERR_PROXY_CONNECTION_FAILED')).toMatchObject({ kind: 'proxy' });
  expect(describeNetworkError('net::ERR_CONNECTION_TIMED_OUT')).toMatchObject({ kind: 'timeout' });
  expect(describeNetworkError('net::ERR_CONNECTION_REFUSED')).toMatchObject({ kind: 'refused' });
  expect(describeNetworkError('ERR_UNSAFE_PORT (-312)')).toMatchObject({ kind: 'unsafe-port' });
  expect(describeNetworkError('something unknown').kind).toBe('unknown');
  expect(describeNetworkError('net::ERR_CONNECTION_REFUSED').message).toContain('连接被拒绝');

  expect(await checkUrlReachable('not-a-url')).toMatchObject({ ok: false, kind: 'invalid' });
  expect(await checkUrlReachable('ftp://example.com/')).toMatchObject({ ok: false, kind: 'invalid' });
});

test('更新与启动日志写入、清洗、筛选与轮转', () => {
  expect(store.listRuntimeLogs()).toEqual([]);

  store.recordRuntimeLog('startup', 'app-start', {
    level: 'info',
    message: '启动应用 v2.2.0',
    detail: { version: '2.2.0', elevated: false, extra: { nested: true } }
  });
  store.recordRuntimeLog('update', 'check-failed', {
    level: 'error',
    message: '检查更新失败：无法获取更新配置',
    detail: { trigger: 'manual', server: 'http://127.0.0.1:1', count: 2, bad: undefined }
  });
  store.recordRuntimeLog('unknown-category', 'app-ready', { level: 'weird', message: '主界面已就绪' });

  const all = store.listRuntimeLogs(10);
  expect(all).toHaveLength(3);
  expect(all[0]).toMatchObject({
    category: 'update',
    event: 'app-ready',
    level: 'info',
    message: '主界面已就绪'
  });
  expect(all[1]).toMatchObject({
    category: 'update',
    event: 'check-failed',
    level: 'error',
    message: '检查更新失败：无法获取更新配置',
    detail: { trigger: 'manual', server: 'http://127.0.0.1:1', count: 2 }
  });
  // 嵌套对象与 undefined 字段不写入日志
  expect(all[2].detail).toEqual({ version: '2.2.0', elevated: false });

  expect(store.listRuntimeLogs(10, 'startup')).toHaveLength(1);
  expect(store.listRuntimeLogs(10, 'update')).toHaveLength(2);
  expect(store.listRuntimeLogs(10, 'other')).toHaveLength(3);
  expect(store.listRuntimeLogs(1)).toHaveLength(1);
  expect(fs.existsSync(path.join(dataDir, 'logs', 'runtime.log'))).toBe(true);

  for (let i = 0; i < 4000; i += 1) {
    store.recordRuntimeLog('update', 'download-start', {
      level: 'info',
      message: `开始下载 v2.2.${i}，用于验证日志轮转不会无限增长`
    });
  }
  const logPath = path.join(dataDir, 'logs', 'runtime.log');
  expect(fs.statSync(logPath).size).toBeLessThan(300 * 1024);
  const lines = fs.readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean);
  expect(lines.length).toBeLessThanOrEqual(2500);
  expect(store.listRuntimeLogs(500).length).toBeLessThanOrEqual(500);
});

test('审计日志按 JSONL 写入并可倒序读取', () => {
  expect(store.listAuditLogs()).toEqual([]);
  store.recordAudit('exam-start', { examId: 'x', source: 'test' });
  store.recordAudit('exam-crash', { reason: 'crashed' });
  store.recordAudit('exam-crash-recovered', { attempt: 1 });

  const logs = store.listAuditLogs(2);
  expect(logs).toHaveLength(2);
  expect(logs[0]).toMatchObject({ event: 'exam-crash-recovered', detail: { attempt: 1 } });
  expect(logs[1]).toMatchObject({ event: 'exam-crash', detail: { reason: 'crashed' } });
  expect(typeof logs[0].time).toBe('number');
  expect(fs.existsSync(path.join(dataDir, 'logs', 'audit.log'))).toBe(true);

  const all = store.listAuditLogs();
  expect(all.map((item) => item.event)).toEqual([
    'exam-crash-recovered',
    'exam-crash',
    'exam-start'
  ]);
});

test('备份创建、清理与恢复', () => {
  store.addExam({ name: '原考试', url: 'https://orig.example.com/' });
  store.setTheme('light');

  const first = store.createBackup();
  expect(first && first.name).toMatch(/^data-\d{8}-\d{6}-\d{3}-\d{4}\.json$/);
  expect(store.listBackups()).toHaveLength(1);

  store.setTheme('dark');
  const second = store.createBackup();
  expect(store.listBackups()).toHaveLength(2);

  const list = store.listBackups();
  expect(list[0].name).toBe(second.name);
  expect(list[0].size).toBeGreaterThan(0);
  expect(typeof list[0].mtime).toBe('number');

  // 同一天已有备份时跳过自动备份
  expect(store.backupIfNeeded()).toBeNull();

  expect(store.restoreBackup(first.name)).toEqual({ ok: true });
  expect(store.getTheme()).toBe('light');
  expect(store.restoreBackup('../evil.json')).toEqual({ ok: false, error: '无效的备份文件' });
  expect(store.restoreBackup('data-20000101-000000-000-0000.json')).toEqual({
    ok: false,
    error: '备份文件不存在'
  });

  store.setBackupLimit(5);
  for (let i = 0; i < 7; i += 1) {
    store.createBackup();
  }
  expect(store.listBackups().length).toBeLessThanOrEqual(5);

  fs.mkdirSync(path.join(dataDir, 'backups'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'backups', 'data-20000101-000000-001-0000.json'), '{bad', 'utf8');
  expect(store.restoreBackup('data-20000101-000000-001-0000.json')).toEqual({
    ok: false,
    error: '备份文件已损坏'
  });

  store.setAutoBackup(false);
  expect(store.backupIfNeeded()).toBeNull();
});
