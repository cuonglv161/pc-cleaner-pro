'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { isProtectedPath, isExcludedPath } = require('./platform');
const { loadSettings } = require('./settings');

let activeDupToken = 0;

function cancelDuplicateScan() {
  activeDupToken++;
}

const SKIP_DIRS = new Set([
  'windows',
  'program files',
  'program files (x86)',
  'programdata',
  '$recycle.bin',
  'system volume information',
  'node_modules',
  '.git',
  'appdata',
  '.agent_vault'
]);

async function computePartialHash(filePath, fileSize) {
  const chunkSize = 65536; // 64 KB head + 64 KB tail
  const fh = await fsp.open(filePath, 'r');
  try {
    const hash = crypto.createHash('sha256');
    const headLen = Math.min(chunkSize, fileSize);
    const headBuf = Buffer.allocUnsafe(headLen);
    await fh.read(headBuf, 0, headLen, 0);
    hash.update(headBuf);

    if (fileSize > chunkSize) {
      const tailOffset = Math.max(chunkSize, fileSize - chunkSize);
      const tailLen = fileSize - tailOffset;
      const tailBuf = Buffer.allocUnsafe(tailLen);
      await fh.read(tailBuf, 0, tailLen, tailOffset);
      hash.update(tailBuf);
    }
    return hash.digest('hex');
  } finally {
    await fh.close();
  }
}

function computeFullHash(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function findDuplicates(targetPath, options = {}, onProgress) {
  const resolved = path.resolve(targetPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Folder does not exist: ${resolved}`);
  }

  const myToken = ++activeDupToken;
  const start = Date.now();
  const minSizeBytes = typeof options.minSizeBytes === 'number' ? Math.max(1, options.minSizeBytes) : 100 * 1024; // 100 KB default
  const skipSystem = options.skipSystem !== false;
  const exclusions = (loadSettings().exclusions) || [];

  // Phase 1: Walk files and group by exact byte size
  const sizeMap = new Map();
  let scannedFiles = 0;
  let lastReport = 0;

  async function walk(dir, depth) {
    if (myToken !== activeDupToken || depth > 14) return;
    if (isExcludedPath(dir, exclusions)) return;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }

    for (const ent of entries) {
      if (myToken !== activeDupToken) return;
      if (ent.isSymbolicLink()) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (skipSystem && SKIP_DIRS.has(ent.name.toLowerCase())) continue;
        await walk(full, depth + 1);
      } else if (ent.isFile()) {
        if (isProtectedPath(full) || isExcludedPath(full, exclusions)) continue;
        try {
          const st = await fsp.lstat(full);
          if (st.isSymbolicLink()) continue;
          scannedFiles++;
          if (st.size >= minSizeBytes) {
            let bucket = sizeMap.get(st.size);
            if (!bucket) {
              bucket = [];
              sizeMap.set(st.size, bucket);
            }
            bucket.push({ path: full, name: ent.name, size: st.size, mtimeMs: st.mtimeMs });
          }
        } catch (_) {}

        if (typeof onProgress === 'function' && Date.now() - lastReport > 200) {
          lastReport = Date.now();
          onProgress({ phase: 'walk', scannedFiles, currentDir: dir });
        }
      }
    }
  }

  await walk(resolved, 0);
  if (myToken !== activeDupToken) return { cancelled: true };

  // Filter to sizes with >= 2 files
  const sizeCandidates = [];
  for (const [size, files] of sizeMap.entries()) {
    if (files.length >= 2) sizeCandidates.push({ size, files });
  }
  sizeMap.clear();

  // Phase 2: Partial hash (head + tail 64KB)
  const partialMap = new Map();
  let hashedCount = 0;
  const totalPartial = sizeCandidates.reduce((a, b) => a + b.files.length, 0);

  for (const group of sizeCandidates) {
    if (myToken !== activeDupToken) return { cancelled: true };
    for (const file of group.files) {
      try {
        const ph = await computePartialHash(file.path, group.size);
        const key = `${group.size}:${ph}`;
        let list = partialMap.get(key);
        if (!list) {
          list = [];
          partialMap.set(key, list);
        }
        list.push(file);
      } catch (_) {}
      hashedCount++;
      if (typeof onProgress === 'function' && Date.now() - lastReport > 200) {
        lastReport = Date.now();
        onProgress({ phase: 'partial', done: hashedCount, total: totalPartial });
      }
    }
  }

  // Phase 3: Full SHA-256 hash for exact content verification
  const fullCandidates = [];
  for (const list of partialMap.values()) {
    if (list.length >= 2) fullCandidates.push(list);
  }
  partialMap.clear();

  const exactMap = new Map();
  const totalFull = fullCandidates.reduce((a, b) => a + b.length, 0);
  let fullDone = 0;

  for (const list of fullCandidates) {
    if (myToken !== activeDupToken) return { cancelled: true };
    for (const file of list) {
      try {
        const fh = await computeFullHash(file.path);
        const key = `${file.size}:${fh}`;
        let bucket = exactMap.get(key);
        if (!bucket) {
          bucket = [];
          exactMap.set(key, bucket);
        }
        bucket.push(file);
      } catch (_) {}
      fullDone++;
      if (typeof onProgress === 'function' && Date.now() - lastReport > 200) {
        lastReport = Date.now();
        onProgress({ phase: 'full', done: fullDone, total: totalFull });
      }
    }
  }

  const groups = [];
  let totalWastedBytes = 0;
  let totalDuplicateFiles = 0;

  for (const [key, files] of exactMap.entries()) {
    if (files.length < 2) continue;
    // Sort oldest first so index 0 is the "original" to keep by default
    files.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const size = files[0].size;
    const wastedBytes = size * (files.length - 1);
    totalWastedBytes += wastedBytes;
    totalDuplicateFiles += files.length - 1;
    groups.push({
      id: key.slice(0, 24),
      hash: key.split(':')[1],
      size,
      wastedBytes,
      files
    });
  }

  groups.sort((a, b) => b.wastedBytes - a.wastedBytes);

  return {
    targetPath: resolved,
    scannedFiles,
    durationMs: Date.now() - start,
    groupCount: groups.length,
    totalDuplicateFiles,
    totalWastedBytes,
    groups: groups.slice(0, 300)
  };
}

module.exports = {
  findDuplicates,
  cancelDuplicateScan
};
