import {
  getValidYouTubeAccessToken,
  type YouTubeConnectionStore,
} from '../platforms/youtubeOAuthService.js';

const YOUTUBE_LIVE_BROADCASTS_URL =
  'https://www.googleapis.com/youtube/v3/liveBroadcasts';
const YOUTUBE_LIVE_STREAMS_URL =
  'https://www.googleapis.com/youtube/v3/liveStreams';

const YOUTUBE_LIVE_WRITE_SCOPES = new Set([
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/youtube',
]);

export interface YouTubeLiveEligibilityResult {
  connected: boolean;
  eligible: boolean;
  channelId: string | null;
  channelName: string | null;
  errorCode: string | null;
  message: string;
}

export interface CreateYouTubeLiveInput {
  userId: string;
  title: string;
  description: string;
  privacyStatus?: 'public' | 'unlisted' | 'private';
  resolution?: '480p' | '720p' | '1080p';
}

export type CreateYouTubeLiveResult =
  | {
      ok: true;
      broadcastId: string;
      streamId: string;
      watchUrl: string;
      rtmpIngestUrl: string;
      lifeCycleStatus: string;
    }
  | {
      ok: false;
      errorCode: string;
      errorMessage: string;
    };

export interface YouTubeLiveStatusResult {
  ok: boolean;
  lifeCycleStatus: string;
  streamStatus: string;
  concurrentViewers: number;
  errorMessage: string | null;
}

export interface YouTubeLiveOptions {
  connectionStore?: YouTubeConnectionStore;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

interface GoogleErrorPayload {
  error?: {
    code?: number;
    message?: string;
    errors?: Array<{reason?: string; message?: string}>;
  };
}

function mapGoogleLiveError(
  status: number,
  payload: GoogleErrorPayload | null,
  fallbackCode: string,
  fallbackMessage: string
): {errorCode: string; errorMessage: string} {
  const reason = payload?.error?.errors?.[0]?.reason?.trim();
  const rawMessage = payload?.error?.message?.trim() || fallbackMessage;

  if (reason === 'liveStreamingNotEnabled') {
    return {
      errorCode: 'YOUTUBE_LIVE_NOT_ENABLED',
      errorMessage:
        'YouTube Live streaming is not enabled on this channel yet. Enable Live Streaming in YouTube Studio (takes 24 hours after verification).',
    };
  }
  if (status === 401) {
    return {
      errorCode: 'YOUTUBE_OAUTH_TOKEN_EXPIRED',
      errorMessage:
        'YouTube OAuth session expired or was revoked. Reconnect your YouTube channel.',
    };
  }
  if (reason === 'insufficientPermissions' || status === 403) {
    return {
      errorCode: 'YOUTUBE_LIVE_PERMISSION_DENIED',
      errorMessage: `YouTube rejected live broadcast permission (${rawMessage}). Reconnect YouTube with full permissions.`,
    };
  }
  return {
    errorCode: fallbackCode,
    errorMessage: rawMessage,
  };
}

function hasLiveWriteScope(grantedScopes: string[]): boolean {
  if (grantedScopes.length === 0) return true;
  return grantedScopes.some((s) => YOUTUBE_LIVE_WRITE_SCOPES.has(s));
}

export async function checkYouTubeLiveEligibility(
  userId: string,
  options: YouTubeLiveOptions = {}
): Promise<YouTubeLiveEligibilityResult> {
  const tokenRes = await getValidYouTubeAccessToken(userId, {
    connectionStore: options.connectionStore,
    fetchFn: options.fetchFn,
    timeoutMs: options.timeoutMs,
  });

  if (!tokenRes.ok) {
    return {
      connected: tokenRes.errorCode !== 'YOUTUBE_CHANNEL_NOT_CONNECTED' && tokenRes.errorCode !== 'YOUTUBE_API_NOT_CONFIGURED',
      eligible: false,
      channelId: null,
      channelName: null,
      errorCode: tokenRes.errorCode,
      message: tokenRes.errorMessage,
    };
  }

  if (!hasLiveWriteScope(tokenRes.grantedScopes)) {
    return {
      connected: true,
      eligible: false,
      channelId: tokenRes.channelId,
      channelName: tokenRes.channelName,
      errorCode: 'YOUTUBE_LIVE_SCOPE_MISSING',
      message:
        'Connected YouTube session is missing youtube.force-ssl scope required for Live broadcasts. Reconnect YouTube.',
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;

  try {
    const probeUrl = new URL(YOUTUBE_LIVE_BROADCASTS_URL);
    probeUrl.searchParams.set('part', 'id,status');
    probeUrl.searchParams.set('mine', 'true');
    probeUrl.searchParams.set('maxResults', '1');

    const probeRes = await fetchFn(probeUrl.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${tokenRes.accessToken}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!probeRes.ok) {
      const payload = (await probeRes.json().catch(() => null)) as GoogleErrorPayload | null;
      const mapped = mapGoogleLiveError(
        probeRes.status,
        payload,
        'YOUTUBE_LIVE_CHECK_FAILED',
        `YouTube Live API check returned HTTP ${probeRes.status}.`
      );
      return {
        connected: true,
        eligible: false,
        channelId: tokenRes.channelId,
        channelName: tokenRes.channelName,
        errorCode: mapped.errorCode,
        message: mapped.errorMessage,
      };
    }

    return {
      connected: true,
      eligible: true,
      channelId: tokenRes.channelId,
      channelName: tokenRes.channelName,
      errorCode: null,
      message: `YouTube Live ready (${tokenRes.channelName}).`,
    };
  } catch (error) {
    return {
      connected: true,
      eligible: false,
      channelId: tokenRes.channelId,
      channelName: tokenRes.channelName,
      errorCode: 'YOUTUBE_LIVE_NETWORK_ERROR',
      message:
        error instanceof Error
          ? `Unable to reach YouTube Live API: ${error.message}`
          : 'Unable to reach YouTube Live API.',
    };
  }
}

export async function createYouTubeLiveBroadcast(
  input: CreateYouTubeLiveInput,
  options: YouTubeLiveOptions = {}
): Promise<CreateYouTubeLiveResult> {
  const tokenRes = await getValidYouTubeAccessToken(input.userId, {
    connectionStore: options.connectionStore,
    fetchFn: options.fetchFn,
    timeoutMs: options.timeoutMs,
  });

  if (!tokenRes.ok) {
    return {
      ok: false,
      errorCode: tokenRes.errorCode,
      errorMessage: tokenRes.errorMessage,
    };
  }

  if (!hasLiveWriteScope(tokenRes.grantedScopes)) {
    return {
      ok: false,
      errorCode: 'YOUTUBE_LIVE_SCOPE_MISSING',
      errorMessage:
        'Reconnect YouTube to grant youtube.force-ssl scope before creating a live broadcast.',
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const nowIso = new Date().toISOString();

  try {
    // 1. Insert YouTube LiveBroadcast with auto-start/auto-stop
    const broadcastRes = await fetchFn(
      `${YOUTUBE_LIVE_BROADCASTS_URL}?part=snippet,status,contentDetails`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenRes.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          snippet: {
            title: input.title.trim().slice(0, 100),
            description: input.description.trim().slice(0, 5000),
            scheduledStartTime: nowIso,
          },
          status: {
            privacyStatus: input.privacyStatus ?? 'public',
            selfDeclaredMadeForKids: false,
          },
          contentDetails: {
            enableAutoStart: true,
            enableAutoStop: true,
          },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      }
    );

    const broadcastJson = (await broadcastRes.json().catch(() => null)) as
      | ({id?: string; status?: {lifeCycleStatus?: string}} & GoogleErrorPayload)
      | null;

    const broadcastId = broadcastJson?.id?.trim();
    if (!broadcastRes.ok || !broadcastId) {
      const mapped = mapGoogleLiveError(
        broadcastRes.status,
        broadcastJson,
        'YOUTUBE_LIVE_BROADCAST_CREATE_FAILED',
        `YouTube failed to create live broadcast (HTTP ${broadcastRes.status}).`
      );
      return {ok: false, ...mapped};
    }

    // 2. Insert YouTube LiveStream (RTMP ingestion)
    const resolution = input.resolution ?? '720p';
    const streamRes = await fetchFn(
      `${YOUTUBE_LIVE_STREAMS_URL}?part=snippet,cdn,contentDetails,status`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenRes.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          snippet: {
            title: `${input.title.trim().slice(0, 70)} Stream`,
          },
          cdn: {
            frameRate: '30fps',
            ingestionType: 'rtmp',
            resolution,
          },
          contentDetails: {
            isReusable: false,
          },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      }
    );

    const streamJson = (await streamRes.json().catch(() => null)) as
      | ({
          id?: string;
          cdn?: {
            ingestionInfo?: {
              streamName?: string;
              ingestionAddress?: string;
              rtmpsIngestionAddress?: string;
            };
          };
        } & GoogleErrorPayload)
      | null;

    const streamId = streamJson?.id?.trim();
    const ingestionAddress =
      streamJson?.cdn?.ingestionInfo?.rtmpsIngestionAddress?.trim() ||
      streamJson?.cdn?.ingestionInfo?.ingestionAddress?.trim();
    const streamName = streamJson?.cdn?.ingestionInfo?.streamName?.trim();

    if (!streamRes.ok || !streamId || !ingestionAddress || !streamName) {
      const mapped = mapGoogleLiveError(
        streamRes.status,
        streamJson,
        'YOUTUBE_LIVE_STREAM_CREATE_FAILED',
        `YouTube failed to create RTMP ingest stream (HTTP ${streamRes.status}).`
      );
      return {ok: false, ...mapped};
    }

    // 3. Bind broadcast to RTMP stream
    const bindUrl = new URL(`${YOUTUBE_LIVE_BROADCASTS_URL}/bind`);
    bindUrl.searchParams.set('id', broadcastId);
    bindUrl.searchParams.set('part', 'id,contentDetails');
    bindUrl.searchParams.set('streamId', streamId);

    const bindRes = await fetchFn(bindUrl.toString(), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenRes.accessToken}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!bindRes.ok) {
      const bindJson = (await bindRes.json().catch(() => null)) as GoogleErrorPayload | null;
      const mapped = mapGoogleLiveError(
        bindRes.status,
        bindJson,
        'YOUTUBE_LIVE_BIND_FAILED',
        `YouTube failed to bind stream to broadcast (HTTP ${bindRes.status}).`
      );
      return {ok: false, ...mapped};
    }

    const baseIngest = ingestionAddress.replace(/\/+$/, '');
    const rtmpIngestUrl = `${baseIngest}/${streamName}`;

    return {
      ok: true,
      broadcastId,
      streamId,
      watchUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(broadcastId)}`,
      rtmpIngestUrl,
      lifeCycleStatus: broadcastJson?.status?.lifeCycleStatus ?? 'ready',
    };
  } catch (error) {
    return {
      ok: false,
      errorCode: 'YOUTUBE_LIVE_NETWORK_ERROR',
      errorMessage:
        error instanceof Error
          ? `Network error creating YouTube live broadcast: ${error.message}`
          : 'Network error creating YouTube live broadcast.',
    };
  }
}

export async function pollYouTubeLiveStatus(
  params: {userId: string; broadcastId: string; streamId: string},
  options: YouTubeLiveOptions = {}
): Promise<YouTubeLiveStatusResult> {
  const tokenRes = await getValidYouTubeAccessToken(params.userId, {
    connectionStore: options.connectionStore,
    fetchFn: options.fetchFn,
    timeoutMs: options.timeoutMs,
  });

  if (!tokenRes.ok) {
    return {
      ok: false,
      lifeCycleStatus: 'unknown',
      streamStatus: 'unknown',
      concurrentViewers: 0,
      errorMessage: tokenRes.errorMessage,
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;

  try {
    const broadcastUrl = new URL(YOUTUBE_LIVE_BROADCASTS_URL);
    broadcastUrl.searchParams.set('part', 'status,statistics');
    broadcastUrl.searchParams.set('id', params.broadcastId);

    const streamUrl = new URL(YOUTUBE_LIVE_STREAMS_URL);
    streamUrl.searchParams.set('part', 'status');
    streamUrl.searchParams.set('id', params.streamId);

    const [bRes, sRes] = await Promise.all([
      fetchFn(broadcastUrl.toString(), {
        headers: {Authorization: `Bearer ${tokenRes.accessToken}`},
        signal: AbortSignal.timeout(timeoutMs),
      }),
      fetchFn(streamUrl.toString(), {
        headers: {Authorization: `Bearer ${tokenRes.accessToken}`},
        signal: AbortSignal.timeout(timeoutMs),
      }),
    ]);

    const bJson = (await bRes.json().catch(() => null)) as
      | ({
          items?: Array<{
            status?: {lifeCycleStatus?: string};
            statistics?: {concurrentViewers?: string};
          }>;
        } & GoogleErrorPayload)
      | null;
    const sJson = (await sRes.json().catch(() => null)) as
      | ({
          items?: Array<{
            status?: {streamStatus?: string};
          }>;
        } & GoogleErrorPayload)
      | null;

    if (!bRes.ok) {
      return {
        ok: false,
        lifeCycleStatus: 'unknown',
        streamStatus: 'unknown',
        concurrentViewers: 0,
        errorMessage:
          bJson?.error?.message?.trim() || `YouTube broadcast status error (HTTP ${bRes.status})`,
      };
    }

    const lifeCycleStatus =
      bJson?.items?.[0]?.status?.lifeCycleStatus?.trim() || 'ready';
    const rawViewers = Number.parseInt(
      bJson?.items?.[0]?.statistics?.concurrentViewers ?? '0',
      10
    );
    const concurrentViewers = Number.isFinite(rawViewers) && rawViewers > 0 ? rawViewers : 0;
    const streamStatus =
      sJson?.items?.[0]?.status?.streamStatus?.trim() || 'ready';

    return {
      ok: true,
      lifeCycleStatus,
      streamStatus,
      concurrentViewers,
      errorMessage: null,
    };
  } catch (error) {
    return {
      ok: false,
      lifeCycleStatus: 'unknown',
      streamStatus: 'unknown',
      concurrentViewers: 0,
      errorMessage:
        error instanceof Error ? error.message : 'Unable to poll YouTube Live status.',
    };
  }
}

export async function endYouTubeLiveBroadcast(
  params: {userId: string; broadcastId: string},
  options: YouTubeLiveOptions = {}
): Promise<{ok: boolean; lifeCycleStatus: string; errorMessage: string | null}> {
  const tokenRes = await getValidYouTubeAccessToken(params.userId, {
    connectionStore: options.connectionStore,
    fetchFn: options.fetchFn,
    timeoutMs: options.timeoutMs,
  });

  if (!tokenRes.ok) {
    return {
      ok: false,
      lifeCycleStatus: 'unknown',
      errorMessage: tokenRes.errorMessage,
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;

  try {
    const transitionUrl = new URL(`${YOUTUBE_LIVE_BROADCASTS_URL}/transition`);
    transitionUrl.searchParams.set('broadcastStatus', 'complete');
    transitionUrl.searchParams.set('id', params.broadcastId);
    transitionUrl.searchParams.set('part', 'status');

    const res = await fetchFn(transitionUrl.toString(), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenRes.accessToken}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    const json = (await res.json().catch(() => null)) as
      | ({status?: {lifeCycleStatus?: string}} & GoogleErrorPayload)
      | null;

    if (!res.ok) {
      const reason = json?.error?.errors?.[0]?.reason?.trim();
      const message = json?.error?.message?.trim() || `HTTP ${res.status}`;
      // If broadcast was never transitioned active/live (e.g. relay stopped early), YouTube may return invalidTransition
      if (reason === 'invalidTransition' || message.toLowerCase().includes('redundant')) {
        return {
          ok: true,
          lifeCycleStatus: 'complete',
          errorMessage: null,
        };
      }
      return {
        ok: false,
        lifeCycleStatus: 'unknown',
        errorMessage: message,
      };
    }

    return {
      ok: true,
      lifeCycleStatus: json?.status?.lifeCycleStatus ?? 'complete',
      errorMessage: null,
    };
  } catch (error) {
    return {
      ok: false,
      lifeCycleStatus: 'unknown',
      errorMessage:
        error instanceof Error ? error.message : 'Unable to end YouTube Live broadcast.',
    };
  }
}
