/**
 * JEENEX LIVE – Dual Format 2.0 Core Domain Types (Scaffold Only)
 *
 * Prepared for server-side Single-Input / Dual-Output live processing.
 * Not wired into the active production streaming pipeline yet.
 */

export type DualFormatV2AspectRatio = '16:9' | '9:16';

export type DualFormatV2ContainerFormat = 'webm' | 'mkv' | 'mp4';

export type DualFormatV2VideoCodec = 'h264' | 'vp8' | 'vp9' | 'av1' | 'unknown';

export type DualFormatV2AudioCodec = 'aac' | 'opus' | 'unknown';

export type DualFormatV2OrientationSource =
  | 'viewport'
  | 'screen_orientation_api'
  | 'screen_angle'
  | 'video_dimensions'
  | 'unknown';

export type DualFormatV2SessionState =
  | 'idle'
  | 'initializing'
  | 'awaiting_ingest'
  | 'streaming'
  | 'degraded'
  | 'stopping'
  | 'finalizing_recording'
  | 'uploading_recording'
  | 'completed'
  | 'failed';

export type DualFormatV2OutputStatus =
  | 'pending'
  | 'starting'
  | 'active'
  | 'reconnecting'
  | 'stopping'
  | 'completed'
  | 'failed'
  | 'skipped';

export interface DualFormatV2IngestMediaInfo {
  container: DualFormatV2ContainerFormat;
  videoCodec: DualFormatV2VideoCodec;
  audioCodec: DualFormatV2AudioCodec;
  width: number;
  height: number;
  frameRate: number;
  rotationDegrees: 0 | 90 | 180 | 270;
}

export interface DualFormatV2OrientationState {
  physicalOrientation: 'landscape' | 'portrait';
  rotationDegrees: 0 | 90 | 180 | 270;
  source: DualFormatV2OrientationSource;
  viewportWidth: number;
  viewportHeight: number;
  cameraWidth: number;
  cameraHeight: number;
}

export interface DualFormatV2PortraitProfile {
  width: 720 | 1080;
  height: 1280 | 1920;
  frameRate: 24 | 30;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  gopSeconds: number;
  preset: 'ultrafast' | 'superfast' | 'veryfast';
  latencyMode: 'ultraLow' | 'low' | 'normal';
}

export interface DualFormatV2RecordingProfile {
  preferredTempContainer: 'mkv';
  preferredFinalContainer: 'mp4' | 'mkv' | 'webm';
  preferStreamCopy: boolean;
  maxTempFileBytes: number;
  maxDurationSeconds: number;
  tempDirectory: string;
}

export interface DualFormatV2RecordingArtifact {
  recordingId: string;
  sessionId: string;
  userId: string;
  title: string;
  container: DualFormatV2ContainerFormat;
  mimeType: string;
  fileName: string;
  videoCodec: DualFormatV2VideoCodec;
  audioCodec: DualFormatV2AudioCodec;
  usedStreamCopyVideo: boolean;
  usedStreamCopyAudio: boolean;
  width: number;
  height: number;
  durationSeconds: number;
  sizeBytes: number;
  sha256Hex: string | null;
  r2ObjectKey: string | null;
  r2MetaObjectKey: string | null;
  createdAt: string;
  finalizedAt: string | null;
  uploadedAt: string | null;
}

export interface DualFormatV2BackpressureSnapshot {
  bufferedBytes: number;
  level: 'ok' | 'throttled' | 'critical';
  isThrottled: boolean;
  droppedChunks: number;
  lastWarningAt: string | null;
}

export interface DualFormatV2StreamHealthSnapshot {
  sessionId: string;
  state: DualFormatV2SessionState;
  ingestConnected: boolean;
  ingestChunksReceived: number;
  ingestBytesReceived: number;
  ingestLastChunkAt: string | null;
  ffmpegPid: number | null;
  ffmpegActive: boolean;
  outputARecordingStatus: DualFormatV2OutputStatus;
  outputARecordingBytes: number;
  outputBYoutubeStatus: DualFormatV2OutputStatus;
  backpressure: DualFormatV2BackpressureSnapshot;
  warnings: string[];
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  updatedAt: string;
}

/**
 * Redaction-safe public DTO safe to send to web and Android clients.
 * Must NEVER contain YouTube stream keys, RTMP URLs, or R2 credentials.
 */
export interface DualFormatV2PublicSessionSummary {
  sessionId: string;
  title: string;
  state: DualFormatV2SessionState;
  architectureVersion: '2.0';
  inputAspectRatio: '16:9';
  liveOutputAspectRatio: '9:16';
  liveOutputResolution: '720x1280' | '1080x1920';
  recordingAspectRatio: '16:9';
  recordingStatus: DualFormatV2OutputStatus;
  recordingArtifactId: string | null;
  recordingReadyForDownload: boolean;
  youtubeStatus: DualFormatV2OutputStatus;
  youtubeWatchUrl: string | null;
  health: DualFormatV2StreamHealthSnapshot;
  startedAt: string;
  endedAt: string | null;
}

export interface DualFormatV2SessionStartRequest {
  sessionId: string;
  userId: string;
  title: string;
  description: string;
  privacyStatus: 'public' | 'unlisted' | 'private';
  enableRecording: boolean;
  enableYouTubeLive: boolean;
  ingestHint: DualFormatV2IngestMediaInfo;
  orientation: DualFormatV2OrientationState;
}
