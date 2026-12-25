const { spawn } = require('child_process');
const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { safeUnlink } = require('./cleanup');
const {
  MODES,
  buildFfmpegArgs,
  translateFfmpegError,
} = require('./ffmpegEngine');

class JobQueue extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(100);
    this.jobs = new Map();
    this.pendingIds = [];
    this.activeCount = 0;
  }

  getActiveFilesSet() {
    const active = new Set();
    for (const job of this.jobs.values()) {
      if (job.status === 'queued' || job.status === 'processing') {
        if (job.inputPath) active.add(path.resolve(job.inputPath));
        if (job.outputPath) active.add(path.resolve(job.outputPath));
      }
      if (job.status === 'completed' && job.outputPath) {
        // Keep completed outputs protected until TTL expires
        const age = Date.now() - (job.completedAtMs || job.createdAtMs);
        if (age < config.TEMP_TTL_MS) {
          active.add(path.resolve(job.outputPath));
        }
      }
    }
    return active;
  }

  getPublicJob(job) {
    if (!job) return null;
    const queuePosition =
      job.status === 'queued' ? Math.max(1, this.pendingIds.indexOf(job.id) + 1) : 0;

    return {
      id: job.id,
      status: job.status,
      progress: job.progress,
      stage: job.stage,
      queuePosition,
      originalName: job.originalName,
      mode: job.options.mode,
      modeLabel: (MODES[job.options.mode] || MODES.mode60).label,
      options: job.options,
      metadata: job.metadata,
      expectedDuration: job.expectedDuration,
      outTimeSec: job.outTimeSec,
      elapsedSec: job.startedAtMs
        ? Math.round(((job.completedAtMs || Date.now()) - job.startedAtMs) / 100) / 10
        : 0,
      etaSeconds: job.etaSeconds,
      speed: job.speed,
      currentFps: job.currentFps,
      encoderUsed: job.encoderUsed,
      isHardware: job.isHardware,
      usedFallback: job.usedFallback,
      outputSizeBytes: job.outputSizeBytes,
      outputFileName: job.outputFileName,
      downloadUrl: job.status === 'completed' ? `/api/jobs/${job.id}/download` : null,
      previewUrl: job.status === 'completed' ? `/api/jobs/${job.id}/preview` : null,
      inputPreviewUrl: job.inputAvailable ? `/api/jobs/${job.id}/source` : null,
      error: job.error,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      commandPreview: job.commandPreview,
    };
  }

  getStats() {
    let completed = 0;
    let failed = 0;
    let canceled = 0;
    for (const job of this.jobs.values()) {
      if (job.status === 'completed') completed += 1;
      else if (job.status === 'failed') failed += 1;
      else if (job.status === 'canceled') canceled += 1;
    }
    return {
      activeCount: this.activeCount,
      queuedCount: this.pendingIds.length,
      maxConcurrency: config.MAX_CONCURRENCY,
      threadsPerJob: config.THREADS_PER_JOB,
      totalTracked: this.jobs.size,
      completed,
      failed,
      canceled,
    };
  }

  enqueue({ id, originalName, inputPath, outputPath, outputFileName, metadata, options, commandPreview }) {
    const expectedDuration =
      options.trimDuration > 0
        ? Math.round(options.trimDuration * 100) / 100
        : Math.round(Math.max(0.5, Number(metadata.duration) || 1) * (options.itsscaleFactor || 1) * 100) / 100;

    const job = {
      id,
      originalName,
      inputPath,
      outputPath,
      outputFileName,
      inputAvailable: fs.existsSync(inputPath),
      metadata,
      options,
      commandPreview,
      expectedDuration,
      status: 'queued',
      stage: 'في طابور المعالجة...',
      progress: 0,
      outTimeSec: 0,
      etaSeconds: null,
      speed: null,
      currentFps: 0,
      encoderUsed: null,
      isHardware: false,
      usedFallback: false,
      outputSizeBytes: 0,
      error: null,
      proc: null,
      canceledByUser: false,
      createdAtMs: Date.now(),
      createdAt: new Date().toISOString(),
      startedAtMs: null,
      startedAt: null,
      completedAtMs: null,
      completedAt: null,
    };

    this.jobs.set(id, job);
    this.pendingIds.push(id);
    this.emitUpdate(job);
    this.pruneOldRecords();
    setImmediate(() => this.processNext());
    return this.getPublicJob(job);
  }

  getJob(id) {
    return this.jobs.get(id) || null;
  }

  emitUpdate(job) {
    this.emit(`job:${job.id}`, this.getPublicJob(job));
    this.emit('queue', this.getStats());
  }

  cancelJob(id) {
    const job = this.jobs.get(id);
    if (!job) return null;

    if (job.status === 'completed' || job.status === 'failed' || job.status === 'canceled') {
      return this.getPublicJob(job);
    }

    job.canceledByUser = true;
    job.status = 'canceled';
    job.stage = 'تم إلغاء المهمة';
    job.etaSeconds = null;
    job.completedAtMs = Date.now();
    job.completedAt = new Date().toISOString();

    const idx = this.pendingIds.indexOf(id);
    if (idx !== -1) {
      this.pendingIds.splice(idx, 1);
    }

    if (job.proc) {
      try {
        job.proc.kill('SIGTERM');
        setTimeout(() => {
          try {
            if (job.proc && !job.proc.killed) job.proc.kill('SIGKILL');
          } catch {
            // ignore
          }
        }, 1500);
      } catch {
        // ignore
      }
    }

    safeUnlink(job.outputPath);
    if (config.DELETE_INPUT_AFTER_PROCESS) {
      safeUnlink(job.inputPath);
      job.inputAvailable = false;
    }

    this.emitUpdate(job);
    return this.getPublicJob(job);
  }

  markDownloaded(id) {
    const job = this.jobs.get(id);
    if (!job) return;
    job.lastDownloadAtMs = Date.now();
  }

  processNext() {
    while (this.activeCount < config.MAX_CONCURRENCY && this.pendingIds.length > 0) {
      const nextId = this.pendingIds.shift();
      const job = this.jobs.get(nextId);
      if (!job || job.canceledByUser || job.status !== 'queued') continue;

      this.activeCount += 1;
      this.runJob(job).finally(() => {
        this.activeCount = Math.max(0, this.activeCount - 1);
        this.emit('queue', this.getStats());
        setImmediate(() => this.processNext());
      });
    }
  }

  async runJob(job) {
    job.status = 'processing';
    job.stage = 'جاري المعالجة عبر FFmpeg...';
    job.startedAtMs = Date.now();
    job.startedAt = new Date().toISOString();
    job.progress = 1;
    this.emitUpdate(job);

    let attempt = await this.executeFfmpegAttempt(job, false);

    // Safe automatic fallback to CPU software encoder (libx264/libx265) if HW accel failed
    if (!attempt.success && !job.canceledByUser && attempt.wasHardware) {
      console.warn(`[queue] HW encoder failed for job ${job.id}, falling back to CPU:`, attempt.stderr);
      safeUnlink(job.outputPath);
      job.usedFallback = true;
      job.stage = 'التبديل الآمن للمعالج (CPU)...';
      job.progress = 2;
      this.emitUpdate(job);
      attempt = await this.executeFfmpegAttempt(job, true);
    }

    job.proc = null;

    if (job.canceledByUser) {
      return;
    }

    if (attempt.success && fs.existsSync(job.outputPath)) {
      const stat = fs.statSync(job.outputPath);
      if (stat.size <= 0) {
        safeUnlink(job.outputPath);
        job.status = 'failed';
        job.stage = 'فشلت المعالجة';
        job.error = 'تم إنشاء ملف فارغ. يرجى التحقق من ملف الفيديو الأصلي أو تقليل الإعدادات.';
        job.completedAtMs = Date.now();
        job.completedAt = new Date().toISOString();
      } else {
        job.outputSizeBytes = stat.size;
        job.progress = 100;
        job.etaSeconds = 0;
        job.status = 'completed';
        job.stage = 'جاهز للمعاينة والتحميل';
        job.completedAtMs = Date.now();
        job.completedAt = new Date().toISOString();
      }
    } else {
      safeUnlink(job.outputPath);
      job.status = 'failed';
      job.stage = 'فشلت المعالجة';
      job.etaSeconds = null;
      job.error = translateFfmpegError(attempt.stderr);
      job.completedAtMs = Date.now();
      job.completedAt = new Date().toISOString();
    }

    // Keep source video available briefly for Before/After comparison if enabled?
    // Wait: user wants live Before/After preview + auto cleanup after download/TTL.
    // We keep input briefly for Before/After comparison only when DELETE_INPUT_AFTER_PROCESS is false,
    // OR note that the browser already has the local ObjectURL for the Before video!
    if (config.DELETE_INPUT_AFTER_PROCESS) {
      safeUnlink(job.inputPath);
      job.inputAvailable = false;
    }

    this.emitUpdate(job);
  }

  executeFfmpegAttempt(job, forceCpu) {
    return new Promise((resolve) => {
      const { args, encoderUsed, encoderLabel, isHardware } = buildFfmpegArgs({
        inputPath: job.inputPath,
        outputPath: job.outputPath,
        options: job.options,
        forceCpu,
        includeProgress: true,
      });

      job.encoderUsed = encoderUsed;
      job.encoderLabel = encoderLabel;
      job.isHardware = isHardware;

      let stderr = '';
      let stdoutBuffer = '';
      let lastEmitAt = 0;
      let proc;

      try {
        proc = spawn(config.FFMPEG_PATH, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (err) {
        return resolve({ success: false, wasHardware: isHardware, stderr: err.message });
      }

      job.proc = proc;

      const parseProgressBlock = (block) => {
        const lines = block.split('\n');
        let outTimeUs = null;
        let speedNum = null;
        let fpsNum = null;

        for (const line of lines) {
          const eq = line.indexOf('=');
          if (eq === -1) continue;
          const key = line.slice(0, eq).trim();
          const val = line.slice(eq + 1).trim();

          if (key === 'out_time_us' || key === 'out_time_ms') {
            const parsed = parseFloat(val);
            if (Number.isFinite(parsed) && parsed >= 0) {
              outTimeUs = key === 'out_time_us' ? parsed : parsed;
            }
          } else if (key === 'speed') {
            const m = val.match(/([0-9.]+)x/i);
            if (m) speedNum = parseFloat(m[1]);
          } else if (key === 'fps') {
            const parsed = parseFloat(val);
            if (Number.isFinite(parsed)) fpsNum = parsed;
          } else if (key === 'progress' && val === 'end') {
            job.progress = 99;
            job.stage = 'جاري تجهيز الرابط المباشر...';
          }
        }

        if (outTimeUs !== null) {
          const outSec = outTimeUs / 1_000_000;
          job.outTimeSec = Math.round(outSec * 100) / 100;
          const expected = Math.max(0.5, job.expectedDuration || 1);
          const pct = Math.min(98, Math.max(1, Math.round((outSec / expected) * 100)));
          job.progress = Math.max(job.progress, pct);

          if (speedNum && speedNum > 0) {
            job.speed = `${speedNum.toFixed(2)}x`;
            const remainingOut = Math.max(0, expected - outSec);
            job.etaSeconds = Math.max(1, Math.round(remainingOut / speedNum));
          } else if (job.startedAtMs && outSec > 0.2) {
            const elapsed = (Date.now() - job.startedAtMs) / 1000;
            const rate = outSec / elapsed;
            if (rate > 0) {
              job.speed = `${rate.toFixed(2)}x`;
              job.etaSeconds = Math.max(1, Math.round((expected - outSec) / rate));
            }
          }
        }
        if (fpsNum !== null) {
          job.currentFps = Math.round(fpsNum);
        }

        const now = Date.now();
        if (now - lastEmitAt > 250) {
          lastEmitAt = now;
          this.emitUpdate(job);
        }
      };

      proc.stdout.on('data', (chunk) => {
        stdoutBuffer += chunk.toString();
        const blocks = stdoutBuffer.split(/(?<=progress=(?:continue|end)\r?\n)/);
        if (blocks.length > 1) {
          stdoutBuffer = blocks.pop();
          for (const b of blocks) {
            parseProgressBlock(b);
          }
        }
      });

      proc.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
        if (stderr.length > 16000) {
          stderr = stderr.slice(-16000);
        }
      });

      proc.on('error', (err) => {
        resolve({ success: false, wasHardware: isHardware, stderr: err.message });
      });

      proc.on('close', (code) => {
        resolve({
          success: code === 0,
          wasHardware: isHardware,
          stderr,
        });
      });
    });
  }

  pruneOldRecords() {
    const maxAge = Math.max(config.TEMP_TTL_MS * 2, 2 * 60 * 60 * 1000);
    const now = Date.now();
    for (const [id, job] of this.jobs.entries()) {
      if (job.status !== 'queued' && job.status !== 'processing') {
        const refTime = job.completedAtMs || job.createdAtMs;
        if (now - refTime > maxAge) {
          safeUnlink(job.outputPath);
          safeUnlink(job.inputPath);
          this.jobs.delete(id);
        }
      }
    }
  }
}

module.exports = new JobQueue();
