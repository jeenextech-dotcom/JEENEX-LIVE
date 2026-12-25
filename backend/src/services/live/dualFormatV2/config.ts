/**
 * JEENEX LIVE – Dual Format 2.0 Configuration & Environment Contract (Scaffold Only)
 *
 * Feature flag defaults to FALSE so the active production pipeline is untouched.
 * Does NOT modify backend/src/config/env.ts today.
 */

import os from 'node:os';
import path from 'node:path';
import type {
  DualFormatV2PortraitProfile,
  DualFormatV2RecordingProfile,
} from './types.js';

export const DUAL_FORMAT_V2_ENV_KEYS = {
  ENABLED: 'DUAL_FORMAT_V2_ENABLED',
  TEMP_DIR: 'DUAL_FORMAT_V2_TEMP_DIR',
  MAX_RECORDING_BYTES: 'DUAL_FORMAT_V2_MAX_RECORDING_BYTES',
  MAX_DURATION_SECONDS: 'DUAL_FORMAT_V2_MAX_DURATION_SECONDS',
  MAX_WS_CHUNK_BYTES: 'DUAL_FORMAT_V2_MAX_WS_CHUNK_BYTES',
  FFMPEG_STDIN_HIGH_WATER_BYTES: 'DUAL_FORMAT_V2_STDIN_HIGH_WATER_BYTES',
  FFMPEG_STDIN_CRITICAL_BYTES: 'DUAL_FORMAT_V2_STDIN_CRITICAL_BYTES',
  PORTRAIT_BITRATE_KBPS: 'DUAL_FORMAT_V2_PORTRAIT_BITRATE_KBPS',
  PORTRAIT_FPS: 'DUAL_FORMAT_V2_PORTRAIT_FPS',
  PORTRAIT_PRESET: 'DUAL_FORMAT_V2_PORTRAIT_PRESET',
  YOUTUBE_LATENCY_MODE: 'DUAL_FORMAT_V2_YOUTUBE_LATENCY_MODE',
  R2_RECORDINGS_PREFIX: 'DUAL_FORMAT_V2_R2_RECORDINGS_PREFIX',
  SIGNED_DOWNLOAD_TTL_SECONDS: 'DUAL_FORMAT_V2_SIGNED_DOWNLOAD_TTL_SECONDS',
} as const;

export const DEFAULT_DUAL_FORMAT_V2_R2_PREFIX = 'live-recordings/';

export interface DualFormatV2Config {
  /** Master feature flag — MUST remain false until phased rollout is verified. */
  enabled: boolean;
  maxWsChunkBytes: number;
  ffmpegStdinHighWaterBytes: number;
  ffmpegStdinCriticalBytes: number;
  r2RecordingsPrefix: string;
  signedDownloadUrlTtlSeconds: number;
  portraitProfile: DualFormatV2PortraitProfile;
  recordingProfile: DualFormatV2RecordingProfile;
  gracefulStopTimeoutMs: number;
  forceKillTimeoutMs: number;
  wsTicketTtlMs: number;
}

export interface DualFormatV2ConfigValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

function parseBooleanFlag(raw: string | undefined, fallback: boolean): boolean {
  if (!raw) return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  return fallback;
}

function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  maxAllowed?: number
): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return maxAllowed !== undefined ? Math.min(parsed, maxAllowed) : parsed;
}

export const DUAL_FORMAT_V2_HARD_LIMITS = {
  MAX_WS_CHUNK_BYTES: 10 * 1024 * 1024, // 10 MiB
  MAX_STDIN_HIGH_WATER_BYTES: 8 * 1024 * 1024, // 8 MiB
  MAX_STDIN_CRITICAL_BYTES: 32 * 1024 * 1024, // 32 MiB
  MAX_RECORDING_BYTES: 8 * 1024 * 1024 * 1024, // 8 GiB
  MAX_DURATION_SECONDS: 6 * 60 * 60, // 6 hours
  MAX_PORTRAIT_BITRATE_KBPS: 6000,
  MIN_PORTRAIT_BITRATE_KBPS: 800,
} as const;

export function resolveDualFormatV2Config(
  envMap: Record<string, string | undefined> = process.env
): DualFormatV2Config {
  const tempDir =
    envMap[DUAL_FORMAT_V2_ENV_KEYS.TEMP_DIR]?.trim() ||
    path.join(os.tmpdir(), 'jeenex-dual-format-v2');

  const rawLatency = envMap[DUAL_FORMAT_V2_ENV_KEYS.YOUTUBE_LATENCY_MODE]?.trim();
  const latencyMode: DualFormatV2PortraitProfile['latencyMode'] =
    rawLatency === 'low' || rawLatency === 'normal' || rawLatency === 'ultraLow'
      ? rawLatency
      : 'ultraLow';

  const rawPreset = envMap[DUAL_FORMAT_V2_ENV_KEYS.PORTRAIT_PRESET]?.trim();
  const preset: DualFormatV2PortraitProfile['preset'] =
    rawPreset === 'ultrafast' || rawPreset === 'superfast' || rawPreset === 'veryfast'
      ? rawPreset
      : 'superfast';

  const rawFps = parsePositiveInt(envMap[DUAL_FORMAT_V2_ENV_KEYS.PORTRAIT_FPS], 30, 30);
  const frameRate: 24 | 30 = rawFps <= 24 ? 24 : 30;

  return {
    // Default OFF: production traffic continues using existing pipeline until explicitly enabled.
    enabled: parseBooleanFlag(envMap[DUAL_FORMAT_V2_ENV_KEYS.ENABLED], false),
    maxWsChunkBytes: parsePositiveInt(
      envMap[DUAL_FORMAT_V2_ENV_KEYS.MAX_WS_CHUNK_BYTES],
      5 * 1024 * 1024,
      DUAL_FORMAT_V2_HARD_LIMITS.MAX_WS_CHUNK_BYTES
    ),
    ffmpegStdinHighWaterBytes: parsePositiveInt(
      envMap[DUAL_FORMAT_V2_ENV_KEYS.FFMPEG_STDIN_HIGH_WATER_BYTES],
      1 * 1024 * 1024,
      DUAL_FORMAT_V2_HARD_LIMITS.MAX_STDIN_HIGH_WATER_BYTES
    ),
    ffmpegStdinCriticalBytes: parsePositiveInt(
      envMap[DUAL_FORMAT_V2_ENV_KEYS.FFMPEG_STDIN_CRITICAL_BYTES],
      4 * 1024 * 1024,
      DUAL_FORMAT_V2_HARD_LIMITS.MAX_STDIN_CRITICAL_BYTES
    ),
    r2RecordingsPrefix:
      envMap[DUAL_FORMAT_V2_ENV_KEYS.R2_RECORDINGS_PREFIX]?.trim() ||
      DEFAULT_DUAL_FORMAT_V2_R2_PREFIX,
    signedDownloadUrlTtlSeconds: Math.min(
      Math.max(
        parsePositiveInt(envMap[DUAL_FORMAT_V2_ENV_KEYS.SIGNED_DOWNLOAD_TTL_SECONDS], 1800, 3600),
        60
      ),
      3600
    ),
    portraitProfile: {
      width: 720,
      height: 1280,
      frameRate,
      videoBitrateKbps: Math.max(
        DUAL_FORMAT_V2_HARD_LIMITS.MIN_PORTRAIT_BITRATE_KBPS,
        parsePositiveInt(
          envMap[DUAL_FORMAT_V2_ENV_KEYS.PORTRAIT_BITRATE_KBPS],
          2500,
          DUAL_FORMAT_V2_HARD_LIMITS.MAX_PORTRAIT_BITRATE_KBPS
        )
      ),
      audioBitrateKbps: 128,
      gopSeconds: 2,
      preset,
      latencyMode,
    },
    recordingProfile: {
      preferredTempContainer: 'mkv',
      preferredFinalContainer: 'mp4',
      preferStreamCopy: true,
      maxTempFileBytes: parsePositiveInt(
        envMap[DUAL_FORMAT_V2_ENV_KEYS.MAX_RECORDING_BYTES],
        4 * 1024 * 1024 * 1024, // 4 GiB hard safeguard
        DUAL_FORMAT_V2_HARD_LIMITS.MAX_RECORDING_BYTES
      ),
      maxDurationSeconds: parsePositiveInt(
        envMap[DUAL_FORMAT_V2_ENV_KEYS.MAX_DURATION_SECONDS],
        4 * 60 * 60, // 4 hours max per live session
        DUAL_FORMAT_V2_HARD_LIMITS.MAX_DURATION_SECONDS
      ),
      tempDirectory: tempDir,
    },
    gracefulStopTimeoutMs: 5000,
    forceKillTimeoutMs: 3500,
    wsTicketTtlMs: 2 * 60 * 1000,
  };
}

export function validateDualFormatV2Config(
  config: DualFormatV2Config
): DualFormatV2ConfigValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!config.r2RecordingsPrefix.endsWith('/')) {
    errors.push('r2RecordingsPrefix must end with a trailing slash (e.g. "live-recordings/").');
  }
  if (
    config.r2RecordingsPrefix.startsWith('/') ||
    config.r2RecordingsPrefix.includes('..') ||
    config.r2RecordingsPrefix.includes('\\') ||
    config.r2RecordingsPrefix.includes('//') ||
    /[\x00-\x1f\x7f]/.test(config.r2RecordingsPrefix)
  ) {
    errors.push('r2RecordingsPrefix must be a safe relative object key prefix.');
  } else if (!config.r2RecordingsPrefix.startsWith(DEFAULT_DUAL_FORMAT_V2_R2_PREFIX)) {
    errors.push(`r2RecordingsPrefix must stay inside "${DEFAULT_DUAL_FORMAT_V2_R2_PREFIX}".`);
  }

  const tempDir = config.recordingProfile.tempDirectory?.trim() ?? '';
  if (!tempDir || /[\x00-\x1f\x7f]/.test(tempDir)) {
    errors.push('recordingProfile.tempDirectory must be a non-empty valid directory path.');
  } else {
    const resolvedTemp = path.resolve(tempDir);
    const allowedRoots = new Set<string>([path.resolve(os.tmpdir()), '/tmp', '/private/tmp']);
    const insideAllowedTemp = Array.from(allowedRoots).some(
      (root) => resolvedTemp === root || resolvedTemp.startsWith(`${root}${path.sep}`)
    );
    if (!insideAllowedTemp) {
      warnings.push(
        'recordingProfile.tempDirectory is outside the standard OS temp directory; confirm disk quota and cleanup permissions.'
      );
    }
  }

  if (
    config.maxWsChunkBytes <= 0 ||
    config.maxWsChunkBytes > DUAL_FORMAT_V2_HARD_LIMITS.MAX_WS_CHUNK_BYTES
  ) {
    errors.push('maxWsChunkBytes exceeds safe upper bound (10 MiB).');
  }
  if (
    config.recordingProfile.maxTempFileBytes <= 0 ||
    config.recordingProfile.maxTempFileBytes > DUAL_FORMAT_V2_HARD_LIMITS.MAX_RECORDING_BYTES
  ) {
    errors.push('maxTempFileBytes exceeds safe upper bound (8 GiB).');
  }
  if (
    config.recordingProfile.maxDurationSeconds <= 0 ||
    config.recordingProfile.maxDurationSeconds > DUAL_FORMAT_V2_HARD_LIMITS.MAX_DURATION_SECONDS
  ) {
    errors.push('maxDurationSeconds exceeds safe upper bound (6 hours).');
  }
  if (config.ffmpegStdinCriticalBytes <= config.ffmpegStdinHighWaterBytes) {
    errors.push('ffmpegStdinCriticalBytes must exceed ffmpegStdinHighWaterBytes.');
  }
  if (
    config.portraitProfile.videoBitrateKbps < DUAL_FORMAT_V2_HARD_LIMITS.MIN_PORTRAIT_BITRATE_KBPS ||
    config.portraitProfile.videoBitrateKbps > DUAL_FORMAT_V2_HARD_LIMITS.MAX_PORTRAIT_BITRATE_KBPS
  ) {
    warnings.push('portraitProfile.videoBitrateKbps is outside the recommended 800–6000 kbps range.');
  }
  if (config.recordingProfile.preferredTempContainer !== 'mkv') {
    errors.push('preferredTempContainer must remain "mkv" for crash-resilient sequential writes.');
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

export function getPublicDualFormatV2ConfigSnapshot(config: DualFormatV2Config): {
  enabled: boolean;
  architectureVersion: '2.0';
  liveOutputResolution: string;
  liveOutputFps: number;
  recordingTempContainer: string;
  recordingPrefersStreamCopy: boolean;
} {
  return {
    enabled: config.enabled,
    architectureVersion: '2.0',
    liveOutputResolution: `${config.portraitProfile.width}x${config.portraitProfile.height}`,
    liveOutputFps: config.portraitProfile.frameRate,
    recordingTempContainer: config.recordingProfile.preferredTempContainer,
    recordingPrefersStreamCopy: config.recordingProfile.preferStreamCopy,
  };
}
