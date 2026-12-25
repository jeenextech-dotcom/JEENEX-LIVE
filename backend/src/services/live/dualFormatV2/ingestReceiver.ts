/**
 * JEENEX LIVE – Dual Format 2.0 Video Ingest / WebSocket Receiver Contract (Scaffold Only)
 *
 * Single incoming 16:9 stream per live session. Reuses the existing single-use
 * ticket verification pattern from backend/src/services/live/liveWebSocketServer.ts.
 */

import type {DualFormatV2IngestMediaInfo} from './types.js';

export const DUAL_FORMAT_V2_WS_PATH = '/api/v1/live/v2/ws';

export interface IngestTicketVerificationResult {
  ok: boolean;
  userId?: string;
  reason?: string;
}

export interface IngestChunkEnvelope {
  sessionId: string;
  sequenceNumber: number;
  receivedAtMs: number;
  isHeaderChunk: boolean;
  payload: Buffer;
}

export interface IngestConnectionStats {
  sessionId: string;
  connected: boolean;
  chunksReceived: number;
  bytesReceived: number;
  droppedChunks: number;
  lastChunkAtMs: number | null;
}

export interface DualFormatV2IngestReceiver {
  verifyAndConsumeTicket(params: {
    sessionId: string;
    ticket: string;
  }): IngestTicketVerificationResult;

  registerStreamHandlers(
    sessionId: string,
    handlers: {
      onMediaInfo?: (info: DualFormatV2IngestMediaInfo) => void;
      onChunk: (chunk: IngestChunkEnvelope) => Promise<boolean> | boolean;
      onClose: (reason: string) => void;
      onError: (error: Error) => void;
    }
  ): void;

  getConnectionStats(sessionId: string): IngestConnectionStats | null;

  closeSessionSocket(sessionId: string, code?: number, reason?: string): void;
}
