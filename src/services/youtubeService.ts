import type {PlatformAccount} from '../types/app';
import type {
  PublishingSourceType,
  VideoFileReference,
  YouTubeContentPayload,
} from '../types/publishing';
import {validatePublishingClient} from './mediaValidationService';

export const YOUTUBE_SERVICE_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube.force-ssl',
] as const;

export type YouTubeUploadPhase =
  | 'initiating'
  | 'uploading'
  | 'thumbnail'
  | 'finalizing'
  | 'completed'
  | 'failed';

export interface YouTubeUploadProgress {
  jobId?: string;
  phase: YouTubeUploadPhase;
  percent: number;
  bytesUploaded: number;
  totalBytes: number;
  message: string;
}

export interface ResumableChunkResponse {
  status: number;
  rangeHeader: string | null;
  responseText: string;
}

export interface ResumableUploadChunkTransport {
  uploadChunk: (params: {
    uploadUrl: string;
    chunk: Blob;
    startByte: number;
    endByteExclusive: number;
    totalBytes: number;
    mimeType: string;
    onChunkProgress: (loadedBytes: number) => void;
  }) => Promise<ResumableChunkResponse>;
  queryUploadedOffset?: (params: {
    uploadUrl: string;
    totalBytes: number;
  }) => Promise<{committedNextByte: number; completedVideoId?: string}>;
}

const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024; // 4 MB (multiple of 256 KB)
const MAX_CHUNK_RETRIES = 3;

export function parseGoogleRangeHeaderNextOffset(
  rangeHeader: string | null | undefined
): number | null {
  if (!rangeHeader) return null;
  const match = /bytes=\d+-(\d+)/i.exec(rangeHeader);
  if (!match) return null;
  const lastByte = Number(match[1]);
  if (!Number.isSafeInteger(lastByte) || lastByte < 0) {
    return null;
  }
  return lastByte + 1;
}

function parseYouTubeUploadVideoId(responseText: string): string | null {
  if (!responseText) return null;
  try {
    const parsed = JSON.parse(responseText) as {id?: string};
    if (typeof parsed?.id === 'string' && parsed.id.trim().length > 0) {
      return parsed.id.trim();
    }
  } catch {
    // Ignore non-JSON bodies
  }
  return null;
}

function parseGoogleUploadError(responseText: string, status: number): string {
  try {
    const parsed = JSON.parse(responseText) as {
      error?: {message?: string; errors?: Array<{message?: string}>};
    };
    const msg =
      parsed?.error?.message ?? parsed?.error?.errors?.[0]?.message;
    if (msg) return msg;
  } catch {
    // Ignore parse failure
  }
  return `YouTube upload failed (HTTP ${status}).`;
}

export function createBrowserXhrTransport(
  createXhr: () => XMLHttpRequest = () => new XMLHttpRequest()
): ResumableUploadChunkTransport {
  return {
    uploadChunk({
      uploadUrl,
      chunk,
      startByte,
      endByteExclusive,
      totalBytes,
      mimeType,
      onChunkProgress,
    }) {
      return new Promise<ResumableChunkResponse>((resolve, reject) => {
        const xhr = createXhr();
        xhr.open('PUT', uploadUrl, true);
        xhr.setRequestHeader('Content-Type', mimeType || 'video/mp4');
        xhr.setRequestHeader(
          'Content-Range',
          `bytes ${startByte}-${endByteExclusive - 1}/${totalBytes}`
        );

        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable) {
            onChunkProgress(event.loaded);
          }
        };

        xhr.onload = () => {
          resolve({
            status: xhr.status,
            rangeHeader: xhr.getResponseHeader('Range'),
            responseText: xhr.responseText ?? '',
          });
        };

        xhr.onerror = () => {
          reject(new Error('Network interruption during direct YouTube video upload.'));
        };

        xhr.onabort = () => {
          reject(new Error('YouTube video upload was cancelled.'));
        };

        xhr.send(chunk);
      });
    },

    queryUploadedOffset({uploadUrl, totalBytes}) {
      return new Promise((resolve, reject) => {
        const xhr = createXhr();
        xhr.open('PUT', uploadUrl, true);
        xhr.setRequestHeader('Content-Range', `bytes */${totalBytes}`);

        xhr.onload = () => {
          if (xhr.status === 200 || xhr.status === 201) {
            const videoId = parseYouTubeUploadVideoId(xhr.responseText ?? '');
            resolve({
              committedNextByte: totalBytes,
              completedVideoId: videoId ?? undefined,
            });
            return;
          }
          if (xhr.status === 308) {
            const next = parseGoogleRangeHeaderNextOffset(
              xhr.getResponseHeader('Range')
            );
            resolve({committedNextByte: next ?? 0});
            return;
          }
          reject(
            new Error(
              parseGoogleUploadError(xhr.responseText ?? '', xhr.status)
            )
          );
        };

        xhr.onerror = () => {
          reject(new Error('Unable to resume upload offset from YouTube.'));
        };

        xhr.send();
      });
    },
  };
}

export async function uploadVideoFileToYouTubeResumableUrl(params: {
  uploadUrl: string;
  file: Blob;
  mimeType?: string;
  chunkSizeBytes?: number;
  onProgress?: (progress: YouTubeUploadProgress) => void;
  transport?: ResumableUploadChunkTransport;
  retryDelayMs?: number;
}): Promise<{videoId: string; totalBytes: number}> {
  const totalBytes = params.file.size;
  if (totalBytes <= 0) {
    throw new Error('Selected video file is empty (0 bytes) and cannot be uploaded.');
  }

  const chunkSize = Math.max(256 * 1024, params.chunkSizeBytes ?? DEFAULT_CHUNK_BYTES);
  const mimeType = params.mimeType?.trim() || params.file.type || 'video/mp4';
  const transport = params.transport ?? createBrowserXhrTransport();
  const retryDelayMs = params.retryDelayMs ?? 900;

  let offset = 0;
  let retries = 0;

  params.onProgress?.({
    phase: 'uploading',
    percent: 0,
    bytesUploaded: 0,
    totalBytes,
    message: 'Starting direct resumable upload to YouTube...',
  });

  while (offset < totalBytes) {
    const endByteExclusive = Math.min(totalBytes, offset + chunkSize);
    const chunk = params.file.slice(offset, endByteExclusive);

    try {
      const response = await transport.uploadChunk({
        uploadUrl: params.uploadUrl,
        chunk,
        startByte: offset,
        endByteExclusive,
        totalBytes,
        mimeType,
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
            message: `Uploading video directly to YouTube (${pct}%)...`,
          });
        },
      });

      if (response.status === 200 || response.status === 201) {
        const videoId = parseYouTubeUploadVideoId(response.responseText);
        if (!videoId) {
          throw new Error(
            'YouTube upload completed but did not return a video ID.'
          );
        }
        params.onProgress?.({
          phase: 'uploading',
          percent: 100,
          bytesUploaded: totalBytes,
          totalBytes,
          message: 'Video binary upload reached 100%.',
        });
        return {videoId, totalBytes};
      }

      if (response.status === 308) {
        const parsedNext = parseGoogleRangeHeaderNextOffset(response.rangeHeader);
        offset = parsedNext !== null ? Math.max(offset, parsedNext) : endByteExclusive;
        retries = 0;
        const pct = Math.min(
          99,
          Math.max(0, Math.round((offset / totalBytes) * 100))
        );
        params.onProgress?.({
          phase: 'uploading',
          percent: pct,
          bytesUploaded: offset,
          totalBytes,
          message: `Uploading video directly to YouTube (${pct}%)...`,
        });
        continue;
      }

      if (response.status >= 500 && response.status < 600 && retries < MAX_CHUNK_RETRIES) {
        retries += 1;
        await new Promise((r) => setTimeout(r, retryDelayMs * retries));
        if (transport.queryUploadedOffset) {
          const resumed = await transport.queryUploadedOffset({
            uploadUrl: params.uploadUrl,
            totalBytes,
          });
          if (resumed.completedVideoId) {
            return {videoId: resumed.completedVideoId, totalBytes};
          }
          offset = resumed.committedNextByte;
        }
        continue;
      }

      throw new Error(
        parseGoogleUploadError(response.responseText, response.status)
      );
    } catch (error) {
      if (retries < MAX_CHUNK_RETRIES) {
        retries += 1;
        await new Promise((r) => setTimeout(r, retryDelayMs * retries));
        if (transport.queryUploadedOffset) {
          try {
            const resumed = await transport.queryUploadedOffset({
              uploadUrl: params.uploadUrl,
              totalBytes,
            });
            if (resumed.completedVideoId) {
              return {videoId: resumed.completedVideoId, totalBytes};
            }
            offset = resumed.committedNextByte;
            continue;
          } catch {
            // Fall through if resume probe fails
          }
        } else {
          continue;
        }
      }
      throw error instanceof Error
        ? error
        : new Error('Direct YouTube resumable upload failed.');
    }
  }

  throw new Error('YouTube upload stream ended without confirming a video ID.');
}

export function getYouTubePreflightStatus(params: {
  sourceType: PublishingSourceType;
  video: VideoFileReference | null;
  account: PlatformAccount;
  content: YouTubeContentPayload;
}) {
  const check = validatePublishingClient({
    sourceType: params.sourceType,
    video: params.video,
    platforms: {
      youtube: params.account,
      facebook: {id: 'facebook', name: 'Facebook', status: 'disconnected', accountHandle: ''},
      instagram: {id: 'instagram', name: 'Instagram', status: 'disconnected', accountHandle: ''},
    },
    youtubeContent: params.content,
    facebookContent: {enabled: false, caption: '', hashtags: [], publishingType: 'video'},
    instagramContent: {enabled: false, caption: '', hashtags: [], shareToFeed: true},
  });

  return check.checks.youtube;
}
