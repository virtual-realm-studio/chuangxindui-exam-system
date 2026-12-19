'use strict';

const { app, Menu, Tray, Notification } = require('electron');
const path = require('path');

const APP_NAME = '创新队考试系统';
const ICON_PATH = path.join(__dirname, 'favicon.ico');

const MENU_OPEN_APP = '打开应用';
const MENU_SETTINGS = '设置';
const MENU_QUIT = '退出并关闭';
const MENU_FOCUS_EXAM = '返回考试';
const MENU_EMERGENCY_EXIT = '组织者应急退出';
const MENU_FOCUS_PRACTICE = '返回彩排';
const MENU_END_PRACTICE = '结束彩排';

// 创建托盘并返回控制句柄；图标创建失败直接抛给调用方处理
function createTray(handlers) {
  const callbacks = handlers && typeof handlers === 'object' ? handlers : {};

  let tray = null;
  let mode = 'normal';
  let destroyed = false;
  let currentNotification = null;

  // 回调由主进程注入，缺省或异常都不影响托盘自身可用
  function invoke(name) {
    const fn = callbacks[name];
    if (typeof fn !== 'function') {
      return;
    }
    try {
      fn();
    } catch (err) {
      console.warn('[tray] 回调执行失败(' + name + ')：', err && err.message ? err.message : err);
    }
  }

  function closeNotification() {
    const notification = currentNotification;
    currentNotification = null;
    if (!notification) {
      return;
    }
    try {
      notification.close();
    } catch (err) {
      // 通知可能已被系统关闭
    }
  }

  // 考试 / 彩排中不提供普通退出入口；普通态保留原有菜单
  function buildMenu() {
    if (!tray || destroyed) {
      return;
    }

    let template;
    if (mode === 'exam') {
      template = [
        { label: MENU_FOCUS_EXAM, click: () => invoke('focusExam') },
        { type: 'separator' },
        { label: MENU_EMERGENCY_EXIT, click: () => invoke('emergencyExit') }
      ];
    } else if (mode === 'practice') {
      template = [
        { label: MENU_FOCUS_PRACTICE, click: () => invoke('focusPractice') },
        { type: 'separator' },
        { label: MENU_END_PRACTICE, click: () => invoke('endPractice') }
      ];
    } else {
      template = [
        { label: MENU_OPEN_APP, click: () => invoke('openApp') },
        { label: MENU_SETTINGS, click: () => invoke('openSettings') },
        { type: 'separator' },
        { label: MENU_QUIT, click: () => invoke('quitApp') }
      ];
    }

    tray.setContextMenu(Menu.buildFromTemplate(template));
  }

  tray = new Tray(ICON_PATH);
  tray.setToolTip(`${APP_NAME} v${app.getVersion()}`);

  // 托盘点击：考试中返回考试，彩排中返回彩排；否则按设置执行打开主界面 / 打开设置 / 无动作
  function handleActivate() {
    if (destroyed) {
      return;
    }
    if (mode === 'exam') {
      invoke('focusExam');
      return;
    }
    if (mode === 'practice') {
      invoke('focusPractice');
      return;
    }

    let action = 'openApp';
    try {
      if (typeof callbacks.getClickAction === 'function') {
        action = String(callbacks.getClickAction() || 'openApp');
      }
    } catch (err) {
      console.warn('[tray] 读取点击动作失败：', err && err.message ? err.message : err);
    }

    if (action === 'none') {
      return;
    }
    if (action === 'openSettings') {
      invoke('openSettings');
      return;
    }
    invoke('openApp');
  }

  tray.on('click', handleActivate);
  tray.on('double-click', handleActivate);

  buildMenu();

  function setMode(nextMode) {
    if (destroyed) {
      return;
    }
    if (nextMode === mode) {
      return;
    }
    mode = nextMode;
    buildMenu();
  }

  // 重建菜单并记录状态；重复设置同一状态不做无谓重建
  function setExamMode(flag) {
    if (flag) {
      setMode('exam');
      return;
    }
    if (mode === 'exam') {
      setMode('normal');
    }
  }

  function setPracticeMode(flag) {
    if (flag) {
      setMode('practice');
      return;
    }
    if (mode === 'practice') {
      setMode('normal');
    }
  }

  function notify(body) {
    if (destroyed || !Notification.isSupported()) {
      return;
    }

    // 同一时间只保留一条通知，先关旧再发新
    closeNotification();

    // 通知静音：保留气泡但禁用系统提示音
    let silent = false;
    try {
      if (typeof callbacks.getNotifySilent === 'function') {
        silent = Boolean(callbacks.getNotifySilent());
      }
    } catch (err) {
      console.warn('[tray] 读取通知静音设置失败：', err && err.message ? err.message : err);
    }

    let notification;
    try {
      notification = new Notification({
        title: APP_NAME,
        body: String(body || ''),
        icon: ICON_PATH,
        silent
      });
    } catch (err) {
      console.warn('[tray] 创建通知失败：', err && err.message ? err.message : err);
      return;
    }

    currentNotification = notification;

    notification.on('click', () => {
      invoke('openApp');
    });
    notification.on('close', () => {
      if (currentNotification === notification) {
        currentNotification = null;
      }
    });

    try {
      notification.show();
    } catch (err) {
      console.warn('[tray] 显示通知失败：', err && err.message ? err.message : err);
    }
  }

  function destroy() {
    if (destroyed) {
      return;
    }
    destroyed = true;
    closeNotification();

    const target = tray;
    tray = null;
    if (target) {
      try {
        target.destroy();
      } catch (err) {
        console.warn('[tray] 销毁托盘失败：', err && err.message ? err.message : err);
      }
    }
  }

  return { setExamMode, setPracticeMode, notify, destroy, activate: handleActivate };
}

module.exports = { createTray };
