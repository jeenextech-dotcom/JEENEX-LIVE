import type {PlatformAccount} from '../types/app';
import type {
  FacebookContentPayload,
  PublishingSourceType,
  VideoFileReference,
} from '../types/publishing';
import {validatePublishingClient} from './mediaValidationService';

export const FACEBOOK_SERVICE_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'publish_video',
] as const;

export type FacebookUploadPhase =
  | 'initiating'
  | 'uploading'
  | 'thumbnail'
  | 'finalizing'
  | 'completed'
  | 'failed';

export interface FacebookUploadProgress {
  jobId?: string;
  phase: FacebookUploadPhase;
  percent: number;
  bytesUploaded: number;
  totalBytes: number;
  message: string;
}

export interface FacebookChunkUploadResult {
  status: number;
  startOffset?: number;
  endOffset?: number;
  errorMessage?: string;
}

export interface FacebookReelUploadResult {
  status: number;
  videoId?: string;
  errorMessage?: string;
}

export interface FacebookUploadTransport {
  uploadChunk: (params: {
    endpointUrl: string;
    idToken: string;
    chunk: Blob;
    onChunkProgress: (loadedBytes: number) => void;
  }) => Promise<FacebookChunkUploadResult>;
  uploadReelStream: (params: {
    endpointUrl: string;
    idToken: string;
    file: Blob;
    onProgress: (loadedBytes: number) => void;
  }) => Promise<FacebookReelUploadResult>;
}

const DEFAULT_FB_CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_FB_CHUNK_RETRIES = 3;

class NonRetryableFacebookError extends Error {}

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
  return `Facebook upload request failed (HTTP ${status}).`;
}

export function createFacebookBrowserXhrTransport(
  createXhr: () => XMLHttpRequest = () => new XMLHttpRequest()
): FacebookUploadTransport {
  return {
    uploadChunk({endpointUrl, idToken, chunk, onChunkProgress}) {
      return new Promise<FacebookChunkUploadResult>((resolve, reject) => {
        const xhr = createXhr();
        xhr.open('POST', endpointUrl, true);
        xhr.setRequestHeader('Authorization', `Bearer ${idToken}`);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) {
            onChunkProgress(event.loaded);
          }
        };

        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              const json = JSON.parse(xhr.responseText || '{}') as {
                data?: {startOffset?: number; endOffset?: number};
              };
              resolve({
                status: xhr.status,
                startOffset: json.data?.startOffset,
                endOffset: json.data?.endOffset,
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
          reject(new Error('Network interruption while uploading Facebook Page video chunk.'));
        };

        xhr.onabort = () => {
          reject(new Error('Facebook Page video upload was cancelled.'));
        };

        xhr.send(chunk);
      });
    },

    uploadReelStream({endpointUrl, idToken, file, onProgress}) {
      return new Promise<FacebookReelUploadResult>((resolve, reject) => {
        const xhr = createXhr();
        xhr.open('POST', endpointUrl, true);
        xhr.setRequestHeader('Authorization', `Bearer ${idToken}`);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) {
            onProgress(event.loaded);
          }
        };

        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              const json = JSON.parse(xhr.responseText || '{}') as {
                data?: {videoId?: string};
              };
              resolve({
                status: xhr.status,
                videoId: json.data?.videoId,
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
          reject(new Error('Network interruption while streaming Facebook Reel binary.'));
        };

        xhr.onabort = () => {
          reject(new Error('Facebook Reel upload was cancelled.'));
        };

        xhr.send(file);
      });
    },
  };
}

export async function uploadVideoFileToFacebookViaChunks(params: {
  backendBaseUrl: string;
  jobId: string;
  pageId: string;
  uploadSessionId: string;
  idToken: string;
  file: Blob;
  chunkSizeBytes?: number;
  onProgress?: (progress: FacebookUploadProgress) => void;
  transport?: FacebookUploadTransport;
  retryDelayMs?: number;
}): Promise<{totalBytes: number}> {
  const totalBytes = params.file.size;
  if (totalBytes <= 0) {
    throw new Error('Selected video file is empty (0 bytes) and cannot be uploaded.');
  }

  const chunkSize = Math.max(
    256 * 1024,
    params.chunkSizeBytes ?? DEFAULT_FB_CHUNK_BYTES
  );
  const transport = params.transport ?? createFacebookBrowserXhrTransport();
  const retryDelayMs = params.retryDelayMs ?? 900;

  let offset = 0;
  let retries = 0;

  params.onProgress?.({
    phase: 'uploading',
    percent: 0,
    bytesUploaded: 0,
    totalBytes,
    message: 'Starting chunked Facebook Page video upload...',
  });

  while (offset < totalBytes) {
    const endByteExclusive = Math.min(totalBytes, offset + chunkSize);
    const chunk = params.file.slice(offset, endByteExclusive);
    const endpointUrl =
      `${params.backendBaseUrl}/api/v1/publishing/jobs/${encodeURIComponent(params.jobId)}/facebook/chunk` +
      `?uploadSessionId=${encodeURIComponent(params.uploadSessionId)}` +
      `&startOffset=${offset}` +
      `&pageId=${encodeURIComponent(params.pageId)}`;

    try {
      const response = await transport.uploadChunk({
        endpointUrl,
        idToken: params.idToken,
        chunk,
        onChunkProgress: (loadedBytes) => {
          const uploadedSoFar = Math.min(totalBytes, offset + loadedBytes);
          const pct = Math.min(
            99,
            Math.max(0, Math.round((uploadedSoFar / totalBytes) * 100))
          );
          params.onProgress?.({
            phase: 'uploading',
            percent: pct,
            bytesUploaded: uploadedSoFar,
            totalBytes,
            message: `Uploading video to Facebook Page (${pct}%)...`,
          });
        },
      });

      if (response.status >= 200 && response.status < 300) {
        const nextOffset =
          typeof response.startOffset === 'number' &&
          Number.isFinite(response.startOffset) &&
          response.startOffset > offset
            ? Math.min(totalBytes, response.startOffset)
            : endByteExclusive;
        offset = nextOffset;
        retries = 0;

        const pct = Math.min(
          100,
          Math.max(0, Math.round((offset / totalBytes) * 100))
        );
        params.onProgress?.({
          phase: 'uploading',
          percent: offset >= totalBytes ? 100 : Math.min(99, pct),
          bytesUploaded: offset,
          totalBytes,
          message:
            offset >= totalBytes
              ? 'Facebook video binary upload reached 100%.'
              : `Uploading video to Facebook Page (${pct}%)...`,
        });
        continue;
      }

      if (
        response.status >= 500 &&
        response.status < 600 &&
        retries < MAX_FB_CHUNK_RETRIES
      ) {
        retries += 1;
        await new Promise((r) => setTimeout(r, retryDelayMs * retries));
        continue;
      }

      throw new NonRetryableFacebookError(
        response.errorMessage ||
          `Facebook Page video chunk failed (HTTP ${response.status}).`
      );
    } catch (error) {
      if (error instanceof NonRetryableFacebookError) {
        throw error;
      }
      if (retries < MAX_FB_CHUNK_RETRIES) {
        retries += 1;
        await new Promise((r) => setTimeout(r, retryDelayMs * retries));
        continue;
      }
      throw error instanceof Error
        ? error
        : new Error('Facebook Page video chunk transfer failed.');
    }
  }

  return {totalBytes};
}

export async function uploadReelFileToFacebookStream(params: {
  backendBaseUrl: string;
  jobId: string;
  pageId: string;
  videoId: string;
  idToken: string;
  file: Blob;
  onProgress?: (progress: FacebookUploadProgress) => void;
  transport?: FacebookUploadTransport;
  retryDelayMs?: number;
}): Promise<{videoId: string; totalBytes: number}> {
  const totalBytes = params.file.size;
  if (totalBytes <= 0) {
    throw new Error('Selected Reel video file is empty (0 bytes) and cannot be uploaded.');
  }

  const transport = params.transport ?? createFacebookBrowserXhrTransport();
  const retryDelayMs = params.retryDelayMs ?? 900;
  const endpointUrl =
    `${params.backendBaseUrl}/api/v1/publishing/jobs/${encodeURIComponent(params.jobId)}/facebook/reel-upload` +
    `?videoId=${encodeURIComponent(params.videoId)}` +
    `&pageId=${encodeURIComponent(params.pageId)}`;

  params.onProgress?.({
    phase: 'uploading',
    percent: 0,
    bytesUploaded: 0,
    totalBytes,
    message: 'Starting Facebook Reel binary stream...',
  });

  let retries = 0;
  while (true) {
    try {
      const response = await transport.uploadReelStream({
        endpointUrl,
        idToken: params.idToken,
        file: params.file,
        onProgress: (loadedBytes) => {
          const clamped = Math.min(totalBytes, loadedBytes);
          const pct = Math.min(
            99,
            Math.max(0, Math.round((clamped / totalBytes) * 100))
          );
          params.onProgress?.({
            phase: 'uploading',
            percent: pct,
            bytesUploaded: clamped,
            totalBytes,
            message: `Uploading Facebook Reel (${pct}%)...`,
          });
        },
      });

      if (response.status >= 200 && response.status < 300) {
        params.onProgress?.({
          phase: 'uploading',
          percent: 100,
          bytesUploaded: totalBytes,
          totalBytes,
          message: 'Facebook Reel upload reached 100%.',
        });
        return {videoId: response.videoId || params.videoId, totalBytes};
      }

      if (
        response.status >= 500 &&
        response.status < 600 &&
        retries < MAX_FB_CHUNK_RETRIES
      ) {
        retries += 1;
        await new Promise((r) => setTimeout(r, retryDelayMs * retries));
        continue;
      }

      throw new NonRetryableFacebookError(
        response.errorMessage ||
          `Facebook Reel upload failed (HTTP ${response.status}).`
      );
    } catch (error) {
      if (error instanceof NonRetryableFacebookError) {
        throw error;
      }
      if (retries < MAX_FB_CHUNK_RETRIES) {
        retries += 1;
        await new Promise((r) => setTimeout(r, retryDelayMs * retries));
        continue;
      }
      throw error instanceof Error
        ? error
        : new Error('Facebook Reel binary stream failed.');
    }
  }
}

export function getFacebookPreflightStatus(params: {
  sourceType: PublishingSourceType;
  video: VideoFileReference | null;
  account: PlatformAccount;
  content: FacebookContentPayload;
}) {
  const check = validatePublishingClient({
    sourceType: params.sourceType,
    video: params.video,
    platforms: {
      youtube: {id: 'youtube', name: 'YouTube', status: 'disconnected', accountHandle: ''},
      facebook: params.account,
      instagram: {id: 'instagram', name: 'Instagram', status: 'disconnected', accountHandle: ''},
    },
    youtubeContent: {
      enabled: false,
      title: '',
      description: '',
      hashtags: [],
      tags: [],
      privacy: 'public',
    },
    facebookContent: params.content,
    instagramContent: {enabled: false, caption: '', hashtags: [], shareToFeed: true},
  });

  return check.checks.facebook;
}
