'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('homeAPI', {
  getState: () => ipcRenderer.invoke('home:get-state'),
  createExam: (payload) => ipcRenderer.invoke('home:create-exam', payload),
  updateExam: (id, payload) => ipcRenderer.invoke('home:update-exam', id, payload),
  deleteExam: (id) => ipcRenderer.invoke('home:delete-exam', id),
  startExam: (id) => ipcRenderer.invoke('home:start-exam', id),
  runPreflight: (id) => ipcRenderer.invoke('home:run-preflight', id),
  runPracticeCheck: (id) => ipcRenderer.invoke('home:run-practice-check', id),
  startPractice: (id) => ipcRenderer.invoke('home:start-practice', id),
  getPracticeState: () => ipcRenderer.invoke('home:get-practice-state'),
  clearPracticeData: () => ipcRenderer.invoke('home:clear-practice-data'),
  setTheme: (theme) => ipcRenderer.invoke('home:set-theme', theme),
  setCloseBehavior: (value) => ipcRenderer.invoke('home:set-close-behavior', value),
  setUiScale: (scale) => ipcRenderer.invoke('home:set-ui-scale', scale),
  setUpdateCheckMode: (mode) => ipcRenderer.invoke('home:set-update-check-mode', mode),
  setNotification: (key, value) => ipcRenderer.invoke('home:set-notification', key, value),
  setTrayAction: (value) => ipcRenderer.invoke('home:set-tray-action', value),
  setLaunchOnBoot: (value) => ipcRenderer.invoke('home:set-launch-on-boot', value),
  setStartMinimized: (value) => ipcRenderer.invoke('home:set-start-minimized', value),
  setRememberWindow: (value) => ipcRenderer.invoke('home:set-remember-window', value),
  setExamSort: (value) => ipcRenderer.invoke('home:set-exam-sort', value),
  setExamView: (value) => ipcRenderer.invoke('home:set-exam-view', value),
  setExamOrder: (ids) => ipcRenderer.invoke('home:set-exam-order', ids),
  setLastView: (view) => ipcRenderer.invoke('home:set-last-view', view),
  setAccentColor: (value) => ipcRenderer.invoke('home:set-accent-color', value),
  setCompactMode: (value) => ipcRenderer.invoke('home:set-compact-mode', value),
  setHighContrast: (value) => ipcRenderer.invoke('home:set-high-contrast', value),
  setStartMaximized: (value) => ipcRenderer.invoke('home:set-start-maximized', value),
  setSkipExamConfirm: (value) => ipcRenderer.invoke('home:set-skip-exam-confirm', value),
  setExitExamAction: (value) => ipcRenderer.invoke('home:set-exit-exam-action', value),
  setAutoDownloadUpdate: (value) => ipcRenderer.invoke('home:set-auto-download-update', value),
  setAutoInstallOnQuit: (value) => ipcRenderer.invoke('home:set-auto-install-on-quit', value),
  setAutoBackup: (value) => ipcRenderer.invoke('home:set-auto-backup', value),
  setBackupLimit: (value) => ipcRenderer.invoke('home:set-backup-limit', value),
  setExamFavorite: (id, value) => ipcRenderer.invoke('home:set-exam-favorite', id, value),
  setPatrolEnabled: (value) => ipcRenderer.invoke('home:set-patrol-enabled', value),
  setKeyboardLockEnabled: (value) => ipcRenderer.invoke('home:set-keyboard-lock-enabled', value),
  checkUrl: (url) => ipcRenderer.invoke('home:check-url', url),
  importExamsCsv: () => ipcRenderer.invoke('home:import-exams-csv'),
  createExamShortcut: (id) => ipcRenderer.invoke('home:create-exam-shortcut', id),
  listAuditLogs: (limit) => ipcRenderer.invoke('home:list-audit-logs', limit),
  listRuntimeLogs: (limit, category) => ipcRenderer.invoke('home:list-runtime-logs', limit, category),
  exportDiagnostics: () => ipcRenderer.invoke('home:export-diagnostics'),
  generateDiagnosticBundle: (payload) => ipcRenderer.invoke('home:generate-diagnostic-bundle', payload),
  cancelDiagnosticBundle: () => ipcRenderer.invoke('home:cancel-diagnostic-bundle'),
  showItemInFolder: (filePath) => ipcRenderer.invoke('home:show-item-in-folder', filePath),
  setDiagnosticModalVisible: (visible) => ipcRenderer.invoke('home:set-diagnostic-modal-visible', visible),
  resetSettings: () => ipcRenderer.invoke('home:reset-settings'),
  exportProfile: () => ipcRenderer.invoke('home:export-profile'),
  importProfile: () => ipcRenderer.invoke('home:import-profile'),
  exportExamPackage: (payload) => ipcRenderer.invoke('home:export-exam-package', payload),
  cancelExamPackageExport: () => ipcRenderer.invoke('home:cancel-exam-package-export'),
  listBackups: () => ipcRenderer.invoke('home:list-backups'),
  restoreBackup: (name) => ipcRenderer.invoke('home:restore-backup', name),
  exportExam: (id) => ipcRenderer.invoke('home:export-exam', id),
  importExam: () => ipcRenderer.invoke('home:import-exam'),
  checkForUpdates: () => ipcRenderer.invoke('home:check-updates'),
  openAbout: () => ipcRenderer.invoke('home:about'),
  onNavigate: (cb) => {
    const l = (_e, view) => cb(view);
    ipcRenderer.on('home:navigate', l);
    return () => ipcRenderer.removeListener('home:navigate', l);
  },
  onImportResult: (cb) => {
    const l = (_e, payload) => cb(payload);
    ipcRenderer.on('home:import-result', l);
    return () => ipcRenderer.removeListener('home:import-result', l);
  },
  onUpdateAvailable: (cb) => {
    const l = (_e, payload) => cb(payload);
    ipcRenderer.on('home:update-available', l);
    return () => ipcRenderer.removeListener('home:update-available', l);
  },
  onThemeAppearance: (cb) => {
    const l = (_e, payload) => cb(payload);
    ipcRenderer.on('home:theme-appearance', l);
    return () => ipcRenderer.removeListener('home:theme-appearance', l);
  },
  onRefreshState: (cb) => {
    const l = () => cb();
    ipcRenderer.on('home:refresh-state', l);
    return () => ipcRenderer.removeListener('home:refresh-state', l);
  },
  onExamPackageProgress: (cb) => {
    const l = (_e, payload) => cb(payload);
    ipcRenderer.on('home:exam-package-progress', l);
    return () => ipcRenderer.removeListener('home:exam-package-progress', l);
  },
  onDiagnosticBundleProgress: (cb) => {
    const l = (_e, payload) => cb(payload);
    ipcRenderer.on('home:diagnostic-bundle-progress', l);
    return () => ipcRenderer.removeListener('home:diagnostic-bundle-progress', l);
  },
  onOpenDiagnosticBundle: (cb) => {
    const l = (_e, payload) => cb(payload);
    ipcRenderer.on('home:open-diagnostic-bundle', l);
    return () => ipcRenderer.removeListener('home:open-diagnostic-bundle', l);
  },
  onOpenPracticeSummary: (cb) => {
    const l = (_e, payload) => cb(payload);
    ipcRenderer.on('home:open-practice-summary', l);
    return () => ipcRenderer.removeListener('home:open-practice-summary', l);
  },
  onPracticeNotice: (cb) => {
    const l = (_e, payload) => cb(payload);
    ipcRenderer.on('home:practice-notice', l);
    return () => ipcRenderer.removeListener('home:practice-notice', l);
  },
  onDiagnosticNotice: (cb) => {
    const l = (_e, payload) => cb(payload);
    ipcRenderer.on('home:diagnostic-notice', l);
    return () => ipcRenderer.removeListener('home:diagnostic-notice', l);
  },
  onClearDiagnosticNotice: (cb) => {
    const l = () => cb();
    ipcRenderer.on('home:clear-diagnostic-notice', l);
    return () => ipcRenderer.removeListener('home:clear-diagnostic-notice', l);
  }
});
