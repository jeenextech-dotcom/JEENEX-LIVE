/**
 * JEENEX LIVE – Dual Format 2.0 Network Backpressure Management Contract (Scaffold Only)
 *
 * Governs both WebSocket ingest buffering and FFmpeg stdin backlog thresholds so
 * neither the Android WebView nor the Render backend accumulates unbounded memory.
 */

import type {DualFormatV2BackpressureSnapshot} from './types.js';

export interface BackpressureThresholds {
  highWaterBytes: number;
  lowWaterBytes: number;
  criticalBytes: number;
}

export const DEFAULT_SERVER_BACKPRESSURE_THRESHOLDS: BackpressureThresholds = {
  highWaterBytes: 1_048_576, // 1 MiB
  lowWaterBytes: 393_216, // 384 KiB
  criticalBytes: 4_194_304, // 4 MiB
};

export type BackpressureAction = 'write' | 'pause_client' | 'abort_session';

export interface BackpressureDecision {
  acceptChunk: boolean;
  action: BackpressureAction;
  nextThrottled: boolean;
  level: 'ok' | 'throttled' | 'critical';
  shouldEmitWarning: boolean;
}

export function evaluateBackpressure(params: {
  bufferedBytes: number;
  currentlyThrottled: boolean;
  isContainerHeaderChunk: boolean;
  thresholds?: BackpressureThresholds;
}): BackpressureDecision {
  const thresholds = params.thresholds ?? DEFAULT_SERVER_BACKPRESSURE_THRESHOLDS;
  const buffered = Number.isFinite(params.bufferedBytes)
    ? Math.max(0, params.bufferedBytes)
    : 0;

  // Never discard container initialization headers (e.g. WebM EBML/Tracks header).
  if (params.isContainerHeaderChunk) {
    const level: BackpressureDecision['level'] =
      buffered >= thresholds.criticalBytes
        ? 'critical'
        : buffered >= thresholds.highWaterBytes
          ? 'throttled'
          : 'ok';
    return {
      acceptChunk: true,
      action: level === 'ok' ? 'write' : 'pause_client',
      nextThrottled: params.currentlyThrottled || level !== 'ok',
      level,
      shouldEmitWarning: level !== 'ok',
    };
  }

  // Sustained critical backlog terminates cleanly to finalize the recording
  // instead of dropping arbitrary container slices and corrupting the pipe.
  if (buffered >= thresholds.criticalBytes) {
    return {
      acceptChunk: false,
      action: 'abort_session',
      nextThrottled: true,
      level: 'critical',
      shouldEmitWarning: true,
    };
  }

  // Above highWater: accept in-order chunk (never silently drop binary slices)
  // and signal client to pause/slow capture until backlog drains below lowWater.
  if (buffered >= thresholds.highWaterBytes) {
    return {
      acceptChunk: true,
      action: 'pause_client',
      nextThrottled: true,
      level: 'throttled',
      shouldEmitWarning: true,
    };
  }

  if (params.currentlyThrottled && buffered > thresholds.lowWaterBytes) {
    return {
      acceptChunk: true,
      action: 'pause_client',
      nextThrottled: true,
      level: 'throttled',
      shouldEmitWarning: false,
    };
  }

  return {
    acceptChunk: true,
    action: 'write',
    nextThrottled: false,
    level: 'ok',
    shouldEmitWarning: false,
  };
}

export interface DualFormatV2BackpressureMonitor {
  evaluate(bufferedBytes: number, isContainerHeaderChunk: boolean): BackpressureDecision;
  recordDroppedChunk(): void;
  getSnapshot(): DualFormatV2BackpressureSnapshot;
  reset(): void;
}
