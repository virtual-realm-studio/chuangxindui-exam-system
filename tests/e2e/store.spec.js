'use strict';

const { test, expect } = require('@playwright/test');
const fs = require('fs');
const os = require('os');
const path = require('path');

const store = require('../../store');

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
  expect(store.setTheme('blue')).toEqual({ ok: false, error: '无效的主题' });
  expect(store.getTheme()).toBe('dark');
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
