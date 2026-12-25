const os = require('os');
const path = require('path');
require('dotenv').config();

const ROOT_DIR = path.resolve(__dirname, '..');
const CPU_COUNT = Math.max(1, os.cpus().length || 2);

const envConcurrency = parseInt(process.env.MAX_CONCURRENCY || '0', 10);
const maxConcurrency =
  envConcurrency > 0
    ? Math.min(envConcurrency, Math.max(1, CPU_COUNT))
    : Math.max(1, Math.min(4, Math.floor(CPU_COUNT / 2) || 1));

const envThreads = parseInt(process.env.FFMPEG_THREADS || '0', 10);
const threadsPerJob =
  envThreads > 0
    ? Math.min(envThreads, CPU_COUNT)
    : Math.max(1, Math.floor(CPU_COUNT / maxConcurrency));

const maxFileSizeMb = Math.max(10, parseInt(process.env.MAX_FILE_SIZE_MB || '500', 10));
const maxDurationSeconds = Math.max(0, parseInt(process.env.MAX_DURATION_SECONDS || '600', 10));
const tempTtlMinutes = Math.max(5, parseInt(process.env.TEMP_TTL_MINUTES || '45', 10));

module.exports = {
  PORT: parseInt(process.env.PORT || '3000', 10),
  NODE_ENV: process.env.NODE_ENV || 'development',
  ADMIN_TOKEN: process.env.ADMIN_TOKEN || 'sm_admin_change_me_2026',
  ROOT_DIR,
  PUBLIC_DIR: path.join(ROOT_DIR, 'public'),
  DATA_DIR: path.join(ROOT_DIR, 'data'),
  VERSION_FILE: path.join(ROOT_DIR, 'data', 'version.json'),
  UPLOAD_DIR: path.join(ROOT_DIR, 'uploads'),
  OUTPUT_DIR: path.join(ROOT_DIR, 'outputs'),
  CPU_COUNT,
  MAX_CONCURRENCY: maxConcurrency,
  THREADS_PER_JOB: threadsPerJob,
  MAX_FILE_SIZE_MB: maxFileSizeMb,
  MAX_FILE_SIZE_BYTES: maxFileSizeMb * 1024 * 1024,
  MAX_DURATION_SECONDS: maxDurationSeconds,
  TEMP_TTL_MINUTES: tempTtlMinutes,
  TEMP_TTL_MS: tempTtlMinutes * 60 * 1000,
  DELETE_INPUT_AFTER_PROCESS: String(process.env.DELETE_INPUT_AFTER_PROCESS || 'true').toLowerCase() !== 'false',
  HW_ACCEL_MODE: (process.env.HW_ACCEL || 'auto').toLowerCase(),
  FFMPEG_PATH: process.env.FFMPEG_PATH || 'ffmpeg',
  FFPROBE_PATH: process.env.FFPROBE_PATH || 'ffprobe',
  CORS_ORIGIN: process.env.CORS_ORIGIN || '*',
  APP_VERSION: 'S 1.5.0',
  APP_NAME: 'سامر ومروان',
  APP_NAME_EN: 'Samer and Marwan',
};
