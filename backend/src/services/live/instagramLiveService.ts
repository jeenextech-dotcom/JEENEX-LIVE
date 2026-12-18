import {decryptToken} from '../../security/tokenEncryption.js';
import {
  isInstagramOAuthConfigured,
} from '../platforms/instagramOAuthService.js';
import {
  loadUserPlatformConnection,
  type PlatformConnectionDoc,
} from '../platforms/youtubePublishingService.js';

const META_GRAPH_VERSION = 'v25.0';
const META_GRAPH_BASE_URL = `https://graph.facebook.com/${META_GRAPH_VERSION}`;

export const INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE =
  'Instagram Live API is currently unavailable for this account.';

export interface InstagramLiveEligibilityResult {
  connected: boolean;
  eligible: boolean;
  reelsAvailable: boolean;
  accountId: string | null;
  accountName: string | null;
  errorCode: string | null;
  message: string;
  detail: string | null;
}

export interface CreateInstagramLiveInput {
  userId: string;
  title: string;
}

export type CreateInstagramLiveResult =
  | {
      ok: true;
      liveMediaId: string;
      rtmpIngestUrl: string;
      liveStatus: string;
      watchUrl: string;
    }
  | {
      ok: false;
      notAvailable: true;
      errorCode: string;
      errorMessage: string;
      detail: string | null;
    };

export interface InstagramLiveStatusResult {
  ok: boolean;
  liveStatus: string;
  ingestState: string | null;
  ingestReadyToStart: boolean;
  errorMessage: string | null;
}

export interface InstagramLiveOptions {
  fetchFn?: typeof fetch;
  loadConnection?: (userId: string) => Promise<PlatformConnectionDoc | null>;
  timeoutMs?: number;
}

interface MetaErrorJson {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
  };
}

function getInstagramTokenContext(
  connection: PlatformConnectionDoc | null,
  userId: string
): {
  ok: true;
  accessToken: string;
  accountId: string;
  accountName: string;
  grantedScopes: string[];
} | {
  ok: false;
  connected: boolean;
  reelsAvailable: boolean;
  errorCode: string;
  detail: string;
} {
  if (!isInstagramOAuthConfigured()) {
    return {
      ok: false,
      connected: false,
      reelsAvailable: false,
      errorCode: 'INSTAGRAM_API_NOT_CONFIGURED',
      detail:
        'META_APP_ID, META_APP_SECRET, and META_LOGIN_CONFIG_ID are not configured on the backend.',
    };
  }

  if (
    !connection ||
    connection.connectionStatus !== 'connected' ||
    !connection.encryptedAccessToken ||
    !connection.accountId
  ) {
    return {
      ok: false,
      connected: false,
      reelsAvailable: false,
      errorCode: 'INSTAGRAM_ACCOUNT_NOT_CONNECTED',
      detail: 'Connect an Instagram Professional (Business/Creator) account via Meta Unified Login first.',
    };
  }

  const expiryMs = connection.tokenExpiry ? Date.parse(connection.tokenExpiry) : Number.NaN;
  if (!Number.isNaN(expiryMs) && expiryMs <= Date.now()) {
    return {
      ok: false,
      connected: false,
      reelsAvailable: false,
      errorCode: 'INSTAGRAM_OAUTH_TOKEN_EXPIRED',
      detail: 'Instagram OAuth session expired. Reconnect your Instagram Professional account.',
    };
  }

  const grantedScopes = Array.isArray(connection.grantedScopes)
    ? connection.grantedScopes
    : [];
  const reelsAvailable =
    grantedScopes.length === 0 ||
    grantedScopes.includes('instagram_content_publish') ||
    grantedScopes.includes('instagram_business_content_publish');

  try {
    const accessToken = decryptToken(connection.encryptedAccessToken, {
      aad: `${userId}:instagram`,
    });
    if (!accessToken) {
      return {
        ok: false,
        connected: false,
        reelsAvailable: false,
        errorCode: 'INSTAGRAM_TOKEN_EMPTY',
        detail: 'Stored Instagram access token is empty.',
      };
    }
    return {
      ok: true,
      accessToken,
      accountId: connection.accountId,
      accountName: connection.accountName || connection.accountId,
      grantedScopes,
    };
  } catch {
    return {
      ok: false,
      connected: false,
      reelsAvailable: false,
      errorCode: 'INSTAGRAM_TOKEN_DECRYPT_FAILED',
      detail: 'Stored Instagram access token could not be decrypted. Reconnect Instagram.',
    };
  }
}

export async function checkInstagramLiveEligibility(
  userId: string,
  options: InstagramLiveOptions = {}
): Promise<InstagramLiveEligibilityResult> {
  const loader = options.loadConnection ?? ((id: string) => loadUserPlatformConnection(id, 'instagram'));
  const connection = await loader(userId);
  const ctx = getInstagramTokenContext(connection, userId);

  if (!ctx.ok) {
    return {
      connected: ctx.connected,
      eligible: false,
      reelsAvailable: ctx.reelsAvailable,
      accountId: connection?.accountId ?? null,
      accountName: connection?.accountName ?? null,
      errorCode: ctx.errorCode,
      message: ctx.connected
        ? INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE
        : 'Instagram is not connected.',
      detail: ctx.detail,
    };
  }

  const reelsAvailable =
    ctx.grantedScopes.length === 0 ||
    ctx.grantedScopes.includes('instagram_content_publish') ||
    ctx.grantedScopes.includes('instagram_business_content_publish');

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;

  try {
    const probeUrl = new URL(
      `${META_GRAPH_BASE_URL}/${encodeURIComponent(ctx.accountId)}/live_media`
    );
    probeUrl.searchParams.set('fields', 'id,live_status');
    probeUrl.searchParams.set('limit', '1');

    const res = await fetchFn(probeUrl.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${ctx.accessToken}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as MetaErrorJson | null;
      const metaReason =
        payload?.error?.message?.trim() ||
        `Meta Live API returned HTTP ${res.status}.`;
      return {
        connected: true,
        eligible: false,
        reelsAvailable,
        accountId: ctx.accountId,
        accountName: ctx.accountName,
        errorCode: 'INSTAGRAM_LIVE_UNAVAILABLE',
        message: INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE,
        detail: metaReason,
      };
    }

    return {
      connected: true,
      eligible: true,
      reelsAvailable,
      accountId: ctx.accountId,
      accountName: ctx.accountName,
      errorCode: null,
      message: `Instagram Live eligible (${ctx.accountName}).`,
      detail: null,
    };
  } catch (error) {
    return {
      connected: true,
      eligible: false,
      reelsAvailable,
      accountId: ctx.accountId,
      accountName: ctx.accountName,
      errorCode: 'INSTAGRAM_LIVE_PROBE_FAILED',
      message: INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE,
      detail:
        error instanceof Error
          ? error.message
          : 'Unable to verify Instagram Live API eligibility.',
    };
  }
}

export async function createInstagramLiveBroadcast(
  input: CreateInstagramLiveInput,
  options: InstagramLiveOptions = {}
): Promise<CreateInstagramLiveResult> {
  const loader = options.loadConnection ?? ((id: string) => loadUserPlatformConnection(id, 'instagram'));
  const connection = await loader(input.userId);
  const ctx = getInstagramTokenContext(connection, input.userId);

  if (!ctx.ok) {
    return {
      ok: false,
      notAvailable: true,
      errorCode: ctx.errorCode,
      errorMessage: INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE,
      detail: ctx.detail,
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;

  try {
    const body = new URLSearchParams({
      title: input.title.trim().slice(0, 200),
      is_practice: 'false',
    });

    const createRes = await fetchFn(
      `${META_GRAPH_BASE_URL}/${encodeURIComponent(ctx.accountId)}/live_media`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ctx.accessToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
        signal: AbortSignal.timeout(timeoutMs),
      }
    );

    const createJson = (await createRes.json().catch(() => null)) as
      | ({
          id?: string;
          status?: string;
          ingest_url?: string;
          ingest_key?: string;
        } & MetaErrorJson)
      | null;

    const liveMediaId = createJson?.id?.trim();
    const ingestUrl = createJson?.ingest_url?.trim();
    const ingestKey = createJson?.ingest_key?.trim();

    if (!createRes.ok || !liveMediaId || !ingestUrl || !ingestKey) {
      return {
        ok: false,
        notAvailable: true,
        errorCode: 'INSTAGRAM_LIVE_UNAVAILABLE',
        errorMessage: INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE,
        detail:
          createJson?.error?.message?.trim() ||
          `Meta Graph API rejected Instagram Live creation (HTTP ${createRes.status}).`,
      };
    }

    const rtmpIngestUrl = `${ingestUrl.replace(/\/+$/, '')}/${ingestKey}`;
    const handleClean = ctx.accountName.replace(/^@+/, '');

    return {
      ok: true,
      liveMediaId,
      rtmpIngestUrl,
      liveStatus: createJson?.status?.trim() || 'PREVIEW',
      watchUrl: `https://www.instagram.com/${encodeURIComponent(handleClean)}/live/`,
    };
  } catch (error) {
    return {
      ok: false,
      notAvailable: true,
      errorCode: 'INSTAGRAM_LIVE_NETWORK_ERROR',
      errorMessage: INSTAGRAM_LIVE_UNAVAILABLE_MESSAGE,
      detail:
        error instanceof Error
          ? error.message
          : 'Network error communicating with Instagram Live API.',
    };
  }
}

export async function pollInstagramLiveStatus(
  params: {userId: string; liveMediaId: string; autoStartIfReady?: boolean},
  options: InstagramLiveOptions = {}
): Promise<InstagramLiveStatusResult> {
  const loader = options.loadConnection ?? ((id: string) => loadUserPlatformConnection(id, 'instagram'));
  const connection = await loader(params.userId);
  const ctx = getInstagramTokenContext(connection, params.userId);

  if (!ctx.ok) {
    return {
      ok: false,
      liveStatus: 'UNKNOWN',
      ingestState: null,
      ingestReadyToStart: false,
      errorMessage: ctx.detail,
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;

  try {
    const url = new URL(
      `${META_GRAPH_BASE_URL}/${encodeURIComponent(params.liveMediaId)}`
    );
    url.searchParams.set(
      'fields',
      'id,live_status,ingest_state,ingest_is_ready_to_start'
    );

    const res = await fetchFn(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${ctx.accessToken}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    const json = (await res.json().catch(() => null)) as
      | ({
          id?: string;
          live_status?: string;
          ingest_state?: string;
          ingest_is_ready_to_start?: boolean;
        } & MetaErrorJson)
      | null;

    if (!res.ok) {
      return {
        ok: false,
        liveStatus: 'UNKNOWN',
        ingestState: null,
        ingestReadyToStart: false,
        errorMessage:
          json?.error?.message?.trim() || `Instagram Live status returned HTTP ${res.status}.`,
      };
    }

    let liveStatus = (json?.live_status?.trim() || 'PREVIEW').toUpperCase();
    const ingestReadyToStart = Boolean(json?.ingest_is_ready_to_start);

    if (params.autoStartIfReady && ingestReadyToStart && liveStatus === 'PREVIEW') {
      const startRes = await fetchFn(
        `${META_GRAPH_BASE_URL}/${encodeURIComponent(params.liveMediaId)}`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${ctx.accessToken}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({status: 'started'}).toString(),
          signal: AbortSignal.timeout(timeoutMs),
        }
      );
      if (startRes.ok) {
        liveStatus = 'STARTED';
      }
    }

    return {
      ok: true,
      liveStatus,
      ingestState: json?.ingest_state?.trim() || null,
      ingestReadyToStart,
      errorMessage: null,
    };
  } catch (error) {
    return {
      ok: false,
      liveStatus: 'UNKNOWN',
      ingestState: null,
      ingestReadyToStart: false,
      errorMessage:
        error instanceof Error ? error.message : 'Unable to poll Instagram Live status.',
    };
  }
}

export async function endInstagramLiveBroadcast(
  params: {userId: string; liveMediaId: string},
  options: InstagramLiveOptions = {}
): Promise<{ok: boolean; liveStatus: string; errorMessage: string | null}> {
  const loader = options.loadConnection ?? ((id: string) => loadUserPlatformConnection(id, 'instagram'));
  const connection = await loader(params.userId);
  const ctx = getInstagramTokenContext(connection, params.userId);

  if (!ctx.ok) {
    return {
      ok: false,
      liveStatus: 'UNKNOWN',
      errorMessage: ctx.detail,
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;

  try {
    const res = await fetchFn(
      `${META_GRAPH_BASE_URL}/${encodeURIComponent(params.liveMediaId)}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ctx.accessToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({status: 'ended'}).toString(),
        signal: AbortSignal.timeout(timeoutMs),
      }
    );

    const json = (await res.json().catch(() => null)) as
      | ({status?: string; success?: boolean} & MetaErrorJson)
      | null;

    if (!res.ok) {
      return {
        ok: false,
        liveStatus: 'UNKNOWN',
        errorMessage:
          json?.error?.message?.trim() ||
          `Failed to end Instagram Live broadcast (HTTP ${res.status}).`,
      };
    }

    return {
      ok: true,
      liveStatus: json?.status?.trim() || 'STOPPED',
      errorMessage: null,
    };
  } catch (error) {
    return {
      ok: false,
      liveStatus: 'UNKNOWN',
      errorMessage:
        error instanceof Error ? error.message : 'Unable to end Instagram Live broadcast.',
    };
  }
}

export interface InstagramLiveComment {
  id: string;
  authorName: string;
  message: string;
  timestamp: string;
}

export async function fetchInstagramLiveComments(
  params: {
    userId: string;
    liveMediaId: string;
  },
  options: InstagramLiveOptions = {}
): Promise<{
  available: boolean;
  canReply: boolean;
  comments: InstagramLiveComment[];
  reason: string | null;
}> {
  const loader =
    options.loadConnection ?? ((id: string) => loadUserPlatformConnection(id, 'instagram'));
  const connection = await loader(params.userId);
  const ctx = getInstagramTokenContext(connection, params.userId);
  if (!ctx.ok) {
    return {
      available: false,
      canReply: false,
      comments: [],
      reason: ctx.detail,
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  try {
    const url = new URL(
      `${META_GRAPH_BASE_URL}/${encodeURIComponent(params.liveMediaId)}/comments`
    );
    url.searchParams.set('fields', 'id,text,timestamp,username,from{id,username}');
    url.searchParams.set('limit', '50');

    const res = await fetchFn(url.toString(), {
      method: 'GET',
      headers: {Authorization: `Bearer ${ctx.accessToken}`},
      signal: AbortSignal.timeout(timeoutMs),
    });

    const json = (await res.json().catch(() => null)) as
      | ({
          data?: Array<{
            id?: string;
            text?: string;
            timestamp?: string;
            username?: string;
            from?: {username?: string};
          }>;
        } & MetaErrorJson)
      | null;

    if (!res.ok) {
      return {
        available: false,
        canReply: false,
        comments: [],
        reason:
          json?.error?.message?.trim() ||
          `Instagram Live comments are unavailable (HTTP ${res.status}).`,
      };
    }

    const comments: InstagramLiveComment[] = [];
    for (const item of json?.data ?? []) {
      const id = item.id?.trim();
      const message = item.text?.trim();
      if (!id || !message) continue;
      const username = item.from?.username?.trim() || item.username?.trim() || 'Instagram Viewer';
      comments.push({
        id,
        authorName: username.startsWith('@') ? username : `@${username}`,
        message,
        timestamp: item.timestamp?.trim() || new Date().toISOString(),
      });
    }

    return {
      available: true,
      canReply: false, // Meta Graph API does not allow host replies onto Instagram Live video comments
      comments,
      reason: null,
    };
  } catch (error) {
    return {
      available: false,
      canReply: false,
      comments: [],
      reason:
        error instanceof Error ? error.message : 'Unable to fetch Instagram Live comments.',
    };
  }
}
