import {getEnv} from '../../config/env.js';
import type {
  FacebookContentPayload,
  FacebookUploadSessionPayload,
  PlatformPublishOutcome,
  PublishingSourceType,
  VideoFileReference,
} from '../../types/publishing.js';
import {
  FACEBOOK_OAUTH_SCOPES,
  getDefaultFacebookConnectionStore,
  getValidFacebookPageToken,
  isFacebookOAuthConfigured,
  type FacebookConnectionStore,
} from './facebookOAuthService.js';

export const FACEBOOK_REQUIRED_SCOPES = [...FACEBOOK_OAUTH_SCOPES];

const META_GRAPH_VERSION = 'v25.0';
const META_GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`;
const META_GRAPH_VIDEO_BASE = `https://graph-video.facebook.com/${META_GRAPH_VERSION}`;
const META_RUPLOAD_BASE = `https://rupload.facebook.com/video-upload/${META_GRAPH_VERSION}`;

export const FACEBOOK_RECOMMENDED_CHUNK_SIZE_BYTES = 4 * 1024 * 1024;
export const FACEBOOK_VIDEO_ID_PATTERN = /^\d{5,40}$/;
export const FACEBOOK_MIN_SCHEDULE_LEAD_MS = 10 * 60 * 1000;
export const FACEBOOK_MAX_SCHEDULE_LEAD_MS = 29 * 24 * 60 * 60 * 1000;

const ALLOWED_THUMBNAIL_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);
const MAX_THUMBNAIL_BYTES = 4 * 1024 * 1024;

export function isMetaApiConfigured(): boolean {
  if (isFacebookOAuthConfigured()) {
    return true;
  }
  const env = getEnv();
  return Boolean(env.META_APP_ID && env.META_APP_SECRET);
}

export function isValidFacebookVideoId(videoId: string): boolean {
  return FACEBOOK_VIDEO_ID_PATTERN.test(videoId.trim());
}

export function resolveFacebookPublishingType(
  sourceType: PublishingSourceType,
  content: FacebookContentPayload
): 'video' | 'reel' {
  return sourceType === 'short' || content.publishingType === 'reel'
    ? 'reel'
    : 'video';
}

export function buildFacebookPostDescription(
  content: FacebookContentPayload
): string {
  const baseCaption = content.caption.trim();
  const hashtagText = (content.hashtags ?? [])
    .map((h) => {
      const cleaned = h.trim();
      if (!cleaned) return '';
      return cleaned.startsWith('#') ? cleaned : `#${cleaned}`;
    })
    .filter((h) => h.length > 1)
    .join(' ');

  if (baseCaption && hashtagText) {
    return `${baseCaption}\n\n${hashtagText}`.slice(0, 63206);
  }
  return (baseCaption || hashtagText).slice(0, 63206);
}

export function buildFacebookCanonicalUrl(params: {
  pageId: string;
  videoId: string;
  publishingType: 'video' | 'reel';
  permalinkUrl?: string | null;
}): string {
  const rawPermalink = params.permalinkUrl?.trim();
  if (rawPermalink) {
    if (rawPermalink.startsWith('/')) {
      return `https://www.facebook.com${rawPermalink}`;
    }
    try {
      const parsed = new URL(rawPermalink);
      if (
        parsed.protocol === 'https:' &&
        (parsed.hostname === 'facebook.com' ||
          parsed.hostname.endsWith('.facebook.com') ||
          parsed.hostname === 'fb.watch')
      ) {
        return parsed.toString();
      }
    } catch {
      // Fall back to canonical URL construction
    }
  }

  const safeVideoId = encodeURIComponent(params.videoId.trim());
  if (params.publishingType === 'reel') {
    return `https://www.facebook.com/reel/${safeVideoId}`;
  }
  const safePageId = encodeURIComponent(params.pageId.trim());
  return `https://www.facebook.com/${safePageId}/videos/${safeVideoId}/`;
}

export function parseFacebookScheduleUnixSeconds(
  publishAt: string | null | undefined,
  nowMs: number = Date.now()
): {scheduledUnixSeconds: number; scheduledIso: string} | null {
  const raw = publishAt?.trim();
  if (!raw) {
    return null;
  }
  const parsedMs = Date.parse(raw);
  if (Number.isNaN(parsedMs)) {
    throw new Error(
      'Facebook scheduled publishAt must be a valid ISO-8601 date-time string.'
    );
  }
  if (parsedMs < nowMs + FACEBOOK_MIN_SCHEDULE_LEAD_MS) {
    throw new Error(
      'Meta requires scheduled Facebook posts to be at least 10 minutes in the future.'
    );
  }
  if (parsedMs > nowMs + FACEBOOK_MAX_SCHEDULE_LEAD_MS) {
    throw new Error(
      'Meta scheduled Facebook publish time cannot exceed 29 days in the future.'
    );
  }
  return {
    scheduledUnixSeconds: Math.floor(parsedMs / 1000),
    scheduledIso: new Date(parsedMs).toISOString(),
  };
}

interface MetaGraphErrorPayload {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
    error_user_msg?: string;
  };
}

function sanitizeMetaApiErrorMessage(
  raw: string | undefined,
  fallback: string
): string {
  const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 220) : fallback;
}

async function mapMetaPublishingError(params: {
  userId: string;
  httpStatus: number;
  payload: MetaGraphErrorPayload | null;
  fallbackMessage: string;
  defaultErrorCode: string;
  connectionStore?: FacebookConnectionStore;
  nowMs?: number;
}): Promise<{
  ok: false;
  httpStatus: 400 | 401 | 403 | 502;
  errorCode: string;
  errorMessage: string;
}> {
  const code = params.payload?.error?.code;
  const rawMsg =
    params.payload?.error?.error_user_msg ?? params.payload?.error?.message;

  if (params.httpStatus === 401 || code === 190) {
    const store = params.connectionStore ?? getDefaultFacebookConnectionStore();
    await store
      .markFacebookConnectionExpired(
        params.userId,
        new Date(params.nowMs ?? Date.now()).toISOString()
      )
      .catch(() => undefined);

    return {
      ok: false,
      httpStatus: 401,
      errorCode: 'FACEBOOK_OAUTH_TOKEN_EXPIRED',
      errorMessage:
        'Facebook Page OAuth session expired or was revoked. Reconnect your Facebook Page and retry.',
    };
  }

  if (params.httpStatus === 403 || code === 10 || code === 200 || code === 283) {
    return {
      ok: false,
      httpStatus: 403,
      errorCode: 'FACEBOOK_PERMISSION_OR_APP_REVIEW_REQUIRED',
      errorMessage: sanitizeMetaApiErrorMessage(
        rawMsg,
        'Meta rejected this action due to missing Facebook Page permissions or Meta App Review approval.'
      ),
    };
  }

  return {
    ok: false,
    httpStatus: params.httpStatus === 400 ? 400 : 502,
    errorCode: params.defaultErrorCode,
    errorMessage: sanitizeMetaApiErrorMessage(rawMsg, params.fallbackMessage),
  };
}

export type InitiateFacebookUploadResult =
  | {
      ok: true;
      session: FacebookUploadSessionPayload;
    }
  | {
      ok: false;
      status: 'integration_pending' | 'failed';
      errorCode: string;
      errorMessage: string;
    };

export async function initiateFacebookUploadSession(
  input: {
    jobId: string;
    userId: string;
    sourceType: PublishingSourceType;
    videoFileReference: VideoFileReference;
    content: FacebookContentPayload;
  },
  options: {
    connectionStore?: FacebookConnectionStore;
    fetchFn?: typeof fetch;
    nowMs?: number;
    timeoutMs?: number;
    publishImmediatelyAtDueTime?: boolean;
  } = {}
): Promise<InitiateFacebookUploadResult> {
  const nowMs = options.nowMs ?? Date.now();
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const publishingType = resolveFacebookPublishingType(
    input.sourceType,
    input.content
  );

  let scheduleInfo: {scheduledUnixSeconds: number; scheduledIso: string} | null =
    null;
  if (!options.publishImmediatelyAtDueTime) {
    try {
      scheduleInfo = parseFacebookScheduleUnixSeconds(input.content.publishAt, nowMs);
    } catch (error) {
      return {
        ok: false,
        status: 'failed',
        errorCode: 'FACEBOOK_VALIDATION_FAILED',
        errorMessage:
          error instanceof Error
            ? error.message
            : 'Invalid Facebook scheduled publish time.',
      };
    }
  }

  const tokenRes = await getValidFacebookPageToken(input.userId, {
    requestedPageId: input.content.pageId,
    connectionStore: options.connectionStore,
  });
  if (!tokenRes.ok) {
    return {
      ok: false,
      status: tokenRes.status,
      errorCode: tokenRes.errorCode,
      errorMessage: tokenRes.errorMessage,
    };
  }

  if (!tokenRes.canPublishPosts) {
    return {
      ok: false,
      status: 'failed',
      errorCode:
        tokenRes.publishBlockCode ?? 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED',
      errorMessage:
        tokenRes.publishBlockReason ??
        (tokenRes.grantedScopes.length === 0
          ? 'Meta has not confirmed pages_manage_posts permission for this Facebook Page connection. Reconnect Facebook and approve Page publishing permissions.'
          : `Connected Facebook Page only has [${tokenRes.grantedScopes.join(', ')}] (missing pages_manage_posts). Video & Reels publishing requires pages_manage_posts approval in Meta App Dashboard.`),
    };
  }

  try {
    if (publishingType === 'reel') {
      const startParams = new URLSearchParams();
      startParams.set('upload_phase', 'start');
      startParams.set('access_token', tokenRes.accessToken);

      const startRes = await fetchFn(
        `${META_GRAPH_BASE}/${encodeURIComponent(tokenRes.pageId)}/video_reels`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: startParams.toString(),
          signal: AbortSignal.timeout(timeoutMs),
        }
      );

      const startJson = (await startRes.json().catch(() => null)) as
        | ({video_id?: string} & MetaGraphErrorPayload)
        | null;

      if (!startRes.ok) {
        const mapped = await mapMetaPublishingError({
          userId: input.userId,
          httpStatus: startRes.status,
          payload: startJson,
          fallbackMessage: `Meta Reels upload start failed (HTTP ${startRes.status}).`,
          defaultErrorCode: 'FACEBOOK_REEL_UPLOAD_INIT_FAILED',
          connectionStore: options.connectionStore,
          nowMs,
        });
        return {
          ok: false,
          status: 'failed',
          errorCode: mapped.errorCode,
          errorMessage: mapped.errorMessage,
        };
      }

      const videoId = startJson?.video_id?.trim() ?? '';
      if (!isValidFacebookVideoId(videoId)) {
        return {
          ok: false,
          status: 'failed',
          errorCode: 'FACEBOOK_REEL_INVALID_VIDEO_ID',
          errorMessage:
            'Meta Reels API did not return a valid video_id when starting the upload.',
        };
      }

      return {
        ok: true,
        session: {
          jobId: input.jobId,
          pageId: tokenRes.pageId,
          pageName: tokenRes.pageName,
          publishingType: 'reel',
          uploadSessionId: null,
          videoId,
          recommendedChunkSizeBytes: FACEBOOK_RECOMMENDED_CHUNK_SIZE_BYTES,
          scheduledPublishAt: scheduleInfo?.scheduledIso ?? null,
        },
      };
    }

    const fileSize = Math.floor(input.videoFileReference.fileSizeBytes ?? 0);
    if (!Number.isFinite(fileSize) || fileSize <= 0) {
      return {
        ok: false,
        status: 'failed',
        errorCode: 'FACEBOOK_VIDEO_SIZE_MISSING',
        errorMessage:
          'A valid non-zero video file size is required for Facebook resumable Page video upload.',
      };
    }

    const startParams = new URLSearchParams();
    startParams.set('upload_phase', 'start');
    startParams.set('file_size', String(fileSize));
    startParams.set('access_token', tokenRes.accessToken);

    const startRes = await fetchFn(
      `${META_GRAPH_VIDEO_BASE}/${encodeURIComponent(tokenRes.pageId)}/videos`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: startParams.toString(),
        signal: AbortSignal.timeout(timeoutMs),
      }
    );

    const startJson = (await startRes.json().catch(() => null)) as
      | ({
          upload_session_id?: string;
          video_id?: string;
          start_offset?: string;
          end_offset?: string;
        } & MetaGraphErrorPayload)
      | null;

    if (!startRes.ok) {
      const mapped = await mapMetaPublishingError({
        userId: input.userId,
        httpStatus: startRes.status,
        payload: startJson,
        fallbackMessage: `Meta Page Video upload start failed (HTTP ${startRes.status}).`,
        defaultErrorCode: 'FACEBOOK_VIDEO_UPLOAD_INIT_FAILED',
        connectionStore: options.connectionStore,
        nowMs,
      });
      return {
        ok: false,
        status: 'failed',
        errorCode: mapped.errorCode,
        errorMessage: mapped.errorMessage,
      };
    }

    const uploadSessionId = startJson?.upload_session_id?.trim() ?? '';
    const videoId = startJson?.video_id?.trim() ?? '';
    if (!uploadSessionId || !isValidFacebookVideoId(videoId)) {
      return {
        ok: false,
        status: 'failed',
        errorCode: 'FACEBOOK_VIDEO_INVALID_SESSION',
        errorMessage:
          'Meta Graph API did not return a valid upload_session_id and video_id.',
      };
    }

    return {
      ok: true,
      session: {
        jobId: input.jobId,
        pageId: tokenRes.pageId,
        pageName: tokenRes.pageName,
        publishingType: 'video',
        uploadSessionId,
        videoId,
        recommendedChunkSizeBytes: FACEBOOK_RECOMMENDED_CHUNK_SIZE_BYTES,
        scheduledPublishAt: scheduleInfo?.scheduledIso ?? null,
      },
    };
  } catch (error) {
    return {
      ok: false,
      status: 'failed',
      errorCode: 'FACEBOOK_UPLOAD_INIT_NETWORK_ERROR',
      errorMessage:
        error instanceof Error
          ? error.message
          : 'Network error while initializing Facebook Page upload.',
    };
  }
}

export type TransferFacebookVideoChunkResult =
  | {
      ok: true;
      startOffset: number;
      endOffset: number;
    }
  | {
      ok: false;
      httpStatus: 400 | 401 | 403 | 502;
      errorCode: string;
      errorMessage: string;
    };

export async function transferFacebookVideoChunk(
  input: {
    userId: string;
    pageId?: string | null;
    uploadSessionId: string;
    startOffset: number;
    chunkBuffer: Buffer;
  },
  options: {
    connectionStore?: FacebookConnectionStore;
    fetchFn?: typeof fetch;
    nowMs?: number;
    timeoutMs?: number;
  } = {}
): Promise<TransferFacebookVideoChunkResult> {
  const sessionId = input.uploadSessionId.trim();
  if (!sessionId || !/^[A-Za-z0-9:_-]{3,200}$/.test(sessionId)) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'FACEBOOK_INVALID_UPLOAD_SESSION_ID',
      errorMessage: 'Invalid Facebook upload_session_id.',
    };
  }
  if (!Number.isInteger(input.startOffset) || input.startOffset < 0) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'FACEBOOK_INVALID_CHUNK_OFFSET',
      errorMessage: 'startOffset must be a non-negative integer.',
    };
  }
  if (!input.chunkBuffer || input.chunkBuffer.length === 0) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'FACEBOOK_EMPTY_CHUNK',
      errorMessage: 'Video chunk payload must not be empty.',
    };
  }

  const nowMs = options.nowMs ?? Date.now();
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 60_000;

  const tokenRes = await getValidFacebookPageToken(input.userId, {
    requestedPageId: input.pageId,
    connectionStore: options.connectionStore,
  });
  if (!tokenRes.ok) {
    return {
      ok: false,
      httpStatus: tokenRes.errorCode === 'FACEBOOK_OAUTH_TOKEN_EXPIRED' ? 401 : 400,
      errorCode: tokenRes.errorCode,
      errorMessage: tokenRes.errorMessage,
    };
  }
  if (!tokenRes.canPublishPosts) {
    return {
      ok: false,
      httpStatus: 403,
      errorCode:
        tokenRes.publishBlockCode ?? 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED',
      errorMessage:
        tokenRes.publishBlockReason ??
        'Connected Facebook Page does not have pages_manage_posts publishing permission granted.',
    };
  }

  try {
    const form = new FormData();
    form.set('access_token', tokenRes.accessToken);
    form.set('upload_phase', 'transfer');
    form.set('upload_session_id', sessionId);
    form.set('start_offset', String(input.startOffset));
    form.set(
      'video_file_chunk',
      new Blob([new Uint8Array(input.chunkBuffer)], {
        type: 'application/octet-stream',
      }),
      'chunk.mp4'
    );

    const res = await fetchFn(
      `${META_GRAPH_VIDEO_BASE}/${encodeURIComponent(tokenRes.pageId)}/videos`,
      {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      }
    );

    const json = (await res.json().catch(() => null)) as
      | ({
          start_offset?: string | number;
          end_offset?: string | number;
        } & MetaGraphErrorPayload)
      | null;

    if (!res.ok) {
      return mapMetaPublishingError({
        userId: input.userId,
        httpStatus: res.status,
        payload: json,
        fallbackMessage: `Meta rejected video chunk transfer (HTTP ${res.status}).`,
        defaultErrorCode: 'FACEBOOK_VIDEO_CHUNK_TRANSFER_FAILED',
        connectionStore: options.connectionStore,
        nowMs,
      });
    }

    const parsedStart = Number(json?.start_offset ?? input.startOffset + input.chunkBuffer.length);
    const parsedEnd = Number(json?.end_offset ?? parsedStart);

    return {
      ok: true,
      startOffset: Number.isFinite(parsedStart)
        ? parsedStart
        : input.startOffset + input.chunkBuffer.length,
      endOffset: Number.isFinite(parsedEnd) ? parsedEnd : parsedStart,
    };
  } catch (error) {
    return {
      ok: false,
      httpStatus: 502,
      errorCode: 'FACEBOOK_CHUNK_TRANSFER_NETWORK_ERROR',
      errorMessage:
        error instanceof Error
          ? error.message
          : 'Network error while forwarding Facebook video chunk.',
    };
  }
}

export type StreamFacebookReelBinaryResult =
  | {
      ok: true;
      videoId: string;
    }
  | {
      ok: false;
      httpStatus: 400 | 401 | 403 | 502;
      errorCode: string;
      errorMessage: string;
    };

export async function streamFacebookReelBinary(
  input: {
    userId: string;
    pageId?: string | null;
    videoId: string;
    fileSizeBytes: number;
    bodyStream: BodyInit;
    isReadableStream?: boolean;
  },
  options: {
    connectionStore?: FacebookConnectionStore;
    fetchFn?: typeof fetch;
    nowMs?: number;
    timeoutMs?: number;
  } = {}
): Promise<StreamFacebookReelBinaryResult> {
  const cleanVideoId = input.videoId.trim();
  if (!isValidFacebookVideoId(cleanVideoId)) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'FACEBOOK_INVALID_VIDEO_ID',
      errorMessage: 'Invalid Facebook Reel video_id.',
    };
  }
  if (!Number.isFinite(input.fileSizeBytes) || input.fileSizeBytes <= 0) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'FACEBOOK_INVALID_FILE_SIZE',
      errorMessage: 'A valid positive Content-Length / file_size is required for Facebook Reel upload.',
    };
  }

  const nowMs = options.nowMs ?? Date.now();
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 180_000;

  const tokenRes = await getValidFacebookPageToken(input.userId, {
    requestedPageId: input.pageId,
    connectionStore: options.connectionStore,
  });
  if (!tokenRes.ok) {
    return {
      ok: false,
      httpStatus: tokenRes.errorCode === 'FACEBOOK_OAUTH_TOKEN_EXPIRED' ? 401 : 400,
      errorCode: tokenRes.errorCode,
      errorMessage: tokenRes.errorMessage,
    };
  }
  if (!tokenRes.canPublishPosts) {
    return {
      ok: false,
      httpStatus: 403,
      errorCode:
        tokenRes.publishBlockCode ?? 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED',
      errorMessage:
        tokenRes.publishBlockReason ??
        'Connected Facebook Page does not have pages_manage_posts publishing permission granted.',
    };
  }

  const exactFileSize = String(Math.floor(input.fileSizeBytes));
  const ruploadUrl = `${META_RUPLOAD_BASE}/${encodeURIComponent(cleanVideoId)}`;
  try {
    const requestInit: RequestInit & {duplex?: 'half'} = {
      method: 'POST',
      headers: {
        Authorization: `OAuth ${tokenRes.accessToken}`,
        offset: '0',
        file_size: exactFileSize,
        'Content-Length': exactFileSize,
        'Content-Type': 'application/octet-stream',
      },
      body: input.bodyStream,
      ...(input.isReadableStream ? {duplex: 'half' as const} : {}),
      signal: AbortSignal.timeout(timeoutMs),
    };

    const res = await fetchFn(ruploadUrl, requestInit);
    const json = (await res.json().catch(() => null)) as
      | ({success?: boolean} & MetaGraphErrorPayload)
      | null;

    if (!res.ok || json?.success === false) {
      return mapMetaPublishingError({
        userId: input.userId,
        httpStatus: res.ok ? 400 : res.status,
        payload: json,
        fallbackMessage: `Meta Reel binary upload failed (HTTP ${res.status}).`,
        defaultErrorCode: 'FACEBOOK_REEL_BINARY_UPLOAD_FAILED',
        connectionStore: options.connectionStore,
        nowMs,
      });
    }

    return {
      ok: true,
      videoId: cleanVideoId,
    };
  } catch (error) {
    return {
      ok: false,
      httpStatus: 502,
      errorCode: 'FACEBOOK_REEL_UPLOAD_NETWORK_ERROR',
      errorMessage:
        error instanceof Error
          ? error.message
          : 'Network error while streaming Facebook Reel binary.',
    };
  }
}

export interface UploadFacebookThumbnailResult {
  uploaded: boolean;
  verified?: boolean;
  thumbnailUrl?: string | null;
  warningCode?: string;
  warningMessage?: string;
}

export async function uploadFacebookThumbnailToVideo(
  input: {
    userId: string;
    pageId?: string | null;
    videoId: string;
    imageBuffer: Buffer;
    mimeType: string;
  },
  options: {
    connectionStore?: FacebookConnectionStore;
    fetchFn?: typeof fetch;
    nowMs?: number;
    timeoutMs?: number;
    retryDelayMs?: number;
  } = {}
): Promise<UploadFacebookThumbnailResult> {
  const cleanVideoId = input.videoId.trim();
  if (!isValidFacebookVideoId(cleanVideoId)) {
    return {
      uploaded: false,
      verified: false,
      warningCode: 'FACEBOOK_INVALID_VIDEO_ID',
      warningMessage: 'Invalid Facebook video ID for custom thumbnail upload.',
    };
  }

  const normalizedMime = input.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_THUMBNAIL_MIME_TYPES.has(normalizedMime)) {
    return {
      uploaded: false,
      verified: false,
      warningCode: 'INVALID_THUMBNAIL_MIME',
      warningMessage: 'Facebook thumbnails must be JPEG, PNG, or WebP.',
    };
  }

  if (
    input.imageBuffer.length === 0 ||
    input.imageBuffer.length > MAX_THUMBNAIL_BYTES
  ) {
    return {
      uploaded: false,
      verified: false,
      warningCode: 'THUMBNAIL_TOO_LARGE',
      warningMessage: 'Facebook custom thumbnails must be under 4 MB.',
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 25_000;
  const retryDelayMs = options.retryDelayMs ?? 1200;

  const tokenRes = await getValidFacebookPageToken(input.userId, {
    requestedPageId: input.pageId,
    connectionStore: options.connectionStore,
  });
  if (!tokenRes.ok) {
    return {
      uploaded: false,
      verified: false,
      warningCode: tokenRes.errorCode,
      warningMessage: tokenRes.errorMessage,
    };
  }
  if (!tokenRes.canPublishPosts) {
    return {
      uploaded: false,
      verified: false,
      warningCode:
        tokenRes.publishBlockCode ?? 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED',
      warningMessage:
        tokenRes.publishBlockReason ??
        'Connected Facebook Page does not have pages_manage_posts publishing permission granted.',
    };
  }

  const ext =
    normalizedMime === 'image/png'
      ? 'png'
      : normalizedMime === 'image/webp'
        ? 'webp'
        : 'jpg';

  const postThumbnail = () => {
    const form = new FormData();
    form.set('access_token', tokenRes.accessToken);
    form.set('is_preferred', 'true');
    form.set(
      'source',
      new Blob([new Uint8Array(input.imageBuffer)], {type: normalizedMime}),
      `thumbnail.${ext}`
    );
    return fetchFn(
      `${META_GRAPH_BASE}/${encodeURIComponent(cleanVideoId)}/thumbnails`,
      {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      }
    );
  };

  try {
    let res = await postThumbnail();
    let errJson: MetaGraphErrorPayload | null = null;

    if (!res.ok) {
      errJson = (await res.json().catch(() => null)) as MetaGraphErrorPayload | null;
      const errMsg = (errJson?.error?.message ?? '').toLowerCase();
      const errSubcode = errJson?.error?.error_subcode;
      const errCode = errJson?.error?.code;
      const isProcessingOrTransient =
        res.status === 500 ||
        res.status === 503 ||
        errSubcode === 1363030 ||
        errCode === 352 ||
        errMsg.includes('processing') ||
        errMsg.includes('not ready') ||
        errMsg.includes('temporarily');

      if (isProcessingOrTransient) {
        if (retryDelayMs > 0) {
          await new Promise((r) => setTimeout(r, retryDelayMs));
        }
        res = await postThumbnail();
        if (!res.ok) {
          errJson = (await res.json().catch(() => null)) as MetaGraphErrorPayload | null;
        }
      }
    }

    if (!res.ok) {
      return {
        uploaded: false,
        verified: false,
        warningCode: 'FACEBOOK_THUMBNAIL_UPLOAD_FAILED',
        warningMessage: sanitizeMetaApiErrorMessage(
          errJson?.error?.message,
          `Video uploaded, but Facebook thumbnail returned HTTP ${res.status}.`
        ),
      };
    }

    const okJson = (await res.json().catch(() => null)) as
      | ({id?: string; success?: boolean} & MetaGraphErrorPayload)
      | null;
    if (okJson && okJson.success === false) {
      return {
        uploaded: false,
        verified: false,
        warningCode: 'FACEBOOK_THUMBNAIL_UPLOAD_FAILED',
        warningMessage: sanitizeMetaApiErrorMessage(
          okJson.error?.message,
          'Video uploaded, but Facebook Graph API declined to apply this custom thumbnail.'
        ),
      };
    }

    // Best-effort verification against Graph API /{videoId}?fields=thumbnails{id,uri,is_preferred}
    let verified = Boolean(okJson?.id || okJson?.success);
    let thumbnailUrl: string | null = null;
    try {
      const verifyRes = await fetchFn(
        `${META_GRAPH_BASE}/${encodeURIComponent(cleanVideoId)}?fields=thumbnails%7Bid,uri,is_preferred%7D`,
        {
          method: 'GET',
          headers: {Authorization: `Bearer ${tokenRes.accessToken}`},
          signal: AbortSignal.timeout(8_000),
        }
      );
      if (verifyRes.ok) {
        const verifyJson = (await verifyRes.json().catch(() => null)) as {
          thumbnails?: {
            data?: Array<{id?: string; uri?: string; is_preferred?: boolean}>;
          };
        } | null;
        const thumbs = verifyJson?.thumbnails?.data ?? [];
        const preferred =
          thumbs.find((t) => t.id === okJson?.id) ??
          thumbs.find((t) => t.is_preferred) ??
          thumbs[0];
        if (preferred?.uri) {
          thumbnailUrl = preferred.uri;
          verified = true;
        }
      }
    } catch {
      // Non-fatal verification fallback when Graph API returned success on POST /thumbnails
    }

    return {uploaded: true, verified, thumbnailUrl};
  } catch (error) {
    return {
      uploaded: false,
      verified: false,
      warningCode: 'FACEBOOK_THUMBNAIL_NETWORK_ERROR',
      warningMessage:
        error instanceof Error
          ? error.message
          : 'Network error uploading Facebook thumbnail.',
    };
  }
}

export type VerifyAndCompleteFacebookUploadResult =
  | {
      ok: true;
      status: 'published' | 'scheduled';
      postId: string;
      publishedUrl: string;
      scheduledPublishAt: string | null;
      pageId: string;
      pageName: string;
    }
  | {
      ok: false;
      httpStatus: 400 | 401 | 403 | 502;
      errorCode: string;
      errorMessage: string;
    };

export async function verifyAndCompleteFacebookUpload(
  input: {
    userId: string;
    videoId: string;
    uploadSessionId?: string | null;
    sourceType: PublishingSourceType;
    content: FacebookContentPayload;
  },
  options: {
    connectionStore?: FacebookConnectionStore;
    fetchFn?: typeof fetch;
    nowMs?: number;
    timeoutMs?: number;
    publishImmediatelyAtDueTime?: boolean;
  } = {}
): Promise<VerifyAndCompleteFacebookUploadResult> {
  const cleanVideoId = input.videoId.trim();
  if (!isValidFacebookVideoId(cleanVideoId)) {
    return {
      ok: false,
      httpStatus: 400,
      errorCode: 'FACEBOOK_INVALID_VIDEO_ID',
      errorMessage: 'The supplied Facebook video ID is invalid.',
    };
  }

  const nowMs = options.nowMs ?? Date.now();
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 25_000;
  const publishingType = resolveFacebookPublishingType(
    input.sourceType,
    input.content
  );

  let scheduleInfo: {scheduledUnixSeconds: number; scheduledIso: string} | null =
    null;
  if (!options.publishImmediatelyAtDueTime) {
    try {
      scheduleInfo = parseFacebookScheduleUnixSeconds(input.content.publishAt, nowMs);
    } catch (error) {
      return {
        ok: false,
        httpStatus: 400,
        errorCode: 'FACEBOOK_VALIDATION_FAILED',
        errorMessage:
          error instanceof Error
            ? error.message
            : 'Invalid Facebook scheduled publish time.',
      };
    }
  }

  const tokenRes = await getValidFacebookPageToken(input.userId, {
    requestedPageId: input.content.pageId,
    connectionStore: options.connectionStore,
  });
  if (!tokenRes.ok) {
    return {
      ok: false,
      httpStatus:
        tokenRes.errorCode === 'FACEBOOK_OAUTH_TOKEN_EXPIRED' ||
        tokenRes.errorCode === 'FACEBOOK_TOKEN_DECRYPT_FAILED'
          ? 401
          : 400,
      errorCode: tokenRes.errorCode,
      errorMessage: tokenRes.errorMessage,
    };
  }

  if (!tokenRes.canPublishPosts) {
    return {
      ok: false,
      httpStatus: 403,
      errorCode:
        tokenRes.publishBlockCode ?? 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED',
      errorMessage:
        tokenRes.publishBlockReason ??
        'Connected Facebook Page does not have pages_manage_posts publishing permission granted.',
    };
  }

  const description = buildFacebookPostDescription(input.content);
  const title = input.content.title?.trim().slice(0, 255) ?? '';

  try {
    if (publishingType === 'reel') {
      const finishParams = new URLSearchParams();
      finishParams.set('access_token', tokenRes.accessToken);
      finishParams.set('video_id', cleanVideoId);
      finishParams.set('upload_phase', 'finish');
      finishParams.set(
        'video_state',
        scheduleInfo ? 'SCHEDULED' : 'PUBLISHED'
      );
      if (description) {
        finishParams.set('description', description);
      }
      if (title) {
        finishParams.set('title', title);
      }
      if (scheduleInfo) {
        finishParams.set(
          'scheduled_publish_time',
          String(scheduleInfo.scheduledUnixSeconds)
        );
      }

      const finishRes = await fetchFn(
        `${META_GRAPH_BASE}/${encodeURIComponent(tokenRes.pageId)}/video_reels`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: finishParams.toString(),
          signal: AbortSignal.timeout(timeoutMs),
        }
      );

      const finishJson = (await finishRes.json().catch(() => null)) as
        | ({success?: boolean; post_id?: string} & MetaGraphErrorPayload)
        | null;

      if (!finishRes.ok || finishJson?.success === false) {
        return mapMetaPublishingError({
          userId: input.userId,
          httpStatus: finishRes.ok ? 400 : finishRes.status,
          payload: finishJson,
          fallbackMessage: `Meta Reels finish call failed (HTTP ${finishRes.status}).`,
          defaultErrorCode: 'FACEBOOK_REEL_FINISH_FAILED',
          connectionStore: options.connectionStore,
          nowMs,
        });
      }
    } else {
      const sessionId = input.uploadSessionId?.trim() ?? '';
      if (!sessionId) {
        return {
          ok: false,
          httpStatus: 400,
          errorCode: 'FACEBOOK_MISSING_UPLOAD_SESSION_ID',
          errorMessage:
            'uploadSessionId is required to finalize a Facebook Page video upload.',
        };
      }

      const finishParams = new URLSearchParams();
      finishParams.set('access_token', tokenRes.accessToken);
      finishParams.set('upload_phase', 'finish');
      finishParams.set('upload_session_id', sessionId);
      finishParams.set('published', scheduleInfo ? 'false' : 'true');
      if (scheduleInfo) {
        finishParams.set(
          'scheduled_publish_time',
          String(scheduleInfo.scheduledUnixSeconds)
        );
      }
      if (title) {
        finishParams.set('title', title);
      }
      if (description) {
        finishParams.set('description', description);
      }

      const finishRes = await fetchFn(
        `${META_GRAPH_VIDEO_BASE}/${encodeURIComponent(tokenRes.pageId)}/videos`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: finishParams.toString(),
          signal: AbortSignal.timeout(timeoutMs),
        }
      );

      const finishJson = (await finishRes.json().catch(() => null)) as
        | ({success?: boolean} & MetaGraphErrorPayload)
        | null;

      if (!finishRes.ok || finishJson?.success === false) {
        return mapMetaPublishingError({
          userId: input.userId,
          httpStatus: finishRes.ok ? 400 : finishRes.status,
          payload: finishJson,
          fallbackMessage: `Meta Page video finish call failed (HTTP ${finishRes.status}).`,
          defaultErrorCode: 'FACEBOOK_VIDEO_FINISH_FAILED',
          connectionStore: options.connectionStore,
          nowMs,
        });
      }
    }

    let permalinkUrl: string | null = null;
    try {
      const lookupRes = await fetchFn(
        `${META_GRAPH_BASE}/${encodeURIComponent(cleanVideoId)}?fields=id,permalink_url,published,scheduled_publish_time`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${tokenRes.accessToken}`,
          },
          signal: AbortSignal.timeout(10_000),
        }
      );
      if (lookupRes.ok) {
        const lookupJson = (await lookupRes.json().catch(() => null)) as {
          id?: string;
          permalink_url?: string;
        } | null;
        permalinkUrl = lookupJson?.permalink_url ?? null;
      }
    } catch {
      // Best-effort permalink lookup; canonical URL still constructs cleanly
    }

    return {
      ok: true,
      status: scheduleInfo ? 'scheduled' : 'published',
      postId: cleanVideoId,
      publishedUrl: buildFacebookCanonicalUrl({
        pageId: tokenRes.pageId,
        videoId: cleanVideoId,
        publishingType,
        permalinkUrl,
      }),
      scheduledPublishAt: scheduleInfo?.scheduledIso ?? null,
      pageId: tokenRes.pageId,
      pageName: tokenRes.pageName,
    };
  } catch (error) {
    return {
      ok: false,
      httpStatus: 502,
      errorCode: 'FACEBOOK_FINISH_NETWORK_ERROR',
      errorMessage:
        error instanceof Error
          ? error.message
          : 'Network error while finalizing Facebook upload.',
    };
  }
}

export interface FacebookPublishInput {
  userId: string;
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  content: FacebookContentPayload;
}

export async function publishToFacebook(
  input: FacebookPublishInput,
  options: {
    connectionStore?: FacebookConnectionStore;
    fetchFn?: typeof fetch;
    nowMs?: number;
    publishImmediatelyAtDueTime?: boolean;
  } = {}
): Promise<PlatformPublishOutcome> {
  if (!input.content.enabled) {
    return {
      platform: 'facebook',
      status: 'not_selected',
      postId: null,
      publishedUrl: null,
      errorCode: null,
      errorMessage: null,
    };
  }

  const tokenRes = await getValidFacebookPageToken(input.userId, {
    requestedPageId: input.content.pageId,
    connectionStore: options.connectionStore,
  });
  if (!tokenRes.ok) {
    return {
      platform: 'facebook',
      status: tokenRes.status,
      postId: null,
      publishedUrl: null,
      errorCode: tokenRes.errorCode,
      errorMessage: tokenRes.errorMessage,
    };
  }

  if (!tokenRes.canPublishPosts) {
    return {
      platform: 'facebook',
      status: 'failed',
      postId: null,
      publishedUrl: null,
      errorCode:
        tokenRes.publishBlockCode ?? 'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED',
      errorMessage:
        tokenRes.publishBlockReason ??
        'Connected Facebook Page does not have pages_manage_posts publishing permission granted.',
    };
  }

  const tempUrl = input.videoFileReference.temporaryMediaUrl?.trim();
  if (tempUrl && tempUrl.startsWith('https://')) {
    const fetchFn = options.fetchFn ?? fetch;
    const publishingType = resolveFacebookPublishingType(
      input.sourceType,
      input.content
    );
    const nowMs = options.nowMs ?? Date.now();
    let scheduleInfo: {scheduledUnixSeconds: number; scheduledIso: string} | null =
      null;
    if (!options.publishImmediatelyAtDueTime) {
      try {
        scheduleInfo = parseFacebookScheduleUnixSeconds(
          input.content.publishAt,
          nowMs
        );
      } catch (error) {
        return {
          platform: 'facebook',
          status: 'failed',
          postId: null,
          publishedUrl: null,
          errorCode: 'FACEBOOK_VALIDATION_FAILED',
          errorMessage:
            error instanceof Error
              ? error.message
              : 'Invalid Facebook scheduled publish time.',
        };
      }
    }

    if (publishingType === 'reel') {
      const init = await initiateFacebookUploadSession(
        {
          jobId: 'server_url_publish',
          userId: input.userId,
          sourceType: input.sourceType,
          videoFileReference: input.videoFileReference,
          content: input.content,
        },
        options
      );
      if (!init.ok) {
        return {
          platform: 'facebook',
          status: init.status,
          postId: null,
          publishedUrl: null,
          errorCode: init.errorCode,
          errorMessage: init.errorMessage,
        };
      }
      const uploadRes = await fetchFn(
        `${META_RUPLOAD_BASE}/${encodeURIComponent(init.session.videoId)}`,
        {
          method: 'POST',
          headers: {
            Authorization: `OAuth ${tokenRes.accessToken}`,
            file_url: tempUrl,
          },
          signal: AbortSignal.timeout(45_000),
        }
      );
      if (!uploadRes.ok) {
        return {
          platform: 'facebook',
          status: 'failed',
          postId: null,
          publishedUrl: null,
          errorCode: 'FACEBOOK_REEL_URL_UPLOAD_FAILED',
          errorMessage: `Meta Reels upload via media URL returned HTTP ${uploadRes.status}.`,
        };
      }
      const completed = await verifyAndCompleteFacebookUpload(
        {
          userId: input.userId,
          videoId: init.session.videoId,
          sourceType: input.sourceType,
          content: input.content,
        },
        options
      );
      if (!completed.ok) {
        return {
          platform: 'facebook',
          status: 'failed',
          postId: null,
          publishedUrl: null,
          errorCode: completed.errorCode,
          errorMessage: completed.errorMessage,
        };
      }
      return {
        platform: 'facebook',
        status: completed.status,
        postId: completed.postId,
        publishedUrl: completed.publishedUrl,
        errorCode: null,
        errorMessage: null,
      };
    }

    const params = new URLSearchParams();
    params.set('access_token', tokenRes.accessToken);
    params.set('file_url', tempUrl);
    params.set('published', scheduleInfo ? 'false' : 'true');
    if (scheduleInfo) {
      params.set(
        'scheduled_publish_time',
        String(scheduleInfo.scheduledUnixSeconds)
      );
    }
    const description = buildFacebookPostDescription(input.content);
    const title = input.content.title?.trim().slice(0, 255) ?? '';
    if (title) params.set('title', title);
    if (description) params.set('description', description);

    const res = await fetchFn(
      `${META_GRAPH_VIDEO_BASE}/${encodeURIComponent(tokenRes.pageId)}/videos`,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/x-www-form-urlencoded'},
        body: params.toString(),
        signal: AbortSignal.timeout(45_000),
      }
    );
    const json = (await res.json().catch(() => null)) as
      | ({id?: string} & MetaGraphErrorPayload)
      | null;
    if (!res.ok || !json?.id) {
      const mapped = await mapMetaPublishingError({
        userId: input.userId,
        httpStatus: res.status,
        payload: json,
        fallbackMessage: `Meta Page Video URL upload failed (HTTP ${res.status}).`,
        defaultErrorCode: 'FACEBOOK_VIDEO_URL_UPLOAD_FAILED',
        connectionStore: options.connectionStore,
        nowMs,
      });
      return {
        platform: 'facebook',
        status: 'failed',
        postId: null,
        publishedUrl: null,
        errorCode: mapped.errorCode,
        errorMessage: mapped.errorMessage,
      };
    }

    return {
      platform: 'facebook',
      status: scheduleInfo ? 'scheduled' : 'published',
      postId: json.id,
      publishedUrl: buildFacebookCanonicalUrl({
        pageId: tokenRes.pageId,
        videoId: json.id,
        publishingType: 'video',
      }),
      errorCode: null,
      errorMessage: null,
    };
  }

  return {
    platform: 'facebook',
    status: 'integration_pending',
    postId: null,
    publishedUrl: null,
    errorCode: 'FACEBOOK_MEDIA_STREAM_REQUIRED',
    errorMessage:
      'Facebook Page OAuth session is ready; stream the video binary from browser IndexedDB via the upload session.',
  };
}
