/**
 * JEENEX LIVE – Dual Format 2.0 Output A: 16:9 Recording Manager Contract (Scaffold Only)
 *
 * Key design rule:
 *   NEVER assume `-c copy` from arbitrary WebM (VP8/VP9/Opus) produces a valid MP4!
 *   - Temporary capture uses Matroska (.mkv) because sequential writes remain readable
 *     even if a process terminates unexpectedly (unlike unfinalized MP4 moov atoms).
 *   - Finalization selects stream-copy remuxing ONLY when video/audio codecs are
 *     officially supported by the target container.
 */

import path from 'node:path';
import type {
  DualFormatV2AudioCodec,
  DualFormatV2ContainerFormat,
  DualFormatV2RecordingArtifact,
  DualFormatV2RecordingProfile,
  DualFormatV2VideoCodec,
} from './types.js';

export interface ContainerCopyPlan {
  tempContainer: 'mkv';
  finalContainer: DualFormatV2ContainerFormat;
  canCopyVideoDirectly: boolean;
  canCopyAudioDirectly: boolean;
  requiresPostFinalizeRemux: boolean;
  requiresPostFinalizeAudioTranscode: boolean;
  requiresPostFinalizeVideoTranscode: boolean;
  ffmpegTempOutputArgs: string[];
  notes: string;
}

/**
 * Evaluates container/codec compatibility before choosing `-c copy` for Output A.
 * Prevents broken MP4 outputs when the browser ingests VP8/VP9/Opus inside WebM.
 */
export function resolveRecordingCopyPlan(params: {
  videoCodec: DualFormatV2VideoCodec;
  audioCodec: DualFormatV2AudioCodec;
  preferredFinalContainer: 'mp4' | 'mkv' | 'webm';
  preferStreamCopy: boolean;
}): ContainerCopyPlan {
  const {videoCodec, audioCodec, preferredFinalContainer, preferStreamCopy} = params;

  if (!preferStreamCopy) {
    return {
      tempContainer: 'mkv',
      finalContainer: preferredFinalContainer,
      canCopyVideoDirectly: false,
      canCopyAudioDirectly: false,
      requiresPostFinalizeRemux: preferredFinalContainer !== 'mkv',
      requiresPostFinalizeAudioTranscode: true,
      requiresPostFinalizeVideoTranscode: true,
      ffmpegTempOutputArgs: ['-c:v', 'libx264', '-c:a', 'aac', '-f', 'matroska'],
      notes: 'Explicit re-encode requested; writing crash-resilient MKV temp file.',
    };
  }

  // MP4 strictly supports H.264 video + AAC audio for broad Android/iOS/browser playback.
  if (preferredFinalContainer === 'mp4') {
    const mp4VideoOk = videoCodec === 'h264';
    const mp4AudioOk = audioCodec === 'aac';

    if (mp4VideoOk && mp4AudioOk) {
      return {
        tempContainer: 'mkv',
        finalContainer: 'mp4',
        canCopyVideoDirectly: true,
        canCopyAudioDirectly: true,
        requiresPostFinalizeRemux: true,
        requiresPostFinalizeAudioTranscode: false,
        requiresPostFinalizeVideoTranscode: false,
        ffmpegTempOutputArgs: ['-c:v', 'copy', '-c:a', 'copy', '-f', 'matroska'],
        notes: 'H.264+AAC detected: zero-reencode copy into temp MKV, faststart remux to MP4 after stop.',
      };
    }

    if (mp4VideoOk && audioCodec === 'opus') {
      return {
        tempContainer: 'mkv',
        finalContainer: 'mp4',
        canCopyVideoDirectly: true,
        canCopyAudioDirectly: false,
        requiresPostFinalizeRemux: true,
        requiresPostFinalizeAudioTranscode: true,
        requiresPostFinalizeVideoTranscode: false,
        ffmpegTempOutputArgs: ['-c:v', 'copy', '-c:a', 'copy', '-f', 'matroska'],
        notes: 'H.264 video copied without re-encoding; Opus audio transcodes to AAC during MP4 finalization.',
      };
    }

    // VP8/VP9/AV1/unknown cannot be stream-copied safely into universal MP4 — keep lossless MKV/WebM copy!
    const fallbackContainer: DualFormatV2ContainerFormat =
      videoCodec === 'vp8' || videoCodec === 'vp9' ? 'webm' : 'mkv';
    return {
      tempContainer: 'mkv',
      finalContainer: fallbackContainer,
      canCopyVideoDirectly: true,
      canCopyAudioDirectly: true,
      requiresPostFinalizeRemux: fallbackContainer !== 'mkv',
      requiresPostFinalizeAudioTranscode: false,
      requiresPostFinalizeVideoTranscode: false,
      ffmpegTempOutputArgs: ['-c:v', 'copy', '-c:a', 'copy', '-f', 'matroska'],
      notes:
        `Source codec (${videoCodec}/${audioCodec}) cannot be stream-copied into a valid MP4; preserving original 16:9 copy in ${fallbackContainer.toUpperCase()} without wasting CPU on live re-encoding.`,
    };
  }

  // MKV supports H.264, VP8, VP9, AV1, AAC, and Opus natively with stream copy.
  if (preferredFinalContainer === 'mkv') {
    return {
      tempContainer: 'mkv',
      finalContainer: 'mkv',
      canCopyVideoDirectly: true,
      canCopyAudioDirectly: true,
      requiresPostFinalizeRemux: false,
      requiresPostFinalizeAudioTranscode: false,
      requiresPostFinalizeVideoTranscode: false,
      ffmpegTempOutputArgs: ['-c:v', 'copy', '-c:a', 'copy', '-f', 'matroska'],
      notes: 'MKV supports direct stream copy for H.264/VP8/VP9/AAC/Opus with crash resilience.',
    };
  }

  // WebM supports VP8/VP9/AV1 + Opus only.
  const webmCompatible =
    (videoCodec === 'vp8' || videoCodec === 'vp9' || videoCodec === 'av1') &&
    audioCodec === 'opus';
  return {
    tempContainer: 'mkv',
    finalContainer: webmCompatible ? 'webm' : 'mkv',
    canCopyVideoDirectly: true,
    canCopyAudioDirectly: true,
    requiresPostFinalizeRemux: webmCompatible,
    requiresPostFinalizeAudioTranscode: false,
    requiresPostFinalizeVideoTranscode: false,
    ffmpegTempOutputArgs: ['-c:v', 'copy', '-c:a', 'copy', '-f', 'matroska'],
    notes: webmCompatible
      ? 'VP8/VP9/AV1+Opus copied into temp MKV and remuxed to WebM on finalize.'
      : `Codec pair (${videoCodec}/${audioCodec}) is incompatible with WebM; retaining MKV container.`,
  };
}

export function buildTempRecordingFilePath(
  profile: DualFormatV2RecordingProfile,
  sessionId: string
): string {
  const safeSessionId = sessionId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96) || 'session';
  const resolvedBase = path.resolve(profile.tempDirectory);
  const resolvedTarget = path.resolve(resolvedBase, `${safeSessionId}.source_16x9.mkv`);
  if (!resolvedTarget.startsWith(`${resolvedBase}${path.sep}`)) {
    throw new Error('Resolved temporary recording path escapes configured tempDirectory.');
  }
  return resolvedTarget;
}

export interface DualFormatV2RecordingManager {
  prepareSessionTempPath(sessionId: string, profile: DualFormatV2RecordingProfile): Promise<string>;
  getTempFileSizeBytes(tempFilePath: string): Promise<number>;
  finalizeRecording(params: {
    sessionId: string;
    userId: string;
    title: string;
    tempFilePath: string;
    copyPlan: ContainerCopyPlan;
    durationSeconds: number;
    width: number;
    height: number;
    videoCodec: DualFormatV2VideoCodec;
    audioCodec: DualFormatV2AudioCodec;
  }): Promise<{
    localFinalPath: string;
    artifact: DualFormatV2RecordingArtifact;
  }>;
  cleanupTempFiles(paths: string[]): Promise<void>;
}
