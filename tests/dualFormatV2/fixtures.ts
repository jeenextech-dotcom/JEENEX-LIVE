/**
 * JEENEX LIVE – Dual Format 2.0 Isolated Test Fixtures & Local FFmpeg Probe
 *
 * Test-only utility module. Does not touch any production source files.
 */

import {execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import type {DualFormatV2IngestMediaInfo} from '../../backend/src/services/live/dualFormatV2/types.ts';

const execFileAsync = promisify(execFile);

export const V2_MEDIA_FIXTURES = {
  H264_AAC_16X9_720P: {
    container: 'mkv',
    videoCodec: 'h264',
    audioCodec: 'aac',
    width: 1280,
    height: 720,
    frameRate: 30,
    rotationDegrees: 0,
  },
  H264_OPUS_16X9_720P: {
    container: 'webm',
    videoCodec: 'h264',
    audioCodec: 'opus',
    width: 1280,
    height: 720,
    frameRate: 30,
    rotationDegrees: 0,
  },
  VP8_OPUS_WEBM_16X9_720P: {
    container: 'webm',
    videoCodec: 'vp8',
    audioCodec: 'opus',
    width: 1280,
    height: 720,
    frameRate: 24,
    rotationDegrees: 0,
  },
  H264_NO_AUDIO_16X9_720P: {
    container: 'mkv',
    videoCodec: 'h264',
    audioCodec: 'unknown',
    width: 1280,
    height: 720,
    frameRate: 30,
    rotationDegrees: 0,
  },
  H264_AAC_16X9_1080P: {
    container: 'mkv',
    videoCodec: 'h264',
    audioCodec: 'aac',
    width: 1920,
    height: 1080,
    frameRate: 30,
    rotationDegrees: 0,
  },
} satisfies Record<string, DualFormatV2IngestMediaInfo>;

export interface LocalFfmpegCapabilities {
  available: boolean;
  ffmpegPath: string | null;
  ffprobePath: string | null;
  versionMajor: number | null;
  versionRaw: string | null;
  hasLibx264: boolean;
  hasLibvpx: boolean;
  hasLibopus: boolean;
  hasAac: boolean;
  supportsFpsModeFlag: boolean;
}

let cachedCaps: LocalFfmpegCapabilities | null = null;

export async function detectLocalFfmpeg(): Promise<LocalFfmpegCapabilities> {
  if (cachedCaps) return cachedCaps;

  try {
    const {stdout: versionOut} = await execFileAsync('ffmpeg', ['-hide_banner', '-version'], {
      timeout: 5000,
    });
    await execFileAsync('ffprobe', ['-hide_banner', '-version'], {timeout: 5000});
    const {stdout: encodersOut} = await execFileAsync('ffmpeg', ['-hide_banner', '-encoders'], {
      timeout: 5000,
    });

    const firstLine = versionOut.split('\n')[0]?.trim() ?? '';
    const verMatch = /ffmpeg version n?(\d+)\./i.exec(firstLine);
    const versionMajor = verMatch?.[1] ? Number.parseInt(verMatch[1], 10) : null;

    cachedCaps = {
      available: true,
      ffmpegPath: 'ffmpeg',
      ffprobePath: 'ffprobe',
      versionMajor,
      versionRaw: firstLine,
      hasLibx264: /\blibx264\b/.test(encodersOut),
      hasLibvpx: /\blibvpx\b/.test(encodersOut),
      hasLibopus: /\blibopus\b/.test(encodersOut),
      hasAac: /\baac\b/.test(encodersOut),
      // -fps_mode was introduced in FFmpeg 5.1; FFmpeg 4.x uses -vsync.
      supportsFpsModeFlag: versionMajor !== null && versionMajor >= 5,
    };
  } catch {
    cachedCaps = {
      available: false,
      ffmpegPath: null,
      ffprobePath: null,
      versionMajor: null,
      versionRaw: null,
      hasLibx264: false,
      hasLibvpx: false,
      hasLibopus: false,
      hasAac: false,
      supportsFpsModeFlag: false,
    };
  }

  return cachedCaps;
}

/**
 * Adapts FFmpeg 5.1+ `-fps_mode` flag strictly for local FFmpeg 4.x test runs
 * without mutating production code.
 */
export function adaptFfmpegArgsForLocalVersion(
  args: string[],
  caps: LocalFfmpegCapabilities
): string[] {
  if (caps.supportsFpsModeFlag) return [...args];
  return args.map((arg) => (arg === '-fps_mode' ? '-vsync' : arg));
}

export async function createV2TestTempDir(prefix = 'jeenex-v2-test-'): Promise<{
  dir: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  return {
    dir,
    cleanup: async () => {
      await fs.rm(dir, {recursive: true, force: true});
    },
  };
}

export interface ProbedMediaInfo {
  formatName: string;
  durationSeconds: number;
  sizeBytes: number;
  video: {
    codecName: string;
    width: number;
    height: number;
    sampleAspectRatio: string | null;
    pixFmt: string | null;
  } | null;
  audio: {
    codecName: string;
    sampleRate: number;
    channels: number;
  } | null;
}

export async function probeMediaFile(filePath: string): Promise<ProbedMediaInfo> {
  const {stdout} = await execFileAsync(
    'ffprobe',
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      filePath,
    ],
    {timeout: 10_000}
  );

  const parsed = JSON.parse(stdout) as {
    format?: {format_name?: string; duration?: string; size?: string};
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      sample_aspect_ratio?: string;
      pix_fmt?: string;
      sample_rate?: string;
      channels?: number;
    }>;
  };

  const vStream = parsed.streams?.find((s) => s.codec_type === 'video');
  const aStream = parsed.streams?.find((s) => s.codec_type === 'audio');

  return {
    formatName: parsed.format?.format_name ?? '',
    durationSeconds: Number.parseFloat(parsed.format?.duration ?? '0') || 0,
    sizeBytes: Number.parseInt(parsed.format?.size ?? '0', 10) || 0,
    video: vStream
      ? {
          codecName: vStream.codec_name ?? '',
          width: vStream.width ?? 0,
          height: vStream.height ?? 0,
          sampleAspectRatio: vStream.sample_aspect_ratio ?? null,
          pixFmt: vStream.pix_fmt ?? null,
        }
      : null,
    audio: aStream
      ? {
          codecName: aStream.codec_name ?? '',
          sampleRate: Number.parseInt(aStream.sample_rate ?? '0', 10) || 0,
          channels: aStream.channels ?? 0,
        }
      : null,
  };
}

export type SyntheticSourceKind = 'h264_aac' | 'h264_opus' | 'vp8_opus' | 'h264_no_audio';

/**
 * Generates a short 1-second 16:9 synthetic media fixture using FFmpeg lavfi.
 * Uses 640x360 source by default for fast CI execution while preserving exact 16:9 geometry.
 */
export async function generateSynthetic16x9Source(params: {
  dir: string;
  kind: SyntheticSourceKind;
  width?: number;
  height?: number;
  durationSeconds?: number;
}): Promise<string> {
  const width = params.width ?? 640;
  const height = params.height ?? 360;
  const duration = params.durationSeconds ?? 1;
  const baseArgs = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=${width}x${height}:rate=30:duration=${duration}`,
  ];

  let outPath: string;
  let extraArgs: string[];

  switch (params.kind) {
    case 'h264_aac':
      outPath = path.join(params.dir, `src_${params.kind}.mkv`);
      extraArgs = [
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=440:sample_rate=44100:duration=${duration}`,
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-g',
        '30',
        '-c:a',
        'aac',
        '-b:a',
        '96k',
        '-ac',
        '2',
        '-f',
        'matroska',
        outPath,
      ];
      break;
    case 'h264_opus':
      outPath = path.join(params.dir, `src_${params.kind}.mkv`);
      extraArgs = [
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=440:sample_rate=48000:duration=${duration}`,
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-g',
        '30',
        '-c:a',
        'libopus',
        '-b:a',
        '64k',
        '-ac',
        '2',
        '-f',
        'matroska',
        outPath,
      ];
      break;
    case 'vp8_opus':
      outPath = path.join(params.dir, `src_${params.kind}.webm`);
      extraArgs = [
        '-f',
        'lavfi',
        '-i',
        `sine=frequency=440:sample_rate=48000:duration=${duration}`,
        '-c:v',
        'libvpx',
        '-deadline',
        'realtime',
        '-cpu-used',
        '8',
        '-b:v',
        '600k',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'libopus',
        '-b:a',
        '64k',
        '-ac',
        '2',
        '-f',
        'webm',
        outPath,
      ];
      break;
    case 'h264_no_audio':
      outPath = path.join(params.dir, `src_${params.kind}.mkv`);
      extraArgs = [
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-g',
        '30',
        '-an',
        '-f',
        'matroska',
        outPath,
      ];
      break;
  }

  await execFileAsync('ffmpeg', [...baseArgs, ...extraArgs], {timeout: 20_000});
  return outPath;
}

/** Minimal valid WebM EBML header magic bytes (0x1A 0x45 0xDF 0xA3). */
export const WEBM_EBML_HEADER_MAGIC = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]);
