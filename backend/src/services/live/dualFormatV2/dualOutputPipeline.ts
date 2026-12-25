/**
 * JEENEX LIVE – Dual Format 2.0 Single-Input / Dual-Output FFmpeg Pipeline Contract (Scaffold Only)
 *
 * Maps ONE incoming 16:9 pipe:0 stream into TWO independent outputs inside a
 * single managed FFmpeg process:
 *   - Output A: 16:9 Recording (stream-copy preferred -> crash-resilient temp MKV)
 *   - Output B: 9:16 Portrait Live (center-crop 720x1280 H.264/AAC -> YouTube RTMPS FLV)
 *
 * Not activated in production yet.
 */

import {buildPortraitEncodePlan} from './portraitEncoder.js';
import {resolveRecordingCopyPlan, type ContainerCopyPlan} from './recordingManager.js';
import type {
  DualFormatV2IngestMediaInfo,
  DualFormatV2PortraitProfile,
  DualFormatV2RecordingProfile,
} from './types.js';
import {isValidYouTubeRtmpTargetUrl} from './youtubeRtmpPublisher.js';

export interface DualOutputPipelineInput {
  ingestInfo: DualFormatV2IngestMediaInfo;
  enableRecording: boolean;
  recordingTempFilePath: string | null;
  recordingProfile: DualFormatV2RecordingProfile;
  enableYouTubeLive: boolean;
  youtubeRtmpsIngestUrl: string | null;
  portraitProfile: DualFormatV2PortraitProfile;
  ffmpegMajorVersion?: number | null;
}

export interface DualOutputPipelinePlan {
  ffmpegArgs: string[];
  hasOutputARecording: boolean;
  hasOutputBYouTube: boolean;
  recordingCopyPlan: ContainerCopyPlan | null;
  portraitTargetResolution: string | null;
}

export function buildDualOutputPipelinePlan(
  input: DualOutputPipelineInput
): DualOutputPipelinePlan {
  if (!input.enableRecording && !input.enableYouTubeLive) {
    throw new Error('At least one Dual Format 2.0 output (16:9 recording or 9:16 YouTube Live) must be enabled.');
  }
  if (input.enableRecording && !input.recordingTempFilePath) {
    throw new Error('recordingTempFilePath is required when Output A (16:9 recording) is enabled.');
  }
  if (input.enableYouTubeLive) {
    if (!input.youtubeRtmpsIngestUrl || !isValidYouTubeRtmpTargetUrl(input.youtubeRtmpsIngestUrl)) {
      throw new Error('A valid YouTube RTMP/RTMPS URL is required when Output B is enabled.');
    }
  }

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
  ];

  let recordingCopyPlan: ContainerCopyPlan | null = null;
  if (input.enableRecording && input.recordingTempFilePath) {
    recordingCopyPlan = resolveRecordingCopyPlan({
      videoCodec: input.ingestInfo.videoCodec,
      audioCodec: input.ingestInfo.audioCodec,
      preferredFinalContainer: input.recordingProfile.preferredFinalContainer,
      preferStreamCopy: input.recordingProfile.preferStreamCopy,
    });
    // Output A – 16:9 recording (independent map, copy preferred, temp MKV).
    args.push(
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      ...recordingCopyPlan.ffmpegTempOutputArgs,
      input.recordingTempFilePath
    );
  }

  let portraitTargetResolution: string | null = null;
  if (input.enableYouTubeLive && input.youtubeRtmpsIngestUrl) {
    const encodePlan = buildPortraitEncodePlan(input.portraitProfile, {
      ffmpegMajorVersion: input.ffmpegMajorVersion,
    });
    portraitTargetResolution = `${encodePlan.targetWidth}x${encodePlan.targetHeight}`;
    // Output B – 9:16 Portrait YouTube Live (independent map + center crop + H.264/AAC FLV).
    args.push(
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-vf',
      encodePlan.filterExpression,
      ...encodePlan.videoOutputArgs,
      ...encodePlan.audioOutputArgs,
      '-flush_packets',
      '1',
      '-f',
      'flv',
      input.youtubeRtmpsIngestUrl
    );
  }

  return {
    ffmpegArgs: args,
    hasOutputARecording: Boolean(input.enableRecording && input.recordingTempFilePath),
    hasOutputBYouTube: Boolean(input.enableYouTubeLive && input.youtubeRtmpsIngestUrl),
    recordingCopyPlan,
    portraitTargetResolution,
  };
}
