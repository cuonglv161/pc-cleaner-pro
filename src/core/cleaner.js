'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { isProtectedPath, isExcludedPath, runPowerShell } = require('./platform');
const { loadSettings } = require('./settings');
const { quarantineItems, deletePermanently } = require('./quarantine');

const LOCAL = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const ROAMING = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const WINDIR = process.env.SystemRoot || 'C:\\Windows';
const PROGRAMDATA = process.env.ProgramData || 'C:\\ProgramData';
const HOME = os.homedir();

// In-memory cache of last scan so Clean strictly removes ONLY what was previewed
let lastScanMap = new Map();

function getChromiumProfileCacheDirs(userDataDir) {
  const dirs = [];
  if (!fs.existsSync(userDataDir)) return dirs;
  try {
    const entries = fs.readdirSync(userDataDir, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (ent.name === 'Default' || ent.name.startsWith('Profile ') || ent.name === 'Guest Profile') {
        const base = path.join(userDataDir, ent.name);
        dirs.push(
          path.join(base, 'Cache', 'Cache_Data'),
          path.join(base, 'Cache'),
          path.join(base, 'Code Cache'),
          path.join(base, 'GPUCache'),
          path.join(base, 'Service Worker', 'CacheStorage')
        );
      }
    }
    dirs.push(path.join(userDataDir, 'ShaderCache'));
  } catch (_) {}
  return dirs.filter((d) => fs.existsSync(d));
}

function getFirefoxCacheDirs() {
  const root = path.join(LOCAL, 'Mozilla', 'Firefox', 'Profiles');
  const dirs = [];
  if (!fs.existsSync(root)) return dirs;
  try {
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if (ent.isDirectory()) {
        dirs.push(
          path.join(root, ent.name, 'cache2'),
          path.join(root, ent.name, 'startupCache')
        );
      }
    }
  } catch (_) {}
  return dirs.filter((d) => fs.existsSync(d));
}

function buildRules() {
  return [
    // === SYSTEM ===
    {
      id: 'win_temp',
      group: 'system',
      nameVi: 'File tạm của Windows',
      nameEn: 'Windows temporary files',
      descVi: 'File tạm hệ thống và ứng dụng trong %TEMP% và Windows\\Temp',
      descEn: 'Temporary files created by Windows and apps',
      defaultChecked: true,
      caution: false,
      requiresAdmin: false,
      getPaths: () => [
        process.env.TEMP,
        path.join(LOCAL, 'Temp'),
        path.join(WINDIR, 'Temp')
      ].filter(Boolean)
    },
    {
      id: 'win_update',
      group: 'system',
      nameVi: 'Bộ nhớ đệm Windows Update',
      nameEn: 'Windows Update cache',
      descVi: 'Gói cài đặt cập nhật cũ đã tải về trong SoftwareDistribution\\Download',
      descEn: 'Downloaded Windows Update leftovers in SoftwareDistribution',
      defaultChecked: true,
      caution: false,
      requiresAdmin: true,
      getPaths: () => [path.join(WINDIR, 'SoftwareDistribution', 'Download')]
    },
    {
      id: 'delivery_opt',
      group: 'system',
      nameVi: 'Delivery Optimization',
      nameEn: 'Delivery Optimization cache',
      descVi: 'Bộ nhớ đệm chia sẻ bản cập nhật ngang hàng của Windows',
      descEn: 'Peer-to-peer Windows Update cache files',
      defaultChecked: true,
      caution: false,
      requiresAdmin: true,
      getPaths: () => [
        path.join(WINDIR, 'ServiceProfiles', 'NetworkService', 'AppData', 'Local', 'Microsoft', 'Windows', 'DeliveryOptimization', 'Cache'),
        path.join(PROGRAMDATA, 'Microsoft', 'Windows', 'DeliveryOptimization', 'Cache')
      ]
    },
    {
      id: 'thumb_cache',
      group: 'system',
      nameVi: 'Bộ nhớ đệm hình thu nhỏ (Thumbnails)',
      nameEn: 'Thumbnail & icon cache',
      descVi: 'Cache ảnh xem trước của File Explorer (Windows tự tạo lại khi cần)',
      descEn: 'File Explorer thumbnail previews (rebuilt automatically)',
      defaultChecked: true,
      caution: false,
      requiresAdmin: false,
      fileFilter: (name) => /^(thumbcache|iconcache)_.*\.db$/i.test(name),
      getPaths: () => [path.join(LOCAL, 'Microsoft', 'Windows', 'Explorer')]
    },
    {
      id: 'shader_cache',
      group: 'system',
      nameVi: 'Bộ nhớ đệm Shader đồ họa (DirectX / GPU)',
      nameEn: 'DirectX & GPU shader cache',
      descVi: 'Cache đồ họa tạm của DirectX, NVIDIA và AMD',
      descEn: 'Temporary graphics shader caches',
      defaultChecked: true,
      caution: false,
      requiresAdmin: false,
      getPaths: () => [
        path.join(LOCAL, 'D3DSCache'),
        path.join(LOCAL, 'NVIDIA', 'DXCache'),
        path.join(LOCAL, 'AMD', 'DxCache')
      ]
    },

    // === BROWSERS ===
    {
      id: 'chrome',
      group: 'browsers',
      nameVi: 'Cache Google Chrome',
      nameEn: 'Google Chrome cache',
      descVi: 'Chỉ xóa bộ nhớ đệm web, giữ nguyên mật khẩu, lịch sử và cookie đăng nhập',
      descEn: 'Web cache only - passwords, history and cookies stay untouched',
      defaultChecked: true,
      caution: false,
      getPaths: () => getChromiumProfileCacheDirs(path.join(LOCAL, 'Google', 'Chrome', 'User Data'))
    },
    {
      id: 'edge',
      group: 'browsers',
      nameVi: 'Cache Microsoft Edge',
      nameEn: 'Microsoft Edge cache',
      descVi: 'Chỉ xóa bộ nhớ đệm web, giữ nguyên mật khẩu và phiên đăng nhập',
      descEn: 'Web cache only - keeps logins and bookmarks safe',
      defaultChecked: true,
      caution: false,
      getPaths: () => getChromiumProfileCacheDirs(path.join(LOCAL, 'Microsoft', 'Edge', 'User Data'))
    },
    {
      id: 'coccoc',
      group: 'browsers',
      nameVi: 'Cache Cốc Cốc',
      nameEn: 'Coc Coc browser cache',
      descVi: 'Bộ nhớ đệm trình duyệt Cốc Cốc',
      descEn: 'Coc Coc web cache files',
      defaultChecked: true,
      caution: false,
      getPaths: () => getChromiumProfileCacheDirs(path.join(LOCAL, 'CocCoc', 'Browser', 'User Data'))
    },
    {
      id: 'firefox',
      group: 'browsers',
      nameVi: 'Cache Mozilla Firefox',
      nameEn: 'Mozilla Firefox cache',
      descVi: 'Bộ nhớ đệm trang web và khởi động của Firefox',
      descEn: 'Firefox web and startup caches',
      defaultChecked: true,
      caution: false,
      getPaths: () => getFirefoxCacheDirs()
    },
    {
      id: 'brave',
      group: 'browsers',
      nameVi: 'Cache Brave Browser',
      nameEn: 'Brave Browser cache',
      descVi: 'Bộ nhớ đệm trình duyệt Brave',
      descEn: 'Brave web cache files',
      defaultChecked: true,
      caution: false,
      getPaths: () => getChromiumProfileCacheDirs(path.join(LOCAL, 'BraveSoftware', 'Brave-Browser', 'User Data'))
    },

    // === APPS ===
    {
      id: 'discord',
      group: 'apps',
      nameVi: 'Cache Discord',
      nameEn: 'Discord cache',
      descVi: 'Ảnh, media và mã tạm được Discord lưu đệm',
      descEn: 'Cached media and assets from Discord',
      defaultChecked: true,
      caution: false,
      getPaths: () => [
        path.join(ROAMING, 'discord', 'Cache', 'Cache_Data'),
        path.join(ROAMING, 'discord', 'Code Cache'),
        path.join(ROAMING, 'discord', 'GPUCache')
      ]
    },
    {
      id: 'teams',
      group: 'apps',
      nameVi: 'Cache Microsoft Teams',
      nameEn: 'Microsoft Teams cache',
      descVi: 'Cache ứng dụng Microsoft Teams cổ điển và bản mới',
      descEn: 'Cached files from Microsoft Teams',
      defaultChecked: true,
      caution: false,
      getPaths: () => [
        path.join(ROAMING, 'Microsoft', 'Teams', 'Cache'),
        path.join(ROAMING, 'Microsoft', 'Teams', 'Code Cache'),
        path.join(ROAMING, 'Microsoft', 'Teams', 'GPUCache'),
        path.join(LOCAL, 'Packages', 'MSTeams_8wekyb3d8bbwe', 'LocalCache', 'Microsoft', 'MSTeams', 'EBWebView', 'WV2Profile_tfw', 'Cache')
      ]
    },
    {
      id: 'zalo',
      group: 'apps',
      nameVi: 'Cache Zalo PC',
      nameEn: 'Zalo PC cache',
      descVi: 'Bộ nhớ đệm giao diện Zalo (không xóa tin nhắn hay file đã nhận)',
      descEn: 'Zalo UI cache (keeps all chats and received files)',
      defaultChecked: true,
      caution: false,
      getPaths: () => [
        path.join(ROAMING, 'ZaloData', 'Cache'),
        path.join(ROAMING, 'ZaloData', 'Code Cache'),
        path.join(ROAMING, 'ZaloData', 'GPUCache'),
        path.join(LOCAL, 'ZaloPC', 'Cache')
      ]
    },
    {
      id: 'vscode',
      group: 'apps',
      nameVi: 'Cache Visual Studio Code',
      nameEn: 'Visual Studio Code cache',
      descVi: 'Cache trình soạn thảo VS Code (giữ nguyên cài đặt và extension)',
      descEn: 'VS Code cache (settings and extensions stay intact)',
      defaultChecked: true,
      caution: false,
      getPaths: () => [
        path.join(ROAMING, 'Code', 'Cache', 'Cache_Data'),
        path.join(ROAMING, 'Code', 'CachedData'),
        path.join(ROAMING, 'Code', 'GPUCache'),
        path.join(ROAMING, 'Code', 'CachedExtensionVSIXs')
      ]
    },
    {
      id: 'telegram',
      group: 'apps',
      nameVi: 'Cache Telegram Desktop',
      nameEn: 'Telegram Desktop cache',
      descVi: 'Media tạm đã tải trong Telegram Desktop',
      descEn: 'Temporary cached media in Telegram Desktop',
      defaultChecked: true,
      caution: false,
      getPaths: () => [
        path.join(ROAMING, 'Telegram Desktop', 'tdata', 'user_data', 'cache'),
        path.join(ROAMING, 'Telegram Desktop', 'tdata', 'user_data', 'media_cache')
      ]
    },

    // === LOGS & CRASH DUMPS ===
    {
      id: 'wer',
      group: 'logs',
      nameVi: 'Báo cáo lỗi Windows (WER)',
      nameEn: 'Windows Error Reporting',
      descVi: 'Báo cáo sự cố cũ Windows gửi về Microsoft',
      descEn: 'Archived crash and error reports',
      defaultChecked: true,
      caution: false,
      getPaths: () => [
        path.join(LOCAL, 'Microsoft', 'Windows', 'WER', 'ReportArchive'),
        path.join(LOCAL, 'Microsoft', 'Windows', 'WER', 'ReportQueue'),
        path.join(PROGRAMDATA, 'Microsoft', 'Windows', 'WER', 'ReportArchive'),
        path.join(PROGRAMDATA, 'Microsoft', 'Windows', 'WER', 'ReportQueue')
      ]
    },
    {
      id: 'crash_dumps',
      group: 'logs',
      nameVi: 'File kết xuất lỗi (Crash Dumps)',
      nameEn: 'Application crash dumps',
      descVi: 'File dump bộ nhớ dung lượng lớn sinh ra khi ứng dụng bị treo',
      descEn: 'Memory dump files generated after crashes',
      defaultChecked: true,
      caution: false,
      getPaths: () => [
        path.join(LOCAL, 'CrashDumps'),
        path.join(WINDIR, 'Minidump')
      ]
    },
    {
      id: 'win_logs',
      group: 'logs',
      nameVi: 'Nhật ký hệ thống cũ (CBS / DISM)',
      nameEn: 'Old Windows system logs',
      descVi: 'File nhật ký nén .cab và log cài đặt cũ của Windows',
      descEn: 'Old compressed CBS and DISM log files',
      defaultChecked: true,
      caution: false,
      requiresAdmin: true,
      fileFilter: (name) => /\.(log|cab|old)$/i.test(name),
      getPaths: () => [
        path.join(WINDIR, 'Logs', 'CBS'),
        path.join(WINDIR, 'Logs', 'DISM')
      ]
    },

    // === CAUTION (NEVER CHECKED BY DEFAULT) ===
    {
      id: 'recycle_bin',
      group: 'caution',
      nameVi: 'Thùng rác (Recycle Bin)',
      nameEn: 'Recycle Bin',
      descVi: 'Cần cân nhắc: làm trống Thùng rác Windows (không thể hoàn tác qua khu cách ly)',
      descEn: 'Caution: empties the Windows Recycle Bin permanently',
      defaultChecked: false,
      caution: true,
      special: 'recycle_bin',
      getPaths: () => []
    },
    {
      id: 'old_downloads',
      group: 'caution',
      nameVi: 'File cũ trong Downloads (> 30 ngày)',
      nameEn: 'Old files in Downloads (> 30 days)',
      descVi: 'Cần cân nhắc: file tải về quá 30 ngày chưa sửa đổi (vẫn giữ 7 ngày hoàn tác)',
      descEn: 'Caution: downloaded files older than 30 days (7-day undo applies)',
      defaultChecked: false,
      caution: true,
      minAgeDays: 30,
      maxDepth: 1,
      getPaths: () => [path.join(HOME, 'Downloads')]
    },
    {
      id: 'dev_cache',
      group: 'caution',
      nameVi: 'Cache công cụ lập trình (npm / pip)',
      nameEn: 'Developer package caches (npm / pip)',
      descVi: 'Cần cân nhắc: gói thư viện đã tải sẵn của npm và pip',
      descEn: 'Caution: downloaded npm and pip package caches',
      defaultChecked: false,
      caution: true,
      getPaths: () => [
        path.join(LOCAL, 'npm-cache'),
        path.join(LOCAL, 'pip', 'Cache')
      ]
    }
  ];
}

const GROUP_META = {
  system: { nameVi: 'Hệ thống', nameEn: 'System', order: 1 },
  browsers: { nameVi: 'Trình duyệt', nameEn: 'Browsers', order: 2 },
  apps: { nameVi: 'Ứng dụng', nameEn: 'Applications', order: 3 },
  logs: { nameVi: 'Nhật ký và báo lỗi', nameEn: 'Logs and crash reports', order: 4 },
  caution: { nameVi: 'Cần cân nhắc (không chọn sẵn)', nameEn: 'Caution (unchecked by default)', order: 5 }
};

async function collectFiles(rootDir, rule, exclusions, results, depth = 0, seenDirs = new Set()) {
  if (!rootDir) return;
  const resolvedRoot = path.resolve(rootDir);
  const key = resolvedRoot.toLowerCase();
  if (seenDirs.has(key)) return;
  seenDirs.add(key);

  if (isExcludedPath(resolvedRoot, exclusions)) return;
  const maxDepth = typeof rule.maxDepth === 'number' ? rule.maxDepth : 12;
  if (depth > maxDepth) return;

  let entries;
  try {
    entries = await fsp.readdir(resolvedRoot, { withFileTypes: true });
  } catch (_) {
    return;
  }

  const cutoffMs = rule.minAgeDays ? Date.now() - rule.minAgeDays * 86400000 : null;

  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue; // NEVER traverse symlinks/junctions
    const fullPath = path.join(resolvedRoot, ent.name);
    if (isExcludedPath(fullPath, exclusions)) continue;

    if (ent.isDirectory()) {
      if (depth < maxDepth) {
        await collectFiles(fullPath, rule, exclusions, results, depth + 1, seenDirs);
      }
    } else if (ent.isFile()) {
      if (rule.fileFilter && !rule.fileFilter(ent.name)) continue;
      if (isProtectedPath(fullPath)) continue;
      try {
        const st = await fsp.lstat(fullPath);
        if (st.isSymbolicLink()) continue;
        if (cutoffMs && st.mtimeMs > cutoffMs) continue;
        results.push({ path: fullPath, size: st.size, category: rule.id });
      } catch (_) {}
    }
  }
}

async function scanRecycleBin() {
  const script = `
    $shell = New-Object -ComObject Shell.Application
    $bin = $shell.NameSpace(10)
    $items = @($bin.Items())
    $count = $items.Count
    $size = 0
    foreach ($it in $items) {
      try { $size += [int64]$it.Size } catch {}
    }
    @{ count = $count; size = $size } | ConvertTo-Json -Compress
  `;
  const res = await runPowerShell(script, { timeout: 12000 });
  if (res.ok && res.stdout) {
    try {
      const parsed = JSON.parse(res.stdout);
      return { count: Number(parsed.count) || 0, size: Number(parsed.size) || 0 };
    } catch (_) {}
  }
  return { count: 0, size: 0 };
}

async function emptyRecycleBin() {
  const script = `Clear-RecycleBin -Force -ErrorAction SilentlyContinue; "OK"`;
  return runPowerShell(script, { timeout: 20000 });
}

async function scanAll(onProgress) {
  const start = Date.now();
  const settings = loadSettings();
  const exclusions = settings.exclusions || [];
  const rules = buildRules();
  const newMap = new Map();

  const items = [];
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (typeof onProgress === 'function') {
      onProgress({
        current: i + 1,
        total: rules.length,
        ruleId: rule.id,
        nameVi: rule.nameVi,
        nameEn: rule.nameEn
      });
    }

    if (rule.special === 'recycle_bin') {
      const rb = await scanRecycleBin();
      newMap.set(rule.id, { rule, files: [], specialSize: rb.size, specialCount: rb.count });
      items.push({
        id: rule.id,
        group: rule.group,
        nameVi: rule.nameVi,
        nameEn: rule.nameEn,
        descVi: rule.descVi,
        descEn: rule.descEn,
        defaultChecked: rule.defaultChecked,
        caution: rule.caution,
        requiresAdmin: Boolean(rule.requiresAdmin),
        size: rb.size,
        fileCount: rb.count,
        sampleFiles: []
      });
      continue;
    }

    const dirs = Array.from(new Set(rule.getPaths().map((p) => path.resolve(p))));
    const files = [];
    const seenDirs = new Set();
    for (const dir of dirs) {
      if (fs.existsSync(dir)) {
        await collectFiles(dir, rule, exclusions, files, 0, seenDirs);
      }
    }

    const totalSize = files.reduce((acc, f) => acc + f.size, 0);
    newMap.set(rule.id, { rule, files });
    items.push({
      id: rule.id,
      group: rule.group,
      nameVi: rule.nameVi,
      nameEn: rule.nameEn,
      descVi: rule.descVi,
      descEn: rule.descEn,
      defaultChecked: rule.defaultChecked,
      caution: rule.caution,
      requiresAdmin: Boolean(rule.requiresAdmin),
      size: totalSize,
      fileCount: files.length,
      sampleFiles: files
        .slice()
        .sort((a, b) => b.size - a.size)
        .slice(0, 10)
        .map((f) => ({ path: f.path, size: f.size }))
    });
  }

  lastScanMap = newMap;
  const durationMs = Date.now() - start;

  // Organize into groups matching the reference UI
  const groupOrder = Object.keys(GROUP_META).sort((a, b) => GROUP_META[a].order - GROUP_META[b].order);
  const groups = groupOrder
    .map((gid) => {
      const groupItems = items.filter((it) => it.group === gid && (it.fileCount > 0 || it.size > 0 || gid === 'system'));
      const groupSize = groupItems.reduce((a, b) => a + b.size, 0);
      const groupFiles = groupItems.reduce((a, b) => a + b.fileCount, 0);
      return {
        id: gid,
        nameVi: GROUP_META[gid].nameVi,
        nameEn: GROUP_META[gid].nameEn,
        totalSize: groupSize,
        totalFiles: groupFiles,
        items: groupItems
      };
    })
    .filter((g) => g.items.length > 0);

  const totalBytes = items.reduce((a, b) => a + b.size, 0);
  const totalFiles = items.reduce((a, b) => a + b.fileCount, 0);

  return {
    scannedAt: Date.now(),
    durationMs,
    totalBytes,
    totalFiles,
    groups
  };
}

async function cleanSelected(ruleIds, options = {}) {
  const permanent = Boolean(options.permanent);
  const selectedIds = Array.isArray(ruleIds) ? ruleIds : [];
  if (lastScanMap.size === 0) {
    await scanAll();
  }

  const allEntries = [];
  let recycleCleared = { count: 0, size: 0 };

  for (const id of selectedIds) {
    const entry = lastScanMap.get(id);
    if (!entry) continue;
    if (entry.rule.special === 'recycle_bin') {
      if (entry.specialCount > 0) {
        const res = await emptyRecycleBin();
        if (res.ok) {
          recycleCleared = { count: entry.specialCount, size: entry.specialSize };
        }
      }
    } else if (entry.files && entry.files.length > 0) {
      for (const f of entry.files) allEntries.push(f);
    }
  }

  const meta = {
    type: options.scheduled ? 'scheduled' : 'clean',
    label: options.scheduled ? 'Dọn dẹp tự động theo lịch' : 'Dọn dẹp hệ thống',
    labelEn: options.scheduled ? 'Scheduled automatic clean' : 'System clean'
  };

  const session = permanent
    ? deletePermanently(allEntries, meta)
    : quarantineItems(allEntries, meta);

  session.totalFreed += recycleCleared.size;
  session.cleanedCount += recycleCleared.count;

  // Clear cleaned entries from cache
  for (const id of selectedIds) {
    if (lastScanMap.has(id)) {
      const e = lastScanMap.get(id);
      e.files = [];
      e.specialCount = 0;
      e.specialSize = 0;
    }
  }

  return session;
}

module.exports = {
  buildRules,
  scanAll,
  cleanSelected
};
