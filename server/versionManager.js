const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

const DEFAULT_MANIFEST = {
  latestVersion: config.APP_VERSION,
  forceReload: false,
  changelog: [
    'إطلاق محرك سامر ومروان S 1.5.0 بأقصى سرعة واستقرار عبر FFmpeg',
    'دعم وضع 60 فريم الموصى به (H.265/hvc1) ووضع 120 فريم مع تنعيم tmix',
    'نظام التحديث المباشر من السيرفر مع مسح الكاش التلقائي',
    'أداة مزامنة الصوت (-itsoffset) والقص السريع والمعاينة المباشرة قبل/بعد',
  ],
  buildHash: 's150-20261225-01',
  releaseUrl: '',
  updatedAt: new Date().toISOString(),
};

function ensureVersionFile() {
  const dir = path.dirname(config.VERSION_FILE);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  if (!fs.existsSync(config.VERSION_FILE)) {
    fs.writeFileSync(config.VERSION_FILE, JSON.stringify(DEFAULT_MANIFEST, null, 2), 'utf8');
  }
}

function getVersionManifest() {
  ensureVersionFile();
  try {
    const raw = fs.readFileSync(config.VERSION_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      latestVersion: String(parsed.latestVersion || config.APP_VERSION).trim(),
      forceReload: Boolean(parsed.forceReload),
      changelog: Array.isArray(parsed.changelog)
        ? parsed.changelog.map((item) => String(item)).filter(Boolean)
        : typeof parsed.changelog === 'string' && parsed.changelog.trim()
          ? parsed.changelog.split('\n').map((s) => s.trim()).filter(Boolean)
          : [],
      buildHash: String(parsed.buildHash || 'unknown').trim(),
      releaseUrl: String(parsed.releaseUrl || '').trim(),
      updatedAt: parsed.updatedAt || new Date().toISOString(),
    };
  } catch (err) {
    console.error('[versionManager] Error reading version.json:', err.message);
    return { ...DEFAULT_MANIFEST };
  }
}

function parseVersionParts(versionStr) {
  const cleaned = String(versionStr || '').replace(/[^0-9.]/g, '');
  if (!cleaned) return [0, 0, 0];
  return cleaned.split('.').map((n) => parseInt(n, 10) || 0);
}

/**
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
function compareVersions(a, b) {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  const maxLen = Math.max(pa.length, pb.length);
  for (let i = 0; i < maxLen; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function publishRelease({ latestVersion, forceReload, changelog, buildHash, releaseUrl }) {
  ensureVersionFile();
  const cleanVersion = String(latestVersion || '').trim();
  if (!cleanVersion || !/^S?\s*\d+\.\d+(\.\d+)?$/i.test(cleanVersion)) {
    const error = new Error('صيغة رقم الإصدار غير صالحة. مثال صحيح: S 1.5.1');
    error.statusCode = 400;
    throw error;
  }

  const normalizedVersion = cleanVersion.toUpperCase().startsWith('S ')
    ? cleanVersion.toUpperCase()
    : cleanVersion.toUpperCase().startsWith('S')
      ? `S ${cleanVersion.slice(1).trim()}`
      : `S ${cleanVersion}`;

  let normalizedChangelog = [];
  if (Array.isArray(changelog)) {
    normalizedChangelog = changelog.map((c) => String(c).trim()).filter(Boolean).slice(0, 20);
  } else if (typeof changelog === 'string') {
    normalizedChangelog = changelog
      .split('\n')
      .map((line) => line.replace(/^[-•*]\s*/, '').trim())
      .filter(Boolean)
      .slice(0, 20);
  }

  if (normalizedChangelog.length === 0) {
    normalizedChangelog = [`تحديث جديد إلى الإصدار ${normalizedVersion} مع تحسينات في الأداء والاستقرار`];
  }

  const hash =
    String(buildHash || '').trim() ||
    `${normalizedVersion.replace(/\s+/g, '').toLowerCase()}-${crypto.randomBytes(4).toString('hex')}`;

  const manifest = {
    latestVersion: normalizedVersion,
    forceReload: Boolean(forceReload),
    changelog: normalizedChangelog,
    buildHash: hash,
    releaseUrl: String(releaseUrl || '').trim(),
    updatedAt: new Date().toISOString(),
  };

  const tempPath = `${config.VERSION_FILE}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(manifest, null, 2), 'utf8');
  fs.renameSync(tempPath, config.VERSION_FILE);

  return manifest;
}

function timingSafeTokenCheck(providedToken) {
  const expected = String(config.ADMIN_TOKEN || '');
  const provided = String(providedToken || '');
  if (!expected || !provided) return false;
  const bufA = Buffer.from(expected, 'utf8');
  const bufB = Buffer.from(provided, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

module.exports = {
  getVersionManifest,
  compareVersions,
  publishRelease,
  timingSafeTokenCheck,
};
