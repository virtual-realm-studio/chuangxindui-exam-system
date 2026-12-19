'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { _electron: electron } = require('playwright-core');

const ROOT = path.resolve(__dirname, '..', '..', '..');

function createTempDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cxdkh-e2e-'));
}

function removeDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    // 清理失败不影响断言结果
  }
}

function readData(dataDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir, 'data.json'), 'utf8'));
  } catch (err) {
    return null;
  }
}

function writeConfigFile(filePath, exam) {
  const payload = {
    format: 'cxdkh',
    version: 1,
    app: '创新队考试系统',
    exportedAt: new Date().toISOString(),
    exam
  };
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
  return filePath;
}

// 启动应用并接管所有原生对话框，避免 CI 上出现阻塞式弹窗
async function launchApp(options = {}) {
  const dataDir = options.dataDir || createTempDataDir();
  const env = {
    ...process.env,
    EXAM_E2E: '1',
    EXAM_ALLOW_REMOTE_DEBUG: '1',
    EXAM_DATA_DIR: dataDir,
    EXAM_SHORTCUT_DIR: path.join(dataDir, 'desktop'),
    ...(options.env || {})
  };
  delete env.EXAM_FORCE_ELEVATION;
  delete env.EXAM_SIMULATE_ELEVATION_FAIL;
  delete env.ELECTRON_RUN_AS_NODE;

  const app = await electron.launch({
    args: [ROOT, ...(options.args || [])],
    cwd: ROOT,
    env,
    timeout: 60 * 1000
  });

  // 尽早接管原生对话框，避免冷启动错误提示先于测试桩弹出而阻塞
  await stubDialogs(app);
  if (Array.isArray(options.messageResponses) && options.messageResponses.length) {
    await pushMessageResponses(app, options.messageResponses);
  }

  let page = await app.firstWindow();
  // 冷启动自动重开考试时主界面保持隐藏，firstWindow 可能先返回考试窗口，这里显式定位主界面
  if (!page.url().includes('home.html')) {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const home = app.windows().find((win) => {
        try {
          return win.url().includes('home.html');
        } catch (err) {
          return false;
        }
      });
      if (home) {
        page = home;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => document.querySelectorAll('.exam-card').length > 0);

  return { app, page, dataDir };
}

async function closeApp(app) {
  if (!app) {
    return;
  }
  // 优先走应用自身的正常退出路径（before-quit 会把 run-state 标记为 cleanExit），
  // 避免测试环境把正常关闭误判为异常退出。
  try {
    const child = app.process();
    const exited = new Promise((resolve) => {
      if (!child || child.exitCode !== null) {
        resolve();
        return;
      }
      child.once('exit', resolve);
      setTimeout(resolve, 4000);
    });
    await Promise.race([
      app.evaluate(({ app: electronApp }) => {
        electronApp.quit();
      }).catch(() => {}),
      new Promise((resolve) => setTimeout(resolve, 1500))
    ]);
    await exited;
  } catch (err) {
    // 应用已退出时忽略
  }
  let timer = null;
  try {
    // 关闭可能因原生弹窗挂起，超时后强制结束进程，避免拖垮整个用例
    await Promise.race([
      app.close(),
      new Promise((resolve) => {
        timer = setTimeout(resolve, 20 * 1000);
      })
    ]);
  } catch (err) {
    // 应用已退出时忽略
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }

  try {
    const child = app.process();
    if (child && child.exitCode === null) {
      child.kill();
    }
  } catch (err) {
    // 进程已回收时忽略
  }
}

// 在主进程内替换 dialog 实现，记录弹窗内容并按队列返回选择
async function stubDialogs(app) {
  await app.evaluate(({ dialog }) => {
    global.__e2eDialogs = [];
    global.__e2eMessageResponses = [];
    global.__e2eSavePath = '';
    global.__e2eOpenPath = '';

    const pickOptions = (args) => (args.length > 1 ? args[1] : args[0]);

    dialog.showMessageBox = async (...args) => {
      const options = pickOptions(args);
      global.__e2eDialogs.push(options);
      const next = global.__e2eMessageResponses.length ? global.__e2eMessageResponses.shift() : 0;
      return { response: next, checkboxChecked: false };
    };
    dialog.showMessageBoxSync = (options) => {
      global.__e2eDialogs.push(options);
      return 0;
    };
    dialog.showSaveDialog = async (...args) => {
      const options = pickOptions(args);
      global.__e2eDialogs.push(options);
      if (!global.__e2eSavePath) {
        return { canceled: true, filePath: '' };
      }
      return { canceled: false, filePath: global.__e2eSavePath };
    };
    dialog.showOpenDialog = async (...args) => {
      const options = pickOptions(args);
      global.__e2eDialogs.push(options);
      if (!global.__e2eOpenPath) {
        return { canceled: true, filePaths: [] };
      }
      return { canceled: false, filePaths: [global.__e2eOpenPath] };
    };
  });
}

async function setSavePath(app, filePath) {
  await app.evaluate((_, value) => {
    global.__e2eSavePath = value;
  }, filePath);
}

async function setOpenPath(app, filePath) {
  await app.evaluate((_, value) => {
    global.__e2eOpenPath = value;
  }, filePath);
}

async function pushMessageResponses(app, responses) {
  await app.evaluate((_, list) => {
    global.__e2eMessageResponses.push(...list);
  }, responses);
}

async function getDialogs(app) {
  return app.evaluate(() => global.__e2eDialogs.slice());
}

async function windowStates(app) {
  return app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .filter((win) => !win.isDestroyed())
      .map((win) => {
        const contents = win.webContents;
        const alive = contents && !contents.isDestroyed();
        return {
          url: alive ? contents.getURL() : '',
          title: win.getTitle(),
          visible: win.isVisible(),
          fullscreen: win.isFullScreen(),
          alwaysOnTop: win.isAlwaysOnTop(),
          bounds: win.getBounds(),
          devToolsOpened: alive ? contents.isDevToolsOpened() : false
        };
      })
  );
}

async function closeHomeWindow(app) {
  await app.evaluate(({ BrowserWindow }) => {
    const home = BrowserWindow.getAllWindows().find((win) =>
      win.webContents.getURL().includes('home.html')
    );
    if (home) {
      home.close();
    }
  });
}

// 在考试窗口上模拟一次按键事件，返回是否被 before-input-event 拦截
async function emitExamInput(app, input) {
  return app.evaluate(({ BrowserWindow }, payload) => {
    const exam = BrowserWindow.getAllWindows().find(
      (win) => !win.webContents.getURL().startsWith('file://')
    );
    if (!exam) {
      return { error: 'no-exam-window' };
    }

    if (payload.forceFocus !== undefined) {
      exam.isFocused = () => payload.forceFocus;
    }

    let prevented = false;
    exam.webContents.emit(
      'before-input-event',
      {
        preventDefault: () => {
          prevented = true;
        }
      },
      {
        type: 'keyDown',
        key: payload.key,
        code: payload.code || '',
        control: Boolean(payload.control),
        alt: Boolean(payload.alt),
        shift: Boolean(payload.shift),
        meta: Boolean(payload.meta)
      }
    );
    return { prevented };
  }, input);
}

// 组织者应急退出：发送 Ctrl+Alt+Shift+Q 并在确认框中选择「确认退出」
async function emergencyExitExam(app, options = {}) {
  const confirm = options.confirm !== false;
  if (confirm) {
    await pushMessageResponses(app, [0]);
  } else {
    await pushMessageResponses(app, [1]);
  }
  return emitExamInput(app, {
    key: 'q',
    code: 'KeyQ',
    control: true,
    alt: true,
    shift: true,
    forceFocus: options.forceFocus !== false
  });
}

// 点击进入考试并等待考试窗口出现
async function startExam(page, app, name) {
  await pushMessageResponses(app, [0]);
  const newWindow = app.waitForEvent('window', {
    predicate: (win) => !win.url().startsWith('file://'),
    timeout: 20 * 1000
  });
  await page
    .locator('.exam-card')
    .filter({ hasText: name })
    .first()
    .locator('[data-action="enter"]')
    .dispatchEvent('click');
  const examPage = await newWindow;
  // 等页面彻底加载完成，避免关闭窗口时中断加载导致主进程异常
  await examPage.waitForLoadState('load');
  return examPage;
}

// 获取一个刚释放的本地端口地址，用于稳定触发“连接被拒绝”而不落入浏览器禁用端口
async function getClosedPortUrl() {
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return `http://127.0.0.1:${port}/`;
}

function startLocalServer(html, options = {}) {
  let requests = 0;
  const delayMs = Number(options.delayMs) > 0 ? Number(options.delayMs) : 0;
  const server = http.createServer((_req, res) => {
    requests += 1;
    const respond = () => {
      if (res.writableEnded || res.destroyed) {
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    };
    if (delayMs > 0) {
      const timer = setTimeout(respond, delayMs);
      res.on('close', () => clearTimeout(timer));
    } else {
      respond();
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}/`,
        getRequests: () => requests,
        close: () => new Promise((done) => server.close(done))
      });
    });
  });
}

function examCard(page, name) {
  return page.locator('.exam-card').filter({ hasText: name }).first();
}

// 等待页面完成下一轮绘制，避免新建考试弹窗的延迟聚焦/全选回调抢走紧接的输入焦点
async function waitForAnimationFrames(page, frames = 2) {
  await page.evaluate((count) => new Promise((resolve) => {
    let remaining = Math.max(1, Number(count) || 1);
    const step = () => {
      remaining -= 1;
      if (remaining <= 0) {
        resolve();
      } else {
        window.requestAnimationFrame(step);
      }
    };
    window.requestAnimationFrame(step);
  }), frames);
}

module.exports = {
  ROOT,
  createTempDataDir,
  removeDir,
  readData,
  writeConfigFile,
  launchApp,
  closeApp,
  stubDialogs,
  setSavePath,
  setOpenPath,
  pushMessageResponses,
  getDialogs,
  windowStates,
  closeHomeWindow,
  emitExamInput,
  emergencyExitExam,
  startExam,
  startLocalServer,
  getClosedPortUrl,
  examCard,
  waitForAnimationFrames
};
