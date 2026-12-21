import type {PlatformAccount} from '../types/app';
import type {
  InstagramContentPayload,
  PublishingSourceType,
  VideoFileReference,
} from '../types/publishing';
import {validatePublishingClient} from './mediaValidationService';

export const INSTAGRAM_SERVICE_SCOPES = [
  'instagram_basic',
  'instagram_content_publish',
] as const;

export type InstagramUploadPhase =
  | 'preparing'
  | 'uploading'
  | 'ready'
  | 'publishing'
  | 'completed'
  | 'failed';

export const INSTAGRAM_STAGE_LABELS: Record<InstagramUploadPhase, string> = {
  preparing: 'Preparing Video',
  uploading: 'Uploading Video',
  ready: 'Ready for Instagram',
  publishing: 'Publishing Reel',
  completed: 'Published Successfully',
  failed: 'Publishing Failed',
};

export interface InstagramUploadProgress {
  jobId?: string;
  phase: InstagramUploadPhase;
  stageLabel: string;
  percent: number;
  bytesUploaded: number;
  totalBytes: number;
  message: string;
}

export interface CloudStorageUsage {
  usedBytes: number;
  userUsedBytes: number;
  quotaBytes: number;
  remainingBytes: number;
  fileCount: number;
  userFileCount: number;
  stagedScheduledCount: number;
  pendingCleanupCount: number;
  failedRetainedCount: number;
  postPublishCleanupDelayHours: number;
  storageBackend:
    | 's3'
    | 'firebase_storage'
    | 'persistent_disk'
    | 'configured_dir'
    | 'local_relay_disk';
  configuredDir: boolean;
}

export interface InstagramMediaUploadResult {
  status: number;
  mediaId?: string;
  mimeType?: string;
  fileSizeBytes?: number;
  deliveryReady?: boolean;
  deliveryWarning?: string;
  postPublishCleanupDelayHours?: number;
  storageBackend?: CloudStorageUsage['storageBackend'];
  verified?: boolean;
  storageUsage?: CloudStorageUsage;
  errorMessage?: string;
}

export interface InstagramUploadTransport {
  uploadMediaStream: (params: {
    endpointUrl: string;
    idToken: string;
    file: Blob;
    fileName: string;
    mimeType: string;
    onProgress: (loadedBytes: number) => void;
  }) => Promise<InstagramMediaUploadResult>;
}

const MAX_IG_UPLOAD_RETRIES = 2;

class NonRetryableInstagramUploadError extends Error {}

function parseBackendErrorText(responseText: string, status: number): string {
  try {
    const parsed = JSON.parse(responseText) as {
      error?: {message?: string};
    };
    if (parsed?.error?.message) {
      return parsed.error.message;
    }
  } catch {
    // Ignore non-JSON body
  }
  return `Instagram video upload failed (HTTP ${status}).`;
}

export function createInstagramBrowserXhrTransport(
  createXhr: () => XMLHttpRequest = () => new XMLHttpRequest()
): InstagramUploadTransport {
  return {
    uploadMediaStream({endpointUrl, idToken, file, fileName, mimeType, onProgress}) {
      return new Promise<InstagramMediaUploadResult>((resolve, reject) => {
        const xhr = createXhr();
        xhr.open('POST', endpointUrl, true);
        xhr.setRequestHeader('Authorization', `Bearer ${idToken}`);
        xhr.setRequestHeader('Content-Type', mimeType || 'video/mp4');
        xhr.setRequestHeader('X-File-Name', encodeURIComponent(fileName || 'reel.mp4'));

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) {
            onProgress(event.loaded);
          }
        };

        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              const json = JSON.parse(xhr.responseText || '{}') as {
                data?: {
                  mediaId?: string;
                  mimeType?: string;
                  fileSizeBytes?: number;
                  deliveryReady?: boolean;
                  deliveryWarning?: string;
                  postPublishCleanupDelayHours?: number;
                  storageBackend?: CloudStorageUsage['storageBackend'];
                  verified?: boolean;
                  storageUsage?: CloudStorageUsage;
                };
              };
              resolve({
                status: xhr.status,
                mediaId: json.data?.mediaId,
                mimeType: json.data?.mimeType,
                fileSizeBytes: json.data?.fileSizeBytes,
                deliveryReady: json.data?.deliveryReady,
                deliveryWarning: json.data?.deliveryWarning,
                postPublishCleanupDelayHours: json.data?.postPublishCleanupDelayHours,
                storageBackend: json.data?.storageBackend,
                verified: json.data?.verified,
                storageUsage: json.data?.storageUsage,
              });
              return;
            } catch {
              resolve({status: xhr.status});
              return;
            }
          }
          resolve({
            status: xhr.status,
            errorMessage: parseBackendErrorText(xhr.responseText || '', xhr.status),
          });
        };

        xhr.onerror = () => {
          reject(new Error('Network interruption while uploading video for Instagram Reel.'));
        };

        xhr.onabort = () => {
          reject(new Error('Instagram Reel upload was cancelled.'));
        };

        xhr.send(file);
      });
    },
  };
}

export async function uploadVideoFileToInstagramRelay(params: {
  backendBaseUrl: string;
  jobId: string;
  idToken: string;
  file: Blob;
  fileName: string;
  mimeType?: string;
  purpose?: 'immediate' | 'schedule';
  unifiedRoute?: boolean;
  onProgress?: (progress: InstagramUploadProgress) => void;
  transport?: InstagramUploadTransport;
  retryDelayMs?: number;
}): Promise<{
  mediaId: string;
  totalBytes: number;
  deliveryReady?: boolean;
  deliveryWarning?: string;
  postPublishCleanupDelayHours?: number;
  storageBackend?: CloudStorageUsage['storageBackend'];
  verified?: boolean;
  objectKey?: string;
  bucketName?: string;
  storageUsage?: CloudStorageUsage;
}> {
  const totalBytes = params.file.size;
  if (totalBytes <= 0) {
    throw new Error('Selected video file is empty (0 bytes) and cannot be published.');
  }

  const transport = params.transport ?? createInstagramBrowserXhrTransport();
  const retryDelayMs = params.retryDelayMs ?? 900;
  const resolvedMime = params.mimeType || params.file.type || 'video/mp4';
  const purposeQuery = params.purpose === 'schedule' ? '?purpose=schedule' : '';
  const suffix = params.unifiedRoute ? '/media' : '/instagram/media';
  const endpointUrl = `${params.backendBaseUrl}/api/v1/publishing/jobs/${encodeURIComponent(
    params.jobId
  )}${suffix}${purposeQuery}`;

  params.onProgress?.({
    phase: 'preparing',
    stageLabel: INSTAGRAM_STAGE_LABELS.preparing,
    percent: 0,
    bytesUploaded: 0,
    totalBytes,
    message: 'Preparing Video for Instagram Reels...',
  });

  params.onProgress?.({
    phase: 'uploading',
    stageLabel: INSTAGRAM_STAGE_LABELS.uploading,
    percent: 0,
    bytesUploaded: 0,
    totalBytes,
    message: 'Uploading Video...',
  });

  let retries = 0;
  while (true) {
    try {
      const response = await transport.uploadMediaStream({
        endpointUrl,
        idToken: params.idToken,
        file: params.file,
        fileName: params.fileName,
        mimeType: resolvedMime,
        onProgress: (loadedBytes) => {
          const clamped = Math.min(totalBytes, loadedBytes);
          const pct = Math.min(
            99,
            Math.max(0, Math.round((clamped / totalBytes) * 100))
          );
          params.onProgress?.({
            phase: 'uploading',
            stageLabel: INSTAGRAM_STAGE_LABELS.uploading,
            percent: pct,
            bytesUploaded: clamped,
            totalBytes,
            message: `Uploading Video (${pct}%)...`,
          });
        },
      });

      if (response.status >= 200 && response.status < 300 && response.mediaId) {
        params.onProgress?.({
          phase: 'ready',
          stageLabel: INSTAGRAM_STAGE_LABELS.ready,
          percent: 100,
          bytesUploaded: totalBytes,
          totalBytes,
          message:
            response.deliveryReady === false
              ? response.deliveryWarning ||
                'Video staged, waiting for backend public HTTPS origin.'
              : 'Ready for Instagram Reel auto-publishing...',
        });
        return {
          mediaId: response.mediaId,
          totalBytes,
          deliveryReady: response.deliveryReady,
          deliveryWarning: response.deliveryWarning,
          postPublishCleanupDelayHours: response.postPublishCleanupDelayHours,
          storageBackend: response.storageBackend,
          verified: response.verified,
          storageUsage: response.storageUsage,
        };
      }

      if (
        response.status >= 500 &&
        response.status < 600 &&
        retries < MAX_IG_UPLOAD_RETRIES
      ) {
        retries += 1;
        await new Promise((r) => setTimeout(r, retryDelayMs * retries));
        continue;
      }

      throw new NonRetryableInstagramUploadError(
        response.errorMessage ||
          `Instagram video upload failed (HTTP ${response.status}).`
      );
    } catch (error) {
      if (error instanceof NonRetryableInstagramUploadError) {
        throw error;
      }
      if (retries < MAX_IG_UPLOAD_RETRIES) {
        retries += 1;
        await new Promise((r) => setTimeout(r, retryDelayMs * retries));
        continue;
      }
      throw error instanceof Error
        ? error
        : new Error('Instagram Reel upload stream failed.');
    }
  }
}

export async function uploadThumbnailFileToInstagramRelay(params: {
  backendBaseUrl: string;
  jobId: string;
  idToken: string;
  file: Blob;
  fileName: string;
  purpose?: 'immediate' | 'schedule';
}): Promise<{mediaId?: string; totalBytes: number}> {
  if (params.file.size <= 0) {
    throw new Error('Selected cover image is empty (0 bytes).');
  }
  const purposeQuery = params.purpose === 'schedule' ? '?purpose=schedule' : '';
  const endpointUrl = `${params.backendBaseUrl}/api/v1/publishing/jobs/${encodeURIComponent(
    params.jobId
  )}/instagram/thumbnail${purposeQuery}`;

  const response = await fetch(endpointUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.idToken}`,
      'Content-Type': params.file.type || 'image/jpeg',
      'X-File-Name': encodeURIComponent(params.fileName || 'cover.jpg'),
    },
    body: params.file,
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    throw new Error(parseBackendErrorText(bodyText, response.status));
  }

  const json = (await response.json().catch(() => ({}))) as {
    data?: {mediaId?: string};
  };
  return {
    mediaId: json.data?.mediaId,
    totalBytes: params.file.size,
  };
}

export function getInstagramPreflightStatus(params: {
  sourceType: PublishingSourceType;
  video: VideoFileReference | null;
  account: PlatformAccount;
  content: InstagramContentPayload;
}) {
  const check = validatePublishingClient({
    sourceType: params.sourceType,
    video: params.video,
    platforms: {
      youtube: {id: 'youtube', name: 'YouTube', status: 'disconnected', accountHandle: ''},
      facebook: {id: 'facebook', name: 'Facebook', status: 'disconnected', accountHandle: ''},
      instagram: params.account,
    },
    youtubeContent: {
      enabled: false,
      title: '',
      description: '',
      hashtags: [],
      tags: [],
      privacy: 'public',
    },
    facebookContent: {
      enabled: false,
      caption: '',
      hashtags: [],
      publishingType: 'reel',
    },
    instagramContent: params.content,
  });

  return check.checks.instagram;
}
