const fs = require('fs');
const path = require('path');
const config = require('./config');

function ensureDirs() {
  [config.UPLOAD_DIR, config.OUTPUT_DIR, config.DATA_DIR].forEach((dir) => {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  });
}

function safeUnlink(filePath) {
  if (!filePath) return false;
  try {
    const resolved = path.resolve(filePath);
    const inUploads = resolved.startsWith(path.resolve(config.UPLOAD_DIR));
    const inOutputs = resolved.startsWith(path.resolve(config.OUTPUT_DIR));
    if (!inUploads && !inOutputs) return false;
    if (fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
      return true;
    }
  } catch (err) {
    console.warn(`[cleanup] Could not remove ${filePath}:`, err.message);
  }
  return false;
}

function sweepDirectory(dirPath, maxAgeMs, activeFilesSet) {
  if (!fs.existsSync(dirPath)) return 0;
  let removed = 0;
  const now = Date.now();
  let entries = [];
  try {
    entries = fs.readdirSync(dirPath);
  } catch {
    return 0;
  }

  for (const name of entries) {
    if (name === '.gitkeep') continue;
    const fullPath = path.join(dirPath, name);
    if (activeFilesSet && activeFilesSet.has(path.resolve(fullPath))) continue;
    try {
      const stat = fs.statSync(fullPath);
      if (stat.isFile() && now - stat.mtimeMs > maxAgeMs) {
        fs.unlinkSync(fullPath);
        removed += 1;
      }
    } catch {
      // ignore transient stat/unlink errors
    }
  }
  return removed;
}

function startCleanupScheduler(getActiveFiles) {
  ensureDirs();
  const intervalMs = Math.min(config.TEMP_TTL_MS / 2, 5 * 60 * 1000);
  const timer = setInterval(() => {
    const active = typeof getActiveFiles === 'function' ? getActiveFiles() : new Set();
    const removedUploads = sweepDirectory(config.UPLOAD_DIR, config.TEMP_TTL_MS, active);
    const removedOutputs = sweepDirectory(config.OUTPUT_DIR, config.TEMP_TTL_MS, active);
    if (removedUploads + removedOutputs > 0) {
      console.log(
        `[cleanup] Cleaned ${removedUploads} upload(s) and ${removedOutputs} expired output(s).`
      );
    }
  }, Math.max(60 * 1000, intervalMs));

  if (timer.unref) timer.unref();
  return timer;
}

function getStorageStats() {
  ensureDirs();
  const calc = (dirPath) => {
    let files = 0;
    let bytes = 0;
    try {
      for (const name of fs.readdirSync(dirPath)) {
        if (name === '.gitkeep') continue;
        const st = fs.statSync(path.join(dirPath, name));
        if (st.isFile()) {
          files += 1;
          bytes += st.size;
        }
      }
    } catch {
      // ignore
    }
    return { files, bytes };
  };
  return {
    uploads: calc(config.UPLOAD_DIR),
    outputs: calc(config.OUTPUT_DIR),
  };
}

module.exports = {
  ensureDirs,
  safeUnlink,
  sweepDirectory,
  startCleanupScheduler,
  getStorageStats,
};
