'use strict';

const path = require('path');
const fs = require('fs');
const { app, BrowserWindow, ipcMain, dialog, shell, Tray, Menu, nativeImage } = require('electron');

const platform = require('../core/platform');
const settingsStore = require('../core/settings');
const quarantine = require('../core/quarantine');
const cleaner = require('../core/cleaner');
const diskAnalyzer = require('../core/diskAnalyzer');
const duplicates = require('../core/duplicates');
const uninstaller = require('../core/uninstaller');
const registryCleaner = require('../core/registryCleaner');
const updater = require('../core/updater');
const startup = require('../core/startup');
const scheduler = require('../core/scheduler');

const IS_SCHEDULED_MODE = process.argv.includes('--scheduled-clean');

let mainWindow = null;
let tray = null;
let isQuitting = false;

function buildAppIcon() {
  const icoPath = path.join(__dirname, '..', '..', 'assets', 'icon.ico');
  if (fs.existsSync(icoPath)) {
    return nativeImage.createFromPath(icoPath);
  }
  const svgPath = path.join(__dirname, '..', '..', 'assets', 'icon.svg');
  if (fs.existsSync(svgPath)) {
    const svg = fs.readFileSync(svgPath, 'utf8');
    const dataUrl = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
    return nativeImage.createFromDataURL(dataUrl);
  }
  return nativeImage.createEmpty();
}

function createTray() {
  if (tray) return;
  try {
    tray = new Tray(buildAppIcon());
    tray.setToolTip('PC Cleaner Pro');
    const menu = Menu.buildFromTemplate([
      {
        label: 'Mở PC Cleaner Pro',
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          } else {
            createWindow();
          }
        }
      },
      {
        label: 'Quét và dọn nhanh (An toàn)',
        click: async () => {
          const st = settingsStore.loadSettings();
          await cleaner.scanAll();
          await cleaner.cleanSelected(st.schedule.categories, { scheduled: true });
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('clean:progress', { done: true });
          }
        }
      },
      { type: 'separator' },
      {
        label: 'Thoát hoàn toàn',
        click: () => {
          isQuitting = true;
          app.quit();
        }
      }
    ]);
    tray.setContextMenu(menu);
    tray.on('double-click', () => {
      if (mainWindow) {
        mainWindow.show();
        mainWindow.focus();
      }
    });
  } catch (_) {}
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#F9FAFB',
    title: 'PC Cleaner Pro',
    icon: buildAppIcon(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // Block external navigation inside the app window
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
    }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.on('close', (event) => {
    const st = settingsStore.loadSettings();
    if (!isQuitting && st.minimizeToTray && tray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
}

function registerIpcHandlers() {
  // System & Dialogs
  ipcMain.handle('system:info', () => platform.getSystemInfo());

  ipcMain.handle('system:elevate', async () => {
    const res = await platform.relaunchAsAdmin(process.execPath, process.argv);
    if (res.ok) {
      isQuitting = true;
      setTimeout(() => app.quit(), 300);
    }
    return res;
  });

  ipcMain.handle('dialog:pickFolder', async (_event, defaultPath) => {
    const result = await dialog.showOpenDialog(mainWindow, {
      defaultPath: typeof defaultPath === 'string' && fs.existsSync(defaultPath) ? defaultPath : undefined,
      properties: ['openDirectory']
    });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('shell:showItem', async (_event, targetPath) => {
    if (typeof targetPath !== 'string' || !fs.existsSync(targetPath)) {
      return { ok: false };
    }
    shell.showItemInFolder(path.resolve(targetPath));
    return { ok: true };
  });

  ipcMain.handle('shell:openWindowsUpdate', async () => {
    await shell.openExternal('ms-settings:windowsupdate-optionalupdates');
    return { ok: true };
  });

  // Safe Cleaner
  ipcMain.handle('clean:scan', async (event) => {
    return cleaner.scanAll((prog) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('clean:progress', prog);
      }
    });
  });

  ipcMain.handle('clean:run', async (_event, payload) => {
    const ruleIds = Array.isArray(payload?.ruleIds) ? payload.ruleIds : [];
    const options = payload?.options || {};
    return cleaner.cleanSelected(ruleIds, options);
  });

  // Disk Analyzer
  ipcMain.handle('disk:drives', () => diskAnalyzer.getDrives());

  ipcMain.handle('disk:analyze', async (event, payload) => {
    if (!payload || typeof payload.targetPath !== 'string') {
      throw new Error('Invalid target path.');
    }
    return diskAnalyzer.analyzePath(payload.targetPath, payload.options || {}, (prog) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('disk:progress', prog);
      }
    });
  });

  ipcMain.handle('disk:cancel', () => {
    diskAnalyzer.cancelDiskScan();
    return { ok: true };
  });

  ipcMain.handle('quarantine:add', async (_event, payload) => {
    const entries = Array.isArray(payload?.entries) ? payload.entries : [];
    const meta = payload?.meta || {};
    const res = quarantine.quarantineItems(entries, meta);
    diskAnalyzer.clearDiskCache();
    return res;
  });

  // Duplicate Finder
  ipcMain.handle('duplicates:scan', async (event, payload) => {
    if (!payload || typeof payload.targetPath !== 'string') {
      throw new Error('Invalid folder path.');
    }
    return duplicates.findDuplicates(payload.targetPath, payload.options || {}, (prog) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('duplicates:progress', prog);
      }
    });
  });

  ipcMain.handle('duplicates:cancel', () => {
    duplicates.cancelDuplicateScan();
    return { ok: true };
  });

  // Clean Uninstaller
  ipcMain.handle('uninstall:list', () => uninstaller.listInstalledApps());
  ipcMain.handle('uninstall:run', (_event, appInfo) => uninstaller.runUninstall(appInfo));
  ipcMain.handle('uninstall:leftovers', (_event, appInfo) => uninstaller.scanLeftovers(appInfo));

  // Registry Cleaner
  ipcMain.handle('registry:scan', () => registryCleaner.scanRegistry());
  ipcMain.handle('registry:clean', (_event, entries) => registryCleaner.cleanRegistryEntries(entries));
  ipcMain.handle('registry:backups', () => registryCleaner.listRegistryBackups());
  ipcMain.handle('registry:restore', (_event, backupId) => registryCleaner.restoreRegistryBackup(backupId));

  // Software & Driver Updates
  ipcMain.handle('updates:scan', () => updater.scanAllUpdates());
  ipcMain.handle('updates:install', (_event, packageId) => updater.updateSoftware(packageId));

  // Startup Manager
  ipcMain.handle('startup:list', () => startup.listStartupItems());
  ipcMain.handle('startup:toggle', (_event, payload) => startup.toggleStartupItem(payload?.item, Boolean(payload?.enable)));

  // History & 7-Day Quarantine
  ipcMain.handle('history:list', () => quarantine.getHistory());
  ipcMain.handle('history:stats', () => quarantine.getQuarantineStats());
  ipcMain.handle('history:restoreSession', (_event, sessionId) => quarantine.restoreSession(sessionId));
  ipcMain.handle('history:restoreItem', (_event, payload) => quarantine.restoreItem(payload?.sessionId, payload?.itemId));
  ipcMain.handle('history:purgeSession', (_event, sessionId) => quarantine.purgeSession(sessionId));
  ipcMain.handle('history:purgeAll', () => quarantine.purgeAllQuarantine());

  // Settings & Scheduler
  ipcMain.handle('settings:get', () => settingsStore.loadSettings());
  ipcMain.handle('settings:save', async (_event, patch) => {
    const saved = settingsStore.saveSettings(patch || {});
    let scheduleResult = null;
    if (patch && patch.schedule) {
      scheduleResult = await scheduler.syncScheduledTask(saved.schedule, process.execPath, app.getAppPath());
    }
    return { settings: saved, scheduleResult };
  });
  ipcMain.handle('schedule:status', () => scheduler.getScheduledTaskStatus());
}

async function runHeadlessScheduledClean() {
  try {
    quarantine.purgeExpired();
    const st = settingsStore.loadSettings();
    const cats = (st.schedule && Array.isArray(st.schedule.categories) && st.schedule.categories.length > 0)
      ? st.schedule.categories
      : ['win_temp', 'chrome', 'edge', 'coccoc', 'firefox', 'discord', 'teams', 'wer'];
    await cleaner.scanAll();
    await cleaner.cleanSelected(cats, { scheduled: true, permanent: false });
  } catch (_) {}
  app.quit();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock && !IS_SCHEDULED_MODE) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    quarantine.purgeExpired();
    if (IS_SCHEDULED_MODE) {
      runHeadlessScheduledClean();
      return;
    }
    registerIpcHandlers();
    createTray();
    createWindow();
  });

  app.on('before-quit', () => {
    isQuitting = true;
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && isQuitting) {
      app.quit();
    }
  });
}
