'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { runPowerShell, isProtectedPath } = require('./platform');

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const ROAMING = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const PROGRAMDATA = process.env.ProgramData || 'C:\\ProgramData';

const GENERIC_VENDOR_WORDS = new Set([
  'microsoft', 'windows', 'google', 'adobe', 'intel', 'nvidia', 'amd', 'realtek',
  'common', 'system', 'program', 'programs', 'software', 'update', 'updater',
  'runtime', 'driver', 'drivers', 'client', 'server', 'tools', 'temp', 'cache',
  'packages', 'default', 'public', 'users', 'data', 'local', 'roaming', 'shared'
]);

let lastListedApps = new Map();

async function listInstalledApps() {
  const script = `
    $paths = @(
      @{ Path = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; Scope = 'Machine (64-bit)' },
      @{ Path = 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; Scope = 'Machine (32-bit)' },
      @{ Path = 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; Scope = 'User' }
    )
    $list = @()
    foreach ($p in $paths) {
      try {
        Get-ItemProperty -Path $p.Path -ErrorAction SilentlyContinue | ForEach-Object {
          if ($_.DisplayName -and (-not $_.SystemComponent -or $_.SystemComponent -eq 0) -and ($_.UninstallString -or $_.QuietUninstallString)) {
            $list += [PSCustomObject]@{
              name = [string]$_.DisplayName
              publisher = [string]$_.Publisher
              version = [string]$_.DisplayVersion
              sizeKB = if ($_.EstimatedSize) { [int64]$_.EstimatedSize } else { 0 }
              installDate = [string]$_.InstallDate
              installLocation = [string]$_.InstallLocation
              uninstallString = [string]$_.UninstallString
              quietUninstallString = [string]$_.QuietUninstallString
              regKey = [string]$_.PSPath -replace '^Microsoft\\.PowerShell\\.Core\\\\Registry::', ''
              scope = $p.Scope
            }
          }
        }
      } catch {}
    }
    $list | Sort-Object name | ConvertTo-Json -Compress -Depth 3
  `;

  const res = await runPowerShell(script, { timeout: 20000 });
  if (!res.ok || !res.stdout) return [];
  try {
    const parsed = JSON.parse(res.stdout);
    const raw = Array.isArray(parsed) ? parsed : [parsed];
    const seen = new Set();
    const apps = [];
    for (const item of raw) {
      if (!item || !item.name) continue;
      const key = `${item.name.toLowerCase()}|${(item.version || '').toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      apps.push({
        id: Buffer.from(item.regKey || key).toString('base64url').slice(0, 40),
        name: item.name.trim(),
        publisher: (item.publisher || '').trim(),
        version: (item.version || '').trim(),
        sizeBytes: (Number(item.sizeKB) || 0) * 1024,
        installDate: formatInstallDate(item.installDate),
        installLocation: (item.installLocation || '').trim(),
        uninstallString: (item.uninstallString || '').trim(),
        quietUninstallString: (item.quietUninstallString || '').trim(),
        regKey: item.regKey || '',
        scope: item.scope || ''
      });
    }
    lastListedApps = new Map(apps.map((a) => [a.id, a]));
    return apps;
  } catch (_) {
    return [];
  }
}

function formatInstallDate(raw) {
  if (!raw || !/^\d{8}$/.test(raw)) return raw || '';
  return `${raw.slice(6, 8)}/${raw.slice(4, 6)}/${raw.slice(0, 4)}`;
}

async function runUninstall(app) {
  if (!app || !app.id) {
    return { ok: false, error: 'Missing application identifier.' };
  }
  if (lastListedApps.size === 0) {
    await listInstalledApps();
  }
  const verifiedApp = lastListedApps.get(app.id);
  if (!verifiedApp || !verifiedApp.uninstallString) {
    return { ok: false, error: 'Application not found in Windows Registry uninstall list.' };
  }
  const cmdStr = verifiedApp.uninstallString.trim();
  const safeCmd = cmdStr.replace(/'/g, "''");

  // Parse executable and args safely in PowerShell without invoking arbitrary cmd chains
  const script = `
    $raw = '${safeCmd}'
    if ($raw -match '^"([^"]+)"\\s*(.*)$') {
      $exe = $matches[1]
      $arg = $matches[2]
    } elseif ($raw -match '^(\\S+)\\s*(.*)$') {
      $exe = $matches[1]
      $arg = $matches[2]
    } else {
      throw "Invalid uninstall command"
    }
    if (-not [string]::IsNullOrWhiteSpace($arg)) {
      $proc = Start-Process -FilePath $exe -ArgumentList $arg -PassThru -Wait
    } else {
      $proc = Start-Process -FilePath $exe -PassThru -Wait
    }
    @{ exitCode = $proc.ExitCode } | ConvertTo-Json -Compress
  `;
  const res = await runPowerShell(script, { timeout: 300000 });
  if (!res.ok) {
    return { ok: false, error: res.stderr || res.error || 'Uninstall cancelled or failed.' };
  }
  let exitCode = 0;
  try {
    exitCode = JSON.parse(res.stdout).exitCode;
  } catch (_) {}
  return { ok: true, exitCode };
}

async function getDirSize(dirPath, depth = 0) {
  if (depth > 8) return { bytes: 0, files: 0 };
  let bytes = 0;
  let files = 0;
  try {
    const entries = await fsp.readdir(dirPath, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const full = path.join(dirPath, ent.name);
      if (ent.isDirectory()) {
        const sub = await getDirSize(full, depth + 1);
        bytes += sub.bytes;
        files += sub.files;
      } else if (ent.isFile()) {
        try {
          const st = await fsp.lstat(full);
          bytes += st.size;
          files += 1;
        } catch (_) {}
      }
    }
  } catch (_) {}
  return { bytes, files };
}

function buildSearchTerms(app) {
  const terms = new Set();
  const cleanName = (app.name || '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\b(x64|x86|64-bit|32-bit|version|ver|v?\d+(\.\d+)*)\b/gi, '')
    .trim();
  if (cleanName.length >= 4 && !GENERIC_VENDOR_WORDS.has(cleanName.toLowerCase())) {
    terms.add(cleanName.toLowerCase());
    const firstWord = cleanName.split(/\s+/)[0];
    if (firstWord && firstWord.length >= 5 && !GENERIC_VENDOR_WORDS.has(firstWord.toLowerCase())) {
      terms.add(firstWord.toLowerCase());
    }
  }
  return Array.from(terms);
}

async function scanLeftovers(app) {
  if (!app || !app.name) return [];
  const leftovers = [];
  const seen = new Set();

  // 1. Check original installLocation if still present
  if (app.installLocation && fs.existsSync(app.installLocation) && !isProtectedPath(app.installLocation)) {
    const resolved = path.resolve(app.installLocation);
    const lower = resolved.toLowerCase();
    // Never flag root Program Files
    if (!seen.has(lower) && resolved.split(path.sep).length >= 3) {
      seen.add(lower);
      const sz = await getDirSize(resolved);
      if (sz.files > 0 || sz.bytes > 0) {
        leftovers.push({
          path: resolved,
          type: 'folder',
          location: 'Install Folder',
          size: sz.bytes,
          fileCount: sz.files
        });
      }
    }
  }

  // 2. Scan AppData\Local, AppData\Roaming, ProgramData top-level folders matching app name
  const terms = buildSearchTerms(app);
  if (terms.length > 0) {
    const roots = [
      { dir: LOCAL, label: 'AppData\\Local' },
      { dir: ROAMING, label: 'AppData\\Roaming' },
      { dir: PROGRAMDATA, label: 'ProgramData' }
    ];
    for (const root of roots) {
      if (!fs.existsSync(root.dir)) continue;
      try {
        const entries = await fsp.readdir(root.dir, { withFileTypes: true });
        for (const ent of entries) {
          if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
          const folderLower = ent.name.toLowerCase();
          if (GENERIC_VENDOR_WORDS.has(folderLower)) continue;
          const matched = terms.some((t) => folderLower === t || (t.length >= 6 && folderLower.includes(t)));
          if (!matched) continue;
          const full = path.resolve(path.join(root.dir, ent.name));
          if (isProtectedPath(full) || seen.has(full.toLowerCase())) continue;
          seen.add(full.toLowerCase());
          const sz = await getDirSize(full);
          leftovers.push({
            path: full,
            type: 'folder',
            location: root.label,
            size: sz.bytes,
            fileCount: sz.files
          });
        }
      } catch (_) {}
    }
  }

  return leftovers;
}

module.exports = {
  listInstalledApps,
  runUninstall,
  scanLeftovers
};
