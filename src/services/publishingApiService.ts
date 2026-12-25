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
import type {
  FacebookCapabilitiesSummary,
  FacebookGranularScopeEntry,
  PlatformAccount,
  PlatformId,
} from '../types/app';
import type {
  ContentLibraryRecord,
  FacebookContentPayload,
  FacebookUploadSessionPayload,
  InstagramContentPayload,
  InstagramUploadSessionPayload,
  JobOverallStatus,
  PlatformPublishStatus,
  PublishingJobRecord,
  PublishingSourceType,
  ThumbnailReference,
  VideoFileReference,
  YouTubeContentPayload,
  YouTubeUploadSessionPayload,
} from '../types/publishing';
import {
  createFileFromDeviceMediaRecord,
  getDeviceMediaRecord,
  linkDeviceMediaToJob,
} from './deviceMediaStorage';
import {
  uploadReelFileToFacebookStream,
  uploadVideoFileToFacebookViaChunks,
  type FacebookUploadProgress,
} from './facebookService';
import {
  getFirebaseAuth,
  getFirebaseDb,
  isFirebaseConfigured,
} from './firebaseClient';
import {getCurrentFirebaseIdToken} from './googleAuthService';
import {
  INSTAGRAM_STAGE_LABELS,
  uploadThumbnailFileToInstagramRelay,
  uploadVideoFileToInstagramRelay,
  type InstagramUploadProgress,
} from './instagramService';
import {
  normalizeThumbnailForPlatform,
  validatePublishingClient,
} from './mediaValidationService';
import {
  uploadVideoFileToYouTubeResumableUrl,
  type YouTubeUploadProgress,
} from './youtubeService';
import {
  computeClientOverallStatus,
  filterRetryablePlatforms,
} from '../utils/publishingJobState';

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
  const env = (import.meta as {env?: Record<string, unknown>}).env;
  const raw = typeof env?.VITE_BACKEND_API_URL === 'string' ? env.VITE_BACKEND_API_URL : '';
  const cleaned = raw.trim().replace(/^['"]|['"]$/g, '').trim();
  if (!cleaned) return null;
  return cleaned.replace(/\/+$/, '').replace(/\/api\/v1$/i, '');
}

export interface SubmitPublishingJobParams {
  userId: string;
  idempotencyKey?: string;
  mode: 'draft' | 'publish';
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  thumbnailReference: ThumbnailReference | null;
  localVideoFile?: File;
  localThumbnailFile?: File;
  youtubeContent: YouTubeContentPayload;
  facebookContent: FacebookContentPayload;
  instagramContent: InstagramContentPayload;
  platforms: Record<PlatformId, PlatformAccount>;
  onYouTubeProgress?: (progress: YouTubeUploadProgress) => void;
  onYouTubeThumbnailWarning?: (warningMessage: string) => void;
  onFacebookProgress?: (progress: FacebookUploadProgress) => void;
  onFacebookThumbnailWarning?: (warningMessage: string) => void;
  onInstagramProgress?: (progress: InstagramUploadProgress) => void;
  onInstagramThumbnailWarning?: (warningMessage: string) => void;
  onAdditionalJobCreated?: (job: PublishingJobRecord) => void;
  backendAuthOverride?: {baseUrl: string; idToken: string};
}

export interface RetryPublishingJobOptions {
  localVideoFile?: File;
  localThumbnailFile?: File;
  onYouTubeProgress?: (progress: YouTubeUploadProgress) => void;
  onYouTubeThumbnailWarning?: (warningMessage: string) => void;
  onFacebookProgress?: (progress: FacebookUploadProgress) => void;
  onFacebookThumbnailWarning?: (warningMessage: string) => void;
  onInstagramProgress?: (progress: InstagramUploadProgress) => void;
  onInstagramThumbnailWarning?: (warningMessage: string) => void;
}

export interface MediaStorageCapabilitiesResponse {
  provider: 'none' | 'external_url';
  supportsDeviceIndexedDbStorage: boolean;
  supportsAutomaticInstagramRelay?: boolean;
  requiresExternalHttpsUrlForInstagram: boolean;
  note: string;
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
    ...(job.platformThumbnailStates
      ? {platformThumbnailStates: {...job.platformThumbnailStates}}
      : {}),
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
  return computeClientOverallStatus(statuses);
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

export async function fetchMediaStorageCapabilities(): Promise<MediaStorageCapabilitiesResponse> {
  const fallback: MediaStorageCapabilitiesResponse = {
    provider: 'none',
    supportsDeviceIndexedDbStorage: true,
    supportsAutomaticInstagramRelay: true,
    requiresExternalHttpsUrlForInstagram: false,
    note: 'Videos and thumbnails are stored locally in your browser (IndexedDB). Instagram Reels publish automatically without manual HTTPS URLs.',
  };

  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    return fallback;
  }

  try {
    const response = await fetch(`${baseUrl}/api/v1/publishing/media/capabilities`, {
      headers: {Authorization: `Bearer ${idToken}`},
    });
    if (!response.ok) return fallback;
    const json = (await response.json()) as {
      success: boolean;
      data?: MediaStorageCapabilitiesResponse;
    };
    return json.success && json.data ? json.data : fallback;
  } catch {
    return fallback;
  }
}

export async function cancelPublishingJobViaBackend(
  jobId: string,
  authOverride?: {baseUrl: string; idToken: string}
): Promise<PublishingJobRecord | null> {
  const baseUrl = authOverride?.baseUrl ?? getBackendApiBaseUrl();
  const idToken = authOverride?.idToken ?? (await getCurrentFirebaseIdToken());
  if (!baseUrl || !idToken) return null;

  const response = await fetch(`${baseUrl}/api/v1/publishing/jobs/${jobId}/cancel`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });
  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(response, 'Failed to cancel publishing job')
    );
  }
  const json = (await response.json()) as {
    success: boolean;
    data?: {job?: PublishingJobRecord};
  };
  return json.success && json.data?.job ? json.data.job : null;
}

export interface DeletePublishingJobResult {
  deletedJobId: string;
  deletedCloudObjects: number;
  deletedLocalFiles: number;
  notFoundOnServer?: boolean;
}

export interface ClearPublishingHistoryResult {
  deletedJobIds: string[];
  skippedProtectedCount: number;
  failedJobIds: string[];
  deletedCloudObjects: number;
  deletedLocalFiles: number;
}

export async function deletePublishingJobViaBackend(
  jobId: string,
  authOverride?: {baseUrl: string; idToken: string}
): Promise<DeletePublishingJobResult | null> {
  const baseUrl = authOverride?.baseUrl ?? getBackendApiBaseUrl();
  const idToken = authOverride?.idToken ?? (await getCurrentFirebaseIdToken());
  if (!baseUrl || !idToken) return null;

  const response = await fetch(
    `${baseUrl}/api/v1/publishing/jobs/${encodeURIComponent(jobId)}`,
    {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    }
  );
  if (response.status === 404) {
    return {
      deletedJobId: jobId,
      deletedCloudObjects: 0,
      deletedLocalFiles: 0,
      notFoundOnServer: true,
    };
  }
  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(response, 'Failed to delete publishing history item')
    );
  }
  const json = (await response.json()) as {
    success: boolean;
    data?: Partial<DeletePublishingJobResult>;
  };
  if (!json.success || !json.data) {
    throw new Error('Failed to delete publishing history item');
  }
  return {
    deletedJobId: json.data.deletedJobId ?? jobId,
    deletedCloudObjects: json.data.deletedCloudObjects ?? 0,
    deletedLocalFiles: json.data.deletedLocalFiles ?? 0,
  };
}

export async function clearPublishingHistoryViaBackend(
  authOverride?: {baseUrl: string; idToken: string}
): Promise<ClearPublishingHistoryResult | null> {
  const baseUrl = authOverride?.baseUrl ?? getBackendApiBaseUrl();
  const idToken = authOverride?.idToken ?? (await getCurrentFirebaseIdToken());
  if (!baseUrl || !idToken) return null;

  const response = await fetch(`${baseUrl}/api/v1/publishing/jobs`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });
  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(response, 'Failed to clear publishing history')
    );
  }
  const json = (await response.json()) as {
    success: boolean;
    data?: Partial<ClearPublishingHistoryResult>;
  };
  if (!json.success || !json.data) {
    throw new Error('Failed to clear publishing history');
  }
  return {
    deletedJobIds: Array.isArray(json.data.deletedJobIds) ? json.data.deletedJobIds : [],
    skippedProtectedCount: json.data.skippedProtectedCount ?? 0,
    failedJobIds: Array.isArray(json.data.failedJobIds) ? json.data.failedJobIds : [],
    deletedCloudObjects: json.data.deletedCloudObjects ?? 0,
    deletedLocalFiles: json.data.deletedLocalFiles ?? 0,
  };
}

export async function catchUpDueInstagramJobsViaBackend(
  authOverride?: {baseUrl: string; idToken: string}
): Promise<{
  processed: number;
  published: number;
  jobs: PublishingJobRecord[];
} | null> {
  const baseUrl = authOverride?.baseUrl ?? getBackendApiBaseUrl();
  const idToken = authOverride?.idToken ?? (await getCurrentFirebaseIdToken());
  if (!baseUrl || !idToken) return null;

  const response = await fetch(`${baseUrl}/api/v1/publishing/jobs/catch-up`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });
  if (!response.ok) {
    return null;
  }
  const json = (await response.json()) as {
    success: boolean;
    data?: {
      summary?: {processed?: number; published?: number};
      jobs?: PublishingJobRecord[];
    };
  };
  if (!json.success || !json.data) {
    return null;
  }
  return {
    processed: json.data.summary?.processed ?? 0,
    published: json.data.summary?.published ?? 0,
    jobs: Array.isArray(json.data.jobs) ? json.data.jobs : [],
  };
}

const restagedJobAttempts = new Map<string, number>();

export async function restageAndPublishDueInstagramJobsFromIndexedDb(
  userId: string,
  jobs: PublishingJobRecord[],
  authOverride?: {baseUrl: string; idToken: string}
): Promise<PublishingJobRecord[]> {
  const baseUrl = authOverride?.baseUrl ?? getBackendApiBaseUrl();
  const idToken = authOverride?.idToken ?? (await getCurrentFirebaseIdToken());
  if (!baseUrl || !idToken) return jobs;

  const nowMs = Date.now();
  const dueLocalJobs = jobs.filter((job) => {
    if (job.userId !== userId || !job.instagramContent.enabled) return false;
    if (job.instagramScheduleFallback === 'reminder') return false;
    if (job.videoFileReference.temporaryMediaUrl?.trim()) return false;
    if (!job.videoFileReference.deviceMediaId) return false;
    const isDueWaiting =
      job.platformStatuses.instagram === 'scheduled' &&
      Boolean(job.scheduledAt) &&
      Date.parse(job.scheduledAt!) <= nowMs + 60_000;
    const isMissingStaged =
      job.platformStatuses.instagram === 'failed' &&
      job.retryInformation.instagram.lastErrorCode === 'INSTAGRAM_STAGED_MEDIA_MISSING';
    if (!isDueWaiting && !isMissingStaged) return false;
    const prevAttemptAt = restagedJobAttempts.get(job.jobId) ?? 0;
    return nowMs - prevAttemptAt > 60_000;
  });

  if (dueLocalJobs.length === 0) return jobs;

  let stagedAny = false;
  for (const job of dueLocalJobs) {
    restagedJobAttempts.set(job.jobId, nowMs);
    try {
      const {videoFile, thumbnailFile} = await resolveLocalUploadFiles({
        userId,
        videoMediaId: job.videoFileReference.deviceMediaId,
        thumbnailMediaId: job.thumbnailReference?.deviceMediaId,
      });
      if (!videoFile) continue;

      await uploadVideoFileToInstagramRelay({
        backendBaseUrl: baseUrl,
        jobId: job.jobId,
        idToken,
        file: videoFile,
        fileName: videoFile.name || job.videoFileReference.fileName,
        mimeType: videoFile.type || job.videoFileReference.mimeType,
        purpose: 'schedule',
      });

      if (thumbnailFile) {
        try {
          const jpegCover = await normalizeThumbnailForPlatform(thumbnailFile, {
            targetMime: 'image/jpeg',
            maxBytes: 8 * 1024 * 1024,
            maxWidth: 1920,
            maxHeight: 1920,
          });
          await uploadThumbnailFileToInstagramRelay({
            backendBaseUrl: baseUrl,
            jobId: job.jobId,
            idToken,
            file: jpegCover,
            fileName: jpegCover.name || 'cover.jpg',
            purpose: 'schedule',
          });
        } catch {
          // Non-fatal: still publish Reel even if cover re-staging failed
        }
      }
      stagedAny = true;
    } catch {
      // Ignore individual restage error; job status reflects state cleanly
    }
  }

  if (!stagedAny) return jobs;

  const catchUpResult = await catchUpDueInstagramJobsViaBackend({baseUrl, idToken});
  if (catchUpResult?.jobs?.length) {
    return catchUpResult.jobs;
  }
  return jobs;
}

export interface ValidateMediaUrlResult {
  accessible: boolean;
  normalizedUrl: string | null;
  statusCode: number | null;
  contentType: string | null;
  contentLengthBytes: number | null;
  expiresAtIso: string | null;
  expiryWarning: string | null;
  errorCode: string | null;
  reason: string | null;
}

export async function validateInstagramScheduleMediaUrlViaBackend(
  temporaryMediaUrl: string,
  scheduledAt?: string,
  authOverride?: {baseUrl: string; idToken: string}
): Promise<ValidateMediaUrlResult> {
  const baseUrl = authOverride?.baseUrl ?? getBackendApiBaseUrl();
  const idToken = authOverride?.idToken ?? (await getCurrentFirebaseIdToken());
  if (!baseUrl || !idToken) {
    throw new Error('Backend API sign-in is required to verify HTTPS media URLs.');
  }

  const response = await fetch(`${baseUrl}/api/v1/publishing/validate-media-url`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      temporaryMediaUrl,
      ...(scheduledAt ? {scheduledAt} : {}),
    }),
  });

  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(response, 'Failed to validate HTTPS media URL')
    );
  }

  const json = (await response.json()) as {
    success: boolean;
    data?: ValidateMediaUrlResult;
  };
  if (!json.success || !json.data) {
    throw new Error('Backend returned an invalid media URL validation response.');
  }
  return json.data;
}

export async function fetchCloudStorageUsageViaBackend(
  authOverride?: {baseUrl: string; idToken: string}
): Promise<import('./instagramService').CloudStorageUsage | null> {
  const baseUrl = authOverride?.baseUrl ?? getBackendApiBaseUrl();
  const idToken = authOverride?.idToken ?? (await getCurrentFirebaseIdToken());
  if (!baseUrl || !idToken) {
    return null;
  }
  try {
    const response = await fetch(`${baseUrl}/api/v1/publishing/storage/usage`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    });
    if (!response.ok) return null;
    const json = (await response.json()) as {
      success?: boolean;
      data?: import('./instagramService').CloudStorageUsage;
    };
    return json.success && json.data ? json.data : null;
  } catch {
    return null;
  }
}

function toWireInstagramContent(
  content: InstagramContentPayload
): Omit<
  InstagramContentPayload,
  'publishAt' | 'scheduleTimezone' | 'temporaryMediaUrl' | 'scheduleFallback'
> {
  return {
    enabled: content.enabled,
    ...(content.accountId !== undefined ? {accountId: content.accountId} : {}),
    ...(content.accountHandle !== undefined
      ? {accountHandle: content.accountHandle}
      : {}),
    caption: content.caption,
    hashtags: content.hashtags,
    shareToFeed: content.shareToFeed,
    ...(content.coverImageName !== undefined
      ? {coverImageName: content.coverImageName}
      : {}),
  };
}

export async function createUnifiedScheduledJobViaBackend(params: {
  idempotencyKey?: string;
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  thumbnailReference: ThumbnailReference | null;
  youtubeContent: YouTubeContentPayload;
  facebookContent: FacebookContentPayload;
  instagramContent: InstagramContentPayload;
  scheduledAt: string;
  scheduleTimezone: string;
  instagramScheduleFallback: 'auto' | 'reminder';
  authOverride?: {baseUrl: string; idToken: string};
}): Promise<PublishingJobRecord> {
  const baseUrl = params.authOverride?.baseUrl ?? getBackendApiBaseUrl();
  const idToken = params.authOverride?.idToken ?? (await getCurrentFirebaseIdToken());
  if (!baseUrl || !idToken) {
    throw new Error('Backend API authentication is required for scheduled publishing.');
  }

  const response = await fetch(`${baseUrl}/api/v1/publishing/jobs/schedule`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      ...(params.idempotencyKey ? {idempotencyKey: params.idempotencyKey} : {}),
      sourceType: params.sourceType,
      videoFileReference: params.videoFileReference,
      thumbnailReference: params.thumbnailReference,
      youtubeContent: params.youtubeContent,
      facebookContent: params.facebookContent,
      instagramContent: toWireInstagramContent(params.instagramContent),
      scheduledAt: params.scheduledAt,
      scheduleTimezone: params.scheduleTimezone || 'Asia/Kolkata',
      instagramScheduleFallback: params.instagramScheduleFallback,
    }),
  });

  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(response, 'Failed to create scheduled publishing job')
    );
  }

  const json = (await response.json()) as {
    success: boolean;
    data?: {job?: PublishingJobRecord};
  };
  if (!json.success || !json.data?.job) {
    throw new Error('Backend returned an invalid scheduled job payload.');
  }
  return json.data.job;
}

export async function createInstagramScheduledJobViaBackend(params: {
  idempotencyKey?: string;
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  thumbnailReference: ThumbnailReference | null;
  youtubeContent: YouTubeContentPayload;
  facebookContent: FacebookContentPayload;
  instagramContent: InstagramContentPayload;
  scheduledAt: string;
  scheduleTimezone: string;
  instagramScheduleFallback: 'auto' | 'reminder';
  authOverride?: {baseUrl: string; idToken: string};
}): Promise<PublishingJobRecord> {
  return createUnifiedScheduledJobViaBackend({
    ...params,
    youtubeContent: {...params.youtubeContent, enabled: false},
    facebookContent: {...params.facebookContent, enabled: false},
    instagramContent: {...params.instagramContent, enabled: true},
  });
}

export async function reschedulePublishingJobViaBackend(
  jobId: string,
  patch: {
    scheduledAt: string;
    scheduleTimezone?: string;
    temporaryMediaUrl?: string | null;
    instagramScheduleFallback?: 'auto' | 'reminder';
  }
): Promise<PublishingJobRecord> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    throw new Error('Backend API authentication is required to reschedule.');
  }

  const response = await fetch(
    `${baseUrl}/api/v1/publishing/jobs/${encodeURIComponent(jobId)}/reschedule`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(patch),
    }
  );

  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(response, 'Failed to reschedule publishing job')
    );
  }

  const json = (await response.json()) as {
    success: boolean;
    data?: {job?: PublishingJobRecord};
  };
  if (!json.success || !json.data?.job) {
    throw new Error('Backend returned an invalid reschedule response.');
  }
  return json.data.job;
}

export interface PublishNowPlatformResult {
  platform: PlatformId;
  status: PublishingJobRecord['platformStatuses'][PlatformId];
  postId: string | null;
  publishedUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface PublishNowJobResult {
  job: PublishingJobRecord;
  executedPlatforms: PlatformId[];
  results: PublishNowPlatformResult[];
}

export async function publishScheduledJobNowViaBackend(
  jobId: string,
  authOverride?: {baseUrl: string; idToken: string}
): Promise<PublishNowJobResult> {
  const baseUrl = authOverride?.baseUrl ?? getBackendApiBaseUrl();
  const idToken = authOverride?.idToken ?? (await getCurrentFirebaseIdToken());
  if (!baseUrl || !idToken) {
    throw new Error('Backend API authentication is required to publish immediately.');
  }

  const response = await fetch(
    `${baseUrl}/api/v1/publishing/jobs/${encodeURIComponent(jobId)}/publish-now`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
    }
  );

  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(response, 'Failed to publish scheduled Reel now')
    );
  }

  const json = (await response.json()) as {
    success: boolean;
    data?: PublishNowJobResult;
  };
  if (!json.success || !json.data?.job || !Array.isArray(json.data.results)) {
    throw new Error('Backend returned an invalid publish-now response.');
  }
  return json.data;
}

async function resolveLocalUploadFiles(params: {
  userId: string;
  videoFile?: File;
  thumbnailFile?: File;
  videoMediaId?: string | null;
  thumbnailMediaId?: string | null;
}): Promise<{videoFile: File | null; thumbnailFile: File | null}> {
  let videoFile = params.videoFile ?? null;
  let thumbnailFile = params.thumbnailFile ?? null;

  if (!videoFile && params.videoMediaId) {
    try {
      const rec = await getDeviceMediaRecord(params.videoMediaId, params.userId);
      if (rec) {
        videoFile = createFileFromDeviceMediaRecord(rec);
      }
    } catch {
      // IndexedDB unavailable or missing
    }
  }

  if (!thumbnailFile && params.thumbnailMediaId) {
    try {
      const rec = await getDeviceMediaRecord(params.thumbnailMediaId, params.userId);
      if (rec) {
        thumbnailFile = createFileFromDeviceMediaRecord(rec);
      }
    } catch {
      // IndexedDB unavailable or missing
    }
  }

  return {videoFile, thumbnailFile};
}

export async function uploadYouTubeThumbnailViaBackend(params: {
  jobId: string;
  videoId?: string | null;
  thumbnailFile: File;
  isRetry?: boolean;
}): Promise<{
  uploaded: boolean;
  verified?: boolean;
  thumbnailUrl?: string | null;
  warningCode?: string;
  warningMessage?: string;
  job?: PublishingJobRecord;
}> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    return {
      uploaded: false,
      warningCode: 'BACKEND_UNAVAILABLE',
      warningMessage: 'Backend API unavailable for custom thumbnail upload.',
    };
  }

  const endpoint = params.isRetry ? 'thumbnail/retry' : 'thumbnail';
  const queryParams = params.videoId
    ? `?videoId=${encodeURIComponent(params.videoId)}`
    : '';

  const response = await fetch(
    `${baseUrl}/api/v1/publishing/jobs/${encodeURIComponent(params.jobId)}/youtube/${endpoint}${queryParams}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': params.thumbnailFile.type || 'image/jpeg',
      },
      body: params.thumbnailFile,
    }
  );

  if (!response.ok) {
    return {
      uploaded: false,
      warningCode: 'YOUTUBE_THUMBNAIL_HTTP_ERROR',
      warningMessage: await parseBackendErrorMessage(
        response,
        'Custom thumbnail could not be uploaded to YouTube'
      ),
    };
  }

  const json = (await response.json()) as {
    success: boolean;
    data?: {
      uploaded?: boolean;
      verified?: boolean;
      thumbnailUrl?: string | null;
      warningCode?: string;
      warningMessage?: string;
      job?: PublishingJobRecord;
    };
  };

  return {
    uploaded: Boolean(json.data?.uploaded),
    verified: json.data?.verified,
    thumbnailUrl: json.data?.thumbnailUrl ?? null,
    warningCode: json.data?.warningCode,
    warningMessage: json.data?.warningMessage,
    job: json.data?.job,
  };
}

export async function completeYouTubeUploadViaBackend(params: {
  jobId: string;
  videoId: string;
}): Promise<PublishingJobRecord> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    throw new Error('Backend API is required to confirm YouTube video completion.');
  }

  const response = await fetch(
    `${baseUrl}/api/v1/publishing/jobs/${encodeURIComponent(params.jobId)}/youtube/complete`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({videoId: params.videoId}),
    }
  );

  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(
        response,
        'Failed to verify uploaded YouTube video'
      )
    );
  }

  const json = (await response.json()) as {
    success: boolean;
    data?: {job?: PublishingJobRecord};
  };

  if (!json.success || !json.data?.job) {
    throw new Error('Backend returned invalid response completing YouTube upload.');
  }
  return json.data.job;
}

export async function failYouTubeUploadViaBackend(params: {
  jobId: string;
  errorCode?: string;
  errorMessage: string;
}): Promise<PublishingJobRecord | null> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    return null;
  }

  try {
    const response = await fetch(
      `${baseUrl}/api/v1/publishing/jobs/${encodeURIComponent(params.jobId)}/youtube/fail`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          errorCode: params.errorCode,
          errorMessage: params.errorMessage.slice(0, 380),
        }),
      }
    );
    if (!response.ok) return null;
    const json = (await response.json()) as {
      success: boolean;
      data?: {job?: PublishingJobRecord};
    };
    return json.success && json.data?.job ? json.data.job : null;
  } catch {
    return null;
  }
}

async function runBrowserYouTubeResumableSequence(params: {
  job: PublishingJobRecord;
  session: YouTubeUploadSessionPayload;
  videoFile: File;
  thumbnailFile?: File | null;
  onYouTubeProgress?: (progress: YouTubeUploadProgress) => void;
  onYouTubeThumbnailWarning?: (warningMessage: string) => void;
}): Promise<PublishingJobRecord> {
  const emitProgress = params.onYouTubeProgress
    ? (progress: YouTubeUploadProgress) =>
        params.onYouTubeProgress!({...progress, jobId: params.job.jobId})
    : undefined;
  try {
    const {videoId} = await uploadVideoFileToYouTubeResumableUrl({
      uploadUrl: params.session.uploadUrl,
      file: params.videoFile,
      mimeType: params.videoFile.type || params.job.videoFileReference.mimeType,
      onProgress: emitProgress,
    });

    let thumbStateFromUpload:
      | NonNullable<PublishingJobRecord['platformThumbnailStates']>['youtube']
      | undefined;

    if (params.thumbnailFile) {
      emitProgress?.({
        phase: 'thumbnail',
        percent: 100,
        bytesUploaded: params.videoFile.size,
        totalBytes: params.videoFile.size,
        message: 'Uploading custom thumbnail to YouTube...',
      });
      try {
        const mime = params.thumbnailFile.type.toLowerCase();
        const ytTargetMime =
          mime === 'image/png' ? 'image/png' : mime === 'image/webp' ? 'image/webp' : 'image/jpeg';
        const preparedYtThumb = await normalizeThumbnailForPlatform(params.thumbnailFile, {
          targetMime: ytTargetMime,
          maxBytes: 2 * 1024 * 1024,
          maxWidth: 1920,
          maxHeight: 1080,
        });
        const thumbOutcome = await uploadYouTubeThumbnailViaBackend({
          jobId: params.job.jobId,
          videoId,
          thumbnailFile: preparedYtThumb,
        });
        thumbStateFromUpload = thumbOutcome.job?.platformThumbnailStates?.youtube ?? {
          status: thumbOutcome.uploaded ? 'applied' : 'failed',
          thumbnailUrl: thumbOutcome.thumbnailUrl ?? null,
          errorCode: thumbOutcome.warningCode ?? null,
          errorMessage: thumbOutcome.warningMessage ?? null,
          updatedAt: new Date().toISOString(),
        };
        if (!thumbOutcome.uploaded && thumbOutcome.warningMessage) {
          params.onYouTubeThumbnailWarning?.(thumbOutcome.warningMessage);
        }
      } catch (thumbErr) {
        const warnMsg =
          thumbErr instanceof Error
            ? thumbErr.message
            : 'Custom thumbnail upload failed, but your video upload finished.';
        thumbStateFromUpload = {
          status: 'failed',
          thumbnailUrl: null,
          errorCode: 'YOUTUBE_THUMBNAIL_CLIENT_FAILED',
          errorMessage: warnMsg,
          updatedAt: new Date().toISOString(),
        };
        params.onYouTubeThumbnailWarning?.(warnMsg);
      }
    }

    emitProgress?.({
      phase: 'finalizing',
      percent: 100,
      bytesUploaded: params.videoFile.size,
      totalBytes: params.videoFile.size,
      message: 'Confirming video with YouTube & saving history...',
    });

    const completedJobRaw = await completeYouTubeUploadViaBackend({
      jobId: params.job.jobId,
      videoId,
    });
    const completedJob: PublishingJobRecord = thumbStateFromUpload
      ? {
          ...completedJobRaw,
          platformThumbnailStates: {
            ...(completedJobRaw.platformThumbnailStates ?? {}),
            youtube:
              completedJobRaw.platformThumbnailStates?.youtube ?? thumbStateFromUpload,
          },
        }
      : completedJobRaw;

    emitProgress?.({
      phase: 'completed',
      percent: 100,
      bytesUploaded: params.videoFile.size,
      totalBytes: params.videoFile.size,
      message:
        completedJob.platformStatuses.youtube === 'scheduled'
          ? 'Video uploaded and scheduled on YouTube.'
          : 'Video published on YouTube.',
    });

    return completedJob;
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Direct YouTube resumable upload failed.';

    emitProgress?.({
      phase: 'failed',
      percent: 0,
      bytesUploaded: 0,
      totalBytes: params.videoFile.size,
      message,
    });

    const failedBackendJob = await failYouTubeUploadViaBackend({
      jobId: params.job.jobId,
      errorCode: 'YOUTUBE_DIRECT_UPLOAD_FAILED',
      errorMessage: message,
    });

    if (failedBackendJob) {
      return failedBackendJob;
    }

    const now = new Date().toISOString();
    const nextStatuses = {
      ...params.job.platformStatuses,
      youtube: 'failed' as const,
    };
    return {
      ...params.job,
      platformStatuses: nextStatuses,
      retryInformation: {
        ...params.job.retryInformation,
        youtube: {
          ...params.job.retryInformation.youtube,
          lastError: message,
          lastErrorCode: 'YOUTUBE_DIRECT_UPLOAD_FAILED',
          lastAttemptAt: now,
        },
      },
      overallStatus: computeOverallStatus(nextStatuses),
      updatedAt: now,
    };
  }
}

export async function uploadFacebookThumbnailViaBackend(params: {
  jobId: string;
  pageId?: string | null;
  videoId?: string | null;
  thumbnailFile: File;
  isRetry?: boolean;
}): Promise<{
  uploaded: boolean;
  verified?: boolean;
  thumbnailUrl?: string | null;
  warningCode?: string;
  warningMessage?: string;
  job?: PublishingJobRecord;
}> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    return {
      uploaded: false,
      warningCode: 'BACKEND_UNAVAILABLE',
      warningMessage: 'Backend API unavailable for Facebook thumbnail upload.',
    };
  }

  const endpoint = params.isRetry ? 'thumbnail/retry' : 'thumbnail';
  const search = new URLSearchParams();
  if (params.videoId) search.set('videoId', params.videoId);
  if (params.pageId) search.set('pageId', params.pageId);
  const queryString = search.toString() ? `?${search.toString()}` : '';

  const response = await fetch(
    `${baseUrl}/api/v1/publishing/jobs/${encodeURIComponent(params.jobId)}/facebook/${endpoint}${queryString}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': params.thumbnailFile.type || 'image/jpeg',
      },
      body: params.thumbnailFile,
    }
  );

  if (!response.ok) {
    return {
      uploaded: false,
      warningCode: 'FACEBOOK_THUMBNAIL_HTTP_ERROR',
      warningMessage: await parseBackendErrorMessage(
        response,
        'Custom thumbnail could not be uploaded to Facebook'
      ),
    };
  }

  const json = (await response.json()) as {
    success: boolean;
    data?: {
      uploaded?: boolean;
      verified?: boolean;
      thumbnailUrl?: string | null;
      warningCode?: string;
      warningMessage?: string;
      job?: PublishingJobRecord;
    };
  };

  return {
    uploaded: Boolean(json.data?.uploaded),
    verified: json.data?.verified,
    thumbnailUrl: json.data?.thumbnailUrl ?? null,
    warningCode: json.data?.warningCode,
    warningMessage: json.data?.warningMessage,
    job: json.data?.job,
  };
}

export async function completeFacebookUploadViaBackend(params: {
  jobId: string;
  videoId: string;
  uploadSessionId?: string | null;
}): Promise<PublishingJobRecord> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    throw new Error('Backend API is required to confirm Facebook upload completion.');
  }

  const response = await fetch(
    `${baseUrl}/api/v1/publishing/jobs/${encodeURIComponent(params.jobId)}/facebook/complete`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        videoId: params.videoId,
        uploadSessionId: params.uploadSessionId ?? null,
      }),
    }
  );

  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(
        response,
        'Failed to verify uploaded Facebook video'
      )
    );
  }

  const json = (await response.json()) as {
    success: boolean;
    data?: {job?: PublishingJobRecord};
  };

  if (!json.success || !json.data?.job) {
    throw new Error('Backend returned invalid response completing Facebook upload.');
  }
  return json.data.job;
}

export async function failFacebookUploadViaBackend(params: {
  jobId: string;
  errorCode?: string;
  errorMessage: string;
}): Promise<PublishingJobRecord | null> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    return null;
  }

  try {
    const response = await fetch(
      `${baseUrl}/api/v1/publishing/jobs/${encodeURIComponent(params.jobId)}/facebook/fail`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          errorCode: params.errorCode,
          errorMessage: params.errorMessage.slice(0, 380),
        }),
      }
    );
    if (!response.ok) return null;
    const json = (await response.json()) as {
      success: boolean;
      data?: {job?: PublishingJobRecord};
    };
    return json.success && json.data?.job ? json.data.job : null;
  } catch {
    return null;
  }
}

async function runBrowserFacebookUploadSequence(params: {
  job: PublishingJobRecord;
  session: FacebookUploadSessionPayload;
  videoFile: File;
  thumbnailFile?: File | null;
  onFacebookProgress?: (progress: FacebookUploadProgress) => void;
  onFacebookThumbnailWarning?: (warningMessage: string) => void;
}): Promise<PublishingJobRecord> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    throw new Error('Backend authentication required for Facebook upload.');
  }
  const emitProgress = params.onFacebookProgress
    ? (progress: FacebookUploadProgress) =>
        params.onFacebookProgress!({...progress, jobId: params.job.jobId})
    : undefined;

  try {
    if (params.session.publishingType === 'reel') {
      await uploadReelFileToFacebookStream({
        backendBaseUrl: baseUrl,
        jobId: params.job.jobId,
        pageId: params.session.pageId,
        videoId: params.session.videoId,
        idToken,
        file: params.videoFile,
        onProgress: emitProgress,
      });
    } else {
      if (!params.session.uploadSessionId) {
        throw new Error('Facebook Page video upload session ID is missing.');
      }
      await uploadVideoFileToFacebookViaChunks({
        backendBaseUrl: baseUrl,
        jobId: params.job.jobId,
        pageId: params.session.pageId,
        uploadSessionId: params.session.uploadSessionId,
        idToken,
        file: params.videoFile,
        chunkSizeBytes: params.session.recommendedChunkSizeBytes,
        onProgress: emitProgress,
      });
    }

    emitProgress?.({
      phase: 'finalizing',
      percent: 100,
      bytesUploaded: params.videoFile.size,
      totalBytes: params.videoFile.size,
      message: 'Finalizing with Facebook Page & saving history...',
    });

    let completedJob = await completeFacebookUploadViaBackend({
      jobId: params.job.jobId,
      videoId: params.session.videoId,
      uploadSessionId: params.session.uploadSessionId,
    });

    if (params.thumbnailFile) {
      if (params.session.publishingType === 'reel') {
        const unsupportedMsg =
          'Facebook Reels API does not support custom thumbnail uploads; Meta selects a cover frame from the Reel video instead.';
        completedJob = {
          ...completedJob,
          platformThumbnailStates: {
            ...(completedJob.platformThumbnailStates ?? {}),
            facebook: {
              status: 'unsupported',
              thumbnailUrl: null,
              errorCode: 'FACEBOOK_REEL_CUSTOM_THUMBNAIL_UNSUPPORTED',
              errorMessage: unsupportedMsg,
              updatedAt: new Date().toISOString(),
            },
          },
        };
        params.onFacebookThumbnailWarning?.(unsupportedMsg);
      } else {
        emitProgress?.({
          phase: 'thumbnail',
          percent: 100,
          bytesUploaded: params.videoFile.size,
          totalBytes: params.videoFile.size,
          message: 'Uploading custom thumbnail to Facebook...',
        });
        try {
          const mime = params.thumbnailFile.type.toLowerCase();
          const fbTargetMime =
            mime === 'image/png' ? 'image/png' : mime === 'image/webp' ? 'image/webp' : 'image/jpeg';
          const preparedFbThumb = await normalizeThumbnailForPlatform(params.thumbnailFile, {
            targetMime: fbTargetMime,
            maxBytes: 4 * 1024 * 1024,
            maxWidth: 1920,
            maxHeight: 1920,
          });
          const thumbOutcome = await uploadFacebookThumbnailViaBackend({
            jobId: params.job.jobId,
            pageId: params.session.pageId,
            videoId: params.session.videoId,
            thumbnailFile: preparedFbThumb,
          });
          if (thumbOutcome.job) {
            completedJob = {
              ...completedJob,
              platformThumbnailStates: {
                ...(completedJob.platformThumbnailStates ?? {}),
                ...(thumbOutcome.job.platformThumbnailStates ?? {}),
              },
            };
          } else {
            completedJob = {
              ...completedJob,
              platformThumbnailStates: {
                ...(completedJob.platformThumbnailStates ?? {}),
                facebook: {
                  status: thumbOutcome.uploaded ? 'applied' : 'failed',
                  thumbnailUrl: thumbOutcome.thumbnailUrl ?? null,
                  errorCode: thumbOutcome.warningCode ?? null,
                  errorMessage: thumbOutcome.warningMessage ?? null,
                  updatedAt: new Date().toISOString(),
                },
              },
            };
          }
          if (!thumbOutcome.uploaded && thumbOutcome.warningMessage) {
            params.onFacebookThumbnailWarning?.(thumbOutcome.warningMessage);
          }
        } catch (thumbErr) {
          const warnMsg =
            thumbErr instanceof Error
              ? thumbErr.message
              : 'Facebook thumbnail upload failed, but your video upload finished.';
          completedJob = {
            ...completedJob,
            platformThumbnailStates: {
              ...(completedJob.platformThumbnailStates ?? {}),
              facebook: {
                status: 'failed',
                thumbnailUrl: null,
                errorCode: 'FACEBOOK_THUMBNAIL_CLIENT_FAILED',
                errorMessage: warnMsg,
                updatedAt: new Date().toISOString(),
              },
            },
          };
          params.onFacebookThumbnailWarning?.(warnMsg);
        }
      }
    }

    emitProgress?.({
      phase: 'completed',
      percent: 100,
      bytesUploaded: params.videoFile.size,
      totalBytes: params.videoFile.size,
      message:
        completedJob.platformStatuses.facebook === 'scheduled'
          ? 'Video uploaded and scheduled on Facebook Page.'
          : 'Published to Facebook Page.',
    });

    return completedJob;
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Facebook Page video upload failed.';

    emitProgress?.({
      phase: 'failed',
      percent: 0,
      bytesUploaded: 0,
      totalBytes: params.videoFile.size,
      message,
    });

    const failedBackendJob = await failFacebookUploadViaBackend({
      jobId: params.job.jobId,
      errorCode: 'FACEBOOK_DIRECT_UPLOAD_FAILED',
      errorMessage: message,
    });

    if (failedBackendJob) {
      return failedBackendJob;
    }

    const now = new Date().toISOString();
    const nextStatuses = {
      ...params.job.platformStatuses,
      facebook: 'failed' as const,
    };
    return {
      ...params.job,
      platformStatuses: nextStatuses,
      retryInformation: {
        ...params.job.retryInformation,
        facebook: {
          ...params.job.retryInformation.facebook,
          lastError: message,
          lastErrorCode: 'FACEBOOK_DIRECT_UPLOAD_FAILED',
          lastAttemptAt: now,
        },
      },
      overallStatus: computeOverallStatus(nextStatuses),
      updatedAt: now,
    };
  }
}

export async function completeInstagramPublishViaBackend(params: {
  jobId: string;
}): Promise<PublishingJobRecord> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    throw new Error('Backend API is required to publish Instagram Reel.');
  }

  const response = await fetch(
    `${baseUrl}/api/v1/publishing/jobs/${encodeURIComponent(params.jobId)}/instagram/publish`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    }
  );

  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(
        response,
        'Failed to publish Reel to Instagram'
      )
    );
  }

  const json = (await response.json()) as {
    success: boolean;
    data?: {job?: PublishingJobRecord};
  };

  if (!json.success || !json.data?.job) {
    throw new Error('Backend returned invalid response publishing Instagram Reel.');
  }
  return json.data.job;
}

export async function failInstagramUploadViaBackend(params: {
  jobId: string;
  errorCode?: string;
  errorMessage: string;
}): Promise<PublishingJobRecord | null> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    return null;
  }

  try {
    const response = await fetch(
      `${baseUrl}/api/v1/publishing/jobs/${encodeURIComponent(params.jobId)}/instagram/fail`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          errorCode: params.errorCode,
          errorMessage: params.errorMessage.slice(0, 380),
        }),
      }
    );
    if (!response.ok) return null;
    const json = (await response.json()) as {
      success: boolean;
      data?: {job?: PublishingJobRecord};
    };
    return json.success && json.data?.job ? json.data.job : null;
  } catch {
    return null;
  }
}

async function runBrowserInstagramUploadSequence(params: {
  job: PublishingJobRecord;
  session: InstagramUploadSessionPayload;
  videoFile: File;
  thumbnailFile?: File | null;
  onInstagramProgress?: (progress: InstagramUploadProgress) => void;
  onInstagramThumbnailWarning?: (warningMessage: string) => void;
}): Promise<PublishingJobRecord> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    throw new Error('Backend authentication required for automatic Instagram Reel publishing.');
  }
  const emitProgress = params.onInstagramProgress
    ? (progress: InstagramUploadProgress) =>
        params.onInstagramProgress!({...progress, jobId: params.job.jobId})
    : undefined;

  try {
    await uploadVideoFileToInstagramRelay({
      backendBaseUrl: baseUrl,
      jobId: params.job.jobId,
      idToken,
      file: params.videoFile,
      fileName: params.videoFile.name || params.job.videoFileReference.fileName,
      mimeType: params.videoFile.type || params.job.videoFileReference.mimeType,
      onProgress: emitProgress,
    });

    if (params.thumbnailFile) {
      try {
        const preparedIgCover = await normalizeThumbnailForPlatform(params.thumbnailFile, {
          targetMime: 'image/jpeg',
          maxBytes: 8 * 1024 * 1024,
          maxWidth: 1920,
          maxHeight: 1920,
        });
        await uploadThumbnailFileToInstagramRelay({
          backendBaseUrl: baseUrl,
          jobId: params.job.jobId,
          idToken,
          file: preparedIgCover,
          fileName: preparedIgCover.name || 'cover.jpg',
        });
      } catch (coverErr) {
        const warnMsg =
          coverErr instanceof Error
            ? `Custom Instagram cover could not be staged (${coverErr.message}). Your Reel still published.`
            : 'Custom Instagram cover could not be staged, but your Reel still published.';
        params.onInstagramThumbnailWarning?.(warnMsg);
      }
    }

    emitProgress?.({
      phase: 'publishing',
      stageLabel: INSTAGRAM_STAGE_LABELS.publishing,
      percent: 100,
      bytesUploaded: params.videoFile.size,
      totalBytes: params.videoFile.size,
      message: 'Publishing Reel to Instagram...',
    });

    const completedJob = await completeInstagramPublishViaBackend({
      jobId: params.job.jobId,
    });

    if (completedJob.platformStatuses.instagram === 'published') {
      emitProgress?.({
        phase: 'completed',
        stageLabel: INSTAGRAM_STAGE_LABELS.completed,
        percent: 100,
        bytesUploaded: params.videoFile.size,
        totalBytes: params.videoFile.size,
        message: 'Published Successfully to Instagram Reels.',
      });
    } else {
      emitProgress?.({
        phase: 'failed',
        stageLabel: INSTAGRAM_STAGE_LABELS.failed,
        percent: 0,
        bytesUploaded: 0,
        totalBytes: params.videoFile.size,
        message:
          completedJob.retryInformation.instagram.lastError ??
          'Publishing Failed on Instagram Reels.',
      });
    }

    return completedJob;
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Automatic Instagram Reels upload failed.';

    emitProgress?.({
      phase: 'failed',
      stageLabel: INSTAGRAM_STAGE_LABELS.failed,
      percent: 0,
      bytesUploaded: 0,
      totalBytes: params.videoFile.size,
      message,
    });

    const failedBackendJob = await failInstagramUploadViaBackend({
      jobId: params.job.jobId,
      errorCode: 'INSTAGRAM_AUTO_UPLOAD_FAILED',
      errorMessage: message,
    });

    if (failedBackendJob) {
      return failedBackendJob;
    }

    const now = new Date().toISOString();
    const nextStatuses = {
      ...params.job.platformStatuses,
      instagram: 'failed' as const,
    };
    return {
      ...params.job,
      platformStatuses: nextStatuses,
      retryInformation: {
        ...params.job.retryInformation,
        instagram: {
          ...params.job.retryInformation.instagram,
          lastError: message,
          lastErrorCode: 'INSTAGRAM_AUTO_UPLOAD_FAILED',
          lastAttemptAt: now,
        },
      },
      overallStatus: computeOverallStatus(nextStatuses),
      updatedAt: now,
    };
  }
}

function mergeConcurrentUploadJobs(
  baseJob: PublishingJobRecord,
  updates: Array<{platform: PlatformId; job: PublishingJobRecord}>
): PublishingJobRecord {
  if (updates.length === 0) return baseJob;
  if (updates.length === 1) return updates[0]!.job;

  let merged: PublishingJobRecord = {...baseJob};
  for (const {platform, job} of updates) {
    merged = {
      ...merged,
      youtubeContent:
        platform === 'youtube' ? job.youtubeContent : merged.youtubeContent,
      facebookContent:
        platform === 'facebook' ? job.facebookContent : merged.facebookContent,
      instagramContent:
        platform === 'instagram' ? job.instagramContent : merged.instagramContent,
      platformStatuses: {
        ...merged.platformStatuses,
        [platform]: job.platformStatuses[platform],
      },
      platformPostIds: {
        ...merged.platformPostIds,
        [platform]: job.platformPostIds[platform],
      },
      publishedUrls: {
        ...merged.publishedUrls,
        [platform]: job.publishedUrls[platform],
      },
      retryInformation: {
        ...merged.retryInformation,
        [platform]: job.retryInformation[platform],
      },
      ...(merged.platformThumbnailStates || job.platformThumbnailStates
        ? {
            platformThumbnailStates: {
              ...(merged.platformThumbnailStates ?? {}),
              ...(job.platformThumbnailStates?.[platform]
                ? {[platform]: job.platformThumbnailStates[platform]}
                : {}),
            },
          }
        : {}),
      ...(job.scheduleMode ? {scheduleMode: job.scheduleMode} : {}),
      ...(job.scheduledAt ? {scheduledAt: merged.scheduledAt ?? job.scheduledAt} : {}),
      ...(job.scheduleTimezone
        ? {scheduleTimezone: merged.scheduleTimezone ?? job.scheduleTimezone}
        : {}),
      ...(job.platformScheduleTypes
        ? {
            platformScheduleTypes: {
              ...(merged.platformScheduleTypes ?? {
                youtube: 'none',
                facebook: 'none',
                instagram: 'none',
              }),
              [platform]: job.platformScheduleTypes[platform],
            },
          }
        : {}),
      updatedAt:
        Date.parse(job.updatedAt) > Date.parse(merged.updatedAt)
          ? job.updatedAt
          : merged.updatedAt,
    };
  }
  merged.overallStatus = computeOverallStatus(merged.platformStatuses);
  merged.completedAt =
    merged.overallStatus === 'published' ? merged.updatedAt : null;
  return merged;
}

export async function retryPlatformThumbnailOnly(params: {
  userId: string;
  job: PublishingJobRecord;
  platform: 'youtube' | 'facebook';
  localThumbnailFile?: File;
}): Promise<{
  uploaded: boolean;
  verified?: boolean;
  warningMessage?: string;
  job: PublishingJobRecord;
}> {
  const {thumbnailFile} = await resolveLocalUploadFiles({
    userId: params.userId,
    thumbnailFile: params.localThumbnailFile,
    thumbnailMediaId: params.job.thumbnailReference?.deviceMediaId,
  });

  if (!thumbnailFile) {
    throw new Error(
      'Custom thumbnail image was not found in browser storage. Re-select a thumbnail image to retry without re-uploading the video.'
    );
  }

  const mime = thumbnailFile.type.toLowerCase();
  const targetMime =
    mime === 'image/png' ? 'image/png' : mime === 'image/webp' ? 'image/webp' : 'image/jpeg';

  if (params.platform === 'youtube') {
    const preparedYtThumb = await normalizeThumbnailForPlatform(thumbnailFile, {
      targetMime,
      maxBytes: 2 * 1024 * 1024,
      maxWidth: 1920,
      maxHeight: 1080,
    });
    const outcome = await uploadYouTubeThumbnailViaBackend({
      jobId: params.job.jobId,
      videoId: params.job.platformPostIds.youtube,
      thumbnailFile: preparedYtThumb,
      isRetry: true,
    });
    const fallbackJob: PublishingJobRecord = {
      ...params.job,
      platformThumbnailStates: {
        ...(params.job.platformThumbnailStates ?? {}),
        youtube: {
          status: outcome.uploaded ? 'applied' : 'failed',
          thumbnailUrl: outcome.thumbnailUrl ?? null,
          errorCode: outcome.warningCode ?? null,
          errorMessage: outcome.warningMessage ?? null,
          updatedAt: new Date().toISOString(),
        },
      },
      updatedAt: new Date().toISOString(),
    };
    return {
      uploaded: outcome.uploaded,
      verified: outcome.verified,
      warningMessage: outcome.warningMessage,
      job: outcome.job ?? fallbackJob,
    };
  }

  const preparedFbThumb = await normalizeThumbnailForPlatform(thumbnailFile, {
    targetMime,
    maxBytes: 4 * 1024 * 1024,
    maxWidth: 1920,
    maxHeight: 1920,
  });
  const outcome = await uploadFacebookThumbnailViaBackend({
    jobId: params.job.jobId,
    pageId: params.job.facebookContent.pageId,
    videoId: params.job.platformPostIds.facebook,
    thumbnailFile: preparedFbThumb,
    isRetry: true,
  });
  const fallbackJob: PublishingJobRecord = {
    ...params.job,
    platformThumbnailStates: {
      ...(params.job.platformThumbnailStates ?? {}),
      facebook: {
        status: outcome.uploaded ? 'applied' : 'failed',
        thumbnailUrl: outcome.thumbnailUrl ?? null,
        errorCode: outcome.warningCode ?? null,
        errorMessage: outcome.warningMessage ?? null,
        updatedAt: new Date().toISOString(),
      },
    },
    updatedAt: new Date().toISOString(),
  };
  return {
    uploaded: outcome.uploaded,
    verified: outcome.verified,
    warningMessage: outcome.warningMessage,
    job: outcome.job ?? fallbackJob,
  };
}

export async function submitPublishingJobToBackendOrHonestLocal(
  params: SubmitPublishingJobParams
): Promise<PublishingJobRecord> {
  const baseUrl = params.backendAuthOverride?.baseUrl ?? getBackendApiBaseUrl();
  const idToken =
    params.backendAuthOverride?.idToken ?? (await getCurrentFirebaseIdToken());
  const authOverride =
    baseUrl && idToken ? {baseUrl, idToken} : undefined;
  const deviceMediaIds = [
    params.videoFileReference.deviceMediaId,
    params.thumbnailReference?.deviceMediaId,
  ];

  const isInstagramScheduledPublish = Boolean(
    params.mode === 'publish' &&
      params.instagramContent.enabled &&
      params.instagramContent.publishAt
  );
  const hasYouTubeOrFacebook = Boolean(
    params.youtubeContent.enabled || params.facebookContent.enabled
  );

  const needsBrowserVideoFile =
    params.mode === 'publish' &&
    (params.youtubeContent.enabled ||
      params.facebookContent.enabled ||
      params.instagramContent.enabled);

  const {videoFile, thumbnailFile} = needsBrowserVideoFile
    ? await resolveLocalUploadFiles({
        userId: params.userId,
        videoFile: params.localVideoFile,
        thumbnailFile: params.localThumbnailFile,
        videoMediaId: params.videoFileReference.deviceMediaId,
        thumbnailMediaId: params.thumbnailReference?.deviceMediaId,
      })
    : {
        videoFile: params.localVideoFile ?? null,
        thumbnailFile: params.localThumbnailFile ?? null,
      };

  const wireInstagramContent = toWireInstagramContent(params.instagramContent);

  const scheduleInstagramPart = async (
    idempotencySuffix: string
  ): Promise<PublishingJobRecord> => {
    const trimmedUrl = params.instagramContent.temporaryMediaUrl?.trim() || null;
    const hasLocalDeviceSource = Boolean(
      videoFile ||
        (params.videoFileReference.storageProvider === 'local_device_reference' &&
          params.videoFileReference.deviceMediaId)
    );
    const scheduleFallback =
      params.instagramContent.scheduleFallback ??
      (trimmedUrl || hasLocalDeviceSource ? 'auto' : 'reminder');
    const igVideoRef: VideoFileReference = {
      ...params.videoFileReference,
      storageProvider:
        scheduleFallback === 'auto' && trimmedUrl
          ? 'external_url'
          : params.videoFileReference.storageProvider,
      temporaryMediaUrl: scheduleFallback === 'auto' ? trimmedUrl : null,
    };

    const igJob = await createInstagramScheduledJobViaBackend({
      idempotencyKey: params.idempotencyKey
        ? `${params.idempotencyKey}${idempotencySuffix}`
        : undefined,
      sourceType: params.sourceType,
      videoFileReference: igVideoRef,
      thumbnailReference: params.thumbnailReference,
      youtubeContent: params.youtubeContent,
      facebookContent: params.facebookContent,
      instagramContent: params.instagramContent,
      scheduledAt: params.instagramContent.publishAt!,
      scheduleTimezone: params.instagramContent.scheduleTimezone || 'Asia/Kolkata',
      instagramScheduleFallback: scheduleFallback,
      authOverride,
    });
    await linkDeviceMediaToJob(params.userId, deviceMediaIds, igJob.jobId);

    if (scheduleFallback === 'auto' && !trimmedUrl) {
      if (!videoFile) {
        await cancelPublishingJobViaBackend(igJob.jobId, authOverride).catch(() => null);
        throw new Error(
          'Local device video file could not be read from browser storage for automatic Instagram scheduling.'
        );
      }
      try {
        const stagedResult = await uploadVideoFileToInstagramRelay({
          backendBaseUrl: baseUrl!,
          jobId: igJob.jobId,
          idToken: idToken!,
          file: videoFile,
          fileName: videoFile.name || params.videoFileReference.fileName,
          mimeType: videoFile.type || params.videoFileReference.mimeType,
          purpose: 'schedule',
          onProgress: params.onInstagramProgress
            ? (progress) =>
                params.onInstagramProgress!({...progress, jobId: igJob.jobId})
            : undefined,
        });

        if (stagedResult.verified === false) {
          throw new Error(
            'Scheduled Instagram video could not be verified in persistent storage. Please try again.'
          );
        }

        if (stagedResult.deliveryReady === false) {
          throw new Error(
            stagedResult.deliveryWarning ||
              'Backend public HTTPS URL (BACKEND_URL / RENDER_EXTERNAL_URL) is not configured for Instagram automatic scheduling.'
          );
        }

        if (thumbnailFile) {
          try {
            const preparedIgCover = await normalizeThumbnailForPlatform(thumbnailFile, {
              targetMime: 'image/jpeg',
              maxBytes: 8 * 1024 * 1024,
              maxWidth: 1920,
              maxHeight: 1920,
            });
            await uploadThumbnailFileToInstagramRelay({
              backendBaseUrl: baseUrl!,
              jobId: igJob.jobId,
              idToken: idToken!,
              file: preparedIgCover,
              fileName: preparedIgCover.name || 'cover.jpg',
              purpose: 'schedule',
            });
          } catch (coverErr) {
            const warnMsg =
              coverErr instanceof Error
                ? `Custom Instagram cover could not be staged (${coverErr.message}); your Reel schedule was saved.`
                : 'Custom Instagram cover could not be staged; your Reel schedule was saved.';
            params.onInstagramThumbnailWarning?.(warnMsg);
          }
        }
      } catch (stageError) {
        await cancelPublishingJobViaBackend(igJob.jobId, authOverride).catch(() => null);
        throw stageError;
      }
    }

    return {
      ...igJob,
      videoFileReference: {
        ...igJob.videoFileReference,
        deviceMediaId:
          igJob.videoFileReference.deviceMediaId ??
          params.videoFileReference.deviceMediaId ??
          null,
      },
      thumbnailReference: igJob.thumbnailReference
        ? {
            ...igJob.thumbnailReference,
            deviceMediaId:
              igJob.thumbnailReference.deviceMediaId ??
              params.thumbnailReference?.deviceMediaId ??
              null,
          }
        : params.thumbnailReference ?? null,
    };
  };

  if (baseUrl && idToken) {
    if (isInstagramScheduledPublish && !hasYouTubeOrFacebook) {
      return scheduleInstagramPart('');
    }

    // Unified multi-platform scheduling via Cloudflare R2:
    // Upload video once to R2 and let the backend scheduler publish YT, FB, and IG at due time.
    const unifiedScheduleAt =
      params.mode === 'publish'
        ? (params.instagramContent.enabled && params.instagramContent.publishAt?.trim()) ||
          (params.youtubeContent.enabled && params.youtubeContent.publishAt?.trim()) ||
          (params.facebookContent.enabled && params.facebookContent.publishAt?.trim()) ||
          null
        : null;
    const allEnabledAreScheduled =
      Boolean(unifiedScheduleAt) &&
      (!params.youtubeContent.enabled || Boolean(params.youtubeContent.publishAt?.trim())) &&
      (!params.facebookContent.enabled || Boolean(params.facebookContent.publishAt?.trim())) &&
      (!params.instagramContent.enabled || Boolean(params.instagramContent.publishAt?.trim()));

    if (allEnabledAreScheduled && hasYouTubeOrFacebook && videoFile) {
      const unifiedTimezone =
        params.instagramContent.scheduleTimezone ||
        params.youtubeContent.scheduleTimezone ||
        params.facebookContent.scheduleTimezone ||
        'Asia/Kolkata';
      const trimmedUrl = params.instagramContent.temporaryMediaUrl?.trim() || null;
      const unifiedVideoRef: VideoFileReference = {
        ...params.videoFileReference,
        storageProvider: trimmedUrl ? 'external_url' : 'local_device_reference',
        temporaryMediaUrl: trimmedUrl,
      };

      const unifiedJob = await createUnifiedScheduledJobViaBackend({
        idempotencyKey: params.idempotencyKey,
        sourceType: params.sourceType,
        videoFileReference: unifiedVideoRef,
        thumbnailReference: params.thumbnailReference,
        youtubeContent: params.youtubeContent,
        facebookContent: params.facebookContent,
        instagramContent: params.instagramContent,
        scheduledAt: unifiedScheduleAt!,
        scheduleTimezone: unifiedTimezone,
        instagramScheduleFallback: 'auto',
        authOverride,
      });
      await linkDeviceMediaToJob(params.userId, deviceMediaIds, unifiedJob.jobId);

      if (!trimmedUrl) {
        try {
          const stagedResult = await uploadVideoFileToInstagramRelay({
            backendBaseUrl: baseUrl,
            jobId: unifiedJob.jobId,
            idToken,
            file: videoFile,
            fileName: videoFile.name || params.videoFileReference.fileName,
            mimeType: videoFile.type || params.videoFileReference.mimeType,
            purpose: 'schedule',
            unifiedRoute: true,
            onProgress: params.onInstagramProgress
              ? (progress) =>
                  params.onInstagramProgress!({...progress, jobId: unifiedJob.jobId})
              : undefined,
          });
          if (stagedResult.verified === false) {
            throw new Error(
              'Scheduled video could not be verified in cloud storage. Please try again.'
            );
          }
          if (params.instagramContent.enabled && thumbnailFile) {
            try {
              const preparedIgCover = await normalizeThumbnailForPlatform(thumbnailFile, {
                targetMime: 'image/jpeg',
                maxBytes: 8 * 1024 * 1024,
                maxWidth: 1920,
                maxHeight: 1920,
              });
              await uploadThumbnailFileToInstagramRelay({
                backendBaseUrl: baseUrl,
                jobId: unifiedJob.jobId,
                idToken,
                file: preparedIgCover,
                fileName: preparedIgCover.name || 'cover.jpg',
                purpose: 'schedule',
              });
            } catch (coverErr) {
              const warnMsg =
                coverErr instanceof Error
                  ? `Custom Instagram cover could not be staged (${coverErr.message}); your schedule was saved.`
                  : 'Custom Instagram cover could not be staged; your schedule was saved.';
              params.onInstagramThumbnailWarning?.(warnMsg);
            }
          }
          if (stagedResult.objectKey || stagedResult.bucketName) {
            return {
              ...unifiedJob,
              videoFileReference: {
                ...unifiedJob.videoFileReference,
                deviceMediaId:
                  unifiedJob.videoFileReference.deviceMediaId ??
                  params.videoFileReference.deviceMediaId ??
                  null,
                ...(stagedResult.objectKey ? {r2ObjectKey: stagedResult.objectKey} : {}),
                ...(stagedResult.bucketName ? {r2BucketName: stagedResult.bucketName} : {}),
              },
              thumbnailReference: unifiedJob.thumbnailReference
                ? {
                    ...unifiedJob.thumbnailReference,
                    deviceMediaId:
                      unifiedJob.thumbnailReference.deviceMediaId ??
                      params.thumbnailReference?.deviceMediaId ??
                      null,
                  }
                : params.thumbnailReference ?? null,
            };
          }
        } catch (stageError) {
          await cancelPublishingJobViaBackend(unifiedJob.jobId, authOverride).catch(() => null);
          throw stageError;
        }
      }

      return {
        ...unifiedJob,
        videoFileReference: {
          ...unifiedJob.videoFileReference,
          deviceMediaId:
            unifiedJob.videoFileReference.deviceMediaId ??
            params.videoFileReference.deviceMediaId ??
            null,
        },
        thumbnailReference: unifiedJob.thumbnailReference
          ? {
              ...unifiedJob.thumbnailReference,
              deviceMediaId:
                unifiedJob.thumbnailReference.deviceMediaId ??
                params.thumbnailReference?.deviceMediaId ??
                null,
            }
          : params.thumbnailReference ?? null,
      };
    }

    if (isInstagramScheduledPublish && hasYouTubeOrFacebook) {
      const scheduledAtMs = Date.parse(params.instagramContent.publishAt ?? '');
      if (Number.isNaN(scheduledAtMs) || scheduledAtMs - Date.now() < 2 * 60 * 1000) {
        throw new Error(
          'Instagram scheduled publish time must be at least 2 minutes in the future.'
        );
      }
      const trimmedUrl = params.instagramContent.temporaryMediaUrl?.trim() || null;
      const hasLocalDeviceSource = Boolean(
        videoFile ||
          (params.videoFileReference.storageProvider === 'local_device_reference' &&
            params.videoFileReference.deviceMediaId)
      );
      const scheduleFallback =
        params.instagramContent.scheduleFallback ??
        (trimmedUrl || hasLocalDeviceSource ? 'auto' : 'reminder');
      if (scheduleFallback === 'auto') {
        if (trimmedUrl) {
          const urlCheck = await validateInstagramScheduleMediaUrlViaBackend(
            trimmedUrl,
            params.instagramContent.publishAt!,
            authOverride
          );
          if (!urlCheck.accessible || !urlCheck.normalizedUrl) {
            throw new Error(
              urlCheck.reason ??
                'HTTPS media URL is not accessible for automatic Instagram scheduling.'
            );
          }
        } else if (!hasLocalDeviceSource) {
          throw new Error(
            'Automatic Instagram scheduling requires a selected local device video or accessible HTTPS video URL (or switch to Scheduled Reminder).'
          );
        } else if (videoFile && videoFile.size > 1024 * 1024 * 1024) {
          throw new Error(
            'Instagram Reels scheduled uploads support videos up to 1 GB.'
          );
        }
      }
    }

    try {
      const willUploadYouTubeFromBrowser = Boolean(
        params.mode === 'publish' && params.youtubeContent.enabled && videoFile
      );
      const willUploadFacebookFromBrowser = Boolean(
        params.mode === 'publish' && params.facebookContent.enabled && videoFile
      );
      const willUploadInstagramFromBrowser = Boolean(
        params.mode === 'publish' &&
          params.instagramContent.enabled &&
          !isInstagramScheduledPublish &&
          videoFile
      );

      if (willUploadYouTubeFromBrowser) {
        params.onYouTubeProgress?.({
          phase: 'initiating',
          percent: 0,
          bytesUploaded: 0,
          totalBytes: videoFile!.size,
          message: 'Initiating YouTube resumable upload session...',
        });
      }
      if (willUploadFacebookFromBrowser) {
        params.onFacebookProgress?.({
          phase: 'initiating',
          percent: 0,
          bytesUploaded: 0,
          totalBytes: videoFile!.size,
          message: 'Initiating Facebook Page upload session...',
        });
      }
      if (willUploadInstagramFromBrowser) {
        params.onInstagramProgress?.({
          phase: 'preparing',
          stageLabel: INSTAGRAM_STAGE_LABELS.preparing,
          percent: 0,
          bytesUploaded: 0,
          totalBytes: videoFile!.size,
          message: 'Preparing Video for Instagram Reels...',
        });
      }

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
          videoFileReference: {
            ...params.videoFileReference,
            temporaryMediaUrl: null,
          },
          thumbnailReference: params.thumbnailReference,
          youtubeContent: params.youtubeContent,
          facebookContent: params.facebookContent,
          instagramContent: isInstagramScheduledPublish
            ? {...wireInstagramContent, enabled: false}
            : wireInstagramContent,
          deferYouTubeClientUpload: willUploadYouTubeFromBrowser,
          deferFacebookClientUpload: willUploadFacebookFromBrowser,
          deferInstagramClientUpload: willUploadInstagramFromBrowser,
        }),
      });
      if (response.ok) {
        const json = (await response.json()) as {
          success: boolean;
          data?: {
            job?: PublishingJobRecord;
            youtubeUploadSession?: YouTubeUploadSessionPayload;
            facebookUploadSession?: FacebookUploadSessionPayload;
            instagramUploadSession?: InstagramUploadSessionPayload;
          };
        };
        if (json.success && json.data?.job) {
          const initialJob = json.data.job;
          await linkDeviceMediaToJob(params.userId, deviceMediaIds, initialJob.jobId);

          if (isInstagramScheduledPublish) {
            try {
              const scheduledIgJob = await scheduleInstagramPart('_ig_sched');
              params.onAdditionalJobCreated?.(scheduledIgJob);
            } catch (igScheduleError) {
              // Roll back initialJob so YouTube/Facebook never remain orphaned in 'uploading'
              let rolledBack = false;
              try {
                const cancelled = await cancelPublishingJobViaBackend(
                  initialJob.jobId,
                  authOverride
                );
                if (cancelled) {
                  rolledBack = true;
                }
              } catch {
                // Fall back to explicit failure marking below if cancel request failed
              }

              const rollbackMessage =
                igScheduleError instanceof Error
                  ? `Aborted multi-platform submit because Instagram scheduling failed: ${igScheduleError.message}`
                  : 'Aborted multi-platform submit because Instagram scheduling failed.';

              if (!rolledBack) {
                await Promise.allSettled([
                  willUploadYouTubeFromBrowser
                    ? failYouTubeUploadViaBackend({
                        jobId: initialJob.jobId,
                        errorCode: 'MULTI_PLATFORM_INSTAGRAM_SCHEDULE_ABORTED',
                        errorMessage: rollbackMessage,
                      })
                    : Promise.resolve(null),
                  willUploadFacebookFromBrowser
                    ? failFacebookUploadViaBackend({
                        jobId: initialJob.jobId,
                        errorCode: 'MULTI_PLATFORM_INSTAGRAM_SCHEDULE_ABORTED',
                        errorMessage: rollbackMessage,
                      })
                    : Promise.resolve(null),
                ]);
              }

              if (willUploadYouTubeFromBrowser) {
                params.onYouTubeProgress?.({
                  phase: 'failed',
                  percent: 0,
                  bytesUploaded: 0,
                  totalBytes: videoFile?.size ?? 0,
                  message: 'Cancelled because Instagram scheduling failed.',
                });
              }
              if (willUploadFacebookFromBrowser) {
                params.onFacebookProgress?.({
                  phase: 'failed',
                  percent: 0,
                  bytesUploaded: 0,
                  totalBytes: videoFile?.size ?? 0,
                  message: 'Cancelled because Instagram scheduling failed.',
                });
              }

              throw igScheduleError;
            }
          }

          if (
            willUploadYouTubeFromBrowser &&
            !json.data.youtubeUploadSession
          ) {
            const ytStatus = initialJob.platformStatuses.youtube;
            params.onYouTubeProgress?.({
              jobId: initialJob.jobId,
              phase: ytStatus === 'published' || ytStatus === 'scheduled' ? 'completed' : 'failed',
              percent: ytStatus === 'published' || ytStatus === 'scheduled' ? 100 : 0,
              bytesUploaded: ytStatus === 'published' || ytStatus === 'scheduled' ? videoFile!.size : 0,
              totalBytes: videoFile!.size,
              message:
                ytStatus === 'published'
                  ? 'Video published on YouTube.'
                  : ytStatus === 'scheduled'
                    ? 'Video uploaded and scheduled on YouTube.'
                    : initialJob.retryInformation.youtube.lastError ??
                      'YouTube channel is not ready for upload.',
            });
          }

          if (
            willUploadFacebookFromBrowser &&
            !json.data.facebookUploadSession
          ) {
            const fbStatus = initialJob.platformStatuses.facebook;
            params.onFacebookProgress?.({
              jobId: initialJob.jobId,
              phase: fbStatus === 'published' || fbStatus === 'scheduled' ? 'completed' : 'failed',
              percent: fbStatus === 'published' || fbStatus === 'scheduled' ? 100 : 0,
              bytesUploaded: fbStatus === 'published' || fbStatus === 'scheduled' ? videoFile!.size : 0,
              totalBytes: videoFile!.size,
              message:
                fbStatus === 'published'
                  ? 'Published to Facebook Page.'
                  : fbStatus === 'scheduled'
                    ? 'Video uploaded and scheduled on Facebook Page.'
                    : initialJob.retryInformation.facebook.lastError ??
                      'Facebook Page is not ready for Video & Reels publishing.',
            });
          }

          if (
            willUploadInstagramFromBrowser &&
            !json.data.instagramUploadSession
          ) {
            const igStatus = initialJob.platformStatuses.instagram;
            params.onInstagramProgress?.({
              jobId: initialJob.jobId,
              phase: igStatus === 'published' ? 'completed' : 'failed',
              stageLabel:
                igStatus === 'published'
                  ? INSTAGRAM_STAGE_LABELS.completed
                  : INSTAGRAM_STAGE_LABELS.failed,
              percent: igStatus === 'published' ? 100 : 0,
              bytesUploaded: igStatus === 'published' ? videoFile!.size : 0,
              totalBytes: videoFile!.size,
              message:
                igStatus === 'published'
                  ? 'Published Successfully to Instagram Reels.'
                  : initialJob.retryInformation.instagram.lastError ??
                    'Instagram account is not ready for automatic Reel publishing.',
            });
          }

          const uploadTasks: Array<
            Promise<{platform: PlatformId; job: PublishingJobRecord}>
          > = [];

          if (json.data.youtubeUploadSession && videoFile) {
            const ytSession = json.data.youtubeUploadSession;
            uploadTasks.push(
              runBrowserYouTubeResumableSequence({
                job: initialJob,
                session: ytSession,
                videoFile,
                thumbnailFile,
                onYouTubeProgress: params.onYouTubeProgress,
                onYouTubeThumbnailWarning: params.onYouTubeThumbnailWarning,
              }).then((job) => ({platform: 'youtube', job}))
            );
          }

          if (json.data.facebookUploadSession && videoFile) {
            const fbSession = json.data.facebookUploadSession;
            uploadTasks.push(
              runBrowserFacebookUploadSequence({
                job: initialJob,
                session: fbSession,
                videoFile,
                thumbnailFile,
                onFacebookProgress: params.onFacebookProgress,
                onFacebookThumbnailWarning: params.onFacebookThumbnailWarning,
              }).then((job) => ({platform: 'facebook', job}))
            );
          }

          if (json.data.instagramUploadSession && videoFile) {
            const igSession = json.data.instagramUploadSession;
            uploadTasks.push(
              runBrowserInstagramUploadSequence({
                job: initialJob,
                session: igSession,
                videoFile,
                thumbnailFile,
                onInstagramProgress: params.onInstagramProgress,
                onInstagramThumbnailWarning: params.onInstagramThumbnailWarning,
              }).then((job) => ({platform: 'instagram', job}))
            );
          }

          if (uploadTasks.length > 0) {
            const completedList = await Promise.all(uploadTasks);
            return mergeConcurrentUploadJobs(initialJob, completedList);
          }

          return initialJob;
        }
      } else {
        throw new Error(
          await parseBackendErrorMessage(
            response,
            'Backend rejected publishing request'
          )
        );
      }
    } catch (error) {
      if (params.mode === 'publish' && error instanceof Error) {
        throw error;
      }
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
    await linkDeviceMediaToJob(params.userId, deviceMediaIds, draftJob.jobId);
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

  await linkDeviceMediaToJob(params.userId, deviceMediaIds, jobId);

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
  platforms: Record<PlatformId, PlatformAccount>,
  options: RetryPublishingJobOptions = {}
): Promise<PublishingJobRecord> {
  const retryableTargets = filterRetryablePlatforms(job, targetPlatforms, {
    allowInFlightOrPending: true,
  });
  if (retryableTargets.length === 0) {
    return job;
  }

  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();

  const shouldUploadYouTube = retryableTargets.includes('youtube');
  const shouldUploadFacebook = retryableTargets.includes('facebook');
  const shouldUploadInstagram = retryableTargets.includes('instagram');
  const {videoFile, thumbnailFile} =
    shouldUploadYouTube || shouldUploadFacebook || shouldUploadInstagram
      ? await resolveLocalUploadFiles({
          userId: job.userId,
          videoFile: options.localVideoFile,
          thumbnailFile: options.localThumbnailFile,
          videoMediaId: job.videoFileReference.deviceMediaId,
          thumbnailMediaId: job.thumbnailReference?.deviceMediaId,
        })
      : {videoFile: null, thumbnailFile: null};

  if (baseUrl && idToken) {
    try {
      const hasCloudStagedVideo = Boolean(job.videoFileReference.r2ObjectKey);
      const useCloudRetryOnly =
        (job.scheduleMode === 'scheduled' || hasCloudStagedVideo) && !videoFile;
      const deferYouTube = Boolean(!useCloudRetryOnly && shouldUploadYouTube && videoFile);
      const deferFacebook = Boolean(!useCloudRetryOnly && shouldUploadFacebook && videoFile);
      const deferInstagram = Boolean(!useCloudRetryOnly && shouldUploadInstagram && videoFile);
      if (deferYouTube) {
        options.onYouTubeProgress?.({
          jobId: job.jobId,
          phase: 'initiating',
          percent: 0,
          bytesUploaded: 0,
          totalBytes: videoFile!.size,
          message: 'Initiating YouTube retry upload session...',
        });
      }
      if (deferFacebook) {
        options.onFacebookProgress?.({
          jobId: job.jobId,
          phase: 'initiating',
          percent: 0,
          bytesUploaded: 0,
          totalBytes: videoFile!.size,
          message: 'Initiating Facebook retry upload session...',
        });
      }
      if (deferInstagram) {
        options.onInstagramProgress?.({
          jobId: job.jobId,
          phase: 'preparing',
          stageLabel: INSTAGRAM_STAGE_LABELS.preparing,
          percent: 0,
          bytesUploaded: 0,
          totalBytes: videoFile!.size,
          message: 'Preparing Video for Instagram Reels...',
        });
      }

      const response = await fetch(`${baseUrl}/api/v1/publishing/jobs/${job.jobId}/retry`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          platforms: retryableTargets,
          deferYouTubeClientUpload: deferYouTube,
          deferFacebookClientUpload: deferFacebook,
          deferInstagramClientUpload: deferInstagram,
        }),
      });
      if (response.ok) {
        const json = (await response.json()) as {
          success: boolean;
          data?: {
            job?: PublishingJobRecord;
            youtubeUploadSession?: YouTubeUploadSessionPayload;
            facebookUploadSession?: FacebookUploadSessionPayload;
            instagramUploadSession?: InstagramUploadSessionPayload;
          };
        };
        if (json.success && json.data?.job) {
          const initialJob = json.data.job;
          if (deferYouTube && !json.data.youtubeUploadSession) {
            const ytStatus = initialJob.platformStatuses.youtube;
            options.onYouTubeProgress?.({
              jobId: initialJob.jobId,
              phase: ytStatus === 'published' || ytStatus === 'scheduled' ? 'completed' : 'failed',
              percent: ytStatus === 'published' || ytStatus === 'scheduled' ? 100 : 0,
              bytesUploaded: ytStatus === 'published' || ytStatus === 'scheduled' ? videoFile!.size : 0,
              totalBytes: videoFile!.size,
              message:
                ytStatus === 'published'
                  ? 'Video published on YouTube.'
                  : ytStatus === 'scheduled'
                    ? 'Video uploaded and scheduled on YouTube.'
                    : initialJob.retryInformation.youtube.lastError ??
                      'YouTube channel is not ready for upload.',
            });
          }

          if (deferFacebook && !json.data.facebookUploadSession) {
            const fbStatus = initialJob.platformStatuses.facebook;
            options.onFacebookProgress?.({
              jobId: initialJob.jobId,
              phase: fbStatus === 'published' || fbStatus === 'scheduled' ? 'completed' : 'failed',
              percent: fbStatus === 'published' || fbStatus === 'scheduled' ? 100 : 0,
              bytesUploaded: fbStatus === 'published' || fbStatus === 'scheduled' ? videoFile!.size : 0,
              totalBytes: videoFile!.size,
              message:
                fbStatus === 'published'
                  ? 'Published to Facebook Page.'
                  : fbStatus === 'scheduled'
                    ? 'Video uploaded and scheduled on Facebook Page.'
                    : initialJob.retryInformation.facebook.lastError ??
                      'Facebook Page is not ready for Video & Reels publishing.',
            });
          }

          if (deferInstagram && !json.data.instagramUploadSession) {
            const igStatus = initialJob.platformStatuses.instagram;
            options.onInstagramProgress?.({
              jobId: initialJob.jobId,
              phase: igStatus === 'published' ? 'completed' : 'failed',
              stageLabel:
                igStatus === 'published'
                  ? INSTAGRAM_STAGE_LABELS.completed
                  : INSTAGRAM_STAGE_LABELS.failed,
              percent: igStatus === 'published' ? 100 : 0,
              bytesUploaded: igStatus === 'published' ? videoFile!.size : 0,
              totalBytes: videoFile!.size,
              message:
                igStatus === 'published'
                  ? 'Published Successfully to Instagram Reels.'
                  : initialJob.retryInformation.instagram.lastError ??
                    'Instagram account is not ready for automatic Reel publishing.',
            });
          }

          const uploadTasks: Array<
            Promise<{platform: PlatformId; job: PublishingJobRecord}>
          > = [];

          if (json.data.youtubeUploadSession && videoFile) {
            const ytSession = json.data.youtubeUploadSession;
            uploadTasks.push(
              runBrowserYouTubeResumableSequence({
                job: initialJob,
                session: ytSession,
                videoFile,
                thumbnailFile,
                onYouTubeProgress: options.onYouTubeProgress,
                onYouTubeThumbnailWarning: options.onYouTubeThumbnailWarning,
              }).then((updated) => ({platform: 'youtube', job: updated}))
            );
          }

          if (json.data.facebookUploadSession && videoFile) {
            const fbSession = json.data.facebookUploadSession;
            uploadTasks.push(
              runBrowserFacebookUploadSequence({
                job: initialJob,
                session: fbSession,
                videoFile,
                thumbnailFile,
                onFacebookProgress: options.onFacebookProgress,
                onFacebookThumbnailWarning: options.onFacebookThumbnailWarning,
              }).then((updated) => ({platform: 'facebook', job: updated}))
            );
          }

          if (json.data.instagramUploadSession && videoFile) {
            const igSession = json.data.instagramUploadSession;
            uploadTasks.push(
              runBrowserInstagramUploadSequence({
                job: initialJob,
                session: igSession,
                videoFile,
                thumbnailFile,
                onInstagramProgress: options.onInstagramProgress,
                onInstagramThumbnailWarning: options.onInstagramThumbnailWarning,
              }).then((updated) => ({platform: 'instagram', job: updated}))
            );
          }

          if (uploadTasks.length > 0) {
            const completedList = await Promise.all(uploadTasks);
            return mergeConcurrentUploadJobs(initialJob, completedList);
          }

          return initialJob;
        }
      } else {
        throw new Error(
          await parseBackendErrorMessage(
            response,
            'Backend rejected publishing retry request'
          )
        );
      }
    } catch (error) {
      if (error instanceof Error) {
        throw error;
      }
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

  for (const platform of retryableTargets) {
    if (
      nextStatuses[platform] === 'published' ||
      nextStatuses[platform] === 'scheduled' ||
      nextStatuses[platform] === 'reminder_pending' ||
      nextStatuses[platform] === 'cancelled' ||
      nextStatuses[platform] === 'not_selected'
    ) {
      continue;
    }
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
  profilePictureUrl?: string | null;
  pageCount?: number;
  connectionStatus:
    | 'connected'
    | 'disconnected'
    | 'expired'
    | 'revoked'
    | 'error'
    | 'integration_pending';
  apiConfigured: boolean;
  requiredScopes: string[];
  grantedScopes?: string[];
  facebookCapabilities?: FacebookCapabilitiesSummary;
  note: string;
}

export interface FacebookPublicPageItem {
  pageId: string;
  pageName: string;
  pictureUrl: string | null;
  link: string | null;
  tasks: string[];
  isSelected: boolean;
}

interface BackendApiErrorPayload {
  success?: boolean;
  error?: {
    code?: string;
    message?: string;
  };
}

async function parseBackendErrorDetails(
  response: Response,
  fallback: string
): Promise<{code?: string; message: string}> {
  try {
    const json = (await response.json()) as BackendApiErrorPayload;
    if (json?.error?.message) {
      return {
        ...(json.error.code ? {code: json.error.code} : {}),
        message: json.error.message,
      };
    }
    if (json?.error?.code) {
      return {
        code: json.error.code,
        message: `${fallback} (HTTP ${response.status})`,
      };
    }
  } catch {
    // Ignore non-JSON error responses
  }
  return {message: `${fallback} (HTTP ${response.status})`};
}

async function parseBackendErrorMessage(
  response: Response,
  fallback: string
): Promise<string> {
  const details = await parseBackendErrorDetails(response, fallback);
  return details.code ? `[${details.code}] ${details.message}` : details.message;
}

export type FetchPlatformConnectionsResult =
  | {ok: true; connections: BackendPlatformConnectionSummary[]}
  | {ok: false; reason: string; statusCode?: number; errorCode?: string};

export async function fetchPlatformConnectionsWithStatusFromBackend(
  explicitIdToken?: string,
  options?: {forceRefresh?: boolean}
): Promise<FetchPlatformConnectionsResult> {
  const baseUrl = getBackendApiBaseUrl();
  if (!baseUrl) {
    return {
      ok: false,
      reason: 'Backend API URL (VITE_BACKEND_API_URL) is not configured.',
    };
  }

  const idToken =
    explicitIdToken ??
    (await getCurrentFirebaseIdToken(Boolean(options?.forceRefresh)));
  if (!idToken) {
    return {
      ok: false,
      reason: 'Firebase authentication session is not ready.',
    };
  }

  try {
    const response = await fetch(`${baseUrl}/api/v1/platforms/connections`, {
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    });
    if (!response.ok) {
      const details = await parseBackendErrorDetails(
        response,
        'Unable to verify connected platforms'
      );
      return {
        ok: false,
        statusCode: response.status,
        ...(details.code ? {errorCode: details.code} : {}),
        reason: details.code
          ? `[${details.code}] ${details.message}`
          : details.message,
      };
    }
    const json = (await response.json()) as {
      success: boolean;
      data?: {connections?: BackendPlatformConnectionSummary[]};
    };
    if (json.success && Array.isArray(json.data?.connections)) {
      return {ok: true, connections: json.data.connections};
    }
    return {
      ok: false,
      reason: 'Backend returned an invalid platform connections payload.',
    };
  } catch (error) {
    return {
      ok: false,
      reason:
        error instanceof Error
          ? error.message
          : 'Network error communicating with backend API.',
    };
  }
}

export async function fetchPlatformConnectionsFromBackend(): Promise<
  BackendPlatformConnectionSummary[] | null
> {
  const result = await fetchPlatformConnectionsWithStatusFromBackend();
  return result.ok ? result.connections : null;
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
      'Please sign in first to connect your Instagram Professional account.'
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
    throw new Error('Please sign in first to disconnect Instagram.');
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

export async function startYouTubeOAuthFromBackend(): Promise<{
  authorizeUrl: string;
  redirectUri: string;
  expiresAt: string;
  scopes: string[];
}> {
  const baseUrl = getBackendApiBaseUrl();
  if (!baseUrl) {
    throw new Error(
      'Backend API URL (VITE_BACKEND_API_URL) is not configured for YouTube OAuth.'
    );
  }

  const idToken = await getCurrentFirebaseIdToken();
  if (!idToken) {
    throw new Error(
      'Please sign in first to connect your YouTube channel.'
    );
  }

  const response = await fetch(`${baseUrl}/api/v1/platforms/youtube/oauth/start`, {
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
        'Failed to start YouTube channel authorization'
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
    throw new Error('Backend did not return a valid YouTube authorization URL.');
  }

  return {
    authorizeUrl: json.data.authorizeUrl,
    redirectUri: json.data.redirectUri ?? '',
    expiresAt: json.data.expiresAt ?? '',
    scopes: Array.isArray(json.data.scopes) ? json.data.scopes : [],
  };
}

export async function disconnectYouTubeFromBackend(): Promise<{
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
    throw new Error('Please sign in first to disconnect YouTube.');
  }

  const response = await fetch(`${baseUrl}/api/v1/platforms/youtube/disconnect`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });

  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(
        response,
        'Failed to disconnect YouTube channel'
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
    throw new Error('Unexpected response while disconnecting YouTube.');
  }

  return {
    disconnected: Boolean(json.data.disconnected),
    connection: json.data.connection,
  };
}

export type FacebookOAuthScopeMode =
  | 'config'
  | 'full'
  | 'publishing'
  | 'discovery';

export interface BackendStatusCapabilities {
  facebookOAuthEnabled: boolean;
  facebookRedirectUri: string | null;
  facebookLoginConfigIdEnabled: boolean;
  facebookConfigIdConflict: boolean;
  facebookCustomScopesConfigured: boolean;
  facebookAuthMode: 'business_config' | 'custom_scopes' | 'scope_fallback';
  effectiveFacebookScopes: string[];
  instagramOAuthEnabled?: boolean;
  instagramRedirectUri?: string | null;
}

export async function fetchBackendStatusCapabilities(): Promise<BackendStatusCapabilities | null> {
  const baseUrl = getBackendApiBaseUrl();
  if (!baseUrl) {
    return null;
  }

  try {
    const response = await fetch(`${baseUrl}/api/v1/status`);
    if (!response.ok) {
      return null;
    }
    const json = (await response.json()) as {
      success?: boolean;
      data?: {
        capabilities?: Partial<BackendStatusCapabilities>;
      };
    };
    const caps = json?.data?.capabilities;
    if (!json.success || !caps) {
      return null;
    }
    return {
      facebookOAuthEnabled: Boolean(caps.facebookOAuthEnabled),
      facebookRedirectUri:
        typeof caps.facebookRedirectUri === 'string'
          ? caps.facebookRedirectUri
          : null,
      facebookLoginConfigIdEnabled: Boolean(caps.facebookLoginConfigIdEnabled),
      facebookConfigIdConflict: Boolean(caps.facebookConfigIdConflict),
      facebookCustomScopesConfigured: Boolean(caps.facebookCustomScopesConfigured),
      facebookAuthMode:
        caps.facebookAuthMode === 'business_config' ||
        caps.facebookAuthMode === 'custom_scopes'
          ? caps.facebookAuthMode
          : 'scope_fallback',
      effectiveFacebookScopes: Array.isArray(caps.effectiveFacebookScopes)
        ? caps.effectiveFacebookScopes
        : [],
      instagramOAuthEnabled: Boolean(caps.instagramOAuthEnabled),
      instagramRedirectUri:
        typeof caps.instagramRedirectUri === 'string'
          ? caps.instagramRedirectUri
          : null,
    };
  } catch {
    return null;
  }
}

export async function startFacebookOAuthFromBackend(
  scopeMode?: FacebookOAuthScopeMode
): Promise<{
  authorizeUrl: string;
  redirectUri: string;
  expiresAt: string;
  scopes: string[];
  usingConfigId: boolean;
  effectiveMode: FacebookOAuthScopeMode;
}> {
  const baseUrl = getBackendApiBaseUrl();
  if (!baseUrl) {
    throw new Error(
      'Backend API URL (VITE_BACKEND_API_URL) is not configured for Facebook Page OAuth.'
    );
  }

  const idToken = await getCurrentFirebaseIdToken();
  if (!idToken) {
    throw new Error(
      'Please sign in first to connect your Facebook Page.'
    );
  }

  const response = await fetch(`${baseUrl}/api/v1/platforms/facebook/oauth/start`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      origin: window.location.origin,
      ...(scopeMode ? {scopeMode} : {}),
    }),
  });

  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(
        response,
        'Failed to start Facebook Page authorization'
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
      usingConfigId?: boolean;
      effectiveMode?: FacebookOAuthScopeMode;
    };
  };

  if (!json.success || !json.data?.authorizeUrl) {
    throw new Error('Backend did not return a valid Facebook authorization URL.');
  }

  return {
    authorizeUrl: json.data.authorizeUrl,
    redirectUri: json.data.redirectUri ?? '',
    expiresAt: json.data.expiresAt ?? '',
    scopes: Array.isArray(json.data.scopes) ? json.data.scopes : [],
    usingConfigId: Boolean(json.data.usingConfigId),
    effectiveMode: json.data.effectiveMode ?? (scopeMode ?? 'full'),
  };
}

export async function fetchFacebookPagesFromBackend(): Promise<{
  connectionStatus: 'connected' | 'disconnected' | 'expired';
  activePageId: string | null;
  pages: FacebookPublicPageItem[];
}> {
  const baseUrl = getBackendApiBaseUrl();
  const idToken = await getCurrentFirebaseIdToken();
  if (!baseUrl || !idToken) {
    return {
      connectionStatus: 'disconnected',
      activePageId: null,
      pages: [],
    };
  }

  const response = await fetch(`${baseUrl}/api/v1/platforms/facebook/pages`, {
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });
  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(response, 'Failed to fetch connected Facebook Pages')
    );
  }

  const json = (await response.json()) as {
    success: boolean;
    data?: {
      connectionStatus?: 'connected' | 'disconnected' | 'expired';
      activePageId?: string | null;
      pages?: FacebookPublicPageItem[];
    };
  };

  return {
    connectionStatus: json.data?.connectionStatus ?? 'disconnected',
    activePageId: json.data?.activePageId ?? null,
    pages: Array.isArray(json.data?.pages) ? json.data.pages : [],
  };
}

export async function selectFacebookPageFromBackend(pageId: string): Promise<{
  connection: BackendPlatformConnectionSummary;
  activePageId: string;
  pages: FacebookPublicPageItem[];
}> {
  const baseUrl = getBackendApiBaseUrl();
  if (!baseUrl) {
    throw new Error('Backend API URL (VITE_BACKEND_API_URL) is not configured.');
  }

  const idToken = await getCurrentFirebaseIdToken();
  if (!idToken) {
    throw new Error('Please sign in first to select a Facebook Page.');
  }

  const response = await fetch(`${baseUrl}/api/v1/platforms/facebook/pages/select`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({pageId}),
  });

  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(response, 'Failed to select Facebook Page')
    );
  }

  const json = (await response.json()) as {
    success: boolean;
    data?: {
      connection?: BackendPlatformConnectionSummary;
      activePageId?: string;
      pages?: FacebookPublicPageItem[];
    };
  };

  if (!json.success || !json.data?.connection) {
    throw new Error('Unexpected response while switching Facebook Page.');
  }

  return {
    connection: json.data.connection,
    activePageId: json.data.activePageId ?? pageId,
    pages: Array.isArray(json.data.pages) ? json.data.pages : [],
  };
}

export interface VerifyFacebookPermissionsResponse {
  connection: BackendPlatformConnectionSummary;
  refreshed: boolean;
  tokenExpired: boolean;
  diagnostics: {
    userPermissionsChecked: boolean;
    userDebugChecked: boolean;
    pageDebugChecked: boolean;
    pageTasksChecked: boolean;
    grantedScopes: string[];
    declinedScopes: string[];
    granularScopes: FacebookGranularScopeEntry[];
    activePageId: string | null;
    activePageName: string | null;
    activePageTasks: string[];
    pageTokenValid: boolean | null;
    pageTokenScopes: string[];
    checkedAt: string;
  };
  pages: FacebookPublicPageItem[];
}

export async function verifyFacebookPermissionsFromBackend(): Promise<VerifyFacebookPermissionsResponse> {
  const baseUrl = getBackendApiBaseUrl();
  if (!baseUrl) {
    throw new Error('Backend API URL (VITE_BACKEND_API_URL) is not configured.');
  }

  const idToken = await getCurrentFirebaseIdToken();
  if (!idToken) {
    throw new Error('Please sign in first to verify Facebook Page permissions.');
  }

  const response = await fetch(
    `${baseUrl}/api/v1/platforms/facebook/permissions/refresh`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
    }
  );

  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(
        response,
        'Failed to verify Facebook Page permissions with Meta'
      )
    );
  }

  const json = (await response.json()) as {
    success: boolean;
    data?: VerifyFacebookPermissionsResponse;
  };

  if (!json.success || !json.data?.connection) {
    throw new Error('Unexpected response while verifying Facebook Page permissions.');
  }

  return json.data;
}

export async function disconnectFacebookFromBackend(): Promise<{
  disconnected: boolean;
  connection: BackendPlatformConnectionSummary;
}> {
  const baseUrl = getBackendApiBaseUrl();
  if (!baseUrl) {
    throw new Error('Backend API URL (VITE_BACKEND_API_URL) is not configured.');
  }

  const idToken = await getCurrentFirebaseIdToken();
  if (!idToken) {
    throw new Error('Please sign in first to disconnect Facebook Page.');
  }

  const response = await fetch(`${baseUrl}/api/v1/platforms/facebook/disconnect`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
  });

  if (!response.ok) {
    throw new Error(
      await parseBackendErrorMessage(
        response,
        'Failed to disconnect Facebook Page'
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
    throw new Error('Unexpected response while disconnecting Facebook Page.');
  }

  return {
    disconnected: Boolean(json.data.disconnected),
    connection: json.data.connection,
  };
}
