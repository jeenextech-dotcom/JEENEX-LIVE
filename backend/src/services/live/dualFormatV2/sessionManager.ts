/**
 * JEENEX LIVE – Dual Format 2.0 Live Session Manager Contract (Scaffold Only)
 *
 * Top-level orchestrator interface coordinating all Dual Format 2.0 modules via
 * explicit dependency injection for incremental implementation & unit testing.
 */

import type {DualFormatV2BackpressureMonitor} from './backpressure.js';
import type {DualFormatV2Config} from './config.js';
import type {DualFormatV2FfmpegProcessManager} from './ffmpegProcessManager.js';
import type {DualFormatV2IngestReceiver} from './ingestReceiver.js';
import type {DualFormatV2LifecycleController} from './lifecycle.js';
import type {DualFormatV2Monitor} from './monitoring.js';
import type {DualFormatV2OrientationValidator} from './orientation.js';
import type {DualFormatV2PortraitEncoder} from './portraitEncoder.js';
import type {DualFormatV2R2RecordingUploader} from './r2RecordingUploader.js';
import type {DualFormatV2RecordingManager} from './recordingManager.js';
import type {
  DualFormatV2PublicSessionSummary,
  DualFormatV2RecordingArtifact,
  DualFormatV2SessionStartRequest,
} from './types.js';
import type {DualFormatV2YouTubePublisher} from './youtubeRtmpPublisher.js';

export interface DualFormatV2MetadataStore {
  saveRecordingMetadata(artifact: DualFormatV2RecordingArtifact): Promise<void>;
  getRecordingMetadata(
    userId: string,
    recordingId: string
  ): Promise<DualFormatV2RecordingArtifact | null>;
  listRecordingsForUser(userId: string): Promise<DualFormatV2RecordingArtifact[]>;
  deleteRecordingMetadata(userId: string, recordingId: string): Promise<boolean>;
}

export interface DualFormatV2SessionDependencies {
  config: DualFormatV2Config;
  ingestReceiver: DualFormatV2IngestReceiver;
  ffmpegProcessManager: DualFormatV2FfmpegProcessManager;
  recordingManager: DualFormatV2RecordingManager;
  portraitEncoder: DualFormatV2PortraitEncoder;
  youtubePublisher: DualFormatV2YouTubePublisher;
  r2Uploader: DualFormatV2R2RecordingUploader;
  backpressureMonitor: DualFormatV2BackpressureMonitor;
  orientationValidator: DualFormatV2OrientationValidator;
  monitor: DualFormatV2Monitor;
  lifecycleController: DualFormatV2LifecycleController;
  metadataStore: DualFormatV2MetadataStore;
}

export interface DualFormatV2SessionManager {
  startSession(
    request: DualFormatV2SessionStartRequest
  ): Promise<{
    session: DualFormatV2PublicSessionSummary;
    wsPath: string;
    wsTicket: string;
  }>;

  getSessionSummary(
    userId: string,
    sessionId: string
  ): Promise<DualFormatV2PublicSessionSummary | null>;

  stopSession(
    userId: string,
    sessionId: string
  ): Promise<DualFormatV2PublicSessionSummary>;

  getRecordingDownloadUrl(
    userId: string,
    recordingId: string
  ): Promise<{url: string; expiresAt: string}>;

  deleteRecording(userId: string, recordingId: string): Promise<boolean>;
}
