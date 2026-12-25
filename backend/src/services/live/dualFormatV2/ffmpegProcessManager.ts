/**
 * JEENEX LIVE – Dual Format 2.0 FFmpeg Process Manager Contract (Scaffold Only)
 *
 * Manages a single spawned FFmpeg child process per Dual Format 2.0 session,
 * including graceful shutdown escalation (stdin end -> SIGTERM -> SIGKILL),
 * secret scrubbing on stderr, and bounded stdin backpressure reporting.
 */

import type {DualOutputPipelinePlan} from './dualOutputPipeline.js';

export type FfmpegProcessState =
  | 'idle'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'exited'
  | 'failed';

export interface FfmpegProcessStatus {
  sessionId: string;
  pid: number | null;
  state: FfmpegProcessState;
  stdinWritableLengthBytes: number;
  chunksWritten: number;
  bytesWritten: number;
  startedAt: string | null;
  exitedAt: string | null;
  exitCode: number | null;
  exitSignal: NodeJS.Signals | null;
  scrubbedLastError: string | null;
}

export interface DualFormatV2FfmpegProcessManager {
  spawnPipeline(params: {
    sessionId: string;
    binaryPath: string;
    plan: DualOutputPipelinePlan;
    onExit: (status: FfmpegProcessStatus) => void;
    onStderrWarning: (scrubbedLine: string) => void;
  }): Promise<FfmpegProcessStatus>;

  writeChunk(
    sessionId: string,
    payload: Buffer
  ): {ok: boolean; stdinWritableLengthBytes: number; error?: string};

  stopGracefully(
    sessionId: string,
    options?: {gracefulTimeoutMs?: number; forceKillTimeoutMs?: number}
  ): Promise<FfmpegProcessStatus | null>;

  getStatus(sessionId: string): FfmpegProcessStatus | null;
}
