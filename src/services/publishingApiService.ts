import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import type {PlatformAccount, PlatformId} from '../types/app';
import type {
  ContentLibraryRecord,
  FacebookContentPayload,
  InstagramContentPayload,
  JobOverallStatus,
  PlatformPublishStatus,
  PublishingJobRecord,
  PublishingSourceType,
  ThumbnailReference,
  VideoFileReference,
  YouTubeContentPayload,
} from '../types/publishing';
import {
  getFirebaseAuth,
  getFirebaseDb,
  isFirebaseConfigured,
} from './firebaseClient';
import {getCurrentFirebaseIdToken} from './googleAuthService';
import {validatePublishingClient} from './mediaValidationService';

function toIsoTimestamp(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof (value as {toDate?: unknown}).toDate === 'function'
  ) {
    return ((value as {toDate: () => Date}).toDate()).toISOString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  return new Date().toISOString();
}

function normalizeFirestoreJob(raw: Record<string, unknown>): PublishingJobRecord {
  return {
    ...(raw as unknown as PublishingJobRecord),
    createdAt: toIsoTimestamp(raw.createdAt),
    updatedAt: toIsoTimestamp(raw.updatedAt),
    completedAt: raw.completedAt ? toIsoTimestamp(raw.completedAt) : null,
  };
}

export function getBackendApiBaseUrl(): string | null {
  const raw = (import.meta.env.VITE_BACKEND_API_URL as string | undefined)?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, '');
}

export interface SubmitPublishingJobParams {
  userId: string;
  idempotencyKey?: string;
  mode: 'draft' | 'publish';
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  thumbnailReference: ThumbnailReference | null;
  youtubeContent: YouTubeContentPayload;
  facebookContent: FacebookContentPayload;
  instagramContent: InstagramContentPayload;
  platforms: Record<PlatformId, PlatformAccount>;
}

function buildContentTitle(params: {
  youtubeContent: YouTubeContentPayload;
  facebookContent: FacebookContentPayload;
  instagramContent: InstagramContentPayload;
  videoFileReference: VideoFileReference;
}): string {
  return (
    params.youtubeContent.title.trim() ||
    params.facebookContent.title?.trim() ||
    params.facebookContent.caption.trim().slice(0, 80) ||
    params.instagramContent.caption.trim().slice(0, 80) ||
    params.videoFileReference.fileName ||
    'Untitled Creator Content'
  );
}

export function buildContentLibraryFromJob(job: PublishingJobRecord): ContentLibraryRecord {
  return {
    contentId: job.jobId,
    userId: job.userId,
    jobId: job.jobId,
    sourceType: job.sourceType,
    title: buildContentTitle(job),
    thumbnailName: job.thumbnailReference?.fileName ?? null,
    durationSeconds: job.videoFileReference.durationSeconds,
    aspectRatio: job.videoFileReference.aspectRatio ?? null,
    overallStatus: job.overallStatus,
    platformStatuses: {...job.platformStatuses},
    publishedUrls: {...job.publishedUrls},
    ...(job.scheduleMode ? {scheduleMode: job.scheduleMode} : {}),
    ...(job.scheduledAt !== undefined ? {scheduledAt: job.scheduledAt} : {}),
    ...(job.scheduleTimezone !== undefined
      ? {scheduleTimezone: job.scheduleTimezone}
      : {}),
    ...(job.platformScheduleTypes
      ? {platformScheduleTypes: {...job.platformScheduleTypes}}
      : {}),
    ...(job.cancelledAt !== undefined ? {cancelledAt: job.cancelledAt} : {}),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

function computeOverallStatus(
  statuses: Record<PlatformId, PlatformPublishStatus>
): JobOverallStatus {
  const active = (['youtube', 'facebook', 'instagram'] as PlatformId[])
    .map((p) => statuses[p])
    .filter((s) => s !== 'not_selected');
  if (active.length === 0) return 'draft';
  const nonCancelled = active.filter((s) => s !== 'cancelled');
  if (nonCancelled.length === 0) return 'cancelled';
  if (nonCancelled.every((s) => s === 'draft')) return 'draft';
  if (nonCancelled.some((s) => s === 'uploading' || s === 'processing')) return 'publishing';
  const hasPublished = nonCancelled.some((s) => s === 'published');
  const hasScheduled = nonCancelled.some((s) => s === 'scheduled');
  const hasReminderPending = nonCancelled.some((s) => s === 'reminder_pending');
  const hasFailed = nonCancelled.some((s) => s === 'failed');
  const hasPending = nonCancelled.some((s) => s === 'integration_pending');
  if (
    hasFailed &&
    (hasPublished || hasScheduled || hasReminderPending || hasPending)
  ) {
    return 'partial_failed';
  }
  if (hasFailed) return 'failed';
  if (hasPending && (hasPublished || hasScheduled || hasReminderPending)) {
    return 'partial_failed';
  }
  if (hasPending) return 'integration_pending';
  if (hasScheduled) return 'scheduled';
  if (hasReminderPending) return 'reminder_pending';
  if (nonCancelled.every((s) => s === 'published')) return 'published';
  return 'waiting';
}

async function saveDraftToFirestoreClient(job: PublishingJobRecord): Promise<void> {
  if (!isFirebaseConfigured() || job.overallStatus !== 'draft') return;
  const db = getFirebaseDb();
  const authUid = getFirebaseAuth()?.currentUser?.uid;
  if (!db || !authUid || authUid !== job.userId) return;

  try {
    const jobRef = doc(db, 'publishing_jobs', job.jobId);
    const jobSnap = await getDoc(jobRef);

    const jobBasePayload = {
      jobId: job.jobId,
      userId: authUid,
      sourceType: job.sourceType,
      videoFileReference: job.videoFileReference,
      thumbnailReference: job.thumbnailReference,
      youtubeContent: job.youtubeContent,
      facebookContent: job.facebookContent,
      instagramContent: job.instagramContent,
      platformStatuses: job.platformStatuses,
      platformPostIds: job.platformPostIds,
      publishedUrls: job.publishedUrls,
      retryInformation: job.retryInformation,
      overallStatus: 'draft' as const,
      completedAt: null,
    };

    if (!jobSnap.exists()) {
      await setDoc(jobRef, {
        ...jobBasePayload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(jobRef, {
        ...jobBasePayload,
        updatedAt: serverTimestamp(),
      });
    }

    const contentRecord = buildContentLibraryFromJob(job);
    const contentRef = doc(db, 'content_library', contentRecord.contentId);
    const contentSnap = await getDoc(contentRef);

    const contentBasePayload = {
      contentId: contentRecord.contentId,
      userId: authUid,
      jobId: contentRecord.jobId,
      sourceType: contentRecord.sourceType,
      title: contentRecord.title.slice(0, 200),
      thumbnailName: contentRecord.thumbnailName
        ? contentRecord.thumbnailName.slice(0, 255)
        : null,
      durationSeconds: contentRecord.durationSeconds,
      aspectRatio: contentRecord.aspectRatio
        ? contentRecord.aspectRatio.slice(0, 32)
        : null,
      overallStatus: 'draft' as const,
      platformStatuses: contentRecord.platformStatuses,
      publishedUrls: contentRecord.publishedUrls,
    };

    if (!contentSnap.exists()) {
      await setDoc(contentRef, {
        ...contentBasePayload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(contentRef, {
        ...contentBasePayload,
        updatedAt: serverTimestamp(),
      });
    }
  } catch {
    // Keep local storage draft intact even if Firestore client rule/auth check fails offline
  }
}

export async function fetchUserPublishingJobsFromCloud(
  userId: string
): Promise<PublishingJobRecord[] | null> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (baseUrl && idToken) {
    try {
      const response = await fetch(`${baseUrl}/api/v1/publishing/jobs`, {
        headers: {
          Authorization: `Bearer ${idToken}`,
        },
      });
      if (response.ok) {
        const json = (await response.json()) as {
          success: boolean;
          data?: {jobs?: PublishingJobRecord[]};
        };
        if (json.success && json.data?.jobs) {
          return json.data.jobs;
        }
      }
    } catch {
      // Fallback safely to Firestore/local
    }
  }

  if (isFirebaseConfigured() && idToken) {
    const db = getFirebaseDb();
    const authUid = getFirebaseAuth()?.currentUser?.uid ?? userId;
    if (db && authUid) {
      try {
        const q = query(
          collection(db, 'publishing_jobs'),
          where('userId', '==', authUid),
          orderBy('createdAt', 'desc'),
          limit(40)
        );
        const snap = await getDocs(q);
        return snap.docs.map((d) =>
          normalizeFirestoreJob(d.data() as Record<string, unknown>)
        );
      } catch {
        return null;
      }
    }
  }
  return null;
}

export async function submitPublishingJobToBackendOrHonestLocal(
  params: SubmitPublishingJobParams
): Promise<PublishingJobRecord> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();

  if (baseUrl && idToken) {
    try {
      const response = await fetch(`${baseUrl}/api/v1/publishing/jobs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          idempotencyKey: params.idempotencyKey,
          mode: params.mode,
          sourceType: params.sourceType,
          videoFileReference: params.videoFileReference,
          thumbnailReference: params.thumbnailReference,
          youtubeContent: params.youtubeContent,
          facebookContent: params.facebookContent,
          instagramContent: params.instagramContent,
        }),
      });
      if (response.ok) {
        const json = (await response.json()) as {
          success: boolean;
          data?: {job?: PublishingJobRecord};
        };
        if (json.success && json.data?.job) {
          return json.data.job;
        }
      }
    } catch {
      // Fall through to honest validation / draft / integration_pending record
    }
  }

  const now = new Date().toISOString();
  const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  if (params.mode === 'draft') {
    const draftJob: PublishingJobRecord = {
      jobId,
      userId: params.userId,
      idempotencyKey: params.idempotencyKey,
      sourceType: params.sourceType,
      videoFileReference: params.videoFileReference,
      thumbnailReference: params.thumbnailReference,
      youtubeContent: params.youtubeContent,
      facebookContent: params.facebookContent,
      instagramContent: params.instagramContent,
      platformStatuses: {
        youtube: params.youtubeContent.enabled ? 'draft' : 'not_selected',
        facebook: params.facebookContent.enabled ? 'draft' : 'not_selected',
        instagram: params.instagramContent.enabled ? 'draft' : 'not_selected',
      },
      platformPostIds: {youtube: null, facebook: null, instagram: null},
      publishedUrls: {youtube: null, facebook: null, instagram: null},
      retryInformation: {
        youtube: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
        facebook: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
        instagram: {attempts: 0, lastError: null, lastErrorCode: null, lastAttemptAt: null},
      },
      overallStatus: 'draft',
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };
    await saveDraftToFirestoreClient(draftJob);
    return draftJob;
  }

  // Honest execution when official OAuth/backend credentials are not yet wired:
  // Check platform-specific rules cleanly; never fabricate success/URLs.
  const validation = validatePublishingClient({
    sourceType: params.sourceType,
    video: params.videoFileReference,
    platforms: params.platforms,
    youtubeContent: params.youtubeContent,
    facebookContent: params.facebookContent,
    instagramContent: params.instagramContent,
  });

  const buildPlatformResult = (
    platform: PlatformId,
    enabled: boolean
  ): {
    status: PlatformPublishStatus;
    error: string | null;
    errorCode: string | null;
  } => {
    if (!enabled) {
      return {status: 'not_selected', error: null, errorCode: null};
    }
    const check = validation.checks[platform];
    if (!check.valid) {
      return {
        status: 'failed',
        error: check.errors.join(' '),
        errorCode: `${platform.toUpperCase()}_VALIDATION_FAILED`,
      };
    }
    return {
      status: 'integration_pending',
      error:
        params.platforms[platform].status !== 'connected'
          ? `${params.platforms[platform].name} OAuth authorization is required before publishing.`
          : `Official ${params.platforms[platform].name} upload API credentials & media upload stream must be configured on the backend.`,
      errorCode: 'INTEGRATION_PENDING',
    };
  };

  const ytRes = buildPlatformResult('youtube', params.youtubeContent.enabled);
  const fbRes = buildPlatformResult('facebook', params.facebookContent.enabled);
  const igRes = buildPlatformResult('instagram', params.instagramContent.enabled);

  const platformStatuses: Record<PlatformId, PlatformPublishStatus> = {
    youtube: ytRes.status,
    facebook: fbRes.status,
    instagram: igRes.status,
  };

  return {
    jobId,
    userId: params.userId,
    idempotencyKey: params.idempotencyKey,
    sourceType: params.sourceType,
    videoFileReference: params.videoFileReference,
    thumbnailReference: params.thumbnailReference,
    youtubeContent: params.youtubeContent,
    facebookContent: params.facebookContent,
    instagramContent: params.instagramContent,
    platformStatuses,
    platformPostIds: {youtube: null, facebook: null, instagram: null},
    publishedUrls: {youtube: null, facebook: null, instagram: null},
    retryInformation: {
      youtube: {
        attempts: params.youtubeContent.enabled ? 1 : 0,
        lastError: ytRes.error,
        lastErrorCode: ytRes.errorCode,
        lastAttemptAt: params.youtubeContent.enabled ? now : null,
      },
      facebook: {
        attempts: params.facebookContent.enabled ? 1 : 0,
        lastError: fbRes.error,
        lastErrorCode: fbRes.errorCode,
        lastAttemptAt: params.facebookContent.enabled ? now : null,
      },
      instagram: {
        attempts: params.instagramContent.enabled ? 1 : 0,
        lastError: igRes.error,
        lastErrorCode: igRes.errorCode,
        lastAttemptAt: params.instagramContent.enabled ? now : null,
      },
    },
    overallStatus: computeOverallStatus(platformStatuses),
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };
}

export async function retryPublishingJobViaBackendOrHonestLocal(
  job: PublishingJobRecord,
  targetPlatforms: PlatformId[],
  platforms: Record<PlatformId, PlatformAccount>
): Promise<PublishingJobRecord> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();

  if (baseUrl && idToken) {
    try {
      const response = await fetch(`${baseUrl}/api/v1/publishing/jobs/${job.jobId}/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({platforms: targetPlatforms}),
      });
      if (response.ok) {
        const json = (await response.json()) as {
          success: boolean;
          data?: {job?: PublishingJobRecord};
        };
        if (json.success && json.data?.job) {
          return json.data.job;
        }
      }
    } catch {
      // Fallback honestly below
    }
  }

  const now = new Date().toISOString();
  const validation = validatePublishingClient({
    sourceType: job.sourceType,
    video: job.videoFileReference,
    platforms,
    youtubeContent: job.youtubeContent,
    facebookContent: job.facebookContent,
    instagramContent: job.instagramContent,
  });

  const nextStatuses = {...job.platformStatuses};
  const nextRetries = {...job.retryInformation};

  for (const platform of targetPlatforms) {
    if (nextStatuses[platform] === 'published') continue;
    const check = validation.checks[platform];
    const prev = nextRetries[platform];
    if (!check.valid) {
      nextStatuses[platform] = 'failed';
      nextRetries[platform] = {
        attempts: prev.attempts + 1,
        lastError: check.errors.join(' '),
        lastErrorCode: `${platform.toUpperCase()}_VALIDATION_FAILED`,
        lastAttemptAt: now,
      };
    } else {
      nextStatuses[platform] = 'integration_pending';
      nextRetries[platform] = {
        attempts: prev.attempts + 1,
        lastError: `Official ${platforms[platform].name} API credentials & media stream are not configured on the backend yet.`,
        lastErrorCode: 'INTEGRATION_PENDING',
        lastAttemptAt: now,
      };
    }
  }

  return {
    ...job,
    platformStatuses: nextStatuses,
    retryInformation: nextRetries,
    overallStatus: computeOverallStatus(nextStatuses),
    updatedAt: now,
  };
}

export interface BackendPlatformConnectionSummary {
  platform: PlatformId;
  accountId: string | null;
  accountName: string | null;
  connectionStatus:
    | 'connected'
    | 'disconnected'
    | 'expired'
    | 'revoked'
    | 'error'
    | 'integration_pending';
  apiConfigured: boolean;
  requiredScopes: string[];
  note: string;
}

interface BackendApiErrorPayload {
  success?: boolean;
  error?: {
    code?: string;
    message?: string;
  };
}

async function parseBackendErrorMessage(
  response: Response,
  fallback: string
): Promise<string> {
  try {
    const json = (await response.json()) as BackendApiErrorPayload;
    if (json?.error?.message) {
      return json.error.message;
    }
  } catch {
    // Ignore non-JSON error responses
  }
  return `${fallback} (HTTP ${response.status})`;
}

export async function fetchPlatformConnectionsFromBackend(): Promise<
  BackendPlatformConnectionSummary[] | null
> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    return null;
  }

  try {
    const response = await fetch(`${baseUrl}/api/v1/platforms/connections`, {
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    });
    if (!response.ok) {
      return null;
    }
    const json = (await response.json()) as {
      success: boolean;
      data?: {connections?: BackendPlatformConnectionSummary[]};
    };
    return json.success && Array.isArray(json.data?.connections)
      ? json.data.connections
      : null;
  } catch {
    return null;
  }
}

export async function startInstagramOAuthFromBackend(): Promise<{
  authorizeUrl: string;
  redirectUri: string;
  expiresAt: string;
  scopes: string[];
}> {
  const baseUrl = getBackendApiBaseUrl();
  if (!baseUrl) {
    throw new Error(
      'Backend API URL (VITE_BACKEND_API_URL) is not configured for Instagram OAuth.'
    );
  }

  const idToken = await getCurrentFirebaseIdToken();
  if (!idToken) {
    throw new Error(
      'Sign in with your Google account first to connect your Instagram Professional account.'
    );
  }

  const response = await fetch(`${baseUrl}/api/v1/platforms/instagram/oauth/start`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      origin: window.location.origin,
    }),
  });

  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(
        response,
        'Failed to start Instagram authorization'
      )
    );
  }

  const json = (await response.json()) as {
    success: boolean;
    data?: {
      authorizeUrl?: string;
      redirectUri?: string;
      expiresAt?: string;
      scopes?: string[];
    };
  };

  if (!json.success || !json.data?.authorizeUrl) {
    throw new Error('Backend did not return a valid Instagram authorization URL.');
  }

  return {
    authorizeUrl: json.data.authorizeUrl,
    redirectUri: json.data.redirectUri ?? '',
    expiresAt: json.data.expiresAt ?? '',
    scopes: Array.isArray(json.data.scopes) ? json.data.scopes : [],
  };
}

export async function disconnectInstagramFromBackend(): Promise<{
  disconnected: boolean;
  connection: BackendPlatformConnectionSummary;
}> {
  const baseUrl = getBackendApiBaseUrl();
  if (!baseUrl) {
    throw new Error(
      'Backend API URL (VITE_BACKEND_API_URL) is not configured.'
    );
  }

  const idToken = await getCurrentFirebaseIdToken();
  if (!idToken) {
    throw new Error('Sign in with Google first to disconnect Instagram.');
  }

  const response = await fetch(`${baseUrl}/api/v1/platforms/instagram/disconnect`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });

  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(
        response,
        'Failed to disconnect Instagram account'
      )
    );
  }

  const json = (await response.json()) as {
    success: boolean;
    data?: {
      disconnected?: boolean;
      connection?: BackendPlatformConnectionSummary;
    };
  };

  if (!json.success || !json.data?.connection) {
    throw new Error('Unexpected response while disconnecting Instagram.');
  }

  return {
    disconnected: Boolean(json.data.disconnected),
    connection: json.data.connection,
  };
}
