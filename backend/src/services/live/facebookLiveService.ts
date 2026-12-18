import {
  getValidFacebookPageToken,
  type FacebookConnectionStore,
} from '../platforms/facebookOAuthService.js';

const META_GRAPH_VERSION = 'v25.0';
const META_GRAPH_BASE_URL = `https://graph.facebook.com/${META_GRAPH_VERSION}`;

export interface FacebookLiveEligibilityResult {
  connected: boolean;
  eligible: boolean;
  pageId: string | null;
  pageName: string | null;
  errorCode: string | null;
  message: string;
}

export interface CreateFacebookLiveInput {
  userId: string;
  pageId?: string | null;
  title: string;
  description: string;
}

export type CreateFacebookLiveResult =
  | {
      ok: true;
      liveVideoId: string;
      liveVideoVideoId?: string | null;
      pageId: string;
      pageName: string;
      watchUrl: string;
      rtmpIngestUrl: string;
      liveStatus: string;
    }
  | {
      ok: false;
      errorCode: string;
      errorMessage: string;
    };

export interface FacebookLiveStatusResult {
  ok: boolean;
  liveStatus: string;
  concurrentViewers: number;
  watchUrl: string | null;
  errorMessage: string | null;
}

export interface FacebookLiveOptions {
  connectionStore?: FacebookConnectionStore;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

interface MetaGraphErrorJson {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
  };
}

function mapFacebookLiveError(
  status: number,
  payload: MetaGraphErrorJson | null,
  fallbackCode: string,
  fallbackMessage: string
): {errorCode: string; errorMessage: string} {
  const code = payload?.error?.code;
  const rawMessage = payload?.error?.message?.trim() || fallbackMessage;

  if (code === 190 || status === 401) {
    return {
      errorCode: 'FACEBOOK_OAUTH_TOKEN_EXPIRED',
      errorMessage: `Facebook Page token expired or was revoked (${rawMessage}). Reconnect your Facebook Page.`,
    };
  }
  if (code === 10 || code === 200 || code === 283 || status === 403) {
    return {
      errorCode: 'FACEBOOK_LIVE_PERMISSION_OR_ELIGIBILITY_ERROR',
      errorMessage: `Meta Graph API rejected Facebook Page live broadcast (${rawMessage}). Ensure publish_video permission is granted and the Page meets Meta Live eligibility (100+ followers / 60+ days).`,
    };
  }
  return {
    errorCode: fallbackCode,
    errorMessage: rawMessage,
  };
}

export async function checkFacebookLiveEligibility(
  userId: string,
  options: FacebookLiveOptions & {pageId?: string | null} = {}
): Promise<FacebookLiveEligibilityResult> {
  const tokenRes = await getValidFacebookPageToken(userId, {
    requestedPageId: options.pageId,
    connectionStore: options.connectionStore,
  });

  if (!tokenRes.ok) {
    return {
      connected: tokenRes.errorCode !== 'FACEBOOK_PAGE_NOT_CONNECTED' && tokenRes.errorCode !== 'META_API_NOT_CONFIGURED',
      eligible: false,
      pageId: null,
      pageName: null,
      errorCode: tokenRes.errorCode,
      message: tokenRes.errorMessage,
    };
  }

  if (!tokenRes.canStreamLive) {
    return {
      connected: true,
      eligible: false,
      pageId: tokenRes.pageId,
      pageName: tokenRes.pageName,
      errorCode: 'FACEBOOK_LIVE_PERMISSION_OR_ELIGIBILITY_ERROR',
      message: !tokenRes.hasPublishVideo
        ? tokenRes.grantedScopes.length === 0
          ? 'Meta has not confirmed publish_video permission for this Facebook Page. Reconnect Facebook after enabling Live Video API in Meta App Dashboard.'
          : 'Connected Facebook Page does not have publish_video permission granted yet. Enable Live Video API / publish_video in Meta App Dashboard and reconnect Facebook to stream live.'
        : !tokenRes.hasGranularPageAccess
          ? `Meta granular_scopes did not authorize ${tokenRes.pageName} for Page permissions. Reconnect and select this Page in Meta Login.`
          : !tokenRes.hasRequiredPageTask
            ? `Connected Facebook Page "${tokenRes.pageName}" lacks CREATE_CONTENT or MANAGE tasks required for Facebook Live.`
            : 'Facebook Page access token could not be verified. Verify Meta permissions or reconnect.',
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;

  try {
    const probeUrl = new URL(
      `${META_GRAPH_BASE_URL}/${encodeURIComponent(tokenRes.pageId)}/live_videos`
    );
    probeUrl.searchParams.set('fields', 'id,status');
    probeUrl.searchParams.set('limit', '1');

    const res = await fetchFn(probeUrl.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${tokenRes.accessToken}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as MetaGraphErrorJson | null;
      const mapped = mapFacebookLiveError(
        res.status,
        payload,
        'FACEBOOK_LIVE_CHECK_FAILED',
        `Facebook Live API check returned HTTP ${res.status}.`
      );
      return {
        connected: true,
        eligible: false,
        pageId: tokenRes.pageId,
        pageName: tokenRes.pageName,
        errorCode: mapped.errorCode,
        message: mapped.errorMessage,
      };
    }

    return {
      connected: true,
      eligible: true,
      pageId: tokenRes.pageId,
      pageName: tokenRes.pageName,
      errorCode: null,
      message: `Facebook Page Live ready (${tokenRes.pageName}).`,
    };
  } catch (error) {
    return {
      connected: true,
      eligible: false,
      pageId: tokenRes.pageId,
      pageName: tokenRes.pageName,
      errorCode: 'FACEBOOK_LIVE_NETWORK_ERROR',
      message:
        error instanceof Error
          ? `Unable to reach Facebook Live API: ${error.message}`
          : 'Unable to reach Facebook Live API.',
    };
  }
}

export async function createFacebookLiveBroadcast(
  input: CreateFacebookLiveInput,
  options: FacebookLiveOptions = {}
): Promise<CreateFacebookLiveResult> {
  const tokenRes = await getValidFacebookPageToken(input.userId, {
    requestedPageId: input.pageId,
    connectionStore: options.connectionStore,
  });

  if (!tokenRes.ok) {
    return {
      ok: false,
      errorCode: tokenRes.errorCode,
      errorMessage: tokenRes.errorMessage,
    };
  }

  if (!tokenRes.canStreamLive) {
    return {
      ok: false,
      errorCode: 'FACEBOOK_LIVE_PERMISSION_OR_ELIGIBILITY_ERROR',
      errorMessage: !tokenRes.hasPublishVideo
        ? 'Connected Facebook Page does not have publish_video permission granted. Reconnect after enabling Live Video API / publish_video in Meta App Dashboard.'
        : !tokenRes.hasGranularPageAccess
          ? `Meta granular_scopes did not authorize "${tokenRes.pageName}" for live streaming.`
          : 'Connected Facebook Page lacks required Page tasks (CREATE_CONTENT / MANAGE) or valid Page token.',
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;

  try {
    const body = new URLSearchParams({
      status: 'LIVE_NOW',
      title: input.title.trim().slice(0, 255),
      description: input.description.trim().slice(0, 5000),
    });

    const createRes = await fetchFn(
      `${META_GRAPH_BASE_URL}/${encodeURIComponent(tokenRes.pageId)}/live_videos?fields=id,stream_url,secure_stream_url,permalink_url,status,video%7Bid%7D`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenRes.accessToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
        signal: AbortSignal.timeout(timeoutMs),
      }
    );

    const createJson = (await createRes.json().catch(() => null)) as
      | ({
          id?: string;
          stream_url?: string;
          secure_stream_url?: string;
          permalink_url?: string;
          status?: string;
          video?: {id?: string};
        } & MetaGraphErrorJson)
      | null;

    const liveVideoId = createJson?.id?.trim();
    const rtmpIngestUrl =
      createJson?.secure_stream_url?.trim() || createJson?.stream_url?.trim();

    if (!createRes.ok || !liveVideoId || !rtmpIngestUrl) {
      const mapped = mapFacebookLiveError(
        createRes.status,
        createJson,
        'FACEBOOK_LIVE_CREATE_FAILED',
        `Meta Graph API failed to create Facebook Page live video (HTTP ${createRes.status}).`
      );
      return {ok: false, ...mapped};
    }

    const rawPermalink = createJson?.permalink_url?.trim();
    const watchUrl = rawPermalink
      ? rawPermalink.startsWith('http')
        ? rawPermalink
        : `https://www.facebook.com${rawPermalink.startsWith('/') ? '' : '/'}${rawPermalink}`
      : `https://www.facebook.com/${encodeURIComponent(liveVideoId)}`;

    return {
      ok: true,
      liveVideoId,
      liveVideoVideoId: createJson?.video?.id?.trim() || null,
      pageId: tokenRes.pageId,
      pageName: tokenRes.pageName,
      watchUrl,
      rtmpIngestUrl,
      liveStatus: createJson?.status?.trim() || 'UNPUBLISHED',
    };
  } catch (error) {
    return {
      ok: false,
      errorCode: 'FACEBOOK_LIVE_NETWORK_ERROR',
      errorMessage:
        error instanceof Error
          ? `Network error creating Facebook Page live video: ${error.message}`
          : 'Network error creating Facebook Page live video.',
    };
  }
}

export async function resolveFacebookLiveTargetVideoId(
  userId: string,
  pageId: string | null | undefined,
  liveVideoId: string,
  options: FacebookLiveOptions = {}
): Promise<string | null> {
  const tokenRes = await getValidFacebookPageToken(userId, {
    requestedPageId: pageId,
    connectionStore: options.connectionStore,
  });
  if (!tokenRes.ok) {
    return null;
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  try {
    const url = new URL(
      `${META_GRAPH_BASE_URL}/${encodeURIComponent(liveVideoId)}`
    );
    url.searchParams.set('fields', 'id,video{id}');
    const res = await fetchFn(url.toString(), {
      method: 'GET',
      headers: {Authorization: `Bearer ${tokenRes.accessToken}`},
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as {
      id?: string;
      video?: {id?: string};
    } | null;
    return json?.video?.id?.trim() || null;
  } catch {
    return null;
  }
}

export async function pollFacebookLiveStatus(
  params: {userId: string; pageId?: string | null; liveVideoId: string},
  options: FacebookLiveOptions = {}
): Promise<FacebookLiveStatusResult> {
  const tokenRes = await getValidFacebookPageToken(params.userId, {
    requestedPageId: params.pageId,
    connectionStore: options.connectionStore,
  });

  if (!tokenRes.ok) {
    return {
      ok: false,
      liveStatus: 'unknown',
      concurrentViewers: 0,
      watchUrl: null,
      errorMessage: tokenRes.errorMessage,
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;

  try {
    const url = new URL(
      `${META_GRAPH_BASE_URL}/${encodeURIComponent(params.liveVideoId)}`
    );
    url.searchParams.set('fields', 'id,status,live_views,permalink_url');

    const res = await fetchFn(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${tokenRes.accessToken}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    const json = (await res.json().catch(() => null)) as
      | ({
          id?: string;
          status?: string;
          live_views?: number;
          permalink_url?: string;
        } & MetaGraphErrorJson)
      | null;

    if (!res.ok) {
      return {
        ok: false,
        liveStatus: 'unknown',
        concurrentViewers: 0,
        watchUrl: null,
        errorMessage:
          json?.error?.message?.trim() || `Facebook status poll returned HTTP ${res.status}`,
      };
    }

    const rawPermalink = json?.permalink_url?.trim();
    const watchUrl = rawPermalink
      ? rawPermalink.startsWith('http')
        ? rawPermalink
        : `https://www.facebook.com${rawPermalink.startsWith('/') ? '' : '/'}${rawPermalink}`
      : null;

    return {
      ok: true,
      liveStatus: json?.status?.trim() || 'UNPUBLISHED',
      concurrentViewers:
        typeof json?.live_views === 'number' && Number.isFinite(json.live_views)
          ? Math.max(0, json.live_views)
          : 0,
      watchUrl,
      errorMessage: null,
    };
  } catch (error) {
    return {
      ok: false,
      liveStatus: 'unknown',
      concurrentViewers: 0,
      watchUrl: null,
      errorMessage:
        error instanceof Error ? error.message : 'Unable to poll Facebook Live status.',
    };
  }
}

export async function endFacebookLiveBroadcast(
  params: {userId: string; pageId?: string | null; liveVideoId: string},
  options: FacebookLiveOptions = {}
): Promise<{ok: boolean; liveStatus: string; errorMessage: string | null}> {
  const tokenRes = await getValidFacebookPageToken(params.userId, {
    requestedPageId: params.pageId,
    connectionStore: options.connectionStore,
  });

  if (!tokenRes.ok) {
    return {
      ok: false,
      liveStatus: 'unknown',
      errorMessage: tokenRes.errorMessage,
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;

  try {
    const body = new URLSearchParams({end_live_video: 'true'});
    const res = await fetchFn(
      `${META_GRAPH_BASE_URL}/${encodeURIComponent(params.liveVideoId)}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenRes.accessToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
        signal: AbortSignal.timeout(timeoutMs),
      }
    );

    const json = (await res.json().catch(() => null)) as
      | ({id?: string; status?: string} & MetaGraphErrorJson)
      | null;

    if (!res.ok) {
      return {
        ok: false,
        liveStatus: 'unknown',
        errorMessage:
          json?.error?.message?.trim() ||
          `Failed to end Facebook Live video (HTTP ${res.status}).`,
      };
    }

    return {
      ok: true,
      liveStatus: json?.status?.trim() || 'LIVE_STOPPED',
      errorMessage: null,
    };
  } catch (error) {
    return {
      ok: false,
      liveStatus: 'unknown',
      errorMessage:
        error instanceof Error ? error.message : 'Unable to end Facebook Live video.',
    };
  }
}

export interface FacebookLiveComment {
  id: string;
  authorName: string;
  message: string;
  createdTime: string;
  isPageOwner: boolean;
}

export async function fetchFacebookLiveComments(
  params: {
    userId: string;
    pageId?: string | null;
    liveVideoId: string;
  },
  options: FacebookLiveOptions = {}
): Promise<{
  available: boolean;
  canReply: boolean;
  comments: FacebookLiveComment[];
  reason: string | null;
}> {
  const tokenRes = await getValidFacebookPageToken(params.userId, {
    requestedPageId: params.pageId,
    connectionStore: options.connectionStore,
  });
  if (!tokenRes.ok) {
    return {
      available: false,
      canReply: false,
      comments: [],
      reason: tokenRes.errorMessage,
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  try {
    const url = new URL(
      `${META_GRAPH_BASE_URL}/${encodeURIComponent(params.liveVideoId)}/comments`
    );
    url.searchParams.set('fields', 'id,from{id,name},message,created_time');
    url.searchParams.set('order', 'chronological');
    url.searchParams.set('limit', '50');

    const res = await fetchFn(url.toString(), {
      method: 'GET',
      headers: {Authorization: `Bearer ${tokenRes.accessToken}`},
      signal: AbortSignal.timeout(timeoutMs),
    });

    const json = (await res.json().catch(() => null)) as
      | ({
          data?: Array<{
            id?: string;
            from?: {id?: string; name?: string};
            message?: string;
            created_time?: string;
          }>;
        } & MetaGraphErrorJson)
      | null;

    if (!res.ok) {
      return {
        available: false,
        canReply: false,
        comments: [],
        reason:
          json?.error?.message?.trim() ||
          `Facebook Live comments unavailable (HTTP ${res.status}).`,
      };
    }

    const comments: FacebookLiveComment[] = [];
    for (const item of json?.data ?? []) {
      const id = item.id?.trim();
      const message = item.message?.trim();
      if (!id || !message) continue;
      comments.push({
        id,
        authorName: item.from?.name?.trim() || 'Facebook Viewer',
        message,
        createdTime: item.created_time?.trim() || new Date().toISOString(),
        isPageOwner: item.from?.id === tokenRes.pageId,
      });
    }

    return {
      available: true,
      canReply: tokenRes.canPublishPosts,
      comments,
      reason: null,
    };
  } catch (error) {
    return {
      available: false,
      canReply: false,
      comments: [],
      reason: error instanceof Error ? error.message : 'Unable to fetch Facebook Live comments.',
    };
  }
}

export async function sendFacebookLiveComment(
  params: {
    userId: string;
    pageId?: string | null;
    liveVideoId: string;
    messageText: string;
  },
  options: FacebookLiveOptions = {}
): Promise<{ok: boolean; comment?: FacebookLiveComment; errorMessage: string | null}> {
  const tokenRes = await getValidFacebookPageToken(params.userId, {
    requestedPageId: params.pageId,
    connectionStore: options.connectionStore,
  });
  if (!tokenRes.ok) {
    return {ok: false, errorMessage: tokenRes.errorMessage};
  }
  const cleanText = params.messageText.trim().slice(0, 8000);
  if (!cleanText) {
    return {ok: false, errorMessage: 'Comment text cannot be empty.'};
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;
  try {
    const body = new URLSearchParams({message: cleanText});
    const res = await fetchFn(
      `${META_GRAPH_BASE_URL}/${encodeURIComponent(params.liveVideoId)}/comments`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenRes.accessToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
        signal: AbortSignal.timeout(timeoutMs),
      }
    );
    const json = (await res.json().catch(() => null)) as
      | ({id?: string} & MetaGraphErrorJson)
      | null;
    if (!res.ok || !json?.id) {
      return {
        ok: false,
        errorMessage:
          json?.error?.message?.trim() ||
          `Facebook rejected live comment reply (HTTP ${res.status}).`,
      };
    }

    return {
      ok: true,
      comment: {
        id: json.id,
        authorName: tokenRes.pageName || 'Facebook Page',
        message: cleanText,
        createdTime: new Date().toISOString(),
        isPageOwner: true,
      },
      errorMessage: null,
    };
  } catch (error) {
    return {
      ok: false,
      errorMessage:
        error instanceof Error ? error.message : 'Unable to post Facebook Live comment.',
    };
  }
}
