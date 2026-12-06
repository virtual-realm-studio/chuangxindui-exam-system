'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('homeAPI', {
  getState: () => ipcRenderer.invoke('home:get-state'),
  createExam: (payload) => ipcRenderer.invoke('home:create-exam', payload),
  updateExam: (id, payload) => ipcRenderer.invoke('home:update-exam', id, payload),
  deleteExam: (id) => ipcRenderer.invoke('home:delete-exam', id),
  startExam: (id) => ipcRenderer.invoke('home:start-exam', id),
  setTheme: (theme) => ipcRenderer.invoke('home:set-theme', theme),
  setCloseBehavior: (value) => ipcRenderer.invoke('home:set-close-behavior', value),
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
  }
});
