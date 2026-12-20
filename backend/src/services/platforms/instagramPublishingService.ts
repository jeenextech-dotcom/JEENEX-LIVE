import {decryptToken} from '../../security/tokenEncryption.js';
import type {
  InstagramContentPayload,
  PlatformPublishOutcome,
  PublishingSourceType,
  VideoFileReference,
} from '../../types/publishing.js';
import {
  inspectMediaUrlExpiry,
  validateTemporaryMediaUrl,
} from '../media/mediaStorageService.js';
import {isMetaApiConfigured} from './facebookPublishingService.js';
import {
  INSTAGRAM_LOGIN_SCOPES,
  isInstagramOAuthConfigured,
} from './instagramOAuthService.js';
import {
  loadUserPlatformConnection,
  type PlatformConnectionDoc,
} from './youtubePublishingService.js';

export const INSTAGRAM_REQUIRED_SCOPES = [...INSTAGRAM_LOGIN_SCOPES];

const INSTAGRAM_PUBLISH_PERMISSION_NAMES = new Set([
  'instagram_content_publish',
  'instagram_business_content_publish',
]);

export interface InstagramPublishInput {
  userId: string;
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  content: InstagramContentPayload;
  coverUrl?: string | null;
}

export interface InstagramPublishOptions {
  fetchFn?: typeof fetch;
  loadConnection?: (userId: string) => Promise<PlatformConnectionDoc | null>;
  maxPollAttempts?: number;
  pollIntervalMs?: number;
  timeoutMs?: number;
  allowInsecureRelayUrlForTest?: boolean;
}

interface MetaGraphErrorPayload {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
  };
}

function buildInstagramCaption(content: InstagramContentPayload): string {
  const hashtagsText = content.hashtags
    .map((tag) => tag.trim())
    .filter(Boolean)
    .map((tag) => (tag.startsWith('#') ? tag : `#${tag}`))
    .join(' ');
  return [content.caption.trim(), hashtagsText]
    .filter(Boolean)
    .join(' ')
    .slice(0, 2200);
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mapMetaApiErrorOutcome(
  status: number,
  payload: MetaGraphErrorPayload | null,
  fallbackCode: string,
  fallbackMessage: string
): PlatformPublishOutcome {
  const code = payload?.error?.code;
  const subcode = payload?.error?.error_subcode;
  const message = payload?.error?.message?.trim() || fallbackMessage;

  if (code === 190 || status === 401) {
    return {
      platform: 'instagram',
      status: 'failed',
      postId: null,
      publishedUrl: null,
      errorCode: 'INSTAGRAM_OAUTH_TOKEN_EXPIRED',
      errorMessage: `Instagram OAuth access token expired or revoked (${message}). Reconnect your Instagram Professional account.`,
    };
  }

  if (code === 10 || code === 200 || status === 403) {
    return {
      platform: 'instagram',
      status: 'integration_pending',
      postId: null,
      publishedUrl: null,
      errorCode: 'INSTAGRAM_PERMISSION_OR_APP_REVIEW_REQUIRED',
      errorMessage: `Meta Graph API rejected publishing due to missing permissions or App Review (${message}).`,
    };
  }

  if (
    status === 429 ||
    status >= 500 ||
    code === 1 ||
    code === 2 ||
    code === 4 ||
    code === 17 ||
    code === 32 ||
    code === 613 ||
    code === 9004 ||
    code === 2207052 ||
    subcode === 2207052 ||
    subcode === 2207026
  ) {
    return {
      platform: 'instagram',
      status: 'failed',
      postId: null,
      publishedUrl: null,
      errorCode: 'INSTAGRAM_GRAPH_TEMPORARY_ERROR',
      errorMessage: `Meta Graph API is temporarily unavailable (${message}). Safe automatic retry will run shortly.`,
    };
  }

  return {
    platform: 'instagram',
    status: 'failed',
    postId: null,
    publishedUrl: null,
    errorCode: fallbackCode,
    errorMessage: message,
  };
}

export type InstagramUploadReadinessResult =
  | {
      ready: true;
      igUserId: string;
      accountHandle: string;
      accessToken: string;
      graphBaseUrl: string;
    }
  | {
      ready: false;
      outcome: PlatformPublishOutcome;
    };

export async function verifyInstagramUploadReadiness(
  userId: string,
  content: InstagramContentPayload,
  options: Pick<InstagramPublishOptions, 'loadConnection'> = {}
): Promise<InstagramUploadReadinessResult> {
  if (!isInstagramOAuthConfigured() && !isMetaApiConfigured()) {
    return {
      ready: false,
      outcome: {
        platform: 'instagram',
        status: 'integration_pending',
        postId: null,
        publishedUrl: null,
        errorCode: 'META_API_NOT_CONFIGURED',
        errorMessage:
          'Meta / Instagram API credentials (META_APP_ID and META_APP_SECRET) are not configured on the backend.',
      },
    };
  }

  const connection = options.loadConnection
    ? await options.loadConnection(userId)
    : await loadUserPlatformConnection(userId, 'instagram');

  if (
    !connection ||
    connection.connectionStatus !== 'connected' ||
    !connection.encryptedAccessToken
  ) {
    return {
      ready: false,
      outcome: {
        platform: 'instagram',
        status: 'integration_pending',
        postId: null,
        publishedUrl: null,
        errorCode: 'INSTAGRAM_ACCOUNT_NOT_CONNECTED',
        errorMessage:
          'No authorized Instagram Professional account token is stored. Connect your Instagram Business/Creator account via Meta OAuth.',
      },
    };
  }

  if (connection.tokenExpiry) {
    const expiryMs = Date.parse(connection.tokenExpiry);
    if (!Number.isNaN(expiryMs) && expiryMs <= Date.now()) {
      return {
        ready: false,
        outcome: {
          platform: 'instagram',
          status: 'failed',
          postId: null,
          publishedUrl: null,
          errorCode: 'INSTAGRAM_OAUTH_TOKEN_EXPIRED',
          errorMessage:
            'Instagram OAuth access token has expired. Reconnect your Instagram Professional account.',
        },
      };
    }
  }

  let accessToken: string;
  try {
    accessToken = decryptToken(connection.encryptedAccessToken, {
      aad: `${userId}:instagram`,
    });
    if (!accessToken) {
      return {
        ready: false,
        outcome: {
          platform: 'instagram',
          status: 'integration_pending',
          postId: null,
          publishedUrl: null,
          errorCode: 'INSTAGRAM_TOKEN_MISSING',
          errorMessage:
            'Instagram access token is empty. Reconnect your Instagram account.',
        },
      };
    }
  } catch {
    return {
      ready: false,
      outcome: {
        platform: 'instagram',
        status: 'failed',
        postId: null,
        publishedUrl: null,
        errorCode: 'INSTAGRAM_TOKEN_DECRYPT_FAILED',
        errorMessage:
          'Stored Instagram access token could not be decrypted. Reconnect your Instagram Professional account.',
      },
    };
  }

  const igUserId =
    connection.accountId?.trim() || content.accountId?.trim() || '';
  if (!igUserId) {
    return {
      ready: false,
      outcome: {
        platform: 'instagram',
        status: 'integration_pending',
        postId: null,
        publishedUrl: null,
        errorCode: 'INSTAGRAM_ACCOUNT_ID_MISSING',
        errorMessage:
          'Connected Instagram Business/Creator account ID is missing. Reconnect your Instagram account via Meta OAuth.',
      },
    };
  }

  if (
    Array.isArray(connection.grantedScopes) &&
    connection.grantedScopes.length > 0 &&
    !connection.grantedScopes.some((scope) =>
      INSTAGRAM_PUBLISH_PERMISSION_NAMES.has(scope)
    )
  ) {
    return {
      ready: false,
      outcome: {
        platform: 'instagram',
        status: 'integration_pending',
        postId: null,
        publishedUrl: null,
        errorCode: 'INSTAGRAM_PERMISSION_MISSING',
        errorMessage:
          'Instagram publishing permission (instagram_business_content_publish / instagram_content_publish) is not granted on this OAuth token.',
      },
    };
  }

  const graphBaseUrl =
    connection.apiHost === 'instagram'
      ? 'https://graph.instagram.com/v25.0'
      : 'https://graph.facebook.com/v25.0';

  return {
    ready: true,
    igUserId,
    accountHandle:
      connection.accountName?.trim() || content.accountHandle?.trim() || igUserId,
    accessToken,
    graphBaseUrl,
  };
}

export async function publishToInstagram(
  input: InstagramPublishInput,
  options: InstagramPublishOptions = {}
): Promise<PlatformPublishOutcome> {
  if (!input.content.enabled) {
    return {
      platform: 'instagram',
      status: 'not_selected',
      postId: null,
      publishedUrl: null,
      errorCode: null,
      errorMessage: null,
    };
  }

  let deliveryVideoUrl: string;
  if (options.allowInsecureRelayUrlForTest && input.videoFileReference.temporaryMediaUrl) {
    deliveryVideoUrl = input.videoFileReference.temporaryMediaUrl;
  } else {
    const tempUrlValidation = validateTemporaryMediaUrl(
      input.videoFileReference.temporaryMediaUrl
    );
    if (!tempUrlValidation.valid || !tempUrlValidation.normalizedUrl) {
      return {
        platform: 'instagram',
        status: 'failed',
        postId: null,
        publishedUrl: null,
        errorCode: 'INSTAGRAM_HTTPS_MEDIA_URL_REQUIRED',
        errorMessage:
          tempUrlValidation.reason ??
          'Instagram Graph API requires a valid temporary public HTTPS video URL.',
      };
    }

    const expiryCheck = inspectMediaUrlExpiry(tempUrlValidation.normalizedUrl);
    if (expiryCheck.isAlreadyExpired) {
      return {
        platform: 'instagram',
        status: 'failed',
        postId: null,
        publishedUrl: null,
        errorCode: 'INSTAGRAM_MEDIA_URL_EXPIRED',
        errorMessage:
          expiryCheck.reason ?? 'Provided Instagram HTTPS video URL has expired.',
      };
    }
    deliveryVideoUrl = tempUrlValidation.normalizedUrl;
  }

  const readiness = await verifyInstagramUploadReadiness(
    input.userId,
    input.content,
    {loadConnection: options.loadConnection}
  );
  if (!readiness.ready) {
    return readiness.outcome;
  }

  const {igUserId, accessToken, graphBaseUrl} = readiness;

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxPollAttempts = options.maxPollAttempts ?? 8;
  const pollIntervalMs = options.pollIntervalMs ?? 2000;

  const caption = buildInstagramCaption(input.content);

  try {
    // 1. Create Reels media container
    const createBody = new URLSearchParams({
      media_type: 'REELS',
      video_url: deliveryVideoUrl,
      caption,
      share_to_feed: input.content.shareToFeed ? 'true' : 'false',
      access_token: accessToken,
    });
    const rawCoverUrl = input.coverUrl?.trim();
    if (rawCoverUrl) {
      if (options.allowInsecureRelayUrlForTest) {
        createBody.set('cover_url', rawCoverUrl);
      } else {
        const coverCheck = validateTemporaryMediaUrl(rawCoverUrl);
        if (coverCheck.valid && coverCheck.normalizedUrl) {
          createBody.set('cover_url', coverCheck.normalizedUrl);
        }
      }
    }

    const createRes = await fetchFn(`${graphBaseUrl}/${encodeURIComponent(igUserId)}/media`, {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: createBody.toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const createJson = (await createRes.json().catch(() => null)) as
      | ({id?: string} & MetaGraphErrorPayload)
      | null;

    if (!createRes.ok || !createJson?.id) {
      return mapMetaApiErrorOutcome(
        createRes.status,
        createJson,
        'INSTAGRAM_CONTAINER_CREATE_FAILED',
        `Instagram Graph API failed to create Reel media container (HTTP ${createRes.status}).`
      );
    }

    const creationId = createJson.id;

    // 2. Poll container processing status until FINISHED
    let containerReady = false;
    for (let attempt = 0; attempt < maxPollAttempts; attempt++) {
      const statusUrl = new URL(`${graphBaseUrl}/${encodeURIComponent(creationId)}`);
      statusUrl.searchParams.set('fields', 'status_code,status');
      statusUrl.searchParams.set('access_token', accessToken);

      const statusRes = await fetchFn(statusUrl.toString(), {
        method: 'GET',
        signal: AbortSignal.timeout(timeoutMs),
      });

      const statusJson = (await statusRes.json().catch(() => null)) as
        | ({status_code?: string; status?: string} & MetaGraphErrorPayload)
        | null;

      if (!statusRes.ok) {
        return mapMetaApiErrorOutcome(
          statusRes.status,
          statusJson,
          'INSTAGRAM_CONTAINER_STATUS_FAILED',
          `Failed to check Instagram Reel container status (HTTP ${statusRes.status}).`
        );
      }

      const statusCode = statusJson?.status_code?.toUpperCase() ?? 'IN_PROGRESS';
      if (statusCode === 'FINISHED' || statusCode === 'PUBLISHED') {
        containerReady = true;
        break;
      }
      if (statusCode === 'ERROR' || statusCode === 'EXPIRED') {
        return {
          platform: 'instagram',
          status: 'failed',
          postId: null,
          publishedUrl: null,
          errorCode: 'INSTAGRAM_CONTAINER_PROCESSING_FAILED',
          errorMessage:
            statusJson?.status ||
            `Instagram failed to process Reel media container (${statusCode}).`,
        };
      }

      if (attempt < maxPollAttempts - 1) {
        await sleep(pollIntervalMs);
      }
    }

    if (!containerReady) {
      return {
        platform: 'instagram',
        status: 'failed',
        postId: null,
        publishedUrl: null,
        errorCode: 'INSTAGRAM_CONTAINER_PROCESSING_TIMEOUT',
        errorMessage:
          'Instagram Reel container is still processing and timed out before Meta finished transcoding. Please retry publishing in a moment.',
      };
    }

    // 3. Publish the finished Reels container
    const publishBody = new URLSearchParams({
      creation_id: creationId,
      access_token: accessToken,
    });

    const publishRes = await fetchFn(
      `${graphBaseUrl}/${encodeURIComponent(igUserId)}/media_publish`,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/x-www-form-urlencoded'},
        body: publishBody.toString(),
        signal: AbortSignal.timeout(timeoutMs),
      }
    );

    const publishJson = (await publishRes.json().catch(() => null)) as
      | ({id?: string} & MetaGraphErrorPayload)
      | null;

    if (!publishRes.ok || !publishJson?.id) {
      return mapMetaApiErrorOutcome(
        publishRes.status,
        publishJson,
        'INSTAGRAM_MEDIA_PUBLISH_FAILED',
        `Instagram Graph API failed to publish Reel container (HTTP ${publishRes.status}).`
      );
    }

    const mediaId = publishJson.id;

    // 4. Fetch canonical Instagram permalink best-effort
    let permalink: string | null = null;
    try {
      const permalinkUrl = new URL(`${graphBaseUrl}/${encodeURIComponent(mediaId)}`);
      permalinkUrl.searchParams.set('fields', 'id,permalink');
      permalinkUrl.searchParams.set('access_token', accessToken);
      const permalinkRes = await fetchFn(permalinkUrl.toString(), {
        method: 'GET',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (permalinkRes.ok) {
        const permalinkJson = (await permalinkRes.json().catch(() => null)) as
          | {permalink?: string}
          | null;
        if (permalinkJson?.permalink) {
          permalink = permalinkJson.permalink;
        }
      }
    } catch {
      // Non-fatal: postId is already returned and published
    }

    return {
      platform: 'instagram',
      status: 'published',
      postId: mediaId,
      publishedUrl: permalink,
      errorCode: null,
      errorMessage: null,
    };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Unexpected network error communicating with Instagram Graph API.';
    return {
      platform: 'instagram',
      status: 'failed',
      postId: null,
      publishedUrl: null,
      errorCode: 'INSTAGRAM_GRAPH_NETWORK_ERROR',
      errorMessage: message,
    };
  }
}
