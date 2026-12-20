import type {Readable} from 'node:stream';
import {getEnv} from '../../config/env.js';
import {getFirebaseAdminDb} from '../../config/firebaseAdmin.js';
import {
  resolveSafeFrontendReturnOrigin,
} from './instagramOAuthService.js';
import {
  getValidYouTubeAccessToken,
  isYouTubeOAuthConfigured,
  YOUTUBE_OAUTH_SCOPES,
  type YouTubeConnectionStore,
} from './youtubeOAuthService.js';
import type {
  PlatformPublishOutcome,
  PublishingSourceType,
  VideoFileReference,
  YouTubeContentPayload,
  YouTubeUploadSessionPayload,
} from '../../types/publishing.js';

export const YOUTUBE_REQUIRED_SCOPES = [...YOUTUBE_OAUTH_SCOPES];

const YOUTUBE_RESUMABLE_UPLOAD_ENDPOINT =
  'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';
const YOUTUBE_THUMBNAIL_UPLOAD_ENDPOINT =
  'https://www.googleapis.com/upload/youtube/v3/thumbnails/set';
const YOUTUBE_VIDEOS_LIST_ENDPOINT = 'https://www.googleapis.com/youtube/v3/videos';

const ALLOWED_VIDEO_MIME_TYPES = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-m4v',
]);

const ALLOWED_THUMBNAIL_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{6,32}$/;
const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;
const MIN_SCHEDULE_LEAD_MS = 2 * 60 * 1000;

export function isYouTubeApiConfigured(): boolean {
  return isYouTubeOAuthConfigured() || (() => {
    const env = getEnv();
    return Boolean(env.YOUTUBE_CLIENT_ID && env.YOUTUBE_CLIENT_SECRET);
  })();
}

export interface PlatformConnectionDoc {
  accountId?: string;
  accountName?: string;
  connectionStatus?: string;
  encryptedAccessToken?: string | null;
  encryptedRefreshToken?: string | null;
  tokenExpiry?: string | null;
  grantedScopes?: string[];
  apiHost?: 'facebook' | 'instagram';
}

export async function loadUserPlatformConnection(
  userId: string,
  platform: 'youtube' | 'facebook' | 'instagram'
): Promise<PlatformConnectionDoc | null> {
  try {
    const db = getFirebaseAdminDb();
    const doc = await db.collection('platform_connections').doc(`${userId}_${platform}`).get();
    if (doc.exists) {
      return (doc.data() as PlatformConnectionDoc) ?? null;
    }
    const querySnap = await db
      .collection('platform_connections')
      .where('userId', '==', userId)
      .where('platform', '==', platform)
      .limit(1)
      .get();
    const firstDoc = querySnap.docs[0];
    if (!firstDoc) {
      return null;
    }
    return (firstDoc.data() as PlatformConnectionDoc) ?? null;
  } catch {
    return null;
  }
}

export function isValidYouTubeVideoId(videoId: string): boolean {
  return YOUTUBE_VIDEO_ID_PATTERN.test(videoId.trim());
}

export function buildYouTubeCanonicalUrl(
  videoId: string,
  sourceType: PublishingSourceType
): string {
  const safeId = encodeURIComponent(videoId.trim());
  return sourceType === 'short'
    ? `https://youtube.com/shorts/${safeId}`
    : `https://www.youtube.com/watch?v=${safeId}`;
}

function normalizeTag(raw: string): string {
  return raw.replace(/^#+/, '').trim();
}

export interface BuiltYouTubeVideoMetadata {
  requestBody: {
    snippet: {
      title: string;
      description: string;
      tags: string[];
      categoryId: string;
    };
    status: {
      privacyStatus: 'public' | 'private' | 'unlisted';
      selfDeclaredMadeForKids: boolean;
      publishAt?: string;
    };
  };
  scheduledPublishAt: string | null;
  effectivePrivacy: 'public' | 'private' | 'unlisted';
}

export function buildYouTubeVideoMetadata(params: {
  sourceType: PublishingSourceType;
  content: YouTubeContentPayload;
  nowMs?: number;
  omitPublishAt?: boolean;
}): BuiltYouTubeVideoMetadata {
  const nowMs = params.nowMs ?? Date.now();
  const rawTitle = params.content.title.trim() || 'JEENEX LIVE Upload';
  const title = rawTitle.slice(0, 100);

  const hashtagText = params.content.hashtags
    .map((h) => (h.trim().startsWith('#') ? h.trim() : `#${h.trim()}`))
    .filter((h) => h.length > 1)
    .join(' ');

  let description = params.content.description.trim();
  if (hashtagText) {
    description = description ? `${description}\n\n${hashtagText}` : hashtagText;
  }

  if (
    params.sourceType === 'short' &&
    !/(^|\s)#shorts\b/i.test(description)
  ) {
    description = description ? `${description}\n#Shorts` : '#Shorts';
  }
  description = description.slice(0, 5000);

  const seenTags = new Set<string>();
  const tags: string[] = [];
  const pushTag = (raw: string) => {
    const cleaned = normalizeTag(raw);
    if (!cleaned || seenTags.has(cleaned.toLowerCase())) return;
    if (tags.length >= 30) return;
    seenTags.add(cleaned.toLowerCase());
    tags.push(cleaned.slice(0, 80));
  };

  for (const tag of params.content.tags) {
    pushTag(tag);
  }
  for (const h of params.content.hashtags) {
    pushTag(h);
  }
  if (params.sourceType === 'short') {
    pushTag('Shorts');
  }

  let scheduledPublishAt: string | null = null;
  let effectivePrivacy: 'public' | 'private' | 'unlisted' = params.content.privacy;

  if (!params.omitPublishAt && params.content.publishAt && params.content.publishAt.trim()) {
    const parsedMs = Date.parse(params.content.publishAt.trim());
    if (Number.isNaN(parsedMs)) {
      throw new Error('YouTube publishAt timestamp is not a valid ISO-8601 date.');
    }
    if (parsedMs < nowMs + MIN_SCHEDULE_LEAD_MS) {
      throw new Error(
        'YouTube scheduled publishAt must be at least 2 minutes in the future.'
      );
    }
    scheduledPublishAt = new Date(parsedMs).toISOString();
    // YouTube Data API v3 requires privacyStatus='private' whenever publishAt is specified.
    effectivePrivacy = 'private';
  }

  return {
    requestBody: {
      snippet: {
        title,
        description,
        tags,
        categoryId: '22',
      },
      status: {
        privacyStatus: effectivePrivacy,
        selfDeclaredMadeForKids: false,
        ...(scheduledPublishAt ? {publishAt: scheduledPublishAt} : {}),
      },
    },
    scheduledPublishAt,
    effectivePrivacy,
  };
}

function sanitizeGoogleApiErrorMessage(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 220) : fallback;
}

function resolveUploadVideoMimeType(rawMime: string): string {
  const lower = rawMime.trim().toLowerCase();
  if (ALLOWED_VIDEO_MIME_TYPES.has(lower)) {
    return lower;
  }
  return 'video/mp4';
}

export interface InitiateYouTubeResumableInput {
  jobId: string;
  userId: string;
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  content: YouTubeContentPayload;
  frontendOrigin?: string | null;
}

export type InitiateYouTubeResumableResult =
  | {
      ok: true;
      session: YouTubeUploadSessionPayload;
    }
  | {
      ok: false;
      status: 'integration_pending' | 'failed';
      errorCode: string;
      errorMessage: string;
    };

export async function initiateYouTubeResumableUploadSession(
  input: InitiateYouTubeResumableInput,
  options: {
    connectionStore?: YouTubeConnectionStore;
    fetchFn?: typeof fetch;
    nowMs?: number;
    timeoutMs?: number;
    omitPublishAt?: boolean;
  } = {}
): Promise<InitiateYouTubeResumableResult> {
  const nowMs = options.nowMs ?? Date.now();
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;

  let metadata: BuiltYouTubeVideoMetadata;
  try {
    metadata = buildYouTubeVideoMetadata({
      sourceType: input.sourceType,
      content: input.content,
      nowMs,
      omitPublishAt: options.omitPublishAt,
    });
  } catch (err) {
    return {
      ok: false,
      status: 'failed',
      errorCode: 'YOUTUBE_VALIDATION_FAILED',
      errorMessage:
        err instanceof Error ? err.message : 'Invalid YouTube video metadata.',
    };
  }

  let tokenResult = await getValidYouTubeAccessToken(input.userId, {
    connectionStore: options.connectionStore,
    fetchFn,
    nowMs,
    timeoutMs,
  });
  if (!tokenResult.ok) {
    return {
      ok: false,
      status: tokenResult.status,
      errorCode: tokenResult.errorCode,
      errorMessage: tokenResult.errorMessage,
    };
  }

  const safeOrigin = resolveSafeFrontendReturnOrigin(input.frontendOrigin);
  const uploadContentType = resolveUploadVideoMimeType(input.videoFileReference.mimeType);

  const attemptInit = async (accessToken: string) => {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': uploadContentType,
      Origin: safeOrigin,
    };
    if (
      typeof input.videoFileReference.fileSizeBytes === 'number' &&
      Number.isFinite(input.videoFileReference.fileSizeBytes) &&
      input.videoFileReference.fileSizeBytes > 0
    ) {
      headers['X-Upload-Content-Length'] = String(
        Math.floor(input.videoFileReference.fileSizeBytes)
      );
    }

    return fetchFn(YOUTUBE_RESUMABLE_UPLOAD_ENDPOINT, {
      method: 'POST',
      headers,
      body: JSON.stringify(metadata.requestBody),
      signal: AbortSignal.timeout(timeoutMs),
    });
  };

  try {
    let initRes = await attemptInit(tokenResult.accessToken);
    if (initRes.status === 401 && !tokenResult.refreshed) {
      const refreshed = await getValidYouTubeAccessToken(input.userId, {
        connectionStore: options.connectionStore,
        fetchFn,
        forceRefresh: true,
        nowMs,
        timeoutMs,
      });
      if (!refreshed.ok) {
        return {
          ok: false,
          status: refreshed.status,
          errorCode: refreshed.errorCode,
          errorMessage: refreshed.errorMessage,
        };
      }
      tokenResult = refreshed;
      initRes = await attemptInit(tokenResult.accessToken);
    }

    if (!initRes.ok) {
      const errJson = (await initRes.json().catch(() => null)) as {
        error?: {
          code?: number;
          message?: string;
          errors?: Array<{reason?: string; message?: string}>;
        };
      } | null;
      const reason = errJson?.error?.errors?.[0]?.reason ?? '';
      const rawMsg = errJson?.error?.message ?? errJson?.error?.errors?.[0]?.message;

      if (initRes.status === 401) {
        return {
          ok: false,
          status: 'failed',
          errorCode: 'YOUTUBE_OAUTH_TOKEN_EXPIRED',
          errorMessage:
            'YouTube OAuth session is no longer valid. Reconnect your YouTube channel and retry.',
        };
      }
      if (initRes.status === 403 && reason === 'quotaExceeded') {
        return {
          ok: false,
          status: 'failed',
          errorCode: 'YOUTUBE_QUOTA_EXCEEDED',
          errorMessage:
            'YouTube Data API v3 daily upload quota has been reached. Try again after quota resets.',
        };
      }
      if (initRes.status === 403 && reason === 'youtubeSignupRequired') {
        return {
          ok: false,
          status: 'failed',
          errorCode: 'YOUTUBE_NO_CHANNEL_FOUND',
          errorMessage:
            'This Google account does not have an active YouTube channel. Create one in YouTube Studio and reconnect.',
        };
      }
      return {
        ok: false,
        status: 'failed',
        errorCode:
          initRes.status === 403
            ? 'YOUTUBE_PERMISSION_DENIED'
            : 'YOUTUBE_UPLOAD_INIT_FAILED',
        errorMessage: sanitizeGoogleApiErrorMessage(
          rawMsg,
          `YouTube rejected upload session initialization (HTTP ${initRes.status}).`
        ),
      };
    }

    const locationHeader = initRes.headers.get('location')?.trim() ?? '';
    let parsedLocation: URL | null = null;
    try {
      parsedLocation = locationHeader ? new URL(locationHeader) : null;
    } catch {
      parsedLocation = null;
    }

    if (
      !parsedLocation ||
      parsedLocation.protocol !== 'https:' ||
      (parsedLocation.hostname !== 'www.googleapis.com' &&
        !parsedLocation.hostname.endsWith('.googleapis.com'))
    ) {
      return {
        ok: false,
        status: 'failed',
        errorCode: 'YOUTUBE_INVALID_RESUMABLE_LOCATION',
        errorMessage:
          'YouTube API did not return a valid HTTPS resumable upload session URL.',
      };
    }

    return {
      ok: true,
      session: {
        jobId: input.jobId,
        uploadUrl: parsedLocation.toString(),
        channelId: tokenResult.channelId,
        channelName: tokenResult.channelName,
        scheduledPublishAt: metadata.scheduledPublishAt,
        effectivePrivacy: metadata.effectivePrivacy,
      },
    };
  } catch (error) {
    return {
      ok: false,
      status: 'failed',
      errorCode: 'YOUTUBE_UPLOAD_INIT_NETWORK_ERROR',
      errorMessage:
        error instanceof Error
          ? error.message
          : 'Network error while initializing YouTube resumable upload.',
    };
  }
}

export interface UploadYouTubeThumbnailResult {
  uploaded: boolean;
  verified?: boolean;
  thumbnailUrl?: string | null;
  warningCode?: string;
  warningMessage?: string;
}

export async function uploadYouTubeThumbnailToVideo(
  input: {
    userId: string;
    videoId: string;
    imageBuffer: Buffer;
    mimeType: string;
  },
  options: {
    connectionStore?: YouTubeConnectionStore;
    fetchFn?: typeof fetch;
    nowMs?: number;
    timeoutMs?: number;
    retryDelayMs?: number;
  } = {}
): Promise<UploadYouTubeThumbnailResult> {
  const cleanVideoId = input.videoId.trim();
  if (!isValidYouTubeVideoId(cleanVideoId)) {
    return {
      uploaded: false,
      verified: false,
      warningCode: 'INVALID_YOUTUBE_VIDEO_ID',
      warningMessage: 'Invalid YouTube video ID for custom thumbnail upload.',
    };
  }

  const normalizedMime = input.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_THUMBNAIL_MIME_TYPES.has(normalizedMime)) {
    return {
      uploaded: false,
      verified: false,
      warningCode: 'INVALID_THUMBNAIL_MIME',
      warningMessage: 'YouTube thumbnails must be JPEG, PNG, or WebP.',
    };
  }

  if (input.imageBuffer.length === 0 || input.imageBuffer.length > MAX_THUMBNAIL_BYTES) {
    return {
      uploaded: false,
      verified: false,
      warningCode: 'THUMBNAIL_TOO_LARGE',
      warningMessage: 'YouTube custom thumbnails must be under 2 MB.',
    };
  }

  const nowMs = options.nowMs ?? Date.now();
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 25_000;
  const retryDelayMs = options.retryDelayMs ?? 900;

  let tokenResult = await getValidYouTubeAccessToken(input.userId, {
    connectionStore: options.connectionStore,
    fetchFn,
    nowMs,
    timeoutMs,
  });
  if (!tokenResult.ok) {
    return {
      uploaded: false,
      verified: false,
      warningCode: tokenResult.errorCode,
      warningMessage: tokenResult.errorMessage,
    };
  }

  const endpoint = `${YOUTUBE_THUMBNAIL_UPLOAD_ENDPOINT}?videoId=${encodeURIComponent(cleanVideoId)}`;
  const sendThumb = (accessToken: string) =>
    fetchFn(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': normalizedMime,
        'Content-Length': String(input.imageBuffer.length),
      },
      body: new Uint8Array(input.imageBuffer),
      signal: AbortSignal.timeout(timeoutMs),
    });

  try {
    let res = await sendThumb(tokenResult.accessToken);
    if (res.status === 401 && !tokenResult.refreshed) {
      const refreshed = await getValidYouTubeAccessToken(input.userId, {
        connectionStore: options.connectionStore,
        fetchFn,
        forceRefresh: true,
        nowMs,
        timeoutMs,
      });
      if (refreshed.ok) {
        tokenResult = refreshed;
        res = await sendThumb(tokenResult.accessToken);
      }
    }

    // YouTube Data API v3 occasionally returns 404/409/503 right after resumable finish while video indexing propagates
    if (res.status === 404 || res.status === 409 || res.status === 500 || res.status === 503) {
      if (retryDelayMs > 0) {
        await new Promise((r) => setTimeout(r, retryDelayMs));
      }
      res = await sendThumb(tokenResult.accessToken);
    }

    if (!res.ok) {
      const errJson = (await res.json().catch(() => null)) as {
        error?: {message?: string; errors?: Array<{reason?: string}>};
      } | null;
      const reason = errJson?.error?.errors?.[0]?.reason ?? '';
      if (res.status === 403 && reason === 'forbidden') {
        return {
          uploaded: false,
          verified: false,
          warningCode: 'YOUTUBE_THUMBNAIL_VERIFICATION_REQUIRED',
          warningMessage:
            'Video uploaded, but YouTube requires channel phone verification to set custom thumbnails.',
        };
      }
      return {
        uploaded: false,
        verified: false,
        warningCode: 'YOUTUBE_THUMBNAIL_UPLOAD_FAILED',
        warningMessage: sanitizeGoogleApiErrorMessage(
          errJson?.error?.message,
          `Custom thumbnail upload returned HTTP ${res.status}.`
        ),
      };
    }

    const okJson = (await res.json().catch(() => null)) as {
      items?: Array<{
        maxres?: {url?: string};
        standard?: {url?: string};
        high?: {url?: string};
        medium?: {url?: string};
        default?: {url?: string};
      }>;
    } | null;

    const thumbDetails = okJson?.items?.[0];
    let thumbnailUrl =
      thumbDetails?.maxres?.url ||
      thumbDetails?.high?.url ||
      thumbDetails?.medium?.url ||
      thumbDetails?.standard?.url ||
      thumbDetails?.default?.url ||
      null;

    let verified = Boolean(thumbnailUrl || okJson?.items?.length);
    if (!thumbnailUrl) {
      // Best-effort confirm thumbnail URL via videos.list snippet when response body was empty
      try {
        const checkUrl = `${YOUTUBE_VIDEOS_LIST_ENDPOINT}?part=snippet&id=${encodeURIComponent(cleanVideoId)}`;
        const checkRes = await fetchFn(checkUrl, {
          method: 'GET',
          headers: {Authorization: `Bearer ${tokenResult.accessToken}`},
          signal: AbortSignal.timeout(8_000),
        });
        if (checkRes.ok) {
          const checkJson = (await checkRes.json().catch(() => null)) as {
            items?: Array<{
              snippet?: {
                thumbnails?: {
                  maxres?: {url?: string};
                  high?: {url?: string};
                  medium?: {url?: string};
                  default?: {url?: string};
                };
              };
            }>;
          } | null;
          const t = checkJson?.items?.[0]?.snippet?.thumbnails;
          thumbnailUrl = t?.maxres?.url || t?.high?.url || t?.medium?.url || t?.default?.url || null;
          if (thumbnailUrl) verified = true;
        }
      } catch {
        // Non-fatal verification fallback; thumbnails.set returned 2xx
      }
    }

    return {uploaded: true, verified, thumbnailUrl};
  } catch (error) {
    return {
      uploaded: false,
      verified: false,
      warningCode: 'YOUTUBE_THUMBNAIL_NETWORK_ERROR',
      warningMessage:
        error instanceof Error ? error.message : 'Network error uploading custom thumbnail.',
    };
  }
}

export type VerifyAndCompleteYouTubeUploadResult =
  | {
      ok: true;
      status: 'published' | 'scheduled';
      postId: string;
      publishedUrl: string;
      scheduledPublishAt: string | null;
    }
  | {
      ok: false;
      httpStatus: 400 | 401 | 403 | 404 | 502;
      errorCode: string;
      errorMessage: string;
    };

export async function verifyAndCompleteYouTubeUpload(
  input: {
    userId: string;
    videoId: string;
    sourceType: PublishingSourceType;
    scheduledPublishAt?: string | null;
  },
  options: {
    connectionStore?: YouTubeConnectionStore;
    fetchFn?: typeof fetch;
    nowMs?: number;
    timeoutMs?: number;
  } = {}
): Promise<VerifyAndCompleteYouTubeUploadResult> {
  const cleanVideoId = input.videoId.trim();
  if (!isValidYouTubeVideoId(cleanVideoId)) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'INVALID_YOUTUBE_VIDEO_ID',
      errorMessage: 'The supplied YouTube video ID is invalid.',
    };
  }

  const nowMs = options.nowMs ?? Date.now();
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;

  let tokenResult = await getValidYouTubeAccessToken(input.userId, {
    connectionStore: options.connectionStore,
    fetchFn,
    nowMs,
    timeoutMs,
  });
  if (!tokenResult.ok) {
    return {
      ok: false,
      httpStatus: 401,
      errorCode: tokenResult.errorCode,
      errorMessage: tokenResult.errorMessage,
    };
  }

  const verifyUrl = `${YOUTUBE_VIDEOS_LIST_ENDPOINT}?part=snippet,status&id=${encodeURIComponent(cleanVideoId)}`;
  const fetchVideo = (accessToken: string) =>
    fetchFn(verifyUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

  try {
    let res = await fetchVideo(tokenResult.accessToken);
    if (res.status === 401 && !tokenResult.refreshed) {
      const refreshed = await getValidYouTubeAccessToken(input.userId, {
        connectionStore: options.connectionStore,
        fetchFn,
        forceRefresh: true,
        nowMs,
        timeoutMs,
      });
      if (!refreshed.ok) {
        return {
          ok: false,
          httpStatus: 401,
          errorCode: refreshed.errorCode,
          errorMessage: refreshed.errorMessage,
        };
      }
      tokenResult = refreshed;
      res = await fetchVideo(tokenResult.accessToken);
    }

    if (!res.ok) {
      const errJson = (await res.json().catch(() => null)) as {
        error?: {message?: string};
      } | null;
      return {
        ok: false,
        httpStatus: 502,
        errorCode: 'YOUTUBE_VIDEO_VERIFICATION_FAILED',
        errorMessage: sanitizeGoogleApiErrorMessage(
          errJson?.error?.message,
          `Failed to verify uploaded YouTube video (HTTP ${res.status}).`
        ),
      };
    }

    const bodyJson = (await res.json().catch(() => null)) as {
      items?: Array<{
        id?: string;
        snippet?: {channelId?: string; title?: string};
        status?: {
          privacyStatus?: string;
          publishAt?: string;
          uploadStatus?: string;
        };
      }>;
    } | null;

    const item = bodyJson?.items?.find((v) => v.id === cleanVideoId);
    if (!item?.id) {
      return {
        ok: false,
        httpStatus: 404,
        errorCode: 'YOUTUBE_VIDEO_NOT_FOUND',
        errorMessage:
          'Uploaded video was not found on YouTube yet. Wait a moment or retry the upload.',
      };
    }

    const ownerChannelId = item.snippet?.channelId?.trim();
    if (
      tokenResult.channelId &&
      ownerChannelId &&
      ownerChannelId !== tokenResult.channelId
    ) {
      return {
        ok: false,
        httpStatus: 403,
        errorCode: 'YOUTUBE_VIDEO_CHANNEL_MISMATCH',
        errorMessage:
          'The supplied YouTube video ID belongs to a different YouTube channel.',
      };
    }

    const confirmedPublishAt =
      item.status?.publishAt ?? input.scheduledPublishAt ?? null;
    const isScheduled = Boolean(
      confirmedPublishAt &&
        (item.status?.privacyStatus === 'private' || input.scheduledPublishAt)
    );

    return {
      ok: true,
      status: isScheduled ? 'scheduled' : 'published',
      postId: cleanVideoId,
      publishedUrl: buildYouTubeCanonicalUrl(cleanVideoId, input.sourceType),
      scheduledPublishAt: confirmedPublishAt,
    };
  } catch (error) {
    return {
      ok: false,
      httpStatus: 502,
      errorCode: 'YOUTUBE_VIDEO_VERIFICATION_NETWORK_ERROR',
      errorMessage:
        error instanceof Error
          ? error.message
          : 'Network error while verifying uploaded YouTube video.',
    };
  }
}

export interface YouTubePublishInput {
  userId: string;
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  content: YouTubeContentPayload;
}

export async function publishToYouTube(
  input: YouTubePublishInput
): Promise<PlatformPublishOutcome> {
  if (!input.content.enabled) {
    return {
      platform: 'youtube',
      status: 'not_selected',
      postId: null,
      publishedUrl: null,
      errorCode: null,
      errorMessage: null,
    };
  }

  const tokenResult = await getValidYouTubeAccessToken(input.userId);
  if (!tokenResult.ok) {
    return {
      platform: 'youtube',
      status: tokenResult.status,
      postId: null,
      publishedUrl: null,
      errorCode: tokenResult.errorCode,
      errorMessage: tokenResult.errorMessage,
    };
  }

  // Server-only jobs without a browser resumable upload stream must defer to the browser
  // direct-to-YouTube resumable upload session so binaries never traverse JEENEX LIVE servers.
  return {
    platform: 'youtube',
    status: 'integration_pending',
    postId: null,
    publishedUrl: null,
    errorCode: 'YOUTUBE_RESUMABLE_STREAM_REQUIRED',
    errorMessage:
      'YouTube OAuth session is ready; upload the video binary directly from your browser via the resumable upload session.',
  };
}

export interface PublishYouTubeFromStreamInput {
  jobId: string;
  userId: string;
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  content: YouTubeContentPayload;
  videoStream: Readable | ReadableStream<Uint8Array> | Uint8Array | Buffer;
  contentLengthBytes: number;
  mimeType: string;
  frontendOrigin?: string | null;
}

export async function publishYouTubeVideoFromStream(
  input: PublishYouTubeFromStreamInput,
  options: {
    connectionStore?: YouTubeConnectionStore;
    fetchFn?: typeof fetch;
    nowMs?: number;
    timeoutMs?: number;
    uploadTimeoutMs?: number;
    omitPublishAt?: boolean;
  } = {}
): Promise<PlatformPublishOutcome> {
  if (!input.content.enabled) {
    return {
      platform: 'youtube',
      status: 'not_selected',
      postId: null,
      publishedUrl: null,
      errorCode: null,
      errorMessage: null,
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const uploadTimeoutMs = options.uploadTimeoutMs ?? 15 * 60_000;
  const safeContentLength = Math.floor(input.contentLengthBytes);
  if (!Number.isFinite(safeContentLength) || safeContentLength <= 0) {
    return {
      platform: 'youtube',
      status: 'failed',
      postId: null,
      publishedUrl: null,
      errorCode: 'YOUTUBE_INVALID_MEDIA_SIZE',
      errorMessage: 'Scheduled YouTube video size is invalid or empty.',
    };
  }

  const initRes = await initiateYouTubeResumableUploadSession(
    {
      jobId: input.jobId,
      userId: input.userId,
      sourceType: input.sourceType,
      videoFileReference: {
        ...input.videoFileReference,
        fileSizeBytes: safeContentLength,
        mimeType: input.mimeType,
      },
      content: input.content,
      frontendOrigin: input.frontendOrigin,
    },
    {
      connectionStore: options.connectionStore,
      fetchFn,
      nowMs: options.nowMs,
      timeoutMs: options.timeoutMs,
      omitPublishAt: options.omitPublishAt ?? true,
    }
  );
  if (!initRes.ok) {
    return {
      platform: 'youtube',
      status: initRes.status,
      postId: null,
      publishedUrl: null,
      errorCode: initRes.errorCode,
      errorMessage: initRes.errorMessage,
    };
  }

  const uploadContentType = resolveUploadVideoMimeType(input.mimeType);
  const requestInit: RequestInit & {duplex?: 'half'} = {
    method: 'PUT',
    headers: {
      'Content-Type': uploadContentType,
      'Content-Length': String(safeContentLength),
    },
    body: input.videoStream as unknown as BodyInit,
    duplex: 'half',
    signal: AbortSignal.timeout(uploadTimeoutMs),
  };

  try {
    const uploadRes = await fetchFn(initRes.session.uploadUrl, requestInit);
    const bodyJson = (await uploadRes.json().catch(() => null)) as {
      id?: string;
      error?: {
        code?: number;
        message?: string;
        errors?: Array<{reason?: string; message?: string}>;
      };
    } | null;

    if (!uploadRes.ok) {
      const reason = bodyJson?.error?.errors?.[0]?.reason ?? '';
      const rawMsg = bodyJson?.error?.message ?? bodyJson?.error?.errors?.[0]?.message;
      const isTemporary =
        uploadRes.status === 429 ||
        uploadRes.status >= 500 ||
        reason === 'backendError' ||
        reason === 'rateLimitExceeded';
      return {
        platform: 'youtube',
        status: 'failed',
        postId: null,
        publishedUrl: null,
        errorCode: isTemporary
          ? 'YOUTUBE_UPLOAD_TEMPORARY_ERROR'
          : uploadRes.status === 401
            ? 'YOUTUBE_OAUTH_TOKEN_EXPIRED'
            : reason === 'quotaExceeded'
              ? 'YOUTUBE_QUOTA_EXCEEDED'
              : 'YOUTUBE_RESUMABLE_UPLOAD_FAILED',
        errorMessage: sanitizeGoogleApiErrorMessage(
          rawMsg,
          `YouTube resumable upload failed (HTTP ${uploadRes.status}).`
        ),
      };
    }

    const uploadedVideoId = bodyJson?.id?.trim() ?? '';
    if (!isValidYouTubeVideoId(uploadedVideoId)) {
      return {
        platform: 'youtube',
        status: 'failed',
        postId: null,
        publishedUrl: null,
        errorCode: 'YOUTUBE_MISSING_VIDEO_ID',
        errorMessage:
          'YouTube upload completed without returning a confirmed video ID. Retry to verify or re-upload.',
      };
    }

    return {
      platform: 'youtube',
      status: initRes.session.scheduledPublishAt ? 'scheduled' : 'published',
      postId: uploadedVideoId,
      publishedUrl: buildYouTubeCanonicalUrl(uploadedVideoId, input.sourceType),
      errorCode: null,
      errorMessage: null,
    };
  } catch (error) {
    return {
      platform: 'youtube',
      status: 'failed',
      postId: null,
      publishedUrl: null,
      errorCode: 'YOUTUBE_UPLOAD_TEMPORARY_ERROR',
      errorMessage:
        error instanceof Error
          ? error.message
          : 'Network error while streaming video to YouTube.',
    };
  }
}
