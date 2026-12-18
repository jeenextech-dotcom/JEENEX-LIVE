import type {
  HistorySessionItem,
  LiveAspectRatio,
  LiveCaptionLanguage,
  LiveChatComment,
  LiveChatPollResponse,
  PlatformId,
  VideoResolutionOption,
} from '../types/app';
import {getCurrentFirebaseIdToken} from './googleAuthService';
import {normalizeThumbnailForPlatform} from './mediaValidationService';
import {getBackendApiBaseUrl} from './publishingApiService';

export interface FfmpegRelayCapabilitiesClient {
  available: boolean;
  binaryPath: string | null;
  rtmpsSupported: boolean;
  rtmpSupported: boolean;
  flvSupported: boolean;
  teeSupported: boolean;
  libx264Supported: boolean;
  aacSupported: boolean;
  reason: string | null;
}

export interface LivePlatformEligibilityClient {
  connected: boolean;
  eligible: boolean;
  errorCode: string | null;
  message: string;
  channelId?: string | null;
  channelName?: string | null;
  pageId?: string | null;
  pageName?: string | null;
  accountId?: string | null;
  accountName?: string | null;
  reelsAvailable?: boolean;
  detail?: string | null;
}

export interface LiveEligibilitySnapshot {
  checkedAt: string;
  relay: FfmpegRelayCapabilitiesClient;
  platforms: {
    youtube: LivePlatformEligibilityClient;
    facebook: LivePlatformEligibilityClient;
    instagram: LivePlatformEligibilityClient;
  };
}

export type LiveDestinationRuntimeStatus =
  | 'not_selected'
  | 'preparing'
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'ended'
  | 'failed'
  | 'not_available';

export interface LiveDestinationPublicState {
  platform: PlatformId;
  selected: boolean;
  status: LiveDestinationRuntimeStatus;
  externalBroadcastId: string | null;
  watchUrl: string | null;
  concurrentViewers: number;
  platformStatusRaw: string | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface LiveSessionPublicSummary {
  sessionId: string;
  userId: string;
  title: string;
  description: string;
  resolution: VideoResolutionOption;
  aspectRatio?: LiveAspectRatio;
  privacyStatus: 'public' | 'unlisted' | 'private';
  status: 'preparing' | 'live' | 'ended' | 'failed';
  totalConcurrentViewers: number;
  startedAt: string | null;
  endedAt: string | null;
  durationSeconds: number;
  createdAt: string;
  updatedAt: string;
  relay: {
    active: boolean;
    chunksReceived: number;
    bytesReceived: number;
    lastChunkAt: string | null;
    lastError: string | null;
  };
  destinations: Record<PlatformId, LiveDestinationPublicState>;
}

export interface StartLiveSessionResponse {
  session: LiveSessionPublicSummary;
  wsTicket: string;
  wsPath: string;
  wsTicketExpiresAt: string;
}

export interface LiveSessionThumbnailPlatformOutcome {
  uploaded: boolean;
  warningCode?: string;
  warningMessage?: string;
}

export interface LiveSessionThumbnailUploadResult {
  youtube?: LiveSessionThumbnailPlatformOutcome;
  facebook?: LiveSessionThumbnailPlatformOutcome;
  instagram?: LiveSessionThumbnailPlatformOutcome;
}

export interface LiveSessionHistoryRecord {
  sessionId: string;
  userId: string;
  title: string;
  description: string;
  resolution: VideoResolutionOption;
  aspectRatio?: LiveAspectRatio;
  privacyStatus: 'public' | 'unlisted' | 'private';
  status: 'preparing' | 'live' | 'ended' | 'failed';
  durationSeconds: number;
  peakViewers: number;
  startedAt: string | null;
  endedAt: string | null;
  createdAt: string;
  updatedAt: string;
  destinations: Record<PlatformId, LiveDestinationPublicState>;
}

async function parseLiveBackendError(
  response: Response,
  fallbackMessage: string
): Promise<string> {
  try {
    const json = (await response.json()) as {
      error?: {message?: string};
      message?: string;
    };
    return json.error?.message || json.message || `${fallbackMessage} (HTTP ${response.status})`;
  } catch {
    return `${fallbackMessage} (HTTP ${response.status})`;
  }
}

export function buildLiveWebSocketUrl(params: {
  backendBaseUrl: string;
  wsPath: string;
  sessionId: string;
  wsTicket: string;
}): string {
  const parsed = new URL(params.backendBaseUrl);
  parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  const cleanPath = params.wsPath.startsWith('/') ? params.wsPath : `/${params.wsPath}`;
  parsed.pathname = cleanPath;
  parsed.search = '';
  parsed.searchParams.set('sessionId', params.sessionId);
  parsed.searchParams.set('ticket', params.wsTicket);
  return parsed.toString();
}

export async function fetchLiveEligibility(options?: {
  facebookPageId?: string | null;
  refreshRelay?: boolean;
}): Promise<LiveEligibilitySnapshot> {
  const baseUrl = getBackendApiBaseUrl();
  if (!baseUrl) {
    throw new Error(
      'Backend API URL (VITE_BACKEND_API_URL) is not configured for real live streaming.'
    );
  }

  const idToken = await getCurrentFirebaseIdToken();
  if (!idToken) {
    throw new Error('Sign in with your Google account to check live streaming readiness.');
  }

  const url = new URL(`${baseUrl}/api/v1/live/eligibility`);
  if (options?.facebookPageId) {
    url.searchParams.set('facebookPageId', options.facebookPageId);
  }
  if (options?.refreshRelay) {
    url.searchParams.set('refreshRelay', 'true');
  }

  const res = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });

  if (!res.ok) {
    throw new Error(
      await parseLiveBackendError(res, 'Failed to check live streaming eligibility')
    );
  }

  const json = (await res.json()) as {
    success: boolean;
    data?: LiveEligibilitySnapshot;
  };
  if (!json.success || !json.data) {
    throw new Error('Invalid eligibility response from backend.');
  }
  return json.data;
}

export async function startLiveSessionOnBackend(input: {
  title: string;
  description: string;
  resolution: VideoResolutionOption;
  aspectRatio?: LiveAspectRatio;
  privacyStatus?: 'public' | 'unlisted' | 'private';
  facebookPageId?: string | null;
  platforms: Record<PlatformId, boolean>;
}): Promise<StartLiveSessionResponse> {
  const baseUrl = getBackendApiBaseUrl();
  if (!baseUrl) {
    throw new Error(
      'Backend API URL (VITE_BACKEND_API_URL) is not configured for live streaming.'
    );
  }

  const idToken = await getCurrentFirebaseIdToken();
  if (!idToken) {
    throw new Error('Sign in with your Google account before starting a real live broadcast.');
  }

  const res = await fetch(`${baseUrl}/api/v1/live/sessions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(input),
  });

  if (!res.ok) {
    throw new Error(
      await parseLiveBackendError(res, 'Unable to start live broadcast')
    );
  }

  const json = (await res.json()) as {
    success: boolean;
    data?: StartLiveSessionResponse;
  };
  if (!json.success || !json.data?.session || !json.data.wsTicket) {
    throw new Error('Backend did not return a valid live ingest session.');
  }
  return json.data;
}

export async function uploadLiveSessionThumbnailViaBackend(
  sessionId: string,
  imageFile: File
): Promise<LiveSessionThumbnailUploadResult> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    throw new Error('Backend API authentication is required to apply live thumbnail.');
  }

  const normalizedMime = imageFile.type.toLowerCase();
  const targetMime =
    normalizedMime === 'image/png'
      ? 'image/png'
      : normalizedMime === 'image/webp'
        ? 'image/webp'
        : 'image/jpeg';

  const preparedFile = await normalizeThumbnailForPlatform(imageFile, {
    targetMime,
    maxBytes: 2 * 1024 * 1024,
    maxWidth: 1920,
    maxHeight: 1920,
  });

  const res = await fetch(
    `${baseUrl}/api/v1/live/sessions/${encodeURIComponent(sessionId)}/thumbnail`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': preparedFile.type || 'image/jpeg',
      },
      body: preparedFile,
    }
  );

  if (!res.ok) {
    throw new Error(
      await parseLiveBackendError(res, 'Failed to apply live stream thumbnail')
    );
  }

  const json = (await res.json()) as {
    success: boolean;
    data?: LiveSessionThumbnailUploadResult;
  };
  return json.data ?? {};
}

export async function pollLiveSessionOnBackend(
  sessionId: string
): Promise<LiveSessionPublicSummary> {
  const baseUrl = getBackendApiBaseUrl();
  if (!baseUrl) {
    throw new Error('Backend API URL is not configured.');
  }
  const idToken = await getCurrentFirebaseIdToken();
  if (!idToken) {
    throw new Error('Authentication session required.');
  }

  const res = await fetch(
    `${baseUrl}/api/v1/live/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    }
  );

  if (!res.ok) {
    throw new Error(
      await parseLiveBackendError(res, 'Unable to fetch live broadcast status')
    );
  }

  const json = (await res.json()) as {
    success: boolean;
    data?: {session?: LiveSessionPublicSummary};
  };
  if (!json.success || !json.data?.session) {
    throw new Error('Invalid live broadcast status payload.');
  }
  return json.data.session;
}

export async function stopLiveSessionOnBackend(
  sessionId: string
): Promise<LiveSessionPublicSummary> {
  const baseUrl = getBackendApiBaseUrl();
  if (!baseUrl) {
    throw new Error('Backend API URL is not configured.');
  }
  const idToken = await getCurrentFirebaseIdToken();
  if (!idToken) {
    throw new Error('Authentication session required.');
  }

  const res = await fetch(
    `${baseUrl}/api/v1/live/sessions/${encodeURIComponent(sessionId)}/stop`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    }
  );

  if (!res.ok) {
    throw new Error(
      await parseLiveBackendError(res, 'Failed to stop live broadcast cleanly')
    );
  }

  const json = (await res.json()) as {
    success: boolean;
    data?: {session?: LiveSessionPublicSummary};
  };
  if (!json.success || !json.data?.session) {
    throw new Error('Invalid stop-live response payload.');
  }
  return json.data.session;
}

export async function fetchLiveComments(
  sessionId: string,
  options?: {youtubePageToken?: string | null}
): Promise<LiveChatPollResponse> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    throw new Error('Authentication and backend configuration are required for live chat.');
  }

  const url = new URL(
    `${baseUrl}/api/v1/live/sessions/${encodeURIComponent(sessionId)}/comments`
  );
  if (options?.youtubePageToken) {
    url.searchParams.set('ytPageToken', options.youtubePageToken);
  }

  const res = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });

  if (!res.ok) {
    throw new Error(await parseLiveBackendError(res, 'Failed to fetch live comments'));
  }

  const json = (await res.json()) as {
    success: boolean;
    data?: LiveChatPollResponse;
  };
  if (!json.success || !json.data) {
    throw new Error('Invalid live comments payload.');
  }
  return json.data;
}

export async function postLiveComment(
  sessionId: string,
  params: {
    message: string;
    platforms?: PlatformId[];
  }
): Promise<{
  sent: Partial<Record<PlatformId, {ok: boolean; errorMessage: string | null}>>;
  commentsAdded: LiveChatComment[];
}> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    throw new Error('Authentication and backend configuration are required to post comments.');
  }

  const res = await fetch(
    `${baseUrl}/api/v1/live/sessions/${encodeURIComponent(sessionId)}/comments`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(params),
    }
  );

  if (!res.ok) {
    throw new Error(await parseLiveBackendError(res, 'Failed to post live comment'));
  }

  const json = (await res.json()) as {
    success: boolean;
    data?: {
      sent: Partial<Record<PlatformId, {ok: boolean; errorMessage: string | null}>>;
      commentsAdded: LiveChatComment[];
    };
  };
  if (!json.success || !json.data) {
    throw new Error('Invalid post live comment response.');
  }
  return json.data;
}

export async function transcribeLiveCaptionAudioViaBackend(params: {
  audioBase64: string;
  mimeType: string;
  language: LiveCaptionLanguage;
}): Promise<{text: string | null; ignored: boolean; reason: string | null}> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    throw new Error('Authentication and backend configuration are required for live captions.');
  }

  const res = await fetch(`${baseUrl}/api/v1/live/captions/transcribe`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(params),
  });

  if (!res.ok) {
    throw new Error(await parseLiveBackendError(res, 'Caption transcription failed'));
  }

  const json = (await res.json()) as {
    success: boolean;
    data?: {text: string | null; ignored: boolean; reason: string | null};
  };
  if (!json.success || !json.data) {
    throw new Error('Invalid caption response payload.');
  }
  return json.data;
}

export async function fetchRealLiveHistoryFromBackend(): Promise<
  LiveSessionHistoryRecord[] | null
> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    return null;
  }

  try {
    const res = await fetch(`${baseUrl}/api/v1/live/history`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    });
    if (!res.ok) {
      return null;
    }
    const json = (await res.json()) as {
      success: boolean;
      data?: {sessions?: LiveSessionHistoryRecord[]};
    };
    if (!json.success || !Array.isArray(json.data?.sessions)) {
      return null;
    }
    return json.data.sessions;
  } catch {
    return null;
  }
}

function formatClockDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return [hrs, mins, secs].map((n) => String(n).padStart(2, '0')).join(':');
}

function mapDestStatusLabel(dest: LiveDestinationPublicState): string {
  if (!dest.selected) return 'Not Selected';
  if (dest.status === 'not_available') return 'Not Available';
  if (dest.status === 'failed') return dest.errorMessage ? `Failed · ${dest.errorMessage}` : 'Failed';
  if (dest.status === 'ended') return 'Ended';
  if (dest.status === 'live') return 'Live';
  return 'Completed';
}

export function mapLiveSessionHistoryToUiItem(
  record: LiveSessionHistoryRecord
): HistorySessionItem {
  const refDate = new Date(record.startedAt ?? record.createdAt);
  const selectedPlatforms = (['youtube', 'facebook', 'instagram'] as PlatformId[]).filter(
    (p) => record.destinations[p]?.selected
  );

  return {
    id: record.sessionId,
    title: record.title,
    date: refDate.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }),
    startTime: refDate.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
    }),
    duration: formatClockDuration(record.durationSeconds),
    platforms: selectedPlatforms,
    thumbnailUrl: '',
    aspectRatio: record.aspectRatio,
    description: record.description,
    isSample: false,
    watchUrls: {
      youtube: record.destinations.youtube?.watchUrl ?? undefined,
      facebook: record.destinations.facebook?.watchUrl ?? undefined,
      instagram: record.destinations.instagram?.watchUrl ?? undefined,
    },
    sampleStats: {
      views: record.peakViewers,
      likes: 0,
      comments: 0,
    },
    platformBreakdown: {
      youtube: {
        enabled: Boolean(record.destinations.youtube?.selected),
        statusLabel: mapDestStatusLabel(record.destinations.youtube),
        sampleViews: record.destinations.youtube?.concurrentViewers ?? 0,
        watchUrl: record.destinations.youtube?.watchUrl ?? undefined,
      },
      facebook: {
        enabled: Boolean(record.destinations.facebook?.selected),
        statusLabel: mapDestStatusLabel(record.destinations.facebook),
        sampleViews: record.destinations.facebook?.concurrentViewers ?? 0,
        watchUrl: record.destinations.facebook?.watchUrl ?? undefined,
      },
      instagram: {
        enabled: Boolean(record.destinations.instagram?.selected),
        statusLabel: mapDestStatusLabel(record.destinations.instagram),
        sampleViews: record.destinations.instagram?.concurrentViewers ?? 0,
        watchUrl: record.destinations.instagram?.watchUrl ?? undefined,
      },
    },
  };
}
