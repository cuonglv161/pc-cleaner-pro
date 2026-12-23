'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { APP_DATA_ROOT, ensureDir, runPowerShell } = require('./platform');

const DISABLED_STARTUP_DIR = path.join(APP_DATA_ROOT, 'startup_disabled');

async function listStartupItems() {
  ensureDir(DISABLED_STARTUP_DIR);
  const safeDisabledDir = DISABLED_STARTUP_DIR.replace(/'/g, "''");

  const script = `
    $items = @()

    function Get-ApprovedState([string]$approvedPath, [string]$name) {
      if (-not (Test-Path $approvedPath)) { return $true }
      try {
        $val = (Get-ItemProperty -Path $approvedPath -Name $name -ErrorAction SilentlyContinue).$name
        if ($val -and $val.Length -ge 1) {
          # Even first byte (0x02, 0x06) = Enabled; Odd (0x03, 0x07) = Disabled in Windows
          return (($val[0] % 2) -eq 0)
        }
      } catch {}
      return $true
    }

    $regSources = @(
      @{
        runPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
        approvedPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'
        scope = 'HKCU'
        label = 'Người dùng (Registry)'
        requiresAdmin = $false
      },
      @{
        runPath = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run'
        approvedPath = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'
        scope = 'HKLM'
        label = 'Hệ thống 64-bit (Registry)'
        requiresAdmin = $true
      },
      @{
        runPath = 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run'
        approvedPath = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32'
        scope = 'HKLM32'
        label = 'Hệ thống 32-bit (Registry)'
        requiresAdmin = $true
      }
    )

    foreach ($src in $regSources) {
      if (Test-Path $src.runPath) {
        $props = Get-ItemProperty -Path $src.runPath -ErrorAction SilentlyContinue
        if ($props) {
          $props.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' } | ForEach-Object {
            $enabled = Get-ApprovedState $src.approvedPath $_.Name
            $items += [PSCustomObject]@{
              id = "$($src.scope):$($_.Name)"
              name = [string]$_.Name
              command = [string]$_.Value
              sourceType = 'registry'
              scope = $src.scope
              sourceLabel = $src.label
              approvedPath = $src.approvedPath
              enabled = $enabled
              requiresAdmin = $src.requiresAdmin
            }
          }
        }
      }
    }

    # Startup folders (User + Common)
    $userStartup = [Environment]::GetFolderPath('Startup')
    $commonStartup = [Environment]::GetFolderPath('CommonStartup')
    $folderSources = @(
      @{ dir = $userStartup; scope = 'UserFolder'; label = 'Thư mục Startup (Người dùng)'; admin = $false },
      @{ dir = $commonStartup; scope = 'CommonFolder'; label = 'Thư mục Startup (Hệ thống)'; admin = $true }
    )
    foreach ($fs in $folderSources) {
      if ($fs.dir -and (Test-Path $fs.dir)) {
        Get-ChildItem -Path $fs.dir -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'desktop.ini' } | ForEach-Object {
          $items += [PSCustomObject]@{
            id = "$($fs.scope):$($_.Name)"
            name = [System.IO.Path]::GetFileNameWithoutExtension($_.Name)
            fileName = $_.Name
            command = $_.FullName
            sourceType = 'folder'
            scope = $fs.scope
            sourceLabel = $fs.label
            folderDir = $fs.dir
            enabled = $true
            requiresAdmin = $fs.admin
          }
        }
      }
    }

    # Disabled startup folder items managed by PC Cleaner Pro
    $disDir = '${safeDisabledDir}'
    if (Test-Path $disDir) {
      Get-ChildItem -Path $disDir -File -ErrorAction SilentlyContinue | ForEach-Object {
        $metaName = $_.Name
        $scope = if ($metaName -like 'CommonFolder__*') { 'CommonFolder' } else { 'UserFolder' }
        $origName = $metaName -replace '^(UserFolder|CommonFolder)__', ''
        $targetDir = if ($scope -eq 'CommonFolder') { $commonStartup } else { $userStartup }
        $items += [PSCustomObject]@{
          id = "$($scope):$($origName)"
          name = [System.IO.Path]::GetFileNameWithoutExtension($origName)
          fileName = $origName
          disabledFile = $_.FullName
          command = (Join-Path $targetDir $origName)
          sourceType = 'folder'
          scope = $scope
          sourceLabel = if ($scope -eq 'CommonFolder') { 'Thư mục Startup (Hệ thống)' } else { 'Thư mục Startup (Người dùng)' }
          folderDir = $targetDir
          enabled = $false
          requiresAdmin = ($scope -eq 'CommonFolder')
        }
      }
    }

    $items | Sort-Object name | ConvertTo-Json -Compress -Depth 3
  `;

  const res = await runPowerShell(script, { timeout: 15000 });
  if (!res.ok || !res.stdout) return [];
  try {
    const parsed = JSON.parse(res.stdout);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch (_) {
    return [];
  }
}

async function toggleStartupItem(item, enable) {
  if (!item || !item.sourceType || !item.name) {
    return { ok: false, error: 'Invalid startup item.' };
  }

  if (item.sourceType === 'registry') {
    const allowedApprovedPaths = {
      HKCU: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run',
      HKLM: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run',
      HKLM32: 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32'
    };
    const approvedPath = allowedApprovedPaths[item.scope];
    if (!approvedPath) return { ok: false, error: 'Unsupported startup scope.' };

    const safeName = item.name.replace(/'/g, "''");
    const firstByte = enable ? 2 : 3;
    const script = `
      $path = '${approvedPath}'
      if (-not (Test-Path $path)) { New-Item -Path $path -Force | Out-Null }
      [byte[]]$bytes = @(${firstByte}, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
      Set-ItemProperty -Path $path -Name '${safeName}' -Value $bytes -Type Binary -ErrorAction Stop
      "OK"
    `;
    const res = await runPowerShell(script, { timeout: 10000 });
    return {
      ok: res.ok,
      enabled: enable,
      error: res.ok ? null : (res.stderr || 'Failed to update startup item (may need Administrator privileges).')
    };
  }

  if (item.sourceType === 'folder') {
    ensureDir(DISABLED_STARTUP_DIR);
    const fileName = path.basename(item.fileName || '');
    if (!fileName) return { ok: false, error: 'Invalid startup file name.' };

    const activeDir = item.scope === 'CommonFolder'
      ? path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
      : path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
    const activeFile = path.join(activeDir, fileName);
    const disabledFile = path.join(DISABLED_STARTUP_DIR, `${item.scope}__${fileName}`);

    try {
      if (enable) {
        if (fs.existsSync(disabledFile)) {
          fs.renameSync(disabledFile, activeFile);
        }
      } else {
        if (fs.existsSync(activeFile)) {
          fs.renameSync(activeFile, disabledFile);
        }
      }
      return { ok: true, enabled: enable };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  return { ok: false, error: 'Unsupported startup source type.' };
}

module.exports = {
  listStartupItems,
  toggleStartupItem
};
