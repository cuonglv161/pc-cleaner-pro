'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { runPowerShell } = require('./platform');

let activeScanToken = 0;
let cachedRootPath = null;
let cachedTree = null;

function cancelDiskScan() {
  activeScanToken++;
}

async function getDrives() {
  const script = `
    Get-CimInstance Win32_LogicalDisk -Filter "DriveType=2 OR DriveType=3" |
    Select-Object DeviceID, VolumeName, Size, FreeSpace |
    ConvertTo-Json -Compress
  `;
  const res = await runPowerShell(script, { timeout: 10000 });
  const drives = [];
  if (res.ok && res.stdout) {
    try {
      const parsed = JSON.parse(res.stdout);
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      for (const d of arr) {
        if (!d || !d.DeviceID) continue;
        const total = Number(d.Size) || 0;
        const free = Number(d.FreeSpace) || 0;
        const used = Math.max(0, total - free);
        drives.push({
          id: d.DeviceID,
          path: d.DeviceID + '\\',
          label: d.VolumeName || '',
          totalBytes: total,
          freeBytes: free,
          usedBytes: used,
          usedPercent: total > 0 ? Math.round((used / total) * 100) : 0
        });
      }
    } catch (_) {}
  }
  return {
    drives,
    userHome: os.homedir()
  };
}

function findNodeInCache(targetPath) {
  if (!cachedTree || !cachedRootPath) return null;
  const targetNorm = path.resolve(targetPath).toLowerCase();
  const rootNorm = path.resolve(cachedRootPath).toLowerCase();
  if (targetNorm === rootNorm) return cachedTree;
  if (!targetNorm.startsWith(rootNorm.endsWith('\\') ? rootNorm : rootNorm + '\\')) return null;

  const rel = path.relative(cachedRootPath, targetPath);
  const parts = rel.split(path.sep).filter(Boolean);
  let node = cachedTree;
  for (const part of parts) {
    if (!node || !node.childrenMap) return null;
    node = node.childrenMap.get(part.toLowerCase());
    if (!node) return null;
  }
  return node;
}

function serializeView(node, durationMs, fromCache = false) {
  const children = Array.from(node.childrenMap ? node.childrenMap.values() : [])
    .map((c) => ({
      name: c.name,
      path: c.path,
      isDir: c.isDir,
      size: c.size,
      fileCount: c.fileCount
    }))
    .sort((a, b) => b.size - a.size);

  // Collect largest files inside this subtree
  const largestFiles = [];
  function collectTop(n) {
    if (!n.isDir) {
      largestFiles.push({ name: n.name, path: n.path, size: n.size });
      return;
    }
    if (n.topFiles && n.topFiles.length > 0) {
      for (const f of n.topFiles) largestFiles.push(f);
    }
  }
  collectTop(node);
  largestFiles.sort((a, b) => b.size - a.size);

  const parentPath = path.dirname(node.path);
  const canGoUp = parentPath && parentPath.toLowerCase() !== node.path.toLowerCase();

  return {
    path: node.path,
    parentPath: canGoUp ? parentPath : null,
    totalBytes: node.size,
    fileCount: node.fileCount,
    durationMs,
    fromCache,
    children: children.slice(0, 300),
    largestFiles: largestFiles.slice(0, 50)
  };
}

function insertTopFile(list, fileObj, limit = 50) {
  if (list.length < limit) {
    list.push(fileObj);
    if (list.length === limit) list.sort((a, b) => b.size - a.size);
    return;
  }
  if (fileObj.size > list[list.length - 1].size) {
    list[list.length - 1] = fileObj;
    list.sort((a, b) => b.size - a.size);
  }
}

async function analyzePath(targetPath, options = {}, onProgress) {
  const resolved = path.resolve(targetPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Path does not exist: ${resolved}`);
  }

  // Instant drill-down if inside already-scanned tree and not forced rescan
  if (!options.forceRescan) {
    const cachedNode = findNodeInCache(resolved);
    if (cachedNode && cachedNode.isDir) {
      return serializeView(cachedNode, 0, true);
    }
  }

  const myToken = ++activeScanToken;
  const start = Date.now();
  let scannedFiles = 0;
  let scannedBytes = 0;
  let lastProgressAt = 0;
  const maxDepth = typeof options.maxDepth === 'number' ? options.maxDepth : 16;

  async function walk(dirPath, name, depth) {
    if (myToken !== activeScanToken) return null;
    const node = {
      name,
      path: dirPath,
      isDir: true,
      size: 0,
      fileCount: 0,
      childrenMap: depth <= 5 ? new Map() : null,
      topFiles: []
    };

    let entries;
    try {
      entries = await fsp.readdir(dirPath, { withFileTypes: true });
    } catch (_) {
      return node;
    }

    for (const ent of entries) {
      if (myToken !== activeScanToken) return null;
      if (ent.isSymbolicLink()) continue; // Avoid Windows junction loops

      const full = path.join(dirPath, ent.name);
      if (ent.isDirectory()) {
        if (depth >= maxDepth) continue;
        // Skip Windows System Volume Information & Recycle Bin for speed/permissions
        const lower = ent.name.toLowerCase();
        if (depth === 0 && (lower === 'system volume information' || lower === '$recycle.bin')) {
          continue;
        }
        const child = await walk(full, ent.name, depth + 1);
        if (!child) return null;
        node.size += child.size;
        node.fileCount += child.fileCount;
        if (node.childrenMap) {
          node.childrenMap.set(ent.name.toLowerCase(), child);
        }
        // Merge top files upward
        for (const tf of child.topFiles) {
          insertTopFile(node.topFiles, tf, 50);
        }
      } else if (ent.isFile()) {
        try {
          const st = await fsp.lstat(full);
          if (st.isSymbolicLink()) continue;
          const sz = st.size;
          node.size += sz;
          node.fileCount += 1;
          scannedFiles += 1;
          scannedBytes += sz;

          if (node.childrenMap) {
            node.childrenMap.set(ent.name.toLowerCase(), {
              name: ent.name,
              path: full,
              isDir: false,
              size: sz,
              fileCount: 1
            });
          }
          if (sz >= 1024 * 1024) {
            insertTopFile(node.topFiles, { name: ent.name, path: full, size: sz }, 50);
          }
        } catch (_) {}
      }

      if (typeof onProgress === 'function' && Date.now() - lastProgressAt > 180) {
        lastProgressAt = Date.now();
        onProgress({ scannedFiles, scannedBytes, currentDir: dirPath });
      }
    }

    node.topFiles.sort((a, b) => b.size - a.size);
    return node;
  }

  const rootName = path.basename(resolved) || resolved;
  const tree = await walk(resolved, rootName, 0);
  if (!tree) {
    return { cancelled: true };
  }

  cachedRootPath = resolved;
  cachedTree = tree;
  const durationMs = Date.now() - start;
  return serializeView(tree, durationMs, false);
}

function clearDiskCache() {
  cachedRootPath = null;
  cachedTree = null;
}

module.exports = {
  getDrives,
  analyzePath,
  cancelDiskScan,
  clearDiskCache
};
