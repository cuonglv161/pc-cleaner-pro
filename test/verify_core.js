'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const platform = require('../src/core/platform');
const settings = require('../src/core/settings');
const quarantine = require('../src/core/quarantine');
const cleaner = require('../src/core/cleaner');
const diskAnalyzer = require('../src/core/diskAnalyzer');
const duplicates = require('../src/core/duplicates');
const uninstaller = require('../src/core/uninstaller');
const registryCleaner = require('../src/core/registryCleaner');
const updater = require('../src/core/updater');
const startup = require('../src/core/startup');
const scheduler = require('../src/core/scheduler');

async function main() {
  const results = [];
  function pass(name, detail) {
    results.push({ name, ok: true, detail });
    console.log(`[PASS] ${name}: ${detail}`);
  }

  // 1. Platform & Protected Paths Guard
  const sys = await platform.getSystemInfo();
  assert.ok(sys.osName.startsWith('Windows'), 'Expected Windows OS');
  assert.strictEqual(platform.isProtectedPath('C:\\'), true);
  assert.strictEqual(platform.isProtectedPath('C:\\Windows\\System32\\cmd.exe'), true);
  assert.strictEqual(platform.isProtectedPath(path.join(os.homedir(), 'Documents')), true);
  assert.strictEqual(platform.isProtectedPath(path.join(os.homedir(), '.agent_vault', 'secrets.env')), true);
  const tmpSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'pccleaner_test_'));
  const sampleTmpFile = path.join(tmpSandbox, 'junk_test.tmp');
  fs.writeFileSync(sampleTmpFile, 'temporary test payload 12345');
  assert.strictEqual(platform.isProtectedPath(sampleTmpFile), false);
  pass('Platform & Safety Guard', `${sys.osName} ${sys.arch}, Admin=${sys.isAdmin}`);

  // 2. Settings validation
  const st = settings.loadSettings();
  assert.ok(['vi', 'en'].includes(st.lang));
  pass('Settings Store', `lang=${st.lang}, retention=${st.quarantineDays}d`);

  // 3. Quarantine & 7-Day Undo (on isolated synthetic file ONLY)
  const qSession = quarantine.quarantineItems(
    [{ path: sampleTmpFile, size: fs.statSync(sampleTmpFile).size, category: 'unit_test' }],
    { type: 'test', label: 'Unit Test Quarantine', labelEn: 'Unit Test Quarantine' }
  );
  assert.strictEqual(qSession.cleanedCount, 1);
  assert.strictEqual(fs.existsSync(sampleTmpFile), false, 'File should be moved to quarantine');

  const restoreRes = quarantine.restoreSession(qSession.id);
  assert.strictEqual(restoreRes.ok, true);
  assert.strictEqual(restoreRes.restoredCount, 1);
  assert.strictEqual(fs.existsSync(sampleTmpFile), true, 'File should be restored');
  assert.strictEqual(fs.readFileSync(sampleTmpFile, 'utf8'), 'temporary test payload 12345');
  // Clean up test session entry from history so user history stays clean
  const histPath = path.join(quarantine.QUARANTINE_ROOT, 'history.json');
  if (fs.existsSync(histPath)) {
    const h = JSON.parse(fs.readFileSync(histPath, 'utf8')).filter((s) => s.id !== qSession.id);
    fs.writeFileSync(histPath, JSON.stringify(h, null, 2), 'utf8');
  }
  pass('7-Day Quarantine & Restore', 'Moved to quarantine and restored byte-identically');

  // 4. Duplicate Finder (3-stage SHA-256 on isolated synthetic files)
  const dupDir = path.join(tmpSandbox, 'dups');
  fs.mkdirSync(dupDir, { recursive: true });
  const bufDup = Buffer.alloc(150 * 1024, 'A');
  const bufUnique = Buffer.alloc(150 * 1024, 'B');
  fs.writeFileSync(path.join(dupDir, 'copy1.bin'), bufDup);
  fs.writeFileSync(path.join(dupDir, 'copy2.bin'), bufDup);
  fs.writeFileSync(path.join(dupDir, 'unique.bin'), bufUnique);
  const dupRes = await duplicates.findDuplicates(dupDir, { minSizeBytes: 1024 });
  assert.strictEqual(dupRes.groupCount, 1, 'Should find exactly 1 duplicate group');
  assert.strictEqual(dupRes.groups[0].files.length, 2, 'Group should have 2 files');
  pass('Duplicate Finder (SHA-256)', `Found ${dupRes.groupCount} exact group, wasted=${dupRes.totalWastedBytes}B`);

  // 5. Disk Analyzer
  const drivesInfo = await diskAnalyzer.getDrives();
  assert.ok(drivesInfo.drives.length >= 1, 'Should detect at least 1 drive');
  const diskRes = await diskAnalyzer.analyzePath(path.join(__dirname, '..', 'src'), { forceRescan: true });
  assert.ok(diskRes.fileCount > 0 && diskRes.totalBytes > 0);
  const subDrill = await diskAnalyzer.analyzePath(path.join(__dirname, '..', 'src', 'core'), { forceRescan: false });
  assert.strictEqual(subDrill.fromCache, true, 'Drill-down should hit instant memory cache');
  pass('Disk Analyzer & Cache Drill-down', `${drivesInfo.drives.length} drives, src=${diskRes.fileCount} files`);

  // 6. Safe Cleaner (READ-ONLY scan)
  const cleanRes = await cleaner.scanAll();
  assert.ok(Array.isArray(cleanRes.groups) && cleanRes.groups.length > 0);
  pass('Safe Junk Scanner (Read-Only)', `${cleanRes.groups.length} groups, ${cleanRes.totalFiles} files, ${platform.formatBytes(cleanRes.totalBytes)} in ${cleanRes.durationMs}ms`);

  // 7. Clean Uninstaller (READ-ONLY list)
  const apps = await uninstaller.listInstalledApps();
  assert.ok(Array.isArray(apps) && apps.length > 0, 'Should detect installed Windows apps');
  pass('Installed Apps Scanner', `${apps.length} installed applications detected`);

  // 8. Registry Scanner (READ-ONLY)
  const regRes = await registryCleaner.scanRegistry();
  assert.ok(Array.isArray(regRes.issues));
  pass('Registry Scanner (Read-Only)', `${regRes.totalCount} safe issues detected in ${regRes.durationMs}ms`);

  // 9. Software Updater (winget READ-ONLY)
  const swRes = await updater.scanSoftwareUpdates();
  assert.strictEqual(swRes.wingetAvailable, true);
  pass('Software Updater (winget)', `winget OK, ${swRes.software.length} updates parsed`);

  // 10. Startup Manager (READ-ONLY)
  const stItems = await startup.listStartupItems();
  assert.ok(Array.isArray(stItems));
  pass('Startup Manager', `${stItems.length} startup entries detected`);

  // 11. Scheduler status (READ-ONLY)
  const scStat = await scheduler.getScheduledTaskStatus();
  assert.strictEqual(typeof scStat.registered, 'boolean');
  pass('Task Scheduler Bridge', `registered=${scStat.registered}`);

  // Cleanup synthetic temp sandbox
  fs.rmSync(tmpSandbox, { recursive: true, force: true });
  console.log(`\nALL ${results.length} CORE MODULES VERIFIED SUCCESSFULLY.`);
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
