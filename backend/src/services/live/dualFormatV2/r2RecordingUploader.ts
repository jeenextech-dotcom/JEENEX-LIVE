/**
 * JEENEX LIVE – Dual Format 2.0 Cloudflare R2 Recording Uploader Contract (Scaffold Only)
 *
 * Storage architecture rules:
 *   - Cloudflare R2 is the primary permanent storage for finalized 16:9 recordings.
 *   - R2 is NEVER used as an RTMP relay.
 *   - Raw video binaries are NEVER stored in Firebase or Firestore.
 *   - Downloads use short-lived presigned HTTPS GET URLs only.
 *
 * Tomorrow this integrates with backend/src/services/media/persistentMediaStorage.ts
 * after adding `live-recordings/` to ALLOWED_R2_PREFIXES.
 */

import type {DualFormatV2RecordingArtifact} from './types.js';

export const DUAL_FORMAT_V2_R2_RECORDINGS_PREFIX = 'live-recordings/';

export interface R2UploadRequest {
  userId: string;
  sessionId: string;
  recordingId: string;
  localFilePath: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  sha256Hex: string;
  metadata: Record<string, unknown>;
}

export interface R2UploadResult {
  objectKey: string;
  metaObjectKey: string;
  sizeBytes: number;
  uploadedAt: string;
}

export function buildLiveRecordingR2Keys(params: {
  prefix?: string;
  userId: string;
  sessionId: string;
  recordingId: string;
  fileName: string;
}): {objectKey: string; metaObjectKey: string} {
  const prefix = params.prefix ?? DUAL_FORMAT_V2_R2_RECORDINGS_PREFIX;
  const safe = (v: string) => (v.trim().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128) || 'unknown');
  const base = `${prefix}${safe(params.userId)}/${safe(params.sessionId)}/${safe(params.recordingId)}/`;
  const safeFile = safe(params.fileName);
  return {
    objectKey: `${base}${safeFile}`,
    metaObjectKey: `${base}${safeFile}.meta.json`,
  };
}

export interface DualFormatV2R2RecordingUploader {
  uploadFinalizedRecording(request: R2UploadRequest): Promise<R2UploadResult>;
  createShortLivedDownloadUrl(params: {
    objectKey: string;
    expiresInSeconds: number;
  }): Promise<{url: string; expiresAt: string}>;
  deleteRecording(artifact: Pick<DualFormatV2RecordingArtifact, 'r2ObjectKey' | 'r2MetaObjectKey'>): Promise<void>;
}
