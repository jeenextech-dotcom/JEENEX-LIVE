/**
 * JEENEX LIVE – Dual Format 2.0 Stream Start / Stop / Cleanup Contract (Scaffold Only)
 *
 * Defines deterministic ordering so partial startup failures never leak FFmpeg
 * child processes, open sockets, or temporary recording files on disk.
 */

import type {DualFormatV2SessionState} from './types.js';

export const DUAL_FORMAT_V2_START_PHASES = [
  'validate_config_and_orientation',
  'create_youtube_broadcast_target',
  'prepare_recording_temp_path',
  'build_dual_output_pipeline_plan',
  'spawn_ffmpeg_process',
  'issue_single_use_ws_ticket',
  'await_single_16x9_ingest_stream',
] as const;

export const DUAL_FORMAT_V2_STOP_PHASES = [
  'close_ingest_websocket',
  'stop_ffmpeg_gracefully',
  'end_youtube_broadcast',
  'finalize_16x9_recording',
  'upload_recording_to_r2',
  'persist_metadata_record',
  'cleanup_temp_files',
] as const;

export const VALID_SESSION_TRANSITIONS: Readonly<
  Record<DualFormatV2SessionState, ReadonlyArray<DualFormatV2SessionState>>
> = {
  idle: ['initializing'],
  initializing: ['awaiting_ingest', 'failed', 'stopping'],
  awaiting_ingest: ['streaming', 'stopping', 'failed'],
  streaming: ['degraded', 'stopping', 'failed'],
  degraded: ['streaming', 'stopping', 'failed'],
  stopping: ['finalizing_recording', 'completed', 'failed'],
  finalizing_recording: ['uploading_recording', 'completed', 'failed'],
  uploading_recording: ['completed', 'failed'],
  completed: [],
  failed: [],
};

export function canTransitionSessionState(
  from: DualFormatV2SessionState,
  to: DualFormatV2SessionState
): boolean {
  return VALID_SESSION_TRANSITIONS[from].includes(to);
}

export interface DualFormatV2LifecycleController {
  startWithRollback(sessionId: string): Promise<void>;
  stopAndFinalize(sessionId: string, reason: string): Promise<void>;
  cleanupTempResources(sessionId: string): Promise<void>;
}
