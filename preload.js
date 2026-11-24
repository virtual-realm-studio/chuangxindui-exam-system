// 考试环境加固：捕获阶段拦截复制、粘贴、拖拽与右键菜单
const BLOCKED_EVENTS = [
  'contextmenu',
  'copy',
  'cut',
  'paste',
  'dragstart',
  'dragenter',
  'dragover',
  'drop'
];

for (const eventName of BLOCKED_EVENTS) {
  window.addEventListener(eventName, (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}
