import {spawn, execFile, type ChildProcessWithoutNullStreams} from 'node:child_process';
import {promisify} from 'node:util';
import {getEnv} from '../../config/env.js';
import type {PlatformId} from '../../types/publishing.js';
import {logger} from '../../utils/logger.js';

const execFileAsync = promisify(execFile);

export interface FfmpegRelayCapabilities {
  available: boolean;
  binaryPath: string | null;
  rtmpsSupported: boolean;
  rtmpSupported: boolean;
  flvSupported: boolean;
  teeSupported: boolean;
  libx264Supported: boolean;
  aacSupported: boolean;
  reason: string | null;
}

export interface LiveRelayTarget {
  platform: PlatformId;
  rtmpUrl: string;
}

export interface LiveRelayMetrics {
  sessionId: string;
  active: boolean;
  startedAt: string | null;
  chunksReceived: number;
  bytesReceived: number;
  lastChunkAt: string | null;
  targetPlatforms: PlatformId[];
  exitCode: number | null;
  exitSignal: string | null;
  lastError: string | null;
}

export interface StartLiveRelayInput {
  sessionId: string;
  targets: LiveRelayTarget[];
  resolution?: '480p' | '720p' | '1080p';
  aspectRatio?: '9:16' | '16:9';
  bitrateKbps?: number;
  onExit?: (info: {code: number | null; signal: string | null; error: string | null}) => void;
}

let cachedCapabilities: {
  binaryHint: string | undefined;
  checkedAtMs: number;
  result: FfmpegRelayCapabilities;
} | null = null;

const CAPABILITY_CACHE_TTL_MS = 60_000;

/**
 * Scrubs stream keys and ingest paths from any rtmp:// or rtmps:// URLs before logging or returning errors.
 */
export function scrubRtmpSecretsFromText(text: string): string {
  return text.replace(/(rtmps?:\/\/[^/\s]+\/[^/\s]+\/)([^\s"']+)/gi, '$1[REDACTED_KEY]');
}

function validateSafeTargetUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'rtmps:' && parsed.protocol !== 'rtmp:') {
    throw new Error(`Unsupported RTMP protocol: ${parsed.protocol}`);
  }
  if (!parsed.hostname) {
    throw new Error('Missing RTMP ingest hostname.');
  }
  if (/[\s[\]|"'\\]/.test(rawUrl)) {
    throw new Error('RTMP ingest URL contains unsafe muxer characters.');
  }
  return parsed.toString();
}

export async function detectFfmpegRelayCapabilities(
  forceRefresh = false,
  customBinaryPath?: string
): Promise<FfmpegRelayCapabilities> {
  const env = getEnv();
  const binaryHint = customBinaryPath?.trim() || env.FFMPEG_PATH?.trim() || 'ffmpeg';

  if (
    !forceRefresh &&
    cachedCapabilities &&
    cachedCapabilities.binaryHint === binaryHint &&
    Date.now() - cachedCapabilities.checkedAtMs < CAPABILITY_CACHE_TTL_MS
  ) {
    return cachedCapabilities.result;
  }

  try {
    const {stdout: protocolsOut} = await execFileAsync(binaryHint, ['-hide_banner', '-protocols'], {
      timeout: 5000,
    });
    const {stdout: muxersOut} = await execFileAsync(binaryHint, ['-hide_banner', '-muxers'], {
      timeout: 5000,
    });
    const {stdout: encodersOut} = await execFileAsync(binaryHint, ['-hide_banner', '-encoders'], {
      timeout: 5000,
    });

    const protocolsLower = protocolsOut.toLowerCase();
    const muxersLower = muxersOut.toLowerCase();
    const encodersLower = encodersOut.toLowerCase();

    const rtmpsSupported = /\brtmps\b/.test(protocolsLower);
    const rtmpSupported = /\brtmp\b/.test(protocolsLower);
    const flvSupported = /\bflv\b/.test(muxersLower);
    const teeSupported = /\btee\b/.test(muxersLower);
    const libx264Supported = /\blibx264\b/.test(encodersLower);
    const aacSupported = /\baac\b/.test(encodersLower);

    const missing: string[] = [];
    if (!rtmpsSupported) missing.push('rtmps TLS protocol');
    if (!flvSupported) missing.push('flv muxer');
    if (!libx264Supported) missing.push('libx264 encoder');
    if (!aacSupported) missing.push('aac audio encoder');

    const available = missing.length === 0;
    const result: FfmpegRelayCapabilities = {
      available,
      binaryPath: binaryHint,
      rtmpsSupported,
      rtmpSupported,
      flvSupported,
      teeSupported,
      libx264Supported,
      aacSupported,
      reason: available
        ? null
        : `FFmpeg binary at "${binaryHint}" is missing required streaming capabilities: ${missing.join(', ')}.`,
    };

    cachedCapabilities = {
      binaryHint,
      checkedAtMs: Date.now(),
      result,
    };
    return result;
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'FFmpeg executable not found';
    const result: FfmpegRelayCapabilities = {
      available: false,
      binaryPath: null,
      rtmpsSupported: false,
      rtmpSupported: false,
      flvSupported: false,
      teeSupported: false,
      libx264Supported: false,
      aacSupported: false,
      reason: `FFmpeg with RTMPS/TLS support is not available on this backend host (${msg}). Live browser-to-RTMP relay requires FFmpeg on the backend host (for Render, deploy the backend service with backend/Dockerfile or set FFMPEG_PATH).`,
    };

    cachedCapabilities = {
      binaryHint,
      checkedAtMs: Date.now(),
      result,
    };
    return result;
  }
}

export function buildFfmpegRtmpArgs(input: {
  targets: LiveRelayTarget[];
  resolution: '480p' | '720p' | '1080p';
  aspectRatio?: '9:16' | '16:9';
  bitrateKbps: number;
  teeSupported: boolean;
}): string[] {
  const safeTargets = input.targets.map((t) => ({
    platform: t.platform,
    rtmpUrl: validateSafeTargetUrl(t.rtmpUrl),
  }));

  if (safeTargets.length === 0) {
    throw new Error('At least one RTMP destination target is required.');
  }

  const maxWidth =
    input.resolution === '1080p' ? 1920 : input.resolution === '720p' ? 1280 : 854;
  const videoFilter =
    input.aspectRatio === '9:16'
      ? (() => {
          const targetW =
            input.resolution === '1080p' ? 1080 : input.resolution === '720p' ? 720 : 480;
          const targetH =
            input.resolution === '1080p' ? 1920 : input.resolution === '720p' ? 1280 : 854;
          return `scale=w=${targetW}:h=${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH},setsar=1`;
        })()
      : `scale=w='trunc(min(${maxWidth},iw)/2)*2':h=-2:force_original_aspect_ratio=decrease`;
  const clampedBitrate = Math.min(Math.max(input.bitrateKbps, 800), 6000);
  const bufSize = clampedBitrate;

  const args: string[] = [
    '-hide_banner',
    '-loglevel',
    'warning',
    '-fflags',
    '+genpts',
    '-probesize',
    '512k',
    '-analyzeduration',
    '1000000',
    '-max_delay',
    '0',
    '-i',
    'pipe:0',
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-vf',
    videoFilter,
    '-c:v',
    'libx264',
    '-preset',
    'superfast',
    '-tune',
    'zerolatency',
    '-pix_fmt',
    'yuv420p',
    '-bf',
    '0',
    '-fps_mode',
    'cfr',
    '-r',
    '30',
    '-g',
    '60',
    '-keyint_min',
    '60',
    '-sc_threshold',
    '0',
    '-b:v',
    `${clampedBitrate}k`,
    '-maxrate',
    `${clampedBitrate}k`,
    '-bufsize',
    `${bufSize}k`,
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-ar',
    '44100',
    '-ac',
    '2',
    '-flush_packets',
    '1',
  ];

  if (safeTargets.length === 1) {
    args.push('-f', 'flv', safeTargets[0]!.rtmpUrl);
    return args;
  }

  if (!input.teeSupported) {
    throw new Error('FFmpeg tee muxer is required for simultaneous multi-platform RTMPS streaming.');
  }

  const teeSpec = safeTargets
    .map((t) => `[f=flv:onfail=ignore]${t.rtmpUrl}`)
    .join('|');

  args.push('-flags', '+global_header', '-f', 'tee', teeSpec);
  return args;
}

interface ActiveRelayEntry {
  process: ChildProcessWithoutNullStreams;
  metrics: LiveRelayMetrics;
  stderrTail: string[];
  stopping: boolean;
  lastBackpressureWarnAtMs: number;
}

export class LiveRelayProcessManager {
  private activeRelays = new Map<string, ActiveRelayEntry>();

  public async startRelay(input: StartLiveRelayInput): Promise<LiveRelayMetrics> {
    if (this.activeRelays.has(input.sessionId)) {
      throw new Error(`Relay already active for session ${input.sessionId}`);
    }

    const caps = await detectFfmpegRelayCapabilities();
    if (!caps.available || !caps.binaryPath) {
      throw new Error(caps.reason ?? 'FFmpeg relay is unavailable on this server.');
    }

    const resolution = input.resolution ?? '720p';
    const bitrateKbps =
      input.bitrateKbps ??
      (resolution === '1080p' ? 4000 : resolution === '720p' ? 2500 : 1500);

    const args = buildFfmpegRtmpArgs({
      targets: input.targets,
      resolution,
      aspectRatio: input.aspectRatio ?? '16:9',
      bitrateKbps,
      teeSupported: caps.teeSupported,
    });

    const child = spawn(caps.binaryPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });

    const metrics: LiveRelayMetrics = {
      sessionId: input.sessionId,
      active: true,
      startedAt: new Date().toISOString(),
      chunksReceived: 0,
      bytesReceived: 0,
      lastChunkAt: null,
      targetPlatforms: input.targets.map((t) => t.platform),
      exitCode: null,
      exitSignal: null,
      lastError: null,
    };

    const entry: ActiveRelayEntry = {
      process: child,
      metrics,
      stderrTail: [],
      stopping: false,
      lastBackpressureWarnAtMs: 0,
    };
    this.activeRelays.set(input.sessionId, entry);

    child.stdin.on('error', (err) => {
      if (!entry.stopping) {
        entry.metrics.lastError = scrubRtmpSecretsFromText(err.message);
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      const cleaned = scrubRtmpSecretsFromText(chunk).trim();
      if (!cleaned) return;
      entry.stderrTail.push(cleaned);
      if (entry.stderrTail.length > 15) {
        entry.stderrTail.shift();
      }
      entry.metrics.lastError = cleaned.slice(0, 280);
    });

    child.on('error', (err) => {
      entry.metrics.active = false;
      entry.metrics.lastError = scrubRtmpSecretsFromText(err.message);
      logger.error('FFmpeg relay spawn/runtime error', {
        sessionId: input.sessionId,
        error: entry.metrics.lastError,
      });
    });

    child.on('close', (code, signal) => {
      entry.metrics.active = false;
      entry.metrics.exitCode = code;
      entry.metrics.exitSignal = signal;
      const errMsg =
        !entry.stopping && code !== 0
          ? entry.metrics.lastError || `FFmpeg relay exited unexpectedly with code ${code}`
          : null;
      if (errMsg) {
        entry.metrics.lastError = errMsg;
      }
      logger.info('FFmpeg live relay stopped', {
        sessionId: input.sessionId,
        code,
        signal,
        chunksReceived: entry.metrics.chunksReceived,
        bytesReceived: entry.metrics.bytesReceived,
      });
      input.onExit?.({code, signal, error: errMsg});
    });

    logger.info('FFmpeg live relay started', {
      sessionId: input.sessionId,
      resolution,
      bitrateKbps,
      targetPlatforms: metrics.targetPlatforms,
    });

    return {...metrics};
  }

  public writeChunk(sessionId: string, data: Buffer): boolean {
    const entry = this.activeRelays.get(sessionId);
    if (!entry || !entry.metrics.active || entry.stopping) {
      return false;
    }
    if (!entry.process.stdin.writable || entry.process.stdin.writableEnded) {
      return false;
    }
    entry.metrics.chunksReceived += 1;
    entry.metrics.bytesReceived += data.byteLength;
    entry.metrics.lastChunkAt = new Date().toISOString();
    try {
      const backlogBytes = entry.process.stdin.writableLength;
      if (backlogBytes > 1_048_576) {
        const nowMs = Date.now();
        if (nowMs - entry.lastBackpressureWarnAtMs >= 5000) {
          entry.lastBackpressureWarnAtMs = nowMs;
          logger.warn('FFmpeg live relay stdin backlog exceeds 1 MiB', {
            sessionId,
            backlogBytes,
            chunksReceived: entry.metrics.chunksReceived,
          });
        }
      }
      entry.process.stdin.write(data);
      return true;
    } catch (error) {
      entry.metrics.lastError = scrubRtmpSecretsFromText(
        error instanceof Error ? error.message : 'Failed writing frame to FFmpeg stdin.'
      );
      return false;
    }
  }

  public async stopRelay(sessionId: string): Promise<LiveRelayMetrics | null> {
    const entry = this.activeRelays.get(sessionId);
    if (!entry) return null;

    entry.stopping = true;
    const child = entry.process;

    if (entry.metrics.active) {
      await new Promise<void>((resolve) => {
        const forceTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore kill error
          }
          resolve();
        }, 3500);

        child.once('close', () => {
          clearTimeout(forceTimer);
          resolve();
        });

        try {
          if (child.stdin.writable) {
            child.stdin.end();
          }
          child.kill('SIGTERM');
        } catch {
          clearTimeout(forceTimer);
          resolve();
        }
      });
    }

    const snapshot = {...entry.metrics};
    this.activeRelays.delete(sessionId);
    return snapshot;
  }

  public getRelayMetrics(sessionId: string): LiveRelayMetrics | null {
    const entry = this.activeRelays.get(sessionId);
    return entry ? {...entry.metrics} : null;
  }
}

const sharedRelayManager = new LiveRelayProcessManager();

export function getSharedLiveRelayManager(): LiveRelayProcessManager {
  return sharedRelayManager;
}
