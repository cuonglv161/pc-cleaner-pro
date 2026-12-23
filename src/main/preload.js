'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const VALID_PROGRESS_CHANNELS = new Set([
  'clean:progress',
  'disk:progress',
  'duplicates:progress',
  'updates:progress'
]);

contextBridge.exposeInMainWorld('pcCleaner', {
  // System & Window
  getSystemInfo: () => ipcRenderer.invoke('system:info'),
  relaunchAsAdmin: () => ipcRenderer.invoke('system:elevate'),
  pickFolder: (defaultPath) => ipcRenderer.invoke('dialog:pickFolder', defaultPath),
  openInExplorer: (targetPath) => ipcRenderer.invoke('shell:showItem', targetPath),
  openWindowsUpdate: () => ipcRenderer.invoke('shell:openWindowsUpdate'),

  // Safe Cleaner
  scanJunk: () => ipcRenderer.invoke('clean:scan'),
  cleanJunk: (ruleIds, options) => ipcRenderer.invoke('clean:run', { ruleIds, options }),

  // Disk Analyzer
  getDrives: () => ipcRenderer.invoke('disk:drives'),
  analyzeDisk: (targetPath, options) => ipcRenderer.invoke('disk:analyze', { targetPath, options }),
  cancelDiskScan: () => ipcRenderer.invoke('disk:cancel'),
  quarantinePaths: (entries, meta) => ipcRenderer.invoke('quarantine:add', { entries, meta }),

  // Duplicate Finder
  findDuplicates: (targetPath, options) => ipcRenderer.invoke('duplicates:scan', { targetPath, options }),
  cancelDuplicates: () => ipcRenderer.invoke('duplicates:cancel'),

  // Clean Uninstaller
  listInstalledApps: () => ipcRenderer.invoke('uninstall:list'),
  runUninstall: (app) => ipcRenderer.invoke('uninstall:run', app),
  scanLeftovers: (app) => ipcRenderer.invoke('uninstall:leftovers', app),

  // Registry Cleaner
  scanRegistry: () => ipcRenderer.invoke('registry:scan'),
  cleanRegistry: (entries) => ipcRenderer.invoke('registry:clean', entries),
  listRegistryBackups: () => ipcRenderer.invoke('registry:backups'),
  restoreRegistryBackup: (backupId) => ipcRenderer.invoke('registry:restore', backupId),

  // Software & Driver Updates
  scanUpdates: () => ipcRenderer.invoke('updates:scan'),
  updateSoftware: (packageId) => ipcRenderer.invoke('updates:install', packageId),

  // Startup Manager
  listStartup: () => ipcRenderer.invoke('startup:list'),
  toggleStartup: (item, enable) => ipcRenderer.invoke('startup:toggle', { item, enable }),

  // History & 7-Day Quarantine
  getHistory: () => ipcRenderer.invoke('history:list'),
  getQuarantineStats: () => ipcRenderer.invoke('history:stats'),
  restoreSession: (sessionId) => ipcRenderer.invoke('history:restoreSession', sessionId),
  restoreItem: (sessionId, itemId) => ipcRenderer.invoke('history:restoreItem', { sessionId, itemId }),
  purgeSession: (sessionId) => ipcRenderer.invoke('history:purgeSession', sessionId),
  purgeAllQuarantine: () => ipcRenderer.invoke('history:purgeAll'),

  // Settings & Scheduler
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),
  getScheduleStatus: () => ipcRenderer.invoke('schedule:status'),

  // Progress Events
  onProgress: (channel, callback) => {
    if (!VALID_PROGRESS_CHANNELS.has(channel) || typeof callback !== 'function') {
      return () => {};
    }
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  }
});
