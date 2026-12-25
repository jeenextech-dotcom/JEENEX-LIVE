/**
 * JEENEX LIVE – Dual Format 2.0 Frontend-Safe Contracts (Scaffold Only)
 *
 * SECURITY RULE:
 *   Never add RTMP URLs, YouTube stream keys, or Cloudflare R2 secrets to this module.
 */

export type DualFormatV2ClientSessionState =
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

export type DualFormatV2ClientOutputStatus =
  | 'pending'
  | 'starting'
  | 'active'
  | 'reconnecting'
  | 'stopping'
  | 'completed'
  | 'failed'
  | 'skipped';

export interface DualFormatV2ClientOrientationPayload {
  physicalOrientation: 'landscape' | 'portrait';
  rotationDegrees: 0 | 90 | 180 | 270;
  viewportWidth: number;
  viewportHeight: number;
  cameraWidth: number;
  cameraHeight: number;
}

export interface DualFormatV2ClientStartPayload {
  title: string;
  description: string;
  privacyStatus: 'public' | 'unlisted' | 'private';
  enableRecording: boolean;
  enableYouTubeLive: boolean;
  orientation: DualFormatV2ClientOrientationPayload;
}

export interface DualFormatV2ClientPublicStatus {
  sessionId: string;
  title: string;
  state: DualFormatV2ClientSessionState;
  architectureVersion: '2.0';
  inputAspectRatio: '16:9';
  liveOutputAspectRatio: '9:16';
  liveOutputResolution: '720x1280' | '1080x1920';
  recordingAspectRatio: '16:9';
  recordingStatus: DualFormatV2ClientOutputStatus;
  recordingArtifactId: string | null;
  recordingReadyForDownload: boolean;
  youtubeStatus: DualFormatV2ClientOutputStatus;
  youtubeWatchUrl: string | null;
  backpressureLevel: 'ok' | 'throttled' | 'critical';
  warnings: string[];
  lastErrorMessage: string | null;
  startedAt: string;
  endedAt: string | null;
}

export interface DualFormatV2ClientRecordingItem {
  recordingId: string;
  sessionId: string;
  title: string;
  container: 'mp4' | 'mkv' | 'webm';
  mimeType: string;
  fileName: string;
  width: number;
  height: number;
  durationSeconds: number;
  sizeBytes: number;
  createdAt: string;
  downloadAvailable: boolean;
}
