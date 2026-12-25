/**
 * JEENEX LIVE – Dual Format 2.0 Stream Status & Monitoring Contract (Scaffold Only)
 */

import type {DualFormatV2StreamHealthSnapshot} from './types.js';

export type DualFormatV2EventKind =
  | 'session_initialized'
  | 'ingest_connected'
  | 'ingest_disconnected'
  | 'ffmpeg_started'
  | 'ffmpeg_warning'
  | 'ffmpeg_exited'
  | 'backpressure_throttled'
  | 'backpressure_recovered'
  | 'recording_finalized'
  | 'recording_uploaded'
  | 'youtube_status_changed'
  | 'error';

export interface DualFormatV2TelemetryEvent {
  sessionId: string;
  kind: DualFormatV2EventKind;
  timestamp: string;
  message: string;
  metadata?: Record<string, string | number | boolean | null>;
}

export interface DualFormatV2Monitor {
  recordEvent(event: DualFormatV2TelemetryEvent): void;
  getHealthSnapshot(sessionId: string): DualFormatV2StreamHealthSnapshot | null;
  listRecentEvents(sessionId: string, limit?: number): DualFormatV2TelemetryEvent[];
  clearSession(sessionId: string): void;
}
