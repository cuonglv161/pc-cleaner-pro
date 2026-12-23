'use strict';

const { runExecFile, runPowerShell } = require('./platform');

/**
 * Parse winget upgrade table output reliably across locales/versions.
 */
function parseWingetUpgradeOutput(stdout) {
  if (!stdout) return [];
  const lines = stdout
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[\u0000-\u001F]/g, '').trimEnd())
    .filter((l) => l.trim().length > 0);

  // Locate separator line of dashes (e.g., "------------------------------------")
  let sepIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^-{20,}$/.test(lines[i].trim())) {
      sepIdx = i;
      break;
    }
  }
  if (sepIdx <= 0) return [];

  const headerLine = lines[sepIdx - 1];
  // Determine column start positions from header words
  const colMatches = [...headerLine.matchAll(/\S+/g)];
  if (colMatches.length < 4) return [];

  const idxName = colMatches[0].index;
  const idxId = colMatches[1].index;
  const idxVersion = colMatches[2].index;
  const idxAvailable = colMatches[3].index;
  const idxSource = colMatches[4] ? colMatches[4].index : headerLine.length + 50;

  const updates = [];
  for (let i = sepIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^\d+\s+upgrades?\s+available/i.test(line.trim())) break;
    if (/explicit targeting|pinned|following packages/i.test(line)) break;
    if (line.length < idxAvailable) continue;

    const name = line.slice(idxName, idxId).trim();
    const id = line.slice(idxId, idxVersion).trim();
    const currentVersion = line.slice(idxVersion, idxAvailable).trim();
    const availableVersion = line.slice(idxAvailable, idxSource).trim();
    const source = idxSource < line.length ? line.slice(idxSource).trim() : 'winget';

    if (!id || !availableVersion || id.includes(' ')) continue;
    if (currentVersion === availableVersion) continue;
    if (/unknown/i.test(availableVersion)) continue;

    updates.push({
      name: name || id,
      id,
      currentVersion: currentVersion || 'Unknown',
      availableVersion,
      source: source || 'winget'
    });
  }

  return updates;
}

async function scanSoftwareUpdates() {
  const res = await runExecFile(
    'winget',
    ['upgrade', '--accept-source-agreements', '--disable-interactivity'],
    { timeout: 60000 }
  );

  // Winget sometimes exits non-zero when no upgrades or partial info; still parse stdout
  const software = parseWingetUpgradeOutput(res.stdout);
  return {
    ok: true,
    wingetAvailable: res.error ? !/ENOENT/i.test(res.error) : true,
    scannedAt: Date.now(),
    software
  };
}

async function updateSoftware(packageId) {
  if (!packageId || typeof packageId !== 'string' || !/^[A-Za-z0-9._+-]{2,120}$/.test(packageId)) {
    return { ok: false, error: 'Invalid package identifier.' };
  }
  const res = await runExecFile(
    'winget',
    [
      'upgrade',
      '--id',
      packageId,
      '--exact',
      '--accept-package-agreements',
      '--accept-source-agreements',
      '--silent',
      '--disable-interactivity'
    ],
    { timeout: 300000 }
  );
  return {
    ok: res.ok,
    packageId,
    output: (res.stdout || res.stderr || '').slice(-800),
    error: res.ok ? null : (res.stderr || res.stdout || res.error || 'Update failed.')
  };
}

/**
 * Query Windows Update COM API for official pending vendor driver updates.
 */
async function scanDriverUpdates() {
  const script = `
    try {
      $session = New-Object -ComObject Microsoft.Update.Session
      $searcher = $session.CreateUpdateSearcher()
      $result = $searcher.Search("IsInstalled=0 and Type='Driver'")
      $drivers = @()
      foreach ($u in $result.Updates) {
        $dateStr = ''
        try { $dateStr = $u.DriverVerDate.ToString('yyyy-MM-dd') } catch {}
        $drivers += [PSCustomObject]@{
          title = [string]$u.Title
          driverClass = [string]$u.DriverClass
          manufacturer = [string]$u.DriverManufacturer
          date = $dateStr
          maxDownloadSize = [int64]$u.MaxDownloadSize
        }
      }
      $drivers | ConvertTo-Json -Compress -Depth 2
    } catch {
      '[]'
    }
  `;
  const res = await runPowerShell(script, { timeout: 40000 });
  if (!res.ok || !res.stdout) return [];
  try {
    const parsed = JSON.parse(res.stdout);
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    return arr.filter((d) => d && d.title);
  } catch (_) {
    return [];
  }
}

async function scanAllUpdates() {
  const [sw, drivers] = await Promise.all([
    scanSoftwareUpdates(),
    scanDriverUpdates()
  ]);
  return {
    scannedAt: Date.now(),
    wingetAvailable: sw.wingetAvailable,
    software: sw.software,
    drivers,
    totalCount: sw.software.length + drivers.length
  };
}

module.exports = {
  scanSoftwareUpdates,
  updateSoftware,
  scanDriverUpdates,
  scanAllUpdates
};
