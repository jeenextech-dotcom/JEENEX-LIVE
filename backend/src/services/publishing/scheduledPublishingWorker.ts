import crypto from 'node:crypto';
import type {
  FacebookContentPayload,
  InstagramContentPayload,
  PlatformId,
  PlatformPublishOutcome,
  PlatformPublishStatus,
  PlatformScheduleType,
  PublishingJobRecord,
  PublishingSourceType,
  ThumbnailReference,
  VideoFileReference,
  YouTubeContentPayload,
} from '../../types/publishing.js';
import {AppError, NotFoundError, ValidationError} from '../../utils/errors.js';
import {logger} from '../../utils/logger.js';
import {
  deleteEphemeralInstagramMediaForJob,
  markScheduledMediaFailedRetained,
  markScheduledMediaPublishedForDelayedCleanup,
  openEphemeralMediaForDelivery,
  POST_PUBLISH_CLEANUP_DELAY_MS,
  resolveDeliveryUrlForStagedMedia,
  resolveStagedEphemeralMediaForJob,
  type EphemeralInstagramMediaRecord,
} from '../media/ephemeralMediaRelayService.js';
import {
  checkHttpsMediaUrlAccessibility,
  type MediaUrlAccessibilityOptions,
  type MediaUrlAccessibilityResult,
} from '../media/mediaStorageService.js';
import {getConfiguredCloudStorageClient} from '../media/persistentMediaStorage.js';
import {
  publishToFacebook,
  type FacebookPublishInput,
} from '../platforms/facebookPublishingService.js';
import {
  publishToInstagram,
  type InstagramPublishInput,
  type InstagramPublishOptions,
} from '../platforms/instagramPublishingService.js';
import {
  publishYouTubeVideoFromStream,
  type PublishYouTubeFromStreamInput,
} from '../platforms/youtubePublishingService.js';
import {
  validateFacebookPublishing,
  validateInstagramPublishing,
  validateYouTubePublishing,
} from './mediaValidationService.js';
import {
  buildContentLibraryRecord,
  buildImmediatePublishClaim,
  classifyUnifiedScheduleEligibility,
  createInitialRetryInformation,
  DEFAULT_SCHEDULE_LOCK_TTL_MS,
  defaultPublishingStore,
  generateJobId,
  getDueBackendSchedulerPlatforms,
  isPlatformEnabledInJob,
  isScheduleLockActive,
  type ClaimImmediatePublishResult,
  type PublishingStore,
  type ScheduleEligibilityReason,
} from './publishingJobService.js';
import {ALL_PLATFORMS, computeOverallJobStatus} from './publishingStatusService.js';

export const DEFAULT_SCHEDULE_TIMEZONE = 'Asia/Kolkata';
export const MAX_INSTAGRAM_SCHEDULE_RETRIES = 3;
export const MAX_PLATFORM_SCHEDULE_RETRIES = 3;
export const INSTAGRAM_SCHEDULE_LOCK_TTL_MS = DEFAULT_SCHEDULE_LOCK_TTL_MS;
const MIN_SCHEDULE_LEAD_MS = 2 * 60 * 1000;
const RETRY_BACKOFF_MINUTES = [2, 5, 15];

const NON_RETRYABLE_INSTAGRAM_ERROR_CODES = new Set([
  'INSTAGRAM_HTTPS_MEDIA_URL_REQUIRED',
  'INSTAGRAM_MEDIA_URL_EXPIRED',
  'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
  'INSTAGRAM_STAGED_MEDIA_MISSING',
  'INSTAGRAM_TOKEN_DECRYPT_FAILED',
  'INSTAGRAM_VALIDATION_FAILED',
  'INSTAGRAM_OAUTH_TOKEN_EXPIRED',
  'INSTAGRAM_PERMISSION_OR_APP_REVIEW_REQUIRED',
  'INSTAGRAM_PERMISSION_MISSING',
  'INSTAGRAM_ACCOUNT_NOT_CONNECTED',
  'INSTAGRAM_ACCOUNT_ID_MISSING',
  'META_API_NOT_CONFIGURED',
]);

const NON_RETRYABLE_FACEBOOK_ERROR_CODES = new Set([
  'FACEBOOK_STAGED_MEDIA_MISSING',
  'FACEBOOK_TOKEN_DECRYPT_FAILED',
  'FACEBOOK_VALIDATION_FAILED',
  'FACEBOOK_OAUTH_TOKEN_EXPIRED',
  'FACEBOOK_PERMISSION_MISSING',
  'FACEBOOK_PAGES_MANAGE_POSTS_NOT_GRANTED',
  'FACEBOOK_PAGE_NOT_CONNECTED',
  'FACEBOOK_ACCOUNT_NOT_CONNECTED',
  'META_API_NOT_CONFIGURED',
]);

const NON_RETRYABLE_YOUTUBE_ERROR_CODES = new Set([
  'YOUTUBE_STAGED_MEDIA_MISSING',
  'YOUTUBE_VALIDATION_FAILED',
  'YOUTUBE_OAUTH_TOKEN_EXPIRED',
  'YOUTUBE_PERMISSION_DENIED',
  'YOUTUBE_NO_CHANNEL_FOUND',
  'YOUTUBE_QUOTA_EXCEEDED',
  'YOUTUBE_ACCOUNT_NOT_CONNECTED',
  'YOUTUBE_INVALID_MEDIA_SIZE',
]);

const STAGED_URL_REGENERABLE_ERROR_CODES = new Set([
  'INSTAGRAM_MEDIA_URL_EXPIRED',
  'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
]);

export type InstagramPublishAdapter = (
  input: InstagramPublishInput,
  options?: InstagramPublishOptions
) => Promise<PlatformPublishOutcome>;

export type FacebookPublishAdapter = (
  input: FacebookPublishInput,
  options?: {
    fetchFn?: typeof fetch;
    nowMs?: number;
    publishImmediatelyAtDueTime?: boolean;
  }
) => Promise<PlatformPublishOutcome>;

export type YouTubeStreamPublishAdapter = (
  input: PublishYouTubeFromStreamInput,
  options?: {
    fetchFn?: typeof fetch;
    nowMs?: number;
    omitPublishAt?: boolean;
  }
) => Promise<PlatformPublishOutcome>;

export type MediaUrlAccessibilityChecker = (
  rawUrl: string | null | undefined,
  options?: MediaUrlAccessibilityOptions
) => Promise<MediaUrlAccessibilityResult>;

export interface CreateInstagramScheduledJobInput {
  userId: string;
  idempotencyKey?: string;
  sourceType: PublishingSourceType;
  videoFileReference: VideoFileReference;
  thumbnailReference: ThumbnailReference | null;
  youtubeContent: YouTubeContentPayload;
  facebookContent: FacebookContentPayload;
  instagramContent: InstagramContentPayload;
  scheduledAt: string;
  scheduleTimezone?: string;
  instagramScheduleFallback?: 'auto' | 'reminder';
}

export interface UpdateScheduledJobInput {
  scheduledAt?: string;
  scheduleTimezone?: string;
  temporaryMediaUrl?: string | null;
  instagramScheduleFallback?: 'auto' | 'reminder';
  instagramContent?: Partial<
    Pick<InstagramContentPayload, 'caption' | 'hashtags' | 'shareToFeed' | 'coverImageName'>
  >;
}

export interface ScheduledWorkerOptions {
  store?: PublishingStore;
  instagramAdapter?: InstagramPublishAdapter;
  facebookAdapter?: FacebookPublishAdapter;
  youtubeStreamAdapter?: YouTubeStreamPublishAdapter;
  verifyMediaUrlAccessibility?: MediaUrlAccessibilityChecker;
  userId?: string;
  nowMs?: number;
  nowIso?: string;
  limit?: number;
  lockTtlMs?: number;
  publicRelayOrigin?: string | null;
  mediaRelayRoutePrefix?: string;
  allowInsecureRelayForTest?: boolean;
  fetchFn?: typeof fetch;
  ephemeralStorageDir?: string;
  presignedUrlTtlSeconds?: number;
}

export interface ScheduledTickJobOutcome {
  jobId: string;
  userId: string;
  action: 'published' | 'integration_pending' | 'retried' | 'failed' | 'skipped_locked';
  status: PlatformPublishStatus;
  postId: string | null;
  publishedUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface ScheduledTickSummary {
  executedAt: string;
  scanned: number;
  processed: number;
  published: number;
  integrationPending: number;
  retried: number;
  failed: number;
  skippedLocked: number;
  outcomes: ScheduledTickJobOutcome[];
}

export interface CompactTickErrorSummaryEntry {
  errorCode: string;
  count: number;
  message: string;
}

export interface CompactScheduledTickResponse {
  executedAt: string;
  scanned: number;
  processed: number;
  published: number;
  integrationPending: number;
  retried: number;
  failed: number;
  skippedLocked: number;
  errorSummary: CompactTickErrorSummaryEntry[];
}

const MAX_ERROR_SUMMARY_ITEMS = 5;
const MAX_COMPACT_ERROR_MESSAGE_LEN = 120;

function sanitizeCompactErrorText(raw: string): string {
  return raw
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(
      /\b([a-z0-9_]*(?:token|secret|password|api_key|apikey|signature))\s*([=:])\s*([^\s&,;"']+)/gi,
      '$1$2[REDACTED]'
    )
    .replace(/\b(postgres(?:ql)?):\/\/([^:\s/]+):([^@\s]+)@/gi, '$1://[REDACTED]:[REDACTED]@');
}

function truncateCompactMessage(raw: string | null | undefined): string {
  const collapsed = sanitizeCompactErrorText(raw ?? 'Scheduled job encountered an error.')
    .replace(/\s+/g, ' ')
    .trim();
  if (collapsed.length <= MAX_COMPACT_ERROR_MESSAGE_LEN) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_COMPACT_ERROR_MESSAGE_LEN - 3)}...`;
}

export function formatCompactTickResponse(
  summary: ScheduledTickSummary
): CompactScheduledTickResponse {
  const errorMap = new Map<string, CompactTickErrorSummaryEntry>();

  for (const outcome of summary.outcomes) {
    if (
      outcome.action !== 'failed' &&
      outcome.action !== 'retried' &&
      outcome.action !== 'integration_pending'
    ) {
      continue;
    }
    const code = outcome.errorCode || 'SCHEDULER_JOB_ERROR';
    const existing = errorMap.get(code);
    if (existing) {
      existing.count += 1;
    } else if (errorMap.size < MAX_ERROR_SUMMARY_ITEMS) {
      errorMap.set(code, {
        errorCode: code,
        count: 1,
        message: truncateCompactMessage(outcome.errorMessage),
      });
    }
  }

  return {
    executedAt: summary.executedAt,
    scanned: summary.scanned,
    processed: summary.processed,
    published: summary.published,
    integrationPending: summary.integrationPending,
    retried: summary.retried,
    failed: summary.failed,
    skippedLocked: summary.skippedLocked,
    errorSummary: Array.from(errorMap.values()),
  };
}

function assertValidTimezone(timeZone: string): string {
  const trimmed = timeZone.trim() || DEFAULT_SCHEDULE_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', {timeZone: trimmed});
    return trimmed;
  } catch {
    throw new ValidationError(`Unsupported IANA time zone: ${timeZone}`);
  }
}

function assertFutureScheduledIso(rawIso: string, nowMs: number): string {
  const parsedMs = Date.parse(rawIso);
  if (Number.isNaN(parsedMs)) {
    throw new ValidationError('scheduledAt must be a valid ISO-8601 UTC date-time string.');
  }
  if (parsedMs <= nowMs) {
    throw new ValidationError('Scheduled date and time must be in the future.');
  }
  if (parsedMs - nowMs < MIN_SCHEDULE_LEAD_MS) {
    throw new ValidationError(
      'Scheduled publish time must be at least 2 minutes in the future.'
    );
  }
  return new Date(parsedMs).toISOString();
}

function validateInstagramReelMetadata(
  sourceType: PublishingSourceType,
  video: VideoFileReference,
  content: InstagramContentPayload,
  requireUrl: boolean
): void {
  const check = validateInstagramPublishing(sourceType, video, content);
  const filteredErrors = requireUrl
    ? check.errors
    : check.errors.filter(
        (err) => !err.includes('Instagram Graph API requires a public HTTPS temporary media URL')
      );

  if (filteredErrors.length > 0) {
    throw new ValidationError(filteredErrors.join(' '), {
      platform: 'instagram',
      errors: filteredErrors,
    });
  }
}

function buildReminderNote(): string {
  return 'Saved as a Scheduled Reminder. To publish automatically on Instagram, leave Auto Publish enabled with your selected video so JEENEX LIVE stages it to server storage.';
}

function defaultScheduleTypes(
  job: Pick<PublishingJobRecord, 'youtubeContent' | 'facebookContent' | 'instagramContent'>,
  instagramType: PlatformScheduleType
): Record<'youtube' | 'facebook' | 'instagram', PlatformScheduleType> {
  return {
    youtube: job.youtubeContent.enabled ? 'backend_scheduler' : 'none',
    facebook: job.facebookContent.enabled ? 'backend_scheduler' : 'none',
    instagram: job.instagramContent.enabled ? instagramType : 'none',
  };
}

export async function createUnifiedScheduledJob(
  input: CreateInstagramScheduledJobInput,
  options: ScheduledWorkerOptions = {}
): Promise<PublishingJobRecord> {
  const store = options.store ?? defaultPublishingStore;
  const verifyMediaUrlAccessibility =
    options.verifyMediaUrlAccessibility ?? checkHttpsMediaUrlAccessibility;
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = options.nowIso ?? new Date(nowMs).toISOString();

  if (input.idempotencyKey) {
    const existing = await store.findJobByIdempotencyKey(
      input.userId,
      input.idempotencyKey
    );
    if (existing) {
      return existing;
    }
  }

  const enabledPlatforms = ALL_PLATFORMS.filter((p) => {
    if (p === 'youtube') return Boolean(input.youtubeContent.enabled);
    if (p === 'facebook') return Boolean(input.facebookContent.enabled);
    return Boolean(input.instagramContent.enabled);
  });

  if (enabledPlatforms.length === 0) {
    throw new ValidationError(
      'Select at least one platform (YouTube, Facebook, or Instagram) to schedule.'
    );
  }

  const normalizedScheduledAt = assertFutureScheduledIso(input.scheduledAt, nowMs);
  const normalizedTimezone = assertValidTimezone(
    input.scheduleTimezone ?? DEFAULT_SCHEDULE_TIMEZONE
  );

  const sanitizedVideoRef: VideoFileReference = {...input.videoFileReference};
  const sanitizedThumbRef: ThumbnailReference | null = input.thumbnailReference
    ? {...input.thumbnailReference}
    : null;

  const fallbackPreference = input.instagramScheduleFallback ?? 'auto';
  const rawMediaUrl = sanitizedVideoRef.temporaryMediaUrl?.trim() ?? '';
  const hasLocalDeviceReference =
    sanitizedVideoRef.storageProvider === 'local_device_reference' &&
    Boolean(sanitizedVideoRef.deviceMediaId?.trim());
  const hasR2ObjectKey = Boolean(sanitizedVideoRef.r2ObjectKey?.trim());

  // Validate only enabled platforms; defer future native publishAt rules for YT/FB
  // because the unified backend scheduler executes them at normalizedScheduledAt.
  const validationErrors: string[] = [];
  if (input.youtubeContent.enabled) {
    const ytCheck = validateYouTubePublishing(
      input.sourceType,
      sanitizedVideoRef,
      {...input.youtubeContent, publishAt: null}
    );
    if (!ytCheck.valid) validationErrors.push(...ytCheck.errors);
  }
  if (input.facebookContent.enabled) {
    const fbCheck = validateFacebookPublishing(
      input.sourceType,
      sanitizedVideoRef,
      {...input.facebookContent, publishAt: null}
    );
    if (!fbCheck.valid) validationErrors.push(...fbCheck.errors);
  }
  if (input.instagramContent.enabled) {
    const igCheck = validateInstagramPublishing(
      input.sourceType,
      sanitizedVideoRef,
      input.instagramContent
    );
    const filtered = rawMediaUrl
      ? igCheck.errors
      : igCheck.errors.filter(
          (err) => !err.includes('Instagram Graph API requires a public HTTPS temporary media URL')
        );
    if (filtered.length > 0) validationErrors.push(...filtered);
  }
  if (validationErrors.length > 0) {
    throw new ValidationError(validationErrors.join(' '), {
      errors: validationErrors,
    });
  }

  let finalVideoRef: VideoFileReference = {...sanitizedVideoRef};
  let igScheduleType: PlatformScheduleType = 'backend_scheduler';
  let igFallback: 'auto' | 'reminder' = 'auto';
  let igReminderNote: string | null = null;
  let mediaSourceTag = 'cloudflare_r2_scheduled';

  if (!rawMediaUrl) {
    if (
      input.instagramContent.enabled &&
      enabledPlatforms.length === 1 &&
      fallbackPreference === 'reminder'
    ) {
      igScheduleType = 'manual_reminder';
      igFallback = 'reminder';
      igReminderNote = buildReminderNote();
      finalVideoRef = {...sanitizedVideoRef, temporaryMediaUrl: null};
      mediaSourceTag = 'manual_reminder';
    } else if (!hasLocalDeviceReference && !hasR2ObjectKey) {
      throw new AppError(
        'Automatic scheduling requires a selected video file to upload to cloud storage. Please select a video file and try again.',
        {
          statusCode: 400,
          code: 'INSTAGRAM_HTTPS_MEDIA_URL_REQUIRED',
          details: {
            requiresHttpsMediaUrl: true,
            recommendedFallback: 'reminder',
          },
          expose: true,
        }
      );
    } else {
      finalVideoRef = {...sanitizedVideoRef, temporaryMediaUrl: null};
      mediaSourceTag = hasR2ObjectKey ? 'cloudflare_r2_scheduled' : 'ephemeral_relay_device_video';
    }
  } else {
    const urlCheck = await verifyMediaUrlAccessibility(rawMediaUrl, {
      scheduledAtIso: normalizedScheduledAt,
      nowMs,
    });
    if (!urlCheck.accessible || !urlCheck.normalizedUrl) {
      throw new AppError(
        `${urlCheck.reason ?? 'HTTPS media URL is not accessible.'} Automatic scheduling requires a publicly accessible, non-expiring HTTPS video URL.`,
        {
          statusCode: 400,
          code: urlCheck.errorCode ?? 'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
          details: {
            statusCode: urlCheck.statusCode,
            contentType: urlCheck.contentType,
            expiresAtIso: urlCheck.expiresAtIso,
            recommendedFallback: 'reminder',
          },
          expose: true,
        }
      );
    }
    finalVideoRef = {
      ...sanitizedVideoRef,
      storageProvider:
        sanitizedVideoRef.storageProvider === 'local_device_reference'
          ? 'external_url'
          : sanitizedVideoRef.storageProvider,
      temporaryMediaUrl: urlCheck.normalizedUrl,
    };
    mediaSourceTag = 'external_https_url';
  }

  const platformStatuses: PublishingJobRecord['platformStatuses'] = {
    youtube: input.youtubeContent.enabled ? 'scheduled' : 'not_selected',
    facebook: input.facebookContent.enabled ? 'scheduled' : 'not_selected',
    instagram: input.instagramContent.enabled
      ? igScheduleType === 'manual_reminder'
        ? 'reminder_pending'
        : 'scheduled'
      : 'not_selected',
  };

  const job: PublishingJobRecord = {
    jobId: generateJobId(),
    userId: input.userId,
    ...(input.idempotencyKey ? {idempotencyKey: input.idempotencyKey} : {}),
    sourceType: input.sourceType,
    videoFileReference: finalVideoRef,
    thumbnailReference: sanitizedThumbRef,
    youtubeContent: {
      ...input.youtubeContent,
      publishAt: input.youtubeContent.enabled ? normalizedScheduledAt : input.youtubeContent.publishAt,
    },
    facebookContent: {
      ...input.facebookContent,
      publishAt: input.facebookContent.enabled ? normalizedScheduledAt : input.facebookContent.publishAt,
    },
    instagramContent: input.instagramContent,
    platformStatuses,
    platformPostIds: {youtube: null, facebook: null, instagram: null},
    publishedUrls: {youtube: null, facebook: null, instagram: null},
    retryInformation: createInitialRetryInformation(),
    overallStatus: computeOverallJobStatus(platformStatuses),
    scheduleMode: 'scheduled',
    scheduledAt: normalizedScheduledAt,
    scheduleTimezone: normalizedTimezone,
    platformScheduleTypes: defaultScheduleTypes(input, igScheduleType),
    instagramScheduleFallback: igFallback,
    instagramReminderNote: igReminderNote,
    cancelledAt: null,
    executionLockId: null,
    lockedAt: null,
    retryAfterAt: null,
    retryCount: 0,
    platformRetryAfterAt: {},
    platformRetryCounts: {},
    createdAt: nowIso,
    updatedAt: nowIso,
    completedAt: null,
  };

  await store.saveJob(job);
  await store.upsertContentLibrary(buildContentLibraryRecord(job));
  await store.appendAuditLog(
    job.userId,
    enabledPlatforms.length === 1 && enabledPlatforms[0] === 'instagram'
      ? igScheduleType === 'manual_reminder'
        ? 'INSTAGRAM_SCHEDULE_REMINDER_CREATED'
        : 'INSTAGRAM_SCHEDULED_JOB_CREATED'
      : 'UNIFIED_SCHEDULED_JOB_CREATED',
    {
      jobId: job.jobId,
      enabledPlatforms,
      scheduledAt: normalizedScheduledAt,
      scheduleTimezone: normalizedTimezone,
      mediaSource: mediaSourceTag,
    }
  );

  return job;
}

export async function createInstagramScheduledJob(
  input: CreateInstagramScheduledJobInput,
  options: ScheduledWorkerOptions = {}
): Promise<PublishingJobRecord> {
  const store = options.store ?? defaultPublishingStore;
  const verifyMediaUrlAccessibility =
    options.verifyMediaUrlAccessibility ?? checkHttpsMediaUrlAccessibility;
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = options.nowIso ?? new Date(nowMs).toISOString();

  if (input.idempotencyKey) {
    const existing = await store.findJobByIdempotencyKey(
      input.userId,
      input.idempotencyKey
    );
    if (existing) {
      return existing;
    }
  }

  if (!input.instagramContent.enabled) {
    throw new ValidationError(
      'Instagram must be enabled for Instagram scheduled publishing.'
    );
  }

  // Keep YouTube and Facebook native scheduling paths separate and untouched.
  if (input.youtubeContent.enabled || input.facebookContent.enabled) {
    throw new AppError(
      'Instagram scheduled worker endpoint schedules Instagram Reels independently and does not modify YouTube or Facebook native scheduling.',
      {
        statusCode: 400,
        code: 'INSTAGRAM_ONLY_SCHEDULER_SCOPE',
        expose: true,
      }
    );
  }

  const normalizedScheduledAt = assertFutureScheduledIso(input.scheduledAt, nowMs);
  const normalizedTimezone = assertValidTimezone(
    input.scheduleTimezone ?? DEFAULT_SCHEDULE_TIMEZONE
  );

  const sanitizedVideoRef: VideoFileReference = {...input.videoFileReference};
  const sanitizedThumbRef: ThumbnailReference | null = input.thumbnailReference
    ? {...input.thumbnailReference}
    : null;

  const fallbackPreference = input.instagramScheduleFallback ?? 'auto';
  const rawMediaUrl = sanitizedVideoRef.temporaryMediaUrl?.trim() ?? '';
  const hasLocalDeviceReference =
    sanitizedVideoRef.storageProvider === 'local_device_reference' &&
    Boolean(sanitizedVideoRef.deviceMediaId?.trim());

  if (!rawMediaUrl) {
    if (fallbackPreference === 'reminder') {
      validateInstagramReelMetadata(
        input.sourceType,
        sanitizedVideoRef,
        input.instagramContent,
        false
      );

      const platformStatuses: PublishingJobRecord['platformStatuses'] = {
        youtube: 'not_selected',
        facebook: 'not_selected',
        instagram: 'reminder_pending',
      };
      const finalReminderVideoRef: VideoFileReference = {
        ...sanitizedVideoRef,
        temporaryMediaUrl: null,
      };

      const reminderJob: PublishingJobRecord = {
        jobId: generateJobId(),
        userId: input.userId,
        ...(input.idempotencyKey ? {idempotencyKey: input.idempotencyKey} : {}),
        sourceType: input.sourceType,
        videoFileReference: finalReminderVideoRef,
        thumbnailReference: sanitizedThumbRef,
        youtubeContent: input.youtubeContent,
        facebookContent: input.facebookContent,
        instagramContent: input.instagramContent,
        platformStatuses,
        platformPostIds: {youtube: null, facebook: null, instagram: null},
        publishedUrls: {youtube: null, facebook: null, instagram: null},
        retryInformation: createInitialRetryInformation(),
        overallStatus: computeOverallJobStatus(platformStatuses),
        scheduleMode: 'scheduled',
        scheduledAt: normalizedScheduledAt,
        scheduleTimezone: normalizedTimezone,
        platformScheduleTypes: defaultScheduleTypes(input, 'manual_reminder'),
        instagramScheduleFallback: 'reminder',
        instagramReminderNote: buildReminderNote(),
        cancelledAt: null,
        executionLockId: null,
        lockedAt: null,
        retryAfterAt: null,
        retryCount: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
        completedAt: null,
      };

      await store.saveJob(reminderJob);
      await store.upsertContentLibrary(buildContentLibraryRecord(reminderJob));
      await store.appendAuditLog(reminderJob.userId, 'INSTAGRAM_SCHEDULE_REMINDER_CREATED', {
        jobId: reminderJob.jobId,
        scheduledAt: normalizedScheduledAt,
        scheduleTimezone: normalizedTimezone,
      });

      return reminderJob;
    }

    if (!hasLocalDeviceReference) {
      throw new AppError(
        'Automatic Instagram scheduling requires a selected device video or an accessible direct HTTPS video URL. Provide an HTTPS video URL or select Scheduled Reminder mode instead.',
        {
          statusCode: 400,
          code: 'INSTAGRAM_HTTPS_MEDIA_URL_REQUIRED',
          details: {
            requiresHttpsMediaUrl: true,
            recommendedFallback: 'reminder',
          },
          expose: true,
        }
      );
    }

    validateInstagramReelMetadata(
      input.sourceType,
      sanitizedVideoRef,
      input.instagramContent,
      false
    );

    const platformStatuses: PublishingJobRecord['platformStatuses'] = {
      youtube: 'not_selected',
      facebook: 'not_selected',
      instagram: 'scheduled',
    };
    const localScheduledVideoRef: VideoFileReference = {
      ...sanitizedVideoRef,
      temporaryMediaUrl: null,
    };

    const localScheduledJob: PublishingJobRecord = {
      jobId: generateJobId(),
      userId: input.userId,
      ...(input.idempotencyKey ? {idempotencyKey: input.idempotencyKey} : {}),
      sourceType: input.sourceType,
      videoFileReference: localScheduledVideoRef,
      thumbnailReference: sanitizedThumbRef,
      youtubeContent: input.youtubeContent,
      facebookContent: input.facebookContent,
      instagramContent: input.instagramContent,
      platformStatuses,
      platformPostIds: {youtube: null, facebook: null, instagram: null},
      publishedUrls: {youtube: null, facebook: null, instagram: null},
      retryInformation: createInitialRetryInformation(),
      overallStatus: computeOverallJobStatus(platformStatuses),
      scheduleMode: 'scheduled',
      scheduledAt: normalizedScheduledAt,
      scheduleTimezone: normalizedTimezone,
      platformScheduleTypes: defaultScheduleTypes(input, 'backend_scheduler'),
      instagramScheduleFallback: 'auto',
      instagramReminderNote: null,
      cancelledAt: null,
      executionLockId: null,
      lockedAt: null,
      retryAfterAt: null,
      retryCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
    };

    await store.saveJob(localScheduledJob);
    await store.upsertContentLibrary(buildContentLibraryRecord(localScheduledJob));
    await store.appendAuditLog(localScheduledJob.userId, 'INSTAGRAM_SCHEDULED_JOB_CREATED', {
      jobId: localScheduledJob.jobId,
      scheduledAt: normalizedScheduledAt,
      scheduleTimezone: normalizedTimezone,
      mediaSource: 'ephemeral_relay_device_video',
    });

    return localScheduledJob;
  }

  validateInstagramReelMetadata(
    input.sourceType,
    sanitizedVideoRef,
    input.instagramContent,
    true
  );

  const urlCheck = await verifyMediaUrlAccessibility(rawMediaUrl, {
    scheduledAtIso: normalizedScheduledAt,
    nowMs,
  });

  if (!urlCheck.accessible || !urlCheck.normalizedUrl) {
    throw new AppError(
      `${urlCheck.reason ?? 'HTTPS media URL is not accessible.'} Automatic Instagram scheduling requires a publicly accessible, non-expiring HTTPS video URL (or switch to Scheduled Reminder mode).`,
      {
        statusCode: 400,
        code: urlCheck.errorCode ?? 'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
        details: {
          statusCode: urlCheck.statusCode,
          contentType: urlCheck.contentType,
          expiresAtIso: urlCheck.expiresAtIso,
          recommendedFallback: 'reminder',
        },
        expose: true,
      }
    );
  }

  const platformStatuses: PublishingJobRecord['platformStatuses'] = {
    youtube: 'not_selected',
    facebook: 'not_selected',
    instagram: 'scheduled',
  };

  const finalVideoRef: VideoFileReference = {
    ...sanitizedVideoRef,
    storageProvider:
      sanitizedVideoRef.storageProvider === 'local_device_reference'
        ? 'external_url'
        : sanitizedVideoRef.storageProvider,
    temporaryMediaUrl: urlCheck.normalizedUrl,
  };

  const job: PublishingJobRecord = {
    jobId: generateJobId(),
    userId: input.userId,
    ...(input.idempotencyKey ? {idempotencyKey: input.idempotencyKey} : {}),
    sourceType: input.sourceType,
    videoFileReference: finalVideoRef,
    thumbnailReference: sanitizedThumbRef,
    youtubeContent: input.youtubeContent,
    facebookContent: input.facebookContent,
    instagramContent: input.instagramContent,
    platformStatuses,
    platformPostIds: {youtube: null, facebook: null, instagram: null},
    publishedUrls: {youtube: null, facebook: null, instagram: null},
    retryInformation: createInitialRetryInformation(),
    overallStatus: computeOverallJobStatus(platformStatuses),
    scheduleMode: 'scheduled',
    scheduledAt: normalizedScheduledAt,
    scheduleTimezone: normalizedTimezone,
    platformScheduleTypes: defaultScheduleTypes(input, 'backend_scheduler'),
    instagramScheduleFallback: 'auto',
    instagramReminderNote: null,
    cancelledAt: null,
    executionLockId: null,
    lockedAt: null,
    retryAfterAt: null,
    retryCount: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
    completedAt: null,
  };

  await store.saveJob(job);
  await store.upsertContentLibrary(buildContentLibraryRecord(job));
  await store.appendAuditLog(job.userId, 'INSTAGRAM_SCHEDULED_JOB_CREATED', {
    jobId: job.jobId,
    scheduledAt: normalizedScheduledAt,
    scheduleTimezone: normalizedTimezone,
  });

  return job;
}

export async function updateOrRescheduleScheduledJob(
  jobId: string,
  userId: string,
  patch: UpdateScheduledJobInput,
  options: ScheduledWorkerOptions = {}
): Promise<PublishingJobRecord> {
  const store = options.store ?? defaultPublishingStore;
  const verifyMediaUrlAccessibility =
    options.verifyMediaUrlAccessibility ?? checkHttpsMediaUrlAccessibility;
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = options.nowIso ?? new Date(nowMs).toISOString();

  const existing = await store.getJobById(jobId);
  if (!existing || existing.userId !== userId) {
    throw new NotFoundError('Scheduled publishing job was not found.');
  }

  if (
    existing.overallStatus === 'published' ||
    existing.platformStatuses.instagram === 'published'
  ) {
    throw new AppError('Published jobs cannot be edited or rescheduled.', {
      statusCode: 409,
      code: 'JOB_ALREADY_PUBLISHED',
      expose: true,
    });
  }

  if (existing.overallStatus === 'cancelled' || existing.cancelledAt) {
    throw new AppError('Cancelled jobs cannot be edited or rescheduled.', {
      statusCode: 409,
      code: 'JOB_ALREADY_CANCELLED',
      expose: true,
    });
  }

  const lockTtlMs = options.lockTtlMs ?? INSTAGRAM_SCHEDULE_LOCK_TTL_MS;
  if (isScheduleLockActive(existing, nowMs, lockTtlMs) && existing.overallStatus === 'publishing') {
    throw new AppError('This job is currently publishing and cannot be edited right now.', {
      statusCode: 409,
      code: 'JOB_CURRENTLY_PUBLISHING',
      expose: true,
    });
  }

  const hasAnyEnabled = ALL_PLATFORMS.some((p) => isPlatformEnabledInJob(existing, p));
  if (!hasAnyEnabled) {
    throw new AppError('Scheduled job has no enabled platforms.', {
      statusCode: 400,
      code: 'INSTAGRAM_NOT_ENABLED_ON_JOB',
      expose: true,
    });
  }

  const nextScheduledAt = patch.scheduledAt
    ? assertFutureScheduledIso(patch.scheduledAt, nowMs)
    : existing.scheduledAt
      ? assertFutureScheduledIso(existing.scheduledAt, nowMs)
      : (() => {
          throw new ValidationError('scheduledAt is required when rescheduling a job.');
        })();

  const nextTimezone = assertValidTimezone(
    patch.scheduleTimezone ?? existing.scheduleTimezone ?? DEFAULT_SCHEDULE_TIMEZONE
  );

  const nextInstagramContent: InstagramContentPayload = {
    ...existing.instagramContent,
    ...(patch.instagramContent ?? {}),
  };

  const nextUrlRaw =
    patch.temporaryMediaUrl !== undefined
      ? patch.temporaryMediaUrl?.trim() || null
      : existing.videoFileReference.temporaryMediaUrl?.trim() || null;

  const fallbackMode =
    patch.instagramScheduleFallback ??
    (nextUrlRaw ? 'auto' : existing.instagramScheduleFallback ?? 'auto');

  let nextVideoRef: VideoFileReference = {...existing.videoFileReference};
  let nextIgStatus: PlatformPublishStatus;
  let nextIgScheduleType: PlatformScheduleType;
  let nextReminderNote: string | null = null;
  const hasLocalDeviceRef =
    nextVideoRef.storageProvider === 'local_device_reference' &&
    Boolean(nextVideoRef.deviceMediaId?.trim());

  if (!nextUrlRaw) {
    if (fallbackMode === 'reminder') {
      validateInstagramReelMetadata(
        existing.sourceType,
        nextVideoRef,
        nextInstagramContent,
        false
      );
      nextVideoRef.temporaryMediaUrl = null;
      nextIgStatus = 'reminder_pending';
      nextIgScheduleType = 'manual_reminder';
      nextReminderNote = buildReminderNote();
    } else if (hasLocalDeviceRef) {
      validateInstagramReelMetadata(
        existing.sourceType,
        nextVideoRef,
        nextInstagramContent,
        false
      );
      nextVideoRef.temporaryMediaUrl = null;
      nextIgStatus = 'scheduled';
      nextIgScheduleType = 'backend_scheduler';
    } else {
      throw new AppError(
        'Automatic Instagram scheduling requires an accessible direct HTTPS video URL or a local device video reference. Provide an HTTPS video URL or choose Scheduled Reminder mode.',
        {
          statusCode: 400,
          code: 'INSTAGRAM_HTTPS_MEDIA_URL_REQUIRED',
          details: {recommendedFallback: 'reminder'},
          expose: true,
        }
      );
    }
  } else {
    nextVideoRef.temporaryMediaUrl = nextUrlRaw;
    validateInstagramReelMetadata(
      existing.sourceType,
      nextVideoRef,
      nextInstagramContent,
      true
    );
    const urlCheck = await verifyMediaUrlAccessibility(nextUrlRaw, {
      scheduledAtIso: nextScheduledAt,
      nowMs,
    });
    if (!urlCheck.accessible || !urlCheck.normalizedUrl) {
      throw new AppError(
        urlCheck.reason ?? 'Provided HTTPS video URL is not accessible.',
        {
          statusCode: 400,
          code: urlCheck.errorCode ?? 'INSTAGRAM_MEDIA_URL_INACCESSIBLE',
          details: {
            statusCode: urlCheck.statusCode,
            contentType: urlCheck.contentType,
            expiresAtIso: urlCheck.expiresAtIso,
            recommendedFallback: 'reminder',
          },
          expose: true,
        }
      );
    }
    nextVideoRef.temporaryMediaUrl = urlCheck.normalizedUrl;
    nextIgStatus = 'scheduled';
    nextIgScheduleType = 'backend_scheduler';
  }

  const nextPlatformStatuses = {
    ...existing.platformStatuses,
    instagram: nextIgStatus,
  };

  const updated: PublishingJobRecord = {
    ...existing,
    videoFileReference: nextVideoRef,
    instagramContent: nextInstagramContent,
    platformStatuses: nextPlatformStatuses,
    overallStatus: computeOverallJobStatus(nextPlatformStatuses),
    scheduleMode: 'scheduled',
    scheduledAt: nextScheduledAt,
    scheduleTimezone: nextTimezone,
    platformScheduleTypes: {
      ...(existing.platformScheduleTypes ?? {
        youtube: 'none',
        facebook: 'none',
        instagram: nextIgScheduleType,
      }),
      instagram: nextIgScheduleType,
    },
    instagramScheduleFallback: fallbackMode,
    instagramReminderNote: nextReminderNote,
    retryInformation: {
      ...existing.retryInformation,
      instagram: {
        ...existing.retryInformation.instagram,
        lastError: null,
        lastErrorCode: null,
      },
    },
    executionLockId: null,
    lockedAt: null,
    retryAfterAt: null,
    retryCount: 0,
    updatedAt: nowIso,
  };

  await store.saveJob(updated);
  await store.upsertContentLibrary(buildContentLibraryRecord(updated));
  await store.appendAuditLog(userId, 'INSTAGRAM_SCHEDULE_UPDATED', {
    jobId: updated.jobId,
    scheduledAt: updated.scheduledAt,
    scheduleTimezone: updated.scheduleTimezone,
    overallStatus: updated.overallStatus,
  });

  return updated;
}

export async function cancelScheduledPublishingJob(
  jobId: string,
  userId: string,
  options: ScheduledWorkerOptions = {}
): Promise<PublishingJobRecord> {
  const store = options.store ?? defaultPublishingStore;
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = options.nowIso ?? new Date(nowMs).toISOString();

  const existing = await store.getJobById(jobId);
  if (!existing || existing.userId !== userId) {
    throw new NotFoundError('Scheduled publishing job was not found.');
  }

  if (existing.overallStatus === 'published') {
    throw new AppError('Already published jobs cannot be cancelled.', {
      statusCode: 409,
      code: 'JOB_ALREADY_PUBLISHED',
      expose: true,
    });
  }

  if (existing.overallStatus === 'cancelled' || existing.cancelledAt) {
    return existing;
  }

  const lockTtlMs = options.lockTtlMs ?? INSTAGRAM_SCHEDULE_LOCK_TTL_MS;
  if (isScheduleLockActive(existing, nowMs, lockTtlMs) && existing.overallStatus === 'publishing') {
    throw new AppError('This job is actively publishing right now and cannot be cancelled mid-upload.', {
      statusCode: 409,
      code: 'JOB_CURRENTLY_PUBLISHING',
      expose: true,
    });
  }

  const nextStatuses = {...existing.platformStatuses};
  for (const platform of ['youtube', 'facebook', 'instagram'] as const) {
    if (
      nextStatuses[platform] !== 'not_selected' &&
      nextStatuses[platform] !== 'published'
    ) {
      nextStatuses[platform] = 'cancelled';
    }
  }

  const cancelled: PublishingJobRecord = {
    ...existing,
    platformStatuses: nextStatuses,
    overallStatus: computeOverallJobStatus(nextStatuses),
    cancelledAt: nowIso,
    executionLockId: null,
    lockedAt: null,
    retryAfterAt: null,
    updatedAt: nowIso,
  };

  await store.saveJob(cancelled);
  await store.upsertContentLibrary(buildContentLibraryRecord(cancelled));
  await deleteEphemeralInstagramMediaForJob(
    userId,
    cancelled.jobId,
    undefined,
    options.ephemeralStorageDir
  );
  await store.appendAuditLog(userId, 'INSTAGRAM_SCHEDULE_CANCELLED', {
    jobId: cancelled.jobId,
    cancelledAt: nowIso,
  });

  return cancelled;
}

async function persistJobTransition(
  store: PublishingStore,
  job: PublishingJobRecord,
  auditAction: string,
  auditMetadata: Record<string, unknown>,
  isPublishedTransition = false
): Promise<boolean> {
  let saved = false;
  const maxAttempts = isPublishedTransition ? 2 : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await store.saveJob(job);
      saved = true;
      break;
    } catch (error) {
      logger.error('Failed saving Instagram scheduled job state transition', {
        jobId: job.jobId,
        auditAction,
        attempt,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (!saved) {
    return false;
  }

  try {
    await store.upsertContentLibrary(buildContentLibraryRecord(job));
  } catch (error) {
    logger.warn('Failed updating content_library after Instagram scheduled job transition', {
      jobId: job.jobId,
      auditAction,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  try {
    await store.appendAuditLog(job.userId, auditAction, auditMetadata);
  } catch (error) {
    logger.warn('Failed appending audit log after Instagram scheduled job transition', {
      jobId: job.jobId,
      auditAction,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return true;
}

function isNonRetryablePlatformError(
  platform: PlatformId,
  errorCode: string | null,
  hasStagedCloudMedia: boolean
): boolean {
  if (!errorCode) return false;
  if (
    hasStagedCloudMedia &&
    STAGED_URL_REGENERABLE_ERROR_CODES.has(errorCode)
  ) {
    return false;
  }
  if (platform === 'instagram') {
    return NON_RETRYABLE_INSTAGRAM_ERROR_CODES.has(errorCode);
  }
  if (platform === 'facebook') {
    return NON_RETRYABLE_FACEBOOK_ERROR_CODES.has(errorCode);
  }
  return NON_RETRYABLE_YOUTUBE_ERROR_CODES.has(errorCode);
}

function getStagedMissingErrorCode(platform: PlatformId): string {
  if (platform === 'youtube') return 'YOUTUBE_STAGED_MEDIA_MISSING';
  if (platform === 'facebook') return 'FACEBOOK_STAGED_MEDIA_MISSING';
  return 'INSTAGRAM_STAGED_MEDIA_MISSING';
}

function pickPrimaryTickOutcome(
  duePlatforms: PlatformId[],
  perPlatform: Array<{platform: PlatformId; outcome: PlatformPublishOutcome; action: ScheduledTickJobOutcome['action']}>
): {
  action: ScheduledTickJobOutcome['action'];
  status: PlatformPublishStatus;
  postId: string | null;
  publishedUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
} {
  const igEntry = perPlatform.find((e) => e.platform === 'instagram');
  const firstProblem = perPlatform.find(
    (e) => e.action === 'failed' || e.action === 'retried' || e.action === 'integration_pending'
  );
  const chosen =
    perPlatform.every((e) => e.action === 'published')
      ? igEntry ?? perPlatform[0]
      : firstProblem ?? igEntry ?? perPlatform[0];

  if (!chosen) {
    return {
      action: 'failed',
      status: 'failed',
      postId: null,
      publishedUrl: null,
      errorCode: 'SCHEDULER_NO_PLATFORMS',
      errorMessage: `No executable platforms found among ${duePlatforms.join(', ')}.`,
    };
  }
  return {
    action: chosen.action,
    status: chosen.outcome.status,
    postId: chosen.outcome.postId,
    publishedUrl: chosen.outcome.publishedUrl,
    errorCode: chosen.outcome.errorCode,
    errorMessage: chosen.outcome.errorMessage,
  };
}

export async function runInstagramScheduledPublishTick(
  options: ScheduledWorkerOptions = {}
): Promise<ScheduledTickSummary> {
  const store = options.store ?? defaultPublishingStore;
  const instagramAdapter = options.instagramAdapter ?? publishToInstagram;
  const facebookAdapter = options.facebookAdapter ?? publishToFacebook;
  const youtubeStreamAdapter =
    options.youtubeStreamAdapter ?? publishYouTubeVideoFromStream;
  const verifyMediaUrlAccessibility =
    options.verifyMediaUrlAccessibility ?? checkHttpsMediaUrlAccessibility;
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = options.nowIso ?? new Date(nowMs).toISOString();
  const limitCount = options.limit ?? 20;
  const lockTtlMs = options.lockTtlMs ?? INSTAGRAM_SCHEDULE_LOCK_TTL_MS;

  const dueJobs = await store.listDueScheduledJobs(
    nowIso,
    limitCount,
    options.userId ? {userId: options.userId} : undefined
  );
  const outcomes: ScheduledTickJobOutcome[] = [];

  let published = 0;
  let integrationPending = 0;
  let retried = 0;
  let failed = 0;
  let skippedLocked = 0;

  for (const candidate of dueJobs) {
    const lockId = `lock_${crypto.randomUUID()}`;
    const lockedJob = await store.acquireScheduleLock(
      candidate.jobId,
      lockId,
      nowIso,
      lockTtlMs
    );

    if (!lockedJob) {
      skippedLocked += 1;
      let skipReason: ScheduleEligibilityReason | 'missing' | 'unknown' = 'unknown';
      let latestJob: PublishingJobRecord | null = null;
      try {
        latestJob = await store.getJobById(candidate.jobId);
        skipReason = latestJob
          ? classifyUnifiedScheduleEligibility(latestJob, nowMs, lockTtlMs)
          : 'missing';
      } catch {
        skipReason = classifyUnifiedScheduleEligibility(candidate, nowMs, lockTtlMs);
      }

      const diagnosticJob = latestJob ?? candidate;
      const lockedAtMs = diagnosticJob.lockedAt ? Date.parse(diagnosticJob.lockedAt) : NaN;
      const lockAgeMs = Number.isNaN(lockedAtMs) ? null : nowMs - lockedAtMs;
      const skipMessages: Record<ScheduleEligibilityReason | 'missing' | 'unknown', string> = {
        active_lock: 'Skipped because another worker currently holds an active publish lock.',
        cancelled: 'Skipped because the scheduled job was cancelled.',
        not_instagram_scheduler:
          'Skipped because this job is not managed by the backend scheduler.',
        already_published: 'Skipped because all scheduled platforms were already published.',
        ineligible_status: `Skipped because scheduled platform status is ineligible.`,
        not_due: 'Skipped because the scheduled publish time has not been reached yet.',
        retry_backoff: 'Skipped because the job is waiting for its retry backoff window.',
        eligible: 'Skipped due to concurrent lock contention during transaction.',
        missing: 'Skipped because the job document no longer exists.',
        unknown: 'Skipped due to active lock, cancellation, backoff window, or prior publish.',
      };

      logger.info('Scheduled job skipped during lock acquisition', {
        jobId: candidate.jobId,
        skipReason,
        overallStatus: diagnosticJob.overallStatus,
        platformStatuses: diagnosticJob.platformStatuses,
        hasExecutionLock: Boolean(diagnosticJob.executionLockId),
        lockAgeMs,
      });

      outcomes.push({
        jobId: candidate.jobId,
        userId: candidate.userId,
        action: 'skipped_locked',
        status: diagnosticJob.platformStatuses.instagram,
        postId: diagnosticJob.platformPostIds.instagram,
        publishedUrl: diagnosticJob.publishedUrls.instagram,
        errorCode: `SKIP_${skipReason.toUpperCase()}`,
        errorMessage: skipMessages[skipReason],
      });
      continue;
    }

    const duePlatforms = getDueBackendSchedulerPlatforms(lockedJob, nowMs);
    const platformsToRun: PlatformId[] = duePlatforms.filter(
      (p) =>
        lockedJob.platformStatuses[p] !== 'published' &&
        !Boolean(lockedJob.platformPostIds[p])
    );

    const nextStatuses = {...lockedJob.platformStatuses};
    const nextPostIds = {...lockedJob.platformPostIds};
    const nextUrls = {...lockedJob.publishedUrls};
    const nextRetryInfo = {
      youtube: {...lockedJob.retryInformation.youtube},
      facebook: {...lockedJob.retryInformation.facebook},
      instagram: {...lockedJob.retryInformation.instagram},
    };
    const nextPlatformRetryAfterAt: Partial<Record<PlatformId, string | null>> = {
      ...(lockedJob.platformRetryAfterAt ?? {}),
    };
    const nextPlatformRetryCounts: Partial<Record<PlatformId, number>> = {
      ...(lockedJob.platformRetryCounts ?? {}),
    };
    const finishedAtIso = options.nowIso ?? new Date().toISOString();

    const perPlatformResults: Array<{
      platform: PlatformId;
      outcome: PlatformPublishOutcome;
      action: ScheduledTickJobOutcome['action'];
    }> = [];
    let stagedVideoRecord: EphemeralInstagramMediaRecord | null = null;
    let hasStagedMedia = false;

    try {
      const rawScheduledUrl = lockedJob.videoFileReference.temporaryMediaUrl?.trim() ?? '';
      let stagedCover: EphemeralInstagramMediaRecord | null = null;
      let resolvedCoverUrl: string | null = null;

      if (platformsToRun.includes('instagram')) {
        stagedCover = await resolveStagedEphemeralMediaForJob(
          lockedJob.userId,
          lockedJob.jobId,
          nowMs,
          'cover',
          options.ephemeralStorageDir
        );
        if (stagedCover) {
          try {
            resolvedCoverUrl = resolveDeliveryUrlForStagedMedia(stagedCover, {
              publicOrigin: options.publicRelayOrigin,
              mediaRoutePrefix: options.mediaRelayRoutePrefix,
              allowHttpForLocalTest: options.allowInsecureRelayForTest,
              presignedExpiresSeconds: options.presignedUrlTtlSeconds,
            });
          } catch {
            resolvedCoverUrl = null;
          }
        }
      }

      if (!rawScheduledUrl) {
        stagedVideoRecord = await resolveStagedEphemeralMediaForJob(
          lockedJob.userId,
          lockedJob.jobId,
          nowMs,
          'video',
          options.ephemeralStorageDir
        );
        hasStagedMedia = Boolean(stagedVideoRecord);
      }

      for (const platform of platformsToRun) {
        // Double-check idempotency right before invoking each external platform API
        if (
          nextStatuses[platform] === 'published' ||
          Boolean(nextPostIds[platform])
        ) {
          continue;
        }

        let outcome: PlatformPublishOutcome;
        try {
          if (rawScheduledUrl && (platform === 'instagram' || platform === 'facebook')) {
            const urlCheck = await verifyMediaUrlAccessibility(rawScheduledUrl, {nowMs});
            if (!urlCheck.accessible || !urlCheck.normalizedUrl) {
              outcome = {
                platform,
                status: 'failed',
                postId: null,
                publishedUrl: null,
                errorCode:
                  urlCheck.errorCode ??
                  (platform === 'instagram'
                    ? 'INSTAGRAM_MEDIA_URL_INACCESSIBLE'
                    : 'FACEBOOK_MEDIA_URL_INACCESSIBLE'),
                errorMessage:
                  urlCheck.reason ??
                  `Scheduled ${platform} HTTPS media URL is no longer accessible or has expired.`,
              };
            } else if (platform === 'instagram') {
              outcome = await instagramAdapter(
                {
                  userId: lockedJob.userId,
                  sourceType: lockedJob.sourceType,
                  videoFileReference: {
                    ...lockedJob.videoFileReference,
                    temporaryMediaUrl: urlCheck.normalizedUrl,
                  },
                  content: lockedJob.instagramContent,
                  coverUrl: resolvedCoverUrl,
                },
                {
                  fetchFn: options.fetchFn,
                  maxPollAttempts: 45,
                  pollIntervalMs: 3000,
                  ...(options.allowInsecureRelayForTest
                    ? {allowInsecureRelayUrlForTest: true}
                    : {}),
                }
              );
            } else {
              outcome = await facebookAdapter(
                {
                  userId: lockedJob.userId,
                  sourceType: lockedJob.sourceType,
                  videoFileReference: {
                    ...lockedJob.videoFileReference,
                    temporaryMediaUrl: urlCheck.normalizedUrl,
                  },
                  content: {...lockedJob.facebookContent, publishAt: null},
                },
                {
                  fetchFn: options.fetchFn,
                  nowMs,
                  publishImmediatelyAtDueTime: true,
                }
              );
            }
          } else if (!stagedVideoRecord) {
            outcome = {
              platform,
              status: 'failed',
              postId: null,
              publishedUrl: null,
              errorCode: getStagedMissingErrorCode(platform),
              errorMessage:
                `Scheduled ${platform} video could not be found in persistent cloud storage. Re-upload the video from the device where you scheduled it to retry automatically.`,
            };
          } else if (platform === 'youtube') {
            const cloud = getConfiguredCloudStorageClient();
            if (!cloud || !stagedVideoRecord.objectKey) {
              outcome = {
                platform: 'youtube',
                status: 'failed',
                postId: null,
                publishedUrl: null,
                errorCode: 'YOUTUBE_STAGED_MEDIA_MISSING',
                errorMessage:
                  'Scheduled YouTube video is not available in Cloudflare R2 cloud storage.',
              };
            } else {
              const streamObj = await cloud.getObjectStream(stagedVideoRecord.objectKey);
              if (!streamObj) {
                outcome = {
                  platform: 'youtube',
                  status: 'failed',
                  postId: null,
                  publishedUrl: null,
                  errorCode: 'YOUTUBE_STAGED_MEDIA_MISSING',
                  errorMessage:
                    'Scheduled YouTube video stream could not be opened from cloud storage.',
                };
              } else {
                outcome = await youtubeStreamAdapter(
                  {
                    jobId: lockedJob.jobId,
                    userId: lockedJob.userId,
                    sourceType: lockedJob.sourceType,
                    videoFileReference: {
                      ...lockedJob.videoFileReference,
                      fileSizeBytes:
                        streamObj.contentLength || stagedVideoRecord.fileSizeBytes,
                      mimeType:
                        stagedVideoRecord.mimeType ||
                        lockedJob.videoFileReference.mimeType,
                    },
                    content: {...lockedJob.youtubeContent, publishAt: null},
                    videoStream: streamObj.stream,
                    contentLengthBytes:
                      streamObj.contentLength || stagedVideoRecord.fileSizeBytes,
                    mimeType:
                      stagedVideoRecord.mimeType ||
                      lockedJob.videoFileReference.mimeType,
                  },
                  {
                    fetchFn: options.fetchFn,
                    nowMs,
                    omitPublishAt: true,
                  }
                );
              }
            }
          } else {
            // Fresh signed R2 HTTPS URL on every IG / FB attempt
            const deliveryUrl = resolveDeliveryUrlForStagedMedia(stagedVideoRecord, {
              publicOrigin: options.publicRelayOrigin,
              mediaRoutePrefix: options.mediaRelayRoutePrefix,
              allowHttpForLocalTest: options.allowInsecureRelayForTest,
              presignedExpiresSeconds: options.presignedUrlTtlSeconds,
            });
            const deliveryCheck = await openEphemeralMediaForDelivery(
              stagedVideoRecord.mediaId,
              stagedVideoRecord.token,
              'bytes=0-0',
              nowMs,
              options.ephemeralStorageDir
            );
            if (deliveryCheck.status !== 'ok') {
              outcome = {
                platform,
                status: 'failed',
                postId: null,
                publishedUrl: null,
                errorCode: getStagedMissingErrorCode(platform),
                errorMessage:
                  `Scheduled ${platform} video could not be verified in cloud storage. Open JEENEX LIVE on the device where you scheduled it to retry automatically.`,
              };
            } else if (platform === 'instagram') {
              outcome = await instagramAdapter(
                {
                  userId: lockedJob.userId,
                  sourceType: lockedJob.sourceType,
                  videoFileReference: {
                    ...lockedJob.videoFileReference,
                    fileSizeBytes: stagedVideoRecord.fileSizeBytes,
                    mimeType: stagedVideoRecord.mimeType,
                    temporaryMediaUrl: deliveryUrl,
                  },
                  content: lockedJob.instagramContent,
                  coverUrl: resolvedCoverUrl,
                },
                {
                  fetchFn: options.fetchFn,
                  maxPollAttempts: 45,
                  pollIntervalMs: 3000,
                  ...(options.allowInsecureRelayForTest
                    ? {allowInsecureRelayUrlForTest: true}
                    : {}),
                }
              );
            } else {
              outcome = await facebookAdapter(
                {
                  userId: lockedJob.userId,
                  sourceType: lockedJob.sourceType,
                  videoFileReference: {
                    ...lockedJob.videoFileReference,
                    fileSizeBytes: stagedVideoRecord.fileSizeBytes,
                    mimeType: stagedVideoRecord.mimeType,
                    temporaryMediaUrl: deliveryUrl,
                  },
                  content: {...lockedJob.facebookContent, publishAt: null},
                },
                {
                  fetchFn: options.fetchFn,
                  nowMs,
                  publishImmediatelyAtDueTime: true,
                }
              );
            }
          }
        } catch (err) {
          outcome = {
            platform,
            status: 'failed',
            postId: null,
            publishedUrl: null,
            errorCode:
              err instanceof AppError
                ? err.code
                : `${platform.toUpperCase()}_WORKER_UNEXPECTED_ERROR`,
            errorMessage:
              err instanceof Error
                ? err.message
                : `Unexpected error inside ${platform} scheduled worker.`,
          };
        }

        const prevRetry = nextRetryInfo[platform];
        if (outcome.status === 'published' && outcome.postId) {
          nextStatuses[platform] = 'published';
          nextPostIds[platform] = outcome.postId;
          nextUrls[platform] = outcome.publishedUrl;
          nextRetryInfo[platform] = {
            attempts: prevRetry.attempts + 1,
            lastError: null,
            lastErrorCode: null,
            lastAttemptAt: finishedAtIso,
          };
          nextPlatformRetryAfterAt[platform] = null;
          perPlatformResults.push({platform, outcome, action: 'published'});
        } else if (outcome.status === 'integration_pending') {
          nextStatuses[platform] = 'integration_pending';
          nextRetryInfo[platform] = {
            attempts: prevRetry.attempts + 1,
            lastError: outcome.errorMessage,
            lastErrorCode: outcome.errorCode,
            lastAttemptAt: finishedAtIso,
          };
          nextPlatformRetryAfterAt[platform] = null;
          perPlatformResults.push({platform, outcome, action: 'integration_pending'});
        } else {
          // Never mark published without a confirmed postId
          const effectiveOutcome: PlatformPublishOutcome =
            outcome.status === 'published' && !outcome.postId
              ? {
                  ...outcome,
                  status: 'failed',
                  errorCode: `${platform.toUpperCase()}_MISSING_POST_ID`,
                  errorMessage:
                    outcome.errorMessage ??
                    `${platform} did not return a confirmed post ID.`,
                }
              : outcome;
          const prevCount =
            nextPlatformRetryCounts[platform] ??
            (platform === 'instagram' ? lockedJob.retryCount ?? 0 : 0);
          const nextCount = prevCount + 1;
          nextPlatformRetryCounts[platform] = nextCount;
          const nonRetryable = isNonRetryablePlatformError(
            platform,
            effectiveOutcome.errorCode,
            hasStagedMedia
          );
          const shouldRetry =
            !nonRetryable && nextCount < MAX_PLATFORM_SCHEDULE_RETRIES;

          nextRetryInfo[platform] = {
            attempts: prevRetry.attempts + 1,
            lastError: effectiveOutcome.errorMessage,
            lastErrorCode: effectiveOutcome.errorCode,
            lastAttemptAt: finishedAtIso,
          };

          if (shouldRetry) {
            const backoffMins =
              RETRY_BACKOFF_MINUTES[nextCount - 1] ??
              RETRY_BACKOFF_MINUTES[RETRY_BACKOFF_MINUTES.length - 1]!;
            nextPlatformRetryAfterAt[platform] = new Date(
              nowMs + backoffMins * 60 * 1000
            ).toISOString();
            nextStatuses[platform] = 'scheduled';
            perPlatformResults.push({
              platform,
              outcome: {...effectiveOutcome, status: 'scheduled'},
              action: 'retried',
            });
          } else {
            nextPlatformRetryAfterAt[platform] = null;
            nextStatuses[platform] = 'failed';
            perPlatformResults.push({
              platform,
              outcome: effectiveOutcome,
              action: 'failed',
            });
          }
        }
      }
    } catch (outerError) {
      // Guarantee lock release on any unexpected job-level error
      const msg =
        outerError instanceof Error
          ? outerError.message
          : 'Unexpected error in scheduled publishing worker.';
      for (const platform of platformsToRun) {
        if (nextStatuses[platform] === 'uploading') {
          nextStatuses[platform] = 'failed';
          nextRetryInfo[platform] = {
            attempts: nextRetryInfo[platform].attempts + 1,
            lastError: msg,
            lastErrorCode: `${platform.toUpperCase()}_WORKER_UNEXPECTED_ERROR`,
            lastAttemptAt: finishedAtIso,
          };
          nextPlatformRetryAfterAt[platform] = null;
          perPlatformResults.push({
            platform,
            outcome: {
              platform,
              status: 'failed',
              postId: null,
              publishedUrl: null,
              errorCode: `${platform.toUpperCase()}_WORKER_UNEXPECTED_ERROR`,
              errorMessage: msg,
            },
            action: 'failed',
          });
        }
      }
    }

    // Compute overall state & cloud storage lifecycle transition
    const nextOverall = computeOverallJobStatus(nextStatuses);
    const anyStillRetryingOrPending = ALL_PLATFORMS.some(
      (p) =>
        isPlatformEnabledInJob(lockedJob, p) &&
        lockedJob.platformScheduleTypes?.[p] === 'backend_scheduler' &&
        (nextStatuses[p] === 'scheduled' || nextStatuses[p] === 'uploading')
    );
    const anyTerminalFailed = ALL_PLATFORMS.some(
      (p) =>
        isPlatformEnabledInJob(lockedJob, p) && nextStatuses[p] === 'failed'
    );

    let cloudCleanupAfter: string | null = null;
    if (nextOverall === 'published') {
      // Archive to published-backup/ on real R2 (or mark 24h retention on non-R2/mock)
      const cleanupMeta = await markScheduledMediaPublishedForDelayedCleanup(
        lockedJob.userId,
        lockedJob.jobId,
        nowMs,
        POST_PUBLISH_CLEANUP_DELAY_MS,
        options.ephemeralStorageDir
      );
      cloudCleanupAfter = cleanupMeta.deleteAfterIso ?? null;
    } else if (!anyStillRetryingOrPending && anyTerminalFailed) {
      const onlyMissingMedia = perPlatformResults.every(
        (r) => r.outcome.errorCode?.endsWith('_STAGED_MEDIA_MISSING') ?? false
      );
      if (!onlyMissingMedia) {
        await markScheduledMediaFailedRetained(
          lockedJob.userId,
          lockedJob.jobId,
          options.ephemeralStorageDir
        );
      }
    }

    const earliestRetryAfter = ALL_PLATFORMS.map(
      (p) => nextPlatformRetryAfterAt[p]
    )
      .filter((v): v is string => Boolean(v))
      .sort()[0] ?? null;

    const maxRetryCount = Math.max(
      lockedJob.retryCount ?? 0,
      ...ALL_PLATFORMS.map((p) => nextPlatformRetryCounts[p] ?? 0)
    );

    const updatedJob: PublishingJobRecord = {
      ...lockedJob,
      platformStatuses: nextStatuses,
      platformPostIds: nextPostIds,
      publishedUrls: nextUrls,
      retryInformation: nextRetryInfo,
      platformRetryAfterAt: nextPlatformRetryAfterAt,
      platformRetryCounts: nextPlatformRetryCounts,
      overallStatus: nextOverall,
      executionLockId: null,
      lockedAt: null,
      retryAfterAt: earliestRetryAfter,
      retryCount: maxRetryCount,
      updatedAt: finishedAtIso,
      completedAt: nextOverall === 'published' ? finishedAtIso : null,
    };

    const primary = pickPrimaryTickOutcome(platformsToRun, perPlatformResults);
    const auditAction =
      nextOverall === 'published'
        ? platformsToRun.length === 1 && platformsToRun[0] === 'instagram'
          ? 'INSTAGRAM_SCHEDULED_PUBLISHED'
          : 'UNIFIED_SCHEDULED_PUBLISHED'
        : primary.action === 'retried'
          ? 'INSTAGRAM_SCHEDULED_RETRY_QUEUED'
          : primary.action === 'integration_pending'
            ? 'INSTAGRAM_SCHEDULED_INTEGRATION_PENDING'
            : 'INSTAGRAM_SCHEDULED_FAILED';

    const saved = await persistJobTransition(
      store,
      updatedJob,
      auditAction,
      {
        jobId: updatedJob.jobId,
        platformsExecuted: platformsToRun,
        overallStatus: nextOverall,
        cloudCleanupAfter,
        postIds: nextPostIds,
      },
      nextOverall === 'published' ||
        perPlatformResults.some((r) => r.action === 'published')
    );
    if (!saved && perPlatformResults.some((r) => r.action === 'published')) {
      logger.error(
        'CRITICAL: One or more platforms published but failed to persist job record; postIds logged to prevent duplicate retry',
        {
          jobId: updatedJob.jobId,
          userId: updatedJob.userId,
          postIds: nextPostIds,
        }
      );
    }

    if (primary.action === 'published') published += 1;
    else if (primary.action === 'integration_pending') integrationPending += 1;
    else if (primary.action === 'retried') retried += 1;
    else failed += 1;

    outcomes.push({
      jobId: updatedJob.jobId,
      userId: updatedJob.userId,
      action: primary.action,
      status: primary.status,
      postId: primary.postId,
      publishedUrl: primary.publishedUrl,
      errorCode: primary.errorCode,
      errorMessage: primary.errorMessage,
    });
  }

  logger.info('Unified scheduled publishing tick completed', {
    scanned: dueJobs.length,
    published,
    integrationPending,
    retried,
    failed,
    skippedLocked,
    outcomesSummary: outcomes.map((o) => ({
      jobId: o.jobId,
      action: o.action,
      status: o.status,
      errorCode: o.errorCode,
    })),
  });

  return {
    executedAt: nowIso,
    scanned: dueJobs.length,
    processed: published + integrationPending + retried + failed,
    published,
    integrationPending,
    retried,
    failed,
    skippedLocked,
    outcomes,
  };
}

export const runUnifiedScheduledPublishTick = runInstagramScheduledPublishTick;

export interface PublishScheduledJobNowPlatformResult {
  platform: PlatformId;
  status: PlatformPublishStatus;
  postId: string | null;
  publishedUrl: string | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface PublishScheduledJobNowResult {
  job: PublishingJobRecord;
  executedPlatforms: PlatformId[];
  results: PublishScheduledJobNowPlatformResult[];
}

function throwForFailedImmediateClaim(claim: Exclude<ClaimImmediatePublishResult, {status: 'claimed'}>): never {
  switch (claim.status) {
    case 'not_found':
      throw new NotFoundError('Scheduled publishing job was not found.');
    case 'already_published':
      throw new AppError('This Reel has already been published.', {
        statusCode: 409,
        code: 'JOB_ALREADY_PUBLISHED',
        expose: true,
      });
    case 'already_cancelled':
      throw new AppError('Cancelled jobs cannot be published.', {
        statusCode: 409,
        code: 'JOB_ALREADY_CANCELLED',
        expose: true,
      });
    case 'currently_publishing':
      throw new AppError('This Reel is already publishing right now.', {
        statusCode: 409,
        code: 'JOB_CURRENTLY_PUBLISHING',
        expose: true,
      });
    case 'no_platforms':
      throw new AppError('No pending platforms are available to publish on this job.', {
        statusCode: 400,
        code: 'NO_PUBLISHABLE_PLATFORMS',
        expose: true,
      });
  }
}

/**
 * Immediately publishes a pending scheduled job to all selected platforms that have
 * not yet been published.
 *
 * Atomically invalidates the pending schedule (`scheduledAt: null`, `scheduleMode: 'immediate'`,
 * `platformScheduleTypes[p]: 'none'`, `publishAt: null`) and acquires an execution lock BEFORE
 * invoking any external platform API so the background scheduler can never double-publish it.
 * Staged R2 media is intentionally preserved until publishing finishes.
 */
export async function publishScheduledJobNow(
  jobId: string,
  userId: string,
  options: ScheduledWorkerOptions = {}
): Promise<PublishScheduledJobNowResult> {
  const store = options.store ?? defaultPublishingStore;
  const instagramAdapter = options.instagramAdapter ?? publishToInstagram;
  const facebookAdapter = options.facebookAdapter ?? publishToFacebook;
  const youtubeStreamAdapter =
    options.youtubeStreamAdapter ?? publishYouTubeVideoFromStream;
  const verifyMediaUrlAccessibility =
    options.verifyMediaUrlAccessibility ?? checkHttpsMediaUrlAccessibility;
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = options.nowIso ?? new Date(nowMs).toISOString();
  const lockTtlMs = options.lockTtlMs ?? INSTAGRAM_SCHEDULE_LOCK_TTL_MS;
  const lockId = `publish_now_${crypto.randomUUID()}`;

  let claim: ClaimImmediatePublishResult;
  if (typeof store.claimJobForImmediatePublish === 'function') {
    claim = await store.claimJobForImmediatePublish(
      jobId,
      userId,
      lockId,
      nowIso,
      lockTtlMs
    );
  } else {
    const existing = await store.getJobById(jobId);
    if (!existing) {
      claim = {status: 'not_found'};
    } else {
      claim = buildImmediatePublishClaim(existing, userId, lockId, nowIso, lockTtlMs);
      if (claim.status === 'claimed') {
        await store.saveJob(claim.job);
        await store
          .upsertContentLibrary(buildContentLibraryRecord(claim.job))
          .catch(() => undefined);
      }
    }
  }

  if (claim.status !== 'claimed') {
    throwForFailedImmediateClaim(claim);
  }

  const lockedJob = claim.job;
  const platformsToRun = claim.targetPlatforms;

  await store
    .appendAuditLog(userId, 'SCHEDULED_JOB_PUBLISH_NOW_STARTED', {
      jobId: lockedJob.jobId,
      previousScheduledAt: claim.previousScheduledAt,
      platformsToRun,
    })
    .catch(() => undefined);

  const nextStatuses = {...lockedJob.platformStatuses};
  const nextPostIds = {...lockedJob.platformPostIds};
  const nextUrls = {...lockedJob.publishedUrls};
  const nextRetryInfo = {
    youtube: {...lockedJob.retryInformation.youtube},
    facebook: {...lockedJob.retryInformation.facebook},
    instagram: {...lockedJob.retryInformation.instagram},
  };
  const results: PublishScheduledJobNowPlatformResult[] = [];
  let finishedAtIso = options.nowIso ?? new Date().toISOString();
  let stagedVideoRecord: EphemeralInstagramMediaRecord | null = null;

  try {
    const rawScheduledUrl = lockedJob.videoFileReference.temporaryMediaUrl?.trim() ?? '';
    let stagedCover: EphemeralInstagramMediaRecord | null = null;
    let resolvedCoverUrl: string | null = null;

    if (platformsToRun.includes('instagram')) {
      stagedCover = await resolveStagedEphemeralMediaForJob(
        lockedJob.userId,
        lockedJob.jobId,
        nowMs,
        'cover',
        options.ephemeralStorageDir
      );
      if (stagedCover) {
        try {
          resolvedCoverUrl = resolveDeliveryUrlForStagedMedia(stagedCover, {
            publicOrigin: options.publicRelayOrigin,
            mediaRoutePrefix: options.mediaRelayRoutePrefix,
            allowHttpForLocalTest: options.allowInsecureRelayForTest,
            presignedExpiresSeconds: options.presignedUrlTtlSeconds,
          });
        } catch {
          resolvedCoverUrl = null;
        }
      }
    }

    if (!rawScheduledUrl || platformsToRun.includes('youtube')) {
      stagedVideoRecord = await resolveStagedEphemeralMediaForJob(
        lockedJob.userId,
        lockedJob.jobId,
        nowMs,
        'video',
        options.ephemeralStorageDir
      );
    }

    for (const platform of platformsToRun) {
      if (nextStatuses[platform] === 'published' || Boolean(nextPostIds[platform])) {
        continue;
      }

      let outcome: PlatformPublishOutcome;
      try {
        if (rawScheduledUrl && (platform === 'instagram' || platform === 'facebook')) {
          const urlCheck = await verifyMediaUrlAccessibility(rawScheduledUrl, {nowMs});
          if (!urlCheck.accessible || !urlCheck.normalizedUrl) {
            outcome = {
              platform,
              status: 'failed',
              postId: null,
              publishedUrl: null,
              errorCode:
                urlCheck.errorCode ??
                (platform === 'instagram'
                  ? 'INSTAGRAM_MEDIA_URL_INACCESSIBLE'
                  : 'FACEBOOK_MEDIA_URL_INACCESSIBLE'),
              errorMessage:
                urlCheck.reason ??
                `The ${platform} HTTPS media URL is no longer accessible or has expired.`,
            };
          } else if (platform === 'instagram') {
            outcome = await instagramAdapter(
              {
                userId: lockedJob.userId,
                sourceType: lockedJob.sourceType,
                videoFileReference: {
                  ...lockedJob.videoFileReference,
                  temporaryMediaUrl: urlCheck.normalizedUrl,
                },
                content: lockedJob.instagramContent,
                coverUrl: resolvedCoverUrl,
              },
              {
                fetchFn: options.fetchFn,
                maxPollAttempts: 45,
                pollIntervalMs: 3000,
                ...(options.allowInsecureRelayForTest
                  ? {allowInsecureRelayUrlForTest: true}
                  : {}),
              }
            );
          } else {
            outcome = await facebookAdapter(
              {
                userId: lockedJob.userId,
                sourceType: lockedJob.sourceType,
                videoFileReference: {
                  ...lockedJob.videoFileReference,
                  temporaryMediaUrl: urlCheck.normalizedUrl,
                },
                content: {...lockedJob.facebookContent, publishAt: null},
              },
              {
                fetchFn: options.fetchFn,
                nowMs,
                publishImmediatelyAtDueTime: true,
              }
            );
          }
        } else if (!stagedVideoRecord) {
          outcome = {
            platform,
            status: 'failed',
            postId: null,
            publishedUrl: null,
            errorCode: getStagedMissingErrorCode(platform),
            errorMessage: `The ${platform} video could not be found in persistent cloud storage. Re-upload the video from your device to publish it.`,
          };
        } else if (platform === 'youtube') {
          const cloud = getConfiguredCloudStorageClient();
          if (!cloud || !stagedVideoRecord.objectKey) {
            outcome = {
              platform: 'youtube',
              status: 'failed',
              postId: null,
              publishedUrl: null,
              errorCode: 'YOUTUBE_STAGED_MEDIA_MISSING',
              errorMessage:
                'Scheduled YouTube video is not available in Cloudflare R2 cloud storage.',
            };
          } else {
            const streamObj = await cloud.getObjectStream(stagedVideoRecord.objectKey);
            if (!streamObj) {
              outcome = {
                platform: 'youtube',
                status: 'failed',
                postId: null,
                publishedUrl: null,
                errorCode: 'YOUTUBE_STAGED_MEDIA_MISSING',
                errorMessage:
                  'Scheduled YouTube video stream could not be opened from cloud storage.',
              };
            } else {
              outcome = await youtubeStreamAdapter(
                {
                  jobId: lockedJob.jobId,
                  userId: lockedJob.userId,
                  sourceType: lockedJob.sourceType,
                  videoFileReference: {
                    ...lockedJob.videoFileReference,
                    fileSizeBytes:
                      streamObj.contentLength || stagedVideoRecord.fileSizeBytes,
                    mimeType:
                      stagedVideoRecord.mimeType ||
                      lockedJob.videoFileReference.mimeType,
                  },
                  content: {...lockedJob.youtubeContent, publishAt: null},
                  videoStream: streamObj.stream,
                  contentLengthBytes:
                    streamObj.contentLength || stagedVideoRecord.fileSizeBytes,
                  mimeType:
                    stagedVideoRecord.mimeType ||
                    lockedJob.videoFileReference.mimeType,
                },
                {
                  fetchFn: options.fetchFn,
                  nowMs,
                  omitPublishAt: true,
                }
              );
            }
          }
        } else {
          const deliveryUrl = resolveDeliveryUrlForStagedMedia(stagedVideoRecord, {
            publicOrigin: options.publicRelayOrigin,
            mediaRoutePrefix: options.mediaRelayRoutePrefix,
            allowHttpForLocalTest: options.allowInsecureRelayForTest,
            presignedExpiresSeconds: options.presignedUrlTtlSeconds,
          });
          const deliveryCheck = await openEphemeralMediaForDelivery(
            stagedVideoRecord.mediaId,
            stagedVideoRecord.token,
            'bytes=0-0',
            nowMs,
            options.ephemeralStorageDir
          );
          if (deliveryCheck.status !== 'ok') {
            outcome = {
              platform,
              status: 'failed',
              postId: null,
              publishedUrl: null,
              errorCode: getStagedMissingErrorCode(platform),
              errorMessage: `The ${platform} video could not be verified in cloud storage.`,
            };
          } else if (platform === 'instagram') {
            outcome = await instagramAdapter(
              {
                userId: lockedJob.userId,
                sourceType: lockedJob.sourceType,
                videoFileReference: {
                  ...lockedJob.videoFileReference,
                  fileSizeBytes: stagedVideoRecord.fileSizeBytes,
                  mimeType: stagedVideoRecord.mimeType,
                  temporaryMediaUrl: deliveryUrl,
                },
                content: lockedJob.instagramContent,
                coverUrl: resolvedCoverUrl,
              },
              {
                fetchFn: options.fetchFn,
                maxPollAttempts: 45,
                pollIntervalMs: 3000,
                ...(options.allowInsecureRelayForTest
                  ? {allowInsecureRelayUrlForTest: true}
                  : {}),
              }
            );
          } else {
            outcome = await facebookAdapter(
              {
                userId: lockedJob.userId,
                sourceType: lockedJob.sourceType,
                videoFileReference: {
                  ...lockedJob.videoFileReference,
                  fileSizeBytes: stagedVideoRecord.fileSizeBytes,
                  mimeType: stagedVideoRecord.mimeType,
                  temporaryMediaUrl: deliveryUrl,
                },
                content: {...lockedJob.facebookContent, publishAt: null},
              },
              {
                fetchFn: options.fetchFn,
                nowMs,
                publishImmediatelyAtDueTime: true,
              }
            );
          }
        }
      } catch (err) {
        outcome = {
          platform,
          status: 'failed',
          postId: null,
          publishedUrl: null,
          errorCode:
            err instanceof AppError
              ? err.code
              : `${platform.toUpperCase()}_PUBLISH_NOW_ERROR`,
          errorMessage:
            err instanceof Error
              ? err.message
              : `Unexpected error while publishing to ${platform}.`,
        };
      }

      const attemptIso = options.nowIso ?? new Date().toISOString();
      const prevRetry = nextRetryInfo[platform];
      if (outcome.status === 'published' && outcome.postId) {
        nextStatuses[platform] = 'published';
        nextPostIds[platform] = outcome.postId;
        nextUrls[platform] = outcome.publishedUrl;
        nextRetryInfo[platform] = {
          attempts: prevRetry.attempts + 1,
          lastError: null,
          lastErrorCode: null,
          lastAttemptAt: attemptIso,
        };
        results.push({
          platform,
          status: 'published',
          postId: outcome.postId,
          publishedUrl: outcome.publishedUrl,
          errorCode: null,
          errorMessage: null,
        });
      } else if (outcome.status === 'integration_pending') {
        nextStatuses[platform] = 'integration_pending';
        nextRetryInfo[platform] = {
          attempts: prevRetry.attempts + 1,
          lastError: outcome.errorMessage,
          lastErrorCode: outcome.errorCode,
          lastAttemptAt: attemptIso,
        };
        results.push({
          platform,
          status: 'integration_pending',
          postId: null,
          publishedUrl: null,
          errorCode: outcome.errorCode,
          errorMessage: outcome.errorMessage,
        });
      } else {
        const errorCode =
          outcome.status === 'published' && !outcome.postId
            ? `${platform.toUpperCase()}_MISSING_POST_ID`
            : outcome.errorCode;
        const errorMessage =
          outcome.status === 'published' && !outcome.postId
            ? outcome.errorMessage ?? `${platform} did not return a confirmed post ID.`
            : outcome.errorMessage;
        nextStatuses[platform] = 'failed';
        nextRetryInfo[platform] = {
          attempts: prevRetry.attempts + 1,
          lastError: errorMessage,
          lastErrorCode: errorCode,
          lastAttemptAt: attemptIso,
        };
        results.push({
          platform,
          status: 'failed',
          postId: null,
          publishedUrl: null,
          errorCode,
          errorMessage,
        });
      }
    }
  } catch (outerError) {
    const msg =
      outerError instanceof Error
        ? outerError.message
        : 'Unexpected error during immediate publish.';
    const errorIso = options.nowIso ?? new Date().toISOString();
    for (const platform of platformsToRun) {
      if (nextStatuses[platform] === 'uploading') {
        nextStatuses[platform] = 'failed';
        nextRetryInfo[platform] = {
          attempts: nextRetryInfo[platform].attempts + 1,
          lastError: msg,
          lastErrorCode: `${platform.toUpperCase()}_PUBLISH_NOW_ERROR`,
          lastAttemptAt: errorIso,
        };
        results.push({
          platform,
          status: 'failed',
          postId: null,
          publishedUrl: null,
          errorCode: `${platform.toUpperCase()}_PUBLISH_NOW_ERROR`,
          errorMessage: msg,
        });
      }
    }
  }

  finishedAtIso = options.nowIso ?? new Date().toISOString();
  const nextOverall = computeOverallJobStatus(nextStatuses);

  if (nextOverall === 'published') {
    await markScheduledMediaPublishedForDelayedCleanup(
      lockedJob.userId,
      lockedJob.jobId,
      nowMs,
      POST_PUBLISH_CLEANUP_DELAY_MS,
      options.ephemeralStorageDir
    ).catch(() => undefined);
  } else if (results.some((r) => r.status === 'failed')) {
    const onlyMissingMedia = results
      .filter((r) => r.status === 'failed')
      .every((r) => r.errorCode?.endsWith('_STAGED_MEDIA_MISSING') ?? false);
    if (!onlyMissingMedia) {
      await markScheduledMediaFailedRetained(
        lockedJob.userId,
        lockedJob.jobId,
        options.ephemeralStorageDir
      ).catch(() => undefined);
    }
  }

  const updatedJob: PublishingJobRecord = {
    ...lockedJob,
    platformStatuses: nextStatuses,
    platformPostIds: nextPostIds,
    publishedUrls: nextUrls,
    retryInformation: nextRetryInfo,
    overallStatus: nextOverall,
    executionLockId: null,
    lockedAt: null,
    retryAfterAt: null,
    updatedAt: finishedAtIso,
    completedAt: nextOverall === 'published' ? finishedAtIso : null,
  };

  const auditAction =
    nextOverall === 'published'
      ? 'SCHEDULED_JOB_PUBLISHED_NOW'
      : nextOverall === 'partial_failed'
        ? 'SCHEDULED_JOB_PUBLISH_NOW_PARTIAL_FAILED'
        : 'SCHEDULED_JOB_PUBLISH_NOW_FAILED';

  await persistJobTransition(
    store,
    updatedJob,
    auditAction,
    {
      jobId: updatedJob.jobId,
      previousScheduledAt: claim.previousScheduledAt,
      platformsExecuted: platformsToRun,
      overallStatus: nextOverall,
      postIds: nextPostIds,
    },
    results.some((r) => r.status === 'published')
  );

  return {
    job: updatedJob,
    executedPlatforms: platformsToRun,
    results,
  };
}
