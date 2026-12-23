'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { runPowerShell, runExecFile, ensureDir } = require('./platform');
const { REGISTRY_BACKUP_ROOT } = require('./quarantine');

const BACKUP_META_FILE = path.join(REGISTRY_BACKUP_ROOT, 'backups.json');

function readBackups() {
  ensureDir(REGISTRY_BACKUP_ROOT);
  try {
    if (fs.existsSync(BACKUP_META_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(BACKUP_META_FILE, 'utf8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (_) {}
  return [];
}

function writeBackups(list) {
  ensureDir(REGISTRY_BACKUP_ROOT);
  fs.writeFileSync(BACKUP_META_FILE, JSON.stringify(list.slice(0, 100), null, 2), 'utf8');
}

/**
 * Conservative, safe Windows Registry scan (5 proven safe categories).
 * Read-only: never modifies anything during scan.
 */
async function scanRegistry() {
  const start = Date.now();
  const script = `
    $issues = @()

    function Extract-ExePath([string]$raw) {
      if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
      $s = $raw.Trim()
      if ($s -match '^"([^"]+)"') { $p = $matches[1] }
      elseif ($s -match '^([A-Za-z]:\\\\[^\\s,]+\\.[A-Za-z0-9]{2,4})') { $p = $matches[1] }
      else { $p = ($s -split ',')[0].Trim() }
      $p = [Environment]::ExpandEnvironmentVariables($p)
      if ($p -match '^[A-Za-z]:\\\\') { return $p }
      return $null
    }

    # 1. Orphaned MUI Cache entries (HKCU - very safe)
    $muiPath = 'HKCU:\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\Shell\\MuiCache'
    if (Test-Path $muiPath) {
      $props = Get-ItemProperty -Path $muiPath -ErrorAction SilentlyContinue
      if ($props) {
        $props.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' } | ForEach-Object {
          $n = $_.Name
          if ($n -match '^([A-Za-z]:\\\\.+\\.exe)') {
            $exe = $matches[1]
            if (-not (Test-Path -LiteralPath $exe)) {
              $issues += [PSCustomObject]@{
                category = 'orphan_muicache'
                categoryVi = 'Bộ nhớ đệm MUI ứng dụng cũ'
                categoryEn = 'Obsolete MUI Cache'
                regKey = 'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\Shell\\MuiCache'
                valueName = $n
                deleteType = 'value'
                detail = $exe
                requiresAdmin = $false
              }
            }
          }
        }
      }
    }

    # 2. Missing Shared DLLs (HKLM)
    $dllPath = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\SharedDLLs'
    if (Test-Path $dllPath) {
      $props = Get-ItemProperty -Path $dllPath -ErrorAction SilentlyContinue
      if ($props) {
        $props.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' } | ForEach-Object {
          $dll = $_.Name
          if ($dll -match '^[A-Za-z]:\\\\' -and (-not (Test-Path -LiteralPath $dll))) {
            $issues += [PSCustomObject]@{
              category = 'missing_shared_dll'
              categoryVi = 'Thư viện Shared DLL không còn tồn tại'
              categoryEn = 'Missing Shared DLLs'
              regKey = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\SharedDLLs'
              valueName = $dll
              deleteType = 'value'
              detail = $dll
              requiresAdmin = $true
            }
          }
        }
      }
    }

    # 3. Invalid App Paths (HKLM)
    $appPathsKey = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths'
    if (Test-Path $appPathsKey) {
      Get-ChildItem -Path $appPathsKey -ErrorAction SilentlyContinue | ForEach-Object {
        $def = (Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue).'(default)'
        $exe = Extract-ExePath $def
        if ($exe -and (-not (Test-Path -LiteralPath $exe))) {
          $issues += [PSCustomObject]@{
            category = 'invalid_app_paths'
            categoryVi = 'Đường dẫn App Paths hỏng'
            categoryEn = 'Invalid App Paths'
            regKey = ($_.Name -replace '^HKEY_LOCAL_MACHINE', 'HKLM')
            valueName = ''
            deleteType = 'key'
            detail = $exe
            requiresAdmin = $true
          }
        }
      }
    }

    # 4. Obsolete Startup entries pointing to missing executables
    $runKeys = @(
      @{ ps = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; reg = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; admin = $false },
      @{ ps = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run'; reg = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run'; admin = $true }
    )
    foreach ($rk in $runKeys) {
      if (Test-Path $rk.ps) {
        $props = Get-ItemProperty -Path $rk.ps -ErrorAction SilentlyContinue
        if ($props) {
          $props.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' } | ForEach-Object {
            $exe = Extract-ExePath ([string]$_.Value)
            if ($exe -and (-not (Test-Path -LiteralPath $exe))) {
              $issues += [PSCustomObject]@{
                category = 'broken_startup'
                categoryVi = 'Mục khởi động trỏ tới file đã xóa'
                categoryEn = 'Broken Startup references'
                regKey = $rk.reg
                valueName = $_.Name
                deleteType = 'value'
                detail = $exe
                requiresAdmin = $rk.admin
              }
            }
          }
        }
      }
    }

    # 5. Broken Uninstall entries (HKCU & HKLM)
    $uninstRoots = @(
      @{ ps = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'; admin = $false },
      @{ ps = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall'; admin = $true },
      @{ ps = 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'; admin = $true }
    )
    foreach ($ur in $uninstRoots) {
      if (Test-Path $ur.ps) {
        Get-ChildItem -Path $ur.ps -ErrorAction SilentlyContinue | ForEach-Object {
          $p = Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue
          if ($p -and $p.DisplayName -and $p.UninstallString -and ($p.UninstallString -notmatch 'msiexec')) {
            $exe = Extract-ExePath ([string]$p.UninstallString)
            if ($exe -and (-not (Test-Path -LiteralPath $exe))) {
              $normKey = $_.Name -replace '^HKEY_LOCAL_MACHINE', 'HKLM' -replace '^HKEY_CURRENT_USER', 'HKCU'
              $issues += [PSCustomObject]@{
                category = 'broken_uninstall'
                categoryVi = 'Mục gỡ cài đặt bị hỏng'
                categoryEn = 'Broken Uninstall entries'
                regKey = $normKey
                valueName = [string]$p.DisplayName
                deleteType = 'key'
                detail = $exe
                requiresAdmin = $ur.admin
              }
            }
          }
        }
      }
    }

    $issues | Select-Object -First 400 | ConvertTo-Json -Compress -Depth 3
  `;

  const res = await runPowerShell(script, { timeout: 25000 });
  let issues = [];
  if (res.ok && res.stdout) {
    try {
      const parsed = JSON.parse(res.stdout);
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      issues = arr.filter(Boolean).map((item, idx) => ({
        id: `reg_${idx}_${crypto.randomBytes(3).toString('hex')}`,
        ...item
      }));
    } catch (_) {}
  }

  return {
    scannedAt: Date.now(),
    durationMs: Date.now() - start,
    totalCount: issues.length,
    issues
  };
}

function isAllowedRegKey(regKey) {
  if (!regKey || typeof regKey !== 'string') return false;
  const upper = regKey.toUpperCase();
  const allowedPrefixes = [
    'HKCU\\SOFTWARE\\CLASSES\\LOCAL SETTINGS\\SOFTWARE\\MICROSOFT\\WINDOWS\\SHELL\\MUICACHE',
    'HKLM\\SOFTWARE\\MICROSOFT\\WINDOWS\\CURRENTVERSION\\SHAREDDLLS',
    'HKLM\\SOFTWARE\\MICROSOFT\\WINDOWS\\CURRENTVERSION\\APP PATHS\\',
    'HKCU\\SOFTWARE\\MICROSOFT\\WINDOWS\\CURRENTVERSION\\RUN',
    'HKLM\\SOFTWARE\\MICROSOFT\\WINDOWS\\CURRENTVERSION\\RUN',
    'HKCU\\SOFTWARE\\MICROSOFT\\WINDOWS\\CURRENTVERSION\\UNINSTALL\\',
    'HKLM\\SOFTWARE\\MICROSOFT\\WINDOWS\\CURRENTVERSION\\UNINSTALL\\',
    'HKLM\\SOFTWARE\\WOW6432NODE\\MICROSOFT\\WINDOWS\\CURRENTVERSION\\UNINSTALL\\'
  ];
  return allowedPrefixes.some((p) => upper === p || upper.startsWith(p));
}

/**
 * Always creates an automatic .reg backup BEFORE cleaning any registry entries.
 */
async function cleanRegistryEntries(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { ok: false, error: 'No entries selected.' };
  }

  const valid = entries.filter((e) => e && isAllowedRegKey(e.regKey));
  if (valid.length === 0) {
    return { ok: false, error: 'No valid safe registry entries to clean.' };
  }

  ensureDir(REGISTRY_BACKUP_ROOT);
  const backupId = `reg_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const backupDir = ensureDir(path.join(REGISTRY_BACKUP_ROOT, backupId));

  // Export every distinct affected key via reg.exe export BEFORE deleting anything
  const uniqueKeys = Array.from(new Set(valid.map((v) => v.regKey)));
  const exportedFiles = [];
  for (let i = 0; i < uniqueKeys.length; i++) {
    const key = uniqueKeys[i];
    const regFile = path.join(backupDir, `part_${i}.reg`);
    const exp = await runExecFile('reg.exe', ['export', key, regFile, '/y'], { timeout: 10000 });
    if (exp.ok && fs.existsSync(regFile)) {
      exportedFiles.push(regFile);
    }
  }

  if (exportedFiles.length === 0) {
    return { ok: false, error: 'Failed to create mandatory automatic Registry backup. Aborting clean for safety.' };
  }

  // Merge all .reg exports into one clean UTF-16LE .reg file for 1-click restore
  const mergedFile = path.join(REGISTRY_BACKUP_ROOT, `${backupId}.reg`);
  let mergedContent = 'Windows Registry Editor Version 5.00\r\n\r\n';
  for (const ef of exportedFiles) {
    try {
      const text = fs.readFileSync(ef, 'utf16le').replace(/^\uFEFF/, '');
      const body = text.replace(/^Windows Registry Editor Version 5\.00\r?\n\r?\n?/i, '');
      mergedContent += body.trim() + '\r\n\r\n';
    } catch (_) {}
  }
  fs.writeFileSync(mergedFile, '\uFEFF' + mergedContent, 'utf16le');
  try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch (_) {}

  // Now safely delete each selected entry
  let cleanedCount = 0;
  let failedCount = 0;
  for (const entry of valid) {
    let res;
    if (entry.deleteType === 'value' && entry.valueName) {
      res = await runExecFile('reg.exe', ['delete', entry.regKey, '/v', entry.valueName, '/f'], { timeout: 8000 });
    } else if (entry.deleteType === 'key') {
      res = await runExecFile('reg.exe', ['delete', entry.regKey, '/f'], { timeout: 8000 });
    } else {
      failedCount++;
      continue;
    }
    if (res.ok) cleanedCount++;
    else failedCount++;
  }

  const backupRecord = {
    id: backupId,
    timestamp: Date.now(),
    filePath: mergedFile,
    cleanedCount,
    failedCount,
    keysCount: uniqueKeys.length,
    restored: false
  };
  const backups = readBackups();
  backups.unshift(backupRecord);
  writeBackups(backups);

  return {
    ok: true,
    cleanedCount,
    failedCount,
    backup: backupRecord
  };
}

function listRegistryBackups() {
  return readBackups().filter((b) => b.filePath && fs.existsSync(b.filePath));
}

async function restoreRegistryBackup(backupId) {
  const backups = readBackups();
  const target = backups.find((b) => b.id === backupId);
  if (!target || !fs.existsSync(target.filePath)) {
    return { ok: false, error: 'Backup file not found.' };
  }
  const res = await runExecFile('reg.exe', ['import', target.filePath], { timeout: 15000 });
  if (res.ok) {
    target.restored = true;
    target.restoredAt = Date.now();
    writeBackups(backups);
    return { ok: true };
  }
  return { ok: false, error: res.stderr || 'Registry import failed (may require Administrator privileges).' };
}

module.exports = {
  scanRegistry,
  cleanRegistryEntries,
  listRegistryBackups,
  restoreRegistryBackup
};
