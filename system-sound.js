'use strict';

const { spawn } = require('child_process');

// Windows 上 shell.beep() 最终调用 Win32 MessageBeep(MB_OK)，会在主进程主线程同步执行。
// 提示音又恰好在下窗口关闭 / 恢复显示等关键时机触发：主线程一旦被同步播放阻塞
// （音频设备、默认提示音方案异常时可能阻塞数秒），窗口消息循环与合成随之停摆，
// 表现为整个应用白屏。
// 因此 Windows 改为在独立子进程中异步播放系统提示音，主进程只负责发起、不等待结果。
const WINDOWS_BEEP_ARGS = [
  '-NoProfile',
  '-NonInteractive',
  '-WindowStyle',
  'Hidden',
  '-Command',
  '[System.Media.SystemSounds]::Beep.Play()'
];

// 子进程兜底存活时间：正常几百毫秒内退出，异常挂起时强制结束，避免残留进程
const CHILD_KILL_TIMEOUT_MS = 10000;

// 生成提示音播放器；测试可注入 platform / spawn / beep
function createSystemSound(options) {
  const opts = options && typeof options === 'object' ? options : {};
  const platform = opts.platform || process.platform;
  const spawnImpl = typeof opts.spawn === 'function' ? opts.spawn : spawn;
  const killTimeoutMs = typeof opts.killTimeoutMs === 'number' ? opts.killTimeoutMs : CHILD_KILL_TIMEOUT_MS;
  // 非 Windows（开发环境 / Linux E2E）沿用 Electron 自带蜂鸣
  const fallbackBeep = typeof opts.beep === 'function'
    ? opts.beep
    : () => require('electron').shell.beep();

  function playWindows() {
    let child;
    try {
      child = spawnImpl('powershell.exe', WINDOWS_BEEP_ARGS, {
        windowsHide: true,
        stdio: 'ignore'
      });
    } catch (err) {
      console.warn('[system-sound] 启动提示音进程失败：', err && err.message ? err.message : err);
      return false;
    }
    if (!child) {
      return false;
    }

    let timer = setTimeout(() => {
      timer = null;
      try {
        child.kill();
      } catch (err) {
        // 子进程可能已退出
      }
    }, killTimeoutMs);
    if (timer && typeof timer.unref === 'function') {
      timer.unref();
    }

    if (typeof child.on === 'function') {
      child.on('error', (err) => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        console.warn('[system-sound] 播放提示音失败：', err && err.message ? err.message : err);
      });
    }
    if (typeof child.once === 'function') {
      child.once('exit', () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      });
    }
    // 不等待播放子进程结束，也不阻止应用退出
    if (typeof child.unref === 'function') {
      child.unref();
    }
    return true;
  }

  function play() {
    if (platform === 'win32') {
      return playWindows();
    }
    try {
      fallbackBeep();
      return true;
    } catch (err) {
      console.warn('[system-sound] 播放提示音失败：', err && err.message ? err.message : err);
      return false;
    }
  }

  return { play };
}

const systemSound = createSystemSound();

module.exports = { createSystemSound, systemSound, WINDOWS_BEEP_ARGS, CHILD_KILL_TIMEOUT_MS };
