const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');

const config = require('./config');
const { ensureDirs, safeUnlink, startCleanupScheduler, getStorageStats } = require('./cleanup');
const {
  getVersionManifest,
  publishRelease,
  timingSafeTokenCheck,
} = require('./versionManager');
const {
  MODES,
  detectCapabilities,
  getCapabilities,
  probeVideo,
  normalizeOptions,
  buildDisplayCommand,
} = require('./ffmpegEngine');
const jobQueue = require('./jobQueue');

ensureDirs();

const app = express();

// Security headers tailored for local video blob preview + Google Fonts
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        imgSrc: ["'self'", 'data:', 'blob:'],
        mediaSrc: ["'self'", 'blob:', 'data:'],
        connectSrc: ["'self'"],
        workerSrc: ["'self'"],
        upgradeInsecureRequests: null,
      },
    },
  })
);

const corsOrigins =
  config.CORS_ORIGIN === '*'
    ? '*'
    : config.CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean);

app.use(cors({ origin: corsOrigins }));
app.use(express.json({ limit: '1mb' }));

// Allowed video extensions and MIME types
const ALLOWED_EXTENSIONS = new Set([
  '.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v', '.flv', '.wmv', '.ts', '.mts', '.3gp',
]);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, config.UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ALLOWED_EXTENSIONS.has(ext) ? ext : '.mp4';
    cb(null, `${uuidv4()}${safeExt}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: config.MAX_FILE_SIZE_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const isVideoMime = (file.mimetype || '').startsWith('video/') || file.mimetype === 'application/octet-stream';
    if (!ALLOWED_EXTENSIONS.has(ext) && !isVideoMime) {
      const err = new Error('صيغة الملف غير مدعومة. الصيغ المدعومة: MP4, MOV, MKV, WEBM, AVI, M4V.');
      err.statusCode = 400;
      return cb(err);
    }
    return cb(null, true);
  },
});

function extractAdminToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return String(req.headers['x-admin-token'] || req.body?.token || '').trim();
}

function sanitizeBaseName(originalName) {
  const parsed = path.parse(originalName || 'video.mp4').name || 'video';
  const cleaned = parsed.replace(/[^a-zA-Z0-9\u0600-\u06FF_-]+/g, '_').replace(/^_+|_+$/g, '');
  return (cleaned || 'video').slice(0, 60);
}

// ---------- Health & Capabilities ----------
app.get('/api/health', (_req, res) => {
  const version = getVersionManifest();
  res.json({
    ok: true,
    name: config.APP_NAME,
    nameEn: config.APP_NAME_EN,
    appVersion: config.APP_VERSION,
    latestVersion: version.latestVersion,
    capabilities: getCapabilities(),
    queue: jobQueue.getStats(),
    storage: getStorageStats(),
    limits: {
      maxFileSizeMb: config.MAX_FILE_SIZE_MB,
      maxDurationSeconds: config.MAX_DURATION_SECONDS,
      tempTtlMinutes: config.TEMP_TTL_MINUTES,
    },
    modes: Object.values(MODES).map((m) => ({
      id: m.id,
      label: m.label,
      shortLabel: m.shortLabel,
      defaultFps: m.defaultFps,
      defaultCodec: m.defaultCodec,
      defaultUnsharp: m.defaultUnsharp,
      defaultTmix: m.defaultTmix,
      defaultCrf: m.defaultCrf || null,
      defaultBitrate: m.defaultBitrate || null,
    })),
    timestamp: new Date().toISOString(),
  });
});

// ---------- Live Server Version & Admin Release ----------
app.get('/api/version', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  const manifest = getVersionManifest();
  res.json({
    ...manifest,
    serverAppVersion: config.APP_VERSION,
  });
});

app.get('/version.json', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.json(getVersionManifest());
});

app.post('/api/admin/verify', (req, res) => {
  const token = extractAdminToken(req);
  if (!timingSafeTokenCheck(token)) {
    return res.status(401).json({
      ok: false,
      error: 'مفتاح الإدارة غير صحيح.',
    });
  }
  return res.json({ ok: true, message: 'تم التحقق من صلاحية الإدارة بنجاح.' });
});

app.post('/api/admin/release', (req, res) => {
  const token = extractAdminToken(req);
  if (!timingSafeTokenCheck(token)) {
    return res.status(401).json({
      ok: false,
      error: 'غير مصرح لك بنشر التحديثات. تحقق من ADMIN_TOKEN.',
    });
  }

  try {
    const manifest = publishRelease({
      latestVersion: req.body?.latestVersion,
      forceReload: req.body?.forceReload,
      changelog: req.body?.changelog,
      buildHash: req.body?.buildHash,
      releaseUrl: req.body?.releaseUrl,
    });
    console.log(`[release] Published new version: ${manifest.latestVersion} (${manifest.buildHash})`);
    return res.json({
      ok: true,
      message: `تم نشر الإصدار ${manifest.latestVersion} بنجاح على السيرفر.`,
      version: manifest,
    });
  } catch (err) {
    return res.status(err.statusCode || 400).json({
      ok: false,
      error: err.message || 'تعذر نشر التحديث.',
    });
  }
});

// ---------- Command Preview ----------
app.post('/api/preview-command', (req, res) => {
  try {
    const cmd = buildDisplayCommand(req.body || {}, {
      hasAudio: req.body?.hasAudio !== false,
      duration: Number(req.body?.duration) || 0,
    });
    return res.json({ ok: true, command: cmd });
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
});

// ---------- Create Processing Job ----------
app.post('/api/jobs', (req, res) => {
  upload.single('video')(req, res, async (uploadErr) => {
    if (uploadErr) {
      if (uploadErr.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          ok: false,
          error: `حجم الملف يتجاوز الحد المسموح (${config.MAX_FILE_SIZE_MB} ميجابايت).`,
        });
      }
      return res.status(uploadErr.statusCode || 400).json({
        ok: false,
        error: uploadErr.message || 'فشل رفع الملف.',
      });
    }

    if (!req.file) {
      return res.status(400).json({
        ok: false,
        error: 'يرجى اختيار ملف فيديو قبل بدء المعالجة.',
      });
    }

    const inputPath = req.file.path;
    const jobId = uuidv4();

    try {
      const metadata = await probeVideo(inputPath);
      if (!metadata.sizeBytes) {
        metadata.sizeBytes = req.file.size || 0;
      }

      if (
        config.MAX_DURATION_SECONDS > 0 &&
        metadata.duration > config.MAX_DURATION_SECONDS &&
        !(Number(req.body?.trimEnd) > 0 || Number(req.body?.trimDuration) > 0)
      ) {
        safeUnlink(inputPath);
        return res.status(400).json({
          ok: false,
          error: `مدة الفيديو (${Math.round(metadata.duration)} ثانية) تتجاوز الحد الأقصى (${config.MAX_DURATION_SECONDS} ثانية). استخدم أداة القص السريع لتحديد مقطع أقصر.`,
        });
      }

      const options = normalizeOptions(req.body || {}, metadata);
      const modeInfo = MODES[options.mode] || MODES.mode60;
      const baseName = sanitizeBaseName(req.file.originalname);
      const outputDiskName = `${jobId}_${modeInfo.outputSuffix}.mp4`;
      const outputPath = path.join(config.OUTPUT_DIR, outputDiskName);
      const downloadName = `samer_marwan_${baseName}_${modeInfo.outputSuffix}.mp4`;
      const commandPreview = buildDisplayCommand(options, metadata);

      const publicJob = jobQueue.enqueue({
        id: jobId,
        originalName: req.file.originalname || 'video.mp4',
        inputPath,
        outputPath,
        outputFileName: downloadName,
        metadata,
        options,
        commandPreview,
      });

      return res.status(202).json({
        ok: true,
        job: publicJob,
      });
    } catch (err) {
      safeUnlink(inputPath);
      return res.status(err.statusCode || 500).json({
        ok: false,
        error: err.message || 'تعذر فحص ملف الفيديو.',
      });
    }
  });
});

// ---------- Job Status, SSE, Cancel, Preview & Download ----------
app.get('/api/jobs/:id', (req, res) => {
  const job = jobQueue.getJob(req.params.id);
  if (!job) {
    return res.status(404).json({ ok: false, error: 'المهمة غير موجودة أو انتهت صلاحيتها.' });
  }
  return res.json({ ok: true, job: jobQueue.getPublicJob(job) });
});

app.get('/api/jobs/:id/events', (req, res) => {
  const job = jobQueue.getJob(req.params.id);
  if (!job) {
    return res.status(404).json({ ok: false, error: 'المهمة غير موجودة.' });
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  const sendEvent = (data) => {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  sendEvent(jobQueue.getPublicJob(job));

  if (['completed', 'failed', 'canceled'].includes(job.status)) {
    return res.end();
  }

  const listenerName = `job:${job.id}`;
  const onUpdate = (payload) => {
    sendEvent(payload);
    if (['completed', 'failed', 'canceled'].includes(payload.status)) {
      cleanup();
      res.end();
    }
  };

  const heartbeat = setInterval(() => {
    res.write(': keepalive\n\n');
  }, 15000);

  const cleanup = () => {
    clearInterval(heartbeat);
    jobQueue.off(listenerName, onUpdate);
  };

  jobQueue.on(listenerName, onUpdate);
  req.on('close', cleanup);
});

app.post('/api/jobs/:id/cancel', (req, res) => {
  const result = jobQueue.cancelJob(req.params.id);
  if (!result) {
    return res.status(404).json({ ok: false, error: 'المهمة غير موجودة.' });
  }
  return res.json({ ok: true, job: result });
});

function streamVideoFile(req, res, filePath, { download = false, filename = 'video.mp4' } = {}) {
  if (!filePath || !fs.existsSync(filePath)) {
    return res.status(404).json({ ok: false, error: 'الملف غير موجود أو تم تنظيفه تلقائياً.' });
  }

  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const encodedName = encodeURIComponent(filename);

  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'no-store');

  if (download) {
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="samer_marwan_output.mp4"; filename*=UTF-8''${encodedName}`
    );
  } else {
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodedName}`);
  }

  const range = req.headers.range;
  if (range && !download) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
    if (Number.isNaN(start) || start >= fileSize || end >= fileSize || start > end) {
      res.setHeader('Content-Range', `bytes */${fileSize}`);
      return res.status(416).end();
    }
    const chunkSize = end - start + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
    res.setHeader('Content-Length', chunkSize);
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.setHeader('Content-Length', fileSize);
    fs.createReadStream(filePath).pipe(res);
  }
}

app.get('/api/jobs/:id/preview', (req, res) => {
  const job = jobQueue.getJob(req.params.id);
  if (!job || job.status !== 'completed') {
    return res.status(404).json({ ok: false, error: 'المعاينة غير متوفرة حالياً.' });
  }
  return streamVideoFile(req, res, job.outputPath, {
    download: false,
    filename: job.outputFileName,
  });
});

app.get('/api/jobs/:id/download', (req, res) => {
  const job = jobQueue.getJob(req.params.id);
  if (!job || job.status !== 'completed') {
    return res.status(404).json({ ok: false, error: 'الرابط غير متاح أو انتهت صلاحية الملف.' });
  }
  jobQueue.markDownloaded(job.id);
  return streamVideoFile(req, res, job.outputPath, {
    download: true,
    filename: job.outputFileName,
  });
});

app.get('/api/jobs/:id/source', (req, res) => {
  const job = jobQueue.getJob(req.params.id);
  if (!job || !job.inputAvailable) {
    return res.status(404).json({ ok: false, error: 'ملف المصدر غير محفوظ.' });
  }
  return streamVideoFile(req, res, job.inputPath, {
    download: false,
    filename: job.originalName,
  });
});

// ---------- Static Frontend with Smart Cache Control ----------
app.use(
  express.static(config.PUBLIC_DIR, {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html') || filePath.endsWith('sw.js')) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      } else if (filePath.match(/\.(jpg|jpeg|png|webp|svg|woff2)$/)) {
        res.setHeader('Cache-Control', 'public, max-age=86400');
      } else {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  })
);

// SPA Fallback
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ ok: false, error: 'المسار غير موجود.' });
  }
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  return res.sendFile(path.join(config.PUBLIC_DIR, 'index.html'));
});

// Global error handler
app.use((err, _req, res, _next) => {
  console.error('[server] Unhandled error:', err);
  res.status(err.statusCode || 500).json({
    ok: false,
    error: err.message || 'حدث خطأ داخلي في السيرفر.',
  });
});

async function bootstrap() {
  const caps = await detectCapabilities();
  startCleanupScheduler(() => jobQueue.getActiveFilesSet());

  const server = app.listen(config.PORT, '0.0.0.0', () => {
    console.log('====================================================');
    console.log(`🚀 ${config.APP_NAME} (${config.APP_NAME_EN}) — ${config.APP_VERSION}`);
    console.log(`🌐 Server running on http://0.0.0.0:${config.PORT}`);
    console.log(
      `🎬 FFmpeg: ${caps.ffmpegAvailable ? caps.ffmpegVersion : 'NOT FOUND'} | Cores: ${config.CPU_COUNT} | Concurrency: ${config.MAX_CONCURRENCY} | Threads/Job: ${config.THREADS_PER_JOB}`
    );
    console.log(
      `⚡ HW Accel: H.264=${caps.hwAccel.h264?.name || 'CPU (libx264)'}, HEVC=${caps.hwAccel.hevc?.name || 'CPU (libx265)'}`
    );
    console.log(`🧹 Temp TTL: ${config.TEMP_TTL_MINUTES} min | Max File: ${config.MAX_FILE_SIZE_MB} MB`);
    console.log('====================================================');
  });

  // Increase timeouts for large video uploads
  server.headersTimeout = 10 * 60 * 1000;
  server.requestTimeout = 30 * 60 * 1000;

  const shutdown = (signal) => {
    console.log(`\n[server] Received ${signal}, shutting down gracefully...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap();
