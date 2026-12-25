const { spawn } = require('child_process');
const path = require('path');
const config = require('./config');

const MODES = {
  mode60: {
    id: 'mode60',
    label: 'الوضع الموصى به (60 فريم)',
    shortLabel: '60 FPS • H.265',
    defaultFps: 60,
    defaultCodec: 'libx265',
    defaultPreset: 'fast',
    defaultBitrate: '10M',
    defaultGop: 60,
    defaultUnsharp: 0.4,
    defaultTmix: 0,
    hasHvc1Tag: true,
    writeTmcdZero: true,
    defaultAudioBitrate: '192k',
    outputSuffix: '60fps',
  },
  mode120: {
    id: 'mode120',
    label: 'وضع 120 فريم (الأساسي)',
    shortLabel: '120 FPS • H.264',
    defaultFps: 120,
    defaultCodec: 'libx264',
    defaultPreset: 'ultrafast',
    defaultCrf: 22,
    defaultGop: 120,
    defaultUnsharp: 0.3,
    defaultTmix: 0,
    hasHvc1Tag: false,
    writeTmcdZero: false,
    defaultAudioBitrate: '192k',
    outputSuffix: '120',
  },
  mode120_blend: {
    id: 'mode120_blend',
    label: 'وضع 120 فريم مع تنعيم وحدّة',
    shortLabel: '120 FPS • tmix',
    defaultFps: 120,
    defaultCodec: 'libx264',
    defaultPreset: 'ultrafast',
    defaultCrf: 22,
    defaultGop: 120,
    defaultUnsharp: 0.35,
    defaultTmix: 3,
    hasHvc1Tag: false,
    writeTmcdZero: false,
    defaultAudioBitrate: '192k',
    outputSuffix: '120_blend',
  },
};

const TMIX_WEIGHTS = {
  0: null,
  2: '1 1',
  3: '1 2 1',
  5: '1 2 4 2 1',
};

const HW_CANDIDATES = {
  h264: [
    { name: 'h264_nvenc', label: 'NVIDIA NVENC (H.264)', presetArgs: ['-preset', 'p4'] },
    { name: 'h264_qsv', label: 'Intel QuickSync (H.264)', presetArgs: ['-preset', 'veryfast'] },
    { name: 'h264_videotoolbox', label: 'Apple VideoToolbox (H.264)', presetArgs: [] },
  ],
  hevc: [
    { name: 'hevc_nvenc', label: 'NVIDIA NVENC (HEVC)', presetArgs: ['-preset', 'p4'] },
    { name: 'hevc_qsv', label: 'Intel QuickSync (HEVC)', presetArgs: ['-preset', 'veryfast'] },
    { name: 'hevc_videotoolbox', label: 'Apple VideoToolbox (HEVC)', presetArgs: [] },
  ],
};

let capabilities = {
  checked: false,
  ffmpegAvailable: false,
  ffmpegVersion: 'unknown',
  ffprobeAvailable: false,
  hwAccel: {
    h264: null,
    hevc: null,
  },
  availableEncoders: [],
};

function runProcess(cmd, args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let proc;
    try {
      proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      return resolve({ code: -1, stdout: '', stderr: err.message });
    }

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve({ code: -1, stdout, stderr: `${stderr}\nTIMEOUT` });
      }
    }, timeoutMs);

    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    proc.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ code: -1, stdout, stderr: err.message });
      }
    });
    proc.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ code: code ?? -1, stdout, stderr });
      }
    });
  });
}

async function testEncoderUsable(encoderName) {
  // Run a tiny 1-frame synthetic test to confirm GPU hardware really works on this host
  const args = [
    '-v', 'error',
    '-f', 'lavfi',
    '-i', 'color=c=black:s=256x256:r=30:d=0.1',
    '-frames:v', '1',
    '-c:v', encoderName,
    '-pix_fmt', 'yuv420p',
    '-f', 'null',
    '-',
  ];
  const res = await runProcess(config.FFMPEG_PATH, args, 8000);
  return res.code === 0;
}

async function detectCapabilities() {
  const versionRes = await runProcess(config.FFMPEG_PATH, ['-version'], 8000);
  const probeRes = await runProcess(config.FFPROBE_PATH, ['-version'], 8000);

  capabilities.ffmpegAvailable = versionRes.code === 0;
  capabilities.ffprobeAvailable = probeRes.code === 0;

  if (versionRes.code === 0) {
    const firstLine = (versionRes.stdout || '').split('\n')[0] || '';
    const match = firstLine.match(/ffmpeg version\s+([^\s]+)/i);
    capabilities.ffmpegVersion = match ? match[1] : firstLine.trim();
  }

  if (capabilities.ffmpegAvailable && config.HW_ACCEL_MODE !== 'cpu') {
    const encRes = await runProcess(config.FFMPEG_PATH, ['-hide_banner', '-encoders'], 10000);
    const encText = encRes.stdout || '';
    const found = [];

    for (const family of ['h264', 'hevc']) {
      for (const candidate of HW_CANDIDATES[family]) {
        if (encText.includes(candidate.name)) {
          const usable = await testEncoderUsable(candidate.name);
          if (usable) {
            found.push(candidate.name);
            if (!capabilities.hwAccel[family]) {
              capabilities.hwAccel[family] = candidate;
            }
          }
        }
      }
    }
    capabilities.availableEncoders = found;
  }

  capabilities.checked = true;
  return capabilities;
}

function getCapabilities() {
  return {
    ...capabilities,
    cpuCount: config.CPU_COUNT,
    maxConcurrency: config.MAX_CONCURRENCY,
    threadsPerJob: config.THREADS_PER_JOB,
    hwAccelPolicy: config.HW_ACCEL_MODE,
  };
}

function parseFrameRate(rateStr) {
  if (!rateStr || rateStr === '0/0') return 0;
  const parts = String(rateStr).split('/');
  if (parts.length === 2) {
    const num = parseFloat(parts[0]);
    const den = parseFloat(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Math.round((num / den) * 100) / 100;
    }
  }
  const val = parseFloat(rateStr);
  return Number.isFinite(val) ? Math.round(val * 100) / 100 : 0;
}

async function probeVideo(filePath) {
  const args = [
    '-v', 'quiet',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    filePath,
  ];
  const res = await runProcess(config.FFPROBE_PATH, args, 20000);
  if (res.code !== 0) {
    const err = new Error('الملف تالف أو غير مدعوم كملف فيديو صالح. تأكد من رفع صيغة MP4/MOV/MKV/WEBM سليمة.');
    err.statusCode = 400;
    err.details = res.stderr;
    throw err;
  }

  let data;
  try {
    data = JSON.parse(res.stdout);
  } catch {
    const err = new Error('تعذر قراءة بيانات الفيديو عبر FFprobe.');
    err.statusCode = 400;
    throw err;
  }

  const streams = Array.isArray(data.streams) ? data.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1);
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  if (!videoStream) {
    const err = new Error('هذا الملف لا يحتوي على مسار فيديو (Video Stream). يرجى اختيار ملف فيديو صحيح.');
    err.statusCode = 400;
    throw err;
  }

  const format = data.format || {};
  const duration = parseFloat(format.duration || videoStream.duration || '0') || 0;
  const sizeBytes = parseInt(format.size || '0', 10) || 0;
  const width = parseInt(videoStream.width || '0', 10) || 0;
  const height = parseInt(videoStream.height || '0', 10) || 0;

  if (width <= 0 || height <= 0) {
    const err = new Error('أبعاد الفيديو غير صالحة أو الملف غير مكتمل.');
    err.statusCode = 400;
    throw err;
  }

  const fps = parseFrameRate(videoStream.avg_frame_rate) || parseFrameRate(videoStream.r_frame_rate) || 30;
  const bitRate = parseInt(format.bit_rate || videoStream.bit_rate || '0', 10) || 0;

  return {
    filename: path.basename(filePath),
    duration: Math.round(duration * 1000) / 1000,
    sizeBytes,
    width,
    height,
    resolution: `${width}×${height}`,
    fps,
    videoCodec: videoStream.codec_name || 'unknown',
    pixelFormat: videoStream.pix_fmt || 'unknown',
    bitRate,
    hasAudio: Boolean(audioStream),
    audioCodec: audioStream ? audioStream.codec_name || 'unknown' : null,
    audioSampleRate: audioStream ? parseInt(audioStream.sample_rate || '0', 10) || null : null,
    audioChannels: audioStream ? parseInt(audioStream.channels || '0', 10) || null : null,
    formatName: format.format_name || 'unknown',
  };
}

function clampNumber(val, min, max, fallback) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function normalizeOptions(raw = {}, metadata = {}) {
  const modeId = Object.prototype.hasOwnProperty.call(MODES, raw.mode) ? raw.mode : 'mode60';
  const mode = MODES[modeId];

  const audioMode = ['keep', 'mute', 'offset'].includes(raw.audioMode) ? raw.audioMode : 'keep';
  const audioOffset = audioMode === 'offset' ? clampNumber(raw.audioOffset, -10, 10, 0) : 0;

  const sourceDuration = Math.max(0, Number(metadata.duration) || 0);
  let trimStart = clampNumber(raw.trimStart, 0, sourceDuration > 0 ? Math.max(0, sourceDuration - 0.5) : 36000, 0);
  let trimEndRaw = raw.trimEnd !== undefined && raw.trimEnd !== '' && raw.trimEnd !== null ? Number(raw.trimEnd) : 0;
  let trimDuration = 0;

  if (Number.isFinite(trimEndRaw) && trimEndRaw > trimStart) {
    const cappedEnd = sourceDuration > 0 ? Math.min(trimEndRaw, sourceDuration) : trimEndRaw;
    trimDuration = Math.max(0, Math.round((cappedEnd - trimStart) * 1000) / 1000);
  } else if (raw.trimDuration !== undefined && raw.trimDuration !== '' && Number(raw.trimDuration) > 0) {
    trimDuration = clampNumber(raw.trimDuration, 0.5, sourceDuration > 0 ? sourceDuration : 36000, 0);
  }

  trimStart = Math.round(trimStart * 1000) / 1000;

  const crf =
    mode.id === 'mode60'
      ? null
      : Math.round(clampNumber(raw.crf, 16, 32, mode.defaultCrf));

  const videoBitrateMbps =
    mode.id === 'mode60'
      ? clampNumber(raw.videoBitrateMbps, 2, 40, 10)
      : null;

  const rawTmix = raw.tmixLevel !== undefined && raw.tmixLevel !== '' ? parseInt(raw.tmixLevel, 10) : mode.defaultTmix;
  const tmixFrames = Object.prototype.hasOwnProperty.call(TMIX_WEIGHTS, rawTmix) ? rawTmix : mode.defaultTmix;

  const unsharpAmount = Math.round(clampNumber(raw.unsharpAmount, 0, 1.5, mode.defaultUnsharp) * 100) / 100;
  const faststart = raw.faststart === undefined ? true : Boolean(raw.faststart === true || raw.faststart === 'true' || raw.faststart === 1);
  const hwAccel = raw.hwAccel === 'cpu' ? 'cpu' : 'auto';
  const keepItsscale = raw.itsscale !== undefined ? Boolean(raw.itsscale === true || raw.itsscale === 'true') : true;

  return {
    mode: modeId,
    audioMode,
    audioOffset: Math.round(audioOffset * 100) / 100,
    trimStart,
    trimDuration,
    crf,
    videoBitrateMbps,
    tmixFrames,
    unsharpAmount,
    faststart,
    hwAccel,
    itsscaleFactor: keepItsscale ? 2 : 1,
    hasAudio: metadata.hasAudio !== false,
  };
}

function buildFilterChain(mode, opts) {
  const filters = [`fps=${mode.defaultFps}`];

  if (opts.tmixFrames && TMIX_WEIGHTS[opts.tmixFrames]) {
    filters.push(`tmix=frames=${opts.tmixFrames}:weights='${TMIX_WEIGHTS[opts.tmixFrames]}'`);
  }

  if (opts.unsharpAmount > 0) {
    const u = opts.unsharpAmount;
    filters.push(`unsharp=3:3:${u}:3:3:${u}`);
  }

  return filters.join(',');
}

/**
 * Builds an exact, injection-safe FFmpeg argv array matching the requested presets.
 */
function buildFfmpegArgs({ inputPath, outputPath, options, forceCpu = false, includeProgress = true }) {
  const mode = MODES[options.mode] || MODES.mode60;
  const useHw =
    !forceCpu &&
    options.hwAccel !== 'cpu' &&
    config.HW_ACCEL_MODE !== 'cpu' &&
    ((mode.id === 'mode60' && capabilities.hwAccel.hevc) ||
      (mode.id !== 'mode60' && capabilities.hwAccel.h264));

  const hwEncoder = useHw
    ? mode.id === 'mode60'
      ? capabilities.hwAccel.hevc
      : capabilities.hwAccel.h264
    : null;

  const args = ['-y'];
  if (includeProgress) {
    args.push('-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1');
  }

  const useSplitAudioInput =
    options.hasAudio && options.audioMode === 'offset' && options.audioOffset !== 0;

  // Input 0: Video stream (and audio stream if no separate offset is used)
  if (options.trimStart > 0) {
    args.push('-ss', String(options.trimStart));
  }
  if (options.trimDuration > 0) {
    args.push('-t', String(options.trimDuration));
  }
  if (options.itsscaleFactor && options.itsscaleFactor !== 1) {
    args.push('-itsscale', String(options.itsscaleFactor));
  }
  args.push('-i', inputPath);

  // Input 1 (optional): Audio shifted safely via -itsoffset without shifting video
  if (useSplitAudioInput) {
    if (options.trimStart > 0) {
      args.push('-ss', String(options.trimStart));
    }
    if (options.trimDuration > 0) {
      args.push('-t', String(options.trimDuration));
    }
    args.push('-itsoffset', String(options.audioOffset));
    args.push('-i', inputPath);
    args.push('-map', '0:v:0', '-map', '1:a:0?');
  }

  // Video filter chain
  args.push('-vf', buildFilterChain(mode, options));

  // Codec & Rate Control
  if (hwEncoder) {
    args.push('-c:v', hwEncoder.name, ...hwEncoder.presetArgs);
    if (mode.id === 'mode60') {
      args.push('-b:v', `${options.videoBitrateMbps || 10}M`);
    } else if (hwEncoder.name.includes('nvenc')) {
      args.push('-cq', String(options.crf || 22));
    } else {
      args.push('-b:v', '12M');
    }
  } else {
    args.push('-c:v', mode.defaultCodec, '-preset', mode.defaultPreset);
    if (mode.id === 'mode60') {
      args.push('-b:v', `${options.videoBitrateMbps || 10}M`);
    } else {
      args.push('-crf', String(options.crf || 22));
    }
  }

  // GOP, Color Space (BT.709), Tags & Faststart
  args.push(
    '-g', String(mode.defaultGop),
    '-color_primaries', 'bt709',
    '-color_trc', 'bt709',
    '-colorspace', 'bt709'
  );

  if (mode.hasHvc1Tag) {
    args.push('-tag:v', 'hvc1');
  }
  if (options.faststart) {
    args.push('-movflags', '+faststart');
  }
  if (mode.writeTmcdZero) {
    args.push('-write_tmcd', '0');
  }

  args.push('-pix_fmt', 'yuv420p');

  // Audio settings
  if (!options.hasAudio || options.audioMode === 'mute') {
    args.push('-an');
  } else {
    args.push('-c:a', 'aac', '-b:a', mode.defaultAudioBitrate);
  }

  // CPU Thread allocation
  args.push('-threads', String(config.THREADS_PER_JOB));

  args.push(outputPath);

  return {
    args,
    encoderUsed: hwEncoder ? hwEncoder.name : mode.defaultCodec,
    encoderLabel: hwEncoder ? hwEncoder.label : mode.defaultCodec,
    isHardware: Boolean(hwEncoder),
  };
}

function buildDisplayCommand(options, metadata = {}) {
  const mode = MODES[options.mode] || MODES.mode60;
  const outputName =
    mode.id === 'mode60'
      ? 'output.mp4'
      : mode.id === 'mode120'
        ? 'output_120.mp4'
        : 'output_120_blend.mp4';

  const normalized = normalizeOptions(options, metadata);
  const { args } = buildFfmpegArgs({
    inputPath: 'input.mp4',
    outputPath: outputName,
    options: normalized,
    forceCpu: normalized.hwAccel === 'cpu',
    includeProgress: false,
  });

  const formatted = args.map((a) => (/[\s'"]/.test(a) ? `"${a}"` : a)).join(' ');
  return `ffmpeg ${formatted}`;
}

function translateFfmpegError(stderrText = '') {
  const text = String(stderrText || '');
  if (/No space left on device/i.test(text)) {
    return 'مساحة التخزين على السيرفر ممتلئة حالياً. يرجى المحاولة لاحقاً بعد التنظيف التلقائي.';
  }
  if (/Cannot allocate memory|Out of memory/i.test(text)) {
    return 'ذاكرة السيرفر غير كافية لمعالجة هذا الفيديو بهذه الإعدادات. جرّب تقليل المدة أو اختيار وضع 60 فريم.';
  }
  if (/Invalid data found when processing input|moov atom not found/i.test(text)) {
    return 'ملف الفيديو تالف أو غير مكتمل الرفع (moov atom مفقود). يرجى رفع ملف آخر سليم.';
  }
  if (/Unknown encoder|Encoder .* not found/i.test(text)) {
    return 'الترميز المطلوب غير متوفر على السيرفر. تم التبديل التلقائي لمحرك libx264.';
  }
  if (/Conversion failed|Error while opening encoder/i.test(text)) {
    return 'تعذر إتمام الترميز بهذا الإعداد. يرجى تجربة وضع مختلف أو التأكد من سلامة الفيديو.';
  }
  if (/Permission denied/i.test(text)) {
    return 'خطأ في صلاحيات القراءة/الكتابة على السيرفر.';
  }
  return 'حدث خطأ غير متوقع أثناء معالجة الفيديو عبر FFmpeg. يرجى إعادة المحاولة أو تجربة مقطع أقصر.';
}

module.exports = {
  MODES,
  TMIX_WEIGHTS,
  detectCapabilities,
  getCapabilities,
  probeVideo,
  normalizeOptions,
  buildFfmpegArgs,
  buildDisplayCommand,
  translateFfmpegError,
};
