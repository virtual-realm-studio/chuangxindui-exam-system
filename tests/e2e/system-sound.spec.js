'use strict';

const { test, expect } = require('@playwright/test');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const { createSystemSound, WINDOWS_BEEP_ARGS } = require('../../system-sound');
const {
  ROOT,
  createTempDataDir,
  removeDir,
  launchApp,
  closeApp,
  windowStates,
  startExam,
  startLocalServer,
  pushMessageResponses
} = require('./helpers/app');

function createFakeChild() {
  const child = new EventEmitter();
  child.killed = false;
  child.unreffed = false;
  child.kill = () => {
    child.killed = true;
  };
  child.unref = () => {
    child.unreffed = true;
  };
  return child;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test.describe('提示音播放实现', () => {
  test('Windows 平台由独立子进程异步播放系统提示音，不直接调用 shell.beep', () => {
    const spawned = [];
    const beepCalls = [];
    const sound = createSystemSound({
      platform: 'win32',
      spawn: (command, args, options) => {
        const child = createFakeChild();
        spawned.push({ command, args, options, child });
        return child;
      },
      beep: () => beepCalls.push(1)
    });

    expect(sound.play()).toBe(true);
    expect(beepCalls).toHaveLength(0);
    expect(spawned).toHaveLength(1);
    expect(spawned[0].command).toBe('powershell.exe');
    expect(spawned[0].args).toEqual(WINDOWS_BEEP_ARGS);
    expect(spawned[0].args.join(' ')).toContain('[System.Media.SystemSounds]::Beep.Play()');
    expect(spawned[0].options).toMatchObject({ windowsHide: true, stdio: 'ignore' });
    expect(spawned[0].child.unreffed).toBe(true);
  });

  test('非 Windows 平台沿用 Electron 蜂鸣', () => {
    const beepCalls = [];
    const sound = createSystemSound({
      platform: 'linux',
      spawn: () => {
        throw new Error('不应启动子进程');
      },
      beep: () => beepCalls.push(1)
    });

    expect(sound.play()).toBe(true);
    expect(beepCalls).toHaveLength(1);
  });

  test('子进程启动抛错不向调用方抛出', () => {
    const sound = createSystemSound({
      platform: 'win32',
      spawn: () => {
        throw new Error('spawn failed');
      },
      beep: () => {}
    });

    expect(() => sound.play()).not.toThrow();
    expect(sound.play()).toBe(false);
  });

  test('子进程异常事件被吞掉，不影响主进程', () => {
    const child = createFakeChild();
    const sound = createSystemSound({
      platform: 'win32',
      spawn: () => child,
      beep: () => {}
    });

    expect(sound.play()).toBe(true);
    expect(() => child.emit('error', new Error('ENOENT'))).not.toThrow();
  });

  test('子进程挂起时超时强制结束', async () => {
    const child = createFakeChild();
    const sound = createSystemSound({
      platform: 'win32',
      spawn: () => child,
      killTimeoutMs: 20,
      beep: () => {}
    });

    expect(sound.play()).toBe(true);
    expect(child.killed).toBe(false);
    await wait(60);
    expect(child.killed).toBe(true);
  });

  test('子进程正常退出后取消超时结束', async () => {
    const child = createFakeChild();
    const sound = createSystemSound({
      platform: 'win32',
      spawn: () => child,
      killTimeoutMs: 20,
      beep: () => {}
    });

    expect(sound.play()).toBe(true);
    child.emit('exit', 0, null);
    await wait(60);
    expect(child.killed).toBe(false);
  });
});

test.describe('提示音触发路径回归', () => {
  let app;
  let page;
  let dataDir;
  let examServer;
  let updateServer;

  async function spySystemSound() {
    await app.evaluate((_, root) => {
      const mod = process.mainModule.require(root + '/system-sound.js');
      global.__systemSoundCalls = 0;
      mod.systemSound.play = function () {
        global.__systemSoundCalls += 1;
        return true;
      };
    }, ROOT);
  }

  function soundCallCount() {
    return app.evaluate(() => global.__systemSoundCalls || 0);
  }

  async function assertHomeHealthy() {
    await expect
      .poll(async () => {
        const states = await windowStates(app);
        return states.length === 1 && states[0].visible && states[0].url.includes('home.html');
      })
      .toBe(true);

    const crashed = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((win) => win.webContents.isCrashed())
    );
    expect(crashed).toBe(false);

    const state = await page.evaluate(() => ({
      textLength: document.body.innerText.trim().length,
      cards: document.querySelectorAll('.exam-card').length,
      background: getComputedStyle(document.body).backgroundColor,
      visibility: document.visibilityState
    }));
    expect(state.visibility).toBe('visible');
    expect(state.cards).toBeGreaterThan(0);
    expect(state.textLength).toBeGreaterThan(0);
    // 白屏时页面底色为纯白；正常主题底色不是纯白
    expect(state.background).not.toBe('rgb(255, 255, 255)');
  }

  test.beforeEach(async () => {
    examServer = await startLocalServer(
      '<!DOCTYPE html><html><head><meta charset="utf-8"><title>考试页面</title></head><body><p id="app">考试页面已加载</p></body></html>'
    );
  });

  test.afterEach(async () => {
    await closeApp(app);
    app = null;
    if (dataDir) {
      removeDir(dataDir);
      dataDir = null;
    }
    if (examServer) {
      await examServer.close();
      examServer = null;
    }
    if (updateServer) {
      await new Promise((resolve) => updateServer.close(resolve));
      updateServer = null;
    }
  });

  test('退出考试播放提示音后主界面正常显示不白屏', async () => {
    dataDir = createTempDataDir();
    fs.writeFileSync(
      path.join(dataDir, 'data.json'),
      JSON.stringify({
        version: 1,
        theme: 'light',
        closeBehavior: 'tray',
        exitExamAction: 'home',
        notifications: {
          hideToTray: true,
          examExit: true,
          silent: false,
          updateDoneSound: true,
          examExitSound: true
        },
        exams: [
          { id: 'exam-local', name: '本地考试', url: examServer.url, icon: '', createdAt: 1000 }
        ]
      }),
      'utf8'
    );

    const launched = await launchApp({ dataDir });
    app = launched.app;
    page = launched.page;
    await spySystemSound();

    const examPage = await startExam(page, app, '本地考试');
    await examPage.waitForLoadState('load');
    await page.waitForTimeout(500);

    // 关闭考试窗口，触发退出考试流程
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .filter((win) => !win.webContents.getURL().startsWith('file://'))
        .forEach((win) => win.close());
    });

    await expect.poll(soundCallCount, { timeout: 20000 }).toBe(1);
    await assertHomeHealthy();
  });

  test('更新下载完成播放提示音后主界面正常显示不白屏', async () => {
    const payload = Buffer.from('dummy-installer-payload-'.repeat(2048));
    const sha512 = crypto.createHash('sha512').update(payload).digest('base64');
    const latestYml = [
      'version: 2.3.1',
      'files:',
      '  - url: fake-2.3.1.exe',
      `    sha512: ${sha512}`,
      `    size: ${payload.length}`,
      'path: fake-2.3.1.exe',
      `sha512: ${sha512}`,
      "releaseDate: '2026-12-19T00:00:00.000Z'",
      ''
    ].join('\n');

    updateServer = http.createServer((req, res) => {
      if (req.url === '/config') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '2.3.1', notes: 'test update' }));
        return;
      }
      if (req.url.startsWith('/update/latest')) {
        res.writeHead(200, { 'Content-Type': 'text/yaml' });
        res.end(latestYml);
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise((resolve) => updateServer.listen(0, '127.0.0.1', resolve));
    const updateBase = `http://127.0.0.1:${updateServer.address().port}`;

    dataDir = createTempDataDir();
    fs.writeFileSync(
      path.join(dataDir, 'data.json'),
      JSON.stringify({
        version: 1,
        theme: 'light',
        closeBehavior: 'tray',
        updateCheckMode: 'auto',
        autoDownloadUpdate: true,
        exitExamAction: 'home',
        notifications: {
          hideToTray: true,
          examExit: true,
          silent: false,
          updateDoneSound: true,
          examExitSound: true
        },
        exams: [
          { id: 'exam-local', name: '本地考试', url: examServer.url, icon: '', createdAt: 1000 }
        ]
      }),
      'utf8'
    );

    const launched = await launchApp({
      dataDir,
      env: { EXAM_UPDATE_FORCE_DEV: '1', EXAM_UPDATE_SERVER: updateBase }
    });
    app = launched.app;
    page = launched.page;
    await spySystemSound();

    // Linux 上没有 AppImage 环境，electron-updater 无法真实下载；直接模拟下载完成
    await app.evaluate((_, root) => {
      const mod = process.mainModule.require(root + '/node_modules/electron-updater');
      mod.autoUpdater.downloadUpdate = async () => {
        mod.autoUpdater.emit('download-progress', {
          percent: 100,
          transferred: 1,
          total: 1,
          bytesPerSecond: 1
        });
        return [];
      };
    }, ROOT);

    // 第一次确认框选择「立即更新」，下载完成后的重启确认框选择「稍后」
    await pushMessageResponses(app, [0, 1]);
    const result = await page.evaluate(() => window.homeAPI.checkForUpdates());
    expect(result.status).toBe('available');

    await expect.poll(soundCallCount, { timeout: 30000 }).toBe(1);
    await assertHomeHealthy();
  });
});
