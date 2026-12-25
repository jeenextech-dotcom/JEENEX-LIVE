/**
 * JEENEX LIVE – Dual Format 2.0 Output B: 9:16 Portrait Encoder Contract (Scaffold Only)
 *
 * Encodes a genuine centered 9:16 Portrait broadcast (720x1280 initially) from
 * the single incoming 16:9 Landscape input using libx264 + AAC with low-latency
 * CBR/GOP settings suitable for YouTube RTMPS Live.
 */

import type {DualFormatV2PortraitProfile} from './types.js';

export interface PortraitEncodePlan {
  filterExpression: string;
  videoOutputArgs: string[];
  audioOutputArgs: string[];
  targetWidth: number;
  targetHeight: number;
}

export function parseFfmpegMajorVersion(versionOutput: string): number | null {
  const match = /ffmpeg version n?(\d+)\./i.exec(versionOutput);
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * `-fps_mode cfr` was introduced in FFmpeg 5.1; older FFmpeg 4.x builds require `-vsync cfr`.
 * Defaults to `-fps_mode cfr` when targeting the Render Debian Bookworm FFmpeg 5.1+ container.
 */
export function resolveFpsSyncArgs(ffmpegMajorVersion?: number | null): string[] {
  if (ffmpegMajorVersion !== undefined && ffmpegMajorVersion !== null && ffmpegMajorVersion < 5) {
    return ['-vsync', 'cfr'];
  }
  return ['-fps_mode', 'cfr'];
}

export function buildPortraitVideoFilter(
  profile: DualFormatV2PortraitProfile
): string {
  // Crop first in source space to target 9:16 (even pixels, centered), then scale to exact
  // portrait output with SAR 1:1 — avoids upscaling discarded pixels and handles 4:3/16:9/21:9/9:16.
  return `crop='trunc(min(iw,ih*9/16)/2)*2':'trunc(min(ih,iw*16/9)/2)*2':'(iw-ow)/2':'(ih-oh)/2',scale=${profile.width}:${profile.height},setsar=1`;
}

export function buildPortraitEncodePlan(
  profile: DualFormatV2PortraitProfile,
  options?: {ffmpegMajorVersion?: number | null}
): PortraitEncodePlan {
  const clampedBitrate = Math.min(Math.max(profile.videoBitrateKbps, 800), 6000);
  const gopFrames = profile.frameRate * profile.gopSeconds;
  const fpsSyncArgs = resolveFpsSyncArgs(options?.ffmpegMajorVersion);

  return {
    filterExpression: buildPortraitVideoFilter(profile),
    videoOutputArgs: [
      '-c:v',
      'libx264',
      '-preset',
      profile.preset,
      '-tune',
      'zerolatency',
      '-pix_fmt',
      'yuv420p',
      '-bf',
      '0',
      ...fpsSyncArgs,
      '-r',
      String(profile.frameRate),
      '-g',
      String(gopFrames),
      '-keyint_min',
      String(gopFrames),
      '-sc_threshold',
      '0',
      '-b:v',
      `${clampedBitrate}k`,
      '-maxrate',
      `${clampedBitrate}k`,
      '-bufsize',
      `${clampedBitrate * 2}k`,
    ],
    audioOutputArgs: [
      '-c:a',
      'aac',
      '-b:a',
      `${profile.audioBitrateKbps}k`,
      '-ar',
      '44100',
      '-ac',
      '2',
    ],
    targetWidth: profile.width,
    targetHeight: profile.height,
  };
}

export interface DualFormatV2PortraitEncoder {
  plan(
    profile: DualFormatV2PortraitProfile,
    options?: {ffmpegMajorVersion?: number | null}
  ): PortraitEncodePlan;
}
