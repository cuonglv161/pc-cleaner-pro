'use strict';

const fs = require('fs');
const path = require('path');
const { APP_DATA_ROOT, ensureDir } = require('./platform');

const SETTINGS_FILE = path.join(APP_DATA_ROOT, 'settings.json');

const DEFAULT_SETTINGS = {
  lang: 'vi',
  theme: 'light',
  quarantineDays: 7,
  minimizeToTray: true,
  exclusions: [],
  schedule: {
    enabled: false,
    frequency: 'weekly', // daily | weekly | monthly
    time: '09:00',
    dayOfWeek: 'MON',
    dayOfMonth: 1,
    categories: [
      'win_temp',
      'thumb_cache',
      'chrome',
      'edge',
      'coccoc',
      'firefox',
      'brave',
      'discord',
      'teams',
      'zalo',
      'wer'
    ]
  }
};

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function loadSettings() {
  ensureDir(APP_DATA_ROOT);
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      return {
        ...deepClone(DEFAULT_SETTINGS),
        ...raw,
        schedule: {
          ...deepClone(DEFAULT_SETTINGS.schedule),
          ...(raw.schedule || {})
        },
        exclusions: Array.isArray(raw.exclusions) ? raw.exclusions.filter((x) => typeof x === 'string') : []
      };
    }
  } catch (_) {
    // Fallback to defaults if corrupted
  }
  return deepClone(DEFAULT_SETTINGS);
}

function saveSettings(patch) {
  const current = loadSettings();
  const next = { ...current };

  if (patch.lang === 'vi' || patch.lang === 'en') next.lang = patch.lang;
  if (patch.theme === 'light' || patch.theme === 'dark') next.theme = patch.theme;
  if (typeof patch.minimizeToTray === 'boolean') next.minimizeToTray = patch.minimizeToTray;

  if (typeof patch.quarantineDays === 'number' && Number.isInteger(patch.quarantineDays)) {
    next.quarantineDays = Math.min(30, Math.max(1, patch.quarantineDays));
  }

  if (Array.isArray(patch.exclusions)) {
    const cleaned = [];
    const seen = new Set();
    for (const item of patch.exclusions) {
      if (typeof item === 'string' && item.trim().length >= 3) {
        const resolved = path.resolve(item.trim());
        const key = resolved.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          cleaned.push(resolved);
        }
      }
    }
    next.exclusions = cleaned;
  }

  if (patch.schedule && typeof patch.schedule === 'object') {
    const sc = { ...current.schedule };
    if (typeof patch.schedule.enabled === 'boolean') sc.enabled = patch.schedule.enabled;
    if (['daily', 'weekly', 'monthly'].includes(patch.schedule.frequency)) {
      sc.frequency = patch.schedule.frequency;
    }
    if (typeof patch.schedule.time === 'string' && /^\d{2}:\d{2}$/.test(patch.schedule.time)) {
      const [h, m] = patch.schedule.time.split(':').map(Number);
      if (h >= 0 && h <= 23 && m >= 0 && m <= 59) sc.time = patch.schedule.time;
    }
    if (['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'].includes(patch.schedule.dayOfWeek)) {
      sc.dayOfWeek = patch.schedule.dayOfWeek;
    }
    if (typeof patch.schedule.dayOfMonth === 'number' && patch.schedule.dayOfMonth >= 1 && patch.schedule.dayOfMonth <= 28) {
      sc.dayOfMonth = Math.floor(patch.schedule.dayOfMonth);
    }
    if (Array.isArray(patch.schedule.categories)) {
      sc.categories = patch.schedule.categories.filter((c) => typeof c === 'string' && /^[a-z0-9_]+$/.test(c));
    }
    next.schedule = sc;
  }

  ensureDir(APP_DATA_ROOT);
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

module.exports = {
  SETTINGS_FILE,
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings
};
