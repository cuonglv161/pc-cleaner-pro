'use strict';

const os = require('os');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

const APP_DATA_ROOT = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
  'PCCleanerPro'
);

let cachedIsAdmin = null;

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
  return dirPath;
}

/**
 * Safely execute a PowerShell script using Base64 -EncodedCommand.
 * Prevents shell metacharacter injection and guarantees UTF-8 output.
 */
function runPowerShell(script, options = {}) {
  const timeout = options.timeout || 30000;
  const maxBuffer = options.maxBuffer || 20 * 1024 * 1024;
  const preamble = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    '$ProgressPreference = "SilentlyContinue"',
    ''
  ].join('\n');
  const fullScript = preamble + script;
  const encoded = Buffer.from(fullScript, 'utf16le').toString('base64');

  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { timeout, maxBuffer, windowsHide: true },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout: (stdout || '').trim(),
          stderr: (stderr || '').trim(),
          error: error ? error.message : null
        });
      }
    );
  });
}

function runExecFile(cmd, args, options = {}) {
  const timeout = options.timeout || 30000;
  const maxBuffer = options.maxBuffer || 20 * 1024 * 1024;
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { timeout, maxBuffer, windowsHide: true, encoding: 'utf8' },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout: (stdout || '').trim(),
          stderr: (stderr || '').trim(),
          error: error ? error.message : null
        });
      }
    );
  });
}

async function isAdmin(forceRefresh = false) {
  if (cachedIsAdmin !== null && !forceRefresh) return cachedIsAdmin;
  const res = await runExecFile('net', ['session'], { timeout: 5000 });
  cachedIsAdmin = res.ok;
  return cachedIsAdmin;
}

async function relaunchAsAdmin(execPath, argv) {
  const safeExe = execPath.replace(/'/g, "''");
  const extraArgs = argv.slice(1).map((a) => `'${String(a).replace(/'/g, "''")}'`).join(',');
  const argPart = extraArgs ? `-ArgumentList @(${extraArgs})` : '';
  const script = `Start-Process -FilePath '${safeExe}' ${argPart} -Verb RunAs`;
  return runPowerShell(script, { timeout: 15000 });
}

async function getSystemInfo() {
  const admin = await isAdmin();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const archLabel = process.arch === 'x64' ? '64-bit' : process.arch === 'arm64' ? 'ARM64' : '32-bit';
  const release = os.release();
  const buildNum = parseInt(release.split('.')[2] || '0', 10);
  const winName = buildNum >= 22000 ? 'Windows 11' : 'Windows 10';
  return {
    osName: winName,
    osRelease: release,
    arch: archLabel,
    platformLabel: `Windows · ${archLabel}`,
    hostname: os.hostname(),
    username: os.userInfo().username,
    homedir: os.homedir(),
    totalMem,
    freeMem,
    usedMem: totalMem - freeMem,
    isAdmin: admin,
    appDataRoot: APP_DATA_ROOT
  };
}

/**
 * Ironclad guard against accidental deletion of critical Windows or personal root folders.
 */
function isProtectedPath(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return true;
  const norm = path.resolve(targetPath).toLowerCase().replace(/[\\\/]+$/, '');
  if (!norm || norm.length <= 3) return true; // e.g., C: or C:\

  const sysRoot = (process.env.SystemRoot || 'C:\\Windows').toLowerCase().replace(/[\\\/]+$/, '');
  const home = os.homedir().toLowerCase().replace(/[\\\/]+$/, '');
  const progFiles = (process.env.ProgramFiles || 'C:\\Program Files').toLowerCase().replace(/[\\\/]+$/, '');
  const progFiles86 = (process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)').toLowerCase().replace(/[\\\/]+$/, '');

  // Never allow deleting these exact roots or anything inside System32/SysWOW64/WinSxS/.agent_vault
  const exactProtected = new Set([
    sysRoot,
    home,
    progFiles,
    progFiles86,
    path.join(home, 'desktop'),
    path.join(home, 'documents'),
    path.join(home, 'pictures'),
    path.join(home, 'videos'),
    path.join(home, 'music'),
    path.join(home, 'downloads'),
    path.join(home, 'onedrive'),
    path.join(home, 'appdata'),
    path.join(home, 'appdata', 'local'),
    path.join(home, 'appdata', 'roaming'),
    APP_DATA_ROOT.toLowerCase()
  ]);
  if (exactProtected.has(norm)) return true;

  const prefixProtected = [
    path.join(sysRoot, 'system32'),
    path.join(sysRoot, 'syswow64'),
    path.join(sysRoot, 'winsxs'),
    path.join(sysRoot, 'boot'),
    path.join(sysRoot, 'fonts'),
    path.join(home, '.agent_vault'),
    path.join(home, '.ssh'),
    path.join(home, '.gnupg'),
    APP_DATA_ROOT.toLowerCase()
  ];
  for (const pref of prefixProtected) {
    if (norm === pref || norm.startsWith(pref + path.sep)) {
      return true;
    }
  }
  return false;
}

function isExcludedPath(targetPath, exclusions = []) {
  if (!Array.isArray(exclusions) || exclusions.length === 0) return false;
  const norm = path.resolve(targetPath).toLowerCase();
  for (const ex of exclusions) {
    if (!ex || typeof ex !== 'string') continue;
    const exNorm = path.resolve(ex).toLowerCase().replace(/[\\\/]+$/, '');
    if (norm === exNorm || norm.startsWith(exNorm + path.sep)) {
      return true;
    }
  }
  return false;
}

function formatBytes(bytes, lang = 'vi') {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  const decimals = idx === 0 ? 0 : val >= 100 ? 0 : 1;
  const formatted = val.toFixed(decimals);
  return `${lang === 'vi' ? formatted.replace('.', ',') : formatted} ${units[idx]}`;
}

module.exports = {
  APP_DATA_ROOT,
  ensureDir,
  runPowerShell,
  runExecFile,
  isAdmin,
  relaunchAsAdmin,
  getSystemInfo,
  isProtectedPath,
  isExcludedPath,
  formatBytes
};
