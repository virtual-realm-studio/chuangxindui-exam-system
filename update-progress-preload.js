const { contextBridge, ipcRenderer } = require('electron');

// 仅开放进度窗口需要的 5 个通道，不暴露 ipcRenderer 本体与任何 Node API
const CHANNEL_PROGRESS = 'update:progress';
const CHANNEL_STATE = 'update:state';
const CHANNEL_CANCEL = 'update:cancel';
const CHANNEL_RETRY = 'update:retry';
const CHANNEL_BACK = 'update:back';

// 订阅主进程推送：回调异常不外抛，避免渲染进程报错；返回取消订阅函数
function subscribe(channel, callback) {
  if (typeof callback !== 'function') {
    return function noop() {};
  }
  const listener = (_event, payload) => {
    try {
      callback(payload);
    } catch (err) {
      // 忽略回调内部异常
    }
  };
  ipcRenderer.on(channel, listener);
  return function unsubscribe() {
    ipcRenderer.removeListener(channel, listener);
  };
}

contextBridge.exposeInMainWorld('updateProgress', {
  onProgress: (callback) => subscribe(CHANNEL_PROGRESS, callback),
  onState: (callback) => subscribe(CHANNEL_STATE, callback),
  cancel: () => ipcRenderer.send(CHANNEL_CANCEL),
  retry: () => ipcRenderer.send(CHANNEL_RETRY),
  backToExam: () => ipcRenderer.send(CHANNEL_BACK)
});
