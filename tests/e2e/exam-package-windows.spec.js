'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync, spawn } = require('child_process');
const { test, expect } = require('@playwright/test');

const {
  createTempDataDir,
  removeDir
} = require('./helpers/app');
const {
  writePackageDir
} = require('./helpers/package');
const examPackage = require('../../exam-package');

function runBootstrap(packageDir, args, extraEnv) {
  const scriptPath = path.join(packageDir, 'start-exam.ps1');
  const logPath = path.join(
    path.dirname(packageDir),
    `bootstrap-log-${Date.now()}-${Math.floor(Math.random() * 100000)}.txt`
  );
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      scriptPath,
      '-TestMode',
      '-TestLogPath',
      logPath,
      ...args
    ],
    {
      encoding: 'utf8',
      timeout: 60000,
      windowsHide: true,
      env: { ...process.env, ...(extraEnv || {}) }
    }
  );
  const log = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    log,
    logPath
  };
}


function expectStatus(result, expected) {
  if (result.status !== expected) {
    throw new Error(
      '期望退出码 ' + expected + '，实际 ' + result.status +
      '\nLOG:\n' + result.log +
      '\nSTDERR:\n' + result.stderr +
      '\nSTDOUT:\n' + result.stdout
    );
  }
}

function linesOf(log) {
  return log.split(/\r?\n/).filter(Boolean);
}

test('一键开考.cmd 为纯 ASCII 入口并正确调用 start-exam.ps1（含特殊路径）', async () => {
  test.skip(process.platform !== 'win32', '仅在 Windows 验证一键开考脚本');
  const cmdText = examPackage.buildCmdScript();
  expect(/^[\x00-\x7f]*$/.test(cmdText)).toBe(true);
  expect(cmdText).toContain('DisableDelayedExpansion');
  expect(cmdText).toContain('%~dp0start-exam.ps1');
  expect(cmdText).toContain('start-exam.ps1 was not found');
  expect(cmdText).toContain('powershell.exe');
  expect(cmdText).toContain('exit /b %CXD_EXIT_CODE%');

  // 用桩脚本验证 cmd 在含空格/中文/&/' # ! % 路径下能正确定位并传参
  const root = createTempDataDir();
  try {
    const dir = path.join(root, "考场 目录 & ' # ! %");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '一键开考.cmd'), cmdText, 'ascii');
    fs.writeFileSync(
      path.join(dir, 'start-exam.ps1'),
      [
        '$out = $env:CXD_CMD_STUB_OUT',
        'Set-Content -LiteralPath $out -Value "PS_OK" -Encoding UTF8',
        'exit 0'
      ].join('\r\n'),
      'utf8'
    );
    const outFile = path.join(root, 'stub-out.txt');
    const cmdPath = path.join(dir, '一键开考.cmd');
    const result = spawnSync('cmd.exe', ['/d', '/s', '/c', `""${cmdPath}""`], {
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
      windowsVerbatimArguments: true,
      env: { ...process.env, CXD_CMD_STUB_OUT: outFile }
    });
    expectStatus(result, 0);
    expect(fs.existsSync(outFile)).toBe(true);
    expect(fs.readFileSync(outFile, 'utf8')).toContain('PS_OK');
  } finally {
    removeDir(root);
  }
});

test('一键开考.cmd 在压缩包内直接双击（仅解出 cmd、缺少 start-exam.ps1）时给出明确提示并暂停退出', async () => {
  test.skip(process.platform !== 'win32', '仅在 Windows 验证一键开考脚本');
  const root = createTempDataDir();
  try {
    // 模拟 Windows 资源管理器压缩包预览中直接双击：只解出 一键开考.cmd，同目录没有 start-exam.ps1 等文件
    const dir = path.join(root, 'zip-preview');
    fs.mkdirSync(dir, { recursive: true });
    const cmdPath = path.join(dir, '一键开考.cmd');
    fs.writeFileSync(cmdPath, examPackage.buildCmdScript(), 'ascii');
    const result = spawnSync('cmd.exe', ['/d', '/s', '/c', `""${cmdPath}""`], {
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
      windowsVerbatimArguments: true,
      input: '\r\n'
    });
    expectStatus(result, 2);
    expect(result.stdout).toContain('start-exam.ps1 was not found in this folder.');
    expect(result.stdout).toContain('extract all files from the exam package zip');
  } finally {
    removeDir(root);
  }
});

test('start-exam.ps1 测试桩：版本矩阵、静默安装参数、错误分支与特殊路径引号', async () => {
  test.skip(process.platform !== 'win32', '仅在 Windows 验证一键开考脚本');
  const root = createTempDataDir();
  try {
    const packageDir = path.join(root, "考场 包 & ' # ! %");
    writePackageDir(packageDir, {
      examName: 'Windows 一键开考考试',
      examUrl: 'https://windows.example.com/',
      notes: '',
      timeWindow: null
    });

    const fakeInstalledExe = 'C:\\Program Files\\创新队考试系统\\ChuangxinExamSystem.exe';

    // 已安装同版本：跳过安装，直接启动
    let result = runBootstrap(packageDir, [
      '-TestInstalledVersion',
      '2.4.0',
      '-TestInstalledExe',
      fakeInstalledExe
    ]);
    expectStatus(result, 0);
    expect(result.log).toContain('ACTION: LAUNCH');
    expect(result.log).not.toContain('ACTION: INSTALL');
    expect(result.log).toMatch(/--exam-package "[^"\r\n]*考场 包 & ' # ! %"/);

    // 未安装：/S /allusers 全新安装
    result = runBootstrap(packageDir, ['-TestInstalledExe', fakeInstalledExe]);
    expectStatus(result, 0);
    expect(result.log).toContain('ACTION: INSTALL');
    expect(result.log).toContain(`ARGS: /S /allusers SCOPE: allusers`);
    expect(result.log).toContain('ACTION: LAUNCH');

    // 已安装 2.3.0：沿用安装范围与目录，/D= 位于末尾
    result = runBootstrap(packageDir, [
      '-TestInstalledVersion',
      '2.3.0',
      '-TestInstalledExe',
      fakeInstalledExe
    ]);
    expectStatus(result, 0);
    expect(result.log).toContain(
      'ARGS: /S /allusers /D=C:\\Program Files\\创新队考试系统 SCOPE: allusers'
    );
    expect(result.log).toContain('ACTION: LAUNCH');

    // 已安装预发布版 2.4.0-dev.1：视为低于正式版，触发升级
    result = runBootstrap(packageDir, [
      '-TestInstalledVersion',
      '2.4.0-dev.1',
      '-TestInstalledExe',
      fakeInstalledExe
    ]);
    expectStatus(result, 0);
    expect(result.log).toContain('ACTION: INSTALL');
    expect(result.log).toContain('/D=C:\\Program Files\\创新队考试系统');

    // 已安装更高版本 2.5.0：跳过安装、不降级
    result = runBootstrap(packageDir, [
      '-TestInstalledVersion',
      '2.5.0',
      '-TestInstalledExe',
      fakeInstalledExe
    ]);
    expectStatus(result, 0);
    expect(result.log).not.toContain('ACTION: INSTALL');
    expect(result.log).toContain('ACTION: LAUNCH');

    // 已安装版本无法解析
    result = runBootstrap(packageDir, ['-TestInstalledVersion', 'INVALID']);
    expectStatus(result, 5);
    expect(result.log + result.stderr).toContain('无法识别已安装的客户端版本，请联系管理员。');
    expect(result.log).not.toContain('ACTION: INSTALL');

    // 旧版本客户端正在运行：不强制结束、不安装
    result = runBootstrap(packageDir, [
      '-TestInstalledVersion',
      '2.3.0',
      '-TestInstalledExe',
      fakeInstalledExe,
      '-TestRunning'
    ]);
    expectStatus(result, 6);
    expect(result.log + result.stderr).toContain('检测到旧版创新队考试系统正在运行');
    expect(result.log).not.toContain('ACTION: INSTALL');

    // 旧版本安装失败
    result = runBootstrap(packageDir, [
      '-TestInstalledVersion',
      '2.3.0',
      '-TestInstalledExe',
      fakeInstalledExe,
      '-TestInstallResult',
      'fail',
      '-TestInstallExitCode',
      '1603'
    ]);
    expectStatus(result, 7);
    expect(result.log + result.stderr).toContain('安装或升级创新队考试系统失败（退出码 1603）');

    // 安装结果校验失败
    result = runBootstrap(packageDir, ['-TestInstallResult', 'verify-fail']);
    expectStatus(result, 8);
    expect(result.log + result.stderr).toContain('安装结果校验失败，请检查安全软件或联系管理员。');

    // 启动客户端失败
    result = runBootstrap(packageDir, [
      '-TestInstalledVersion',
      '2.4.0',
      '-TestInstalledExe',
      fakeInstalledExe,
      '-TestLaunchFail'
    ]);
    expectStatus(result, 9);
    expect(result.log + result.stderr).toContain('无法启动创新队考试系统，请检查安装目录或联系管理员。');

    // UAC 被拒绝/取消
    result = runBootstrap(packageDir, [
      '-TestInstalledVersion',
      '2.4.0',
      '-TestInstalledExe',
      fakeInstalledExe,
      '-TestElevationDenied'
    ]);
    expectStatus(result, 3);
    expect(result.log + result.stderr).toContain('需要管理员权限才能安装并进入考试，已取消。');

    // 包内容损坏：提权/安装前失败
    const damagedDir = path.join(root, '损坏考试包');
    writePackageDir(damagedDir, {
      examName: '损坏考试',
      examUrl: 'https://damaged.example.com/'
    });
    const readmePath = path.join(damagedDir, 'README.txt');
    fs.appendFileSync(readmePath, 'tampered', 'utf8');
    result = runBootstrap(damagedDir, [
      '-TestInstalledVersion',
      '2.4.0',
      '-TestInstalledExe',
      fakeInstalledExe
    ]);
    expectStatus(result, 2);
    expect(result.log + result.stderr).toContain('考试包文件不完整或已损坏，请联系组织者重新获取考试包。');
    expect(result.log).not.toContain('ACTION: INSTALL');
    expect(result.log).not.toContain('ACTION: LAUNCH');

    // 引导脚本与安装包被篡改时同样在安装/导入前失败
    const tamperCases = [
      {
        name: '篡改引导脚本',
        mutate: (dir) => fs.appendFileSync(path.join(dir, 'start-exam.ps1'), '\r\n# tampered\r\n', 'utf8')
      },
      {
        name: '篡改安装包',
        mutate: (dir) => {
          const file = path.join(dir, 'installer', 'ChuangxinExamSystem-Setup-2.4.0.exe');
          const buffer = fs.readFileSync(file);
          buffer[buffer.length - 1] = buffer[buffer.length - 1] ^ 0xff;
          fs.writeFileSync(file, buffer);
        }
      }
    ];
    for (const item of tamperCases) {
      const tamperedDir = path.join(root, item.name);
      writePackageDir(tamperedDir, {
        examName: '篡改考试',
        examUrl: 'https://tamper.example.com/'
      });
      item.mutate(tamperedDir);
      result = runBootstrap(tamperedDir, [
        '-TestInstalledVersion',
        '2.4.0',
        '-TestInstalledExe',
        fakeInstalledExe
      ]);
      expectStatus(result, 2);
      expect(result.log + result.stderr).toContain('考试包文件不完整或已损坏，请联系组织者重新获取考试包。');
      expect(result.log).not.toContain('ACTION: INSTALL');
      expect(result.log).not.toContain('ACTION: LAUNCH');
    }
  } finally {
    removeDir(root);
  }
});

test('start-exam.ps1 测试桩：并发互斥量阻止重复执行', async () => {
  test.skip(process.platform !== 'win32', '仅在 Windows 验证一键开考脚本');
  const root = createTempDataDir();
  let holder = null;
  try {
    const packageDir = path.join(root, '并发考试包');
    writePackageDir(packageDir, {
      examName: '并发考试',
      examUrl: 'https://concurrent.example.com/'
    });
    const fakeInstalledExe = 'C:\\Program Files\\创新队考试系统\\ChuangxinExamSystem.exe';

    holder = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$m = New-Object System.Threading.Mutex($false, 'Local\\CxDExamPackageBootstrap'); if ($m.WaitOne(0)) { [Console]::Out.WriteLine('LOCKED'); Start-Sleep -Seconds 20 }"
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    );

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('等待互斥量占用超时')), 15000);
      let buffer = '';
      holder.stdout.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        if (buffer.includes('LOCKED')) {
          clearTimeout(timer);
          resolve();
        }
      });
      holder.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const result = runBootstrap(packageDir, [
      '-TestInstalledVersion',
      '2.4.0',
      '-TestInstalledExe',
      fakeInstalledExe
    ]);
    expectStatus(result, 4);
    expect(result.log + result.stderr).toContain('考试包正在处理中，请稍候…');
    expect(result.log).not.toContain('ACTION: LAUNCH');
  } finally {
    if (holder) {
      try {
        holder.kill();
      } catch (err) {
        // 忽略清理失败
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    removeDir(root);
  }
});
