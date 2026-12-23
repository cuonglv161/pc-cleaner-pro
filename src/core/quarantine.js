'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { APP_DATA_ROOT, ensureDir, isProtectedPath, isExcludedPath } = require('./platform');
const { loadSettings } = require('./settings');

const QUARANTINE_ROOT = path.join(APP_DATA_ROOT, 'quarantine');
const HISTORY_FILE = path.join(QUARANTINE_ROOT, 'history.json');
const REGISTRY_BACKUP_ROOT = path.join(APP_DATA_ROOT, 'registry_backups');

function readHistory() {
  ensureDir(QUARANTINE_ROOT);
  try {
    if (fs.existsSync(HISTORY_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (_) {
    // Ignore corrupted history
  }
  return [];
}

function writeHistory(sessions) {
  ensureDir(QUARANTINE_ROOT);
  const trimmed = sessions.slice(0, 200);
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(trimmed, null, 2), 'utf8');
}

function safeMoveFile(src, dest) {
  try {
    fs.renameSync(src, dest);
    return true;
  } catch (err) {
    if (err && (err.code === 'EXDEV' || err.code === 'EPERM')) {
      fs.copyFileSync(src, dest);
      fs.unlinkSync(src);
      return true;
    }
    throw err;
  }
}

function safeMoveDirectory(src, dest) {
  try {
    fs.renameSync(src, dest);
    return true;
  } catch (err) {
    if (err && (err.code === 'EXDEV' || err.code === 'EPERM')) {
      fs.cpSync(src, dest, { recursive: true, force: true });
      fs.rmSync(src, { recursive: true, force: true });
      return true;
    }
    throw err;
  }
}

function sanitizeFileName(name) {
  return String(name || 'item').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
}

/**
 * Move files/folders into 7-day Quarantine so user can undo anytime.
 */
function quarantineItems(entries, meta = {}) {
  const settings = loadSettings();
  const exclusions = settings.exclusions || [];
  const retentionDays = settings.quarantineDays || 7;
  const sessionId = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const sessionDir = ensureDir(path.join(QUARANTINE_ROOT, sessionId));

  const now = Date.now();
  const expiresAt = now + retentionDays * 24 * 60 * 60 * 1000;
  const items = [];
  let totalFreed = 0;
  let cleanedCount = 0;
  let skippedCount = 0;

  entries.forEach((entry, idx) => {
    const targetPath = entry.path;
    if (!targetPath || isProtectedPath(targetPath) || isExcludedPath(targetPath, exclusions)) {
      skippedCount++;
      return;
    }
    try {
      const stat = fs.lstatSync(targetPath);
      if (stat.isSymbolicLink()) {
        skippedCount++;
        return;
      }
      const isDir = stat.isDirectory();
      const base = sanitizeFileName(path.basename(targetPath));
      const storedName = `${idx}_${base}`;
      const destPath = path.join(sessionDir, storedName);
      const size = typeof entry.size === 'number' ? entry.size : (isDir ? 0 : stat.size);

      if (isDir) {
        safeMoveDirectory(targetPath, destPath);
      } else {
        safeMoveFile(targetPath, destPath);
      }

      items.push({
        id: `it_${idx}`,
        originalPath: targetPath,
        storedName,
        size,
        category: entry.category || meta.category || 'general',
        isDir,
        restored: false
      });
      totalFreed += size;
      cleanedCount++;
    } catch (_) {
      // File locked/in-use by OS or browser -> skip safely
      skippedCount++;
    }
  });

  if (cleanedCount === 0) {
    try { fs.rmSync(sessionDir, { recursive: true, force: true }); } catch (_) {}
  }

  const session = {
    id: sessionId,
    timestamp: now,
    expiresAt,
    retentionDays,
    type: meta.type || 'clean',
    label: meta.label || 'Dọn dẹp hệ thống',
    labelEn: meta.labelEn || 'System clean',
    permanent: false,
    purged: cleanedCount === 0,
    totalFreed,
    cleanedCount,
    skippedCount,
    items
  };

  if (cleanedCount > 0 || (meta.recordEmpty && skippedCount > 0)) {
    const history = readHistory();
    history.unshift(session);
    writeHistory(history);
  }

  return session;
}

/**
 * Permanently delete items (only when user explicitly chooses Permanent Delete).
 */
function deletePermanently(entries, meta = {}) {
  const settings = loadSettings();
  const exclusions = settings.exclusions || [];
  const sessionId = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const now = Date.now();
  let totalFreed = 0;
  let cleanedCount = 0;
  let skippedCount = 0;

  for (const entry of entries) {
    const targetPath = entry.path;
    if (!targetPath || isProtectedPath(targetPath) || isExcludedPath(targetPath, exclusions)) {
      skippedCount++;
      continue;
    }
    try {
      const stat = fs.lstatSync(targetPath);
      if (stat.isSymbolicLink()) {
        skippedCount++;
        continue;
      }
      const size = typeof entry.size === 'number' ? entry.size : (stat.isDirectory() ? 0 : stat.size);
      if (stat.isDirectory()) {
        fs.rmSync(targetPath, { recursive: true, force: true });
      } else {
        fs.unlinkSync(targetPath);
      }
      totalFreed += size;
      cleanedCount++;
    } catch (_) {
      skippedCount++;
    }
  }

  const session = {
    id: sessionId,
    timestamp: now,
    expiresAt: now,
    retentionDays: 0,
    type: meta.type || 'clean',
    label: meta.label || 'Dọn dẹp vĩnh viễn',
    labelEn: meta.labelEn || 'Permanent clean',
    permanent: true,
    purged: true,
    totalFreed,
    cleanedCount,
    skippedCount,
    items: []
  };

  if (cleanedCount > 0) {
    const history = readHistory();
    history.unshift(session);
    writeHistory(history);
  }

  return session;
}

function resolveRestoreTarget(originalPath) {
  if (!fs.existsSync(originalPath)) return originalPath;
  const dir = path.dirname(originalPath);
  const ext = path.extname(originalPath);
  const base = path.basename(originalPath, ext);
  return path.join(dir, `${base}.restored_${Date.now()}${ext}`);
}

function restoreItem(sessionId, itemId) {
  const history = readHistory();
  const session = history.find((s) => s.id === sessionId);
  if (!session || session.permanent || session.purged) {
    return { ok: false, error: 'Session is not restorable.' };
  }
  const item = session.items.find((i) => i.id === itemId);
  if (!item || item.restored) {
    return { ok: false, error: 'Item already restored or missing.' };
  }
  const storedPath = path.join(QUARANTINE_ROOT, sessionId, item.storedName);
  if (!fs.existsSync(storedPath)) {
    return { ok: false, error: 'Quarantined file no longer exists.' };
  }

  try {
    ensureDir(path.dirname(item.originalPath));
    const dest = resolveRestoreTarget(item.originalPath);
    if (item.isDir) {
      safeMoveDirectory(storedPath, dest);
    } else {
      safeMoveFile(storedPath, dest);
    }
    item.restored = true;
    item.restoredTo = dest;
    item.restoredAt = Date.now();
    writeHistory(history);
    return { ok: true, restoredTo: dest };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function restoreSession(sessionId) {
  const history = readHistory();
  const session = history.find((s) => s.id === sessionId);
  if (!session || session.permanent || session.purged) {
    return { ok: false, restoredCount: 0, failedCount: 0, error: 'Session is not restorable.' };
  }
  let restoredCount = 0;
  let failedCount = 0;

  for (const item of session.items) {
    if (item.restored) continue;
    const storedPath = path.join(QUARANTINE_ROOT, sessionId, item.storedName);
    if (!fs.existsSync(storedPath)) {
      failedCount++;
      continue;
    }
    try {
      ensureDir(path.dirname(item.originalPath));
      const dest = resolveRestoreTarget(item.originalPath);
      if (item.isDir) {
        safeMoveDirectory(storedPath, dest);
      } else {
        safeMoveFile(storedPath, dest);
      }
      item.restored = true;
      item.restoredTo = dest;
      item.restoredAt = Date.now();
      restoredCount++;
    } catch (_) {
      failedCount++;
    }
  }

  // Clean up empty session folder if everything restored
  if (session.items.every((i) => i.restored)) {
    try {
      fs.rmSync(path.join(QUARANTINE_ROOT, sessionId), { recursive: true, force: true });
    } catch (_) {}
  }

  writeHistory(history);
  return { ok: true, restoredCount, failedCount };
}

function purgeSession(sessionId) {
  const history = readHistory();
  const session = history.find((s) => s.id === sessionId);
  if (!session) return { ok: false, error: 'Session not found.' };
  const sessionDir = path.join(QUARANTINE_ROOT, sessionId);
  try {
    if (fs.existsSync(sessionDir)) {
      fs.rmSync(sessionDir, { recursive: true, force: true });
    }
  } catch (_) {}
  session.purged = true;
  writeHistory(history);
  return { ok: true };
}

function purgeExpired() {
  const history = readHistory();
  const now = Date.now();
  let purgedSessions = 0;
  for (const session of history) {
    if (!session.permanent && !session.purged && session.expiresAt <= now) {
      const sessionDir = path.join(QUARANTINE_ROOT, session.id);
      try {
        if (fs.existsSync(sessionDir)) {
          fs.rmSync(sessionDir, { recursive: true, force: true });
        }
      } catch (_) {}
      session.purged = true;
      purgedSessions++;
    }
  }
  if (purgedSessions > 0) writeHistory(history);
  return { purgedSessions };
}

function purgeAllQuarantine() {
  const history = readHistory();
  let freedBytes = 0;
  for (const session of history) {
    if (!session.permanent && !session.purged) {
      const sessionDir = path.join(QUARANTINE_ROOT, session.id);
      try {
        if (fs.existsSync(sessionDir)) {
          fs.rmSync(sessionDir, { recursive: true, force: true });
        }
      } catch (_) {}
      const remaining = session.items.filter((i) => !i.restored).reduce((a, b) => a + (b.size || 0), 0);
      freedBytes += remaining;
      session.purged = true;
    }
  }
  writeHistory(history);
  return { ok: true, freedBytes };
}

function getQuarantineStats() {
  const history = readHistory();
  let activeBytes = 0;
  let activeFiles = 0;
  let activeSessions = 0;
  let totalEverFreed = 0;

  for (const s of history) {
    totalEverFreed += s.totalFreed || 0;
    if (!s.permanent && !s.purged) {
      const unrestored = (s.items || []).filter((i) => !i.restored);
      if (unrestored.length > 0) {
        activeSessions++;
        activeFiles += unrestored.length;
        activeBytes += unrestored.reduce((a, b) => a + (b.size || 0), 0);
      }
    }
  }

  return {
    quarantineRoot: QUARANTINE_ROOT,
    registryBackupRoot: REGISTRY_BACKUP_ROOT,
    activeBytes,
    activeFiles,
    activeSessions,
    totalEverFreed,
    sessionCount: history.length
  };
}

function getHistory() {
  purgeExpired();
  const history = readHistory();
  // Return summary + first 150 items per session for fast UI rendering
  return history.map((s) => ({
    ...s,
    restorableCount: s.permanent || s.purged ? 0 : (s.items || []).filter((i) => !i.restored).length,
    items: (s.items || []).slice(0, 150),
    totalItemsCount: (s.items || []).length
  }));
}

module.exports = {
  QUARANTINE_ROOT,
  REGISTRY_BACKUP_ROOT,
  quarantineItems,
  deletePermanently,
  restoreItem,
  restoreSession,
  purgeSession,
  purgeExpired,
  purgeAllQuarantine,
  getHistory,
  getQuarantineStats
};
