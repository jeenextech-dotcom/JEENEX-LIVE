/**
 * JEENEX LIVE – Dual Format 2.0 Frontend Client Contracts (Scaffold Only)
 *
 * Prepared for tomorrow's incremental migration:
 *   - Captures ONE 16:9 Landscape camera stream (NO client-side 9:16 Canvas crop).
 *   - Uses ONE MediaRecorder + ONE WebSocket (NO second client-side MediaRecorder).
 *   - Fetches finalized 16:9 recordings from backend via short-lived R2 download URLs.
 */

import type {
  DualFormatV2ClientOrientationPayload,
  DualFormatV2ClientPublicStatus,
  DualFormatV2ClientRecordingItem,
  DualFormatV2ClientStartPayload,
} from './types';

export interface DualFormatV2SingleStreamCaptureClient {
  acquireSingleLandscapeStream(params: {
    cameraFacing: 'front' | 'back';
    micEnabled: boolean;
    cameraEnabled: boolean;
    width: number;
    height: number;
    fps: number;
  }): Promise<MediaStream>;

  switchCameraKeepingLandscape(
    nextFacing: 'front' | 'back'
  ): Promise<MediaStream>;

  release(): void;
}

export interface DualFormatV2IngestClient {
  start(params: {
    wsUrl: string;
    stream: MediaStream;
    timesliceMs: number;
    onBackpressure?: (level: 'ok' | 'throttled' | 'critical') => void;
    onError?: (message: string) => void;
    onClose?: (reason: string) => void;
  }): Promise<void>;

  stop(): Promise<void>;
}

export interface DualFormatV2ApiClient {
  startSession(payload: DualFormatV2ClientStartPayload): Promise<{
    session: DualFormatV2ClientPublicStatus;
    wsPath: string;
    wsTicket: string;
  }>;

  getSessionStatus(sessionId: string): Promise<DualFormatV2ClientPublicStatus>;

  stopSession(sessionId: string): Promise<DualFormatV2ClientPublicStatus>;

  listServerRecordings(): Promise<DualFormatV2ClientRecordingItem[]>;

  getRecordingDownloadUrl(
    recordingId: string
  ): Promise<{url: string; expiresAt: string}>;

  deleteServerRecording(recordingId: string): Promise<boolean>;

  reportOrientation?(
    sessionId: string,
    orientation: DualFormatV2ClientOrientationPayload
  ): Promise<void>;
}
