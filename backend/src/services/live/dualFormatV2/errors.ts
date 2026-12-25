/**
 * JEENEX LIVE – Dual Format 2.0 Error Handling & Recovery Contracts (Scaffold Only)
 */

export type DualFormatV2ErrorCode =
  | 'V2_DISABLED'
  | 'V2_INVALID_SESSION_STATE'
  | 'V2_INGEST_AUTH_FAILED'
  | 'V2_INGEST_PAYLOAD_TOO_LARGE'
  | 'V2_INGEST_STREAM_STALLED'
  | 'V2_ORIENTATION_INVALID'
  | 'V2_CONTAINER_INCOMPATIBLE'
  | 'V2_FFMPEG_UNAVAILABLE'
  | 'V2_FFMPEG_START_FAILED'
  | 'V2_FFMPEG_EXITED_UNEXPECTEDLY'
  | 'V2_FFMPEG_STDIN_BACKPRESSURE'
  | 'V2_RECORDING_DISK_LIMIT'
  | 'V2_RECORDING_FINALIZE_FAILED'
  | 'V2_YOUTUBE_API_FAILED'
  | 'V2_YOUTUBE_RTMP_FAILED'
  | 'V2_R2_UPLOAD_FAILED'
  | 'V2_CLEANUP_FAILED';

export type DualFormatV2RecoveryAction =
  | 'none'
  | 'throttle_ingest'
  | 'retry_output'
  | 'isolate_failed_output_keep_other_alive'
  | 'finalize_recording_and_stop'
  | 'abort_and_cleanup';

export interface DualFormatV2ErrorDescriptor {
  code: DualFormatV2ErrorCode;
  message: string;
  retryable: boolean;
  recoveryAction: DualFormatV2RecoveryAction;
  safeDetail?: string;
}

export interface SecretRedactor {
  scrubText(raw: string): string;
}

export function scrubDualFormatSecrets(raw: string): string {
  return raw
    .replace(/(rtmps?:\/\/[^/\s"'|]+\/[^/\s"'|]+\/)([^\s"'|?&]+)/gi, '$1[REDACTED_KEY]')
    .replace(/(stream[_-]?key["']?\s*[:=]\s*["']?)[^\s"',&]+/gi, '$1[REDACTED_KEY]')
    .replace(
      /([?&](?:key|auth|sig|token|ticket|X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token)=)[^&\s"'|]+/gi,
      '$1[REDACTED]'
    )
    .replace(
      /((?:R2_SECRET_ACCESS_KEY|R2_ACCESS_KEY_ID|S3_SECRET_ACCESS_KEY|TOKEN_ENCRYPTION_KEY|AWS_SECRET_ACCESS_KEY)["']?\s*[:=]\s*["']?)[^\s"',&]+/gi,
      '$1[REDACTED_SECRET]'
    )
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED_TOKEN]');
}

export function getDefaultRecoveryAction(
  code: DualFormatV2ErrorCode
): DualFormatV2RecoveryAction {
  switch (code) {
    case 'V2_FFMPEG_STDIN_BACKPRESSURE':
      return 'throttle_ingest';
    case 'V2_R2_UPLOAD_FAILED':
    case 'V2_YOUTUBE_RTMP_FAILED':
      return 'retry_output';
    case 'V2_RECORDING_DISK_LIMIT':
    case 'V2_RECORDING_FINALIZE_FAILED':
      return 'isolate_failed_output_keep_other_alive';
    case 'V2_YOUTUBE_API_FAILED':
      return 'finalize_recording_and_stop';
    case 'V2_FFMPEG_START_FAILED':
    case 'V2_FFMPEG_EXITED_UNEXPECTEDLY':
    case 'V2_FFMPEG_UNAVAILABLE':
    case 'V2_INGEST_AUTH_FAILED':
      return 'abort_and_cleanup';
    default:
      return 'none';
  }
}

export function createErrorDescriptor(
  code: DualFormatV2ErrorCode,
  message: string,
  options?: {retryable?: boolean; safeDetail?: string}
): DualFormatV2ErrorDescriptor {
  const recoveryAction = getDefaultRecoveryAction(code);
  return {
    code,
    message: scrubDualFormatSecrets(message),
    retryable:
      options?.retryable ??
      (recoveryAction === 'retry_output' || recoveryAction === 'throttle_ingest'),
    recoveryAction,
    safeDetail: options?.safeDetail ? scrubDualFormatSecrets(options.safeDetail) : undefined,
  };
}
